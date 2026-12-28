// ── QUEEN ZARA MD · BOT SETTINGS (central branding) ─────────────────────────
// Single source of truth for everything the owner can rebrand at runtime:
//   .setbotname  -> botName        (menu, help, stickers, welcome, AI, bio...)
//   .setbotdesc  -> botDesc        (the "© POWERED BY ..." footer line)
//   .setbotimage -> menuImageUrl   (Catbox URL of the new menu image)
//   .setbotsong  -> menuAudioUrl   (Catbox URL of the new menu music)
// Values persist in data/owner-settings.json (botName/botDesc/menuImageUrl/
// menuAudioUrl/language/menuImageEnabled/menuAudioEnabled) so they survive
// restarts. Empty = built-in default.
//
// IMPORTANT: this module must NOT import owner.js (circular). It only reads
// the same JSON file owner.js writes, via getOwnerSettings-like logic.

import { existsSync, readFileSync } from 'node:fs';
import { OWNER_SETTINGS_FILE, DEFAULT_MENU_IMAGE_URL, DEFAULT_MENU_AUDIO_URL } from './paths.js';

const SETTINGS_FILE = OWNER_SETTINGS_FILE;
export { DEFAULT_MENU_IMAGE_URL, DEFAULT_MENU_AUDIO_URL };

export const DEFAULT_BOT_NAME = 'QUEEN ZARA MD';
export const DEFAULT_BOT_DESC = 'POWERED BY NAGIIP STAR 🔥';

function readSettingsRaw() {
  try {
    if (existsSync(SETTINGS_FILE)) return JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {}
  return {};
}

/** Current bot display name (owner-set via .setbotname, else default). */
export function getBotName() {
  const v = String(readSettingsRaw().botName || '').trim();
  return v || DEFAULT_BOT_NAME;
}

/** Current footer/description line (owner-set via .setbotdesc, else default). */
export function getBotDesc() {
  const v = String(readSettingsRaw().botDesc || '').trim();
  return v || DEFAULT_BOT_DESC;
}

/** Catbox URL of a custom menu image, or '' to use the configured Catbox default. */
export function getBotImageUrl() {
  const v = String(readSettingsRaw().menuImageUrl || '').trim();
  return /^https?:\/\//i.test(v) ? v : '';
}

/** Catbox URL of custom menu music, or '' to use the configured Catbox default. */
export function getBotSongUrl() {
  const v = String(readSettingsRaw().menuAudioUrl || '').trim();
  return /^https?:\/\//i.test(v) ? v : '';
}

/** Default profile bio derived from the current bot name. */
export function getBotBio() {
  return `${getBotName()} BOT 🔥`;
}

/** Replace the default bot name in a template string with the current name. */
export function applyBotName(text) {
  return String(text).replaceAll(DEFAULT_BOT_NAME, getBotName());
}

/** Sticker pack name derived from the bot name: "<botName> Brat" etc. */
export function getStickerPackName(suffix = '') {
  const base = getBotName();
  return suffix ? `${base} ${suffix}` : base;
}

/** Upload a buffer to Catbox (permanent, no key) and return its URL. */
export async function uploadToCatbox(buffer, filename) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('fileToUpload', new Blob([buffer]), filename || 'file.bin');
  const res = await fetch('https://catbox.moe/user/api.php', {
    method: 'POST', body: form, signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`Catbox HTTP ${res.status}`);
  const text = (await res.text()).trim();
  if (!/^https?:\/\//i.test(text)) throw new Error(`Catbox error: ${text.slice(0, 160)}`);
  return text;
}

/** Download a URL into a Buffer (for menu image/audio fetch + caching). */
export async function downloadUrlBuffer(url) {
  // Short timeout on purpose: a slow/hung Catbox must never make .menu wait
  // a minute. Callers fall back to the local assets/ copies.
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

// ── language (.setlanguage) — canonical implementation lives in i18n.js ────
export { SUPPORTED_LANGUAGES, normalizeLanguage, getBotLanguage, getLanguageInfo } from './i18n.js';

export function isMenuImageEnabled() {
  return readSettingsRaw().menuImageEnabled !== false;
}
export function isMenuAudioEnabled() {
  return readSettingsRaw().menuAudioEnabled !== false;
}
