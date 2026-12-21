// gerryxander: the map generator, the legality checks, and cut and freeze from first map to the vote. Run: node test/gerry.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Gerry = require('../gerry');

const PORT = 3985;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gerry-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

// ----- the rules engine -----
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
  for (let i = 0; i < 64; i++) {
    if (frozen.includes(gx.map[i])) continue;
    for (const j of Gerry.neighbors(i)) {
      const d = gx.map[j];
      if (d === gx.map[i] || frozen.includes(d)) continue;
      const m = [...gx.map]; m[i] = d;
      if (Gerry.check(m, gx.map, gx.cells, frozen).ok) return m;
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
  assert.equal((await C.call('join', { code })).ok, false, 'two players only');
  await A.until((s) => s.players.length === 2, 'both in');
  A.s.emit('start', {});
  await A.until((s) => s.phase === 'gx-turn', 'started');
  await B.until((s) => s.phase === 'gx-turn', 'started');
  let g = A.state.gx;
  assert.equal(g.step, 0);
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
  assert.ok((await cutter.move({ freeze: null, map: first })).ok);
  await A.until((s) => s.gx.step === 1, 'first map in');
  assert.deepEqual(A.state.gx.map, first);
  assert.equal(A.state.gx.turn, second.name);

  // Freeze and redraw, taking turns, until every district is frozen.
  let turn = second;
  while (A.state.phase === 'gx-turn') {
    g = turn.state.gx;
    const frozen = Object.keys(g.frozen).map(Number), open = [...Array(9).keys()].filter((d) => !frozen.includes(d));
    // Freezing a district that's already frozen, or none, is refused.
    if (frozen.length) assert.equal((await turn.move({ freeze: frozen[0], map: g.map })).ok, false);
    assert.equal((await turn.move({ freeze: null, map: g.map })).ok, false);
    const pick = open[0], after = [...frozen, pick];
    // Changing a frozen square is ignored: it keeps its district.
    const tamper = [...g.map];
    const fi = g.map.findIndex((d) => d === pick);
    tamper[fi] = open[1] ?? pick;
    const next = nudge({ ...g, map: g.map }, after) ?? g.map;
    const m = [...next]; m[fi] = tamper[fi];
    const res = await turn.move({ freeze: pick, map: m });
    assert.ok(res.ok, res.error);
    const step = g.step;
    await A.until((s) => s.phase === 'over' || s.gx.step === step + 1, 'move in');
    if (A.state.phase === 'gx-turn') {
      assert.equal(A.state.gx.map[fi], pick, 'frozen squares never change');
      assert.equal(A.state.gx.frozen[pick], turn.name);
    }
    turn = P[other(turn.name)];
  }

  // The vote: every district frozen, each carried by its majority, and the seats are the scores.
  g = A.state.gx;
  assert.equal(Object.keys(g.frozen).length, 9);
  assert.equal(g.step, 9, 'the first map and 8 freezes');
  const res = g.result;
  assert.equal(res.districts.length, 9);
  for (const d of res.districts) assert.equal(d.winner, d.red > d.blue ? 'red' : d.blue > d.red ? 'blue' : 'tie');
  assert.equal(res.seats.red + res.seats.blue + res.districts.filter((d) => d.winner === 'tie').length, 9);
  for (const p of A.state.players) assert.equal(p.score, res.seats[g.colors[p.name]]);
  assert.deepEqual(res.districts.map((d) => d.red + d.blue).every((n) => n >= 9 && n <= 11), true);
  // No moves after the vote.
  assert.equal((await A.move({ freeze: 0, map: g.map })).ok, false);

  console.log('gerryxander works: maps, legality, cut and freeze, frozen districts, and the vote.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
