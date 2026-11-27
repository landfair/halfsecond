// Half Second: a party buzzer where you win the buzz by tapping twice, as close to
// half a second apart as you can, and the other players judge each answer.
// The server is the single source of truth: it decides who buzzed first,
// counts the votes, and runs every timer, so all phones stay in sync.

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const CHIP_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const WRONG_PENALTY = 3;
const TARGET_MS = 500; // aim for this gap between your two taps
const MAX_OFF_MS = Number(process.env.MAX_OFF_MS ?? 250); // further off than this doesn't count
const BUZZ_WINDOW_MS = Number(process.env.BUZZ_WINDOW_MS ?? 3000); // after the first double-tap, others get this long
const MAX_TAP_MS = 5000;
// Bad sport: voting Wrong when the majority votes Correct.
const BAD_SPORT_WARNING_AT = 3;
const BAD_SPORT_PENALTY_AT = 5; // lose half your points, then the count starts over
const REOPEN_MIN_MS = Number(process.env.REOPEN_MIN_MS ?? 3000);
const REOPEN_MAX_MS = Number(process.env.REOPEN_MAX_MS ?? 5000);
const MAX_PLAYERS = 16;
const MAX_NAME = 16;
const MAX_AVATAR_CHARS = 150_000; // a drawn profile picture, as a PNG data URL
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;
// A refresh or a brief signal drop shouldn't count as leaving: wait this long before moving on without them.
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS ?? 30000);
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
// The page may be served from Firebase Hosting while this server runs on Cloud Run.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ??
  [
    'https://halfsecond.web.app',
    'https://halfsecond.firebaseapp.com',
    'https://halfsecond-97b54.web.app',
    'https://halfsecond-97b54.firebaseapp.com',
  ].join(',')).split(',').filter(Boolean);
const io = new Server(server, { cors: { origin: ALLOWED_ORIGINS } });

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

function createRoom() {
  const room = {
    code: newCode(),
    players: [], // in join order; players[0] is the first to join
    gm: null, // token of the game master
    tiebreaker: null, // token of the player who settles a tied vote
    phase: 'lobby', // lobby | ready | waiting | armed | voting | tiebreak | spending | over
    buzzer: null, // token of the player who buzzed in
    attempts: {}, // token -> { ms, at }: each player's double-tap this question
    buzzResults: null, // everyone's taps, closest first, once the buzz is decided
    votes: {}, // token -> true (correct) | false (wrong)
    spends: {}, // token -> chip value
    lastResult: null,
    notes: [], // bad-sport warnings and penalties from the latest vote
    timer: null,
    cleanupTimer: null,
  };
  rooms.set(room.code, room);
  return room;
}

function newPlayer(token, name, socketId, avatar) {
  return { token, name, socketId, avatar, connected: true, score: 0, chips: new Set(CHIP_VALUES), badVotes: 0 };
}

/** Only accept a PNG data URL, so a drawing can't smuggle anything else into other players' pages. */
function cleanAvatar(avatar) {
  return typeof avatar === 'string' && avatar.length <= MAX_AVATAR_CHARS &&
    /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(avatar) ? avatar : null;
}

const find = (room, token) => room.players.find((p) => p.token === token);
const nameOf = (room, token) => find(room, token)?.name ?? 'Someone';

/** Everyone who judges the current answer: connected players other than the one who buzzed. */
/** Everyone but the game master, who hosts and doesn't play. */
const contestants = (room) => room.players.filter((p) => p.token !== room.gm);
const judges = (room) => contestants(room).filter((p) => p.connected && p.token !== room.buzzer);

function cleanName(name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

const round1 = (n) => Math.round(n * 10) / 10;

// ---------- game flow ----------

function clearBuzz(room) {
  clearTimeout(room.timer);
  room.buzzer = null;
  room.tiebreaker = null;
  room.attempts = {};
  room.buzzResults = null;
  room.votes = {};
  room.spends = {};
  room.majorityCorrect = false;
}

/** The question is finished (or voided): keep the buzzer closed until the game master taps Next question. */
function endQuestion(room) {
  clearBuzz(room);
  room.phase = 'ready';
}

/** Hide the buzzer for a random 3-5 s, then show it to everyone at the same moment.
 *  Used when the game master opens a new question, and after a miss or a wrong answer (same question, try again). */
function reopenBuzzer(room) {
  clearBuzz(room);
  room.phase = 'waiting';
  const delay = REOPEN_MIN_MS + Math.random() * (REOPEN_MAX_MS - REOPEN_MIN_MS);
  room.timer = setTimeout(() => {
    if (room.phase !== 'waiting') return;
    room.phase = 'armed';
    broadcast(room);
  }, delay);
}

/** Everyone connected has tapped: no need to wait out the window. */
function checkBuzz(room) {
  if (room.phase !== 'armed' || !Object.keys(room.attempts).length) return;
  if (contestants(room).filter((p) => p.connected).every((p) => p.token in room.attempts)) resolveBuzz(room);
}

/** The double-tap closest to half a second wins; an exact tie goes to whoever finished first. */
function resolveBuzz(room) {
  if (room.phase !== 'armed') return;
  clearTimeout(room.timer);
  const results = Object.entries(room.attempts)
    .map(([token, a]) => ({ token, name: nameOf(room, token), ms: a.ms, off: Math.abs(a.ms - TARGET_MS), at: a.at }))
    .sort((a, b) => a.off - b.off || a.at - b.at);
  const shown = results.map(({ name, ms, off }) => ({ name, ms, off, counts: off <= MAX_OFF_MS }));
  const winner = results.find((r) => r.off <= MAX_OFF_MS);
  if (!winner) {
    // Nobody was close enough: nobody answers, and the buzzer reopens.
    room.lastResult = { kind: 'miss', taps: shown };
    room.notes = [];
    reopenBuzzer(room);
    return;
  }
  room.buzzResults = shown;
  room.phase = 'voting';
  room.buzzer = winner.token;
  room.votes = {};
  room.lastResult = null;
  room.notes = [];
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
  reopenBuzzer(room);
}

function markCorrect(room, { byMajority = false } = {}) {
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

  // The game ends as soon as anyone has spent their last chip.
  if (contestants(room).some((p) => p.chips.size === 0)) {
    clearTimeout(room.timer);
    clearBuzz(room);
    room.phase = 'over';
  } else {
    endQuestion(room);
  }
}

function resetGame(room) {
  clearTimeout(room.timer);
  room.players = room.players.filter((p) => p.connected);
  for (const p of room.players) {
    p.score = 0;
    p.chips = new Set(CHIP_VALUES);
    p.badVotes = 0;
  }
  Object.assign(room, { phase: 'lobby', buzzer: null, votes: {}, spends: {}, lastResult: null, notes: [] });
}

// ---------- what each phone sees ----------

function viewFor(room, token) {
  const me = find(room, token);
  return {
    code: room.code,
    phase: room.phase,
    me: {
      name: me.name,
      isGM: room.gm === token,
      isBuzzer: room.buzzer === token,
      isTiebreaker: room.tiebreaker === token,
      myTap: room.attempts[token]?.ms,
      chips: CHIP_VALUES.filter((v) => me.chips.has(v)),
      myVote: room.votes[token],
      mySpend: room.spends[token],
    },
    host: room.gm ? { name: nameOf(room, room.gm), connected: !!find(room, room.gm)?.connected } : null,
    players: contestants(room).map((p) => ({
      name: p.name,
      score: p.score,
      chipsLeft: p.chips.size,
      badVotes: p.badVotes,
      connected: p.connected,
      isGM: room.gm === p.token,
      isMe: p.token === token,
      isBuzzer: room.buzzer === p.token,
      voted: p.token in room.votes,
      spent: p.token in room.spends,
      tapped: p.token in room.attempts,
    })),
    buzzerName: room.buzzer ? nameOf(room, room.buzzer) : null,
    buzzResults: room.buzzResults,
    targetMs: TARGET_MS,
    maxOffMs: MAX_OFF_MS,
    tally: room.phase === 'tiebreak' ? tallyVotes(room) : null,
    tiebreakerName: room.phase === 'tiebreak' ? nameOf(room, room.tiebreaker) : null,
    lastResult: room.lastResult,
    notes: room.notes,
    badSport: { warnAt: BAD_SPORT_WARNING_AT, penaltyAt: BAD_SPORT_PENALTY_AT },
  };
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('state', viewFor(room, p.token));
  }
}

// ---------- sockets ----------

io.on('connection', (socket) => {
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
    io.to(room.code).emit('avatars', Object.fromEntries(room.players.map((p) => [p.name, p.avatar])));
    broadcast(room);
  }

  socket.on('create', ({ name, token, avatar } = {}, ack) => {
    name = cleanName(name);
    if (!name) return ack?.({ ok: false, error: 'Enter your name.' });
    if (!token) return ack?.({ ok: false, error: 'Missing player token.' });
    const room = createRoom();
    const player = newPlayer(token, name, socket.id, cleanAvatar(avatar));
    room.players.push(player);
    room.gm = token; // first in becomes game master
    enter(room, player, ack);
  });

  socket.on('join', ({ code, name, token, avatar } = {}, ack) => {
    code = String(code ?? '').trim().toUpperCase();
    name = cleanName(name);
    const room = rooms.get(code);
    if (!room) return ack?.({ ok: false, error: `No game with code ${code || '(blank)'}.` });
    if (!token) return ack?.({ ok: false, error: 'Missing player token.' });

    const existing = find(room, token);
    if (existing) {
      // Rejoining after a refresh or a dropped connection.
      if (existing.connected && existing.socketId !== socket.id) {
        io.sockets.sockets.get(existing.socketId)?.disconnect(true);
      }
      existing.socketId = socket.id;
      existing.connected = true;
      existing.avatar = cleanAvatar(avatar) ?? existing.avatar;
      clearTimeout(existing.dropTimer);
      if (!room.players.some((p) => p.token === room.gm && p.connected)) room.gm = token;
      return enter(room, existing, ack);
    }

    if (!name) return ack?.({ ok: false, error: 'Enter your name.' });
    if (room.phase !== 'lobby') return ack?.({ ok: false, error: 'That game has already started.' });
    if (room.players.length >= MAX_PLAYERS) return ack?.({ ok: false, error: 'That game is full.' });
    if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return ack?.({ ok: false, error: 'Someone in that game already has that name.' });
    }
    const player = newPlayer(token, name, socket.id, cleanAvatar(avatar));
    room.players.push(player);
    if (!room.gm) room.gm = token;
    enter(room, player, ack);
  });

  socket.on('start', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'lobby') return;
    if (contestants(room).filter((p) => p.connected).length < 2) return; // the host doesn't count
    room.players = room.players.filter((p) => p.connected);
    room.lastResult = null;
    endQuestion(room); // the game master opens the buzzer once the first question is read
    broadcast(room);
  });

  socket.on('next', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'ready') return;
    room.lastResult = null;
    room.notes = [];
    reopenBuzzer(room);
    broadcast(room);
  });

  // Someone buzzed before the question was asked (or anything else went wrong):
  // cancel this buzz completely. No points, chips or strikes change.
  socket.on('void', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token) return;
    if (!['waiting', 'armed', 'voting', 'tiebreak', 'spending'].includes(room.phase)) return;
    room.lastResult = { kind: 'void' };
    room.notes = [];
    endQuestion(room);
    broadcast(room);
  });

  // The phone measures the gap between its own two taps, so network lag doesn't matter.
  socket.on('buzz', ({ ms } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'armed' || player.token === room.gm || player.token in room.attempts) return;
    ms = Number(ms);
    if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_TAP_MS) return;
    room.attempts[player.token] = { ms: Math.round(ms), at: Date.now() };
    if (Object.keys(room.attempts).length === 1) {
      room.timer = setTimeout(() => {
        resolveBuzz(room);
        broadcast(room);
      }, BUZZ_WINDOW_MS);
    }
    checkBuzz(room);
    broadcast(room);
  });

  socket.on('vote', ({ correct } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'voting' || player.token === room.buzzer || player.token === room.gm) return;
    if (player.token in room.votes) return;
    room.votes[player.token] = Boolean(correct);
    checkVotes(room);
    broadcast(room);
  });

  socket.on('tiebreak', ({ correct } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'tiebreak' || room.tiebreaker !== player.token) return;
    if (correct) markCorrect(room);
    else markWrong(room);
    broadcast(room);
  });

  socket.on('spend', ({ value } = {}) => {
    const { room, player } = ctx();
    if (!room || room.phase !== 'spending' || player.token === room.buzzer || player.token === room.gm) return;
    if (player.token in room.spends || !player.chips.has(value)) return;
    room.spends[player.token] = value;
    checkSpends(room);
    broadcast(room);
  });

  socket.on('playAgain', () => {
    const { room, player } = ctx();
    if (!room || room.gm !== player.token || room.phase !== 'over') return;
    resetGame(room);
    broadcast(room);
  });

  socket.on('leave', () => {
    const { room, player } = ctx();
    if (!room) return;
    socket.leave(room.code);
    socket.data.code = null;
    clearTimeout(player.dropTimer);
    if (room.phase === 'lobby') room.players = room.players.filter((p) => p !== player);
    else player.connected = false;
    afterDeparture(room);
  });

  socket.on('disconnect', () => {
    const { room, player } = ctx();
    if (!room) return;
    clearTimeout(player.dropTimer);
    player.dropTimer = setTimeout(() => {
      player.connected = false;
      afterDeparture(room);
    }, RECONNECT_GRACE_MS);
  });
});

/** Keep the game moving when someone drops: pass the GM role on and stop waiting on them. */
function afterDeparture(room) {
  const connected = room.players.filter((p) => p.connected);
  if (!connected.length) {
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => {
      clearTimeout(room.timer);
      rooms.delete(room.code);
    }, EMPTY_ROOM_TTL_MS);
    return;
  }
  // If the host is gone for good, the next player takes over hosting (and stops playing).
  if (!connected.some((p) => p.token === room.gm)) room.gm = connected[0].token;
  if (room.phase === 'tiebreak' && !connected.some((p) => p.token === room.tiebreaker)) pickTiebreaker(room);
  checkBuzz(room);
  checkVotes(room);
  checkSpends(room);
  broadcast(room);
}

server.listen(PORT, () => console.log(`Half Second listening on http://localhost:${PORT}`));
