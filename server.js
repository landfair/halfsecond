// Xandyland (first called Half Second): party games for phones. It began as a
// buzzer where you win the buzz by tapping twice, as close to half a second apart as you can.
// The server is the single source of truth: it decides who buzzed first,
// counts the votes, and runs every timer, so all phones stay in sync.

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { analyzeCircle } = require('./circle');
const { newPuzzle, isHuman } = require('./human');
const Blackout = require('./blackout');
const Anthology = require('./anthology');
const Pass = require('./pass');
const Anthill = require('./anthill');
const Simpatico = require('./simpatico');
const Sure = require('./sure');
const SureAI = require('./sure-ai');
const PlumeBot = require('./plume-bot');
const Gerry = require('./gerry');
const GerryBot = require('./gerry-bot');
const store = require('./store');

const PORT = process.env.PORT || 3000;
const CHIP_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const WRONG_PENALTY = 3;
const TARGET_MS = 500; // half second style: aim to hold the button this long
const MAX_OFF_MS = Number(process.env.MAX_OFF_MS ?? 250); // further off than this doesn't count
const BUZZ_WINDOW_MS = Number(process.env.BUZZ_WINDOW_MS ?? 3000); // after the first player lets go, others get this long
const MAX_TAP_MS = 5000;
// The game master picks one of these for each round.
//   classic: the first buzz wins
//   half:    hold the button for as close to half a second as you can
//   circle:  draw the most perfect circle
const STYLES = ['classic', 'half', 'circle'];
const ROUNDS = 3;
const DEFAULT_STYLES = { 1: 'half', 2: 'circle', 3: 'classic' };
 const SCORINGS = ['after', 'before', 'flat', 'climb'];
const usesChips = (room) => room.scoring === 'after' || room.scoring === 'before';
const QUESTIONS_PER_ROUND = Number(process.env.QUESTIONS_PER_ROUND ?? 10); // rounds without chips
const pickStyle = (style, round) => (STYLES.includes(style) ? style : DEFAULT_STYLES[round]);
// Round 2: buzz in by drawing the most perfect circle.
const CIRCLE_WINDOW_MS = Number(process.env.CIRCLE_WINDOW_MS ?? 5000); // after the first circle, others get this long
const MIN_CIRCLE_SCORE = Number(process.env.MIN_CIRCLE_SCORE ?? 25); // below this a circle doesn't count
// After every buzz, everyone sees the math behind who got in, before judging starts.
const REVEAL_MS = Number(process.env.REVEAL_MS ?? 6000);
// Bad sport: voting Wrong when the majority votes Correct.
const BAD_SPORT_WARNING_AT = 3;
const BAD_SPORT_PENALTY_AT = 5; // lose half your points, then the count starts over
const MAX_PLAYERS = 16;
const MAX_NAME = 16;
const MAX_AVATAR_CHARS = 150_000; // a drawn profile picture, as a PNG data URL
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;
// A refresh or a brief signal drop shouldn't count as leaving: wait this long before moving on without them.
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS ?? 30000);
// Only our own script files run, so text a player types can never run as code even if a page forgot to escape it.
// Firebase Hosting serves the page in production, so firebase.json has the same headers (a test keeps them equal).
const GAME_SERVER = 'halfsecond-114012069888.us-east1.run.app';
const SECURITY_HEADERS = {
  'Content-Security-Policy': ["default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com', "img-src 'self' data:", `connect-src 'self' https://${GAME_SERVER} wss://${GAME_SERVER}`,
    "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'"].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => { res.set(SECURITY_HEADERS); next(); });
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
// The page may be served from Firebase Hosting while this server runs on Cloud Run.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ??
  [
    'https://xandyland.web.app',
    'https://xandyland.firebaseapp.com',
    'https://halfsecond.web.app',
    'https://halfsecond.firebaseapp.com',
    'https://halfsecond-97b54.web.app',
    'https://halfsecond-97b54.firebaseapp.com',
  ].join(',')).split(',').filter(Boolean);
const io = new Server(server, { cors: { origin: ALLOWED_ORIGINS }, maxHttpBufferSize: 300_000 }); // the biggest message is a drawing

// ---------- limits, so one visitor can't swamp the server ----------
// Generous, because a whole class can share one internet address.
const MAX_SOCKETS_PER_ADDRESS = 300;
const MAX_ROOMS_PER_ADDRESS = 120; // new games per 10 minutes
const MAX_WRONG_CODES = 12; // per phone, per minute, so codes can't be guessed by trying them all…
const MAX_WRONG_CODES_PER_ADDRESS = 300; // …nor from many tabs, without one joker locking out their whole class
/** Cloud Run adds the visitor's real address last; anything before it could be made up. */
const addressOf = (socket) => String(socket.handshake.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || socket.handshake.address;
/** Counts events per address in fixed windows. `hit` counts one; `over` only looks. */
function limiter(max, windowMs) {
  let counts = new Map();
  setInterval(() => { counts = new Map(); }, windowMs).unref();
  return { hit: (key) => counts.set(key, (counts.get(key) ?? 0) + 1), over: (key) => (counts.get(key) ?? 0) >= max };
}
const roomLimit = limiter(MAX_ROOMS_PER_ADDRESS, 10 * 60 * 1000);
const REPORT_EMAIL = process.env.REPORT_EMAIL ?? ''; // set on the server only: it must never be in the repo or the page
const reportTries = limiter(Number(process.env.MAX_REPORT_TRIES ?? 20), 10 * 60 * 1000); // per address
const poemLimit = limiter(Number(process.env.MAX_POEMS_PER_ADDRESS ?? 120), 10 * 60 * 1000); // poems shared, per address
const heartLimit = limiter(Number(process.env.MAX_HEARTS_PER_ADDRESS ?? 600), 10 * 60 * 1000); // hearts and reports, per address
const wrongCodes = limiter(MAX_WRONG_CODES, 60 * 1000);
const wrongCodesFrom = limiter(MAX_WRONG_CODES_PER_ADDRESS, 60 * 1000);
const socketsFrom = new Map(); // address -> open connections
io.use((socket, next) => ((socketsFrom.get(addressOf(socket)) ?? 0) >= MAX_SOCKETS_PER_ADDRESS ? next(new Error('Too many connections.')) : next()));

/** A player's secret seat token, as made by the page. Names like "constructor" would confuse lookups. */
const validToken = (token) => typeof token === 'string' && /^[\w-]{1,64}$/.test(token) && !(token in {});

/** @type {Map<string, Room>} */
const rooms = new Map();

// ---------- room helpers ----------

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function createRoom(code = newCode()) {
  const room = {
    code,
    players: [], // in join order; players[0] is the first to join
    gm: null, // token of the game master
    gmAway: null, // the game master someone is standing in for; they get the role back when they return
    tiebreaker: null, // token of the player who settles a tied vote
    phase: 'lobby', // lobby | ready | pricing | armed | reveal | voting | tiebreak | spending | roundover | over
    round: 1, // 1 to ROUNDS; each round ends when someone spends their last chip
    style: 'half', // how players buzz in this round: classic | half | circle (the game master picks)
    reveal: null, // the math behind the latest buzz
    pendingBuzzer: null, // who gets to answer once the reveal is over
    buzzer: null, // token of the player who buzzed in
    attempts: {}, // token -> each player's attempt this question (how long they held, or their circle)
    buzzResults: null, // everyone's taps, closest first, once the buzz is decided
    votes: {}, // token -> true (correct) | false (wrong)
    spends: {}, // token -> chip value
    lastResult: null,
    notes: [], // bad-sport warnings and penalties from the latest vote
    timer: null,
    cleanupTimer: null,
    game: 'trivia', // trivia (the buzzer game) | library (write fake answers, find the real one) | anthill (the building game)
    ant: null, // Anthill state for the current game
    dil: null, // Prisoner's Dilemma state for the current game
    com: null, // strategy of the commons
    din: null, // diner's dilemma
    gx: null, // gerryxander
    four: null, // Any Four state for the current game
    sim: null, // Simpatico state for the current game
    plume: null, // nom de plume state for the current game
    blackout: null, // blackout state for the current game
    pass: null, // consequences or exquisite corpse: the pages going around (see pass.js)
    sure: null, // Half Right state for the current game
    lib: null, // Library state for the current game
    open: null, // a game between visitors who don't know each other; see "play with anyone"
    openTimer: null,
    bootVotes: {}, // token -> tokens of the players who want them out
    banned: [], // { token, device } of removed players
    displays: new Set(), // socket ids of big screens (a laptop or TV everyone watches); not players
    // How questions get their point value (the game master picks in the lobby):
    //   after:  once an answer is judged correct, everyone else spends a chip; the answerer earns the average
    //   before: before the buzzer opens, every player spends a chip; the question is worth the average
    //   flat:   every question is worth the same (flatValue), 10 questions a round, no chips
    //   climb:  question 1 is worth 1, question 2 is worth 2, ... 10 questions a round, no chips
    scoring: 'after',
    questionValue: null, // what the current question is worth ("before", "flat" and "climb" scoring)
    flatValue: 5,
    questionNo: 0, // "flat" and "climb": questions started this round
    theme: 'fun', // fun | ewp (the NYU Expository Writing Program look, unlocked with the Konami code)
  };
  rooms.set(room.code, room);
  return room;
}

function newPlayer(token, name, socketId, avatar, device) {
  return { device: validToken(device) ? device : null, token, name, socketId, avatar, connected: true, score: 0, chips: new Set(CHIP_VALUES), badVotes: 0, likes: 0 };
}

/** Only accept a PNG data URL, so a drawing can't smuggle anything else into other players' pages. */
function cleanAvatar(avatar) {
  return typeof avatar === 'string' && avatar.length <= MAX_AVATAR_CHARS &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(avatar) ? avatar : null;
}

const find = (room, token) => room.players.find((p) => p.token === token);
/** The people here: connected players who aren't the nom de plume bot. */
const peopleHere = (room) => room.players.filter((p) => p.connected && !p.bot);
const nameOf = (room, token) => find(room, token)?.name ?? 'Someone';

/** Everyone who judges the current answer: connected players other than the one who buzzed. */
/** Everyone but the game master, who hosts and doesn't play. */
const contestants = (room) => room.players.filter((p) => p.token !== room.gm);
const judges = (room) => contestants(room).filter((p) => p.connected && p.token !== room.buzzer);

function cleanName(name) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';
  return clean in {} ? `${clean.slice(0, MAX_NAME - 1)}.` : clean; // "constructor" and the like would confuse lookups by name
}

const round1 = (n) => Math.round(n * 10) / 10;

// ---------- game flow ----------

function clearBuzz(room) {
  clearTimeout(room.timer);
  room.buzzer = null;
  room.tiebreaker = null;
  room.attempts = {};
  room.buzzResults = null;
  room.reveal = null;
  room.pendingBuzzer = null;
  room.votes = {};
  room.spends = {};
  room.majorityCorrect = false;
}

/** The buzzer closes until the game master opens it again: after every answer, miss or void,
 *  and before every question. It only ever opens when the game master taps Open buzzer. */
function endQuestion(room) {
  clearBuzz(room);
  room.phase = 'ready';
}

/** Everyone connected has had their go: no need to wait out the window. */
function checkBuzz(room) {
  if (room.phase !== 'armed' || !Object.keys(room.attempts).length) return;
  if (contestants(room).filter((p) => p.connected).every((p) => p.token in room.attempts)) resolveBuzz(room);
}

/** Rank everyone's attempt, then show the results to everybody before anyone answers.
 *  Half second: the hold closest to half a second wins. Circle: the roundest circle wins.
 *  An exact tie goes to whoever finished first. (Classic never gets here: the first buzz wins outright.) */
function resolveBuzz(room) {
  if (room.phase !== 'armed') return;
  clearTimeout(room.timer);
  const entries = Object.entries(room.attempts).map(([token, a]) => {
    const base = { token, name: nameOf(room, token), at: a.at };
    if (room.style === 'half') {
      const off = Math.abs(a.ms - TARGET_MS);
      return { ...base, ms: a.ms, off, counts: off <= MAX_OFF_MS, rank: off };
    }
    return { ...base, ...a.circle, counts: a.circle.score >= MIN_CIRCLE_SCORE, rank: -a.circle.score };
  }).sort((a, b) => a.rank - b.rank || a.at - b.at);
  const winner = entries.find((e) => e.counts);
  room.reveal = {
    style: room.style,
    entries: entries.map(({ token, at, rank, ...shown }) => shown),
    winnerName: winner ? winner.name : null,
  };
  room.pendingBuzzer = winner ? winner.token : null;
  room.phase = 'reveal';
  room.lastResult = null;
  room.notes = [];
  room.timer = setTimeout(() => {
    finishReveal(room);
    broadcast(room);
  }, REVEAL_MS);
}

/** After the math: the winner answers, or if nobody counted, the buzzer reopens for the same question. */
function finishReveal(room) {
  if (room.phase !== 'reveal') return;
  clearTimeout(room.timer);
  const { entries } = room.reveal;
  if (!room.pendingBuzzer) {
    room.lastResult = { kind: 'miss', style: room.style, taps: entries };
    endQuestion(room);
    return;
  }
  room.buzzResults = entries;
  room.phase = 'voting';
  room.buzzer = room.pendingBuzzer;
  room.pendingBuzzer = null;
  room.votes = {};
  checkVotes(room);
}

function tallyVotes(room) {
  const values = Object.values(room.votes);
  return { yes: values.filter((v) => v).length, no: values.filter((v) => !v).length };
}

function checkVotes(room) {
  if (room.phase !== 'voting') return;
  if (!judges(room).every((p) => p.token in room.votes)) return;
  const { yes, no } = tallyVotes(room);
  if (yes > no) markCorrect(room, { byMajority: true });
  else if (no > yes) markWrong(room);
  else {
    room.phase = 'tiebreak';
    pickTiebreaker(room);
  }
}

/** A random player who didn't buzz settles the tie. */
function pickTiebreaker(room) {
  const candidates = judges(room);
  const pick = candidates[Math.floor(Math.random() * candidates.length)];
  room.tiebreaker = pick ? pick.token : room.buzzer; // nobody else left: the buzzer calls it
}

function markWrong(room) {
  const p = find(room, room.buzzer);
  if (p) p.score -= WRONG_PENALTY;
  room.lastResult = { kind: 'wrong', name: nameOf(room, room.buzzer), penalty: WRONG_PENALTY, ...tallyVotes(room) };
  endQuestion(room);
}

/** A round ends as soon as anyone has spent their last chip; after the last round, the game is over. */
function roundIsOver(room) {
  return usesChips(room) ? contestants(room).some((p) => p.chips.size === 0) : room.questionNo >= QUESTIONS_PER_ROUND;
}
function endQuestionOrRound(room) {
  if (roundIsOver(room)) {
    clearBuzz(room);
    room.questionValue = null;
    room.phase = room.round < ROUNDS ? 'roundover' : 'over';
  } else {
    endQuestion(room);
  }
}

function markCorrect(room, { byMajority = false } = {}) {
  if (room.scoring !== 'after') {
    // The question's value was settled before the buzzer opened: pay it out now.
    const value = room.questionValue ?? 0;
    const winner = find(room, room.buzzer);
    if (winner) winner.score = round1(winner.score + value);
    room.lastResult = { kind: 'correct', name: nameOf(room, room.buzzer), points: value, spent: [] };
    room.questionValue = null;
    if (byMajority) flagBadSports(room);
    endQuestionOrRound(room);
    return;
  }
  room.majorityCorrect = byMajority; // strikes are counted once the chips are in, so a void can cancel them
  room.phase = 'spending';
  room.spends = {};
  room.lastResult = null;
  checkSpends(room);
}

/** Count a strike against everyone who voted Wrong when the majority voted Correct. */
function flagBadSports(room) {
  room.notes = [];
  for (const [token, vote] of Object.entries(room.votes)) {
    const p = find(room, token);
    if (vote || !p) continue;
    p.badVotes += 1;
    if (p.badVotes >= BAD_SPORT_PENALTY_AT) {
      const lost = round1(Math.max(0, p.score) / 2);
      p.score = round1(p.score - lost);
      p.badVotes = 0;
      room.notes.push({ kind: 'penalty', name: p.name, lost });
    } else if (p.badVotes === BAD_SPORT_WARNING_AT) {
      room.notes.push({ kind: 'warning', name: p.name, left: BAD_SPORT_PENALTY_AT - p.badVotes });
    }
  }
}

function checkSpends(room) {
  if (room.phase !== 'spending') return;
  if (!judges(room).every((p) => p.token in room.spends)) return;

  const spent = Object.entries(room.spends).map(([token, value]) => {
    find(room, token)?.chips.delete(value);
    return { name: nameOf(room, token), value };
  });
  const avg = spent.length ? spent.reduce((s, x) => s + x.value, 0) / spent.length : 0;
  const winner = find(room, room.buzzer);
  if (winner) winner.score = round1(winner.score + avg);
  room.lastResult = { kind: 'correct', name: nameOf(room, room.buzzer), points: round1(avg), spent };
  if (room.majorityCorrect) flagBadSports(room);

  endQuestionOrRound(room);
}

/** "Before" scoring: once every player has spent a chip on the question, it's worth the average. */
function checkPricing(room) {
  if (room.phase !== 'pricing') return;
  const pricers = contestants(room).filter((p) => p.connected && p.chips.size);
  if (!pricers.every((p) => p.token in room.spends)) return;
  const spent = Object.entries(room.spends).map(([token, value]) => {
    find(room, token)?.chips.delete(value);
    return { name: nameOf(room, token), value };
  });
  room.questionValue = spent.length ? round1(spent.reduce((s, x) => s + x.value, 0) / spent.length) : 0;
  room.lastResult = { kind: 'priced', value: room.questionValue, spent };
  room.spends = {};
  room.phase = 'ready';
}

// ---------- Library / Dictionary ----------
// Each round, the game master gives a prompt (a word, a book title…) and the real answer, secretly.
// Everyone else writes a convincing fake. All answers are shown together, then one at a time;
// players vote for the one they think is real, then the truth comes out and everyone can ❤️ a favorite.
// The game master role moves to the next player each round; there are as many rounds as players.
const GAMES = ['trivia', 'library', 'anthill', 'dilemma', 'commons', 'diner', 'gerry', 'four', 'simpatico', 'plume', 'sure', 'blackout', 'consequences', 'corpse'];
const PASSING = { consequences: 'draw', corpse: 'write' }; // games where pages go around the table
const LIB_SHOW_ALL_MS = Number(process.env.LIB_SHOW_ALL_MS ?? 6000); // all answers together
const LIB_FLASH_MS = Number(process.env.LIB_FLASH_MS ?? 4500); // then each answer on its own
const LIB_MAX_PROMPT = 200;
const LIB_MAX_ANSWER = 300;
const LIB_POINTS = { foundReal: 2, fooled: 1, stumped: 3, wroteReal: 2 };
const cleanText = (text, max) => (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim().slice(0, max);
const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const libWriters = (room) => room.players.filter((p) => p.connected && p.token !== room.gm);
const libWrote = (room, token) => room.lib.entries.some((e) => e.author === token) || room.lib.wroteReal.includes(token);
/** Who still has to guess: writers who didn't already write the real answer and have something to pick. */
const libGuessers = (room) => libWriters(room).filter((p) => !room.lib.wroteReal.includes(p.token));

function libNewRound(room) {
  clearTimeout(room.timer);
  Object.assign(room.lib, { prompt: null, entries: [], order: [], showIndex: -1, guesses: {}, favorites: {}, wroteReal: [], results: null, nextId: 1 });
  room.phase = 'prompt';
}

function libCheckWriting(room) {
  if (room.phase !== 'writing') return;
  if (libWriters(room).every((p) => libWrote(room, p.token))) libShow(room);
}

/** All the answers together, then each one on its own, then voting. */
function libShow(room) {
  clearTimeout(room.timer);
  room.lib.order = shuffle(room.lib.entries.map((e) => e.id));
  room.lib.showIndex = -1;
  room.phase = 'showing';
  const step = () => {
    if (room.phase !== 'showing') return;
    if (room.lib.showIndex >= room.lib.order.length - 1) libGuessing(room);
    else {
      room.lib.showIndex += 1;
      room.timer = setTimeout(step, LIB_FLASH_MS);
    }
    broadcast(room);
  };
  room.timer = setTimeout(step, LIB_SHOW_ALL_MS);
}

function libGuessing(room) {
  clearTimeout(room.timer);
  room.phase = 'guessing';
  libCheckGuessing(room);
}

function libCheckGuessing(room) {
  if (room.phase !== 'guessing') return;
  if (libGuessers(room).every((p) => p.token in room.lib.guesses)) libReveal(room);
}

function libReveal(room) {
  clearTimeout(room.timer);
  const lib = room.lib;
  const gained = {};
  const add = (token, n) => { gained[token] = (gained[token] ?? 0) + n; };
  for (const token of lib.wroteReal) add(token, LIB_POINTS.wroteReal);
  let found = 0;
  for (const [token, id] of Object.entries(lib.guesses)) {
    const entry = lib.entries.find((e) => e.id === id);
    if (!entry) continue;
    if (entry.isKey) { add(token, LIB_POINTS.foundReal); found++; }
    else if (entry.author !== token) add(entry.author, LIB_POINTS.fooled);
  }
  const stumped = !found && Object.keys(lib.guesses).length > 0;
  if (stumped) add(room.gm, LIB_POINTS.stumped);
  for (const [token, n] of Object.entries(gained)) {
    const p = find(room, token);
    if (p) p.score = round1(p.score + n);
  }
  lib.results = {
    gained: Object.fromEntries(Object.entries(gained).map(([token, n]) => [nameOf(room, token), n])),
    stumped,
    wroteReal: lib.wroteReal.map((token) => nameOf(room, token)),
    gmName: nameOf(room, room.gm),
  };
  room.phase = 'reveal';
}

/** Count the round's ❤️s, then pass the game master role to the next player (or end the game). */
function libNext(room) {
  const lib = room.lib;
  for (const id of Object.values(lib.favorites)) {
    const entry = lib.entries.find((e) => e.id === id);
    const author = entry && find(room, entry.author);
    if (author) author.likes += 1;
  }
  if (lib.roundNo >= lib.rounds) {
    room.phase = 'over';
    return;
  }
  lib.roundNo += 1;
  const at = room.players.findIndex((p) => p.token === room.gm);
  for (let k = 1; k <= room.players.length; k++) {
    const next = room.players[(at + k) % room.players.length];
    if (next.connected) { room.gm = next.token; break; }
  }
  room.gmAway = null; // it's a new round's asker now
  libNewRound(room);
}

/** The Library part of what a phone (or, with no token, the big screen) sees. Nothing secret before the reveal. */
function libView(room, token) {
  const lib = room.lib;
  if (!lib) return null;
  const isGM = !!token && token === room.gm;
  const reveal = room.phase === 'reveal';
  const shown = ['showing', 'guessing', 'reveal'].includes(room.phase);
  const entries = shown ? lib.order.map((id, i) => {
    const e = lib.entries.find((x) => x.id === id);
    return {
      id, n: i + 1, text: e.text,
      mine: !!token && e.author === token,
      isKey: reveal || isGM ? e.isKey : undefined,
      author: reveal ? nameOf(room, e.author) : undefined,
      votes: reveal ? Object.entries(lib.guesses).filter(([, g]) => g === id).map(([t]) => nameOf(room, t)) : undefined,
      likes: reveal ? Object.values(lib.favorites).filter((f) => f === id).length : undefined,
    };
  }) : [];
  const mine = token && lib.entries.find((e) => e.author === token && !e.isKey);
  return {
    roundNo: lib.roundNo, rounds: lib.rounds,
    prompt: room.phase === 'prompt' ? null : lib.prompt,
    key: isGM ? lib.entries.find((e) => e.isKey)?.text : undefined,
    entries, showIndex: lib.showIndex,
    myEntry: mine ? mine.text : null,
    wroteReal: !!token && lib.wroteReal.includes(token),
    myGuess: token ? lib.guesses[token] ?? null : null,
    myFav: token ? lib.favorites[token] ?? null : null,
    results: reveal ? lib.results : null,
  };
}

// ---------- Anthill (a building game by Rowan) ----------
// 2–4 players take turns placing a block from their hand on a 4×4 board (stacks up to 3 high),
// then draw from the bag. Groups of 4+ like colors score and leave the board; see anthill.js.
const ANT_HAND = { 2: 7, 3: 4, 4: 4 };
const antCurrent = (room) => room.ant.order[room.ant.turn];
// Team mode: everyone's points go into one pot, and the team wins by reaching the target before the
// blocks run out. Simulated games total about 30 with random play and 44 playing for the best
// immediate score, whatever the number of players (the bag is the same 60 blocks).
const ANT_TARGETS = { easy: 35, normal: 45, hard: 55 };
const antTeam = (room) => room.ant?.mode === 'team';
const antPot = (room) => room.players.reduce((t, p) => t + p.score, 0);

function antStart(room, mode, level) {
  const order = room.players.map((p) => p.token);
  const bag = Anthill.newBag();
  const hand = ANT_HAND[order.length];
  room.ant = {
    board: Anthill.emptyBoard(),
    bag,
    hands: Object.fromEntries(order.map((t) => [t, bag.splice(0, hand)])),
    order,
    turn: Math.floor(Math.random() * order.length), // a random player starts, then play goes in join order
    scored: Object.fromEntries(order.map((t) => [t, []])),
    events: [], // what the last move scored
    steps: [], // the last move's removals, in order, so screens can replay them (flash, then fall)
    moveId: 0,
    lastMove: null,
    choose: null, // a green that could finish two colors: who picks, and the options
    winner: null,
    instant: false,
    mode: mode === 'team' ? 'team' : 'compete',
    level: ANT_TARGETS[level] ? level : 'normal',
    target: ANT_TARGETS[level] ?? ANT_TARGETS.normal,
    result: null, // team: 'won' (target reached), 'lost' (blocks ran out) or 'greens' (three greens connected)
  };
  room.ant.firstName = nameOf(room, antCurrent(room));
  room.phase = 'turn';
}

/** The opponent to a player's right: the player before them in turn order (still here). */
function antRightOf(room, token) {
  const { order } = room.ant;
  const at = order.indexOf(token);
  for (let k = 1; k < order.length; k++) {
    const t = order[(at - k + order.length) % order.length];
    if (find(room, t)?.connected) return t;
  }
  return token;
}

function antCredit(room, token, group) {
  const p = find(room, token);
  if (p) p.score += group.points;
  room.ant.scored[token].push({ color: group.color, size: group.size, points: group.points });
  room.ant.events.push({ name: nameOf(room, token), color: group.color, size: group.size, points: group.points });
}

/** Score everything the last move set off, including blocks that drop or come uncovered.
 *  Returns false if it has to stop for a green choice (or the game ended). */
function antSettle(room) {
  const ant = room.ant;
  const scorer = antCurrent(room);
  for (;;) {
    if (antTeam(room) && antPot(room) >= ant.target) {
      ant.result = 'won';
      room.phase = 'over';
      return false;
    }
    if (antTeam(room) && Anthill.greenWin(ant.board)) {
      // In the team game, three connected greens end it in a loss: the colony was overrun.
      ant.result = 'greens';
      room.phase = 'over';
      return false;
    }
    if (Anthill.greenWin(ant.board)) {
      ant.winner = scorer;
      ant.instant = true;
      room.phase = 'over';
      return false;
    }
    const groups = Anthill.scoringGroups(ant.board);
    if (!groups.length) return true;
    const { free, contested } = Anthill.splitConflicts(groups);
    if (free.length) {
      // Score them all, then take them off together: removing one first would drop blocks and
      // leave the others' positions out of date.
      for (const g of free) antCredit(room, scorer, g);
      ant.steps.push({ before: ant.board.map((s) => [...s]), removed: free.flatMap((g) => g.cells) });
      ant.board = Anthill.removeBlocks(ant.board, free.flatMap((g) => g.cells));
      continue;
    }
    ant.choose = { chooser: antTeam(room) ? scorer : antRightOf(room, scorer), options: contested };
    room.phase = 'choose';
    return false;
  }
}

/** Draw a block, then pass the turn to the next player who still has blocks (or end the game). */
function antEndTurn(room, { draw = true } = {}) {
  const ant = room.ant;
  const me = antCurrent(room);
  if (draw && ant.bag.length) ant.hands[me].push(ant.bag.shift());
  if (!Anthill.legalSquares(ant.board).length) return antOver(room);
  for (let k = 1; k <= ant.order.length; k++) {
    const i = (ant.turn + k) % ant.order.length;
    const t = ant.order[i];
    if (ant.hands[t].length && find(room, t)?.connected) {
      ant.turn = i;
      room.phase = 'turn';
      return;
    }
  }
  antOver(room); // nobody (still here) has a block left
}

function antOver(room) {
  if (antTeam(room)) {
    room.ant.result = antPot(room) >= room.ant.target ? 'won' : 'lost';
    room.phase = 'over';
    return;
  }
  const best = Math.max(...room.players.map((p) => p.score));
  room.ant.winner = room.players.find((p) => p.score === best)?.token ?? null;
  room.phase = 'over';
}

function antView(room, token) {
  const ant = room.ant;
  if (!ant) return null;
  const hidden = Anthill.allBlocks(ant.board).filter((b) => !b.visible).map(({ x, y, z }) => [x, y, z]);
  return {
    board: ant.board,
    hidden,
    legal: room.phase === 'turn' ? Anthill.legalSquares(ant.board) : [],
    turnName: room.phase === 'turn' || room.phase === 'choose' ? nameOf(room, antCurrent(room)) : null,
    myTurn: room.phase === 'turn' && antCurrent(room) === token,
    myHand: token ? ant.hands[token] ?? [] : null,
    bag: ant.bag.length,
    scored: Object.fromEntries(Object.entries(ant.scored).map(([t, g]) => [nameOf(room, t), g])),
    events: ant.events,
    steps: ant.steps,
    moveId: ant.moveId,
    lastMove: ant.lastMove,
    firstName: ant.firstName,
    choose: room.phase === 'choose' ? {
      chooserName: nameOf(room, ant.choose.chooser),
      mine: ant.choose.chooser === token,
      options: ant.choose.options.map(({ color, size, points, cells }) => ({ color, size, points, cells })),
    } : null,
    winner: ant.winner ? nameOf(room, ant.winner) : null,
    instant: ant.instant,
    mode: ant.mode ?? 'compete',
    level: ant.level ?? 'normal',
    target: ant.target ?? ANT_TARGETS.normal,
    pot: antPot(room),
    result: ant.result ?? null,
  };
}

// ---------- Prisoner's Dilemma (2–8 players) ----------
// Each round everyone secretly chooses to cooperate or defect, then all the choices are revealed.
// The game lasts 5–11 rounds, picked at random and kept secret until it's over.
const DIL_MIN_ROUNDS = 5;
const DIL_MAX_ROUNDS = 11;
const DIL_RESULT_MS = Number(process.env.DIL_RESULT_MS ?? 5000); // how long each round's result shows
const DIL_MAX_PLAYERS = 8;
// [my points, their points] for [my choice][their choice]: two players
const DIL_PAYOFF = { C: { C: [3, 3], D: [0, 5] }, D: { C: [5, 0], D: [1, 1] } };
// Any number (with two, the same table): everyone cooperates, 3 each. One defects: 5 for them, 0 for the rest.
// Some defect but not all: 2 each for them, 0 for the rest. Everyone defects: 1 each.
// Defecting always pays you more, but everyone cooperating beats everyone defecting.
const DIL_POINTS = { allC: 3, lone: 5, some: 2, allD: 1, sucker: 0 };
// Everyone who averages what everyone cooperating earns (3 a round) wins: defecting on the others is how you get
// ahead of it, and how they fall behind it.
const DIL_BAR = 3;
/** Each player's average a round (over the rounds they played), and who made the bar. */
function dilStandings(room) {
  const played = {}, got = {};
  for (const r of room.dil.history) for (const [n, pts] of Object.entries(r.points)) { played[n] = (played[n] ?? 0) + 1; got[n] = (got[n] ?? 0) + pts; }
  const average = Object.fromEntries(Object.keys(played).map((n) => [n, got[n] / played[n]]));
  const here = new Set(room.players.filter((p) => !p.booted).map((p) => p.name));
  return { average, winners: Object.keys(average).filter((n) => here.has(n) && average[n] >= DIL_BAR) };
}
function dilPoints(picks) {
  const n = Object.keys(picks).length, d = Object.values(picks).filter((c) => c === 'D').length;
  const pts = d === 0 ? DIL_POINTS.allC : d === n ? DIL_POINTS.allD : d === 1 ? DIL_POINTS.lone : DIL_POINTS.some;
  return Object.fromEntries(Object.entries(picks).map(([k, c]) => [k, c === 'D' || d === 0 ? pts : DIL_POINTS.sucker]));
}

function dilStart(room) {
  room.dil = {
    rounds: DIL_MIN_ROUNDS + Math.floor(Math.random() * (DIL_MAX_ROUNDS - DIL_MIN_ROUNDS + 1)), // secret
    round: 1,
    picks: {},
    history: [],
  };
  room.phase = 'choosing';
}

/** The round is in when everyone still here has chosen (and at least two have). Anyone gone sits it out. */
function dilCheck(room) {
  if (room.phase !== 'choosing') return;
  const { picks } = room.dil;
  const playing = room.players.filter((p) => p.token in picks && !p.booted);
  if (playing.length < 2 || room.players.some((p) => p.connected && !p.booted && !(p.token in picks))) return;
  const byName = Object.fromEntries(playing.map((p) => [p.name, picks[p.token]]));
  const points = dilPoints(byName);
  for (const p of playing) p.score += points[p.name];
  room.dil.history.push({ round: room.dil.round, picks: byName, points });
  room.phase = 'result';
  clearTimeout(room.timer);
  room.timer = setTimeout(() => dilAdvance(room), DIL_RESULT_MS);
}

function dilAdvance(room) {
  if (room.phase !== 'result') return;
  if (room.dil.round >= room.dil.rounds) room.phase = 'over';
  else {
    room.dil.round += 1;
    room.dil.picks = {};
    room.phase = 'choosing';
  }
  broadcast(room);
}

function dilView(room, token) {
  const dil = room.dil;
  if (!dil) return null;
  const over = room.phase === 'over';
  return {
    round: dil.round,
    rounds: over ? dil.rounds : null, // never sent before the end
    history: dil.history,
    myPick: token ? dil.picks[token] ?? null : null,
    picked: Object.fromEntries(room.players.map((p) => [p.name, p.token in dil.picks])),
    lastRound: room.phase === 'result' && dil.round >= dil.rounds,
    payoff: DIL_PAYOFF,
    points: DIL_POINTS,
    bar: DIL_BAR,
    ...(over ? dilStandings(room) : { average: null, winners: null }),
    bots: over ? botsRevealed(room, dil) : null,
  };
}

// ---------- gerryxander (2 or 3 players) ----------
// Cut and freeze on a 6×6 map of colored voters (see gerry.js). The cutter, picked at random, turns the plain map into
// legal districts. Then the players take turns: freeze one district that isn't frozen (it can't change again, unless it
// falls out of bounds), and redraw everything else that isn't frozen. After every round comes a census: new voters
// move in, so a district's legal size shifts, and a frozen district that's now out of bounds unfreezes. Only a district
// within bounds can be frozen; if none can, the mover just redraws. If the census leaves no legal map at all, the most
// recently frozen districts unfreeze, one at a time, until there is one.
// There are always four rounds: freezing the second-last district freezes the last, and while everything's frozen the
// turn passes, until a census unfreezes something. (Ending early instead gave the first player a clear edge.) The last
// round has its census too, just before the vote; without it, moving last did. Each district goes to the color with the
// most voters in it (a tie goes to nobody), and whoever carries the most districts wins. If that's a tie, it's whoever
// has more of their own voters in the districts they carried.
const GX_MAX_PLAYERS = 3, GX_ROUNDS = 4;
const gxEvery = (gx) => Gerry.colorsOf(gx.cells).length; // a round: how many moves between censuses
const gxMaxMoves = (gx) => GX_ROUNDS * gxEvery(gx);
const gxBoard = (gx) => Gerry.boardOf(gx.cells); // 5 districts for two players, 9 for three
function gxStart(room) {
  const { cells, map, events } = (room.players.length > 2 ? Gerry.three : Gerry.two).generate();
  const seating = shuffle(room.players.map((p) => p.token));
  room.gx = {
    id: crypto.randomUUID(), // tells a rematch from the game before it, which had the same code
    cells, map, frozen: {}, order: [], // district -> the name of who froze it; the districts in the order they froze
    colors: Object.fromEntries(room.players.map((p, k) => [p.token, Gerry.PARTIES[k]])),
    seating, cutter: seating[0], turn: seating[0], step: 0, last: null, passed: [], result: null,
    census: { step: 0, events, unfrozen: [], stuck: [] }, // the dice that placed the first voters
  };
  room.gx.freezable = gxFreezable(room.gx);
  for (const p of room.players) p.score = 0;
  room.phase = 'gx-turn';
}

/**
 * Districts the mover may freeze now: within bounds, and leaving a legal map possible for the rest. Worked out once
 * per move. When the map is legal as it stands (no census has upset it), every district that isn't frozen qualifies.
 */
function gxFreezable(gx) {
  const G = gxBoard(gx);
  gx.known = {}; // a legal map for each choice (a district to freeze, or 'none'), for "make it legal" to fall back on
  const open = [...Array(G.SEATS).keys()].filter((d) => !(d in gx.frozen));
  if (G.check(gx.map, gx.map, gx.cells, gx.order).ok) return open;
  const [lo, hi] = G.band(gx.cells), ok = (d) => { const n = Gerry.population(gx.map, gx.cells, d); return n >= lo && n <= hi; };
  // Freezing the second-last freezes the last as it's drawn, so that one has to be legal already.
  const rest = (d) => (open.length > 2 ? (gx.known[d] = G.repair(gx.map, gx.cells, [...gx.order, d])) : G.check(gx.map, gx.map, gx.cells, [...gx.order, d]).ok);
  const can = open.filter((d) => ok(d) && rest(d));
  if (!can.length) gx.known.none = gx.legal;
  return can;
}

function gxVote(room) {
  const gx = room.gx, G = gxBoard(gx);
  gx.counting = false;
  for (const d of [...Array(G.SEATS).keys()]) if (!(d in gx.frozen)) gx.frozen[d] = null;
  const districts = G.tally(gx.map, gx.cells);
  const colors = Gerry.colorsOf(gx.cells), won = (c) => districts.filter((d) => d.winner === c);
  const seats = Object.fromEntries(colors.map((c) => [c, won(c).length]));
  const own = Object.fromEntries(colors.map((c) => [c, won(c).reduce((t, d) => t + d[c], 0)])); // their voters in the districts they carried
  const best = (list, by) => list.filter((c) => by[c] === Math.max(...list.map((x) => by[x])));
  const first = best(colors, seats), top = best(first, own);
  for (const p of room.players) p.score = seats[gx.colors[p.token]] ?? 0;
  gx.result = { districts, seats, own, winner: top.length === 1 ? top[0] : null, tiebreak: first.length > 1 && top.length === 1 };
  room.phase = 'over';
}

/** A move: the cutter's first map, or a freeze and a redraw of the rest. Returns an error, or nothing. */
function gxMove(room, player, { freeze, map } = {}) {
  const gx = room.gx, G = gxBoard(gx);
  if (room.phase !== 'gx-turn' || gx.turn !== player.token) return 'It isn’t your turn.';
  const frozen = Object.keys(gx.frozen).map(Number), freezable = gx.freezable;
  if (gx.step === 0) {
    if (freeze != null) return 'The first map is drawn without freezing anything.';
  } else if (freeze == null) {
    if (freezable.length) return 'Choose a district to freeze.';
  } else {
    if (!Number.isInteger(freeze) || frozen.includes(freeze) || freeze < 0 || freeze >= G.SEATS) return 'Choose a district to freeze.';
    if (!freezable.includes(freeze)) return `District ${freeze + 1} can’t be frozen: it, or the last district left, is out of bounds.`;
    frozen.push(freeze);
  }
  const open = G.SEATS - frozen.length;
  if (open > 1) {
    const c = G.check(map, gx.map, gx.cells, frozen);
    if (!c.ok) return c.errors.map((e) => (typeof e === 'string' ? e : `District ${e.d + 1} ${e.text}.`)).join(' ');
    gx.map = c.map;
  }
  if (freeze != null) { gx.frozen[freeze] = player.name; gx.order.push(freeze); }
  gx.last = { by: player.name, freeze: freeze ?? null };
  gx.step++;
  // The last district can't be redrawn, so it freezes too.
  if (open === 1) for (let d = 0; d < G.SEATS; d++) if (!(d in gx.frozen)) { gx.frozen[d] = player.name; gx.order.push(d); }
  gx.passed = [];
  for (let rolled = null; ;) {
    if (gx.step % gxEvery(gx) === 0) rolled = gx.census = gxCensus(gx, rolled);
    if (gx.step >= gxMaxMoves(gx)) { // the last census is rolled for everyone to see, then the votes are counted
      Object.assign(gx, { counting: true, turn: null, freezable: [] });
      return;
    }
    gx.turn = gxNext(room);
    if (gx.order.length < G.SEATS) break;
    gx.passed.push(gx.turn); // nothing to do while everything's frozen
    gx.step++;
  }
  gx.freezable = gxFreezable(gx);
}

/** The census after a round. If turns were passed since the last one, `before`, it's added on, so the dice play in one go. */
function gxCensus(gx, before) {
  const G = gxBoard(gx), unfrozen = [], stuck = [];
  if (gx.step >= gxMaxMoves(gx)) return { step: gx.step, events: [...(before?.events ?? []), ...Gerry.grow(gx.cells).events], unfrozen, stuck };
  // Roll it (again, in the rare case that it leaves no legal map even with nothing frozen).
  const were = JSON.stringify(gx.cells);
  let events;
  for (let t = 0; t < 8; t++) { gx.cells = JSON.parse(were); ({ events } = Gerry.grow(gx.cells)); if (G.repair(gx.map, gx.cells, [])) break; }
  const [lo, hi] = G.band(gx.cells);
  const thaw = (d) => { delete gx.frozen[d]; gx.order = gx.order.filter((x) => x !== d); };
  for (const d of [...gx.order]) {
    const n = Gerry.population(gx.map, gx.cells, d);
    if (n < lo || n > hi) { thaw(d); unfrozen.push(d); }
  }
  while (!(gx.legal = G.repair(gx.map, gx.cells, gx.order)) && gx.order.length) { const d = gx.order.at(-1); thaw(d); stuck.push(d); }
  return { step: gx.step, events: [...(before?.events ?? []), ...events], unfrozen, stuck };
}

/** Whose turn is next: with three, anyone who's gone is passed over; with two, the game waits for them. */
function gxNext(room) {
  const seats = room.gx.seating, at = seats.indexOf(room.gx.turn);
  const after = seats.map((_, k) => find(room, seats[(at + 1 + k) % seats.length])).filter((p) => p && !p.booted);
  return ((after.length > 2 && after.find((p) => p.connected)) || after[0]).token;
}
/** After someone goes: the turn passes on, or if a removal leaves one player, the votes are counted as the map stands. */
function gxCheck(room) {
  const gx = room.gx;
  if (room.phase !== 'gx-turn') return;
  if (gx.counting) return;
  const seated = gx.seating.map((t) => find(room, t)).filter((p) => p && !p.booted), mover = seated.find((p) => p.token === gx.turn);
  if (seated.length < 2) return gxVote(room);
  if (!mover || (!mover.connected && seated.length > 2)) gx.turn = gxNext(room);
}

function gxView(room, token) {
  const gx = room.gx;
  if (!gx) return null;
  const G = gxBoard(gx), name = (t) => room.players.find((p) => p.token === t)?.name ?? null;
  return {
    id: gx.id, size: Gerry.SIZE, seats: G.SEATS,
    cells: gx.cells, map: gx.map, frozen: gx.frozen, step: gx.step, last: gx.last, passed: (gx.passed ?? []).map(name),
    band: G.band(gx.cells), freezable: room.phase === 'gx-turn' ? gx.freezable : [],
    census: gx.census, censusEvery: gxEvery(gx), counting: !!gx.counting, maxMoves: gxMaxMoves(gx),
    cutter: name(gx.cutter), turn: room.phase === 'gx-turn' ? name(gx.turn) : null,
    colors: Object.fromEntries(Object.entries(gx.colors).map(([t, c]) => [name(t), c])),
    myColor: token ? gx.colors[token] ?? null : null,
    result: gx.result,
  };
}

// ----- the gerryxander bot -----
// In the lobby, the game master can add one or two bots (see gerry-bot.js). A bot waits for the census dice to finish
// on everyone's phone, which says when they have (gx-seen), so it never moves in the middle of them.
const gxBotDue = new WeakMap(); // a game's state -> { step, timer }. Not saved: after a restart it's set again.
/** About how long the screens take to play a census back, in ms (the frames are in gxFrames, in app.js). */
const gxCensusMs = (gx) => gx.census.events.reduce((t, e) => t + e.rolls.length * 1400, 0);
function gerryBot(room, seen = false) {
  const gx = room.gx;
  if (room.game !== 'gerry' || !gx || room.phase !== 'gx-turn') return;
  if (gx.counting) { // the last census is being rolled: count the votes once everyone's seen it
    const due = gxBotDue.get(gx);
    if (due?.step === gx.step && !seen) return;
    clearTimeout(due?.timer);
    const timer = setTimeout(() => { if (rooms.get(room.code) === room && room.gx === gx && gx.counting) { gxVote(room); broadcast(room); } }, process.env.BOT_MS ? 5 : seen ? 1500 : gxCensusMs(gx) + 1500);
    gxBotDue.set(gx, { step: gx.step, timer });
    return;
  }
  const bot = room.players.find((p) => p.bot && p.token === gx.turn), due = gxBotDue.get(gx), step = gx.step;
  if (!bot || (due?.step === step && !seen)) return;
  clearTimeout(due?.timer);
  const dice = !seen && !process.env.BOT_MS && gx.census?.step === step ? gxCensusMs(gx) : 0;
  const timer = setTimeout(() => {
    if (rooms.get(room.code) !== room || room.gx !== gx || room.phase !== 'gx-turn' || gx.step !== step || !room.players.includes(bot)) return;
    const color = gx.colors[bot.token], move = GerryBot.plan(gx, color, { maxMoves: gxMaxMoves(gx) });
    const error = move ? gxMove(room, bot, move) : 'no move';
    if (error) { // it should always have one; if not, make the plainest legal move
      console.error('gerryxander bot:', error);
      const freeze = step && gx.freezable.length ? gx.freezable[0] : null;
      if (gxMove(room, bot, { freeze, map: gx.known[freeze ?? 'none'] ?? gx.map })) return;
    }
    broadcast(room);
  }, dice + BOT_MS());
  gxBotDue.set(gx, { step, timer });
}

// ---------- bots for the dilemma games ----------
// Before a game of prisoner's dilemma, strategy of the commons or diner's dilemma starts, the game master can add one
// or two bots. Each gets a secret personality for the game (two bots never share one), revealed only at the end.
// A personality decides whether to cooperate or betray from how the others treated it: in prisoner's dilemma a
// betrayal is someone defecting; in diner's dilemma, someone splurging; in the commons, someone adding a cow to a
// pasture that ends the year crowded. Cooperating in the commons means butchering a cow when the pasture is crowded,
// buying one only when there's room, and otherwise sowing; betraying means buying a cow regardless.
const DILEMMA_GAMES = { dilemma: 'choosing', commons: 'com-choose', diner: 'din-order' }; // game -> the phase they choose in
const MAX_BOTS = 2;
const ROBOTS = [{ name: 'Rob the bot', color: '#7aa6c2' }, { name: 'Ruth the bot', color: '#c9a0dc' }];
const robotAvatar = (color) => `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="${color}"/><path d="M24 5v6" stroke="#22303a" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="5" r="3" fill="#e9c46a"/><rect x="9" y="11" width="30" height="27" rx="6" fill="#eef2f4" stroke="#22303a" stroke-width="3"/><circle cx="18" cy="22" r="4" fill="#22303a"/><circle cx="30" cy="22" r="4" fill="#22303a"/><path d="M17 31h14" stroke="#22303a" stroke-width="3" stroke-linecap="round"/></svg>`).toString('base64')}`;
const BOT_MS = process.env.BOT_MS ? () => Number(process.env.BOT_MS) : () => 1500 + Math.random() * 2500; // time to "think"
const botPending = new WeakMap(); // a game's state -> the bot moves already on their way
const dilemmaState = (room) => ({ dilemma: room.dil, commons: room.com, diner: room.din })[room.game];
const dilemmaTurn = (room) => ({ dilemma: room.dil?.round, commons: room.com?.year, diner: room.din?.night })[room.game];
const flip = (p) => Math.random() < p;
const other = (m) => (m === 'C' ? 'D' : 'C');

// Each personality: what it's called at the end, and its move ('C' cooperate or 'D' betray) given what it remembers.
const MINDS = {
  saint: { name: 'always cooperates', play: () => 'C' },
  shark: { name: 'always betrays', play: () => 'D' },
  coin: { name: 'flips a coin every time', play: () => (flip(0.5) ? 'C' : 'D') },
  alternate: { name: 'alternates: cooperates, betrays, cooperates…', play: (m) => (m.rounds % 2 ? 'D' : 'C') },
  tft: { name: 'tit for tat: cooperates, then does what was done to it last time', play: (m) => (m.betrayed(1) ? 'D' : 'C') },
  tf2t: { name: 'tit for two tats: hits back only after two betrayals in a row', play: (m) => (m.betrayed(1) && m.betrayed(2) ? 'D' : 'C') },
  t2t: { name: 'two tits for a tat: hits back twice for every betrayal', play: (m) => (m.betrayed(1) || m.betrayed(2) ? 'D' : 'C') },
  suspicious: { name: 'suspicious tit for tat: betrays first, then does what was done to it', play: (m) => (!m.rounds || m.betrayed(1) ? 'D' : 'C') },
  generous: { name: 'generous tit for tat: hits back, but forgives 1 time in 3', play: (m) => (m.betrayed(1) && !flip(1 / 3) ? 'D' : 'C') },
  grudge: { name: 'cooperates until betrayed, then never again', play: (m) => (m.betrayals() ? 'D' : 'C') },
  grudge2: { name: 'cooperates until betrayed twice, then never again', play: (m) => (m.betrayals() >= 2 ? 'D' : 'C') },
  sour: { name: 'betrays until it’s cooperated with, then cooperates for good', play: (m) => (m.everSpared() ? 'C' : 'D') },
  pavlov: { name: 'Pavlov: repeats what it did if nobody betrayed it, switches if somebody did', play: (m) => (!m.rounds ? 'C' : m.betrayed(1) ? other(m.mine(1)) : m.mine(1)) },
  sneaky: { name: 'mostly cooperates, but betrays at random 1 time in 5', play: () => (flip(0.2) ? 'D' : 'C') },
};

/** What a bot remembers: each past round, as its own move and whether anyone else betrayed it. */
function botMemory(room, bot) {
  const rounds = (({ dilemma: room.dil?.history, commons: room.com?.history, diner: room.din?.history })[room.game] ?? []).map((r) => {
    const moves = r.picks ?? r.orders;
    const isD = (n) => (room.game === 'dilemma' ? moves[n] === 'D' : room.game === 'diner' ? moves[n] === 'dear' : moves[n] === 'add' && r.after.cows > r.after.feeds);
    return { mine: isD(bot.name) ? 'D' : 'C', betrayed: Object.keys(moves).some((n) => n !== bot.name && isD(n)) };
  });
  const back = (k) => rounds[rounds.length - k];
  return {
    rounds: rounds.length,
    betrayed: (k) => !!back(k)?.betrayed,
    mine: (k) => back(k)?.mine ?? 'C',
    betrayals: () => rounds.filter((r) => r.betrayed).length,
    everSpared: () => rounds.some((r) => !r.betrayed),
  };
}

/** A bot's choice this round, in the game's own terms. */
function botChoice(room, bot, st) {
  st.minds ??= {};
  if (!st.minds[bot.token]) { // a personality for this game, not one another bot here already has
    const taken = new Set(Object.values(st.minds)), keys = Object.keys(MINDS).filter((k) => !taken.has(k));
    st.minds[bot.token] = keys[Math.floor(Math.random() * keys.length)];
  }
  const move = MINDS[st.minds[bot.token]].play(botMemory(room, bot));
  if (room.game === 'dilemma') return move;
  if (room.game === 'diner') return move === 'C' ? 'cheap' : 'dear';
  const cows = comCows(st), feeds = comFeeds(st);
  return move === 'D' ? 'add' : cows > feeds ? (st.herd[bot.token].length ? 'butcher' : 'wait') : cows < feeds ? 'add' : 'sow';
}
/** At the end: which bot was which. */
const botsRevealed = (room, st) => Object.fromEntries(room.players.filter((p) => p.bot && st?.minds?.[p.token]).map((p) => [p.name, MINDS[st.minds[p.token]].name]));

/** Called after every change: any bot that hasn't chosen yet will, in a few seconds. */
function dilemmaBots(room) {
  const phase = DILEMMA_GAMES[room.game], st = dilemmaState(room);
  if (!phase || room.phase !== phase || !st) return;
  if (!botPending.has(st)) botPending.set(st, new Set());
  const pending = botPending.get(st), turn = dilemmaTurn(room);
  for (const bot of room.players.filter((p) => p.bot && !p.booted && !(p.token in st.picks))) {
    const key = `${turn} ${bot.token}`;
    if (pending.has(key)) continue;
    pending.add(key);
    setTimeout(() => {
      if (room.phase !== phase || dilemmaState(room) !== st || dilemmaTurn(room) !== turn || bot.token in st.picks || !room.players.includes(bot)) return;
      if (room.game === 'commons' && !(bot.token in st.herd)) return;
      st.picks[bot.token] = botChoice(room, bot, st);
      ({ dilemma: dilCheck, commons: comCheck, diner: dinCheck })[room.game](room);
      broadcast(room);
    }, BOT_MS());
  }
}

// ---------- diner's dilemma (2–8 players) ----------
// A cruise of a secret 5–9 nights. Each night everyone secretly orders the cheap dish or the expensive one, and the bill
// is split evenly. The expensive dish is worse value (0.8 hedons a dollar against 1.0), but you pay only your share of
// its extra cost, so ordering it always improves your own hedons per dollar, while it makes everyone else's worse.
// Everyone who ends the cruise with at least 1 hedon per dollar (their money's worth) wins.
const DIN_MIN_NIGHTS = 5;
const DIN_MAX_NIGHTS = 9;
const DIN_MAX_PLAYERS = 8;
const DIN_MENU = { cheap: { price: 20, hedons: 20 }, dear: { price: 40, hedons: 32 } };
const DIN_RESULT_MS = Number(process.env.DIN_RESULT_MS ?? 8000); // how long each night's bill shows
const DIN_DISHES = [ // [cheap, expensive], a pair a night, shuffled for each cruise
  ['spaghetti and meatballs', 'lobster thermidor'], ['chicken pot pie', 'filet mignon'], ['fish tacos', 'king crab legs'],
  ['vegetable curry', 'rack of lamb'], ['mac and cheese', 'beef wellington'], ['grilled cheese and tomato soup', 'caviar and blini'],
  ['pad thai', 'wagyu steak'], ['fish and chips', 'seared scallops'], ['a cheeseburger', "duck à l'orange"],
];
const dinWorth = (din, token) => (din.paid[token] ? din.eaten[token] / din.paid[token] : 0);
const dinWon = (din, token) => din.paid[token] > 0 && din.eaten[token] >= din.paid[token] - 1e-9;

function dinStart(room) {
  const dishes = [...DIN_DISHES];
  for (let i = dishes.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [dishes[i], dishes[j]] = [dishes[j], dishes[i]]; }
  room.din = {
    nights: DIN_MIN_NIGHTS + Math.floor(Math.random() * (DIN_MAX_NIGHTS - DIN_MIN_NIGHTS + 1)), // secret
    night: 1, dishes, picks: {}, history: [],
    eaten: Object.fromEntries(room.players.map((p) => [p.token, 0])), paid: Object.fromEntries(room.players.map((p) => [p.token, 0])),
  };
  for (const p of room.players) p.score = 0;
  room.phase = 'din-order';
}

/** Dinner is served when everyone still here has ordered. Anyone gone misses the meal, and the bill. */
function dinCheck(room) {
  const din = room.din;
  if (room.phase !== 'din-order') return;
  if (room.players.some((p) => p.connected && !p.booted && !(p.token in din.picks))) return;
  const diners = room.players.filter((p) => !p.booted && p.token in din.picks && p.token in din.paid);
  if (!diners.length) return;
  const bill = diners.reduce((n, p) => n + DIN_MENU[din.picks[p.token]].price, 0), share = bill / diners.length;
  const orders = {};
  for (const p of diners) {
    const k = din.picks[p.token];
    orders[p.name] = k;
    din.eaten[p.token] += DIN_MENU[k].hedons;
    din.paid[p.token] += share;
  }
  for (const p of room.players) p.score = Math.round(dinWorth(din, p.token) * 100) / 100;
  din.history.push({ night: din.night, dishes: din.dishes[din.night - 1], orders, bill, share,
    worth: Object.fromEntries(room.players.filter((p) => p.token in din.paid && !p.booted).map((p) => [p.name, dinWorth(din, p.token)])) });
  room.phase = 'din-bill';
  clearTimeout(room.timer);
  room.timer = setTimeout(() => dinAdvance(room), DIN_RESULT_MS);
}

function dinAdvance(room) {
  if (room.phase !== 'din-bill') return;
  if (room.din.night >= room.din.nights) room.phase = 'over';
  else {
    Object.assign(room.din, { night: room.din.night + 1, picks: {} });
    room.phase = 'din-order';
  }
  broadcast(room);
}

function dinView(room, token) {
  const din = room.din;
  if (!din) return null;
  const over = room.phase === 'over', at = room.players.filter((p) => !p.booted && p.token in din.paid);
  return {
    night: din.night,
    nights: over ? din.nights : null, // never sent before the end
    dishes: din.dishes[din.night - 1],
    menu: DIN_MENU,
    history: din.history,
    myPick: token ? din.picks[token] ?? null : null,
    picked: Object.fromEntries(room.players.map((p) => [p.name, p.token in din.picks])),
    totals: Object.fromEntries(at.map((p) => [p.name, { eaten: din.eaten[p.token], paid: Math.round(din.paid[p.token] * 100) / 100, worth: dinWorth(din, p.token) }])),
    winners: over ? at.filter((p) => dinWon(din, p.token)).map((p) => p.name) : null,
    bots: over ? botsRevealed(room, din) : null,
    lastNight: room.phase === 'din-bill' && din.night >= din.nights,
  };
}

// ---------- strategy of the commons (2–8 players) ----------
// Everyone shares a pasture that feeds one cow each, and starts with one 1000 lb cow. Each year everyone secretly
// buys a cow (1000 lb), waits, butchers their thinnest cow (half its weight goes in their larder), or sows the
// pasture (it feeds one cow fewer that year, then two more for good), and the choices are revealed together.
// Then the cows graze. Grazing counts heads, not pounds: if there are more cows than the pasture feeds, every cow
// loses 100 lb for each cow over; otherwise every cow gains 100 lb, up to 1000. A cow that starves to 0 lb dies,
// and if every cow starves, the pasture is ruined and the game ends. After a secret 8–13 years, everyone with at
// least 3000 cow-pounds (their herd plus their larder) wins. Simulations put the bar there: tables that take turns
// sowing clear it at every size, while greedy tables never do, and neither do most players a greedy one exploits.
const COM_MIN_YEARS = 8;
const COM_MAX_YEARS = 13;
const COM_MAX_PLAYERS = 8;
const COW_LB = 1000;
const COW_LOSS = 100; // lb off every cow, for each cow over what the pasture feeds
const COW_GAIN = 100; // lb on every cow in a year with grass to spare
const COM_SOW = { now: -1, later: 2 }; // what one sowing does to the cows the pasture feeds: this year, and every year after
const COM_BAR = 3000;
const COM_RESULT_MS = Number(process.env.COM_RESULT_MS ?? 8000); // how long each year's result shows
const COM_CHOICES = ['add', 'wait', 'butcher', 'sow'];
const comCows = (com) => Object.values(com.herd).reduce((n, h) => n + h.length, 0);
const comFeeds = (com) => com.base + COM_SOW.later * com.sown; // this year, before anyone sows
const comLb = (com, token) => (com.herd[token] ?? []).reduce((a, b) => a + b, 0) + (com.larder[token] ?? 0);

function comStart(room) {
  room.com = {
    years: COM_MIN_YEARS + Math.floor(Math.random() * (COM_MAX_YEARS - COM_MIN_YEARS + 1)), // secret
    year: 1, base: room.players.length, sown: 0, picks: {}, history: [], ruined: false,
    herd: Object.fromEntries(room.players.map((p) => [p.token, [COW_LB]])), // each cow's weight
    larder: Object.fromEntries(room.players.map((p) => [p.token, 0])),
  };
  for (const p of room.players) p.score = COW_LB;
  room.phase = 'com-choose';
}

/** The year is in when everyone still here has chosen. Anyone gone waits this year. */
function comCheck(room) {
  const com = room.com;
  if (room.phase !== 'com-choose') return;
  const here = room.players.filter((p) => p.connected && !p.booted);
  if (!here.length || here.some((p) => !(p.token in com.picks))) return;
  const before = { feeds: comFeeds(com), cows: comCows(com) };
  const farmers = room.players.filter((p) => !p.booted && p.token in com.herd);
  const picks = {}, butchered = {}, died = {};
  let sowing = 0;
  for (const p of farmers) {
    const herd = com.herd[p.token];
    let c = com.picks[p.token] ?? 'wait';
    if (c === 'butcher' && !herd.length) c = 'wait';
    picks[p.name] = c;
    if (c === 'add') herd.push(COW_LB);
    if (c === 'butcher') {
      herd.sort((x, y) => x - y);
      butchered[p.name] = herd.shift() / 2;
      com.larder[p.token] += butchered[p.name];
    }
    if (c === 'sow') sowing++;
  }
  const feeds = Math.max(0, before.feeds + COM_SOW.now * sowing), cows = comCows(com), over = Math.max(0, cows - feeds);
  for (const p of farmers) {
    const grazed = com.herd[p.token].map((w) => (over ? w - COW_LOSS * over : Math.min(COW_LB, w + COW_GAIN)));
    com.herd[p.token] = grazed.filter((w) => w > 0);
    if (grazed.length > com.herd[p.token].length) died[p.name] = grazed.length - com.herd[p.token].length;
  }
  com.sown += sowing;
  com.ruined = cows > 0 && comCows(com) === 0;
  for (const p of room.players) p.score = comLb(com, p.token);
  com.history.push({
    year: com.year, picks, butchered, died,
    before, after: { feeds, cows, over, left: comCows(com), next: comFeeds(com), sowing },
    herds: Object.fromEntries(farmers.map((p) => [p.name, [...com.herd[p.token]]])),
    larders: Object.fromEntries(farmers.map((p) => [p.name, com.larder[p.token]])),
  });
  room.phase = 'com-year';
  clearTimeout(room.timer);
  room.timer = setTimeout(() => comAdvance(room), COM_RESULT_MS);
}

function comAdvance(room) {
  if (room.phase !== 'com-year') return;
  if (room.com.ruined || room.com.year >= room.com.years) room.phase = 'over';
  else {
    Object.assign(room.com, { year: room.com.year + 1, picks: {} });
    room.phase = 'com-choose';
  }
  broadcast(room);
}

function comView(room, token) {
  const com = room.com;
  if (!com) return null;
  const over = room.phase === 'over', farmers = room.players.filter((p) => !p.booted && p.token in com.herd);
  return {
    year: com.year,
    years: over ? com.years : null, // never sent before the end
    feeds: comFeeds(com), cows: comCows(com),
    herds: Object.fromEntries(farmers.map((p) => [p.name, com.herd[p.token]])),
    larders: Object.fromEntries(farmers.map((p) => [p.name, com.larder[p.token]])),
    history: com.history,
    myPick: token ? com.picks[token] ?? null : null,
    picked: Object.fromEntries(room.players.map((p) => [p.name, p.token in com.picks])),
    ruined: com.ruined,
    bar: COM_BAR,
    winners: over ? farmers.filter((p) => comLb(com, p.token) >= COM_BAR).map((p) => p.name) : null,
    bots: over ? botsRevealed(room, com) : null,
    lastYear: room.phase === 'com-year' && (com.ruined || com.year >= com.years),
    cowLb: COW_LB, loss: COW_LOSS, gain: COW_GAIN, sow: COM_SOW,
  };
}

// ---------- Any Four (2–10 players) ----------
// Connect Four where everyone can drop any of the game's colors: as many colors as players.
// Whoever drops the disc that completes four in a row of that color (across, up and down, or
// diagonally) wins, no matter who placed the rest. The board grows with the number of players:
// 7×6 for two, plus 2 columns and 1 row for each extra player.
const FOUR_PALETTE = ['red', 'yellow', 'blue', 'green', 'purple', 'orange', 'pink', 'teal', 'brown', 'white'];
const FOUR_HEARTS = 3; // Together mode: clears the team can survive
const fourSize = (n) => ({ cols: 7 + 2 * (n - 2), rows: 6 + (n - 2) });

function fourStart(room, mode) {
  const n = room.players.length;
  const { cols, rows } = fourSize(n);
  room.four = {
    cols: Array.from({ length: cols }, () => []), // each column bottom first
    rows,
    colors: FOUR_PALETTE.slice(0, n),
    order: room.players.map((p) => p.token),
    turn: room.players[Math.floor(Math.random() * n)].token,
    lastMove: null,
    steps: [], // the clears from the last move, for the animation
    winner: null,
    draw: false,
    moveId: 0,
    // compete: lines score for whoever completes them. together: everyone tries to fill the board
    // without making a line; each move that clears one costs the team a heart.
    mode: mode === 'together' ? 'together' : 'compete',
    hearts: FOUR_HEARTS,
    result: null, // together: 'won' (board full) or 'lost' (out of hearts)
  };
  room.phase = 'turn';
}

/** Every line of 4+ of one color (across, up and down, or diagonal), each a list of [col, row]. */
function fourLines(cols) {
  const lines = [];
  cols.forEach((col, c) => col.forEach((color, r) => {
    for (const [dc, dr] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      if (cols[c - dc]?.[r - dr] === color) continue; // only count each line from its start
      let n = 1;
      while (cols[c + dc * n]?.[r + dr * n] === color) n++;
      if (n >= 4) lines.push(Array.from({ length: n }, (_, i) => [c + dc * i, r + dr * i]));
    }
  }));
  return lines;
}

/** Drop a disc, then clear lines like Tetris: they vanish, the discs above fall, and any new lines
 *  that form clear too. Each line scores its length (4 for four, 5 for five…) for whoever dropped
 *  the disc; lines that cross each score in full. */
function fourDrop(room, player, col, color) {
  const four = room.four;
  four.cols[col].push(color);
  const row = four.cols[col].length - 1;
  const steps = [];
  for (;;) {
    const lines = fourLines(four.cols);
    if (!lines.length) break;
    const cleared = [...new Set(lines.flat().map((p) => p.join(',')))].map((k) => k.split(',').map(Number));
    steps.push({ board: four.cols.map((c) => [...c]), cleared, points: lines.reduce((t, l) => t + l.length, 0) });
    const gone = new Set(cleared.map((p) => p.join(',')));
    four.cols = four.cols.map((c, ci) => c.filter((_, ri) => !gone.has(`${ci},${ri}`)));
  }
  const points = steps.reduce((t, st) => t + st.points, 0);
  four.lastMove = { col, row, color, name: player.name, points, chain: steps.length };
  four.steps = steps;
  four.moveId += 1;
  if (four.mode === 'together') {
    if (steps.length) four.hearts -= 1;
    if (four.hearts <= 0) { four.result = 'lost'; room.phase = 'over'; }
    else if (four.cols.every((c) => c.length >= four.rows)) { four.result = 'won'; room.phase = 'over'; }
    else fourNextTurn(room);
    return;
  }
  player.score += points;
  if (four.cols.every((c) => c.length >= four.rows)) {
    // The board is full: the game is over, and the highest score wins.
    const top = Math.max(...room.players.map((p) => p.score));
    const leaders = room.players.filter((p) => p.score === top);
    four.winner = leaders.length === 1 ? leaders[0].token : null;
    four.draw = leaders.length !== 1;
    room.phase = 'over';
  } else {
    fourNextTurn(room);
  }
}

/** The next player in join order who is still here. */
function fourNextTurn(room) {
  const { order } = room.four;
  const at = order.indexOf(room.four.turn);
  for (let k = 1; k <= order.length; k++) {
    const t = order[(at + k) % order.length];
    if (find(room, t)?.connected) { room.four.turn = t; return; }
  }
}

function fourView(room, token) {
  const four = room.four;
  if (!four) return null;
  return {
    cols: four.cols,
    rows: four.rows,
    colors: four.colors,
    turnName: room.phase === 'turn' ? nameOf(room, four.turn) : null,
    myTurn: room.phase === 'turn' && four.turn === token,
    lastMove: four.lastMove,
    steps: four.steps ?? [],
    winner: four.winner ? nameOf(room, four.winner) : null,
    draw: four.draw,
    moveId: four.moveId,
    mode: four.mode ?? 'compete',
    hearts: four.hearts ?? FOUR_HEARTS,
    maxHearts: FOUR_HEARTS,
    result: four.result ?? null,
    filled: four.cols.reduce((t, c) => t + c.length, 0),
  };
}

function resetGame(room) {
  clearTimeout(room.timer);
  room.players = room.players.filter((p) => p.connected);
  for (const p of room.players) {
    p.score = 0;
    p.chips = new Set(CHIP_VALUES);
    p.badVotes = 0;
    p.likes = 0;
  }
  room.bootVotes = {};
  clearBuzz(room);
  room.lib = null;
  room.ant = null;
  room.dil = null;
  room.com = null;
  room.din = null;
  room.gx = null;
  room.four = null;
  room.sim = null;
  room.plume = null;
  room.blackout = null;
  room.pass = null;
  room.sure = null;
  Object.assign(room, { phase: 'lobby', round: 1, style: DEFAULT_STYLES[1], questionValue: null, questionNo: 0, lastResult: null, notes: [] });
}

// ---------- Simpatico (4–6 players; by Alexander and Rowan) ----------
// Each turn: an activity is picked at random (a wheel spins on screen) and a statement card is drawn; players answer on a scale
// from strongly disagree to strongly agree; players in sync exchange tokens (see simpatico.js).
const SIM_COLORS = ['#e4572e', '#f3a712', '#2fa84f', '#2e86ab', '#a23b72', '#6c4ab6'];
const simDealer = (room) => room.sim.order[room.sim.dealer];

function simStart(room, deck, style) {
  const order = room.players.map((p) => p.token);
  room.sim = {
    order,
    colors: Object.fromEntries(order.map((t, i) => [t, SIM_COLORS[i]])),
    tokens: Object.fromEntries(order.map((t) => [t, Simpatico.TOKENS])),
    got: Object.fromEntries(order.map((t) => [t, {}])),
    style: Simpatico.styleOf(style),
    deckName: Simpatico.DECKS[deck] ? deck : 'personality',
    deck: Simpatico.shuffle(Simpatico.DECKS[Simpatico.DECKS[deck] ? deck : 'personality'].cards),
    dealer: 0,
    activity: null,
    card: null,
    rollId: 0,
    answers: {},
    predictions: null,
    last: null, // the last turn, revealed
    turn: 0,
  };
  room.phase = 'sim-first'; // the host picks the most unusual player to deal first
}

/** Who has to answer this turn: in Reputation the dealer doesn't (they predict afterwards). */
function simAnswerers(room) {
  const dealer = simDealer(room);
  return room.players.filter((p) => p.connected && !(room.sim.activity === 'reputation' && p.token === dealer));
}

/** A new turn: pick the activity at random (each in this style of play equally likely) and draw a card. */
function simBeginTurn(room) {
  const sim = room.sim;
  if (!sim.deck.length) sim.deck = Simpatico.shuffle(Simpatico.DECKS[sim.deckName].cards); // reshuffle
  const kinds = Simpatico.STYLES[Simpatico.styleOf(sim.style)];
  sim.activity = kinds[Math.floor(Math.random() * kinds.length)];
  sim.card = sim.deck.shift();
  sim.rollId += 1; // screens spin the wheel once per turn
  sim.answers = {};
  sim.predictions = null;
  room.phase = 'answer';
}

/** The next connected player clockwise deals. */
function simNextDealer(room) {
  const { order } = room.sim;
  for (let k = 1; k <= order.length; k++) {
    const i = (room.sim.dealer + k) % order.length;
    if (find(room, order[i])?.connected) { room.sim.dealer = i; break; }
  }
  simBeginTurn(room);
}

/** After a round's results: the next turn, or after the last round, the final results. */
function simNext(room) {
  if (room.sim.final) room.phase = 'over';
  else simNextDealer(room);
}

function simCheckAnswers(room) {
  if (room.phase !== 'answer') return;
  if (!simAnswerers(room).every((p) => p.token in room.sim.answers)) return;
  if (room.sim.activity === 'reputation') room.phase = 'predict';
  else simResolve(room);
}

function simResolve(room) {
  const sim = room.sim;
  const dealer = simDealer(room);
  const pairs = Simpatico.exchanges(sim.activity, dealer, sim.answers, sim.predictions ?? {});
  const done = Simpatico.exchange(sim.tokens, sim.got, pairs);
  for (const p of room.players) p.score = Math.max(0, ...Object.values(sim.got[p.token] ?? {}));
  const byName = (m) => Object.fromEntries(Object.entries(m ?? {}).map(([t, v]) => [nameOf(room, t), v]));
  sim.turn += 1;
  sim.last = {
    turn: sim.turn,
    activity: sim.activity,
    card: Simpatico.QUESTIONS[sim.card],
    dealerName: nameOf(room, dealer),
    answers: byName(sim.answers),
    predictions: byName(sim.predictions),
    exchanges: done.map(([a, b]) => [nameOf(room, a), nameOf(room, b)]),
  };
  // When someone has run out, this was the last round: its results show like any other, then the final results.
  sim.final = room.players.some((p) => sim.tokens[p.token] <= 0);
  room.phase = 'reveal';
}

function simView(room, token) {
  const sim = room.sim;
  if (!sim) return null;
  const dealer = simDealer(room);
  const names = (list) => list.map((t) => nameOf(room, t));
  const friends = Simpatico.friendships(sim.got).map(({ a, b, n }) => ({ a: nameOf(room, a), b: nameOf(room, b), n }));
  const needed = room.phase === 'answer' ? simAnswerers(room).map((p) => p.token) : [];
  return {
    scale: Simpatico.SCALE,
    style: Simpatico.styleOf(sim.style),
    activities: Simpatico.ACTIVITIES,
    dealerName: nameOf(room, dealer),
    isDealer: token === dealer,
    activity: sim.activity,
    rollId: sim.rollId,
    card: sim.card === null ? null : Simpatico.QUESTIONS[sim.card],
    cardsLeft: sim.deck.length,
    deckName: Simpatico.DECKS[sim.deckName].name,
    myAnswer: token ? sim.answers[token] ?? null : null,
    mustAnswer: !!token && needed.includes(token),
    answered: Object.fromEntries(room.players.map((p) => [p.name, p.token in sim.answers])),
    waitingOn: names(needed.filter((t) => !(t in sim.answers))),
    // The dealer predicts these players' answers (never seeing them first).
    predictFor: room.phase === 'predict' ? names(Object.keys(sim.answers).filter((t) => t !== dealer)) : [],
    tokens: Object.fromEntries(sim.order.map((t) => [nameOf(room, t), sim.tokens[t]])),
    colors: Object.fromEntries(sim.order.map((t) => [nameOf(room, t), sim.colors[t]])),
    friends,
    last: ['reveal', 'over'].includes(room.phase) ? sim.last : null,
    final: !!sim.final, // the last round: next come the final results
    best: room.phase === 'over' ? friends.filter((f) => f.n === friends[0]?.n) : null,
    outName: sim.final ? names(sim.order.filter((t) => sim.tokens[t] <= 0)) : [],
  };
}


// ---------- blackout (1–6 players; the pages and rules are in blackout.js) ----------
function blackoutRound(room) {
  Blackout.newRound(room.blackout, room.players.filter((p) => !p.booted).map((p) => p.token));
  room.phase = 'bo-write';
}

function blackoutCollect(room) {
  Blackout.collect(room.blackout);
  if (room.blackout.poems.length >= Blackout.MIN_POEMS_TO_VOTE) room.phase = 'bo-vote';
  else blackoutReveal(room);
}

/** The show: one poem at a time, as the game master turns the pages. A poem on its own needs no show. */
function blackoutReveal(room) {
  const bo = room.blackout;
  Object.assign(bo, { gained: null, at: bo.poems.length > 1 ? 0 : bo.poems.length });
  room.phase = 'bo-reveal';
  blackoutScore(room);
}
const blackoutShowing = (room) => room.phase === 'bo-reveal' && room.blackout.at < room.blackout.poems.length;
/** After the last poem, the points: every chili is one for the poet, and each right guess is some for the guesser. */
function blackoutScore(room) {
  const bo = room.blackout;
  if (blackoutShowing(room) || bo.gained) return;
  bo.gained = Blackout.roundPoints(bo);
  for (const p of room.players) p.score += bo.gained[p.token] ?? 0;
}

/** On to the next poem, or the reveal after the last. */
function blackoutNextPoem(room) {
  const bo = room.blackout;
  bo.at = (bo.at ?? 0) + 1;
  if (bo.at >= bo.poems.length) blackoutReveal(room);
}

/** The players here who are working on this round's page, and how many of them it takes to get a new one. */
const blackoutWriters = (room) => room.players.filter((p) => p.connected && p.token in room.blackout.pages);
/** Move on once everyone here has finished their poem, or voted; or to a new page, once most of them want one. */
function blackoutCheck(room) {
  const bo = room.blackout;
  const here = room.players.filter((p) => p.connected);
  const writers = blackoutWriters(room);
  if (room.phase === 'bo-write' && writers.length && writers.filter((p) => bo.wants?.[p.token]).length >= Blackout.newPageNeeds(writers.length)) return Blackout.dealPage(bo, Object.keys(bo.pages));
  if (room.phase === 'bo-write' && here.every((p) => bo.done[p.token]) && Object.keys(bo.done).length) blackoutCollect(room);
  if (room.phase === 'bo-reveal') blackoutScore(room); // (the last poem to show may have left with its poet)
  if (room.phase === 'bo-vote') {
    bo.judge ??= {}; // (a game saved before judging existed)
    while (room.phase === 'bo-vote') {
      const poem = Blackout.current(bo);
      if (poem && !here.every((p) => p.token in (bo.judge[poem.id] ?? {}))) break;
      blackoutNextPoem(room);
    }
  }
}

function blackoutView(room, token) {
  const bo = room.blackout;
  if (!bo) return null;
  const reveal = room.phase === 'bo-reveal';
  const showing = blackoutShowing(room), done = reveal && !showing;
  const top = done ? Blackout.winners(bo) : [];
  const judging = room.phase === 'bo-vote' ? Blackout.current(bo) : null;
  const judged = (poem) => (bo.judge ?? {})[poem?.id] ?? {};
  const mineOf = (poem) => { const j = token && judged(poem)[token]; return j ? { guess: nameOf(room, j.guess), heat: j.heat } : null; };
  const own = token && Blackout.shareable(bo, token, room.phase);
  const flags = (of) => Object.fromEntries(room.players.map((p) => [p.name, p.token in of]));
  return {
    roundNo: bo.roundNo,
    lineEm: Blackout.LINE_EM,
    mine: room.phase === 'bo-write' && token in bo.pages ? {
      id: bo.pages[token], page: Blackout.pages[bo.pages[token]], kept: bo.kept[token] ?? null, done: !!bo.done[token],
    } : null,
    // Everyone has the same page while they write, so the big screen can show it. (What they've blacked out stays private.)
    page: room.phase === 'bo-write' && !token && Object.keys(bo.pages).length ? Blackout.pages[Object.values(bo.pages)[0]] : null,
    newPage: room.phase === 'bo-write' ? { votes: blackoutWriters(room).filter((p) => bo.wants?.[p.token]).length, need: Blackout.newPageNeeds(blackoutWriters(room).length), mine: !!bo.wants?.[token], switched: !!bo.switched } : null,
    done: flags(bo.done),
    voted: flags(judging ? judged(judging) : {}), // in on the poem being judged
    show: showing ? { at: bo.at, of: bo.poems.length } : null,
    judged: reveal && bo.poems.some((p) => Blackout.averageHeat(bo, p) !== null),
    // Whose poem is whose stays secret until its turn in the show.
    poems: ['bo-vote', 'bo-reveal'].includes(room.phase) ? bo.poems.slice(0, showing ? bo.at + 1 : undefined).map((p) => ({
      id: p.id, page: Blackout.pages[p.page], kept: p.kept, mine: !!token && p.by === token,
      by: reveal ? nameOf(room, p.by) : null, won: top.includes(p.id),
      heat: reveal ? Blackout.averageHeat(bo, p) : null,
      right: reveal ? Blackout.rightGuessers(bo, p).map((t) => nameOf(room, t)) : null,
      my: reveal ? mineOf(p) : null, // what this player guessed and rated
    })) : [],
    // The poem everyone's on: who could have written it, and this player's picks so far.
    judging: judging ? {
      at: bo.at, of: bo.poems.length, id: judging.id,
      poets: bo.poems.map((p) => nameOf(room, p.by)).filter((n) => n !== nameOf(room, token)).sort(),
      my: mineOf(judging),
    } : null,
    heat: Blackout.HEAT, guessPoints: Blackout.GUESS_POINTS,
    sharpest: done ? Blackout.sharpest(bo).map((t) => nameOf(room, t)) : [],
    gained: done ? Object.fromEntries(Object.entries(bo.gained ?? {}).map(([t, n]) => [nameOf(room, t), n])) : {},
    share: own ? { id: own.shared ?? null, busy: !!own.sharing, initial: Anthology.initialOf(nameOf(room, token)) } : null, // the invitation to the anthology
  };
}

// ---------- consequences and exquisite corpse (2–8 players; the rules are in pass.js) ----------
function passStart(room, mode) {
  const here = shuffle(room.players.filter((p) => p.connected)).map((p) => p.token);
  room.pass = Pass.create(PASSING[room.game], here, mode);
  room.phase = 'pass-make';
  passClock(room, passTurnMs(room.pass));
}
/** A turn's time: drawings get a moment to look at the strip first. */
const passTurnMs = (g) => (g.kind === 'draw' ? Pass.READY_MS + Pass.DRAW_MS : Pass.WRITE_MS);

/** Every turn is on a clock. When it runs out, the pages go on, finished or not. */
function passClock(room, ms) {
  clearTimeout(room.timer);
  const g = room.pass;
  g.endsAt = Date.now() + ms;
  room.timer = setTimeout(() => {
    if (room.pass !== g || room.phase !== 'pass-make') return;
    // Nobody's here (say, right after a restart): hold the page until someone is.
    if (!peopleHere(room).length) return passClock(room, 20000);
    passOn(room);
    broadcast(room);
  }, ms + Pass.LATE_MS);
}

function passOn(room) {
  if (Pass.next(room.pass)) return passClock(room, passTurnMs(room.pass));
  passShow(room);
}
function passShow(room) {
  clearTimeout(room.timer);
  Object.assign(room.pass, { at: 0, endsAt: null });
  room.phase = 'pass-show';
}

/** Move on once everyone still here is done. */
function passCheck(room) {
  const g = room.pass;
  if (room.phase !== 'pass-make') return;
  const here = peopleHere(room).filter((p) => Pass.pageOf(g, p.token) >= 0);
  if (here.length && here.every((p) => g.done[p.token])) passOn(room);
}

function passView(room, token) {
  const g = room.pass;
  if (!g) return null;
  const making = room.phase === 'pass-make';
  const has = making && !!token && Pass.pageOf(g, token) >= 0;
  const pages = making ? [] : Pass.finished(g);
  return {
    kind: g.kind, mode: g.mode, turn: g.turn + 1, turns: g.turns,
    id: room.passNo ?? 0, // tells one game's pages from the next's
    msLeft: making && g.endsAt ? Math.max(0, g.endsAt - Date.now()) : null,
    drawMs: g.kind === 'draw' ? Pass.DRAW_MS : Pass.WRITE_MS, // the clock's full time
    size: { w: Pass.W, h: Pass.H, strip: Pass.STRIP, points: Pass.MAX_POINTS },
    mine: has ? { before: Pass.before(g, token), part: Pass.mine(g, token), done: !!g.done[token] } : null,
    done: Object.fromEntries(room.players.filter((p) => Pass.pageOf(g, p.token) >= 0).map((p) => [p.name, !!g.done[p.token]])),
    show: making ? null : { at: g.at, of: pages.length, parts: (pages[g.at] ?? []).map(({ by, part }) => ({ by: nameOf(room, by), part })) },
  };
}

// ---------- nom de plume (3–10 players; by Aaron, Alexander & Rowan) ----------
// Who's behind the words? Instead of printed cards, everyone first invents a prompt; those prompts are the deck
// (and when it runs out, everyone invents another). Each round draws one prompt at random, and whoever wrote it
// is the dealer, so everyone deals once before the deck runs out. Everyone, dealer included, secretly writes an answer; the answers are shown anonymously; then, starting left
// of the dealer, players match answers to authors. A right match earns a paperclip and another guess; a wrong one
// passes the turn on. Once your answer is identified, you can't guess for the rest of the round.
// First to 2n paperclips (n = number of players) wins.
// With two or more people in the lobby, the game master can add a bot (Claude, see plume-bot.js) as one more player.
const PLUME_PROMPT_MAX = 120;
const PLUME_ANSWER_MAX = 200;
const plumeDealer = (room) => room.plume.order[room.plume.dealer];

function plumeStart(room) {
  const order = room.players.map((p) => p.token);
  room.plume = {
    order,
    target: 2 * order.length,
    dealer: 0, // index in order: whoever wrote this round's prompt
    pile: [], // invented prompts not yet used: { text, by }
    written: {}, // this prompt round's prompts, by token
    prompt: null,
    answers: {}, // token → answer
    cards: [], // this round's answers in shuffled order: { id, by }
    identified: [], // tokens whose answers have been identified this round
    guesser: null,
    wrong: [], // this round's wrong matches: { id, by } (the "by" that was guessed)
    log: [], // this round's guesses: { guesser, id, by, right }
    history: [], // finished rounds: { prompt, answers: { token: text } }, so the bot knows what everyone has seen
    roundNo: 0,
    winner: null,
  };
  room.phase = 'plume-prompts';
}

const plumeHere = (room) => room.players.filter((p) => p.connected);

/** Everyone who's here has invented a prompt: add them to the pile and start a round. */
function plumeCheckPrompts(room) {
  const pl = room.plume;
  if (room.phase !== 'plume-prompts' || !plumeHere(room).every((p) => p.token in pl.written)) return;
  pl.pile.push(...Object.entries(pl.written).map(([by, text]) => ({ text, by })));
  pl.written = {};
  plumeDeal(room);
}

/** Start a round with a prompt drawn at random; its author deals. Someone who's away can't deal, so their prompt waits. */
function plumeDeal(room) {
  const pl = room.plume;
  pl.prompt = null;
  pl.cards = [];
  pl.answers = {};
  const ready = pl.pile.filter((x) => find(room, x.by)?.connected);
  if (!ready.length) { room.phase = 'plume-prompts'; return; } // out of prompts: everyone invents another
  const drawn = ready[Math.floor(Math.random() * ready.length)];
  pl.pile.splice(pl.pile.indexOf(drawn), 1);
  pl.prompt = drawn.text;
  pl.dealer = pl.order.indexOf(drawn.by);
  pl.roundNo += 1;
  room.phase = 'plume-write';
}

/** The next connected player clockwise (after index i in the order) who passes the test. */
function plumeNextFrom(room, i, ok = () => true) {
  const { order } = room.plume;
  for (let k = 1; k <= order.length; k++) {
    const t = order[(i + k) % order.length];
    if (find(room, t)?.connected && ok(t)) return t;
  }
  return null;
}

function plumeCheckAnswers(room) {
  const pl = room.plume;
  if (room.phase !== 'plume-write' || !plumeHere(room).every((p) => p.token in pl.answers)) return;
  pl.cards = Simpatico.shuffle(Object.keys(pl.answers)).map((by, id) => ({ id, by }));
  pl.identified = [];
  pl.wrong = [];
  pl.log = [];
  room.phase = 'plume-guess';
  // Guessing starts on the dealer's left (the next player clockwise).
  pl.guesser = plumeNextFrom(room, pl.dealer);
  plumeCheckRoundEnd(room);
}

/** Who can still guess: here, not yet identified, and with someone else's answer still open. */
const plumeOpen = (room) => room.plume.cards.filter((c) => !room.plume.identified.includes(c.by));
const plumeCanGuess = (room, t) => !room.plume.identified.includes(t) && !!find(room, t)?.connected && plumeOpen(room).some((c) => c.by !== t);

/** The round ends when at most one answer is left unidentified (or nobody left can guess). */
function plumeCheckRoundEnd(room) {
  const pl = room.plume;
  if (room.phase !== 'plume-guess') return;
  const guessers = pl.order.filter((t) => plumeCanGuess(room, t));
  if (plumeOpen(room).length <= 1 || !guessers.length) {
    room.phase = 'plume-reveal';
    (pl.history ??= []).push({ prompt: pl.prompt, answers: pl.answers });
    return;
  }
  if (!guessers.includes(pl.guesser)) plumeNextGuesser(room);
}

function plumeNextGuesser(room) {
  const pl = room.plume;
  const from = Math.max(0, pl.order.indexOf(pl.guesser));
  pl.guesser = plumeNextFrom(room, from, (t) => plumeCanGuess(room, t));
}

// ----- what players (and the bot) can do -----
function plumeWritePrompt(room, token, text) {
  room.plume.written[token] = text;
  plumeCheckPrompts(room);
}

function plumeAnswer(room, token, text) {
  room.plume.answers[token] = text;
  plumeCheckAnswers(room);
}

/** Match an answer (by id) to a player. False if that match isn't allowed. */
function plumeGuess(room, player, id, who) {
  const pl = room.plume;
  const card = pl.cards.find((c) => c.id === id);
  if (!card || card.by === player.token || who === player.token) return false; // not your own, either way
  if (pl.identified.includes(card.by) || pl.identified.includes(who) || !(who in pl.answers)) return false;
  if (pl.wrong.some((w) => w.id === id && w.by === who)) return false; // already ruled out
  const right = card.by === who;
  pl.log.push({ guesser: player.token, id, by: who, right });
  if (right) {
    pl.identified.push(who);
    player.score += 1; // a paperclip, and another guess
    if (player.score >= pl.target) { pl.winner = player.token; room.phase = 'over'; return true; }
  } else {
    pl.wrong.push({ id, by: who });
    plumeNextGuesser(room);
  }
  plumeCheckRoundEnd(room);
  return true;
}

// ----- the bot -----
const PLUME_BOT_MS = Number(process.env.PLUME_BOT_MS ?? 5000); // it never moves faster than this, so people can follow
const PLUME_BOT_NAME = 'ghostwriter';
const PLUME_BOT_AVATAR = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#fff" d="M0 0h48v48H0z"/><path d="M24 6C14 6 11 14 11 23c0 8-1 12-4 17 4 2 6-1 9-1s4 3 8 3 5-3 8-3 5 3 9 1c-3-5-4-9-4-17 0-9-3-17-13-17z" fill="#ececec" stroke="#2b2b2b" stroke-width="2.500" stroke-linejoin="round"/><path d="M14 28h20M13 34h22" stroke="#9a9a9a" stroke-width="1.500"/><circle cx="19.500" cy="20" r="2.500" fill="#2b2b2b"/><circle cx="28.500" cy="20" r="2.500" fill="#2b2b2b"/></svg>').toString('base64')}`;
const plumeBotDoing = new WeakMap(); // game → the job under way, so each is done once. Not saved: after a restart it starts over.

/** What the bot has to do right now, if anything. */
function plumeBotJob(room) {
  const pl = room.plume;
  const bot = pl && room.players.find((p) => p.bot);
  if (!bot) return null;
  const todo = { 'plume-prompts': !(bot.token in pl.written),
    'plume-write': !(bot.token in pl.answers), 'plume-guess': pl.guesser === bot.token }[room.phase];
  return todo ? { bot, key: `${room.phase} ${pl.roundNo} ${pl.log.length}` } : null;
}

/** Called after every change: if it's the bot's move, think it over and make it. */
async function plumeBotPlay(room) {
  const job = plumeBotJob(room);
  const pl = room.plume;
  if (!job || plumeBotDoing.get(pl) === job.key) return;
  plumeBotDoing.set(pl, job.key);
  const { bot } = job;
  const label = (t) => `Player ${pl.order.indexOf(t) + 1}`;
  const others = (answers) => Object.entries(answers).filter(([t]) => t !== bot.token);
  const past = (pl.history ?? []).slice(-8);

  let move = null;
  if (room.phase === 'plume-prompts') {
    move = PlumeBot.invent().then((text) => () => plumeWritePrompt(room, bot.token, text));
  } else if (room.phase === 'plume-write') {
    move = PlumeBot.respond(pl.prompt, past.map((h) => ({ prompt: h.prompt, responses: others(h.answers).map(([, text]) => text) })))
      .then((text) => () => plumeAnswer(room, bot.token, text));
  } else {
    const open = plumeOpen(room).filter((c) => c.by !== bot.token);
    const suspects = open.map((c) => c.by).sort((a, b) => pl.order.indexOf(a) - pl.order.indexOf(b)); // not in the cards' order
    const options = open.flatMap((c) => suspects.filter((t) => !pl.wrong.some((w) => w.id === c.id && w.by === t)).map((t) => ({ id: c.id, player: label(t), token: t })));
    move = PlumeBot.guess({
      prompt: pl.prompt,
      responses: open.map((c) => ({ id: c.id, text: pl.answers[c.by] })),
      past: past.map((h) => ({ prompt: h.prompt, responses: others(h.answers).map(([t, text]) => ({ player: label(t), text })) })),
      ruledOut: pl.wrong.map((w) => ({ id: w.id, player: label(w.by) })),
      options,
    }).then((choice) => () => plumeGuess(room, bot, choice.id, choice.token));
  }
  const [act] = await Promise.all([move, new Promise((done) => setTimeout(done, PLUME_BOT_MS))]);
  // Make the move only if the game is still where it was.
  if (rooms.get(room.code) !== room || room.plume !== pl || plumeBotJob(room)?.key !== job.key) return;
  act();
  broadcast(room);
}

function plumeView(room, token) {
  const pl = room.plume;
  if (!pl) return null;
  const dealer = plumeDealer(room);
  const name = (t) => nameOf(room, t);
  const revealAll = ['plume-reveal', 'over'].includes(room.phase);
  const showCards = ['plume-guess', 'plume-reveal', 'over'].includes(room.phase);
  return {
    target: pl.target,
    roundNo: pl.roundNo,
    dealerName: name(dealer),
    isDealer: token === dealer,
    wrotePrompt: Object.fromEntries(room.players.map((p) => [p.name, p.token in pl.written])),
    myPrompt: token ? pl.written[token] ?? null : null,
    prompt: pl.prompt,
    myAnswer: token ? pl.answers[token] ?? null : null,
    answered: Object.fromEntries(room.players.map((p) => [p.name, p.token in pl.answers])),
    cards: showCards ? pl.cards.map((c) => ({
      id: c.id,
      text: pl.answers[c.by],
      // The author shows once identified (or when the round is over); your own is marked for you.
      by: revealAll || pl.identified.includes(c.by) ? name(c.by) : null,
      mine: !!token && c.by === token,
      wrong: pl.wrong.filter((w) => w.id === c.id).map((w) => name(w.by)),
    })) : [],
    // Players whose answers are still unidentified (the names a guess can pick from).
    suspects: showCards ? pl.cards.filter((c) => !pl.identified.includes(c.by)).map((c) => name(c.by)) : [],
    identified: pl.identified.map(name),
    guesserName: room.phase === 'plume-guess' && pl.guesser ? name(pl.guesser) : null,
    myGuess: room.phase === 'plume-guess' && token === pl.guesser,
    log: pl.log.map((g) => ({ guesser: name(g.guesser), id: g.id, by: name(g.by), right: g.right })),
    winnerName: pl.winner ? name(pl.winner) : null,
  };
}


// ---------- Half Right (3–10 players) ----------
// Everyone writes a hard trivia question and its answer. Each player has confidence chips numbered 1..N.
// For each question, everyone but its author answers and bets an unused chip; the author checks the answers
// (pre-marked by fuzzy matching, see sure.js). Right: keep the chip, worth its number. Wrong: the chip is lost.
// The author scores N points if exactly half the answerers got it (with an odd number, either count nearest half),
// and loses N if everyone or no one got it.
// After every question has been asked, the highest total wins.
// If the writer's own answer was wrong, the question can be cancelled at the reveal: the writer admits it, or
// everyone else agrees to a challenge. Every chip bet on it goes back, and the writer loses N.
// With an API key on the server, Claude helps (through ai.js): it warns a writer whose answer looks wrong, and pre-marks answers
// the spelling match can't settle (see sure-ai.js).
const SURE_CHALLENGE_MS = Number(process.env.SURE_CHALLENGE_MS ?? 60000); // an unanswered challenge lapses after this
const SURE_COLORS = ['#e63946', '#2a9df4', '#f4a261', '#2a9d8f', '#9b5de5', '#f15bb5', '#fee440', '#00bbf9', '#8d6e63', '#adb5bd'];
const SURE_Q_MAX = 200;
const SURE_A_MAX = 80;
const sureAuthor = (room) => room.sure.queue[room.sure.at];
// AI checks under way, by game: who's having a question checked, and whether answers are being marked.
// Deliberately not saved with the game: after a restart, nothing waits on a check that died with the old server.
const sureChecks = new WeakMap();
const sureBusy = (su) => {
  if (!sureChecks.has(su)) sureChecks.set(su, { writing: new Map(), marking: null });
  return sureChecks.get(su);
};

function sureStart(room) {
  const order = room.players.map((p) => p.token);
  const n = order.length;
  room.sure = {
    order,
    n,
    colors: Object.fromEntries(order.map((t, i) => [t, SURE_COLORS[i]])),
    questions: {}, // token → { q, a }
    doubts: {}, // token → what the answer should probably be (only that writer sees it)
    queue: [], // authors, in the order their questions are asked
    at: 0,
    answers: {}, // token → { text, chip }
    marks: {}, // token → right? (the author's call, pre-filled by matching)
    touched: {}, // token → the author set this mark themselves, so a late AI check leaves it alone
    challenge: null, // { by, yes: [tokens], open, refused: token or null, until }
    challenged: {}, // token → they've already raised a challenge on this question
    chips: Object.fromEntries(order.map((t) => [t, Array.from({ length: n }, (_, i) => i + 1)])),
    kept: Object.fromEntries(order.map((t) => [t, []])),
    lost: Object.fromEntries(order.map((t) => [t, []])),
    bonus: Object.fromEntries(order.map((t) => [t, 0])), // question-writer bonuses
    last: null,
  };
  room.phase = 'sure-write';
}

const sureHere = (room) => room.players.filter((p) => p.connected);
/** Who answers this question: everyone here but its author. */
const sureAnswerers = (room) => sureHere(room).filter((p) => p.token !== sureAuthor(room));

/** A question is in once it's written, checked, and any doubt about its answer has been dealt with. */
const sureWrote = (su, token) => token in su.questions && !sureBusy(su).writing.has(token) && !su.doubts[token];

function sureCheckWritten(room) {
  const su = room.sure;
  if (room.phase !== 'sure-write' || !sureHere(room).every((p) => sureWrote(su, p.token))) return;
  su.queue = Simpatico.shuffle(Object.keys(su.questions));
  su.at = 0;
  sureAsk(room);
}

/** Ask the AI whether a writer's answer looks wrong, and hold their question until it replies. */
async function sureCheckKey(room, token) {
  const su = room.sure;
  const question = su.questions[token];
  const writing = sureBusy(su).writing;
  writing.set(token, question);
  const suggestion = await SureAI.checkKey(question.q, question.a);
  if (writing.get(token) !== question) return; // they've changed it since
  writing.delete(token);
  if (room.sure !== su || room.phase !== 'sure-write') return;
  if (suggestion && !Sure.matches(suggestion, question.a)) su.doubts[token] = suggestion;
  sureCheckWritten(room);
  broadcast(room);
}

function sureAsk(room) {
  const su = room.sure;
  su.answers = {};
  su.marks = {};
  su.touched = {};
  su.challenge = null;
  su.challenged = {};
  room.phase = 'sure-answer';
}

function sureNext(room) {
  const su = room.sure;
  if (su.at + 1 >= su.queue.length) room.phase = 'over';
  else { su.at += 1; sureAsk(room); }
}

function sureCheckAnswers(room) {
  const su = room.sure;
  if (room.phase !== 'sure-answer' || !sureAnswerers(room).every((p) => p.token in su.answers)) return;
  const key = su.questions[sureAuthor(room)].a;
  su.marks = Object.fromEntries(Object.entries(su.answers).map(([t, x]) => [t, Sure.matches(x.text, key)]));
  room.phase = 'sure-judge';
  if (SureAI.enabled) sureAiMark(room);
}

/** Let the AI settle every answer that isn't simply the key. The author still has the last word. */
async function sureAiMark(room) {
  const su = room.sure;
  const { q, a } = su.questions[sureAuthor(room)];
  const unsure = Object.keys(su.answers).filter((t) => Sure.norm(su.answers[t].text) !== Sure.norm(a) || !Sure.norm(a));
  if (!unsure.length) return;
  const answers = su.answers;
  const busy = sureBusy(su);
  busy.marking = answers;
  const same = await SureAI.sameAnswers(q, a, unsure.map((t) => answers[t].text));
  if (busy.marking === answers) busy.marking = null;
  if (room.sure !== su || su.answers !== answers || room.phase !== 'sure-judge') return;
  if (same) unsure.forEach((t, i) => { if (!su.touched[t]) su.marks[t] = same[i]; });
  broadcast(room);
}

function sureTally(room) {
  const su = room.sure;
  for (const p of room.players) p.score = su.kept[p.token].reduce((a, b) => a + b, 0) + su.bonus[p.token];
}

/** The author's calls stand: right answers keep their chips (points), wrong ones lose them. */
function sureScore(room) {
  const su = room.sure;
  const author = sureAuthor(room);
  const results = Object.entries(su.answers).map(([t, x]) => {
    const right = !!su.marks[t];
    su.chips[t] = su.chips[t].filter((c) => c !== x.chip);
    (right ? su.kept : su.lost)[t].push(x.chip);
    return { name: nameOf(room, t), text: x.text, chip: x.chip, right, auto: Sure.matches(x.text, su.questions[author].a) };
  });
  // The writer's bonus: +N for a question that exactly half the answerers got, -N if all or none did.
  const rightCount = results.filter((r) => r.right).length;
  const bonus = Sure.writerPoints(rightCount, results.length, su.n);
  su.bonus[author] += bonus;
  sureTally(room);
  results.sort((a, b) => Number(b.right) - Number(a.right) || b.chip - a.chip);
  su.last = { no: su.at + 1, author: nameOf(room, author), q: su.questions[author].q, a: su.questions[author].a, results, rightCount, bonus };
  room.phase = 'sure-reveal';
}

/** The writer's answer was wrong: every chip bet on the question goes back, and the writer loses N. */
function sureCancel(room, why) {
  const su = room.sure;
  const author = sureAuthor(room);
  for (const [t, { chip }] of Object.entries(su.answers)) {
    su.kept[t] = su.kept[t].filter((c) => c !== chip);
    su.lost[t] = su.lost[t].filter((c) => c !== chip);
    su.chips[t] = [...su.chips[t], chip].sort((a, b) => a - b);
  }
  su.bonus[author] -= su.last.bonus + su.n;
  su.last = { ...su.last, bonus: -su.n, cancelled: why };
  su.challenge = null;
  sureTally(room);
}

/** Who has a say in a challenge: everyone here but the writer. It takes at least two of them. */
const sureVoters = sureAnswerers;
const sureChallengeOpen = (su) => !!su.challenge?.open && Date.now() < su.challenge.until;

function sureCheckChallenge(room) {
  const su = room.sure;
  if (room.phase !== 'sure-reveal' || !su.challenge?.open) return;
  const voters = sureVoters(room);
  if (voters.length >= 2 && voters.every((p) => su.challenge.yes.includes(p.token))) sureCancel(room, 'challenge');
  else if (voters.length < 2 || Date.now() >= su.challenge.until) su.challenge.open = false;
}

/** May this player check the answers? The author, or the host if the author has left. */
const sureJudge = (room, token) => token === sureAuthor(room) || (room.gm === token && !find(room, sureAuthor(room))?.connected);

const sureCanChallenge = (room, token) => room.phase === 'sure-reveal' && !room.sure.last.cancelled && !sureChallengeOpen(room.sure)
  && !room.sure.challenged[token] && sureVoters(room).length >= 2 && sureVoters(room).some((p) => p.token === token);

function sureView(room, token) {
  const su = room.sure;
  if (!su) return null;
  const name = (t) => nameOf(room, t);
  const author = su.queue.length ? sureAuthor(room) : null;
  const asking = ['sure-answer', 'sure-judge', 'sure-reveal'].includes(room.phase);
  const judging = room.phase === 'sure-judge' && sureJudge(room, token);
  const byName = (m) => Object.fromEntries(su.order.map((t) => [name(t), m[t]]));
  return {
    n: su.n,
    no: su.at + 1,
    of: su.queue.length || su.n,
    authorName: author ? name(author) : null,
    isAuthor: !!token && token === author,
    canJudge: judging,
    canNext: room.phase === 'sure-reveal' && (token === author || room.gm === token) && !sureChallengeOpen(su),
    marking: judging && !!sureBusy(su).marking, // the AI is still looking at the answers
    checking: !!token && sureBusy(su).writing.has(token), // …or at your question
    doubt: (token && room.phase === 'sure-write' && su.doubts[token]) || null,
    challenge: room.phase === 'sure-reveal' && su.challenge ? {
      by: name(su.challenge.by),
      open: sureChallengeOpen(su),
      yes: su.challenge.yes.map(name),
      need: sureVoters(room).length,
      refused: su.challenge.refused ? name(su.challenge.refused) : null,
      canVote: sureChallengeOpen(su) && sureVoters(room).some((p) => p.token === token) && !su.challenge.yes.includes(token),
    } : null,
    canChallenge: sureCanChallenge(room, token),
    canConcede: room.phase === 'sure-reveal' && !!token && token === author && !su.last.cancelled,
    q: asking ? su.questions[author].q : null,
    // The answer stays with the author (and whoever's checking) until the reveal.
    a: asking && (token === author || judging) ? su.questions[author].a : null,
    myQuestion: token ? su.questions[token] ?? null : null,
    wroteQ: Object.fromEntries(room.players.map((p) => [p.name, sureWrote(su, p.token)])),
    myAnswer: token ? su.answers[token] ?? null : null,
    mustAnswer: room.phase === 'sure-answer' && !!token && sureAnswerers(room).some((p) => p.token === token),
    answered: Object.fromEntries(room.players.map((p) => [p.name, p.token in su.answers])),
    waitingOn: room.phase === 'sure-answer' ? sureAnswerers(room).filter((p) => !(p.token in su.answers)).map((p) => p.name) : [],
    // Answers (with chips) only for the one checking them; everyone sees them at the reveal.
    toJudge: judging ? Object.entries(su.answers).map(([t, x]) => ({ name: name(t), text: x.text, chip: x.chip, right: !!su.marks[t] })) : [],
    colors: byName(su.colors),
    chips: byName(su.chips),
    kept: byName(su.kept),
    lost: byName(su.lost),
    bonus: byName(su.bonus),
    last: ['sure-reveal', 'over'].includes(room.phase) ? su.last : null,
  };
}

// ---------- what each phone sees ----------

/** What one phone sees. With no token, it's the big screen's view: everything public, no "me". */
function viewFor(room, token) {
  const me = token ? find(room, token) : null;
  return {
    code: room.code,
    game: room.game,
    phase: room.phase,
    theme: room.theme,
    lib: libView(room, token),
    ant: antView(room, token),
    dil: dilView(room, token),
    com: comView(room, token),
    din: dinView(room, token),
    gx: gxView(room, token),
    four: fourView(room, token),
    sim: simView(room, token),
    plume: plumeView(room, token),
    blackout: blackoutView(room, token),
    pass: passView(room, token),
    sure: sureView(room, token),
    boot: bootView(room, token),
    open: openView(room),
    screens: room.displays.size > 0, // a big screen is watching (it plays the sounds)
    ai: SureAI.enabled, // Half Right's checks and the nom de plume bot
    me: me && {
      name: me.name,
      isGM: room.gm === token,
      isBuzzer: room.buzzer === token,
      isTiebreaker: room.tiebreaker === token,
      myTap: room.attempts[token]?.ms,
      submitted: token in room.attempts,
      chips: CHIP_VALUES.filter((v) => me.chips.has(v)),
      myVote: room.votes[token],
      mySpend: room.spends[token],
    },
    host: room.gm ? { name: nameOf(room, room.gm), connected: !!find(room, room.gm)?.connected } : null,
    // In Buzzer the game master hosts and isn't listed; in Library everyone plays, game master included.
    players: (room.game === 'trivia' ? contestants(room) : room.players).filter((p) => !p.booted).map((p) => ({
      name: p.name,
      score: p.score,
      chipsLeft: p.chips.size,
      badVotes: p.badVotes,
      likes: p.likes,
      wrote: room.lib ? libWrote(room, p.token) : false,
      guessed: room.lib ? p.token in room.lib.guesses : false,
      faved: room.lib ? p.token in room.lib.favorites : false,
      handCount: room.ant ? room.ant.hands[p.token]?.length ?? 0 : null,
      isTurn: !!room.ant && room.phase === 'turn' && antCurrent(room) === p.token,
      connected: p.connected,
      bot: !!p.bot,
      isGM: room.gm === p.token,
      isMe: !!token && p.token === token,
      isBuzzer: room.buzzer === p.token,
      voted: p.token in room.votes,
      spent: p.token in room.spends,
      tapped: p.token in room.attempts,
    })),
    buzzerName: room.buzzer ? nameOf(room, room.buzzer) : null,
    buzzResults: room.buzzResults,
    targetMs: TARGET_MS,
    maxOffMs: MAX_OFF_MS,
    round: room.round,
    rounds: ROUNDS,
    scoring: room.scoring,
    questionValue: room.questionValue,
    questionNo: room.questionNo,
    questionsPerRound: usesChips(room) ? null : QUESTIONS_PER_ROUND,
    // What the next new question will be worth (no-chip modes), for "coming up" hints.
    nextValue: room.scoring === 'flat' ? room.flatValue : room.scoring === 'climb' ? room.questionNo + 1 : null,
    style: room.style,
    minCircleScore: MIN_CIRCLE_SCORE,
    reveal: room.phase === 'reveal' ? room.reveal : null,
    tally: room.phase === 'tiebreak' ? tallyVotes(room) : null,
    tiebreakerName: room.phase === 'tiebreak' ? nameOf(room, room.tiebreaker) : null,
    lastResult: room.lastResult,
    notes: room.notes,
    badSport: { warnAt: BAD_SPORT_WARNING_AT, penaltyAt: BAD_SPORT_PENALTY_AT },
  };
}

// ---------- removing a player ----------
// Players can vote someone out: it takes a quarter of the players (to the nearest whole number), and
// never fewer than two, so it's quick to remove someone abusive but one person can't do it alone. The game master can remove someone directly,
// except in Library once it's going, where everyone takes a turn as game master. Whoever is being
// voted on isn't told, and nobody sees who voted. A removed player can't come back, and their name,
// drawing and words go with them.
const REMOVED_TEXT = '(removed)';
const bootVoters = (room, target) => peopleHere(room).filter((p) => p !== target);
const bootNeeds = (room) => Math.max(2, Math.round(peopleHere(room).length / 4));
const bootVotesFor = (room, target) => bootVoters(room, target).filter((p) => room.bootVotes[target.token]?.includes(p.token)).length;
const bootTarget = (room, by, name) => room.players.find((p) => p.name === name && p !== by && !p.bot && !p.booted && (p.connected || room.phase === 'lobby'));
/** Strangers waiting for a game have nothing to vote about yet, and a class can't vote out whoever is running the buzzer. */
const canVoteOut = (room, target) => bootVoters(room, target).length >= 2 && target.connected
  && !(room.open && room.phase === 'lobby') && !(room.game === 'trivia' && room.gm === target.token);
const canRemove = (room, by) => !room.open && room.gm === by.token
  && (room.phase === 'lobby' || room.game !== 'library') && !(room.game === 'dilemma' && room.phase !== 'lobby' && room.players.filter((p) => !p.booted).length < 3); // two can't go on without one of them

function bootView(room, token) {
  const me = token && find(room, token);
  if (!me) return null;
  return room.players.map((p) => bootTarget(room, me, p.name)).filter(Boolean).map((p) => ({
    name: p.name,
    canRemove: canRemove(room, me),
    canVote: canVoteOut(room, p),
    votes: bootVotesFor(room, p),
    need: bootNeeds(room),
    mine: !!room.bootVotes[p.token]?.includes(token),
  })).filter((x) => x.canRemove || x.canVote);
}

/** Someone who wants in: were they removed from this game? A seat is refused by its token, a new seat by its device too. */
const isBanned = (room, token, device) => room.banned.some((b) => b.token === token || (b.device && b.device === device && !find(room, token)));

/** Swap a removed player's name for a neutral one in results already written down by name. */
function renameIn(value, from, to) {
  if (!value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    if (v === from && !['kind', 'style', 'activity', 'color'].includes(k)) value[k] = to;
    else if (v && typeof v === 'object') {
      if (['answers', 'predictions', 'gained'].includes(k) && Object.hasOwn(v, from)) { v[to] = v[from]; delete v[from]; }
      renameIn(v, from, to);
    }
  }
}

/** Take back everything a removed player wrote, and skip a round that was theirs. */
function removeWords(room, token) {
  const { lib, plume: pl, sure: su, blackout: bo } = room;
  if (room.pass) Pass.forget(room.pass, token);
  if (room.com) { delete room.com.herd[token]; delete room.com.picks[token]; delete room.com.larder[token]; } // their cows leave the pasture
  if (room.din) delete room.din.picks[token];
  if (bo) {
    const gone = bo.poems.filter((p) => p.by === token).map((p) => p.id);
    // The poem everyone's on stays put: poems before it that go move it up one.
    bo.at = Math.max(0, (bo.at ?? 0) - bo.poems.slice(0, bo.at ?? 0).filter((p) => p.by === token).length);
    bo.poems = bo.poems.filter((p) => p.by !== token);
    bo.past = (bo.past ?? []).filter((p) => p.by !== token);
    // Their poem's judging goes too, and so do their own picks.
    for (const id of gone) delete bo.judge?.[id];
    for (const j of Object.values(bo.judge ?? {})) delete j[token];
    if (bo.gained) delete bo.gained[token];
    for (const part of ['pages', 'kept', 'done', 'wants']) delete bo[part]?.[token];
  }
  if (room.phase === 'over' || room.phase === 'lobby') {
    if (su?.last && sureAuthor(room) === token) Object.assign(su.last, { q: REMOVED_TEXT, a: REMOVED_TEXT });
  } else if (lib) {
    if (room.gm === token) {
      // Their prompt: the next player asks instead.
      const at = room.players.findIndex((p) => p.token === token);
      const next = [...room.players.slice(at + 1), ...room.players.slice(0, at)].find((p) => p.connected && !p.bot);
      if (next) room.gm = next.token;
      libNewRound(room);
    } else if (room.phase === 'writing') lib.entries = lib.entries.filter((e) => e.author !== token);
    else for (const e of lib.entries) if (e.author === token) e.text = REMOVED_TEXT;
  }
  if (pl) {
    delete pl.written[token];
    pl.pile = pl.pile.filter((x) => x.by !== token);
    for (const h of pl.history ?? []) if (h.answers !== pl.answers) delete h.answers[token];
    const playing = ['plume-write', 'plume-guess', 'plume-reveal'].includes(room.phase);
    if (playing && plumeDealer(room) === token) plumeDeal(room);
    else if (room.phase === 'plume-write') delete pl.answers[token];
    else if (token in pl.answers) {
      pl.answers[token] = REMOVED_TEXT;
      if (room.phase === 'plume-guess' && !pl.identified.includes(token)) pl.identified.push(token);
    }
  }
  if (su && room.phase !== 'over') {
    const asking = su.queue.length && sureAuthor(room) === token;
    su.queue = su.queue.filter((t, i) => t !== token || i <= su.at);
    if (asking) sureNext(room);
    else {
      if (room.phase === 'sure-write') { delete su.questions[token]; delete su.doubts[token]; }
      if (room.phase === 'sure-answer') delete su.answers[token];
      else if (su.answers[token]) su.answers[token].text = REMOVED_TEXT;
    }
  }
  const mine = su?.last?.results?.find((r) => r.name === nameOf(room, token));
  if (mine) mine.text = REMOVED_TEXT;
}

function bootPlayer(room, player, by) {
  const wasGM = room.gm === player.token;
  room.banned.push({ token: player.token, device: player.device });
  delete room.bootVotes[player.token];
  clearTimeout(player.dropTimer);
  const s = io.sockets.sockets.get(player.socketId);
  if (s && s.data.code === room.code) { s.emit('booted', { by }); s.leave(room.code); s.data.code = null; }
  player.connected = false;
  if (room.phase === 'lobby') room.players = room.players.filter((p) => p !== player);
  else {
    removeWords(room, player.token);
    let name = 'Removed player';
    for (let i = 2; room.players.some((p) => p.name === name); i++) name = `Removed player ${i}`;
    for (const part of [room.lastResult, room.notes, room.reveal, room.buzzResults, room.sim?.last, room.sure?.last, room.lib?.results, room.ant?.events, room.ant?.lastMove, room.four?.lastMove, room.gx?.last, room.gx?.frozen]) renameIn(part, player.name, name);
    if (room.ant?.firstName === player.name) room.ant.firstName = name;
    Object.assign(player, { name, avatar: null, booted: true });
  }
  io.to(room.code).emit('avatars', avatarsOf(room));
  io.to(room.code).emit('player-removed');
  afterDeparture(room);
  if (wasGM) room.gmAway = null;
}

/** Someone with enough votes against them? They go. (Also checked when a voter leaves, since fewer votes are needed then.) */
function checkBoots(room) {
  const out = room.players.find((p) => p.connected && !p.booted && canVoteOut(room, p) && bootVotesFor(room, p) >= bootNeeds(room));
  if (out) bootPlayer(room, out, 'vote');
  return !!out;
}

// ---------- play with anyone ----------
// Visitors who don't know each other can be matched in the games that need no typing. Nobody is game
// master: a waiting room starts by itself when it's full, or soon after a second player arrives. Strangers
// see only made-up animal names, never typed names or drawings. Each move has a time limit, so nobody is
// stuck with someone who wandered off.
const OPEN_SEATS = { dilemma: 2, anthill: 4, four: 4, simpatico: 4 }; // a full waiting room
const OPEN_MIN = { dilemma: 2, anthill: 2, four: 2, simpatico: 4 }; // enough to start the countdown
const OPEN_WAIT_MS = Number(process.env.OPEN_WAIT_MS ?? 20000); // from the second player's arrival, for more to come
const OPEN_MOVE_MS = Number(process.env.OPEN_MOVE_MS ?? 60000);
const OPEN_REVEAL_MS = Number(process.env.OPEN_REVEAL_MS ?? 30000); // Simpatico: time for a turn's reveal, and to look it over
const OPEN_LOBBY_GRACE_MS = 5000; // a dropped connection keeps its place in the waiting room this long
const ANIMALS = ['Otter', 'Badger', 'Heron', 'Fox', 'Lynx', 'Magpie', 'Newt', 'Puffin', 'Tortoise', 'Walrus', 'Camel', 'Dolphin', 'Gecko', 'Ibis', 'Koala', 'Raven'];

/** Who the game is waiting for right now (seat tokens). */
function openWaitingOn(room) {
  if (room.game === 'four' && room.phase === 'turn') return [room.four.turn];
  if (room.game === 'anthill' && room.phase === 'turn') return [antCurrent(room)];
  if (room.game === 'anthill' && room.phase === 'choose') return [room.ant.choose.chooser];
  if (room.game === 'dilemma' && room.phase === 'choosing') return room.players.map((p) => p.token).filter((t) => !(t in room.dil.picks));
  if (room.game === 'simpatico' && room.phase === 'answer') return simAnswerers(room).map((p) => p.token).filter((t) => !(t in room.sim.answers));
  if (room.game === 'simpatico' && room.phase === 'predict') return [simDealer(room)];
  return [];
}

function openStart(room) {
  room.players = peopleHere(room);
  for (const p of room.players) p.score = 0;
  if (room.game === 'four') fourStart(room, 'compete');
  if (room.game === 'anthill') antStart(room, 'compete');
  if (room.game === 'dilemma') dilStart(room);
  if (room.game === 'simpatico') { // nobody knows who's most unusual, so chance picks the first dealer
    simStart(room, 'personality');
    room.sim.dealer = Math.floor(Math.random() * room.players.length);
    simBeginTurn(room);
  }
}

/** Runs before every update goes out: starts the game or the move clock when it's time. */
function openTick(room) {
  const { open } = room;
  if (room.phase === 'lobby') {
    const here = peopleHere(room).length;
    if (here >= OPEN_SEATS[room.game]) openStart(room);
    else if (here < OPEN_MIN[room.game]) { clearTimeout(room.openTimer); room.openTimer = null; open.deadline = null; } else if (!room.openTimer) {
      open.deadline = Date.now() + OPEN_WAIT_MS;
      room.openTimer = setTimeout(() => {
        room.openTimer = null;
        if (room.phase === 'lobby' && peopleHere(room).length >= OPEN_MIN[room.game]) openStart(room);
        broadcast(room);
      }, OPEN_WAIT_MS);
    }
  }
  if (room.phase !== 'lobby') {
    // A new clock for each move. Where everyone moves at once, they share one clock.
    const waiting = openWaitingOn(room);
    const looking = room.game === 'simpatico' && room.phase === 'reveal';
    const ms = looking ? OPEN_REVEAL_MS : OPEN_MOVE_MS;
    const move = waiting.length || looking
      ? [room.phase, room.dil?.round, room.sim?.rollId, room.four?.moveId, room.ant?.moveId, room.four || room.ant ? waiting[0] : ''].join() : null;
    if (move !== open.move || (move && !room.openTimer)) {
      clearTimeout(room.openTimer);
      room.openTimer = null;
      open.move = move;
      open.deadline = move ? Date.now() + ms : null;
      if (move) room.openTimer = setTimeout(() => openTimeUp(room), ms);
    }
  }
  shareWaiting();
}

/** Whoever the game was waiting for gives up their seat, and the others play on. */
function openTimeUp(room) {
  room.openTimer = null;
  if (room.phase === 'reveal') { simNext(room); return broadcast(room); }
  for (const token of openWaitingOn(room)) {
    const p = find(room, token);
    const s = io.sockets.sockets.get(p.socketId);
    if (s) { s.emit('timed-out'); s.leave(room.code); s.data.code = null; }
    clearTimeout(p.dropTimer);
    p.connected = false;
  }
  afterDeparture(room);
}

/** How many people are in each game's waiting room, so the home page can say so. */
const waitingCounts = () => {
  const counts = Object.fromEntries(Object.keys(OPEN_SEATS).map((g) => [g, 0]));
  for (const r of rooms.values()) if (r.open && r.phase === 'lobby') counts[r.game] += peopleHere(r).length;
  return counts;
};
let sharedWaiting = '';
function shareWaiting() {
  const counts = waitingCounts();
  if (JSON.stringify(counts) === sharedWaiting) return;
  sharedWaiting = JSON.stringify(counts);
  io.emit('waiting', counts);
}

function openView(room) {
  const { open } = room;
  return open && {
    seats: OPEN_SEATS[room.game],
    msLeft: open.deadline ? Math.max(0, open.deadline - Date.now()) : null,
    waitingOn: room.phase === 'lobby' ? [] : openWaitingOn(room).map((t) => nameOf(room, t)),
    deserted: !!open.deserted, // everyone else left before the end
  };
}

function broadcast(room) {
  if (room.open) openTick(room);
  scheduleSave(room);
  for (const p of room.players) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('state', viewFor(room, p.token));
  }
  if (room.displays.size) {
    const view = viewFor(room, null);
    for (const id of room.displays) io.to(id).emit('state', view);
  }
  if (room.game === 'plume') plumeBotPlay(room);
  dilemmaBots(room);
  gerryBot(room);
}

// ---------- saving games (see store.js) ----------
// Every change is broadcast, so that's where a save is scheduled. Saves are batched a moment later.
const SAVE_DELAY_MS = 300;

/** The game without what can't (or needn't) be saved: timers, live connections, and drawings. */
function saveable(room) {
  const { timer, slowSave, cleanupTimer, saveTimer, settleTimer, openTimer, savedAvatars, displays, ...rest } = room;
  return { ...rest, players: room.players.map(({ dropTimer, socketId, avatar, ...p }) => p) };
}

function scheduleSave(room) {
  clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => {
    room.savedAvatars ??= new Set();
    const fresh = Object.fromEntries(room.players.filter((p) => p.avatar && !room.savedAvatars.has(p.token)).map((p) => [p.token, p.avatar]));
    store.save(room.code, saveable(room), fresh)
      .then(() => Object.keys(fresh).forEach((t) => room.savedAvatars.add(t)))
      .catch((e) => console.error(`Couldn't save game ${room.code}:`, e.message));
  }, SAVE_DELAY_MS);
}

/** Pick a restored game back up where its timers left off. */
function resumeTimers(room) {
  if (room.phase === 'armed' && Object.keys(room.attempts ?? {}).length) {
    room.timer = setTimeout(() => { resolveBuzz(room); broadcast(room); }, room.style === 'half' ? BUZZ_WINDOW_MS : CIRCLE_WINDOW_MS);
  }
  if (room.phase === 'reveal') room.timer = setTimeout(() => { finishReveal(room); broadcast(room); }, REVEAL_MS);
  if (room.phase === 'pass-make' && room.pass) passClock(room, Math.max(room.pass.endsAt - Date.now(), 15000)); // time to get back in
  if (room.phase === 'showing' && room.lib) libGuessing(room); // skip the rest of the slideshow
  if (room.phase === 'result' && room.dil) room.timer = setTimeout(() => dilAdvance(room), DIL_RESULT_MS);
  if (room.phase === 'din-bill' && room.din) room.timer = setTimeout(() => dinAdvance(room), DIN_RESULT_MS);
  if (room.phase === 'com-year' && room.com) room.timer = setTimeout(() => comAdvance(room), COM_RESULT_MS);
}

/** A game the server doesn't have in memory (say, after a restart): load it from storage. */
const restoring = new Map();
function restoreRoom(code) {
  if (rooms.has(code)) return Promise.resolve(rooms.get(code));
  if (!restoring.has(code)) {
    restoring.set(code, store.load(code).then((saved) => {
      if (!saved || rooms.has(code)) return rooms.get(code) ?? null;
      const room = Object.assign(createRoom(code), saved.room, {
        displays: new Set(), timer: null, cleanupTimer: null, saveTimer: null, settleTimer: null, openTimer: null,
        savedAvatars: new Set(Object.keys(saved.avatars)),
      });
      // Games saved before challenges existed don't have these.
      if (room.sure) room.sure = { doubts: {}, touched: {}, challenge: null, challenged: {}, ...room.sure };
      if (room.gx && room.gx.cells.length !== Gerry.SQUARES) Object.assign(room, { gx: null, phase: 'lobby' }); // it was on the old, bigger map
      // Everyone is away until they reconnect (a reload rejoins them automatically).
      for (const p of room.players) Object.assign(p, { connected: !!p.bot, socketId: null, avatar: p.booted ? null : saved.avatars[p.token] ?? null });
      resumeTimers(room);
      scheduleCleanup(room);
      console.log(`Restored game ${code} (${room.game}, ${room.phase}).`);
      return room;
    }).catch((e) => {
      console.error(`Couldn't load game ${code}:`, e.message);
      return null;
    }).finally(() => restoring.delete(code)));
  }
  return restoring.get(code);
}

const avatarsOf = (room) => Object.fromEntries(room.players.map((p) => [p.name, p.avatar]));

/** Forget a room once nobody (no player, no big screen) has been around for a while. */
function scheduleCleanup(room) {
  clearTimeout(room.cleanupTimer);
  room.cleanupTimer = setTimeout(() => {
    if (room.displays.size || peopleHere(room).length) return;
    clearTimeout(room.timer);
    clearTimeout(room.saveTimer);
    clearTimeout(room.settleTimer);
    clearTimeout(room.openTimer);
    rooms.delete(room.code);
    store.remove(room.code).catch(() => {});
  }, EMPTY_ROOM_TTL_MS);
}

// ---------- sockets ----------

io.on('connection', (socket) => {
  const address = addressOf(socket);
  socketsFrom.set(address, (socketsFrom.get(address) ?? 0) + 1);
  socket.emit('waiting', waitingCounts());
  let allowance = 100; // messages this connection may send at once; refills at 40 a second
  let refilled = Date.now();

  /** Like socket.on, but anyone can send anything: a malformed message must never bring the server down. */
  const on = (event, handler) => socket.on(event, async (...args) => {
    if (event !== 'disconnect') {
      const now = Date.now();
      allowance = Math.min(100, allowance + (now - refilled) * 0.04);
      refilled = now;
      if (allowance < 1) return;
      allowance -= 1;
    }
    const ack = typeof args.at(-1) === 'function' ? args.at(-1) : undefined;
    const data = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] : {};
    try {
      await handler(data, ack);
    } catch (e) {
      console.error(`"${event}" failed:`, e.stack);
      ack?.({ ok: false, error: 'Something went wrong. Try again.' });
    }
  });

  const ctx = () => {
    const room = rooms.get(socket.data.code);
    const player = room && find(room, socket.data.token);
    return player && player.socketId === socket.id ? { room, player } : {};
  };

  function enter(room, player, ack) {
    clearTimeout(room.cleanupTimer);
    socket.data.code = room.code;
    socket.data.token = player.token;
    socket.join(room.code);
    ack?.({ ok: true, code: room.code });
    // Drawings are sent once per join, not with every game update, to keep updates small.
    io.to(room.code).emit('avatars', avatarsOf(room));
    broadcast(room);
  }

  // A big screen opens a room: it shows the code, the leaderboard and who got in, but doesn't play.
  // The first phone to join becomes the game master.
  function watch(room, ack) {
    clearTimeout(room.cleanupTimer);
    room.displays.add(socket.id);
    socket.data.display = room.code;
    socket.join(room.code);
    ack?.({ ok: true, code: room.code });
    socket.emit('avatars', avatarsOf(room));
    socket.emit('state', viewFor(room, null));
  }

  /** One connection, one game: starting or joining another gives up this seat, so old rooms aren't kept alive. */
  function vacate(keep) {
    const screenRoom = rooms.get(socket.data.display);
    if (screenRoom && screenRoom !== keep) {
      screenRoom.displays.delete(socket.id);
      socket.leave(screenRoom.code);
      socket.data.display = null;
      if (!screenRoom.displays.size && !peopleHere(screenRoom).length) scheduleCleanup(screenRoom);
    }
    if (ctx().room && ctx().room !== keep) leaveRoom();
  }

  /** May this visitor open another room? Counts it if so. */
  function mayOpen(ack) {
    if (roomLimit.over(address)) { ack?.({ ok: false, error: 'Too many new games from here. Try again in a few minutes.' }); return false; }
    roomLimit.hit(address);
    return true;
  }

  /** The room with this code, unless this visitor has been trying code after code. */
  async function lookUp(code, ack, missing) {
    code = typeof code === 'string' ? code.trim().toUpperCase() : '';
    if (wrongCodes.over(socket.id) || wrongCodesFrom.over(address)) { ack?.({ ok: false, error: 'Too many wrong codes. Wait a minute and try again.' }); return null; }
    const room = /^[A-Z]{4}$/.test(code) ? await restoreRoom(code) : null; // in memory, or saved before a server restart
    if (!room) { wrongCodes.hit(socket.id); wrongCodesFrom.hit(address); ack?.({ ok: false, error: missing(code) }); }
    return room;
  }

  const newRoom = (game) => Object.assign(createRoom(), { game: GAMES.includes(game) ? game : 'trivia' });
  on('host-screen', ({ game } = {}, ack) => {
    if (!mayOpen(ack)) return;
    vacate();
    watch(newRoom(game), ack);
  });

  on('watch', async ({ code } = {}, ack) => {
    const room = await lookUp(code, ack, () => 'That game has ended.');
    if (!room) return;
    vacate(room);
    watch(room, ack);
  });

  // The big screen or the game master can switch the whole game's look (everyone's phone follows).
  on('setTheme', ({ theme } = {}) => {
    if (!['fun', 'ewp'].includes(theme)) return;
    const room = rooms.get(socket.data.display) ?? ctx().room;
    if (!room) return;
    const isScreen = room.displays.has(socket.id);
    if (room.open || (!isScreen && room.gm !== ctx().player?.token)) return;
    room.theme = theme;
    broadcast(room);
  });

  // In the lobby, the game master can hand the role to another player.
  on('makeGM', ({ name } = {}) => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'lobby') return;
    const next = room.players.find((p) => p.name === name && p.connected && !p.bot && p.token !== room.gm);
    if (!next) return;
    room.gm = next.token;
    room.gmAway = null;
    broadcast(room);
  });

  // Play with anyone: take a seat in a waiting room for this game, or open one and wait.
  on('find-game', ({ game, token, device } = {}, ack) => {
    if (!Object.hasOwn(OPEN_SEATS, game)) return ack?.({ ok: false, error: "That game can't be played with visitors yet." });
    if (!validToken(token)) return ack?.({ ok: false, error: 'Missing player token.' });
    vacate();
    const room = [...rooms.values()].find((r) => r.open && r.game === game && r.phase === 'lobby' && peopleHere(r).length < OPEN_SEATS[game] && !find(r, token) && !isBanned(r, token, device))
      ?? (mayOpen(ack) ? Object.assign(newRoom(game), { open: { deadline: null, move: null, deserted: false } }) : null);
    if (!room) return;
    const free = ANIMALS.filter((a) => !room.players.some((p) => p.name === a));
    const player = newPlayer(token, free[Math.floor(Math.random() * free.length)], socket.id, null, device);
    room.players.push(player);
    enter(room, player, ack);
  });

  on('create', ({ name, token, avatar, game, device } = {}, ack) => {
    name = cleanName(name);
    if (!name) return ack?.({ ok: false, error: 'Enter your name.' });
    if (!cleanAvatar(avatar)) return ack?.({ ok: false, error: 'Draw your profile picture first.' }); // required, Drawful-style
    if (!validToken(token)) return ack?.({ ok: false, error: 'Missing player token.' });
    if (!mayOpen(ack)) return;
    vacate();
    const room = newRoom(game);
    const player = newPlayer(token, name, socket.id, cleanAvatar(avatar), device);
    room.players.push(player);
    room.gm = token; // first in becomes game master
    enter(room, player, ack);
  });

  on('join', async ({ code, name, token, avatar, device } = {}, ack) => {
    name = cleanName(name);
    if (!validToken(token)) return ack?.({ ok: false, error: 'Missing player token.' });
    const room = await lookUp(code, ack, (c) => `No game with code ${c || '(blank)'}.`);
    if (!room) return;
    if (isBanned(room, token, device)) return ack?.({ ok: false, error: 'You were removed from that game.' });
    vacate(room);

    const existing = find(room, token);
    if (existing) {
      // Rejoining after a refresh or a dropped connection.
      if (existing.connected && existing.socketId !== socket.id) {
        io.sockets.sockets.get(existing.socketId)?.disconnect(true);
      }
      existing.socketId = socket.id;
      existing.connected = true;
      if (!room.open) existing.avatar = cleanAvatar(avatar) ?? existing.avatar; // strangers never see drawings
      clearTimeout(existing.dropTimer);
      if (room.gmAway === token) Object.assign(room, { gm: token, gmAway: null });
      // After a restart everyone comes back one by one. Give them all a moment before carrying on without anyone.
      if (room.players.some((p) => !p.connected)) {
        room.settleTimer ??= setTimeout(() => { room.settleTimer = null; afterDeparture(room); }, RECONNECT_GRACE_MS);
      }
      // Games saved when dealers still chose the prompt.
      if (room.phase === 'plume-pick') plumeDeal(room);
      // If the server restarted while the last question was being checked, pick up from there.
      if (room.game === 'sure' && room.sure && room.players.every((p) => p.token in room.sure.questions)) sureCheckWritten(room);
      return enter(room, existing, ack);
    }

    if (room.open) return ack?.({ ok: false, error: 'That game is over or has moved on. Find another one.' });
    if (!name) return ack?.({ ok: false, error: 'Enter your name.' });
    if (!cleanAvatar(avatar)) return ack?.({ ok: false, error: 'Draw your profile picture first.' }); // required, Drawful-style
    if (room.phase !== 'lobby') return ack?.({ ok: false, error: 'That game has already started.' });
    if (room.players.length >= MAX_PLAYERS) return ack?.({ ok: false, error: 'That game is full.' });
    if (room.game === 'anthill' && room.players.length >= 4) return ack?.({ ok: false, error: 'Anthill is for 2–4 players, and that game is full.' });
    if (room.game === 'sure' && room.players.length >= 10) return ack?.({ ok: false, error: "Half Right is for up to 10 players, and that game is full." });
    if (PASSING[room.game] && room.players.length >= Pass.MAX_PLAYERS) return ack?.({ ok: false, error: 'That game is for up to 8 players, and it’s full.' });
    if (room.game === 'blackout' && room.players.length >= Blackout.MAX_PLAYERS) return ack?.({ ok: false, error: 'blackout is for up to 6 players, and that game is full.' });
    if (room.game === 'plume' && room.players.length >= 10) return ack?.({ ok: false, error: 'nom de plume is for up to 10 players, and that game is full.' });
    if (room.game === 'simpatico' && room.players.length >= 6) return ack?.({ ok: false, error: 'Simpatico is for up to 6 players, and that game is full.' });
    if (room.game === 'four' && room.players.length >= 10) return ack?.({ ok: false, error: 'Any Four is for up to 10 players, and that game is full.' });
    if (room.game === 'gerry' && room.players.length >= GX_MAX_PLAYERS) return ack?.({ ok: false, error: 'gerryxander is for 2 or 3 players, and that game is full.' });
    if (room.game === 'gerry' && room.phase === 'gx-turn') return ack?.({ ok: false, error: 'That game of gerryxander has already started.' });
    if (room.game === 'diner' && room.players.length >= DIN_MAX_PLAYERS) return ack?.({ ok: false, error: "diner's dilemma is for up to 8 players, and that game is full." });
    if (room.game === 'commons' && room.players.length >= COM_MAX_PLAYERS) return ack?.({ ok: false, error: 'strategy of the commons is for up to 8 players, and that game is full.' });
    if (room.game === 'dilemma' && room.players.length >= (room.open ? OPEN_SEATS.dilemma : DIL_MAX_PLAYERS)) return ack?.({ ok: false, error: room.open ? 'That game is full.' : "Prisoner's Dilemma is for up to 8 players, and that game is full." });
    if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return ack?.({ ok: false, error: 'Someone in that game already has that name.' });
    }
    const player = newPlayer(token, name, socket.id, cleanAvatar(avatar), device);
    room.players.push(player);
    if (!room.gm || !find(room, room.gm) || room.gmAway === token) Object.assign(room, { gm: token, gmAway: null }); // first phone in (e.g. after a big screen) is game master
    enter(room, player, ack);
  });

  on('start', ({ style, scoring, flatValue, mode, level, deck } = {}) => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'lobby') return;
    if (room.game === 'four') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > 10) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      fourStart(room, mode);
      return broadcast(room);
    }
    if (room.game === 'gerry') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > GX_MAX_PLAYERS) return;
      room.players = here;
      gxStart(room);
      return broadcast(room);
    }
    if (room.game === 'diner') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > DIN_MAX_PLAYERS) return;
      room.players = here;
      dinStart(room);
      return broadcast(room);
    }
    if (room.game === 'commons') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > COM_MAX_PLAYERS) return;
      room.players = here;
      comStart(room);
      return broadcast(room);
    }
    if (room.game === 'dilemma') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > DIL_MAX_PLAYERS) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      dilStart(room);
      return broadcast(room);
    }
    if (room.game === 'sure') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 3 || here.length > 10) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      sureStart(room);
      return broadcast(room);
    }
    if (PASSING[room.game]) {
      const here = room.players.filter((p) => p.connected);
      if (here.length < Pass.MIN_PLAYERS || here.length > Pass.MAX_PLAYERS) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      room.passNo = (room.passNo ?? 0) + 1;
      passStart(room, mode);
      return broadcast(room);
    }
    if (room.game === 'blackout') {
      const here = room.players.filter((p) => p.connected);
      if (!here.length || here.length > Blackout.MAX_PLAYERS) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      room.blackout = Blackout.create();
      blackoutRound(room);
      return broadcast(room);
    }
    if (room.game === 'plume') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 3 || here.length > 10 || peopleHere(room).length < 2) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      plumeStart(room);
      return broadcast(room);
    }
    if (room.game === 'simpatico') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 4 || here.length > 6) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      simStart(room, deck, mode);
      return broadcast(room);
    }
    if (room.game === 'anthill') {
      const here = room.players.filter((p) => p.connected);
      if (here.length < 2 || here.length > 4) return;
      room.players = here;
      for (const p of room.players) p.score = 0;
      antStart(room, mode, level);
      return broadcast(room);
    }
    if (room.game === 'library') {
      if (room.players.filter((p) => p.connected).length < 3) return; // a game master and two writers
      room.players = room.players.filter((p) => p.connected);
      room.lib = { roundNo: 1, rounds: room.players.length };
      libNewRound(room);
      return broadcast(room);
    }
    if (contestants(room).filter((p) => p.connected).length < 2) return; // the host doesn't count
    room.players = room.players.filter((p) => p.connected);
    room.round = 1;
    room.style = pickStyle(style, 1);
    room.scoring = SCORINGS.includes(scoring) ? scoring : 'after';
    const flat = Math.round(Number(flatValue));
    room.flatValue = flat >= 1 && flat <= 100 ? flat : 5;
    room.questionValue = null;
    room.questionNo = 0;
    room.lastResult = null;
    endQuestion(room); // the game master opens the buzzer once the first question is read
    broadcast(room);
  });

  // The host can cut the math reveal short.
  on('continue', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'reveal') return;
    finishReveal(room);
    broadcast(room);
  });

  // A round is over: on to the next, with the style the game master picked. Fresh chips; scores carry over.
  on('nextRound', ({ style } = {}) => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'roundover') return;
    room.round += 1;
    room.style = pickStyle(style, room.round);
    for (const p of room.players) p.chips = new Set(CHIP_VALUES);
    room.lastResult = null;
    room.notes = [];
    room.questionValue = null;
    room.questionNo = 0;
    endQuestion(room);
    broadcast(room);
  });

  // "Before" scoring: the game master starts a new question by having everyone set its value.
  on('price', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'ready' || room.scoring !== 'before') return;
    if (contestants(room).every((p) => !p.chips.size)) { endQuestionOrRound(room); return broadcast(room); }
    clearBuzz(room);
    room.questionValue = null; // a new question (an unanswered one's chips stay spent)
    room.lastResult = null;
    room.notes = [];
    room.phase = 'pricing';
    checkPricing(room);
    broadcast(room);
  });

  // The game master opens the buzzer the instant they finish reading the question.
  on('next', ({ fresh } = {}) => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'ready') return;
    if (room.scoring === 'before' && room.questionValue === null) return; // set the value first
    if (!usesChips(room) && (fresh || room.questionValue === null)) {
      // A new question (rather than reopening one nobody got): it gets its value now.
      if (room.questionNo >= QUESTIONS_PER_ROUND) { endQuestionOrRound(room); return broadcast(room); }
      room.questionNo += 1;
      room.questionValue = room.scoring === 'flat' ? room.flatValue : room.questionNo;
    }
    clearBuzz(room);
    room.lastResult = null;
    room.notes = [];
    room.phase = 'armed';
    broadcast(room);
  });

  // Someone buzzed before the question was asked (or anything else went wrong):
  // cancel this buzz completely. No points, chips or strikes change.
  on('void', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token) return;
    if (!['pricing', 'armed', 'reveal', 'voting', 'tiebreak', 'spending'].includes(room.phase)) return;
    if (room.phase === 'pricing') room.spends = {}; // nobody's chip is used up
    room.lastResult = { kind: 'void' };
    room.notes = [];
    endQuestion(room);
    broadcast(room);
  });

  // Classic: the first buzz to reach the server wins, straight to judging.
  // Half second: the phone measures how long the button was held, so network lag doesn't matter.
  // Circle: the phone sends the stroke, and the server does the scoring.
  on('buzz', ({ ms, points } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'armed' || player.token === room.gm || player.token in room.attempts) return;
    if (room.style === 'classic') {
      clearBuzz(room);
      room.phase = 'voting';
      room.buzzer = player.token;
      room.lastResult = null;
      room.notes = [];
      checkVotes(room);
      broadcast(room);
      return;
    }
    if (room.style === 'half') {
      ms = Number(ms);
      if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_TAP_MS) return;
      room.attempts[player.token] = { ms: Math.round(ms), at: Date.now() };
    } else {
      const circle = analyzeCircle(points);
      if (!circle) return;
      room.attempts[player.token] = { circle, at: Date.now() };
    }
    if (Object.keys(room.attempts).length === 1) {
      room.timer = setTimeout(() => {
        resolveBuzz(room);
        broadcast(room);
      }, room.style === 'half' ? BUZZ_WINDOW_MS : CIRCLE_WINDOW_MS);
    }
    checkBuzz(room);
    broadcast(room);
  });

  on('vote', ({ correct } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'voting' || player.token === room.buzzer || player.token === room.gm) return;
    if (player.token in room.votes) return;
    room.votes[player.token] = Boolean(correct);
    checkVotes(room);
    broadcast(room);
  });

  on('tiebreak', ({ correct } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'tiebreak' || room.tiebreaker !== player.token) return;
    if (correct) markCorrect(room);
    else markWrong(room);
    broadcast(room);
  });

  // A chip goes in after a correct answer ("after" scoring), or to set a question's value ("before").
  on('spend', ({ value } = {}) => {
    const { room, player } = ctx();
    if (!room || !['spending', 'pricing'].includes(room.phase) || player.token === room.gm) return;
    if (room.phase === 'spending' && player.token === room.buzzer) return;
    if (player.token in room.spends || !player.chips.has(value)) return;
    room.spends[player.token] = value;
    checkSpends(room);
    checkPricing(room);
    broadcast(room);
  });

  // ----- Any Four -----
  on('four-drop', ({ col, color } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'four' || room.phase !== 'turn' || room.four.turn !== player.token) return;
    const four = room.four;
    if (!Number.isInteger(col) || col < 0 || col >= four.cols.length || four.cols[col].length >= four.rows) return;
    if (!four.colors.includes(color)) return;
    fourDrop(room, player, col, color);
    broadcast(room);
  });

  // ----- Prisoner's Dilemma -----
  // A choice can be changed until everyone's in.
  on('dil-pick', ({ choice } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'dilemma' || room.phase !== 'choosing' || !['C', 'D'].includes(choice) || player.booted) return;
    room.dil.picks[player.token] = choice;
    dilCheck(room);
    broadcast(room);
  });

  // ----- bots for the dilemma games -----
  // In the lobby, the game master can add up to two bots, or take one out.
  on('add-bot', ({ add } = {}) => {
    const { room, player } = ctx();
    if (!room || !(DILEMMA_GAMES[room.game] || room.game === 'gerry') || room.phase !== 'lobby' || room.open || room.gm !== player.token) return;
    const bots = room.players.filter((p) => p.bot);
    if (!add) {
      if (!bots.length) return;
      room.players = room.players.filter((p) => p !== bots.at(-1));
    } else {
      const most = { dilemma: DIL_MAX_PLAYERS, commons: COM_MAX_PLAYERS, diner: DIN_MAX_PLAYERS, gerry: GX_MAX_PLAYERS }[room.game];
      const robot = ROBOTS.find((r) => !room.players.some((p) => p.name.toLowerCase() === r.name.toLowerCase()));
      if (bots.length >= MAX_BOTS || room.players.length >= most || !robot) return;
      room.players.push({ ...newPlayer(`bot-${crypto.randomUUID()}`, robot.name, null, robotAvatar(robot.color)), bot: true });
    }
    io.to(room.code).emit('avatars', avatarsOf(room));
    broadcast(room);
  });

  // ----- gerryxander -----
  // The mover's draft, nudged into a legal map (not a good one): for when a census has left one hard to find by hand.
  on('gx-fix', ({ freeze, map } = {}, ack) => {
    if (typeof ack !== 'function') return;
    const { room, player } = ctx(), gx = room?.gx;
    if (!gx || player.booted || room.phase !== 'gx-turn' || gx.turn !== player.token || !Array.isArray(map) || map.length !== gx.cells.length) return ack({ ok: false, error: 'It isn’t your turn.' });
    if (freeze != null && !gx.freezable.includes(freeze)) return ack({ ok: false, error: 'That district can’t be frozen.' });
    if (gx.fixes?.step !== gx.step) gx.fixes = { step: gx.step, n: 0 }; // it's a search: a few per move are plenty
    if (++gx.fixes.n > 30) return ack({ ok: false, error: 'That’s enough help for one move. Start over, or paint it by hand.' });
    const frozen = [...gx.order, ...(freeze != null ? [freeze] : [])];
    const G = gxBoard(gx);
    const start = map.map((d, i) => (frozen.includes(gx.map[i]) ? gx.map[i] : d === Gerry.OUT || (Number.isInteger(d) && d >= 0 && d < G.SEATS && !frozen.includes(d)) ? d : gx.map[i]));
    const fixed = G.repair(start, gx.cells, frozen) ?? gx.known[freeze ?? 'none'] ?? G.repair(gx.map, gx.cells, frozen);
    ack(fixed ? { ok: true, map: fixed } : { ok: false, error: 'No legal map found. Start over and try again.' });
  });
  // The census dice have finished (or been skipped) on this player's phone. Once they have for everyone, a waiting bot can go.
  on('gx-seen', ({ step } = {}) => {
    const { room, player } = ctx(), gx = room?.gx;
    if (!gx || player.bot || player.booted || gx.step !== step) return;
    if (gx.seen?.step !== step) gx.seen = { step, by: [] };
    if (gx.seen.by.includes(player.token)) return;
    gx.seen.by.push(player.token);
    if (peopleHere(room).every((p) => gx.seen.by.includes(p.token))) gerryBot(room, true);
  });
  on('gx-move', ({ freeze, map } = {}, ack) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'gerry' || !room.gx || player.booted) return;
    const error = gxMove(room, player, { freeze, map });
    if (typeof ack === 'function') ack(error ? { ok: false, error } : { ok: true });
    if (!error) broadcast(room);
  });

  // ----- diner's dilemma -----
  // An order can be changed until everyone's in.
  on('din-order', ({ choice } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'diner' || room.phase !== 'din-order' || !(choice in DIN_MENU) || player.booted || !(player.token in room.din.paid)) return;
    room.din.picks[player.token] = choice;
    dinCheck(room);
    broadcast(room);
  });

  // ----- strategy of the commons -----
  // A choice can be changed until everyone's in.
  on('com-pick', ({ choice } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'commons' || room.phase !== 'com-choose' || !COM_CHOICES.includes(choice) || player.booted || !(player.token in room.com.herd)) return;
    room.com.picks[player.token] = choice;
    comCheck(room);
    broadcast(room);
  });

  // ----- Anthill -----
  on('ant-place', ({ slot, x, y } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'anthill' || room.phase !== 'turn' || antCurrent(room) !== player.token) return;
    const ant = room.ant;
    const hand = ant.hands[player.token];
    if (!Number.isInteger(slot) || slot < 0 || slot >= hand.length) return;
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Anthill.canPlace(ant.board, x, y)) return;
    const [color] = hand.splice(slot, 1);
    const z = Anthill.height(ant.board, x, y);
    ant.board[Anthill.idx(x, y)].push(color);
    ant.lastMove = { x, y, z, color, name: player.name };
    ant.events = [];
    ant.steps = [];
    ant.moveId = (ant.moveId ?? 0) + 1;
    if (antSettle(room)) antEndTurn(room);
    broadcast(room);
  });

  // A green that could finish two colors: the player to the placer's right picks which group scores.
  on('ant-choose', ({ option } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'anthill' || room.phase !== 'choose' || room.ant.choose.chooser !== player.token) return;
    const pick = room.ant.choose.options[option];
    if (!pick) return;
    room.ant.choose = null;
    antCredit(room, antCurrent(room), pick);
    room.ant.steps = [{ before: room.ant.board.map((s) => [...s]), removed: pick.cells }]; // replay from the choice on
    room.ant.moveId = (room.ant.moveId ?? 0) + 1;
    room.ant.board = Anthill.removeBlocks(room.ant.board, pick.cells);
    room.phase = 'turn';
    if (antSettle(room)) antEndTurn(room);
    broadcast(room);
  });

  // ----- Half Right -----
  const sureCtx = (phase) => {
    const { room, player } = ctx();
    return room && room.game === 'sure' && room.sure && room.phase === phase ? { room, player } : {};
  };

  // A question and its answer (they can be changed until everyone's in).
  on('sure-question', ({ q, a } = {}) => {
    const { room, player } = sureCtx('sure-write');
    q = cleanText(q, SURE_Q_MAX);
    a = cleanText(a, SURE_A_MAX);
    if (!room || !q || !a) return;
    const su = room.sure;
    const before = su.questions[player.token];
    const same = before?.q === q && before?.a === a;
    if (same && !su.doubts[player.token]) return; // nothing new (and perhaps still being checked)
    delete su.doubts[player.token]; // sending the same answer again means "I'm sure"
    if (!same) {
      su.questions[player.token] = { q, a };
      if (SureAI.enabled) sureCheckKey(room, player.token);
    }
    sureCheckWritten(room);
    broadcast(room);
  });

  // "Keep my answer": the writer is sure, whatever the AI thinks.
  on('sure-keep', () => {
    const { room, player } = sureCtx('sure-write');
    if (!room || !room.sure.doubts[player.token]) return;
    delete room.sure.doubts[player.token];
    sureCheckWritten(room);
    broadcast(room);
  });

  // An answer and the confidence chip bet on it (changeable until everyone's in).
  on('sure-answer', ({ text, chip } = {}) => {
    const { room, player } = sureCtx('sure-answer');
    text = cleanText(text, SURE_A_MAX);
    if (!room || !text || !room.sure.chips[player.token]?.includes(chip)) return;
    if (!sureAnswerers(room).some((p) => p.token === player.token)) return; // not your own question
    room.sure.answers[player.token] = { text, chip };
    sureCheckAnswers(room);
    broadcast(room);
  });

  // The author marks an answer right or wrong (overriding the automatic guess).
  on('sure-mark', ({ name, right } = {}) => {
    const { room, player } = sureCtx('sure-judge');
    if (!room || !sureJudge(room, player.token)) return;
    const who = room.players.find((p) => p.name === name);
    if (!who || !(who.token in room.sure.answers)) return;
    room.sure.marks[who.token] = !!right;
    room.sure.touched[who.token] = true;
    broadcast(room);
  });

  on('sure-reveal', () => {
    const { room, player } = sureCtx('sure-judge');
    if (!room || !sureJudge(room, player.token)) return;
    sureScore(room);
    broadcast(room);
  });

  // "I was wrong": the writer gives the question up, no vote needed.
  on('sure-concede', () => {
    const { room, player } = sureCtx('sure-reveal');
    if (!room || sureAuthor(room) !== player.token || room.sure.last.cancelled) return;
    sureCancel(room, 'conceded');
    broadcast(room);
  });

  // The writer's answer is wrong, says one player (once each per question). Everyone else has to agree.
  on('sure-challenge', () => {
    const { room, player } = sureCtx('sure-reveal');
    if (!room || !sureCanChallenge(room, player.token)) return;
    const su = room.sure;
    su.challenged[player.token] = true;
    const challenge = su.challenge = { by: player.token, yes: [player.token], open: true, refused: null, until: Date.now() + SURE_CHALLENGE_MS };
    // Someone who never answers can't hold the game up for good.
    setTimeout(() => {
      if (room.sure !== su || su.challenge !== challenge || !challenge.open) return;
      sureCheckChallenge(room);
      broadcast(room);
    }, SURE_CHALLENGE_MS + 20).unref();
    broadcast(room);
  });

  // Agree with the challenge, or say the answer stands. One "it stands" ends it.
  on('sure-vote', ({ agree } = {}) => {
    const { room, player } = sureCtx('sure-reveal');
    if (!room || !sureChallengeOpen(room.sure) || !sureVoters(room).some((p) => p.token === player.token)) return;
    const ch = room.sure.challenge;
    if (agree) { if (!ch.yes.includes(player.token)) ch.yes.push(player.token); }
    else { ch.open = false; ch.refused = player.token; }
    sureCheckChallenge(room);
    broadcast(room);
  });

  // On to the next question (the author or the host); after the last one, the game is over.
  on('sure-next', () => {
    const { room, player } = sureCtx('sure-reveal');
    if (!room || (sureAuthor(room) !== player.token && room.gm !== player.token)) return;
    const su = room.sure;
    if (sureChallengeOpen(su)) return; // settle the challenge first
    sureNext(room);
    broadcast(room);
  });

  // ----- blackout -----
  const boCtx = (phase) => {
    const { room, player } = ctx();
    return room && room.game === 'blackout' && room.blackout && room.phase === phase ? { room, player, bo: room.blackout } : {};
  };
  // The page as it stands, sent as it's worked on, so a refresh (or the game master calling time) loses nothing.
  const boKeep = (bo, player, kept, page) => {
    const clean = player.token in bo.pages && page === bo.pages[player.token] ? Blackout.cleanKept(bo, player.token, kept) : null;
    if (clean) bo.kept[player.token] = clean;
    return !!clean;
  };
  on('bo-mark', ({ kept, page } = {}) => {
    const { room, player, bo } = boCtx('bo-write');
    if (room && !bo.done[player.token] && boKeep(bo, player, kept, page)) scheduleSave(room);
  });
  on('bo-done', ({ kept, page, done } = {}) => {
    const { room, player, bo } = boCtx('bo-write');
    if (!room) return;
    if (!done) delete bo.done[player.token];
    else if (boKeep(bo, player, kept, page) && Blackout.isPoem(bo, player.token)) bo.done[player.token] = true;
    blackoutCheck(room);
    broadcast(room);
  });
  // A vote for a new page for everyone, or taking it back. It names the page, so a late vote never counts against the next one.
  on('bo-new-page', ({ page, on: wants } = {}) => {
    const { room, player, bo } = boCtx('bo-write');
    if (!room || !(player.token in bo.pages) || page !== bo.pages[player.token]) return;
    bo.wants ??= {};
    if (wants) bo.wants[player.token] = true; else delete bo.wants[player.token];
    blackoutCheck(room);
    broadcast(room);
  });
  // A guess at the poem everyone's on (whose is it?) and its heat, 1 to 5 chilis. Changeable until everyone's in.
  on('bo-judge', ({ id, guess, heat } = {}) => {
    const { room, player, bo } = boCtx('bo-vote');
    const poem = bo && Blackout.current(bo);
    if (!poem || poem.id !== id || !Number.isInteger(heat) || heat < 1 || heat > Blackout.HEAT) return;
    const poet = bo.poems.map((p) => room.players.find((x) => x.token === p.by)).find((x) => x?.name === guess && x.token !== player.token);
    if (!poet) return;
    (bo.judge[poem.id] ??= {})[player.token] = { guess: poet.token, heat };
    blackoutCheck(room);
    broadcast(room);
  });
  // The game master calls time on the writing or the voting.
  on('bo-close', () => {
    const { room, player } = ctx();
    if (!room?.blackout || room.gm !== player.token) return;
    if (room.phase === 'bo-write' && Object.keys(room.blackout.pages).some((t) => Blackout.isPoem(room.blackout, t))) blackoutCollect(room);
    else if (room.phase === 'bo-vote') blackoutNextPoem(room); // on without whoever's still deciding
    else return;
    broadcast(room);
  });
  // Put your own poem in the anthology, or take it back out.
  on('bo-share', async ({ on: wanted, device } = {}, ack) => {
    const { room, player } = ctx();
    const poem = room?.blackout && Blackout.shareable(room.blackout, player.token, room.phase);
    if (!poem || !validToken(device) || poem.sharing || !!poem.shared === !!wanted) return ack?.({ ok: false });
    if (!wanted) {
      if (!(await Anthology.remove(poem.shared, device))) return ack?.({ ok: false, error: 'Only the browser that shared it can take it out.' });
      delete poem.shared;
    } else {
      if (poemLimit.over(address)) return ack?.({ ok: false, error: 'That’s a lot of poems. Try again in a few minutes.' });
      poemLimit.hit(address);
      Object.defineProperty(poem, 'sharing', { value: true, configurable: true }); // while Claude reads it; not saved with the game
      broadcast(room);
      const res = await Anthology.share({ page: Blackout.pages[poem.page], kept: poem.kept, name: player.name, device }).finally(() => { delete poem.sharing; broadcast(room); });
      if (!res.id) return ack?.({ ok: false, error: res.error });
      poem.shared = res.id;
    }
    ack?.({ ok: true });
    broadcast(room);
  });
  // The game master turns to the next poem in the show, or on from the last. (It names the page, so a double tap turns only one.)
  on('bo-show', ({ at } = {}) => {
    const { room, player, bo } = boCtx('bo-reveal');
    if (!room || room.gm !== player.token || !blackoutShowing(room) || at !== bo.at + 1) return;
    bo.at = at;
    blackoutScore(room);
    broadcast(room);
  });
  on('bo-next', () => {
    const { room, player } = boCtx('bo-reveal');
    if (!room || room.gm !== player.token || blackoutShowing(room)) return;
    blackoutRound(room);
    broadcast(room);
  });

  // ----- consequences and exquisite corpse -----
  const passCtx = (phase) => {
    const { room, player } = ctx();
    return room?.pass && PASSING[room.game] && room.phase === phase ? { room, player, g: room.pass } : {};
  };
  // Each line is sent as it's finished, so a refresh, or the clock, loses nothing. `turn` is the one it was drawn on.
  on('pass-line', ({ line, turn } = {}) => {
    const { room, player, g } = passCtx('pass-make');
    if (!room || g.kind !== 'draw' || turn !== g.turn + 1 || g.done[player.token]) return;
    if (Pass.draw(g, player.token, line)) room.slowSave ??= setTimeout(() => { room.slowSave = null; scheduleSave(room); }, 4000);
  });
  on('pass-done', ({ turn, text, done } = {}) => {
    const { room, player, g } = passCtx('pass-make');
    if (!room || turn !== g.turn + 1 || Pass.pageOf(g, player.token) < 0) return;
    if (!done) delete g.done[player.token];
    else {
      if (g.kind === 'write') {
        const clean = cleanText(text, Pass.MAX_SENTENCE);
        if (!clean) return;
        Pass.write(g, player.token, clean);
      }
      g.done[player.token] = true;
    }
    passCheck(room);
    broadcast(room);
  });
  // The game master moves everyone on without whoever is still writing.
  on('pass-close', ({ turn } = {}) => {
    const { room, player, g } = passCtx('pass-make');
    if (!room || room.gm !== player.token || turn !== g.turn + 1 || !Object.keys(g.done).length) return;
    passOn(room);
    broadcast(room);
  });
  on('pass-show', ({ at } = {}) => {
    const { room, player, g } = passCtx('pass-show');
    if (!room || room.gm !== player.token || !Number.isInteger(at) || at < 0 || at >= Pass.finished(g).length) return;
    g.at = at;
    broadcast(room);
  });
  on('pass-again', () => {
    const { room, player, g } = passCtx('pass-show');
    const count = room ? peopleHere(room).length : 0;
    if (!room || room.gm !== player.token || count < Pass.MIN_PLAYERS || count > Pass.MAX_PLAYERS) return;
    room.passNo = (room.passNo ?? 0) + 1;
    passStart(room, g.mode);
    broadcast(room);
  });

  // ----- nom de plume -----
  const plumeCtx = (phase) => {
    const { room, player } = ctx();
    return room && room.game === 'plume' && room.plume && room.phase === phase ? { room, player } : {};
  };

  // In the lobby, the game master can add the bot once two people are in, or take it out.
  on('plume-bot', ({ add } = {}) => {
    const { room, player } = ctx();
    if (!room || room.game !== 'plume' || room.phase !== 'lobby' || room.gm !== player.token) return;
    if (!add) room.players = room.players.filter((p) => !p.bot);
    else {
      if (!SureAI.enabled || room.players.some((p) => p.bot) || peopleHere(room).length < 2 || room.players.length >= 10) return;
      const taken = room.players.some((p) => p.name.toLowerCase() === PLUME_BOT_NAME);
      room.players.push({ ...newPlayer(`bot-${crypto.randomUUID()}`, taken ? 'the real bot' : PLUME_BOT_NAME, null, PLUME_BOT_AVATAR), bot: true });
      io.to(room.code).emit('avatars', avatarsOf(room));
    }
    broadcast(room);
  });

  // Invent a prompt (it can be changed until everyone's in).
  on('plume-prompt', ({ text } = {}) => {
    const { room, player } = plumeCtx('plume-prompts');
    text = cleanText(text, PLUME_PROMPT_MAX);
    if (!room || !text) return;
    plumeWritePrompt(room, player.token, text);
    broadcast(room);
  });

  // A secret answer (it can be changed until everyone's in).
  on('plume-answer', ({ text } = {}) => {
    const { room, player } = plumeCtx('plume-write');
    text = cleanText(text, PLUME_ANSWER_MAX);
    if (!room || !text) return;
    plumeAnswer(room, player.token, text);
    broadcast(room);
  });

  // The guesser matches an answer (by id) to a player (by name).
  on('plume-guess', ({ id, name } = {}) => {
    const { room, player } = plumeCtx('plume-guess');
    if (!room || room.plume.guesser !== player.token) return;
    const who = room.players.find((p) => p.name === name);
    if (who && plumeGuess(room, player, id, who.token)) broadcast(room);
  });

  // After the reveal, the dealer (or the host) starts the next round: another prompt, and its author deals.
  on('plume-next', () => {
    const { room, player } = plumeCtx('plume-reveal');
    if (!room || (plumeDealer(room) !== player.token && room.gm !== player.token)) return;
    plumeDeal(room);
    broadcast(room);
  });

  // ----- Simpatico -----
  const simCtx = (phase) => {
    const { room, player } = ctx();
    return room && room.game === 'simpatico' && room.sim && room.phase === phase ? { room, player } : {};
  };

  // The host picks the most unusual player to deal first (or leaves it to chance).
  on('sim-first', ({ name } = {}) => {
    const { room, player } = simCtx('sim-first');
    if (!room || room.gm !== player.token) return;
    const pick = name ? room.players.find((p) => p.name === name && p.connected) : null;
    const here = room.players.filter((p) => p.connected);
    const first = pick ?? here[Math.floor(Math.random() * here.length)];
    room.sim.dealer = room.sim.order.indexOf(first.token);
    simBeginTurn(room);
    broadcast(room);
  });

  // An answer card (0–5). It can be changed until everyone's in.
  on('sim-answer', ({ answer } = {}) => {
    const { room, player } = simCtx('answer');
    if (!room || !Number.isInteger(answer) || answer < 0 || answer > 5) return;
    if (!simAnswerers(room).some((p) => p.token === player.token)) return;
    room.sim.answers[player.token] = answer;
    simCheckAnswers(room);
    broadcast(room);
  });

  // Reputation: the dealer predicts what each player said about them ({ name: answer }).
  on('sim-predict', ({ predictions } = {}) => {
    const { room, player } = simCtx('predict');
    if (!room || simDealer(room) !== player.token || !predictions || typeof predictions !== 'object') return;
    const sim = room.sim;
    const out = {};
    for (const t of Object.keys(sim.answers)) {
      if (t === player.token) continue;
      const v = predictions[nameOf(room, t)];
      if (!Number.isInteger(v) || v < 0 || v > 5) return; // a prediction for everyone, or nothing
      out[t] = v;
    }
    sim.predictions = out;
    simResolve(room);
    broadcast(room);
  });

  // After the reveal, the dealer (or the host) starts the next turn; the next player deals.
  on('sim-next', () => {
    const { room, player } = simCtx('reveal');
    if (!room || (simDealer(room) !== player.token && room.gm !== player.token)) return;
    simNext(room);
    broadcast(room);
  });

  // ----- Library -----
  const libCtx = (phase) => {
    const { room, player } = ctx();
    return room && room.game === 'library' && room.phase === phase ? { room, player, isGM: room.gm === player.token } : {};
  };

  on('lib-prompt', ({ prompt, answer } = {}) => {
    const { room, isGM } = libCtx('prompt');
    if (!isGM) return;
    prompt = cleanText(prompt, LIB_MAX_PROMPT);
    answer = cleanText(answer, LIB_MAX_ANSWER);
    if (!prompt || !answer) return;
    room.lib.prompt = prompt;
    room.lib.entries = [{ id: room.lib.nextId++, text: answer, author: room.gm, isKey: true }];
    room.phase = 'writing';
    libCheckWriting(room);
    broadcast(room);
  });

  // A fake answer; it can be changed until everyone's in. Writing the real answer scores and drops out.
  on('lib-write', ({ text } = {}) => {
    const { room, player, isGM } = libCtx('writing');
    if (!room || isGM) return;
    text = cleanText(text, LIB_MAX_ANSWER);
    if (!text) return;
    const lib = room.lib;
    lib.entries = lib.entries.filter((e) => e.author !== player.token || e.isKey);
    lib.wroteReal = lib.wroteReal.filter((t) => t !== player.token);
    if (plain(text) === plain(lib.entries.find((e) => e.isKey).text)) lib.wroteReal.push(player.token);
    else lib.entries.push({ id: lib.nextId++, text, author: player.token, isKey: false });
    libCheckWriting(room);
    broadcast(room);
  });

  // The game master moves things along: stop waiting for writers, skip the slideshow, or reveal now.
  on('lib-continue', () => {
    const { room, player } = ctx();
    if (!room || room.game !== 'library' || room.gm !== player.token) return;
    if (room.phase === 'writing') libShow(room);
    else if (room.phase === 'showing') libGuessing(room);
    else if (room.phase === 'guessing') libReveal(room);
    else if (room.phase === 'reveal') libNext(room);
    else return;
    broadcast(room);
  });

  on('lib-guess', ({ id } = {}) => {
    const { room, player, isGM } = libCtx('guessing');
    if (!room || isGM || room.lib.wroteReal.includes(player.token)) return;
    const entry = room.lib.entries.find((e) => e.id === id);
    if (!entry || entry.author === player.token) return; // not your own
    room.lib.guesses[player.token] = id;
    libCheckGuessing(room);
    broadcast(room);
  });

  on('lib-fav', ({ id } = {}) => {
    const { room, player } = libCtx('reveal');
    if (!room) return;
    const entry = room.lib.entries.find((e) => e.id === id);
    if (!entry || entry.author === player.token) return; // not your own
    room.lib.favorites[player.token] = id;
    broadcast(room);
  });

  on('playAgain', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || !['over', 'bo-reveal', 'pass-show'].includes(room.phase)) return;
    resetGame(room);
    broadcast(room);
  });

  // Vote to remove a player (or take the vote back).
  on('boot-vote', ({ name, on: wants } = {}) => {
    const { room, player } = ctx();
    const target = room && bootTarget(room, player, name);
    if (!target || !canVoteOut(room, target)) return;
    const votes = (room.bootVotes[target.token] ?? []).filter((t) => t !== player.token);
    room.bootVotes[target.token] = wants ? [...votes, player.token] : votes;
    if (!checkBoots(room)) broadcast(room);
  });

  // The game master removes a player directly.
  on('boot', ({ name } = {}) => {
    const { room, player } = ctx();
    const target = room && bootTarget(room, player, name);
    if (target && canRemove(room, player)) bootPlayer(room, target, 'host');
  });

  // Reporting a problem: a puzzle first, and the address only for whoever solves it. Each puzzle is good for one try.
  const puzzleFor = (ack) => {
    if (!REPORT_EMAIL) return ack?.({ ok: false, error: "Reporting isn't set up on this server." });
    if (reportTries.over(address)) return ack?.({ ok: false, error: 'Too many tries. Please try again in ten minutes.' });
    reportTries.hit(address);
    const puzzle = socket.data.puzzle = newPuzzle();
    ack?.({ ok: true, image: puzzle.image, what: puzzle.what });
  };
  on('report', (_, ack) => puzzleFor(ack));
  on('report-check', ({ points } = {}, ack) => {
    const { puzzle } = socket.data;
    socket.data.puzzle = null;
    if (REPORT_EMAIL && puzzle && isHuman(puzzle, points)) ack?.({ ok: true, email: REPORT_EMAIL });
    else puzzleFor(ack);
  });

  // ----- the anthology (read without joining a game) -----
  on('anthology', async ({ sort, from, device } = {}, ack) => ack?.({ ok: true, ...await Anthology.read({ sort, from, device: validToken(device) ? device : null }) }));
  on('anthology-heart', async ({ id, device, on: wanted } = {}, ack) => {
    if (!validToken(device) || heartLimit.over(address)) return ack?.({ ok: false });
    heartLimit.hit(address);
    const hearts = await Anthology.heart(id, device, !!wanted);
    ack?.(hearts === null ? { ok: false } : { ok: true, hearts });
  });
  on('anthology-report', async ({ id, device } = {}, ack) => {
    if (!validToken(device) || heartLimit.over(address)) return ack?.({ ok: false });
    heartLimit.hit(address);
    ack?.({ ok: await Anthology.report(id, device) });
  });
  on('anthology-remove', async ({ id, device } = {}, ack) => ack?.({ ok: validToken(device) && await Anthology.remove(id, device) }));

  on('leave', () => leaveRoom());
  function leaveRoom() {
    const { room, player } = ctx();
    if (!room) return;
    socket.leave(room.code);
    socket.data.code = null;
    clearTimeout(player.dropTimer);
    if (room.phase === 'lobby') room.players = room.players.filter((p) => p !== player);
    else player.connected = false;
    const wasGM = room.gm === player.token;
    afterDeparture(room);
    if (wasGM) room.gmAway = null; // they chose to go, so the role moves for good
  }

  on('disconnect', () => {
    const left = socketsFrom.get(address) - 1;
    if (left > 0) socketsFrom.set(address, left); else socketsFrom.delete(address);
    if (socket.data.display) {
      const screenRoom = rooms.get(socket.data.display);
      screenRoom?.displays.delete(socket.id);
      if (screenRoom && !screenRoom.displays.size && !peopleHere(screenRoom).length) scheduleCleanup(screenRoom);
      return;
    }
    const { room, player } = ctx();
    if (!room) return;
    clearTimeout(player.dropTimer);
    if (room.open && room.phase === 'lobby') {
      // Never start a game with someone who isn't there.
      player.connected = false;
      player.dropTimer = setTimeout(() => {
        if (room.phase === 'lobby') room.players = room.players.filter((p) => p !== player);
        afterDeparture(room);
      }, OPEN_LOBBY_GRACE_MS);
      return broadcast(room);
    }
    player.dropTimer = setTimeout(() => {
      player.connected = false;
      afterDeparture(room);
    }, RECONNECT_GRACE_MS);
  });
});

/** Keep the game moving when someone drops: pass the GM role on and stop waiting on them. */
function afterDeparture(room) {
  const connected = peopleHere(room);
  if (!connected.length) {
    if (!room.displays.size) scheduleCleanup(room);
    broadcast(room); // the big screen still shows who's here
    return;
  }
  if (checkBoots(room)) return; // which comes back here
  if (room.open && room.phase === 'lobby') return broadcast(room);
  if (room.open && connected.length < 2 && room.phase !== 'over') {
    clearTimeout(room.timer);
    room.open.deserted = true;
    room.phase = 'over';
    return broadcast(room);
  }
  // If the game master is gone, someone stands in until they're back.
  if (!room.open && !connected.some((p) => p.token === room.gm)) {
    room.gmAway ??= room.gm;
    room.gm = connected[0].token;
  }
  if (room.phase === 'tiebreak' && !connected.some((p) => p.token === room.tiebreaker)) pickTiebreaker(room);
  checkBuzz(room);
  checkVotes(room);
  checkSpends(room);
  checkPricing(room);
  if (room.game === 'library' && room.lib) { libCheckWriting(room); libCheckGuessing(room); }
  if (room.game === 'four' && room.four && room.phase === 'turn' && !find(room, room.four.turn)?.connected) fourNextTurn(room);
  if (room.game === 'sure' && room.sure) {
    // Nobody waits on a player who's gone (a departed author's question is still asked; the host checks it).
    sureCheckWritten(room);
    sureCheckAnswers(room);
    sureCheckChallenge(room);
  }
  if (room.game === 'blackout' && room.blackout) blackoutCheck(room);
  if (room.game === 'dilemma' && room.dil) dilCheck(room);
  if (room.game === 'commons' && room.com) comCheck(room);
  if (room.game === 'diner' && room.din) dinCheck(room);
  if (room.game === 'gerry' && room.gx) gxCheck(room);
  // Pages can't go around one person: show what there is.
  if (room.pass && room.phase === 'pass-make') { if (connected.length < 2) passShow(room); else passCheck(room); }
  if (room.game === 'plume' && room.plume) {
    // Nobody waits on a player who's gone: a departed guesser passes the turn.
    plumeCheckPrompts(room);
    plumeCheckAnswers(room);
    if (room.phase === 'plume-guess' && !find(room, room.plume.guesser)?.connected) plumeNextGuesser(room);
    plumeCheckRoundEnd(room);
  }
  if (room.game === 'simpatico' && room.sim && !['sim-first', 'over'].includes(room.phase)) {
    // A dealer who leaves passes the deal on; nobody waits on a player who's gone.
    if (['answer', 'predict'].includes(room.phase) && !find(room, simDealer(room))?.connected) simNextDealer(room);
    else simCheckAnswers(room);
  }
  if (room.game === 'anthill' && room.ant) {
    // Don't wait on someone who has left: their turn passes, and a pending green choice is made for them.
    if (room.phase === 'choose' && !find(room, room.ant.choose.chooser)?.connected) room.ant.choose.chooser = antRightOf(room, antCurrent(room));
    if (room.phase === 'turn' && !find(room, antCurrent(room))?.connected) antEndTurn(room, { draw: false });
  }
  broadcast(room);
}

server.listen(PORT, () => console.log(`Xandyland listening on http://localhost:${PORT}`));
