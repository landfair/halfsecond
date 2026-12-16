// Half Right's AI checks and challenges, played against a stand-in for the Claude API (no key, no cost).
// Run: node test/sure-ai.test.js
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3997, API_PORT = 3996;
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The stand-in: doubts "Ringo Starr" and "Sydney", and counts "Nole" as Djokovic.
let mode = 'ok';
const seen = [];
const api = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const request = JSON.parse(body), input = JSON.parse(request.messages[0].content);
    seen.push({ request, input });
    if (mode === 'down') { res.writeHead(500, { 'content-type': 'application/json' }); return res.end('{"type":"error","error":{"type":"api_error","message":"down"}}'); }
    if (mode === 'hang') return; // never answers
    if (mode === 'slow') await wait(250);
    const out = input.answers
      ? { results: input.answers.map((a) => ({ number: a.number, same: /nole|best/i.test(a.text) })) }
      : { wrong: /ringo|sydney/i.test(input.answer), suggestion: { 'Ringo Starr': 'Pete Best', Sydney: 'Canberra' }[input.answer] ?? '' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: request.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
}).listen(API_PORT);

const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, PORT, STORE_DIR: '', RECONNECT_GRACE_MS: 100, SURE_CHALLENGE_MS: 500, SURE_AI_TIMEOUT_MS: 600, ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://localhost:${API_PORT}` },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let errors = '';
srv.stderr.on('data', (d) => (errors += d));
const finish = (code) => { if (code) console.error(errors); srv.kill(); process.exit(code); };
setTimeout(() => { console.error('Timed out.'); finish(1); }, 30000).unref();

function player(name) {
  const s = io(`http://localhost:${PORT}`, { forceNew: true });
  const p = { name, s, token: name + '-tok', state: null, waiters: [] };
  s.on('state', (st) => { p.state = st; p.waiters = p.waiters.filter((w) => !(w.pred(st) && (w.res(st), true))); });
  p.until = (pred) => (p.state && pred(p.state) ? Promise.resolve(p.state) : new Promise((res) => p.waiters.push({ pred, res })));
  p.call = (ev, data) => new Promise((res) => s.emit(ev, { avatar: DOT, ...data, token: p.token }, res));
  return p;
}

(async () => {
  await new Promise((r) => srv.stdout.once('data', r));
  const P = ['Ada', 'Bob', 'Cat', 'Dan'].map(player);
  const by = (n) => P.find((p) => p.name === n);
  const all = async (pred) => { for (const p of P) await p.until(pred); };
  const points = (n) => P[0].state.players.find((p) => p.name === n).score;
  const { code } = await P[0].call('create', { name: 'Ada', game: 'sure' });
  for (const p of P.slice(1)) assert.ok((await p.call('join', { code, name: p.name })).ok);
  await P[0].until((s) => s.players.length === 4);
  assert.equal(P[0].state.sureAi, true, 'the lobby knows AI checking is on');
  P[0].s.emit('start', {});
  await all((s) => s.phase === 'sure-write');

  // --- a wrong-looking answer is doubted, privately, and holds the game until the writer decides ---
  by('Ada').s.emit('sure-question', { q: "Who was the Beatles' original drummer?", a: 'Ringo Starr' });
  by('Bob').s.emit('sure-question', { q: 'What is the capital of Australia?', a: 'Sydney' });
  by('Cat').s.emit('sure-question', { q: 'Who has the most Grand Slam singles titles?', a: 'Novak Djokovic' });
  by('Dan').s.emit('sure-question', { q: 'When did people first walk on the moon?', a: '1969' });
  await by('Ada').until((s) => s.sure.doubt === 'Pete Best');
  await by('Bob').until((s) => s.sure.doubt === 'Canberra');
  await by('Cat').until((s) => s.sure.wroteQ.Cat && s.sure.wroteQ.Dan);
  assert.equal(by('Cat').state.sure.doubt, null, 'nobody else sees the doubt');
  assert.equal(by('Cat').state.phase, 'sure-write', 'the game waits for doubted writers');
  by('Ada').s.emit('sure-question', { q: "Who was the Beatles' original drummer?", a: 'Pete Best' }); // fixes it
  await by('Ada').until((s) => s.sure.wroteQ.Ada);
  by('Bob').s.emit('sure-keep'); // insists
  await all((s) => s.phase === 'sure-answer');
  assert.ok(!JSON.stringify(seen.map((x) => x.input)).match(/Ada|Bob|Cat|Dan/), "players' names are never sent");
  assert.equal(seen[0].request.model, 'claude-haiku-5-5');

  const KEYS = { Ada: 'Pete Best', Bob: 'Sydney', Cat: 'Novak Djokovic', Dan: '1969' };
  for (let qn = 1; qn <= 4; qn++) {
    await all((s) => s.phase === 'sure-answer' && s.sure.no === qn);
    const author = by(P[0].state.sure.authorName), rest = P.filter((p) => p !== author);
    const key = KEYS[author.name];
    const bet = (p, text) => p.s.emit('sure-answer', { text, chip: p.state.sure.chips[p.name][0] });
    const before = Object.fromEntries(P.map((p) => [p.name, points(p.name)]));
    const chipsBefore = JSON.stringify(P[0].state.sure.chips);
    mode = { Ada: 'down', Bob: 'ok', Cat: 'slow', Dan: 'hang' }[author.name];
    bet(rest[0], key);
    bet(rest[1], author.name === 'Cat' ? 'Nole' : 'no idea');
    bet(rest[2], author.name === 'Cat' ? 'Federer' : 'dunno');
    await all((s) => s.phase === 'sure-judge');
    const mark = (n) => author.state.sure.toJudge.find((x) => x.name === n).right;

    if (author.name === 'Cat') {
      // The spelling match says no to "Nole"; the AI says yes. A call the author makes meanwhile is left alone.
      assert.equal(author.state.sure.marking, true);
      assert.equal(mark(rest[1].name), false);
      author.s.emit('sure-mark', { name: rest[2].name, right: true });
      await author.until((s) => !s.sure.marking);
      assert.equal(mark(rest[1].name), true, 'the AI accepts a nickname');
      assert.equal(mark(rest[2].name), true, "the author's own call stands");
      assert.equal(seen.at(-1).input.answers.length, 2, 'an exact match is not sent');
      author.s.emit('sure-mark', { name: rest[2].name, right: false });
    } else await author.until((s) => !s.sure.marking); // down or hanging: the spelling match is used
    await author.until(() => mark(rest[0].name) && !mark(rest[2].name));
    author.s.emit('sure-reveal');
    await all((s) => s.phase === 'sure-reveal');
    const after = Object.fromEntries(P.map((p) => [p.name, points(p.name)]));
    assert.equal(after[author.name], before[author.name] + 4, 'the sweet spot');
    const checkCancelled = (why) => {
      assert.equal(P[0].state.sure.last.cancelled, why);
      assert.equal(JSON.stringify(P[0].state.sure.chips), chipsBefore, 'every chip goes back');
      for (const p of rest) assert.equal(points(p.name), before[p.name], 'nobody scores');
      assert.equal(points(author.name), before[author.name] - 4, 'the writer loses N in place of the bonus');
      assert.ok(!JSON.stringify(P[0].state).includes('-tok'), "no player's secret token is shown");
    };

    if (author.name === 'Ada') { // the writer owns up
      rest[0].s.emit('sure-concede'); // only the writer can
      author.s.emit('sure-challenge'); // and the writer can't challenge
      await wait(60);
      assert.ok(!P[0].state.sure.last.cancelled && !P[0].state.sure.challenge);
      author.s.emit('sure-concede');
      await all((s) => s.sure.last.cancelled);
      checkCancelled('conceded');
      author.s.emit('sure-concede'); // twice doesn't cost twice
      await wait(60);
      checkCancelled('conceded');
    } else if (author.name === 'Bob') { // everyone else agrees
      rest[0].s.emit('sure-challenge');
      await all((s) => s.sure.challenge?.open);
      assert.equal(author.state.sure.canNext, false, 'no moving on during a challenge');
      author.s.emit('sure-next');
      author.s.emit('sure-vote', { agree: false }); // the writer has no vote
      rest[1].s.emit('sure-vote', { agree: true });
      await all((s) => s.sure.challenge.yes.length === 2);
      assert.ok(P[0].state.phase === 'sure-reveal' && P[0].state.sure.challenge.open);
      rest[2].s.emit('sure-vote', { agree: true });
      await all((s) => s.sure.last.cancelled);
      checkCancelled('challenge');
    } else if (author.name === 'Cat') { // one player says it stands
      rest[0].s.emit('sure-challenge');
      await all((s) => s.sure.challenge?.open);
      rest[1].s.emit('sure-vote', { agree: false });
      await all((s) => !s.sure.challenge.open);
      assert.equal(P[0].state.sure.challenge.refused, rest[1].name);
      assert.equal(rest[0].state.sure.canChallenge, false, 'one challenge each');
      assert.equal(rest[2].state.sure.canChallenge, true);
      assert.equal(points(author.name), after[author.name]);
    } else { // nobody answers: it lapses
      rest[0].s.emit('sure-challenge');
      await all((s) => s.sure.challenge?.open);
      await all((s) => !s.sure.challenge.open && s.sure.challenge.refused === null);
      assert.equal(points(author.name), after[author.name]);
    }
    await author.until((s) => s.sure.canNext);
    author.s.emit('sure-next');
    await all((s) => s.phase === (qn === 4 ? 'over' : 'sure-answer'));
  }
  assert.ok(errors.includes('AI check failed') && !errors.includes('no idea'), 'failures are logged, without what players typed');
  console.log('Half Right AI checks and challenges work.');
  finish(0);
})().catch((e) => { console.error(e); finish(1); });
