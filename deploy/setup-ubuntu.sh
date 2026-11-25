#!/usr/bin/env bash
# =====================================================================
# VPEL IT Asset Manager - Ubuntu server setup (run ONCE, as root/sudo)
#   sudo bash setup-ubuntu.sh
# App code must already be at /opt/itasset (backend/ + frontend/)
# =====================================================================
set -euo pipefail

APP_DIR=/opt/itasset
APP_USER=itasset
NODE_MAJOR=20
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

[[ $EUID -eq 0 ]] || { echo "Run with sudo: sudo bash setup-ubuntu.sh"; exit 1; }

echo "==> 1/8 Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg nginx ufw

echo "==> 2/8 Node.js ${NODE_MAJOR}"
if ! command -v node >/dev/null || [[ "$(node -v | cut -c2- | cut -d. -f1)" -lt 18 ]]; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  apt-get update -qq && apt-get install -y -qq nodejs
fi
node -v

echo "==> 3/8 Service user + folders"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER"
mkdir -p "$APP_DIR/backend/uploads"
[[ -f "$APP_DIR/backend/server.js" ]] || { echo "ERROR: $APP_DIR/backend/server.js missing - upload the code first"; exit 1; }
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 "$APP_DIR/backend/.env" 2>/dev/null || echo "   NOTE: backend/.env not found yet - create it before starting"

echo "==> 4/8 npm install (production)"
cd "$APP_DIR/backend"
sudo -u "$APP_USER" npm install --omit=dev --no-audit --no-fund

echo "==> 5/8 systemd service"
install -m 644 "$HERE/itasset.service" /etc/systemd/system/itasset.service
systemctl daemon-reload
systemctl enable itasset
systemctl restart itasset

echo "==> 6/8 nginx reverse proxy (port 80 -> 5000)"
install -m 644 "$HERE/itasset.nginx.conf" /etc/nginx/sites-available/itasset
ln -sf /etc/nginx/sites-available/itasset /etc/nginx/sites-enabled/itasset
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

echo "==> 7/8 Firewall"
ufw allow 22/tcp  >/dev/null 2>&1 || true
ufw allow 80/tcp  >/dev/null 2>&1 || true
ufw --force enable >/dev/null 2>&1 || true

echo "==> 8/8 Health check"
sleep 3
systemctl --no-pager --lines=15 status itasset || true
curl -fsS http://127.0.0.1:5000/api/health && echo
IPS=$(hostname -I)
echo
echo "========================================================"
echo " DONE. Open the app at:"
for ip in $IPS; do echo "   http://$ip/"; done
echo "========================================================"
echo " Logs : journalctl -u itasset -f"
echo " Reload after a code update: sudo systemctl restart itasset"
