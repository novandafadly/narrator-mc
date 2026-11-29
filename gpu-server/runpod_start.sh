#!/usr/bin/env bash
# Satu perintah untuk menyalakan server Nara Ditto di pod Runpod (setelah pod Start / pindah mesin).
#
#   bash /workspace/narrator-mc/gpu-server/runpod_start.sh
#
# Yang dilakukan:
#   1. Pasang tmux + ffmpeg (disk pod direset setiap pod start).
#   2. Jalankan start_ditto.sh di sesi tmux "nara" (log: tmux attach -t nara).
#   3. Tunggu /health siap, cetak alamat server.
#   4. Bila NARA_REGISTER_URL + NARA_REGISTER_TOKEN ada di /workspace/.nara_env, daftarkan
#      alamat itu ke web Nara (sambung otomatis) dan ulangi tiap 5 menit.
set -euo pipefail

WS="${WORKSPACE:-/workspace}"
REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$WS/.nara_env"
SESSION="nara"
PORT="${PORT:-8000}"

if [ -f "$ENV_FILE" ]; then
  # shellcheck disable=SC1090
  source "$ENV_FILE"
fi

SOURCE_IMAGE="${SOURCE_IMAGE:-$WS/nara_hijab-hd.jpg}"
DITTO_MAX_SIZE="${DITTO_MAX_SIZE:-1920}"
DITTO_SAMPLING_TIMESTEPS="${DITTO_SAMPLING_TIMESTEPS:-15}"

if [ -n "${RUNPOD_POD_ID:-}" ]; then
  PUBLIC_URL="https://${RUNPOD_POD_ID}-${PORT}.proxy.runpod.net"
else
  PUBLIC_URL="${PUBLIC_URL:-}"
fi

echo ">>> Memasang tmux + ffmpeg..."
if ! command -v tmux >/dev/null 2>&1 || ! command -v ffmpeg >/dev/null 2>&1; then
  apt-get update -qq && apt-get install -y -qq tmux ffmpeg >/dev/null
fi

if tmux has-session -t "$SESSION" 2>/dev/null; then
  echo ">>> Sesi tmux '$SESSION' sudah ada; server tidak dijalankan ulang."
else
  echo ">>> Menjalankan server Ditto di tmux '$SESSION'..."
  tmux new-session -d -s "$SESSION" bash -lc "
    [ -f '$ENV_FILE' ] && source '$ENV_FILE'
    source '$WS/venv/bin/activate'
    cd '$REPO_DIR/gpu-server'
    IMAGEIO_FFMPEG_EXE=\$(command -v ffmpeg) CUDNN8_DIR='$WS/cudnn8' \
    SOURCE_IMAGE='$SOURCE_IMAGE' DITTO_BACKEND=trt DITTO_MAX_SIZE='$DITTO_MAX_SIZE' \
    DITTO_SAMPLING_TIMESTEPS='$DITTO_SAMPLING_TIMESTEPS' ENABLE_TUNNEL=false PORT='$PORT' \
    SKIP_PIP_INSTALL='${SKIP_PIP_INSTALL:-false}' ./start_ditto.sh
    echo 'Server berhenti. Tekan Enter untuk menutup.'; read
  "
fi

echo ">>> Menunggu server siap (bisa 1-3 menit)..."
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 4
done
if [ -z "${READY:-}" ]; then
  echo "ERROR: server belum menjawab /health. Lihat log: tmux attach -t $SESSION"
  exit 1
fi

register() {
  curl -fsS -m 15 -X POST "$NARA_REGISTER_URL" \
    -H "Authorization: Bearer $NARA_REGISTER_TOKEN" \
    -H "Content-Type: application/json" \
    -d "{\"url\": \"$PUBLIC_URL\"}" >/dev/null
}

if [ -n "${NARA_REGISTER_URL:-}" ] && [ -n "${NARA_REGISTER_TOKEN:-}" ] && [ -n "$PUBLIC_URL" ]; then
  if register; then
    echo ">>> Alamat terdaftar di web Nara (sambung otomatis)."
  else
    echo "PERINGATAN: gagal mendaftarkan alamat ke $NARA_REGISTER_URL (cek token)."
  fi
  # Daftar ulang tiap 5 menit (mis. setelah web di-deploy ulang). Token dibaca dari file env,
  # tidak ditaruh di argumen proses.
  if ! pgrep -f "nara-register-loop" >/dev/null 2>&1; then
    nohup bash -c 'source "$1"; while sleep 300; do
      curl -fsS -m 15 -X POST "$NARA_REGISTER_URL" \
        -H "Authorization: Bearer $NARA_REGISTER_TOKEN" -H "Content-Type: application/json" \
        -d "{\"url\": \"$2\"}" >/dev/null || true
    done' nara-register-loop "$ENV_FILE" "$PUBLIC_URL" >/dev/null 2>&1 &
  fi
fi

echo "============================================================"
echo "  Server Nara siap: ${PUBLIC_URL:-http://127.0.0.1:$PORT}"
echo "  Cek: ${PUBLIC_URL:-http://127.0.0.1:$PORT}/health"
echo "  Log server: tmux attach -t $SESSION   (keluar: Ctrl+B lalu D)"
echo "============================================================"
