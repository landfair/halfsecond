// strategy of the commons: a shared pasture for 2 to 8 players. Run: node test/commons.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3991;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'commons-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const start = async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: '', RECONNECT_GRACE_MS: 200, COM_RESULT_MS: 60 }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  s.on('booted', () => { p.booted = true; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, name, avatar: DOT, ...d }, r));
  p.until = async (ok, what) => { for (let t = 0; t < 300; t++) { if (p.state && ok(p.state)) return p.state; await wait(15); } assert.fail(`never: ${what} (${name}, ${p.state?.phase})`); };
  p.pick = (choice) => s.emit('com-pick', { choice });
  return p;
}
async function table(names) {
  const P = [];
  let code;
  for (const name of names) {
    const p = await phone(name);
    const r = await p.call(code ? 'join' : 'create', { game: 'commons', code });
    assert.ok(r.ok, r.error);
    code ??= r.code;
    P.push(Object.assign(p, { code }));
  }
  await P[0].until((s) => s.players.length === names.length, 'everyone in');
  P[0].s.emit('start', {});
  for (const p of P) await p.until((s) => s.phase === 'com-choose', 'the first year');
  return P;
}
const score = (p, n) => p.state.players.find((x) => x.name === n).score;
/** Everyone in `picks` chooses; wait for the next year (or the end). */
async function year(P, picks) {
  const y = P[0].state.com.year;
  for (const p of P) if (picks[p.name]) p.pick(picks[p.name]);
  await P[0].until((s) => s.phase === 'over' || (s.phase === 'com-choose' && s.com.year === y + 1), `after year ${y}`);
  return P[0].state.com.history.at(-1);
}

(async () => {
  await start();
  let P = await table(['Ann', 'Bo', 'Cy', 'Di']);
  let c = P[0].state.com;
  // A pasture that feeds one cow each, one 1000 lb cow each, and a secret number of years.
  assert.deepEqual([c.year, c.years, c.feeds, c.cows, c.bar, c.winners], [1, null, 4, 4, 3000, null]);
  assert.deepEqual(c.herds, { Ann: [1000], Bo: [1000], Cy: [1000], Di: [1000] });
  assert.deepEqual(c.larders, { Ann: 0, Bo: 0, Cy: 0, Di: 0 });
  assert.ok(P[0].state.players.every((p) => p.score === 1000));

  // Only the four choices count, and a choice can be changed. Nobody sees anyone else's.
  for (const bad of ['eat', 'fertilize', null, 3, { add: 1 }]) P[0].s.emit('com-pick', { choice: bad });
  await wait(40);
  assert.equal(P[0].state.com.myPick, null);
  P[0].pick('wait'); P[0].pick('add');
  await P[0].until((s) => s.com.myPick === 'add', 'changed');
  await P[1].until((s) => s.com.picked.Ann, 'Ann is in');
  assert.equal(P[1].state.com.myPick, null);
  assert.ok(!JSON.stringify(P[1].state).includes('"add"'), 'what Ann chose stays secret');

  // Year 1: two buy, one sows. The pasture feeds 3 this year (4, less 1 for the sowing): 6 cows, 3 over, every cow loses 300 lb.
  let r = await year(P, { Bo: 'add', Cy: 'sow', Di: 'wait' });
  assert.deepEqual(r.picks, { Ann: 'add', Bo: 'add', Cy: 'sow', Di: 'wait' });
  assert.deepEqual(r.before, { feeds: 4, cows: 4 });
  assert.deepEqual(r.after, { feeds: 3, cows: 6, over: 3, left: 6, next: 6, sowing: 1 });
  assert.deepEqual(P[0].state.com.herds.Ann, [700, 700]);
  assert.equal(P[0].state.com.feeds, 6, 'then it feeds 2 more for good');
  assert.deepEqual(['Ann', 'Bo', 'Cy', 'Di'].map((n) => score(P[0], n)), [1400, 1400, 700, 700]);
  // Year 2: Ann butchers a cow (half its 700 lb goes in her larder); with grass to spare, every cow gains 100 lb.
  r = await year(P, { Ann: 'butcher', Bo: 'wait', Cy: 'wait', Di: 'wait' });
  assert.deepEqual(r.butchered, { Ann: 350 });
  assert.deepEqual(r.after, { feeds: 6, cows: 5, over: 0, left: 5, next: 6, sowing: 0 });
  assert.deepEqual([P[0].state.com.herds.Ann, P[0].state.com.larders.Ann], [[800], 350]);
  assert.deepEqual(['Ann', 'Bo', 'Cy', 'Di'].map((n) => score(P[0], n)), [1150, 1600, 800, 800]);
  // ...but never past 1000 lb.
  r = await year(P, { Ann: 'wait', Bo: 'wait', Cy: 'wait', Di: 'wait' });
  r = await year(P, { Ann: 'wait', Bo: 'wait', Cy: 'wait', Di: 'wait' });
  r = await year(P, { Ann: 'wait', Bo: 'wait', Cy: 'wait', Di: 'wait' });
  assert.deepEqual(P[0].state.com.herds.Bo, [1000, 1000]);

  // Someone who leaves waits; their cows stay on the pasture. New cows come in at 1000 lb.
  P[3].s.emit('leave');
  await P[0].until((s) => !s.players.find((x) => x.name === 'Di').connected, 'Di gone');
  r = await year(P.slice(0, 3), { Ann: 'add', Bo: 'add', Cy: 'add' });
  assert.equal(r.picks.Di, 'wait');
  assert.deepEqual([r.after.cows, r.after.over], [8, 2]);
  assert.deepEqual(P[0].state.com.herds.Ann.sort(), [800, 800]);
  assert.equal(score(P[0], 'Di'), 800);
  // You can't butcher a cow you don't have: it counts as waiting.
  P.forEach((p) => p.s.close());

  // Ruin: both buy twice, then both sow. Six cows on a pasture that feeds none this year, so every one starves.
  P = await table(['Mo', 'Ned']);
  await year(P, { Mo: 'add', Ned: 'add' });
  await year(P, { Mo: 'add', Ned: 'add' });
  assert.deepEqual(P[0].state.com.herds.Mo.sort(), [400, 400, 600]);
  r = await year(P, { Mo: 'sow', Ned: 'sow' });
  c = P[0].state.com;
  assert.equal(P[0].state.phase, 'over');
  assert.ok(c.ruined);
  assert.deepEqual([r.after.feeds, r.after.cows, r.after.left], [0, 6, 0]);
  assert.deepEqual(r.died, { Mo: 3, Ned: 3 });
  assert.ok(c.years >= 8 && c.years <= 13, 'the length is revealed at the end');
  assert.deepEqual(c.winners, []);
  assert.ok(P[0].state.players.every((p) => p.score === 0));
  P.forEach((p) => p.s.close());

  // A larder outlasts the herd, and a player with no cows can't butcher.
  P = await table(['Oz', 'Pia']);
  await year(P, { Oz: 'butcher', Pia: 'wait' });
  assert.deepEqual([P[0].state.com.herds.Oz, P[0].state.com.larders.Oz], [[], 500]);
  r = await year(P, { Oz: 'butcher', Pia: 'wait' });
  assert.equal(r.picks.Oz, 'wait');
  assert.equal(score(P[0], 'Oz'), 500);
  P.forEach((p) => p.s.close());

  // A full game: three players take turns sowing, and buy when there's room. Everyone ends over 3000 lb and wins.
  P = await table(['Eve', 'Fay', 'Gus']);
  while (P[0].state.phase !== 'over') {
    const s = P[0].state.com, sower = (s.year - 1) % 3, room = s.feeds - 1 - s.cows, names = ['Eve', 'Fay', 'Gus'];
    const picks = {};
    names.forEach((n, i) => { const order = (i - sower - 1 + 3) % 3; picks[n] = i === sower ? 'sow' : room < 0 ? (order < -room ? 'butcher' : 'wait') : order < room ? 'add' : 'wait'; });
    await year(P, picks);
  }
  c = P[0].state.com;
  assert.ok(!c.ruined);
  assert.ok(c.history.length >= 8 && c.history.length <= 13 && c.history.length === c.years);
  assert.deepEqual(c.winners.sort(), ['Eve', 'Fay', 'Gus']);
  assert.ok(P[0].state.players.every((p) => p.score >= 3000));
  // Grabbing never wins alone: a greedy table ends far below the bar.
  P.forEach((p) => p.s.close());
  P = await table(['Hu', 'Ivy', 'Jay']);
  while (P[0].state.phase !== 'over') await year(P, { Hu: 'add', Ivy: 'add', Jay: 'add' });
  assert.deepEqual(P[0].state.com.winners, []);
  P.forEach((p) => p.s.close());

  // Removing a player takes their cows off the pasture.
  P = await table(['Hal', 'Ida', 'Jo', 'Kim']);
  await year(P, { Hal: 'wait', Ida: 'wait', Jo: 'wait', Kim: 'add' });
  assert.equal(P[0].state.com.cows, 5);
  P[0].s.emit('boot-vote', { name: 'Kim', on: true }); P[1].s.emit('boot-vote', { name: 'Kim', on: true }); P[2].s.emit('boot-vote', { name: 'Kim', on: true });
  await P[0].until((s) => s.com.cows === 3 && !('Kim' in s.com.herds), 'their cows gone');
  r = await year(P.slice(0, 3), { Hal: 'wait', Ida: 'wait', Jo: 'wait' });
  assert.deepEqual(Object.keys(r.picks).sort(), ['Hal', 'Ida', 'Jo']);

  // Eight at most.
  P.forEach((p) => p.s.close());
  const eight = [];
  let code;
  for (const n of ['La', 'Lb', 'Lc', 'Ld', 'Le', 'Lf', 'Lg', 'Lh']) {
    const p = await phone(n);
    const res = await p.call(code ? 'join' : 'create', { game: 'commons', code });
    assert.ok(res.ok);
    code ??= res.code;
    eight.push(p);
  }
  const ninth = await phone('Li');
  assert.equal((await ninth.call('join', { code })).ok, false, 'eight at most');

  console.log('strategy of the commons works: buying, waiting, butchering and sowing, weights, dropouts, removals, ruin, larders and the 3000 lb bar.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
