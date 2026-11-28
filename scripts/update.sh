#!/usr/bin/env bash
# Update the bot on the server to the latest code and restart it. Run as root:
#   bash /home/evbot/basketball-ev-bot/scripts/update.sh
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_USER="$(stat -c %U "$APP_DIR")"
[ "$(id -u)" = 0 ] || { echo "run as root (or with sudo)"; exit 1; }
sudo -u "$APP_USER" -H bash -c "cd '$APP_DIR' && git pull --ff-only && npm ci --omit=dev --no-audit --no-fund"
echo "restarting (the bot finishes its current cycle first)..."
systemctl restart evbot
sleep 5
systemctl --no-pager --lines=15 status evbot || true
