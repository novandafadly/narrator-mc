#!/usr/bin/env bash
# Pasang InfiniteTalk (MeiGen-AI, Apache-2.0) di pod RunPod: clone dari GitHub, venv, dependensi, bobot model.
#
#   bash gpu-server/infinitetalk_setup.sh
#
# Opsional (env):
#   WS=/workspace                  Folder volume persisten (default /workspace).
#   WITH_LORA=1                    Unduh juga FusionX LoRA untuk mode cepat (8 step).
#   SKIP_FLASH_ATTN=1              Lewati flash-attn (build bisa 10-30 menit; tanpa ini lebih lambat).
#   HF_TOKEN=...                   Token Hugging Face bila terkena rate limit. Jangan ditaruh di repo.
#
# Butuh: GPU NVIDIA, Python 3.10, sekitar 120 GB disk kosong di $WS. Skrip idempotent: aman diulang.
# Catatan: skrip ini belum diuji di GPU asli. Jalankan, lalu cek keluarannya.
set -euo pipefail

WS="${WS:-/workspace}"
IT_DIR="${IT_DIR:-$WS/InfiniteTalk}"
VENV="${VENV:-$WS/infinitetalk-venv}"
WEIGHTS="$IT_DIR/weights"

command -v nvidia-smi >/dev/null 2>&1 || { echo "ERROR: nvidia-smi tidak ada. Jalankan di pod GPU."; exit 1; }
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader

FREE_GB=$(df -BG --output=avail "$WS" | tail -1 | tr -dc '0-9')
if [ "$FREE_GB" -lt 120 ]; then
  echo "ERROR: disk kosong di $WS hanya ${FREE_GB} GB. Butuh sekitar 120 GB (bobot model besar)."
  exit 1
fi

echo ">>> Paket sistem (ffmpeg, git)..."
if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v git >/dev/null 2>&1; then
  apt-get update -qq && apt-get install -y -qq ffmpeg git >/dev/null
fi

echo ">>> Clone InfiniteTalk..."
if [ ! -d "$IT_DIR/.git" ]; then
  git clone --depth 1 https://github.com/MeiGen-AI/InfiniteTalk.git "$IT_DIR"
else
  echo "    sudah ada: $IT_DIR"
fi

echo ">>> Virtualenv (Python 3.10) di $VENV..."
PY="$(command -v python3.10 || true)"
[ -n "$PY" ] || { echo "ERROR: python3.10 tidak ditemukan (README upstream memakai 3.10)."; exit 1; }
if [ ! -f "$VENV/bin/activate" ]; then
  rm -rf "$VENV"
  apt-get update -qq && apt-get install -y -qq python3.10-venv >/dev/null
  "$PY" -m venv "$VENV"
fi
# shellcheck disable=SC1091
source "$VENV/bin/activate"
pip install -q -U pip wheel setuptools

if ! python -c "import torch" >/dev/null 2>&1; then
  echo ">>> PyTorch 2.4.1 + xformers (CUDA 12.1)..."
  pip install torch==2.4.1 torchvision==0.19.1 torchaudio==2.4.1 --index-url https://download.pytorch.org/whl/cu121
  pip install -U xformers==0.0.28 --index-url https://download.pytorch.org/whl/cu121
fi

if [ "${SKIP_FLASH_ATTN:-0}" != "1" ] && ! python -c "import flash_attn" >/dev/null 2>&1; then
  echo ">>> flash-attn (lama, build dari sumber)..."
  pip install "misaki[en]" ninja psutil packaging
  pip install flash_attn==2.7.4.post1 --no-build-isolation \
    || echo "PERINGATAN: flash-attn gagal. Lanjut tanpa; hasil lebih lambat."
fi

echo ">>> Dependensi InfiniteTalk..."
pip install -r "$IT_DIR/requirements.txt"
pip install librosa "huggingface_hub>=0.24"

echo ">>> Bobot model ke $WEIGHTS (besar, bisa puluhan menit)..."
mkdir -p "$WEIGHTS"
WEIGHTS="$WEIGHTS" WITH_LORA="${WITH_LORA:-0}" python - <<'PY'
import os
from huggingface_hub import snapshot_download, hf_hub_download

w = os.environ["WEIGHTS"]

def done(path):
    return os.path.exists(os.path.join(w, path))

if not done("Wan2.1-I2V-14B-480P/.complete"):
    snapshot_download("Wan-AI/Wan2.1-I2V-14B-480P", local_dir=f"{w}/Wan2.1-I2V-14B-480P")
    open(f"{w}/Wan2.1-I2V-14B-480P/.complete", "w").close()

if not done("chinese-wav2vec2-base/.complete"):
    snapshot_download("TencentGameMate/chinese-wav2vec2-base", local_dir=f"{w}/chinese-wav2vec2-base")
    hf_hub_download("TencentGameMate/chinese-wav2vec2-base", "model.safetensors",
                    revision="refs/pr/1", local_dir=f"{w}/chinese-wav2vec2-base")
    open(f"{w}/chinese-wav2vec2-base/.complete", "w").close()

if not done("InfiniteTalk/.complete"):
    snapshot_download("MeiGen-AI/InfiniteTalk", local_dir=f"{w}/InfiniteTalk")
    open(f"{w}/InfiniteTalk/.complete", "w").close()

if os.environ.get("WITH_LORA") == "1" and not done("Wan2.1_I2V_14B_FusionX_LoRA.safetensors"):
    hf_hub_download("vrgamedevgirl84/Wan14BT2VFusioniX",
                    "FusionX_LoRa/Wan2.1_I2V_14B_FusionX_LoRA.safetensors", local_dir=f"{w}/_lora")
    os.replace(f"{w}/_lora/FusionX_LoRa/Wan2.1_I2V_14B_FusionX_LoRA.safetensors",
               f"{w}/Wan2.1_I2V_14B_FusionX_LoRA.safetensors")
PY

echo ">>> Cek akhir..."
python -c "import torch;print('torch', torch.__version__, 'cuda', torch.cuda.is_available())"
ls "$WEIGHTS" "$WEIGHTS/InfiniteTalk/quant_models" 2>/dev/null | head -30
echo "============================================================"
echo "  Selesai. Tes: bash $(dirname "$0")/infinitetalk_generate.sh FOTO.jpg AUDIO.wav hasil"
echo "============================================================"
