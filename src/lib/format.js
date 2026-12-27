export function formatRuntime(totalSeconds) {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return [days ? `${days}d` : '', hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', `${rest}s`]
    .filter(Boolean).join(' ');
}

export function getMessageText(message) {
  const content = message?.message;
  if (!content) return '';
  return content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.caption
    || content.buttonsResponseMessage?.selectedButtonId
    || content.listResponseMessage?.singleSelectReply?.selectedRowId
    || content.templateButtonReplyMessage?.selectedId
    || '';
}

export function userNumber(jid = '') {
  return jid.split('@')[0].split(':')[0] || 'Unknown';
}

// ── Display labels (never show a LID/JID number in response text) ──────────
// Rule everywhere in the bot: visible text uses the username/name or the
// real phone number — never a LID JID number. Internally JIDs are still
// used for identity and WhatsApp mentions[]; only the text differs.
export function cleanDisplayName(name) {
  const s = String(name || '').trim();
  return (!s || s.includes('@')) ? '' : s;
}

export function contactDisplayName(sock, ...jids) {
  const contacts = sock?.contacts || {};
  for (const jid of jids.filter(Boolean)) {
    const raw = String(jid);
    const norm = raw.replace(/:\d+@/, '@');
    const entry = contacts[norm] || contacts[raw];
    const name = cleanDisplayName(entry?.name || entry?.notify || entry?.pushName);
    if (name) return name;
  }
  return '';
}

export async function realPhoneNumber(sock, ...jids) {
  for (const jid of jids.filter(Boolean)) {
    const s = String(jid);
    if (s.endsWith('@s.whatsapp.net')) return s.split('@')[0].split(':')[0];
    if (/^\d{8,15}$/.test(s)) return s;
  }
  for (const jid of jids.filter(Boolean)) {
    const s = String(jid);
    if (s.endsWith('@lid')) {
      try {
        const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(s.replace(/:\d+@/, '@'));
        if (pn) return String(pn).split('@')[0].split(':')[0];
      } catch {}
    }
  }
  return '';
}

// Visible label for a user: "@Name (+252...)" / "@Name" / "@252..." /
// fallback text (e.g. "Player X" / "Unknown"). Never a LID number.
export async function displayUser(sock, jidOrObj, opts = {}) {
  let jid = '';
  let name = cleanDisplayName(opts.name || opts.pushName || '');
  if (jidOrObj && typeof jidOrObj === 'object') {
    jid = jidOrObj.phoneNumber || jidOrObj.id || jidOrObj.lid || jidOrObj.jid || '';
    name = name || cleanDisplayName(jidOrObj.notify || jidOrObj.name || jidOrObj.pushName);
  } else {
    jid = String(jidOrObj || '');
  }
  const alt = opts.altJid || '';
  if (!name) name = contactDisplayName(sock, jid, alt);
  const num = await realPhoneNumber(sock, opts.storedNum || '', alt, jid);
  if (name && num) return `@${name} (+${num})`;
  if (name) return `@${name}`;
  if (num) return `@${num}`;
  return opts.fallback || 'Unknown';
}

// Mention text form ("@252..." / "@Name") without the @Name (+num) suffix.
export async function displayMention(sock, jidOrObj, opts = {}) {
  const label = await displayUser(sock, jidOrObj, opts);
  return label;
}
