// A game survives the server restarting: play some Anthill, kill the server, start a new one,
// and both players reload back into the same game. Run: node test/restart.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3998;
const URL = `http://localhost:${PORT}`;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'halfsecond-store-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const startServer = () => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, ANTHROPIC_API_KEY: '', PORT, STORE_DIR, RECONNECT_GRACE_MS: 400 }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  child.stdout.once('data', () => resolve(child));
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function phone(name, token) {
  const s = io(URL, { forceNew: true, reconnection: false });
  const p = { name, token, s, state: null, waiters: [] };
  s.on('state', (st) => { p.state = st; p.waiters = p.waiters.filter((w) => !(w.pred(st) && (w.res(st), true))); });
  p.until = (pred) => (p.state && pred(p.state) ? Promise.resolve(p.state) : new Promise((res) => p.waiters.push({ pred, res })));
  p.call = (ev, data) => new Promise((res) => s.emit(ev, { avatar: DOT, token, ...data }, res));
  return p;
}

let srv = null; // the server this test is running, stopped whatever happens
const finish = (code) => { if (srv) srv.kill(); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

(async () => {
  srv = await startServer();
  let A = phone('Ari', 'ari-token'), B = phone('Bea', 'bea-token');
  const { code } = await A.call('create', { name: 'Ari', game: 'anthill' });
  assert.ok((await B.call('join', { code, name: 'Bea' })).ok);
  await A.until((s) => s.players.length === 2);
  A.s.emit('start', {});
  await A.until((s) => s.phase === 'turn' && s.ant);
  for (let move = 0; move < 4; move++) {
    const mover = A.state.ant.myTurn ? A : B;
    await mover.until((s) => s.ant?.myTurn);
    const [x, y] = mover.state.ant.legal[0];
    const count = A.state.ant.board.flat().length;
    mover.s.emit('ant-place', { slot: 0, x, y });
    await A.until((s) => s.ant.board.flat().length !== count || s.ant.events.length);
    await B.until((s) => JSON.stringify(s.ant.board) === JSON.stringify(A.state.ant.board));
  }
  const before = { a: A.state, b: B.state };
  await wait(600); // let the last save land

  // The server goes away (Cloud Run shut it down, or a new version was deployed)…
  await new Promise((r) => { srv.once('exit', r); srv.kill(); });
  A.s.close(); B.s.close();
  srv = await startServer();

  // …and both players reload. Their phones still know the game code and their own token.
  A = phone('Ari', 'ari-token'); B = phone('Bea', 'bea-token');
  // Bea's phone happens to get back first. That doesn't make her game master.
  assert.ok((await B.call('join', { code, name: 'Bea', avatar: undefined })).ok);
  await B.until((s) => s.phase === 'turn');
  assert.equal(B.state.host.name, 'Ari', 'the first phone back leaves the game master alone');
  const back = await A.call('join', { code, name: 'Ari', avatar: undefined });
  assert.ok(back.ok, `rejoined after the restart (${back.error ?? ''})`);
  const a = await A.until((s) => s.phase === 'turn' && s.ant);
  const b = await B.until((s) => s.phase === 'turn');
  assert.deepEqual(a.ant.board, before.a.ant.board, 'same board');
  assert.deepEqual(a.ant.myHand, before.a.ant.myHand, "Ari's hand is the same");
  assert.deepEqual(b.ant.myHand, before.b.ant.myHand, "Bea's hand is the same");
  assert.equal(a.ant.bag, before.a.ant.bag);
  assert.equal(a.ant.turnName, before.a.ant.turnName, "same player's turn");
  assert.deepEqual(a.players.map((p) => p.score), before.a.players.map((p) => p.score));
  // Play carries on.
  const mover = a.ant.myTurn ? A : B;
  const [x, y] = mover.state.ant.legal[0];
  const count = a.ant.board.flat().length;
  mover.s.emit('ant-place', { slot: 0, x, y });
  await A.until((s) => s.ant.board.flat().length !== count || s.ant.events.length);
  // A spectator's big screen can rejoin too.
  const screen = io(URL, { forceNew: true, reconnection: false });
  assert.ok((await new Promise((r) => screen.emit('watch', { code }, r))).ok, 'the big screen reconnects');

  // A game master who drops out for a while gets a stand-in, then the role back.
  const refresh = async (p) => { const q = phone(p.name, p.name === 'Ari' ? 'ari-token' : 'bea-token'); await q.call('join', { code, name: p.name, avatar: undefined }); await q.until(() => true); return q; };
  A.s.close();
  await wait(100);
  A = await refresh(A);
  assert.equal(A.state.host.name, 'Ari', 'a quick refresh changes nothing');
  A.s.close();
  await B.until((s) => s.host.name === 'Bea');
  A = await refresh(A);
  assert.equal(A.state.host.name, 'Ari', 'the game master gets the role back');
  // After a restart, if the game master never shows up, someone takes over.
  await wait(600);
  await new Promise((r) => { srv.once('exit', r); srv.kill(); });
  A.s.close(); B.s.close(); screen.close();
  srv = await startServer();
  B = await refresh(B);
  assert.equal(B.state.host.name, 'Ari');
  await B.until((s) => s.host.name === 'Bea');
  A = await refresh(A);
  assert.equal(A.state.host.name, 'Ari');
  // Leaving on purpose hands it over for good.
  A.s.emit('leave');
  await B.until((s) => s.host.name === 'Bea');
  A = await refresh(A);
  assert.equal(A.state.host.name, 'Bea', 'a game master who left on purpose comes back as a player');

  console.log('Games survive a server restart, and the game master keeps the role.');
  [A.s, B.s, screen].forEach((s) => s.close());
  fs.rmSync(STORE_DIR, { recursive: true, force: true });
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
