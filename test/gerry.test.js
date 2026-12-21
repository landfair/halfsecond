// gerryxander: the map generator, the legality checks, and cut and freeze from first map to the vote. Run: node test/gerry.test.js
// (The rules engine on both boards, then a two-player game on the small one. gerry-three.test.js plays the big one.)
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Boards = require('../gerry');
const Gerry = Boards.big, Small = Boards.small;

const PORT = 3985;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gerry-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

// ----- the rules engine: the small board -----
for (let k = 0; k < 200; k++) {
  const g = Small.generate(), count = (color) => g.cells.reduce((s, c) => s + c[color], 0);
  assert.equal(g.cells.length, 36);
  assert.deepEqual([count('red'), count('blue')], [3, 3], 'three voters of each color to start');
  assert.ok(Small.check(g.map, g.map, g.cells, []).ok, 'the plain map is legal');
  const placed = g.cells.map(() => ({ red: 0, blue: 0 }));
  for (const e of g.events) placed[e.i][e.color]++;
  assert.deepEqual(placed, g.cells, 'the dice placed them');
  for (let c = 1; c <= 4; c++) {
    const { events } = Small.grow(g.cells);
    assert.deepEqual(events.map((e) => e.color), ['red', 'blue', 'red', 'blue', 'red', 'blue']);
    assert.ok(events.every((e) => e.rolls.every((r) => r.every((n) => n >= 1 && n <= 6))), 'six-sided dice');
    assert.deepEqual([count('red'), count('blue')], [3 + 3 * c, 3 + 3 * c]);
    assert.ok(g.cells.every((q) => q.red + q.blue <= 2), 'at most 2 voters a square');
  }
}
assert.deepEqual([6, 12, 18, 24, 30].map((n) => Small.band([{ red: n }])), [[0, 2], [1, 3], [3, 5], [4, 6], [5, 7]], 'within a voter of the average');

// ----- the rules engine: the big board -----
for (let k = 0; k < 200; k++) {
  const g = Gerry.generate();
  const red = g.cells.reduce((s, c) => s + c.red, 0), blue = g.cells.reduce((s, c) => s + c.blue, 0);
  assert.deepEqual([red, blue], [45, 45], 'exactly 4,500 voters of each color');
  assert.ok(g.cells.every((c) => c.red + c.blue <= 4), 'at most 4 dots a square');
  assert.ok(Gerry.check(g.map, g.map, g.cells, []).ok, 'the plain map is legal');
}
{
  const g = Gerry.generate();
  assert.equal(Gerry.check(g.map.slice(1), g.map, g.cells, []).ok, false, 'a whole map');
  const bad = [...g.map]; bad[0] = 42;
  assert.equal(Gerry.check(bad, g.map, g.cells, []).ok, false, 'only district numbers 1-9');
  // Everything in district 0 except one district left empty: too many people, and an empty district.
  const lump = g.map.map((d) => (d === 1 ? 0 : d));
  const c = Gerry.check(lump, g.map, g.cells, []);
  assert.equal(c.ok, false);
  assert.ok(c.errors.some((e) => e.d === 1 && e.text === 'is empty'));
  assert.ok(c.errors.some((e) => e.d === 0 && /at most/.test(e.text)));
  // Frozen squares keep their district whatever the new map says.
  const frozenD = g.map[0], moved = g.map.map((d, i) => (d === frozenD ? (frozenD + 1) % 9 : d));
  assert.deepEqual(Gerry.check(moved, g.map, g.cells, [frozenD]).map.filter((d) => d === frozenD).length, g.map.filter((d) => d === frozenD).length);
  // A district in two pieces.
  const far = g.map.findIndex((d, i) => d !== 0 && !Gerry.neighbors(i).some((j) => g.map[j] === 0));
  const split = [...g.map]; split[far] = 0;
  assert.ok(Gerry.check(split, g.map, g.cells, []).errors.some((e) => e.d === 0 && e.text === 'is in more than one piece'));
  // Squares can be left out, but a district still has to be big enough; and a left-out square isn't in any tally.
  {
    let i = -1;
    for (let k = 0; k < 64 && i < 0; k++) { const m = [...g.map]; m[k] = Gerry.OUT; if (Gerry.check(m, g.map, g.cells, []).ok) i = k; }
    const m = [...g.map]; if (i >= 0) m[i] = Gerry.OUT;
    assert.equal(Gerry.tally(m, g.cells).reduce((s, t) => s + t.red + t.blue, 0), 90 - (i >= 0 ? g.cells[i].red + g.cells[i].blue : 0));
    const none = g.map.map((d) => (d === 3 ? Gerry.OUT : d));
    assert.ok(Gerry.check(none, g.map, g.cells, []).errors.some((e) => e.d === 3 && e.text === 'is empty'), 'a whole district can’t be left out');
  }
  // At large: one district may be in pieces, two may not, and a frozen one uses it up.
  {
    const swap = (m, a, b) => { const n = [...m]; [n[a], n[b]] = [n[b], n[a]]; return n; };
    const base = Gerry.generate();
    let single = null, double = null;
    for (let t = 0; t < 20000 && !(single && double); t++) {
      const m = swap(base.map, Math.floor(Math.random() * 64), Math.floor(Math.random() * 64));
      if (t % 2) m[Math.floor(Math.random() * 64)] = Math.floor(Math.random() * 9);
      const e = Gerry.check(m, base.map, base.cells, []).errors.filter((x) => /piece/.test(x.text)).map((x) => x.d);
      if (e.length === 1) single ??= { m, d: e[0] };
      if (e.length === 2) double ??= { m, d: e };
    }
    assert.ok(single && double, 'found maps with one and two scattered districts');
    const pieces = (m, large, frozen = []) => Gerry.check(m, m, base.cells, frozen, large).errors.filter((x) => /piece/.test(x.text)).length;
    assert.equal(pieces(single.m, false), 1);
    assert.equal(pieces(single.m, true), 0, 'one scattered district is fine at large');
    assert.equal(pieces(double.m, true), 2, 'two are not');
    assert.equal(pieces(double.m, true, [double.d[0]]), 1, 'a frozen scattered district uses it up');
  }
  const tally = Gerry.tally(g.map, g.cells);
  assert.equal(tally.reduce((s, t) => s + t.red + t.blue, 0), 90);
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
    for (const j of Small.neighbors(i)) {
      const d = gx.map[j];
      if (d === gx.map[i] || frozen.includes(d)) continue;
      const m = [...gx.map]; m[i] = d;
      if (Small.check(m, gx.map, gx.cells, frozen).ok) return m;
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
  A.s.emit('start', { atLarge: true });
  await A.until((s) => s.phase === 'gx-turn', 'started');
  await B.until((s) => s.phase === 'gx-turn', 'started');
  assert.equal((await C.call('join', { code })).ok, false, 'no joining halfway through');
  let g = A.state.gx;
  assert.equal(g.step, 0);
  assert.equal(g.atLarge, false, 'at large is only for the big board');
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
  for (let k = 0; k < 36; k++) { // and leaves a square out, if the districts are big enough without it
    const m = [...first]; m[k] = Boards.OUT;
    if (Small.check(m, g.map, g.cells, []).ok) { first[k] = Boards.OUT; break; }
  }
  assert.equal((await cutter.move({ freeze: null, map: g.map.map((d) => (d === 4 ? Boards.OUT : d)) })).ok, false, 'a whole district can’t be left out');
  assert.ok((await cutter.move({ freeze: null, map: first })).ok);
  await A.until((s) => s.gx.step === 1, 'first map in');
  assert.deepEqual(A.state.gx.map, first);
  assert.equal(A.state.gx.turn, second.name);

  // Freeze and redraw, taking turns, until every district is frozen or the moves run out. Every 2 moves a census
  // adds 3 voters of each color, which can unfreeze districts that fall out of bounds.
  let turn = second, censuses = 0;
  while (A.state.phase === 'gx-turn' && !A.state.gx.counting) {
    await turn.until((s) => s.gx.step === A.state.gx.step, 'both phones up to date');
    g = turn.state.gx;
    const frozen = Object.keys(g.frozen).map(Number), open = [...Array(5).keys()].filter((d) => !frozen.includes(d));
    const [lo, hi] = Small.band(g.cells);
    assert.deepEqual(g.band, [lo, hi]);
    for (const d of g.freezable) { const n = Small.population(g.map, g.cells, d); assert.ok(n >= lo && n <= hi, 'only a district within bounds can be frozen'); }
    // Freezing a district that's already frozen, one out of bounds, or none when one can be, is refused.
    if (frozen.length) assert.equal((await turn.move({ freeze: frozen[0], map: g.map })).ok, false);
    const outside = open.find((d) => !g.freezable.includes(d));
    if (outside != null) assert.match((await turn.move({ freeze: outside, map: g.map })).error, /can’t be frozen/);
    if (g.freezable.length) assert.equal((await turn.move({ freeze: null, map: g.map })).ok, false);
    const pick = g.freezable[0] ?? null, after = pick == null ? frozen : [...frozen, pick];
    let legal = g.map;
    if (after.length < 5) { // "make it legal" always has a legal map to give, and it keeps every frozen district
      for (const draft of [g.map.map(() => open[0]), g.map]) {
        const fix = await new Promise((r) => turn.s.emit('gx-fix', { freeze: pick, map: draft }, r));
        assert.ok(fix.ok, fix.error);
        assert.ok(Small.check(fix.map, g.map, g.cells, after).ok);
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
    await A.until((s) => s.phase === 'over' || s.gx.step === step + 1, 'move in');
    const now = A.state.gx;
    if (fi >= 0) assert.equal(now.map[fi], pick, 'frozen squares never change');
    if (A.state.phase === 'gx-turn') {
      if ((step + 1) % 2 === 0) {
        censuses++;
        assert.equal(now.census.step, step + 1);
        assert.equal(Boards.total(now.cells), Boards.total(g.cells) + 6, 'a census adds six voters');
        assert.equal(now.cells.reduce((t, c) => t + c.red, 0), g.cells.reduce((t, c) => t + c.red, 0) + 3);
        assert.ok(now.cells.every((c) => c.red + c.blue <= 2));
        if (now.counting) break;
        const [l2, h2] = Small.band(now.cells);
        for (const d of Object.keys(now.frozen).map(Number)) { const n = Small.population(now.map, now.cells, d); assert.ok(n >= l2 && n <= h2, 'frozen districts out of bounds unfreeze'); }
        for (const d of now.census.unfrozen) assert.ok(!(d in now.frozen));
        assert.ok(Small.repair(now.map, now.cells, Object.keys(now.frozen).map(Number), { tries: 200 }), 'a legal map still exists');
      } else {
        assert.deepEqual(now.cells, g.cells, 'no census between');
        if (pick != null) assert.equal(now.frozen[pick], turn.name);
      }
    }
    turn = P[other(turn.name)];
  }
  assert.ok(censuses >= 2, 'at least two censuses');

  // A last census after a full round is shown to everyone first: nobody can move, and the votes are counted once it's been seen.
  if (A.state.gx.counting) {
    g = A.state.gx;
    assert.equal(g.census.step, g.step);
    assert.equal(g.turn, null);
    for (const p of [A, B]) assert.equal((await p.move({ freeze: 0, map: g.map })).ok, false);
    A.s.emit('gx-seen', { step: g.step });
    await wait(1700);
    assert.equal(A.state.phase, 'gx-turn', 'it waits for both players');
    B.s.emit('gx-seen', { step: g.step });
    await A.until((s) => s.phase === 'over', 'counted');
  } else assert.equal(A.state.gx.step % 2, 1, 'only a round cut short has no census');

  // The vote: every district frozen (or the moves ran out), each carried by its majority, and the seats are the scores.
  g = A.state.gx;
  assert.equal(Object.keys(g.frozen).length, 5);
  assert.ok(g.step <= 8, 'the vote comes by move 8');
  const res = g.result;
  assert.equal(res.districts.length, 5);
  for (const d of res.districts) assert.equal(d.winner, d.red > d.blue ? 'red' : d.blue > d.red ? 'blue' : 'tie');
  assert.equal(res.seats.red + res.seats.blue + res.districts.filter((d) => d.winner === 'tie').length, 5);
  for (const p of A.state.players) assert.equal(p.score, res.seats[g.colors[p.name]]);
  const left = g.map.reduce((t, d, i) => t + (d === Boards.OUT ? g.cells[i].red + g.cells[i].blue : 0), 0);
  assert.equal(res.districts.reduce((t, d) => t + d.red + d.blue, 0), Boards.total(g.cells) - left, 'left-out voters don’t vote');
  // No moves after the vote.
  assert.equal((await A.move({ freeze: 0, map: g.map })).ok, false);

  console.log(`gerryxander works: maps, legality, left-out squares, cut and freeze, the census, unfreezing, and the vote.`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
