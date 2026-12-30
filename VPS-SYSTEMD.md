# Sida bot-ka systemd loogu maamulo VPS-ka

Hagahan wuxuu ku salaysan yahay qaabka hadda ku jira VPS-kaaga:

- Repository: `/root/QUEEN-ZARA-MD-TG`
- Node.js: `/root/.nvm/versions/node/v22.24.0/bin/node`
- Service unit: `/etc/systemd/system/bot.service`

`bot.service` waxaa loo habeeyey waddooyinkan. Haddii aad beddesho meesha repository-gu yaallo ama aad cusboonaysiiso nooca Node.js ee NVM, ku sax waddooyinka ku jira `bot.service` ka hor intaadan dib u rakibin.

## 1. Rakib dependencies-ka

Marka hore hubi inaad ku jirto folder-ka mashruuca, kadibna rakib packages-ka ku qoran lockfile-ka:

```bash
cd /root/QUEEN-ZARA-MD-TG
node --version
command -v node
npm ci --omit=dev
```

Natiijada `command -v node` waa inay la mid noqotaa waddada `ExecStart` ee unit-ka. `.env`-ga lama beddelayo; barnaamijku wuxuu ka akhriyaa `.env`-ga ku jira folder-ka mashruuca marka uu bilaabmo.

## 2. Ku rakib oo dhaqaaji service-ka

```bash
cd /root/QUEEN-ZARA-MD-TG
sudo cp bot.service /etc/systemd/system/bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now bot.service
```

`enable` wuxuu ka dhigaa inuu si toos ah u bilaabmo marka VPS-ku shidmo. `Restart=always` wuxuu ka caawiyaa inuu dib u bilaabmo haddii process-ku istaago.

## 3. Hubi xaaladda iyo log-yada

```bash
sudo systemctl status bot.service --no-pager -l
sudo journalctl -u bot.service -n 100 --no-pager
```

Raadi `Active: active (running)` iyo fariinta `ready` ee Telegram bot-ka. Si aad log-yada toos ula socoto:

```bash
sudo journalctl -u bot.service -f
```

Ka bax daawashada log-yada adigoo riixaya `Ctrl+C`; taasi service-ka ma joojinayso.

## 4. Dib u bilow ama jooji service-ka

```bash
sudo systemctl restart bot.service
sudo systemctl stop bot.service
sudo systemctl start bot.service
```

Si aad uga joojiso inuu si otomaatig ah u bilaabmo marka VPS-ku shidmo:

```bash
sudo systemctl disable bot.service
```

## 5. Soo qaado code cusub oo dib u bilow

```bash
cd /root/QUEEN-ZARA-MD-TG
git pull origin main
npm ci --omit=dev
sudo systemctl restart bot.service
sudo systemctl status bot.service --no-pager -l
```

Ha tirtirin `data/`; halkaas ayay ku jiraan WhatsApp sessions-ka iyo xogta bot-ku kaydsado.

## Amniga iyo xaddidaadaha

Unit-kan wuxuu ku shaqaynayaa `root` sababtoo ah mashruuca iyo Node-ka NVM waxay hadda ku jiraan `/root`. `ProtectSystem=strict` wuxuu ka dhigaa filesystem-ka intiisa kale mid aan service-ku qori karin, halka `data/` keliya loo oggol yahay qoraal. Si kastaba, ku shaqaynta root waxay ka khatar badan tahay user adeeg oo gaar ah. Marka aad rabto hab ka ammaan badan, u rar mashruuca meel sida `/opt/queen-zara-md`, ku rakib Node.js system-wide, kadibna u samee user adeeg aan root ahayn.