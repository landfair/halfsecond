// Playing with anyone: waiting rooms fill and start by themselves, strangers only see animal names,
// and nobody gets stuck with someone who left. Run: node test/open.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3994;
const URL = `http://localhost:${PORT}`;
const WAIT = 700, MOVE = 900, REVEAL = 250;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, ANTHROPIC_API_KEY: '', STORE_DIR: '', PORT, OPEN_WAIT_MS: WAIT, OPEN_MOVE_MS: MOVE, OPEN_REVEAL_MS: REVEAL, RECONNECT_GRACE_MS: 300, DIL_RESULT_MS: 30 },
  stdio: ['ignore', 'pipe', 'pipe'] });
srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
const finish = (code) => { srv.kill(); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function visitor(token = `visitor-${++n}`) {
  const s = io(URL, { forceNew: true, reconnection: false });
  const p = { s, token, state: null, timedOut: false, waiting: null, heard: '' };
  s.onAny((...args) => { p.heard += JSON.stringify(args); });
  s.on('state', (st) => { p.state = st; });
  s.on('waiting', (w) => { p.waiting = w; });
  s.on('timed-out', () => { p.timedOut = true; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, ...d }, r));
  p.find = (game) => p.call('find-game', { game }).then((r) => { assert.ok(r.ok, r.error); p.code = r.code; return p; });
  p.until = async (pred, why) => { for (let t = 0; t < 300; t++) { if (p.state && pred(p.state)) return p.state; await wait(20); } assert.fail(`never: ${why} (phase ${p.state?.phase})`); };
  return p;
}
const seat = async (game) => (await visitor()).find(game);

(async () => {
  await new Promise((r) => srv.stdout.once('data', r));

  // Prisoner's Dilemma: the second visitor starts it, and it plays to the end.
  const watcher = await visitor();
  let a = await seat('dilemma');
  await a.until((s) => s.phase === 'lobby' && s.open.seats === 2, 'waiting');
  await wait(60);
  assert.equal(watcher.waiting.dilemma, 1, 'everyone can see one person is waiting');
  assert.ok(!(await watcher.call('join', { code: a.code, name: 'Rude Name', avatar: 'data:image/png;base64,AAAA' })).ok, "a typed name can't get in by code");
  a.s.emit('start', {});
  let b = await seat('dilemma');
  assert.equal(a.code, b.code, 'the two are matched');
  for (const p of [a, b]) {
    await p.until((s) => s.phase === 'choosing', 'the game starts');
    assert.equal(p.state.host, null, 'nobody is game master');
    assert.equal(p.state.me.isGM, false);
    assert.equal(p.state.open.waitingOn.length, 2);
  }
  await wait(40);
  assert.equal(watcher.waiting.dilemma, 0);
  assert.match(a.state.me.name, /^[A-Z][a-z]+$/);
  assert.notEqual(a.state.me.name, b.state.me.name);
  for (let t = 0; t < 400 && a.state.phase !== 'over'; t++) { for (const p of [a, b]) if (p.state.phase === 'choosing' && !p.state.dil.myPick) p.s.emit('dil-pick', { choice: 'C' }); await wait(15); }
  assert.equal(a.state.phase, 'over');
  assert.equal(a.state.open.deserted, false);
  // "Find another game" puts you in a new room.
  const old = a.code;
  await a.find('dilemma');
  assert.notEqual(a.code, old);

  // Someone who closes the page while waiting is never matched.
  a.s.close();
  await wait(80);
  b = await seat('dilemma');
  await wait(150);
  assert.equal(b.state.phase, 'lobby', 'no game against someone who left');
  // Nor do they take up a seat: the next person joins whoever is waiting, not a room of their own.
  const leaver = await seat('anthill');
  leaver.s.close();
  await wait(80);
  const trio = [];
  for (let i = 0; i < 4; i++) trio.push(await seat('anthill'));
  assert.equal(new Set(trio.map((p) => p.code)).size, 1, 'four arrivals meet, whoever left before them');
  await trio[0].until((s) => s.phase === 'turn' && s.players.length === 4, 'starting without the one who left');
  // A refresh keeps the seat, in the waiting room and in the game.
  b.s.close();
  b = await visitor(b.token);
  const code = (await (async () => { const probe = await seat('dilemma'); return probe; })());
  await code.until((s) => ['lobby', 'choosing'].includes(s.phase), 'a seat');
  code.s.close();
  b.s.close();

  // Any Four: two players get a countdown; they start without a full room.
  const c = await seat('four'), d = await seat('four');
  await c.until((s) => s.phase === 'lobby' && s.open.msLeft > 0, 'the countdown');
  await c.until((s) => s.phase === 'turn', 'starting after the wait');
  assert.equal(c.state.players.length, 2);
  // The one to move refreshes, and is still in.
  const name = c.state.four.turnName;
  let mover = c.state.me.name === name ? c : d;
  const other = mover === c ? d : c;
  mover.s.close();
  const again = await visitor(mover.token);
  assert.ok((await again.call('join', { code: mover.code })).ok, 'a refresh rejoins');
  assert.equal((await again.until((s) => s.phase === 'turn', 'still playing')).me.name, name);
  // Then they never move: they lose the seat, and the other one is told.
  await other.until((s) => s.phase === 'over' && s.open.deserted, 'ending when only one is left');
  assert.ok(again.timedOut, 'the idle player is told');

  // Four people fill Any Four at once. One leaving doesn't end it.
  const four = [];
  for (let i = 0; i < 4; i++) four.push(await seat('four'));
  assert.equal(new Set(four.map((p) => p.code)).size, 1);
  await four[0].until((s) => s.phase === 'turn' && s.players.length === 4, 'starting when full');
  four[3].s.emit('leave');
  await four[0].until((s) => s.players.filter((p) => p.connected).length === 3 && s.phase === 'turn', 'playing on with three');

  // Anthill starts with two as well.
  const e = await seat('anthill');
  await seat('anthill');
  await e.until((s) => s.phase === 'turn' && s.ant, 'anthill starting');

  // Simpatico waits for four, picks its own dealer, and moves on by itself.
  const sim = [];
  for (let i = 0; i < 3; i++) sim.push(await seat('simpatico'));
  await wait(WAIT + 200);
  assert.equal(sim[0].state.phase, 'lobby', 'three is not enough');
  sim.push(await seat('simpatico'));
  await sim[0].until((s) => s.phase === 'answer', 'simpatico starting');
  const play = setInterval(() => { for (const p of sim) {
    const st = p.state;
    if (st?.phase === 'answer' && st.sim.mustAnswer && st.sim.myAnswer === null) p.s.emit('sim-answer', { answer: 3 });
    if (st?.phase === 'predict' && st.sim.isDealer) p.s.emit('sim-predict', { predictions: Object.fromEntries(st.sim.predictFor.map((x) => [x, 3])) });
  } }, 20);
  await sim[0].until((s) => s.sim?.last?.turn >= 2, 'the next turn starting by itself');
  clearInterval(play);
  // Each one is told their time ran out, except that the last one left is told the others have gone.
  const told = (p) => p.timedOut || (p.state.phase === 'over' && p.state.open.deserted);
  for (let t = 0; t < 400 && !sim.every(told); t++) await wait(20);
  assert.ok(sim.every(told), 'everyone who goes quiet is told');

  // Strangers can't send each other a word: whatever one of them sends, by any message the server takes, never
  // reaches the other. A game may only be opened to visitors (OPEN_SEATS) if this holds for it.
  const WORD = 'ZZWORDZZ';
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const events = [...source.matchAll(/^ {2}on\('([\w-]+)'/gm)].map((m) => m[1]).filter((ev) => !['disconnect', 'leave', 'create', 'find-game', 'host-screen', 'watch'].includes(ev));
  const open = [...source.match(/const OPEN_SEATS = \{([^}]*)\}/)[1].matchAll(/(\w+): (\d+)/g)].map((m) => [m[1], Number(m[2])]);
  assert.ok(events.length > 30 && open.length >= 4);
  for (const [game, seats] of open) {
    const P = [await seat(game)];
    P[0].s.emit('join', { code: P[0].code, token: P[0].token, name: WORD, device: WORD }); // while still waiting
    for (let i = 1; i < seats; i++) P.push(await seat(game));
    assert.equal(new Set(P.map((p) => p.code)).size, 1, `${game}: matched together (${P.map((p) => `${p.code} ${p.state?.players.map((x) => x.name + (x.connected ? '' : ' away'))}`)})`);
    const others = P.slice(1);
    await P[1].until((s) => s.phase !== 'lobby', `${game} starting`);
    {
      const all = Object.fromEntries(['name', 'text', 'q', 'a', 'prompt', 'answer', 'theme', 'title', 'code', 'choice', 'color', 'style', 'deck', 'activity', 'predictions', 'device'].map((k) => [k, WORD]));
      for (const ev of events) { P[0].s.emit(ev, { ...all, token: P[0].token, code: P[0].code, avatar: `data:image/png;base64,iVBORw0KGgo${WORD}` }); await wait(15); }
    }
    await wait(50);
    assert.ok(P[0].state.me && others.every((p) => p.heard.length > 100), `${game}: still in the game, and the others are listening`);
    assert.ok(!others.some((p) => p.heard.includes(WORD)), `${game}: no words between strangers`);
    P.forEach((p) => p.s.close());
  }

  // Games that need typing aren't offered.
  assert.equal((await watcher.call('find-game', { game: 'library' })).ok, false);
  assert.equal((await watcher.call('find-game', { game: 'constructor' })).ok, false);
  console.log('Playing with anyone works: matching, countdowns, move clocks, refreshes and people leaving.');
  finish(0);
})().catch((err) => { console.error(err); finish(1); });
