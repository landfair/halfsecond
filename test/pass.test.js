// consequences and exquisite corpse: pages that go around the table. Run: node test/pass.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Pass = require('../pass');

const PORT = 3986;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pass-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const start = async (more) => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: '', RECONNECT_GRACE_MS: 200, DRAW_MS: 20000, DRAW_READY_MS: 50, DRAW_LATE_MS: 150, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await new Promise((r) => srv.stdout.once('data', r));
};
const restart = async (more) => { srv.kill(); await wait(100); await start(more); };
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 90000).unref();

const NAMES = ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gil', 'Hal', 'Ida'];
async function phone(name, token = `${name}-seat-${Math.floor(Math.random() * 1e12)}`) {
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  const p = { name, s, token, state: null };
  s.on('state', (st) => { p.state = st; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, name, avatar: DOT, ...d }, r));
  p.until = async (ok, what) => { for (let t = 0; t < 300; t++) { if (p.state && ok(p.state)) return p.state; await wait(15); } assert.fail(`never: ${what} (${name}, ${p.state?.phase} ${p.state?.pass?.turn})`); };
  p.g = () => p.state.pass;
  return p;
}
async function table(game, n, mode) {
  const P = [];
  for (const name of NAMES.slice(0, n)) {
    const p = await phone(name);
    const r = await p.call(P[0] ? 'join' : 'create', { game, code: P[0]?.code });
    assert.ok(r.ok, r.error);
    P.push(Object.assign(p, { code: r.code }));
  }
  if (n === 8) assert.match((await (await phone('Ida')).call('join', { code: P[0].code })).error, /up to 8/);
  P[0].s.emit('start', { mode });
  for (const p of P) await p.until((s) => s.phase === 'pass-make', 'starting');
  return P;
}
const turn = (P, t) => Promise.all(P.map((p) => p.until((s) => s.phase === 'pass-make' && s.pass.turn === t, `turn ${t}`)));
const shown = (P) => Promise.all(P.map((p) => p.until((s) => s.phase === 'pass-show', 'the reveal')));
const line = (pts, c = 0) => ({ c, p: Pass.pack(pts) });

(async () => {
  // ----- the rules -----
  const pts = [[0, 0], [1000, 900], [513, 64], [7, 899]];
  assert.deepEqual(Pass.unpack(Pass.pack(pts)), pts);
  // The strip: a line crossing into it is cut exactly at its edge, and nothing above shows.
  const cut = Pass.strip([line([[100, 700], [100, 900]], 2), line([[0, 0], [900, 800]]), line([[50, 850]], 1), line([[0, 850], [100, 700], [200, 850]])]);
  assert.deepEqual(cut.map((l) => [l.c, Pass.unpack(l.p)]), [[2, [[100, 0], [100, 90]]], [1, [[50, 40]]], [0, [[0, 40], [27, 0]]], [0, [[173, 0], [200, 40]]]]);
  for (const bad of [null, {}, 'x', { c: 3, p: 'AAAA' }, { c: 0, p: '' }, { c: 0, p: 'AAA' }, { c: 0, p: '<b>a' }, { c: 0, p: '____' }, { c: '0', p: 'AAAA' }, { c: 0, p: 'AAAA'.repeat(5000) }]) assert.equal(Pass.cleanLine(bad), null);
  for (let n = 2; n <= 8; n++) for (const kind of ['draw', 'write']) {
    const g = Pass.create(kind, NAMES.slice(0, n)), added = {};
    for (let t = 0; t < g.turns; t++) {
      assert.equal(new Set(g.order.map((p) => Pass.pageOf(g, p, t))).size, n, 'everyone has a page of their own');
      if (t) for (const p of g.order) assert.notEqual(Pass.pageOf(g, p, t), Pass.pageOf(g, p, t - 1), 'nobody follows themself');
      for (const p of g.order) added[p] = (added[p] ?? 0) + 1;
    }
    assert.ok(g.turns >= (kind === 'draw' ? 3 : 5) && g.turns <= (kind === 'draw' ? 6 : 8));
    if (kind === 'write') assert.equal(g.turns % n, 0, 'everyone writes equally often');
  }

  await start();
  // ----- consequences -----
  for (const n of [2, 3, 8]) {
    const P = await table('consequences', n);
    const turns = P[0].g().turns;
    for (let t = 1; t <= turns; t++) {
      await turn(P, t);
      P.forEach((p, i) => {
        assert.equal(p.g().mine.before === null, t === 1);
        if (t > 1) assert.ok(p.g().mine.before.length === 1 && Pass.unpack(p.g().mine.before[0].p).every(([, y]) => y <= 90), 'only the strip');
        // Above the strip: a line nobody else may see yet. Into the strip: one they can.
        p.hidden = line([[10 * i + 3, 10 + t], [500, 300 + t]]);
        p.s.emit('pass-line', { turn: t, line: p.hidden });
        p.s.emit('pass-line', { turn: t, line: line([[i * 100, 840], [i * 100, 900]], 1) });
        p.s.emit('pass-line', { turn: t + 1, line: line([[1, 1]]) }); // not that turn yet
        p.s.emit('pass-line', { turn: t, line: { c: 9, p: 'AAAA' } });
        p.s.emit('pass-done', { turn: t, done: true });
      });
      for (const p of P) for (const q of P) if (p !== q) assert.ok(!JSON.stringify(p.state).includes(`"${q.hidden.p}"`), 'nobody sees the hidden part');
    }
    await shown(P);
    assert.equal(P[0].g().show.of, n);
    assert.equal(P[0].g().show.parts.length, turns);
    assert.ok(P[0].g().show.parts.every((x) => x.part.length === 2));
    // Only the game master turns the pages.
    P[1].s.emit('pass-show', { at: 1 });
    await wait(40);
    assert.equal(P[0].g().show.at, 0);
    for (const at of [99, -1, '1', null]) P[0].s.emit('pass-show', { at });
    P[0].s.emit('pass-show', { at: 1 });
    await P[1].until((s) => s.pass.show.at === 1, 'the next drawing');
    if (n === 8) {
      P[0].s.emit('pass-again');
      await turn(P, 1);
      assert.equal(P[0].g().mine.part, null);
    } else { P[0].s.emit('playAgain'); await P[1].until((s) => s.phase === 'lobby' && !s.pass, 'the lobby'); }
  }

  // Once you're done, no more lines, unless you take it back. A refresh keeps the drawing.
  let P = await table('consequences', 3);
  P[0].s.emit('pass-line', { turn: 1, line: line([[1, 1], [9, 9]]) });
  P[0].s.emit('pass-done', { turn: 1, done: true });
  P[0].s.emit('pass-line', { turn: 1, line: line([[2, 2]]) });
  await P[0].until((s) => s.pass.mine.done, 'done');
  assert.equal(P[0].g().mine.part.length, 1);
  P[0].s.emit('pass-done', { turn: 1, done: false });
  P[0].s.emit('pass-line', { turn: 1, line: line([[2, 2]]) });
  await wait(40);
  P[0].s.close();
  P[0] = Object.assign(await phone('Ann', P[0].token), { code: P[0].code });
  assert.ok((await P[0].call('join', { code: P[0].code })).ok);
  await P[0].until((s) => s.pass?.mine.part?.length === 2, 'the drawing after a refresh');
  // Someone leaves: nobody waits for them, and what's passed on skips their blank part.
  P[1].s.emit('leave');
  P[0].s.emit('pass-done', { turn: 1, done: true }); P[2].s.emit('pass-done', { turn: 1, done: true });
  await turn([P[0], P[2]], 2);
  // Down to one: show what there is.
  P[2].s.emit('leave');
  await P[0].until((s) => s.phase === 'pass-show' && s.pass.show.of === 1, 'ending early');

  // The clock passes everything on by itself, finished or not, even after a restart.
  await restart({ DRAW_MS: 500 });
  P = await table('consequences', 2);
  P[0].s.emit('pass-line', { turn: 1, line: line([[5, 5], [9, 900]]) });
  await turn(P, 2);
  await turn(P, 3);
  await shown(P);
  assert.equal(P[0].g().show.of, 1);

  // ----- exquisite corpse -----
  // Sentences are on a clock too: whoever hasn't sent one is skipped.
  await restart({ WRITE_MS: 500 });
  P = await table('corpse', 2);
  P[0].s.emit('pass-done', { turn: 1, text: 'A cat sat.', done: true });
  await turn(P, 2);
  assert.deepEqual(P[1].g().mine.before, ['A cat sat.'], 'what was sent goes on');
  assert.deepEqual(P[0].g().mine.before, [], 'a blank page stays blank');
  P.forEach((p) => p.s.close());
  await restart();
  for (const mode of ['last', 'all']) for (const n of [2, 4, 5]) {
    P = await table('corpse', n, mode);
    const { turns } = P[0].g();
    assert.ok(P[0].g().msLeft > 50000 && P[0].g().drawMs === 60000, 'a minute on the clock');
    for (let t = 1; t <= turns; t++) {
      await turn(P, t);
      for (const p of P) {
        const { before } = p.g().mine;
        assert.equal(before.length, mode === 'all' ? t - 1 : Math.min(1, t - 1));
        if (t > 1) assert.ok(before.at(-1).startsWith(`Line ${t - 1} `));
        if (mode === 'last') for (let k = 1; k < t - 1; k++) assert.ok(!JSON.stringify(p.state).includes(`Line ${k} `), 'older lines stay secret');
        p.s.emit('pass-done', { turn: t, text: '   ', done: true }); // not a sentence
      }
      await wait(20);
      assert.ok(Object.values(P[0].g().done).every((d) => !d));
      for (const p of P) p.s.emit('pass-done', { turn: t, text: `Line ${t} by ${p.name}.`, done: true });
    }
    await shown(P);
    const { show } = P[0].g();
    assert.deepEqual([show.of, show.parts.length], [n, turns]);
    show.parts.forEach(({ by, part }, i) => assert.equal(part, `Line ${i + 1} by ${by}.`));
    assert.equal(new Set(show.parts.map((x) => x.by)).size, n);
  }

  // The game master can move on without someone slow; a removed player's sentences go with them; a restart keeps the stories.
  P = await table('corpse', 4, 'all');
  for (const p of P.slice(0, 3)) p.s.emit('pass-done', { turn: 1, text: `${p.name} wrote this.`, done: true });
  await P[0].until((s) => Object.values(s.pass.done).filter(Boolean).length === 3, 'three done');
  P[1].s.emit('pass-close', { turn: 1 });
  await wait(40);
  assert.equal(P[0].g().turn, 1);
  P[0].s.emit('pass-close', { turn: 1 });
  await turn(P, 2);
  await wait(500);
  await restart();
  const back = [];
  for (const p of P) { const q = Object.assign(await phone(p.name, p.token), { code: p.code }); assert.ok((await q.call('join', { code: p.code })).ok); back.push(q); }
  P = back;
  await turn(P, 2);
  assert.equal(P.filter((p) => p.g().mine.before.length === 1).length, 3);
  P[0].s.emit('boot-vote', { name: 'Cy', on: true }); P[1].s.emit('boot-vote', { name: 'Cy', on: true });
  await P[0].until((s) => !s.players.some((x) => x.name === 'Cy'), 'removed');
  await wait(60);
  assert.ok([P[0], P[1], P[3]].every((p) => !JSON.stringify(p.state).includes('Cy wrote')));
  for (let t = 2; t <= 8; t++) { await turn([P[0], P[1], P[3]], t); for (const p of [P[0], P[1], P[3]]) p.s.emit('pass-done', { turn: t, text: `${p.name} ${t}.`, done: true }); }
  await shown([P[0], P[1], P[3]]);
  assert.ok(!JSON.stringify(P[0].g().show).includes('Cy'));
  // Once it's started, nobody new can join; someone who was away for the start sits the round out.
  P = await table('corpse', 3);
  assert.equal((await (await phone('Di')).call('join', { code: P[0].code })).ok, false);

  console.log('consequences and exquisite corpse work: 2 to 8 players, hidden parts, the clock, both modes, dropouts, removals and restarts.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
