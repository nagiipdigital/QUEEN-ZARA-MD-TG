import 'dotenv/config';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { DEFAULT_MENU_IMAGE_URL } from './src/lib/paths.js';

const ROOT_DIR = dirname(fileURLToPath(import.meta.url));
const TENANTS_DIR = join(ROOT_DIR, 'data', 'tenants');
const USERS_FILE = join(ROOT_DIR, 'data', 'telegram-users.json');
const TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim();
const API = TOKEN ? `https://api.telegram.org/bot${TOKEN}` : '';
const MAX_SESSIONS = Math.max(1, Number.parseInt(process.env.MAX_WHATSAPP_SESSIONS || '50', 10) || 50);
const MAX_RELAUNCHES = 10;
const workers = new Map();
const relaunchTimers = new Map();
const awaitingPhone = new Set();
const childPath = join(ROOT_DIR, 'index.js');
let parentShuttingDown = false;

// ── Channel gate ──────────────────────────────────────────────────────────────
// Users must join @queen_zara_md before they can use this bot. The bot
// checks membership (getChatMember) before pairing/resuming — and a
// periodic sweep stops + FREES the slot of anyone who left the channel,
// even if their WhatsApp is already linked, so someone else can use it.
// IMPORTANT: the bot must be an ADMIN of the channel, otherwise Telegram
// returns "member list is inaccessible" and the gate stays OPEN (fail-open,
// nobody gets locked out by a misconfiguration). Set REQUIRED_CHANNEL=''
// to disable the gate entirely.
const REQUIRED_CHANNEL = (process.env.REQUIRED_CHANNEL ?? '@queen_zara_md').trim();
const REQUIRED_CHANNEL_URL = (process.env.REQUIRED_CHANNEL_URL || 'https://t.me/queen_zara_md').trim();
const MEMBER_CACHE_MS = 60_000;
const GATE_SWEEP_MS = 60_000;
// Telegram admin (owner). Dashboard / Broadcast / alerts are owner-only.
const TELEGRAM_ADMIN_ID = (process.env.TELEGRAM_ADMIN_ID || '7958870561').trim();
const BROADCAST_STATE_FILE = join(ROOT_DIR, 'data', 'telegram-broadcast-state.json');
let broadcastAwaiting = false;
let botStartTime = Date.now();
function isTelegramAdmin(telegramId) { return String(telegramId) === String(TELEGRAM_ADMIN_ID); }
async function notifyAdmin(text) {
  if (!TELEGRAM_ADMIN_ID) return;
  await sendMessage(TELEGRAM_ADMIN_ID, text, { parse_mode: 'HTML' }).catch(() => {});
}
function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}
function loadBroadcastState() {
  try { return JSON.parse(readFileSync(BROADCAST_STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveBroadcastState(state) {
  mkdirSync(dirname(BROADCAST_STATE_FILE), { recursive: true });
  const tmp = `${BROADCAST_STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, BROADCAST_STATE_FILE);
}
const memberCache = new Map(); // telegramId -> { member: bool, at: ms }
let gateAvailable = Boolean(REQUIRED_CHANNEL);
let gateWarnedUnavailable = false;

function channelButtonRow() {
  return [{ text: '📢 JOIN OUR CHANNEL', url: REQUIRED_CHANNEL_URL }];
}

// Returns true = member (or gate unavailable/fail-open), false = not a member.
async function isChannelMember(telegramId, { fresh = false } = {}) {
  if (!REQUIRED_CHANNEL) return true;
  const key = String(telegramId);
  const cached = memberCache.get(key);
  if (!fresh && cached && Date.now() - cached.at < MEMBER_CACHE_MS) return cached.member;
  try {
    const result = await telegram('getChatMember', { chat_id: REQUIRED_CHANNEL, user_id: Number(key) });
    const status = result?.status || '';
    const member = status === 'creator' || status === 'administrator' || status === 'member' || status === 'restricted' && result?.is_member === true;
    memberCache.set(key, { member, at: Date.now() });
    if (!gateAvailable) {
      gateAvailable = true;
      console.log(`[gate] channel membership check is WORKING for ${REQUIRED_CHANNEL} — gate enforced.`);
    }
    return member;
  } catch (error) {
    // "member list is inaccessible" / bot not admin / bot not in channel:
    // fail OPEN so a setup mistake never locks out every user. The moment
    // the bot becomes a channel admin, checks start succeeding and the
    // gate enforces itself — no restart needed.
    if (!gateWarnedUnavailable || error.message.includes('inaccessible')) {
      console.warn(`[gate] membership check unavailable (${error.message}). Gate OPEN until @queen_zara_test_bot is made an ADMIN of ${REQUIRED_CHANNEL}.`);
      gateWarnedUnavailable = true;
    }
    gateAvailable = false;
    return true;
  }
}

async function sendJoinChannelGate(chatId, telegramId, reason) {
  memberCache.delete(String(telegramId));
  const text = '╭─ 📢 <b>JOIN OUR CHANNEL FIRST</b> ─╮\n\n'
    + '👑 <b>QUEEN ZARA MD</b> is free for our channel members only.\n\n'
    + '1️⃣ Tap <b>JOIN OUR CHANNEL</b> below and join 👇\n'
    + '2️⃣ Come back here and tap <b>✅ I JOINED — CONTINUE</b>\n\n'
    + (reason === 'left'
      ? '⚠️ You left the channel, so your bot session was stopped and your slot was freed. Re-join to use the bot again.'
      : '🔒 The bot checks your membership automatically every time you use it.');
  const reply_markup = { inline_keyboard: [
    channelButtonRow(),
    [{ text: '✅ I JOINED — CONTINUE', callback_data: 'joined_check' }],
  ] };
  await sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup }).catch(() => {});
}

// Returns true if the user may proceed. If not a member: sends the join
// gate message and returns false (caller must abort pairing/resume).
async function requireChannelMember(telegramId, chatId) {
  if (!REQUIRED_CHANNEL) return true;
  const member = await isChannelMember(telegramId);
  if (member) return true;
  await sendJoinChannelGate(chatId, telegramId, 'not-member');
  return false;
}

if (!TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN is missing. Create/rotate a bot token with @BotFather and set it in .env.');
  process.exit(1);
}

function loadUsers() {
  try {
    const parsed = JSON.parse(readFileSync(USERS_FILE, 'utf8'));
    return Array.isArray(parsed.users) ? parsed.users : [];
  } catch { return []; }
}

function saveUsers(users) {
  mkdirSync(dirname(USERS_FILE), { recursive: true });
  const temp = `${USERS_FILE}.tmp`;
  writeFileSync(temp, JSON.stringify({ users }, null, 2), { mode: 0o600 });
  renameSync(temp, USERS_FILE);
}

function tenantDir(telegramId) {
  const opaqueId = createHash('sha256').update(String(telegramId)).digest('hex').slice(0, 32);
  return join(TENANTS_DIR, opaqueId);
}

async function telegram(method, body = {}) {
  const response = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 25_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || `Telegram API ${method} failed (${response.status})`);
  return data.result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

async function sendMessage(chatId, text, extra = {}) {
  return telegram('sendMessage', { chat_id: chatId, text, ...extra });
}

async function sendHome(chatId, telegramId = null) {
  const used = countSavedSessions();
  const free = Math.max(0, MAX_SESSIONS - used);
  const fullBar = 10;
  const filled = MAX_SESSIONS > 0 ? Math.round((used / MAX_SESSIONS) * fullBar) : 0;
  const bar = '▰'.repeat(filled) + '▱'.repeat(Math.max(0, fullBar - filled));
  const pct = MAX_SESSIONS > 0 ? Math.round((used / MAX_SESSIONS) * 100) : 0;
  const caption =
    '╭─ 👑 <b>QUEEN ZARA MD</b> ─╮\n'
    + '┃ ✨ <b>Your WhatsApp. Your private bot.</b>\n'
    + '┃ 🔒 <i>Session, settings &amp; data stay private —</i>\n'
    + '┃    <i>fully isolated from other users.</i>\n'
    + '╰───────────────────◇\n\n'
    + '╭─ 📱 <b>DEVICES</b> <i>(WhatsApp sessions)</i> ─╮\n'
    + `┃ ✅ Allowed : <b>${MAX_SESSIONS}</b>\n`
    + `┃ 🔵 Used    : <b>${used}</b>\n`
    + `┃ 🟢 Free    : <b>${free}</b>\n`
    + `┃ 📊 <code>[${bar}]</code> <b>${pct}%</b> full\n`
    + '╰───────────────────◇\n\n'
    + '╭─ 🔗 <b>HOW TO CONNECT</b> ─╮\n'
    + '┃ 1️⃣ Tap a button below\n'
    + '┃ 2️⃣ Link your WhatsApp\n'
    + '┃ 3️⃣ Send <b>.menu</b> on WhatsApp 🚀\n'
    + '╰───────────────────◇\n\n'
    + '👇 <b>Choose how to connect:</b>';
  const keyboard = [
    [{ text: '📷 PAIR WITH QR CODE', callback_data: 'pair_qr' }],
    [{ text: '🔢 PAIR WITH NUMBER', callback_data: 'pair_number' }],
    [{ text: '📊 STATUS', callback_data: 'status' }, { text: '⏸ STOP', callback_data: 'stop' }],
    [{ text: '📱 MY SESSION', callback_data: 'my_session' }, { text: '🔌 DISCONNECT', callback_data: 'disconnect' }],
  ];
  // Admin-only: only the owner (TELEGRAM_ADMIN_ID) sees this button.
  if (telegramId && isTelegramAdmin(telegramId)) {
    keyboard.push([{ text: '👑 ADMIN PANEL', callback_data: 'admin_dashboard' }]);
  }
  const reply_markup = { inline_keyboard: keyboard };
  try {
    await telegram('sendPhoto', { chat_id: chatId, photo: DEFAULT_MENU_IMAGE_URL, caption, parse_mode: 'HTML', reply_markup });
  } catch (error) {
    console.warn('[telegram] Catbox start image unavailable:', error.message);
    await sendMessage(chatId, caption, { parse_mode: 'HTML', reply_markup });
  }
}

function getUserRecord(telegramId, chatId) {
  const users = loadUsers();
  let record = users.find(user => String(user.telegramId) === String(telegramId));
  const nowIso = new Date().toISOString();
  if (!record) {
    record = { telegramId: String(telegramId), chatId: String(chatId), createdAt: nowIso, firstSeenAt: nowIso, lastSeenAt: nowIso };
    users.push(record);
  } else {
    record.chatId = String(chatId);
    record.lastSeenAt = nowIso;
    if (!record.firstSeenAt) record.firstSeenAt = record.createdAt || nowIso;
  }
  saveUsers(users);
  return record;
}

function setAwaitingPhone(telegramId, waiting) {
  const key = String(telegramId);
  const users = loadUsers();
  const record = users.find(user => String(user.telegramId) === key);
  if (waiting) awaitingPhone.add(key);
  else awaitingPhone.delete(key);
  if (record) {
    if (waiting) record.awaitingPhone = true;
    else delete record.awaitingPhone;
    saveUsers(users);
  }
}

function sessionExists(telegramId) {
  try {
    const creds = JSON.parse(readFileSync(join(tenantDir(telegramId), '.auth_info', 'creds.json'), 'utf8'));
    return creds.registered === true;
  } catch { return false; }
}

function countSavedSessions() {
  return loadUsers().filter(user => sessionExists(user.telegramId) || isWorkerAlive(workers.get(String(user.telegramId)))).length;
}

function isWorkerAlive(worker) {
  return Boolean(worker && worker.child && !worker.child.killed && worker.child.exitCode === null);
}

function clearPendingRelaunch(telegramId) {
  const key = String(telegramId);
  const timer = relaunchTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    relaunchTimers.delete(key);
  }
}

const PROGRESS_FRAMES = ['▰▱▱▱▱▱', '▰▰▰▱▱▱', '▱▰▰▱▱▱', '▱▱▱▰▱▱', '▱▱▱▱▰▱', '▱▱▱▱▱▰', '▱▱▱▱▱▱▰', '▱▱▱▱▰▱', '▱▱▰▱▱▱', '▱▰▱▱▱▱'];

function progressText(mode, frame = 0) {
  const title = mode === 'qr' ? 'PREPARING SECURE QR' : mode === 'resume' ? 'RECONNECTING SESSION' : 'GENERATING PAIRING CODE';
  const detail = mode === 'qr'
    ? '🔐 Creating a private WhatsApp connection…'
    : mode === 'resume' ? '🔄 Reconnecting to your saved WhatsApp session…' : '📱 Number received. Connecting securely to WhatsApp…';
  return `╭─ 🔄 <b>${title}</b> ─╮\n\n${detail}\n\n<code>[${PROGRESS_FRAMES[frame % PROGRESS_FRAMES.length]}]</code>\n\n⏳ Keep this chat open while we connect.`;
}

function editProgress(worker, text) {
  if (!worker.progressMessageId) return;
  if (worker.progressBusy) {
    worker.queuedProgressText = text;
    return;
  }
  worker.progressBusy = true;
  void telegram('editMessageText', {
    chat_id: worker.chatId, message_id: worker.progressMessageId, text, parse_mode: 'HTML',
  }).catch(() => {}).finally(() => {
    worker.progressBusy = false;
    const queued = worker.queuedProgressText;
    worker.queuedProgressText = null;
    if (queued) editProgress(worker, queued);
  });
}

function stopProgress(worker, finalText) {
  if (worker.progressTimer) clearInterval(worker.progressTimer);
  worker.progressTimer = null;
  if (worker.watchdogTimer) { clearTimeout(worker.watchdogTimer); worker.watchdogTimer = null; }
  if (finalText) editProgress(worker, finalText);
}

function animateProgress(worker, mode) {
  if (!worker.progressMessageId) return;
  let frame = 0;
  worker.progressTimer = setInterval(() => {
    frame = (frame + 1) % PROGRESS_FRAMES.length;
    editProgress(worker, progressText(mode, frame));
  }, 1200);
  worker.progressTimer.unref?.();
  // WATCHDOG (VPS hang fix): if the WhatsApp worker never reports back —
  // no code, no QR, no error, no connect — within 90 seconds, kill the
  // stuck attempt and tell the user clearly instead of animating
  // "GENERATING PAIRING CODE" forever. The worker child also has its own
  // 25s-per-attempt timeout now, so this is the last-resort safety net for
  // a hung socket / dead network / silent WhatsApp refusal.
  if (worker.watchdogTimer) clearTimeout(worker.watchdogTimer);
  worker.watchdogTimer = setTimeout(() => {
    if (!worker.progressMessageId) return;
    if (worker.connected || worker.lastPairingCode || worker.lastQr) return;
    console.error(`[worker ${worker.chatId}] pairing watchdog: no result after 90s — stopping stuck attempt.`);
    stopProgress(worker, '╭─ ⚠️ <b>PAIRING TIMED OUT</b> ─╮\n\nWhatsApp did not respond in time. This usually means the server/IP is slow or WhatsApp is rate-limiting pairing codes.\n\n1️⃣ Wait a few minutes and try again, or\n2️⃣ Use <b>PAIR WITH QR CODE</b> instead.\n\nSend /start to retry.');
    void sendMessage(worker.chatId, '⏱️ <b>Pairing timed out.</b>\nWhatsApp never returned a code. Try again from /start, or use PAIR WITH QR CODE.', { parse_mode: 'HTML' }).catch(() => {});
    try { worker.child.kill('SIGTERM'); } catch {}
  }, 90000);
  worker.watchdogTimer.unref?.();
}

async function beginWorker(telegramId, chatId, workerMode, phone = '', displayMode = workerMode) {
  const existing = workers.get(String(telegramId));
  if (isWorkerAlive(existing)) {
    await sendMessage(chatId, '🟢 <b>Session already running</b>\nUse 📊 STATUS to check it or ⏸ STOP to pause it.', { parse_mode: 'HTML' }).catch(() => {});
    return existing;
  }
  clearPendingRelaunch(telegramId);
  const progress = await sendMessage(chatId, progressText(displayMode), { parse_mode: 'HTML' });
  const worker = launchWorker(telegramId, chatId, workerMode, phone, true, progress.message_id);
  worker.progressMessageId = progress.message_id;
  animateProgress(worker, displayMode);
  return worker;
}

function scheduleRelaunch(telegramId, chatId, relaunchCount) {
  const key = String(telegramId);
  clearPendingRelaunch(key);
  const delay = Math.min(5000 * Math.pow(1.5, relaunchCount), 60000);
  console.log(`[worker ${key}] scheduling auto-reconnect in ${Math.round(delay)}ms (relaunch ${relaunchCount + 1}/${MAX_RELAUNCHES})`);
  const timer = setTimeout(() => {
    relaunchTimers.delete(key);
    if (parentShuttingDown) return;
    if (isWorkerAlive(workers.get(key))) return;
    if (!sessionExists(key)) return;
    // Re-check the channel gate before auto-reconnecting: if the user left
    // the channel while disconnected, free the slot instead of reviving it.
    void (async () => {
      if (!(await isChannelMember(key, { fresh: true }))) {
        console.log(`[gate] ${key} left the channel — freeing slot instead of reconnecting.`);
        await stopWorker(key, true);
        await sendJoinChannelGate(chatId, key, 'left');
        return;
      }
      launchWorker(key, chatId, 'number', '', true, null, relaunchCount + 1);
    })();
  }, delay);
  timer.unref?.();
  relaunchTimers.set(key, timer);
}

function launchWorker(telegramId, chatId, mode, phone = '', announce = true, progressMessageId = null, relaunchCount = 0) {
  const key = String(telegramId);
  const existing = workers.get(key);
  if (isWorkerAlive(existing)) {
    if (announce) void sendMessage(chatId, '🟢 <b>Session already running</b>\nUse 📊 STATUS to check it or ⏸ STOP to pause it.', { parse_mode: 'HTML' }).catch(() => {});
    return existing;
  }
  const dir = tenantDir(key);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, 'data'), { recursive: true, mode: 0o700 });
  const env = {
    ...process.env,
    QUEEN_TENANT_DIR: dir,
    QUEEN_ENV_FILE: join(dir, '.env'),
    QUEEN_PAIR_MODE: mode,
    PAIRING_NUMBER: phone,
    QUEEN_TELEGRAM_MANAGED: '1',
    OWNER_NUMBER: '',
    BOT_MODE: 'public',
  };
  const child = fork(childPath, [], { cwd: ROOT_DIR, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const worker = {
    child, chatId: String(chatId), mode, deleting: false, intentionalStop: false, terminal: false,
    connected: false, connectedAt: null, pairedAt: null, announce, progressMessageId, progressTimer: null, progressBusy: false,
    queuedProgressText: null, relaunchCount, lastPairingCode: '', lastQr: '',
  };
  workers.set(key, worker);
  child.on('message', message => void onWorkerMessage(key, worker, message));
  child.on('error', error => {
    console.error(`[worker ${key}]`, error.message);
    stopProgress(worker, '╭─ ⚠️ <b>CONNECTION ERROR</b> ─╮\n\nCould not start the WhatsApp connection. Please try again from /start.');
    void sendMessage(worker.chatId, `❌ WhatsApp worker error: ${error.message}`).catch(() => {});
  });
  child.on('exit', (code, signal) => {
    console.log(`[worker ${key}] exited code=${code} signal=${signal || 'none'}`);
    if (workers.get(key) === worker) workers.delete(key);
    if (worker.deleting) rmSync(dir, { recursive: true, force: true });

    // Auto-reconnect: a saved session whose worker crashed / was dropped by
    // the network must come back by itself — never leave the user staring at
    // "SESSION SAVED / bot stopped" with no way back except manual pairing.
    // Never relaunch when: the user pressed STOP/DISCONNECT, the parent is
    // shutting down, WhatsApp logged the session out (401) or replaced it
    // (440) — those need a fresh manual pairing — or there is no saved
    // session yet (pairing never completed).
    const canRelaunch = !parentShuttingDown
      && !worker.deleting
      && !worker.intentionalStop
      && !worker.terminal
      && relaunchCount < MAX_RELAUNCHES
      && sessionExists(key);

    if (canRelaunch) {
      stopProgress(worker, null);
      if (worker.announce) {
        void sendMessage(worker.chatId, '🔄 <b>WhatsApp connection dropped — reconnecting automatically…</b>\nYour session is saved. No need to pair again.', { parse_mode: 'HTML' }).catch(() => {});
      }
      scheduleRelaunch(key, worker.chatId, relaunchCount);
      return;
    }

    stopProgress(worker, code && code !== 0 ? '╭─ ⚠️ <b>PAIRING STOPPED</b> ─╮\n\nThe connection ended before pairing completed. Please try again from /start.' : null);
    if (worker.announce && code && code !== 0 && !worker.terminal) {
      void sendMessage(worker.chatId, '❌ Your WhatsApp session stopped. Send /start to pair again.').catch(() => {});
    }
  });
  return worker;
}

async function onWorkerMessage(telegramId, worker, message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'pairing_code') {
    const code = String(message.code || '').trim();
    // Validate FIRST: previously the UI said "CODE READY" and stopped the
    // progress animation before anyone checked a code actually existed —
    // the user saw "ready" with no code below it.
    if (!code) {
      await sendMessage(worker.chatId, '⏳ WhatsApp has not returned the pairing code yet — please wait a few seconds, it is still generating…').catch(() => {});
      return;
    }
    if (worker.lastPairingCode === code) return; // duplicate delivery — ignore
    worker.lastPairingCode = code;
    stopProgress(worker, '╭─ ✅ <b>PAIRING CODE READY</b> ─╮\n\nYour code has been generated. Copy it from the message below.');
    const reply_markup = { inline_keyboard: [[{ text: '📋 COPY CODE', copy_text: { text: code } }]] };
    const text = `╭─ 🔐 <b>WHATSAPP PAIRING CODE</b> ─╮\n\n<code>${escapeHtml(code)}</code>\n\n📋 Tap <b>COPY CODE</b>, then paste it into WhatsApp.\n\n📲 <b>Settings → Linked Devices → Link a device → Link with phone number instead</b>\n🔒 Keep this code private.`;
    try {
      await sendMessage(worker.chatId, text, { parse_mode: 'HTML', reply_markup });
    } catch (error) {
      console.error('[telegram] pairing code send failed, retrying:', error.message);
      await sendMessage(worker.chatId, text, { parse_mode: 'HTML', reply_markup }).catch(() => {});
    }
  } else if (message.type === 'pairing_qr') {
    const qr = String(message.qr || '');
    if (!qr || qr === worker.lastQr) return;
    worker.lastQr = qr;
    stopProgress(worker, '╭─ ✅ <b>QR CODE READY</b> ─╮\n\nScan the QR image below in WhatsApp now.');
    try {
      const png = await QRCode.toBuffer(qr, { type: 'png', width: 440, margin: 2, errorCorrectionLevel: 'M' });
      const form = new FormData();
      form.append('chat_id', worker.chatId);
      form.append('caption', '╭─ 📷 <b>SCAN TO CONNECT</b> ─╮\n\n1️⃣ Open <b>WhatsApp → Settings</b>.\n2️⃣ Tap <b>Linked Devices → Link a device</b>.\n3️⃣ Scan the QR code below.\n\n⏱️ Scan promptly; QR codes refresh.\n🔒 Never share this QR code.');
      form.append('parse_mode', 'HTML');
      form.append('photo', new Blob([png], { type: 'image/png' }), 'queen-zara-pairing.png');
      const response = await fetch(`${API}/sendPhoto`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.description || `Telegram sendPhoto ${response.status}`);
    } catch (error) {
      await sendMessage(worker.chatId, `❌ Could not send the QR code: ${error.message}. Stop this attempt and try PAIR WITH NUMBER.`).catch(() => {});
    }
  } else if (message.type === 'connected') {
    worker.connected = true;
    worker.connectedAt = Date.now();
    if (!worker.pairedAt) worker.pairedAt = Date.now();
    void notifyAdmin(`🟢 <b>WhatsApp connected</b>\n\n👤 User: <code>${escapeHtml(telegramId)}</code>\n📱 Session is now online.`);
    stopProgress(worker, '╭─ ✅ <b>WHATSAPP CONNECTED</b> ─╮\n\nYour private QUEEN ZARA MD session is online.');
    const reply_markup = { inline_keyboard: [
      [{ text: '📊 STATUS', callback_data: 'status' }, { text: '▶️ START / RESUME BOT', callback_data: 'pair_qr' }],
    ] };
    await sendMessage(worker.chatId,
      '╭─ ✅ CONNECTED ─╮\n\nYour WhatsApp is linked to <b>QUEEN ZARA MD</b>.\n🔒 The bot is now running on your account only.\n\n📱 Open WhatsApp and send <b>.menu</b> to see the commands.\n\nℹ️ If the bot ever stops, it reconnects by itself — or tap START / RESUME BOT.',
      { parse_mode: 'HTML', reply_markup }).catch(() => {});
  } else if (message.type === 'pairing_error' || message.type === 'startup_error') {
    stopProgress(worker, '╭─ ⚠️ <b>PAIRING FAILED</b> ─╮\n\nWhatsApp could not generate a code. Check the details below and try again.');
    await sendMessage(worker.chatId, `╭─ ⚠️ PAIRING FAILED ─╮\n\n${message.message || 'Unknown error'}\n\n↻ Please try again from /start.`).catch(() => {});
  } else if (message.type === 'connection_closed' && (message.loggedOut || message.replaced)) {
    // Terminal states: do NOT auto-relaunch (401/440 can never recover by
    // reconnecting). The worker exits right after this; exit handler sees
    // worker.terminal and stays down until the user pairs again.
    worker.terminal = true;
    stopProgress(worker);
    const text = message.loggedOut
      ? '⚠️ <b>WhatsApp disconnected</b>\nThis session was removed from Linked Devices. Send /start to pair again.'
      : '⚠️ <b>Session moved</b>\nThis WhatsApp account connected elsewhere, replacing this server session. Send /start to pair again if needed.';
    await sendMessage(worker.chatId, text, { parse_mode: 'HTML' }).catch(() => {});
  }
}

async function stopWorker(telegramId, unlink = false) {
  const key = String(telegramId);
  clearPendingRelaunch(key);
  const worker = workers.get(key);
  if (!worker) {
    if (unlink) rmSync(tenantDir(key), { recursive: true, force: true });
    return;
  }
  worker.intentionalStop = true;
  worker.deleting = unlink;
  stopProgress(worker, null);
  if (unlink) {
    try { worker.child.send({ type: 'logout' }); } catch {}
  } else {
    try { worker.child.kill('SIGTERM'); } catch {}
  }
  await new Promise(resolvePromise => {
    const timer = setTimeout(() => {
      try { worker.child.kill('SIGKILL'); } catch {}
      resolvePromise();
    }, 5000);
    worker.child.once('exit', () => { clearTimeout(timer); resolvePromise(); });
  });
  if (unlink) rmSync(tenantDir(key), { recursive: true, force: true });
}

// ── Channel-leave sweep ───────────────────────────────────────────────────────
// Every minute: anyone with a saved/live WhatsApp session who is no longer
// a channel member gets stopped AND unlinked (tenant deleted) — their
// device slot becomes free for someone else, exactly as requested.
// Fail-open: while the membership check is unavailable (bot not yet a
// channel admin), nobody is touched.
let sweepRunning = false;
async function sweepChannelLeavers() {
  if (!REQUIRED_CHANNEL || sweepRunning || parentShuttingDown) return;
  sweepRunning = true;
  try {
    for (const user of loadUsers()) {
      const telegramId = String(user.telegramId);
      const hasSession = sessionExists(telegramId) || isWorkerAlive(workers.get(telegramId));
      if (!hasSession) continue;
      const member = await isChannelMember(telegramId, { fresh: true });
      if (member) continue;
      console.log(`[gate] ${telegramId} is no longer in ${REQUIRED_CHANNEL} — stopping bot and freeing the slot.`);
      await notifyAdmin(`🚪 <b>User left the channel</b>\n\n👤 User: <code>${escapeHtml(telegramId)}</code>\n📢 Left ${escapeHtml(REQUIRED_CHANNEL)}\n🔌 Bot stopped, slot freed.`);
      await stopWorker(telegramId, true);
      await sendJoinChannelGate(user.chatId, telegramId, 'left');
    }
  } finally {
    sweepRunning = false;
  }
}


async function sendAdminDashboard(chatId) {
  const users = loadUsers();
  const totalUsers = users.length;
  const withSession = users.filter(u => sessionExists(u.telegramId)).length;
  const onlineNow = [...workers.values()].filter(w => isWorkerAlive(w)).length;
  const connectedNow = [...workers.values()].filter(w => w.connected).length;
  const free = Math.max(0, MAX_SESSIONS - countSavedSessions());
  const todayStr = new Date().toISOString().slice(0, 10);
  const newToday = users.filter(u => String(u.firstSeenAt || u.createdAt || '').slice(0, 10) === todayStr).length;
  const gateStatus = !REQUIRED_CHANNEL ? 'OFF (disabled)' : gateAvailable ? 'ENFORCED ✅' : 'OPEN (bot not channel admin)';
  const text = '╭─ 👑 <b>ADMIN DASHBOARD</b> ─╮\n\n'
    + `👥 Total users: <b>${totalUsers}</b>\n`
    + `🆕 New today: <b>${newToday}</b>\n`
    + `📱 Sessions saved: <b>${withSession}</b>\n`
    + `🟢 Workers running: <b>${onlineNow}</b> (connected: ${connectedNow})\n`
    + `💾 Allowed / Used / Free: <b>${MAX_SESSIONS} / ${countSavedSessions()} / ${free}</b>\n`
    + `📢 Channel gate: <b>${gateStatus}</b> (${escapeHtml(REQUIRED_CHANNEL || 'none')})\n`
    + `⏱️ Bot uptime: <b>${fmtDuration(Date.now() - botStartTime)}</b>\n`
    + `🤖 Bot: <b>@queen_zara_test_bot</b>\n\n`
    + 'Tap a button below — no commands needed.';
  const reply_markup = { inline_keyboard: [
    [{ text: '📢 BROADCAST', callback_data: 'admin_broadcast' }, { text: '🔄 REFRESH', callback_data: 'admin_dashboard' }],
    [{ text: '👥 USERS LIST', callback_data: 'admin_users' }],
    [{ text: '🏠 BACK TO MENU', callback_data: 'back_home' }],
  ] };
  await sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup });
}

async function sendAdminUsers(chatId) {
  const users = loadUsers();
  if (!users.length) { await sendMessage(chatId, '👥 No users yet.', { reply_markup: { inline_keyboard: [[{ text: '👑 ADMIN PANEL', callback_data: 'admin_dashboard' }]] } }); return; }
  const lines = users.slice(-30).map(u => {
    const live = isWorkerAlive(workers.get(String(u.telegramId)));
    const sess = sessionExists(u.telegramId);
    const st = live ? '🟢 online' : sess ? '🟡 saved' : '⚪ none';
    return `• <code>${escapeHtml(u.telegramId)}</code> — ${st} — since ${escapeHtml(String(u.firstSeenAt || u.createdAt || '-').slice(0, 10))}`;
  });
  const reply_markup = { inline_keyboard: [
    [{ text: '👑 ADMIN PANEL', callback_data: 'admin_dashboard' }, { text: '🏠 MENU', callback_data: 'back_home' }],
  ] };
  await sendMessage(chatId, `╭─ 👥 <b>USERS</b> (${users.length}) ─╮\n\n${lines.join('\n')}\n\nShowing last ${Math.min(30, users.length)}.`, { parse_mode: 'HTML', reply_markup });
}

async function sendMySession(chatId, telegramId) {
  const worker = workers.get(String(telegramId));
  const live = isWorkerAlive(worker);
  const sess = sessionExists(telegramId);
  let waNumber = '—';
  try {
    const credsPath = join(tenantDir(telegramId), '.auth_info', 'creds.json');
    const creds = JSON.parse(readFileSync(credsPath, 'utf8'));
    const meId = String(creds.me?.id || '');
    if (meId) waNumber = `+${meId.split('@')[0].split(':')[0].replace(/\D/g, '')}`;
  } catch {}
  const status = live ? (worker.connected ? '🟢 ONLINE' : '🟡 STARTING') : sess ? '🟡 SAVED (stopped)' : '⚪ NOT CONNECTED';
  const pairedAt = worker?.pairedAt ? new Date(worker.pairedAt).toISOString().slice(0, 10) : '—';
  const onlineFor = worker?.connectedAt ? fmtDuration(Date.now() - worker.connectedAt) : '—';
  const text = '╭─ 📱 <b>MY SESSION</b> ─╮\n\n'
    + `Status: <b>${status}</b>\n`
    + `WhatsApp: <b>${escapeHtml(waNumber)}</b>\n`
    + `Paired: <b>${pairedAt}</b>\n`
    + `Online for: <b>${onlineFor}</b>\n`
    + `Telegram ID: <code>${escapeHtml(telegramId)}</code>`;
  const reply_markup = { inline_keyboard: [
    [{ text: '📊 STATUS', callback_data: 'status' }, { text: '▶️ RESUME', callback_data: 'pair_qr' }],
  ] };
  await sendMessage(chatId, text, { parse_mode: 'HTML', reply_markup });
}

async function startBroadcast(chatId) {
  broadcastAwaiting = true;
  saveBroadcastState({ awaitingText: true, chatId: String(chatId), at: Date.now() });
  const reply_markup = { inline_keyboard: [
    [{ text: '❌ CANCEL BROADCAST', callback_data: 'admin_broadcast_cancel' }],
    [{ text: '👑 ADMIN PANEL', callback_data: 'admin_dashboard' }],
  ] };
  await sendMessage(chatId, '📢 <b>BROADCAST</b>\n\nSend the message text now — it will be sent to <b>all</b> Telegram users.\n\nTap ❌ CANCEL BROADCAST to stop.', { parse_mode: 'HTML', reply_markup });
}

async function doBroadcast(text, fromChatId) {
  const users = loadUsers();
  let sent = 0, failed = 0;
  for (const u of users) {
    try { await sendMessage(u.chatId, text, { parse_mode: 'HTML' }); sent++; }
    catch {
      try { await sendMessage(u.chatId, text); sent++; } catch { failed++; }
    }
    await new Promise(r => setTimeout(r, 60));
  }
  saveBroadcastState({ lastBroadcastAt: Date.now(), sent, failed });
  await sendMessage(fromChatId, `📢 <b>Broadcast done</b>\n\n✅ Sent: ${sent}\n❌ Failed: ${failed}\n👥 Total users: ${users.length}`, { parse_mode: 'HTML' });
}

async function handleAction(action, telegramId, chatId) {
  getUserRecord(telegramId, chatId);
  if (action === 'joined_check') {
    // "I JOINED" button: fresh membership check, then open the home menu.
    const member = await isChannelMember(telegramId, { fresh: true });
    if (!member) {
      await sendJoinChannelGate(chatId, telegramId, 'not-member');
      return;
    }
    await sendMessage(chatId, '✅ <b>Welcome aboard!</b> Membership confirmed 🎉', { parse_mode: 'HTML' }).catch(() => {});
    await sendHome(chatId, telegramId);
    return;
  }
  if (action === 'my_session') { await sendMySession(chatId, telegramId); return; }
  if (action === 'back_home') { await sendHome(chatId, telegramId); return; }
  if (action === 'admin_dashboard' || action === 'admin_users' || action === 'admin_broadcast' || action === 'admin_broadcast_cancel') {
    if (!isTelegramAdmin(telegramId)) { await sendMessage(chatId, '🔒 <b>Admin only.</b>', { parse_mode: 'HTML' }); return; }
    if (action === 'admin_dashboard') await sendAdminDashboard(chatId);
    else if (action === 'admin_users') await sendAdminUsers(chatId);
    else if (action === 'admin_broadcast_cancel') {
      broadcastAwaiting = false; saveBroadcastState({});
      await sendMessage(chatId, '📢 Broadcast cancelled.', { reply_markup: { inline_keyboard: [[{ text: '👑 ADMIN PANEL', callback_data: 'admin_dashboard' }]] } });
    }
    else await startBroadcast(chatId);
    return;
  }
  // Everything else (pair / resume / status / stop / disconnect) is gated:
  // non-members cannot use the bot at all — not even to resume a linked
  // WhatsApp session.
  if (!(await requireChannelMember(telegramId, chatId))) return;
  if (action === 'pair_qr') {
    setAwaitingPhone(telegramId, false);
    if (isWorkerAlive(workers.get(String(telegramId)))) {
      await sendMessage(chatId, '🟢 <b>Your WhatsApp session is already running.</b>\nUse 📊 STATUS or ⏸ STOP.', { parse_mode: 'HTML' });
      return;
    }
    if (sessionExists(telegramId)) {
      await beginWorker(telegramId, chatId, 'qr', '', 'resume');
      return;
    }
    if (countSavedSessions() >= MAX_SESSIONS) {
      await sendMessage(chatId, `⚠️ <b>Session limit reached</b>\nThis server currently allows ${MAX_SESSIONS} WhatsApp sessions.` , { parse_mode: 'HTML' });
      return;
    }
    await beginWorker(telegramId, chatId, 'qr');
  } else if (action === 'pair_number') {
    setAwaitingPhone(telegramId, false);
    if (isWorkerAlive(workers.get(String(telegramId)))) {
      await sendMessage(chatId, '🟢 <b>Your WhatsApp session is already running.</b>\nUse 📊 STATUS or ⏸ STOP.', { parse_mode: 'HTML' });
      return;
    }
    if (sessionExists(telegramId)) {
      await beginWorker(telegramId, chatId, 'number', '', 'resume');
      return;
    }
    setAwaitingPhone(telegramId, true);
    await sendMessage(chatId, '📱 <b>Enter your WhatsApp number</b>\n\nInclude the country code (8–15 digits, numbers only).\n<i>Example: 2526XXXXXXXX</i>', { parse_mode: 'HTML' });
  } else if (action === 'status') {
    const worker = workers.get(String(telegramId));
    if (isWorkerAlive(worker)) {
      await sendMessage(chatId, worker.connected
        ? '╭─ 🟢 SESSION ACTIVE ─╮\nYour WhatsApp bot is running and connected. Send .menu on WhatsApp to use it.'
        : '╭─ 🟢 SESSION ACTIVE ─╮\nYour WhatsApp bot is running. Check the messages above if pairing is still in progress.');
    } else if (sessionExists(telegramId)) {
      const reply_markup = { inline_keyboard: [[{ text: '▶️ START / RESUME BOT', callback_data: 'pair_qr' }]] };
      await sendMessage(chatId, '╭─ 🟡 SESSION SAVED ─╮\nYour session is safe, but the bot is currently stopped.\nTap below to start it again — no re-pairing needed.',
        { reply_markup });
    } else {
      await sendMessage(chatId, '╭─ ⚪ NOT CONNECTED ─╮\nChoose 📷 PAIR WITH QR CODE or 🔢 PAIR WITH NUMBER to get started.');
    }
  } else if (action === 'stop') {
    setAwaitingPhone(telegramId, false);
    clearPendingRelaunch(telegramId);
    if (!isWorkerAlive(workers.get(String(telegramId)))) {
      await sendMessage(chatId, 'ℹ️ <b>Nothing to stop</b>\nYour saved WhatsApp session is still safe.', { parse_mode: 'HTML' });
      return;
    }
    await stopWorker(telegramId, false);
    await sendMessage(chatId, '╭─ ⏸ BOT PAUSED ─╮\nYour session is saved. Send /start and choose a pairing option whenever you want to resume.');
  } else if (action === 'disconnect') {
    setAwaitingPhone(telegramId, false);
    clearPendingRelaunch(telegramId);
    await stopWorker(telegramId, true);
    await sendMessage(chatId, '╭─ 🔌 DISCONNECTED ─╮\nYour server session data was deleted.\n\nTo fully unlink the device, open WhatsApp → Settings → Linked Devices → QUEEN ZARA MD → Log out.');
  }
}

async function handleMessage(message) {
  const chat = message.chat;
  const telegramId = String(message.from?.id || '');
  if (!telegramId || !chat?.id) return;
  if (chat.type !== 'private') {
    await sendMessage(chat.id, '🔒 For your privacy, please pair your WhatsApp in a private chat with this bot.');
    return;
  }
  const text = String(message.text || '').trim();
  if (/^\/(start|menu)(?:@\w+)?(?:\s|$)/i.test(text)) {
    getUserRecord(telegramId, chat.id);
    if (!(await requireChannelMember(telegramId, chat.id))) return;
    await sendHome(chat.id, telegramId);
    return;
  }
  if (/^\/(admin|dashboard)(?:@\w+)?$/i.test(text)) {
    getUserRecord(telegramId, chat.id);
    if (!isTelegramAdmin(telegramId)) { await sendMessage(chat.id, '🔒 <b>Admin only.</b>\nThis panel is for the bot owner.', { parse_mode: 'HTML' }); return; }
    await sendAdminDashboard(chat.id); return;
  }
  if (/^\/broadcast(?:@\w+)?$/i.test(text)) {
    getUserRecord(telegramId, chat.id);
    if (!isTelegramAdmin(telegramId)) { await sendMessage(chat.id, '🔒 <b>Admin only.</b>', { parse_mode: 'HTML' }); return; }
    await startBroadcast(chat.id); return;
  }
  if (/^\/cancelbroadcast(?:@\w+)?$/i.test(text)) {
    broadcastAwaiting = false; saveBroadcastState({});
    await sendMessage(chat.id, '📢 Broadcast cancelled.'); return;
  }
  if (/^\/(mysession|session)(?:@\w+)?$/i.test(text)) {
    getUserRecord(telegramId, chat.id);
    await sendMySession(chat.id, telegramId); return;
  }
  if (broadcastAwaiting && isTelegramAdmin(telegramId)) {
    broadcastAwaiting = false; saveBroadcastState({});
    await doBroadcast(text, chat.id); return;
  }
  // /status, /stop, /disconnect and phone-number pairing all go through
  // handleAction/handleMessage gating below — non-members get the join gate.
  if (/^\/status(?:@\w+)?$/i.test(text)) return handleAction('status', telegramId, chat.id);
  if (/^\/stop(?:@\w+)?$/i.test(text)) return handleAction('stop', telegramId, chat.id);
  if (/^\/(disconnect|unlink)(?:@\w+)?$/i.test(text)) return handleAction('disconnect', telegramId, chat.id);

  const phone = text.replace(/\D/g, '');
  const looksLikePhone = /^\+?[\d\s().-]{8,25}$/.test(text) && /^\d{8,15}$/.test(phone);
  if (awaitingPhone.has(telegramId) || looksLikePhone) {
    if (!(await requireChannelMember(telegramId, chat.id))) return;
    if (!/^\d{8,15}$/.test(phone)) {
      await sendMessage(chat.id, '⚠️ <b>Invalid number</b>\nEnter 8–15 digits including the country code. Do not include + or spaces.', { parse_mode: 'HTML' });
      return;
    }
    setAwaitingPhone(telegramId, false);
    if (isWorkerAlive(workers.get(telegramId))) {
      await sendMessage(chat.id, '🟢 <b>Your WhatsApp session is already starting.</b>\nPlease wait for the current pairing result.', { parse_mode: 'HTML' });
      return;
    }
    if (countSavedSessions() >= MAX_SESSIONS) {
      await sendMessage(chat.id, `⚠️ <b>Session limit reached</b>\nThis server currently allows ${MAX_SESSIONS} WhatsApp sessions.`, { parse_mode: 'HTML' });
      return;
    }
    await beginWorker(telegramId, chat.id, 'number', phone);
    return;
  }
  if (!(await requireChannelMember(telegramId, chat.id))) return;
  await sendMessage(chat.id, '👑 Send /start to open the <b>QUEEN ZARA MD</b> menu.', { parse_mode: 'HTML' });
}

async function handleUpdate(update) {
  if (update.message) return handleMessage(update.message);
  if (update.callback_query) {
    const query = update.callback_query;
    const chat = query.message?.chat;
    await telegram('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    if (!chat || chat.type !== 'private' || !query.from?.id) return;
    return handleAction(String(query.data || ''), query.from.id, chat.id);
  }
}

async function restoreWorkers() {
  for (const user of loadUsers()) {
    if (sessionExists(user.telegramId) && !isWorkerAlive(workers.get(String(user.telegramId)))) {
      // Boot-time gate: never revive a session whose owner left the channel.
      if (!(await isChannelMember(user.telegramId, { fresh: true }))) {
        console.log(`[gate] ${user.telegramId} left the channel — freeing slot at boot.`);
        rmSync(tenantDir(user.telegramId), { recursive: true, force: true });
        continue;
      }
      launchWorker(user.telegramId, user.chatId, 'number', '', false);
      // Stagger restarts so a server reboot doesn't fire every WhatsApp
      // login in the same millisecond (rate-limit / replaced-session risk).
      await new Promise(resolvePromise => setTimeout(resolvePromise, 400));
    }
  }
}

async function main() {
  await telegram('deleteWebhook', { drop_pending_updates: false }).catch(error => {
    console.warn('[telegram] deleteWebhook:', error.message);
  });
  botStartTime = Date.now();
  const me = await telegram('getMe');
  console.log(`[telegram] @${me.username} ready; max WhatsApp sessions=${MAX_SESSIONS}`);
  for (const user of loadUsers()) if (user.awaitingPhone) awaitingPhone.add(String(user.telegramId));
  if (loadBroadcastState().awaitingText) broadcastAwaiting = true;
  await restoreWorkers();
  if (REQUIRED_CHANNEL) {
    console.log(`[gate] channel gate enabled for ${REQUIRED_CHANNEL} (${REQUIRED_CHANNEL_URL}); sweep every ${GATE_SWEEP_MS / 1000}s.`);
    setInterval(() => { void sweepChannelLeavers(); }, GATE_SWEEP_MS).unref?.();
  }
  let offset = 0;
  while (true) {
    try {
      const updates = await telegram('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query'] });
      for (const update of updates || []) {
        offset = update.update_id + 1;
        try { await handleUpdate(update); }
        catch (error) { console.error('[telegram] update failed:', error.message); }
      }
    } catch (error) {
      console.error('[telegram] polling error:', error.message);
      await new Promise(resolvePromise => setTimeout(resolvePromise, 3000));
    }
  }
}

function shutdownParent() {
  if (parentShuttingDown) return;
  parentShuttingDown = true;
  for (const timer of relaunchTimers.values()) clearTimeout(timer);
  relaunchTimers.clear();
  for (const worker of workers.values()) {
    worker.intentionalStop = true;
    try { worker.child.kill('SIGTERM'); } catch {}
  }
  process.exit(0);
}

process.on('SIGINT', shutdownParent);
process.on('SIGTERM', shutdownParent);

main().catch(error => {
  console.error('Telegram bot failed:', error.message);
  process.exit(1);
});
