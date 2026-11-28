# Running the bot on DigitalOcean

The bot runs 24/7 on a DigitalOcean server ("droplet") instead of your laptop. Your laptop can be off.
You check on it through Telegram, or the dashboard through a secure SSH link.

All commands for **your laptop** are for PowerShell. Commands for **the server** are typed after you connect with `ssh`.

## Before you start

- **Run the bot in one place only.** Stop it on both laptops before starting it on the server.
- **The bookmakers will see logins from abroad.** DigitalOcean has no data centre in Kenya, so Betika and
  OdiBets will see your accounts used from Germany or the UK. They are licensed for Kenya, and their terms may restrict this or trigger
  account checks. Read their terms, or ask their support, before you put real money through the server. Do not use a VPN or proxy to
  hide where the server is.
- Cost: about **$24 a month** (4 GB droplet). The 2 GB droplet ($12) can work with only one or two sportsbooks.

## 1. Make an SSH key on your laptop (once)

```powershell
ssh-keygen -t ed25519
```
Press Enter at every question. Then show the public key and copy the whole line:
```powershell
Get-Content $HOME\.ssh\id_ed25519.pub
```

## 2. Create the droplet

On cloud.digitalocean.com: **Create > Droplets**
- Region: **Frankfurt** or **London**
- Image: **Ubuntu 24.04 (LTS)**
- Size: **Basic > Regular > 4 GB / 2 CPUs**
- Authentication: **SSH Key > New SSH Key**, paste the line from step 1
- Hostname: `evbot`

Note the droplet's IP address (shown after it is created). Below, replace `IP` with it.

## 3. Set up the server (once)

```powershell
ssh root@IP
```
Type `yes` the first time. On the server:
```bash
adduser --disabled-password --gecos "" evbot
```
```bash
sudo -u evbot git clone https://github.com/steve00x/basketball-ev-bot.git /home/evbot/basketball-ev-bot
```
```bash
bash /home/evbot/basketball-ev-bot/scripts/server-setup.sh
```
This takes a few minutes. It ends with `chrome works: ...` and `done.` Then type `exit`.

## 4. Copy your settings and bet history from the laptop

Stop the bot on the laptop first. In PowerShell, in the bot's folder (where `.env` is):
```powershell
scp .env .env.dad ev-bot-store.json ev-bot-store-dad.json ev-bot-store-odibets.json evbot@IP:basketball-ev-bot/
```
Leave out any file you don't have. The bet logs keep your history, CLV and strategy guard going.

Then check two lines in `.env` on the server:
```powershell
ssh evbot@IP
```
```bash
nano ~/basketball-ev-bot/.env
```
- `CHROME_PATH=` must be empty (a Windows path won't work there).
- `DASHBOARD_HOST=` must be empty or `127.0.0.1`.

Save with Ctrl+O, Enter, Ctrl+X.

## 5. Log in to the sportsbooks on the server (once)

Your laptop's saved logins can't be copied (Chrome locks them to that PC), so log in once on the server.
Still connected as `evbot`:
```bash
cd ~/basketball-ev-bot
```
```bash
node bin/ev-bot.js login --remote
```
Betika usually logs in by itself with the phone and password in `.env`. If it asks for an OTP, see "Seeing the browser" below.
Then dad's account, and OdiBets (OdiBets always needs you to log in by hand):
```bash
node bin/ev-bot.js login --remote --account dad
```
```bash
node bin/ev-bot.js login odibets --remote
```

### Seeing the browser (OdiBets, or an OTP)

While the login command waits, open a **second** PowerShell window on the laptop:
```powershell
ssh -N -L 9222:localhost:9222 evbot@IP
```
It shows nothing; leave it open. In Chrome on the laptop, open `chrome://inspect`, click **Configure...**, add `localhost:9222`, and click Done.
The sportsbook's page appears under "Remote Target". Click **inspect**: the server's browser opens in a window you can click and type in.
Log in there. The login command notices, saves the login, and finishes. Then close the second PowerShell window.

## 6. Start the bot

```powershell
ssh root@IP
```
```bash
systemctl start evbot
```
Watch it work (Ctrl+C stops watching, not the bot):
```bash
journalctl -u evbot -f
```
It starts by itself after a reboot and restarts after a crash.

## Everyday use

Connect as `root` for these (`ssh root@IP`):

| What | Command |
|---|---|
| Is it running? | `systemctl status evbot` |
| Live log | `journalctl -u evbot -f` |
| Today's log | `journalctl -u evbot --since today` |
| Stop / start / restart | `systemctl stop evbot` / `systemctl start evbot` / `systemctl restart evbot` |
| Update to the latest code | `bash /home/evbot/basketball-ev-bot/scripts/update.sh` |

Bot commands (review, balance, mismatches...) run as `evbot`:
```bash
cd ~/basketball-ev-bot && node bin/ev-bot.js review
```

**Changing a setting:** `nano /home/evbot/basketball-ev-bot/.env`, then `systemctl restart evbot`.

**Logged out of a sportsbook:** `systemctl stop evbot`, do step 5 again for that sportsbook, then `systemctl start evbot`.

## The dashboard

The dashboard is not open to the internet. Open it through an SSH link from the laptop:
```powershell
ssh -N -L 3000:localhost:3000 evbot@IP
```
Then open http://localhost:3000 in your browser, and keep that PowerShell window open while you use it.
On the phone, use Telegram instead: ask questions and get the daily report there.
