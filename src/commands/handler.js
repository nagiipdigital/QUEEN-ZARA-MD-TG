import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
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
import { getBotName, getBotDesc, getBotImageUrl, getBotSongUrl, downloadUrlBuffer, DEFAULT_MENU_IMAGE_URL, DEFAULT_MENU_AUDIO_URL, isMenuImageEnabled, isMenuAudioEnabled } from '../lib/bot-settings.js';
import { t as tr, categoryTitle, localizedDescription, getBotLanguage } from '../lib/i18n.js';
import { applyBotFont, transformBotText, getCurrentFont } from '../lib/font-transformer.js';

// Menu media is stored on Catbox and fetched once per URL. Preloading at bot
// startup keeps .menu from waiting on a cold remote image/audio request.
let menuImageBuffer = null;
let menuImageUrl = '';
let menuAudioBuffer = null;
let menuAudioUrl = '';
let menuAssetsPreloadPromise = null;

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
  if (!menuAssetsPreloadPromise) {
    menuAssetsPreloadPromise = Promise.all([resolveMenuImageBuffer(), resolveMenuAudioBuffer()])
      .catch(error => console.warn('[menu] preload failed:', error.message))
      .finally(() => { menuAssetsPreloadPromise = null; });
  }
  return menuAssetsPreloadPromise;
}

// ── Local fallback media ──────────────────────────────────────────────────────
// If Catbox is down/slow, .menu must STILL appear. The repo ships local
// copies in assets/ — load them lazily so the menu works 100% offline too.
const ASSETS_DIR = join(process.cwd(), 'assets');
let localImageBuffer = null;
let localImageTried = false;
let localAudioBuffer = null;
let localAudioTried = false;

function loadLocalImage() {
  if (localImageTried) return localImageBuffer;
  localImageTried = true;
  for (const name of ['menu.jpg', 'menu.png']) {
    try {
      const p = join(ASSETS_DIR, name);
      if (existsSync(p)) { localImageBuffer = readFileSync(p); break; }
    } catch {}
  }
  return localImageBuffer;
}

function loadLocalAudio() {
  if (localAudioTried) return localAudioBuffer;
  localAudioTried = true;
  try {
    const p = join(ASSETS_DIR, 'menu.mp3');
    if (existsSync(p)) localAudioBuffer = readFileSync(p);
  } catch {}
  return localAudioBuffer;
}

// ── Instant menu media (local-first) ──────────────────────────────────────────
// .menu must arrive as ONE message (image + commands caption) immediately.
// The local assets/ files are already on disk — zero network wait. The
// Catbox URL is only fetched in the background to refresh the cache for
// next time; it NEVER blocks the current .menu.
// The picture is shrunk once (800px/156KB → 400px/~50KB, ~20ms) so the
// WhatsApp upload finishes in a few hundred ms instead of ~2s — the
// menu picture, its caption and the music all land together.
let fastMenuImageBuffer = null;
let fastMenuImageSource = null;

async function getFastMenuImage() {
  const source = (menuImageBuffer?.length && menuImageUrl === (getBotImageUrl() || DEFAULT_MENU_IMAGE_URL))
    ? menuImageBuffer
    : loadLocalImage();
  if (!source?.length) return null;
  if (fastMenuImageBuffer && fastMenuImageSource === source) return fastMenuImageBuffer;
  try {
    const small = await sharp(source)
      .resize(400, 400, { fit: 'cover' })
      .jpeg({ quality: 72, progressive: true })
      .toBuffer();
    if (small?.length) {
      fastMenuImageBuffer = small;
      fastMenuImageSource = source;
      return small;
    }
  } catch (error) {
    console.warn('[menu] image shrink failed, using original:', error.message);
  }
  return source;
}

function instantMenuAudio() {
  // Custom song set via .setbotsong lives on Catbox — use the cached copy
  // if we have it; otherwise fall through to the local default song so
  // .menu still plays music instantly, then refresh in background.
  const customUrl = getBotSongUrl();
  if (customUrl && menuAudioBuffer?.length && menuAudioUrl === customUrl) return menuAudioBuffer;
  return loadLocalAudio() || menuAudioBuffer || null;
}

function refreshMenuMediaInBackground() {
  // Fire-and-forget: downloads the Catbox image/song into cache for the
  // NEXT .menu. Errors are swallowed — local assets already covered us.
  void resolveMenuImageBuffer().catch(() => {});
  void resolveMenuAudioBuffer().catch(() => {});
}

function buildHelp({ prefix, target }) {
  const lang = getBotLanguage();
  if (!target) {
    const categories = [...new Set(commandRegistry.map(c => c.category))];
    const sections = categories.map(category => {
      const cmds = commandRegistry.filter(c => c.category === category);
      const lines = cmds.map(c => `│➽ ${prefix}${c.name}`).join('\n');
      return `╭▣ ${categoryTitle(category, lang)} ▣\n${lines}\n╰────────────────◇`;
    }).join('\n\n');
    return `╔▣ ${getBotName()} ▣
┃
┃👑╔◉ ${tr('helpMenu', lang)}
┃💎╏ ${tr('commands', lang)} : ${commandRegistry.length}
┃🔖╏ ${tr('prefix', lang)}: [ ${prefix} ]
┃
╰◇ *${tr('commandCategories', lang)}* ◇✤

${sections}

╭▣ 💡 ${tr('howToUse', lang)} ▣
│➽ ${prefix}help <command>
│   ${tr('exampleHelp', lang)}: ${prefix}help kick
╰────────────────◇

© *${getBotDesc()}*`;
  }
  const entry = commandRegistry.find(c => c.name === target);
  if (!entry) return `❌ ${prefix}${target} ${tr('notImplemented', lang)}\n\n${tr('typeHelp', lang)} ${prefix}help ${tr('toSeeCommands', lang)}`;
  const desc = localizedDescription(entry.name, lang) || entry.description;
  return `╭━━〔 👑 ${getBotName()} 〕━━╮
┃
┃ ⚙️ ${tr('command', lang)} : ${prefix}${entry.name}
┃ 📂 ${tr('category', lang)}: ${categoryTitle(entry.category, lang)}
┃
┃ 📝 ${tr('description', lang)}:
┃ ${desc}
┃
┃ 💡 ${tr('usage', lang)}:
┃ ${entry.usage}
┃
╰━━━━━━━━━━━━━━━━━━━━╯

${tr('typeHelp', lang)} ${prefix}help ${tr('toSeeCommands', lang)}`;
}

const knownGroupJids = new Set();
export function getKnownGroupJids() { return [...knownGroupJids]; }
export function noteGroupJid(jid) { if (jid?.endsWith('@g.us')) knownGroupJids.add(jid); }

export function createMessageHandler({ sock, startedAt, mode: bootMode, prefix: bootPrefix, ownerNumber: bootOwnerNumber }) {
  return async function handleMessage(event) {
    if (event.type && event.type !== 'notify') return;
    for (const msg of event.messages ?? []) {
      const jid = msg.key.remoteJid;
      if (jid?.endsWith('@g.us')) knownGroupJids.add(jid);
      if (!msg.message) continue;
      const settings = getOwnerSettings();
      const prefix = getEffectivePrefix(bootPrefix);
      const mode = settings.mode === 'private' ? 'Private' : 'Public';
      // Resolve the owner number LIVE on every message. The value captured
      // at boot is '' whenever .env had no OWNER_NUMBER yet (fresh pairing),
      // which made .menu/owner checks fail until a manual restart. Live
      // resolution (boot value → linked sock.user.id → .env) fixes that.
      let ownerNumber = bootOwnerNumber || '';
      if (!ownerNumber) {
        const linked = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        if (/^\d{8,15}$/.test(linked)) ownerNumber = linked;
      }
      // Cache for antidelete + auto features run even for status/messages
      // that are not commands (status@broadcast included for auto-view/react).
      try { cacheMessageForAntidelete(msg); } catch (error) { console.error('[antidelete-cache]', error.message); }
      // Cache + pre-download view-once media while its URL is fresh (.vv).
      try { cacheViewOnceMessage(sock, msg); } catch (error) { console.error('[viewonce-cache]', error.message); }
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
      // Arabic/Somali command aliases: the canonical names (.menu, .help...)
      // always work, and typing the localized name works too.
      const COMMAND_ALIASES = {
        'القائمة': 'menu', 'مساعدة': 'help', 'حالة': 'alive', 'بينغ': 'ping',
        'إعدادات': 'botsettings', 'اللغة': 'setlanguage', 'خط': 'setbotfont',
        'المالك': 'owner', 'وقتالتشغيل': 'runtime',
        'caawin': 'help', 'xaalad': 'alive', 'luuqad': 'setlanguage', 'settings-ka': 'botsettings',
      };
      const rawLower = rawCommand?.toLowerCase();
      const command = COMMAND_ALIASES[rawLower] || rawLower;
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
              // "Loading..." first — exactly as before. Then ONE menu
              // moment: picture + full commands caption AND the music
              // are sent together (in parallel, small 400px picture) so
              // they all arrive at the same time, fast.
              await reply(tr('loading')).catch(error => console.warn('[menu] Loading... send failed:', error.message));
              let menuText = '';
              try {
                menuText = buildMenu({
                  jid: msg.key.participant || jid,
                  startedAt,
                  mode,
                  prefix,
                  ownerNumber,
                  ownerName: sock.user?.name || sock.user?.verifiedName,
                  speedMs: Date.now() - menuStartedAt,
                });
              } catch (error) {
                console.error('[menu] buildMenu failed:', error.message);
                menuText = `👑 ${getBotName()}\n\n✅ ${tr('online')} — ${tr('typeHelp')} ${prefix}help ${tr('toSeeCommands')}`;
              }
              // Picture + caption and music TOGETHER (parallel sends).
              // Picture is the small 400px local/custom image, so the
              // upload is fast and both land at the same moment.
              const menuImagePromise = (async () => {
                if (!isMenuImageEnabled()) { await reply(menuText).catch(e => console.error('[menu] text send failed:', e.message)); return; }
                const menuImage = await getFastMenuImage().catch(() => null);
                if (menuImage?.length) {
                  try {
                    await sendFont(jid, { image: menuImage, caption: menuText }, { quoted: msg });
                    return;
                  } catch (error) {
                    console.warn('[menu] image send failed, falling back to text:', error.message);
                  }
                }
                await reply(menuText).catch(e => console.error('[menu] text send failed:', e.message));
              })();
              const menuAudioPromise = (async () => {
                try {
                  if (!isMenuAudioEnabled()) return;
                  const menuAudio = instantMenuAudio();
                  if (menuAudio?.length) {
                    await sock.sendMessage(jid, {
                      audio: menuAudio,
                      mimetype: 'audio/mpeg',
                      fileName: `${getBotName()} - Menu Music.mp3`,
                    }, { quoted: msg });
                  }
                } catch (error) {
                  console.warn('[menu] audio send failed:', error.message);
                }
              })();
              await Promise.allSettled([menuImagePromise, menuAudioPromise]);
              // Refresh Catbox cache in the background for next time —
              // never blocks this .menu.
              refreshMenuMediaInBackground();
            }
            break;
          case 'help': {
            const target = args[0]?.toLowerCase();
            const helpText = buildHelp({ prefix, target });
            // Bare .help (full list): picture + caption together, fast —
            // same as .menu. .help <command> details stay plain text.
            if (!target) {
              const helpImage = isMenuImageEnabled() ? await getFastMenuImage().catch(() => null) : null;
              if (helpImage?.length) {
                try {
                  await sendFont(jid, { image: helpImage, caption: helpText }, { quoted: msg });
                } catch (error) {
                  console.warn('[help] image send failed, falling back to text:', error.message);
                  await reply(helpText).catch(e => console.error('[help] text send failed:', e.message));
                }
              } else {
                await reply(helpText).catch(error => console.error('[help] text send failed:', error.message));
              }
              refreshMenuMediaInBackground();
            } else {
              await reply(helpText).catch(error => console.error('[help] text send failed:', error.message));
            }
            break;
          }
          case 'ping':
            await reply(`🏓 ${tr('pong')} ${getBotName()}\n⏱️ ${tr('runtime')}: ${formatRuntime((Date.now() - startedAt) / 1000)}`);
            break;
          case 'alive':
            await reply(`╭━━〔 👑 ${getBotName()} 〕━━╮\n┃ 🚀 ${tr('online')}: ✅\n┃ ⚙️ ${tr('mode')}: ${mode === 'Private' ? tr('privateMode') : tr('publicMode')}\n┃ ⏱️ ${tr('runtime')}: ${formatRuntime((Date.now() - startedAt) / 1000)}\n╰━━━━━━━━━━━━━━━━━━━━╯`);
            break;
          case 'runtime':
            await reply(`⏱️ ${getBotName()} ${tr('runtime')}: ${formatRuntime((Date.now() - startedAt) / 1000)}`);
            break;
          case 'owner':
            {
              // Prefer the configured OWNER_NUMBER; fall back to the
              // linked WhatsApp number (sock.user.id) so .owner always
              // works after pairing-code linking, even if .env was empty.
              const linkedNumber = String(sock.user?.id || '').split('@')[0].split(':')[0].replace(/\D/g, '');
              const shownOwner = ownerNumber || (/^\d{8,15}$/.test(linkedNumber) ? linkedNumber : '');
              await reply(shownOwner ? `👑 ${getBotName()} Owner: +${shownOwner}` : tr('notConfigured') + ' — OWNER_NUMBER (.env)');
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
          case 'setlanguage':
          case 'botsettings':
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
        await reply(tr('errorOccurred')).catch(() => {});
      }
    }
  };
}
