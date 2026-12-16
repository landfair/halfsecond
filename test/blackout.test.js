// blackout: erasure poems for 1 to 6 players. Run: node test/blackout.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');
const Blackout = require('../blackout');
const source = require('../classics.json');

const PORT = 3989;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'blackout-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
const start = async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: '', RECONNECT_GRACE_MS: 200 }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await new Promise((r) => srv.stdout.once('data', r));
};
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

async function phone(name, token = `${name}-seat-${Math.floor(Math.random() * 1e9)}`) {
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  const p = { name, s, token, state: null };
  s.on('state', (st) => { p.state = st; });
  s.on('booted', () => { p.booted = true; });
  await new Promise((r) => s.on('connect', r));
  p.call = (ev, d) => new Promise((r) => s.emit(ev, { token, name, avatar: DOT, ...d }, r));
  p.until = async (ok, what) => { for (let t = 0; t < 200; t++) { if (p.state && ok(p.state)) return p.state; await wait(15); } assert.fail(`never: ${what} (${name}, ${p.state?.phase})`); };
  p.mine = () => p.state.blackout.mine;
  p.write = (kept, done = true) => s.emit(done ? 'bo-done' : 'bo-mark', { done, kept, page: p.mine().id });
  return p;
}
async function table(n) {
  const P = [];
  let code;
  for (const name of ['Ann', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'].slice(0, n)) {
    const p = await phone(name);
    const r = await p.call(code ? 'join' : 'create', { game: 'blackout', code });
    assert.ok(r.ok, r.error);
    code ??= r.code;
    P.push(Object.assign(p, { code }));
  }
  P[0].s.emit('start', {});
  for (const p of P) await p.until((s) => s.phase === 'bo-write', 'writing');
  return P;
}
const phase = (P, want) => Promise.all(P.map((p) => p.until((s) => s.phase === want, want)));
const poemOf = (viewer, author) => viewer.state.blackout.poems.find((x) => x.kept.join() === author.kept.join());

(async () => {
  // The pages: about 200 words each, every word kept in order, no two alike.
  assert.ok(Blackout.pages.length >= 100);
  Blackout.pages.forEach((p, i) => {
    const n = Blackout.countWords(i);
    assert.ok(n >= 180 && n <= 225, `${p.title}: ${n} words`);
    assert.equal(p.lines.flatMap((l) => l.words).join('').replace(/\s/g, ''), source[i].text.replace(/\s/g, ''), p.title);
    assert.ok(p.lines.every((l) => l.words.length), p.title);
    assert.ok(p.year < 1930, p.title);
  });
  assert.equal(new Set(source.map((p) => p.text)).size, source.length);

  await start();

  // Alone: no vote, and as many pages as you like without a repeat.
  const [solo] = await table(1);
  const seen = new Set();
  for (let round = 1; round <= 12; round++) {
    assert.ok(!seen.has(solo.mine().id), 'no page twice');
    seen.add(solo.mine().id);
    solo.write([1, 5, 9]);
    await solo.until((s) => s.phase === 'bo-reveal', 'the finished poem');
    assert.equal(solo.state.blackout.poems.length, 1);
    solo.s.emit('bo-next');
    await solo.until((s) => s.phase === 'bo-write' && s.blackout.roundNo === round + 1, 'another page');
  }

  // Two: no vote, both poems signed.
  let P = await table(2);
  P[0].write([0, 1]); P[1].write([2]);
  await phase(P, 'bo-reveal');
  assert.deepEqual(P[0].state.blackout.poems.map((x) => x.by).sort(), ['Ann', 'Bo']);

  // Six, all with different books.
  P = await table(6);
  const late = await phone('Gil');
  assert.equal((await late.call('join', { code: P[0].code })).ok, false);
  assert.equal(new Set(P.map((p) => p.mine().page.title)).size, 6);
  // You see only your own page while writing.
  for (const p of P) for (const q of P) if (p !== q) assert.ok(!JSON.stringify(p.state).includes(JSON.stringify(q.mine().page.lines)));
  // What isn't a poem isn't accepted: nothing left, nothing blacked out, or nonsense.
  const total = Blackout.countWords(P[0].mine().id);
  for (const bad of [[], Array.from({ length: total }, (_, i) => i), [-1], [total], [1.5], ['1'], 'x', null, Array(9999).fill(1)]) P[0].write(bad);
  P[0].s.emit('bo-done', { done: true, page: P[0].mine().id + 1, kept: [1] }); // some other page
  await wait(60);
  assert.equal(P[0].mine().done, false);
  // A different page, up to three times.
  for (let k = 3; k > 0; k--) { const was = P[1].mine().id; P[1].s.emit('bo-swap'); await P[1].until((s) => s.blackout.mine.swaps === k - 1 && s.blackout.mine.id !== was, 'a different page'); }
  const last = P[1].mine().id;
  P[1].s.emit('bo-swap');
  await wait(40);
  assert.equal(P[1].mine().id, last);
  // Work in progress survives a refresh.
  P[2].write([3, 4, 8], false);
  await wait(40);
  P[2].s.close();
  P[2] = Object.assign(await phone('Cy', P[2].token), { code: P[2].code });
  assert.ok((await P[2].call('join', { code: P[2].code })).ok);
  await P[2].until((s) => s.phase === 'bo-write' && s.blackout.mine.kept?.join() === '3,4,8', 'the unfinished poem');
  // …and a server restart, and you can take a poem back while others finish.
  P[3].write([7]);
  await P[3].until((s) => s.blackout.mine.done, 'handed in');
  P[3].s.emit('bo-done', { done: false });
  await P[3].until((s) => !s.blackout.mine.done, 'taken back');
  await wait(500);
  srv.kill();
  await wait(100);
  await start();
  const back = [];
  for (const p of P) { const q = Object.assign(await phone(p.name, p.token), { code: p.code }); assert.ok((await q.call('join', { code: p.code })).ok); back.push(q); }
  P = back;
  await phase(P, 'bo-write');
  await P[2].until((s) => s.blackout?.mine?.kept?.join() === '3,4,8', 'the poem after a restart');

  // Everyone hands in. The poems come unsigned.
  P.forEach((p, i) => { p.kept = [i, 20 + i, 60 + i]; p.write(p.kept); });
  await phase(P, 'bo-vote');
  for (const p of P) {
    assert.equal(p.state.blackout.poems.length, 6);
    assert.ok(p.state.blackout.poems.every((x) => x.by === null && x.votes === null && !x.won));
    assert.equal(p.state.blackout.poems.filter((x) => x.mine).length, 1);
  }
  // Nobody votes for themself; a vote can be changed.
  P[0].s.emit('bo-vote', { id: poemOf(P[0], P[0]).id });
  for (const id of [99, -1, '0', null, {}]) P[0].s.emit('bo-vote', { id });
  await wait(40);
  assert.equal(P[0].state.blackout.myVote, null);
  P[0].s.emit('bo-vote', { id: poemOf(P[0], P[2]).id });
  P[0].s.emit('bo-vote', { id: poemOf(P[0], P[1]).id });
  for (const p of P.slice(2)) p.s.emit('bo-vote', { id: poemOf(p, P[1]).id });
  P[1].s.emit('bo-vote', { id: poemOf(P[1], P[5]).id });
  await phase(P, 'bo-reveal');
  const score = (n) => P[0].state.players.find((x) => x.name === n).score;
  assert.deepEqual([score('Bo'), score('Flo'), score('Ann')], [5, 1, 0]);
  assert.deepEqual(P[0].state.blackout.poems.filter((x) => x.won).map((x) => x.by), ['Bo']);
  // Only the game master hands out new pages; points carry over.
  P[3].s.emit('bo-next');
  await wait(40);
  assert.equal(P[0].state.phase, 'bo-reveal');
  P[0].s.emit('bo-next');
  await phase(P, 'bo-write');
  assert.equal(score('Bo'), 5);

  // Calling time collects started pages and skips untouched ones. Only the game master can.
  P[0].write([1]);
  for (const p of P.slice(1, 4)) p.write([2, 3], false);
  await wait(60);
  P[1].s.emit('bo-close');
  await wait(40);
  assert.equal(P[0].state.phase, 'bo-write');
  P[0].s.emit('bo-close');
  await phase(P, 'bo-vote');
  assert.equal(P[0].state.blackout.poems.length, 4, 'two never started');
  // Someone votes and one leaves: the rest are enough.
  P[5].s.emit('leave');
  for (const p of P.slice(0, 5)) p.s.emit('bo-vote', { id: p.state.blackout.poems.find((x) => !x.mine).id });
  await phase(P.slice(0, 5), 'bo-reveal');

  // A removed player's poem goes with them, votes and all.
  P = await table(4);
  P.forEach((p, i) => { p.kept = [10 + i]; p.write(p.kept); });
  await phase(P, 'bo-vote');
  P[0].s.emit('bo-vote', { id: poemOf(P[0], P[3]).id });
  P[0].s.emit('boot-vote', { name: 'Di', on: true }); P[1].s.emit('boot-vote', { name: 'Di', on: true });
  await P[0].until((s) => s.blackout.poems.length === 3 && s.blackout.myVote === null, 'their poem gone');
  assert.ok(P[3].booted);
  // Back to the lobby, where someone new can join.
  P[0].s.emit('bo-close');
  await phase(P.slice(0, 3), 'bo-reveal');
  P[0].s.emit('playAgain');
  await phase(P.slice(0, 3), 'lobby');
  assert.ok((await (await phone('Hal')).call('join', { code: P[0].code })).ok);

  // If everyone else leaves mid-page, whoever's left isn't stuck.
  P = await table(3);
  P[0].write([1]);
  P[1].s.emit('leave'); P[2].s.emit('leave');
  await P[0].until((s) => s.phase === 'bo-reveal', 'finishing alone');

  console.log(`blackout works: ${Blackout.pages.length} pages from ${new Set(Blackout.pages.map((p) => p.title)).size} books, 1 to 6 players, votes, dropouts and restarts.`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
