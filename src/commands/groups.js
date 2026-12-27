import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { getBotName } from '../lib/bot-settings.js';
import {
  addGroupWarning,
  banGroupMember,
  clearGroupWarnings,
  getGroupSettings,
  getGroupWarnings,
  isGroupMemberBanned,
  updateGroupSettings,
} from '../lib/group-state.js';
import { userNumber, displayUser, realPhoneNumber, cleanDisplayName } from '../lib/format.js';
import { parseScheduleDateTime, getGroupSchedule, setGroupSchedule, formatZoned, formatCountdown, scheduleUsage, SCHEDULE_TIME_ZONE } from '../lib/schedule.js';
import { askKnightAi, buildAiChatPrompt, pushAiHistory, chunkText } from './ai.js';

const definitions = [
  ['groupinfo', '.groupinfo', 'Show information about this group.'],
  ['groupid', '.groupid', 'Show the WhatsApp JID for this group.'],
  ['staff', '.staff', 'Show the group admins list with mentions and the group profile picture.'],
  ['admins', '.admins', 'Show the group admins list (alias for .staff).'],
  ['link', '.link', 'Show the group invite link.'],
  ['resetlink', '.resetlink', 'Revoke the old group invite link and create a new one.'],
  ['kick', '.kick @member', 'Remove a mentioned or replied-to member.'],
  ['ban', '.ban @member', 'Ban and remove a member; they will be removed if they rejoin.'],
  ['add', '.add <international-number>', 'Add a member or send them a group invitation.'],
  ['promote', '.promote @member', 'Promote a member to group admin.'],
  ['demote', '.demote @member', 'Remove a member’s group admin role.'],
  ['mute', '.mute', 'Set the group to admins-only messaging.'],
  ['unmute', '.unmute', 'Allow all group members to send messages.'],
  ['close', '.close', 'Set the group to admins-only messaging.'],
  ['open', '.open', 'Allow all group members to send messages.'],
  ['closeat', '.closeat <year> <month> <day> <hour> <minute> <second>', 'Schedule the group to close automatically at a given date/time (Africa/Mogadishu). No args shows the current schedule.'],
  ['openat', '.openat <year> <month> <day> <hour> <minute> <second>', 'Schedule the group to open automatically at a given date/time (Africa/Mogadishu). No args shows the current schedule.'],
  ['delete', '.delete (reply to a message)', 'Delete a replied-to group message.'],
  ['clear', '.clear [@member] or reply to a message', 'Clear a member’s warnings or delete a replied-to message.'],
  ['warn', '.warn @member [reason]', 'Add a warning to a group member.'],
  ['warnings', '.warnings @member', 'Show a member’s warning count and reasons.'],
  ['antilink', '.antilink on|off|delete|warn|kick', 'Configure link filtering and its moderation action.'],
  ['antibadword', '.antibadword on|off|delete|warn|kick|add|remove [word]', 'Configure prohibited-word filtering and its action; manage words.'],
  ['antitag', '.antitag on|off|delete|warn|kick', 'Configure mass-mention filtering and its action.'],
  ['antisticker', '.antisticker on|off|delete|warn|kick', 'Configure sticker filtering and its action.'],
  ['antibot', '.antibot on|off|delete|warn|kick', 'Block bot commands from non-admins; admins and owner are exempt.'],
  ['antiforward', '.antiforward on|off|delete|warn|kick', 'Configure forwarded-message filtering and its action.'],
  ['tag', '.tag @member [message]', 'Mention the selected member(s).'],
  ['tagall', '.tagall [message]', 'Mention all group members with a visible list.'],
  ['tagnotadmin', '.tagnotadmin [message]', 'Mention all members who are not admins.'],
  ['hidetag', '.hidetag [message]', 'Mention all group members without listing their names.'],
  ['chatbot', '.chatbot on|off', 'Toggle AI chatbot replies (KnightBot AI) when the bot is mentioned or replied to in this group.'],
  ['welcome', '.welcome on|off', 'Toggle welcome cards. Customize with .setwelcome; restore using .resetwelcome.'],
  ['setwelcome', '.setwelcome <template>', 'Set a welcome template. Tokens: {profilepicture}, {username}, {date}, {datetime}, {groupname}, {groupmembers}.'],
  ['resetwelcome', '.resetwelcome', 'Restore the modern default welcome card.'],
  ['goodbye', '.goodbye on|off', 'Toggle goodbye cards. Customize with .setgoodbye; restore using .resetgoodbye.'],
  ['setgoodbye', '.setgoodbye <template>', 'Set a goodbye template. Tokens: {profilepicture}, {username}, {date}, {datetime}, {groupname}, {groupmembers}.'],
  ['resetgoodbye', '.resetgoodbye', 'Restore the modern default goodbye card.'],
  ['setgdesc', '.setgdesc <description>', 'Change the group description.'],
  ['setgname', '.setgname <new name>', 'Change the group name.'],
  ['setgroupname', '.setgroupname <new name>', 'Change the group name.'],
  ['setgpp', '.setgpp (attach or reply to an image)', 'Set the group profile picture from an image.'],
  ['getgroupp', '.getgroupp', 'Show the group profile picture.'],
  ['approveall', '.approveall [except <number>,<number>]', 'Approve all pending group join requests. With "except", everyone except the listed number(s) is approved. Numbers separated by commas. Example: .approveall except 252612345678,252698765432'],
  ['disapproveall', '.disapproveall [except <number>,<number>]', 'Reject all pending group join requests. With "except", everyone except the listed number(s) is rejected. Numbers separated by commas. Example: .disapproveall except 252612345678,252698765432'],
  ['approveone', '.approveone [number]', 'Approve ONLY ONE pending join request when many people requested. With a number it approves that person; without a number it approves the first pending request only. Example: .approveone 252612345678'],
  ['disapproveone', '.disapproveone [number]', 'Reject ONLY ONE pending join request when many people requested. With a number it rejects that person; without a number it rejects the first pending request only. Example: .disapproveone 252612345678'],
  ['listallmembers', '.listallmembers', 'List all members of this group with names/numbers, roles and total count.'],
];

export const groupCommandDefinitions = definitions.map(([name, usage, description]) => ({
  name,
  usage,
  description,
  category: 'ADMIN COMMANDS',
}));
const commandNames = new Set(definitions.map(([name]) => name));
const phonePattern = /^\+?[1-9]\d{7,14}$/;
const badWordDefaults = ['fuck', 'shit', 'bitch', 'asshole'];
const safeActions = new Set(['delete', 'warn', 'kick']);
const bulkCooldowns = new Map();
const moderationWindows = new Map();
const noticeCooldowns = new Map();
const defaultWelcome = '✨ Welcome to {groupname}, {username}!\n📅 Joined: {datetime}\n👥 Members: {groupmembers}\n\nPlease read the group rules and enjoy your stay!';
const defaultGoodbye = '👋 {username} has left {groupname}.\n📅 {datetime}\n👥 Members: {groupmembers}';

function allowCooldown(map, key, durationMs) {
  const now = Date.now();
  const until = map.get(key) || 0;
  if (until > now) return false;
  map.set(key, now + durationMs);
  if (map.size > 2000) for (const [entry, expiry] of map) if (expiry < now) map.delete(entry);
  return true;
}

function renderTemplate(template, { username, groupname, groupmembers, joinedAt = new Date() }) {
  const date = joinedAt.toLocaleDateString('en-GB', { timeZone: 'Africa/Mogadishu', day: '2-digit', month: 'long', year: 'numeric' });
  const datetime = joinedAt.toLocaleString('en-GB', { timeZone: 'Africa/Mogadishu', dateStyle: 'medium', timeStyle: 'short' });
  return template.replace(/\{(username|date|datetime|groupname|groupmembers|membercount)\}/gi, (_, token) => ({
    username, date, datetime, groupname, groupmembers: String(groupmembers), membercount: String(groupmembers),
  })[token.toLowerCase()] ?? '').replace(/\{profilepicture\}/gi, '').trim();
}

export function isGroupCommand(command) {
  return commandNames.has(command);
}

function identities(...values) {
  return new Set(values.filter(Boolean).flatMap(value => {
    const raw = String(value);
    const user = raw.split('@')[0].split(':')[0];
    return [raw, user];
  }));
}

function sameParticipant(participant, idSet) {
  return [...identities(participant?.id, participant?.lid, participant?.phoneNumber, participant?.jid)]
    .some(value => idSet.has(value));
}

function messageContext(msg) {
  return msg.message?.extendedTextMessage?.contextInfo
    || msg.message?.imageMessage?.contextInfo
    || msg.message?.videoMessage?.contextInfo
    || msg.message?.documentMessage?.contextInfo
    || msg.message?.stickerMessage?.contextInfo
    || {};
}

function getTarget(msg) {
  const context = messageContext(msg);
  return context.mentionedJid?.[0] || context.participant || context.participantAlt || null;
}

function isAdminParticipant(participant) {
  return ['admin', 'superadmin'].includes(String(participant?.admin || '').toLowerCase());
}

async function requireBotAdmin({ botIsAdmin, reply }) {
  if (!botIsAdmin) {
    await reply(`${getBotName()} must be a group admin to perform this action.`);
    return false;
  }
  return true;
}

function getQuotedKey(msg, groupJid, sock) {
  const ctx = messageContext(msg);
  if (!ctx.stanzaId) return null;
  const participant = ctx.participant || ctx.participantAlt;
  const botIds = identities(sock.user?.id, sock.user?.lid, sock.user?.phoneNumber);
  const fromMe = participant ? [...identities(participant)].some(id => botIds.has(id)) : false;
  return {
    remoteJid: groupJid,
    id: ctx.stanzaId,
    participant,
    fromMe,
  };
}

async function getImageBuffer(msg) {
  const context = messageContext(msg);
  const image = msg.message?.imageMessage || context.quotedMessage?.imageMessage;
  if (!image) return null;
  const stream = await downloadContentFromMessage(image, 'image');
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function toggleValue(args, current) {
  const value = args[0]?.toLowerCase();
  if (['on', 'enable', 'enabled'].includes(value)) return true;
  if (['off', 'disable', 'disabled'].includes(value)) return false;
  if (!value) return !current;
  return null;
}

async function setToggle({ groupJid, command, args, settings, reply, property = command }) {
  const enabled = toggleValue(args, settings[property]);
  if (enabled === null) {
    await reply(`Usage: .${command} on|off`);
    return;
  }
  updateGroupSettings(groupJid, { [property]: enabled });
  await reply(`✅ ${command} is now ${enabled ? 'enabled' : 'disabled'} for this group.`);
}

function mentionsFrom(msg) {
  return messageContext(msg).mentionedJid || [];
}

async function participantLabel(sock, jidOrObj, opts = {}) {
  return displayUser(sock, jidOrObj, opts);
}

function successStatus(result) {
  return !result?.some(item => item.status && !['200', 'success'].includes(String(item.status).toLowerCase()));
}

function parseNumberList(raw = '') {
  // "252612345678, 252698765432" / "252612345678 252698765432" -> digits[]
  return String(raw).split(/[\s,;]+/).map(s => s.replace(/\D/g, '')).filter(s => /^\d{8,15}$/.test(s));
}
function pendingMatchesNumber(item, number) {
  const cands = [item?.jid, item?.id, item?.phoneNumber, item?.lid].filter(Boolean).map(String);
  return cands.some(c => c.split('@')[0].split(':')[0].replace(/\D/g, '') === number);
}
async function resolvePendingJids(sock, groupJid, pending, numbers) {
  // Resolve each requested number to the pending item's real JID (LID-safe:
  // match by number against phoneNumber/jid, keep the item's own JID for API).
  const out = [];
  const notFound = [];
  for (const num of numbers) {
    const item = pending.find(p => pendingMatchesNumber(p, num));
    if (item?.jid || item?.id) out.push(item.jid || item.id);
    else {
      // Fallback: LID->PN mapping may resolve a bare number's counterpart;
      // still report not-found so the admin sees exactly which failed.
      notFound.push(num);
    }
  }
  return { jids: [...new Set(out)], notFound };
}
async function buildMemberLines(sock, participants) {
  const lines = [];
  const mentions = [];
  for (let i = 0; i < participants.length; i++) {
    const part = participants[i];
    const role = String(part.admin || '').toLowerCase() === 'superadmin' ? ' 👑 Owner/Admin'
      : isAdminParticipant(part) ? ' 👮 Admin' : '';
    const label = await participantLabel(sock, part);
    lines.push(`${i + 1}. ${label}${role}`);
    const mj = part.phoneNumber || part.id;
    if (mj) mentions.push(mj);
  }
  return { lines, mentions };
}

export async function executeGroupCommand({ sock, msg, command, args, reply, ownerNumber, prefix = '.' }) {
  const prefixForUsage = prefix || '.';
  const groupJid = msg.key.remoteJid;
  if (!groupJid?.endsWith('@g.us')) {
    await reply('This command only works inside a WhatsApp group.');
    return;
  }

  const metadata = await sock.groupMetadata(groupJid);
  const settings = getGroupSettings(groupJid);
  const actorIds = identities(msg.key.participant, msg.key.participantAlt, msg.key.remoteJidAlt);
  const actor = metadata.participants?.find(participant => sameParticipant(participant, actorIds));
  const actorIsOwner = Boolean(msg.key.fromMe) || Boolean(ownerNumber && [...actorIds].some(id => id.split(':')[0].split('@')[0] === ownerNumber));
  const actorIsAdmin = actorIsOwner || isAdminParticipant(actor);
  const botIds = identities(sock.user?.id, sock.user?.lid, sock.user?.phoneNumber);
  const botParticipant = metadata.participants?.find(participant => sameParticipant(participant, botIds));
  const botIsAdmin = isAdminParticipant(botParticipant);

  if (command === 'groupinfo') {
    const ownerRaw = metadata.ownerPn || metadata.owner || '';
    const ownerName = cleanDisplayName(metadata.ownerName || '');
    const owner = ownerRaw ? `\n👑 Owner: ${ownerName ? `@${ownerName} (+${String(ownerRaw).split('@')[0].split(':')[0]})` : (String(ownerRaw).endsWith('@s.whatsapp.net') ? `@${String(ownerRaw).split('@')[0].split(':')[0]}` : `@${ownerName || 'Unknown'}`)}` : '';
    const description = metadata.desc ? `\n📝 Description: ${metadata.desc}` : '';
    const adminParts = (metadata.participants || []).filter(isAdminParticipant).slice(0, 30);
    const admins = [];
    for (const p of adminParts) admins.push(`• ${await participantLabel(sock, p)}`);
    await reply(`╭━━〔 👥 GROUP INFO 〕━━╮\n┃ Name: ${metadata.subject || 'Unknown'}\n┃ Members: ${metadata.participants?.length ?? 0}${owner}${description}\n┃\n┃ 👮 ADMINS\n${admins.length ? admins.map(line => `┃ ${line}`).join('\n') : '┃ None listed'}\n╰━━━━━━━━━━━━━━━━━━━━╯`);
    return;
  }
  if (command === 'listallmembers') {
    const parts = metadata.participants || [];
    if (!parts.length) { await reply('👥 This group has no members listed.'); return; }
    const { lines, mentions } = await buildMemberLines(sock, parts);
    const header = `👥 *ALL MEMBERS* _${metadata.subject || 'Group'}_\n┃ Total: ${parts.length} member(s)\n┃ Admins: ${parts.filter(isAdminParticipant).length}\n╰━━━━━━━━━━━━━━━━━━━━╯\n\n`;
    // Chunk to stay under WhatsApp limits; mentions keep every name tappable.
    const chunks = [];
    let cur = '';
    for (const line of lines) {
      if ((cur + line + '\n').length > 3500) { chunks.push(cur); cur = ''; }
      cur += line + '\n';
    }
    if (cur) chunks.push(cur);
    for (let i = 0; i < chunks.length; i++) {
      const text = i === 0 ? header + chunks[i] : `👥 *ALL MEMBERS (${i + 1}/${chunks.length})*\n\n${chunks[i]}`;
      if (i === 0) await sock.sendMessage(groupJid, { text, mentions }, { quoted: msg }).catch(() => reply(text));
      else await sock.sendMessage(groupJid, { text }).catch(() => {});
    }
    return;
  }
  if (command === 'groupid') {
    await reply(`🆔 Group JID: ${groupJid}`);
    return;
  }
  if (command === 'getgroupp') {
    const url = await sock.profilePictureUrl(groupJid, 'image').catch(() => null);
    if (!url) return reply('This group has no visible profile picture.');
    await sock.sendMessage(groupJid, { image: { url }, caption: `🖼️ ${metadata.subject || 'Group'} profile picture` }, { quoted: msg });
    return;
  }

  if (command === 'staff' || command === 'admins') {
    const admins = (metadata.participants || []).filter(isAdminParticipant);
    const superadmin = admins.find(p => String(p.admin || '').toLowerCase() === 'superadmin');
    const ownerJid = metadata.owner || superadmin?.id || `${groupJid.split('-')[0]}@s.whatsapp.net`;
    const labels = [];
    for (const p of admins) labels.push(await participantLabel(sock, p));
    const list = admins.length
      ? labels.map((label, i) => `${i + 1}. ${label}`).join('\n▢ ')
      : 'No admins found';
    const text = `≡ *𝗚𝗥𝗢𝗨𝗣 𝗔𝗗𝗠𝗜𝗡𝗦* _${metadata.subject || 'Group'}_\n\n┌─⊷ *𝗔𝗗𝗠𝗜𝗡𝗦*\n▢ ${list}\n└───────────`;
    const mentions = [...new Set([...admins.map(p => p.id).filter(Boolean), ownerJid].filter(Boolean))];
    const pp = await sock.profilePictureUrl(groupJid, 'image').catch(() => null);
    if (pp) {
      await sock.sendMessage(groupJid, { image: { url: pp }, caption: text, mentions }, { quoted: msg });
    } else {
      await sock.sendMessage(groupJid, { text, mentions }, { quoted: msg });
    }
    return;
  }

  const toggleCommands = ['antilink', 'antibadword', 'antitag', 'antisticker', 'antibot', 'antiforward', 'welcome', 'goodbye', 'chatbot'];
  const ownerOrAdminOnly = !['groupinfo', 'groupid', 'getgroupp', 'staff', 'admins', 'listallmembers'].includes(command);
  if (ownerOrAdminOnly && !actorIsAdmin) {
    await reply('Only group admins or the bot owner can use this command.');
    return;
  }
  if (toggleCommands.includes(command)) {
    if (['antilink', 'antibadword', 'antitag', 'antisticker', 'antibot', 'antiforward'].includes(command)
      && !await requireBotAdmin({ botIsAdmin, reply })) return;
    if (command === 'antibadword') {
      const subcommand = args[0]?.toLowerCase();
      if (['add', 'remove'].includes(subcommand)) {
        const word = args.slice(1).join(' ').trim().toLowerCase();
        if (!word || word.length > 60) return reply('Usage: .antibadword add|remove <word>');
        const words = new Set(settings.badWords?.length ? settings.badWords : badWordDefaults);
        if (subcommand === 'add') words.add(word);
        else words.delete(word);
        updateGroupSettings(groupJid, { badWords: [...words] });
        return reply(`✅ Word ${subcommand === 'add' ? 'added to' : 'removed from'} the group filter.`);
      }
    }
    const requestedAction = args[0]?.toLowerCase();
    if (safeActions.has(requestedAction)) {
      updateGroupSettings(groupJid, { [command]: true, filterActions: { ...(settings.filterActions || {}), [command]: requestedAction } });
      return reply(`✅ ${command} is enabled with the “${requestedAction}” action. Warning mode deletes the message and escalates to a kick after 3 recorded warnings.`);
    }
    return setToggle({ groupJid, command, args, settings, reply });
  }

  if (['setwelcome', 'setgoodbye', 'resetwelcome', 'resetgoodbye'].includes(command)) {
    const isWelcome = command.toLowerCase().includes('welcome');
    const field = isWelcome ? 'welcomeTemplate' : 'goodbyeTemplate';
    if (command.startsWith('set')) {
      const template = args.join(' ').trim();
      if (!template) return reply(`Usage: .${command} <message>\nTokens: {profilepicture}, {username}, {date}, {datetime}, {groupname}, {groupmembers}`);
      if (template.length > 900) return reply('Template is too long. Keep it under 900 characters.');
      updateGroupSettings(groupJid, { [field]: template });
      return reply(`✅ ${isWelcome ? 'Welcome' : 'Goodbye'} template saved. Use .${isWelcome ? 'welcome' : 'goodbye'} on to enable it.`);
    }
    updateGroupSettings(groupJid, { [field]: '' });
    return reply(`✅ Default ${isWelcome ? 'welcome' : 'goodbye'} template restored.`);
  }

  const needsBotAdmin = [
    'ban', 'kick', 'add', 'promote', 'demote', 'mute', 'unmute', 'close', 'open', 'closeat', 'openat',
    'delete', 'clear', 'revoke', 'resetlink', 'setgname', 'setgroupname', 'setgdesc', 'setgpp',
    'approveall', 'disapproveall', 'approveone', 'disapproveone',
  ].includes(command);
  if (needsBotAdmin && !await requireBotAdmin({ botIsAdmin, reply })) return;

  switch (command) {
    case 'link':
    case 'revoke':
    case 'resetlink': {
      const code = command === 'link' ? await sock.groupInviteCode(groupJid) : await sock.groupRevokeInvite(groupJid);
      if (!code) return reply('WhatsApp did not return an invite code for this group.');
      await reply(command === 'link' ? `🔗 Group invite link:\nhttps://chat.whatsapp.com/${code}` : `✅ The old invite link was revoked.\n🔗 New link: https://chat.whatsapp.com/${code}`);
      break;
    }
    case 'kick':
    case 'ban':
    case 'promote':
    case 'demote': {
      const target = getTarget(msg);
      if (!target) return reply(`Mention or reply to a member. Usage: .${command} @member`);
      const targetParticipant = metadata.participants?.find(participant => sameParticipant(participant, identities(target)));
      const action = ['kick', 'ban'].includes(command) ? 'remove' : command;
      const result = await sock.groupParticipantsUpdate(groupJid, [target], action);
      if (!successStatus(result)) return reply(`WhatsApp could not ${command} that member. Confirm the target is in the group and try again.`);
      if (command === 'ban') {
        banGroupMember(groupJid, [target, targetParticipant?.id, targetParticipant?.lid, targetParticipant?.phoneNumber]);
      }
      await reply(command === 'ban' ? '⛔ Member banned and removed from the group.' : command === 'kick' ? '✅ Member removed from the group.' : `✅ Member ${command}d successfully.`);
      break;
    }
    case 'add': {
      const number = (args[0] || '').replace(/[\s()-]/g, '');
      if (!phonePattern.test(number)) return reply('Provide a valid international phone number. Example: .add 15551234567');
      const jid = `${number.replace(/^\+/, '')}@s.whatsapp.net`;
      if (isGroupMemberBanned(groupJid, jid)) return reply('That number is on this group’s ban list.');
      const result = await sock.groupParticipantsUpdate(groupJid, [jid], 'add');
      await reply(successStatus(result) ? '✅ Add request sent to WhatsApp. The member may need to accept the invitation.' : 'WhatsApp could not add that number. The person may need to join using the group invite link.');
      break;
    }
    case 'tag':
    case 'tagall':
    case 'tagnotadmin':
    case 'hidetag': {
      const all = metadata.participants || [];
      let members;
      if (command === 'tag') members = mentionsFrom(msg);
      else if (command === 'tagnotadmin') members = all.filter(p => !isAdminParticipant(p)).map(p => p.id).filter(Boolean);
      else members = all.map(p => p.id).filter(Boolean);
      if (!members.length) return reply(command === 'tag' ? 'Mention at least one group member. Usage: .tag @member' : 'There are no eligible members to mention.');
      if (['tagall', 'tagnotadmin', 'hidetag'].includes(command)) {
        const key = `${groupJid}:bulk-mention`;
        if (members.length > 25) return reply(`⛔ This group has ${members.length} eligible members. Bulk mentions are capped at 25 per message to reduce spam and account restrictions; use .tag for a smaller selection.`);
        if (!allowCooldown(bulkCooldowns, key, 60_000)) return reply('⏳ For group safety, bulk mentions are limited to once per minute.');
      }
      const text = args.join(' ').replace(/@\d+/g, '').trim() || '📢 Attention everyone';
      let names = '';
      if (command === 'tagall' || command === 'tag' || command === 'tagnotadmin') {
        const lines = [];
        for (const jid of members) {
          const part = all.find(p => sameParticipant(p, identities(jid)));
          lines.push(`• ${await participantLabel(sock, part || jid)}`);
        }
        names = `\n\n${lines.join('\n')}`;
      }
      await sock.sendMessage(groupJid, { text: `${text}${names}`, mentions: members }, { quoted: msg });
      break;
    }
    case 'mute':
    case 'close':
      await sock.groupSettingUpdate(groupJid, 'announcement');
      await reply('🔇 The group is now set to admins-only messaging.');
      break;
    case 'unmute':
    case 'open':
      await sock.groupSettingUpdate(groupJid, 'not_announcement');
      await reply('🔊 All group members can send messages again.');
      break;
    case 'closeat':
    case 'openat': {
      const kind = command === 'closeat' ? 'close' : 'open';
      const label = kind === 'close' ? '🔇 *Close At (scheduled)*' : '🔊 *Open At (scheduled)*';
      const schedule = getGroupSchedule(groupJid);
      const current = kind === 'close' ? schedule.closeAt : schedule.openAt;
      const other = kind === 'close' ? schedule.openAt : schedule.closeAt;
      const otherLabel = kind === 'close' ? 'open' : 'close';
      const raw = args.join(' ').trim();
      const showSchedule = async (extra = '') => {
        const fmt = (d) => d ? `${formatZoned(d)} (${formatCountdown(d)})` : 'not set';
        await reply(
          `${label}\n\n` +
          `Current ${kind} schedule: ${fmt(current)}\n` +
          `Current ${otherLabel} schedule: ${fmt(other)}\n` +
          `Time zone: ${SCHEDULE_TIME_ZONE}\n\n` +
          (extra ? `${extra}\n\n` : '') +
          scheduleUsage(prefixForUsage, command)
        );
      };
      if (!raw) { await showSchedule(); break; }
      if (['off', 'cancel', 'clear', 'remove', 'stop'].includes(raw.toLowerCase())) {
        if (!current) { await reply(`ℹ️ No ${kind} schedule is set for this group.`); break; }
        setGroupSchedule(groupJid, kind, null);
        await reply(`✅ Scheduled ${kind} cancelled.\n\nIt was set for: ${formatZoned(current)} (${SCHEDULE_TIME_ZONE})`);
        break;
      }
      // Space form: <year> <month> <day> <hour> <minute> <second>
      let dateStr = raw;
      const nums = raw.split(/\s+/).filter(Boolean);
      if (nums.length === 6 && nums.every(n => /^\d+$/.test(n))) {
        const [y, mo, d, h, mi, s] = nums.map(Number);
        dateStr = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
      } else if (nums.length === 3 && nums.every(n => /^\d+$/.test(n))) {
        const [y, mo, d] = nums.map(Number);
        dateStr = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
      const when = parseScheduleDateTime(dateStr);
      if (!when) {
        await reply(`❌ That date/time is not valid.\n\n${scheduleUsage(prefixForUsage, command)}`);
        break;
      }
      if (when.getTime() <= Date.now()) {
        await reply(`❌ That time is already in the past.\n\nYou entered: ${formatZoned(when)} (${SCHEDULE_TIME_ZONE})\nNow: ${formatZoned(new Date())} (${SCHEDULE_TIME_ZONE})\n\n${scheduleUsage(prefixForUsage, command)}`);
        break;
      }
      setGroupSchedule(groupJid, kind, when);
      await reply(
        `✅ *${kind === 'close' ? 'Close' : 'Open'} scheduled!*\n\n` +
        `The group will automatically ${kind} at:\n` +
        `📅 ${formatZoned(when)} (${SCHEDULE_TIME_ZONE})\n` +
        `⏳ ${formatCountdown(when)}\n\n` +
        `• Cancel anytime: ${prefixForUsage}${command} off\n` +
        `• Show schedule: ${prefixForUsage}${command}\n` +
        `• Setting a new time replaces this one.`
      );
      break;
    }
    case 'delete':
    case 'clear': {
      const target = getTarget(msg);
      if (command === 'clear' && (target || args[0]?.toLowerCase() === 'warnings')) {
        if (args[0]?.toLowerCase() === 'warnings' && !target) {
          clearGroupWarnings(groupJid);
          return reply('✅ All group warnings have been cleared.');
        }
        clearGroupWarnings(groupJid, target);
        return reply('✅ Warnings cleared for that member.');
      }
      const key = getQuotedKey(msg, groupJid, sock);
      if (!key) return reply(command === 'clear' ? 'Reply to a message to delete it, or use .clear warnings [@member].' : 'Reply to the message you want to delete.');
      await sock.sendMessage(groupJid, { delete: key });
      await reply('✅ Message deleted.');
      break;
    }
    case 'warn': {
      const target = getTarget(msg);
      if (!target) return reply('Mention or reply to a member. Usage: .warn @member [reason]');
      const reason = args.filter(arg => !arg.startsWith('@')).join(' ') || 'No reason provided';
      const count = addGroupWarning(groupJid, target, { reason, by: msg.key.participant || 'owner' });
      await reply(`⚠️ ${await participantLabel(sock, target)} has received warning #${count}. Reason: ${reason}`);
      break;
    }
    case 'warnings': {
      const target = getTarget(msg);
      if (!target) return reply('Mention a member to inspect. Usage: .warnings @member');
      const warnings = getGroupWarnings(groupJid, target);
      const wLabel = await participantLabel(sock, target);
      if (!warnings.length) return reply(`${wLabel} has no warnings.`);
      await reply(`⚠️ Warnings for ${wLabel} (${warnings.length}):\n${warnings.map((w, i) => `${i + 1}. ${w.reason} — ${new Date(w.at).toLocaleDateString('en-GB')}`).join('\n')}`);
      break;
    }
    case 'setgroupname':
    case 'setgname': {
      const name = args.join(' ').trim();
      if (!name) return reply(`Usage: .${command} <new name>`);
      await sock.groupUpdateSubject(groupJid, name.slice(0, 100));
      await reply('✅ Group name updated.');
      break;
    }
    case 'setgdesc': {
      const description = args.join(' ').trim();
      if (!description) return reply('Usage: .setgdesc <description>');
      await sock.groupUpdateDescription(groupJid, description.slice(0, 2048));
      await reply('✅ Group description updated.');
      break;
    }
    case 'setgpp': {
      const image = await getImageBuffer(msg);
      if (!image) return reply('Attach or reply to an image when using .setgpp.');
      await sock.updateProfilePicture(groupJid, image);
      await reply('✅ Group profile picture updated.');
      break;
    }
    case 'approveall':
    case 'disapproveall':
    case 'approveone':
    case 'disapproveone': {
      const isOne = command === 'approveone' || command === 'disapproveone';
      const action = command.startsWith('approve') ? 'approve' : 'reject';
      const verb = action === 'approve' ? 'approved' : 'rejected';
      const rawArgs = (args || []).join(' ').trim();
      // .approveall except <num>,<num>  |  .approveone <number>
      let exceptNumbers = [];
      let targetNumbers = [];
      if (isOne) {
        // ONE person only. Number is optional:
        //  .approveone 252612345678 -> that person only
        //  .approveone               -> first pending request only
        targetNumbers = parseNumberList(rawArgs);
      } else if (/^except\b/i.test(rawArgs)) {
        exceptNumbers = parseNumberList(rawArgs.replace(/^except\b/i, ''));
        if (!exceptNumbers.length) {
          return reply(`Usage: .${command} except <number>,<number>\nExample: .${command} except 252612345678,252698765432\n\nEveryone pending except the listed number(s) will be ${verb}. Numbers are separated by commas.`);
        }
      } else if (rawArgs) {
        return reply(`Usage: .${command} [except <number>,<number>]\nExample: .${command} except 252612345678,252698765432\n\nTo approve/reject just one person use .${action === 'approve' ? 'approveone' : 'disapproveone'} <number>.`);
      }
      let pending = [];
      try { pending = await sock.groupRequestParticipantsList(groupJid) || []; }
      catch (e) { return reply(`❌ WhatsApp did not return the pending join requests. Detail: ${e.message}`); }
      if (!pending.length) return reply('ℹ️ There are no pending group join requests in this group right now.');
      const allJids = pending.map(item => item.jid || item.id).filter(Boolean);
      let jids = [];
      let skippedExcept = [];
      let notFound = [];
      if (isOne) {
        if (targetNumbers.length) {
          // Approve/reject ONLY the requested person (first match if several given).
          const wanted = targetNumbers[0];
          const item = pending.find(pp => pendingMatchesNumber(pp, wanted));
          if (!item?.jid && !item?.id) {
            return reply(`❌ No pending join request found for +${wanted}.\n\nThere ${pending.length === 1 ? 'is 1 pending request' : `are ${pending.length} pending requests`} right now — check the number and try again. The others were NOT touched.`);
          }
          jids = [item.jid || item.id];
          targetNumbers = [wanted];
        } else {
          // No number: exactly ONE person — the first pending request.
          const first = pending[0];
          jids = [first.jid || first.id].filter(Boolean);
          if (!jids.length) return reply('ℹ️ There are no pending group join requests in this group right now.');
          const firstNum = first.phoneNumber || first.jid || first.id || '';
          targetNumbers = [String(firstNum).split('@')[0].split(':')[0].replace(/\D/g, '')].filter(Boolean);
        }
      } else if (exceptNumbers.length) {
        const exceptJids = new Set();
        for (const num of exceptNumbers) {
          const item = pending.find(p => pendingMatchesNumber(p, num));
          if (item?.jid || item?.id) { exceptJids.add(item.jid || item.id); skippedExcept.push(num); }
          else notFound.push(num);
        }
        jids = allJids.filter(j => !exceptJids.has(j));
        if (!jids.length) {
          return reply(`ℹ️ Nothing to ${action} — the only pending request(s) are the excepted number(s): ${exceptNumbers.map(n => '+' + n).join(', ')}.`);
        }
      } else {
        jids = allJids;
      }
      // Safety batches of 10 (same cap as before, looped so >10 still works).
      let done = 0;
      for (let i = 0; i < jids.length; i += 10) {
        const batch = jids.slice(i, i + 10);
        const result = await sock.groupRequestParticipantsUpdate(groupJid, batch, action);
        done += result?.filter(item => !item.status || ['200', 'success'].includes(String(item.status).toLowerCase())).length ?? batch.length;
      }
      const labelOne = isOne ? ` (+${targetNumbers.join(', +')})` : '';
      const exceptNote = exceptNumbers.length ? `\n↪️ Excepted (left pending): ${skippedExcept.length ? skippedExcept.map(n => '+' + n).join(', ') : 'none matched'}` : '';
      const notFoundNote = notFound.length ? `\n⚠️ Not found in pending requests: ${notFound.map(n => '+' + n).join(', ')}` : '';
      const remaining = Math.max(0, pending.length - done - skippedExcept.length);
      await reply(isOne
        ? `✅ 1 pending request ${verb}${labelOne} — only that one person was ${verb}.\nRemaining pending (not touched): ${remaining}`
        : `✅ ${done} pending join request(s) ${verb}${labelOne}.${exceptNote}${notFoundNote}\nRemaining pending: ${remaining}`);
      break;
    }
    default:
      break;
  }
}

export async function moderateGroupMessage({ sock, msg, body, ownerNumber, prefix = '.' }) {
  const groupJid = msg.key.remoteJid;
  if (!groupJid?.endsWith('@g.us') || msg.key.fromMe) return false;
  const settings = getGroupSettings(groupJid);
  const flags = ['antilink', 'antibadword', 'antitag', 'antisticker', 'antibot', 'antiforward'];
  const text = body || '';
  const content = msg.message || {};
  const context = content.extendedTextMessage?.contextInfo
    || content.imageMessage?.contextInfo
    || content.videoMessage?.contextInfo
    || content.documentMessage?.contextInfo
    || {};
  const senderIds = identities(msg.key.participant, msg.key.participantAlt);
  const metadata = (flags.some(flag => settings[flag]) || settings.chatbot)
    ? await sock.groupMetadata(groupJid)
    : null;
  const sender = metadata?.participants?.find(participant => sameParticipant(participant, senderIds));
  const senderIsAdmin = isAdminParticipant(sender);
  const senderIsOwner = Boolean(ownerNumber && [...senderIds].some(id => id.split('@')[0].split(':')[0] === ownerNumber));
  const botIds = identities(sock.user?.id, sock.user?.lid, sock.user?.phoneNumber);
  const botParticipant = metadata?.participants?.find(participant => sameParticipant(participant, botIds));
  const botIsAdmin = isAdminParticipant(botParticipant);

  let violation = null;
  let violationFlag = null;
  if (!senderIsAdmin && !senderIsOwner && botIsAdmin) {
    if (settings.antilink && /(?:https?:\/\/|www\.|chat\.whatsapp\.com\/|wa\.me\/)/i.test(text)) { violation = 'Links are not allowed in this group.'; violationFlag = 'antilink'; }
    const badWords = (settings.badWords?.length ? settings.badWords : badWordDefaults).filter(Boolean);
    if (!violation && settings.antibadword && badWords.some(word => new RegExp(`(^|[^\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(text))) { violation = 'That message contains a prohibited word.'; violationFlag = 'antibadword'; }
    const mentionCount = context.mentionedJid?.length || 0;
    if (!violation && settings.antitag && mentionCount > 5) { violation = 'Mass mentions are not allowed in this group.'; violationFlag = 'antitag'; }
    if (!violation && settings.antisticker && content.stickerMessage) { violation = 'Stickers are disabled in this group.'; violationFlag = 'antisticker'; }
    const forwarded = [context, content.extendedTextMessage?.contextInfo, content.imageMessage?.contextInfo, content.videoMessage?.contextInfo]
      .some(info => Number(info?.forwardingScore || 0) > 0 || info?.isForwarded);
    if (!violation && settings.antiforward && forwarded) { violation = 'Forwarded messages are not allowed in this group.'; violationFlag = 'antiforward'; }
    if (!violation && settings.antibot && /^[.!/][a-z][\w-]*(?:\s|$)/i.test(text)) { violation = 'Bot commands from non-admins are disabled in this group.'; violationFlag = 'antibot'; }
  }

  if (violation && msg.key.id) {
    const now = Date.now();
    let window = moderationWindows.get(groupJid) || { startedAt: now, count: 0, pausedUntil: 0 };
    if (window.pausedUntil > now) return true;
    if (now - window.startedAt >= 60_000) window = { startedAt: now, count: 0, pausedUntil: 0 };
    if (window.count >= 5) {
      window.pausedUntil = now + 5 * 60_000;
      moderationWindows.set(groupJid, window);
      console.warn(`[moderation] Auto-actions paused for 5 minutes in ${groupJid} after 5 actions/minute.`);
      return true;
    }
    window.count += 1;
    moderationWindows.set(groupJid, window);
    const action = safeActions.has(settings.filterActions?.[violationFlag]) ? settings.filterActions[violationFlag] : 'delete';
    const senderJid = msg.key.participant || msg.key.participantAlt;
    let kick = action === 'kick';
    let warningCount = 0;
    if (action === 'warn' && senderJid) {
      warningCount = getGroupWarnings(groupJid, senderJid).length;
      if (warningCount >= 3) kick = true;
      else addGroupWarning(groupJid, senderJid, { reason: violation, by: 'automatic moderation' });
    }
    await sock.sendMessage(groupJid, { delete: msg.key }).catch(() => {});
    if (kick && senderJid) {
      await sock.groupParticipantsUpdate(groupJid, [senderJid], 'remove').catch(error => console.warn('[moderation kick]', error.message));
    } else if (action === 'warn' && senderJid && allowCooldown(noticeCooldowns, `${groupJid}:${senderJid}`, 30_000)) {
      await sock.sendMessage(groupJid, { text: `⚠️ ${await participantLabel(sock, senderJid, { name: sender?.notify || sender?.name || sender?.pushName, altJid: sender?.phoneNumber || sender?.id })}: ${violation} Warning ${warningCount + 1}/3. Another violation may result in removal.` }).catch(() => {});
    }
    return true;
  }

  if (settings.chatbot && text && !msg.key.fromMe) {
    const mentions = context.mentionedJid || [];
    const mentionsBot = mentions.some(jid => sameParticipant({ id: jid }, botIds));
    const repliesToBot = Boolean(context.quotedMessage && context.participant && sameParticipant({ id: context.participant }, botIds));
    const namesBot = /queen\s*zara|queen\s*sara/i.test(text);
    const isCommandText = prefix ? text.trim().startsWith(prefix) : /^[.!/]/.test(text.trim());
    if ((mentionsBot || repliesToBot || namesBot) && !isCommandText && allowCooldown(noticeCooldowns, `${groupJid}:chatbot`, 10_000)) {
      const userJid = msg.key.participant || msg.key.participantAlt || '';
      const clean = text.replace(/@\d+/g, '').replace(/\bqueen\s*zara\b/gi, '').trim() || 'Hello';
      try {
        const { prompt, key } = buildAiChatPrompt(groupJid, userJid, clean);
        const answer = await askKnightAi(prompt);
        pushAiHistory(key, clean, answer);
        for (const part of chunkText(answer)) {
          await sock.sendMessage(groupJid, { text: part }, { quoted: msg });
        }
      } catch (error) {
        console.error('[chatbot]', error.message);
        await sock.sendMessage(groupJid, { text: '👑 Sorry, the AI is busy right now. Please try again in a moment.' }, { quoted: msg }).catch(() => {});
      }
    }
  }
  return false;
}

export async function handleGroupParticipantUpdate(sock, update) {
  if (!update.id || !update.participants?.length) return;
  const settings = getGroupSettings(update.id);
  const joining = ['add', 'invite'].includes(update.action);
  const leaving = ['remove', 'leave'].includes(update.action);
  let metadata;
  if ((joining && settings.welcome) || (leaving && settings.goodbye)) {
    metadata = await sock.groupMetadata(update.id).catch(() => null);
  }
  let sent = 0;
  for (const participant of update.participants) {
    const participantJid = participant.id || participant.phoneNumber || participant.lid;
    if (!participantJid) continue;
    if (joining && isGroupMemberBanned(update.id, participantJid)) {
      await sock.groupParticipantsUpdate(update.id, [participantJid], 'remove').catch(error => console.error('[ban enforcement]', error.message));
      continue;
    }
    const enabled = (joining && settings.welcome) || (leaving && settings.goodbye);
    if (!enabled || sent >= 3) continue;
    const cooldownKey = `${update.id}:${joining ? 'welcome' : 'goodbye'}:${participantJid}`;
    if (!allowCooldown(bulkCooldowns, cooldownKey, 60_000)) continue;
    const groupMembers = metadata?.participants?.length ?? 0;
    const participantStillListed = metadata?.participants?.some(p => sameParticipant(p, identities(participantJid))) || false;
    const memberCount = Math.max(0, leaving && participantStillListed ? groupMembers - 1 : groupMembers);
    const pn = await realPhoneNumber(sock, participant.phoneNumber || '', participant.id || '', participantJid);
    const displayName = cleanDisplayName(participant.notify || participant.name || participant.pushName) || pn || 'New member';
    const template = joining
      ? (settings.welcomeTemplate || defaultWelcome)
      : (settings.goodbyeTemplate || defaultGoodbye);
    const caption = renderTemplate(template, {
      username: displayName,
      groupname: metadata?.subject || 'the group',
      groupmembers: memberCount,
    });
    const imageUrl = await sock.profilePictureUrl(participantJid, 'image').catch(() => null);
    const mentions = caption.includes(`@${displayName}`) || caption.includes(`@${pn}`) ? [participantJid] : [];
    const payload = imageUrl
      ? { image: { url: imageUrl }, caption, ...(mentions.length ? { mentions } : {}) }
      : { text: caption, ...(mentions.length ? { mentions } : {}) };
    await sock.sendMessage(update.id, payload).catch(error => console.warn('[welcome/goodbye]', error.message));
    sent += 1;
  }
}
