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
  assert.deepEqual([c.year, c.years, c.feeds, c.cows, c.weight], [1, null, 4, 4, 1000]);
  assert.deepEqual(c.herds, { Ann: 1, Bo: 1, Cy: 1, Di: 1 });
  assert.ok(P[0].state.players.every((p) => p.score === 1000));

  // Only the three choices count, and a choice can be changed. Nobody sees anyone else's.
  for (const bad of ['eat', null, 3, { add: 1 }]) P[0].s.emit('com-pick', { choice: bad });
  await wait(40);
  assert.equal(P[0].state.com.myPick, null);
  P[0].pick('wait'); P[0].pick('add');
  await P[0].until((s) => s.com.myPick === 'add', 'changed');
  await P[1].until((s) => s.com.picked.Ann, 'Ann is in');
  assert.equal(P[1].state.com.myPick, null);
  assert.ok(!JSON.stringify(P[1].state).includes('"add"'), 'what Ann chose stays secret');

  // Year 1: two add a cow, one fertilizes. 6 cows on a pasture for 5: 900 lb each.
  let r = await year(P, { Bo: 'add', Cy: 'fertilize', Di: 'wait' });
  assert.deepEqual(r.picks, { Ann: 'add', Bo: 'add', Cy: 'fertilize', Di: 'wait' });
  assert.deepEqual(r.before, { feeds: 4, cows: 4, weight: 1000 });
  assert.deepEqual(r.after, { feeds: 5, cows: 6, weight: 900 });
  assert.deepEqual(['Ann', 'Bo', 'Cy', 'Di'].map((n) => score(P[0], n)), [1800, 1800, 900, 900]);
  // Year 2: two fertilize, so the pasture catches up and the weight comes back, but never over 1000.
  r = await year(P, { Ann: 'wait', Bo: 'wait', Cy: 'fertilize', Di: 'fertilize' });
  assert.deepEqual(r.after, { feeds: 7, cows: 6, weight: 1000 });
  assert.deepEqual(['Ann', 'Bo', 'Cy', 'Di'].map((n) => score(P[0], n)), [2000, 2000, 1000, 1000]);

  // Someone who leaves does nothing; their cows stay on the pasture.
  P[3].s.emit('leave');
  await P[0].until((s) => !s.players.find((x) => x.name === 'Di').connected, 'Di gone');
  r = await year(P.slice(0, 3), { Ann: 'add', Bo: 'add', Cy: 'add' });
  assert.equal(r.picks.Di, 'wait');
  assert.deepEqual(r.after, { feeds: 7, cows: 9, weight: 800 });
  assert.equal(score(P[0], 'Di'), 800);

  // Everyone adds until the cows are down to nothing: the pasture is ruined and nobody wins.
  P = P.slice(0, 3);
  while (P[0].state.phase !== 'over') r = await year(P, { Ann: 'add', Bo: 'add', Cy: 'add' });
  c = P[0].state.com;
  assert.ok(c.ruined);
  assert.equal(r.after.weight, 0);
  assert.ok(c.years >= 8 && c.years <= 13, 'the length is revealed at the end');
  assert.ok(c.history.length < c.years, 'it ended early');
  assert.ok(P[0].state.players.every((p) => p.score === 0));

  // A full game with nobody overgrazing lasts 8 to 13 years; the most cow-pounds wins.
  P.forEach((p) => p.s.close());
  P = await table(['Eve', 'Fay', 'Gus']);
  while (P[0].state.phase !== 'over') await year(P, { Eve: 'add', Fay: 'fertilize', Gus: 'fertilize' });
  c = P[0].state.com;
  assert.ok(!c.ruined);
  assert.ok(c.history.length >= 8 && c.history.length <= 13 && c.history.length === c.years);
  // Eve adds a cow a year while the other two fertilize two spots a year: never over, always 1000 lb.
  assert.ok(c.history.every((h) => h.after.weight === 1000));
  assert.equal(score(P[0], 'Eve'), (1 + c.years) * 1000);
  assert.equal(score(P[0], 'Fay'), 1000);

  // Removing a player takes their cows off the pasture.
  P.forEach((p) => p.s.close());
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

  console.log('strategy of the commons works: choices, weights, the cap, dropouts, removals, ruin and full games.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
