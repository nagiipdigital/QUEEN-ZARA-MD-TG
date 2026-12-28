import { readFileSync } from 'node:fs';
import { formatRuntime } from './format.js';
import { groupCommandDefinitions } from '../commands/groups.js';
import { audioCommandDefinitions } from '../commands/audio.js';
import { converterCommandDefinitions } from '../commands/converter.js';
import { mediaCommandDefinitions } from '../commands/media.js';
import { ownerCommandDefinitions } from '../commands/owner.js';
import { generalCommandDefinitions } from '../commands/general.js';
import { textmakerCommandDefinitions } from '../commands/textmaker.js';
import { downloaderCommandDefinitions } from '../commands/downloader.js';
import { aiCommandDefinitions } from '../commands/ai.js';
import { gamesCommandDefinitions } from '../commands/games.js';
import { stalkCommandDefinitions } from '../commands/stalk.js';
import { religionCommandDefinitions } from '../commands/religion.js';
import { utilitiesCommandDefinitions } from '../commands/utilities.js';
import { getBotName, getBotDesc } from './bot-settings.js';
import { t as tr, categoryTitle, getBotLanguage, isRTL } from './i18n.js';
import { transformBotText } from './font-transformer.js';

const packageInfo = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const timeZone = process.env.TIME_ZONE || 'Africa/Mogadishu';

// The menu lists only commands that have working handlers.
export const commandRegistry = [
  { name: 'menu', category: 'General', usage: '.menu', description: 'Show available commands.' },
  { name: 'help', category: 'General', usage: '.help [command]', description: 'Explain a command and its usage.' },
  { name: 'ping', category: 'General', usage: '.ping', description: 'Check whether the bot is responding.' },
  { name: 'alive', category: 'General', usage: '.alive', description: 'Show online status and runtime.' },
  { name: 'runtime', category: 'General', usage: '.runtime', description: 'Show how long this process has been online.' },
  ...generalCommandDefinitions,
  ...groupCommandDefinitions,
  ...audioCommandDefinitions,
  ...converterCommandDefinitions,
  ...mediaCommandDefinitions,
  ...textmakerCommandDefinitions,
  ...downloaderCommandDefinitions,
  ...aiCommandDefinitions,
  ...gamesCommandDefinitions,
  ...stalkCommandDefinitions,
  ...religionCommandDefinitions,
  ...utilitiesCommandDefinitions,
  ...ownerCommandDefinitions,
];

function listCategory(category) {
  return commandRegistry.filter(command => command.category === category && !['menu', 'help'].includes(command.name));
}

export function buildMenu({ jid, startedAt, mode, prefix, ownerNumber, ownerName, speedMs = 0 }) {
  const now = new Date();
  const lang = getBotLanguage();
  const locale = lang === 'ar' ? 'ar-EG' : lang === 'so' ? 'so-SO' : 'en-US';
  const time = now.toLocaleTimeString(locale, { timeZone, hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const date = now.toLocaleDateString(locale === 'so-SO' ? 'en-GB' : locale, { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' });
  const botName = getBotName();
  const botDesc = getBotDesc();
  const commandCount = commandRegistry.length;
  const modeLabel = mode === 'Private' ? tr('privateMode', lang) : tr('publicMode', lang);
  const ownerLabel = ownerName?.trim() || (ownerNumber ? `+${ownerNumber}` : tr('notConfigured', lang));
  const cats = [
    ['General', '🌐'],
    ['ADMIN COMMANDS', '👮‍♂️'],
    ['AUDIO COMMANDS', '🎙️'],
    ['CONVERTER', '🔄'],
    ['MEDIA TOOLS', '🎨'],
    ['TEXTMAKER', '🔤'],
    ['DOWNLOADER', '📥'],
    ['AI COMMANDS', '🤖'],
    ['GAMES', '🎮'],
    ['STALK', '🕵️'],
    ['RELIGION', '📖'],
    ['UTILITIES', '🛠️'],
    ['BOT SETTINGS', '⚙️'],
    ['OWNER COMMANDS', '🔒'],
  ];
  const sections = cats.map(([category, icon]) => {
    const cmds = listCategory(category);
    const title = categoryTitle(category, lang);
    const heading = title.startsWith(icon) ? title : `${icon} ${title}`;
    const lines = cmds.map(c => `│➽ ${prefix}${c.name}`).join('\n');
    const extra = category === 'General' ? `│➽ ${prefix}menu or ${prefix}help\n` : '';
    return `╭▣ ${heading} ▣\n${extra}${lines}\n╰────────────────◇`;
  }).join('\n\n');

  return transformBotText(`╔▣ ${botName} ▣
┃
┃👑╔◉${tr('owner', lang)} : ${ownerLabel}
┃💎╏ ${tr('version', lang)} : ${packageInfo.version}
┃🗂️╏ ${tr('commands', lang)} : ${commandCount}
┃🔖╏ ${tr('prefix', lang)}: [ ${prefix} ]
┃🔐╏ ${tr('mode', lang)} : ${modeLabel}
┃⏰╏ ${tr('time', lang)}: ${time}
┃📅╏ ${tr('date', lang)}: ${date}
┃🟢╏ ${tr('uptime', lang)}: ${formatRuntime((Date.now() - startedAt) / 1000)}
┃🚀╚◉${tr('speed', lang)}: ${Math.max(0, Math.round(speedMs))} ms
┃
╰◇ *${tr('commandCategories', lang)}* ◇✤

${sections}

© *${botDesc}*`);
}
