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
const workers = new Map();
const awaitingPhone = new Set();
const childPath = join(ROOT_DIR, 'index.js');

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
  return String(value).replace(/[&<>\"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', "'": '&#39;' })[character]);
}

async function sendMessage(chatId, text, extra = {}) {
  return telegram('sendMessage', { chat_id: chatId, text, ...extra });
}

async function sendHome(chatId) {
  const caption = '👑 <b>QUEEN ZARA MD</b>\n\n✨ <b>Your WhatsApp. Your private bot.</b>\n🔒 Your session, settings, and data stay isolated from other users.\n\n👇 <b>Choose how to connect:</b>';
  const reply_markup = { inline_keyboard: [
    [{ text: '📷 PAIR WITH QR CODE', callback_data: 'pair_qr' }],
    [{ text: '🔢 PAIR WITH NUMBER', callback_data: 'pair_number' }],
    [{ text: '📊 STATUS', callback_data: 'status' }, { text: '⏸ STOP', callback_data: 'stop' }],
    [{ text: '🔌 DISCONNECT', callback_data: 'disconnect' }],
  ] };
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
  if (!record) {
    record = { telegramId: String(telegramId), chatId: String(chatId), createdAt: new Date().toISOString() };
    users.push(record);
  } else {
    record.chatId = String(chatId);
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
  return loadUsers().filter(user => sessionExists(user.telegramId) || workers.has(String(user.telegramId))).length;
}

const PROGRESS_FRAMES = ['▰▱▱▱▱▱', '▰▰▱▱▱▱', '▱▰▰▱▱▱', '▱▱▰▱▱▱', '▱▱▱▰▱▱', '▱▱▱▱▰▱', '▱▱▱▱▱▰', '▱▱▱▱▰▱', '▱▱▱▰▱▱', '▱▱▰▱▱▱'];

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
}

async function beginWorker(telegramId, chatId, workerMode, phone = '', displayMode = workerMode) {
  const progress = await sendMessage(chatId, progressText(displayMode), { parse_mode: 'HTML' });
  const worker = launchWorker(telegramId, chatId, workerMode, phone, true, progress.message_id);
  worker.progressMessageId = progress.message_id;
  animateProgress(worker, displayMode);
  return worker;
}

function launchWorker(telegramId, chatId, mode, phone = '', announce = true, progressMessageId = null) {
  const key = String(telegramId);
  const existing = workers.get(key);
  if (existing && !existing.child.killed && existing.child.exitCode === null) {
    if (announce) void sendMessage(chatId, '🟢 <b>Session already running</b>\nUse 📊 STATUS to check it or ⏸ STOP to pause it.', { parse_mode: 'HTML' });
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
  const worker = { child, chatId: String(chatId), mode, deleting: false, announce, progressMessageId, progressTimer: null, progressBusy: false, queuedProgressText: null };
  workers.set(key, worker);
  child.on('message', message => void onWorkerMessage(key, worker, message));
  child.on('error', error => {
    console.error(`[worker ${key}]`, error.message);
    stopProgress(worker, '╭─ ⚠️ <b>CONNECTION ERROR</b> ─╮\n\nCould not start the WhatsApp connection. Please try again from /start.');
    void sendMessage(worker.chatId, `❌ WhatsApp worker error: ${error.message}`).catch(() => {});
  });
  child.on('exit', (code, signal) => {
    stopProgress(worker, code && code !== 0 ? '╭─ ⚠️ <b>PAIRING STOPPED</b> ─╮\n\nThe connection ended before pairing completed. Please try again from /start.' : null);
    if (workers.get(key) === worker) workers.delete(key);
    if (worker.deleting) rmSync(dir, { recursive: true, force: true });
    console.log(`[worker ${key}] exited code=${code} signal=${signal || 'none'}`);
    if (worker.announce && code && code !== 0) {
      void sendMessage(worker.chatId, '❌ Your WhatsApp session stopped. Send /start to pair again.').catch(() => {});
    }
  });
  return worker;
}

async function onWorkerMessage(telegramId, worker, message) {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'pairing_code') {
    stopProgress(worker, '╭─ ✅ <b>PAIRING CODE READY</b> ─╮\n\nYour code has been generated. Copy it from the message below.');
    const code = String(message.code || '');
    if (!code) {
      await sendMessage(worker.chatId, '⚠️ WhatsApp did not return a pairing code. Please try again from /start.').catch(() => {});
      return;
    }
    const reply_markup = { inline_keyboard: [[{ text: '📋 COPY CODE', copy_text: { text: code } }]] };
    await sendMessage(worker.chatId,
      `╭─ 🔐 <b>WHATSAPP PAIRING CODE</b> ─╮\n\n<code>${escapeHtml(code)}</code>\n\n📋 Tap <b>COPY CODE</b>, then paste it into WhatsApp.\n\n📲 <b>Settings → Linked Devices → Link a device → Link with phone number instead</b>\n🔒 Keep this code private.`,
      { parse_mode: 'HTML', reply_markup }).catch(console.error);
  } else if (message.type === 'pairing_qr') {
    stopProgress(worker, '╭─ ✅ <b>QR CODE READY</b> ─╮\n\nScan the QR image below in WhatsApp now.');
    try {
      const png = await QRCode.toBuffer(message.qr, { type: 'png', width: 440, margin: 2, errorCorrectionLevel: 'M' });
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
    stopProgress(worker, '╭─ ✅ <b>WHATSAPP CONNECTED</b> ─╮\n\nYour private QUEEN ZARA MD session is online.');
    await sendMessage(worker.chatId, '╭─ ✅ CONNECTED ─╮\n\nYour WhatsApp is linked to <b>QUEEN ZARA MD</b>.\n🔒 The bot is now running on your account only.', { parse_mode: 'HTML' }).catch(() => {});
  } else if (message.type === 'pairing_error' || message.type === 'startup_error') {
    stopProgress(worker, '╭─ ⚠️ <b>PAIRING FAILED</b> ─╮\n\nWhatsApp could not generate a code. Check the details below and try again.');
    await sendMessage(worker.chatId, `╭─ ⚠️ PAIRING FAILED ─╮\n\n${message.message || 'Unknown error'}\n\n↻ Please try again from /start.`).catch(() => {});
  } else if (message.type === 'connection_closed' && (message.loggedOut || message.replaced)) {
    stopProgress(worker);
    const text = message.loggedOut
      ? '⚠️ <b>WhatsApp disconnected</b>\nThis session was removed from Linked Devices. Send /start to pair again.'
      : '⚠️ <b>Session moved</b>\nThis WhatsApp account connected elsewhere, replacing this server session.';
    await sendMessage(worker.chatId, text, { parse_mode: 'HTML' }).catch(() => {});
  }
}

async function stopWorker(telegramId, unlink = false) {
  const key = String(telegramId);
  const worker = workers.get(key);
  if (!worker) {
    if (unlink) rmSync(tenantDir(key), { recursive: true, force: true });
    return;
  }
  worker.deleting = unlink;
  if (unlink) {
    try { worker.child.send({ type: 'logout' }); } catch {}
  } else {
    worker.child.kill('SIGTERM');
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

async function handleAction(action, telegramId, chatId) {
  getUserRecord(telegramId, chatId);
  if (action === 'pair_qr') {
    setAwaitingPhone(telegramId, false);
    if (workers.has(String(telegramId))) {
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
    if (workers.has(String(telegramId))) {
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
    await sendMessage(chatId, worker ? '╭─ 🟢 SESSION ACTIVE ─╮\nYour WhatsApp bot is running. Check the messages above if pairing is still in progress.'
      : sessionExists(telegramId) ? '╭─ 🟡 SESSION SAVED ─╮\nYour session is safe, but the bot is currently stopped.'
        : '╭─ ⚪ NOT CONNECTED ─╮\nChoose 📷 PAIR WITH QR CODE or 🔢 PAIR WITH NUMBER to get started.');
  } else if (action === 'stop') {
    setAwaitingPhone(telegramId, false);
    if (!workers.has(String(telegramId))) {
      await sendMessage(chatId, 'ℹ️ <b>Nothing to stop</b>\nYour saved WhatsApp session is still safe.', { parse_mode: 'HTML' });
      return;
    }
    await stopWorker(telegramId, false);
    await sendMessage(chatId, '╭─ ⏸ BOT PAUSED ─╮\nYour session is saved. Send /start and choose a pairing option whenever you want to resume.');
  } else if (action === 'disconnect') {
    setAwaitingPhone(telegramId, false);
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
    await sendHome(chat.id);
    return;
  }
  if (/^\/status(?:@\w+)?$/i.test(text)) return handleAction('status', telegramId, chat.id);
  if (/^\/stop(?:@\w+)?$/i.test(text)) return handleAction('stop', telegramId, chat.id);
  if (/^\/(disconnect|unlink)(?:@\w+)?$/i.test(text)) return handleAction('disconnect', telegramId, chat.id);

  const phone = text.replace(/\D/g, '');
  const looksLikePhone = /^\+?[\d\s().-]{8,25}$/.test(text) && /^\d{8,15}$/.test(phone);
  if (awaitingPhone.has(telegramId) || looksLikePhone) {
    if (!/^\d{8,15}$/.test(phone)) {
      await sendMessage(chat.id, '⚠️ <b>Invalid number</b>\nEnter 8–15 digits including the country code. Do not include + or spaces.', { parse_mode: 'HTML' });
      return;
    }
    setAwaitingPhone(telegramId, false);
    if (workers.has(telegramId)) {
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
    if (sessionExists(user.telegramId)) {
      launchWorker(user.telegramId, user.chatId, 'number', '', false);
      await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
    }
  }
}

async function main() {
  await telegram('deleteWebhook', { drop_pending_updates: false }).catch(error => {
    console.warn('[telegram] deleteWebhook:', error.message);
  });
  const me = await telegram('getMe');
  console.log(`[telegram] @${me.username} ready; max WhatsApp sessions=${MAX_SESSIONS}`);
  for (const user of loadUsers()) if (user.awaitingPhone) awaitingPhone.add(String(user.telegramId));
  await restoreWorkers();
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

process.on('SIGINT', () => {
  for (const worker of workers.values()) worker.child.kill('SIGTERM');
  process.exit(0);
});
process.on('SIGTERM', () => {
  for (const worker of workers.values()) worker.child.kill('SIGTERM');
  process.exit(0);
});

main().catch(error => {
  console.error('Telegram bot failed:', error.message);
  process.exit(1);
});
