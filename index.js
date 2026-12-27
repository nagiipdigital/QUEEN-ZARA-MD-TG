import readline from 'node:readline/promises';
import { existsSync, readFileSync as requireFsRead, writeFileSync } from 'node:fs';
const requireFs = { readFileSync: requireFsRead };
import { join } from 'node:path';
import { stdin as input, stdout as output } from 'node:process';
import pino from 'pino';
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '@whiskeysockets/baileys';
import { config } from './src/lib/config.js';
import { persistOwnerNumber } from './src/lib/config.js';
import { createMessageHandler, getKnownGroupJids, preloadMenuAssets } from './src/commands/handler.js';
import { startScheduleTimer, checkSchedulesOnce } from './src/lib/schedule.js';
import { getGroupSettings } from './src/lib/group-state.js';
import { handleGroupParticipantUpdate } from './src/commands/groups.js';
import { ensureDefaultBio, handleAntideleteRevoke, handleIncomingCall } from './src/commands/owner.js';
import { getBotName } from './src/lib/bot-settings.js';
import { realPhoneNumber } from './src/lib/format.js';
import { GROUP_STATE_FILE } from './src/lib/paths.js';

const startedAt = Date.now();
let sock;
let shuttingDown = false;
let reconnectTimer;
let pairingRequested = false;
let requestedPairingNumber = '';
let lastPairingQr = '';
const pairingMode = process.env.QUEEN_PAIR_MODE === 'qr' ? 'qr' : 'number';
function notifyController(message) {
  if (typeof process.send === 'function') {
    try { process.send(message); } catch {}
  }
}
const welcomeMarker = join(config.authDir, 'welcome-sent');
// The welcome has already been delivered in this linked session; persist that fact across restarts.
let welcomeSent = existsSync(welcomeMarker);
let welcomeSending = false;

async function getPairingNumber() {
  if (config.pairingNumber) return config.pairingNumber;
  if (process.env.QUEEN_TELEGRAM_MANAGED === '1') {
    throw new Error('No phone number was provided. Restart pairing from Telegram and send your number.');
  }
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\n╭━━〔 📱 WHATSAPP PAIRING 〕━━╮');
    console.log('┃ Enter your number with country code.');
    console.log('┃ Use digits only (no +, spaces, or dashes).');
    console.log('╰━━━━━━━━━━━━━━━━━━━━━━━━━━━╯');
    while (true) {
      const entered = await rl.question('Phone number (example: 252612345678): ');
      const number = entered.replace(/\D/g, '');
      if (/^\d{8,15}$/.test(number)) {
        if (!config.ownerNumber) config.ownerNumber = number;
        return number;
      }
      console.log('⚠️ Invalid number. Enter 8–15 digits including the country code.');
    }
  } finally {
    rl.close();
  }
}

async function start() {
  await preloadMenuAssets().catch(error => console.warn('[menu] preload failed:', error.message));
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
  if (!state.creds.registered) {
    if (pairingMode === 'number') {
      requestedPairingNumber = await getPairingNumber();
      if (!config.ownerNumber) config.ownerNumber = requestedPairingNumber;
    }
  }
  sock = makeWASocket({
    auth: state,
    logger: pino({ level: process.env.LOG_LEVEL || 'silent' }),
    browser: [getBotName(), 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    autoConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', createMessageHandler({
    sock, startedAt, mode: config.mode, prefix: config.prefix, ownerNumber: config.ownerNumber,
  }));
  // Antidelete: watch for REVOKE protocol messages (deleted messages).
  sock.ev.on('messages.upsert', event => {
    for (const msg of event.messages ?? []) {
      const protocol = msg.message?.protocolMessage;
      if (protocol?.type === 0 && protocol.key?.id) { // Type.REVOKE === 0
        handleAntideleteRevoke({ sock, update: { key: protocol.key }, ownerNumber: config.ownerNumber })
          .catch(error => console.error('[antidelete]', error.message));
      }
    }
  });
  // Anticall: reject incoming calls + send the anticall template message.
  sock.ev.on('call', calls => {
    for (const call of calls ?? []) {
      handleIncomingCall({ sock, call }).catch(error => console.error('[anticall]', error.message));
    }
  });
  sock.ev.on('group-participants.update', update => {
    handleGroupParticipantUpdate(sock, update).catch(error => console.error('[group participants]', error.message));
  });
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (connection === 'connecting') console.log(`🔄 ${getBotName()}: connecting to WhatsApp...`);
    if (qr && !state.creds.registered) {
      if (pairingMode === 'qr') {
        if (qr !== lastPairingQr) {
          lastPairingQr = qr;
          notifyController({ type: 'pairing_qr', qr });
        }
      } else if (!pairingRequested) {
        pairingRequested = true;
        try {
          const number = requestedPairingNumber || config.pairingNumber;
          const code = await sock.requestPairingCode(number);
          notifyController({ type: 'pairing_code', code });
          if (typeof process.send === 'function') {
            console.log('[pairing] code delivered to the user via private Telegram chat.');
          } else {
            console.log('\n╔══════════════════════════════════════╗');
            console.log(`║  👑 ${getBotName()} PAIRING CODE: ${code}  ║`);
            console.log('╚══════════════════════════════════════╝');
            console.log('WhatsApp → Linked Devices → Link a device → Link with phone number instead\n');
          }
        } catch (error) {
          pairingRequested = false;
          console.error('Could not request a pairing code:', error.message);
          notifyController({ type: 'pairing_error', message: error.message });
        }
      }
    }
    if (connection === 'open') {
      pairingRequested = false;
      lastPairingQr = '';
      notifyController({ type: 'connected' });
      console.log(`✅ ${getBotName()} is connected to WhatsApp and online.`);
      // Scheduled group open/close (.closeat/.openat): start the 1s timer.
      // Groups checked = groups seen since boot + any group with a schedule
      // already stored in group-state.json (survives restarts).
      try {
        const scheduledGroups = () => {
          const jids = new Set(getKnownGroupJids());
          try {
            const store = JSON.parse(requireFs.readFileSync(GROUP_STATE_FILE, 'utf8'));
            for (const [gj, gs] of Object.entries(store.groups || {})) {
              if (gs?.scheduledCloseAt || gs?.scheduledOpenAt) jids.add(gj);
            }
          } catch {}
          return [...jids];
        };
        startScheduleTimer(sock, scheduledGroups);
        checkSchedulesOnce(sock, scheduledGroups()).catch(() => {});
      } catch (error) {
        console.error('[schedule] timer start failed:', error.message);
      }
      // Auto-save the linked number as OWNER_NUMBER in .env so .owner
      // works after pairing-code linking even when .env was empty.
      persistOwnerNumber(sock.user?.id);
      // Profile bio: 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 𝗕𝗢𝗧 🔥 (owner can change it anytime with .setbio).
      ensureDefaultBio(sock).catch(error => console.warn('[bio] ensureDefaultBio failed:', error.message));
      const selfJid = sock.user?.id;
      if (selfJid && !welcomeSent && !welcomeSending) {
        welcomeSending = true;
        const botNumber = await realPhoneNumber(sock, selfJid);
        const text = `👑 ${getBotName()}\n\n✅ Connection Successful\n🚀 Bot Online Status: Online\n📱 WhatsApp Number: ${botNumber ? `+${botNumber}` : 'Connected'}\n⚙️ Runtime: Node.js ${process.version}\n⏱️ Started: ${new Date(startedAt).toLocaleString()}\n\nType .menu to see the available commands.`;
        try {
          const destNum = botNumber || selfJid.split('@')[0].split(':')[0];
          await sock.sendMessage(`${destNum}@s.whatsapp.net`, { text });
          writeFileSync(welcomeMarker, new Date().toISOString(), { mode: 0o600 });
          welcomeSent = true;
        } catch (err) {
          welcomeSending = false;
          console.error('Welcome message failed:', err.message);
        }
      }
    }
    if (connection === 'close') {
      pairingRequested = false;
      lastPairingQr = '';
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const replaced = statusCode === DisconnectReason.connectionReplaced;
      console.error(`❌ WhatsApp connection closed (${statusCode ?? 'unknown'}).`);
      notifyController({ type: 'connection_closed', statusCode, loggedOut, replaced });
      if (loggedOut) {
        console.error('This session was removed from Linked Devices. Clear .auth_info and pair again.');
        return;
      }
      if (replaced) {
        console.error('Another connection is using this linked session. Stopping automatic reconnect to avoid a loop.');
        return;
      }
      if (!shuttingDown) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => start().catch(err => console.error('Reconnect error:', err)), 3000);
      }
    }
  });
  await sock.connect();
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  console.log(`\n${signal}: ${getBotName()} is shutting down...`);
  try { sock?.end(undefined); } catch {}
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('message', async message => {
  if (message?.type !== 'logout') return;
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  try { await sock?.logout(); } catch (error) { console.warn('[logout] WhatsApp logout failed:', error.message); }
  setTimeout(() => process.exit(0), 500).unref();
});

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

console.log('\n╔══════════════════════════════════════════╗');
console.log(`║         👑 ${getBotName()} BOT              ║`);
console.log('║        WhatsApp Multi-Device Bot          ║');
console.log('╚══════════════════════════════════════════╝');
console.log(`⚙️  Mode: ${config.mode}   |   Prefix: ${config.prefix}`);
console.log(`🟢 Node.js ${process.version}   |   Starting...\n`);
start().catch(error => {
  console.error('Startup failed:', error);
  notifyController({ type: 'startup_error', message: error.message });
  process.exitCode = 1;
});
