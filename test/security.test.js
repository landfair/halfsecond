// The server shrugs off anything a stranger might send, keeps every player's seat token to
// themselves, and limits what one visitor can do. Run: node test/security.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3995;
const URL = `http://localhost:${PORT}`;
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const EVENTS = [...source.matchAll(/^ {2}on\('([\w-]+)'/gm)].map((m) => m[1]).filter((e) => e !== 'disconnect');
const GAMES = ['trivia', 'library', 'anthill', 'dilemma', 'four', 'simpatico', 'sure', 'plume', 'blackout', 'consequences', 'corpse'];
const JUNK = [null, undefined, 0, '', 'x', [], [null], {}, { toString: 1 }, { code: {}, name: {}, token: {}, text: {}, q: 5, a: [] },
  { token: '__proto__', name: '__proto__', code: '__proto__', avatar: DOT, game: '__proto__' }, { token: 'constructor', name: 'x', avatar: DOT },
  { ms: 'NaN', points: [[null]], value: {}, id: '__proto__', choice: {}, col: -1, color: 'constructor', slot: 1e9, x: 'a', y: {}, answer: '2', predictions: [null], option: 9 },
  { points: Array(5000).fill([1e308, -1e308]) }, { text: 'x'.repeat(50000) }];

const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, ANTHROPIC_API_KEY: '', STORE_DIR: '', PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
let alive = true;
srv.on('exit', () => { alive = false; });
srv.stderr.on('data', () => {}); // the junk is logged; that's fine
const finish = (code) => { srv.kill(); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 90000).unref();

const tokens = new Set();
let n = 0;
let visitors = 0;
async function connect() {
  const s = io(URL, { forceNew: true, reconnection: false, extraHeaders: { 'x-forwarded-for': `made.up, 10.0.0.${visitors++}` } });
  await new Promise((r) => s.on('connect', r));
  const p = { s, token: null, state: null, call: (ev, d) => new Promise((r) => s.emit(ev, d, r)) };
  s.onAny((ev, data) => {
    if (ev === 'state') p.state = data;
    const text = JSON.stringify(data);
    for (const t of tokens) assert.ok(!text.includes(t), `"${ev}" gave away a seat token`);
  });
  return p;
}
async function seat(game, code, name) {
  const p = await connect();
  p.token = `secret-seat-${++n}-${Math.random().toString(36).slice(2)}`;
  tokens.add(p.token);
  const r = await p.call(code ? 'join' : 'create', { game, code, name, token: p.token, avatar: DOT });
  assert.ok(r.ok, r.error);
  p.code = r.code;
  return p;
}

(async () => {
  await new Promise((r) => srv.stdout.once('data', r));
  assert.ok(EVENTS.length > 30, `found the events (${EVENTS.length})`);

  // The page's protections are on, and Firebase Hosting (which serves it in production) sends the same ones.
  const res = await fetch(URL);
  const hosting = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'firebase.json'))).hosting[0].headers.find((h) => h.source === '**').headers;
  for (const { key, value } of hosting) assert.equal(res.headers.get(key), value, key);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self';/);
  assert.equal(res.headers.get('x-powered-by'), null);
  const page = await res.text();
  assert.ok(!/<script>|<script [^>]*>[^<]/.test(page), 'no script written into the page itself');

  // Junk, in every game, before and during play, from people in the game and outside it.
  for (const game of GAMES) {
    const host = await seat(game, null, 'Ann');
    const others = [];
    for (let i = 1; i < (game === 'dilemma' ? 2 : 4); i++) others.push(await seat(game, host.code, `P${i}`));
    for (const stage of ['lobby', 'play']) {
      if (stage === 'play') { host.s.emit('start', {}); for (let t = 0; t < 100 && host.state.phase === 'lobby'; t++) await wait(30); assert.notEqual(host.state.phase, 'lobby', `${game} starts`); }
      const outsider = await connect();
      for (const p of [outsider, others[0]]) {
        for (const ev of EVENTS) {
          if (['leave', 'create', 'join', 'watch', 'host-screen', 'find-game'].includes(ev) && p !== outsider) continue;
          for (const j of JUNK) p.s.emit(ev, j);
          p.s.emit(ev);
          p.s.emit(ev, {}, 'not a function');
          p.s.emit(ev, {}, {});
        }
      }
      await wait(60);
      outsider.s.close();
      assert.ok(alive, `the server survives junk in ${game} (${stage})`);
    }
    // Flooding is slowed per connection, so each event is also tried on its own fresh connection.
    if (game === 'trivia') for (const ev of EVENTS) {
      const p = await connect();
      for (const j of JUNK) p.s.emit(ev, j);
      p.s.emit(ev, {}, {});
      await wait(10);
      p.s.close();
      assert.ok(alive, `the server survives junk "${ev}"`);
    }
    if (game !== 'trivia') [host, ...others].forEach((p) => p.s.close());
  }

  // A picture must be a PNG, and a seat needs its own token.
  const x = await connect();
  for (const avatar of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', `${DOT}" onerror="alert(1)`]) {
    assert.equal((await x.call('create', { game: 'four', name: 'Eve', token: 'eve', avatar })).ok, false);
  }
  // Trying code after code gets cut off.
  let tries = 0;
  for (; tries < 90; tries++) {
    await wait(26);
    if (/Too many/.test((await x.call('join', { code: 'ZZZZ', name: 'Eve', token: 'eve', avatar: DOT })).error)) break;
  }
  assert.ok(tries <= 12, 'guessing game codes is cut off');
  assert.ok(alive);
  console.log(`Security works: ${EVENTS.length} kinds of message survive junk, seat tokens stay secret, code guessing stops after ${tries} tries.`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
process.on('uncaughtException', (e) => { console.error(e); finish(1); });
