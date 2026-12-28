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
import { startScheduleTimer, stopScheduleTimer, checkSchedulesOnce } from './src/lib/schedule.js';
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
let reconnectAttempts = 0;
let startInProgress = false;
let pairingRequested = false;
let requestedPairingNumber = '';
let lastPairingQr = '';
let lastPairingCode = '';
let pairingCodeAttempts = 0;
let scheduleTimerStarted = false;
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

// ── Connection-close policy ───────────────────────────────────────────────────
// 401 loggedOut      → session removed on WhatsApp: NEVER auto-reconnect (it
//                      loops forever and can get the number flagged). Exit so
//                      Telegram tells the user to pair again.
// 440 connectionReplaced → another client took over this session: NEVER
//                      reconnect (two sockets fighting = instant drop loop).
// 515 restartRequired  → normal after pairing: reconnect IMMEDIATELY.
// 408 / 428 / 503 / others → transient network drops: reconnect with backoff.
const NO_RECONNECT_CODES = new Set([
  DisconnectReason.loggedOut,           // 401
  DisconnectReason.connectionReplaced,  // 440
]);

function scheduleReconnect(statusCode) {
  if (shuttingDown) return;
  clearTimeout(reconnectTimer);
  let delay;
  if (statusCode === DisconnectReason.restartRequired) {
    // 515 right after pairing/link: Baileys expects an instant restart.
    delay = 1000;
    reconnectAttempts = 0;
  } else {
    reconnectAttempts += 1;
    // 3s, 5s, 10s, 20s, 30s, 30s... capped — survives flaky networks/hosts
    // without hammering WhatsApp or giving up permanently.
    delay = Math.min(3000 * Math.pow(1.6, reconnectAttempts - 1), 30000);
    delay = Math.round(delay);
  }
  console.log(`[reconnect] WhatsApp connection closed (code ${statusCode ?? 'unknown'}). Reconnecting in ${delay}ms (attempt ${reconnectAttempts})...`);
  reconnectTimer = setTimeout(() => {
    start().catch(err => {
      console.error('Reconnect error:', err.message);
      // start() itself failed before any socket existed — retry once more
      // through the same backoff path instead of dying silently.
      scheduleReconnect(undefined);
    });
  }, delay);
  if (typeof reconnectTimer.unref === 'function') reconnectTimer.unref();
}

async function requestPairingCodeWithRetry(socket) {
  const number = requestedPairingNumber || config.pairingNumber;
  if (!/^\d{8,15}$/.test(String(number || ''))) {
    throw new Error('No valid pairing number. Send your number again from Telegram /start.');
  }
  // WhatsApp rate-limits requestPairingCode: a 2nd call while one is pending
  // throws. Retry a few times with growing delays so a transient failure
  // (or the "code ready" message arriving before the code itself) no longer
  // leaves the user with an empty pairing message.
  // CRITICAL (VPS hang fix): Baileys' requestPairingCode awaits WhatsApp's
  // companion_hello reply. On some VPS networks / IPs WhatsApp never replies
  // (rate-overlimit / bad-request / silent drop), and the underlying query
  // timeout defaults to 60s — with 4 sequential retries the user stared at
  // "GENERATING PAIRING CODE" for minutes with no error and no code.
  // So: wrap EACH attempt in its own hard timeout (25s), surface WhatsApp's
  // real error code to the user, and only retry transient failures. A
  // rate-limit (429/rate-overlimit) or bad-request (400) will NOT succeed on
  // retry within seconds — fail fast with a clear message instead of hanging.
  const describePairingError = (error) => {
    const code = error?.output?.statusCode ?? error?.statusCode ?? '';
    const msg = String(error?.message || error || '');
    const low = msg.toLowerCase();
    if (String(code) === '429' || low.includes('rate') || low.includes('overlimit') || low.includes('too many')) {
      return 'WhatsApp rate-limited this number/IP (429). Wait 10–30 minutes, then try again — or use PAIR WITH QR CODE.';
    }
    if (String(code) === '400' || low.includes('bad-request') || low.includes('bad request')) {
      return 'WhatsApp rejected the pairing request (400 bad-request). Check the number includes the country code with no "+" or spaces (e.g. 252612345678), then try again.';
    }
    if (String(code) === '408' || low.includes('timed out') || low.includes('timeout')) {
      return 'WhatsApp did not answer in time (timeout). This VPS/IP may be slow or blocked by WhatsApp — try again, or use PAIR WITH QR CODE.';
    }
    if (String(code) === '401' || low.includes('logged out') || low.includes('loggedout')) {
      return 'This WhatsApp session was logged out. Send /start to pair again.';
    }
    return `Could not generate a pairing code${code ? ` (WhatsApp ${code})` : ''}: ${msg || 'unknown error'}`;
  };
  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => {
      const err = new Error(`Timed out waiting for WhatsApp pairing reply after ${ms}ms`);
      err.output = { statusCode: 408 };
      reject(err);
    }, ms)),
  ]);
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`[pairing] requesting code for +${number} (attempt ${attempt}/3)...`);
      const code = await withTimeout(socket.requestPairingCode(number), 25000);
      const clean = String(code || '').trim();
      if (clean) {
        console.log(`[pairing] code received on attempt ${attempt}.`);
        return clean;
      }
      lastError = new Error('WhatsApp returned an empty pairing code');
    } catch (error) {
      lastError = error;
      console.error(`[pairing] attempt ${attempt} failed:`, error?.message || error, error?.output?.statusCode ? `(status ${error.output.statusCode})` : '');
    }
    // Fail fast on non-retryable WhatsApp rejections — retrying a 400/429
    // seconds later only deepens the rate limit and looks like a hang.
    const status = String(lastError?.output?.statusCode ?? lastError?.statusCode ?? '');
    const m = String(lastError?.message || '').toLowerCase();
    const nonRetryable = status === '400' || status === '401' || status === '429'
      || m.includes('rate') || m.includes('overlimit') || m.includes('bad-request');
    if (nonRetryable) break;
    if (attempt < 3) await new Promise(r => setTimeout(r, attempt * 3000));
  }
  throw new Error(describePairingError(lastError));
}

async function start() {
  // Guard: never run two start()s at once. Overlapping sockets on the same
  // session are the #1 cause of "connected, then immediately stopped" —
  // the second socket replaces the first (440) and both die.
  if (startInProgress) return;
  startInProgress = true;
  try {
    await startInner();
  } finally {
    startInProgress = false;
  }
}

async function startInner() {
  // Warm the Catbox menu cache in the BACKGROUND — .menu itself uses the
  // local assets/ files instantly and never waits on the network.
  void preloadMenuAssets().catch(error => console.warn('[menu] preload failed:', error.message));
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
  if (!state.creds.registered) {
    if (pairingMode === 'number') {
      requestedPairingNumber = await getPairingNumber();
      if (!config.ownerNumber) config.ownerNumber = requestedPairingNumber;
    }
  }

  // Dispose of the previous socket before creating a new one. Without this,
  // every reconnect leaked a live socket + listeners, and stale sockets kept
  // emitting connection.update events that fought the new connection.
  if (sock) {
    try { sock.ev.removeAllListeners?.(); } catch {}
    try { sock.end(undefined); } catch {}
    sock = undefined;
  }

  sock = makeWASocket({
    auth: state,
    logger: pino({ level: process.env.LOG_LEVEL || 'silent' }),
    browser: [getBotName(), 'Chrome', '1.0.0'],
    markOnlineOnConnect: false,
    syncFullHistory: false,
    autoConnect: false,
    // Keep the socket alive through host/network hiccups instead of letting
    // a single missed ping drop WhatsApp entirely.
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    retryRequestDelayMs: 2000,
    maxMsgRetryCount: 5,
  });

  // Capture THIS socket instance: events from a stale socket must never be
  // acted on after a reconnect replaced it.
  const currentSock = sock;

  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('messages.upsert', createMessageHandler({
    sock: currentSock, startedAt, mode: config.mode, prefix: config.prefix, ownerNumber: config.ownerNumber,
  }));
  // Antidelete: watch for REVOKE protocol messages (deleted messages).
  sock.ev.on('messages.upsert', event => {
    if (sock !== currentSock) return;
    for (const msg of event.messages ?? []) {
      const protocol = msg.message?.protocolMessage;
      if (protocol?.type === 0 && protocol.key?.id) { // Type.REVOKE === 0
        handleAntideleteRevoke({ sock: currentSock, update: { key: protocol.key }, ownerNumber: config.ownerNumber })
          .catch(error => console.error('[antidelete]', error.message));
      }
    }
  });
  // Anticall: reject incoming calls + send the anticall template message.
  sock.ev.on('call', calls => {
    if (sock !== currentSock) return;
    for (const call of calls ?? []) {
      handleIncomingCall({ sock: currentSock, call }).catch(error => console.error('[anticall]', error.message));
    }
  });
  sock.ev.on('group-participants.update', update => {
    if (sock !== currentSock) return;
    handleGroupParticipantUpdate(currentSock, update).catch(error => console.error('[group participants]', error.message));
  });
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (sock !== currentSock) return; // stale socket — ignore entirely
    if (connection === 'connecting') console.log(`🔄 ${getBotName()}: connecting to WhatsApp...`);
    if (qr && !state.creds.registered) {
      if (pairingMode === 'qr') {
        if (qr !== lastPairingQr) {
          lastPairingQr = qr;
          notifyController({ type: 'pairing_qr', qr });
        }
      } else if (!pairingRequested) {
        pairingRequested = true;
        pairingCodeAttempts += 1;
        try {
          const code = await requestPairingCodeWithRetry(currentSock);
          lastPairingCode = code;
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
      pairingCodeAttempts = 0;
      lastPairingCode = '';
      lastPairingQr = '';
      reconnectAttempts = 0;
      notifyController({ type: 'connected' });
      console.log(`✅ ${getBotName()} is connected to WhatsApp and online.`);
      // Scheduled group open/close (.closeat/.openat): start the 1s timer
      // ONCE per process. Previously every reconnect stacked another timer.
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
        if (!scheduleTimerStarted) {
          startScheduleTimer(currentSock, scheduledGroups);
          scheduleTimerStarted = true;
        }
        checkSchedulesOnce(currentSock, scheduledGroups()).catch(() => {});
      } catch (error) {
        console.error('[schedule] timer start failed:', error.message);
      }
      // Auto-save the linked number as OWNER_NUMBER in .env so .owner
      // works after pairing-code linking even when .env was empty.
      persistOwnerNumber(currentSock.user?.id);
      // If .env had no owner yet, config.ownerNumber was '' at boot — pick up
      // the linked number NOW so owner commands/.menu work immediately
      // without waiting for a restart.
      if (!config.ownerNumber) {
        const linked = String(currentSock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        if (/^\d{8,15}$/.test(linked)) config.ownerNumber = linked;
      }
      // Profile bio: 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 𝗕𝗢𝗧 🔥 (owner can change it anytime with .setbio).
      ensureDefaultBio(currentSock).catch(error => console.warn('[bio] ensureDefaultBio failed:', error.message));
      const selfJid = currentSock.user?.id;
      if (selfJid && !welcomeSent && !welcomeSending) {
        welcomeSending = true;
        try {
          const botNumber = await realPhoneNumber(currentSock, selfJid);
          const text = `👑 ${getBotName()}\n\n✅ Connection Successful\n🚀 Bot Online Status: Online\n📱 WhatsApp Number: ${botNumber ? `+${botNumber}` : 'Connected'}\n⚙️ Runtime: Node.js ${process.version}\n⏱️ Started: ${new Date(startedAt).toLocaleString()}\n\nType .menu to see the available commands.`;
          const destNum = botNumber || selfJid.split('@')[0].split(':')[0];
          await currentSock.sendMessage(`${destNum}@s.whatsapp.net`, { text });
          writeFileSync(welcomeMarker, new Date().toISOString(), { mode: 0o600 });
          welcomeSent = true;
        } catch (err) {
          welcomeSending = false;
          console.error('Welcome message failed:', err.message);
        }
      }
    }
    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const replaced = statusCode === DisconnectReason.connectionReplaced;
      console.error(`❌ WhatsApp connection closed (${statusCode ?? 'unknown'}).`);
      notifyController({ type: 'connection_closed', statusCode, loggedOut, replaced });
      if (shuttingDown) return;
      if (loggedOut) {
        // Session was removed from Linked Devices on the phone. Reconnecting
        // can never succeed — exit cleanly so Telegram reports "pair again"
        // instead of the bot silently stopping.
        console.error('This session was removed from Linked Devices. Exiting — pair again from Telegram /start.');
        setTimeout(() => process.exit(0), 500).unref();
        return;
      }
      if (replaced) {
        // Another client is using this session. Reconnecting would fight it
        // forever (drop loop). Exit so the user re-pairs deliberately.
        console.error('Another connection is using this linked session. Exiting to avoid a reconnect loop — pair again from Telegram /start if needed.');
        setTimeout(() => process.exit(0), 500).unref();
        return;
      }
      pairingRequested = false;
      lastPairingQr = '';
      scheduleReconnect(statusCode);
    }
  });
  await sock.connect();
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  try { stopScheduleTimer(); } catch {}
  console.log(`\n${signal}: ${getBotName()} is shutting down...`);
  try { sock?.ev.removeAllListeners?.(); } catch {}
  try { sock?.end(undefined); } catch {}
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('message', async message => {
  if (message?.type !== 'logout') return;
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  try { stopScheduleTimer(); } catch {}
  try {
    // Remove our listeners FIRST so the 401 'close' event from logout()
    // cannot trigger a reconnect/exit race, then unlink cleanly. Telegram
    // deletes the tenant dir after we exit, so no stale session survives
    // to be auto-restored on the next parent restart.
    try { sock?.ev.removeAllListeners?.(); } catch {}
    await sock?.logout();
  } catch (error) { console.warn('[logout] WhatsApp logout failed:', error.message); }
  setTimeout(() => process.exit(0), 500).unref();
});

// Never die on an unhandled rejection from a flaky command/API call — log it
// and keep the WhatsApp session alive. (A single crash here was enough to
// stop the whole bot and trigger "Your WhatsApp session stopped".)
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason instanceof Error ? reason.message : reason);
});
process.on('uncaughtException', (error) => {
  console.error('[uncaughtException]', error?.message || error);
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
  console.error('Startup failed:', error.message);
  notifyController({ type: 'startup_error', message: error.message });
  // Do not exit on a transient startup failure (network down at boot, menu
  // preload hiccup...). Retry with backoff so the session recovers itself.
  scheduleReconnect(undefined);
});
