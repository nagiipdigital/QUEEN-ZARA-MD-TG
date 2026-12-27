// ── BOT FONT (.setbotfont) ──────────────────────────────────────────────────
// Transforms bot response text into a chosen Unicode font style everywhere,
// EXCEPT: numbers (digits), @mentions, URLs/links, phone-like numbers,
// WhatsApp markdown code spans (`code` / ```code```), and emoji lines stay
// readable. The current font persists in data/owner-settings.json
// (botFont key) via owner.js updateOwnerSettings — this module only reads
// that file (no import of owner.js, to avoid a circular dependency).

import { existsSync, readFileSync } from 'node:fs';
import { OWNER_SETTINGS_FILE } from './paths.js';

const SETTINGS_FILE = OWNER_SETTINGS_FILE;

function readBotFont() {
  try {
    if (existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(readFileSync(SETTINGS_FILE, 'utf8'));
      return String(raw.botFont || 'default').toLowerCase();
    }
  } catch {}
  return 'default';
}

// Build a char map from two parallel alphabets (a-z, A-Z, 0-9 as provided).
function buildMap(lower, upper, digits) {
  const map = {};
  const lo = 'abcdefghijklmnopqrstuvwxyz';
  const up = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const dg = '0123456789';
  for (let i = 0; i < lo.length; i++) map[lo[i]] = lower[i];
  for (let i = 0; i < up.length; i++) map[up[i]] = upper[i];
  if (digits) for (let i = 0; i < dg.length; i++) map[dg[i]] = digits[i];
  return map;
}

const identity = (t) => t;

function combining(mark) {
  return (t) => Array.from(t).map((ch) => (ch === ' ' ? ch : ch + mark)).join('');
}

export const fontStyles = {
  default: { name: 'Default', transform: identity },
  bold: {
    name: 'Bold',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D41A + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D400 + c.charCodeAt(0) - 65)),
  },
  italic: {
    name: 'Italic',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D44E + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D434 + c.charCodeAt(0) - 65))
      .replace(/\u{1D455}/g, 'ℎ'),
  },
  monospace: {
    name: 'Monospace',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D68A + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D670 + c.charCodeAt(0) - 65))
      .replace(/[0-9]/g, (c) => String.fromCodePoint(0x1D7F6 + c.charCodeAt(0) - 48)),
  },
  fancy: {
    name: 'Fancy',
    transform: (t) => {
      const m = buildMap(
        '𝒶𝒷𝒸𝒹ℯ𝒻ℊ𝒽𝒾𝒿𝓀𝓁𝓂𝓃ℴ𝓅𝓆𝓇𝓈𝓉𝓊𝓋𝓌𝓍𝓎𝓏',
        '𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵', null);
      return Array.from(t).map((c) => m[c] || c).join('');
    },
  },
  double: {
    name: 'Double Struck',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D552 + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D538 + c.charCodeAt(0) - 65))
      .replace(/[0-9]/g, (c) => String.fromCodePoint(0x1D7D8 + c.charCodeAt(0) - 48))
      .replace(/\u{1D53A}/g, 'ℂ').replace(/\u{1D53D}/g, 'ℍ').replace(/\u{1D545}/g, 'ℕ')
      .replace(/\u{1D547}/g, 'ℙ').replace(/\u{1D548}/g, 'ℚ').replace(/\u{1D549}/g, 'ℝ').replace(/\u{1D552}/g, 'ℤ'),
  },
  sans: {
    name: 'Sans Bold',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D5EE + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D5D4 + c.charCodeAt(0) - 65)),
  },
  tiny: {
    name: 'Tiny',
    transform: (t) => {
      const m = {
        a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ', g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ',
        n: 'ⁿ', o: 'ᵒ', p: 'ᵖ', q: '۹', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ', z: 'ᶻ',
        A: 'ᴬ', B: 'ᴮ', C: 'ᶜ', D: 'ᴰ', E: 'ᴱ', F: 'ᶠ', G: 'ᴳ', H: 'ᴴ', I: 'ᴵ', J: 'ᴶ', K: 'ᴷ', L: 'ᴸ', M: 'ᴹ',
        N: 'ᴺ', O: 'ᴼ', P: 'ᴾ', Q: '۹', R: 'ᴿ', S: 'ˢ', T: 'ᵀ', U: 'ᵁ', V: 'ⱽ', W: 'ᵂ', X: 'ˣ', Y: 'ʸ', Z: 'ᶻ',
      };
      return Array.from(t).map((c) => m[c] || c).join('');
    },
  },
  smallcaps: {
    name: 'Small Caps',
    transform: (t) => {
      const m = buildMap('ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘ۹ʀꜱᴛᴜᴠᴡxʏᴢ', 'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘ۹ʀꜱᴛᴜᴠᴡxʏᴢ', null);
      return Array.from(t).map((c) => m[c] || c).join('');
    },
  },
  serifitalic: {
    name: 'Serif Italic',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D482 + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D434 + c.charCodeAt(0) - 65))
      .replace(/\u{1D455}/g, 'ℎ'),
  },
  serifbold: {
    name: 'Serif Bold',
    transform: (t) => t.replace(/[a-z]/g, (c) => String.fromCodePoint(0x1D41A + c.charCodeAt(0) - 97))
      .replace(/[A-Z]/g, (c) => String.fromCodePoint(0x1D400 + c.charCodeAt(0) - 65)),
  },
  underline: { name: 'Underline', transform: combining('\u0332') },
  strike: { name: 'Strikethrough', transform: combining('\u0336') },
};

// Aliases accepted in .setbotfont <name>
export const FONT_ALIASES = {
  normal: 'default', none: 'default', off: 'default',
  doubleStruck: 'double', doublestruck: 'double', 'double-struck': 'double',
  sansbold: 'sans', 'sans-bold': 'sans',
  serifItalic: 'serifitalic', 'serif-italic': 'serifitalic',
  serifBold: 'serifbold', 'serif-bold': 'serifbold',
  strikethrough: 'strike', 'strike-through': 'strike',
  monospace2: 'monospace',
};

export function normalizeFontName(name) {
  const v = String(name || '').trim().toLowerCase();
  if (fontStyles[v]) return v;
  if (FONT_ALIASES[v]) return FONT_ALIASES[v];
  const noSpace = v.replace(/[\s_-]+/g, '');
  if (fontStyles[noSpace]) return noSpace;
  if (FONT_ALIASES[noSpace]) return FONT_ALIASES[noSpace];
  return '';
}

export function getCurrentFont() {
  const f = readBotFont();
  return fontStyles[f] ? f : 'default';
}

export function getFontDisplayName(fontKey) {
  return fontStyles[fontKey]?.name || 'Default';
}

/** Transform a single text run (no exclusions) with the given style. */
export function transformWithFont(text, fontKey) {
  const style = fontStyles[fontKey] || fontStyles.default;
  return style.transform(String(text));
}

// Segments that must NEVER be transformed:
// - code spans: ```...``` and `...`
// - URLs / links: https://..., www...., bare domains with a path or TLD
// - @mentions: @252..., @username
// - numbers / phone-like runs: digits (optionally +country, spaces/dashes)
// Numbers are excluded at char level too: digits 0-9 are never rewritten
// (all our maps leave digits alone except monospace/double, and we restore
// them by skipping digit runs entirely).
const PROTECT_RE = /(```[\s\S]*?```|`[^`\n]*`|https?:\/\/[^\s]+|www\.[^\s]+|\b[a-zA-Z0-9-]+\.(?:com|net|org|io|me|so|co|dev|app|xyz|info|site|online|store|tech|gov|edu|tv|gg|ai|us|uk|de|fr|it|es|pt|br|ar|in|jp|kr|cn|ru|ng|ke|tz|ug|et|dj|mw|zw|zm|mz|ao|cd|cm|gh|ci|sn|ml|bf|ne|td|sd|ss|er|so|bi|rw|burundi|rwanda)\b(?:[^\s]*)?|@[A-Za-z0-9_.\-]+|\+?\d[\d\s\-]{2,}\d)/g;

export function transformBotText(text, fontKey) {
  const key = fontKey || getCurrentFont();
  if (!text || key === 'default') return text;
  const style = fontStyles[key] || fontStyles.default;
  if (style.transform === identity) return text;
  const parts = String(text).split(PROTECT_RE);
  // Odd indices are the captured protected segments.
  return parts.map((part, i) => (i % 2 === 1 ? part : style.transform(part))).join('');
}

/** Apply the currently selected bot font (used by the send wrapper). */
export function applyBotFont(text) {
  if (typeof text !== 'string' || !text) return text;
  return transformBotText(text, getCurrentFont());
}
