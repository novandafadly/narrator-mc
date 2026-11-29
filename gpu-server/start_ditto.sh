#!/usr/bin/env bash
# Launcher satu perintah untuk menjalankan Ditto TalkingHead + Edge TTS + Cloudflare Tunnel
# di GPU cloud (RunPod / Vast.ai / Ubuntu GPU VM).
#
# Contoh pakai:
#   SOURCE_IMAGE=/workspace/nara.jpg ./start_ditto.sh
#
# Opsional:
#   DITTO_BACKEND=auto|trt|pytorch  (default: auto)
#   DITTO_SAMPLING_TIMESTEPS=15     (10-15 untuk latensi rendah; lebih kecil = lebih cepat)
#   DITTO_MAX_SIZE=1024             (sisi terpanjang video keluaran; 720 jauh lebih cepat)
#   ENABLE_TUNNEL=true|false        (default: true — ekspos https://xxxx.trycloudflare.com)
#   SKIP_PIP_INSTALL=true           (lewati pip install saat start; dipakai layanan systemd)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DITTO_DIR="${DITTO_DIR:-$SCRIPT_DIR/ditto-talkinghead}"
SOURCE_IMAGE="${SOURCE_IMAGE:-}"
DITTO_BACKEND="${DITTO_BACKEND:-auto}"
DITTO_SAMPLING_TIMESTEPS="${DITTO_SAMPLING_TIMESTEPS:-15}"
DITTO_MAX_SIZE="${DITTO_MAX_SIZE:-1024}"
PORT="${PORT:-8000}"
ENABLE_TUNNEL="${ENABLE_TUNNEL:-true}"
SKIP_PIP_INSTALL="${SKIP_PIP_INSTALL:-false}"
# TensorRT 8.6.1 butuh cuDNN 8 (libcudnn.so.8), sedangkan PyTorch baru memakai cuDNN 9.
# Pasang cuDNN 8 terpisah agar tidak mengganggu PyTorch:
#   pip install --no-deps --target "$HOME/cudnn8" nvidia-cudnn-cu12==8.9.7.29
CUDNN8_DIR="${CUDNN8_DIR:-$HOME/cudnn8}"
if [ -d "$CUDNN8_DIR/nvidia/cudnn/lib" ]; then
  export LD_LIBRARY_PATH="$CUDNN8_DIR/nvidia/cudnn/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
fi

if [ -z "$SOURCE_IMAGE" ] || [ ! -f "$SOURCE_IMAGE" ]; then
  echo "ERROR: Set SOURCE_IMAGE ke path foto potret Nara (mis. SOURCE_IMAGE=/workspace/nara.jpg $0)"
  exit 1
fi

if [ ! -d "$DITTO_DIR" ]; then
  echo ">>> Cloning antgroup/ditto-talkinghead ke $DITTO_DIR ..."
  git clone --depth 1 https://github.com/antgroup/ditto-talkinghead.git "$DITTO_DIR"
fi

# Paket sistem yang sering belum ada di VM Ubuntu polos (mis. GCP Deep Learning VM):
# - libGL/libglib untuk OpenCV (cv2), libEGL/libGLESv2 untuk MediaPipe
# - header Python + compiler untuk modul Cython Ditto (pyximport -> blend_images_cy)
PY_INC="$(python3 -c 'import sysconfig; print(sysconfig.get_paths()["include"])' 2>/dev/null || true)"
APT_PKGS=""
if command -v ldconfig >/dev/null 2>&1; then
  ldconfig -p | grep -q 'libGL\.so\.1' || APT_PKGS="$APT_PKGS libgl1 libglib2.0-0"
  # MediaPipe Tasks (FaceLandmarker) memuat libEGL/libGLESv2 walau berjalan di CPU
  ldconfig -p | grep -q 'libEGL\.so\.1' || APT_PKGS="$APT_PKGS libegl1"
  ldconfig -p | grep -q 'libGLESv2\.so\.2' || APT_PKGS="$APT_PKGS libgles2"
fi
if [ -n "$PY_INC" ] && [ ! -f "$PY_INC/Python.h" ]; then
  APT_PKGS="$APT_PKGS python3-dev"
fi
if ! command -v gcc >/dev/null 2>&1; then
  APT_PKGS="$APT_PKGS build-essential"
fi
# System ffmpeg on the local disk: the imageio-ffmpeg binary inside a venv on a network
# volume (Runpod /workspace) is slow to start for every clip (~0.5 s per mux).
if ! command -v ffmpeg >/dev/null 2>&1; then
  APT_PKGS="$APT_PKGS ffmpeg"
fi
if [ -n "$APT_PKGS" ] && command -v apt-get >/dev/null 2>&1; then
  echo ">>> Memasang paket sistem:$APT_PKGS ..."
  SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
  $SUDO apt-get update -qq && $SUDO apt-get install -y -qq $APT_PKGS \
    || echo "PERINGATAN: gagal memasang paket; jalankan manual: sudo apt-get install -y$APT_PKGS"
fi

if [ "$SKIP_PIP_INSTALL" != "true" ]; then
  if command -v ffmpeg >/dev/null 2>&1 && [ -z "${IMAGEIO_FFMPEG_EXE:-}" ]; then
  export IMAGEIO_FFMPEG_EXE="$(command -v ffmpeg)"
fi

echo ">>> Memastikan dependensi Python terpasang..."
  pip install -q -r "$SCRIPT_DIR/requirements.txt"
fi

if ! python3 -c "import torch" >/dev/null 2>&1; then
  echo "ERROR: PyTorch tidak ditemukan untuk $(command -v python3) ($(python3 --version 2>&1))."
  echo "       Pakai interpreter yang punya torch, mis.: PATH=/path/ke/python-dengan-torch/bin:\$PATH $0"
  exit 1
fi

CKPT_DIR="$DITTO_DIR/checkpoints"
if [ ! -d "$CKPT_DIR/ditto_pytorch" ] && [ ! -d "$CKPT_DIR/ditto_trt_Ampere_Plus" ]; then
  echo ">>> Mengunduh checkpoint Ditto PyTorch + config dari HuggingFace..."
  python3 - "$CKPT_DIR" <<'PY'
import sys
from huggingface_hub import snapshot_download

ckpt_dir = sys.argv[1]
snapshot_download(
    repo_id="digital-avatar/ditto-talkinghead",
    local_dir=ckpt_dir,
    allow_patterns=["ditto_cfg/*", "ditto_pytorch/**"],
)
print("Download selesai:", ckpt_dir)
PY
fi

if [ "$ENABLE_TUNNEL" = "true" ]; then
  CF_BIN="$(command -v cloudflared || true)"
  if [ -z "$CF_BIN" ] && [ -x "$SCRIPT_DIR/cloudflared" ]; then
    CF_BIN="$SCRIPT_DIR/cloudflared"
  fi
  if [ -z "$CF_BIN" ]; then
    echo ">>> Mengunduh cloudflared ke $SCRIPT_DIR/cloudflared ..."
    curl -fL --retry 3 -o "$SCRIPT_DIR/cloudflared.tmp" \
      https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
    chmod +x "$SCRIPT_DIR/cloudflared.tmp"
    mv -f "$SCRIPT_DIR/cloudflared.tmp" "$SCRIPT_DIR/cloudflared"
    CF_BIN="$SCRIPT_DIR/cloudflared"
  fi
  # Matikan tunnel lama dari run sebelumnya (mis. setelah server crash)
  pkill -f "cloudflared tunnel --url http://127.0.0.1:$PORT" 2>/dev/null || true
  rm -f /tmp/nara_cloudflared.log
  echo ">>> Menjalankan Cloudflare Tunnel ke http://127.0.0.1:$PORT ..."
  "$CF_BIN" tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate > /tmp/nara_cloudflared.log 2>&1 &
  CF_PID=$!
  trap 'kill $CF_PID 2>/dev/null || true' EXIT INT TERM

  for _ in $(seq 1 25); do
    URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' /tmp/nara_cloudflared.log | head -1 || true)"
    if [ -n "$URL" ]; then
      echo "============================================================"
      echo "  NARA DITTO HTTPS URL: $URL"
      echo "  Tempel URL ini di Panel Operator kanan atas narrator-mc!"
      echo "  Unduh idle video: $URL/idle  |  poster: $URL/poster"
      echo "============================================================"
      break
    fi
    sleep 1
  done
fi

# Tanpa `exec` agar trap di atas tetap mematikan tunnel saat server berhenti/crash
python3 "$SCRIPT_DIR/ditto_server.py" \
  --ditto-dir "$DITTO_DIR" \
  --source-image "$SOURCE_IMAGE" \
  --backend "$DITTO_BACKEND" \
  --sampling-timesteps "$DITTO_SAMPLING_TIMESTEPS" \
  --max-size "$DITTO_MAX_SIZE" \
  --generate-idle \
  --port "$PORT"
