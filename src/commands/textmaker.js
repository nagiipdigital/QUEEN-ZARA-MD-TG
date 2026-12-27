import mumaker from 'mumaker';

// ── QUEEN ZARA MD · TEXTMAKER COMMANDS ──────────────────────────────────────
// .metallic .ice .snow .impressive .matrix .light .neon .devil .purple
// .thunder .leaves .1917 .arena .hacker .sand .blackpink .glitch .fire
// Usage: .<effect> <text>   e.g. .neon Nagiip Star
// Powered by mumaker (ephoto360) — same API as the owner's supplied code,
// adapted to this bot's ESM handler style ({ sock, msg, args, reply }).

const EFFECTS = {
  metallic: 'https://en.ephoto360.com/impressive-decorative-3d-metal-text-effect-798.html',
  ice: 'https://en.ephoto360.com/ice-text-effect-online-101.html',
  snow: 'https://en.ephoto360.com/create-a-snow-3d-text-effect-free-online-621.html',
  impressive: 'https://en.ephoto360.com/create-3d-colorful-paint-text-effect-online-801.html',
  matrix: 'https://en.ephoto360.com/matrix-text-effect-154.html',
  light: 'https://en.ephoto360.com/light-text-effect-futuristic-technology-style-648.html',
  neon: 'https://en.ephoto360.com/create-colorful-neon-light-text-effects-online-797.html',
  devil: 'https://en.ephoto360.com/neon-devil-wings-text-effect-online-683.html',
  purple: 'https://en.ephoto360.com/purple-text-effect-online-100.html',
  thunder: 'https://en.ephoto360.com/thunder-text-effect-online-97.html',
  leaves: 'https://en.ephoto360.com/green-brush-text-effect-typography-maker-online-153.html',
  '1917': 'https://en.ephoto360.com/1917-style-text-effect-523.html',
  arena: 'https://en.ephoto360.com/create-cover-arena-of-valor-by-mastering-360.html',
  hacker: 'https://en.ephoto360.com/create-anonymous-hacker-avatars-cyan-neon-677.html',
  sand: 'https://en.ephoto360.com/write-names-and-messages-on-the-sand-online-582.html',
  blackpink: 'https://en.ephoto360.com/create-a-blackpink-style-logo-with-members-signatures-810.html',
  glitch: 'https://en.ephoto360.com/create-digital-glitch-text-effects-online-767.html',
  fire: 'https://en.ephoto360.com/flame-lettering-effect-372.html',
};

const LABELS = {
  metallic: 'Metallic',
  ice: 'Ice',
  snow: 'Snow',
  impressive: 'Impressive',
  matrix: 'Matrix',
  light: 'Light',
  neon: 'Neon',
  devil: 'Devil',
  purple: 'Purple',
  thunder: 'Thunder',
  leaves: 'Leaves',
  '1917': '1917 Style',
  arena: 'Arena',
  hacker: 'Hacker',
  sand: 'Sand',
  blackpink: 'Blackpink',
  glitch: 'Glitch',
  fire: 'Fire',
};

export const textmakerCommandDefinitions = Object.entries(EFFECTS).map(([name, url]) => ({
  name,
  usage: `.${name} <text>`,
  description: `Create a ${LABELS[name]} text-effect image from your text. Example: .${name} Nagiip`,
  category: 'TEXTMAKER',
}));

const TEXTMAKER_COMMANDS = new Set(Object.keys(EFFECTS));
export function isTextmakerCommand(command) { return TEXTMAKER_COMMANDS.has(command); }

async function react(sock, msg, emoji) {
  await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } }).catch(() => {});
}

async function textmakerCommand({ sock, msg, command, args, reply }) {
  const jid = msg.key.remoteJid;
  const text = (args || []).join(' ').trim();
  if (!text) {
    await reply(`🔤 *Text Maker — ${LABELS[command] || command}*\n\nPlease provide text to generate.\n\nExample: .${command} Nagiip\n\nEffects: metallic, ice, snow, impressive, matrix, light, neon, devil, purple, thunder, leaves, 1917, arena, hacker, sand, blackpink, glitch, fire`);
    return;
  }
  const url = EFFECTS[command];
  if (!url) {
    await reply('❌ Invalid text generator type.');
    return;
  }

  await react(sock, msg, '🔤');
  try {
    const result = await mumaker.ephoto(url, text);
    const imageUrl = result?.image || result?.url || result?.result?.image;
    if (!imageUrl || typeof imageUrl !== 'string') {
      throw new Error('No image URL received from the generator. The service may be busy — please try again in a few seconds.');
    }
    await sock.sendMessage(jid, {
      image: { url: imageUrl },
      caption: `🔤 *${LABELS[command]}* — "${text}"\n\n👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑`,
    }, { quoted: msg });
  } catch (error) {
    console.error(`[textmaker:${command}]`, error.message);
    await reply(`❌ Could not generate the ${LABELS[command] || command} text effect.\n\nReason: ${error.message}\n\n💡 Try again in a few seconds, or use shorter text.`);
  }
}

export async function executeTextmakerCommand(ctx) {
  return textmakerCommand(ctx);
}
