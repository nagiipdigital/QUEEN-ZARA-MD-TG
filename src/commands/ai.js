import { existsSync, readFileSync } from 'node:fs';
import { downloadContentFromMessage, extractMessageContent } from '@whiskeysockets/baileys';
import { uploadToCatbox, uploadToTelegraph } from './general.js';
import { getBotName } from '../lib/bot-settings.js';
import { ENV_FILE } from '../lib/paths.js';

// ── QUEEN ZARA MD · AI COMMANDS ─────────────────────────────────────────────
// AI CHAT
//   .ai <question>          -> AI chat (default model)
//   .gpt <question>         -> AI chat (GPT model)
//   .gemini <question>      -> AI chat (Gemini model)
//   .mistral <question>     -> AI chat (Mistral model)
// LYRICS
//   .lyrics <song name>     -> song lyrics (title / artist / album)
// AI IMAGE
//   .aiimage <prompt>       -> AI-generated image from a text prompt
// IMAGE FX (reply to an image, or send an image URL)
//   .grayscale              -> black & white effect
//   .pixelate [size]        -> pixelate effect (size 2-100, default 8)
//   .circle [size]          -> circular crop (size 64-2048, default 512)
//   .upscale [scale]        -> enlarge image (scale 2-4, default 2)
//   .meme <top> | <bottom>  -> meme text top/bottom
//   .ascii [width]          -> ASCII art text (width 20-160, default 60)
//   .colors [count]         -> dominant colors (count 2-12, default 6)
//   .removebg               -> remove background
//
// Powered by KnightBot API (https://knightbotapi.stream/docs) — free key
// "knight" (override with KNIGHTBOT_API_KEY in .env). Image FX routes need a
// PUBLIC image URL, so a replied image is uploaded (Catbox first, then
// TelegraPh) before calling the API.

const BASE_URL = 'https://knightbotapi.stream';
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const API_TIMEOUT_MS = 120_000;
const FX_TIMEOUT_MS = 180_000;

export const aiCommandDefinitions = [
  { name: 'ai', usage: '.ai <question>', description: 'Ask the AI anything. Example: .ai What is the capital of Somalia?', category: 'AI COMMANDS' },
  { name: 'gpt', usage: '.gpt <question>', description: 'Ask GPT anything. Example: .gpt Write a short poem about the sea', category: 'AI COMMANDS' },
  { name: 'gemini', usage: '.gemini <question>', description: 'Ask Gemini anything. Example: .gemini Explain photosynthesis simply', category: 'AI COMMANDS' },
  { name: 'mistral', usage: '.mistral <question>', description: 'Ask Mistral anything. Example: .mistral Give me a study tip', category: 'AI COMMANDS' },
  { name: 'lyrics', usage: '.lyrics <song name>', description: 'Get song lyrics by name. Example: .lyrics Never Gonna Give You Up', category: 'AI COMMANDS' },
  { name: 'aiimage', usage: '.aiimage <prompt>', description: 'Create an AI image from a text prompt. Example: .aiimage a red cat sitting on grass', category: 'AI COMMANDS' },
  { name: 'grayscale', usage: '.grayscale (reply to an image)', description: 'Convert a replied image to black & white. Example: reply to a photo, then .grayscale', category: 'AI COMMANDS' },
  { name: 'pixelate', usage: '.pixelate [size 2-100] (reply to an image)', description: 'Pixelate a replied image. Optional size (default 8). Example: .pixelate 16', category: 'AI COMMANDS' },
  { name: 'circle', usage: '.circle [size 64-2048] (reply to an image)', description: 'Crop a replied image into a circle. Optional size (default 512).', category: 'AI COMMANDS' },
  { name: 'upscale', usage: '.upscale [scale 2-4] (reply to an image)', description: 'Enlarge a replied image (2x, 3x or 4x). Example: .upscale 3', category: 'AI COMMANDS' },
  { name: 'meme', usage: '.meme <top text> | <bottom text> (reply to an image)', description: 'Add meme top/bottom text to a replied image. Example: .meme Hello | World', category: 'AI COMMANDS' },
  { name: 'ascii', usage: '.ascii [width 20-160] (reply to an image)', description: 'Convert a replied image to ASCII art text. Optional width (default 60).', category: 'AI COMMANDS' },
  { name: 'colors', usage: '.colors [count 2-12] (reply to an image)', description: 'Extract the dominant colors of a replied image. Optional count (default 6).', category: 'AI COMMANDS' },
  { name: 'removebg', usage: '.removebg (reply to an image)', description: 'Remove the background from a replied image.', category: 'AI COMMANDS' },
];

const AI_COMMANDS = new Set(aiCommandDefinitions.map(c => c.name));
export function isAiCommand(command) { return AI_COMMANDS.has(command); }

// ── config / helpers ─────────────────────────────────────────────────────────

function getApiKey() {
  if (process.env.KNIGHTBOT_API_KEY) return process.env.KNIGHTBOT_API_KEY.trim();
  try {
    const envPath = ENV_FILE;
    if (existsSync(envPath)) {
      const match = readFileSync(envPath, 'utf8').match(/^\s*KNIGHTBOT_API_KEY\s*=\s*(.+)\s*$/m);
      if (match?.[1]) return match[1].trim().replace(/^["']|["']$/g, '');
    }
  } catch {}
  return 'knight'; // free demo key from the docs
}

export async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

export async function knightJson(path, params = {}, timeoutMs = API_TIMEOUT_MS) {
  const qs = new URLSearchParams({ apikey: getApiKey(), ...params });
  const res = await fetch(`${BASE_URL}${path}?${qs}`, {
    headers: { 'X-API-Key': getApiKey(), Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || data?.success === false) {
    const apiError = data?.result?.error || data?.message || data?.error || `HTTP ${res.status}`;
    const err = new Error(String(apiError));
    err.status = res.status;
    throw err;
  }
  return data?.result ?? data;
}

// Binary image routes return the image itself (PNG/JPEG bytes), or a JSON
// error body. Buffer them and check the content type.
async function knightImage(path, params = {}, timeoutMs = FX_TIMEOUT_MS) {
  const qs = new URLSearchParams({ apikey: getApiKey(), ...params });
  const res = await fetch(`${BASE_URL}${path}?${qs}`, {
    headers: { 'X-API-Key': getApiKey() },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const contentType = res.headers.get('content-type') || '';
  if (!res.ok || !contentType.includes('image')) {
    let apiError = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      apiError = data?.result?.error || data?.message || apiError;
    } catch {}
    const err = new Error(String(apiError));
    err.status = res.status;
    throw err;
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!buffer.length) throw new Error('The API returned an empty image.');
  return { buffer, contentType };
}

export function apiErrorReply(command, error) {
  const msg = error?.message || 'Unknown error';
  if (error?.status === 429 || /rate|limit/i.test(msg)) {
    return `⏳ *Rate limit reached* — the free API key is busy right now. Please wait a minute and try again.`;
  }
  if (/provide|missing|invalid/i.test(msg)) {
    return `❌ .${command} — ${msg}. Please check your input and try again.`;
  }
  return `❌ Something went wrong (.${command}).\n\nReason: ${msg}\n\n💡 Please try again in a few seconds.`;
}

// Beautified caption box (same style as DOWNLOADER captions).
export function buildCaption({ emoji, platform, title, rows = [] }) {
  const lines = [
    `╭▣ ${emoji} 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣`,
    `│ *${platform}*`,
    '│',
  ];
  if (title) lines.push(`│ 🎶 *${String(title).slice(0, 300)}*`);
  for (const row of rows) {
    if (row?.value) lines.push(`│ ${row.icon || '•'} ${row.label} : ${row.value}`);
  }
  lines.push('│', '╰────────────────◇', '', '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑');
  return lines.join('\n');
}

export function chunkText(text, size = 3500) {
  const chunks = [];
  let rest = String(text || '');
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(' ', size);
    if (cut < 1) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, '');
  }
  if (rest.trim()) chunks.push(rest);
  return chunks.length ? chunks : [''];
}

// ── image input: replied image -> public URL (Catbox, then TelegraPh) ───────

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

function imageNodeOf(message) {
  if (!message) return null;
  try {
    const content = extractMessageContent(message);
    if (content?.imageMessage) return content.imageMessage;
  } catch {}
  if (message.imageMessage) return message.imageMessage;
  const wrapped = message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.viewOnceMessageV2Extension?.message
    || message.ephemeralMessage?.message;
  if (wrapped) return imageNodeOf(wrapped);
  return null;
}

async function downloadImageBuffer(node) {
  const stream = await downloadContentFromMessage(node, 'image');
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_INPUT_BYTES) throw new Error('That image is too large (max 64 MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function uploadPublic(buffer, filename) {
  const errors = [];
  try { return await uploadToCatbox(buffer, filename); } catch (e) { errors.push(e.message); }
  try { return await uploadToTelegraph(buffer, filename); } catch (e) { errors.push(e.message); }
  throw new Error(`Could not upload the image (${errors.join('; ')}). Please try again.`);
}

// Resolve the input image for FX commands: an explicit image URL in the
// args wins, otherwise the replied-to image is downloaded + uploaded.
async function resolveImageUrl({ sock, msg, args }) {
  const text = (args || []).join(' ').trim();
  const urlMatch = text.match(/https?:\/\/[^\s<>"']+/i);
  if (urlMatch) return urlMatch[0].replace(/[)\].,;]+$/, '');
  const quoted = quotedMessage(msg);
  const node = imageNodeOf(quoted);
  if (!node) return null;
  let buffer;
  if (sock && typeof sock.downloadMediaMessage === 'function') {
    buffer = await sock.downloadMediaMessage({ key: msg.key, message: quoted }, 'buffer', {}, { logger: console }).catch(() => null);
  }
  if (!buffer?.length) buffer = await downloadImageBuffer(node);
  if (!buffer?.length) throw new Error('The replied image could not be downloaded.');
  return uploadPublic(buffer, 'image.jpg');
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(String(value || ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ── AI CHAT ──────────────────────────────────────────────────────────────────

const CHAT_MODELS = { ai: null, gpt: 'gpt', gemini: 'gemini', mistral: 'mistral' };
const CHAT_LABELS = { ai: 'AI Assistant', gpt: 'GPT', gemini: 'Gemini', mistral: 'Mistral' };

async function aiChatCommand({ sock, msg, command, args, reply }) {
  const question = (args || []).join(' ').trim();
  if (!question) {
    await reply(`🤖 *${CHAT_LABELS[command]}*\n\nAsk me anything.\n\nExample:\n.${command} What is the capital of Somalia?`);
    return;
  }
  await react(sock, msg, '🤖');
  try {
    const answer = await askKnightAi(question, CHAT_MODELS[command]);
    for (const part of chunkText(answer)) {
      await reply(part);
    }
  } catch (error) {
    console.error(`[ai:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}

// Shared plain-text AI answer (no caption/format) — also used by the group
// .chatbot and the owner .aianswer auto-reply.
export async function askKnightAi(question, model = null) {
  const params = { q: String(question).slice(0, 800) };
  if (model) params.model = model;
  const result = await knightJson('/api/ai/chat', params);
  const answer = typeof result === 'string' ? result : (result?.answer || result?.text || result?.reply || '');
  if (!answer) throw new Error('The AI returned an empty answer.');
  return String(answer).trim();
}

// Short per-user conversation memory so .chatbot / .aianswer feel like a
// real chat. Key = chatJid:userJid; keeps the last 6 turns per user.
const aiHistories = new Map();

export function buildAiChatPrompt(chatJid, userJid, newText) {
  const key = `${chatJid}:${userJid}`;
  const history = aiHistories.get(key) || [];
  const parts = [];
  if (history.length) {
    parts.push(`Conversation so far:\n${history.map(t => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`).join('\n')}`);
  }
  parts.push(`User: ${newText}`);
  parts.push(`Reply as ${getBotName()}, a friendly WhatsApp assistant, to the user's latest message. Answer in the user's language, keep it natural, helpful and concise. Reply with plain text only.`);
  return { prompt: parts.join('\n\n').slice(0, 800), key };
}

export function pushAiHistory(key, userText, answer) {
  const history = aiHistories.get(key) || [];
  history.push({ role: 'user', content: String(userText).slice(0, 300) });
  history.push({ role: 'assistant', content: String(answer).slice(0, 500) });
  aiHistories.set(key, history.slice(-12));
  if (aiHistories.size > 500) {
    for (const [k] of [...aiHistories.entries()].slice(0, 100)) aiHistories.delete(k);
  }
}

// ── LYRICS ───────────────────────────────────────────────────────────────────

async function lyricsCommand({ sock, msg, args, reply }) {
  const query = (args || []).join(' ').trim();
  if (!query) {
    await reply('🎵 *Lyrics*\n\nGive me a song name.\n\nExample:\n.lyrics Never Gonna Give You Up');
    return;
  }
  await react(sock, msg, '🎵');
  try {
    const result = await knightJson('/api/lyrics', { query });
    const lyricsText = result?.lyrics || '';
    if (!lyricsText) throw new Error('No lyrics found for that song.');
    const header = buildCaption({
      emoji: '🎵',
      platform: 'LYRICS',
      title: result.title || query,
      rows: [
        ...(result.artist ? [{ icon: '🎤', label: 'Artist', value: result.artist }] : []),
        ...(result.album ? [{ icon: '💿', label: 'Album', value: result.album }] : []),
      ],
    });
    const parts = chunkText(lyricsText, 3200);
    for (let i = 0; i < parts.length; i++) {
      await reply(i === 0 ? `${header}\n\n${parts[i]}` : parts[i]);
    }
  } catch (error) {
    console.error('[ai:lyrics]', error.message);
    await reply(apiErrorReply('lyrics', error));
  }
}

// ── AI IMAGE ─────────────────────────────────────────────────────────────────

async function aiImageCommand({ sock, msg, args, reply }) {
  const prompt = (args || []).join(' ').trim();
  if (!prompt) {
    await reply('🎨 *AI Image*\n\nDescribe the image you want.\n\nExample:\n.aiimage a red cat sitting on grass at sunset');
    return;
  }
  await react(sock, msg, '🎨');
  await reply('⏳ Creating your AI image, please wait...').catch(() => {});
  try {
    const { buffer, contentType } = await knightImage('/api/ai/image', { q: prompt });
    const caption = buildCaption({
      emoji: '🎨',
      platform: 'AI IMAGE',
      rows: [{ icon: '✨', label: 'Prompt', value: prompt.slice(0, 300) }],
    });
    await sock.sendMessage(msg.key.remoteJid, {
      image: buffer,
      mimetype: contentType.includes('png') ? 'image/png' : 'image/jpeg',
      caption,
    }, { quoted: msg }).catch(async () => {
      await sock.sendMessage(msg.key.remoteJid, { image: buffer, caption });
    });
  } catch (error) {
    console.error('[ai:aiimage]', error.message);
    await reply(apiErrorReply('aiimage', error));
  }
}

// ── IMAGE FX ─────────────────────────────────────────────────────────────────

const FX_USAGE = {
  grayscale: '.grayscale (reply to an image, or .grayscale <image URL>)',
  pixelate: '.pixelate [size 2-100] (reply to an image) — e.g. .pixelate 16',
  circle: '.circle [size 64-2048] (reply to an image) — e.g. .circle 256',
  upscale: '.upscale [scale 2-4] (reply to an image) — e.g. .upscale 3',
  meme: '.meme <top text> | <bottom text> (reply to an image) — e.g. .meme Hello | World',
  ascii: '.ascii [width 20-160] (reply to an image) — e.g. .ascii 80',
  colors: '.colors [count 2-12] (reply to an image) — e.g. .colors 8',
  removebg: '.removebg (reply to an image)',
};

async function imageFxCommand({ sock, msg, command, args, reply }) {
  const jid = msg.key.remoteJid;
  await react(sock, msg, '🖼️');
  let imageUrl;
  try {
    imageUrl = await resolveImageUrl({ sock, msg, args });
  } catch (error) {
    await reply(`❌ ${error.message}`);
    return;
  }
  if (!imageUrl) {
    await reply(`🖼️ *Image FX — ${command}*\n\nReply to an image first, then type .${command}\n(or send an image URL: .${command} <url>)\n\nUsage: ${FX_USAGE[command]}`);
    return;
  }
  await reply('⏳ Applying the effect, please wait...').catch(() => {});
  try {
    if (command === 'ascii') {
      const width = clampInt((args || []).find(a => /^\d+$/.test(a)), 60, 20, 160);
      const result = await knightJson('/api/img/ascii', { url: imageUrl, width: String(width) });
      const art = result?.ascii || '';
      if (!art) throw new Error('No ASCII art received from the API.');
      const header = buildCaption({
        emoji: '🖼️', platform: 'IMAGE FX · ASCII',
        rows: [{ icon: '📐', label: 'Width', value: `${result.width || width} × ${result.height || '?'}` }],
      });
      for (const part of chunkText('```\n' + art + '\n```', 3200)) {
        await reply(part === '```\n' + art + '\n```' || !part.includes('```') ? `${header}\n\n${part}` : part);
      }
      return;
    }
    if (command === 'colors') {
      const count = clampInt((args || []).find(a => /^\d+$/.test(a)), 6, 2, 12);
      const result = await knightJson('/api/img/colors', { url: imageUrl, count: String(count) });
      const colors = Array.isArray(result?.colors) ? result.colors : [];
      if (!colors.length) throw new Error('No colors found in that image.');
      const lines = colors.map((c, i) => `${i + 1}. ${c.hex}  ·  rgb(${c.rgb?.join(', ')})  ·  ${c.percent}%`);
      await reply(`${buildCaption({
        emoji: '🎨', platform: 'IMAGE FX · COLORS',
        rows: [{ icon: '🖼️', label: 'Colors', value: `${colors.length} dominant` }],
      })}\n\n${lines.join('\n')}`);
      return;
    }

    const params = { url: imageUrl };
    const rows = [];
    if (command === 'pixelate') {
      const size = clampInt((args || []).find(a => /^\d+$/.test(a)), 8, 2, 100);
      params.size = String(size);
      rows.push({ icon: '🔲', label: 'Pixel size', value: String(size) });
    } else if (command === 'circle') {
      const size = clampInt((args || []).find(a => /^\d+$/.test(a)), 512, 64, 2048);
      params.size = String(size);
      rows.push({ icon: '⭕', label: 'Size', value: `${size}px` });
    } else if (command === 'upscale') {
      const scale = clampInt((args || []).find(a => /^\d+$/.test(a)), 2, 2, 4);
      params.scale = String(scale);
      rows.push({ icon: '🔍', label: 'Scale', value: `${scale}x` });
    } else if (command === 'meme') {
      const raw = (args || []).join(' ');
      const [top = '', bottom = ''] = raw.split('|').map(s => s.trim());
      if (!top && !bottom) {
        await reply(`🖼️ *Image FX — meme*\n\nUsage: .meme <top text> | <bottom text> (reply to an image)\nExample: .meme Hello | World`);
        return;
      }
      if (top) params.top = top;
      if (bottom) params.bottom = bottom;
      if (top) rows.push({ icon: '⬆️', label: 'Top', value: top.slice(0, 120) });
      if (bottom) rows.push({ icon: '⬇️', label: 'Bottom', value: bottom.slice(0, 120) });
    }

    const { buffer, contentType } = await knightImage(`/api/img/${command}`, params);
    const caption = buildCaption({
      emoji: '🖼️',
      platform: `IMAGE FX · ${command.toUpperCase()}`,
      rows,
    });
    await sock.sendMessage(jid, {
      image: buffer,
      mimetype: contentType.includes('jpeg') || contentType.includes('jpg') ? 'image/jpeg' : 'image/png',
      caption,
    }, { quoted: msg }).catch(async () => {
      await sock.sendMessage(jid, { image: buffer, caption });
    });
  } catch (error) {
    console.error(`[ai:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}

// ── dispatcher ───────────────────────────────────────────────────────────────

export async function executeAiCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'ai':
    case 'gpt':
    case 'gemini':
    case 'mistral':
      return aiChatCommand({ sock, msg, command, args, reply });
    case 'lyrics':
      return lyricsCommand({ sock, msg, args, reply });
    case 'aiimage':
      return aiImageCommand({ sock, msg, args, reply });
    case 'grayscale':
    case 'pixelate':
    case 'circle':
    case 'upscale':
    case 'meme':
    case 'ascii':
    case 'colors':
    case 'removebg':
      return imageFxCommand({ sock, msg, command, args, reply });
    default:
      await reply(`❌ Unknown AI command: .${command}`);
  }
}
