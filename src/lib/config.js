import 'dotenv/config';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { AUTH_DIR, ENV_FILE } from './paths.js';

function normalizeNumber(value) {
  return String(value ?? '').replace(/\D/g, '');
}

// Parse a phone number from a plain number or a WhatsApp JID.
// "252612345678:12@s.whatsapp.net" -> "252612345678" (the ":12" device
// suffix must be dropped BEFORE stripping non-digits, otherwise the
// device digits would be appended to the phone number).
function parseLinkedNumber(value) {
  return String(value ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');
}

export const config = {
  name: 'QUEEN ZARA MD',
  prefix: process.env.PREFIX?.trim() || '.',
  mode: (process.env.BOT_MODE || 'public').toLowerCase() === 'private' ? 'Private' : 'Public',
  pairingNumber: normalizeNumber(process.env.PAIRING_NUMBER),
  ownerNumber: normalizeNumber(process.env.OWNER_NUMBER || process.env.PAIRING_NUMBER),
  authDir: AUTH_DIR,
};

// Save the linked WhatsApp number as OWNER_NUMBER in .env automatically.
// Called from index.js when the connection opens (right after pairing-code
// linking), so .owner and the menu always show the correct owner number
// even when .env was empty at boot. PAIRING_NUMBER is only filled in when
// missing/empty. Other .env keys and comments are preserved.
export function persistOwnerNumber(value, envFile = ENV_FILE) {
  // Never persist a LID (@lid) — OWNER_NUMBER must be a phone number.
  if (String(value ?? '').includes('@lid')) return false;
  const number = parseLinkedNumber(value);
  if (!/^\d{8,15}$/.test(number)) return false;
  try {
    let lines = [];
    if (existsSync(envFile)) lines = readFileSync(envFile, 'utf8').split(/\r?\n/);
    while (lines.length && lines[lines.length - 1] === '') lines.pop();

    let existingOwner = '';
    let existingPairing = '';
    for (const line of lines) {
      if (/^\s*OWNER_NUMBER\s*=/.test(line)) existingOwner = parseLinkedNumber(line.split('=')[1]);
      if (/^\s*PAIRING_NUMBER\s*=/.test(line)) existingPairing = parseLinkedNumber(line.split('=')[1]);
    }

    config.ownerNumber = number;
    process.env.OWNER_NUMBER = number;

    // Already correct in .env — nothing to write.
    if (existingOwner === number && existingPairing) return true;

    let hasOwner = false;
    let hasPairing = false;
    lines = lines.map(line => {
      if (/^\s*OWNER_NUMBER\s*=/.test(line)) {
        hasOwner = true;
        return `OWNER_NUMBER=${number}`;
      }
      if (/^\s*PAIRING_NUMBER\s*=/.test(line)) {
        hasPairing = true;
        // Keep an existing pairing number; only fill it when empty.
        return existingPairing ? line : `PAIRING_NUMBER=${number}`;
      }
      return line;
    });
    if (!hasOwner) lines.push(`OWNER_NUMBER=${number}`);
    if (!hasPairing) lines.push(`PAIRING_NUMBER=${number}`);

    const tmp = `${envFile}.tmp`;
    writeFileSync(tmp, `${lines.join('\n')}\n`, { mode: 0o600 });
    renameSync(tmp, envFile);
    console.log(`[owner] OWNER_NUMBER saved to .env: +${number}`);
    return true;
  } catch (error) {
    console.error('[owner] could not save OWNER_NUMBER to .env:', error.message);
    return false;
  }
}
