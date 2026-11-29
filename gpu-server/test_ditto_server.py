import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy  # noqa: F401 - import once up front; patch.dict(sys.modules) in a test must not unload it

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ditto_server


class TestDittoServerHelpers(unittest.TestCase):
    def test_emotion_mapping(self):
        self.assertEqual(ditto_server.map_emotion_to_ditto("happy"), 3)
        self.assertEqual(ditto_server.map_emotion_to_ditto("[Surprised]"), 6)
        self.assertEqual(ditto_server.map_emotion_to_ditto("neutral"), 4)
        self.assertEqual(ditto_server.map_emotion_to_ditto("relaxed"), [3, 4])
        self.assertEqual(ditto_server.map_emotion_to_ditto("shy"), [3, 4])
        self.assertEqual(ditto_server.map_emotion_to_ditto("unknown"), 4)
        self.assertEqual(ditto_server.map_emotion_to_ditto(None), [3, 4])

    def test_resolve_ditto_backend_auto_prefers_trt_on_ampere(self):
        with tempfile.TemporaryDirectory() as td:
            ckpt = Path(td)
            (ckpt / "ditto_cfg").mkdir()
            (ckpt / "ditto_pytorch").mkdir()
            (ckpt / "ditto_trt_Ampere_Plus").mkdir()
            (ckpt / "ditto_cfg" / "v0.4_hubert_cfg_pytorch.pkl").write_bytes(b"p")
            (ckpt / "ditto_cfg" / "v0.4_hubert_cfg_trt.pkl").write_bytes(b"t")
            (ckpt / "ditto_trt_Ampere_Plus" / "decoder_fp16.engine").write_bytes(b"e")

            # Ampere GPU (8, 6) + TensorRT -> picks Ampere TRT
            name, root, cfg = ditto_server.resolve_ditto_backend(
                ckpt, backend="auto", compute_capability=(8, 6), has_tensorrt=True
            )
            self.assertEqual(name, "ditto-trt-ampere")
            self.assertEqual(root, ckpt / "ditto_trt_Ampere_Plus")
            self.assertEqual(cfg.name, "v0.4_hubert_cfg_trt.pkl")

            # Turing T4 (7, 5) without custom TRT -> falls back cleanly to PyTorch
            name_t4, root_t4, cfg_t4 = ditto_server.resolve_ditto_backend(
                ckpt, backend="auto", compute_capability=(7, 5), has_tensorrt=True
            )
            self.assertEqual(name_t4, "ditto-pytorch")
            self.assertEqual(root_t4, ckpt / "ditto_pytorch")
            self.assertEqual(cfg_t4.name, "v0.4_hubert_cfg_pytorch.pkl")

            # Custom TRT built for T4 -> prefers custom TRT
            (ckpt / "ditto_trt_custom").mkdir()
            (ckpt / "ditto_trt_custom" / "decoder_fp16.engine").write_bytes(b"e")
            name_c, root_c, _ = ditto_server.resolve_ditto_backend(
                ckpt, backend="auto", compute_capability=(7, 5), has_tensorrt=True
            )
            self.assertEqual(name_c, "ditto-trt-custom")
            self.assertEqual(root_c, ckpt / "ditto_trt_custom")

    def test_wrap_avatar_registrar_caches_source_info(self):
        fake_sdk = mock.Mock()
        call_count = 0

        def fake_reg(source_path, **kwargs):
            nonlocal call_count
            call_count += 1
            return {"x_s_info_lst": [1, 2], "img_rgb_lst": ["frame0"]}

        fake_sdk.avatar_registrar = fake_reg
        cache = ditto_server.wrap_avatar_registrar_with_cache(fake_sdk)

        res1 = fake_sdk.avatar_registrar("/tmp/nara.jpg", max_dim=1024, crop_scale=2.3)
        res2 = fake_sdk.avatar_registrar("/tmp/nara.jpg", max_dim=1024, crop_scale=2.3)

        self.assertEqual(call_count, 1)
        self.assertEqual(len(cache), 1)
        self.assertEqual(res1["x_s_info_lst"], [1, 2])
        # Mutating returned list must not corrupt the cached copy
        res1["x_s_info_lst"].append(99)
        self.assertEqual(res2["x_s_info_lst"], [1, 2])

    def test_elevenlabs_config_requires_key_and_voice(self):
        env = {k: v for k, v in ditto_server.os.environ.items() if not k.startswith("ELEVENLABS_")}
        with mock.patch.dict("os.environ", env, clear=True):
            self.assertIsNone(ditto_server.elevenlabs_config())
        with mock.patch.dict("os.environ", {**env, "ELEVENLABS_API_KEY": "k"}, clear=True):
            self.assertIsNone(ditto_server.elevenlabs_config())
        with mock.patch.dict("os.environ", {**env, "ELEVENLABS_API_KEY": "k", "ELEVENLABS_VOICE_ID": "v"}, clear=True):
            cfg = ditto_server.elevenlabs_config()
            self.assertEqual(cfg["model_id"], "eleven_flash_v2_5")
            self.assertEqual(cfg["language_code"], "id")
            self.assertEqual(cfg["voice_id"], "v")

    def test_pcm16_to_wav_writes_16k_mono(self):
        import wave

        with tempfile.TemporaryDirectory() as td:
            path = ditto_server.pcm16_to_wav(b"\x01\x00" * 1600 + b"\x05", Path(td) / "a.wav")
            with wave.open(str(path), "rb") as w:
                self.assertEqual(w.getframerate(), 16000)
                self.assertEqual(w.getnchannels(), 1)
                self.assertEqual(w.getsampwidth(), 2)
                self.assertEqual(w.getnframes(), 1600)
            with self.assertRaises(RuntimeError):
                ditto_server.pcm16_to_wav(b"", Path(td) / "b.wav")

    def test_speech_uses_elevenlabs_and_falls_back_to_edge(self):
        import asyncio

        env = {"ELEVENLABS_API_KEY": "k", "ELEVENLABS_VOICE_ID": "v"}
        with tempfile.TemporaryDirectory() as td:
            work = Path(td)
            edge = mock.AsyncMock(return_value=work / "edge.wav")
            with mock.patch.dict("os.environ", env), \
                    mock.patch.object(ditto_server, "_elevenlabs_request", return_value=b"\x00\x00" * 160) as req, \
                    mock.patch.object(ditto_server, "synthesize_edge_tts_wav", edge):
                wav, provider = asyncio.run(ditto_server.synthesize_speech_wav("Halo", "id-ID-GadisNeural", work, "ffmpeg"))
                self.assertEqual(provider, "elevenlabs")
                self.assertTrue(wav.exists())
                body_text = req.call_args.args[0]
                self.assertEqual(body_text, "Halo")
                edge.assert_not_called()

            with mock.patch.dict("os.environ", env), \
                    mock.patch.object(ditto_server, "_elevenlabs_request", side_effect=RuntimeError("quota")), \
                    mock.patch.object(ditto_server, "synthesize_edge_tts_wav", edge):
                wav, provider = asyncio.run(ditto_server.synthesize_speech_wav("Halo", "id-ID-GadisNeural", work, "ffmpeg"))
                self.assertEqual(provider, "edge-tts")
                self.assertEqual(wav, work / "edge.wav")

    def test_elevenlabs_request_payload(self):
        captured = {}

        class FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return b"pcm"

        def fake_urlopen(req, timeout=None):
            import json

            captured["url"] = req.full_url
            captured["headers"] = {k.lower(): v for k, v in req.header_items()}
            captured["body"] = json.loads(req.data.decode())
            return FakeResp()

        cfg = {"api_key": "k", "voice_id": "voice123", "model_id": "eleven_flash_v2_5", "language_code": "id"}
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            self.assertEqual(ditto_server._elevenlabs_request("Halo", cfg), b"pcm")
        self.assertIn("/text-to-speech/voice123", captured["url"])
        self.assertIn("output_format=pcm_16000", captured["url"])
        self.assertEqual(captured["headers"]["xi-api-key"], "k")
        self.assertEqual(captured["body"], {"text": "Halo", "model_id": "eleven_flash_v2_5", "language_code": "id"})

    def test_elevenlabs_config_voice_settings_and_language(self):
        base = {k: v for k, v in ditto_server.os.environ.items() if not k.startswith("ELEVENLABS_")}
        env = {**base, "ELEVENLABS_API_KEY": "k", "ELEVENLABS_VOICE_ID": "v",
               "ELEVENLABS_MODEL_ID": "eleven_multilingual_v2", "ELEVENLABS_STABILITY": "0.4",
               "ELEVENLABS_SPEED": "1.05", "ELEVENLABS_STYLE": "oops"}
        with mock.patch.dict("os.environ", env, clear=True):
            cfg = ditto_server.elevenlabs_config()
        self.assertEqual(cfg["language_code"], "")  # not supported by multilingual_v2
        self.assertEqual(cfg["voice_settings"], {"stability": 0.4, "speed": 1.05, "use_speaker_boost": True})

    def test_elevenlabs_request_sends_context(self):
        captured = {}

        class FakeResp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return b"pcm"

        def fake_urlopen(req, timeout=None):
            import json
            captured["body"] = json.loads(req.data.decode())
            return FakeResp()

        cfg = {"api_key": "k", "voice_id": "v", "model_id": "eleven_flash_v2_5", "language_code": "id",
               "voice_settings": {"stability": 0.5}}
        with mock.patch("urllib.request.urlopen", fake_urlopen):
            ditto_server._elevenlabs_request("dua", cfg, 5.0, "satu", "tiga")
        self.assertEqual(captured["body"]["previous_text"], "satu")
        self.assertEqual(captured["body"]["next_text"], "tiga")
        self.assertEqual(captured["body"]["voice_settings"], {"stability": 0.5})

    def test_elevenlabs_retries_plain_request_on_400(self):
        import asyncio

        calls = []

        def fake_request(text, cfg, timeout=20.0, previous_text=None, next_text=None):
            calls.append((previous_text, next_text, "voice_settings" in cfg))
            if len(calls) == 1:
                raise RuntimeError("ElevenLabs HTTP 400: unknown field")
            return b"\x00\x00" * 16

        cfg = {"api_key": "k", "voice_id": "v", "model_id": "m", "language_code": "", "voice_settings": {"stability": 0.5}}
        with tempfile.TemporaryDirectory() as td, mock.patch.object(ditto_server, "_elevenlabs_request", fake_request):
            asyncio.run(ditto_server.synthesize_elevenlabs_wav("x", cfg, Path(td), "a", "b"))
        self.assertEqual(calls, [("a", "b", True), (None, None, False)])

    def test_stream_tracker_marks_older_answers_stale(self):
        st = ditto_server.StreamTracker()
        st.observe("tab1", 3)
        self.assertFalse(st.is_stale("tab1", 3))
        st.observe("tab1", 4)
        self.assertTrue(st.is_stale("tab1", 3))
        self.assertFalse(st.is_stale("tab1", 4))
        st.observe("tab1", 2)  # late arrival of an old request does not roll back
        self.assertTrue(st.is_stale("tab1", 2))
        self.assertFalse(st.is_stale("tab2", 1))  # other browsers are independent
        self.assertFalse(st.is_stale(None, 1))
        self.assertFalse(st.is_stale("tab1", None))

    def test_render_skips_when_superseded(self):
        eng = ditto_server.DittoEngine.__new__(ditto_server.DittoEngine)
        eng._gpu_lock = ditto_server.threading.Lock()
        eng.sampling_timesteps = 15
        eng.fade_frames = 4
        eng.max_size = 1024
        eng.sdk = mock.MagicMock()
        with self.assertRaises(ditto_server.SupersededRender):
            eng.render_from_audio_array([0.0] * 16000, Path("/tmp/x.mp4"), should_skip=lambda: True)
        eng.sdk.setup.assert_not_called()

    def test_elevenlabs_timeout_env(self):
        with mock.patch.dict("os.environ", {"ELEVENLABS_TIMEOUT": "3.5"}):
            self.assertEqual(ditto_server.elevenlabs_timeout(), 3.5)
        with mock.patch.dict("os.environ", {"ELEVENLABS_TIMEOUT": "x"}):
            self.assertEqual(ditto_server.elevenlabs_timeout(), 6.0)
        with mock.patch.dict("os.environ", {"ELEVENLABS_TIMEOUT": "0"}):
            self.assertEqual(ditto_server.elevenlabs_timeout(), 1.0)

    def test_trim_wav_silence_keeps_short_pads(self):
        import wave

        import numpy as np

        rate = 16000
        sig = np.zeros(rate * 2, dtype=np.int16)
        sig[rate // 2: rate] = 8000  # 0.5 s of "speech" between 0.5 s and 1.0 s
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "a.wav"
            with wave.open(str(path), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(rate)
                w.writeframes(sig.tobytes())
            ditto_server.trim_wav_silence(path)
            with wave.open(str(path), "rb") as w:
                n = w.getnframes()
            expected = int(0.5 * rate) + int(0.06 * rate) + int(0.12 * rate)
            self.assertAlmostEqual(n, expected, delta=2)
            # missing / silent files are left alone
            self.assertEqual(ditto_server.trim_wav_silence(Path(td) / "missing.wav"), Path(td) / "missing.wav")

    def test_logger_survives_root_logger_reconfiguration(self):
        import io
        import logging

        buf = io.StringIO()
        root = logging.getLogger()
        saved = (root.level, list(root.handlers))
        try:
            with mock.patch.object(sys, "stderr", buf):
                logger = ditto_server.build_logger("nara-ditto-test")
                # Simulate absl/TensorFlow taking over the root logger (as in Colab)
                root.handlers = []
                root.setLevel(logging.WARNING)
                logger.info("/speak done | total=123ms")
                # Building again must not duplicate the handler
                ditto_server.build_logger("nara-ditto-test").info("again")
        finally:
            root.setLevel(saved[0])
            root.handlers = saved[1]
        out = buf.getvalue()
        self.assertIn("INFO /speak done | total=123ms", out)
        self.assertEqual(out.count("again"), 1)

    def test_x264_params_default_and_env_override(self):
        env = {k: v for k, v in ditto_server.os.environ.items() if not k.startswith("DITTO_X264_")}
        with mock.patch.dict("os.environ", env, clear=True):
            self.assertEqual(ditto_server.x264_params(), ["-preset", "veryfast", "-crf", "23"])
        with mock.patch.dict("os.environ", {"DITTO_X264_PRESET": "ultrafast", "DITTO_X264_CRF": "23"}):
            self.assertEqual(ditto_server.x264_params(), ["-preset", "ultrafast", "-crf", "23"])

    def test_install_fast_writer_replaces_ditto_writer(self):
        fake_writer = mock.MagicMock()
        fake_imageio = mock.MagicMock()
        fake_imageio.get_writer.return_value = fake_writer
        spo = mock.MagicMock()
        with mock.patch.dict(sys.modules, {"imageio": fake_imageio}), \
                mock.patch.dict("os.environ", {"DITTO_X264_PRESET": "veryfast", "DITTO_X264_CRF": "20"}):
            ditto_server.install_fast_writer(spo)
            with tempfile.TemporaryDirectory() as td:
                w = spo.VideoWriterByImageIO(str(Path(td) / "out.mp4.tmp.mp4"), fps=25)
                kwargs = fake_imageio.get_writer.call_args.kwargs
                self.assertEqual(kwargs["codec"], "libx264")
                self.assertEqual(kwargs["fps"], 25)
                self.assertEqual(kwargs["ffmpeg_params"], ["-preset", "veryfast", "-crf", "20"])

                import numpy as np
                img = np.zeros((2, 2, 3), dtype=np.uint8)
                img[..., 0] = 7  # B channel in bgr
                w(img, fmt="bgr")
                written = fake_writer.append_data.call_args.args[0]
                self.assertEqual(int(written[0, 0, 2]), 7)  # moved to R position (rgb)
                w(img, fmt="rgb")
                self.assertIs(fake_writer.append_data.call_args.args[0], img)
                w.close()
                fake_writer.close.assert_called_once()


    def test_clip_profile_tracks_photo_and_voice_but_not_api_key(self):
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as td:
            img = Path(td) / "nara.jpg"
            img.write_bytes(b"photo-1")
            engine = SimpleNamespace(source_image=img, max_size=1920, sampling_timesteps=15)
            base_env = {"ELEVENLABS_API_KEY": "k1", "ELEVENLABS_VOICE_ID": "v1"}
            with mock.patch.dict("os.environ", base_env, clear=False):
                p1 = ditto_server.clip_profile(engine)
            with mock.patch.dict("os.environ", {**base_env, "ELEVENLABS_API_KEY": "k2"}, clear=False):
                self.assertEqual(ditto_server.clip_profile(engine), p1)
            with mock.patch.dict("os.environ", {**base_env, "ELEVENLABS_VOICE_ID": "v2"}, clear=False):
                self.assertNotEqual(ditto_server.clip_profile(engine), p1)
            img.write_bytes(b"photo-2")
            with mock.patch.dict("os.environ", base_env, clear=False):
                self.assertNotEqual(ditto_server.clip_profile(engine), p1)
            self.assertEqual(len(p1), 16)


if __name__ == "__main__":
    unittest.main()
