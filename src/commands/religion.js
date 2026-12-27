import { knightJson, apiErrorReply, react, chunkText } from './ai.js';

// ── QUEEN ZARA MD · RELIGION ────────────────────────────────────────────────
//   .quran                  -> a random ayah (Arabic + English translation)
//   .quran <surah>:<ayah>   -> a specific ayah, e.g. .quran 2:255
//   .quran <surah> <ayah>   -> same, e.g. .quran 1 1
//   .bible                  -> a random verse
//   .bible <reference>      -> a specific verse, e.g. .bible John 3:16
// Powered by KnightBot API (https://knightbotapi.stream/docs).

export const religionCommandDefinitions = [
  { name: 'quran', usage: '.quran [surah:ayah | surah ayah]', description: 'Read a Quran ayah with Arabic text and English translation. No args = random ayah. Example: .quran 2:255', category: 'RELIGION' },
  { name: 'bible', usage: '.bible [book chapter:verse]', description: 'Read a Bible verse. No args = random verse. Example: .bible John 3:16', category: 'RELIGION' },
];

const RELIGION_COMMANDS = new Set(religionCommandDefinitions.map(c => c.name));
export function isReligionCommand(command) { return RELIGION_COMMANDS.has(command); }

// ── QURAN ────────────────────────────────────────────────────────────────────

function parseQuranArgs(args) {
  const joined = (args || []).join(' ').trim();
  if (!joined) return {};
  const refMatch = joined.match(/^(\d{1,3})\s*[:.]\s*(\d{1,3})$/);
  // The API only honours a specific ayah via q=<surah>:<ayah> — the
  // surah/ayah params are ignored (verified live).
  if (refMatch) return { q: `${refMatch[1]}:${refMatch[2]}` };
  const parts = joined.split(/\s+/).filter(Boolean);
  if (parts.length >= 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    return { q: `${parts[0]}:${parts[1]}` };
  }
  if (parts.length === 1 && /^\d+$/.test(parts[0])) return { q: parts[0] };
  return null; // unparsable -> usage
}

async function quranCommand({ sock, msg, args, reply }) {
  const params = parseQuranArgs(args);
  if (params === null) {
    await reply('📖 *Quran*\n\nUsage:\n• .quran — random ayah\n• .quran 2:255 — specific ayah\n• .quran 1 1 — surah 1, ayah 1');
    return;
  }
  await react(sock, msg, '📖');
  try {
    const r = await knightJson('/api/religion/quran', params);
    const reference = r?.reference || [r?.surahNumber, r?.ayah].filter(v => v != null).join(':');
    const surahLine = r?.surah
      ? `${r.surah}${r.surahNumber ? ` (${r.surahNumber})` : ''}${reference ? ` — ${reference}` : ''}`
      : reference;
    const arabic = String(r?.arabic || '').replace(/^\uFEFF/, '').trim();
    const translation = String(r?.translation || '').trim();
    if (!arabic && !translation) throw new Error('The API returned an empty ayah.');
    const header = [
      '╭▣ 📖 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣',
      '│ *QURAN*',
      '│',
      ...(surahLine ? [`│ ✨ *${surahLine}*`] : []),
      ...(r?.surahArabic ? [`│ ${String(r.surahArabic).replace(/^\uFEFF/, '').trim()}`] : []),
      '│',
      '╰────────────────◇',
      '',
      '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑',
    ].join('\n');
    const bodyParts = [];
    if (arabic) bodyParts.push(arabic);
    if (translation) bodyParts.push(`📖 Translation:\n${translation}`);
    if (r?.edition) bodyParts.push(`(Translation: ${r.edition})`);
    const body = bodyParts.join('\n\n');
    const chunks = chunkText(body, 3200);
    for (let i = 0; i < chunks.length; i++) {
      await reply(i === 0 ? `${header}\n\n${chunks[i]}` : chunks[i]);
    }
  } catch (error) {
    console.error('[religion:quran]', error.message);
    if (/not found|invalid|no such|out of range/i.test(error.message || '')) {
      await reply('❌ That ayah was not found. Check the surah and ayah numbers.\n\nExample: .quran 2:255\n(Surah 1–114)');
      return;
    }
    await reply(apiErrorReply('quran', error));
  }
}

// ── BIBLE ────────────────────────────────────────────────────────────────────

async function bibleCommand({ sock, msg, args, reply }) {
  const ref = (args || []).join(' ').trim().slice(0, 80);
  await react(sock, msg, '📕');
  try {
    const params = ref ? { ref } : {};
    const r = await knightJson('/api/religion/bible', params);
    const reference = String(r?.reference || ref || '').trim();
    const text = String(r?.text || '').trim();
    if (!text) throw new Error('The API returned an empty verse.');
    const header = [
      '╭▣ 📕 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣',
      '│ *BIBLE*',
      '│',
      ...(reference ? [`│ ✨ *${reference}*`] : []),
      '│',
      '╰────────────────◇',
      '',
      '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑',
    ].join('\n');
    const bodyParts = [text];
    if (r?.translation) bodyParts.push(`(Translation: ${r.translation})`);
    const chunks = chunkText(bodyParts.join('\n\n'), 3200);
    for (let i = 0; i < chunks.length; i++) {
      await reply(i === 0 ? `${header}\n\n${chunks[i]}` : chunks[i]);
    }
  } catch (error) {
    console.error('[religion:bible]', error.message);
    if (/not found|invalid|no such/i.test(error.message || '')) {
      await reply('❌ That verse was not found. Check the book, chapter and verse.\n\nExample: .bible John 3:16');
      return;
    }
    await reply(apiErrorReply('bible', error));
  }
}

// ── dispatcher ───────────────────────────────────────────────────────────────

export async function executeReligionCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'quran':
      return quranCommand({ sock, msg, args, reply });
    case 'bible':
      return bibleCommand({ sock, msg, args, reply });
    default:
      await reply(`❌ Unknown religion command: .${command}`);
  }
}
