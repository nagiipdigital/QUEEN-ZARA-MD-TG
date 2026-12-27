import { knightJson, apiErrorReply, react, buildCaption, chunkText } from './ai.js';

// ── QUEEN ZARA MD · UTILITIES ───────────────────────────────────────────────
// Powered by KnightBot API tools (https://knightbotapi.stream/docs):
//   .translate [lang] <text>  -> /api/tools/translate   (default target: Somali 'so')
//   .weather <city>           -> /api/tools/weather
//   .define <word>            -> /api/tools/define?q=
//   .wiki <query>             -> /api/tools/wiki?q=
//   .currency <amount> <FROM> <TO> -> /api/tools/currency?from=&to=&amount=
//   .shorturl <url>           -> /api/tools/shorturl?url=
//   .npm <package>            -> /api/tools/npm?q=
//   .country <name>           -> /api/tools/country?name=
//   .worldtime [timezone]     -> /api/tools/time        (alias: .time)
// NOTE: .calc is deliberately NOT here — the bot already has the richer
// local .solve calculator in General. Existing commands (.tts, .ss, .url,
// .solve, .age, .fliptext, .joke, .fact) are untouched.

export const utilitiesCommandDefinitions = [
  { name: 'translate', usage: '.translate [lang] <text>', description: 'Translate text. Default target is Somali (so). Example: .translate Hello world  or  .translate en Salaam aduunka', category: 'UTILITIES' },
  { name: 'weather', usage: '.weather <city>', description: 'Get current weather for a city. Example: .weather Mogadishu', category: 'UTILITIES' },
  { name: 'define', usage: '.define <english word>', description: 'Dictionary: meaning, pronunciation and examples of an English word. Example: .define serendipity', category: 'UTILITIES' },
  { name: 'wiki', usage: '.wiki <query>', description: 'Search Wikipedia and get a summary with a picture. Example: .wiki Mogadishu', category: 'UTILITIES' },
  { name: 'currency', usage: '.currency <amount> <FROM> <TO>', description: 'Convert money. Example: .currency 100 USD EUR  (also: .currency 100 USD)', category: 'UTILITIES' },
  { name: 'shorturl', usage: '.shorturl <url>', description: 'Shorten a long link. Example: .shorturl https://example.com/very/long/link', category: 'UTILITIES' },
  { name: 'npm', usage: '.npm <package name>', description: 'Search NPM packages. Example: .npm express', category: 'UTILITIES' },
  { name: 'country', usage: '.country <name>', description: 'Get country info: capital, currency, flag and more. Example: .country Somalia', category: 'UTILITIES' },
  { name: 'worldtime', usage: '.worldtime [timezone]', description: 'Show the current time in a place. No args = Mogadishu. Example: .worldtime Asia/Dubai  (alias: .time)', category: 'UTILITIES' },
];

const UTILITIES_COMMANDS = new Set(utilitiesCommandDefinitions.map(c => c.name));
const COMMAND_ALIASES = new Set(['time']); // .time -> same handler as .worldtime
export function isUtilitiesCommand(command) {
  return UTILITIES_COMMANDS.has(command) || COMMAND_ALIASES.has(command);
}

// ── small helpers ─────────────────────────────────────────────────────────────

function clean(value) {
  return String(value ?? '').trim();
}

function firstString(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const key of keys) {
    const v = obj[key];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

function formatNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return clean(value);
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

async function sendImage({ sock, msg, image, caption }) {
  const jid = msg.key.remoteJid;
  try {
    await sock.sendMessage(jid, { image, caption }, { quoted: msg });
  } catch {
    await sock.sendMessage(jid, { image, caption });
  }
}

async function replyChunked(reply, header, body) {
  const chunks = chunkText(body, 3200);
  for (let i = 0; i < chunks.length; i++) {
    await reply(i === 0 ? `${header}\n\n${chunks[i]}` : chunks[i]);
  }
}

function textHeader(emoji, platform, title) {
  const lines = [
    `╭▣ ${emoji} 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣`,
    `│ *${platform}*`,
    '│',
  ];
  if (title) lines.push(`│ ✨ *${String(title).slice(0, 300)}*`);
  lines.push('│', '╰────────────────◇', '', '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑');
  return lines.join('\n');
}

// ── .translate ────────────────────────────────────────────────────────────────

const KNOWN_LANGS = new Set([
  'en', 'so', 'ar', 'sw', 'am', 'ha', 'yo', 'ig', 'fr', 'es', 'pt', 'tr', 'hi',
  'ur', 'id', 'ms', 'de', 'it', 'zh', 'ja', 'ko', 'ru', 'nl', 'pl', 'uk',
]);

function parseTranslateArgs(args) {
  const joined = (args || []).join(' ').trim();
  if (!joined) return null;
  const match = joined.match(/^([a-z]{2}(?:-[a-z]{2})?)\s+(.+)$/i);
  if (match && KNOWN_LANGS.has(match[1].toLowerCase()) && match[2].trim().length >= 1) {
    return { target: match[1].toLowerCase(), text: match[2].trim().slice(0, 1000) };
  }
  // Default: translate TO Somali.
  return { target: 'so', text: joined.slice(0, 1000) };
}

async function translateCommand({ sock, msg, args, reply }) {
  const parsed = parseTranslateArgs(args);
  if (!parsed) {
    await reply('🌐 *Translate*\n\nUsage:\n• .translate <text> — translates to Somali (so)\n• .translate <lang> <text> — e.g. .translate en Salaam\n\nExamples:\n.translate Hello world\n.translate en waan ku jeclahay');
    return;
  }
  await react(sock, msg, '🌐');
  try {
    // The documented param is `text`; the target language param name has
    // varied between probes, so send the common aliases together — the API
    // ignores the ones it does not use.
    const r = await knightJson('/api/tools/translate', {
      text: parsed.text,
      to: parsed.target,
      lang: parsed.target,
      target: parsed.target,
    });
    const translated = typeof r === 'string'
      ? r
      : firstString(r, ['translated', 'translation', 'translatedText', 'translated_text', 'text', 'output', 'result', 'value']);
    if (!translated) throw new Error('The API returned an empty translation.');
    const header = textHeader('🌐', 'TRANSLATE', `To: ${parsed.target.toUpperCase()}`);
    await replyChunked(reply, header, `${translated}\n\n— Original:\n${parsed.text}`);
  } catch (error) {
    console.error('[utilities:translate]', error.message);
    await reply(apiErrorReply('translate', error));
  }
}

// ── .weather ──────────────────────────────────────────────────────────────────

async function weatherCommand({ sock, msg, args, reply }) {
  const city = (args || []).join(' ').trim().slice(0, 80);
  if (!city) {
    await reply('🌤️ *Weather*\n\nUsage: .weather <city>\n\nExample:\n.weather Mogadishu');
    return;
  }
  await react(sock, msg, '🌤️');
  try {
    const r = await knightJson('/api/tools/weather', { city });
    const place = [r?.city, r?.region, r?.country].filter(Boolean).join(', ') || city;
    const condition = firstString(r, ['condition', 'description', 'text', 'weather']);
    const temp = r?.temperature != null ? `${r.temperature}°C` : '';
    const rows = [
      ...(condition ? [{ icon: '☁️', label: 'Condition', value: condition }] : []),
      ...(temp ? [{ icon: '🌡️', label: 'Temperature', value: temp }] : []),
      ...(r?.feelsLike != null ? [{ icon: '🤔', label: 'Feels like', value: `${r.feelsLike}°C` }] : []),
      ...(r?.todayMax != null || r?.todayMin != null ? [{ icon: '📈', label: 'Today max/min', value: `${r.todayMax ?? '?'}° / ${r.todayMin ?? '?'}°` }] : []),
      ...(r?.humidity != null ? [{ icon: '💧', label: 'Humidity', value: `${r.humidity}%` }] : []),
      ...(r?.windKmh != null ? [{ icon: '💨', label: 'Wind', value: `${r.windKmh} km/h` }] : []),
      ...(r?.rainChance != null ? [{ icon: '🌧️', label: 'Rain chance', value: `${r.rainChance}%` }] : []),
      ...(r?.isDay != null ? [{ icon: '☀️', label: 'Day time', value: r.isDay ? 'Yes' : 'No (night)' }] : []),
      ...(r?.localTime ? [{ icon: '🕐', label: 'Local time', value: r.localTime }] : []),
      ...(r?.timezone ? [{ icon: '🌍', label: 'Timezone', value: r.timezone }] : []),
    ];
    if (!rows.length && !condition) throw new Error('The API returned no weather data for that city.');
    await reply(buildCaption({ emoji: '🌤️', platform: 'WEATHER', title: place, rows }));
  } catch (error) {
    console.error('[utilities:weather]', error.message);
    if (/not found|no such|unknown|invalid city/i.test(error.message || '')) {
      await reply(`❌ I could not find weather for "${city}". Check the city name.\n\nExample: .weather Mogadishu`);
      return;
    }
    await reply(apiErrorReply('weather', error));
  }
}

// ── .define ───────────────────────────────────────────────────────────────────

async function defineCommand({ sock, msg, args, reply }) {
  const word = (args || []).join(' ').trim().split(/\s+/)[0]?.slice(0, 60) || '';
  if (!word) {
    await reply('📚 *Dictionary*\n\nUsage: .define <english word>\n\nExample:\n.define serendipity');
    return;
  }
  await react(sock, msg, '📚');
  try {
    const r = await knightJson('/api/tools/define', { q: word });
    const shownWord = firstString(r, ['word']) || word;
    const phonetic = firstString(r, ['phonetic', 'pronunciation']);
    const meanings = Array.isArray(r?.meanings) ? r.meanings : [];
    if (!meanings.length) throw new Error(`No definition found for "${word}".`);
    const parts = [];
    if (phonetic) parts.push(`🔊 Pronunciation: ${phonetic}`);
    if (r?.audio) parts.push(`🎧 Audio: ${r.audio}`);
    for (const meaning of meanings.slice(0, 3)) {
      const pos = meaning.partOfSpeech || meaning.part_of_speech || '';
      const defs = Array.isArray(meaning.definitions) ? meaning.definitions : [];
      if (pos) parts.push(`\n*${pos}*`);
      for (const d of defs.slice(0, 2)) {
        const text = typeof d === 'string' ? d : (d.definition || '');
        if (text) parts.push(`• ${text}`);
        const example = typeof d === 'object' ? (d.example || '') : '';
        if (example) parts.push(`  _Example: ${example}_`);
      }
      const synonyms = Array.isArray(meaning.synonyms) ? meaning.synonyms.filter(Boolean) : [];
      if (synonyms.length) parts.push(`Synonyms: ${synonyms.slice(0, 8).join(', ')}`);
    }
    const header = textHeader('📚', 'DICTIONARY', shownWord);
    await replyChunked(reply, header, parts.join('\n'));
  } catch (error) {
    console.error('[utilities:define]', error.message);
    if (/not found|no such|unknown/i.test(error.message || '')) {
      await reply(`❌ No definition found for "${word}". Try another English word.\n\nExample: .define serendipity`);
      return;
    }
    await reply(apiErrorReply('define', error));
  }
}

// ── .wiki ─────────────────────────────────────────────────────────────────────

async function wikiCommand({ sock, msg, args, reply }) {
  const query = (args || []).join(' ').trim().slice(0, 120);
  if (!query) {
    await reply('📖 *Wikipedia*\n\nUsage: .wiki <query>\n\nExample:\n.wiki Mogadishu');
    return;
  }
  await react(sock, msg, '📖');
  try {
    const r = await knightJson('/api/tools/wiki', { q: query });
    const title = firstString(r, ['title']) || query;
    const description = firstString(r, ['description']);
    const summary = firstString(r, ['summary', 'extract', 'text', 'content']);
    const url = firstString(r, ['url', 'link', 'pageUrl']);
    const thumbnail = firstString(r, ['thumbnail', 'image', 'imageUrl', 'thumb']);
    if (!summary && !description) throw new Error('No Wikipedia article found for that search.');
    const caption = buildCaption({
      emoji: '📖',
      platform: 'WIKIPEDIA',
      title,
      rows: [
        ...(description ? [{ icon: '🏷️', label: 'About', value: description.slice(0, 200) }] : []),
        ...(url ? [{ icon: '🔗', label: 'Read more', value: url }] : []),
      ],
    });
    const body = [summary, url ? `\n🔗 ${url}` : ''].filter(Boolean).join('\n');
    if (thumbnail) {
      await sendImage({ sock, msg, image: thumbnail, caption });
      const chunks = chunkText(body, 3200);
      for (const part of chunks) await reply(part);
    } else {
      await replyChunked(reply, caption, body);
    }
  } catch (error) {
    console.error('[utilities:wiki]', error.message);
    if (/not found|no such|no article|empty/i.test(error.message || '')) {
      await reply(`❌ No Wikipedia article found for "${query}". Try another search.\n\nExample: .wiki Mogadishu`);
      return;
    }
    await reply(apiErrorReply('wiki', error));
  }
}

// ── .currency ─────────────────────────────────────────────────────────────────

function parseCurrencyArgs(args) {
  const tokens = (args || []).map(t => String(t).trim()).filter(Boolean);
  const isAmount = t => /^\d+(\.\d+)?$/.test(t);
  const isCode = t => /^[a-zA-Z]{3}$/.test(t);
  if (!tokens.length) return null;
  if (tokens.length === 1) {
    if (isAmount(tokens[0])) return { amount: tokens[0], from: 'USD', to: 'EUR' };
    if (isCode(tokens[0])) return { amount: '1', from: tokens[0].toUpperCase(), to: 'EUR' };
    return null;
  }
  if (tokens.length === 2) {
    if (isAmount(tokens[0]) && isCode(tokens[1])) {
      return { amount: tokens[0], from: tokens[1].toUpperCase(), to: 'EUR' };
    }
    if (isCode(tokens[0]) && isCode(tokens[1])) {
      return { amount: '1', from: tokens[0].toUpperCase(), to: tokens[1].toUpperCase() };
    }
    return null;
  }
  if (tokens.length >= 3 && isAmount(tokens[0]) && isCode(tokens[1]) && isCode(tokens[2])) {
    return { amount: tokens[0], from: tokens[1].toUpperCase(), to: tokens[2].toUpperCase() };
  }
  return null;
}

async function currencyCommand({ sock, msg, args, reply }) {
  const parsed = parseCurrencyArgs(args);
  if (!parsed) {
    await reply('💱 *Currency Converter*\n\nUsage:\n• .currency <amount> <FROM> <TO>\n• .currency <amount> <FROM>  (target defaults to EUR)\n• .currency <FROM> <TO>  (amount = 1)\n\nExamples:\n.currency 100 USD EUR\n.currency 50 USD');
    return;
  }
  await react(sock, msg, '💱');
  try {
    const r = await knightJson('/api/tools/currency', {
      amount: String(parsed.amount),
      from: parsed.from,
      to: parsed.to,
    });
    const rates = (r && typeof r === 'object' && r.rates && typeof r.rates === 'object') ? r.rates : {};
    const rateValue = rates[parsed.to] ?? rates[String(parsed.to).toUpperCase()] ?? Object.values(rates)[0];
    if (rateValue == null) throw new Error('The API returned no exchange rate for that currency pair.');
    const amount = r?.amount ?? parsed.amount;
    const from = String(r?.from || parsed.from).toUpperCase();
    const rows = [
      { icon: '💰', label: 'You get', value: `${formatNumber(rateValue)} ${parsed.to.toUpperCase()}` },
      { icon: '📊', label: 'Rate', value: `1 ${from} = ${formatNumber(Number(rateValue) / Number(amount || 1))} ${parsed.to.toUpperCase()}` },
      ...(r?.date ? [{ icon: '📅', label: 'Date', value: String(r.date) }] : []),
      ...(r?.source ? [{ icon: '🏦', label: 'Source', value: String(r.source) }] : []),
    ];
    await reply(buildCaption({
      emoji: '💱',
      platform: 'CURRENCY',
      title: `${formatNumber(amount)} ${from} → ${parsed.to.toUpperCase()}`,
      rows,
    }));
  } catch (error) {
    console.error('[utilities:currency]', error.message);
    await reply(apiErrorReply('currency', error));
  }
}

// ── .shorturl ─────────────────────────────────────────────────────────────────

async function shorturlCommand({ sock, msg, args, reply }) {
  const raw = (args || []).join(' ').trim();
  const urlMatch = raw.match(/https?:\/\/[^\s<>"']+/i);
  const url = (urlMatch ? urlMatch[0] : raw).replace(/[)\].,;]+$/, '');
  if (!/^https?:\/\/.+\..+/i.test(url)) {
    await reply('🔗 *Short URL*\n\nUsage: .shorturl <link>\n\nExample:\n.shorturl https://example.com/very/long/link');
    return;
  }
  await react(sock, msg, '🔗');
  try {
    const r = await knightJson('/api/tools/shorturl', { url });
    const short = typeof r === 'string'
      ? r
      : firstString(r, ['short', 'shortUrl', 'short_url', 'shortened', 'link', 'url', 'result']);
    if (!short) throw new Error('The API returned no shortened link.');
    await reply(buildCaption({
      emoji: '🔗',
      platform: 'SHORT URL',
      rows: [
        { icon: '✂️', label: 'Short link', value: short },
        { icon: '🔗', label: 'Original', value: url.slice(0, 220) },
      ],
    }));
  } catch (error) {
    console.error('[utilities:shorturl]', error.message);
    await reply(apiErrorReply('shorturl', error));
  }
}

// ── .npm ──────────────────────────────────────────────────────────────────────

function npmListFromResult(r) {
  if (Array.isArray(r)) return r;
  if (!r || typeof r !== 'object') return [];
  for (const key of ['packages', 'results', 'data', 'items', 'list']) {
    if (Array.isArray(r[key])) return r[key];
  }
  // Single package object returned directly.
  if (r.name) return [r];
  return [];
}

async function npmCommand({ sock, msg, args, reply }) {
  const query = (args || []).join(' ').trim().slice(0, 80);
  if (!query) {
    await reply('📦 *NPM Search*\n\nUsage: .npm <package name>\n\nExample:\n.npm express');
    return;
  }
  await react(sock, msg, '📦');
  try {
    const r = await knightJson('/api/tools/npm', { q: query });
    const list = npmListFromResult(r).slice(0, 5);
    if (!list.length) throw new Error(`No NPM packages found for "${query}".`);
    const lines = list.map((pkg, i) => {
      const name = firstString(pkg, ['name']) || 'unknown';
      const version = firstString(pkg, ['version']);
      const desc = firstString(pkg, ['description', 'desc']);
      const link = firstString(pkg?.links, ['npm']) || firstString(pkg, ['link', 'url', 'homepage']);
      const parts = [`*${i + 1}. ${name}*${version ? ` (v${version})` : ''}`];
      if (desc) parts.push(`   ${desc.slice(0, 180)}`);
      if (link) parts.push(`   🔗 ${link}`);
      return parts.join('\n');
    });
    const header = textHeader('📦', 'NPM SEARCH', query);
    await replyChunked(reply, header, lines.join('\n\n'));
  } catch (error) {
    console.error('[utilities:npm]', error.message);
    if (/not found|no such|empty/i.test(error.message || '')) {
      await reply(`❌ No NPM packages found for "${query}".\n\nExample: .npm express`);
      return;
    }
    await reply(apiErrorReply('npm', error));
  }
}

// ── .country ──────────────────────────────────────────────────────────────────

function countryRowValues(r) {
  const obj = Array.isArray(r) ? (r[0] || {}) : (r || {});
  const nameObj = (obj.name && typeof obj.name === 'object') ? obj.name : {};
  const name = firstString(obj, ['nameCommon', 'common']) || firstString(nameObj, ['common', 'official']) || (typeof obj.name === 'string' ? obj.name : '') || firstString(obj, ['country', 'title']);
  const capitalRaw = obj.capital;
  const capital = Array.isArray(capitalRaw) ? capitalRaw.join(', ') : clean(capitalRaw);
  let currency = '';
  if (typeof obj.currency === 'string') currency = obj.currency;
  else if (obj.currencies && typeof obj.currencies === 'object') {
    currency = Object.entries(obj.currencies).map(([code, c]) => {
      const cName = (c && typeof c === 'object') ? firstString(c, ['name']) : clean(c);
      return cName ? `${code} (${cName})` : code;
    }).join(', ');
  } else if (typeof obj.currencies === 'string') currency = obj.currencies;
  let languages = '';
  if (obj.languages && typeof obj.languages === 'object') {
    languages = Object.values(obj.languages).filter(Boolean).join(', ');
  } else if (typeof obj.languages === 'string') languages = obj.languages;
  const flag = firstString(obj.flags, ['png', 'svg'])
    || firstString(obj, ['flag', 'flagUrl', 'flag_url', 'image', 'thumbnail']);
  const population = obj.population != null ? formatNumber(obj.population) : '';
  const rows = [
    ...(name ? [{ icon: '🏳️', label: 'Country', value: name }] : []),
    ...(capital ? [{ icon: '🏛️', label: 'Capital', value: capital }] : []),
    ...(obj.region ? [{ icon: '🌍', label: 'Region', value: `${obj.region}${obj.subregion ? ` (${obj.subregion})` : ''}` }] : []),
    ...(currency ? [{ icon: '💱', label: 'Currency', value: currency }] : []),
    ...(languages ? [{ icon: '🗣️', label: 'Languages', value: languages }] : []),
    ...(population ? [{ icon: '👥', label: 'Population', value: population }] : []),
    ...(obj.cca2 || obj.cca3 ? [{ icon: '🔤', label: 'Code', value: [obj.cca2, obj.cca3].filter(Boolean).join(' / ') }] : []),
    ...(obj.callingCode ? [{ icon: '📞', label: 'Calling code', value: String(obj.callingCode) }] : []),
    ...(obj.demonym ? [{ icon: '👤', label: 'Demonym', value: String(obj.demonym) }] : []),
  ];
  return { name: name || 'Country', flag, rows };
}

async function countryCommand({ sock, msg, args, reply }) {
  const query = (args || []).join(' ').trim().slice(0, 80);
  if (!query) {
    await reply('🌍 *Country Info*\n\nUsage: .country <name or code>\n\nExamples:\n.country Somalia\n.country SO');
    return;
  }
  await react(sock, msg, '🌍');
  try {
    const r = await knightJson('/api/tools/country', { name: query });
    const { name, flag, rows } = countryRowValues(r);
    if (!rows.length) throw new Error(`No country found for "${query}".`);
    const caption = buildCaption({ emoji: '🌍', platform: 'COUNTRY INFO', title: name, rows });
    if (flag && /^https?:\/\//i.test(flag)) {
      await sendImage({ sock, msg, image: flag, caption });
    } else {
      await reply(caption);
    }
  } catch (error) {
    console.error('[utilities:country]', error.message);
    if (/not found|no such|unknown|invalid/i.test(error.message || '')) {
      await reply(`❌ No country found for "${query}". Check the name or code.\n\nExample: .country Somalia`);
      return;
    }
    await reply(apiErrorReply('country', error));
  }
}

// ── .worldtime ────────────────────────────────────────────────────────────────

function localTimeForZone(zone) {
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    return fmt.format(new Date());
  } catch {
    return null;
  }
}

async function worldtimeCommand({ sock, msg, args, reply }) {
  const requested = (args || []).join(' ').trim().slice(0, 60);
  const zone = requested || 'Africa/Mogadishu';
  await react(sock, msg, '🕐');
  try {
    // Send both common param names; the API honours one of them.
    const r = await knightJson('/api/tools/time', { tz: zone, timezone: zone });
    let timezone = firstString(r, ['timezone', 'tz', 'zone']) || zone;
    let datetime = firstString(r, ['datetime', 'time', 'dateTime', 'localTime']);
    const offset = firstString(r, ['utcOffset', 'offset', 'gmt']);
    // If the API ignored the requested zone (still returns UTC), compute
    // locally with Intl so the user always gets the correct zone time.
    const zoneMatches = timezone.toLowerCase() === zone.toLowerCase()
      || timezone.replace(/\s+/g, '_').toLowerCase() === zone.toLowerCase();
    if (requested && !zoneMatches) {
      const local = localTimeForZone(zone);
      if (local) { timezone = zone; datetime = local; }
    }
    if (!datetime) {
      const local = localTimeForZone(timezone);
      if (local) datetime = local;
    }
    if (!datetime) throw new Error('The API returned no time data.');
    const rows = [
      { icon: '🌍', label: 'Timezone', value: timezone },
      { icon: '🕐', label: 'Time', value: datetime },
      ...(offset ? [{ icon: '➕', label: 'UTC offset', value: offset }] : []),
    ];
    // Always also show Mogadishu + UTC for quick comparison when relevant.
    if (timezone !== 'Africa/Mogadishu') {
      const local = localTimeForZone('Africa/Mogadishu');
      if (local) rows.push({ icon: '🇸🇴', label: 'Mogadishu', value: local });
    }
    const utc = localTimeForZone('UTC');
    if (utc && timezone !== 'UTC') rows.push({ icon: '🌐', label: 'UTC', value: utc });
    await reply(buildCaption({ emoji: '🕐', platform: 'WORLD TIME', title: timezone, rows }));
  } catch (error) {
    console.error('[utilities:worldtime]', error.message);
    // Local fallback: even if the API is busy, Intl can answer directly.
    const local = localTimeForZone(zone);
    if (local && requested) {
      await reply(buildCaption({
        emoji: '🕐',
        platform: 'WORLD TIME',
        title: zone,
        rows: [{ icon: '🕐', label: 'Time', value: local }],
      }));
      return;
    }
    await reply(apiErrorReply('worldtime', error));
  }
}

// ── dispatcher ────────────────────────────────────────────────────────────────

export async function executeUtilitiesCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'translate':
      return translateCommand({ sock, msg, args, reply });
    case 'weather':
      return weatherCommand({ sock, msg, args, reply });
    case 'define':
      return defineCommand({ sock, msg, args, reply });
    case 'wiki':
      return wikiCommand({ sock, msg, args, reply });
    case 'currency':
      return currencyCommand({ sock, msg, args, reply });
    case 'shorturl':
      return shorturlCommand({ sock, msg, args, reply });
    case 'npm':
      return npmCommand({ sock, msg, args, reply });
    case 'country':
      return countryCommand({ sock, msg, args, reply });
    case 'worldtime':
    case 'time':
      return worldtimeCommand({ sock, msg, args, reply });
    default:
      await reply(`❌ Unknown utilities command: .${command}`);
  }
}
