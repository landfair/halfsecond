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
/** Who wrote the poem everyone's on. */
const authorNow = (P) => { const bo = P[0].state.blackout; const poem = bo.poems.find((x) => x.id === bo.judging.id); return P.find((a) => a.kept.join() === poem.kept.join()); };
/** Everyone in P judges the poem everyone's on with rule(p, author) -> [guess, heat]; waits for the next one. */
async function judgeNow(P, rule) {
  const { id } = P[0].state.blackout.judging, author = authorNow(P);
  for (const p of P) { const [guess, heat] = rule(p, author); p.s.emit('bo-judge', { id, guess, heat }); }
  await P[0].until((s) => s.phase !== 'bo-vote' || s.blackout.judging.id !== id, 'the next poem');
  return author;
}
/** The game master turns through the rest of the show; `check` looks at each page. */
async function throughShow(P, check = () => {}) {
  while (P[0].state.blackout.show) {
    const { at } = P[0].state.blackout.show;
    check(P[0].state, at);
    P[0].s.emit('bo-show', { at: at + 1 });
    for (const p of P) await p.until((s) => (s.blackout.show?.at ?? Infinity) > at, 'the next page');
  }
}
const someoneElse = (P, p, author) => P.find((x) => x !== p && x !== author).name;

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

  // Alone: no guessing, and as many pages as you like without a repeat.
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

  // Two: no guessing, both poems signed.
  let P = await table(2);
  P[0].write([0, 1]); P[1].write([2]);
  await phase(P, 'bo-reveal');
  // They're shown one at a time, and only the game master turns the pages, one per tap.
  assert.deepEqual(P[1].state.blackout.show, { at: 0, of: 2 });
  assert.equal(P[1].state.blackout.poems.length, 1, 'the next poem is still a secret');
  P[1].s.emit('bo-show', { at: 1 });
  P[0].s.emit('bo-show', { at: 2 });
  P[0].s.emit('bo-next');
  await wait(60);
  assert.deepEqual([P[1].state.phase, P[1].state.blackout.show.at], ['bo-reveal', 0]);
  P[0].s.emit('bo-show', { at: 1 }); P[0].s.emit('bo-show', { at: 1 }); // a double tap
  await P[1].until((s) => s.blackout.show?.at === 1, 'the second poem');
  await wait(60);
  assert.equal(P[1].state.blackout.show.at, 1);
  await throughShow(P);
  assert.equal(P[0].state.blackout.judged, false);
  assert.deepEqual(P[0].state.blackout.poems.map((x) => x.by).sort(), ['Ann', 'Bo']);

  // A new page takes more than half: with two players, both. Votes can be taken back.
  P = await table(2);
  const vote = (p, on = true, page = p.mine().id) => p.s.emit('bo-new-page', { page, on });
  const votes = async (p, n) => p.until((s) => s.blackout.newPage?.votes === n, `${n} votes`);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(Blackout.newPageNeeds), [1, 2, 2, 3, 3, 4]);
  assert.equal(P[0].mine().id, P[1].mine().id, 'the same page');
  const firstPage = P[0].mine().id;
  P[0].write([1, 2], false); P[1].write([3]);
  await P[0].until((s) => s.blackout.done.Bo, 'Bo’s in');
  vote(P[0]);
  await votes(P[1], 1);
  assert.deepEqual([P[0].state.blackout.newPage.mine, P[1].state.blackout.newPage.mine, P[1].state.blackout.newPage.need], [true, false, 2]);
  vote(P[0], false);
  await votes(P[1], 0);
  vote(P[0]);
  await votes(P[1], 1);
  assert.equal(P[1].mine().id, firstPage, 'not yet');
  vote(P[1]); // even though Bo's already handed in
  for (const p of P) await p.until((s) => s.phase === 'bo-write' && s.blackout.mine.id !== firstPage, 'a new page');
  assert.equal(P[0].mine().id, P[1].mine().id, 'the same new page');
  for (const p of P) assert.deepEqual([p.mine().kept, p.mine().done, p.state.blackout.newPage.votes, p.state.blackout.newPage.switched], [null, false, 0, true]);
  vote(P[0], true, firstPage); // a late vote about the last page
  P[0].s.emit('bo-done', { done: true, page: firstPage, kept: [1] });
  await wait(60);
  assert.equal(P[0].state.blackout.newPage.votes, 0);
  assert.equal(P[0].mine().done, false);

  // Six, all with the same page.
  P = await table(6);
  const late = await phone('Gil');
  assert.equal((await late.call('join', { code: P[0].code })).ok, false);
  assert.equal(new Set(P.map((p) => p.mine().id)).size, 1);
  // Nobody sees what anyone else has blacked out while they're writing.
  P[1].write([11, 13, 17, 19], false);
  await P[1].until(() => true);
  P[2].s.emit('bo-done', { done: false }); // (anything that makes the server send everyone the state)
  await wait(60);
  for (const p of P) if (p !== P[1]) { assert.ok(!JSON.stringify(p.state).includes('[11,13,17,19]')); assert.deepEqual(p.state.blackout.poems, []); }
  // What isn't a poem isn't accepted: nothing left, nothing blacked out, or nonsense.
  const total = Blackout.countWords(P[0].mine().id);
  for (const bad of [[], Array.from({ length: total }, (_, i) => i), [-1], [total], [1.5], ['1'], 'x', null, Array(9999).fill(1)]) P[0].write(bad);
  P[0].s.emit('bo-done', { done: true, page: P[0].mine().id + 1, kept: [1] }); // some other page
  await wait(60);
  assert.equal(P[0].mine().done, false);
  // Three of six isn't most of them; four is.
  const sixth = P[0].mine().id;
  for (const p of P.slice(0, 3)) vote(p);
  await votes(P[5], 3);
  assert.equal(P[5].mine().id, sixth);
  vote(P[3]);
  for (const p of P) await p.until((s) => s.blackout.mine.id !== sixth, 'a new page');
  assert.equal(new Set(P.map((p) => p.mine().id)).size, 1);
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
    const bo = p.state.blackout;
    assert.equal(bo.poems.length, 6);
    assert.ok(bo.poems.every((x) => x.by === null && x.heat === null && x.right === null && !x.won));
    assert.equal(bo.poems.filter((x) => x.mine).length, 1);
    // One poem at a time, and the choices are everyone who wrote one, but you.
    assert.deepEqual([bo.judging.at, bo.judging.of, bo.judging.my], [0, 6, null]);
    assert.deepEqual(bo.judging.poets, P.filter((x) => x !== p).map((x) => x.name).sort());
  }
  // Only a real poet (not yourself) and 1 to 5 chilis count, on the poem everyone's on.
  const { id } = P[0].state.blackout.judging;
  for (const bad of [{ guess: 'Bo', heat: 0 }, { guess: 'Bo', heat: 6 }, { guess: 'Bo', heat: 2.5 }, { guess: 'Bo', heat: '3' },
    { guess: 'Ann', heat: 3 }, { guess: 'Zed', heat: 3 }, { guess: null, heat: 3 }, { guess: 'Bo', heat: 3, id: id + 1 }]) P[0].s.emit('bo-judge', { id, ...bad });
  await wait(40);
  assert.equal(P[0].state.blackout.judging.my, null);
  // A pick can be changed, and the others see only that you're in.
  P[0].s.emit('bo-judge', { id, guess: 'Cy', heat: 2 });
  P[0].s.emit('bo-judge', { id, guess: 'Di', heat: 4 });
  await P[0].until((s) => s.blackout.judging.my?.guess === 'Di' && s.blackout.judging.my.heat === 4, 'changed pick');
  await P[1].until((s) => Object.values(s.blackout.voted).filter(Boolean).length === 1, 'one in');
  assert.equal(P[1].state.blackout.judging.my, null, 'nobody else sees Ann’s pick');
  // Everyone rates Bo's poem 5 chilis and the rest 1. Ann names every poet; Cy only Bo; the rest guess wrong.
  // (Each poet picks too, so nobody can tell; that pick doesn't count.)
  const order = [];
  while (P[0].state.phase === 'bo-vote') {
    order.push((await judgeNow(P, (p, author) => [
      p === author ? p.state.blackout.judging.poets[0] : p.name === 'Ann' || (p.name === 'Cy' && author.name === 'Bo') ? author.name : someoneElse(P, p, author),
      author.name === 'Bo' ? 5 : 1,
    ])).name);
  }
  assert.equal(new Set(order).size, 6, 'each poem once');
  await phase(P, 'bo-reveal');
  const score = (n) => P[0].state.players.find((x) => x.name === n).score;
  // Nobody's points, or who won, are out until the last poem's been shown.
  await throughShow(P, (s, at) => {
    assert.ok(s.players.every((x) => x.score === 0));
    assert.deepEqual([s.blackout.poems.length, s.blackout.poems.some((x) => x.won), s.blackout.sharpest, s.blackout.gained], [at + 1, false, [], {}]);
    assert.deepEqual(s.blackout.poems.map((x) => x.by), order.slice(0, at + 1), 'in the order they were judged');
  });
  // Bo: 5 judges × 5 chilis. Ann: 5 chilis + 5 right guesses × 2. Cy: 5 + one right guess. The rest: 5.
  assert.deepEqual(['Bo', 'Ann', 'Cy', 'Di', 'Ed', 'Flo'].map(score), [25, 15, 7, 5, 5, 5]);
  const bo = P[0].state.blackout;
  assert.deepEqual(bo.poems.filter((x) => x.won).map((x) => x.by), ['Bo']);
  assert.equal(bo.poems.find((x) => x.by === 'Bo').heat, 5);
  assert.equal(bo.poems.find((x) => x.by === 'Ann').heat, 1);
  assert.deepEqual(bo.poems.find((x) => x.by === 'Bo').right.sort(), ['Ann', 'Cy']);
  assert.deepEqual(bo.sharpest, ['Ann']);
  assert.deepEqual(bo.gained, { Bo: 25, Ann: 15, Cy: 7, Di: 5, Ed: 5, Flo: 5 });
  assert.deepEqual(bo.poems.find((x) => x.by === 'Bo').my, { guess: 'Bo', heat: 5 }, 'what Ann picked');
  // Only the game master hands out new pages; points carry over.
  P[3].s.emit('bo-next');
  await wait(40);
  assert.equal(P[0].state.phase, 'bo-reveal');
  P[0].s.emit('bo-next');
  await phase(P, 'bo-write');
  assert.equal(score('Bo'), 25);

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
  // The game master can move on without someone; only the game master.
  P[1].s.emit('bo-close');
  await wait(40);
  assert.equal(P[0].state.blackout.judging.at, 0);
  P[0].s.emit('bo-close');
  await P[0].until((s) => s.blackout.judging.at === 1, 'moved on');
  // One leaves: the rest are enough.
  P[5].s.emit('leave');
  while (P[0].state.phase === 'bo-vote') await judgeNow(P.slice(0, 5), (p) => [p.state.blackout.judging.poets[0], 3]);
  await phase(P.slice(0, 5), 'bo-reveal');

  // A removed player's poem goes with them, votes and all.
  P = await table(4);
  P.forEach((p, i) => { p.kept = [10 + i]; p.write(p.kept); });
  await phase(P, 'bo-vote');
  // Judge the first poem, then Di is removed: her poem and her picks go, and the poem everyone's on stays put.
  const first = await judgeNow(P, (p, author) => [p.state.blackout.judging.poets[0], 2]);
  const onNow = authorNow(P);
  P[0].s.emit('boot-vote', { name: 'Di', on: true }); P[1].s.emit('boot-vote', { name: 'Di', on: true });
  await P[0].until((s) => s.blackout.poems.length === 3, 'their poem gone');
  assert.ok(P[3].booted);
  if (onNow.name !== 'Di') assert.equal(authorNow(P), onNow, 'the same poem');
  assert.ok(!P[0].state.blackout.judging.poets.includes('Di'));
  void first;
  // The game master moves on through the rest; then back to the lobby, where someone new can join.
  while (P[0].state.phase === 'bo-vote') {
    const was = P[0].state.blackout.judging.at;
    P[0].s.emit('bo-close');
    await P[0].until((s) => s.phase !== 'bo-vote' || s.blackout.judging.at !== was, 'on');
  }
  await phase(P.slice(0, 3), 'bo-reveal');
  assert.ok(P[0].state.players.every((x) => x.name !== 'Di' || x.score === 0));
  P[0].s.emit('playAgain');
  await phase(P.slice(0, 3), 'lobby');
  assert.ok((await (await phone('Hal')).call('join', { code: P[0].code })).ok);

  // Someone leaving can make a majority of the votes already in.
  P = await table(4);
  const was = P[0].mine().id;
  vote(P[0]); vote(P[1]);
  await votes(P[2], 2);
  P[3].s.emit('leave');
  await P[0].until((s) => s.phase === 'bo-write' && s.blackout.mine.id !== was, 'two of three');

  // Someone removed during the show takes their poem along, and the show still ends with the points, once.
  P = await table(4);
  P.forEach((p, i) => { p.kept = [10 + i]; p.write(p.kept); });
  await phase(P, 'bo-vote');
  while (P[0].state.phase === 'bo-vote') await judgeNow(P, (p) => [p.state.blackout.judging.poets[0], 2]);
  await phase(P, 'bo-reveal');
  while (P[0].state.blackout.show.at < 3) { const { at } = P[0].state.blackout.show; P[0].s.emit('bo-show', { at: at + 1 }); await P[0].until((s) => s.blackout.show.at > at, 'on'); }
  const lastPoet = P[0].state.blackout.poems.at(-1).by;
  if (lastPoet !== 'Ann') {
    for (const p of P.filter((x) => x.name !== lastPoet).slice(0, 2)) p.s.emit('boot-vote', { name: lastPoet, on: true });
    await P[0].until((s) => !s.blackout.show, 'the end of the show');
    assert.equal(P[0].state.blackout.poems.length, 3);
  } else await throughShow(P);
  for (const p of P[0].state.players.filter((x) => x.name !== lastPoet || lastPoet === 'Ann')) assert.equal(p.score, P[0].state.blackout.gained[p.name] ?? 0, p.name);

  // If everyone else leaves mid-page, whoever's left isn't stuck.
  P = await table(3);
  P[0].write([1]);
  P[1].s.emit('leave'); P[2].s.emit('leave');
  await P[0].until((s) => s.phase === 'bo-reveal', 'finishing alone');

  console.log(`blackout works: ${Blackout.pages.length} pages from ${new Set(Blackout.pages.map((p) => p.title)).size} books, 1 to 6 players on one page, votes for a new one, guesses and chilis, dropouts and restarts.`);
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
