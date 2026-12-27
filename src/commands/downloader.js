import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { ENV_FILE } from '../lib/paths.js';

// ── QUEEN ZARA MD · DOWNLOADER COMMANDS ─────────────────────────────────────
// .play      <song name | YouTube link>  -> MP3 audio
// .song      <song name | YouTube link>  -> MP3 audio (alias of .play)
// .video     <video name | YouTube link> -> MP4 video
// .ytmp4     <video name | YouTube link> -> MP4 video (alias of .video)
// .spotify   <Spotify track link>        -> MP3 audio
// .tiktok    <TikTok link>               -> no-watermark video
// .instagram <Instagram link>            -> reel/post video (all media items)
// .facebook  <Facebook link>             -> video
//
// Powered by KnightBot API (https://knightbotapi.stream/docs) — free key
// "knight" (override with KNIGHTBOT_API_KEY in .env). Hosted files expire
// after 5 minutes, so we download the bytes immediately and resend them.

const BASE_URL = 'https://knightbotapi.stream';
const MAX_BYTES = 100 * 1024 * 1024; // API free limit: 100MB
const API_TIMEOUT_MS = 90_000;
const FILE_TIMEOUT_MS = 180_000;

export const downloaderCommandDefinitions = [
  { name: 'play', usage: '.play <song name or YouTube link>', description: 'Download a song as MP3 from YouTube by name or link. Example: .play Never Gonna Give You Up', category: 'DOWNLOADER' },
  { name: 'song', usage: '.song <song name or YouTube link>', description: 'Download a song as MP3 from YouTube by name or link (alias of .play).', category: 'DOWNLOADER' },
  { name: 'video', usage: '.video <video name or YouTube link>', description: 'Download a YouTube video as MP4 by name or link. Example: .video lofi beats', category: 'DOWNLOADER' },
  { name: 'ytmp4', usage: '.ytmp4 <video name or YouTube link>', description: 'Download a YouTube video as MP4 by name or link (alias of .video).', category: 'DOWNLOADER' },
  { name: 'spotify', usage: '.spotify <Spotify track link>', description: 'Download a Spotify track as MP3. Example: .spotify https://open.spotify.com/track/...', category: 'DOWNLOADER' },
  { name: 'tiktok', usage: '.tiktok <TikTok link>', description: 'Download a TikTok video (no watermark) from its link.', category: 'DOWNLOADER' },
  { name: 'instagram', usage: '.instagram <Instagram link>', description: 'Download an Instagram reel/post/story from its link.', category: 'DOWNLOADER' },
  { name: 'facebook', usage: '.facebook <Facebook link>', description: 'Download a Facebook reel/video from its link.', category: 'DOWNLOADER' },
];

const DOWNLOADER_COMMANDS = new Set(downloaderCommandDefinitions.map(c => c.name));
export function isDownloaderCommand(command) { return DOWNLOADER_COMMANDS.has(command); }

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

async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

function extractUrl(text) {
  const match = String(text || '').match(/https?:\/\/[^\s<>"']+/i);
  return match ? match[0].replace(/[)\].,;]+$/, '') : null;
}

function isYouTubeUrl(url) {
  return /(?:youtube\.com|youtu\.be|music\.youtube\.com)/i.test(url || '');
}

async function knightGet(path, params = {}) {
  const qs = new URLSearchParams({ apikey: getApiKey(), ...params });
  const res = await fetch(`${BASE_URL}${path}?${qs}`, {
    headers: { 'X-API-Key': getApiKey(), Accept: 'application/json' },
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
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

async function downloadBuffer(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS), redirect: 'follow' });
  if (!res.ok) throw new Error(`File download failed (HTTP ${res.status}). The link may have expired — please try again.`);
  const total = Number(res.headers.get('content-length') || 0);
  if (total > MAX_BYTES) throw new Error('That file is too large (max 100MB).');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('That file is too large (max 100MB).');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function pickDownload(result) {
  if (!result || typeof result !== 'object') return null;
  return result.download || result.dl_url || result.dl || result.url || null;
}

function cleanTitle(title, fallback) {
  const t = String(title || '').trim();
  return t ? t.slice(0, 300) : fallback;
}

// ── YouTube info (title / channel / duration) ───────────────────────────────
// KnightBot returns title, thumbnail, duration and format, but NOT channel.
// We enrich it best-effort: oEmbed gives the channel name, and the watch
// page (with a browser UA + consent cookie) contains lengthSeconds and
// author. Every lookup is optional — failures just mean those lines are
// left out of the caption. (Views intentionally omitted per owner request.)

function youtubeVideoId(url) {
  if (!url) return null;
  const m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
}

function formatDurationSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  const s = Math.floor(n % 60);
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

async function fetchYouTubeInfo(videoIdOrUrl) {
  const id = youtubeVideoId(videoIdOrUrl) || videoIdOrUrl;
  if (!id || !/^[A-Za-z0-9_-]{6,}$/.test(String(id))) return {};
  const info = {};
  // Run both lookups in parallel: oEmbed (channel/title, fast) and the
  // watch page (exact duration, author — ~1.5MB HTML, slower).
  const [oembed, watch] = await Promise.allSettled([
    fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`, {
      signal: AbortSignal.timeout(15000),
      headers: { 'User-Agent': 'Mozilla/5.0' },
    }).then(async res => {
      if (!res.ok) throw new Error(`oembed HTTP ${res.status}`);
      return res.json();
    }),
    fetch(`https://www.youtube.com/watch?v=${id}`, {
      signal: AbortSignal.timeout(35000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
        Cookie: 'CONSENT=YES+cb.20240101-00-p0.en+FX+000',
      },
    }).then(async res => {
      if (!res.ok) throw new Error(`watch HTTP ${res.status}`);
      return res.text();
    }),
  ]);
  if (oembed.status === 'fulfilled') {
    if (oembed.value.author_name) info.channel = oembed.value.author_name;
    if (oembed.value.title && !info.title) info.title = oembed.value.title;
  }
  if (watch.status === 'fulfilled') {
    const html = watch.value;
    const len = html.match(/"lengthSeconds":"(\d+)"/)?.[1];
    if (len) info.duration = formatDurationSeconds(len);
    const author = html.match(/"author":"([^"]{1,80})"/)?.[1];
    if (author && !info.channel) info.channel = author.replace(/\\u0026/g, '&');
  }
  return info;
}

// Beautified caption box (owner request: qurxi caption-yada).
// Used for .play/.song thumbnail, .video/.ytmp4 video caption, and the
// other downloaders (.spotify/.tiktok/.instagram/.facebook).
function buildInfoCaption({ emoji, platform, title, duration, channel, url, format, rows = [] }) {
  const lines = [
    `╭▣ ${emoji} 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣`,
    `│ ${platform ? `*${platform}*` : ''}`.trimEnd(),
    '│',
    `│ 🎶 *${cleanTitle(title, 'Media')}*`,
  ];
  if (duration) lines.push(`│ ⏱️ Duration : ${duration}`);
  if (channel) lines.push(`│ 📺 Channel : ${channel}`);
  if (format) lines.push(`│ 🎧 Quality : ${format}`);
  for (const row of rows) {
    if (row?.value) lines.push(`│ ${row.icon || '•'} ${row.label} : ${row.value}`);
  }
  if (url) lines.push(`│ 🔗 ${url}`);
  lines.push('│', '╰────────────────◇', '', '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑');
  return lines.join('\n');
}

async function sendAudio({ sock, msg, reply, buffer, title, thumbnail, captionExtra = '', caption: presetCaption = null }) {
  const jid = msg.key.remoteJid;
  const caption = presetCaption || `🎵 *${cleanTitle(title, 'Song')}*${captionExtra}\n\n👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑`;
  try {
    await sock.sendMessage(jid, {
      audio: buffer,
      mimetype: 'audio/mpeg',
      fileName: `${cleanTitle(title, 'song').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'song'}.mp3`,
      ptt: false,
    }, { quoted: msg });
  } catch {
    // Some clients reject audio+quoted combos; retry without quote.
    await sock.sendMessage(jid, {
      audio: buffer, mimetype: 'audio/mpeg', ptt: false,
    });
  }
  if (thumbnail) {
    await sock.sendMessage(jid, { image: { url: thumbnail }, caption }).catch(() => {});
  } else {
    await reply(caption).catch(() => {});
  }
}

async function sendVideo({ sock, msg, buffer, title, caption: presetCaption = null }) {
  const jid = msg.key.remoteJid;
  const caption = presetCaption || buildInfoCaption({
    emoji: '🎬', platform: 'VIDEO DOWNLOADER', title: cleanTitle(title, 'Video'),
  });
  await sock.sendMessage(jid, {
    video: buffer,
    mimetype: 'video/mp4',
    fileName: `${cleanTitle(title, 'video').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'video'}.mp4`,
    caption,
  }, { quoted: msg }).catch(async () => {
    await sock.sendMessage(jid, { video: buffer, mimetype: 'video/mp4', caption });
  });
}

// Order for .play/.song (owner request):
//   1) thumbnail image WITH beautified info caption (title/duration/channel)
//   2) the MP3 file itself
// Order for .video/.ytmp4 (owner request, updated):
//   ONLY the video — info is beautified inside the video caption.
//   No separate thumbnail/info message.
async function sendYouTubeAudio({ sock, msg, reply, buffer, result }) {
  const jid = msg.key.remoteJid;
  const info = await fetchYouTubeInfo(result.url || result.id || '').catch(() => ({}));
  const caption = buildInfoCaption({
    emoji: '🎵',
    platform: 'SONG DOWNLOADER',
    title: result.title || info.title,
    duration: result.duration || info.duration,
    channel: info.channel,
    url: result.url,
    format: result.format,
  });
  if (result.thumbnail) {
    await sock.sendMessage(jid, { image: { url: result.thumbnail }, caption }, { quoted: msg }).catch(async () => {
      await sock.sendMessage(jid, { image: { url: result.thumbnail }, caption });
    });
  }
  try {
    await sock.sendMessage(jid, {
      audio: buffer,
      mimetype: 'audio/mpeg',
      fileName: `${cleanTitle(result.title, 'song').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'song'}.mp3`,
      ptt: false,
    }, { quoted: msg });
  } catch {
    await sock.sendMessage(jid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false });
  }
}

async function sendYouTubeVideo({ sock, msg, buffer, result }) {
  // Owner request: .ytmp4/.video must NOT send a separate thumbnail+info
  // message. Only ONE message — the video — with the info beautified
  // inside the video caption itself.
  const jid = msg.key.remoteJid;
  const info = await fetchYouTubeInfo(result.url || result.id || '').catch(() => ({}));
  const caption = buildInfoCaption({
    emoji: '🎬',
    platform: 'VIDEO DOWNLOADER',
    title: result.title || info.title,
    duration: result.duration || info.duration,
    channel: info.channel,
    url: result.url,
    format: result.format,
  });
  await sock.sendMessage(jid, {
    video: buffer,
    mimetype: 'video/mp4',
    fileName: `${cleanTitle(result.title, 'video').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'video'}.mp4`,
    caption,
  }, { quoted: msg }).catch(async () => {
    await sock.sendMessage(jid, { video: buffer, mimetype: 'video/mp4', caption });
  });
}

// Spotify: thumbnail + beautified info FIRST, then the MP3 (like .play).
async function sendSpotifyAudio({ sock, msg, buffer, result }) {
  const jid = msg.key.remoteJid;
  const title = result.artist ? `${result.artist} - ${result.title}` : result.title;
  const caption = buildInfoCaption({
    emoji: '🎧',
    platform: 'SPOTIFY DOWNLOADER',
    title,
    duration: result.duration,
    url: result.spotifyUrl || result.url,
    rows: result.artist ? [{ icon: '🎤', label: 'Artist', value: result.artist }] : [],
  });
  if (result.thumbnail) {
    await sock.sendMessage(jid, { image: { url: result.thumbnail }, caption }, { quoted: msg }).catch(async () => {
      await sock.sendMessage(jid, { image: { url: result.thumbnail }, caption });
    });
  }
  try {
    await sock.sendMessage(jid, {
      audio: buffer,
      mimetype: 'audio/mpeg',
      fileName: `${cleanTitle(title, 'song').replace(/[\\/:*?"<>|]/g, '').slice(0, 80) || 'song'}.mp3`,
      ptt: false,
    }, { quoted: msg });
  } catch {
    await sock.sendMessage(jid, { audio: buffer, mimetype: 'audio/mpeg', ptt: false });
  }
}

function apiErrorReply(command, error) {
  const msg = error?.message || 'Unknown error';
  if (error?.status === 429 || /rate|limit/i.test(msg)) {
    return `⏳ *Rate limit reached* — the free API key is busy right now. Please wait a minute and try again.`;
  }
  if (/10 minutes|too long|duration/i.test(msg)) {
    return `❌ That media is too long. Free YouTube downloads are limited to 10 minutes.`;
  }
  if (/not found|no result|nothing/i.test(msg)) {
    return `❌ Nothing found for .${command}. Please check the name/link and try again.`;
  }
  return `❌ Download failed (.${command}).\n\nReason: ${msg}\n\n💡 Please try again in a few seconds.`;
}

// ── command implementations ──────────────────────────────────────────────────

async function ytAudioCommand({ sock, msg, command, args, reply }) {
  const query = (args || []).join(' ').trim();
  if (!query) {
    await reply(`🎵 *Song Downloader*\n\nGive me a song name or a YouTube link.\n\nExamples:\n.${command} Never Gonna Give You Up\n.${command} https://youtu.be/dQw4w9WgXcQ`);
    return;
  }
  await react(sock, msg, '🎵');
  await reply('⏳ Searching & downloading your song, please wait...').catch(() => {});
  try {
    const url = extractUrl(query);
    const params = url && isYouTubeUrl(url) ? { url } : { q: query };
    const result = await knightGet('/api/download/ytaudio', params);
    const dl = pickDownload(result);
    if (!dl) throw new Error('No download link received from the API.');
    const buffer = await downloadBuffer(dl);
    // Owner order: thumbnail + info caption FIRST, then the MP3.
    await sendYouTubeAudio({ sock, msg, reply, buffer, result });
  } catch (error) {
    console.error(`[downloader:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}

async function ytVideoCommand({ sock, msg, command, args, reply }) {
  const query = (args || []).join(' ').trim();
  if (!query) {
    await reply(`🎬 *Video Downloader*\n\nGive me a video name or a YouTube link.\n\nExamples:\n.${command} lofi beats\n.${command} https://youtu.be/dQw4w9WgXcQ`);
    return;
  }
  await react(sock, msg, '🎬');
  await reply('⏳ Searching & downloading your video, please wait...').catch(() => {});
  try {
    const url = extractUrl(query);
    const params = url && isYouTubeUrl(url) ? { url } : { q: query };
    const result = await knightGet('/api/download/ytmp4', params);
    const dl = pickDownload(result);
    if (!dl) throw new Error('No download link received from the API.');
    const buffer = await downloadBuffer(dl);
    // Owner order: video ONLY, info beautified inside its caption.
    await sendYouTubeVideo({ sock, msg, buffer, result });
  } catch (error) {
    console.error(`[downloader:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}

async function spotifyCommand({ sock, msg, args, reply }) {
  const query = (args || []).join(' ').trim();
  const url = extractUrl(query);
  if (!url) {
    await reply('🎵 *Spotify Downloader*\n\nPlease send a Spotify track link.\n\nExample:\n.spotify https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
    return;
  }
  await react(sock, msg, '🎵');
  await reply('⏳ Downloading your Spotify track, please wait...').catch(() => {});
  try {
    const result = await knightGet('/api/spotify', { url });
    const dl = pickDownload(result);
    if (!dl) throw new Error('No download link received from the API.');
    const buffer = await downloadBuffer(dl);
    await sendSpotifyAudio({ sock, msg, buffer, result });
  } catch (error) {
    console.error('[downloader:spotify]', error.message);
    await reply(apiErrorReply('spotify', error));
  }
}

const SITE_CONFIG = {
  tiktok: {
    path: '/api/download/tiktok',
    emoji: '🎵',
    label: 'TikTok',
    usage: '.tiktok <TikTok link>',
    example: '.tiktok https://vt.tiktok.com/ZSbF9V9Eh/',
  },
  instagram: {
    path: '/api/download/instagram',
    emoji: '📸',
    label: 'Instagram',
    usage: '.instagram <Instagram link>',
    example: '.instagram https://www.instagram.com/reel/DdviNYUpmsw/',
  },
  facebook: {
    path: '/api/download/facebook',
    emoji: '📘',
    label: 'Facebook',
    usage: '.facebook <Facebook link>',
    example: '.facebook https://www.facebook.com/share/r/19axMcades/',
  },
};

async function siteVideoCommand({ sock, msg, command, args, reply }) {
  const cfg = SITE_CONFIG[command];
  const query = (args || []).join(' ').trim();
  const url = extractUrl(query);
  if (!url) {
    await reply(`${cfg.emoji} *${cfg.label} Downloader*\n\nPlease send a ${cfg.label} link.\n\nExample:\n${cfg.example}`);
    return;
  }
  await react(sock, msg, cfg.emoji);
  await reply(`⏳ Downloading your ${cfg.label} media, please wait...`).catch(() => {});
  try {
    const result = await knightGet(cfg.path, { url });
    const siteCaption = buildInfoCaption({
      emoji: cfg.emoji,
      platform: `${cfg.label.toUpperCase()} DOWNLOADER`,
      title: result.title || `${cfg.label} media`,
      url: result.url || url,
      rows: [
        ...(result.kind ? [{ icon: '📌', label: 'Type', value: result.kind }] : []),
        ...(result.count ? [{ icon: '🖼️', label: 'Media', value: String(result.count) }] : []),
      ],
    });
    // Instagram can return multiple media items; others return one file.
    const items = Array.isArray(result.media) && result.media.length ? result.media : null;
    if (items) {
      let sent = 0;
      for (const item of items.slice(0, 5)) {
        const dl = pickDownload(item) || item.download_url || item.url;
        if (!dl) continue;
        const buffer = await downloadBuffer(dl);
        const isVideo = item.type === 'video' || /\.(mp4|mov|webm)(\?|$)/i.test(dl);
        if (isVideo) {
          await sendVideo({ sock, msg, buffer, title: result.title || `${cfg.label} media`, caption: siteCaption });
        } else {
          await sock.sendMessage(msg.key.remoteJid, {
            image: buffer,
            caption: siteCaption,
          }, { quoted: msg }).catch(async () => {
            await sock.sendMessage(msg.key.remoteJid, { image: buffer, caption: siteCaption });
          });
        }
        sent++;
      }
      if (!sent) throw new Error('No downloadable media found in that post.');
      return;
    }
    const dl = pickDownload(result);
    if (!dl) throw new Error('No download link received from the API.');
    const buffer = await downloadBuffer(dl);
    await sendVideo({ sock, msg, buffer, title: result.title || `${cfg.label} video`, caption: siteCaption });
  } catch (error) {
    console.error(`[downloader:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}

// ── dispatcher ───────────────────────────────────────────────────────────────

export async function executeDownloaderCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'play':
    case 'song':
      return ytAudioCommand({ sock, msg, command, args, reply });
    case 'video':
    case 'ytmp4':
      return ytVideoCommand({ sock, msg, command, args, reply });
    case 'spotify':
      return spotifyCommand({ sock, msg, args, reply });
    case 'tiktok':
    case 'instagram':
    case 'facebook':
      return siteVideoCommand({ sock, msg, command, args, reply });
    default:
      await reply(`❌ Unknown downloader command: .${command}`);
  }
}
