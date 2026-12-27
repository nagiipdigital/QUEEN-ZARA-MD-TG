import { knightJson, apiErrorReply, react, buildCaption } from './ai.js';

// ── QUEEN ZARA MD · STALK ───────────────────────────────────────────────────
//   .ttstalk <username>   -> TikTok profile (avatar, followers, likes, videos)
//   .igstalk <username>   -> Instagram profile (avatar, followers, posts)
//   .ghstalk <username>   -> GitHub profile (avatar, followers, repos)
// A full profile URL also works (the username is extracted from it).
// Powered by KnightBot API (https://knightbotapi.stream/docs).

export const stalkCommandDefinitions = [
  { name: 'ttstalk', usage: '.ttstalk <tiktok username or url>', description: 'Show a TikTok profile: avatar, followers, following, likes and videos. Example: .ttstalk khaby.lame', category: 'STALK' },
  { name: 'igstalk', usage: '.igstalk <instagram username or url>', description: 'Show an Instagram profile: avatar, followers, following and posts. Example: .igstalk instagram', category: 'STALK' },
  { name: 'ghstalk', usage: '.ghstalk <github username or url>', description: 'Show a GitHub profile: avatar, followers, repositories and recent repos. Example: .ghstalk torvalds', category: 'STALK' },
];

const STALK_COMMANDS = new Set(stalkCommandDefinitions.map(c => c.name));
export function isStalkCommand(command) { return STALK_COMMANDS.has(command); }

const PLATFORMS = {
  ttstalk: {
    path: '/api/stalk/tiktok',
    emoji: '🎵',
    label: 'TIKTOK STALK',
    example: '.ttstalk khaby.lame',
    hint: 'Give a TikTok username (without or with @) or a profile URL.',
  },
  igstalk: {
    path: '/api/stalk/instagram',
    emoji: '📸',
    label: 'INSTAGRAM STALK',
    example: '.igstalk instagram',
    hint: 'Give an Instagram username (without @) or a profile URL.',
  },
  ghstalk: {
    path: '/api/stalk/github',
    emoji: '🐙',
    label: 'GITHUB STALK',
    example: '.ghstalk torvalds',
    hint: 'Give a GitHub username or a profile URL.',
  },
};

// Accept a bare username, @username, or a full profile URL.
export function cleanStalkUsername(raw) {
  let text = String(raw || '').trim();
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length) text = parts[parts.length - 1];
    } catch {}
  }
  text = text.replace(/^@+/, '').split(/[?#/]/)[0].trim();
  return text;
}

function formatCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function shortText(text, max = 300) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function boolRow(icon, label, value) {
  if (value === true) return { icon, label, value: 'Yes ✅' };
  if (value === false) return { icon, label, value: 'No' };
  return null;
}

function countRow(icon, label, value) {
  const formatted = formatCount(value);
  return formatted ? { icon, label, value: formatted } : null;
}

function rowsOf(...candidates) {
  return candidates.filter(Boolean);
}

function buildRows(command, r) {
  if (command === 'ttstalk') {
    return rowsOf(
      r.nickname ? { icon: '🏷️', label: 'Nickname', value: shortText(r.nickname, 100) } : null,
      countRow('👥', 'Followers', r.followers),
      countRow('➡️', 'Following', r.following),
      countRow('❤️', 'Likes', r.likes),
      countRow('🎬', 'Videos', r.videos),
      boolRow('✔️', 'Verified', r.verified),
      boolRow('🔒', 'Private', r.private),
      r.region ? { icon: '🌍', label: 'Region', value: String(r.region) } : null,
      r.bio ? { icon: '📝', label: 'Bio', value: shortText(r.bio) } : null,
      r.url ? { icon: '🔗', label: 'Profile', value: r.url } : null,
    );
  }
  if (command === 'igstalk') {
    return rowsOf(
      r.fullName || r.name ? { icon: '🏷️', label: 'Name', value: shortText(r.fullName || r.name, 100) } : null,
      countRow('👥', 'Followers', r.followers),
      countRow('➡️', 'Following', r.following),
      countRow('🖼️', 'Posts', r.posts ?? r.mediaCount ?? r.postCount),
      boolRow('✔️', 'Verified', r.verified),
      boolRow('🔒', 'Private', r.isPrivate ?? r.private),
      r.bio ? { icon: '📝', label: 'Bio', value: shortText(r.bio) } : null,
      r.url ? { icon: '🔗', label: 'Profile', value: r.url } : null,
    );
  }
  // ghstalk
  return rowsOf(
    r.name ? { icon: '🏷️', label: 'Name', value: shortText(r.name, 100) } : null,
    r.type ? { icon: '👤', label: 'Type', value: String(r.type) } : null,
    countRow('👥', 'Followers', r.followers),
    countRow('➡️', 'Following', r.following),
    countRow('📦', 'Public repos', r.publicRepos),
    countRow('📄', 'Public gists', r.publicGists),
    r.company ? { icon: '🏢', label: 'Company', value: shortText(r.company, 100) } : null,
    r.location ? { icon: '📍', label: 'Location', value: shortText(r.location, 100) } : null,
    r.blog ? { icon: '🌐', label: 'Website', value: String(r.blog) } : null,
    r.twitter ? { icon: '🐦', label: 'Twitter', value: String(r.twitter) } : null,
    r.createdAt ? { icon: '📅', label: 'Joined', value: String(r.createdAt).slice(0, 10) } : null,
    r.bio ? { icon: '📝', label: 'Bio', value: shortText(r.bio) } : null,
    r.url ? { icon: '🔗', label: 'Profile', value: r.url } : null,
  );
}

function recentReposText(repos) {
  if (!Array.isArray(repos) || !repos.length) return '';
  const lines = repos.slice(0, 5).map(repo => {
    const stars = formatCount(repo?.stars);
    const lang = repo?.language ? ` · ${repo.language}` : '';
    const desc = repo?.description ? ` — ${shortText(repo.description, 80)}` : '';
    return `• ${repo?.name || 'repo'}${stars ? ` ⭐${stars}` : ''}${lang}${desc}`;
  });
  return `\n\n📦 *Recent repos:*\n${lines.join('\n')}`;
}

async function stalkCommand({ sock, msg, command, args, reply }) {
  const platform = PLATFORMS[command];
  const username = cleanStalkUsername((args || []).join(' ').trim());
  if (!username) {
    await reply(`${platform.emoji} *${platform.label}*\n\n${platform.hint}\n\nExample:\n${platform.example}`);
    return;
  }
  await react(sock, msg, platform.emoji);
  try {
    const r = await knightJson(platform.path, { username });
    if (!r || typeof r !== 'object') throw new Error('The API returned an empty profile.');
    const displayName = r.name || r.nickname || r.fullName || r.username || username;
    const caption = buildCaption({
      emoji: platform.emoji,
      platform: platform.label,
      title: `@${r.username || username} — ${displayName}`,
      rows: buildRows(command, r),
    }) + recentReposText(r.recentRepos);
    const avatar = r.avatar || r.profilePic || r.profilePicture || r.avatarUrl;
    if (avatar) {
      await sock.sendMessage(msg.key.remoteJid, { image: { url: avatar }, caption, mimetype: 'image/jpeg' }, { quoted: msg })
        .catch(async () => { await sock.sendMessage(msg.key.remoteJid, { image: { url: avatar }, caption }); });
    } else {
      await reply(caption);
    }
  } catch (error) {
    console.error(`[stalk:${command}]`, error.message);
    if (/blocked|not found|no such|does not exist|invalid username/i.test(error.message || '')) {
      await reply(`❌ Could not find that profile.\n\n• Check the username and try again\n• Private accounts may not be available\n\nExample: ${platform.example}`);
      return;
    }
    await reply(apiErrorReply(command, error));
  }
}

// ── dispatcher ───────────────────────────────────────────────────────────────

export async function executeStalkCommand({ sock, msg, command, args, reply }) {
  if (STALK_COMMANDS.has(command)) return stalkCommand({ sock, msg, command, args, reply });
  await reply(`❌ Unknown stalk command: .${command}`);
}
