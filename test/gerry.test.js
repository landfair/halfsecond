// gerryxander: the map generator, the legality checks, and cut and freeze from first map to the vote. Run: node test/gerry.test.js
// (The rules engine for two and three players, then a two-player game. gerry-three.test.js plays with three.)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Gerry = require('../gerry');
const Two = Gerry.two;

const PORT = 3985;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gerry-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

// ----- the rules engine: the map and the census -----
for (const [B, colors, seats, bands] of [[Two, ['red', 'blue'], 5, [[0, 2], [1, 3], [3, 5], [4, 6], [5, 7]]], [Gerry.three, ['red', 'blue', 'green'], 9, [[0, 2], [1, 3], [2, 4], [3, 5], [4, 6]]]]) {
  for (let k = 0; k < 150; k++) {
    const g = B.generate(), each = 6 / colors.length, count = () => colors.map((c) => g.cells.reduce((s, q) => s + q[c], 0));
    assert.equal(g.cells.length, 36);
    assert.equal(Gerry.boardOf(g.cells), B);
    assert.deepEqual(count(), colors.map(() => each), 'six voters to start, shared equally');
    assert.equal(new Set(g.map).size, seats);
    assert.ok(B.check(g.map, g.map, g.cells, []).ok, 'the plain map is legal');
    const placed = g.cells.map(() => Object.fromEntries(colors.map((c) => [c, 0])));
    for (const e of g.events) placed[e.i][e.color]++;
    assert.deepEqual(placed, g.cells, 'the dice placed them');
    for (let c = 0; c <= 4; c++) {
      assert.deepEqual(B.band(g.cells), bands[c], 'within a voter of the average');
      if (c === 4) break;
      const { events } = Gerry.grow(g.cells);
      assert.deepEqual(events.map((e) => e.color), [...colors, ...colors, ...colors]);
      for (const e of events) {
        assert.ok(e.rolls.every((r) => r.every((n) => n >= 1 && n <= 6)), 'six-sided dice');
        const [col, row] = e.rolls.at(-1);
        assert.equal(e.i, (row - 1) * 6 + col - 1);
        placed[e.i][e.color]++;
      }
      assert.deepEqual(placed, g.cells, 'the rolls replay to the same map');
      assert.deepEqual(count(), colors.map(() => each + 3 * (c + 1)));
      assert.ok(g.cells.every((q) => Gerry.dots(q) <= 2), 'at most 2 voters a square');
    }
  }
}
// ----- the rules engine: legal districts -----
{
  const rows = (s) => s.replace(/\s/g, '').split('').map(Number), empty = Array.from({ length: 36 }, () => ({ red: 0, blue: 0 }));
  const errors = (m, frozen = [], old = m, cells = empty) => Two.check(m, old, cells, frozen).errors.map((e) => (typeof e === 'string' ? e : `${e.d + 1} ${e.text}`));
  const plain = rows('000111 000111 222333 222333 444444 444444');
  assert.deepEqual(errors(plain), []);
  assert.deepEqual(errors(rows('000111 001111 220333 222333 444444 444444')), [], 'corner to corner is in one piece');
  assert.deepEqual(errors(rows('000111 002111 220333 222333 444444 444444')), ['Districts 1 and 3 cross at a corner.'], 'but two districts can’t cross there');
  assert.deepEqual(errors(rows('000111 000111 222333 222333 444444 444440')), ['1 is in more than one piece']);
  assert.deepEqual(errors(rows('000000 000000 222333 222333 444444 444444')), ['2 is empty']);
  assert.deepEqual(errors(plain.slice(1)), ['That isn’t a whole map.']);
  for (const bad of [42, Gerry.OUT, null, '1', 1.5]) assert.deepEqual(errors(plain.map((d, i) => (i ? d : bad))), ['Every square has to be in a district that isn’t frozen.'], 'nothing can be left out');
  const busy = empty.map((c, i) => (i < 2 ? { red: 2, blue: 0 } : i === 35 ? { red: 0, blue: 1 } : c)); // 5 voters: districts of 0 to 2
  assert.deepEqual(errors(plain, [], plain, busy), ['1 has 4 voters (2 at most)']);
  // Frozen squares keep their district whatever the new map says, and nothing can be added to a frozen district.
  assert.deepEqual(Two.check(plain.map((d) => (d === 0 ? 1 : d)), plain, empty, [0]).map, plain);
  assert.equal(Two.check(plain.map((d, i) => (i === 3 ? 0 : d)), plain, empty, [0]).ok, false);
  // "Make it legal" can start from a blank map, and keeps what's frozen.
  for (const B of [Two, Gerry.three]) for (let k = 0; k < 15; k++) {
    const g = B.generate(), frozen = k % 3 ? [g.map[0]] : [], m = B.repair(g.map.map((d) => (frozen.includes(d) ? d : Gerry.OUT)), g.cells, frozen);
    assert.ok(m && B.check(m, g.map, g.cells, frozen).ok);
    assert.deepEqual(m.map((d) => frozen.includes(d)), g.map.map((d) => frozen.includes(d)));
  }
}

async function phone(name) {
  const token = `${name}-seat-${Math.floor(Math.random() * 1e9)}`;
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  const p = { name, s, token, state: null };
  s.on('state', (st) => { p.state = st; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, name, avatar: DOT, ...d }, r));
  p.move = (d) => new Promise((r) => s.emit('gx-move', d, r));
  p.until = async (ok, what) => { for (let t = 0; t < 300; t++) { if (p.state && ok(p.state)) return p.state; await wait(15); } assert.fail(`never: ${what} (${name}, ${p.state?.phase})`); };
  return p;
}

/** A legal map that differs from `map` by one square changing districts, if there is one. */
function nudge(gx, frozen) {
  for (let i = 0; i < 36; i++) {
    if (frozen.includes(gx.map[i])) continue;
    for (const j of Gerry.neighbors(i)) {
      const d = gx.map[j];
      if (d === gx.map[i] || frozen.includes(d)) continue;
      const m = [...gx.map]; m[i] = d;
      if (Two.check(m, gx.map, gx.cells, frozen).ok) return m;
    }
  }
  return null;
}

(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await new Promise((r) => srv.stdout.once('data', r));

  const A = await phone('Ann'), B = await phone('Bo'), C = await phone('Cy');
  const { code } = await A.call('create', { game: 'gerry' });
  assert.ok((await B.call('join', { code })).ok);
  await A.until((s) => s.players.length === 2, 'both in');
  A.s.emit('start', {});
  await A.until((s) => s.phase === 'gx-turn', 'started');
  await B.until((s) => s.phase === 'gx-turn', 'started');
  assert.equal((await C.call('join', { code })).ok, false, 'no joining halfway through');
  let g = A.state.gx;
  assert.equal(g.step, 0);
  assert.deepEqual([g.size, g.seats, g.maxMoves, g.census.step, g.census.events.length], [6, 5, 8, 0, 6]);
  assert.equal(g.turn, g.cutter);
  assert.deepEqual(Object.values(g.colors).sort(), ['blue', 'red']);
  assert.deepEqual(g.frozen, {});
  const P = { Ann: A, Bo: B }, other = (n) => (n === 'Ann' ? 'Bo' : 'Ann');

  // Only the player whose turn it is can move; the first map freezes nothing; an illegal map is refused.
  let cutter = P[g.cutter], second = P[other(g.cutter)];
  assert.equal((await second.move({ freeze: null, map: g.map })).ok, false);
  assert.equal((await cutter.move({ freeze: 0, map: g.map })).ok, false);
  const lump = g.map.map((d) => (d === 1 ? 0 : d));
  const r = await cutter.move({ freeze: null, map: lump });
  assert.equal(r.ok, false);
  assert.match(r.error, /District 2 is empty/);
  // The cutter redraws one square.
  const first = nudge(g, []) ?? g.map;
  assert.equal((await cutter.move({ freeze: null, map: first.map((d, i) => (i ? d : Gerry.OUT)) })).ok, false, 'no square can be left out');
  assert.ok((await cutter.move({ freeze: null, map: first })).ok);
  await A.until((s) => s.gx.step === 1, 'first map in');
  assert.deepEqual(A.state.gx.map, first);
  assert.equal(A.state.gx.turn, second.name);

  // Freeze and redraw, taking turns, for four rounds. Every 2 moves a census adds 3 voters of each color, which
  // can unfreeze districts that fall out of bounds. While every district is frozen, turns are passed.
  let turn = second, censuses = 0, passes = 0;
  while (A.state.phase === 'gx-turn' && !A.state.gx.counting) {
    await turn.until((s) => s.gx.step === A.state.gx.step, 'both phones up to date');
    g = turn.state.gx;
    const frozen = Object.keys(g.frozen).map(Number), open = [...Array(5).keys()].filter((d) => !frozen.includes(d));
    const [lo, hi] = Two.band(g.cells);
    assert.deepEqual(g.band, [lo, hi]);
    for (const d of g.freezable) { const n = Gerry.population(g.map, g.cells, d); assert.ok(n >= lo && n <= hi, 'only a district within bounds can be frozen'); }
    // Freezing a district that's already frozen, one out of bounds, or none when one can be, is refused.
    if (frozen.length) assert.equal((await turn.move({ freeze: frozen[0], map: g.map })).ok, false);
    const outside = open.find((d) => !g.freezable.includes(d));
    if (outside != null) assert.match((await turn.move({ freeze: outside, map: g.map })).error, /can’t be frozen/);
    if (g.freezable.length) assert.equal((await turn.move({ freeze: null, map: g.map })).ok, false);
    const pick = g.freezable[0] ?? null, after = pick == null ? frozen : [...frozen, pick];
    let legal = g.map;
    if (after.length < 5) { // "make it legal" always has a legal map to give, and it keeps every frozen district
      for (const draft of [g.map.map(() => open[0]), g.map.map(() => Gerry.OUT), g.map]) {
        const fix = await new Promise((r) => turn.s.emit('gx-fix', { freeze: pick, map: draft }, r));
        assert.ok(fix.ok, fix.error);
        assert.ok(Two.check(fix.map, g.map, g.cells, after).ok);
        assert.deepEqual(fix.map.filter((_, i) => after.includes(g.map[i])), g.map.filter((d) => after.includes(d)));
        legal = fix.map;
      }
    }
    // Changing a frozen square is ignored: it keeps its district.
    const fi = pick == null ? -1 : g.map.findIndex((d) => d === pick), m = [...legal];
    if (fi >= 0) m[fi] = open.find((d) => d !== pick) ?? pick;
    const res = await turn.move({ freeze: pick, map: m });
    assert.ok(res.ok, res.error);
    const step = g.step;
    await A.until((s) => s.gx.step > step, 'move in');
    const now = A.state.gx, rounds = Math.floor(now.step / 2) - Math.floor(step / 2);
    if (fi >= 0) assert.equal(now.map[fi], pick, 'frozen squares never change');
    assert.equal(now.passed.length, now.step - step - 1, 'every step but the first is a passed turn');
    now.passed.forEach((n, k) => assert.equal(n, k % 2 ? turn.name : other(turn.name)));
    passes += now.passed.length;
    if (rounds) {
      censuses += rounds;
      assert.equal(now.census.step, now.step - (now.step % 2));
      assert.equal(now.census.events.length, 6 * rounds);
      assert.equal(Gerry.total(now.cells), Gerry.total(g.cells) + 6 * rounds, 'a census adds six voters');
      assert.equal(now.cells.reduce((t, c) => t + c.red, 0), g.cells.reduce((t, c) => t + c.red, 0) + 3 * rounds);
      assert.ok(now.cells.every((c) => c.red + c.blue <= 2));
      if (now.counting) break;
      const [l2, h2] = Two.band(now.cells);
      for (const d of Object.keys(now.frozen).map(Number)) { const n = Gerry.population(now.map, now.cells, d); assert.ok(n >= l2 && n <= h2, 'frozen districts out of bounds unfreeze'); }
      for (const d of now.census.unfrozen) assert.ok(!(d in now.frozen));
      assert.ok(Two.repair(now.map, now.cells, Object.keys(now.frozen).map(Number), { tries: 200 }), 'a legal map still exists');
    } else {
      assert.deepEqual(now.cells, g.cells, 'no census between');
      if (pick != null) assert.equal(now.frozen[pick], turn.name);
    }
    assert.ok(Object.keys(now.frozen).length < 5, 'the mover always has something to draw');
    turn = P[now.turn];
  }
  assert.equal(censuses, 4, 'always four rounds, each with a census');

  // The last census is shown to everyone first: nobody can move, and the votes are counted once it's been seen.
  g = A.state.gx;
  assert.deepEqual([g.counting, g.step, g.census.step, g.turn], [true, 8, 8, null]);
  for (const p of [A, B]) assert.equal((await p.move({ freeze: 0, map: g.map })).ok, false);
  A.s.emit('gx-seen', { step: g.step });
  await wait(1700);
  assert.equal(A.state.phase, 'gx-turn', 'it waits for both players');
  B.s.emit('gx-seen', { step: g.step });
  await A.until((s) => s.phase === 'over', 'counted');

  // The vote: each district is carried by its majority, and the seats are the scores.
  g = A.state.gx;
  assert.equal(Object.keys(g.frozen).length, 5);
  const res = g.result;
  assert.equal(res.districts.length, 5);
  for (const d of res.districts) assert.equal(d.winner, d.red > d.blue ? 'red' : d.blue > d.red ? 'blue' : 'tie');
  assert.equal(res.seats.red + res.seats.blue + res.districts.filter((d) => d.winner === 'tie').length, 5);
  for (const p of A.state.players) assert.equal(p.score, res.seats[g.colors[p.name]]);
  assert.equal(res.districts.reduce((t, d) => t + d.red + d.blue, 0), 30, 'everyone votes');
  // No moves after the vote.
  assert.equal((await A.move({ freeze: 0, map: g.map })).ok, false);

  console.log(`gerryxander works: maps, legality, corners, cut and freeze, the census, unfreezing, passing (${passes} this time), and the vote.`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
