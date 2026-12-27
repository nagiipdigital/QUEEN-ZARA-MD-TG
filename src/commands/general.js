import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadContentFromMessage, extractMessageContent } from '@whiskeysockets/baileys';
import { getFfmpegPath } from '../lib/ffmpeg.js';
import { getOwnerSettings, updateOwnerSettings, isBotOwner } from './owner.js';
import { getBotName } from '../lib/bot-settings.js';
import { TMP_DIR } from '../lib/paths.js';

// ── QUEEN ZARA MD · GENERAL COMMANDS ────────────────────────────────────────
// .tts       .tts <text> | .tts <lang> <text>  -> text to speech voice note
// .joke      -> random dad joke (icanhazdadjoke.com)
// .fact      -> random useless fact (uselessfacts API v2)
// .vv        reply to a view-once message      -> resend it normally
// .ss        .ss <url>                          -> website screenshot
// .url       reply to media                     -> upload, get a public URL
// .solve     .solve <math>                      -> calculator (safe parser)
// .age       .age <birth year>                  -> age calculator
// .fliptext  .fliptext <text>                   -> upside-down text

const MAX_INPUT_BYTES = 64 * 1024 * 1024; // 64 MB guard
const FFMPEG_TIMEOUT_MS = 120_000;

export const generalCommandDefinitions = [
  { name: 'tts', usage: '.tts [lang] <text>', description: 'Text to speech: convert text into a voice note. Example: .tts Hello world (optional lang: .tts so text)', category: 'General' },
  { name: 'owner', usage: '.owner', description: 'Show the configured bot owner number.', category: 'General' },
  { name: 'joke', usage: '.joke', description: 'Send a random dad joke.', category: 'General' },
  { name: 'fact', usage: '.fact', description: 'Send a random interesting fact.', category: 'General' },
  { name: 'attp', usage: '.attp <text>', description: 'Create a colorful blinking text sticker (ATTp style). Example: .attp QUEEN ZARA', category: 'General' },
  { name: 'brat', usage: '.brat <text>', description: 'Create a brat-style green sticker with your text. Example: .brat Nagiip Star', category: 'General' },
  { name: 'vv', usage: '.vv (reply to a view-once message)', description: 'Reveal a view-once photo, video or voice note: reply to it with .vv to see/hear it again.', category: 'General' },
  { name: 'vv2', usage: '.vv2 (reply to a view-once message)', description: 'NEW view-once revealer (fresh code): reply to a view-once photo/video/voice note with .vv2 — uses live cache + reupload. Destination follows .setvv.', category: 'General' },
  { name: 'setvv', usage: '.setvv owner|chat|default', description: 'Owner only. Choose where .vv sends the revealed media: owner (bot number) or current chat (default).', category: 'General' },
  { name: 'ss', usage: '.ss <url>', description: 'Take a screenshot of a website. Example: .ss https://google.com', category: 'General' },
  { name: 'url', usage: '.url (reply to media)', description: 'Upload a photo, video, audio, sticker or document and get a public URL.', category: 'General' },
  { name: 'solve', usage: '.solve <expression>', description: 'Solve a math expression. Example: .solve 12 x 8 or .solve sqrt(144)', category: 'General' },
  { name: 'age', usage: '.age <birth year>', description: 'Calculate your age from your birth year. Example: .age 2000', category: 'General' },
  { name: 'fliptext', usage: '.fliptext <text>', description: 'Flip text upside down. Example: .fliptext Hello', category: 'General' },
];

const GENERAL_COMMANDS = new Set(generalCommandDefinitions.map(c => c.name));
export function isGeneralCommand(command) { return GENERAL_COMMANDS.has(command); }

// ── helpers ─────────────────────────────────────────────────────────────────

function stamp() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ensureTmp() {
  mkdirSync(TMP_DIR, { recursive: true });
}

function cleanup(paths) {
  for (const p of paths) {
    try { if (p && existsSync(p)) unlinkSync(p); } catch {}
  }
}

async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

async function fetchBuffer(url, { timeoutMs = 30000, headers = {}, method = 'GET', body = null } = {}) {
  const res = await fetch(url, { method, body, headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
  return Buffer.from(await res.arrayBuffer());
}

async function fetchJson(url, { timeoutMs = 15000, headers = {} } = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('?')[0]}`);
  return res.json();
}

function messageContext(msg) {
  return msg.message?.extendedTextMessage?.contextInfo
    || msg.message?.imageMessage?.contextInfo
    || msg.message?.videoMessage?.contextInfo
    || msg.message?.documentMessage?.contextInfo
    || msg.message?.audioMessage?.contextInfo
    || msg.message?.stickerMessage?.contextInfo
    || {};
}

function quotedMessage(msg) {
  return messageContext(msg).quotedMessage || null;
}

function mediaOf(message) {
  if (!message) return null;
  if (message.imageMessage) return { type: 'image', node: message.imageMessage };
  if (message.videoMessage) return { type: 'video', node: message.videoMessage };
  if (message.stickerMessage) return { type: 'sticker', node: message.stickerMessage };
  if (message.audioMessage) return { type: 'audio', node: message.audioMessage };
  if (message.documentMessage) return { type: 'document', node: message.documentMessage };
  if (message.audioStickerMessage?.message) return mediaOf(message.audioStickerMessage.message);
  const wrapped = message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.viewOnceMessageV2Extension?.message
    || message.ephemeralMessage?.message;
  if (wrapped) return mediaOf(wrapped);
  return null;
}

// Download media from a quoted message. Baileys 7's downloadContentFromMessage
// needs directPath/url on the node, which quoted view-once messages often
// lack ("No valid media URL or directPath present"). sock.downloadMediaMessage
// handles view-once wrappers and, on 404/410, sends a reupload request to the
// sender so WhatsApp returns a fresh directPath. Falls back to the direct
// node download when available.
// Minimal pino-compatible logger for Baileys download ctx (ctx.logger.info).
const vvLogger = {
  info: (...a) => console.log('[vv-download]', ...a),
  warn: (...a) => console.warn('[vv-download]', ...a),
  error: (...a) => console.error('[vv-download]', ...a),
  debug: () => {},
  trace: () => {},
  child: () => vvLogger,
};

// Live view-once cache: key `${remoteJid}:${id}` -> { type, node, buffer?, at }
// Populated by cacheViewOnceMessage() for every incoming view-once message
// (wired in handler.js). The buffer is downloaded immediately while the
// media URL is fresh — this is the most reliable .vv path, because quoted
// view-once nodes often arrive WITHOUT directPath/url (WhatsApp strips
// them), which makes later downloads fail with
// "No valid media URL or directPath present in message".
const viewOnceCache = new Map();
const VIEWONCE_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const VIEWONCE_CACHE_MAX = 100;

function vvCacheKey(remoteJid, id) {
  return `${remoteJid || ''}:${id || ''}`;
}

function pruneViewOnceCache() {
  const now = Date.now();
  for (const [key, entry] of viewOnceCache) {
    if (now - entry.at > VIEWONCE_CACHE_TTL_MS) viewOnceCache.delete(key);
  }
  while (viewOnceCache.size > VIEWONCE_CACHE_MAX) {
    const oldest = viewOnceCache.keys().next().value;
    if (!oldest) break;
    viewOnceCache.delete(oldest);
  }
}

function unwrapContent(message) {
  try {
    if (typeof extractMessageContent === 'function') return extractMessageContent(message);
  } catch {}
  return message || null;
}

function mediaFromContent(content) {
  if (!content) return null;
  if (content.imageMessage) return { type: 'image', node: content.imageMessage };
  if (content.videoMessage) return { type: 'video', node: content.videoMessage };
  if (content.audioMessage) return { type: 'audio', node: content.audioMessage };
  return null;
}

function isViewOnceContent(content) {
  if (!content) return false;
  if (content.imageMessage?.viewOnce || content.videoMessage?.viewOnce || content.audioMessage?.viewOnce) return true;
  return false;
}

// IMPORTANT: detect view-once on the ORIGINAL message, before unwrapping.
// extractMessageContent()/normalizeMessageContent() strip the
// viewOnceMessageV2 wrapper, and the inner node of a V2 message often has
// NO viewOnce flag of its own — so checking only the unwrapped content
// misses real view-once messages (this was why [vv-cache] never logged).
function hasViewOnceWrapper(message, depth = 0) {
  if (!message || typeof message !== 'object' || depth > 6) return false;
  if (message.viewOnceMessage || message.viewOnceMessageV2 || message.viewOnceMessageV2Extension) return true;
  if (message.imageMessage?.viewOnce || message.videoMessage?.viewOnce || message.audioMessage?.viewOnce) return true;
  const inner = message.ephemeralMessage?.message
    || message.documentWithCaptionMessage?.message
    || message.editedMessage?.message
    || message.associatedChildMessage?.message
    || message.audioStickerMessage?.message;
  if (inner) return hasViewOnceWrapper(inner, depth + 1);
  const wrapped = message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.viewOnceMessageV2Extension?.message;
  if (wrapped) return hasViewOnceWrapper(wrapped, depth + 1);
  return false;
}

function nodeHasMediaKey(node) {
  try { return Boolean(node?.mediaKey && node.mediaKey.length); } catch { return false; }
}

function textFromMessage(message) {
  if (!message) return null;
  const content = unwrapContent(message);
  if (!content) return null;
  if (typeof content.conversation === 'string' && content.conversation) return content.conversation;
  if (typeof content.extendedTextMessage?.text === 'string' && content.extendedTextMessage.text) return content.extendedTextMessage.text;
  if (typeof message.conversation === 'string' && message.conversation) return message.conversation;
  if (typeof message.extendedTextMessage?.text === 'string' && message.extendedTextMessage.text) return message.extendedTextMessage.text;
  return null;
}

// Called from handler.js for EVERY incoming message (before command parsing).
// If the message is view-once media, remember its full node (with directPath)
// and proactively download the bytes while the URL is still valid.
export function cacheViewOnceMessage(sock, msg) {
  try {
    if (!msg?.key?.id || !msg?.message) return;
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || remoteJid === 'status@broadcast') return;
    // Detect view-once BEFORE unwrapping (see hasViewOnceWrapper note).
    const viewOnce = hasViewOnceWrapper(msg.message);
    if (!viewOnce) return;
    const content = unwrapContent(msg.message);
    const media = mediaFromContent(content) || mediaOf(msg.message);
    if (!media) return;
    const key = vvCacheKey(remoteJid, msg.key.id);
    // Store the FULL original WAMessage (key + wrapper + node). .vv2 needs
    // it for sock.updateMediaMessage(), which requires the real key
    // (remoteJid + id + participant) and a node with mediaKey. Quoted
    // copies strip directPath/mediaKey, so the arrival-time copy is the
    // only one guaranteed to have them.
    const entry = {
      type: media.type,
      node: media.node,
      buffer: null,
      at: Date.now(),
      fullMsg: msg,
      key: { ...msg.key },
    };
    viewOnceCache.set(key, entry);
    pruneViewOnceCache();
    console.log(`[vv-cache] stored ${media.type} ${key} directPath=${Boolean(media.node.directPath)} mediaKey=${nodeHasMediaKey(media.node)}`);
    // Proactive download (fire-and-forget): fresh URLs almost always work.
    // If that fails (e.g. 404) and we have a mediaKey, explicitly ask the
    // sender device to re-upload, then download again. Never call
    // updateMediaMessage without a mediaKey — Baileys crashes on it
    // ("Cannot read properties of null (reading 'length')").
    if (sock && typeof sock.downloadMediaMessage === 'function') {
      const ctx = { logger: vvLogger, reuploadRequest: sock.updateMediaMessage };
      (async () => {
        try {
          const buf = await sock.downloadMediaMessage(msg, 'buffer', {}, ctx);
          if (buf && buf.length) {
            entry.buffer = buf;
            console.log(`[vv-cache] cached ${media.type} ${key} (${buf.length} bytes)`);
            return;
          }
        } catch (error) {
          console.warn('[vv-cache] proactive download failed:', error.message);
        }
        if (nodeHasMediaKey(media.node) && typeof sock.updateMediaMessage === 'function') {
          try {
            const updated = await sock.updateMediaMessage(msg);
            const buf = await sock.downloadMediaMessage(updated || msg, 'buffer', {}, ctx);
            if (buf && buf.length) {
              entry.buffer = buf;
              console.log(`[vv-cache] cached ${media.type} ${key} via reupload (${buf.length} bytes)`);
            }
          } catch (error) {
            console.warn('[vv-cache] proactive reupload failed:', error.message);
          }
        }
      })();
    }
  } catch (error) {
    console.warn('[vv-cache] cacheViewOnceMessage failed:', error.message);
  }
}

export function getCachedViewOnce(remoteJid, id) {
  if (!id) return null;
  const entry = viewOnceCache.get(vvCacheKey(remoteJid, id));
  if (!entry) return null;
  if (Date.now() - entry.at > VIEWONCE_CACHE_TTL_MS) {
    viewOnceCache.delete(vvCacheKey(remoteJid, id));
    return null;
  }
  return entry;
}

// Download strategy for .vv (in order):
//  1) Live cache buffer (downloaded when the view-once arrived) — most reliable.
//  2) sock.downloadMediaMessage(fullMsg, 'buffer', {}, { logger, reuploadRequest })
//     — Baileys unwraps view-once/ephemeral and, on 404/410, asks the sender
//     device to re-upload (sock.updateMediaMessage), then retries.
//  3) sock.updateMediaMessage(fullMsg) explicitly, then download again.
//  4) Direct node download (downloadContentFromMessage) when directPath exists.
//  5) Cached node download (node saved at arrival time, URL may still work).
async function downloadQuotedBuffer(sock, quoted, media, { fullMsg = null, cacheEntry = null } = {}) {
  if (!media) throw new Error('No media found in the replied message.');
  const ctx = { logger: vvLogger, reuploadRequest: sock?.updateMediaMessage };
  const attempts = [];
  if (cacheEntry?.buffer?.length) {
    attempts.push(['live-cache-buffer', async () => cacheEntry.buffer]);
  }
  if (fullMsg && typeof sock?.downloadMediaMessage === 'function') {
    attempts.push(['downloadMediaMessage+reupload', () => sock.downloadMediaMessage(fullMsg, 'buffer', {}, ctx)]);
  }
  if (fullMsg && typeof sock?.updateMediaMessage === 'function' && typeof sock?.downloadMediaMessage === 'function') {
    attempts.push(['updateMediaMessage-then-download', async () => {
      const updated = await sock.updateMediaMessage(fullMsg);
      return sock.downloadMediaMessage(updated || fullMsg, 'buffer', {}, ctx);
    }]);
  }
  attempts.push(['direct-node', () => downloadMediaBuffer(media.node, media.type)]);
  if (cacheEntry?.node && cacheEntry.node !== media.node) {
    attempts.push(['cached-node', () => downloadMediaBuffer(cacheEntry.node, cacheEntry.type || media.type)]);
  }
  if (quoted && typeof sock?.downloadMediaMessage === 'function') {
    attempts.push(['quoted-downloadMediaMessage', () => sock.downloadMediaMessage({ message: quoted }, 'buffer', {}, ctx)]);
  }
  let lastError = null;
  for (const [name, attempt] of attempts) {
    try {
      const buf = await attempt();
      if (buf && buf.length) {
        console.log(`[vv] downloaded via ${name} (${buf.length} bytes)`);
        return buf;
      }
      console.warn(`[vv] attempt ${name} returned empty buffer`);
    } catch (error) {
      lastError = error;
      console.warn(`[vv] attempt ${name} failed:`, error.message);
    }
  }
  throw lastError || new Error('Could not download the replied media.');
}

async function downloadMediaBuffer(node, type) {
  const stream = await downloadContentFromMessage(node, type);
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_INPUT_BYTES) throw new Error('Media is too large (max 64 MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function runFfmpeg(args, { captureStdout = false } = {}) {
  return getFfmpegPath().then(ffmpegBin => new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', captureStdout ? 'pipe' : 'ignore', 'pipe'] });
    let stderr = '';
    const chunks = [];
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Processing timed out.'));
    }, FFMPEG_TIMEOUT_MS);
    if (captureStdout) proc.stdout.on('data', d => chunks.push(d));
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', err => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') reject(new Error('ffmpeg is not installed on this server.'));
      else reject(err);
    });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(captureStdout ? Buffer.concat(chunks) : undefined);
      else reject(new Error(`ffmpeg failed (${code}). ${stderr.slice(-300)}`));
    });
  }));
}

// Sticker EXIF stamp (pack: QUEEN ZARA MD), same method as media.js .sticker/.take.
function buildStickerExif({ packName = getBotName(), publisher = getBotName(), emojis = ['👑'] } = {}) {
  const meta = {
    'sticker-pack-id': randomBytes(32).toString('hex'),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    'sticker-pack-publisher-emails': [],
    'emojis': Array.isArray(emojis) && emojis.length ? emojis : ['👑'],
  };
  const attr = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
  const json = Buffer.from(JSON.stringify(meta), 'utf8');
  const exif = Buffer.concat([attr, json]);
  exif.writeUIntLE(json.length, 14, 4);
  return exif;
}

async function stampStickerExif(webpBuffer, opts = {}) {
  const mod = await import('node-webpmux');
  const WebP = mod.default || mod;
  const img = new WebP.Image();
  await img.load(webpBuffer);
  img.exif = buildStickerExif(opts);
  return img.save(null);
}

function resolveFontPath() {
  const candidates = [
    process.platform === 'win32' ? 'C:/Windows/Fonts/arialbd.ttf' : '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  ];
  return candidates.find(p => existsSync(p)) || candidates[0];
}

// Escape text for ffmpeg drawtext filter (single-quoted filter value).
function escapeDrawtext(s, { comma = false } = {}) {
  let out = String(s)
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/%/g, '\\%')
    .replace(/\n/g, ' ')
    .replace(/\r/g, '');
  if (comma) out = out.replace(/,/g, '\\,');
  return out;
}

// Wrap long text into lines of at most `max` chars (word-aware).
function wrapText(text, max = 14) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > max && line) { lines.push(line); line = w; }
    else line = (line + ' ' + w).trim();
  }
  if (line) lines.push(line);
  return lines.slice(0, 6);
}

// Draw wrapped text centered on a 512x512 PNG using @napi-rs/canvas.
// Returns a PNG buffer. (Canvas renders emoji/Somali text far better than
// ffmpeg drawtext and needs no font-file escaping.)
async function renderTextPng(lines, { bg = '#8ACE00', fg = '#000000', fontSize = 56, fontWeight = 'bold' } = {}) {
  const { createCanvas } = await import('@napi-rs/canvas');
  const canvas = createCanvas(512, 512);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 512, 512);
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lineHeight = fontSize * 1.25;
  const totalHeight = lineHeight * lines.length;
  let size = fontSize;
  const drawAll = (px) => {
    ctx.font = `${fontWeight} ${px}px sans-serif`;
    return lines.every(l => ctx.measureText(l).width <= 480);
  };
  while (size > 20 && !drawAll(size)) size -= 4;
  ctx.font = `${fontWeight} ${size}px sans-serif`;
  lines.forEach((line, i) => {
    const y = 256 - totalHeight / 2 + lineHeight * i + lineHeight / 2;
    ctx.fillText(line, 256, y);
  });
  return canvas.encodeSync('png');
}

// ── .tts ────────────────────────────────────────────────────────────────────
// Text-to-speech via Google Translate TTS (translate_tts endpoint).
// Usage: .tts <text>  |  .tts <lang> <text>   (lang like: en, so, ar, sw...)
// Google currently rejects some languages (e.g. Somali `so` returns 400);
// when the requested language fails we automatically retry in English so
// the command always produces a voice note when possible.

async function fetchTtsMp3(text, lang) {
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://translate.google.com/' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  // MP3 frames start with ID3 tag or 0xFFEx sync; HTML error pages don't.
  const isMp3 = buf.length > 100 && (buf.toString('latin1', 0, 3) === 'ID3' || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0));
  if (!isMp3) throw new Error('TTS returned a non-audio response.');
  return buf;
}

async function ttsCommand({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  let lang = 'en';
  let text = args.join(' ').trim();
  // Optional language prefix: .tts so <text> / .tts en <text>
  const langMatch = text.match(/^([a-z]{2}(?:-[a-z]{2})?)\s+(.+)$/i);
  if (langMatch && /^[a-z]{2,5}$/i.test(langMatch[1]) && langMatch[2].trim().length >= 2) {
    // Only treat the first word as a language if it looks like a known code
    // AND the remaining text is non-trivial; otherwise speak the whole text.
    const known = new Set(['en', 'so', 'ar', 'sw', 'am', 'ha', 'yo', 'ig', 'fr', 'es', 'pt', 'ur', 'hi', 'tr', 'id', 'ms']);
    if (known.has(langMatch[1].toLowerCase())) {
      lang = langMatch[1].toLowerCase();
      text = langMatch[2].trim();
    }
  }
  if (!text) {
    await reply('🔊 *Text To Speech*\n\nUsage: .tts <text>\nExamples:\n.tts Hello world\n.tts so Salaam alaikum\n.tts en QUEEN ZARA MD is online\n\nNote: .tts <lang> <text> — lang is optional (default English).');
    return;
  }
  if (text.length > 200) text = text.slice(0, 200);
  await react(sock, msg, '🔊');
  ensureTmp();
  const mp3Path = join(TMP_DIR, `tts-${stamp()}.mp3`);
  const oggPath = join(TMP_DIR, `tts-${stamp()}.ogg`);
  try {
    let mp3;
    let usedLang = lang;
    try {
      mp3 = await fetchTtsMp3(text, lang);
    } catch (e) {
      if (lang !== 'en') {
        console.warn(`[tts] lang ${lang} failed (${e.message}), retrying in English`);
        mp3 = await fetchTtsMp3(text, 'en');
        usedLang = 'en';
      } else throw e;
    }
    writeFileSync(mp3Path, mp3);
    // Convert MP3 -> Ogg Opus voice note (WhatsApp PTT format).
    await runFfmpeg(['-y', '-i', mp3Path, '-vn', '-c:a', 'libopus', '-b:a', '64k', '-ar', '48000', '-ac', '1', oggPath]);
    if (!existsSync(oggPath)) throw new Error('Voice conversion failed.');
    const audio = readFileSync(oggPath);
    if (!audio.length) throw new Error('Voice conversion produced no audio.');
    await sock.sendMessage(jid, { audio, mimetype: 'audio/ogg; codecs=opus', ptt: true, fileName: 'tts.ogg' }, { quoted: msg });
    const note = usedLang === lang
      ? `✅ *TTS* done — language: ${lang}`
      : `✅ *TTS* done — language "${lang}" is not supported by the voice service, so I spoke it in English.`;
    await reply(note);
  } catch (error) {
    console.error('[tts]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ TTS needs ffmpeg on the server. On Wispbyte use a Node.js image that includes ffmpeg, then restart.'
      : '❌ Could not create the voice note. The text-to-speech service may be busy — please try again in a moment.');
  } finally {
    cleanup([mp3Path, oggPath]);
  }
}

// ── .joke ───────────────────────────────────────────────────────────────────

const FALLBACK_JOKES = [
  'Why did the scarecrow win an award? Because he was outstanding in his field!',
  'Why don\'t scientists trust atoms? Because they make up everything!',
  'What do you call a fish without eyes? A fsh!',
  'Why did the bicycle fall over? Because it was two-tired!',
  'What do you call cheese that isn\'t yours? Nacho cheese!',
];

async function jokeCommand({ reply }) {
  try {
    const data = await fetchJson('https://icanhazdadjoke.com/', { headers: { Accept: 'application/json' } });
    const joke = String(data?.joke || '').trim();
    if (!joke) throw new Error('Empty joke');
    await reply(`😂 *Joke*\n\n${joke}`);
  } catch (error) {
    console.error('[joke]', error.message);
    await reply(`😂 *Joke*\n\n${FALLBACK_JOKES[Math.floor(Math.random() * FALLBACK_JOKES.length)]}`);
  }
}

// ── .fact ───────────────────────────────────────────────────────────────────

const FALLBACK_FACTS = [
  'Honey never spoils. Archaeologists found pots of honey in ancient Egyptian tombs that are over 3,000 years old — and still perfectly edible.',
  'Octopuses have three hearts, and two of them stop beating when they swim.',
  'Bananas are berries, but strawberries are not.',
  'The Eiffel Tower grows taller by about 15 cm in summer because the iron expands in the heat.',
  'A day on Venus is longer than a year on Venus.',
];

async function factCommand({ reply }) {
  // API v1 (random.json) is deprecated and now returns a plain-text notice;
  // API v2 returns JSON. Try v2 first, then v1 as a last resort.
  const urls = [
    'https://uselessfacts.jsph.pl/api/v2/facts/random?language=en',
    'https://uselessfacts.jsph.pl/random.json?language=en',
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const data = await res.json().catch(() => null);
      const fact = String(data?.text || '').trim();
      if (fact && !/^APIv1 is deprecated/i.test(fact)) {
        await reply(`💡 *Fact*\n\n${fact}`);
        return;
      }
    } catch {}
  }
  await reply(`💡 *Fact*\n\n${FALLBACK_FACTS[Math.floor(Math.random() * FALLBACK_FACTS.length)]}`);
}

// ── .vv (view-once reveal) ──────────────────────────────────────────────────
// Reply to a view-once photo/video/voice note with .vv to download and
// resend it as a normal (permanent) message. Based on the owner's vv code,
// adapted to this bot's ESM + quoted-message helpers. Works for image,
// video and audio (including voice notes / PTT).

async function vvCommand({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const quoted = quotedMessage(msg);
  const quotedMedia = quoted ? mediaOf(quoted) : null;
  const ctxInfo = messageContext(msg);
  const stanzaId = ctxInfo.stanzaId || null;
  const quotedParticipant = ctxInfo.participant || ctxInfo.participantAlt || null;
  // Debug: show exactly what WhatsApp gave us for the quoted message.
  const nodeOf = (m) => m?.node ? { type: m.type, hasDirectPath: Boolean(m.node.directPath), hasUrl: Boolean(m.node.url), hasMediaKey: Boolean(m.node.mediaKey), viewOnce: Boolean(m.node.viewOnce) } : null;
  console.log('[vv] quoted:', JSON.stringify(nodeOf(quotedMedia)), 'stanzaId:', stanzaId || '(none)');
  // Live-cache lookup by stanzaId (message id of the replied-to message).
  const cacheEntry = stanzaId ? getCachedViewOnce(jid, stanzaId) : null;
  const media = quotedMedia || (cacheEntry ? { type: cacheEntry.type, node: cacheEntry.node } : null);
  if (!media || !['image', 'video', 'audio'].includes(media.type)) {
    await reply('👁️ *View Once*\n\nReply to a *view-once* photo, video or voice note, then type .vv\nIt will be revealed as a normal message.\n\nOwner: use .setvv owner to send revealed media to the bot number instead of the current chat.');
    return;
  }
  await react(sock, msg, '👁️');
  try {
    // Rebuild a full WAMessage for downloadMediaMessage/updateMediaMessage:
    // quoted nodes alone lack key info (id/remoteJid/participant) that the
    // reupload request needs. Prefer the cached full node when available.
    const fullMsg = {
      key: {
        remoteJid: jid,
        id: stanzaId || msg.key.id,
        participant: quotedParticipant || undefined,
        fromMe: false,
      },
      message: quoted,
    };
    const buffer = await downloadQuotedBuffer(sock, quoted, media, { fullMsg, cacheEntry });
    if (!buffer.length) { await reply('❌ Could not download that media. Try again.'); return; }
    if (buffer.length > MAX_INPUT_BYTES) { await reply('❌ That media is too large (max 64 MB).'); return; }
    // Destination: current chat (default) or the bot/owner number when the
    // owner set `.setvv owner` (see setvvCommand below).
    const settings = getOwnerSettings();
    let destJid = jid;
    let destNote = 'current chat';
    if (settings.vvDestination === 'owner') {
      const botNum = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
      if (botNum) { destJid = `${botNum}@s.whatsapp.net`; destNote = 'owner number'; }
    }
    const caption = media.node.caption || undefined;
    let payload;
    if (media.type === 'image') {
      payload = { image: buffer, mimetype: media.node.mimetype || 'image/jpeg', ...(caption ? { caption } : {}) };
    } else if (media.type === 'video') {
      payload = { video: buffer, mimetype: media.node.mimetype || 'video/mp4', fileName: 'viewonce.mp4', ...(caption ? { caption } : {}) };
    } else {
      payload = { audio: buffer, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(media.node.ptt), fileName: 'viewonce.ogg' };
    }
    await sock.sendMessage(destJid, payload);
    if (destJid !== jid) {
      await reply(`✅ *View Once* revealed — sent to the owner number (bot profile). Use .setvv chat to send it here again.`);
    } else {
      await reply(`✅ *View Once* revealed — media resent here as a normal message (${destNote}).`);
    }
  } catch (error) {
    console.error('[vv] all download strategies failed:', error.message);
    await reply(/too large/.test(error.message)
      ? '❌ That media is too large (max 64 MB).'
      : `❌ Could not reveal that view-once message.\n\nReason: ${error.message}\n\nTips:\n• Reply directly to the view-once message with .vv\n• Send a NEW view-once message to this chat, then reply .vv (the bot caches it on arrival)\n• Ask the sender to keep WhatsApp open / resend it — WhatsApp deletes view-once media from its servers after viewing`);
  }
}

// ── .vv2 (NEW — fresh code written for reliability) ───────────────────────
// Why a new command? WhatsApp STRIPS directPath, url AND mediaKey from
// quoted view-once nodes (verified in bot.log:
// {"hasDirectPath":false,"hasUrl":false,"hasMediaKey":false,"viewOnce":true}).
// Without mediaKey/directPath a quoted download is IMPOSSIBLE — no code can
// decrypt bytes it cannot address. The only reliable paths are:
//   A) Live cache: the bot downloads view-once media the moment it ARRIVES
//      (fresh URL + full node with mediaKey) and keeps the decrypted bytes.
//      .vv2 then just resends the cached buffer by stanzaId.  <-- PRIMARY
//   B) Reupload: ask the sender device to re-upload via
//      sock.updateMediaMessage(fullWAMessage), then download the fresh node.
//      Needs a FULL message key (remoteJid + id + participant), which we
//      rebuild from stanzaId + quoted participant.
//   C) Direct download when the quoted node still has directPath/mediaKey.
// .vv (old) stays as-is; .vv2 is the new implementation below.

async function vv2Command({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const ctxInfo = messageContext(msg);
  const stanzaId = ctxInfo.stanzaId || null;
  const quotedParticipant = ctxInfo.participant || ctxInfo.participantAlt || null;
  const quoted = quotedMessage(msg);
  const quotedMedia = quoted ? mediaOf(quoted) : null;

  const cacheEntry = stanzaId ? getCachedViewOnce(jid, stanzaId) : null;
  console.log('[vv2] stanzaId:', stanzaId || '(none)', '| cache:', cacheEntry ? `HIT type=${cacheEntry.type} buffer=${cacheEntry.buffer ? cacheEntry.buffer.length + 'B' : 'pending'}` : 'MISS', '| quoted:', quotedMedia ? `${quotedMedia.type} directPath=${Boolean(quotedMedia.node.directPath)} mediaKey=${Boolean(quotedMedia.node.mediaKey)}` : '(none)');

  // View-once TEXT: WhatsApp strips nothing from a text quote, so just
  // send the quoted text back (no media download needed).
  const quotedText = quoted ? textFromMessage(quoted) : null;
  const isVoText = Boolean(quoted && hasViewOnceWrapper(quoted));
  if (!cacheEntry && !quotedMedia && quotedText && isVoText) {
    await react(sock, msg, '👁️');
    await reply(`👁️ *View Once v2 (text)*\n\n${quotedText}`);
    return;
  }

  const media = cacheEntry
    ? { type: cacheEntry.type, node: cacheEntry.node }
    : quotedMedia;
  if (!media || !['image', 'video', 'audio'].includes(media.type)) {
    await reply('👁️ *View Once v2*\n\nReply to a *view-once* photo, video or voice note, then type .vv2\n\n💡 Best results: send a NEW view-once message to this chat first — the bot caches it on arrival, then .vv2 reveals it instantly.');
    return;
  }
  await react(sock, msg, '👁️');

  // Destination (.setvv): current chat (default) or bot/owner number.
  const settings = getOwnerSettings();
  let destJid = jid;
  if (settings.vvDestination === 'owner') {
    const botNum = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    if (botNum) destJid = `${botNum}@s.whatsapp.net`;
  }

  const sendMedia = async (buffer) => {
    const caption = media.node.caption || undefined;
    let payload;
    if (media.type === 'image') {
      payload = { image: buffer, mimetype: media.node.mimetype || 'image/jpeg', ...(caption ? { caption } : {}) };
    } else if (media.type === 'video') {
      payload = { video: buffer, mimetype: media.node.mimetype || 'video/mp4', fileName: 'viewonce2.mp4', ...(caption ? { caption } : {}) };
    } else {
      payload = { audio: buffer, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(media.node.ptt), fileName: 'viewonce2.ogg' };
    }
    await sock.sendMessage(destJid, payload);
  };

  try {
    // ── Path A: live-cache buffer (bytes already decrypted on arrival) ──
    if (cacheEntry?.buffer?.length) {
      await sendMedia(cacheEntry.buffer);
      console.log(`[vv2] revealed via live-cache (${cacheEntry.buffer.length} bytes) -> ${destJid}`);
      await reply(destJid !== jid
        ? '✅ *View Once v2* revealed — sent to the owner number. (.setvv chat = back to current chat)'
        : '✅ *View Once v2* revealed — media resent here as a normal message.');
      return;
    }

    // Full WAMessage for reupload/download. Prefer the ORIGINAL message
    // stored at arrival time (cacheEntry.fullMsg) — it has the real key
    // (incl. participant) and a node WITH mediaKey. The quoted copy has
    // both stripped, which is exactly why the old .vv crashed with
    // "Cannot read properties of null (reading 'length')".
    const fullMsg = cacheEntry?.fullMsg || {
      key: {
        remoteJid: cacheEntry?.key?.remoteJid || jid,
        id: cacheEntry?.key?.id || stanzaId || msg.key.id,
        participant: cacheEntry?.key?.participant || quotedParticipant || undefined,
        fromMe: false,
      },
      message: quoted || (cacheEntry ? { [`${cacheEntry.type}Message`]: cacheEntry.node } : null),
    };
    const ctx = { logger: vvLogger, reuploadRequest: sock?.updateMediaMessage };
    const fullMedia = mediaOf(fullMsg.message);
    const fullNode = fullMedia?.node || cacheEntry?.node || quotedMedia?.node;
    const canReupload = Boolean(fullNode && nodeHasMediaKey(fullNode));
    console.log('[vv2] fullMsg mediaKey:', canReupload, '| directPath:', Boolean(fullNode?.directPath));

    // ── Path B: reupload request -> fresh node -> download ──
    // (Baileys' internal ctx-reupload only triggers on HTTP 404/410; when
    // directPath/mediaKey are missing it fails BEFORE any HTTP call, so we
    // must call updateMediaMessage explicitly first.)
    // GUARD: updateMediaMessage needs mediaKey — calling it without one
    // throws inside Baileys. Only call it when we actually have a key.
    if (canReupload && fullMsg.message && typeof sock?.updateMediaMessage === 'function' && typeof sock?.downloadMediaMessage === 'function') {
      try {
        const updated = await sock.updateMediaMessage(fullMsg);
        const buf = await sock.downloadMediaMessage(updated || fullMsg, 'buffer', {}, ctx);
        if (buf && buf.length) {
          await sendMedia(buf);
          console.log(`[vv2] revealed via reupload (${buf.length} bytes) -> ${destJid}`);
          await reply(destJid !== jid
            ? '✅ *View Once v2* revealed (reupload) — sent to the owner number.'
            : '✅ *View Once v2* revealed (reupload) — media resent here as a normal message.');
          return;
        }
      } catch (error) {
        console.warn('[vv2] reupload path failed:', error.message);
      }
    }

    // ── Path C: downloadMediaMessage with ctx (handles wrapped messages) ──
    if (fullMsg.message && typeof sock?.downloadMediaMessage === 'function') {
      try {
        const buf = await sock.downloadMediaMessage(fullMsg, 'buffer', {}, ctx);
        if (buf && buf.length) {
          await sendMedia(buf);
          console.log(`[vv2] revealed via downloadMediaMessage (${buf.length} bytes) -> ${destJid}`);
          await reply(destJid !== jid
            ? '✅ *View Once v2* revealed — sent to the owner number.'
            : '✅ *View Once v2* revealed — media resent here as a normal message.');
          return;
        }
      } catch (error) {
        console.warn('[vv2] downloadMediaMessage path failed:', error.message);
      }
    }

    // ── Path D: cached node / quoted node direct download ──
    const nodeCandidates = [
      cacheEntry?.node,
      quotedMedia?.node,
    ].filter(Boolean);
    for (const node of nodeCandidates) {
      try {
        const buf = await downloadMediaBuffer(node, media.type);
        if (buf && buf.length) {
          await sendMedia(buf);
          console.log(`[vv2] revealed via direct node (${buf.length} bytes) -> ${destJid}`);
          await reply(destJid !== jid
            ? '✅ *View Once v2* revealed — sent to the owner number.'
            : '✅ *View Once v2* revealed — media resent here as a normal message.');
          return;
        }
      } catch (error) {
        console.warn('[vv2] direct-node path failed:', error.message);
      }
    }

    throw new Error('WhatsApp removed the media address (directPath/mediaKey) from the quoted message and no live cache exists for it yet. Send a NEW view-once message to this chat, then reply .vv2 — the bot caches it the moment it arrives.');
  } catch (error) {
    console.error('[vv2] all paths failed:', error.message);
    await reply(`❌ Could not reveal that view-once message (.vv2).\n\nReason: ${error.message}\n\n💡 Fix: send a brand-new view-once photo/video/voice note to THIS chat, then reply to it with .vv2 right away. (View-once media from before the bot cached it cannot be recovered — WhatsApp strips its address from quotes.)`);
  }
}

// ── .setvv (owner only) ─────────────────────────────────────────────────────
// .setvv owner   -> .vv reveals are sent to the bot/owner number (profile)
// .setvv chat    -> .vv reveals are sent in the current chat (default)
// .setvv default -> same as chat (resets to default)
// .setvv         -> show the current setting

async function setvvCommand({ sock, msg, args, reply, ownerNumber }) {
  if (!isBotOwner({ sock, msg, ownerNumber })) {
    await reply('🔒 *Set VV* is owner-only. Only the bot owner can change where .vv sends revealed media.');
    return;
  }
  const settings = getOwnerSettings();
  const current = settings.vvDestination === 'owner' ? 'owner' : 'chat';
  const arg = (args[0] || '').toLowerCase();
  if (!arg) {
    const botNum = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    await reply(`👁️ *VV Destination*\n\nCurrent: *${current}*${current === 'owner' ? ` (bot number${botNum ? ' +' + botNum : ''})` : ' (current chat — default)'}\n\nUsage:\n.setvv owner — send revealed .vv media to the bot/owner number\n.setvv chat — send revealed .vv media in the current chat (default)\n.setvv default — reset to current chat`);
    return;
  }
  if (['owner', 'bot', 'number', 'profile', 'private'].includes(arg)) {
    updateOwnerSettings({ vvDestination: 'owner' });
    const botNum = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    await reply(`✅ *VV destination set to owner*${botNum ? ` (+${botNum})` : ''}.\nFrom now on, .vv revealed media will be sent to the bot/owner number instead of the current chat.\nUse .setvv chat to change it back.`);
    return;
  }
  if (['chat', 'current', 'here', 'default', 'group'].includes(arg)) {
    updateOwnerSettings({ vvDestination: 'chat' });
    await reply('✅ *VV destination set to current chat (default).*\n.vv revealed media will be sent in the chat where .vv was used.');
    return;
  }
  await reply('Usage: .setvv owner|chat|default\n• .setvv owner — send to bot/owner number\n• .setvv chat — send in current chat (default)');
}

// ── .ss (website screenshot) ────────────────────────────────────────────────
// Owner's code calls api.siputzx.my.id/api/tools/ssweb. That API currently
// returns 503 ("All nodes are currently unhealthy"), so we try it first and
// fall back to two reliable screenshot services (WordPress mShots, thum.io)
// so .ss keeps working. Aliases: .ssweb, .screenshot

async function ssCommand({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const url = (args[0] || '').trim();
  if (!url) {
    await reply('📸 *Screenshot Tool*\n\n*.ss <url>*\n*.ssweb <url>*\n*.screenshot <url>*\n\nTake a screenshot of any website.\n\nExample:\n.ss https://google.com\n.ssweb https://google.com\n.screenshot https://google.com');
    return;
  }
  if (!/^https?:\/\//i.test(url)) {
    await reply('❌ Please provide a valid URL starting with http:// or https://\nExample: .ss https://google.com');
    return;
  }
  await react(sock, msg, '📸');
  await sock.sendPresenceUpdate?.('composing', jid).catch(() => {});
  const enc = encodeURIComponent(url);
  // NOTE on provider order: mShots/thum.io return a small "generating preview"
  // placeholder image on the FIRST request for a new URL and the real
  // screenshot only after a few seconds — our old size check rejected both
  // as "not an image", which is why sites like nagiip.bid always failed.
  // Microlink renders synchronously and reliably, so it goes first; the
  // others are kept as fallbacks with placeholder-aware retries.
  const providers = [
    { name: 'microlink', url: `https://api.microlink.io/?url=${enc}&screenshot=true&meta=false&embed=screenshot.url`, timeoutMs: 90000 },
    { name: 'siputzx', url: `https://api.siputzx.my.id/api/tools/ssweb?url=${enc}&theme=light&device=desktop`, timeoutMs: 30000 },
    { name: 'mShots', url: `https://s.wordpress.com/mshots/v1/${enc}?w=1200`, timeoutMs: 30000, retries: 2, retryDelayMs: 6000 },
    { name: 'thum.io', url: `https://image.thum.io/get/width/1200/${url}`, timeoutMs: 60000, retries: 2, retryDelayMs: 8000 },
  ];
  const isPlaceholderImage = (buf) => {
    // mShots "generating" placeholder is a tiny JPEG (~28KB, 1200x900 grey);
    // thum.io's is a tiny PNG (64KB) with a spinner. Real screenshots are
    // much larger for normal websites, but a near-blank page can also be
    // small — so only treat very small buffers as placeholders.
    return buf.length <= 70000;
  };
  let lastError = null;
  for (const provider of providers) {
    const attempts = 1 + (provider.retries || 0);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const buf = await fetchBuffer(provider.url, { timeoutMs: provider.timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' } });
        const isImage = buf.length > 5000 && (
          buf.toString('latin1', 0, 4) === '\x89PNG'
          || (buf[0] === 0xff && buf[1] === 0xd8)
          || buf.toString('latin1', 0, 4) === 'RIFF'
          || buf.toString('latin1', 0, 3) === 'GIF'
        );
        if (!isImage) throw new Error(`Provider ${provider.name} did not return an image.`);
        if (isPlaceholderImage(buf) && attempt < attempts) {
          console.warn(`[ss] provider ${provider.name} returned a placeholder (attempt ${attempt}), retrying...`);
          await new Promise(r => setTimeout(r, provider.retryDelayMs || 5000));
          continue;
        }
        // Even a small final attempt is better than failing: send it.
        await sock.sendMessage(jid, { image: buf, caption: `📸 Screenshot of ${url}` }, { quoted: msg });
        return;
      } catch (error) {
        lastError = error;
        console.warn(`[ss] provider ${provider.name} attempt ${attempt} failed:`, error.message);
        if (attempt < attempts) await new Promise(r => setTimeout(r, provider.retryDelayMs || 5000));
      }
    }
  }
  console.error('[ss] all providers failed:', lastError?.message);
  await reply('❌ Failed to take screenshot. Please try again in a few minutes.\n\nPossible reasons:\n• Invalid URL\n• Website is blocking screenshots\n• Website is down\n• Screenshot services are temporarily unavailable');
}

// ── .url (media -> public URL) ──────────────────────────────────────────────
// Uploads replied/current media and returns a public link.
// Owner's code used TelegraPh + Uguu (lib/uploader); both are currently
// unreliable, so Catbox (files.catbox.moe) is primary, with TelegraPh as
// fallback for images. Catbox permanent uploads need no account/key.

function extForMedia(media, node) {
  if (media.type === 'image') return (node.mimetype || '').includes('png') ? '.png' : '.jpg';
  if (media.type === 'video') return '.mp4';
  if (media.type === 'audio') return node.ptt ? '.ogg' : '.mp3';
  if (media.type === 'sticker') return '.webp';
  if (media.type === 'document') {
    const name = node.fileName || '';
    const m = name.match(/\.[A-Za-z0-9]{1,10}$/);
    return m ? m[0].toLowerCase() : '.bin';
  }
  return '.bin';
}

export async function uploadToCatbox(buffer, filename) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', new Blob([buffer]), filename);
  const res = await fetch('https://catbox.moe/user/api.php', { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Catbox HTTP ${res.status}`);
  const text = (await res.text()).trim();
  if (!/^https?:\/\//i.test(text)) throw new Error(`Catbox error: ${text.slice(0, 120)}`);
  return text;
}

export async function uploadToTelegraph(buffer, filename) {
  const form = new FormData();
  form.append('file', new Blob([buffer]), filename);
  const res = await fetch('https://telegra.ph/upload', { method: 'POST', body: form, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Telegraph HTTP ${res.status}`);
  const data = await res.json().catch(() => null);
  const src = data?.[0]?.src;
  if (!src) throw new Error('Telegraph returned no file.');
  return `https://telegra.ph${src}`;
}

async function urlCommand({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  // Prefer media attached to the command message itself (e.g. a photo
  // with a .url caption), else the quoted/replied-to media.
  const quoted = quotedMessage(msg);
  const quotedMedia = quoted ? mediaOf(quoted) : null;
  const media = mediaOf(msg.message) || quotedMedia;
  if (!media) {
    await reply('🔗 *URL*\n\nSend or reply to a media (image, video, audio, sticker, document), then type .url to get a public link.');
    return;
  }
  await react(sock, msg, '🔗');
  ensureTmp();
  const ext = extForMedia(media, media.node);
  const tmpPath = join(TMP_DIR, `url-${stamp()}${ext}`);
  try {
    const buffer = await downloadMediaBuffer(media.node, media.type);
    if (!buffer.length) { await reply('❌ Could not download that media. Try again.'); return; }
    writeFileSync(tmpPath, buffer);
    const filename = `queen-zara${ext}`;
    let url = null;
    let provider = 'Catbox';
    try {
      url = await uploadToCatbox(buffer, filename);
    } catch (e) {
      console.warn('[url] Catbox failed, trying Telegraph:', e.message);
      if (media.type === 'image') {
        url = await uploadToTelegraph(buffer, filename);
        provider = 'Telegraph';
      } else throw e;
    }
    if (!url) throw new Error('Upload returned no URL.');
    await sock.sendMessage(jid, { text: `🔗 *URL (${provider})*\n\n${url}` }, { quoted: msg });
  } catch (error) {
    console.error('[url]', error.message);
    await reply(/too large/.test(error.message)
      ? '❌ That media is too large (max 64 MB).'
      : '❌ Failed to upload media. Please try again in a moment.');
  } finally {
    cleanup([tmpPath]);
  }
}

// ── .solve (safe math calculator) ───────────────────────────────────────────
// No eval / no mathjs dependency: a small recursive-descent parser for
// + - * / % ^ parentheses, sqrt(), abs(), min(), max(), pi, e.
// Supports × ÷ and `x` as multiplication like the owner's code.

function solveExpression(input) {
  let s = String(input || '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/π/g, 'pi')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!s || s.length > 200) throw new Error('Expression is empty or too long.');
  if (!/^[0-9a-z.+\-*/%^(),]+$/.test(s)) throw new Error('Unsupported characters.');
  // `x` as multiplication: 12x8 -> 12*8 (only between digit / ) and digit / ()
  s = s.replace(/(\d|\))x(?=[\d.(])/g, '$1*');
  if (/[^0-9a-z.+\-*/%^(),]/.test(s)) throw new Error('Unsupported characters.');

  let pos = 0;
  const peek = () => s[pos];
  const eat = (ch) => { if (s[pos] === ch) { pos++; return true; } return false; };

  function parseExpr() {
    let value = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = s[pos++];
      const rhs = parseTerm();
      value = op === '+' ? value + rhs : value - rhs;
    }
    return value;
  }
  function parseTerm() {
    let value = parsePower();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = s[pos++];
      const rhs = parsePower();
      if (op === '*') value *= rhs;
      else if (op === '/') { if (rhs === 0) throw new Error('Division by zero.'); value /= rhs; }
      else value %= rhs;
    }
    return value;
  }
  function parsePower() {
    let value = parseUnary();
    if (eat('^')) {
      const exp = parsePower(); // right-associative
      value = Math.pow(value, exp);
    }
    return value;
  }
  function parseUnary() {
    if (eat('+')) return parseUnary();
    if (eat('-')) return -parseUnary();
    return parsePrimary();
  }
  function parsePrimary() {
    if (eat('(')) {
      const value = parseExpr();
      if (!eat(')')) throw new Error('Missing closing parenthesis.');
      return value;
    }
    // Numbers and identifiers
    const start = pos;
    let numStr = '';
    while (pos < s.length && /[0-9.]/.test(s[pos])) numStr += s[pos++];
    if (numStr) {
      const n = Number(numStr);
      if (!Number.isFinite(n)) throw new Error('Invalid number.');
      return n;
    }
    let name = '';
    while (pos < s.length && /[a-z]/.test(s[pos])) name += s[pos++];
    if (!name) throw new Error('Unexpected character.');
    if (name === 'pi') return Math.PI;
    if (name === 'e') return Math.E;
    if (!eat('(')) throw new Error(`Unknown name "${name}".`);
    const args = [];
    if (peek() !== ')') {
      args.push(parseExpr());
      while (eat(',')) args.push(parseExpr());
    }
    if (!eat(')')) throw new Error('Missing closing parenthesis.');
    switch (name) {
      case 'sqrt': if (args.length !== 1) throw new Error('sqrt() needs 1 argument.'); return Math.sqrt(args[0]);
      case 'abs': if (args.length !== 1) throw new Error('abs() needs 1 argument.'); return Math.abs(args[0]);
      case 'min': return Math.min(...args);
      case 'max': return Math.max(...args);
      default: throw new Error(`Unknown function "${name}".`);
    }
  }

  const result = parseExpr();
  if (pos !== s.length) throw new Error('Unexpected trailing characters.');
  if (!Number.isFinite(result)) throw new Error('Result is not a finite number.');
  return result;
}

function formatNumber(n) {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(6)));
}

async function solveCommand({ sock, msg, args, reply }) {
  const expression = args.join(' ').trim();
  if (!expression) {
    await reply('╭──❍「 *MATH SOLVER* 」❍\n│ \n│ *Usage:* .solve <expression>\n│ \n│ *Examples:*\n│ ➤ .solve 25 + 75\n│ ➤ .solve 100 - 45\n│ ➤ .solve 12 × 8\n│ ➤ .solve 144 ÷ 12\n│ ➤ .solve 2^8\n│ ➤ .solve sqrt(144)\n│ ➤ .solve (20 + 5) × 3\n│ \n│ *Supported Operations:*\n│ ➤ Addition: +\n│ ➤ Subtraction: -\n│ ➤ Multiplication: × or *\n│ ➤ Division: ÷ or /\n│ ➤ Power: ^\n│ ➤ Square root: sqrt()\n│ ➤ Parentheses: ()\n│ \n╰─────────❍');
    return;
  }
  await react(sock, msg, '🧮');
  try {
    const result = solveExpression(expression);
    await reply(`╭──❍「 *CALCULATION RESULT* 」❍\n│ \n│ *Question:* ${expression}\n│ \n│ *Answer:* ${formatNumber(result)}\n│ \n╰─────────❍\n\n© *${getBotName()}*`);
  } catch (error) {
    console.error('[solve]', error.message);
    await reply(`❌ *Error!*\n\nUnable to solve this expression. Please check:\n• Make sure the math expression is correct\n• Use proper operators (+, -, ×, ÷, ^)\n• Check parentheses are balanced\n\n*Example:* .solve (10 + 5) × 2`);
  }
}

// ── .age ────────────────────────────────────────────────────────────────────

async function ageCommand({ sock, msg, args, reply }) {
  const birthYear = (args[0] || '').trim();
  if (!birthYear) {
    await reply('╭──❍「 *AGE CALCULATOR* 」❍\n│ \n│ *Usage:* .age <birth year>\n│ \n│ *Examples:*\n│ ➤ .age 2000\n│ ➤ .age 1995\n│ ➤ .age 2010\n│ \n╰─────────❍');
    return;
  }
  const year = parseInt(birthYear, 10);
  const currentYear = new Date().getFullYear();
  if (Number.isNaN(year)) {
    await reply('❌ *Invalid year!*\n\nPlease enter a valid birth year.\n*Example:* .age 2000');
    return;
  }
  if (year > currentYear) {
    await reply(`❌ *Error!*\n\nBirth year cannot be in the future!\nCurrent year is ${currentYear}.`);
    return;
  }
  if (year < 1900) {
    await reply('❌ *Error!*\n\nPlease enter a reasonable birth year (1900 or later).');
    return;
  }
  await react(sock, msg, '🎂');
  const age = currentYear - year;
  const nextBirthday = currentYear + 1;
  const nextAge = age + 1;
  const now = new Date();
  const monthsLeft = 12 - (now.getMonth() + 1);
  const daysInMonth = new Date(currentYear, now.getMonth() + 1, 0).getDate();
  const daysLeft = daysInMonth - now.getDate();
  const stage = age < 13 ? '👶 Child' : age < 18 ? '👦 Teenager' : age < 30 ? '👨 Young Adult' : age < 50 ? '👨‍💼 Adult' : age < 65 ? '👨‍🦳 Middle Age' : '👴 Senior';
  await reply(`╭──❍「 *AGE INFORMATION* 」❍\n│ \n│ *Birth Year:* ${year}\n│ *Current Year:* ${currentYear}\n│ \n│ ┌─❍「 YOUR AGE 」\n│ │ *${age} years old*\n│ └─────────\n│\n│ ┌─❍「 NEXT BIRTHDAY 」\n│ │ *Year:* ${nextBirthday}\n│ │ *Age:* ${nextAge} years\n│ │ *Approx. Time:* ${monthsLeft} months, ${daysLeft} days\n│ └─────────\n│\n│ ┌─❍「 LIFE STAGES 」\n│ │ ${stage}\n│ └─────────\n│\n╰─────────❍\n\n© *${getBotName()}*`);
}

// ── .fliptext ───────────────────────────────────────────────────────────────
// Flip text upside down (per-character map + reverse order).

const FLIP_MAP = {
  a: 'ɐ', b: 'q', c: 'ɔ', d: 'p', e: 'ə', f: 'ɟ', g: 'ƃ', h: 'ɥ', i: 'ᴉ', j: 'ɾ', k: 'ʞ', l: 'l', m: 'ɯ', n: 'u', o: 'o', p: 'd', q: 'b', r: 'ɹ', s: 's', t: 'ʇ', u: 'n', v: 'ʌ', w: 'ʍ', x: 'x', y: 'ʎ', z: 'z',
  A: '∀', B: '𐐒', C: 'Ɔ', D: 'ᗡ', E: 'Ǝ', F: 'Ⅎ', G: '⅁', H: 'H', I: 'I', J: 'ſ', K: 'ʞ', L: '˥', M: 'W', N: 'N', O: 'O', P: 'Ԁ', Q: 'Ό', R: 'ᴚ', S: 'S', T: '⊥', U: '∩', V: 'Λ', W: 'M', X: 'X', Y: '⅄', Z: 'Z',
  '0': '0', '1': 'Ɩ', '2': 'ᄅ', '3': 'Ɛ', '4': 'ㄣ', '5': 'ϛ', '6': '9', '7': 'ㄥ', '8': '8', '9': '6',
  '.': '˙', ',': "'", '?': '¿', '!': '¡', "'": ',', '"': '„', '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '_': '‾', '&': '⅋', '*': '*',
};

function flipTextString(text) {
  return [...String(text)]
    .reverse()
    .map(ch => FLIP_MAP[ch] ?? ch)
    .join('');
}

async function fliptextCommand({ args, reply }) {
  const text = args.join(' ').trim();
  if (!text) {
    await reply('🔄 *Flip Text*\n\nUsage: .fliptext <text>\nExample: .fliptext Hello QUEEN ZARA');
    return;
  }
  const flipped = flipTextString(text);
  await reply(`🔄 *Flipped Text*\n\n${flipped}`);
}

// ── .attp (blinking text sticker, local ffmpeg) ─────────────────────────────
// Owner's ATTp code renders a blinking red/blue/green text video with
// ffmpeg drawtext, converts to animated WebP and stamps EXIF.
// Here we render the text frames locally with @napi-rs/canvas (more
// reliable escaping/Somali text) and keep the same blink effect + ffmpeg
// animated-WebP conversion. Pack: QUEEN ZARA MD.

async function attpCommand({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const text = args.join(' ').trim().slice(0, 60);
  if (!text) {
    await reply('🎨 *ATTp Sticker*\n\nPlease provide text after the .attp command.\nExample: .attp QUEEN ZARA');
    return;
  }
  await react(sock, msg, '🎨');
  ensureTmp();
  const s = stamp();
  const framesDir = join(TMP_DIR, `attp-${s}`);
  const outPath = join(TMP_DIR, `attp-${s}.webp`);
  try {
    mkdirSync(framesDir, { recursive: true });
    const lines = wrapText(text, 12);
    // Blink cycle: red 0.1s -> blue 0.1s -> green 0.1s, 6 cycles (1.8s @20fps)
    const colors = ['#ff2b2b', '#2b6bff', '#2bff5e'];
    let idx = 0;
    for (let cycle = 0; cycle < 6; cycle++) {
      for (const color of colors) {
        const png = await renderTextPng(lines, { bg: '#000000', fg: color, fontSize: 72 });
        writeFileSync(join(framesDir, `frame-${String(idx).padStart(3, '0')}.png`), png);
        idx++;
      }
    }
    await runFfmpeg([
      '-y', '-framerate', '20',
      '-i', join(framesDir, 'frame-%03d.png'),
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-vsync', '0',
      '-pix_fmt', 'yuva420p', '-quality', '75', '-compression_level', '6', '-an',
      outPath,
    ]);
    if (!existsSync(outPath)) throw new Error('Sticker file was not created.');
    let webp = readFileSync(outPath);
    if (!webp.length) throw new Error('Sticker file is empty.');
    try { webp = await stampStickerExif(webp, { emojis: ['🎨', '👑'] }); } catch (e) { console.warn('[attp] exif stamp failed:', e.message); }
    await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
  } catch (error) {
    console.error('[attp]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ ATTp stickers need ffmpeg on the server. On Wispbyte use a Node.js image that includes ffmpeg, then restart.'
      : '❌ Failed to generate the sticker. Please try shorter text.');
  } finally {
    try { if (existsSync(framesDir)) { const { rmSync } = await import('node:fs'); rmSync(framesDir, { recursive: true, force: true }); } } catch {}
    cleanup([outPath]);
  }
}

// ── .brat (brat-style green text sticker, local) ────────────────────────────
// Owner's brat code: green (#8ACE00) square, black bold text via ffmpeg
// drawtext, convert to 512x512 WebP, stamp EXIF ("Nagiip MD Brat").
// Same result here with @napi-rs/canvas text rendering (better wrapping).

async function bratCommand({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const text = args.join(' ').trim().slice(0, 80);
  if (!text) {
    await reply('╭──❍「 *BRAT STICKER* 」❍\n│ \n│ *Usage:* .brat <text>\n│ \n│ *Examples:*\n│ ➤ .brat Nagiip Star\n│ ➤ .brat Somalia 🇸🇴\n│ ➤ .brat Hello World\n│\n│ Creates a brat-style sticker with your text!\n│ (No API required - 100% local)\n│\n╰─────────❍');
    return;
  }
  await react(sock, msg, '🟩');
  ensureTmp();
  const s = stamp();
  const pngPath = join(TMP_DIR, `brat-${s}.png`);
  const webpPath = join(TMP_DIR, `brat-${s}.webp`);
  try {
    const png = await renderTextPng(wrapText(text, 14), { bg: '#FFFFFF', fg: '#000000', fontSize: 64 });
    writeFileSync(pngPath, png);
    await runFfmpeg([
      '-y', '-i', pngPath,
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-vsync', '0',
      '-pix_fmt', 'yuva420p', '-quality', '75', '-compression_level', '6',
      webpPath,
    ]);
    if (!existsSync(webpPath)) throw new Error('Sticker file was not created.');
    let webp = readFileSync(webpPath);
    if (!webp.length) throw new Error('Sticker file is empty.');
    try { webp = await stampStickerExif(webp, { packName: `${getBotName()} Brat`, publisher: getBotName(), emojis: ['✨', '🔥'] }); } catch (e) { console.warn('[brat] exif stamp failed:', e.message); }
    await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
  } catch (error) {
    console.error('[brat]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ Brat stickers need ffmpeg on the server. On Wispbyte use a Node.js image that includes ffmpeg, then restart.'
      : '❌ Error creating brat sticker! Please try again or use shorter text.');
  } finally {
    cleanup([pngPath, webpPath]);
  }
}

// ── dispatcher ──────────────────────────────────────────────────────────────

export async function executeGeneralCommand({ sock, msg, command, args, reply, ownerNumber }) {
  switch (command) {
    case 'tts': return ttsCommand({ sock, msg, args, reply });
    case 'joke': return jokeCommand({ sock, msg, args, reply });
    case 'fact': return factCommand({ sock, msg, args, reply });
    case 'attp': return attpCommand({ sock, msg, args, reply });
    case 'brat': return bratCommand({ sock, msg, args, reply });
    case 'vv': return vvCommand({ sock, msg, reply });
    case 'vv2': return vv2Command({ sock, msg, reply });
    case 'setvv': return setvvCommand({ sock, msg, args, reply, ownerNumber });
    case 'ss':
    case 'ssweb':
    case 'screenshot': return ssCommand({ sock, msg, args, reply });
    case 'url': return urlCommand({ sock, msg, reply });
    case 'solve': return solveCommand({ sock, msg, args, reply });
    case 'age': return ageCommand({ sock, msg, args, reply });
    case 'fliptext': return fliptextCommand({ args, reply });
    default: return;
  }
}

// Exported for local verification (node --test style checks / REPL).
export const _generalInternals = { solveExpression, flipTextString, wrapText, escapeDrawtext, resolveFontPath, fetchTtsMp3, uploadToCatbox, uploadToTelegraph, getCachedViewOnce, viewOnceCache, downloadQuotedBuffer };
