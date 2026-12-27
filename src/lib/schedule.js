// ── SCHEDULED GROUP OPEN/CLOSE (.closeat / .openat) ─────────────────────────
// Stores one optional close-at and one optional open-at datetime per group
// in data/group-state.json (inside each group's settings):
//   scheduledCloseAt: ISO string (UTC) or ''
//   scheduledOpenAt:  ISO string (UTC) or ''
// A single interval timer (started from index.js when the socket connects)
// checks every second and, when a datetime is reached, calls
// sock.groupSettingUpdate(groupJid, 'announcement' | 'not_announcement')
// automatically, sends a notice to the group, and clears that schedule.
//
// Datetimes entered by admins are interpreted in Africa/Mogadishu
// (TIME_ZONE env, default Africa/Mogadishu) unless an explicit offset/Z
// is given. Mogadishu is UTC+3 year-round (no DST), but the conversion
// below resolves the zone offset properly via Intl so other zones work too.

import { getGroupSettings, updateGroupSettings } from './group-state.js';
import { applyBotFont } from './font-transformer.js';

export const SCHEDULE_TIME_ZONE = process.env.TIME_ZONE || 'Africa/Mogadishu';

// ── timezone helpers ────────────────────────────────────────────────────────

/** Offset (ms) of `timeZone` at instant `date`: zonedTime - utcTime. */
function zoneOffsetMs(timeZone, date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const m = {};
  for (const p of parts) m[p.type] = p.value;
  const asUTC = Date.UTC(+m.year, +m.month - 1, +m.day, +m.hour, +m.minute, +m.second);
  return asUTC - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Convert wall-clock parts in `timeZone` to a UTC Date.
 * parts: { year, month (1-12), day, hour=0, minute=0, second=0 }
 */
export function zonedTimeToDate(parts, timeZone = SCHEDULE_TIME_ZONE) {
  const wallAsUTC = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour || 0, parts.minute || 0, parts.second || 0);
  // Two-pass: offset depends on the instant, so refine once.
  let utc = wallAsUTC - zoneOffsetMs(timeZone, new Date(wallAsUTC));
  utc = wallAsUTC - zoneOffsetMs(timeZone, new Date(utc));
  return new Date(utc);
}

/** Format a Date in the schedule timezone: "25/12/2026 21:30:00" */
export function formatZoned(date, timeZone = SCHEDULE_TIME_ZONE) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '-';
  const d = date.toLocaleDateString('en-GB', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' });
  const t = date.toLocaleTimeString('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return `${d} ${t}`;
}

/** Human countdown: "in 2d 3h 4m" / "in 45s" / "now" */
export function formatCountdown(targetDate, now = new Date()) {
  let diff = Math.floor((targetDate.getTime() - now.getTime()) / 1000);
  if (diff <= 0) return 'now';
  const d = Math.floor(diff / 86400); diff -= d * 86400;
  const h = Math.floor(diff / 3600); diff -= h * 3600;
  const m = Math.floor(diff / 60); const s = diff - m * 60;
  const out = [];
  if (d) out.push(`${d}d`);
  if (h || d) out.push(`${h}h`);
  if (m || h || d) out.push(`${m}m`);
  out.push(`${s}s`);
  return `in ${out.join(' ')}`;
}

// ── parsing ─────────────────────────────────────────────────────────────────

function validDateParts(y, mo, d, h, mi, s) {
  if (mo < 1 || mo > 12) return null;
  if (d < 1 || d > 31) return null;
  if (h < 0 || h > 23) return null;
  if (mi < 0 || mi > 59) return null;
  if (s < 0 || s > 59) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { year: y, month: mo, day: d, hour: h, minute: mi, second: s };
}

/**
 * Parse a user-supplied datetime. Accepted forms (timezone = SCHEDULE_TIME_ZONE
 * unless an explicit offset/Z is present):
 *   2026-12-31 23:59:59      2026-12-31T23:59:59
 *   31/12/2026 23:59         31-12-2026 23:59:59
 *   2026-12-31               (midnight 00:00:00)
 *   2026-12-31T23:59:59Z     /  +03:00  (explicit offset, taken as-is)
 * Returns a Date or null.
 */
export function parseScheduleDateTime(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;

  // Explicit ISO with Z/offset -> native parse.
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    const d = new Date(raw.replace(' ', 'T'));
    return Number.isNaN(d.getTime()) ? null : d;
  }

  let m;
  // YYYY-MM-DD[ HH:MM[:SS]]
  if ((m = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/))) {
    const parts = validDateParts(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    return parts ? zonedTimeToDate(parts) : null;
  }
  // DD/MM/YYYY[ HH:MM[:SS]]  or DD-MM-YYYY ...
  if ((m = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/))) {
    const parts = validDateParts(+m[3], +m[2], +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    return parts ? zonedTimeToDate(parts) : null;
  }
  return null;
}

export function scheduleUsage(prefix, command) {
  return (
    `Usage:\n` +
    `${prefix}${command} <year> <month> <day> <hour> <minute> <second>\n` +
    `Example: ${prefix}${command} 2026 12 31 23 59 59\n\n` +
    `You can also write it in one line:\n` +
    `${prefix}${command} 2026-12-31 23:59:59\n` +
    `${prefix}${command} 31/12/2026 23:59:59\n` +
    `${prefix}${command} 2026-12-31   (midnight 00:00:00)\n\n` +
    `Time zone: ${SCHEDULE_TIME_ZONE}\n` +
    `Options:\n` +
    `• ${prefix}${command} — show the current schedule + this help\n` +
    `• ${prefix}${command} off|cancel|clear — cancel the schedule\n` +
    `• ${prefix}${command} <datetime> — set it (replaces any previous one)`
  );
}

// ── per-group schedule storage (in group-state.json) ────────────────────────

export function getGroupSchedule(groupJid) {
  const s = getGroupSettings(groupJid);
  const parse = (v) => {
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  };
  return {
    closeAt: parse(s.scheduledCloseAt),
    openAt: parse(s.scheduledOpenAt),
  };
}

export function setGroupSchedule(groupJid, kind, dateOrNull) {
  const field = kind === 'close' ? 'scheduledCloseAt' : 'scheduledOpenAt';
  return updateGroupSettings(groupJid, { [field]: dateOrNull ? dateOrNull.toISOString() : '' });
}

// ── automatic execution ─────────────────────────────────────────────────────

let timer = null;
let running = false;

async function executeDue(sock, groupJid, kind, when) {
  const setting = kind === 'close' ? 'announcement' : 'not_announcement';
  await sock.groupSettingUpdate(groupJid, setting);
  const label = kind === 'close' ? '🔇 *Group Closed (scheduled)*' : '🔊 *Group Opened (scheduled)*';
  const text = kind === 'close'
    ? `${label}\n\nThis group was automatically set to admins-only messaging at ${formatZoned(when)} (${SCHEDULE_TIME_ZONE}).`
    : `${label}\n\nAll members can send messages again (opened automatically at ${formatZoned(when)}, ${SCHEDULE_TIME_ZONE}).`;
  await sock.sendMessage(groupJid, { text: applyBotFont(text) }).catch(() => {});
  console.log(`[schedule] ${kind} executed for ${groupJid} at ${when.toISOString()}`);
}

export async function checkSchedulesOnce(sock, knownGroupJids) {
  if (!sock || running) return;
  running = true;
  try {
    const now = new Date();
    for (const groupJid of knownGroupJids || []) {
      const { closeAt, openAt } = getGroupSchedule(groupJid);
      // Earliest due action first (in case both are due).
      const due = [];
      if (closeAt && closeAt <= now) due.push({ kind: 'close', when: closeAt });
      if (openAt && openAt <= now) due.push({ kind: 'open', when: openAt });
      due.sort((a, b) => a.when - b.when);
      for (const item of due) {
        try {
          await executeDue(sock, groupJid, item.kind, item.when);
        } catch (error) {
          console.error(`[schedule] ${item.kind} failed for ${groupJid}:`, error.message);
        } finally {
          // Always clear after firing (success or failure) to avoid loops.
          setGroupSchedule(groupJid, item.kind, null);
        }
      }
    }
  } finally {
    running = false;
  }
}

/**
 * Start the 1-second scheduler. `getGroupJids()` must return the list of
 * group JIDs to check (the bot supplies its current group list).
 */
export function startScheduleTimer(sock, getGroupJids) {
  if (timer) return timer;
  console.log(`[schedule] timer started (1s interval, zone ${SCHEDULE_TIME_ZONE})`);
  timer = setInterval(() => {
    Promise.resolve()
      .then(() => getGroupJids())
      .then((jids) => checkSchedulesOnce(sock, jids))
      .catch((error) => console.error('[schedule] check failed:', error.message));
  }, 1000);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

export function stopScheduleTimer() {
  if (timer) { clearInterval(timer); timer = null; }
}
