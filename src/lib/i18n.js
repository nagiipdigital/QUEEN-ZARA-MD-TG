// ── QUEEN ZARA MD · INTERNATIONALIZATION (.setlanguage) ─────────────────────
// The chosen language applies EVERYWHERE the bot speaks:
//   .menu / .help (titles, categories, command descriptions, footer)
//   .botsettings / .settings / .setlanguage / .setbotfont / owner replies
//   .ping / .alive / .runtime / .owner / Loading... / error messages
// Command NAMES stay in English (they are the triggers the bot listens for,
// e.g. .menu, .kick) — but every title, description and sentence around them
// is fully translated. Arabic text is rendered RTL-safe (no Latin fonts are
// ever applied to Arabic runs — see font-transformer.js Arabic styles).
// This module only READS owner-settings.json (no import of owner.js).

import { existsSync, readFileSync } from 'node:fs';
import { OWNER_SETTINGS_FILE } from './paths.js';

function readLangRaw() {
  try {
    if (existsSync(OWNER_SETTINGS_FILE)) return JSON.parse(readFileSync(OWNER_SETTINGS_FILE, 'utf8'));
  } catch {}
  return {};
}

export function normalizeLanguage(input) {
  const v = String(input || '').trim().toLowerCase();
  if (['en','english','ingiriis','ingiriisi'].includes(v)) return 'en';
  if (['ar','arabic','carabi','arab','arabiya'].includes(v)) return 'ar';
  if (['so','somali','soomaali','som'].includes(v)) return 'so';
  return null;
}

export function getBotLanguage() {
  return normalizeLanguage(readLangRaw().language) || 'en';
}

export const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English', native: 'English', flag: '🇬🇧', dir: 'ltr', locale: 'en-US' },
  { code: 'ar', name: 'Arabic', native: 'العربية', flag: '🇸🇦', dir: 'rtl', locale: 'ar-EG' },
  { code: 'so', name: 'Somali', native: 'Soomaali', flag: '🇸🇴', dir: 'ltr', locale: 'so-SO' },
];

export function getLanguageInfo(code) {
  return SUPPORTED_LANGUAGES.find(l => l.code === (code || getBotLanguage())) || SUPPORTED_LANGUAGES[0];
}

export function isRTL(code) { return (code || getBotLanguage()) === 'ar'; }

// ── UI strings ───────────────────────────────────────────────────────────────
const STRINGS = {
  en: {
    owner: 'Owner', version: 'Version', commands: 'Commands', prefix: 'Prefix',
    mode: 'Mode', time: 'Time', date: 'Date', uptime: 'Uptime', speed: 'Speed',
    notConfigured: 'Not configured', commandCategories: 'COMMAND CATEGORIES',
    helpMenu: 'Help Menu', howToUse: 'HOW TO USE', command: 'Command',
    category: 'Category', description: 'Description', usage: 'Usage',
    loading: 'Loading...', online: 'Online', publicMode: 'Public', privateMode: 'Private',
    general: 'GENERAL COMMANDS', admin: 'ADMIN COMMANDS', audio: 'AUDIO COMMANDS',
    converter: 'CONVERTER', media: 'MEDIA TOOLS', textmaker: 'TEXTMAKER',
    downloader: 'DOWNLOADER', ai: 'AI COMMANDS', games: 'GAMES', stalk: 'STALK',
    religion: 'RELIGION', utilities: 'UTILITIES', botSettings: 'BOT SETTINGS',
    ownerCommands: 'OWNER COMMANDS',
    botSettingsTitle: 'BOT SETTINGS', language: 'Language', menuImage: 'Menu Image',
    menuMusic: 'Menu Music', font: 'Bot Font', name: 'Bot Name', desc: 'Bot Desc',
    on: 'ON ✅', off: 'OFF ❌', defaultTag: '(default)',
    langChanged: 'Language changed', langReset: 'Language reset to default',
    imageOn: 'Menu image ON — .menu will show the picture again.',
    imageOff: 'Menu image OFF — .menu will send commands + music only, no picture.',
    musicOn: 'Menu music ON — .menu will play music again.',
    musicOff: 'Menu music OFF — .menu will be silent (no audio).',
    resetAll: 'All bot settings reset to defaults',
    resetDone: 'Reset done', pong: 'Pong! Bot is online.',
    runtime: 'runtime', ownerOnly: 'Owner Only',
    errorOccurred: '⚠️ An error occurred while running that command. Please check permissions and try again.',
    typeHelp: 'Type', toSeeCommands: 'to see all commands.',
    notImplemented: 'has not been implemented yet.',
    exampleHelp: 'Example',
  },
  ar: {
    owner: 'المالك', version: 'الإصدار', commands: 'الأوامر', prefix: 'البادئة',
    mode: 'الوضع', time: 'الوقت', date: 'التاريخ', uptime: 'وقت التشغيل', speed: 'السرعة',
    notConfigured: 'غير مضبوط', commandCategories: 'فئات الأوامر',
    helpMenu: 'قائمة المساعدة', howToUse: 'كيفية الاستخدام', command: 'الأمر',
    category: 'الفئة', description: 'الوصف', usage: 'الاستخدام',
    loading: 'جارٍ التحميل...', online: 'متصل', publicMode: 'عام', privateMode: 'خاص',
    general: 'الأوامر العامة', admin: 'أوامر الإدارة', audio: 'الأوامر الصوتية',
    converter: 'المحوّل', media: 'أدوات الوسائط', textmaker: 'صانع النصوص',
    downloader: 'التنزيلات', ai: 'أوامر الذكاء الاصطناعي', games: 'الألعاب', stalk: 'التتبع',
    religion: 'الدين', utilities: 'الأدوات', botSettings: 'إعدادات البوت',
    ownerCommands: 'أوامر المالك',
    botSettingsTitle: 'إعدادات البوت', language: 'اللغة', menuImage: 'صورة القائمة',
    menuMusic: 'موسيقى القائمة', font: 'خط البوت', name: 'اسم البوت', desc: 'وصف البوت',
    on: 'مفعّل ✅', off: 'معطّل ❌', defaultTag: '(الافتراضي)',
    langChanged: 'تم تغيير اللغة', langReset: 'تمت إعادة اللغة إلى الافتراضية',
    imageOn: 'صورة القائمة مفعّلة — ستظهر الصورة في .menu من جديد.',
    imageOff: 'صورة القائمة معطّلة — سيرسل .menu الأوامر والموسيقى فقط دون صورة.',
    musicOn: 'موسيقى القائمة مفعّلة — سيشغّل .menu الموسيقى من جديد.',
    musicOff: 'موسيقى القائمة معطّلة — سيكون .menu صامتًا (بدون صوت).',
    resetAll: 'تمت إعادة جميع إعدادات البوت إلى الافتراضية',
    resetDone: 'تمت إعادة الضبط', pong: 'بونغ! البوت متصل.',
    runtime: 'وقت التشغيل', ownerOnly: 'للمالك فقط',
    errorOccurred: '⚠️ حدث خطأ أثناء تنفيذ هذا الأمر. تحقق من الأذونات وحاول مرة أخرى.',
    typeHelp: 'اكتب', toSeeCommands: 'لرؤية جميع الأوامر.',
    notImplemented: 'لم يتم تنفيذه بعد.',
    exampleHelp: 'مثال',
  },
  so: {
    owner: 'Laha', version: 'Nooca', commands: 'Commands-ka', prefix: 'Hore-u-dhigga',
    mode: 'Habka', time: 'Waqtiga', date: 'Taariikhda', uptime: 'Wakhtiga shaqaynta', speed: 'Xawaaraha',
    notConfigured: 'Lama dejin', commandCategories: 'QAYBAHA COMMANDS-KA',
    helpMenu: 'Menu-ga Caawimada', howToUse: 'SIDEE LOO ISTICMAALO', command: 'Command-ka',
    category: 'Qaybta', description: 'Sharaxaadda', usage: 'Isticmaalka',
    loading: 'Soo dejinaya...', online: 'Online', publicMode: 'Dadweyne', privateMode: 'Gaar ah',
    general: 'COMMANDS-KA GUUD', admin: 'COMMANDS-KA ADMIN-KA', audio: 'COMMANDS-KA CODKA',
    converter: 'BEDDELE', media: 'QALABKA MEDIA-GA', textmaker: 'SAMAYSTAHA QORAALKA',
    downloader: 'SOO DEJINTA', ai: 'COMMANDS-KA AI-GA', games: 'CAYAARAHA', stalk: 'RAADRAACA',
    religion: 'DIINTA', utilities: 'QALABKA', botSettings: 'SETTINGS-KA BOT-KA',
    ownerCommands: 'COMMANDS-KA OWNER-KA',
    botSettingsTitle: 'SETTINGS-KA BOT-KA', language: 'Luuqadda', menuImage: 'Sawirka Menu-ga',
    menuMusic: 'Music-ga Menu-ga', font: 'Font-ka Bot-ka', name: 'Magaca Bot-ka', desc: 'Sharaxaadda Bot-ka',
    on: 'SHAQAYNAYA ✅', off: 'DAMI ❌', defaultTag: '(default)',
    langChanged: 'Luuqadda waa la beddelay', langReset: 'Luuqadda waxaa dib loogu celiyay default',
    imageOn: 'Sawirka menu-ga waa SHAQAYNAYA — .menu wuxuu mar kale soo bandhigi doonaa sawirka.',
    imageOff: 'Sawirka menu-ga waa DAMI — .menu wuxuu soo diri doonaa commands + music oo kaliya, sawir ma jiro.',
    musicOn: 'Music-ga menu-ga waa SHAQAYNAYA — .menu wuxuu mar kale ciyaari doonaa music.',
    musicOff: 'Music-ga menu-ga waa DAMI — .menu wuu aamusi doonaa (cod ma jiro).',
    resetAll: 'Dhammaan settings-ka bot-ka waxaa dib loogu celiyay defaults',
    resetDone: 'Reset waa dhammaatay', pong: 'Pong! Bot-ku waa online.',
    runtime: 'wakhtiga shaqaynta', ownerOnly: 'Owner-ka oo kaliya',
    errorOccurred: '⚠️ Qalad ayaa dhacay markii command-kan la socodsiinayay. Fadlan hubi oggolaanshaha oo isku day mar kale.',
    typeHelp: 'Qor', toSeeCommands: 'si aad u aragto dhammaan commands-ka.',
    notImplemented: 'weli lama fulin.',
    exampleHelp: 'Tusaale',
  },
};

export function t(key, code) {
  const lang = code || getBotLanguage();
  return STRINGS[lang]?.[key] ?? STRINGS.en[key] ?? key;
}

// Localized descriptions for the core commands (names stay English).
const DESC = {
  en: {
    menu: 'Show available commands.', help: 'Explain a command and its usage.',
    ping: 'Check whether the bot is responding.', alive: 'Show online status and runtime.',
    runtime: 'Show how long this process has been online.',
    setlanguage: 'Choose the bot language everywhere: English (default), Arabic or Somali.',
    botsettings: 'Show all bot settings, turn menu image/music on or off, change language, or reset one/all.',
    setbotname: 'Change the bot name everywhere (menu, help, stickers, welcome, AI, bio).',
    setbotimage: 'Change the menu image (reply to an image or give a URL).',
    setbotsong: 'Change the menu music (reply to audio or give a URL).',
    setbotdesc: 'Change the footer text under the menu.',
    setbotfont: 'Change the font of all bot responses. Arabic fonts are available when the language is Arabic.',
  },
  ar: {
    menu: 'عرض الأوامر المتاحة.', help: 'شرح أمر وكيفية استخدامه.',
    ping: 'التحقق من استجابة البوت.', alive: 'عرض حالة الاتصال ووقت التشغيل.',
    runtime: 'عرض مدة تشغيل هذه العملية.',
    setlanguage: 'اختر لغة البوت في كل مكان: الإنجليزية (الافتراضية) أو العربية أو الصومالية.',
    botsettings: 'عرض جميع إعدادات البوت، تفعيل/تعطيل صورة وموسيقى القائمة، تغيير اللغة، أو إعادة ضبط الكل/واحد.',
    setbotname: 'تغيير اسم البوت في كل مكان (القائمة، المساعدة، الملصقات، الترحيب، الذكاء الاصطناعي، النبذة).',
    setbotimage: 'تغيير صورة القائمة (رد على صورة أو أعطِ رابطًا).',
    setbotsong: 'تغيير موسيقى القائمة (رد على صوت أو أعطِ رابطًا).',
    setbotdesc: 'تغيير نص التذييل أسفل القائمة.',
    setbotfont: 'تغيير خط جميع ردود البوت. تتوفر خطوط عربية خاصة عند اختيار العربية.',
  },
  so: {
    menu: 'Muuji commands-ka jira.', help: 'Sharax command iyo sida loo isticmaalo.',
    ping: 'Hubi in bot-ku jawaabayo.', alive: 'Muuji xaaladda online-ka iyo wakhtiga shaqaynta.',
    runtime: 'Muuji inta uu process-kan shaqaynayay.',
    setlanguage: 'Dooro luuqadda bot-ka meel walba: English (default), Arabic ama Somali.',
    botsettings: 'Muuji dhammaan settings-ka bot-ka, shid/dami sawirka iyo music-ga menu-ga, beddel luuqadda, ama reset mid/dhammaan.',
    setbotname: 'Beddel magaca bot-ka meel walba (menu, help, stickers, welcome, AI, bio).',
    setbotimage: 'Beddel sawirka menu-ga (ku jawaab sawir ama sii URL).',
    setbotsong: 'Beddel music-ga menu-ga (ku jawaab cod ama sii URL).',
    setbotdesc: 'Beddel qoraalka hoose ee menu-ga.',
    setbotfont: 'Beddel font-ka dhammaan jawaabaha bot-ka. Fonts Arabic oo gaar ah ayaa jira markii luuqadu tahay Arabic.',
  },
};

export function localizedDescription(name, code) {
  const lang = code || getBotLanguage();
  return DESC[lang]?.[name] || DESC.en[name] || '';
}

// Category titles per language (keys match the registry categories).
const CATEGORY_TITLES = {
  en: { 'General': '🌐 GENERAL COMMANDS', 'ADMIN COMMANDS': '👮‍♂️ ADMIN COMMANDS', 'AUDIO COMMANDS': '🎙️ AUDIO COMMANDS', 'CONVERTER': '🔄 CONVERTER', 'MEDIA TOOLS': '🎨 MEDIA TOOLS', 'TEXTMAKER': '🔤 TEXTMAKER', 'DOWNLOADER': '📥 DOWNLOADER', 'AI COMMANDS': '🤖 AI COMMANDS', 'GAMES': '🎮 GAMES', 'STALK': '🕵️ STALK', 'RELIGION': '📖 RELIGION', 'UTILITIES': '🛠️ UTILITIES', 'BOT SETTINGS': '⚙️ BOT SETTINGS', 'OWNER COMMANDS': '🔒 OWNER COMMANDS' },
  ar: { 'General': '🌐 الأوامر العامة', 'ADMIN COMMANDS': '👮‍♂️ أوامر الإدارة', 'AUDIO COMMANDS': '🎙️ الأوامر الصوتية', 'CONVERTER': '🔄 المحوّل', 'MEDIA TOOLS': '🎨 أدوات الوسائط', 'TEXTMAKER': '🔤 صانع النصوص', 'DOWNLOADER': '📥 التنزيلات', 'AI COMMANDS': '🤖 أوامر الذكاء الاصطناعي', 'GAMES': '🎮 الألعاب', 'STALK': '🕵️ التتبع', 'RELIGION': '📖 الدين', 'UTILITIES': '🛠️ الأدوات', 'BOT SETTINGS': '⚙️ إعدادات البوت', 'OWNER COMMANDS': '🔒 أوامر المالك' },
  so: { 'General': '🌐 COMMANDS-KA GUUD', 'ADMIN COMMANDS': '👮‍♂️ COMMANDS-KA ADMIN-KA', 'AUDIO COMMANDS': '🎙️ COMMANDS-KA CODKA', 'CONVERTER': '🔄 BEDDELE', 'MEDIA TOOLS': '🎨 QALABKA MEDIA-GA', 'TEXTMAKER': '🔤 SAMAYSTAHA QORAALKA', 'DOWNLOADER': '📥 SOO DEJINTA', 'AI COMMANDS': '🤖 COMMANDS-KA AI-GA', 'GAMES': '🎮 CAYAARAHA', 'STALK': '🕵️ RAADRAACA', 'RELIGION': '📖 DIINTA', 'UTILITIES': '🛠️ QALABKA', 'BOT SETTINGS': '⚙️ SETTINGS-KA BOT-KA', 'OWNER COMMANDS': '🔒 COMMANDS-KA OWNER-KA' },
};

export function categoryTitle(category, code) {
  const lang = code || getBotLanguage();
  return CATEGORY_TITLES[lang]?.[category] || CATEGORY_TITLES.en[category] || category;
}
