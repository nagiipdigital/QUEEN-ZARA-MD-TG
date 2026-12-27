import { spawn } from 'node:child_process';
import { getFfmpegPath } from '../lib/ffmpeg.js';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { TMP_DIR } from '../lib/paths.js';

// ── QUEEN ZARA MD · AUDIO COMMANDS ──────────────────────────────────────────
// bass · blow · errape · robot · fast · slow · reverse
// Usage: reply to a voice note / audio / video, then type e.g.  .bass
// Requires: ffmpeg (system binary). On Wispbyte/Pterodactyl the Node egg
// ships ffmpeg; if it is missing the bot replies with a clear message.

const MAX_INPUT_BYTES = 25 * 1024 * 1024; // 25 MB guard
const FFMPEG_TIMEOUT_MS = 60_000;

// Classic WhatsApp-bot audio effect chains (ffmpeg filters).
// {label} is shown in the reply caption.
export const AUDIO_EFFECTS = {
  bass: {
    label: 'Bass Boosted 🔊',
    // Deep bass boost: low-shelf style equalizers stacked.
    filter: 'equalizer=f=94:width_type=o:width=2:g=24,equalizer=f=88:width_type=o:width=2:g=24,equalizer=f=110:width_type=o:width=2:g=24,equalizer=f=65:width_type=o:width=2:g=24',
  },
  blow: {
    label: 'Blow 💨',
    // Muffled / "blown" sound: heavy lowpass + slight slowdown.
    filter: 'lowpass=f=400,atempo=0.9',
  },
  errape: {
    label: 'Earrape 🔊',
    // Maximum loudness: strong bass + heavy compression + gain.
    filter: 'equalizer=f=94:width_type=o:width=2:g=24,equalizer=f=88:width_type=o:width=2:g=24,acompressor=threshold=-12dB:ratio=12:attack=5:release=50,volume=12dB',
  },
  robot: {
    label: 'Robot 🤖',
    // Robotic voice: phaser + vibrato + pitch shift.
    filter: 'aphaser=in_gain=0.4:out_gain=0.74:delay=3.0:decay=0.4:speed=0.5:type=t,vibrato=f=6.5:d=0.6,asetrate=44100*1.0,aresample=44100,atempo=1.0',
  },
  fast: {
    label: 'Fast ⏩',
    // 2x speed with pitch preserved (atempo chain, ffmpeg max is 2.0 per stage).
    filter: 'atempo=2.0',
  },
  slow: {
    label: 'Slow ⏪',
    // 0.5x speed with pitch preserved.
    filter: 'atempo=0.5',
  },
  reverse: {
    label: 'Reverse 🔄',
    filter: 'areverse',
  },
};

export const audioCommandDefinitions = Object.entries(AUDIO_EFFECTS).map(([name, fx]) => ({
  name,
  usage: `.${name} (reply to a voice note/audio)`,
  description: `Apply the “${fx.label}” effect to a replied voice note, audio or video.`,
  category: 'AUDIO COMMANDS',
}));

const AUDIO_COMMANDS = new Set(Object.keys(AUDIO_EFFECTS));

export function isAudioCommand(command) {
  return AUDIO_COMMANDS.has(command);
}

function messageContext(msg) {
  return msg.message?.extendedTextMessage?.contextInfo
    || msg.message?.imageMessage?.contextInfo
    || msg.message?.videoMessage?.contextInfo
    || msg.message?.documentMessage?.contextInfo
    || msg.message?.audioMessage?.contextInfo
    || {};
}

function quotedAudioMessage(msg) {
  const ctx = messageContext(msg);
  const quoted = ctx.quotedMessage || {};
  return quoted.audioMessage || quoted.voiceMessage || quoted.videoMessage || null;
}

function directAudioMessage(msg) {
  return msg.message?.audioMessage || msg.message?.videoMessage || null;
}

async function downloadToBuffer(msg) {
  const target = quotedAudioMessage(msg) || directAudioMessage(msg);
  if (!target) return null;
  const type = target.seconds !== undefined || target.ptt ? 'audio' : (target.audioMessage ? 'audio' : 'audio');
  const stream = await downloadContentFromMessage(target, type === 'audio' ? 'audio' : 'video').catch(async () => {
    // Fallback: try as video if it was a video message.
    return downloadContentFromMessage(target, 'video');
  });
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_INPUT_BYTES) throw new Error('Audio is too large (max 25 MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function runFfmpeg(inputPath, outputPath, filter) {
  const ffmpegBin = await getFfmpegPath();
  return new Promise((resolve, reject) => {
    const args = [
      '-y', '-i', inputPath,
      '-vn',
      '-filter:a', filter,
      '-c:a', 'libopus', '-b:a', '64k',
      outputPath,
    ];
    const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error('Audio processing timed out.'));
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

export async function executeAudioCommand({ sock, msg, command, reply }) {
  const fx = AUDIO_EFFECTS[command];
  if (!fx) return;
  const jid = msg.key.remoteJid;

  const hasQuoted = Boolean(quotedAudioMessage(msg));
  if (!hasQuoted && !directAudioMessage(msg)) {
    await reply(
      `🎙️ *${fx.label}*\n\n` +
      `Reply to a voice note, audio or video message, then type ${command === 'bass' ? '.bass' : '.' + command} again.\n\n` +
      `Example: reply to a 🎤 voice note with .${command}`,
    );
    return;
  }

  await sock.sendMessage(jid, { react: { text: '🎙️', key: msg.key } }).catch(() => {});

  let inputPath = null;
  let outputPath = null;
  try {
    mkdirSync(TMP_DIR, { recursive: true });
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    inputPath = join(TMP_DIR, `in-${stamp}.bin`);
    outputPath = join(TMP_DIR, `out-${stamp}.ogg`);

    const buffer = await downloadToBuffer(msg);
    if (!buffer || !buffer.length) {
      await reply('❌ Could not download that audio. Please reply to a voice note and try again.');
      return;
    }
    writeFileSync(inputPath, buffer);

    await runFfmpeg(inputPath, outputPath, fx.filter);

    if (!existsSync(outputPath)) throw new Error('Output file was not created.');
    const outBuffer = readFileSync(outputPath);

    await sock.sendMessage(jid, {
      audio: outBuffer,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
      fileName: `${command}.ogg`,
    }, { quoted: msg });
    await reply(`✅ *${fx.label}* — done! Send another voice note with .${command} to apply it again.`);
  } catch (error) {
    console.error(`[audio:${command}]`, error.message);
    if (/ffmpeg is not installed/.test(error.message)) {
      await reply('❌ Audio commands need ffmpeg on the server. On Wispbyte use a Node.js egg/image that includes ffmpeg, then restart.');
    } else if (/too large/.test(error.message)) {
      await reply('❌ That audio is too large (max 25 MB). Send a shorter voice note.');
    } else {
      await reply('❌ Audio processing failed. Make sure you replied to a voice note/audio and try again.');
    }
  } finally {
    for (const p of [inputPath, outputPath]) {
      try { if (p && existsSync(p)) unlinkSync(p); } catch {}
    }
  }
}
