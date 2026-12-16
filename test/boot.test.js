// Removing a player: a quarter of the players must agree (never fewer than two) or the game master does it.
// Then they can't come back, and their name, drawing and words are gone. Run: node test/boot.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3993;
const URL = `http://localhost:${PORT}`;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const RUDE = 'RUDEWORD', BAD = 'Baddie', BADPIC = `${DOT.slice(0, -4)}AAAA`;
let srv;
const start = async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, ANTHROPIC_API_KEY: '', STORE_DIR, PORT, LIB_SHOW_ALL_MS: 20, LIB_FLASH_MS: 20, RECONNECT_GRACE_MS: 300 }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await new Promise((r) => srv.stdout.once('data', r));
};
const finish = (code) => { srv.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;

async function phone(name, over = {}) {
  const s = io(URL, { forceNew: true, reconnection: false });
  const p = { s, name, token: `tok-${++n}`, device: `dev-${n}`, state: null, pics: {}, booted: null, ...over };
  s.on('state', (st) => { p.state = st; });
  s.on('avatars', (a) => { p.pics = a; });
  s.on('booted', (b) => { p.booted = b.by; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token: p.token, device: p.device, name, avatar: name === BAD ? BADPIC : DOT, ...d }, r));
  p.until = async (pred, why) => { for (let t = 0; t < 200; t++) { if (p.state && pred(p.state)) return p.state; await wait(15); } assert.fail(`never: ${why} (${p.state?.game} ${p.state?.phase})`); };
  p.vote = (who, on = true) => p.s.emit('boot-vote', { name: who, on });
  return p;
}
/** A game with these people in it; the first is game master. */
async function table(game, names, begin = true) {
  const P = [];
  for (const name of names) P.push(await phone(name));
  const { code } = await P[0].call('create', { game });
  for (const p of P.slice(1)) assert.ok((await p.call('join', { code })).ok);
  P.forEach((p) => { p.code = code; });
  await P[0].until((s) => s.players.length >= names.length - (game === 'trivia' ? 1 : 0), 'everyone in');
  if (begin) { P[0].s.emit('start', {}); await P[0].until((s) => s.phase !== 'lobby', 'starting'); }
  return P;
}
const entry = (p, who) => p.state.boot.find((b) => b.name === who);
/** Nothing of the removed player is left in what anyone sees. */
function clean(P, why) {
  for (const p of P) {
    const all = JSON.stringify([p.state, p.pics]);
    for (const bit of [RUDE, BAD, BADPIC]) assert.ok(!all.includes(bit), `${why}: ${bit.slice(0, 12)} is gone`);
  }
}

(async () => {
  await start();

  // Ten players: a quarter is 2.5, so three votes. Two aren't enough, and votes can be taken back.
  let [a, b, c, d, bad, ...rest] = await table('four', ['Ann', 'Bo', 'Cy', 'Di', BAD, 'Ed', 'Flo', 'Gus', 'Hal', 'Ida']);
  assert.equal(rest.length, 5);
  assert.equal(entry(b, BAD).need, 3);
  b.vote(BAD); c.vote(BAD); c.vote(BAD);
  await d.until(() => entry(d, BAD).votes === 2, 'two votes (the same one twice counts once)');
  assert.equal(bad.booted, null);
  assert.ok(!bad.state.boot.some((x) => x.name === BAD) && !JSON.stringify(bad.state.boot).includes('"votes":2'), "they aren't told");
  bad.vote(BAD); bad.vote('Bo');
  c.vote(BAD, false);
  await d.until(() => entry(d, BAD).votes === 1, 'a vote taken back');
  // When someone leaves, fewer votes are needed: a quarter of nine is two.
  c.vote(BAD);
  await d.until(() => entry(d, BAD).votes === 2, 'two votes again');
  d.s.emit('leave');
  await wait(80);
  assert.equal(bad.booted, 'vote');
  await a.until((s) => !s.players.some((p) => p.name === BAD), 'gone from the list');
  clean([a, b, c], 'any four');
  // They can't come back: same seat, or a new tab in the same browser.
  assert.match((await bad.call('join', { code: a.code })).error, /removed/);
  assert.match((await bad.call('join', { code: a.code, token: 'fresh-seat' })).error, /removed/);
  // Nor after the server restarts, and their drawing doesn't return.
  await wait(500);
  srv.kill();
  await wait(100);
  await start();
  a = await phone('Ann', { token: a.token, device: a.device });
  assert.ok((await a.call('join', { code: bad.code })).ok);
  await wait(50);
  clean([a], 'after a restart');
  const again = await phone(BAD, { token: bad.token, device: bad.device });
  assert.match((await again.call('join', { code: bad.code })).error, /removed/);

  // Five players: two votes are enough, one isn't.
  [a, b, c, d, bad] = await table('four', ['Ann', 'Bo', 'Cy', 'Di', BAD]);
  assert.equal(entry(a, BAD).need, 2);
  a.vote(BAD);
  await b.until(() => entry(b, BAD).votes === 1, 'one vote');
  assert.equal(bad.booted, null);
  b.vote(BAD);
  await a.until((s) => s.players.length === 4, 'voted out by two');
  clean([a, b, c, d], 'five players');

  // Two-player games can't vote; one person can't remove another.
  [a, b] = await table('dilemma', ['Ann', 'Bo']);
  assert.equal(a.state.boot.length, 0);
  a.vote('Bo'); a.s.emit('boot', { name: 'Bo' });
  await wait(60);
  assert.equal(b.booted, null);

  // The game master removes someone directly; other players can't.
  [a, b, bad] = await table('simpatico', ['Ann', 'Bo', BAD], false);
  b.s.emit('boot', { name: BAD });
  await wait(50);
  assert.equal(bad.booted, null);
  a.s.emit('boot', { name: BAD });
  await a.until((s) => s.players.length === 2, 'removed from the lobby');
  assert.equal(bad.booted, 'host');
  assert.match((await bad.call('join', { code: a.code })).error, /removed/);

  // A class can't vote out whoever runs the buzzer, but can vote out a player.
  [a, b, c, d] = await table('trivia', ['Teach', 'Bo', 'Cy', BAD]);
  assert.ok(!entry(b, 'Teach'));
  for (const p of [b, c, d]) p.vote('Teach');
  await wait(60);
  assert.equal(a.booted, null);
  b.vote(BAD); c.vote(BAD);
  await b.until((s) => s.players.length === 2, 'buzzer player removed');
  clean([a, b, c], 'buzzer');

  // Library: a removed writer's answer goes; a removed asker's round starts over with someone else.
  [a, b, c, bad] = await table('library', ['Ann', 'Bo', 'Cy', BAD]);
  assert.equal(entry(a, 'Bo').canRemove, false, "the round's asker has no special power");
  a.s.emit('lib-prompt', { prompt: 'Quire', answer: '24 sheets' });
  await b.until((s) => s.phase === 'writing', 'writing');
  for (const p of [b, c, bad]) p.s.emit('lib-write', { text: p === bad ? RUDE : `${p.name} says` });
  await a.until((s) => s.phase === 'guessing', 'guessing');
  a.vote(BAD); b.vote(BAD);
  await a.until(() => bad.booted, 'writer voted out');
  await wait(50);
  clean([a, b, c], 'library answer');
  [bad, a, b, c] = await table('library', [BAD, 'Ann', 'Bo', 'Cy']);
  bad.s.emit('lib-prompt', { prompt: RUDE, answer: RUDE });
  await a.until((s) => s.phase === 'writing', 'writing');
  a.vote(BAD); b.vote(BAD);
  await a.until((s) => s.phase === 'prompt' && s.host.name !== BAD, 'a new asker');
  clean([a, b, c], 'library prompt');

  // nom de plume: their prompt, waiting prompts and response.
  for (const stage of ['plume-write', 'plume-guess']) {
    for (let t = 0, dealt = { yes: 0, no: 0 }; (!dealt.yes || !dealt.no) && t < 30; t++) {
      [a, b, c, bad] = await table('plume', ['Ann', 'Bo', 'Cy', BAD]);
      for (const p of [a, b, c, bad]) p.s.emit('plume-prompt', { text: p === bad ? RUDE : `${p.name} prompt` });
      await a.until((s) => s.phase === 'plume-write', 'writing responses');
      const theirs = a.state.plume.dealerName === BAD;
      if (dealt[theirs ? 'yes' : 'no']) { [a, b, c, bad].forEach((p) => p.s.close()); continue; }
      dealt[theirs ? 'yes' : 'no'] += 1;
      if (stage === 'plume-guess') { for (const p of [a, b, c, bad]) p.s.emit('plume-answer', { text: p === bad ? RUDE : `${p.name} wrote` }); await a.until((s) => s.phase === stage, stage); }
      else { bad.s.emit('plume-answer', { text: RUDE }); await wait(30); }
      a.vote(BAD); c.vote(BAD);
      await a.until(() => bad.booted, 'voted out');
      await wait(40);
      clean([a, b, c], `nom de plume ${stage}`);
      if (theirs) assert.equal(a.state.phase, 'plume-write', 'a new round with someone else\'s prompt');
    }
  }

  // Half Right: their question is skipped, whether it's being asked or still to come; their answer goes.
  for (let t = 0, asked = { yes: 0, no: 0 }; (!asked.yes || !asked.no) && t < 40; t++) {
    [a, b, c, bad] = await table('sure', ['Ann', 'Bo', 'Cy', BAD]);
    for (const p of [a, b, c, bad]) p.s.emit('sure-question', { q: p === bad ? RUDE : `${p.name} asks`, a: p === bad ? RUDE : 'yes' });
    await a.until((s) => s.phase === 'sure-answer', 'answering');
    const theirs = a.state.sure.authorName === BAD;
    if (asked[theirs ? 'yes' : 'no']) { [a, b, c, bad].forEach((p) => p.s.close()); continue; }
    asked[theirs ? 'yes' : 'no'] += 1;
    if (!theirs) { for (const p of [a, b, c, bad]) p.s.emit('sure-answer', { text: p === bad ? RUDE : 'yes', chip: 1 }); await a.until((s) => s.phase === 'sure-judge', 'judging'); }
    a.vote(BAD); c.vote(BAD);
    await a.until(() => bad.booted, 'voted out');
    await wait(40);
    clean([a, b, c], 'half right');
    assert.equal(a.state.sure.of, theirs ? 4 : 3, 'their question is out of the queue');
    for (let k = 0; k < 60 && a.state.phase !== 'over'; k++) {
      for (const p of [a, b, c]) {
        if (p.state.phase === 'sure-answer' && p.state.sure.mustAnswer && !p.state.sure.myAnswer) p.s.emit('sure-answer', { text: 'yes', chip: p.state.sure.chips[p.name][0] });
        if (p.state.sure.canJudge) p.s.emit('sure-reveal');
        if (p.state.sure.canNext) p.s.emit('sure-next');
      }
      await wait(25);
      clean([a, b, c], 'half right, later');
    }
    assert.equal(a.state.phase, 'over', 'the game still finishes');
  }

  // Strangers can vote too, once the game is going.
  const V = [];
  for (let i = 0; i < 4; i++) { const p = await phone(`v${i}`); await p.call('find-game', { game: 'anthill' }); V.push(p); }
  await V[0].until((s) => s.phase === 'turn', 'strangers playing');
  const who = V[3].state.me.name;
  assert.equal(entry(V[0], who).canRemove, false);
  V[0].vote(who); V[1].vote(who);
  await V[0].until((s) => s.players.length === 3 && s.phase === 'turn', 'playing on without them');
  assert.equal(V[3].booted, 'vote');

  console.log('Removing players works: votes, the game master, no way back, and nothing of theirs left behind.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
