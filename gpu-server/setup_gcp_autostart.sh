#!/usr/bin/env bash
# Pasang server Nara Ditto sebagai layanan otomatis di VM GCP, dengan alamat HTTPS tetap.
#
# Setelah dijalankan sekali:
#   - server Ditto (start_ditto.sh) otomatis jalan setiap VM dinyalakan (systemd: nara-ditto)
#   - Caddy melayani https://<ip-dengan-strip>.sslip.io dengan sertifikat Let's Encrypt gratis
#   - alamat itu TIDAK berubah selama IP eksternal VM statis (lihat gpu-server/README.md)
#
# Pakai (di dalam VM, dari folder gpu-server):
#   ./setup_gcp_autostart.sh
#
# Opsional (env):
#   SOURCE_IMAGE=~/nara_hijab-hd.jpg   DITTO_BACKEND=trt   DITTO_MAX_SIZE=1024
#   DITTO_SAMPLING_TIMESTEPS=15        PORT=8000
#   EXTERNAL_IP=1.2.3.4                (default: dibaca dari metadata server GCP)
#   NARA_HOSTNAME=nara.contoh.com      (default: <ip-dengan-strip>.sslip.io)
#   DRY_RUN=true                       (hanya tampilkan file yang akan dibuat)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_HOME="$(getent passwd "$RUN_USER" | cut -d: -f6)"
SOURCE_IMAGE="${SOURCE_IMAGE:-$RUN_HOME/nara_hijab-hd.jpg}"
DITTO_BACKEND="${DITTO_BACKEND:-trt}"
DITTO_MAX_SIZE="${DITTO_MAX_SIZE:-1024}"
DITTO_SAMPLING_TIMESTEPS="${DITTO_SAMPLING_TIMESTEPS:-15}"
PORT="${PORT:-8000}"
DRY_RUN="${DRY_RUN:-false}"
SERVICE_NAME="nara-ditto"

if [ -z "${EXTERNAL_IP:-}" ]; then
  EXTERNAL_IP="$(curl -fsS -H 'Metadata-Flavor: Google' \
    http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip \
    2>/dev/null || true)"
fi
if [ -z "$EXTERNAL_IP" ] && [ -z "${NARA_HOSTNAME:-}" ]; then
  echo "ERROR: IP eksternal VM tidak terbaca. Set EXTERNAL_IP=... atau NARA_HOSTNAME=..."
  exit 1
fi
NARA_HOSTNAME="${NARA_HOSTNAME:-$(echo "$EXTERNAL_IP" | tr '.' '-').sslip.io}"
NARA_URL="https://$NARA_HOSTNAME"

render_service() {
  cat <<EOF
[Unit]
Description=Nara Ditto TalkingHead server (narrator-mc)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$SCRIPT_DIR
Environment=HOME=$RUN_HOME
Environment=PATH=$RUN_HOME/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=PYTHONUNBUFFERED=1
Environment=SOURCE_IMAGE=$SOURCE_IMAGE
Environment=DITTO_BACKEND=$DITTO_BACKEND
Environment=DITTO_MAX_SIZE=$DITTO_MAX_SIZE
Environment=DITTO_SAMPLING_TIMESTEPS=$DITTO_SAMPLING_TIMESTEPS
Environment=PORT=$PORT
Environment=ENABLE_TUNNEL=false
Environment=SKIP_PIP_INSTALL=true
# Tunggu driver NVIDIA siap setelah boot (gagal = coba lagi lewat Restart)
ExecStartPre=/bin/sh -c 'nvidia-smi -L'
ExecStart=$SCRIPT_DIR/start_ditto.sh
Restart=on-failure
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF
}

render_caddyfile() {
  cat <<EOF
$NARA_HOSTNAME {
	reverse_proxy 127.0.0.1:$PORT
}
EOF
}

if [ "$DRY_RUN" = "true" ]; then
  echo "### /etc/systemd/system/$SERVICE_NAME.service"
  render_service
  echo "### /etc/caddy/Caddyfile"
  render_caddyfile
  echo "### URL: $NARA_URL"
  exit 0
fi

if [ ! -f "$SOURCE_IMAGE" ]; then
  echo "ERROR: foto Nara tidak ditemukan: $SOURCE_IMAGE (set SOURCE_IMAGE=...)"
  exit 1
fi
if [ ! -d "$SCRIPT_DIR/ditto-talkinghead/checkpoints" ]; then
  echo "ERROR: checkpoint Ditto belum ada. Jalankan ./start_ditto.sh sekali secara manual dulu."
  exit 1
fi

SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"

if ! command -v caddy >/dev/null 2>&1; then
  echo ">>> Memasang Caddy (reverse proxy HTTPS otomatis)..."
  $SUDO apt-get update -qq
  $SUDO apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gnupg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | $SUDO gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    | $SUDO tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  $SUDO apt-get update -qq
  $SUDO apt-get install -y -qq caddy
fi

echo ">>> Mematikan tunnel/server lama yang dijalankan manual (jika ada)..."
pkill -f "cloudflared tunnel --url http://127.0.0.1:$PORT" 2>/dev/null || true
pkill -f "ditto_server.py" 2>/dev/null || true

echo ">>> Menulis layanan systemd $SERVICE_NAME ..."
render_service | $SUDO tee "/etc/systemd/system/$SERVICE_NAME.service" >/dev/null
$SUDO systemctl daemon-reload
$SUDO systemctl enable "$SERVICE_NAME" >/dev/null
$SUDO systemctl restart "$SERVICE_NAME"

echo ">>> Menulis /etc/caddy/Caddyfile untuk $NARA_HOSTNAME ..."
render_caddyfile | $SUDO tee /etc/caddy/Caddyfile >/dev/null
$SUDO systemctl enable caddy >/dev/null
$SUDO systemctl restart caddy

echo "$NARA_URL" > "$RUN_HOME/nara_url.txt"

echo "============================================================"
echo "  URL TETAP SERVER NARA: $NARA_URL"
echo "  Tempel sekali di Panel Operator narrator-mc (Simpan & Cek)."
echo "  Server butuh ±2-3 menit setelah VM menyala sebelum /health siap."
echo "  Log server : journalctl -u $SERVICE_NAME -f"
echo "  Cek health : curl -s $NARA_URL/health"
echo "============================================================"
