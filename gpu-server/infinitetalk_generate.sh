#!/usr/bin/env bash
# Buat video MC bicara dari satu foto + satu audio memakai InfiniteTalk.
#
#   bash gpu-server/infinitetalk_generate.sh FOTO.jpg AUDIO.wav NAMA_KELUARAN [quality|fast]
#
# Hasil: $OUT_DIR/NAMA_KELUARAN.mp4 (default $WS/outputs).
#   quality  fp8 quantized, 40 step (default; 24 GB VRAM cukup, paling lambat).
#   fast     FusionX LoRA, 8 step (butuh setup dengan WITH_LORA=1; warna bisa bergeser pada video >1 menit).
#
# Env: PROMPT="deskripsi teks adegan", SIZE=infinitetalk-480|infinitetalk-720,
#      MAX_FRAME_NUM=jumlah frame maksimum (default: dihitung dari durasi audio, 25 fps).
# Audio apa pun (mp3/wav) diubah otomatis ke WAV 16 kHz mono. Upstream membatasi 1000 frame (40 detik)
# kalau --max_frame_num tidak diisi, jadi skrip ini selalu mengisinya.
# Catatan: belum diuji di GPU asli. Render butuh menit sampai jam, bukan real-time.
set -euo pipefail

[ $# -ge 3 ] || { echo "Pakai: $0 FOTO AUDIO NAMA [quality|fast]"; exit 1; }
IMG="$(realpath "$1")"; AUD="$(realpath "$2")"; NAME="$3"; PRESET="${4:-quality}"

WS="${WS:-/workspace}"
IT_DIR="${IT_DIR:-$WS/InfiniteTalk}"
VENV="${VENV:-$WS/infinitetalk-venv}"
OUT_DIR="${OUT_DIR:-$WS/outputs}"
SIZE="${SIZE:-infinitetalk-480}"
PROMPT="${PROMPT:-A presenter looks at the camera and speaks naturally, with subtle head movement and natural facial expressions.}"
W="$IT_DIR/weights"

[ -f "$IMG" ] && [ -f "$AUD" ] || { echo "ERROR: foto atau audio tidak ditemukan."; exit 1; }
[ -d "$W/InfiniteTalk" ] || { echo "ERROR: bobot belum ada. Jalankan infinitetalk_setup.sh dulu."; exit 1; }
mkdir -p "$OUT_DIR"
# shellcheck disable=SC1091
source "$VENV/bin/activate"

JSON="$(mktemp --suffix=.json)"
WAV="$(mktemp --suffix=.wav)"
trap 'rm -f "$JSON" "$WAV"' EXIT
ffmpeg -v error -y -i "$AUD" -ac 1 -ar 16000 "$WAV"
DUR="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$WAV")"
MAX_FRAME_NUM="${MAX_FRAME_NUM:-$(python3 -c "import math,sys;print(math.ceil(float(sys.argv[1])*25)+25)" "$DUR")}"
echo ">>> Audio ${DUR}s, max_frame_num=$MAX_FRAME_NUM"
IMG="$IMG" AUD="$WAV" PROMPT="$PROMPT" python - >"$JSON" <<'PY'
import json, os
print(json.dumps({
    "prompt": os.environ["PROMPT"],
    "cond_video": os.environ["IMG"],
    "cond_audio": {"person1": os.environ["AUD"]},
}))
PY

COMMON=(
  --ckpt_dir "$W/Wan2.1-I2V-14B-480P"
  --wav2vec_dir "$W/chinese-wav2vec2-base"
  --infinitetalk_dir "$W/InfiniteTalk/single/infinitetalk.safetensors"
  --input_json "$JSON"
  --size "$SIZE"
  --mode streaming
  --motion_frame 9
  --num_persistent_param_in_dit 0
  --max_frame_num "$MAX_FRAME_NUM"
)

case "$PRESET" in
  quality)
    EXTRA=(--sample_steps 40 --quant fp8
           --quant_dir "$W/InfiniteTalk/quant_models/infinitetalk_single_fp8.safetensors") ;;
  fast)
    [ -f "$W/Wan2.1_I2V_14B_FusionX_LoRA.safetensors" ] \
      || { echo "ERROR: LoRA belum ada. Setup ulang dengan WITH_LORA=1."; exit 1; }
    EXTRA=(--lora_dir "$W/Wan2.1_I2V_14B_FusionX_LoRA.safetensors" --lora_scale 1.0
           --sample_text_guide_scale 1.0 --sample_audio_guide_scale 2.0
           --sample_steps 8 --sample_shift 2) ;;
  *) echo "ERROR: preset harus quality atau fast."; exit 1 ;;
esac

cd "$IT_DIR"
START=$(date +%s)
python generate_infinitetalk.py "${COMMON[@]}" "${EXTRA[@]}" --save_file "$OUT_DIR/$NAME"
echo ">>> Selesai dalam $(( $(date +%s) - START )) detik: $OUT_DIR/$NAME.mp4"
