// The anthology: sharing blackout poems, hearts, reports and taking poems out. Run: node test/anthology.test.js
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3988, API_PORT = 3987;
const STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'anthology-'));
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A stand-in for the Claude API: it can refuse, be slow, or be down.
let mode = 'ok';
const asked = [];
const api = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    asked.push(body);
    if (mode === 'down') { res.writeHead(500); return res.end('{}'); }
    if (mode === 'slow') await wait(300);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify({ ok: mode !== 'refuse' }) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
}).listen(API_PORT);

let srv;
const start = async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, STORE_DIR, ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://localhost:${API_PORT}`, MAX_POEMS_PER_ADDRESS: 30, RECONNECT_GRACE_MS: 200 }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stderr.on('data', (d) => { if (!/AI call failed/.test(d)) process.stderr.write(`[server] ${d}`); });
  await new Promise((r) => srv.stdout.once('data', r));
};
const finish = (code) => { srv?.kill(); fs.rmSync(STORE_DIR, { recursive: true, force: true }); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 60000).unref();

async function visitor(name, device = `${name}-browser-${Math.floor(Math.random() * 1e12)}`, token = `${name}-seat-${Math.floor(Math.random() * 1e12)}`) {
  const s = io(`http://localhost:${PORT}`, { forceNew: true, reconnection: false });
  const v = { name, s, device, token, state: null };
  s.on('state', (st) => { v.state = st; });
  await new Promise((r) => s.on('connect', r));
  v.call = (ev, d) => new Promise((r) => s.emit(ev, { device, ...d }, r));
  v.seat = (code) => v.call(code ? 'join' : 'create', { token, name, avatar: DOT, code, game: 'blackout' });
  v.until = async (ok, what) => { for (let t = 0; t < 200; t++) { if (v.state && ok(v.state)) return; await wait(15); } assert.fail(`never: ${what} (${name})`); };
  v.read = async (d) => { const r = await v.call('anthology', d); assert.ok(r.ok); return r; };
  v.poem = async (kept) => {
    if (!v.state) { assert.ok((await v.seat()).ok); s.emit('start', {}); } else s.emit('bo-next');
    await v.until((st) => st.phase === 'bo-write', 'writing');
    s.emit('bo-done', { done: true, kept, page: v.state.blackout.mine.id });
    await v.until((st) => st.phase === 'bo-reveal', 'a finished poem');
  };
  return v;
}

(async () => {
  await start();
  const ann = await visitor('Annabel'), reader = await visitor('Reader');
  assert.deepEqual(await reader.read(), { ok: true, total: 0, next: null, poems: [] });

  // Every player is invited, and nothing goes in unless they say so.
  await ann.poem([2, 3, 50]);
  assert.deepEqual(ann.state.blackout.share, { id: null, busy: false, initial: 'A.' });
  assert.equal((await reader.read()).total, 0);
  assert.equal((await ann.call('bo-share', { on: true, device: null })).ok, false);
  assert.ok((await ann.call('bo-share', { on: true })).ok);
  await ann.until((s) => s.blackout.share.id, 'shared');
  assert.equal((await ann.call('bo-share', { on: true })).ok, false, 'only once');
  let [poem] = (await reader.read()).poems;
  assert.deepEqual([poem.by, poem.kept, poem.hearts, poem.mine, poem.hearted], ['A.', [2, 3, 50], 0, false, false]);
  assert.ok(poem.page.lines.length && poem.page.author);

  // Nothing about who wrote it leaves the server, and Claude saw only the poem.
  const sent = JSON.stringify(await reader.read());
  const saved = fs.readFileSync(path.join(STORE_DIR, 'anthology.json'), 'utf8');
  for (const secret of ['Annabel', ann.device, ann.token]) for (const [where, text] of Object.entries({ sent, saved, asked: asked.join() })) assert.ok(!text.includes(secret), `${where} has ${secret}`);
  assert.ok(!sent.includes('owner') && !sent.includes('reports'));
  assert.equal(asked.length, 1);

  // Hearts: one per browser, can be taken back, not for your own.
  const id = poem.id;
  assert.deepEqual(await reader.call('anthology-heart', { id, on: true }), { ok: true, hearts: 1 });
  assert.deepEqual(await reader.call('anthology-heart', { id, on: true }), { ok: true, hearts: 1 });
  assert.equal((await ann.call('anthology-heart', { id, on: true })).ok, false);
  for (const bad of [null, '', {}, 'nope']) assert.equal((await reader.call('anthology-heart', { id: bad, on: true })).ok, false);
  assert.equal((await reader.call('anthology-heart', { id, on: true, device: '__proto__' })).ok, false);
  const other = await visitor('Other');
  assert.equal((await other.call('anthology-heart', { id, on: true })).hearts, 2);
  assert.equal((await other.call('anthology-heart', { id, on: false })).hearts, 1);
  assert.equal((await reader.read()).poems[0].hearted, true);

  // What Claude refuses stays out; if Claude is down, poems still go in. Everyone gets a fresh invitation each round.
  mode = 'refuse';
  await ann.poem([1]);
  const no = await ann.call('bo-share', { on: true });
  assert.ok(!no.ok && /any age/.test(no.error));
  assert.equal((await reader.read()).total, 1);
  mode = 'down';
  assert.ok((await ann.call('bo-share', { on: true })).ok);
  // Tapping twice while Claude reads doesn't add it twice, and moving on to the next page doesn't lose it.
  mode = 'slow';
  await ann.poem([4, 5]);
  const first = ann.call('bo-share', { on: true });
  assert.equal((await ann.call('bo-share', { on: true })).ok, false);
  ann.s.emit('bo-next');
  assert.ok((await first).ok);
  mode = 'ok';
  assert.equal((await reader.read()).total, 3);
  // Last round's poem can still be shared while writing the next.
  await ann.until((s) => s.phase === 'bo-write', 'the next page');
  ann.s.emit('bo-done', { done: true, kept: [7], page: ann.state.blackout.mine.id });
  await ann.until((s) => s.phase === 'bo-reveal', 'revealed');
  ann.s.emit('bo-next');
  await ann.until((s) => s.phase === 'bo-write' && s.blackout.share?.id === null, 'a second chance');
  assert.ok((await ann.call('bo-share', { on: true })).ok);

  // Newest first, or most hearts first.
  assert.deepEqual((await reader.read()).poems.map((p) => p.kept.join()), ['7', '4,5', '1', '2,3,50']);
  assert.equal((await reader.read({ sort: 'loved' })).poems[0].id, id);

  // It all survives a restart.
  srv.kill(); await wait(100); await start();
  const again = await visitor('Reader', reader.device), annNow = await visitor('Annabel', ann.device, ann.token);
  const after = (await again.read({ sort: 'loved' }));
  assert.equal(after.total, 4);
  assert.ok(after.poems[0].id === id && after.poems[0].hearts === 1 && after.poems[0].hearted);

  // Only the poet can take a poem out.
  assert.equal((await again.call('anthology-remove', { id })).ok, false);
  assert.ok((await annNow.read()).poems.every((p) => p.mine));
  assert.ok((await annNow.call('anthology-remove', { id })).ok);
  assert.equal((await again.read()).total, 3);

  // Reports: gone for the reader at once, and for everyone after three different readers.
  const target = (await again.read()).poems[0].id;
  const has = async (v) => (await v.read()).poems.some((p) => p.id === target);
  for (let i = 0; i < 3; i++) await again.call('anthology-report', { id: target });
  const [r2, r3, r4] = [await visitor('R2'), await visitor('R3'), await visitor('R4')];
  assert.deepEqual([await has(again), await has(r2)], [false, true], 'one reader reporting three times counts once');
  await r2.call('anthology-report', { id: target });
  assert.equal(await has(r4), true);
  await r3.call('anthology-report', { id: target });
  assert.deepEqual([await has(r4), await has(annNow)], [false, false]);
  assert.equal((await r4.call('anthology-heart', { id: target, on: true })).ok, false);

  // Taking it back from inside the game.
  const bo = await visitor('Bo');
  await bo.poem([3]);
  assert.ok((await bo.call('bo-share', { on: true })).ok);
  await bo.until((s) => s.blackout.share.id, 'shared');
  assert.ok((await bo.call('bo-share', { on: false })).ok);
  await bo.until((s) => s.blackout.share.id === null, 'taken out');

  // Pages of twelve, and a limit on how many one address can add.
  const one = [];
  for (let i = 0; i < 40; i++) { await bo.poem([i, i + 9]); one.push((await bo.call('bo-share', { on: true })).ok); }
  assert.ok(one[0] && !one.at(-1), 'sharing stops after a while');
  const p1 = await r4.read(), p2 = await r4.read({ from: p1.next });
  assert.deepEqual([p1.poems.length, p1.next, p2.poems.length], [12, 12, 12]);
  assert.equal(new Set([...p1.poems, ...p2.poems].map((p) => p.id)).size, 24);
  for (const from of [-5, 1e9, 'x', 1.5, null]) assert.ok((await r4.call('anthology', { from })).ok);

  console.log('The anthology works: invitations, Claude\'s check, hearts, reports, taking poems out, and restarts.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
