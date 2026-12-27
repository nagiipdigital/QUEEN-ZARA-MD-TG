import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { GROUP_STATE_FILE } from './paths.js';

const filePath = GROUP_STATE_FILE;
const defaults = {
  antilink: false,
  antibadword: false,
  antitag: false,
  antisticker: false,
  antibot: false,
  antiforward: false,
  welcome: false,
  goodbye: false,
  chatbot: false,
  welcomeTemplate: '',
  goodbyeTemplate: '',
  filterActions: {},
  badWords: ['fuck', 'shit', 'bitch', 'asshole'],
  banned: [],
  warnings: {},
  scheduledCloseAt: '', // .closeat ISO datetime (UTC) or ''
  scheduledOpenAt: '', // .openat ISO datetime (UTC) or ''
};

function readStore() {
  try {
    if (existsSync(filePath)) return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    console.error('[group-state] Could not read state file:', error.message);
  }
  return { groups: {} };
}

function writeStore(store) {
  mkdirSync(dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  writeFileSync(temp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(temp, filePath);
}

export function getGroupSettings(groupJid) {
  const store = readStore();
  return { ...defaults, ...(store.groups?.[groupJid] || {}), warnings: { ...(store.groups?.[groupJid]?.warnings || {}) } };
}

export function updateGroupSettings(groupJid, patch) {
  const store = readStore();
  store.groups ||= {};
  store.groups[groupJid] = { ...defaults, ...(store.groups[groupJid] || {}), ...patch };
  writeStore(store);
  return store.groups[groupJid];
}

export function addGroupWarning(groupJid, targetJid, details) {
  const settings = getGroupSettings(groupJid);
  const entries = [...(settings.warnings[targetJid] || []), { ...details, at: new Date().toISOString() }].slice(-25);
  settings.warnings[targetJid] = entries;
  updateGroupSettings(groupJid, { warnings: settings.warnings });
  return entries.length;
}

export function getGroupWarnings(groupJid, targetJid) {
  return getGroupSettings(groupJid).warnings[targetJid] || [];
}

export function clearGroupWarnings(groupJid, targetJid) {
  const settings = getGroupSettings(groupJid);
  if (targetJid) delete settings.warnings[targetJid];
  else settings.warnings = {};
  updateGroupSettings(groupJid, { warnings: settings.warnings });
}

export function banGroupMember(groupJid, targetJid) {
  const settings = getGroupSettings(groupJid);
  const targets = Array.isArray(targetJid) ? targetJid : [targetJid];
  for (const target of targets.filter(Boolean)) {
    const canonical = String(target).split('@')[0].split(':')[0];
    if (!settings.banned.includes(target)) settings.banned.push(target);
    if (canonical && !settings.banned.includes(canonical)) settings.banned.push(canonical);
  }
  updateGroupSettings(groupJid, { banned: settings.banned });
}

export function isGroupMemberBanned(groupJid, targetJid) {
  const banned = getGroupSettings(groupJid).banned;
  const canonical = String(targetJid || '').split('@')[0].split(':')[0];
  return banned.includes(targetJid) || banned.includes(canonical);
}
