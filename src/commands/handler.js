import { commandRegistry, buildMenu } from '../lib/menu.js';
import { formatRuntime, getMessageText, userNumber } from '../lib/format.js';
import { executeGroupCommand, isGroupCommand, moderateGroupMessage } from './groups.js';
import { executeAudioCommand, isAudioCommand } from './audio.js';
import { executeConverterCommand, isConverterCommand } from './converter.js';
import { executeMediaCommand, isMediaCommand } from './media.js';
import { executeGeneralCommand, isGeneralCommand, cacheViewOnceMessage } from './general.js';
import { executeTextmakerCommand, isTextmakerCommand } from './textmaker.js';
import { executeDownloaderCommand, isDownloaderCommand } from './downloader.js';
import { executeAiCommand, isAiCommand } from './ai.js';
import { executeGamesCommand, isGamesCommand, handleGameAnswer } from './games.js';
import { executeStalkCommand, isStalkCommand } from './stalk.js';
import { executeReligionCommand, isReligionCommand } from './religion.js';
import { executeUtilitiesCommand, isUtilitiesCommand } from './utilities.js';
import {
  cacheMessageForAntidelete, executeOwnerCommand, getEffectivePrefix,
  getOwnerSettings, handleAutoFeatures, isBotOwner, isOwnerCommand,
} from './owner.js';
import { getBotName, getBotDesc, getBotImageUrl, getBotSongUrl, downloadUrlBuffer, DEFAULT_MENU_IMAGE_URL, DEFAULT_MENU_AUDIO_URL } from '../lib/bot-settings.js';
import { applyBotFont, transformBotText, getCurrentFont } from '../lib/font-transformer.js';

// Menu media is stored on Catbox and fetched once per URL. Preloading at bot
// startup keeps .menu from waiting on a cold remote image/audio request.
let menuImageBuffer = null;
let menuImageUrl = '';
let menuAudioBuffer = null;
let menuAudioUrl = '';

async function resolveAsset(url, cache, label) {
  if (!url) return null;
  if (cache.url === url && cache.buffer?.length) return cache.buffer;
  try {
    const buffer = await downloadUrlBuffer(url);
    if (!buffer?.length) throw new Error('empty response');
    cache.url = url;
    cache.buffer = buffer;
    console.log(`[menu] ${label} loaded from Catbox (${buffer.length} bytes)`);
    return buffer;
  } catch (error) {
    console.warn(`[menu] ${label} Catbox fetch failed:`, error.message);
    return cache.buffer || null;
  }
}

const imageCache = { get url() { return menuImageUrl; }, set url(v) { menuImageUrl = v; }, get buffer() { return menuImageBuffer; }, set buffer(v) { menuImageBuffer = v; } };
const audioCache = { get url() { return menuAudioUrl; }, set url(v) { menuAudioUrl = v; }, get buffer() { return menuAudioBuffer; }, set buffer(v) { menuAudioBuffer = v; } };

async function resolveMenuImageBuffer() {
  return resolveAsset(getBotImageUrl() || DEFAULT_MENU_IMAGE_URL, imageCache, 'menu image');
}

async function resolveMenuAudioBuffer() {
  return resolveAsset(getBotSongUrl() || DEFAULT_MENU_AUDIO_URL, audioCache, 'menu music');
}

export async function preloadMenuAssets() {
  await Promise.all([resolveMenuImageBuffer(), resolveMenuAudioBuffer()]);
}

function buildHelp({ prefix, target }) {
  if (!target) {
    const categories = [...new Set(commandRegistry.map(c => c.category))];
    const sections = categories.map(category => {
      const cmds = commandRegistry.filter(c => c.category === category);
      const icons = { 'General': '🌐', 'ADMIN COMMANDS': '👮‍♂️', 'AUDIO COMMANDS': '🎙️', 'CONVERTER': '🔄', 'OWNER COMMANDS': '🔒', 'MEDIA TOOLS': '🎨', 'TEXTMAKER': '🔤', 'DOWNLOADER': '📥', 'AI COMMANDS': '🤖', 'GAMES': '🎮', 'STALK': '🕵️', 'RELIGION': '📖', 'UTILITIES': '🛠️', 'BOT SETTINGS': '⚙️' };
      const icon = icons[category] || '🎙️';
      const lines = cmds.map(c => `│➽ ${prefix}${c.name}`).join('\n');
      return `╭▣ ${icon} ${category.toUpperCase()} ▣\n${lines}\n╰────────────────◇`;
    }).join('\n\n');
    return `╔▣ ${getBotName()} ▣
┃
┃👑╔◉ Help Menu
┃💎╏ Commands : ${commandRegistry.length}
┃🔖╏ Prefix: [ ${prefix} ]
┃
╰◇ *COMMAND CATEGORIES* ◇✤

${sections}

╭▣ 💡 HOW TO USE ▣
│➽ ${prefix}help <command>
│   Example: ${prefix}help kick
╰────────────────◇

© *${getBotDesc()}*`;
  }
  const entry = commandRegistry.find(c => c.name === target);
  if (!entry) return `❌ The command ${prefix}${target} has not been implemented yet.\n\nType ${prefix}help to see all commands.`;
  return `╭━━〔 👑 ${getBotName()} 〕━━╮
┃
┃ ⚙️ Command : ${prefix}${entry.name}
┃ 📂 Category: ${entry.category}
┃
┃ 📝 Description:
┃ ${entry.description}
┃
┃ 💡 Usage:
┃ ${entry.usage}
┃
╰━━━━━━━━━━━━━━━━━━━━╯

Type ${prefix}help to see all commands.`;
}

const knownGroupJids = new Set();
export function getKnownGroupJids() { return [...knownGroupJids]; }
export function noteGroupJid(jid) { if (jid?.endsWith('@g.us')) knownGroupJids.add(jid); }

export function createMessageHandler({ sock, startedAt, mode: bootMode, prefix: bootPrefix, ownerNumber }) {
  return async function handleMessage(event) {
    if (event.type && event.type !== 'notify') return;
    for (const msg of event.messages ?? []) {
      const jid = msg.key.remoteJid;
      if (jid?.endsWith('@g.us')) knownGroupJids.add(jid);
      if (!msg.message) continue;
      const settings = getOwnerSettings();
      const prefix = getEffectivePrefix(bootPrefix);
      const mode = settings.mode === 'private' ? 'Private' : 'Public';
      // Cache for antidelete + auto features run even for status/messages
      // that are not commands (status@broadcast included for auto-view/react).
      cacheMessageForAntidelete(msg);
      // Cache + pre-download view-once media while its URL is fresh (.vv).
      cacheViewOnceMessage(sock, msg);
      handleAutoFeatures({ sock, msg, ownerNumber }).catch(error => console.error('[auto-features]', error.message));
      if (jid === 'status@broadcast') continue;
      const timestampSeconds = Number(msg.messageTimestamp?.toString?.() ?? msg.messageTimestamp ?? 0);
      if (timestampSeconds && timestampSeconds * 1000 < startedAt - 5000) continue;
      const body = getMessageText(msg).trim();
      const moderated = await moderateGroupMessage({ sock, msg, body, ownerNumber, prefix })
        .catch(error => { console.error('[group moderation]', error.message); return false; });
      if (moderated) continue;
      if (!body.startsWith(prefix)) {
        // Plain replies can answer a running trivia/riddle in this chat.
        await handleGameAnswer({ sock, msg, body }).catch(error => console.error('[game-answer]', error.message));
        continue;
      }

      const [rawCommand, ...args] = body.slice(prefix.length).trim().split(/\s+/);
      const command = rawCommand?.toLowerCase();
      if (!command) continue;
      // Private mode: only the owner may use commands (getpp stays public).
      const ownerSender = isBotOwner({ sock, msg, ownerNumber });
      if (mode === 'Private' && !ownerSender && command !== 'getpp') continue;
      console.log(`[command] .${command} from ${msg.key.fromMe ? 'owner' : userNumber(msg.key.participant || jid)}`);
      // ── BOT FONT (.setbotfont): transform every text/caption this bot sends
      // in this chat (numbers, @mentions, links and code spans are protected).
      const sendFont = async (targetJid, content, opts) => {
        const c = { ...content };
        if (typeof c.text === 'string') c.text = applyBotFont(c.text);
        if (typeof c.caption === 'string') c.caption = applyBotFont(c.caption);
        return sock.sendMessage(targetJid, c, opts);
      };
      const reply = text => sendFont(jid, { text }, { quoted: msg });

      try {
        switch (command) {
          case 'menu':
          case 'allmenu':
            {
              const menuStartedAt = Date.now();
              await sock.sendMessage(jid, { react: { text: '🚀', key: msg.key } }).catch(error => {
                console.warn('Could not react to menu command:', error.message);
              });
              await reply('Loading...');
              const menuText = buildMenu({
                jid: msg.key.participant || jid,
                startedAt,
                mode,
                prefix,
                ownerNumber,
                ownerName: sock.user?.name || sock.user?.verifiedName,
                speedMs: Date.now() - menuStartedAt,
              });
              const resolvedMenuImage = await resolveMenuImageBuffer();
              if (resolvedMenuImage?.length) {
                try {
                  await sendFont(jid, { image: resolvedMenuImage, caption: menuText }, { quoted: msg });
                } catch (error) {
                  console.warn('[menu] image send failed, falling back to text:', error.message);
                  await reply(menuText);
                }
              } else {
                await reply(menuText);
              }
              // Menu music right after the image + commands caption.
              const resolvedMenuAudio = await resolveMenuAudioBuffer();
              if (resolvedMenuAudio?.length) {
                try {
                  await sock.sendMessage(jid, {
                    audio: resolvedMenuAudio,
                    mimetype: 'audio/mpeg',
                    fileName: `${getBotName()} - Menu Music.mp3`,
                  }, { quoted: msg });
                } catch (error) {
                  console.warn('[menu] audio send failed:', error.message);
                }
              }
            }
            break;
          case 'help': {
            const target = args[0]?.toLowerCase();
            const helpText = buildHelp({ prefix, target });
            // Bare .help (full list) uses the menu image + caption, same as
            // .menu. .help <command> details stay as plain text.
            const resolvedHelpImage = !target ? await resolveMenuImageBuffer() : null;
            if (!target && resolvedHelpImage?.length) {
              try {
                await sendFont(jid, { image: resolvedHelpImage, caption: helpText }, { quoted: msg });
              } catch (error) {
                console.warn('[help] image send failed, falling back to text:', error.message);
                await reply(helpText);
              }
            } else {
              await reply(helpText);
            }
            break;
          }
          case 'ping':
            await reply(`🏓 Pong! ${getBotName()} is online.\n⏱️ Runtime: ${formatRuntime((Date.now() - startedAt) / 1000)}`);
            break;
          case 'alive':
            await reply(`╭━━〔 👑 ${getBotName()} 〕━━╮\n┃ 🚀 Status: Online\n┃ ⚙️ Mode: ${mode}\n┃ ⏱️ Runtime: ${formatRuntime((Date.now() - startedAt) / 1000)}\n╰━━━━━━━━━━━━━━━━━━━━╯`);
            break;
          case 'runtime':
            await reply(`⏱️ ${getBotName()} runtime: ${formatRuntime((Date.now() - startedAt) / 1000)}`);
            break;
          case 'owner':
            {
              // Prefer the configured OWNER_NUMBER; fall back to the
              // linked WhatsApp number (sock.user.id) so .owner always
              // works after pairing-code linking, even if .env was empty.
              const linkedNumber = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
              const shownOwner = ownerNumber || (/^\d{8,15}$/.test(linkedNumber) ? linkedNumber : '');
              await reply(shownOwner ? `👑 ${getBotName()} Owner: +${shownOwner}` : 'The owner number is not configured. Add OWNER_NUMBER to .env.');
            }
            break;
          case 'tts':
          case 'joke':
          case 'fact':
          case 'attp':
          case 'brat':
          case 'vv':
          case 'vv2':
          case 'setvv':
          case 'ss':
          case 'ssweb':
          case 'screenshot':
          case 'url':
          case 'solve':
          case 'age':
          case 'fliptext':
            await executeGeneralCommand({ sock, msg, command, args, reply, ownerNumber });
            break;
          case 'bass':
          case 'blow':
          case 'errape':
          case 'robot':
          case 'fast':
          case 'slow':
          case 'reverse':
            await executeAudioCommand({ sock, msg, command, reply });
            break;
          case 'toaudio':
          case 'tovideonote':
          case 'toviewonce':
          case 'editcaption':
            await executeConverterCommand({ sock, msg, command, args, reply });
            break;
          case 'blur':
          case 'simage':
          case 'sticker':
          case 'crop':
          case 'tgsticker':
          case 'tg':
          case 'take':
          case 'takesticker':
          case 'emojimix':
            await executeMediaCommand({ sock, msg, command, args, reply });
            break;
          case 'metallic':
          case 'ice':
          case 'snow':
          case 'impressive':
          case 'matrix':
          case 'light':
          case 'neon':
          case 'devil':
          case 'purple':
          case 'thunder':
          case 'leaves':
          case '1917':
          case 'arena':
          case 'hacker':
          case 'sand':
          case 'blackpink':
          case 'glitch':
          case 'fire':
            await executeTextmakerCommand({ sock, msg, command, args, reply });
            break;
          case 'play':
          case 'song':
          case 'spotify':
          case 'instagram':
          case 'facebook':
          case 'tiktok':
          case 'video':
          case 'ytmp4':
            await executeDownloaderCommand({ sock, msg, command, args, reply });
            break;
          case 'ai':
          case 'gpt':
          case 'gemini':
          case 'mistral':
          case 'lyrics':
          case 'aiimage':
          case 'grayscale':
          case 'pixelate':
          case 'circle':
          case 'upscale':
          case 'meme':
          case 'ascii':
          case 'colors':
          case 'removebg':
            await executeAiCommand({ sock, msg, command, args, reply });
            break;
          case 'trivia':
          case 'triviaanswer':
          case 'riddle':
          case 'riddleanswer':
          case 'answer':
          case 'truth':
          case 'dare':
          case 'tod':
          case 'tictactoe':
          case 'ttt':
            await executeGamesCommand({ sock, msg, command, args, reply });
            break;
          case 'ttstalk':
          case 'igstalk':
          case 'ghstalk':
            await executeStalkCommand({ sock, msg, command, args, reply });
            break;
          case 'quran':
          case 'bible':
            await executeReligionCommand({ sock, msg, command, args, reply });
            break;
          case 'translate':
          case 'weather':
          case 'define':
          case 'wiki':
          case 'currency':
          case 'shorturl':
          case 'npm':
          case 'country':
          case 'worldtime':
          case 'time':
            await executeUtilitiesCommand({ sock, msg, command, args, reply });
            break;
          case 'mode':
          case 'clearsession':
          case 'setprefix':
          case 'antidelete':
          case 'cleartmp':
          case 'settings':
          case 'setpp':
          case 'getpp':
          case 'creategr':
          case 'autoreact':
          case 'setautoreactemoji':
          case 'autostatusview':
          case 'statusreact':
          case 'setstatusreactemoji':
          case 'autotyping':
          case 'autoread':
          case 'anticall':
          case 'anticallmsg':
          case 'pmblocker':
          case 'pmblockersetmsg':
          case 'aianswer':
          case 'setbio':
          case 'setbotname':
          case 'setbotimage':
          case 'setbotsong':
          case 'setbotdesc':
          case 'setbotfont':
            await executeOwnerCommand({ sock, msg, command, args, reply, ownerNumber, startedAt, prefix });
            break;
          default:
            if (isOwnerCommand(command)) {
              await executeOwnerCommand({ sock, msg, command, args, reply, ownerNumber, startedAt, prefix });
            } else if (isAiCommand(command)) {
              await executeAiCommand({ sock, msg, command, args, reply });
            } else if (isGamesCommand(command)) {
              await executeGamesCommand({ sock, msg, command, args, reply });
            } else if (isStalkCommand(command)) {
              await executeStalkCommand({ sock, msg, command, args, reply });
            } else if (isReligionCommand(command)) {
              await executeReligionCommand({ sock, msg, command, args, reply });
            } else if (isUtilitiesCommand(command)) {
              await executeUtilitiesCommand({ sock, msg, command, args, reply });
            } else if (isDownloaderCommand(command)) {
              await executeDownloaderCommand({ sock, msg, command, args, reply });
            } else if (isTextmakerCommand(command)) {
              await executeTextmakerCommand({ sock, msg, command, args, reply });
            } else if (isMediaCommand(command)) {
              await executeMediaCommand({ sock, msg, command, args, reply });
            } else if (isConverterCommand(command)) {
              await executeConverterCommand({ sock, msg, command, args, reply });
            } else if (isAudioCommand(command)) {
              await executeAudioCommand({ sock, msg, command, args, reply });
            } else if (isGroupCommand(command)) {
              await executeGroupCommand({ sock, msg, command, args, reply, ownerNumber, prefix });
            } else if (isGeneralCommand(command)) {
              await executeGeneralCommand({ sock, msg, command, args, reply, ownerNumber });
            }
        }
      } catch (error) {
        console.error(`[command:${command}]`, error);
        await reply('⚠️ An error occurred while running that command. Please check permissions and try again.').catch(() => {});
      }
    }
  };
}
