import { knightJson, apiErrorReply, react } from './ai.js';
import { applyBotFont } from '../lib/font-transformer.js';

// ── QUEEN ZARA MD · GAMES ───────────────────────────────────────────────────
//   .trivia              -> multiple-choice quiz (answer by replying A/B/C/D
//                           or the answer text, or with .answer <text>)
//   .triviaanswer        -> reveal the current trivia answer
//   .riddle              -> a riddle (reply with your answer)
//   .riddleanswer        -> reveal the current riddle answer
//   .answer <text>       -> answer the current trivia/riddle in this chat
//   .truth               -> a truth question
//   .dare                -> a dare challenge
//   .tod                 -> truth or dare (random)
//   .tictactoe / .ttt    -> 2-player TicTacToe (1 room per chat, moves 1-9, surrender)
// While a trivia/riddle is running in a chat, plain (non-command) short
// replies count as answers. Sessions expire after 5 minutes.
// Powered by KnightBot API (https://knightbotapi.stream/docs).

export const gamesCommandDefinitions = [
  { name: 'trivia', usage: '.trivia', description: 'Start a multiple-choice trivia quiz. Reply with A, B, C or D (or the answer) to play. Example: .trivia', category: 'GAMES' },
  { name: 'triviaanswer', usage: '.triviaanswer', description: 'Reveal the answer to the current trivia question. Example: .triviaanswer', category: 'GAMES' },
  { name: 'riddle', usage: '.riddle', description: 'Get a riddle. Reply with your answer to solve it. Example: .riddle', category: 'GAMES' },
  { name: 'riddleanswer', usage: '.riddleanswer', description: 'Reveal the answer to the current riddle. Example: .riddleanswer', category: 'GAMES' },
  { name: 'answer', usage: '.answer <your answer>', description: 'Answer the current trivia or riddle. Example: .answer Mogadishu', category: 'GAMES' },
  { name: 'truth', usage: '.truth', description: 'Get a random truth question. Example: .truth', category: 'GAMES' },
  { name: 'dare', usage: '.dare', description: 'Get a random dare challenge. Example: .dare', category: 'GAMES' },
  { name: 'tod', usage: '.tod', description: 'Truth or dare — random pick. Example: .tod', category: 'GAMES' },
  { name: 'tictactoe', usage: '.tictactoe (create room) | .tictactoe/.ttt (join waiting room)', description: '2-player TicTacToe (❎ vs ⭕). First player creates a room, second player joins with .tictactoe/.ttt, then take turns typing 1-9. Type surrender to quit. Example: .tictactoe', category: 'GAMES' },
  { name: 'ttt', usage: '.ttt (join a waiting TicTacToe room)', description: 'Join a waiting TicTacToe room in this chat (alias of .tictactoe). Example: .ttt', category: 'GAMES' },
];

const GAMES_COMMANDS = new Set(gamesCommandDefinitions.map(c => c.name));
export function isGamesCommand(command) { return GAMES_COMMANDS.has(command); }

// ── sessions (one trivia + one riddle per chat) ─────────────────────────────

const SESSION_TTL_MS = 5 * 60 * 1000;
const triviaSessions = new Map(); // chatJid -> {question, options, answer, correctIndex, category, difficulty, askedBy, at, attempts}
const riddleSessions = new Map(); // chatJid -> {riddle, answer, askedBy, at, attempts}

function freshSession(map, chatJid) {
  const session = map.get(chatJid);
  if (!session) return null;
  if (Date.now() - session.at > SESSION_TTL_MS) { map.delete(chatJid); return null; }
  return session;
}

// Exposed for tests/debugging.
export function getGameSession(chatJid) {
  const trivia = freshSession(triviaSessions, chatJid);
  if (trivia) return { type: 'trivia', ...trivia };
  const riddle = freshSession(riddleSessions, chatJid);
  if (riddle) return { type: 'riddle', ...riddle };
  return null;
}

// ── helpers ──────────────────────────────────────────────────────────────────

function normalize(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function shuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function gameBox(platform, bodyLines) {
  return [
    '╭▣ 🎮 𝗤𝗨𝗘𝗘𝗡 𝗭𝗔𝗥𝗔 𝗠𝗗 ▣',
    `│ *${platform}*`,
    '│',
    ...bodyLines,
    '│',
    '╰────────────────◇',
    '',
    '👑 𝐐𝐔𝐄𝐄𝐍 𝐙𝐀𝐑𝐀 𝐌𝐃 👑',
  ].join('\n');
}

function senderOf(msg) {
  return msg.key.participant || msg.key.participantAlt || msg.key.remoteJid;
}

function triviaCorrect(session, rawText) {
  const n = normalize(rawText);
  if (!n) return false;
  if (/^[a-z]$/.test(n)) {
    const idx = 'abcdefghijklmnopqrstuvwxyz'.indexOf(n);
    if (idx < session.options.length) return idx === session.correctIndex;
  }
  if (n === normalize(session.answer)) return true;
  if (n === normalize(session.options[session.correctIndex])) return true;
  const answerNorm = normalize(session.answer);
  if (n.length >= 4 && answerNorm.includes(n)) return true;
  return false;
}

function riddleCorrect(session, rawText) {
  const n = normalize(rawText);
  const a = normalize(session.answer);
  if (!n || !a) return false;
  if (n === a) return true;
  if (n.length >= 4 && a.includes(n)) return true;
  if (a.length >= 4 && n.includes(a)) return true;
  return false;
}

// Try to answer the current game in this chat. Returns true when a game was
// active and the attempt was handled (right or wrong).
async function attemptAnswer({ sock, msg, rawText }) {
  const chatJid = msg.key.remoteJid;
  const text = String(rawText || '').trim();
  if (!text) return false;

  const trivia = freshSession(triviaSessions, chatJid);
  if (trivia) {
    if (triviaCorrect(trivia, text)) {
      triviaSessions.delete(chatJid);
      const lines = ['│ 🎉 *Correct!* Well done!', `│ ✅ Answer: ${trivia.answer}`];
      if (trivia.category) lines.push(`│ 📂 Category: ${trivia.category}`);
      await sock.sendMessage(chatJid, { text: gameBox('TRIVIA', lines) }, { quoted: msg }).catch(() => {});
    } else {
      trivia.attempts += 1;
      await sock.sendMessage(chatJid, { text: '❌ Not quite — try again! Reply with A, B, C or D (or .triviaanswer to reveal).' }, { quoted: msg }).catch(() => {});
    }
    return true;
  }

  const riddle = freshSession(riddleSessions, chatJid);
  if (riddle) {
    if (riddleCorrect(riddle, text)) {
      riddleSessions.delete(chatJid);
      await sock.sendMessage(chatJid, { text: gameBox('RIDDLE', ['│ 🎉 *Correct!* Well done!', `│ ✅ Answer: ${riddle.answer}`]) }, { quoted: msg }).catch(() => {});
    } else {
      riddle.attempts += 1;
      await sock.sendMessage(chatJid, { text: '❌ Not quite — try again! (or .riddleanswer to reveal)' }, { quoted: msg }).catch(() => {});
    }
    return true;
  }

  return false;
}

// Plain chat replies count as answers while a game is running in that chat.
// Long messages are treated as normal chat and ignored.
export async function handleGameAnswer({ sock, msg, body }) {
  const text = String(body || '').trim();
  if (!text || text.length > 48) return false;
  const chatJid = msg.key.remoteJid;
  // TicTacToe moves (1-9 / surrender) take priority while a game runs here.
  // The owner's own messages count too (the bot account is the owner's
  // number, so owner moves arrive with fromMe=true).
  if (await handleTicTacToeMove({ sock, msg, body: text }).catch(() => false)) return true;
  // Trivia/riddle plain answers are for other players, not the bot account.
  if (msg.key.fromMe) return false;
  if (!freshSession(triviaSessions, chatJid) && !freshSession(riddleSessions, chatJid)) return false;
  return attemptAnswer({ sock, msg, rawText: text });
}

// ── TRIVIA ───────────────────────────────────────────────────────────────────

async function triviaCommand({ sock, msg, reply }) {
  const chatJid = msg.key.remoteJid;
  const existing = freshSession(triviaSessions, chatJid);
  if (existing) {
    await reply(gameBox('TRIVIA', [
      '│ 🎮 A trivia is already running in this chat!',
      `│ ❓ ${existing.question}`,
      '│',
      ...existing.options.map((opt, i) => `│ ${'ABCDEFGH'[i]}) ${opt}`),
      '│',
      '│ 💬 Reply with A, B, C or D — or .triviaanswer to reveal',
    ]));
    return;
  }
  await react(sock, msg, '🎮');
  try {
    // The trivia upstream returns a transient 502 about half the time —
    // retry a few times before giving up.
    let result;
    let lastError = null;
    for (let attempt = 0; attempt < 3 && !result; attempt++) {
      try {
        result = await knightJson('/api/game/trivia');
      } catch (error) {
        lastError = error;
        if (error?.status === 429) throw error;
        console.warn(`[games:trivia] attempt ${attempt + 1} failed:`, error.message);
        if (attempt < 2) await new Promise(r => setTimeout(r, 1200));
      }
    }
    if (!result) throw lastError || new Error('Could not get a trivia question.');
    const question = result?.question;
    const answer = result?.answer;
    const rawOptions = Array.isArray(result?.options) ? result.options.map(o => String(o)) : [];
    if (!question || !answer || !rawOptions.length) throw new Error('The API returned an incomplete trivia question.');
    const opts = [...rawOptions];
    if (!opts.includes(String(answer))) opts[0] = String(answer);
    const options = shuffle(opts);
    const session = {
      question: String(question),
      options,
      answer: String(answer),
      correctIndex: options.indexOf(String(answer)),
      category: result.category ? String(result.category) : '',
      difficulty: result.difficulty ? String(result.difficulty) : '',
      askedBy: senderOf(msg),
      at: Date.now(),
      attempts: 0,
    };
    triviaSessions.set(chatJid, session);
    const lines = [
      `│ ❓ ${session.question}`,
      '│',
      ...options.map((opt, i) => `│ ${'ABCDEFGH'[i]}) ${opt}`),
      '│',
    ];
    if (session.category) lines.push(`│ 📂 Category: ${session.category}`);
    if (session.difficulty) lines.push(`│ ⚡ Difficulty: ${session.difficulty}`);
    lines.push('│', '│ 💬 Reply with A, B, C or D — or .answer <text>', '│ 🔑 .triviaanswer reveals the answer');
    await reply(gameBox('TRIVIA', lines));
  } catch (error) {
    console.error('[games:trivia]', error.message);
    await reply(apiErrorReply('trivia', error));
  }
}

async function triviaAnswerCommand({ msg, reply }) {
  const chatJid = msg.key.remoteJid;
  const session = freshSession(triviaSessions, chatJid);
  if (!session) {
    await reply('🎮 No trivia is running in this chat right now.\n\nStart one with .trivia');
    return;
  }
  triviaSessions.delete(chatJid);
  const letter = 'ABCDEFGH'[session.correctIndex] || '';
  await reply(gameBox('TRIVIA', [
    '│ 🔑 *Answer revealed!*',
    `│ ❓ ${session.question}`,
    '│',
    `│ ✅ Answer: ${letter ? `${letter}) ` : ''}${session.answer}`,
    ...(session.category ? [`│ 📂 Category: ${session.category}`] : []),
    '│',
    '│ 🎮 Type .trivia to play again',
  ]));
}

// ── RIDDLE ───────────────────────────────────────────────────────────────────

async function riddleCommand({ sock, msg, reply }) {
  const chatJid = msg.key.remoteJid;
  const existing = freshSession(riddleSessions, chatJid);
  if (existing) {
    await reply(gameBox('RIDDLE', [
      '│ 🧩 A riddle is already running in this chat!',
      `│ ❓ ${existing.riddle}`,
      '│',
      '│ 💬 Reply with your answer — or .riddleanswer to reveal',
    ]));
    return;
  }
  await react(sock, msg, '🧩');
  try {
    const result = await knightJson('/api/game/riddle');
    const riddle = result?.riddle;
    const answer = result?.answer;
    if (!riddle || !answer) throw new Error('The API returned an incomplete riddle.');
    riddleSessions.set(chatJid, {
      riddle: String(riddle),
      answer: String(answer),
      askedBy: senderOf(msg),
      at: Date.now(),
      attempts: 0,
    });
    await reply(gameBox('RIDDLE', [
      `│ ❓ ${riddle}`,
      '│',
      '│ 💬 Reply with your answer — or .answer <text>',
      '│ 🔑 .riddleanswer reveals the answer',
    ]));
  } catch (error) {
    console.error('[games:riddle]', error.message);
    await reply(apiErrorReply('riddle', error));
  }
}

async function riddleAnswerCommand({ msg, reply }) {
  const chatJid = msg.key.remoteJid;
  const session = freshSession(riddleSessions, chatJid);
  if (!session) {
    await reply('🧩 No riddle is running in this chat right now.\n\nStart one with .riddle');
    return;
  }
  riddleSessions.delete(chatJid);
  await reply(gameBox('RIDDLE', [
    '│ 🔑 *Answer revealed!*',
    `│ ❓ ${session.riddle}`,
    '│',
    `│ ✅ Answer: ${session.answer}`,
    '│',
    '│ 🧩 Type .riddle to play again',
  ]));
}

// ── ANSWER (explicit .answer <text>) ─────────────────────────────────────────

async function answerCommand({ sock, msg, args, reply }) {
  const text = (args || []).join(' ').trim();
  if (!text) {
    await reply('🎮 *Answer*\n\nType your answer after the command.\n\nExample:\n.answer Mogadishu\n\n(Or just reply normally while a game is running.)');
    return;
  }
  const handled = await attemptAnswer({ sock, msg, rawText: text });
  if (!handled) {
    await reply('🎮 No game is running in this chat right now.\n\nStart one with .trivia or .riddle');
  }
}

// ── TRUTH / DARE / TOD ───────────────────────────────────────────────────────

async function todCommand({ sock, msg, command, reply }) {
  await react(sock, msg, command === 'dare' ? '🔥' : '🎲');
  try {
    // /api/game/truth?type=dare only ever returns truths — the real dare
    // route is /api/game/dare. .tod picks one of the two at random.
    const requested = command === 'tod' ? (Math.random() < 0.5 ? 'truth' : 'dare') : command;
    const result = requested === 'dare'
      ? await knightJson('/api/game/dare')
      : await knightJson('/api/game/truth', { type: 'truth' });
    const text = result?.text;
    if (!text) throw new Error('The API returned an empty question.');
    // Label by what the API actually returned (result.type field).
    const kind = String(result?.type || requested).toLowerCase();
    const isDare = kind === 'dare';
    await reply(gameBox(isDare ? 'DARE' : 'TRUTH', [
      `│ ${isDare ? '🔥' : '💬'} ${text}`,
      '│',
      `│ 🎮 Type .${isDare ? 'dare' : 'truth'} again for another one`,
    ]));
  } catch (error) {
    console.error(`[games:${command}]`, error.message);
    await reply(apiErrorReply(command, error));
  }
}


// ── TICTACTOE (2-player, ONE global waiting room) ──────────────────────────
// Flow:
//   Player 1: .tictactoe            -> creates THE waiting room (❎)
//   Player 2: .tictactoe / .ttt     -> joins that waiting room as ⭕ — from
//             ANY chat (same group, DM, another group). The game starts
//             immediately and the board is sent to the room's chat AND to
//             the joiner's chat.
//   Turns:    current player types a number 1-9 (plain message, no prefix)
//             in the game chat OR in their own chat with the bot, or types
//             "surrender" / "give up" to quit. Board updates are mirrored
//             to both players' chats. Wrong turn / taken cell gets an error
//             reply and does NOT consume the turn.
//   Only the two players can play: a third person typing a move in the game
//   chat is rejected, and typing .tictactoe during a running game does not
//   join that game.
//   End:      win / draw / surrender / expiry (10 min waiting, 15 min idle)
//             deletes the room. A player can only be in one game at a time.
//   Identity: matches players by participant / participantAlt / remoteJid
//             (LID-safe) and accepts the owner's own moves (fromMe), since
//             the bot account is the owner's number.

const TTT_WAITING_TTL_MS = 10 * 60 * 1000;
const TTT_IDLE_TTL_MS = 15 * 60 * 1000;
const tttRooms = new Map(); // roomId -> room
const TTT_LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const TTT_CELL = { X: '❎', O: '⭕', '1': '1️⃣', '2': '2️⃣', '3': '3️⃣', '4': '4️⃣', '5': '5️⃣', '6': '6️⃣', '7': '7️⃣', '8': '8️⃣', '9': '9️⃣' };

function tttBoardLines(board) {
  const cells = board.map((v, i) => TTT_CELL[v || String(i + 1)]);
  return [cells.slice(0, 3).join(' '), cells.slice(3, 6).join(' '), cells.slice(6).join(' ')];
}

function tttWinnerOf(board) {
  for (const [a, b, c] of TTT_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  }
  return null;
}

function normalizeJid(jid) {
  return String(jid || '').replace(/:\d+@/, '@');
}

// Phone-number part of a JID (digits only).
function jidNumber(jid) {
  const m = String(jid || '').match(/(\d+)@/);
  return m ? m[1] : '';
}

// Best phone-number identity for this sender: prefer @s.whatsapp.net.
function senderPhoneNumber(msg, sock) {
  const k = msg.key || {};
  // Owner's own messages (fromMe): remoteJid in a DM is the OTHER person,
  // never the owner. The owner's identity is the bot account itself.
  if (k.fromMe) {
    const me = normalizeJid(sock?.user?.id || '');
    if (me.endsWith('@s.whatsapp.net')) return jidNumber(me);
    for (const j of [k.participantAlt, k.participant]) {
      if (j && String(j).endsWith('@s.whatsapp.net')) return jidNumber(j);
    }
    return '';
  }
  for (const j of [k.participantAlt, k.participant, k.remoteJid]) {
    if (j && String(j).endsWith('@s.whatsapp.net')) return jidNumber(j);
  }
  return '';
}

function pruneTttRooms() {
  const now = Date.now();
  for (const [id, room] of tttRooms) {
    const ttl = room.state === 'WAITING' ? TTT_WAITING_TTL_MS : TTT_IDLE_TTL_MS;
    if (now - room.updatedAt > ttl) tttRooms.delete(id);
  }
}

// All JID forms this message could identify the sender by (LID-safe).
function playerCandidates(msg, sock) {
  const k = msg.key || {};
  const set = new Set();
  if (k.fromMe) {
    const me = normalizeJid(sock?.user?.id || '');
    if (me) set.add(me);
    if (me.endsWith('@lid')) set.add(`${jidNumber(me)}@s.whatsapp.net`);
    for (const j of [k.participantAlt, k.participant]) {
      if (j) set.add(normalizeJid(j));
    }
    return set;
  }
  for (const j of [k.participantAlt, k.participant]) {
    if (j) set.add(normalizeJid(j));
  }
  // In a DM the remoteJid IS the other user; in a group it is the group
  // itself and must never identify a player.
  if (k.remoteJid && !k.remoteJid.endsWith('@g.us') && !k.participant) {
    set.add(normalizeJid(k.remoteJid));
  }
  return set;
}

function primaryJid(msg, sock) {
  const k = msg.key || {};
  if (k.fromMe) {
    const me = normalizeJid(sock?.user?.id || '');
    if (me) return me;
  }
  const preferred = k.participantAlt || k.participant;
  if (preferred) return normalizeJid(preferred);
  return normalizeJid(k.remoteJid || '');
}

function altJid(msg, primary, sock) {
  const k = msg.key || {};
  if (k.fromMe) {
    const me = normalizeJid(sock?.user?.id || '');
    if (me && me !== primary) return me;
    for (const j of [k.participant, k.participantAlt]) {
      if (j && normalizeJid(j) !== primary) return normalizeJid(j);
    }
    return null;
  }
  for (const j of [k.participant, k.participantAlt]) {
    if (j && normalizeJid(j) !== primary) return normalizeJid(j);
  }
  // DM only: remoteJid is the user themselves (no participant fields).
  if (!k.participant && !k.participantAlt && k.remoteJid && !k.remoteJid.endsWith('@g.us')) {
    const n = normalizeJid(k.remoteJid);
    if (n !== primary) return n;
  }
  return null;
}

function isPlayer(room, symbol, msg, sock) {
  const primary = symbol === 'X' ? room.playerX : room.playerO;
  const alt = symbol === 'X' ? room.playerXAlt : room.playerOAlt;
  if (!primary) return false;
  const cand = playerCandidates(msg, sock);
  if (cand.has(primary) || (alt && cand.has(alt))) return true;
  const num = senderPhoneNumber(msg, sock);
  if (num && (jidNumber(primary) === num || (alt && jidNumber(alt) === num))) return true;
  return false;
}

function roomOfPlayerMsg(msg, sock) {
  pruneTttRooms();
  for (const room of tttRooms.values()) {
    if (isPlayer(room, 'X', msg, sock) || isPlayer(room, 'O', msg, sock)) return room;
  }
  return null;
}

function waitingRoom() {
  pruneTttRooms();
  let found = null;
  for (const room of tttRooms.values()) {
    if (room.state === 'WAITING' && (!found || room.createdAt < found.createdAt)) found = room;
  }
  return found;
}

function waitingRoomInChat(chatJid) {
  pruneTttRooms();
  for (const room of tttRooms.values()) {
    if (room.state === 'WAITING' && room.chatJid === chatJid) return room;
  }
  return null;
}

function playingRoomInChat(chatJid) {
  pruneTttRooms();
  for (const room of tttRooms.values()) {
    if (room.state === 'PLAYING' && room.chatJid === chatJid) return room;
  }
  return null;
}

// Display label for a player in response text.
// Rule: NEVER show a LID/JID number in the message text. Use, in order:
//   1. the player's username/name (pushName, stored name, contact name)
//   2. their real phone number (@252... from a PN JID or LID->PN mapping)
//   3. a generic "Player X / Player O" label
// Internally the bot still uses the original JID for identity/mentions —
// mentions[] always keeps the real JID so WhatsApp can tag the player;
// only the visible text avoids JID numbers.
function tttPushName(msg) {
  return tttCleanName(msg?.pushName);
}

function tttCleanName(name) {
  const s = String(name || '').trim();
  if (!s || s.includes('@')) return '';
  return s;
}

function tttContactName(sock, jid, altJid, storedNum) {
  const contacts = sock?.contacts || {};
  for (const c of [jid, altJid, storedNum].filter(Boolean)) {
    const entry = contacts[normalizeJid(c)] || contacts[c];
    const name = tttCleanName(entry?.name || entry?.notify || entry?.pushName);
    if (name) return name;
  }
  return '';
}

async function tttRealNumber(sock, jid, altJid, storedNum) {
  for (const c of [storedNum, altJid, jid].filter(Boolean)) {
    const s = String(c);
    if (s.endsWith('@s.whatsapp.net')) return jidNumber(s);
    if (/^\d{8,15}$/.test(s)) return s;
  }
  if (jid && String(jid).endsWith('@lid')) {
    try {
      const pn = await sock?.signalRepository?.lidMapping?.getPNForLID?.(normalizeJid(jid));
      if (pn) return jidNumber(pn);
    } catch {}
  }
  return '';
}

async function tttDisplayMention(sock, jid, altJid, storedNum, opts = {}) {
  const name = tttCleanName(opts.name) || tttContactName(sock, jid, altJid, storedNum);
  const num = await tttRealNumber(sock, jid, altJid, storedNum);
  if (name && num) return `@${name} (+${num})`;
  if (name) return `@${name}`;
  if (num) return `@${num}`;
  return opts.fallbackLabel || 'Player';
}

function tttBoardText(room, statusLine, display = {}) {
  const lines = [
    '🎮 *TicTacToe Game*',
    '',
    statusLine,
    '',
    ...tttBoardLines(room.board),
    '',
    `▢ Player ❎: ${display.x || 'Player X'}`,
    `▢ Player ⭕: ${room.playerO ? (display.o || 'Player O') : '(waiting…)'}`,
  ];
  if (room.state === 'PLAYING') {
    lines.push('', '• Type a number (1-9) to place your symbol', '• Type *surrender* to give up');
  }
  return lines.join('\n');
}

// Decorated end-of-game screen: shows the winner, the loser, and the final
// board exactly as the game ended (no turn instructions anymore).
function tttFinalText(room, { winnerSymbol, reason }, display = {}) {
  const xPlayer = display.x || 'Player X';
  const oPlayer = room.playerO ? (display.o || 'Player O') : '(waiting…)';
  const lines = [
    '╭━━〔 🎮 𝗧𝗜𝗖𝗧𝗔𝗖𝗧𝗢𝗘 𝗙𝗜𝗡𝗔𝗟 〕━━╮',
    '┃',
  ];
  if (winnerSymbol) {
    const winnerIsX = winnerSymbol === 'X';
    const winner = winnerIsX ? xPlayer : oPlayer;
    const winnerSym = winnerIsX ? '❎' : '⭕';
    const loser = winnerIsX ? oPlayer : xPlayer;
    const loserSym = winnerIsX ? '⭕' : '❎';
    lines.push(
      `┃ 🏆 *WINNER:* ${winner} ${winnerSym}`,
      `┃ ❌ *LOSER:* ${loser} ${loserSym}`,
      '┃',
      `┃ ${reason}`,
      '┃',
      `┃ ▢ Player ❎: ${xPlayer}`,
      `┃ ▢ Player ⭕: ${oPlayer}`,
      '┃',
      '┃ 📋 *Final Board:*',
      ...tttBoardLines(room.board).map(l => `┃ ${l}`),
      '┃',
      '┃ 🎮 Type *.tictactoe* to play again!',
    );
  } else {
    lines.push(
      '┃ 🤝 *DRAW!*',
      '┃',
      `┃ ${reason}`,
      '┃',
      `┃ ▢ Player ❎: ${xPlayer}`,
      `┃ ▢ Player ⭕: ${oPlayer}`,
      '┃',
      '┃ 📋 *Final Board:*',
      ...tttBoardLines(room.board).map(l => `┃ ${l}`),
      '┃',
      '┃ 🎮 Type *.tictactoe* to play again!',
    );
  }
  lines.push('╰━━━━━━━━━━━━━━━━━━━━╯');
  return lines.join('\n');
}

// Send to the game's main chat AND mirror to each player's own last chat
// (so a player who joined/moved from a DM still sees every board update).
async function tttDisplayForRoom(sock, room) {
  return {
    x: await tttDisplayMention(sock, room.playerX, room.playerXAlt, room.playerXNum, { name: room.playerXName, fallbackLabel: 'Player X' }),
    o: room.playerO ? await tttDisplayMention(sock, room.playerO, room.playerOAlt, room.playerONum, { name: room.playerOName, fallbackLabel: 'Player O' }) : null,
  };
}

async function tttSend(sock, room, text, quotedMsg) {
  const mentions = [...new Set([room.playerX, room.playerO, room.currentTurn].filter(Boolean))];
  const body = { text: applyBotFont(text), mentions };
  const targets = new Map(); // chatJid -> quoted msg (or undefined)
  const quoteFor = (jid) => (quotedMsg && quotedMsg.key?.remoteJid === jid ? quotedMsg : undefined);
  targets.set(room.chatJid, quoteFor(room.chatJid));
  for (const chat of [room.lastChatX, room.lastChatO]) {
    if (chat && !targets.has(chat)) targets.set(chat, quoteFor(chat));
  }
  for (const [jid, quoted] of targets) {
    await sock.sendMessage(jid, body, quoted ? { quoted } : undefined).catch(() => {});
  }
}

async function tictactoeCommand({ sock, msg, args, reply }) {
  const chatJid = msg.key.remoteJid;
  const senderPrimary = primaryJid(msg, sock);
  await react(sock, msg, '🎮').catch(() => {});

  // Already in a game (in any chat)?
  const mine = roomOfPlayerMsg(msg, sock);
  if (mine) {
    const iAmX = isPlayer(mine, 'X', msg, sock);
    if (iAmX) mine.lastChatX = chatJid; else mine.lastChatO = chatJid;
    const pnMine = tttPushName(msg);
    if (pnMine) { if (iAmX) mine.playerXName = pnMine; else mine.playerOName = pnMine; }
    if (mine.state === 'WAITING') {
      await reply(`⏳ *Waiting for opponent*\n\nYou are ❎ (X) — you created this room. Another player can join with *.tictactoe* or *.ttt* as ⭕ (O), and the game starts immediately.\nType *surrender* to cancel.`);
      return;
    }
    const sym = iAmX ? '❎' : '⭕';
    const dispMine = await tttDisplayForRoom(sock, mine);
    const turnMine = mine.currentTurn === mine.playerX ? dispMine.x : dispMine.o;
    await tttSend(sock, mine, tttBoardText(mine, `🎮 Your game is still running (${sym}).\n🎲 Turn: ${turnMine}`), msg);
    return;
  }

  // Join the waiting room: same chat first, otherwise the one global
  // waiting room (even if it was created in a different chat).
  const roomToJoin = waitingRoomInChat(chatJid) || waitingRoom();
  if (roomToJoin) {
    // Never let the creator become a second X, and never let one person
    // take both slots: X stays X, the joiner is always O.
    if (isPlayer(roomToJoin, 'X', msg, sock)) {
      await reply(`⏳ *Waiting for opponent*\n\nYou are ❎ (X) — you created this room. Another player must join with *.tictactoe* or *.ttt* as ⭕ (O). You cannot join your own room as a second X.`);
      return;
    }
    roomToJoin.playerO = senderPrimary;
    roomToJoin.playerOAlt = altJid(msg, senderPrimary, sock);
    roomToJoin.playerONum = senderPhoneNumber(msg, sock);
    roomToJoin.playerOName = tttPushName(msg) || roomToJoin.playerOName || '';
    roomToJoin.lastChatO = chatJid;
    roomToJoin.state = 'PLAYING';
    roomToJoin.currentTurn = roomToJoin.playerX;
    roomToJoin.updatedAt = Date.now();
    const joinedHere = chatJid === roomToJoin.chatJid;
    const dispJoin = await tttDisplayForRoom(sock, roomToJoin);
    const status = `🎮 *TicTacToe Game Started!*\n\n${dispJoin.o} (⭕) joined the game!\nWaiting for ${dispJoin.x} (❎) to play...`;
    await tttSend(sock, roomToJoin, tttBoardText(roomToJoin, status, dispJoin), msg);
    if (!joinedHere) {
      await reply(`✅ You joined the TicTacToe game as ⭕!\n\nThe game board is also posted in the chat where it was created, and mirrored here. You can play right here: type a number (1-9) on your turn, or *surrender* to quit.`);
    }
    return;
  }

  // A game is running in this chat and this sender is not one of its players.
  const playingHere = playingRoomInChat(chatJid);
  if (playingHere) {
    const dispPlaying = await tttDisplayForRoom(sock, playingHere);
    await reply(`🎮 A TicTacToe game is already running here between ${dispPlaying.x} (❎) and ${dispPlaying.o} (⭕).\n\nOnly those two players can play this game. Wait for it to finish, then type *.tictactoe* to start a new one.`);
    return;
  }

  // Create a new waiting room (sender is ❎ / X).
  const room = {
    id: `tictactoe-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    chatJid,
    playerX: senderPrimary,
    playerXAlt: altJid(msg, senderPrimary, sock),
    playerXNum: senderPhoneNumber(msg, sock),
    playerXName: tttPushName(msg),
    playerO: null,
    playerOAlt: null,
    playerONum: '',
    playerOName: '',
    state: 'WAITING',
    board: Array(9).fill(null),
    currentTurn: senderPrimary,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastChatX: chatJid,
    lastChatO: null,
  };
  tttRooms.set(room.id, room);
  const dispCreated = await tttDisplayMention(sock, senderPrimary, room.playerXAlt, room.playerXNum, { name: room.playerXName, fallbackLabel: 'Player X' });
  await tttSend(sock, room,
    `⏳ *Waiting for opponent*\n\n` +
    `${dispCreated} (❎) created a TicTacToe room.\n\n` +
    `Another player: type *.tictactoe* or *.ttt* to join as ⭕ (from this chat or any chat with the bot).\n` +
    `Creator: type *surrender* to cancel.`
    , msg);
}

// Plain-message moves (1-9 / surrender) from either player, in any chat.
// Returns true when handled (even for errors) so normal chat is not answered.
export async function handleTicTacToeMove({ sock, msg, body }) {
  const chatJid = msg.key.remoteJid;
  const text = String(body || '').trim();
  const isSurrender = /^(surrender|give\s*up|quit)$/i.test(text);
  const isMove = /^[1-9]$/.test(text);
  if (!isSurrender && !isMove) return false;

  const room = roomOfPlayerMsg(msg, sock);
  if (!room) {
    // Third person typing a move in the game's main chat: reject clearly.
    const here = playingRoomInChat(chatJid);
    if (here) {
      const dispHere = await tttDisplayForRoom(sock, here);
      await sock.sendMessage(chatJid, {
        text: applyBotFont(`❌ Only ${dispHere.x} (❎) and ${dispHere.o} (⭕) can play this game.`),
        mentions: [here.playerX, here.playerO].filter(Boolean),
      }, { quoted: msg }).catch(() => {});
      return true;
    }
    return false;
  }

  const isX = isPlayer(room, 'X', msg, sock);
  if (isX) room.lastChatX = chatJid; else room.lastChatO = chatJid;
  const pn = tttPushName(msg);
  if (pn) { if (isX) room.playerXName = pn; else room.playerOName = pn; }

  // Creator can cancel a still-waiting room with surrender / give up.
  if (room.state === 'WAITING') {
    if (!isSurrender) return false;
    tttRooms.delete(room.id);
    const dispCancel = await tttDisplayForRoom(sock, room);
    await tttSend(sock, room, `❌ TicTacToe room cancelled by ${isX ? dispCancel.x : dispCancel.o}.\n\n🎮 Type *.tictactoe* to create a new room.`, msg);
    return true;
  }
  if (room.state !== 'PLAYING') return false;

  if (isSurrender) {
    const winnerSymbol = isX ? 'O' : 'X';
    const dispSur = await tttDisplayForRoom(sock, room);
    const surrendered = isX ? dispSur.x : dispSur.o;
    await tttSend(sock, room,
      tttFinalText(room, { winnerSymbol, reason: `🏳️ ${surrendered} surrendered!` }, dispSur), msg);
    tttRooms.delete(room.id);
    return true;
  }

  if ((isX ? room.playerX : room.playerO) !== room.currentTurn) {
    const dispTurnErr = await tttDisplayForRoom(sock, room);
    const turnErrText = room.currentTurn === room.playerX ? dispTurnErr.x : dispTurnErr.o;
    await sock.sendMessage(chatJid, { text: applyBotFont(`❌ Not your turn! ${turnErrText} is playing now.`), mentions: [room.currentTurn] }, { quoted: msg }).catch(() => {});
    return true;
  }

  const idx = parseInt(text, 10) - 1;
  if (room.board[idx]) {
    await sock.sendMessage(chatJid, { text: applyBotFont('❌ Invalid move! That position is already taken. Pick another number (1-9).') }, { quoted: msg }).catch(() => {});
    return true;
  }

  room.board[idx] = isX ? 'X' : 'O';
  room.updatedAt = Date.now();
  const winnerSymbol = tttWinnerOf(room.board);
  const isDraw = !winnerSymbol && room.board.every(Boolean);
  const winner = winnerSymbol === 'X' ? room.playerX : winnerSymbol === 'O' ? room.playerO : null;

  if (winner || isDraw) {
    const dispFinal = await tttDisplayForRoom(sock, room);
    const winnerDisplay = winnerSymbol === 'X' ? dispFinal.x : dispFinal.o;
    const finalText = winner
      ? tttFinalText(room, { winnerSymbol, reason: `🎉 ${winnerDisplay} (${winnerSymbol === 'X' ? '❎' : '⭕'}) wins the game!` }, dispFinal)
      : tttFinalText(room, { winnerSymbol: null, reason: '🤝 Game ended in a draw!' }, dispFinal);
    await tttSend(sock, room, finalText, msg);
    tttRooms.delete(room.id);
    return true;
  }

  room.currentTurn = isX ? room.playerO : room.playerX;
  const nextSymbol = room.currentTurn === room.playerX ? '❎' : '⭕';
  const dispNext = await tttDisplayForRoom(sock, room);
  const turnDisplay = room.currentTurn === room.playerX ? dispNext.x : dispNext.o;
  await tttSend(sock, room, tttBoardText(room, `🎲 Turn: ${turnDisplay} (${nextSymbol})`, dispNext), msg);
  return true;
}

// ── dispatcher ───────────────────────────────────────────────────────────────

export async function executeGamesCommand({ sock, msg, command, args, reply }) {
  switch (command) {
    case 'trivia':
      return triviaCommand({ sock, msg, reply });
    case 'triviaanswer':
      return triviaAnswerCommand({ msg, reply });
    case 'riddle':
      return riddleCommand({ sock, msg, reply });
    case 'riddleanswer':
      return riddleAnswerCommand({ msg, reply });
    case 'answer':
      return answerCommand({ sock, msg, args, reply });
    case 'truth':
    case 'dare':
    case 'tod':
      return todCommand({ sock, msg, command, reply });
    case 'tictactoe':
    case 'ttt':
      return tictactoeCommand({ sock, msg, args, reply });
    default:
      await reply(`❌ Unknown game command: .${command}`);
  }
}
