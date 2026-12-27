import { spawn, exec } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { getFfmpegPath, getFfmpegPathSync } from '../lib/ffmpeg.js';
import { getBotName } from '../lib/bot-settings.js';
import { TMP_DIR } from '../lib/paths.js';

// ── QUEEN ZARA MD · MEDIA TOOLS ─────────────────────────────────────────────
// .blur       reply to an image  -> blurred copy of the image
// .simage     reply to a sticker -> the sticker converted back to a normal image
// .sticker    reply to image/video -> WhatsApp sticker with QUEEN ZARA MD
//             pack metadata; videos WITH sound become SOUND stickers
//             (sticker + original audio, Baileys audioStickerMessage)
// .crop       reply to an image  -> center square crop (or custom w/h in %)
// .tgsticker  .tgsticker <telegram pack link> -> download the pack as stickers
//             (uses TELEGRAM_BOT_TOKEN from the environment)
// .take       reply to a sticker -> resend it with WebP EXIF pack metadata:
//             sticker-pack-name / publisher = QUEEN ZARA MD (the correct way
//             to stamp a single sticker; Baileys' stickerPack option sends a
//             whole pack message and needs a cover — that is why .take failed)
// .emojimix   .emojimix 😂+😁 -> mix two emojis into one sticker
// Requires: ffmpeg (system binary) for .sticker video, sharp for images,
// node-webpmux for sticker EXIF pack metadata.

const MAX_INPUT_BYTES = 64 * 1024 * 1024; // 64 MB guard
const FFMPEG_TIMEOUT_MS = 120_000;
// Sticker pack name/publisher follow .setbotname dynamically (see buildStickerExif).

export const mediaCommandDefinitions = [
  { name: 'blur', usage: '.blur [level 1-100] (reply to an image)', description: 'Blur a replied image. Optional strength 1-100 (default 30).', category: 'MEDIA TOOLS' },
  { name: 'simage', usage: '.simage (reply to a sticker)', description: 'Convert a replied sticker back into a normal image.', category: 'MEDIA TOOLS' },
  { name: 'sticker', usage: '.sticker (reply to image/video)', description: 'Convert a replied image or video into a WhatsApp sticker (pack: your bot name — change with .setbotname). Videos with sound keep their sound.', category: 'MEDIA TOOLS' },
  { name: 'crop', usage: '.crop (reply to an image)', description: 'Center-crop a replied image to square. Optional: .crop <width%> <height%>.', category: 'MEDIA TOOLS' },
  { name: 'tgsticker', usage: '.tgsticker <telegram sticker pack link>', description: 'Download a Telegram sticker pack and send its stickers here (pack: your bot name — change with .setbotname).', category: 'MEDIA TOOLS' },
  { name: 'take', usage: '.take (reply to a sticker)', description: 'Resend a replied sticker with pack name and publisher set to your bot name (.setbotname).', category: 'MEDIA TOOLS' },
  { name: 'emojimix', usage: '.emojimix 😂+😁', description: 'Mix two emojis into one sticker. Example: .emojimix 😂+😁', category: 'MEDIA TOOLS' },
];

const MEDIA_COMMANDS = new Set(mediaCommandDefinitions.map(c => c.name));
export function isMediaCommand(command) { return MEDIA_COMMANDS.has(command); }

// ── helpers ─────────────────────────────────────────────────────────────────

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
  // Sound sticker: audioStickerMessage wraps { stickerMessage: { ..., audioMessage } }
  if (message.audioStickerMessage?.message) return mediaOf(message.audioStickerMessage.message);
  const wrapped = message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.viewOnceMessageV2Extension?.message
    || message.ephemeralMessage?.message;
  if (wrapped) return mediaOf(wrapped);
  return null;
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

async function runFfmpeg(args) {
  const ffmpegBin = await getFfmpegPath();
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Processing timed out.'));
    }, FFMPEG_TIMEOUT_MS);
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', err => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') reject(new Error('ffmpeg is not installed on this server.'));
      else reject(err);
    });
    proc.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${code}). ${stderr.slice(-300)}`));
    });
  });
}

function cleanup(paths) {
  for (const p of paths) {
    try { if (p && existsSync(p)) unlinkSync(p); } catch {}
  }
}

// Same check Baileys/WA Web use: RIFF/WEBP + VP8X with animation bit 0x02.
function isAnimatedWebpBuffer(buffer) {
  return !!buffer && buffer.length >= 21
    && buffer.toString('latin1', 0, 4) === 'RIFF'
    && buffer.toString('latin1', 8, 12) === 'WEBP'
    && buffer.toString('latin1', 12, 16) === 'VP8X'
    && (buffer[20] & 0x02) !== 0;
}

async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

async function loadSharp() {
  const mod = await import('sharp');
  return mod.default || mod;
}

function stamp() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ensureTmp() {
  mkdirSync(TMP_DIR, { recursive: true });
}

async function quotedMedia(msg) {
  const quoted = quotedMessage(msg);
  return quoted ? mediaOf(quoted) : null;
}

// ── WebP EXIF pack metadata (sticker-pack-name / publisher) ─────────────────
// WhatsApp reads a single sticker's pack name/publisher/author from the
// WebP EXIF chunk (JSON). This is the standard method (same as the owner's
// tgsticker code): build the EXIF blob, attach it with node-webpmux.
// Baileys' { stickerPack } option is NOT used here: it sends a whole
// stickerPackMessage (needs a cover + 1-60 stickers), which is wrong for
// stamping one sticker — it failed live with "a sticker pack needs a cover".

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

// Normalize any sticker buffer to a stamped 512x512 WebP. Animated WebPs
// keep every frame (sharp animated resize); stills get a cover resize.
async function normalizeStickerWebp(buffer, { emojis } = {}) {
  const sharp = await loadSharp();
  const meta = await sharp(buffer).metadata().catch(() => ({}));
  const animated = meta.pages > 1;
  let out;
  if (animated) {
    out = await sharp(buffer, { animated: true })
      .resize(512, 512, { fit: 'cover', position: 'centre' })
      .webp({ quality: 85 })
      .toBuffer();
  } else {
    out = await sharp(buffer)
      .resize(512, 512, { fit: 'cover', position: 'centre' })
      .webp({ quality: 90 })
      .toBuffer();
  }
  try {
    return await stampStickerExif(out, { emojis });
  } catch (e) {
    console.warn('[sticker-exif] stamp failed, sending unstamped:', e.message);
    return out;
  }
}

// ── .blur ───────────────────────────────────────────────────────────────────

async function blurImage({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const media = await quotedMedia(msg);
  if (!media || media.type !== 'image') {
    await reply('🌫️ *Blur*\n\nReply to an *image*, then type .blur\nOptional strength: .blur 50 (1-100, default 30)');
    return;
  }
  await react(sock, msg, '🌫️');
  try {
    const raw = Number(args[0]);
    const sigma = Number.isFinite(raw) && raw >= 1 && raw <= 100 ? raw / 3 : 10;
    const buffer = await downloadMediaBuffer(media.node, 'image');
    if (!buffer.length) { await reply('❌ Could not download that image. Try again.'); return; }
    const sharp = await loadSharp();
    const out = await sharp(buffer).blur(sigma).jpeg({ quality: 88 }).toBuffer();
    await sock.sendMessage(jid, { image: out, mimetype: 'image/jpeg', caption: `🌫️ Blurred image (strength ${Math.round(sigma * 3)})` }, { quoted: msg });
  } catch (error) {
    console.error('[blur]', error.message);
    await reply(/too large/.test(error.message)
      ? '❌ That image is too large (max 64 MB).'
      : '❌ Could not blur that image. Make sure you replied to an image.');
  }
}

// ── .simage ─────────────────────────────────────────────────────────────────

async function stickerToImage({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const media = await quotedMedia(msg);
  if (!media || media.type !== 'sticker') {
    await reply('🖼️ *Sticker to Image*\n\nReply to a *sticker*, then type .simage');
    return;
  }
  await react(sock, msg, '🖼️');
  try {
    const buffer = await downloadMediaBuffer(media.node, 'sticker');
    if (!buffer.length) { await reply('❌ Could not download that sticker. Try again.'); return; }
    const sharp = await loadSharp();
    const meta = await sharp(buffer).metadata().catch(() => ({}));
    const animated = meta.format === 'webp' && meta.pages > 1;
    if (animated) {
      await sock.sendMessage(jid, { video: buffer, mimetype: 'video/mp4', caption: '🖼️ Animated sticker as video' }, { quoted: msg });
      return;
    }
    const out = await sharp(buffer).png().toBuffer();
    await sock.sendMessage(jid, { image: out, mimetype: 'image/png', caption: '🖼️ Sticker converted to image' }, { quoted: msg });
  } catch (error) {
    console.error('[simage]', error.message);
    await reply('❌ Could not convert that sticker to an image. Make sure you replied to a sticker.');
  }
}

// ── .sticker ────────────────────────────────────────────────────────────────

async function imageToSticker({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const media = await quotedMedia(msg);
  if (!media || !['image', 'video'].includes(media.type)) {
    await reply(`🏷️ *Sticker*\n\nReply to an *image* or a *video*, then type .sticker\n• Pack name: ${getBotName()}\n• Videos with sound become sound stickers (sound kept)`);
    return;
  }
  await react(sock, msg, '🏷️');
  let inputPath = null;
  let outputPath = null;
  let soundPath = null;
  try {
    ensureTmp();
    inputPath = join(TMP_DIR, `stk-in-${stamp()}.${media.type === 'video' ? 'mp4' : 'jpg'}`);
    outputPath = join(TMP_DIR, `stk-out-${stamp()}.webp`);
    soundPath = join(TMP_DIR, `stk-snd-${stamp()}.ogg`);
    const buffer = await downloadMediaBuffer(media.node, media.type);
    if (!buffer.length) { await reply('❌ Could not download that media. Try again.'); return; }
    writeFileSync(inputPath, buffer);
    if (media.type === 'image') {
      const sharp = await loadSharp();
      let out = await sharp(inputPath)
        .resize(512, 512, { fit: 'cover', position: 'centre' })
        .webp({ quality: 85 })
        .toBuffer();
      out = await stampStickerExif(out);
      await sock.sendMessage(jid, { sticker: out }, { quoted: msg });
    } else {
      // Video -> animated WebP sticker (512x512, <=10s, 15fps).
      await runFfmpeg([
        '-y', '-i', inputPath,
        '-t', '10',
        '-vf', 'scale=512:512:force_original_aspect_ratio=increase,crop=512:512,fps=15,format=rgba',
        '-c:v', 'libwebp', '-lossless', '0', '-quality', '80',
        '-an', '-loop', '0',
        outputPath,
      ]);
      if (!existsSync(outputPath)) throw new Error('Output file was not created.');
      let out = readFileSync(outputPath);
      if (!out.length) throw new Error('Output file is empty.');
      out = await stampStickerExif(out);
      // Sound sticker: if the video HAS an audio track, extract it as Ogg
      // Opus (<=30s, <=1MB — Baileys limits) and send sticker + sound.
      // Baileys wraps this as audioStickerMessage; WhatsApp plays the
      // sound when the sticker is tapped/viewed.
      let sentWithSound = false;
      try {
        await runFfmpeg(['-y', '-i', inputPath, '-t', '30', '-vn', '-c:a', 'libopus', '-b:a', '64k', soundPath]);
        if (existsSync(soundPath)) {
          const sound = readFileSync(soundPath);
          const isOggOpus = sound.length > 0 && sound.length <= 1000000
            && sound.toString('latin1', 0, 4) === 'OggS'
            && sound.subarray(0, 512).includes('OpusHead');
          if (isOggOpus) {
            await sock.sendMessage(jid, { sticker: out, sound }, { quoted: msg });
            sentWithSound = true;
          }
        }
      } catch (e) {
        console.warn('[sticker] sound extraction skipped:', e.message);
      }
      if (!sentWithSound) {
        await sock.sendMessage(jid, { sticker: out }, { quoted: msg });
      } else {
        await reply(`🔊 *Sound sticker* sent — video sound kept (pack: ${getBotName()}).`);
        return;
      }
    }
    await reply(`✅ *Sticker* done — pack name: ${getBotName()}.`);
  } catch (error) {
    console.error('[sticker]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ Video stickers need ffmpeg on the server. On Wispbyte use a Node.js egg/image that includes ffmpeg, then restart.'
      : /too large/.test(error.message) ? '❌ That media is too large (max 64 MB).'
      : '❌ Could not convert that media to a sticker. Make sure you replied to an image or a video.');
  } finally {
    cleanup([inputPath, outputPath, soundPath]);
  }
}

// ── .crop ───────────────────────────────────────────────────────────────────

async function cropImage({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const media = await quotedMedia(msg);
  if (!media || media.type !== 'image') {
    await reply('✂️ *Crop*\n\nReply to an *image*, then type .crop\n• .crop — center square crop\n• .crop 50 50 — crop to 50% width / 50% height (centered)');
    return;
  }
  await react(sock, msg, '✂️');
  try {
    const buffer = await downloadMediaBuffer(media.node, 'image');
    if (!buffer.length) { await reply('❌ Could not download that image. Try again.'); return; }
    const sharp = await loadSharp();
    const meta = await sharp(buffer).metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (!w || !h) throw new Error('Could not read image size.');
    const pctW = Number(args[0]);
    const pctH = Number(args[1]);
    let cropW = w;
    let cropH = h;
    let label = 'center square';
    if (Number.isFinite(pctW) && pctW > 0 && pctW <= 100 && Number.isFinite(pctH) && pctH > 0 && pctH <= 100) {
      cropW = Math.max(1, Math.round((w * pctW) / 100));
      cropH = Math.max(1, Math.round((h * pctH) / 100));
      label = `${pctW}% x ${pctH}%`;
    } else {
      cropW = Math.min(w, h);
      cropH = Math.min(w, h);
    }
    const left = Math.round((w - cropW) / 2);
    const top = Math.round((h - cropH) / 2);
    const out = await sharp(buffer)
      .extract({ left, top, width: cropW, height: cropH })
      .jpeg({ quality: 90 })
      .toBuffer();
    await sock.sendMessage(jid, { image: out, mimetype: 'image/jpeg', caption: `✂️ Cropped image (${label}, ${cropW}x${cropH})` }, { quoted: msg });
  } catch (error) {
    console.error('[crop]', error.message);
    await reply(/too large/.test(error.message)
      ? '❌ That image is too large (max 64 MB).'
      : '❌ Could not crop that image. Make sure you replied to an image.');
  }
}

// ── .take ───────────────────────────────────────────────────────────────────

async function takeSticker({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const media = await quotedMedia(msg);
  if (!media || media.type !== 'sticker') {
    await reply(`👑 *Take Sticker*\n\nReply to a *sticker*, then type .take\nIt will be resent with pack name and publisher: ${getBotName()}`);
    return;
  }
  await react(sock, msg, '👑');
  try {
    const buffer = await downloadMediaBuffer(media.node, 'sticker');
    if (!buffer.length) { await reply('❌ Could not download that sticker. Try again.'); return; }
    // Correct method: stamp the WebP EXIF chunk with pack name/publisher
    // QUEEN ZARA MD (the standard single-sticker method). The old code used
    // Baileys' { stickerPack } option, which sends a whole pack message and
    // failed live: "a sticker pack needs a cover".
    const stamped = await normalizeStickerWebp(buffer);
    await sock.sendMessage(jid, { sticker: stamped }, { quoted: msg });
    await reply(`✅ *Take* done — sticker resent with pack name/publisher: ${getBotName()}.`);
  } catch (error) {
    console.error('[take]', error.message);
    await reply('❌ Could not resend that sticker. Make sure you replied to a sticker.');
  }
}

// ── .emojimix ───────────────────────────────────────────────────────────────

function emojiCodepoints(emoji) {
  // '❤️' -> 'u2764_ufe0f' (VS16 kept, like Gboard's own URLs)
  return [...emoji].map(ch => 'u' + ch.codePointAt(0).toString(16)).join('_');
}

function emojiKey(emoji) {
  // Twemoji file key: drop variation selector U+FE0F ('❤️' -> '2764')
  return [...emoji]
    .map(ch => ch.codePointAt(0))
    .filter(cp => cp !== 0xfe0f)
    .map(cp => cp.toString(16))
    .join('-');
}

function splitTwoEmojis(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  const parts = raw.includes('+') ? raw.split('+').map(s => s.trim()).filter(Boolean) : null;
  if (parts && parts.length === 2) return parts;
  // No '+': take the first two grapheme clusters (Intl.Segmenter, Node 20+)
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const clusters = [...seg.segment(raw)].map(s => s.segment).filter(s => s.trim());
    if (clusters.length >= 2) return [clusters[0], clusters[1]];
    return null;
  }
  const chars = [...raw].filter(s => s.trim());
  return chars.length >= 2 ? [chars[0], chars[1]] : null;
}

async function fetchBuffer(url, timeoutMs = 15000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function emojiMix({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const pair = splitTwoEmojis(args.join(' '));
  if (!pair) {
    await reply('🎨 *Emoji Mix*\n\nMix two emojis into one sticker:\n.emojimix 😂+😁\n\n(You can also write them without + : .emojimix 😂 😁)');
    return;
  }
  const [a, b] = pair;
  await react(sock, msg, '🎨');
  const stampName = stamp();
  let outPath = null;
  try {
    // 1) Google Emoji Kitchen (Gboard) — the real mix, when it exists.
    //    URL shape (verified live):
    //    gstatic.com/android/keyboard/emojikitchen/20201001/u<cp1>/u<cp1>_u<cp2>.png
    //    Try both orders; many pairs only exist in one direction.
    const kitchenUrls = [
      `https://www.gstatic.com/android/keyboard/emojikitchen/20201001/${emojiCodepoints(a)}/${emojiCodepoints(a)}_${emojiCodepoints(b)}.png`,
      `https://www.gstatic.com/android/keyboard/emojikitchen/20201001/${emojiCodepoints(b)}/${emojiCodepoints(b)}_${emojiCodepoints(a)}.png`,
    ];
    let kitchen = null;
    for (const url of kitchenUrls) {
      try {
        const buf = await fetchBuffer(url);
        if (buf.length > 1000) { kitchen = buf; break; }
      } catch {}
    }
    if (kitchen) {
      const sharp = await loadSharp();
      let out = await sharp(kitchen).resize(512, 512).webp({ quality: 90 }).toBuffer();
      out = await stampStickerExif(out, { emojis: [a, b] }).catch(() => out);
      await sock.sendMessage(jid, { sticker: out }, { quoted: msg });
      await reply(`✅ *Emoji Mix* done — ${a} + ${b} (Google Emoji Kitchen).`);
      return;
    }
    // 2) Fallback: composite the two Twemoji faces side by side with sharp.
    //    (e.g. 😂+😁 has no Google Kitchen combination, so we build it here.)
    const tw = async e => fetchBuffer(`https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${emojiKey(e)}.png`);
    const [bufA, bufB] = await Promise.all([tw(a), tw(b)]);
    const sharp = await loadSharp();
    const size = 512;
    const half = size / 2;
    const left = await sharp(bufA).resize(half, half).png().toBuffer();
    const right = await sharp(bufB).resize(half, half).png().toBuffer();
    const out = await sharp({ create: { width: size, height: half, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: left, left: 0, top: 0 },
        { input: right, left: half, top: 0 },
      ])
      .webp({ quality: 90 })
      .toBuffer();
    ensureTmp();
    outPath = join(TMP_DIR, `emojimix-${stampName}.webp`);
    let stamped = out;
    try { stamped = await stampStickerExif(out, { emojis: [a, b] }); } catch {}
    writeFileSync(outPath, stamped);
    await sock.sendMessage(jid, { sticker: stamped }, { quoted: msg });
    await reply(`✅ *Emoji Mix* done — ${a} + ${b}.`);
  } catch (error) {
    console.error('[emojimix]', error.message);
    await reply('❌ Could not mix those emojis. Try two simple emojis, e.g. .emojimix 😂+🔥');
  } finally {
    cleanup([outPath]);
  }
}

// ── .tgsticker ──────────────────────────────────────────────────────────────
// Based on the owner's own stickerTelegram code (Bot API + ffmpeg + WebP
// EXIF pack metadata), adapted to this bot's ESM/media.js patterns:
//   getStickerSet(name) -> sticker file_ids
//   getFile(file_id)    -> file_path -> https://api.telegram.org/file/bot<token>/<path>
//   static WebP  -> sharp 512x512 + EXIF stamp (QUEEN ZARA MD)
//   video WebM   -> ffmpeg animated WebP + EXIF stamp
//   animated TGS -> ffmpeg cannot render Lottie; skipped with a note
// Token: TELEGRAM_BOT_TOKEN from the environment (never hardcoded).

function parsePackName(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  const cleaned = raw.split(/\s+/)[0];
  const match = cleaned.match(/(?:addstickers|addemoji)\/([A-Za-z0-9_]+)/i)
    || cleaned.match(/tg:\/\/addstickers\?set=([A-Za-z0-9_]+)/i)
    || cleaned.match(/^([A-Za-z0-9_]{5,})$/);
  return match ? match[1] : '';
}

async function telegramApi(token, method) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, { signal: AbortSignal.timeout(20000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const desc = data.description || `HTTP ${res.status}`;
    if (/STICKERSET_INVALID/i.test(desc)) throw new Error('That sticker pack was not found. Check the link and try again.');
    throw new Error(`Telegram API: ${desc}`);
  }
  return data.result;
}

// ── Telegram animated/video sticker conversion ──────────────────────────────
// Telegram packs come in 3 kinds (sticker.is_video / is_animated / static):
//   video    WebM (VP9)  -> ffmpeg animated WebP (fps FIRST, yuva420p, loop 0)
//   animated TGS/Lottie  -> rendered frame-by-frame with lottie-web +
//             @napi-rs/canvas, then ffmpeg animated WebP. Loaded dynamically
//             so the bot still starts on hosts where the canvas binary is
//             unavailable — animated stickers then just count as failed.
//   static   WebP        -> sharp normalize (existing path)
// Every output is verified as truly animated (VP8X animation flag) before
// sending, and stamped with QUEEN ZARA MD EXIF without losing animation.

let lottieCanvasCache = null;

async function loadLottieCanvas() {
  if (lottieCanvasCache) return lottieCanvasCache;
  const { createCanvas } = await import('@napi-rs/canvas');
  // lottie-web references bare `window`/`document` at load + render time.
  // Point window at globalThis (self-reference) and install a minimal
  // document backed by @napi-rs/canvas BEFORE importing lottie-web.
  // IMPORTANT: lottie canvas renderer calls container.getContext('2d'),
  // so the "container" passed to loadAnimation must be a real canvas
  // element (from @napi-rs/canvas), not a plain object.
  try { if (!globalThis.window) globalThis.window = globalThis; } catch {}
  if (!globalThis.document) {
    globalThis.document = {
      createElement: (tag) => tag === 'canvas'
        ? createCanvas(512, 512)
        : { style: {}, appendChild() {}, setAttribute() {}, addEventListener() {}, removeChild() {}, getContext: () => null },
      createElementNS: () => ({ style: {}, appendChild() {}, setAttribute() {}, addEventListener() {}, getContext: () => null }),
      getElementsByTagName: () => [],
      querySelector: () => null,
    };
  }
  try { Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true }); } catch {}
  if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
  if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  const lottieMod = await import('lottie-web/build/player/lottie_light_canvas.js').catch(() => import('lottie-web'));
  const lottie = lottieMod.default || lottieMod;
  lottieCanvasCache = { createCanvas, lottie };
  return lottieCanvasCache;
}

async function convertVideoToAnimatedWebp(inputPath, outputPath, fps = 15) {
  // Owner's proven filter (from stickerTelegram code): scale decrease +
  // fps=15 + transparent pad to 512x512, libwebp yuva420p, loop forever.
  // Pad (not crop) keeps the whole frame; yuva420p keeps alpha; -loop 0
  // makes WhatsApp loop it as a moving sticker.
  await runFfmpeg([
    '-y', '-i', inputPath,
    '-t', '10',
    '-vf', `scale=512:512:force_original_aspect_ratio=decrease,fps=${fps},pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000`,
    '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-vsync', '0',
    '-pix_fmt', 'yuva420p', '-quality', '75', '-compression_level', '6',
    '-an',
    outputPath,
  ]);
}

async function convertTgsToAnimatedWebp(tgsBuffer, outputPath) {
  const { createCanvas, lottie } = await loadLottieCanvas();
  let json;
  try { json = JSON.parse(gunzipSync(tgsBuffer).toString('utf8')); }
  catch { json = JSON.parse(tgsBuffer.toString('utf8')); }
  const srcFps = Number(json.fr) > 0 ? Number(json.fr) : 30;
  const total = Math.max(1, Math.round(Number(json.op || 0) - Number(json.ip || 0)) || 60);
  let step = Math.max(1, Math.round(srcFps / 15));
  while (Math.ceil(total / step) > 45) step++;
  const outFps = Math.max(1, Math.round(srcFps / step));
  ensureTmp();
  const dir = join(TMP_DIR, `tg-frames-${stamp()}`);
  mkdirSync(dir, { recursive: true });
  let renderer = null;
  try {
    // Container MUST be a real canvas: lottie does container.getContext('2d').
    const canvasEl = createCanvas(512, 512);
    renderer = lottie.loadAnimation({
      animationData: json,
      renderer: 'canvas',
      loop: false,
      autoplay: false,
      container: canvasEl,
      rendererSettings: { clearCanvas: true, progressiveLoad: false },
    });
    const totalFrames = renderer.totalFrames || total;
    let idx = 0;
    for (let f = 0; f < totalFrames; f += step) {
      renderer.goToAndStop(f, true);
      if (typeof canvasEl.encodeSync !== 'function') throw new Error('Lottie canvas renderer unavailable.');
      writeFileSync(join(dir, `frame-${String(idx).padStart(3, '0')}.png`), canvasEl.encodeSync('png'));
      idx++;
    }
    if (idx < 2) throw new Error('Animated sticker rendered fewer than 2 frames.');
    await runFfmpeg([
      '-y', '-framerate', String(outFps),
      '-i', join(dir, 'frame-%03d.png'),
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000',
      '-c:v', 'libwebp', '-preset', 'default', '-loop', '0', '-vsync', '0',
      '-pix_fmt', 'yuva420p', '-quality', '75', '-compression_level', '6', '-an',
      outputPath,
    ]);
  } finally {
    try { renderer?.destroy?.(); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

// ── .tgsticker — owner's stickerTelegram code (100% ffmpeg), ESM adapted ──
// Source: owner's pasted stickerTelegramCommand. Kept verbatim in behaviour:
//   getStickerSet -> getFile -> download -> ffmpeg (exec) -> webpmux EXIF
//   -> send sticker -> delay(1000) -> cleanup. Animated branch uses the
//   owner's exact ffmpeg filter; static branch uses the owner's exact
//   filter too. ONE addition (does not change owner's flow): TGS/Lottie
//   animated stickers are first rendered to PNG frames with lottie-web +
//   @napi-rs/canvas, because ffmpeg alone cannot decode .tgs — without
//   this they arrive as stills. The rendered frames then go through the
//   owner's animated ffmpeg command.
// Token: TELEGRAM_BOT_TOKEN from the environment (never hardcoded).
const tgDelay = (time) => new Promise(res => setTimeout(res, time));

function execFfmpeg(command) {
  // Owner's exec style, with binary resolved (system or ffmpeg-static).
  const ffmpegBin = getFfmpegPathSync();
  const fullCommand = command.replace(/^ffmpeg\s/, `"${ffmpegBin}" `);
  return new Promise((resolve, reject) => {
    exec(fullCommand, (error) => {
      if (error) {
        console.error('FFmpeg error:', error.message);
        reject(error);
      } else resolve();
    });
  });
}

async function convertTgsFramesToWebp(tgsBuffer, tempOutput) {
  const { createCanvas, lottie } = await loadLottieCanvas();
  let json;
  try { json = JSON.parse(gunzipSync(tgsBuffer).toString('utf8')); }
  catch { json = JSON.parse(tgsBuffer.toString('utf8')); }
  const srcFps = Number(json.fr) > 0 ? Number(json.fr) : 30;
  const total = Math.max(1, Math.round(Number(json.op || 0) - Number(json.ip || 0)) || 60);
  let step = Math.max(1, Math.round(srcFps / 15));
  while (Math.ceil(total / step) > 45) step++;
  const outFps = Math.max(1, Math.round(srcFps / step));
  ensureTmp();
  const dir = join(TMP_DIR, `tg-frames-${stamp()}`);
  mkdirSync(dir, { recursive: true });
  let renderer = null;
  try {
    const canvasEl = createCanvas(512, 512);
    renderer = lottie.loadAnimation({
      animationData: json,
      renderer: 'canvas',
      loop: false,
      autoplay: false,
      container: canvasEl,
      rendererSettings: { clearCanvas: true, progressiveLoad: false },
    });
    const totalFrames = renderer.totalFrames || total;
    let idx = 0;
    for (let f = 0; f < totalFrames; f += step) {
      renderer.goToAndStop(f, true);
      if (typeof canvasEl.encodeSync !== 'function') throw new Error('Lottie canvas renderer unavailable.');
      writeFileSync(join(dir, `frame-${String(idx).padStart(3, '0')}.png`), canvasEl.encodeSync('png'));
      idx++;
    }
    if (idx < 2) throw new Error('Animated sticker rendered fewer than 2 frames.');
    // Owner's animated ffmpeg filter, applied to the rendered frames.
    await execFfmpeg(`ffmpeg -y -framerate ${outFps} -i "${join(dir, 'frame-%03d.png')}" -vf "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000" -c:v libwebp -preset default -loop 0 -vsync 0 -pix_fmt yuva420p -quality 75 -compression_level 6 "${tempOutput}"`);
  } finally {
    try { renderer?.destroy?.(); } catch {}
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

async function tgSticker({ sock, msg, args, reply }) {
  const chatId = msg.key.remoteJid;
  try {
    const packName = parsePackName(args.join(' '));
    if (!packName) {
      await reply('⚠️ Please enter the Telegram sticker URL!\n\nExample: .tgsticker https://t.me/addstickers/Porcientoreal\n\nYou can also paste just the pack name.');
      return;
    }
    await react(sock, msg, '🎨');
    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    if (!botToken) throw new Error('Set TELEGRAM_BOT_TOKEN in the environment to use .tgsticker.');
    const stickerSet = await telegramApi(botToken, `getStickerSet?name=${encodeURIComponent(packName)}`);
    const stickers = Array.isArray(stickerSet.stickers) ? stickerSet.stickers : [];
    if (!stickers.length) {
      await reply('❌ That pack has no stickers (or was not found). Check the link and try again.');
      return;
    }
    await reply(`📦 Found ${stickers.length} stickers\n⏳ Starting download...`);
    ensureTmp();
    let successCount = 0;
    let animatedCount = 0;
    // Owner's code loops the FULL pack — kept 100% (no 30 cap).
    for (let i = 0; i < stickers.length; i++) {
      const sticker = stickers[i];
      let tempInput = null;
      let tempOutput = null;
      try {
        const fileData = await telegramApi(botToken, `getFile?file_id=${encodeURIComponent(sticker.file_id)}`);
        if (!fileData?.file_path) continue;
        const fileUrl = `https://api.telegram.org/file/bot${botToken}/${fileData.file_path}`;
        const imageBuffer = await fetchBuffer(fileUrl, 30000);
        if (!imageBuffer.length) continue;
        tempInput = join(TMP_DIR, `temp_${Date.now()}_${i}`);
        tempOutput = join(TMP_DIR, `sticker_${Date.now()}_${i}.webp`);
        writeFileSync(tempInput, imageBuffer);
        const isAnimated = sticker.is_animated || sticker.is_video;
        if (sticker.is_animated && !sticker.is_video) {
          // TGS/Lottie: ffmpeg cannot decode .tgs, so render frames first,
          // then run owner's animated ffmpeg command on them.
          await convertTgsFramesToWebp(imageBuffer, tempOutput);
        } else {
          // Owner's exact ffmpeg commands (animated + static branches).
          const ffmpegCommand = isAnimated
            ? `ffmpeg -y -i "${tempInput}" -vf "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000" -c:v libwebp -preset default -loop 0 -vsync 0 -pix_fmt yuva420p -quality 75 -compression_level 6 "${tempOutput}"`
            : `ffmpeg -y -i "${tempInput}" -vf "scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=#00000000" -c:v libwebp -preset default -loop 0 -vsync 0 -pix_fmt yuva420p -quality 75 -compression_level 6 "${tempOutput}"`;
          await execFfmpeg(ffmpegCommand);
        }
        const webpBuffer = readFileSync(tempOutput);
        const img = new (await import('node-webpmux')).default.Image();
        await img.load(webpBuffer);
        const metadata = {
          'sticker-pack-id': randomBytes(32).toString('hex'),
          'sticker-pack-name': getBotName(),
          'sticker-pack-publisher': getBotName(),
          'sticker-pack-publisher-emails': [],
          'emojis': sticker.emoji ? [sticker.emoji] : ['👑'],
        };
        const exifAttr = Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
        const jsonBuffer = Buffer.from(JSON.stringify(metadata), 'utf8');
        const exif = Buffer.concat([exifAttr, jsonBuffer]);
        exif.writeUIntLE(jsonBuffer.length, 14, 4);
        img.exif = exif;
        const finalBuffer = await img.save(null);
        const animated = isAnimatedWebpBuffer(finalBuffer);
        await sock.sendMessage(chatId, { sticker: finalBuffer, isAnimated: animated });
        successCount++;
        if (animated) animatedCount++;
        await tgDelay(1000);
      } catch (err) {
        console.error(`Error processing sticker ${i}:`, err.message);
      } finally {
        try { if (tempInput && existsSync(tempInput)) unlinkSync(tempInput); } catch {}
        try { if (tempOutput && existsSync(tempOutput)) unlinkSync(tempOutput); } catch {}
      }
    }
    let done = `✅ Successfully downloaded ${successCount}/${stickers.length} stickers!`;
    if (animatedCount) done += `\n🎬 ${animatedCount} animated sticker(s) kept moving.`;
    await reply(done);
  } catch (error) {
    console.error('Error in stickertelegram command:', error.message);
    await reply(/not found|STICKERSET_INVALID/i.test(error.message)
      ? '❌ That Telegram sticker pack was not found. Check the link (t.me/addstickers/<PackName>) and try again.'
      : /Unauthorized|401/i.test(error.message)
        ? '❌ The Telegram bot token is invalid/revoked. Set a fresh TELEGRAM_BOT_TOKEN in .env (from @BotFather) and restart the bot.'
        : '❌ Failed to process Telegram stickers!\nMake sure:\n1. The URL is correct\n2. The sticker pack exists\n3. The sticker pack is public');
  }
}

// ── dispatcher ──────────────────────────────────────────────────────────────

export async function executeMediaCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'blur': return blurImage({ sock, msg, args, reply });
    case 'simage': return stickerToImage({ sock, msg, reply });
    case 'sticker': return imageToSticker({ sock, msg, reply });
    case 'crop': return cropImage({ sock, msg, args, reply });
    case 'tgsticker':
    case 'tg': return tgSticker({ sock, msg, args, reply });
    case 'takesticker': return takeSticker({ sock, msg, reply });
    case 'take': return takeSticker({ sock, msg, reply });
    case 'emojimix': return emojiMix({ sock, msg, args, reply });
    default: return;
  }
}
