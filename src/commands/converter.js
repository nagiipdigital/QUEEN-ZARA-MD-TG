import { spawn } from 'node:child_process';
import { getFfmpegPath } from '../lib/ffmpeg.js';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadContentFromMessage, proto } from '@whiskeysockets/baileys';
import { TMP_DIR } from '../lib/paths.js';

// ── QUEEN ZARA MD · CONVERTER ───────────────────────────────────────────────
// .toaudio     reply to a video  -> extract its audio as a voice note (opus)
// .tovideonote reply to a video  -> convert it to a WhatsApp video note (round)
// .toviewonce  reply to media   -> resend it as a View Once message
// .editcaption reply to own media with caption -> edit its caption in place
// Requires: ffmpeg (system binary) for toaudio/tovideonote.

const MAX_INPUT_BYTES = 64 * 1024 * 1024; // 64 MB guard (videos)
const FFMPEG_TIMEOUT_MS = 120_000;

export const converterCommandDefinitions = [
  { name: 'toaudio', usage: '.toaudio (reply to a video)', description: 'Extract the audio from a replied video and send it as a voice note.', category: 'CONVERTER' },
  { name: 'tovideonote', usage: '.tovideonote (reply to a video)', description: 'Convert a replied video into a WhatsApp video note (round video message).', category: 'CONVERTER' },
  { name: 'toviewonce', usage: '.toviewonce (reply to photo/video/audio)', description: 'Resend a replied photo, video or audio as a View Once message.', category: 'CONVERTER' },
  { name: 'editcaption', usage: '.editcaption <new caption> (reply to your media)', description: 'Edit the caption of media you already sent (within WhatsApp 15-min edit window).', category: 'CONVERTER' },
];

const CONVERTER_COMMANDS = new Set(converterCommandDefinitions.map(c => c.name));

export function isConverterCommand(command) {
  return CONVERTER_COMMANDS.has(command);
}

// ── helpers ─────────────────────────────────────────────────────────────────

function messageContext(msg) {
  return msg.message?.extendedTextMessage?.contextInfo
    || msg.message?.imageMessage?.contextInfo
    || msg.message?.videoMessage?.contextInfo
    || msg.message?.documentMessage?.contextInfo
    || msg.message?.audioMessage?.contextInfo
    || {};
}

function quotedMessage(msg) {
  return messageContext(msg).quotedMessage || null;
}

function quotedKey(msg) {
  const ctx = messageContext(msg);
  if (!ctx.stanzaId) return null;
  return {
    remoteJid: msg.key.remoteJid,
    id: ctx.stanzaId,
    participant: ctx.participant || ctx.participantAlt,
    fromMe: Boolean(ctx.participant
      ? String(ctx.participant).split('@')[0].split(':')[0] === String(msg.key.participant || '').split('@')[0].split(':')[0]
      : false),
  };
}

function mediaOf(message) {
  if (!message) return null;
  if (message.imageMessage) return { type: 'image', node: message.imageMessage };
  if (message.videoMessage) return { type: 'video', node: message.videoMessage };
  if (message.audioMessage) return { type: 'audio', node: message.audioMessage };
  if (message.documentMessage) return { type: 'document', node: message.documentMessage };
  // View-once wrapped media: unwrap one level.
  const wrapped = message.viewOnceMessage?.message
    || message.viewOnceMessageV2?.message
    || message.viewOnceMessageV2Extension?.message;
  if (wrapped) return mediaOf(wrapped);
  return null;
}

function captionOf(node) {
  return node?.caption || '';
}

async function downloadMediaBuffer(node, type) {
  const streamType = type === 'image' ? 'image' : type === 'video' ? 'video' : type === 'audio' ? 'audio' : 'document';
  const stream = await downloadContentFromMessage(node, streamType);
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

async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

// ── .toaudio ────────────────────────────────────────────────────────────────

async function toAudio({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const quoted = quotedMessage(msg);
  const media = quoted ? mediaOf(quoted) : null;
  if (!media || media.type !== 'video') {
    await reply('🎬 *To Audio*\n\nReply to a *video* message, then type .toaudio\n\nExample: reply to a video with .toaudio');
    return;
  }
  await react(sock, msg, '🎵');
  let inputPath = null;
  let outputPath = null;
  try {
    mkdirSync(TMP_DIR, { recursive: true });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    inputPath = join(TMP_DIR, `toa-in-${stamp}.mp4`);
    outputPath = join(TMP_DIR, `toa-out-${stamp}.ogg`);
    const buffer = await downloadMediaBuffer(media.node, 'video');
    if (!buffer.length) { await reply('❌ Could not download that video. Try again.'); return; }
    writeFileSync(inputPath, buffer);
    await runFfmpeg(['-y', '-i', inputPath, '-vn', '-c:a', 'libopus', '-b:a', '64k', outputPath]);
    if (!existsSync(outputPath)) throw new Error('Output file was not created.');
    const out = readFileSync(outputPath);
    await sock.sendMessage(jid, { audio: out, mimetype: 'audio/ogg; codecs=opus', ptt: true, fileName: 'toaudio.ogg' }, { quoted: msg });
    await reply('✅ *To Audio* done — video converted to voice note.');
  } catch (error) {
    console.error('[toaudio]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ This needs ffmpeg on the server. On Wispbyte use a Node.js egg/image that includes ffmpeg, then restart.'
      : /too large/.test(error.message) ? '❌ That video is too large (max 64 MB).'
      : '❌ Could not convert that video to audio. Make sure you replied to a video.');
  } finally {
    cleanup([inputPath, outputPath]);
  }
}

// ── .tovideonote ────────────────────────────────────────────────────────────
// Converts a replied video into a NATIVE WhatsApp video note (PTV message) —
// the round, tap-to-play video message recorded from the WhatsApp camera.
//
// How WhatsApp native video notes actually work:
//  • The file itself is a normal SQUARE MP4 (H.264 + AAC, 720x720). There is
//    NO circle baked into the pixels and NO alpha mask.
//  • Baileys sends it with { ptv: true }, which produces a `ptvMessage`
//    (proto type PTV) instead of a regular `videoMessage`, and uploads it
//    to the 'ptv' endpoint.
//  • The WhatsApp app then renders that square video inside its round
//    video-note bubble with the play button — exactly like a video note
//    recorded in-app. Baking a circle into the frame would be wrong: it
//    would show a fake circle inside the already-round native bubble.
//
// ffmpeg therefore only: center-crops to square, scales to 720x720 (the
// size WhatsApp records video notes at), trims to 60s (WhatsApp's native
// video-note length), and re-encodes H.264 + AAC. No geq/circle mask.

async function toVideoNote({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const quoted = quotedMessage(msg);
  const media = quoted ? mediaOf(quoted) : null;
  if (!media || media.type !== 'video') {
    await reply('🎬 *To Video Note*\n\nReply to a *video* message, then type .tovideonote\n\nExample: reply to a video with .tovideonote');
    return;
  }
  await react(sock, msg, '🎬');
  let inputPath = null;
  let outputPath = null;
  try {
    mkdirSync(TMP_DIR, { recursive: true });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    inputPath = join(TMP_DIR, `vnote-in-${stamp}.mp4`);
    outputPath = join(TMP_DIR, `vnote-out-${stamp}.mp4`);
    const buffer = await downloadMediaBuffer(media.node, 'video');
    if (!buffer.length) { await reply('❌ Could not download that video. Try again.'); return; }
    writeFileSync(inputPath, buffer);
    // Native PTV prep ONLY: square center-crop -> 720x720, max 60 seconds
    // (WhatsApp records video notes up to 60s), H.264 High@4.1 + AAC.
    // Deliberately NO circle mask / geq / alpha: WhatsApp draws the round
    // bubble itself from the ptvMessage flag.
    const vf = 'crop=min(iw\\,ih):min(iw\\,ih),scale=720:720:flags=lanczos,setsar=1';
    await runFfmpeg([
      '-y', '-i', inputPath,
      '-t', '60',
      '-vf', vf,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.1',
      '-preset', 'veryfast', '-crf', '23',
      '-c:a', 'aac', '-b:a', '128k', '-ar', '44100',
      '-movflags', '+faststart',
      outputPath,
    ]);
    if (!existsSync(outputPath)) throw new Error('Output file was not created.');
    const out = readFileSync(outputPath);
    // ptv: true  ->  Baileys builds a native ptvMessage (NOT videoMessage)
    // and uploads to the ptv endpoint. The WhatsApp app renders it as the
    // round video-note bubble with play button, like an in-app recording.
    // (ptt: true is for VOICE notes / audio only — wrong for video.)
    await sock.sendMessage(jid, {
      video: out,
      ptv: true,
      mimetype: 'video/mp4',
      fileName: 'tovideonote.mp4',
    }, { quoted: msg });
    await reply('✅ *To Video Note* done — sent as a native WhatsApp video note.');
  } catch (error) {
    console.error('[tovideonote]', error.message);
    await reply(/ffmpeg is not installed/.test(error.message)
      ? '❌ This needs ffmpeg on the server. On Wispbyte use a Node.js egg/image that includes ffmpeg, then restart.'
      : /too large/.test(error.message) ? '❌ That video is too large (max 64 MB).'
      : '❌ Could not convert that video to a video note. Make sure you replied to a video.');
  } finally {
    cleanup([inputPath, outputPath]);
  }
}

// ── .toviewonce ─────────────────────────────────────────────────────────────

async function toViewOnce({ sock, msg, reply }) {
  const jid = msg.key.remoteJid;
  const quoted = quotedMessage(msg);
  const media = quoted ? mediaOf(quoted) : null;
  if (!media || !['image', 'video', 'audio'].includes(media.type)) {
    await reply('👁️ *To View Once*\n\nReply to a *photo, video or audio/voice note*, then type .toviewonce\n\nThe media will be resent so it can only be viewed/heard once.');
    return;
  }
  await react(sock, msg, '👁️');
  try {
    const buffer = await downloadMediaBuffer(media.node, media.type);
    if (!buffer.length) { await reply('❌ Could not download that media. Try again.'); return; }
    const caption = captionOf(media.node);
    let content;
    if (media.type === 'image') {
      content = { image: buffer, caption: caption || undefined, viewOnce: true };
    } else if (media.type === 'video') {
      content = { video: buffer, caption: caption || undefined, viewOnce: true, mimetype: media.node.mimetype || 'video/mp4' };
    } else {
      content = { audio: buffer, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus', ptt: Boolean(media.node.ptt), viewOnce: true };
    }
    await sock.sendMessage(jid, content, { quoted: msg });
    await reply('✅ *To View Once* done — media resent as View Once.');
  } catch (error) {
    console.error('[toviewonce]', error.message);
    await reply(/too large/.test(error.message)
      ? '❌ That media is too large (max 64 MB).'
      : '❌ Could not resend that media as View Once. Make sure you replied to a photo, video or audio.');
  }
}

// ── .editcaption ────────────────────────────────────────────────────────────

async function editCaption({ sock, msg, args, reply }) {
  const jid = msg.key.remoteJid;
  const newCaption = args.join(' ').trim();
  const quoted = quotedMessage(msg);
  const media = quoted ? mediaOf(quoted) : null;
  const key = quotedKey(msg);

  if (!newCaption) {
    await reply('✏️ *Edit Caption*\n\nReply to *your own* photo/video/document that already has a caption, then type:\n.editcaption <new caption>\n\nExample: reply with .editcaption My new caption');
    return;
  }
  if (!quoted || !media || !key?.id) {
    await reply('✏️ Reply to a photo, video or document message first, then type .editcaption <new caption>');
    return;
  }
  if (!['image', 'video', 'document'].includes(media.type)) {
    await reply('✏️ Caption editing only works on photos, videos and documents (not audio/stickers).');
    return;
  }
  // WhatsApp only allows editing your OWN messages, within ~15 minutes.
  const botIds = [sock.user?.id, sock.user?.lid]
    .filter(Boolean)
    .map(v => String(v).split('@')[0].split(':')[0]);
  const participantNum = String(key.participant || '').split('@')[0].split(':')[0];
  const isOwn = key.fromMe || botIds.includes(participantNum) || !key.participant;
  if (!isOwn && key.participant) {
    await reply('❌ You can only edit captions of messages sent by this bot number itself.');
    return;
  }
  await react(sock, msg, '✏️');
  try {
    const node = media.node;
    // Build the edited copy: same media, new caption. Baileys wraps it as a
    // MESSAGE_EDIT protocol message via the `edit` option.
    let edited;
    if (media.type === 'image') {
      edited = { image: { url: node.url }, caption: newCaption, mimetype: node.mimetype || 'image/jpeg', edit: key };
    } else if (media.type === 'video') {
      edited = { video: { url: node.url }, caption: newCaption, mimetype: node.mimetype || 'video/mp4', edit: key };
    } else {
      edited = { document: { url: node.url }, caption: newCaption, mimetype: node.mimetype || 'application/octet-stream', fileName: node.fileName || 'document', edit: key };
    }
    await sock.sendMessage(jid, edited);
    await reply('✅ *Caption updated* — the media caption was edited in place.');
  } catch (error) {
    console.error('[editcaption]', error.message);
    await reply('❌ Caption edit failed. WhatsApp only allows editing your own media within about 15 minutes of sending it — make sure you replied to a recent message from this bot.');
  }
}

// ── dispatcher ──────────────────────────────────────────────────────────────

export async function executeConverterCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'toaudio': return toAudio({ sock, msg, reply });
    case 'tovideonote': return toVideoNote({ sock, msg, reply });
    case 'toviewonce': return toViewOnce({ sock, msg, reply });
    case 'editcaption': return editCaption({ sock, msg, args, reply });
    default: return;
  }
}

// Keep proto import referenced for tree-shaken builds (edit payloads use it
// indirectly via Baileys `edit` option). Exported for tests/debugging.
export { proto as _converterProto };
