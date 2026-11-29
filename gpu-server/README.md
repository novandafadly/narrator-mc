# Server GPU Nara: Ditto TalkingHead + Edge TTS (`id-ID-GadisNeural`)

Folder ini berisi server talking-head berbasis **[Ditto TalkingHead](https://github.com/antgroup/ditto-talkinghead)** (lisensi **Apache-2.0**) yang langsung kompatibel dengan kontrak API `narrator-mc`:

- `GET /health` → `{ "status": "ok", "engine": "ditto-pytorch|ditto-trt-*", "avatar": "nara_hijab", "gpu": "...", "source_cached": true, "has_idle": true }`
- `POST /speak` → body JSON `{ "text": "...", "voice": "id-ID-GadisNeural", "fps": 25, "emotion": "happy" }` → response `video/mp4` (audio + lip-sync + gerak kepala/ekspresi sinkron, CORS aktif)
- `GET /idle` → video idle loop 4 detik (`nara_idle.mp4`) hasil generate dari foto sumber yang sama (agar transisi *cross-fade* bebas loncatan pose)
- `GET /poster` → gambar poster (`nara_poster.jpg`) berdimensi identik dengan `/speak`

## Optimasi Latensi (`< 3 detik`) yang Sudah Dipasang

1. **Cache identitas wajah saat startup:** `AvatarRegistrar` hanya berjalan sekali pada foto sumber Nara, menghemat ~0,5–1,5 detik di setiap kalimat.
2. **Overlap Edge TTS & GPU:** Ketika `narrator-mc` mengirim kalimat 1, 2, 3 secara paralel ke `POST /speak`, sintesis suara `edge-tts` berjalan paralel sementara GPU dijamin aman dengan *lock*.
3. **Diffusion steps adaptif:** Default `--sampling-timesteps 15` (jauh lebih cepat dari default Ditto 50 dengan kualitas wajah tetap tajam) + muxing FFmpeg *stream-copy* (`-c:v copy -movflags +faststart`, ~30 ms).
4. **Kontrol emosi otomatis:** Tag `[happy]`, `[relaxed]`, `[surprised]`, `[shy]`, `[neutral]` dari `src/nara/persona.json` langsung dipetakan ke indeks emosi Ditto (`3`, `[3, 4]`, `6`, `[3, 4]`, `4`).
5. **Transisi idle ↔ bicara mulus:** Menggunakan `fade_in=4`, `fade_out=4`, `fade_type="s"` agar awal dan akhir setiap kalimat kembali lembut ke pose foto sumber.

---

## Cara Pakai 1: Google Colab (Paling Cepat untuk Uji Coba)

1. Buka [Nara_Ditto_Colab.ipynb](Nara_Ditto_Colab.ipynb) di Google Colab.
2. Aktifkan GPU (`Runtime` → `Change runtime type` → **T4** untuk uji coba gratis, atau **L4 / A100** untuk kecepatan penuh).
3. Jalankan Sel 1–5 berurutan:
   - Unggah 1 foto potret Nara hadap depan yang jelas di Sel 3.
   - Sel 4 otomatis menghasilkan & mengunduh `nara_idle.mp4` dan `nara_poster.jpg` → simpan ke folder `public/avatar/` di repo `narrator-mc`.
   - Sel 5 mencetak URL `https://xxxx.trycloudflare.com`.
4. Di web `narrator-mc`, tempel URL tersebut pada **Panel Operator** kanan atas → klik **Simpan & Cek** → klik **Tes Bicara**.

---

## Cara Pakai 2: GPU Cloud per Jam saat Hari-H (RunPod / Vast.ai — L4 / RTX 4090 / A100)

Untuk acara **17–18 Desember 2026 di Aston Bogor**, GPU Ampere/Ada (RTX 4090 / L4 / A100) dengan TensorRT direkomendasikan agar jeda respon konsisten `< 3 detik`.

```bash
git clone https://github.com/novandafadly/narrator-mc.git
cd narrator-mc/gpu-server

# Letakkan foto potret Nara, misalnya di /workspace/nara.jpg
SOURCE_IMAGE=/workspace/nara.jpg ./start_ditto.sh
```

### Opsional: Aktifkan TensorRT (Kecepatan Maksimal di Ampere/Ada GPU)

Jika memakai GPU RTX 3090 / 4090 / L4 / A100 (Compute Capability ≥ 8.0) dengan `tensorrt==8.6.1`:

```bash
pip install tensorrt==8.6.1 cuda-python polygraphy colored
python3 -c '
from huggingface_hub import snapshot_download
snapshot_download(
    repo_id="digital-avatar/ditto-talkinghead",
    local_dir="./ditto-talkinghead/checkpoints",
    allow_patterns=["ditto_cfg/*", "ditto_trt_Ampere_Plus/**"],
)
'
SOURCE_IMAGE=/workspace/nara.jpg DITTO_BACKEND=trt DITTO_SAMPLING_TIMESTEPS=15 ./start_ditto.sh
```

Jika memakai GPU non-Ampere (seperti T4) tetapi tetap ingin TensorRT, konversi ONNX sekali di awal:

```bash
python3 ./ditto-talkinghead/scripts/cvt_onnx_to_trt.py \
  --onnx_dir ./ditto-talkinghead/checkpoints/ditto_onnx \
  --trt_dir ./ditto-talkinghead/checkpoints/ditto_trt_custom
```

Server akan otomatis mendeteksi `ditto_trt_custom` saat `--backend auto`.

---

## Cara Pakai 3: VM GCP Nyala Otomatis + Alamat HTTPS Tetap (Disarankan untuk Hari-H)

Setelah disiapkan sekali, cukup klik **Start** VM di Google Cloud Console. Server Ditto jalan sendiri dan alamatnya selalu sama, jadi tidak perlu SSH, tmux, atau copy-paste URL `trycloudflare.com` lagi.

Prasyarat: `./start_ditto.sh` sudah pernah berhasil dijalankan manual di VM (dependensi, checkpoint TensorRT, dan `~/cudnn8` sudah ada).

### Langkah 1 — Jadikan IP VM statis & buka port HTTPS (sekali, di Cloud Shell)

Buka **Cloud Shell** (ikon `>_` di kanan atas console) saat VM **sedang menyala**, lalu jalankan satu per satu (sesuaikan nama VM/zona bila berbeda):

```bash
IP=$(gcloud compute instances describe nara-project --zone=asia-southeast1-b --format='get(networkInterfaces[0].accessConfigs[0].natIP)')
```

```bash
gcloud compute addresses create nara-ip --addresses="$IP" --region=asia-southeast1
```

```bash
gcloud compute firewall-rules create allow-nara-https --allow=tcp:80,tcp:443 --target-tags=nara-https
```

```bash
gcloud compute instances add-tags nara-project --zone=asia-southeast1-b --tags=nara-https
```

IP statis yang terpasang di VM yang sedang mati tetap dikenai biaya kecil per jam; hapus (`gcloud compute addresses delete nara-ip --region=asia-southeast1`) setelah acara selesai.

### Langkah 2 — Pasang layanan otomatis (sekali, di SSH VM)

```bash
cd ~/narrator-mc && git pull && cd gpu-server
```

```bash
./setup_gcp_autostart.sh
```

Skrip memasang layanan systemd `nara-ditto` (menjalankan `start_ditto.sh` dengan `DITTO_BACKEND=trt`, `DITTO_MAX_SIZE=1024`, `DITTO_SAMPLING_TIMESTEPS=15`) dan Caddy sebagai HTTPS reverse proxy di `https://<ip-dengan-strip>.sslip.io`. URL tetapnya dicetak di akhir dan disimpan di `~/nara_url.txt`.

### Langkah 3 — Tempel URL sekali di narrator-mc

Tempel URL tetap di **Panel Operator** → **Simpan & Cek**. Selanjutnya cukup Start/Stop VM; tunggu ±2–3 menit setelah Start sampai `/health` siap.

### Perintah berguna (di SSH VM)

- Lihat log server: `journalctl -u nara-ditto -f`
- Waktu per kalimat: `journalctl -u nara-ditto --no-pager | grep -E "ditto stages|/speak done" | tail -12`
- Restart server: `sudo systemctl restart nara-ditto`
- Matikan auto-start: `sudo systemctl disable --now nara-ditto`

---

## Opsional: Suara ElevenLabs (lebih cepat & natural dari Edge TTS)

Server memakai ElevenLabs bila dua variabel ini diisi sebelum `start_ditto.sh` dijalankan; jika kosong, atau ElevenLabs gagal (kuota habis, jaringan, Voice ID salah), server otomatis kembali ke Edge TTS `id-ID-GadisNeural`.

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `ELEVENLABS_API_KEY` | ya | — | API key ElevenLabs (rahasia; jangan di-commit) |
| `ELEVENLABS_VOICE_ID` | ya | — | Voice ID dari *My Voices* |
| `ELEVENLABS_MODEL_ID` | tidak | `eleven_flash_v2_5` | Model latensi rendah, mendukung Bahasa Indonesia |
| `ELEVENLABS_LANGUAGE` | tidak | `id` | Hanya dikirim untuk model v2.5 (Flash/Turbo); model lain menolaknya |
| `ELEVENLABS_STABILITY` | tidak | (bawaan suara) | 0–1. Lebih rendah = lebih ekspresif, lebih tinggi = lebih datar/konsisten |
| `ELEVENLABS_SIMILARITY` | tidak | (bawaan suara) | 0–1. Kemiripan dengan suara aslinya |
| `ELEVENLABS_STYLE` | tidak | (bawaan suara) | 0–1. Penekanan gaya bicara; di atas 0 menambah sedikit latensi |
| `ELEVENLABS_SPEED` | tidak | (bawaan suara) | 0,7–1,2. Kecepatan bicara |
| `ELEVENLABS_TIMEOUT` | tidak | `6` | Detik menunggu ElevenLabs sebelum pindah ke Edge TTS |

Model alternatif: `eleven_turbo_v2_5` (sedikit lebih natural dari Flash, tetap cepat) atau `eleven_multilingual_v2` (paling natural, latensi lebih tinggi).

Supaya intonasi tetap menyambung walau kalimat dirender per potongan, narrator-mc mengirim `previous_text` / `next_text` ke `/speak`, dan server meneruskannya ke ElevenLabs. Keheningan di awal/akhir setiap audio (Edge TTS maupun ElevenLabs) dipangkas agar tidak terdengar sebagai jeda di antara potongan.

Audio diminta langsung sebagai PCM 16 kHz (`output_format=pcm_16000`), jadi tidak ada konversi ffmpeg. `/health` menampilkan `"tts": "elevenlabs"` saat aktif, dan setiap baris log `/speak done` menyebut penyedia suara yang dipakai.

Contoh di pod Runpod (key diketik tanpa tampil di layar, disimpan di Network Volume dengan izin hanya-pemilik):

```bash
read -rsp "ElevenLabs API key: " K && printf 'export ELEVENLABS_API_KEY=%s\n' "$K" > /workspace/.nara_env && unset K && chmod 600 /workspace/.nara_env
```

```bash
echo 'export ELEVENLABS_VOICE_ID=VOICE_ID_ANDA' >> /workspace/.nara_env
```

Lalu `source /workspace/.nara_env` sebelum menjalankan `start_ditto.sh`.

### Menyalakan di Runpod dengan satu perintah

Setelah pod Start (atau pindah mesin), cukup jalankan ini di terminal web pod:

```bash
bash /workspace/narrator-mc/gpu-server/runpod_start.sh
```

Skrip ini memasang `tmux` + `ffmpeg`, menjalankan server di sesi tmux `nara`,
menunggu `/health` siap, lalu mencetak alamat server
`https://<POD_ID>-8000.proxy.runpod.net`. Lihat log dengan `tmux attach -t nara`
(keluar tanpa mematikan server: `Ctrl+B` lalu `D`). Nilai bawaan: `SOURCE_IMAGE=/workspace/nara_hijab-hd.jpg`,
`DITTO_MAX_SIZE=1920`, `DITTO_SAMPLING_TIMESTEPS=15`, backend TensorRT. Semuanya bisa
ditimpa lewat `/workspace/.nara_env`.

Supaya web tersambung sendiri tanpa menempelkan alamat, tambahkan URL pendaftaran dan
token (sama dengan `DITTO_REGISTER_TOKEN` di `deploy/.env`) ke `/workspace/.nara_env`.
Token diketik tanpa tampil di layar:

```bash
echo 'export NARA_REGISTER_URL=https://SITE_ADDRESS_ANDA/ditto-url' >> /workspace/.nara_env
```

```bash
read -rsp "Register token: " T && printf 'export NARA_REGISTER_TOKEN=%s\n' "$T" >> /workspace/.nara_env && unset T && chmod 600 /workspace/.nara_env
```

Skrip lalu mendaftarkan alamat pod ke web, dan mengulanginya setiap 5 menit.

---

## Catatan latensi

- Setiap baris `/speak done` mencatat `queue=…ms`, yaitu waktu menunggu giliran GPU. Bila jawaban lama dipotong pertanyaan baru, potongan jawaban lama yang belum dirender dilewati (respons `204`), karena narrator-mc mengirim `client_id` + `stream_id`.
- Video keluaran memakai x264 `veryfast` + `crf 23` (atur dengan `DITTO_X264_PRESET` / `DITTO_X264_CRF`), sekitar 40% lebih kecil dari crf 18. Ini penting bila GPU jauh dari venue.
- `start_ditto.sh` memasang `ffmpeg` sistem bila belum ada dan memakainya lewat `IMAGEIO_FFMPEG_EXE`, karena ffmpeg di dalam venv di network volume lambat dibuka.
