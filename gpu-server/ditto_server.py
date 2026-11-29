#!/usr/bin/env python3
"""
Nara Video Avatar Server — Ditto TalkingHead + Edge TTS (id-ID-GadisNeural)
==========================================================================
Exposes the exact HTTP API expected by narrator-mc (VideoAvatarController):
  - GET  /health -> { status, engine, avatar, gpu, sampling_timesteps, source_cached, has_idle, tts }
  - POST /speak  -> JSON { text, voice?, fps?, emotion?, previous_text?, next_text?, client_id?, stream_id? }
                    -> video/mp4 (204 when superseded by a newer answer from the same client)
  - GET  /idle   -> auto-generated seamless idle loop (nara_idle.mp4)
  - GET  /poster -> matched poster image (nara_poster.jpg)

Optimizations for <3s response latency:
  1. Pre-registers and caches Nara's portrait identity (AvatarRegistrar) once at startup.
  2. Runs TTS (ElevenLabs when ELEVENLABS_API_KEY + ELEVENLABS_VOICE_ID are set, else Edge TTS)
     asynchronously before acquiring the GPU inference lock,
     so parallel sentence requests from narrator-mc overlap TTS with GPU rendering.
  3. Uses configurable diffusion steps (--sampling-timesteps, default 15) + fast
     stream-copy FFmpeg muxing (-c:v copy -movflags +faststart).
  4. Applies fade_in/fade_out with fade_type="s" so clips cross-fade smoothly with nara_idle.mp4.
"""

import argparse
import asyncio
import hashlib
import json
import logging
import math
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

LOG_FORMAT = "[%(asctime)s] %(levelname)s %(message)s"
LOG_DATEFMT = "%H:%M:%S"
logging.basicConfig(level=logging.INFO, format=LOG_FORMAT, datefmt=LOG_DATEFMT)


def build_logger(name: str = "nara-ditto") -> logging.Logger:
    """
    Logger with its own stderr handler that does not depend on the root logger.

    In Colab, TensorFlow/MediaPipe (via absl) reconfigure the root logger after import,
    which silently swallowed our INFO lines (/speak done, ditto stages). A dedicated
    handler with propagate=False keeps them visible everywhere.
    """
    logger = logging.getLogger(name)
    if not any(getattr(h, "_nara_handler", False) for h in logger.handlers):
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter(LOG_FORMAT, datefmt=LOG_DATEFMT))
        handler._nara_handler = True  # type: ignore[attr-defined]
        logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return logger


log = build_logger()

# Ditto condition_handler.py emotion index order:
# 0: Angry, 1: Disgust, 2: Fear, 3: Happy, 4: Neutral, 5: Sad, 6: Surprise, 7: Contempt
# Lists like [3, 4] produce a softmax blend (warm subtle smile).
EMOTION_TO_DITTO: Dict[str, Union[int, List[int]]] = {
    "angry": 0,
    "disgust": 1,
    "fear": 2,
    "happy": 3,
    "joy": 3,
    "neutral": 4,
    "relaxed": [3, 4],
    "shy": [3, 4],
    "sad": 5,
    "surprised": 6,
    "surprise": 6,
    "contempt": 7,
}

DEFAULT_VOICE = "id-ID-GadisNeural"


def map_emotion_to_ditto(emotion: Optional[str]) -> Union[int, List[int]]:
    """Maps a Nara persona emotion tag (e.g. 'happy', 'Surprised', 'shy') to Ditto's emo arg."""
    if not emotion:
        return [3, 4]  # warm default MC expression
    key = emotion.strip().lower().strip("[]")
    return EMOTION_TO_DITTO.get(key, 4)


def detect_gpu_info() -> Tuple[str, Optional[Tuple[int, int]]]:
    """Returns (gpu_name, compute_capability_tuple_or_None)."""
    try:
        import torch

        if torch.cuda.is_available():
            name = torch.cuda.get_device_name(0)
            cap = torch.cuda.get_device_capability(0)
            return name, cap
    except Exception:
        pass
    return "CPU", None


def resolve_ditto_backend(
    checkpoints_dir: Path,
    backend: str = "auto",
    compute_capability: Optional[Tuple[int, int]] = None,
    has_tensorrt: Optional[bool] = None,
) -> Tuple[str, Path, Path]:
    """
    Resolves (engine_name, data_root, cfg_pkl) from Ditto's checkpoints directory.

    Priority when backend == 'auto':
      1. ditto_trt_custom (TensorRT built for current GPU via scripts/cvt_onnx_to_trt.py)
      2. ditto_trt_Ampere_Plus (prebuilt TensorRT for Ampere+ GPUs, compute capability >= 8.0)
      3. ditto_pytorch (universal PyTorch weights, works on any CUDA GPU including T4)
    """
    cfg_dir = checkpoints_dir / "ditto_cfg"
    trt_custom = checkpoints_dir / "ditto_trt_custom"
    trt_ampere = checkpoints_dir / "ditto_trt_Ampere_Plus"
    pytorch_dir = checkpoints_dir / "ditto_pytorch"

    trt_cfg = cfg_dir / "v0.4_hubert_cfg_trt.pkl"
    pytorch_cfg = cfg_dir / "v0.4_hubert_cfg_pytorch.pkl"

    if has_tensorrt is None:
        try:
            import tensorrt  # noqa: F401

            has_tensorrt = True
        except Exception:
            has_tensorrt = False

    is_ampere_plus = compute_capability is not None and compute_capability[0] >= 8

    if backend == "pytorch":
        if not pytorch_dir.exists() or not pytorch_cfg.exists():
            raise FileNotFoundError(
                f"PyTorch checkpoints not found at {pytorch_dir} and {pytorch_cfg}"
            )
        return "ditto-pytorch", pytorch_dir, pytorch_cfg

    if backend == "trt":
        if trt_custom.exists() and trt_cfg.exists():
            return "ditto-trt-custom", trt_custom, trt_cfg
        if trt_ampere.exists() and trt_cfg.exists():
            return "ditto-trt-ampere", trt_ampere, trt_cfg
        raise FileNotFoundError(
            f"TensorRT checkpoints not found under {checkpoints_dir}"
        )

    # Auto selection
    if has_tensorrt and trt_cfg.exists():
        if trt_custom.exists() and any(trt_custom.glob("*.engine")):
            return "ditto-trt-custom", trt_custom, trt_cfg
        if is_ampere_plus and trt_ampere.exists() and any(trt_ampere.glob("*.engine")):
            return "ditto-trt-ampere", trt_ampere, trt_cfg

    if pytorch_dir.exists() and pytorch_cfg.exists():
        return "ditto-pytorch", pytorch_dir, pytorch_cfg

    # Fallback even if tensorrt check was inconclusive
    if trt_custom.exists() and trt_cfg.exists():
        return "ditto-trt-custom", trt_custom, trt_cfg
    if trt_ampere.exists() and trt_cfg.exists():
        return "ditto-trt-ampere", trt_ampere, trt_cfg

    raise FileNotFoundError(
        f"No valid Ditto checkpoints found in {checkpoints_dir}. "
        f"Expected ditto_pytorch/ + ditto_cfg/v0.4_hubert_cfg_pytorch.pkl "
        f"or ditto_trt_*/ + ditto_cfg/v0.4_hubert_cfg_trt.pkl."
    )


def wrap_avatar_registrar_with_cache(sdk: Any) -> Dict[tuple, Any]:
    """
    Wraps sdk.avatar_registrar so repeated calls for the same source image + crop settings
    return the cached source_info immediately (cutting ~0.5-1.5s per /speak call).
    """
    original_registrar = sdk.avatar_registrar
    cache: Dict[tuple, Any] = {}

    def cached_registrar(source_path: str, **kwargs: Any) -> Any:
        key = (
            os.path.abspath(source_path),
            kwargs.get("max_dim"),
            kwargs.get("n_frames"),
            kwargs.get("crop_scale"),
            kwargs.get("crop_vx_ratio"),
            kwargs.get("crop_vy_ratio"),
            kwargs.get("crop_flag_do_rot"),
        )
        if key not in cache:
            t0 = time.perf_counter()
            cache[key] = original_registrar(source_path, **kwargs)
            elapsed_ms = int((time.perf_counter() - t0) * 1000)
            log.info("Cached avatar identity for %s in %dms", Path(source_path).name, elapsed_ms)

        # Return a shallow copy of top-level dict + lists so Ditto's in-place smoothing/reads stay safe
        base = cache[key]
        return {
            k: (list(v) if isinstance(v, list) else v)
            for k, v in base.items()
        }

    sdk.avatar_registrar = cached_registrar
    return cache


def x264_params(preset: Optional[str] = None, crf: Optional[str] = None) -> List[str]:
    """
    FFmpeg params for Ditto's intermediate libx264 writer.

    Ditto's default writer uses libx264 preset "medium" + crf 18 on the CPU, which on a
    4-vCPU GPU VM can become a bottleneck. "veryfast" + crf 23 keeps a talking head sharp
    while making each clip ~40% smaller than crf 18, which matters when clips travel from a
    far-away GPU region to the venue. Override with DITTO_X264_PRESET / DITTO_X264_CRF.
    """
    preset = preset or os.environ.get("DITTO_X264_PRESET", "veryfast")
    crf = crf or os.environ.get("DITTO_X264_CRF", "23")
    return ["-preset", str(preset), "-crf", str(crf)]


def install_fast_writer(spo_module: Any) -> None:
    """Replaces Ditto's VideoWriterByImageIO in stream_pipeline_offline with a faster preset."""
    import imageio

    params = x264_params()

    class FastVideoWriter:
        def __init__(self, video_path: str, fps: int = 25, **kwargs: Any) -> None:
            os.makedirs(os.path.dirname(video_path) or ".", exist_ok=True)
            self.writer = imageio.get_writer(
                video_path,
                fps=fps,
                format="mp4",
                codec="libx264",
                quality=None,
                ffmpeg_params=params,
                pixelformat="yuv420p",
                macro_block_size=2,
            )

        def __call__(self, img: Any, fmt: str = "bgr") -> None:
            self.writer.append_data(img[..., ::-1] if fmt == "bgr" else img)

        def close(self) -> None:
            self.writer.close()

    spo_module.VideoWriterByImageIO = FastVideoWriter
    log.info("Ditto writer: libx264 %s", " ".join(params))


def find_ffmpeg() -> str:
    """Returns ffmpeg binary path (system PATH or imageio-ffmpeg fallback)."""
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        raise RuntimeError("ffmpeg not found in PATH and imageio-ffmpeg unavailable") from exc


async def synthesize_edge_tts_wav(
    text: str,
    voice: str,
    work_dir: Path,
    ffmpeg_bin: str,
) -> Path:
    """Synthesizes Indonesian speech via Edge TTS and converts it to 16kHz mono WAV."""
    import edge_tts

    mp3_path = work_dir / "tts.mp3"
    wav_path = work_dir / "tts_16k.wav"

    communicate = edge_tts.Communicate(text=text, voice=voice)
    await communicate.save(str(mp3_path))

    proc = await asyncio.create_subprocess_exec(
        ffmpeg_bin,
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(mp3_path),
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "wav",
        str(wav_path),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr = await proc.communicate()
    if proc.returncode != 0 or not wav_path.exists():
        raise RuntimeError(f"ffmpeg audio conversion failed: {stderr.decode(errors='ignore')}")
    return wav_path


ELEVENLABS_API_URL = "https://api.elevenlabs.io/v1/text-to-speech/{voice_id}?output_format=pcm_16000"


def elevenlabs_config() -> Optional[Dict[str, Any]]:
    """
    Returns the ElevenLabs settings when ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID are set,
    otherwise None (Edge TTS is used).
    """
    api_key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    voice_id = os.environ.get("ELEVENLABS_VOICE_ID", "").strip()
    if not api_key or not voice_id:
        return None
    model_id = os.environ.get("ELEVENLABS_MODEL_ID", "eleven_flash_v2_5").strip() or "eleven_flash_v2_5"
    language = os.environ.get("ELEVENLABS_LANGUAGE", "id").strip()
    # language_code is only accepted by the v2.5 models (Flash / Turbo); others reject it.
    if "v2_5" not in model_id:
        language = ""
    cfg: Dict[str, Any] = {
        "api_key": api_key,
        "voice_id": voice_id,
        "model_id": model_id,
        "language_code": language,
    }
    settings: Dict[str, Any] = {}
    for env_name, key in (
        ("ELEVENLABS_STABILITY", "stability"),
        ("ELEVENLABS_SIMILARITY", "similarity_boost"),
        ("ELEVENLABS_STYLE", "style"),
        ("ELEVENLABS_SPEED", "speed"),
    ):
        raw = os.environ.get(env_name, "").strip()
        if raw:
            try:
                settings[key] = float(raw)
            except ValueError:
                log.warning("Ignoring invalid %s=%r", env_name, raw)
    if settings:
        settings.setdefault("use_speaker_boost", True)
        cfg["voice_settings"] = settings
    return cfg


def clip_profile(engine: Any) -> str:
    """
    Short fingerprint of everything that changes how a clip looks or sounds: the source photo,
    output size, sampling steps, voice and encoder settings. The web app keeps pre-rendered
    clips per profile, so a new pod with the same setup reuses them and a new voice or photo
    does not. The API key is never part of it.
    """
    image_digest = ""
    source = getattr(engine, "source_image", None)
    try:
        if source is not None and Path(source).exists():
            image_digest = hashlib.sha1(Path(source).read_bytes()).hexdigest()
    except OSError:
        image_digest = str(source)
    el = elevenlabs_config() or {}
    parts = {
        "image": image_digest,
        "max_size": getattr(engine, "max_size", None),
        "steps": getattr(engine, "sampling_timesteps", None),
        "tts": "elevenlabs" if el else "edge-tts",
        "edge_voice": DEFAULT_VOICE,
        "voice_id": el.get("voice_id", ""),
        "model_id": el.get("model_id", ""),
        "language_code": el.get("language_code", ""),
        "voice_settings": el.get("voice_settings", {}),
        "x264_preset": os.environ.get("DITTO_X264_PRESET", "veryfast"),
        "x264_crf": os.environ.get("DITTO_X264_CRF", "23"),
    }
    return hashlib.sha1(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:16]


def elevenlabs_timeout() -> float:
    """
    Seconds to wait for ElevenLabs before falling back to Edge TTS (ELEVENLABS_TIMEOUT,
    default 6). A short sentence normally returns in <0.5 s; waiting the old 20 s on a
    stalled request left Nara silent for 20+ seconds on stage.
    """
    try:
        return max(1.0, float(os.environ.get("ELEVENLABS_TIMEOUT", "6")))
    except ValueError:
        return 6.0


def pcm16_to_wav(pcm: bytes, wav_path: Path, sample_rate: int = 16000) -> Path:
    """Wraps raw 16-bit little-endian mono PCM in a WAV container."""
    import wave

    if len(pcm) < 2:
        raise RuntimeError("ElevenLabs returned empty audio")
    with wave.open(str(wav_path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(pcm[: len(pcm) - (len(pcm) % 2)])
    return wav_path


def _elevenlabs_request(
    text: str,
    cfg: Dict[str, Any],
    timeout: float = 20.0,
    previous_text: Optional[str] = None,
    next_text: Optional[str] = None,
) -> bytes:
    import json
    import urllib.error
    import urllib.request

    body: Dict[str, Any] = {"text": text, "model_id": cfg["model_id"]}
    if cfg.get("language_code"):
        body["language_code"] = cfg["language_code"]
    if cfg.get("voice_settings"):
        body["voice_settings"] = cfg["voice_settings"]
    # Neighbouring text keeps intonation continuous across separately rendered chunks.
    if previous_text:
        body["previous_text"] = previous_text[-500:]
    if next_text:
        body["next_text"] = next_text[:500]
    req = urllib.request.Request(
        ELEVENLABS_API_URL.format(voice_id=cfg["voice_id"]),
        data=json.dumps(body).encode("utf-8"),
        headers={
            "xi-api-key": cfg["api_key"],
            "Content-Type": "application/json",
            "Accept": "audio/pcm",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="ignore")[:200]
        raise RuntimeError(f"ElevenLabs HTTP {exc.code}: {detail}") from exc


async def synthesize_elevenlabs_wav(
    text: str,
    cfg: Dict[str, Any],
    work_dir: Path,
    previous_text: Optional[str] = None,
    next_text: Optional[str] = None,
) -> Path:
    """Synthesizes speech with ElevenLabs straight to 16kHz PCM (no ffmpeg conversion needed)."""
    timeout = elevenlabs_timeout()
    try:
        pcm = await asyncio.to_thread(
            _elevenlabs_request, text, cfg, timeout, previous_text, next_text
        )
    except RuntimeError as exc:
        # Some models reject context/settings fields: retry once with the bare request.
        if (previous_text or next_text or cfg.get("voice_settings")) and (
            "HTTP 400" in str(exc) or "HTTP 422" in str(exc)
        ):
            log.warning("ElevenLabs rejected extra fields, retrying plain request: %s", exc)
            bare = {k: v for k, v in cfg.items() if k != "voice_settings"}
            pcm = await asyncio.to_thread(_elevenlabs_request, text, bare, timeout)
        else:
            raise
    return pcm16_to_wav(pcm, work_dir / "tts_16k.wav")


def trim_wav_silence(
    wav_path: Path,
    threshold: float = 0.02,
    lead_pad_s: float = 0.06,
    tail_pad_s: float = 0.12,
) -> Path:
    """
    Trims leading/trailing silence from a 16-bit mono WAV in place.

    TTS engines pad every clip with dead air (Edge TTS adds ~0.5 s at the end). Between
    consecutive video chunks that padding is heard as a pause, so it is cut down to a
    short natural breath (lead/tail pad).
    """
    import wave

    import numpy as np

    try:
        with wave.open(str(wav_path), "rb") as w:
            params = w.getparams()
            if params.sampwidth != 2 or params.nchannels != 1:
                return wav_path
            frames = w.readframes(params.nframes)
    except (wave.Error, OSError):
        return wav_path
    samples = np.frombuffer(frames, dtype="<i2")
    if samples.size == 0:
        return wav_path
    level = np.abs(samples.astype(np.float32)) / 32768.0
    peak = float(level.max())
    if peak <= 0.0:
        return wav_path
    voiced = np.nonzero(level > threshold * peak)[0]
    if voiced.size == 0:
        return wav_path
    rate = params.framerate
    start = max(0, int(voiced[0]) - int(lead_pad_s * rate))
    end = min(samples.size, int(voiced[-1]) + 1 + int(tail_pad_s * rate))
    if start == 0 and end == samples.size:
        return wav_path
    with wave.open(str(wav_path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(samples[start:end].tobytes())
    return wav_path


async def synthesize_speech_wav(
    text: str,
    voice: str,
    work_dir: Path,
    ffmpeg_bin: str,
    previous_text: Optional[str] = None,
    next_text: Optional[str] = None,
) -> Tuple[Path, str]:
    """
    ElevenLabs when configured, Edge TTS otherwise. Any ElevenLabs failure (quota, network,
    bad voice id) falls back to Edge TTS so the live show keeps talking.
    Returns (wav_path, provider_name).
    """
    cfg = elevenlabs_config()
    if cfg is not None:
        try:
            wav = await synthesize_elevenlabs_wav(text, cfg, work_dir, previous_text, next_text)
            return trim_wav_silence(wav), "elevenlabs"
        except Exception as exc:  # noqa: BLE001 - fall back on any provider error
            log.warning("ElevenLabs TTS failed, falling back to Edge TTS: %s", exc)
    wav = await synthesize_edge_tts_wav(text=text, voice=voice, work_dir=work_dir, ffmpeg_bin=ffmpeg_bin)
    return trim_wav_silence(wav), "edge-tts"


def mux_video_and_audio(
    tmp_video_path: str,
    audio_path: str,
    output_mp4_path: str,
    ffmpeg_bin: str,
) -> None:
    """Fast stream-copy mux of Ditto's H.264 video + TTS audio with +faststart for instant browser playback."""
    cmd = [
        ffmpeg_bin,
        "-loglevel",
        "error",
        "-y",
        "-i",
        tmp_video_path,
        "-i",
        audio_path,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "96k",
        "-movflags",
        "+faststart",
        "-shortest",
        output_mp4_path,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg mux failed: {res.stderr.strip()}")


class SupersededRender(Exception):
    """Raised when a queued /speak belongs to an answer the client has already moved past."""


class StreamTracker:
    """
    Remembers the newest answer (stream_id) seen per browser (client_id).

    When the audience asks a new question mid-answer, the browser aborts the old clips, but
    the server would otherwise still render every queued clip of the old answer before the
    new one (observed: ~20 s of GPU queue). Clips from an older stream are skipped instead.
    """

    def __init__(self) -> None:
        self._latest: Dict[str, int] = {}
        self._lock = threading.Lock()

    def observe(self, client_id: Optional[str], stream_id: Optional[int]) -> None:
        if not client_id or stream_id is None:
            return
        with self._lock:
            if stream_id > self._latest.get(client_id, -1):
                self._latest[client_id] = stream_id
            if len(self._latest) > 256:  # bounded memory
                self._latest.pop(next(iter(self._latest)))

    def is_stale(self, client_id: Optional[str], stream_id: Optional[int]) -> bool:
        if not client_id or stream_id is None:
            return False
        with self._lock:
            return self._latest.get(client_id, stream_id) > stream_id


class DittoEngine:
    """Thread-safe wrapper around antgroup/ditto-talkinghead StreamSDK."""

    def __init__(
        self,
        ditto_dir: Path,
        checkpoints_dir: Path,
        source_image: Path,
        avatar_name: str = "nara_hijab",
        backend: str = "auto",
        sampling_timesteps: int = 15,
        max_size: int = 1024,
        fade_frames: int = 4,
        assets_dir: Optional[Path] = None,
    ) -> None:
        self.ditto_dir = ditto_dir.resolve()
        self.checkpoints_dir = checkpoints_dir.resolve()
        self.source_image = source_image.resolve()
        self.avatar_name = avatar_name
        self.sampling_timesteps = sampling_timesteps
        self.max_size = max_size
        self.fade_frames = fade_frames
        self.assets_dir = (assets_dir or (self.ditto_dir / "nara_assets")).resolve()
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        self.idle_video_path = self.assets_dir / "nara_idle.mp4"
        self.poster_image_path = self.assets_dir / "nara_poster.jpg"

        if not self.source_image.exists():
            raise FileNotFoundError(f"Source avatar image not found: {self.source_image}")

        self.ffmpeg_bin = find_ffmpeg()
        self.gpu_name, compute_cap = detect_gpu_info()
        self.engine_name, self.data_root, self.cfg_pkl = resolve_ditto_backend(
            self.checkpoints_dir,
            backend=backend,
            compute_capability=compute_cap,
        )

        # Import Ditto StreamSDK from cloned repository
        if str(self.ditto_dir) not in sys.path:
            sys.path.insert(0, str(self.ditto_dir))

        import stream_pipeline_offline
        from stream_pipeline_offline import StreamSDK

        install_fast_writer(stream_pipeline_offline)

        log.info(
            "Loading Ditto TalkingHead (%s) on %s | data_root=%s | cfg=%s",
            self.engine_name,
            self.gpu_name,
            self.data_root,
            self.cfg_pkl.name,
        )
        t0 = time.perf_counter()
        self.sdk = StreamSDK(str(self.cfg_pkl), str(self.data_root))
        self.source_cache = wrap_avatar_registrar_with_cache(self.sdk)
        self._gpu_lock = threading.Lock()
        log.info("Ditto SDK loaded in %.2fs", time.perf_counter() - t0)

    def render_from_audio_array(
        self,
        audio_16k: Any,
        output_mp4_path: Path,
        audio_wav_path: Optional[Path] = None,
        emotion: Optional[str] = None,
        fade_in: Optional[int] = None,
        fade_out: Optional[int] = None,
        sampling_timesteps: Optional[int] = None,
        should_skip: Optional[Callable[[], bool]] = None,
    ) -> Tuple[int, int]:
        """
        Runs Ditto inference synchronously under the GPU lock.
        If should_skip() is true once the lock is acquired, raises SupersededRender.
        Returns (ditto_ms, mux_ms).
        """
        import numpy as np

        audio_16k = np.asarray(audio_16k, dtype=np.float32)
        num_f = max(8, math.ceil(len(audio_16k) / 16000.0 * 25.0))
        emo = map_emotion_to_ditto(emotion)
        steps = sampling_timesteps or self.sampling_timesteps
        f_in = self.fade_frames if fade_in is None else fade_in
        f_out = self.fade_frames if fade_out is None else fade_out

        # Clamp fade length so short utterances never overlap fade_in + fade_out
        max_fade = max(0, (num_f // 4) - 1)
        f_in = min(f_in, max_fade) if f_in > 0 else -1
        f_out = min(f_out, max_fade) if f_out > 0 else -1

        setup_kwargs: Dict[str, Any] = {
            "max_size": self.max_size,
            "emo": emo,
            "sampling_timesteps": steps,
            "fade_type": "s" if (f_in > 0 or f_out > 0) else "",
        }

        with self._gpu_lock:
            if should_skip is not None and should_skip():
                raise SupersededRender()
            t0 = time.perf_counter()
            self.sdk.setup(str(self.source_image), str(output_mp4_path), **setup_kwargs)
            self.sdk.setup_Nd(N_d=num_f, fade_in=f_in, fade_out=f_out)
            t_setup = time.perf_counter()

            if self.sdk.online_mode:
                chunksize = (3, 5, 2)
                padded = np.concatenate(
                    [np.zeros((chunksize[0] * 640,), dtype=np.float32), audio_16k],
                    axis=0,
                )
                split_len = int(sum(chunksize) * 0.04 * 16000) + 80
                for i in range(0, len(padded), chunksize[1] * 640):
                    chunk = padded[i : i + split_len]
                    if len(chunk) < split_len:
                        chunk = np.pad(chunk, (0, split_len - len(chunk)), mode="constant")
                    self.sdk.run_chunk(chunk, chunksize)
            else:
                aud_feat = self.sdk.wav2feat.wav2feat(audio_16k)
                self.sdk.audio2motion_queue.put(aud_feat)
            t_feat = time.perf_counter()

            self.sdk.close()
            tmp_video_path = self.sdk.tmp_output_path
            t_end = time.perf_counter()
            ditto_ms = int((t_end - t0) * 1000)
            render_s = max(t_end - t_feat, 1e-6)
            log.info(
                "ditto stages | setup=%dms feat=%dms render=%dms | frames=%d (%.1f fps) | audio=%.2fs",
                int((t_setup - t0) * 1000),
                int((t_feat - t_setup) * 1000),
                int(render_s * 1000),
                num_f,
                num_f / render_s,
                len(audio_16k) / 16000.0,
            )

        t_mux = time.perf_counter()
        try:
            if audio_wav_path is not None:
                mux_video_and_audio(
                    tmp_video_path,
                    str(audio_wav_path),
                    str(output_mp4_path),
                    self.ffmpeg_bin,
                )
            else:
                # Silent idle video: copy stream with +faststart
                cmd = [
                    self.ffmpeg_bin,
                    "-loglevel",
                    "error",
                    "-y",
                    "-i",
                    tmp_video_path,
                    "-c:v",
                    "copy",
                    "-an",
                    "-movflags",
                    "+faststart",
                    str(output_mp4_path),
                ]
                res = subprocess.run(cmd, capture_output=True, text=True)
                if res.returncode != 0:
                    raise RuntimeError(f"ffmpeg idle finalize failed: {res.stderr.strip()}")
        finally:
            if os.path.exists(tmp_video_path):
                try:
                    os.remove(tmp_video_path)
                except OSError:
                    pass

        mux_ms = int((time.perf_counter() - t_mux) * 1000)
        return ditto_ms, mux_ms

    def render_from_wav_file(
        self,
        wav_path: Path,
        output_mp4_path: Path,
        emotion: Optional[str] = None,
        should_skip: Optional[Callable[[], bool]] = None,
    ) -> Tuple[int, int]:
        import librosa

        audio_16k, _ = librosa.core.load(str(wav_path), sr=16000)
        return self.render_from_audio_array(
            audio_16k=audio_16k,
            output_mp4_path=output_mp4_path,
            audio_wav_path=wav_path,
            emotion=emotion,
            should_skip=should_skip,
        )

    def generate_idle_and_poster(self, duration_sec: float = 4.0) -> Tuple[Path, Path]:
        """
        Generates a seamless looping silent idle video (nara_idle.mp4) and matched poster
        (nara_poster.jpg) from Nara's source portrait so cross-fade in narrator-mc is pixel-aligned.
        """
        import numpy as np

        log.info("Generating %.1fs seamless idle loop + poster for %s...", duration_sec, self.avatar_name)
        silent_audio = np.zeros(int(duration_sec * 16000), dtype=np.float32)
        ditto_ms, _ = self.render_from_audio_array(
            audio_16k=silent_audio,
            output_mp4_path=self.idle_video_path,
            audio_wav_path=None,
            emotion="relaxed",
            fade_in=8,
            fade_out=8,
        )
        # Extract first frame as exact-dimension JPEG poster
        cmd = [
            self.ffmpeg_bin,
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(self.idle_video_path),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(self.poster_image_path),
        ]
        subprocess.run(cmd, check=True)
        log.info(
            "Idle assets ready in %dms -> %s & %s",
            ditto_ms,
            self.idle_video_path,
            self.poster_image_path,
        )
        return self.idle_video_path, self.poster_image_path

    def warmup(self) -> None:
        """Runs a tiny 0.5s inference pass so CUDA/TRT kernels are warm before the first live question."""
        import numpy as np

        log.info("Running warmup pass...")
        with tempfile.TemporaryDirectory(prefix="nara_warmup_") as td:
            out = Path(td) / "warmup.mp4"
            dummy = np.zeros(8000, dtype=np.float32)
            ditto_ms, _ = self.render_from_audio_array(
                audio_16k=dummy,
                output_mp4_path=out,
                audio_wav_path=None,
                emotion="neutral",
                fade_in=-1,
                fade_out=-1,
            )
            log.info("Warmup complete in %dms", ditto_ms)


def create_app(engine: Any) -> Any:
    """Creates the FastAPI app exposing /health, /speak, /idle, and /poster."""
    from fastapi import Body, FastAPI, HTTPException
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import FileResponse, Response
    from pydantic import BaseModel, Field

    class SpeakRequest(BaseModel):
        text: str = Field(..., min_length=1, max_length=2000)
        voice: str = Field(default=DEFAULT_VOICE)
        fps: int = Field(default=25, ge=10, le=60)
        emotion: Optional[str] = Field(default=None)
        previous_text: Optional[str] = Field(default=None, max_length=2000)
        next_text: Optional[str] = Field(default=None, max_length=2000)
        client_id: Optional[str] = Field(default=None, max_length=64)
        stream_id: Optional[int] = Field(default=None)

    app = FastAPI(title="Nara Ditto TalkingHead Server", version="1.0.0")
    streams = StreamTracker()
    profile = clip_profile(engine)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-TTS-Ms", "X-TTS-Provider", "X-Ditto-Ms", "X-Mux-Ms", "X-Total-Ms", "X-Engine"],
    )

    @app.get("/")
    async def root() -> Dict[str, Any]:
        return {
            "service": "Nara Ditto TalkingHead server",
            "status": "ok",
            "health": "/health",
            "hint": "Tempel alamat ini (tanpa /health) di Panel Operator narrator-mc.",
        }

    @app.get("/health")
    async def health() -> Dict[str, Any]:
        return {
            "status": "ok",
            "engine": engine.engine_name,
            "avatar": engine.avatar_name,
            "gpu": engine.gpu_name,
            "sampling_timesteps": engine.sampling_timesteps,
            "source_cached": len(engine.source_cache) > 0,
            "has_idle": engine.idle_video_path.exists(),
            "tts": "elevenlabs" if elevenlabs_config() else "edge-tts",
            "clip_profile": profile,
        }

    @app.get("/idle")
    async def get_idle() -> FileResponse:
        if not engine.idle_video_path.exists():
            raise HTTPException(status_code=404, detail="nara_idle.mp4 not generated yet")
        return FileResponse(
            path=str(engine.idle_video_path),
            media_type="video/mp4",
            filename="nara_idle.mp4",
        )

    @app.get("/poster")
    async def get_poster() -> FileResponse:
        if not engine.poster_image_path.exists():
            raise HTTPException(status_code=404, detail="nara_poster.jpg not generated yet")
        return FileResponse(
            path=str(engine.poster_image_path),
            media_type="image/jpeg",
            filename="nara_poster.jpg",
        )

    @app.post("/speak")
    async def speak(req: SpeakRequest = Body(...)) -> Response:
        clean_text = req.text.strip()
        if not clean_text:
            raise HTTPException(status_code=400, detail="Text must not be empty")

        voice = (req.voice or DEFAULT_VOICE).strip()
        t_start = time.perf_counter()
        streams.observe(req.client_id, req.stream_id)

        def superseded() -> bool:
            return streams.is_stale(req.client_id, req.stream_id)

        if superseded():
            return Response(status_code=204, headers={"X-Skipped": "superseded"})

        with tempfile.TemporaryDirectory(prefix="nara_speak_") as td:
            work_dir = Path(td)
            t_tts = time.perf_counter()
            try:
                wav_path, tts_provider = await synthesize_speech_wav(
                    text=clean_text,
                    voice=voice,
                    work_dir=work_dir,
                    ffmpeg_bin=engine.ffmpeg_bin,
                    previous_text=(req.previous_text or "").strip() or None,
                    next_text=(req.next_text or "").strip() or None,
                )
            except Exception as exc:
                log.exception("TTS synthesis failed")
                raise HTTPException(status_code=502, detail=f"TTS failed: {exc}") from exc
            tts_ms = int((time.perf_counter() - t_tts) * 1000)

            output_mp4 = work_dir / "speak.mp4"
            try:
                ditto_ms, mux_ms = await asyncio.to_thread(
                    engine.render_from_wav_file,
                    wav_path,
                    output_mp4,
                    req.emotion,
                    superseded,
                )
            except SupersededRender:
                log.info("/speak skipped | superseded by a newer answer | len=%d chars", len(clean_text))
                return Response(status_code=204, headers={"X-Skipped": "superseded"})
            except Exception as exc:
                log.exception("Ditto rendering failed")
                raise HTTPException(status_code=500, detail=f"Ditto render failed: {exc}") from exc

            mp4_bytes = output_mp4.read_bytes()

        total_ms = int((time.perf_counter() - t_start) * 1000)
        log.info(
            "/speak done | total=%dms (tts=%dms %s, queue=%dms, ditto=%dms, mux=%dms) | emo=%s | len=%d chars | %.1f KB",
            total_ms,
            tts_ms,
            tts_provider,
            max(0, total_ms - tts_ms - ditto_ms - mux_ms),
            ditto_ms,
            mux_ms,
            req.emotion or "default",
            len(clean_text),
            len(mp4_bytes) / 1024.0,
        )

        return Response(
            content=mp4_bytes,
            media_type="video/mp4",
            headers={
                "Cache-Control": "no-store",
                "X-Engine": engine.engine_name,
                "X-TTS-Ms": str(tts_ms),
                "X-TTS-Provider": tts_provider,
                "X-Ditto-Ms": str(ditto_ms),
                "X-Mux-Ms": str(mux_ms),
                "X-Total-Ms": str(total_ms),
            },
        )

    return app


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Nara Ditto TalkingHead + Edge TTS Server")
    parser.add_argument(
        "--ditto-dir",
        type=Path,
        default=Path(os.environ.get("DITTO_DIR", "./ditto-talkinghead")),
        help="Path to cloned antgroup/ditto-talkinghead repository",
    )
    parser.add_argument(
        "--checkpoints-dir",
        type=Path,
        default=None,
        help="Path to Ditto checkpoints dir (default: <ditto-dir>/checkpoints)",
    )
    parser.add_argument(
        "--source-image",
        type=Path,
        required=True,
        help="Path to Nara's portrait image (e.g. nara.jpg / nara.png)",
    )
    parser.add_argument(
        "--avatar-name",
        type=str,
        default=os.environ.get("NARA_AVATAR_NAME", "nara_hijab"),
        help="Avatar identifier reported in /health",
    )
    parser.add_argument(
        "--backend",
        choices=["auto", "trt", "pytorch"],
        default=os.environ.get("DITTO_BACKEND", "auto"),
        help="Inference backend: auto (prefers TensorRT if available), trt, or pytorch",
    )
    parser.add_argument(
        "--sampling-timesteps",
        type=int,
        default=int(os.environ.get("DITTO_SAMPLING_TIMESTEPS", "15")),
        help="Diffusion sampling steps (15-20 recommended for <3s latency; default 15)",
    )
    parser.add_argument(
        "--max-size",
        type=int,
        default=int(os.environ.get("DITTO_MAX_SIZE", "1024")),
        help="Max source image dimension in pixels (768-1024 recommended for fast rendering)",
    )
    parser.add_argument(
        "--fade-frames",
        type=int,
        default=4,
        help="Smooth fade-in/fade-out frame count back to source pose (default 4)",
    )
    parser.add_argument(
        "--assets-dir",
        type=Path,
        default=None,
        help="Output folder for generated nara_idle.mp4 and nara_poster.jpg",
    )
    parser.add_argument(
        "--generate-idle",
        action="store_true",
        help="Generate nara_idle.mp4 & nara_poster.jpg at startup before serving",
    )
    parser.add_argument(
        "--generate-idle-only",
        action="store_true",
        help="Generate nara_idle.mp4 & nara_poster.jpg and exit without starting HTTP server",
    )
    parser.add_argument("--skip-warmup", action="store_true", help="Skip CUDA warmup pass")
    parser.add_argument("--host", type=str, default="0.0.0.0")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8000")))
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    checkpoints_dir = args.checkpoints_dir or (args.ditto_dir / "checkpoints")

    engine = DittoEngine(
        ditto_dir=args.ditto_dir,
        checkpoints_dir=checkpoints_dir,
        source_image=args.source_image,
        avatar_name=args.avatar_name,
        backend=args.backend,
        sampling_timesteps=args.sampling_timesteps,
        max_size=args.max_size,
        fade_frames=args.fade_frames,
        assets_dir=args.assets_dir,
    )

    if args.generate_idle_only:
        engine.generate_idle_and_poster()
        return

    if args.generate_idle or not engine.idle_video_path.exists():
        engine.generate_idle_and_poster()
    elif not args.skip_warmup:
        engine.warmup()

    import uvicorn

    app = create_app(engine)
    log.info("Starting Nara Ditto server on http://%s:%d", args.host, args.port)
    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
