<p align="center">
  <img alt="QUEEN ZARA MD" src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=6,11,20&height=220&section=header&text=QUEEN%20ZARA%20MD&fontSize=72&fontColor=fff&animation=twinkling&fontAlignY=35&desc=Next-Gen%20WhatsApp%20Automation%20Bot&descAlignY=62&descSize=20" width="100%"/>
</p>

<p align="center">
  <img src="assets/menu.jpg" alt="QUEEN ZARA MD — WhatsApp Bot" width="320" />
</p>

<div align="center">

<img src="https://readme-typing-svg.demolab.com?font=JetBrains+Mono&weight=800&size=22&duration=2500&pause=800&color=FF00A6&center=true&vCenter=true&width=720&lines=171%2B+Commands+%F0%9F%9A%80;AI+Assistant+Built+In+%F0%9F%A4%96;Advanced+Group+Management+%F0%9F%9B%A1%EF%B8%8F;2-Player+TicTacToe+%F0%9F%8E%AE;Multi-Device+WhatsApp+Bot+%F0%9F%93%B1" alt="Typing SVG" />

<br>

<p>
  <a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD"><img src="https://img.shields.io/github/stars/nagiipdigital/QUEEN-ZARA-MD?style=for-the-badge&logo=github&logoColor=white&labelColor=0d1117&color=FF00A6" alt="Stars" /></a>
  <a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD/network/members"><img src="https://img.shields.io/github/forks/nagiipdigital/QUEEN-ZARA-MD?style=for-the-badge&logo=git&logoColor=white&labelColor=0d1117&color=6f42c1" alt="Forks" /></a>
  <a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD/commits"><img src="https://img.shields.io/github/last-commit/nagiipdigital/QUEEN-ZARA-MD?style=for-the-badge&logo=github&logoColor=white&labelColor=0d1117&color=00d4aa" alt="Last Commit" /></a>
  <a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-MIT-3b82f6?style=for-the-badge&logo=opensourceinitiative&logoColor=white&labelColor=0d1117" alt="License: MIT" /></a>

<p>
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Baileys-7.3.0-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Baileys" />
  <img src="https://img.shields.io/badge/Commands-171%2B-FF00A6?style=for-the-badge&logo=terminal&logoColor=white" alt="Commands" />
  <img src="https://img.shields.io/badge/Status-Online-brightgreen?style=for-the-badge&logo=activity&logoColor=white" alt="Status" />
</p>

<br>

> **👑 QUEEN ZARA MD** — a powerful, modern multi-device WhatsApp bot with 171+ commands, AI assistant, advanced group management, games, downloaders and full owner controls. Built for speed, stability and style.

<br>

<a href="https://wa.me/252639005850"><img src="https://img.shields.io/badge/%F0%9F%93%B1%20WhatsApp%20Owner-25D366?style=for-the-badge&logo=whatsapp&logoColor=white&labelColor=075E54" height="40" alt="WhatsApp Owner" /></a>
<a href="https://nagiip.bid"><img src="https://img.shields.io/badge/%F0%9F%8C%90%20Website%20nagiip.bid-FF00A6?style=for-the-badge&logo=googlechrome&logoColor=white&labelColor=0d1117" height="40" alt="Website" /></a>
<a href="https://chat.whatsapp.com/Ez9lRClfzPK2DU8T7cwEtB"><img src="https://img.shields.io/badge/%F0%9F%91%A5%20WhatsApp%20Group-6f42c1?style=for-the-badge&logo=whatsapp&logoColor=white&labelColor=0d1117" height="40" alt="WhatsApp Group" /></a>
<a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD"><img src="https://img.shields.io/badge/%F0%9F%90%99%20GitHub%20Repo-181717?style=for-the-badge&logo=github&logoColor=white&labelColor=0d1117" height="40" alt="GitHub Repo" /></a>

</div>

---

## 📋 Contents

| | |
|---|---|
| [🔐 Pairing / Session](#-step-1--pairing-code) | [✨ Features](#-features) |
| [🚀 Deploy](#-step-2--deploy) | [🎮 Commands](#-commands) |
| [⚙️ Environment Variables](#%EF%B8%8F-environment-variables) | [🤝 Connect](#-connect-with-the-owner) |

---

<a id="-step-1--pairing-code"></a>
## 🔐 Step 1 — Pairing Code

> ⚡ You need a **pairing code** before deploying. It links the bot to your WhatsApp account — no QR scan needed.

<div align="center">

<a href="https://wa.me/252639005850"><img src="https://img.shields.io/badge/%F0%9F%93%B1%20WhatsApp%20Me%20-%20%2B252639005850-25D366?style=for-the-badge&labelColor=075E54&logoColor=white" height="45" alt="WhatsApp" /></a>

</div>

<br>

1. Configure `TELEGRAM_BOT_TOKEN` using a token created with [@BotFather](https://t.me/BotFather), then run `npm start`.
2. Open your Telegram bot and send `/start`.
3. Choose **PAIR WITH QR CODE** or **PAIR WITH NUMBER**. For number pairing, send your phone number with country code and digits only.
4. Follow the QR/code instructions in the Telegram chat. Each Telegram user gets a separate WhatsApp worker, session, settings, and group-state folder.

> ⚠️ Pairing QR codes and codes grant access to your WhatsApp account. Send them only to your own private Telegram chat. Never share `data/tenants/` or `.auth_info/` session folders. To fully unlink, use `/disconnect` and verify the device is removed under WhatsApp → Linked Devices.

---

<a id="-step-2--deploy"></a>
## 🚀 Step 2 — Deploy

### 💻 Local / VPS (recommended)

**Requirements:** Node.js 20+ · Git

```bash
# Clone & install
git clone https://github.com/nagiipdigital/QUEEN-ZARA-MD.git
cd QUEEN-ZARA-MD
npm install

# Configure
cp .env.example .env
# → Add a fresh TELEGRAM_BOT_TOKEN from @BotFather

# Start
npm start
```

**Keep it running 24/7 on a conventional VPS with PM2:**

```bash
npm install -g pm2
pm2 start telegram-bot.js --name queen-zara-md
pm2 save && pm2 startup
```

### 📦 Container hosting (Docker / Pterodactyl / panel without systemd)

If the shell says systemd is not running, `bot.service` and `systemctl` will not work there. Do not use `pm2 startup` inside a container. Use the host panel's startup command and restart policy instead:

1. Set the container **Startup Command / Entrypoint** to `npm start` (runs `node telegram-bot.js`).
2. Set `TELEGRAM_BOT_TOKEN` in the panel's private **Environment Variables / Secrets**. Do not commit a real token to GitHub.
3. Turn on the panel's **Restart on failure / Always** policy, and keep the container/server enabled. The process must stay in the foreground; do not add `&` or close the container by stopping it.
4. Keep `/opt/queen-zara-md/data` (or the project `data/` folder) on persistent storage. It contains each user's WhatsApp session; losing it requires pairing again.

Optional PM2 Runtime entrypoint: install PM2 in the image/install step with `npm install -g pm2`, then set the startup command to `pm2-runtime start telegram-bot.js --name queen-zara-md`. `pm2-runtime` stays in the foreground and can restart the Node process, but the hosting panel must still keep/restart the container. `bot.service` is only for a normal VPS where systemd is actually running.

### 🧰 Ubuntu/Debian VPS with systemd

The project ZIP includes `bot.service`. Install Node.js 20 or newer system-wide first, then upload the ZIP to the VPS and run:

```bash
sudo unzip -q ~/QUEEN-ZARA-MD-multiuser.zip -d /opt
sudo mv /opt/QUEEN-ZARA-MD /opt/queen-zara-md
sudo useradd --system --user-group --home-dir /opt/queen-zara-md --no-create-home --shell /usr/sbin/nologin queen-zara
sudo chown -R queen-zara:queen-zara /opt/queen-zara-md
sudo -u queen-zara npm ci --omit=dev --prefix /opt/queen-zara-md
sudo chown -R root:root /opt/queen-zara-md
sudo chown -R queen-zara:queen-zara /opt/queen-zara-md/data

# Store the Telegram token outside the project (do not commit or share it)
sudo install -o root -g root -m 600 /dev/null /etc/queen-zara-md.env
sudo nano /etc/queen-zara-md.env
# Add: TELEGRAM_BOT_TOKEN=your_token_from_BotFather
# Optional: MAX_WHATSAPP_SESSIONS=50

command -v node  # Ensure Node is system-wide (e.g. /usr/bin/node or /usr/local/bin/node), not only inside a user's nvm directory.
sudo cp /opt/queen-zara-md/bot.service /etc/systemd/system/bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now bot.service
sudo systemctl status bot.service
```

Follow logs with `sudo journalctl -u bot.service -f`; restart with `sudo systemctl restart bot.service`. The unit restarts the bot after a crash and starts it at boot. Keep `/opt/queen-zara-md/data/` on the VPS and back it up securely: it contains per-user WhatsApp sessions and settings. The ZIP intentionally omits `.env` and runtime session data, so users need to pair again on a fresh VPS unless you securely migrate that data separately.

<details>
<summary><a href="https://www.wispbyte.com"><img src="https://img.shields.io/badge/🖥️%20WISPBYTE%20/%20PTERODACTYL-Panel%20Hosting-2ea44f?style=for-the-badge&logo=gnubash&logoColor=white" /></a></summary>

<br>

| Step | Action |
|:----:|--------|
| **1** | Create a server with **Node.js 20, 21 or 22** (never Node 19 — Baileys 7 needs 20+) |
| **2** | Upload the bot files to the server root (`telegram-bot.js`, `index.js`, `package.json`, `src/`, `data/`) |
| **3** | Startup command: `node telegram-bot.js` · Install step: `npm install` |
| **4** | Panel → Variables: set `TELEGRAM_BOT_TOKEN`, `MAX_WHATSAPP_SESSIONS`, `PREFIX`, `BOT_MODE` |
| **5** | Start the service, then open its Telegram bot and send `/start` to pair your WhatsApp ✅ |

</details>

<details>
<summary><a href="https://www.heroku.com/deploy?template=https://github.com/nagiipdigital/QUEEN-ZARA-MD"><img src="https://img.shields.io/badge/🟣%20HEROKU-24/7%20Uptime-430098?style=for-the-badge&logo=heroku&logoColor=white" /></a></summary>

<br>

| Step | Action |
|:----:|--------|
| **1** | Click Deploy to Heroku (no fork needed) |
| **2** | Enter an app name in **lowercase** (e.g. `queen-zara-md`) |
| **3** | Fill in `TELEGRAM_BOT_TOKEN`, `MAX_WHATSAPP_SESSIONS`, `PREFIX` |
| **4** | Click **Deploy App** — wait ~2 minutes |
| **5** | View logs → confirm `✅ NAGIIP STAR is connected to WhatsApp and online.` |

</details>

---

<a id="%EF%B8%8F-environment-variables"></a>
## ⚙️ Environment Variables

> Set these in your `.env` file, or as Variables/Secrets on your host.

### 🔑 Essential

| Variable | Default | Description |
|----------|:-------:|-------------|
| `TELEGRAM_BOT_TOKEN` | **required** | Telegram bot token created with @BotFather; store it as a secret and never commit it |
| `MAX_WHATSAPP_SESSIONS` | `50` | Maximum per-user WhatsApp instances allowed by the server |
| `MENU_IMAGE_URL` | Catbox default | Public Catbox URL for the Telegram start screen and `.menu` image |
| `MENU_AUDIO_URL` | Catbox default | Public Catbox URL for the menu music |
| `OWNER_NUMBER` | auto, per session | The linked WhatsApp number is detected and persisted inside that user's private tenant folder |
| `BOT_MODE` | `public` | `public` · `private` |
| `PREFIX` | `.` | Command prefix |
| `LOG_LEVEL` | `silent` | Logging level |
| `TIME_ZONE` | `Africa/Mogadishu` | Timezone used in menus & schedules |

### 🔌 Optional

| Variable | Default | Description |
|----------|:-------:|-------------|
| `KNIGHTBOT_API_KEY` | `knight` (demo) | KnightBot API key for downloader commands (`.play`, `.song`, `.tiktok`, `.instagram`…) — free key at [knightbotapi.stream](https://knightbotapi.stream) |
| `PAIRING_NUMBER` | unused by Telegram mode | Only applies if running the legacy single-account mode with `npm run start:single` |

Example `.env`:

```env
TELEGRAM_BOT_TOKEN=your_new_bot_token
MAX_WHATSAPP_SESSIONS=50
MENU_IMAGE_URL=https://files.catbox.moe/5gqqnk.jpg
MENU_AUDIO_URL=https://files.catbox.moe/w3vjp7.mp3
BOT_MODE=public
PREFIX=.
LOG_LEVEL=silent
TIME_ZONE=Africa/Mogadishu
KNIGHTBOT_API_KEY=knight
```

---

<a id="-features"></a>
## ✨ Features

<div align="center">

| Feature | Description |
|:--------|:------------|
| 🤖 **AI Assistant** | Chat AI, image analysis, stickers & smart replies (KnightBot AI) |
| 🛡️ **Group Protection** | Antilink, antibadword, antitag, antisticker, antibot, antiforward — with delete / warn / kick actions |
| 👥 **Member Tools** | `.listallmembers`, `.staff`, `.groupinfo`, tagall / hidetag, warnings system |
| ✅ **Join Requests** | `.approveall`, `.disapproveall`, `.approveone`, `.disapproveone` + `except` lists |
| ⏰ **Scheduled Groups** | `.closeat` / `.openat` — auto close/open at an exact date & time |
| 🎮 **Games** | 2-player `.tictactoe` (X vs O, global room, final winner/loser screen), trivia, riddles, truth & dare |
| ⬇️ **Downloaders** | `.play`, `.song`, `.video`, `.tiktok`, `.instagram`, `.facebook`, `.spotify` & more |
| 🖼️ **Stickers & Media** | Sticker maker, `.brat`, view-once reveal (`.vv` / `.vv2`), profile pictures |
| 🎨 **Bot Settings** | Rebrand live with `.setbotname`, `.setbotimage`, `.setbotsong`, `.setbotdesc` — no restart |
| 👑 **Owner Tools** | Antidelete, anticall, pmblocker, AI auto-reply, autostatus, bio & mode control |
| 🔢 **Clean Display** | Names & real phone numbers everywhere — LID/JID numbers never shown in replies |

</div>

---

<a id="-commands"></a>
## 🎮 Commands — 171+

> Type `.menu` in WhatsApp for the full, live list. Highlights:

| Category | Count | Examples |
|----------|:-----:|:---------|
| 👑 ADMIN COMMANDS | 48 | `.kick` `.ban` `.promote` `.antilink` `.tagall` `.listallmembers` `.approveone` `.approveall except ...` `.closeat` |
| 👑 OWNER COMMANDS | 22 | `.antidelete` `.anticall` `.pmblocker` `.setbio` `.getpp` |
| ⚙️ BOT SETTINGS | 5 | `.setbotname` `.setbotimage` `.setbotsong` `.setbotdesc` |
| 🤖 AI COMMANDS | 14 | `.ai` `.chat` `.imagine` `.gpt` |
| 🎮 GAMES | 10 | `.tictactoe` `.ttt` `.trivia` `.riddle` `.truth` `.dare` `.tod` |
| ⬇️ DOWNLOADER | 8 | `.play` `.song` `.video` `.tiktok` `.instagram` |
| 🖼️ MEDIA TOOLS | 7 | `.sticker` `.vv` `.vv2` `.getgroupp` |
| 🔧 UTILITIES | 9 | `.ping` `.runtime` `.owner` `.menu` |
| 🔄 CONVERTER | 4 | `.tts` `.toimg` `.tomp3` |
| 🎵 AUDIO | 7 | `.bass` `.earrape` `.reverb` … |
| ✍️ TEXTMAKER | 18 | Logo & text-effect makers |
| 🕵️ STALK | 3 | `.igstalk` `.ghstalk` `.tiktokstalk` |
| 📖 RELIGION | 2 | `.quran` `.hadith` |
| 🌐 General | 14 | `.alive` `.fact` `.joke` `.attp` |

---

<a id="-connect-with-the-owner"></a>
## 🤝 Connect with the Owner

<div align="center">

| | |
|:--|:--|
| 👑 **Owner & Developer** | **Nagiip Star** |
| 📱 **WhatsApp** | [+252 63 900 5850](https://wa.me/252639005850) |
| 🌐 **Website** | [nagiip.bid](https://nagiip.bid) |
| 👥 **WhatsApp Group** | [Join our group](https://chat.whatsapp.com/Ez9lRClfzPK2DU8T7cwEtB) |
| 🐙 **GitHub** | [github.com/nagiipdigital](https://github.com/nagiipdigital) |

<br>

<a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD/fork"><img src="https://img.shields.io/badge/%F0%9F%8D%B4%20Fork%20this%20repo-6f42c1?style=for-the-badge&logo=gitfork&logoColor=white&labelColor=0d1117" height="40" alt="Fork" /></a>
<a href="https://github.com/nagiipdigital/QUEEN-ZARA-MD/stargazers"><img src="https://img.shields.io/badge/%E2%AD%90%20Star%20this%20repo-FF00A6?style=for-the-badge&logo=star&logoColor=white&labelColor=0d1117" height="40" alt="Star" /></a>

</div>

---

## 📜 License & Credits

- **Owner & Developer:** [Nagiip Star](https://wa.me/252639005850) · [nagiip.bid](https://nagiip.bid)
- **Framework:** [Baileys](https://github.com/WhiskeySockets/Baileys) (Multi-Device WhatsApp API)
- **AI & Downloaders:** [KnightBot API](https://knightbotapi.stream)

> ⭐ If this bot helps you, please **star the repo** and join the WhatsApp group above.

<br>

<p align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=gradient&customColorList=6,11,20&height=120&section=footer&fontSize=28&fontColor=fff&animation=twinkling&fontAlignY=55&text=QUEEN%20ZARA%20MD&desc=Powered%20by%20Nagiip%20Star&descSize=16" width="100%"/>
</p>

<p align="center">
  <sub>👑 QUEEN ZARA MD · Owner & Developer: <b>Nagiip Star</b> · +252639005850 · nagiip.bid</sub>
</p>
