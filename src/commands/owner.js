import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { formatRuntime, getMessageText, userNumber, displayUser, realPhoneNumber } from '../lib/format.js';
import { askKnightAi, buildAiChatPrompt, pushAiHistory, chunkText } from './ai.js';
import { getBotName, getBotDesc, getBotImageUrl, getBotSongUrl, getBotBio, uploadToCatbox, DEFAULT_BOT_NAME, DEFAULT_BOT_DESC, DEFAULT_MENU_IMAGE_URL, DEFAULT_MENU_AUDIO_URL, getBotLanguage, normalizeLanguage, SUPPORTED_LANGUAGES, getLanguageInfo, isMenuImageEnabled, isMenuAudioEnabled } from '../lib/bot-settings.js';
import { fontStyles, arabicFontStyles, isArabicFontKey, normalizeFontName, getCurrentFont, getFontDisplayName, transformWithFont } from '../lib/font-transformer.js';
import { t as tr } from '../lib/i18n.js';
import { AUTH_DIR, OWNER_SETTINGS_FILE, TMP_DIR } from '../lib/paths.js';

// ── QUEEN ZARA MD · OWNER COMMANDS ──────────────────────────────────────────
// Owner-only (the number this bot is linked to). `.getpp` is PUBLIC.
// Settings persist in data/owner-settings.json across restarts.

const SETTINGS_FILE = OWNER_SETTINGS_FILE;

export function getDefaultAnticallMsg() {
  const n = getBotName();
  return (
    `╭━━〔 📞 ${n} 〕━━╮\n` +
    '┃ 👋 Hello {username} (+{number})\n' +
    '┃ 📵 Calls are disabled on this number.\n' +
    '┃ 🎥 Call type: {calltype}\n' +
    '┃ 📅 {date} • {time}\n' +
    '┃ 💬 Please send a message instead.\n' +
    '╰━━━━━━━━━━━━━━━━━━━━╯\n' +
    `© ${n}`
  );
}

export function getDefaultPmblockerMsg() {
  const n = getBotName();
  return (
    `╭━━〔 🔒 ${n} 〕━━╮\n` +
    '┃ 👋 Hello {username} (+{number})\n' +
    '┃ ⛔ This is an automated bot number.\n' +
    '┃ 📵 Direct messages are not allowed.\n' +
    '┃ 📅 {date} • {time}\n' +
    '┃ 💬 Please use the group instead.\n' +
    '╰━━━━━━━━━━━━━━━━━━━━╯\n' +
    `© ${n}`
  );
}

// Backwards-compatible static defaults (dynamic versions above are preferred).
export const DEFAULT_ANTICALL_MSG = getDefaultAnticallMsg();
export const DEFAULT_PMBLOCKER_MSG = getDefaultPmblockerMsg();

const DEFAULT_SETTINGS = {
  mode: 'public', // 'public' | 'private'
  prefix: '.', // fallback; effective prefix comes from handler wiring
  antidelete: false,
  autoreact: false,
  autoreactEmojis: ['❤️', '🔥', '👑', '✨', '🚀'],
  autostatusview: false,
  statusreact: false,
  statusReactEmoji: '❤️',
  statusReactEmojis: ['❤️', '🔥', '😍', '👑', '✨', '🚀'],
  autotyping: false,
  autoread: false,
  anticall: false,
  anticallMsg: '',
  pmblocker: false,
  pmblockerMsg: '',
  aianswer: false, // AI auto-reply: answer + chat with anyone who messages this number
  vvDestination: 'chat', // 'chat' (default) | 'owner' — where .vv sends revealed media
  botName: '', // .setbotname (empty = QUEEN ZARA MD)
  botDesc: '', // .setbotdesc footer (empty = POWERED BY NAGIIP STAR 🔥)
  menuImageUrl: '', // .setbotimage Catbox URL (empty = configured Catbox default)
  menuAudioUrl: '', // .setbotsong Catbox URL (empty = configured Catbox default)
  botFont: 'default', // .setbotfont (default = normal text)
  language: 'en', // .setlanguage en|ar|so (default English)
  menuImageEnabled: true, // .botsettings image on|off — menu picture on/off
  menuAudioEnabled: true, // .botsettings music on|off — menu music on/off
};

// ── persistent settings ─────────────────────────────────────────────────────

export function getOwnerSettings() {
  try {
    if (existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'));
      return { ...DEFAULT_SETTINGS, ...raw };
    }
  } catch (error) {
    console.error('[owner-settings] read failed:', error.message);
  }
  return { ...DEFAULT_SETTINGS };
}

export function updateOwnerSettings(patch) {
  const next = { ...getOwnerSettings(), ...patch };
  try {
    mkdirSync(dirname(SETTINGS_FILE), { recursive: true });
    const tmp = `${SETTINGS_FILE}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(tmp, SETTINGS_FILE);
  } catch (error) {
    console.error('[owner-settings] write failed:', error.message);
  }
  return next;
}

export function getEffectivePrefix(fallbackPrefix) {
  const saved = getOwnerSettings().prefix;
  return saved && saved.trim() ? saved.trim() : (fallbackPrefix || '.');
}

export function getStatusReactEmojis(settings) {
  const s = settings || getOwnerSettings();
  if (Array.isArray(s.statusReactEmojis) && s.statusReactEmojis.filter(Boolean).length) {
    return s.statusReactEmojis.filter(Boolean);
  }
  if (typeof s.statusReactEmoji === 'string' && s.statusReactEmoji.trim()) {
    return s.statusReactEmoji.trim().split(/\s+/).filter(Boolean);
  }
  return [...DEFAULT_SETTINGS.statusReactEmojis];
}

function pickStatusReactEmoji(settings) {
  const pool = getStatusReactEmojis(settings);
  return pool[Math.floor(Math.random() * pool.length)] || '❤️';
}

// ── identity helpers ────────────────────────────────────────────────────────

function numOf(jid) {
  return String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

function identitiesOf(...values) {
  const set = new Set();
  for (const v of values.filter(Boolean)) {
    const raw = String(v);
    set.add(raw);
    set.add(raw.split('@')[0].split(':')[0]);
    set.add(numOf(raw));
  }
  return set;
}

export function isBotOwner({ sock, msg, ownerNumber }) {
  if (msg?.key?.fromMe) return true;
  const botIds = identitiesOf(sock?.user?.id, sock?.user?.lid);
  const senderIds = identitiesOf(
    msg?.key?.participant, msg?.key?.participantAlt,
    msg?.key?.remoteJidAlt, msg?.key?.remoteJid,
  );
  if (ownerNumber && senderIds.has(String(ownerNumber).replace(/\D/g, ''))) return true;
  for (const id of botIds) if (id && senderIds.has(id)) return true;
  return false;
}

// ── template rendering ──────────────────────────────────────────────────────

function renderTemplate(template, vars) {
  const now = new Date();
  const defaults = {
    username: vars.username || 'User',
    number: vars.number || '',
    date: now.toLocaleDateString('en-GB', { timeZone: 'Africa/Mogadishu', day: '2-digit', month: '2-digit', year: 'numeric' }),
    time: now.toLocaleTimeString('en-US', { timeZone: 'Africa/Mogadishu', hour: 'numeric', minute: '2-digit', second: '2-digit' }),
    datetime: `${now.toLocaleDateString('en-GB', { timeZone: 'Africa/Mogadishu' })} ${now.toLocaleTimeString('en-US', { timeZone: 'Africa/Mogadishu', hour: 'numeric', minute: '2-digit' })}`,
    calltype: vars.calltype || 'Voice',
  };
  return String(template).replace(/\{(username|number|date|time|datetime|calltype)\}/gi, (_, k) => defaults[k.toLowerCase()] ?? '');
}

// ── command definitions ─────────────────────────────────────────────────────

export const ownerCommandDefinitions = [
  { name: 'mode', usage: '.mode public|private', description: 'Show or change bot mode (public/private). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'clearsession', usage: '.clearsession confirm', description: 'Delete the linked session (.auth_info) — bot will log out. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setprefix', usage: '.setprefix <prefix> | .setprefix (show current)', description: 'Change or show the command prefix. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'antidelete', usage: '.antidelete on|off', description: 'When someone deletes a message, resend its full content here. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'cleartmp', usage: '.cleartmp', description: 'Delete temporary files in data/tmp. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'settings', usage: '.settings', description: 'Show all owner settings at a glance. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setpp', usage: '.setpp (reply to an image)', description: 'Set the bot profile picture from a replied image. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'getpp', usage: '.getpp [number] (or reply to a message)', description: 'Send someone profile picture. Public: reply to a message or add a number.', category: 'OWNER COMMANDS' },
  { name: 'creategr', usage: '.creategr <group name>', description: 'Create a new WhatsApp group with you as a member. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'autoreact', usage: '.autoreact on|off', description: 'Auto-react to every incoming message (DMs and groups). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setautoreactemoji', usage: '.setautoreactemoji <emoji...>', description: 'Set the emoji(s) used by autoreact. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'autostatusview', usage: '.autostatusview on|off', description: 'Automatically view (read) everyone status posts. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'statusreact', usage: '.statusreact on|off', description: 'Auto-react (like) status posts with a random emoji from your list. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setstatusreactemoji', usage: '.setstatusreactemoji <emoji...>', description: 'Set the emoji(s) used for status reactions (random each time). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'autotyping', usage: '.autotyping on|off', description: 'Show "typing…" presence when a message arrives (sends nothing). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'autoread', usage: '.autoread on|off', description: 'Automatically mark incoming messages as read. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'anticall', usage: '.anticall on|off', description: 'Automatically reject incoming calls. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'anticallmsg', usage: '.anticallmsg <text> | .anticallmsg (show)', description: 'Set/show the message sent after rejecting a call. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'pmblocker', usage: '.pmblocker on|off', description: 'Block anyone who DMs this number (after sending your warning). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'pmblockersetmsg', usage: '.pmblockersetmsg <text> | .pmblockersetmsg (show)', description: 'Set/show the PM-blocker warning message. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'aianswer', usage: '.aianswer on|off', description: 'AI auto-answer: when ON, the AI replies and chats with anyone who sends a message to this number (DMs and groups). Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setbio', usage: '.setbio <text> | .setbio (show current)', description: 'Change the bot profile bio (About). No args shows the current bio. Owner only.', category: 'OWNER COMMANDS' },
  { name: 'setbotname', usage: '.setbotname <new name> | .setbotname (show) | .setbotname reset', description: 'BOT SETTINGS: change the bot name everywhere (menu, help, stickers, welcome, AI, bio). No args shows current name + how to use. Owner only.', category: 'BOT SETTINGS' },
  { name: 'setbotimage', usage: '.setbotimage (reply to image) | .setbotimage <image URL> | .setbotimage (show) | .setbotimage reset', description: 'BOT SETTINGS: change the menu image. Reply to an image (auto-uploaded to Catbox) or give an image URL. No args shows current image. Owner only.', category: 'BOT SETTINGS' },
  { name: 'setbotsong', usage: '.setbotsong (reply to audio) | .setbotsong <audio URL> | .setbotsong (show) | .setbotsong reset', description: 'BOT SETTINGS: change the menu music. Reply to an audio (auto-uploaded to Catbox) or give an audio URL. No args shows current music. Owner only.', category: 'BOT SETTINGS' },
  { name: 'setbotdesc', usage: '.setbotdesc <text> | .setbotdesc (show) | .setbotdesc reset', description: 'BOT SETTINGS: change the footer text under the menu (default: POWERED BY NAGIIP STAR). No args shows current text. Owner only.', category: 'BOT SETTINGS' },
  { name: 'setbotfont', usage: '.setbotfont <font> | .setbotfont (show/list) | .setbotfont reset', description: 'BOT SETTINGS: change the font of ALL bot responses (numbers, @mentions, links and code stay unchanged). No args lists fonts. Owner only.', category: 'BOT SETTINGS' },
  { name: 'setlanguage', usage: '.setlanguage en|ar|so | .setlanguage (show) | .setlanguage reset', description: 'BOT SETTINGS: choose bot language — English (default), Arabic or Somali. Owner only.', category: 'BOT SETTINGS' },
  { name: 'botsettings', usage: '.botsettings [show|image on/off|music on/off|language <code>|reset [all|image|music|language|name|desc|font]]', description: 'BOT SETTINGS: show all settings, turn menu image/music on or off, change language, or reset one/all. Owner only.', category: 'BOT SETTINGS' },
];

const OWNER_COMMANDS = new Set(ownerCommandDefinitions.map(c => c.name));
export function isOwnerCommand(command) { return OWNER_COMMANDS.has(command); }

// ── small utils ─────────────────────────────────────────────────────────────

function messageContext(msg) {
  return msg.message?.extendedTextMessage?.contextInfo
    || msg.message?.imageMessage?.contextInfo
    || msg.message?.videoMessage?.contextInfo
    || msg.message?.documentMessage?.contextInfo
    || msg.message?.audioMessage?.contextInfo
    || {};
}

function quotedMessageOf(msg) {
  return messageContext(msg).quotedMessage || null;
}

function preferPhoneJid(...candidates) {
  const list = candidates.filter(Boolean);
  return list.find(j => String(j).endsWith('@s.whatsapp.net')) || list[0] || '';
}

function quotedSenderJid(msg) {
  const ctx = messageContext(msg);
  return preferPhoneJid(ctx.participant, ctx.participantAlt, msg.key.participantAlt, msg.key.participant, msg.key.remoteJidAlt, msg.key.remoteJid);
}

function ownerDmJid(sock, ownerNumber) {
  const n = String(ownerNumber || '').replace(/\D/g, '') || numOf(sock?.user?.id);
  return /^\d{8,15}$/.test(n) ? `${n}@s.whatsapp.net` : '';
}

function onOff(value) { return value ? 'ON ✅' : 'OFF ❌'; }
function onOffL(value) { return value ? tr('on') : tr('off'); }

function parseToggle(args, current) {
  const v = args[0]?.toLowerCase();
  if (['on', 'enable', 'enabled', 'true', '1'].includes(v)) return true;
  if (['off', 'disable', 'disabled', 'false', '0'].includes(v)) return false;
  if (!v) return !current;
  return null;
}

async function downloadBuffer(node, type) {
  const stream = await downloadContentFromMessage(node, type);
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// ── status / bio helpers (.save, .sendtostatushd, .setbio) ───────────────────
// ── bio helper (.setbio) ──────────────────────────────────────────────────────

export const DEFAULT_BOT_BIO = 'QUEEN ZARA MD BOT 🔥';
export function getDefaultBotBio() { return getBotBio(); }

async function fetchCurrentBio(sock) {
  // No official "get my status" API in Baileys; usync returns it.
  try {
    const [result] = await sock.onWhatsApp(sock.user.id.split(':')[0] + '@s.whatsapp.net').catch(() => []);
    return result?.status || '';
  } catch { return ''; }
}

// Called from index.js when the connection opens: keep the profile bio at
// the QUEEN ZARA MD default (owner can change it later with .setbio).
export async function ensureDefaultBio(sock) {
  try {
    if (typeof sock.updateProfileStatus !== 'function') return;
    const bio = getDefaultBotBio();
    await sock.updateProfileStatus(bio);
    console.log(`[bio] profile bio set to: ${bio}`);
  } catch (error) {
    console.warn('[bio] could not set default bio:', error.message);
  }
}

// Resolve the QUOTED sender as a full JID (keeps @lid vs @s.whatsapp.net
// intact — never rebuilds a phone JID from LID digits, and never falls
// back to the current sender: a bare .getpp in a group with no reply has
// no target and must show usage instead of fetching the caller's photo).
function resolveQuotedSenderJid(msg) {
  const ctx = messageContext(msg);
  const hasQuote = Boolean(ctx.quotedMessage || ctx.participant || ctx.participantAlt || ctx.stanzaId);
  if (!hasQuote) return '';
  const candidates = [
    ctx.participantAlt,
    ctx.participant,
  ].filter(Boolean);
  // Prefer a real phone JID when WhatsApp provides both identities.
  return candidates.find(j => String(j).endsWith('@s.whatsapp.net')) || candidates[0] || '';
}

// 1:1 chat partner JIDs (remoteJid + its Alt identity), for DM .getpp.
function dmPartnerJids(msg) {
  const remote = msg.key.remoteJid;
  if (!remote || remote.endsWith('@g.us') || remote.endsWith('@broadcast')) return [];
  return [msg.key.remoteJidAlt, remote].filter(Boolean);
}

function resolveTargetNumber(args, msg) {
  const explicit = (args[0] || '').replace(/\D/g, '');
  if (/^\d{8,15}$/.test(explicit)) return explicit;
  const sender = resolveQuotedSenderJid(msg);
  // Only trust the quoted digits when it is a phone JID — LID digits are
  // NOT a phone number and must never be turned into @s.whatsapp.net.
  if (String(sender).endsWith('@s.whatsapp.net')) {
    const n = numOf(sender);
    return /^\d{8,15}$/.test(n) ? n : '';
  }
  return '';
}

// Baileys 7: chats can be addressed by phone number (@s.whatsapp.net) or by
// hidden LID (@lid). profilePictureUrl needs the right one, so .getpp tries
// the direct JID, the LID<->PN mappings, and both types ('image' then
// 'preview'), then downloads the bytes itself so a flaky URL send cannot
// fail the command.
async function fetchProfilePicture(sock, targetJids) {
  const lidMapping = sock.signalRepository?.lidMapping;
  const jidSet = new Set();
  const queue = [...targetJids].filter(Boolean);
  const addJid = (j) => { if (j && !jidSet.has(j)) { jidSet.add(j); queue.push(j); } };
  for (const j of targetJids) {
    if (!j) continue;
    jidSet.add(j);
    try {
      if (String(j).endsWith('@lid') && typeof lidMapping?.getPNForLID === 'function') {
        addJid(await lidMapping.getPNForLID(j));
      } else if (String(j).endsWith('@s.whatsapp.net') && typeof lidMapping?.getLIDForPN === 'function') {
        addJid(await lidMapping.getLIDForPN(j));
      }
    } catch {}
  }
  const errors = [];
  for (const jid of [...jidSet]) {
    for (const type of ['image', 'preview']) {
      try {
        const url = await sock.profilePictureUrl(jid, type);
        if (!url) continue;
        const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) { errors.push(`${type}@${jid}: HTTP ${res.status}`); continue; }
        const buffer = Buffer.from(await res.arrayBuffer());
        // Accept any plausible image; only reject empty/non-image bodies.
        const looksImage = buffer.length > 100
          && (buffer[0] === 0xff && buffer[1] === 0xd8
            || buffer.toString('ascii', 0, 4) === 'RIFF'
            || buffer.toString('ascii', 1, 4) === 'PNG'
            || buffer.toString('ascii', 0, 3) === 'GIF');
        if (looksImage) return { buffer, url, jid, type };
        errors.push(`${type}@${jid}: tiny response (${buffer.length}B)`);
      } catch (error) {
        errors.push(`${type}@${jid}: ${error.message}`);
      }
    }
  }
  const err = new Error(errors.length ? errors.join(' | ') : 'WhatsApp returned no picture URL');
  err.isNoPicture = !errors.length;
  throw err;
}

function dirStats(dir) {
  if (!existsSync(dir)) return { files: 0, bytes: 0 };
  let files = 0; let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) { const s = dirStats(p); files += s.files; bytes += s.bytes; }
    else { files += 1; try { bytes += statSync(p).size; } catch {} }
  }
  return { files, bytes };
}

// ── command executor ────────────────────────────────────────────────────────

export async function executeOwnerCommand({ sock, msg, command, args, reply, ownerNumber, startedAt, prefix }) {
  const jid = msg.key.remoteJid;
  const settings = getOwnerSettings();

  if (command !== 'getpp' && !isBotOwner({ sock, msg, ownerNumber })) {
    await reply(`🔒 *${tr('ownerOnly')}*`);
    return;
  }

  switch (command) {
    case 'mode': {
      const want = args[0]?.toLowerCase();
      if (!want) {
        await reply(`🔐 *Bot Mode*\n\nCurrent mode: *${settings.mode}*\n\nUsage: ${prefix}mode public|private\n• public — everyone can use general commands\n• private — only the owner can use commands`);
        return;
      }
      if (!['public', 'private'].includes(want)) { await reply(`⚠️ Usage: ${prefix}mode public|private`); return; }
      updateOwnerSettings({ mode: want });
      await reply(`✅ Bot mode changed to *${want}*.`);
      return;
    }

    case 'setprefix': {
      const current = getEffectivePrefix(prefix);
      if (!args[0]) {
        await reply(`🔖 *Current Prefix*\n\nPrefix now: \` ${current} \`\n\nChange it with: ${current}setprefix <new prefix>\nExample: ${current}setprefix !`);
        return;
      }
      const next = args[0].trim();
      if (!next || next.length > 3 || /\s/.test(next)) {
        await reply('⚠️ Prefix must be 1–3 characters with no spaces. Example: .setprefix !');
        return;
      }
      updateOwnerSettings({ prefix: next });
      await reply(`✅ Prefix changed to \`${next}\`\n\nUse ${next}menu to test it. (Old prefix ${current} no longer works.)`);
      return;
    }

    case 'cleartmp': {
      const before = dirStats(TMP_DIR);
      if (existsSync(TMP_DIR)) {
        for (const entry of readdirSync(TMP_DIR)) {
          try { rmSync(join(TMP_DIR, entry), { recursive: true, force: true }); } catch {}
        }
      }
      const after = dirStats(TMP_DIR);
      await reply(`🧹 *Temp Cleared*\n\nDeleted ${before.files} file(s) (${(before.bytes / 1024).toFixed(1)} KB).\nRemaining: ${after.files} file(s).`);
      return;
    }

    case 'clearsession': {
      if (args[0]?.toLowerCase() !== 'confirm') {
        await reply('⚠️ *Clear Session — Are you sure?*\n\nThis deletes the linked WhatsApp session (.auth_info) and the bot will be logged out. You will need to pair again.\n\nConfirm with: .clearsession confirm');
        return;
      }
      await reply('🧹 Clearing session… bot will log out now.');
      try { sock?.end(undefined); } catch {}
      setTimeout(() => {
        try { rmSync(AUTH_DIR, { recursive: true, force: true }); } catch (e) { console.error('[clearsession]', e.message); }
        console.log('[clearsession] .auth_info deleted. Restart the bot and pair again.');
        process.exit(0);
      }, 800);
      return;
    }

    case 'settings': {
      const s = getOwnerSettings();
      const effPrefix = getEffectivePrefix(prefix);
      await reply(
        `╭━━〔 ⚙️ ${getBotName()} ${tr('botSettingsTitle')} 〕━━╮\n` +
        `┃ 🔐 ${tr('mode')}: ${s.mode === 'private' ? tr('privateMode') : tr('publicMode')}\n` +
        `┃ 🔖 ${tr('prefix')}: ${effPrefix}\n` +
        `┃ 🗑️ Antidelete: ${onOff(s.antidelete)}\n` +
        `┃ 😀 Autoreact: ${onOff(s.autoreact)} ${s.autoreact ? `(${s.autoreactEmojis.join(' ')})` : ''}\n` +
        `┃ 👁️ Autostatusview: ${onOff(s.autostatusview)}\n` +
        `┃ ❤️ Statusreact: ${onOff(s.statusreact)} ${s.statusreact ? `(${getStatusReactEmojis(s).join(' ')})` : ''}\n` +
        `┃ ⌨️ Autotyping: ${onOff(s.autotyping)}\n` +
        `┃ ✔️ Autoread: ${onOff(s.autoread)}\n` +
        `┃ 📵 Anticall: ${onOff(s.anticall)}\n` +
        `┃ 🔒 Pmblocker: ${onOff(s.pmblocker)}\n` +
        `┃ 🤖 Aianswer: ${onOff(s.aianswer)}\n` +
        `┃ 🏷️ ${tr('name')}: ${getBotName()}${s.botName ? '' : ' ' + tr('defaultTag')}\n` +
        `┃ 📝 ${tr('desc')}: ${getBotDesc()}${s.botDesc ? '' : ' ' + tr('defaultTag')}\n` +
        `┃ 🖼️ Bot Image: ${getBotImageUrl() || DEFAULT_MENU_IMAGE_URL}\n` +
        `┃ 🎵 Bot Song: ${getBotSongUrl() || DEFAULT_MENU_AUDIO_URL}\n` +
        `┃ 🔤 ${tr('font')}: ${getFontDisplayName(getCurrentFont())} (${getCurrentFont()})\n` +
        `┃ 🌍 ${tr('language')}: ${getLanguageInfo().flag} ${getLanguageInfo().name} (${getLanguageInfo().code})\n` +
        `┃ 🖼️ ${tr('menuImage')}: ${onOffL(isMenuImageEnabled())}\n` +
        `┃ 🎵 ${tr('menuMusic')}: ${onOffL(isMenuAudioEnabled())}\n` +
        `┃ ⏱️ ${tr('uptime')}: ${startedAt ? formatRuntime((Date.now() - startedAt) / 1000) : '-'}\n` +
        `╰━━━━━━━━━━━━━━━━━━━━╯\n\nToggle any with ${effPrefix}<setting> on|off`,
      );
      return;
    }

    case 'setpp': {
      const quoted = quotedMessageOf(msg);
      const imageNode = quoted?.imageMessage || msg.message?.imageMessage;
      if (!imageNode) { await reply('🖼️ Reply to an *image* with .setpp to set it as the bot profile picture.'); return; }
      try {
        const buffer = await downloadBuffer(imageNode, 'image');
        const selfJid = sock.user?.id;
        if (!selfJid) throw new Error('Bot identity (sock.user.id) unavailable');
        await sock.updateProfilePicture(selfJid, buffer);
        await reply('✅ Bot profile picture updated.');
      } catch (error) {
        console.error('[setpp]', error.message);
        const reason = /image processing library/i.test(error.message)
          ? 'Image library (sharp) is missing — run: npm install'
          : (error.output?.statusCode === 429 ? 'WhatsApp rate limit (429) — wait a few minutes and try again.' : 'Reply to a recent image and try again.');
        await reply(`❌ Could not set profile picture.\nReason: ${reason}\nDetail: ${error.message}`);
      }
      return;
    }

    case 'getpp': {
      const number = resolveTargetNumber(args, msg);
      const quotedJid = number ? '' : resolveQuotedSenderJid(msg);
      const targetJids = [];
      if (number) targetJids.push(`${number}@s.whatsapp.net`);
      if (quotedJid && !targetJids.includes(quotedJid)) targetJids.push(quotedJid);
      // DM fallback: replying in a 1:1 chat — the other side is remoteJid.
      for (const partnerJid of dmPartnerJids(msg)) {
        if (!targetJids.includes(partnerJid)) targetJids.push(partnerJid);
      }
      if (!targetJids.length) {
        await reply('🖼️ Usage: reply to someone message with .getpp\nor: .getpp <number> (e.g. .getpp 252612345678)');
        return;
      }
      const phoneJid = targetJids.find(j => String(j).endsWith('@s.whatsapp.net'));
      const label = number ? `+${number}` : (phoneJid ? `+${numOf(phoneJid)}` : await displayUser(sock, targetJids[0] || '', { fallback: 'that person' }));
      try {
        const { buffer } = await fetchProfilePicture(sock, targetJids);
        await sock.sendMessage(jid, { image: buffer, caption: `🖼️ Profile picture of ${label}`, mimetype: 'image/jpeg' }, { quoted: msg });
      } catch (error) {
        console.error('[getpp]', label, error.message);
        if (error.isNoPicture || /no picture|returned no/i.test(error.message || '')) {
          await reply(`🖼️ No visible profile picture found for ${label}.\n\nThis can also happen when the person hides their photo from non-contacts, or when WhatsApp has not synced it yet — try again in a few minutes.`);
        } else {
          await reply(`🖼️ Could not fetch the profile picture of ${label} right now.\n\nDetail: ${error.message}\n\nPlease try again in a moment.`);
        }
      }
      return;
    }

    case 'creategr': {
      const name = args.join(' ').trim().slice(0, 100);
      if (!name) { await reply(`👥 Usage: ${prefix}creategr <group name>\nExample: ${prefix}creategr QUEEN ZARA FAMILY`); return; }
      try {
        const selfNumber = numOf(sock.user?.id);
        const participants = selfNumber ? [`${selfNumber}@s.whatsapp.net`] : [];
        let group;
        try {
          group = await sock.groupCreate(name, participants);
        } catch {
          group = await sock.groupCreate(name, []);
        }
        await reply(`✅ Group created: *${name}*\n🔗 https://chat.whatsapp.com/${group.code || '(code pending — check group info)'}\n🆔 ${group.id}`);
      } catch (error) {
        console.error('[creategr]', error.message);
        await reply('❌ Could not create the group. WhatsApp may be limiting new groups right now — try again later.');
      }
      return;
    }

    case 'antidelete': {
      const v = parseToggle(args, settings.antidelete);
      if (v === null) { await reply(`Usage: ${prefix}antidelete on|off`); return; }
      updateOwnerSettings({ antidelete: v });
      await reply(v ? '✅ Antidelete ON — deleted messages will be resent to you here (DMs) / in the group.' : '❌ Antidelete OFF.');
      return;
    }

    case 'autoreact': {
      const v = parseToggle(args, settings.autoreact);
      if (v === null) { await reply(`Usage: ${prefix}autoreact on|off`); return; }
      updateOwnerSettings({ autoreact: v });
      await reply(v ? `✅ Autoreact ON — reacting to every message with ${settings.autoreactEmojis.join(' ')}` : '❌ Autoreact OFF.');
      return;
    }

    case 'setautoreactemoji': {
      const emojis = args.filter(Boolean);
      if (!emojis.length) {
        await reply(`😀 Current autoreact emojis: ${settings.autoreactEmojis.join(' ')}\n\nSet new ones: ${prefix}setautoreactemoji ❤️ 🔥 👑`);
        return;
      }
      updateOwnerSettings({ autoreactEmojis: emojis.slice(0, 10) });
      await reply(`✅ Autoreact emojis set: ${emojis.slice(0, 10).join(' ')}`);
      return;
    }

    case 'autostatusview': {
      const v = parseToggle(args, settings.autostatusview);
      if (v === null) { await reply(`Usage: ${prefix}autostatusview on|off`); return; }
      updateOwnerSettings({ autostatusview: v });
      await reply(v ? '✅ Autostatusview ON — new statuses will be viewed automatically.' : '❌ Autostatusview OFF.');
      return;
    }

    case 'statusreact': {
      const v = parseToggle(args, settings.statusreact);
      if (v === null) { await reply(`Usage: ${prefix}statusreact on|off`); return; }
      updateOwnerSettings({ statusreact: v });
      await reply(v ? `✅ Statusreact ON — statuses will be reacted with a random emoji: ${getStatusReactEmojis(settings).join(' ')}` : '❌ Statusreact OFF.');
      return;
    }

    case 'setstatusreactemoji': {
      const emojis = args.filter(Boolean);
      if (!emojis.length) { await reply(`❤️ Current status react emojis: ${getStatusReactEmojis(settings).join(' ')}\n\nChange it (one or many, picked at random): ${prefix}setstatusreactemoji 🔥 😍 👑`); return; }
      const picked = emojis.slice(0, 10);
      updateOwnerSettings({ statusReactEmoji: picked[0], statusReactEmojis: picked });
      await reply(`✅ Status react emojis set: ${picked.join(' ')}\nEach status will get one at random.`);
      return;
    }

    case 'autotyping': {
      const v = parseToggle(args, settings.autotyping);
      if (v === null) { await reply(`Usage: ${prefix}autotyping on|off`); return; }
      updateOwnerSettings({ autotyping: v });
      await reply(v ? '✅ Autotyping ON — "typing…" will show when messages arrive (nothing is sent).' : '❌ Autotyping OFF.');
      return;
    }

    case 'autoread': {
      const v = parseToggle(args, settings.autoread);
      if (v === null) { await reply(`Usage: ${prefix}autoread on|off`); return; }
      updateOwnerSettings({ autoread: v });
      await reply(v ? '✅ Autoread ON — incoming messages will be marked read automatically.' : '❌ Autoread OFF.');
      return;
    }

    case 'anticall': {
      const v = parseToggle(args, settings.anticall);
      if (v === null) { await reply(`Usage: ${prefix}anticall on|off`); return; }
      updateOwnerSettings({ anticall: v });
      await reply(v ? '✅ Anticall ON — incoming calls will be rejected automatically.' : '❌ Anticall OFF.');
      return;
    }

    case 'anticallmsg': {
      if (!args.length) {
        const current = settings.anticallMsg || getDefaultAnticallMsg();
        await reply(`📵 *Anticall Message (current)*\n\n${current}\n\nTokens: {username} {number} {date} {time} {calltype}\nReset: ${prefix}anticallmsg reset`);
        return;
      }
      if (args[0].toLowerCase() === 'reset') {
        updateOwnerSettings({ anticallMsg: '' });
        await reply('✅ Anticall message reset to default.');
        return;
      }
      updateOwnerSettings({ anticallMsg: args.join(' ').trim().slice(0, 1500) });
      await reply('✅ Anticall message saved.');
      return;
    }

    case 'pmblocker': {
      const v = parseToggle(args, settings.pmblocker);
      if (v === null) { await reply(`Usage: ${prefix}pmblocker on|off`); return; }
      updateOwnerSettings({ pmblocker: v });
      await reply(v ? '✅ Pmblocker ON — anyone who DMs this number gets your warning, then blocked. (Groups unaffected.)' : '❌ Pmblocker OFF.');
      return;
    }

    case 'pmblockersetmsg': {
      if (!args.length) {
        const current = settings.pmblockerMsg || getDefaultPmblockerMsg();
        await reply(`🔒 *Pmblocker Message (current)*\n\n${current}\n\nTokens: {username} {number} {date} {time}\nReset: ${prefix}pmblockersetmsg reset`);
        return;
      }
      if (args[0].toLowerCase() === 'reset') {
        updateOwnerSettings({ pmblockerMsg: '' });
        await reply('✅ Pmblocker message reset to default.');
        return;
      }
      updateOwnerSettings({ pmblockerMsg: args.join(' ').trim().slice(0, 1500) });
      await reply('✅ Pmblocker message saved.');
      return;
    }

    case 'aianswer': {
      const v = parseToggle(args, settings.aianswer);
      if (v === null) { await reply(`Usage: ${prefix}aianswer on|off`); return; }
      updateOwnerSettings({ aianswer: v });
      await reply(v
        ? '✅ Aianswer ON — when someone sends a message to this number (DM or group), the AI will answer and chat with them automatically.\n\nNote: commands (starting with the prefix) are never auto-answered.'
        : '❌ Aianswer OFF.');
      return;
    }

    case 'setbio': {
      const text = args.join(' ').trim();
      if (!text) {
        const current = await fetchCurrentBio(sock).catch(() => '');
        await reply(`📝 *Profile Bio (About)*\n\nCurrent: ${current || '(could not read it — WhatsApp usync did not return it)'}\n\nChange it:\n${prefix}setbio <new bio text>\nReset to default:\n${prefix}setbio reset`);
        return;
      }
      if (text.toLowerCase() === 'reset') {
        try {
          const bio = getDefaultBotBio();
          await sock.updateProfileStatus(bio);
          await reply(`✅ Bio reset to default:\n\n${bio}`);
        } catch (error) {
          console.error('[setbio]', error.message);
          await reply(`❌ Could not reset the bio.\n\nReason: ${error.message}\n\nWhatsApp limits bio changes — wait a few minutes and try again.`);
        }
        return;
      }
      if (text.length > 139) {
        await reply('⚠️ That bio is too long (WhatsApp About allows max 139 characters). Shorten it and try again.');
        return;
      }
      try {
        await sock.updateProfileStatus(text);
        await reply(`✅ *Bio updated*\n\n${text}`);
      } catch (error) {
        console.error('[setbio]', error.message);
        await reply(`❌ Could not update the bio.\n\nReason: ${error.message}\n\nWhatsApp limits bio changes — wait a few minutes and try again.`);
      }
      return;
    }

    case 'setbotname': {
      const current = getBotName();
      const text = args.join(' ').trim();
      if (!text) {
        await reply(
          `🏷️ *BOT NAME*\n\n` +
          `Current name: *${current}*${settings.botName ? '' : ' (default)'}\n\n` +
          `*How to change it:*\n` +
          `${prefix}setbotname <new name>\n` +
          `Example: ${prefix}setbotname NAGIIP MD\n\n` +
          `*Options:*\n` +
          `• ${prefix}setbotname — show current name (this message)\n` +
          `• ${prefix}setbotname reset — back to default (${DEFAULT_BOT_NAME})\n` +
          `• ${prefix}setbotname <new name> — change everywhere\n\n` +
          `After changing, the new name appears in:\n` +
          `• .menu / .help title + footer area\n` +
          `• Stickers: .brat pack = "<new name> Brat", publisher = <new name>; .sticker / .take / .attp pack = <new name>\n` +
          `• .ping / .alive / .runtime / .owner, welcome message\n` +
          `• AI identity, anticall / pmblocker default messages\n` +
          `• Profile bio becomes "<new name> BOT 🔥"\n\n` +
          `Saved automatically — survives bot restarts.`
        );
        return;
      }
      if (['reset', 'default'].includes(text.toLowerCase())) {
        updateOwnerSettings({ botName: '' });
        try { await sock.updateProfileStatus(`${DEFAULT_BOT_NAME} BOT 🔥`); } catch {}
        await reply(`✅ Bot name reset to default: *${DEFAULT_BOT_NAME}*\n\nType ${prefix}menu to see it everywhere.`);
        return;
      }
      const name = text.slice(0, 40);
      if (name.length < 2) { await reply('⚠️ Bot name is too short. Example: .setbotname NAGIIP MD'); return; }
      updateOwnerSettings({ botName: name });
      let bioNote = 'Bio was not changed (WhatsApp limit — wait a few minutes, then try .setbio).';
      try { await sock.updateProfileStatus(`${name} BOT 🔥`); bioNote = `Profile bio updated to "${name} BOT 🔥".`; } catch {}
      await reply(
        `✅ *Bot name changed!*\n\n` +
        `Old: ${current}\nNew: *${name}*\n\n` +
        `${bioNote}\n\n` +
        `Updated everywhere:\n` +
        `• Menu / Help title\n` +
        `• Sticker pack: .brat = "${name} Brat", publisher = "${name}"; .sticker/.take/.attp = "${name}"\n` +
        `• .ping / .alive / .owner / welcome / AI\n\n` +
        `Type ${prefix}menu to confirm.`
      );
      return;
    }

    case 'setbotdesc': {
      const current = getBotDesc();
      const text = args.join(' ').trim();
      if (!text) {
        await reply(
          `📝 *BOT DESC (footer)*\n\n` +
          `Current footer:\n© *${current}*${settings.botDesc ? '' : ' (default)'}\n\n` +
          `*How to change it:*\n` +
          `${prefix}setbotdesc <new text>\n` +
          `Example: ${prefix}setbotdesc POWERED BY NAGIIP STAR 🔥\n\n` +
          `*Options:*\n` +
          `• ${prefix}setbotdesc — show current footer (this message)\n` +
          `• ${prefix}setbotdesc reset — back to default (${DEFAULT_BOT_DESC})\n` +
          `• ${prefix}setbotdesc <text> — set new footer (shown as © *<text>* under .menu/.help)\n\n` +
          `Saved automatically — survives restarts.`
        );
        return;
      }
      if (['reset', 'default'].includes(text.toLowerCase())) {
        updateOwnerSettings({ botDesc: '' });
        await reply(`✅ Bot desc reset to default:\n© *${DEFAULT_BOT_DESC}*\n\nType ${prefix}menu to see it.`);
        return;
      }
      const desc = text.slice(0, 120);
      updateOwnerSettings({ botDesc: desc });
      await reply(`✅ *Bot desc changed!*\n\nNew footer:\n© *${desc}*\n\nType ${prefix}menu / ${prefix}help to see it at the bottom.`);
      return;
    }


    case 'setbotfont': {
      const langNow = getBotLanguage();
      const isAr = langNow === 'ar';
      const fontList = isAr
        ? Object.entries(arabicFontStyles).map(([key, v]) => `• ${key} — ${v.name}`).join('\n')
        : Object.entries(fontStyles).map(([key, v]) => `• ${key} — ${v.name}`).join('\n');
      const currentKey = getCurrentFont();
      const currentName = getFontDisplayName(currentKey);
      const rawArg = args.join(' ').trim();
      if (!rawArg) {
        if (isAr) {
          const arPreview = Object.keys(arabicFontStyles)
            .map(k => `➤ ${k} - ${transformWithFont('السلام عليكم QUEEN ZARA', k)}`).join('\n');
          await reply(
            `╭──❍「 *إعدادات الخط* 」❍\n` +
            `│ *الخط الحالي:* ${currentName} (${currentKey})\n` +
            `│\n` +
            `│ *الخطوط العربية المتاحة:*\n` +
            `│ ${arPreview.replaceAll('\n', '\n│ ')}\n` +
            `│\n` +
            `│ *كيفية التغيير:*\n` +
            `│ ${prefix}setbotfont <font>\n` +
            `│ مثال: ${prefix}setbotfont arbold\n` +
            `│\n` +
            `│ *ملاحظة:* الخطوط اللاتينية لا تعمل مع العربية، لذلك هذه الخطوط مصممة خصيصًا للعربية.\n` +
            `│ الأرقام والروابط والرموز تبقى كما هي.\n` +
            `│\n` +
            `╰─────────❍`
          );
          return;
        }
        const previewLines = ['default','bold','italic','monospace','fancy','double','sans','tiny','smallcaps','serifitalic','serifbold','underline','strike']
          .map(k => `➤ ${k} - ${transformWithFont('Nagiip Star MD', k)}`).join('\n');
        await reply(
          `╭──❍「 *FONT SETTINGS* 」❍\n` +
          `│ \n` +
          `│ *Current Font:* ${currentName} (${currentKey})\n` +
          `│\n` +
          `│ *Available Fonts:*\n` +
          `│ ${previewLines.replaceAll('\n', '\n│ ')}\n` +
          `│\n` +
          `│ *How to change it:*\n` +
          `│ ${prefix}setbotfont <font>\n` +
          `│ Example: ${prefix}setbotfont sans\n` +
          `│\n` +
          `│ *Options:*\n` +
          `│ • ${prefix}setbotfont — show current font + list (this message)\n` +
          `│ • ${prefix}setbotfont reset — back to Default (normal text)\n` +
          `│ • ${prefix}setbotfont <font> — apply to ALL bot replies\n` +
          `│\n` +
          `│ *Note:* numbers, @mentions, links/URLs and code stay unchanged.\n` +
          `│ Everything else (menu, help, ping, stickers text, AI replies...) uses the new font.\n` +
          `│\n` +
          `╰─────────❍`
        );
        return;
      }
      const lower = rawArg.toLowerCase();
      if (['reset','default','normal','off','none'].includes(lower)) {
        updateOwnerSettings({ botFont: isAr ? 'ardefault' : 'default' });
        await reply(isAr
          ? `✅ *تم تحديث الخط!*\n\n*الخط الجديد:* العربية الافتراضية (ardefault)\n\nأصبحت الردود نصًا عاديًا.\nاكتب ${prefix}menu للتحقق.`
          : `✅ *Font Updated!*\n\n*New Font:* Default (normal text)\n\nBot responses are back to normal text.\nType ${prefix}menu to confirm.`);
        return;
      }
      const fontKey = normalizeFontName(rawArg);
      if (!fontKey) {
        await reply(isAr
          ? `❌ *خط غير صالح!*\n\nالخطوط العربية المتاحة:\n${fontList}\n\n*مثال:* ${prefix}setbotfont arbold\n*إعادة الضبط:* ${prefix}setbotfont reset`
          : `❌ *Invalid Font!*\n\nAvailable fonts:\n${fontList}\n\n*Example:* ${prefix}setbotfont sans\n*Reset:* ${prefix}setbotfont reset`);
        return;
      }
      // Wrong-script guard: Latin font while Arabic, or Arabic font while non-Arabic.
      if (isAr && !isArabicFontKey(fontKey)) {
        await reply(`⚠️ الخط «${fontKey}» لاتيني ولا يعمل مع العربية.\n\nاستخدم خطًا عربيًا: ardefault, arbold, arunderline, arstrike, arfancy, arsmall\n\nمثال: ${prefix}setbotfont arbold`);
        return;
      }
      if (!isAr && isArabicFontKey(fontKey)) {
        await reply(`⚠️ Font "${fontKey}" is an Arabic font — it only works when the language is Arabic.\n\nFirst set: ${prefix}setlanguage ar\nThen: ${prefix}setbotfont ${fontKey}`);
        return;
      }
      updateOwnerSettings({ botFont: fontKey });
      const previewSample = isAr ? 'السلام عليكم QUEEN ZARA 123' : `${getBotName()} — Hello World 123`;
      const preview = transformWithFont(previewSample, fontKey);
      await reply(isAr
        ? `✅ *تم تحديث الخط!*\n\n*الخط الجديد:* ${getFontDisplayName(fontKey)} (${fontKey})\n*معاينة:* ${preview}\n\nمن الآن ستستخدم جميع ردود البوت هذا الخط — عدا الأرقام والروابط والرموز.\n\nاكتب ${prefix}menu للتحقق في كل مكان.\nإعادة الضبط: ${prefix}setbotfont reset`
        : `✅ *Font Updated!*\n\n*New Font:* ${getFontDisplayName(fontKey)} (${fontKey})\n*Preview:* ${preview}\n\nFrom now on, ALL bot responses use this font — except numbers, @mentions, links and code, which stay unchanged.\n\nType ${prefix}menu to see it everywhere.\nReset anytime: ${prefix}setbotfont reset`);
      return;
    }


    case 'setlanguage': {
      const langArg = (args[0] || '').trim();
      const current = getLanguageInfo();
      if (!langArg) {
        const list = SUPPORTED_LANGUAGES.map(l => `${l.code === current.code ? '✅' : '•'} ${l.flag} ${l.name} (${l.native}) — ${prefix}setlanguage ${l.code}`).join('\n');
        await reply(`🌍 *${tr('language')}*\n\n${tr('language')}: ${current.flag} *${current.name}* (${current.code})\n\n${list}\n\n${prefix}setlanguage en|ar|so\n${prefix}setlanguage reset`);
        return;
      }
      if (['reset','default'].includes(langArg.toLowerCase())) {
        const patch = { language: 'en' };
        // Arabic font cannot stay active in English — reset it with the language.
        if (isArabicFontKey(getOwnerSettings().botFont)) patch.botFont = 'default';
        updateOwnerSettings(patch);
        await reply(`✅ ${tr('langReset', 'en')}: 🇬🇧 *English* (en)\n\n${prefix}menu`);
        return;
      }
      const code = normalizeLanguage(langArg);
      if (!code) { await reply(`⚠️ Invalid language: *${langArg}*\n\nUse one of: en (English), ar (Arabic), so (Somali)\nExample: ${prefix}setlanguage so`); return; }
      const patch = { language: code };
      const curFont = getOwnerSettings().botFont;
      if (code === 'ar' && !isArabicFontKey(curFont)) patch.botFont = 'ardefault';
      if (code !== 'ar' && isArabicFontKey(curFont)) patch.botFont = 'default';
      updateOwnerSettings(patch);
      const info = getLanguageInfo(code);
      const fontNote = code === 'ar'
        ? '\n\n🎨 تم تفعيل الخط العربي الافتراضي (ardefault) — جرّب: .setbotfont arbold'
        : code === 'so'
          ? '\n\n🎨 Font-ka waxaa dib loogu celiyay default (Latin font ma shaqeynayo Arabic-ga kaliya).'
          : '';
      await reply(`✅ ${tr('langChanged', code)}: ${info.flag} *${info.native}* (${code})${fontNote}\n\n${tr('typeHelp', code)} ${prefix}botsettings ${tr('toSeeCommands', code)}`);
      return;
    }

    case 'botsettings': {
      const sub = (args[0] || 'show').toLowerCase();
      const s2 = getOwnerSettings();
      const effPrefix = getEffectivePrefix(prefix);
      const langInfo = getLanguageInfo();
      const showSettings = async () => {
        await reply(
          `╭━━〔 ⚙️ ${getBotName()} ${tr('botSettingsTitle')} 〕━━╮\n` +
          `┃ 🏷️ ${tr('name')}: ${getBotName()}${s2.botName ? '' : ' ' + tr('defaultTag')}\n` +
          `┃ 📝 ${tr('desc')}: ${getBotDesc()}${s2.botDesc ? '' : ' ' + tr('defaultTag')}\n` +
          `┃ 🌍 ${tr('language')}: ${langInfo.flag} ${langInfo.name} (${langInfo.code})\n` +
          `┃ 🖼️ ${tr('menuImage')}: ${onOffL(isMenuImageEnabled())}\n` +
          `┃ 🎵 ${tr('menuMusic')}: ${onOffL(isMenuAudioEnabled())}\n` +
          `┃ 🔤 ${tr('font')}: ${getFontDisplayName(getCurrentFont())} (${getCurrentFont()})\n` +
          `┃ 🔖 ${tr('prefix')}: ${effPrefix}\n` +
          `┃ 🔐 ${tr('mode')}: ${s2.mode === 'private' ? tr('privateMode') : tr('publicMode')}\n` +
          `╰━━━━━━━━━━━━━━━━━━━━╯\n\n` +
          `*Controls:*\n` +
          `• ${effPrefix}botsettings image on|off\n` +
          `• ${effPrefix}botsettings music on|off\n` +
          `• ${effPrefix}botsettings language en|ar|so\n` +
          `• ${effPrefix}botsettings reset all|image|music|language|name|desc|font\n` +
          `• ${effPrefix}setbotimage / ${effPrefix}setbotsong / ${effPrefix}setbotname / ${effPrefix}setbotdesc / ${effPrefix}setbotfont / ${effPrefix}setlanguage`
        );
      };
      if (sub === 'show' || sub === 'settings') { await showSettings(); return; }
      if (sub === 'image') {
        const v = args[1]?.toLowerCase();
        if (!v) { await reply(`🖼️ Menu Image: ${onOff(isMenuImageEnabled())}\n\nUsage: ${effPrefix}botsettings image on|off`); return; }
        if (!['on','off','enable','disable','true','false','1','0'].includes(v)) { await reply(`⚠️ Usage: ${effPrefix}botsettings image on|off`); return; }
        const on = ['on','enable','true','1'].includes(v);
        updateOwnerSettings({ menuImageEnabled: on });
        await reply(`✅ ${on ? tr('imageOn') : tr('imageOff')}`);
        return;
      }
      if (sub === 'music' || sub === 'audio' || sub === 'song') {
        const v = args[1]?.toLowerCase();
        if (!v) { await reply(`🎵 Menu Music: ${onOff(isMenuAudioEnabled())}\n\nUsage: ${effPrefix}botsettings music on|off`); return; }
        if (!['on','off','enable','disable','true','false','1','0'].includes(v)) { await reply(`⚠️ Usage: ${effPrefix}botsettings music on|off`); return; }
        const on = ['on','enable','true','1'].includes(v);
        updateOwnerSettings({ menuAudioEnabled: on });
        await reply(`✅ ${on ? tr('musicOn') : tr('musicOff')}`);
        return;
      }
      if (sub === 'language' || sub === 'lang') {
        const code = normalizeLanguage(args[1]);
        if (!code) { await reply(`⚠️ Usage: ${effPrefix}botsettings language en|ar|so`); return; }
        const patch = { language: code };
        const curFont = getOwnerSettings().botFont;
        if (code === 'ar' && !isArabicFontKey(curFont)) patch.botFont = 'ardefault';
        if (code !== 'ar' && isArabicFontKey(curFont)) patch.botFont = 'default';
        updateOwnerSettings(patch);
        const info = getLanguageInfo(code);
        await reply(`✅ ${tr('langChanged', code)}: ${info.flag} *${info.native}* (${code})`);
        return;
      }
      if (sub === 'reset') {
        const target = (args[1] || 'all').toLowerCase();
        if (target === 'all') {
          updateOwnerSettings({ botName: '', botDesc: '', menuImageUrl: '', menuAudioUrl: '', botFont: 'default', language: 'en', menuImageEnabled: true, menuAudioEnabled: true });
          await reply(`✅ *${tr('resetAll')}*\n\n• ${tr('name')}, ${tr('desc')}, image, song, ${tr('font')} → default\n• ${tr('language')} → English\n• ${tr('menuImage')}/${tr('menuMusic')} → ON\n\n${effPrefix}menu`);
          return;
        }
        const map = {
          image: { menuImageUrl: '' }, music: { menuAudioUrl: '' }, song: { menuAudioUrl: '' },
          language: { language: 'en' }, name: { botName: '' }, desc: { botDesc: '' }, font: { botFont: 'default' },
          media: { menuImageEnabled: true, menuAudioEnabled: true },
        };
        if (!map[target]) { await reply(`⚠️ Usage: ${effPrefix}botsettings reset all|image|music|language|name|desc|font`); return; }
        updateOwnerSettings(map[target]);
        await reply(`✅ ${tr('resetDone')}: *${target}* → default.`);
        return;
      }
      await reply(`⚠️ Unknown option: *${sub}*\n\nUsage: ${effPrefix}botsettings [show|image on/off|music on/off|language <code>|reset [all|image|music|language|name|desc|font]]`);
      return;
    }

    case 'setbotimage': {
      const currentUrl = getBotImageUrl();
      const arg = (args[0] || '').trim();
      if (['reset', 'default', 'off'].includes(arg.toLowerCase())) {
        updateOwnerSettings({ menuImageUrl: '' });
        await reply(`✅ Bot image reset to Catbox default.\n${DEFAULT_MENU_IMAGE_URL}\n\nType ${prefix}menu to see it.`);
        return;
      }
      if (/^https?:\/\//i.test(arg)) {
        updateOwnerSettings({ menuImageUrl: arg });
        await sock.sendMessage(jid, { image: { url: arg }, caption: `✅ *Bot image changed (URL)*\n\n${arg}\n\nType ${prefix}menu — this image is now the menu picture.` }, { quoted: msg }).catch(async () => {
          await reply(`✅ Bot image URL saved:\n${arg}\n\nType ${prefix}menu to see it.`);
        });
        return;
      }
      const quoted = quotedMessageOf(msg);
      const imageNode = quoted?.imageMessage || msg.message?.imageMessage;
      if (!imageNode) {
        await reply(
          `🖼️ *BOT IMAGE (menu picture)*\n\n` +
          `Current: ${currentUrl || DEFAULT_MENU_IMAGE_URL}\n\n` +
          `*How to change it (pick one):*\n` +
          `1) Reply to an *image* with: ${prefix}setbotimage\n` +
          `   → the image is uploaded to Catbox automatically and becomes the menu image.\n` +
          `2) Or give a direct image URL:\n` +
          `   ${prefix}setbotimage https://example.com/photo.jpg\n\n` +
          `*Options:*\n` +
          `• ${prefix}setbotimage — show current image (this message)\n` +
          `• ${prefix}setbotimage reset — back to the default Catbox image\n` +
          `• Reply + ${prefix}setbotimage — upload replied image via Catbox\n` +
          `• ${prefix}setbotimage <url> — use an image URL\n\n` +
          `After changing, type ${prefix}menu to see the new picture. Saved automatically.`
        );
        return;
      }
      try {
        await reply('⏳ Uploading image to Catbox...');
        const buffer = await downloadBuffer(imageNode, 'image');
        if (!buffer.length) { await reply('❌ Could not download that image. Try a recent image.'); return; }
        const mime = imageNode.mimetype || 'image/jpeg';
        const ext = mime.includes('png') ? '.png' : mime.includes('webp') ? '.webp' : '.jpg';
        const url = await uploadToCatbox(buffer, `bot-image${ext}`);
        updateOwnerSettings({ menuImageUrl: url });
        await sock.sendMessage(jid, { image: buffer, caption: `✅ *Bot image changed!*\n\nCatbox URL:\n${url}\n\nThis is now the .menu / .help picture.\nType ${prefix}menu to test it.` }, { quoted: msg });
      } catch (error) {
        console.error('[setbotimage]', error.message);
        await reply(`❌ Could not change the bot image.\n\nDetail: ${error.message}\n\nTry again, or use: ${prefix}setbotimage <image URL>`);
      }
      return;
    }

    case 'setbotsong': {
      const currentUrl = getBotSongUrl();
      const arg = (args[0] || '').trim();
      if (['reset', 'default', 'off'].includes(arg.toLowerCase())) {
        updateOwnerSettings({ menuAudioUrl: '' });
        await reply(`✅ Bot song reset to Catbox default.\n${DEFAULT_MENU_AUDIO_URL}\n\nType ${prefix}menu to hear it.`);
        return;
      }
      if (/^https?:\/\//i.test(arg)) {
        updateOwnerSettings({ menuAudioUrl: arg });
        await reply(`✅ *Bot song changed (URL)*\n\n${arg}\n\nType ${prefix}menu — this music now plays under the menu commands.`);
        return;
      }
      const quoted = quotedMessageOf(msg);
      const audioNode = quoted?.audioMessage || msg.message?.audioMessage;
      if (!audioNode) {
        await reply(
          `🎵 *BOT SONG (menu music)*\n\n` +
          `Current: ${currentUrl || DEFAULT_MENU_AUDIO_URL}\n\n` +
          `*How to change it (pick one):*\n` +
          `1) Reply to an *audio / voice note / song* with: ${prefix}setbotsong\n` +
          `   → the audio is uploaded to Catbox automatically and becomes the menu music.\n` +
          `2) Or give a direct audio URL:\n` +
          `   ${prefix}setbotsong https://example.com/song.mp3\n\n` +
          `*Options:*\n` +
          `• ${prefix}setbotsong — show current music (this message)\n` +
          `• ${prefix}setbotsong reset — back to the default Catbox music\n` +
          `• Reply + ${prefix}setbotsong — upload replied audio via Catbox\n` +
          `• ${prefix}setbotsong <url> — use an audio URL\n\n` +
          `After changing, type ${prefix}menu — the music plays right under the menu picture + commands. Saved automatically.`
        );
        return;
      }
      try {
        await reply('⏳ Uploading audio to Catbox...');
        const buffer = await downloadBuffer(audioNode, 'audio');
        if (!buffer.length) { await reply('❌ Could not download that audio. Try a recent audio.'); return; }
        const mime = audioNode.mimetype || 'audio/mpeg';
        const ext = mime.includes('ogg') || audioNode.ptt ? '.ogg' : mime.includes('wav') ? '.wav' : '.mp3';
        const url = await uploadToCatbox(buffer, `bot-song${ext}`);
        updateOwnerSettings({ menuAudioUrl: url });
        await reply(`✅ *Bot song changed!*\n\nCatbox URL:\n${url}\n\nThis music now plays under .menu.\nType ${prefix}menu to test it.`);
      } catch (error) {
        console.error('[setbotsong]', error.message);
        await reply(`❌ Could not change the bot song.\n\nDetail: ${error.message}\n\nTry again, or use: ${prefix}setbotsong <audio URL>`);
      }
      return;
    }

    default:
      return;
  }
}

// ── automatic behaviours (called from handler / index events) ───────────────

const autoreactCooldown = new Map();
const aianswerLastAt = new Map();

function allowAiAnswerCooldown(jid) {
  const now = Date.now();
  const last = aianswerLastAt.get(jid) || 0;
  if (now - last < 3000) return false;
  aianswerLastAt.set(jid, now);
  return true;
}

export async function handleAutoFeatures({ sock, msg, ownerNumber }) {
  const settings = getOwnerSettings();
  const jid = msg.key.remoteJid;
  const isStatus = jid === 'status@broadcast';

  // Autoread
  if (settings.autoread && !isStatus && !msg.key.fromMe) {
    await sock.readMessages([msg.key]).catch(() => {});
  }

  // Autotyping (presence only — sends NO message; works in groups too)
  if (settings.autotyping && !msg.key.fromMe && !isStatus) {
    await sock.sendPresenceUpdate('composing', isStatus ? undefined : jid).catch(() => {});
  }

  // Autoreact (every incoming message, DMs + groups; status handled separately)
  if (settings.autoreact && !msg.key.fromMe) {
    if (isStatus) {
      if (settings.autostatusview) await sock.readMessages([msg.key]).catch(() => {});
      if (settings.statusreact) {
        const emoji = pickStatusReactEmoji(settings);
        await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }).catch(() => {});
      }
    } else {
      const key = `${jid}:${msg.key.id || ''}`;
      const last = autoreactCooldown.get(key) || 0;
      if (Date.now() - last > 1500) {
        autoreactCooldown.set(key, Date.now());
        const pool = settings.autoreactEmojis?.length ? settings.autoreactEmojis : ['❤️'];
        const emoji = pool[Math.floor(Math.random() * pool.length)];
        await sock.sendMessage(jid, { react: { text: emoji, key: msg.key } }).catch(() => {});
      }
    }
  } else if (isStatus && !msg.key.fromMe) {
    if (settings.autostatusview) await sock.readMessages([msg.key]).catch(() => {});
    if (settings.statusreact) {
      await sock.sendMessage(jid, { react: { text: pickStatusReactEmoji(settings), key: msg.key } }).catch(() => {});
    }
  }

  // Pmblocker: DM from a non-owner -> warn, then block. Groups untouched.
  if (settings.pmblocker && !isStatus && !jid.endsWith('@g.us') && !msg.key.fromMe) {
    const senderNum = numOf(msg.key.participantAlt || msg.key.remoteJidAlt || jid);
    const ownerNum = String(ownerNumber || '').replace(/\D/g, '');
    const botNum = numOf(sock.user?.id);
    const isOwnerSender = (ownerNum && senderNum === ownerNum) || senderNum === botNum;
    const body = getMessageText(msg).trim();
    const isCommand = body.startsWith(getEffectivePrefix('.'));
    if (!isOwnerSender && !isCommand) {
      const username = msg.pushName || 'User';
      const realNum = await realPhoneNumber(sock, msg.key.participantAlt || '', msg.key.remoteJidAlt || '', jid, senderNum);
      const text = renderTemplate(settings.pmblockerMsg || getDefaultPmblockerMsg(), { username, number: realNum || senderNum });
      await sock.sendMessage(jid, { text }).catch(() => {});
      const blockJid = jid.endsWith('@lid') && msg.key.remoteJidAlt ? msg.key.remoteJidAlt : jid;
      await sock.updateBlockStatus(blockJid, 'block').catch(() => {});
    }
  }

  // Aianswer: AI auto-reply/chat when someone messages this number (DM or group).
  // Commands, status posts, own messages and PM-blocked users are skipped.
  if (settings.aianswer && !isStatus && !msg.key.fromMe) {
    const body = getMessageText(msg).trim();
    const isCommand = body.startsWith(getEffectivePrefix('.'));
    const blocked = settings.pmblocker && !jid.endsWith('@g.us') && !isBotOwner({ sock, msg, ownerNumber });
    if (body && !isCommand && !blocked && allowAiAnswerCooldown(jid)) {
      const userJid = msg.key.participant || msg.key.participantAlt || msg.key.remoteJidAlt || jid;
      try {
        await sock.sendPresenceUpdate('composing', jid).catch(() => {});
        const { prompt, key } = buildAiChatPrompt(jid, userJid, body);
        const answer = await askKnightAi(prompt);
        pushAiHistory(key, body, answer);
        for (const part of chunkText(answer)) {
          await sock.sendMessage(jid, { text: part }, { quoted: msg }).catch(() => {});
        }
      } catch (error) {
        console.error('[aianswer]', error.message);
      }
    }
  }
}

export async function handleIncomingCall({ sock, call }) {
  const settings = getOwnerSettings();
  if (!settings.anticall || !call?.id) return;
  if (call.status && call.status !== 'offer') return;
  await sock.rejectCall(call.id, call.from).catch(() => {});
  const callerJid = call.callerPn || call.from;
  const number = await realPhoneNumber(sock, call.callerPn || '', call.from || '');
  if (!callerJid || callerJid === 'status@broadcast') return;
  const username = 'User';
  const calltype = call.isVideo ? 'Video Call' : 'Voice Call';
  const text = renderTemplate(settings.anticallMsg || getDefaultAnticallMsg(), {
    username, number, calltype,
  });
  await sock.sendMessage(callerJid, { text }).catch(() => {});
}

// ── antidelete ──────────────────────────────────────────────────────────────

const deletedCache = new Map(); // messageId -> { text, jid, sender, at, media? }

function cacheKey(msg) {
  return `${msg.key.remoteJid}:${msg.key.id}`;
}

export function cacheMessageForAntidelete(msg) {
  if (!msg?.key?.id || !msg?.message || msg.key.remoteJid === 'status@broadcast') return;
  const text = getMessageText(msg).trim();
  const media = msg.message.imageMessage ? 'image'
    : msg.message.videoMessage ? 'video'
    : msg.message.audioMessage ? 'audio'
    : msg.message.stickerMessage ? 'sticker'
    : msg.message.documentMessage ? 'document'
    : null;
  const caption = msg.message.imageMessage?.caption || msg.message.videoMessage?.caption || msg.message.documentMessage?.caption || '';
  deletedCache.set(cacheKey(msg), {
    text: text || caption || '',
    media,
    node: msg.message.imageMessage || msg.message.videoMessage || msg.message.audioMessage || msg.message.documentMessage || null,
    jid: msg.key.remoteJid,
    sender: msg.key.participant || msg.key.participantAlt || msg.key.remoteJid,
    pushName: msg.pushName || '',
    at: Date.now(),
  });
  if (deletedCache.size > 500) {
    const oldest = [...deletedCache.entries()].slice(0, 100);
    for (const [k] of oldest) deletedCache.delete(k);
  }
}

async function describeDeleted(sock, entry) {
  const who = await displayUser(sock, entry.sender, { name: entry.pushName, fallback: 'Unknown' });
  const where = entry.jid.endsWith('@g.us') ? 'in a group' : 'in DM';
  const kind = entry.text ? 'message' : (entry.media ? entry.media : 'message');
  return { who, where, kind };
}

export async function handleAntideleteRevoke({ sock, update, ownerNumber }) {
  const settings = getOwnerSettings();
  if (!settings.antidelete) return;
  const key = update?.key;
  if (!key?.id) return;
  let entry = deletedCache.get(`${key.remoteJid}:${key.id}`);
  let foundKey = `${key.remoteJid}:${key.id}`;
  if (!entry) { // revoke key JID may be a LID/PN variant — fall back to matching by message id
    for (const [k, v] of deletedCache) {
      if (k.endsWith(`:${key.id}`)) { entry = v; foundKey = k; break; }
    }
  }
  if (!entry) return;
  deletedCache.delete(foundKey);

  const { who, where, kind } = await describeDeleted(sock, entry);
  const time = new Date().toLocaleString('en-GB', { timeZone: 'Africa/Mogadishu' });
  const body = entry.text || '(media message — see attachment below)';
  const header =
    `╭━━〔 🗑️ ANTI-DELETE 〕━━╮\n` +
    `┃ 👤 From: ${who}\n` +
    `┃ 📍 Place: ${where}\n` +
    `┃ 💬 Type: ${kind}\n` +
    `┃ ⏰ Deleted at: ${time}\n` +
    `╰━━━━━━━━━━━━━━━━━━━━╯\n\n${body}`;

  // DMs: resend to the owner (the number this bot is linked to). Groups: resend in the group.
  const isGroup = entry.jid.endsWith('@g.us');
  // ownerDmJid() can return '' when ownerNumber is empty AND sock.user is
  // not ready yet — never call sendMessage with an empty JID (it throws and,
  // unhandled, could kill the worker). Fall back to the original chat.
  const destJid = isGroup ? entry.jid : (ownerDmJid(sock, ownerNumber) || entry.jid);
  if (!destJid) return;

  try {
    if (entry.media && entry.node && ['image', 'video', 'audio', 'document'].includes(entry.media)) {
      const buffer = await downloadContentFromMessage(entry.node, entry.media)
        .then(async stream => {
          const chunks = [];
          for await (const c of stream) chunks.push(c);
          return Buffer.concat(chunks);
        })
        .catch(() => null);
      if (buffer?.length) {
        const content = entry.media === 'image'
          ? { image: buffer, caption: header }
          : entry.media === 'video'
            ? { video: buffer, caption: header, mimetype: entry.node.mimetype || 'video/mp4' }
            : entry.media === 'audio'
              ? { audio: buffer, mimetype: entry.node.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(entry.node.ptt), caption: header }
              : { document: buffer, caption: header, mimetype: entry.node.mimetype || 'application/octet-stream', fileName: entry.node.fileName || 'document' };
        await sock.sendMessage(destJid, content);
        return;
      }
    }
    await sock.sendMessage(destJid, { text: header });
  } catch (error) {
    console.error('[antidelete]', error.message);
  }
}
// ── bio helper (.setbio) ──────────────────────────────────────────────────────
