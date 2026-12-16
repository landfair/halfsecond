// Two people and the bot play nom de plume, against a stand-in for the Claude API: first working, then down.
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { io } = require('socket.io-client');

const PORT = 3995, AI_PORT = 3994;
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const seen = [];
let down = false;
const ai = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const input = JSON.parse(JSON.parse(body).messages[0].content);
    seen.push(input);
    res.setHeader('content-type', 'application/json');
    if (down) { res.statusCode = 500; return res.end('{"type":"error","error":{"type":"api_error","message":"down"}}'); }
    const out = input.theme ? { prompt: 'Bot prompt' } : input.mood ? { response: `bot words ${seen.length}` }
      : { id: input.responses[0].id, player: 'Player 99' }; // not a suspect: the bot must fall back to a legal guess
    res.end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } }));
  });
});

function join(name) {
  const p = { name, s: io(`http://localhost:${PORT}`), waits: [] };
  p.s.on('state', (st) => { p.st = st; p.waits = p.waits.filter(([ok, done]) => !(ok(st) && (done(), true))); });
  p.until = (ok, what) => (p.st && ok(p.st) ? null : new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error(`timed out waiting for ${what} in ${p.st?.phase}`)), 8000);
    p.waits.push([ok, () => { clearTimeout(t); done(); }]);
  }));
  p.call = (ev, data) => new Promise((done) => p.s.emit(ev, { name, avatar: DOT, token: `tok-${name}`, ...data }, done));
  return p;
}

(async () => {
  await new Promise((r) => ai.listen(AI_PORT, r));
  const server = spawn('node', [path.join(__dirname, '..', 'server.js')], { stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PORT, STORE_DIR: '', K_SERVICE: '', ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: `http://localhost:${AI_PORT}`, PLUME_BOT_MS: '20' } });
  try {
    await new Promise((r) => server.stdout.once('data', r));
    const ann = join('Annabel'), bo = join('Bogart'), people = [ann, bo];
    const { code } = await ann.call('create', { game: 'plume' });
    await ann.until((s) => s.phase === 'lobby', 'lobby');
    ann.s.emit('plume-bot', { add: true }); // too soon: one person
    await bo.call('join', { code });
    await ann.until((s) => s.players.length === 2, 'two people');
    bo.s.emit('plume-bot', { add: true }); // not the game master
    ann.s.emit('start', {}); // two isn't enough
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ann.st.players.length, 2);
    assert.equal(ann.st.phase, 'lobby');
    ann.s.emit('plume-bot', { add: true });
    await bo.until((s) => s.players.some((p) => p.bot), 'the bot');
    ann.s.emit('plume-bot', { add: true }); // only one
    ann.s.emit('makeGM', { name: 'ghostwriter' }); // and it can't be game master
    ann.s.emit('plume-bot', { add: false });
    await ann.until((s) => s.players.length === 2, 'the bot to go');
    ann.s.emit('plume-bot', { add: true });
    await ann.until((s) => s.players.length === 3, 'the bot to come back');
    assert.equal(ann.st.host.name, 'Annabel');
    ann.s.emit('start', {});

    const sent = new Set();
    const once = (key, act) => { if (!sent.has(key)) { sent.add(key); act(); } };
    let botDealt = false, botGuessed = false, botDown = false;
    for (let i = 0; i < 4000 && ann.st.phase !== 'over'; i++) {
      await new Promise((r) => setTimeout(r, 5));
      if (ann.st.phase === 'lobby') continue;
      const { roundNo, log, dealerName } = ann.st.plume;
      if (roundNo === 4 && !down) down = true; // from here on, the AI is unreachable
      if (dealerName === 'ghostwriter' && ann.st.phase === 'plume-write') botDealt = true;
      if (log.some((g) => g.guesser === 'ghostwriter')) { botGuessed = true; if (down) botDown = true; }
      for (const p of people) {
        const pl = p.st?.plume, at = `${p.name} ${p.st?.phase} ${pl?.roundNo} ${pl?.log.length}`;
        if (!pl) continue;
        if (p.st.phase === 'plume-prompts') once(at, () => p.s.emit('plume-prompt', { text: `Prompt from person ${people.indexOf(p)}` }));
        if (p.st.phase === 'plume-pick' && pl.isDealer) once(at, () => p.s.emit('plume-pick', { i: 0 }));
        if (p.st.phase === 'plume-write') once(at, () => p.s.emit('plume-answer', { text: `person ${people.indexOf(p)} in round ${pl.roundNo}` }));
        if (p.st.phase === 'plume-guess' && pl.myGuess) once(at, () => {
          const c = pl.cards.find((x) => !x.by && !x.mine);
          p.s.emit('plume-guess', { id: c.id, name: pl.suspects.find((n) => n !== p.name && !c.wrong.includes(n)) });
        });
        if (p.st.phase === 'plume-reveal' && p.st.me.isGM) once(at, () => p.s.emit('plume-next'));
      }
    }
    assert.equal(ann.st.phase, 'over', 'the game finishes');
    assert.ok(botDealt && botGuessed && botDown, `the bot dealt, guessed, and kept playing with the AI down: ${[botDealt, botGuessed, botDown]}`);
    const all = JSON.stringify(seen);
    assert.ok(!/Annabel|Bogart|tok-/.test(all), 'names and tokens are never sent');
    const guesses = seen.filter((x) => x.suspects);
    assert.ok(guesses.length && guesses.every((g) => g.responses.every((x) => Object.keys(x).sort().join() === 'id,text')), 'the bot never sees who wrote an open response');
    assert.ok(guesses.every((g) => !g.responses.some((x) => x.text.startsWith('bot words'))), "it isn't asked about its own");
    assert.ok(guesses.some((g) => g.past.length), 'it learns from finished rounds');
    people.forEach((p) => p.s.close());
    console.log(`nom de plume bot works: ${ann.st.plume.winnerName} won after ${ann.st.plume.roundNo} rounds.`);
  } finally {
    server.kill();
    ai.close();
  }
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
