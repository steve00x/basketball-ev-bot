#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu (24.04 or 22.04) DigitalOcean droplet for the bot.
# Run as root, from anywhere:   bash /home/evbot/basketball-ev-bot/scripts/server-setup.sh
# Safe to run again. It:
#   - sets the clock to Kenya time (daily limits and the daily report follow it)
#   - adds swap on small droplets (each sportsbook runs its own Chrome)
#   - installs Node.js 22, the libraries Chrome needs, and the bot's packages
#   - turns on the firewall (SSH only - the dashboard is reached through an SSH tunnel)
#   - installs the "evbot" service: starts at boot, restarts after a crash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="$(stat -c %U "$APP_DIR")"
[ "$(id -u)" = 0 ] || { echo "run as root (or with sudo)"; exit 1; }
[ "$APP_USER" != root ] || { echo "the bot folder belongs to root - clone it as the evbot user (see docs/DIGITALOCEAN.md)"; exit 1; }
echo "== bot folder: $APP_DIR (user $APP_USER)"

echo "== Kenya time"
timedatectl set-timezone Africa/Nairobi

if [ "$(swapon --noheadings | wc -l)" = 0 ] && [ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 3500000 ]; then
  echo "== adding 2 GB swap"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== system packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl git ufw
# Chrome's libraries (Ubuntu 24.04 renamed some with a "t64" ending)
pkgs=""
for p in libasound2 libatk-bridge2.0-0 libatk1.0-0 libcups2 libdrm2 libgbm1 libgtk-3-0 libnss3 libxcomposite1 libxdamage1 \
         libxfixes3 libxrandr2 libxkbcommon0 libpango-1.0-0 libcairo2 libx11-xcb1 libxshmfence1 fonts-liberation; do
  if apt-cache show "${p}t64" >/dev/null 2>&1; then pkgs="$pkgs ${p}t64"; else pkgs="$pkgs $p"; fi
done
apt-get install -y -q $pkgs

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "== Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi
echo "node $(node -v)"

echo "== the bot's packages (and its Chrome)"
sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund"
sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && node -e \"import('puppeteer').then(async (p) => { const b = await p.default.launch({ args: ['--no-sandbox'] }); console.log('chrome works:', await b.version()); await b.close(); })\""

echo "== firewall: SSH only"
ufw allow OpenSSH >/dev/null
ufw --force enable >/dev/null

# the same SSH key you use for root also logs in as the bot's user (to copy .env and the bet logs)
if [ -f /root/.ssh/authorized_keys ]; then
  install -d -m 700 -o "$APP_USER" -g "$APP_USER" "/home/$APP_USER/.ssh"
  install -m 600 -o "$APP_USER" -g "$APP_USER" /root/.ssh/authorized_keys "/home/$APP_USER/.ssh/authorized_keys"
fi

echo "== service"
cat > /etc/systemd/system/evbot.service <<EOF
[Unit]
Description=EV bot (scan + dashboard + Telegram)
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$(command -v node) bin/ev-bot.js scan
# Ctrl+C equivalent: the bot finishes the current cycle, then stops
KillSignal=SIGINT
TimeoutStopSec=180
Restart=on-failure
RestartSec=30
# exit code 2 = a settings or command problem: restarting won't fix it
RestartPreventExitStatus=2
SuccessExitStatus=130

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable evbot >/dev/null

if [ -f "$APP_DIR/.env" ]; then
  chmod 600 "$APP_DIR"/.env* 2>/dev/null || true
  grep -qE '^CHROME_PATH=.+' "$APP_DIR/.env" && echo "WARNING: .env has CHROME_PATH set (a Windows path?) - remove that line on the server"
  echo "== .env found. Log in once (see docs/DIGITALOCEAN.md), then: systemctl start evbot"
else
  echo "== next: copy your .env to $APP_DIR (see docs/DIGITALOCEAN.md)"
fi
echo "done."
