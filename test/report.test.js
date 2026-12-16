// The address for reporting problems: only for someone who circles the right picture by hand, and nowhere else.
// Run: node test/report.test.js
const { spawn, execSync } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const { newPuzzle, isHuman } = require('../human');

const PORT = 3990;
const EMAIL = 'someone at secret dot example';
const root = path.join(__dirname, '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A loop around a spot. `hand` wobbles and speeds up and slows down like a finger. */
function loop([cx, cy], { hand = true, r = 0.17, ms = 900, n = 45, turn = 1 } = {}) {
  const pts = [], phase = Math.random() * 6;
  for (let i = 0; i <= n; i++) {
    const u = i / n, a = (hand ? u - 0.1 * Math.sin(2 * Math.PI * u) / 1.5 : u) * 2 * Math.PI * turn;
    const R = hand ? r * (1 + 0.1 * Math.sin(2 * a + phase) + 0.02 * Math.random()) : r;
    pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a), Math.round(u * ms)]);
  }
  return pts;
}

const srv = spawn(process.execPath, [path.join(root, 'server.js')], { env: { ...process.env, PORT, STORE_DIR: '', ANTHROPIC_API_KEY: '', REPORT_EMAIL: EMAIL, MAX_REPORT_TRIES: 6 }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => (log += d));
srv.stderr.on('data', (d) => (log += d));
const finish = (code) => { if (code) console.error(log); srv.kill(); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 30000).unref();

(async () => {
  // The judge, on many random puzzles.
  for (let k = 0; k < 300; k++) {
    const z = newPuzzle();
    const right = z.spots[z.asked], wrong = z.spots[(z.asked + 1) % 4];
    assert.ok(!isHuman(z, loop(right)), 'instant');
    z.at -= 3000;
    assert.ok(isHuman(z, loop(right, { r: 0.13 + Math.random() * 0.07 })), 'a person');
    assert.ok(isHuman(z, loop(right, { turn: 1.15 })), 'a person who overshoots');
    assert.ok(!isHuman(z, loop(wrong)), 'the wrong picture');
    assert.ok(!isHuman(z, loop(right, { hand: false })), 'a perfect circle');
    assert.ok(!isHuman(z, loop(right, { ms: 20 })), 'faster than a hand');
    assert.ok(!isHuman(z, loop(right, { turn: 0.5 })), 'half a loop');
    assert.ok(!isHuman(z, loop([0.5, 0.5], { r: 0.45 })), 'around everything');
    z.at -= 10 * 60 * 1000;
    assert.ok(!isHuman(z, loop(right)), 'an old puzzle');
  }
  for (const junk of [null, 'x', [], [[]], Array(50).fill([0.5, 0.5, 0]), Array(50).fill([NaN, 1, 2]), Array(9999).fill([1, 1, 1])]) assert.equal(isHuman({ ...newPuzzle(), at: Date.now() - 3000 }, junk), false);

  // The server gives nothing away but the picture and the question.
  await wait(50);
  while (!log.includes('listening')) await wait(20);
  let heard = '';
  const s = io(`http://localhost:${PORT}`, { forceNew: true });
  s.onAny((...a) => { heard += JSON.stringify(a); });
  await new Promise((r) => s.on('connect', r));
  const call = (ev, d) => new Promise((r) => s.emit(ev, d, (x) => { heard += JSON.stringify(x); r(x); }));
  const first = await call('report', {});
  assert.deepEqual(Object.keys(first).sort(), ['image', 'ok', 'what']);
  const picture = Buffer.from(first.image.split(',')[1], 'base64').toString();
  assert.ok(!/\bid=|ant|books|crown|heart|ghost|trophy|stopwatch|shoe|flame/.test(picture), 'the picture has no labels');
  await wait(1100);
  const second = await call('report-check', { points: loop([0.5, 0.5]) });
  assert.ok(second.ok && !second.email && second.image !== first.image, 'wrong: a new puzzle');
  for (let i = 0; i < 4; i++) await call('report-check', { points: [] });
  assert.match((await call('report', {})).error, /Too many/);
  assert.ok(!heard.includes(EMAIL));

  // It's in no page or file the server hands out, nor the log.
  const get = (p) => new Promise((r) => http.get(`http://localhost:${PORT}${p}`, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => r(b)); }));
  for (const p of ['/', '/app.js', '/config.js', '/index.html']) assert.ok(!(await get(p)).includes('at secret dot'), p);
  assert.ok(!log.includes(EMAIL));
  // And no real address is in the repo's own files (made-up ones end in .example or example.com).
  const found = execSync('git grep -hoIE "[A-Za-z0-9._+-]+@[A-Za-z0-9-]+\\.(edu|com|org|net)" -- . ":!package-lock.json" ":!public/vendor" || true', { cwd: root }).toString().split('\n').filter((x) => x && !/@example\.com$/.test(x));
  assert.deepEqual(found, [], 'no addresses in the repo');

  console.log('Reporting works: the address only goes to someone who circles the right picture by hand.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
