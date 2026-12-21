// The gerryxander bot: its plans are always legal and better than chance, and it plays whole games against a person. Run: node test/gerry-bot.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Gerry = require('../gerry');
const GerryBot = require('../gerry-bot');

const PORT = 3983;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gerry-bot-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv, complaints = '';
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

// Its plans: legal, freezing only what may be frozen, and on the last move better for it than the map it was given.
const lead = (G, map, cells, color) => G.tally(map, cells).reduce((t, d) => t + (d.winner === 'tie' ? 0 : d.winner === color ? 1 : -1), 0);
for (const [G, maxMoves, least] of [[Gerry.big, 16, 20], [Gerry.small, 8, 15]]) {
  let gained = 0;
  for (let k = 0; k < 40; k++) {
    const { cells, map } = G.generate(), atLarge = G === Gerry.big && k % 2 === 1, color = k % 4 < 2 ? 'red' : 'blue';
    if (G === Gerry.small) for (let c = 0; c < k % 4 && G.repair(map, cells, []); c++) G.grow(cells); // from nearly empty to nearly full
    const start = G.repair(map, cells, [], { atLarge });
    if (!start) continue;
    const gx = { cells, map: start, atLarge, order: [], freezable: [...Array(G.SEATS).keys()], known: {}, step: k % 3 === 0 ? 0 : maxMoves - 1 };
    const plan = GerryBot.plan(gx, color, { maxMoves });
    assert.equal(plan.freeze === null, gx.step === 0, 'the first map freezes nothing');
    const frozen = plan.freeze === null ? [] : [plan.freeze], c = G.check(plan.map, start, cells, frozen, atLarge);
    assert.ok(c.ok, JSON.stringify(c.errors));
    assert.deepEqual(c.map, plan.map, 'it leaves the frozen squares alone');
    if (gx.step) { const g = lead(G, plan.map, cells, color) - lead(G, start, cells, color); assert.ok(g >= 0); gained += g; }
  }
  assert.ok(gained > least, `the last move wins it seats (${gained})`);
}

(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, BOT_MS: 5, ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => { complaints += d; process.stderr.write(`[server] ${d}`); });
  await new Promise((r) => srv.stdout.once('data', r));
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  let st = null;
  s.on('state', (x) => { st = x; });
  await new Promise((r) => s.on('connect', r));
  const call = (ev, d) => new Promise((r) => s.emit(ev, d, r));
  const until = async (ok, what) => { for (let t = 0; t < 400; t++) { if (st && ok(st)) return; await wait(10); } assert.fail(`never: ${what} (${st?.phase}, move ${st?.gx?.step})`); };

  const { code } = await call('create', { token: 'ann-seat-1', name: 'Ann', avatar: DOT, game: 'gerry' });
  s.emit('add-bot', { add: true });
  await until((x) => x.players.length === 2, 'the bot is in');
  s.emit('add-bot', { add: true });
  await until((x) => x.players.length === 3, 'a second bot fits');
  s.emit('add-bot', { add: true });
  await wait(100);
  assert.equal(st.players.length, 3, 'but no third');
  const t = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  await new Promise((r) => t.on('connect', r));
  assert.equal((await new Promise((r) => t.emit('join', { code, token: 'cy-seat-1', name: 'Cy', avatar: DOT }, r))).ok, false, 'three players at most');
  t.close();
  s.emit('add-bot', { add: false });
  await until((x) => x.players.length === 2, 'one bot out');
  s.emit('add-bot', { add: false });
  await until((x) => x.players.length === 1, 'the bot is out');
  s.emit('add-bot', { add: true });
  await until((x) => x.players.length === 2, 'the bot is back');

  let botMoves = 0;
  const ids = new Set();
  for (let game = 0; game < 6; game++) {
    s.emit('start', { atLarge: game % 2 === 1 });
    await until((x) => x.phase === 'gx-turn', 'started');
    assert.ok(st.gx.id && !ids.has(st.gx.id), 'a rematch is its own game, so its census dice play');
    ids.add(st.gx.id);
    for (;;) {
      await until((x) => x.phase === 'over' || x.gx.turn === 'Ann', 'the bot moves');
      if (st.phase === 'over') break;
      const g = st.gx, step = g.step;
      if (g.last && g.last.by !== 'Ann') botMoves++;
      const freeze = step && g.freezable.length ? g.freezable[Math.floor(Math.random() * g.freezable.length)] : null;
      const left = g.seats - Object.keys(g.frozen).length - (freeze != null ? 1 : 0);
      const fix = left > 1 ? await call('gx-fix', { freeze, map: g.map }) : { ok: true, map: g.map };
      assert.ok(fix.ok, fix.error);
      const r = await call('gx-move', { freeze, map: fix.map });
      assert.ok(r.ok, r.error);
      await until((x) => x.phase === 'over' || x.gx.step > step, 'my move in');
    }
    assert.ok(st.gx.result.seats);
    if (game < 5) { s.emit('playAgain'); await until((x) => x.phase !== 'over', 'again'); if (st.phase !== 'lobby') assert.fail(st.phase); await until((x) => x.players.length === 2, 'the bot stays'); }
  }
  assert.ok(botMoves >= 12, `the bot moved ${botMoves} times`);
  assert.equal(complaints, '', 'the bot never got stuck');
  console.log(`The gerryxander bot works: legal plans, better than chance, one or two per game, and 6 whole games (${botMoves} of its moves).`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
