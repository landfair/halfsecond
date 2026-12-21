// diner's dilemma, and the bots in the three dilemma games. Run: node test/diner.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3992;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diner-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const start = async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: '', RECONNECT_GRACE_MS: 200, DIN_RESULT_MS: 40, COM_RESULT_MS: 40, DIL_RESULT_MS: 40, BOT_MS: 20 },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await new Promise((r) => srv.stdout.once('data', r));
};
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

async function phone(name) {
  const token = `${name}-seat-${Math.floor(Math.random() * 1e9)}`;
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  const p = { name, s, token, state: null };
  s.on('state', (st) => { p.state = st; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, name, avatar: DOT, ...d }, r));
  p.until = async (ok, what) => { for (let t = 0; t < 400; t++) { if (p.state && ok(p.state)) return p.state; await wait(15); } assert.fail(`never: ${what} (${name}, ${p.state?.phase})`); };
  return p;
}
async function lobby(game, names) {
  const P = [];
  let code;
  for (const name of names) {
    const p = await phone(name);
    const r = await p.call(code ? 'join' : 'create', { game, code });
    assert.ok(r.ok, r.error);
    code ??= r.code;
    P.push(p);
  }
  await P[0].until((s) => s.players.length === names.length, 'everyone in');
  return P;
}
const startGame = async (P, phase) => { P[0].s.emit('start', {}); for (const p of P) await p.until((s) => s.phase === phase, phase); };
const score = (p, n) => p.state.players.find((x) => x.name === n).score;
/** Everyone in `orders` orders; wait for the next night (or the end). */
async function night(P, orders) {
  const n = P[0].state.din.night;
  for (const p of P) if (orders[p.name]) p.s.emit('din-order', { choice: orders[p.name] });
  await P[0].until((s) => s.phase === 'over' || (s.phase === 'din-order' && s.din.night === n + 1), `after night ${n}`);
  return P[0].state.din.history.at(-1);
}

(async () => {
  await start();
  // ----- diner's dilemma -----
  let P = await lobby('diner', ['Ann', 'Bo', 'Cy', 'Di']);
  await startGame(P, 'din-order');
  let d = P[0].state.din;
  assert.deepEqual([d.night, d.nights, d.winners], [1, null, null]);
  assert.deepEqual(d.menu, { cheap: { price: 20, hedons: 20 }, dear: { price: 40, hedons: 32 } });
  assert.equal(d.dishes.length, 2);
  // Only the two dishes; an order can be changed, and stays secret.
  for (const bad of ['steak', null, 1, { dear: 1 }]) P[0].s.emit('din-order', { choice: bad });
  await wait(40);
  assert.equal(P[0].state.din.myPick, null);
  P[0].s.emit('din-order', { choice: 'cheap' }); P[0].s.emit('din-order', { choice: 'dear' });
  await P[0].until((s) => s.din.myPick === 'dear', 'changed');
  await P[1].until((s) => s.din.picked.Ann, 'Ann ordered');
  assert.equal(P[1].state.din.myPick, null);
  assert.deepEqual(P[1].state.din.history, [], 'orders stay secret');
  assert.ok(Object.values(P[1].state.din.picked).every((v) => typeof v === 'boolean'));

  // Night 1: Ann alone splurges. Bill 40+20+20+20 = 100, 25 each. Ann: 32/25 = 1.28; the rest: 20/25 = 0.8.
  let r = await night(P, { Bo: 'cheap', Cy: 'cheap', Di: 'cheap' });
  assert.deepEqual([r.bill, r.share], [100, 25]);
  assert.deepEqual(r.orders, { Ann: 'dear', Bo: 'cheap', Cy: 'cheap', Di: 'cheap' });
  assert.deepEqual(['Ann', 'Bo'].map((n) => score(P[0], n)), [1.28, 0.8]);
  // Night 2: everyone cheap. Ann 52/45 = 1.16; Bo 40/45 = 0.89.
  r = await night(P, { Ann: 'cheap', Bo: 'cheap', Cy: 'cheap', Di: 'cheap' });
  assert.equal(r.share, 20);
  assert.deepEqual(P[0].state.din.totals.Bo, { eaten: 40, paid: 45, worth: 40 / 45 });
  // Someone who leaves misses dinner, and the bill.
  P[3].s.emit('leave');
  await P[0].until((s) => !s.players.find((x) => x.name === 'Di').connected, 'Di gone');
  r = await night(P.slice(0, 3), { Ann: 'cheap', Bo: 'cheap', Cy: 'cheap' });
  assert.deepEqual(Object.keys(r.orders).sort(), ['Ann', 'Bo', 'Cy']);
  assert.equal(r.share, 20);
  assert.deepEqual(P[0].state.din.totals.Di, { eaten: 40, paid: 45, worth: 40 / 45 });
  // To the end, all cheap: Ann ends ahead of her money (wins); the others never get back to 1.
  while (P[0].state.phase !== 'over') await night(P.slice(0, 3), { Ann: 'cheap', Bo: 'cheap', Cy: 'cheap' });
  d = P[0].state.din;
  assert.ok(d.nights >= 5 && d.nights <= 9 && d.history.length === d.nights, 'a secret 5 to 9 nights');
  assert.deepEqual(d.winners, ['Ann']);
  P.forEach((p) => p.s.close());

  // Everyone eating cheaply every night: everyone gets exactly their money's worth, and everyone wins.
  P = await lobby('diner', ['Eve', 'Fay']);
  await startGame(P, 'din-order');
  while (P[0].state.phase !== 'over') await night(P, { Eve: 'cheap', Fay: 'cheap' });
  assert.deepEqual(P[0].state.din.winners.sort(), ['Eve', 'Fay']);
  P.forEach((p) => p.s.close());
  // Everyone splurging every night: 0.8 a dollar, and nobody wins.
  P = await lobby('diner', ['Gus', 'Hal']);
  await startGame(P, 'din-order');
  while (P[0].state.phase !== 'over') await night(P, { Gus: 'dear', Hal: 'dear' });
  assert.deepEqual(P[0].state.din.winners, []);
  assert.equal(score(P[0], 'Gus'), 0.8);
  P.forEach((p) => p.s.close());

  // ----- bots: the game master adds one or two in the lobby; they choose on their own -----
  for (const [game, phase, key] of [['dilemma', 'choosing', 'dil'], ['commons', 'com-choose', 'com'], ['diner', 'din-order', 'din']]) {
    P = await lobby(game, ['Ida', 'Jo']);
    P[1].s.emit('add-bot', { add: true }); // only the game master
    await wait(40);
    assert.equal(P[0].state.players.length, 2);
    for (let i = 0; i < 3; i++) P[0].s.emit('add-bot', { add: true }); // two at most
    await P[0].until((s) => s.players.filter((p) => p.bot).length === 2, 'two bots');
    await wait(40);
    assert.deepEqual(P[0].state.players.filter((p) => p.bot).map((p) => p.name), ['Rob the bot', 'Ruth the bot']);
    P[0].s.emit('add-bot', { add: false });
    await P[0].until((s) => s.players.filter((p) => p.bot).length === 1, 'one taken out');
    await startGame(P, phase);
    // Play it through: the bot keeps up on its own.
    const pick = { dilemma: 'C', commons: 'wait', diner: 'cheap' }[game], ev = { dilemma: 'dil-pick', commons: 'com-pick', diner: 'din-order' }[game];
    let turns = 0;
    while (P[0].state.phase !== 'over') {
      if (P[0].state.phase === phase && P[0].state[key].myPick === null) { for (const p of P) p.s.emit(ev, { choice: pick }); turns++; }
      await wait(20);
    }
    const hist = P[0].state[key].history;
    assert.ok(hist.length >= 5 && hist.every((h) => 'Rob the bot' in (h.picks ?? h.orders)), `${game}: the bot played every turn`);
    assert.ok(turns >= hist.length);
    const bots = P[0].state[key].bots;
    assert.deepEqual(Object.keys(bots), ['Rob the bot'], `${game}: the bot's personality is revealed at the end`);
    assert.ok(typeof bots['Rob the bot'] === 'string' && bots['Rob the bot'].length > 5);
    P.forEach((p) => p.s.close());
  }
  // One person and two bots is enough for a game.
  P = await lobby('diner', ['Kim']);
  P[0].s.emit('add-bot', { add: true }); P[0].s.emit('add-bot', { add: true });
  await P[0].until((s) => s.players.length === 3, 'two bots');
  await startGame(P, 'din-order');
  assert.equal(P[0].state.din.bots, null, 'personalities stay secret until the end');
  while (P[0].state.phase !== 'over') {
    if (P[0].state.phase === 'din-order' && P[0].state.din.myPick === null) P[0].s.emit('din-order', { choice: 'cheap' });
    await wait(20);
  }
  const two = Object.values(P[0].state.din.bots);
  assert.equal(two.length, 2);
  assert.notEqual(two[0], two[1], 'two bots never share a personality');
  assert.ok(!JSON.stringify(P[0].state).includes('minds'), 'the personalities are never sent as such');
  P.forEach((p) => p.s.close());

  // ----- prisoner's dilemma: everyone who averages 3 a round wins -----
  P = await lobby('dilemma', ['Lu', 'Max', 'Ned']);
  await startGame(P, 'choosing');
  let first = true;
  while (P[0].state.phase !== 'over') {
    if (P[0].state.phase === 'choosing' && P[0].state.dil.myPick === null) {
      // Lu defects once (5, then 3s); Max and Ned cooperate throughout (0 once, then 3s).
      P[0].s.emit('dil-pick', { choice: first ? 'D' : 'C' }); P[1].s.emit('dil-pick', { choice: 'C' }); P[2].s.emit('dil-pick', { choice: 'C' });
      first = false;
    }
    await wait(20);
  }
  const dl = P[0].state.dil;
  assert.deepEqual(dl.winners, ['Lu']);
  assert.ok(dl.average.Lu > 3 && dl.average.Max < 3);
  P.forEach((p) => p.s.close());

  console.log("diner's dilemma works: orders, the split bill, dropouts and money's worth; bots in all three dilemma games; dilemma's 3-a-round winners.");
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
