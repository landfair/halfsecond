// gerryxander with three players: the green party, the census, turns, the tiebreaker, and carrying on when someone goes. Run: node test/gerry-three.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const { three: Gerry, grow, total } = require('../gerry');
const GerryBot = require('../gerry-bot');

const PORT = 3982;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gerry-three-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const COLORS = ['red', 'blue', 'green'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv, complaints = '';
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();
const count = (cells, color) => cells.reduce((t, c) => t + c[color], 0);

// The most voters carries a district, majority or not; level at the top is a tie.
{
  const { cells, map } = Gerry.generate(), at = [...Array(9).keys()].map((d) => map.indexOf(d));
  const only = cells.map(() => ({ red: 0, blue: 0, green: 0 }));
  only[at[0]] = { red: 1, blue: 1, green: 2 }; only[at[1]] = { red: 2, blue: 2, green: 0 }; only[at[2]] = { red: 0, blue: 1, green: 0 };
  assert.deepEqual(Gerry.tally(map, only).slice(0, 4).map((d) => d.winner), ['green', 'tie', 'blue', 'tie']);
}
// The bot's last move wins it districts whichever color it is.
let gained = 0;
for (let k = 0; k < 30; k++) {
  const { cells, map: plain } = Gerry.generate(), color = COLORS[k % 3];
  for (let c = 0; c < 3; c++) grow(cells);
  const map = Gerry.repair(plain, cells, []);
  if (!map) continue;
  const plan = GerryBot.plan({ cells, map, order: [], freezable: [...Array(9).keys()], known: {}, step: 11 }, color, { maxMoves: 12 });
  assert.ok(Gerry.check(plan.map, map, cells, [plan.freeze]).ok);
  const won = (m) => Gerry.tally(m, cells).filter((d) => d.winner === color).length;
  gained += won(plan.map) - won(map);
}
assert.ok(gained > 30, `the last move wins it districts (${gained})`);

async function phone(name) {
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false }), p = { s, name, state: null };
  s.on('state', (x) => { p.state = x; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, d, r));
  p.enter = (ev, d) => p.call(ev, { token: `${name}-seat-1`, name, avatar: DOT, ...d });
  p.until = async (ok, what) => { for (let t = 0; t < 500; t++) { if (p.state && ok(p.state)) return p.state; await wait(10); } assert.fail(`never: ${what} (${name}, ${p.state?.phase}, move ${p.state?.gx?.step})`); };
  /** A legal move: freeze something if possible, and keep the rest legal. */
  p.go = async () => {
    const g = p.state.gx, freeze = g.step && g.freezable.length ? g.freezable[Math.floor(Math.random() * g.freezable.length)] : null;
    const left = 9 - Object.keys(g.frozen).length - (freeze != null ? 1 : 0);
    const fix = left > 1 ? await p.call('gx-fix', { freeze, map: g.map }) : { ok: true, map: g.map };
    assert.ok(fix.ok, fix.error);
    const r = await p.call('gx-move', { freeze, map: fix.map });
    assert.ok(r.ok, r.error);
    await p.until((s) => s.phase === 'over' || s.gx.step > g.step, 'the move is in');
  };
  return p;
}

/** The result is what the rules say: districts carried, and with a tie for the most, their own voters in them. */
function checkResult(st) {
  const g = st.gx, r = g.result, districts = Gerry.tally(g.map, g.cells);
  assert.deepEqual(r.districts, districts);
  const won = (c) => districts.filter((d) => d.winner === c), seats = COLORS.map((c) => won(c).length), own = COLORS.map((c) => won(c).reduce((t, d) => t + d[c], 0));
  assert.deepEqual(COLORS.map((c) => r.seats[c]), seats);
  assert.deepEqual(COLORS.map((c) => r.own[c]), own);
  const rank = COLORS.map((c, k) => seats[k] * 1000 + own[k]), top = COLORS.filter((_, k) => rank[k] === Math.max(...rank));
  assert.equal(r.winner, top.length === 1 ? top[0] : null);
  assert.equal(r.tiebreak, top.length === 1 && seats.filter((n) => n === Math.max(...seats)).length > 1);
  return r;
}

(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, BOT_MS: 5, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => { complaints += d; process.stderr.write(`[server] ${d}`); });
  await new Promise((r) => srv.stdout.once('data', r));

  // Three people: everyone moves once a round, and nobody else can move.
  const A = await phone('Ann'), B = await phone('Bo'), C = await phone('Cy'), D = await phone('Di'), P = { Ann: A, Bo: B, Cy: C };
  const { code } = await A.enter('create', { game: 'gerry' });
  for (const p of [B, C]) assert.ok((await p.enter('join', { code })).ok);
  assert.equal((await D.enter('join', { code })).ok, false, 'three at most');
  let broken = 0, shared = 0, games = 0;
  const again = async () => { A.s.emit('playAgain'); await A.until((s) => s.phase === 'lobby', 'again'); };
  const begin = async () => { A.s.emit('start', {}); for (const p of [A, B, C]) if (p.s.connected) await p.until((s) => s.phase === 'gx-turn', 'started'); };
  for (; games < 8; games++) {
    await begin();
    assert.deepEqual(Object.values(A.state.gx.colors).sort(), ['blue', 'green', 'red']);
    assert.equal(A.state.gx.maxMoves, 12);
    const order = [];
    while (A.state.phase === 'gx-turn') {
      const g = A.state.gx, mover = P[g.turn];
      order.push(g.turn);
      await mover.until((s) => s.gx.step === g.step, 'up to date');
      if (g.step < 2) for (const p of [A, B, C]) if (p !== mover) assert.equal((await p.call('gx-move', { freeze: null, map: g.map })).ok, false, 'only the mover moves');
      await mover.go();
      await A.until((s) => s.phase === 'over' || s.gx.step > g.step, 'moved');
      order.push(...A.state.gx.passed);
      if (A.state.gx.counting) await A.until((s) => s.phase === 'over', 'counted');
    }
    assert.equal(new Set(order.slice(0, 3)).size, 3);
    assert.equal(order.length, 12);
    order.forEach((n, k) => assert.equal(n, order[k % 3], 'the same order every round'));
    assert.equal(total(A.state.gx.cells), 42, 'six voters, and four censuses of nine');
    const r = checkResult(A.state);
    if (r.tiebreak) broken++;
    if (!r.winner) shared++;
    for (const p of A.state.players) assert.equal(p.score, r.seats[A.state.gx.colors[p.name]]);
    await again();
  }

  // Someone leaves on their turn: the other two play on, and they get their turns again if they come back.
  await begin();
  while (A.state.gx.turn !== 'Cy') { const g = A.state.gx; await P[g.turn].until((s) => s.gx.step === g.step, 'up to date'); await P[g.turn].go(); await A.until((s) => s.gx.step > g.step, 'moved'); }
  const step = A.state.gx.step;
  C.s.emit('leave');
  await A.until((s) => s.gx.turn !== 'Cy' && s.gx.step === step, 'the turn passes on');
  for (let k = 0; k < 3; k++) { const g = A.state.gx; assert.notEqual(g.turn, 'Cy'); await P[g.turn].until((s) => s.gx.step === g.step && s.gx.turn === g.turn, 'up to date'); await P[g.turn].go(); await A.until((s) => s.phase === 'over' || s.gx.step > g.step, 'moved'); }
  assert.ok((await C.enter('join', { code })).ok, 'they can come back');
  for (let k = 0; k < 3 && A.state.gx.turn !== 'Cy'; k++) { const g = A.state.gx; await P[g.turn].until((s) => s.gx.step === g.step, 'up to date'); await P[g.turn].go(); await A.until((s) => s.phase === 'over' || s.gx.step > g.step, 'moved'); }
  assert.equal(A.state.gx.turn, 'Cy', 'and have a turn again');
  // Someone's removed on their turn: the same; and with only one left, the votes are counted.
  A.s.emit('boot', { name: 'Cy' });
  await A.until((s) => s.gx.turn !== 'Cy' && !s.players.some((p) => p.name === 'Cy'), 'removed');
  assert.ok(!JSON.stringify(A.state.gx).includes('"Cy"'), 'their name is gone from the game');
  assert.equal(A.state.phase, 'gx-turn');
  A.s.emit('boot', { name: 'Bo' });
  await A.until((s) => s.phase === 'over', 'nobody left to play');
  checkResult(A.state);

  // One person and two bots.
  const E = await phone('Eve');
  await E.enter('create', { game: 'gerry' });
  E.s.emit('add-bot', { add: true }); E.s.emit('add-bot', { add: true });
  await E.until((s) => s.players.length === 3, 'two bots in');
  let theirs = 0;
  for (let k = 0; k < 4; k++) {
    E.s.emit('start', {});
    await E.until((s) => s.phase === 'gx-turn', 'started');
    while (E.state.phase === 'gx-turn') {
      await E.until((s) => s.phase === 'over' || s.gx.turn === 'Eve', 'the bots move');
      if (E.state.phase === 'over') break;
      await E.go();
    }
    checkResult(E.state);
    theirs += Object.entries(E.state.gx.result.seats).reduce((t, [c, n]) => t + (E.state.gx.colors.Eve === c ? 0 : n), 0);
    E.s.emit('playAgain'); await E.until((s) => s.phase === 'lobby', 'again');
  }
  assert.ok(theirs > 8, `the bots carry districts (${theirs} of 36)`); // about 19 as a rule, and under 11 once in thousands of runs
  assert.equal(complaints, '', 'the server had nothing to complain about');
  console.log(`gerryxander works with three: maps, the census, turns, leaving and removing, and bots. ${games} whole games by people (${broken} settled by the tiebreaker, ${shared} shared).`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
