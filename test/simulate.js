// Plays whole games with scripted players against a live server.
// Run: npm test   (starts its own server on a spare port with short delays)
const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const { io } = require('socket.io-client');

const PORT = 3999;
const DOT = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const URL = `http://localhost:${PORT}`;
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: { ...process.env, ANTHROPIC_API_KEY: '', PORT, RECONNECT_GRACE_MS: 300, BUZZ_WINDOW_MS: 150, CIRCLE_WINDOW_MS: 150, REVEAL_MS: 40, QUESTIONS_PER_ROUND: 3, LIB_SHOW_ALL_MS: 30, LIB_FLASH_MS: 20, DIL_RESULT_MS: 40 },
  stdio: ['ignore', 'pipe', 'inherit'],
});

function player(name) {
  const s = io(URL, { forceNew: true });
  // autoNext: when this player is game master, tap Next question as soon as a question ends.
  const p = { name, s, token: name + '-token', state: null, waiters: [], autoNext: true };
  s.on('state', (st) => {
    p.state = st;
    p.waiters = p.waiters.filter((w) => !(w.pred(st) && (w.res(st), true)));
    if (p.autoNext && st.phase === 'ready' && st.me.isGM) s.emit('next');
  });
  p.until = (pred) => (p.state && pred(p.state) ? Promise.resolve(p.state) : new Promise((res) => p.waiters.push({ pred, res })));
  p.call = (ev, data) => new Promise((res) => s.emit(ev, { avatar: DOT, ...data, token: p.token }, res)); // everyone draws
  return p;
}
setTimeout(() => { console.error('Timed out: a step never happened.'); srv.kill(); process.exit(1); }, 60000).unref();
const phase = (ph) => (st) => st.phase === ph;
const score = (st, n) => st.players.find((p) => p.name === n).score;

(async () => {
  await new Promise((r) => srv.stdout.once('data', r));
  const H = player('Hal'), A = player('Ann'), B = player('Bo'), C = player('Cy'); // Hal hosts

  const { code } = await H.call('create', { name: 'Hal' });
  assert.match(code, /^[A-Z]{4}$/);
  assert.ok((await A.call('join', { code, name: 'Ann', avatar: DOT })).ok);
  assert.equal((await B.call('join', { code, name: 'ann' })).ok, false, 'duplicate name rejected');
  const gotAvatars = new Promise((r) => C.s.on('avatars', (m) => Object.keys(m).length === 4 && r(m)));
  assert.equal((await B.call('join', { code, name: 'Bo', avatar: null })).ok, false, 'a drawing is required');
  assert.equal((await B.call('join', { code, name: 'Bo', avatar: 'javascript:alert(1)' })).ok, false, 'anything but a PNG drawing is refused');
  assert.ok((await B.call('join', { code, name: 'Bo' })).ok);
  assert.ok((await C.call('join', { code: code.toLowerCase(), name: 'Cy' })).ok);
  await H.until((st) => st.players.length === 3);
  const avatars = await gotAvatars;
  assert.equal(avatars.Ann, DOT, 'drawings are shared');
  assert.equal(avatars.Bo, DOT);
  assert.ok(H.state.me.isGM && !A.state.me.isGM, 'whoever creates the room is the game master');
  assert.equal(H.state.host.name, 'Hal');
  assert.ok(!H.state.players.some((p) => p.name === 'Hal'), "the game master isn't a player");

  B.s.emit('start'); // non-GM cannot start
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(A.state.phase, 'lobby');
  H.s.emit('start');
  await A.until(phase('ready'));
  const late = player('Late');
  assert.equal((await late.call('join', { code, name: 'Late' })).ok, false, 'no joining mid-game');
  late.s.close();

  // A miss: nobody lands within 0.25 s, so nobody answers and the buzzer reopens.
  await Promise.all([A, B, C].map((p) => p.until(phase('armed'))));
  H.s.emit('buzz', { ms: 500 }); // the game master can't buzz
  A.s.emit('buzz', { ms: 900 }); B.s.emit('buzz', { ms: 100 }); C.s.emit('buzz', { ms: 751 });
  let st = await A.until((s) => s.phase === 'ready' && s.lastResult);
  assert.equal(st.lastResult.kind, 'miss');
  assert.deepEqual(st.lastResult.taps.map((r) => `${r.name} ${r.off} ${r.counts}`), ['Cy 251 false', 'Ann 400 false', 'Bo 400 false']);
  assert.ok(st.players.every((p) => p.score === 0 && p.chipsLeft === 10), 'a miss costs nothing');

  // Round 1: everyone holds the button; Bo is closest to half a second. Votes tie 1–1, a random judge (Ann or Cy) rules correct.
  await Promise.all([A, B, C].map((p) => p.until(phase('armed'))));
  const sawReveal1 = C.until(phase('reveal'));
  C.s.emit('buzz', { ms: 9000 }); // nonsense times are ignored
  B.s.emit('buzz', { ms: 510 }); A.s.emit('buzz', { ms: 650 });
  B.s.emit('buzz', { ms: 500 }); // only your first press counts
  C.s.emit('buzz', { ms: 470 });
  st = await sawReveal1; // everyone sees the math before judging
  assert.equal(st.reveal.winnerName, 'Bo');
  assert.deepEqual(st.reveal.entries.map((e) => `${e.name} ${e.ms}`), ['Bo 510', 'Cy 470', 'Ann 650']);
  st = await C.until(phase('voting'));
  assert.equal(st.buzzerName, 'Bo', 'closest to 0.5 s wins');
  assert.deepEqual(st.buzzResults.map((r) => `${r.name} ${r.off}`), ['Bo 10', 'Cy 30', 'Ann 150']);
  B.s.emit('vote', { correct: true }); // buzzer can't vote
  H.s.emit('vote', { correct: false }); // nor can the game master
  A.s.emit('vote', { correct: true }); C.s.emit('vote', { correct: false });
  st = await A.until(phase('tiebreak'));
  assert.deepEqual(st.tally, { yes: 1, no: 1 });
  await Promise.all([B, C].map((p) => p.until(phase('tiebreak'))));
  const [picked, other] = A.state.me.isTiebreaker ? [A, C] : [C, A];
  assert.ok(picked.state.me.isTiebreaker && !other.state.me.isTiebreaker && !B.state.me.isTiebreaker);
  assert.ok(!H.state.me.isTiebreaker, "the game master isn't picked");
  assert.equal(B.state.tiebreakerName, picked.name);
  B.s.emit('tiebreak', { correct: true }); // the buzzer can't settle it
  other.s.emit('tiebreak', { correct: true }); // nor can the judge who wasn't picked
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(A.state.phase, 'tiebreak');
  picked.s.emit('tiebreak', { correct: true });
  await C.until(phase('spending'));
  A.s.emit('spend', { value: 10 }); C.s.emit('spend', { value: 5 });
  st = await A.until(phase('ready')); // a correct answer ends the question
  assert.equal(score(st, 'Bo'), 7.5);
  assert.equal(st.me.chips.includes(10), false);

  // Round 2: Cy buzzes, majority says wrong: −3, no chips spent.
  await C.until(phase('armed'));
  C.s.emit('buzz', { ms: 500 });
  await A.until(phase('voting'));
  A.s.emit('vote', { correct: false }); B.s.emit('vote', { correct: false });
  st = await A.until((s) => s.phase === 'ready' && s.lastResult?.kind === 'wrong'); // the buzzer closes until the GM reopens it
  assert.equal(score(st, 'Cy'), -3);
  assert.equal(st.lastResult.kind, 'wrong');
  assert.equal(st.players.find((p) => p.name === 'Ann').chipsLeft, 9);

  // Reconnect: Cy refreshes mid-game and rejoins the same seat.
  // Hal (GM) also drops briefly: within the grace period they keep the crown.
  H.autoNext = false;
  H.s.close();
  const H2 = player('Hal'); H2.token = H.token;
  await new Promise((r) => setTimeout(r, 100));
  assert.ok((await H2.call('join', { code, avatar: undefined })).ok, 'rejoining needs no new drawing');
  assert.ok((await H2.until((s) => s.code === code)).me.isGM, 'GM survives a quick refresh');
  C.s.close();
  const C2 = player('Cy'); C2.token = C.token;
  assert.ok((await C2.call('join', { code })).ok);
  st = await C2.until((s) => s.code === code);
  assert.equal(score(st, 'Cy'), -3);

  // Bo answers correctly until Ann runs out of chips: the game ends then.
  let rounds = 0;
  while (true) {
    await B.until(phase('armed'));
    B.s.emit('buzz', { ms: 500 });
    await A.until(phase('voting'));
    A.s.emit('vote', { correct: true }); C2.s.emit('vote', { correct: true });
    await A.until(phase('spending'));
    A.s.emit('spend', { value: A.state.me.chips[0] }); C2.s.emit('spend', { value: C2.state.me.chips[0] });
    st = await A.until((s) => s.phase === 'ready' || s.phase === 'roundover');
    rounds++;
    if (st.phase === 'roundover') break;
  }
  assert.equal(rounds, 9, 'Ann had 9 chips left');
  assert.equal(st.players.find((p) => p.name === 'Ann').chipsLeft, 0);
  console.log('round 1 scores:', st.players.map((p) => `${p.name} ${p.score}`).join(', '));

  // Round 2: buzz in by drawing circles. Fresh chips; scores carry over.
  const ring = (n, wobble = 0) => Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / (n - 1), k = 1 + wobble * Math.sin(5 * a);
    return [0.5 + 0.35 * k * Math.cos(a), 0.5 + 0.35 * k * Math.sin(a)];
  });
  const line = Array.from({ length: 30 }, (_, i) => [0.2 + (0.6 * i) / 29, 0.5]); // a straight line isn't a circle
  const boAfterRound1 = score(st, 'Bo');
  B.s.emit('nextRound'); // only the game master starts round 2
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(A.state.phase, 'roundover');
  H2.s.emit('nextRound');
  st = await A.until((s) => s.round === 2);
  assert.ok(st.players.every((p) => p.chipsLeft === 10), 'fresh chips');
  assert.equal(score(st, 'Bo'), boAfterRound1, 'scores carry over');

  await Promise.all([A, B, C2].map((p) => p.until(phase('armed'))));
  const sawReveal2 = A.until(phase('reveal'));
  B.s.emit('buzz', { ms: 500 }); // round 2 wants a circle, not taps
  A.s.emit('buzz', { points: ring(80, 0.06) }); C2.s.emit('buzz', { points: line });
  B.s.emit('buzz', { points: ring(80) });
  st = await sawReveal2;
  assert.equal(st.reveal.style, 'circle', 'round 2 defaults to circles');
  assert.equal(st.reveal.winnerName, 'Bo', 'roundest circle wins');
  assert.deepEqual(st.reveal.entries.map((e) => `${e.name} ${e.counts}`), ['Bo true', 'Ann true', 'Cy false'], 'a straight line scores under the cutoff');
  assert.ok(st.reveal.entries[0].score > 99 && st.reveal.entries[0].points.length > 10);

  // Bo keeps drawing perfect circles until Ann runs out of chips again: round 2 is over.
  let rounds2 = 0;
  while (true) {
    if (rounds2) { await B.until(phase('armed')); B.s.emit('buzz', { points: ring(60) }); }
    await A.until(phase('voting'));
    A.s.emit('vote', { correct: true }); C2.s.emit('vote', { correct: true });
    await A.until(phase('spending'));
    A.s.emit('spend', { value: A.state.me.chips[0] }); C2.s.emit('spend', { value: C2.state.me.chips[0] });
    st = await A.until((s) => s.phase === 'ready' || s.phase === 'roundover');
    rounds2++;
    if (st.phase === 'roundover') break;
  }
  assert.equal(rounds2, 10, 'Ann spent all 10 fresh chips');

  // Round 3 (classic by default): Bo buzzes first every time until Ann is out of chips: game over.
  H2.s.emit('nextRound');
  st = await A.until((s) => s.round === 3);
  assert.equal(st.style, 'classic');
  let rounds3 = 0;
  while (true) {
    await B.until(phase('armed'));
    B.s.emit('buzz', {});
    await A.until(phase('voting'));
    A.s.emit('vote', { correct: true }); C2.s.emit('vote', { correct: true });
    await A.until(phase('spending'));
    A.s.emit('spend', { value: A.state.me.chips[0] }); C2.s.emit('spend', { value: C2.state.me.chips[0] });
    st = await A.until((s) => s.phase === 'ready' || s.phase === 'over');
    rounds3++;
    if (st.phase === 'over') break;
  }
  assert.equal(rounds3, 10, 'the game ends after round 3');
  console.log('final scores:', st.players.map((p) => `${p.name} ${p.score}`).join(', '));

  // Play again resets everything.
  H2.s.emit('playAgain');
  st = await B.until(phase('lobby'));
  assert.ok(st.players.every((p) => p.score === 0 && p.chipsLeft === 10));

  // A player gone longer than the grace period stops holding up votes, and the GM role moves on.
  H2.s.emit('start');
  await B.until(phase('ready'));
  C2.s.close();
  await B.until(phase('armed'));
  B.s.emit('buzz', { ms: 500 });
  await A.until(phase('voting'));
  A.s.emit('vote', { correct: false });
  st = await A.until((s) => s.phase === 'ready' && s.lastResult);
  assert.equal(st.lastResult.no, 1, 'resolved without the departed player');
  H2.s.close();
  st = await A.until((s) => s.me.isGM);
  assert.ok(!st.players.some((p) => p.name === 'Ann'), 'the new game master stops playing');
  console.log('GM passed to Ann after Hal left.');
  [A, B].forEach((p) => p.s.close());

  // Bad sport: with four players, Zed keeps voting Wrong while the majority says Correct.
  const [V, W, X, Y, Z] = ['Vic', 'Wes', 'Xan', 'Yu', 'Zed'].map(player); // Vic hosts
  const code2 = (await V.call('create', { name: 'Vic' })).code;
  for (const p of [W, X, Y, Z]) assert.ok((await p.call('join', { code: code2, name: p.name })).ok);
  await V.until((s) => s.players.length === 4);
  V.s.emit('start');
  const round = async (buzzer, votes, spend = (p) => p.state.me.chips[0]) => {
    await buzzer.until(phase('armed'));
    buzzer.s.emit('buzz', { ms: 500 });
    const judges = [W, X, Y, Z].filter((p) => p !== buzzer);
    await Promise.all(judges.map((p) => p.until(phase('voting'))));
    judges.forEach((p) => p.s.emit('vote', { correct: votes[p.name] ?? true }));
    await Promise.all(judges.map((p) => p.until(phase('spending'))));
    judges.forEach((p) => p.s.emit('spend', { value: spend(p) }));
    return W.until((s) => s.phase === 'ready' && s.lastResult);
  };
  st = await round(Z, {}, (p) => p.state.me.chips.at(-1)); // Zed earns (10+10+10)/3 = 10
  assert.equal(score(st, 'Zed'), 10);
  const strikes = (s) => s.players.find((p) => p.name === 'Zed').badVotes;
  for (let i = 1; i <= 5; i++) {
    st = await round(X, { Zed: false });
    if (i < 5) assert.equal(strikes(st), i);
    if (i === 3) assert.deepEqual(st.notes, [{ kind: 'warning', name: 'Zed', left: 2 }]);
    else if (i < 5) assert.deepEqual(st.notes, []);
  }
  assert.deepEqual(st.notes, [{ kind: 'penalty', name: 'Zed', lost: 5 }]);
  assert.equal(score(st, 'Zed'), 5, 'lost half');
  assert.equal(strikes(st), 0, 'count starts over');
  console.log('Bad sport: warned at 3, halved at 5 (Zed 10 -> 5).');
  [V, W, X, Y, Z].forEach((p) => p.s.close());

  // Next question and Void, with nobody tapping Next automatically.
  const [P, Q, R, S, T] = ['Pat', 'Quin', 'Rae', 'Sol', 'Tia'].map((n) => Object.assign(player(n), { autoNext: false })); // Pat hosts
  const code3 = (await P.call('create', { name: 'Pat' })).code;
  for (const p of [Q, R, S, T]) assert.ok((await p.call('join', { code: code3, name: p.name })).ok);
  await P.until((s) => s.players.length === 4);
  assert.equal(P.state.host.name, 'Pat');
  P.s.emit('start', { style: 'classic' }); // this game buzzes the classic way: first buzz wins
  st = await Q.until(phase('ready'));
  assert.equal(st.style, 'classic');
  Q.s.emit('next'); // only the game master opens the buzzer
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(Q.state.phase, 'ready');
  P.s.emit('next');
  await Q.until(phase('armed'));

  // Quin buzzes before the question was read (Rae a moment later); the game master voids it.
  Q.s.emit('buzz', {}); R.s.emit('buzz', {});
  st = await P.until(phase('voting'));
  assert.equal(st.buzzerName, 'Quin', 'classic: the first buzz wins outright, no reveal');
  R.s.emit('void'); // only the game master can void
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(P.state.phase, 'voting');
  P.s.emit('void');
  st = await Q.until(phase('ready'));
  assert.equal(st.lastResult.kind, 'void');

  // A void during chip spending changes nothing, not even Sol's bad-sport strike.
  P.s.emit('next');
  await Q.until(phase('armed'));
  Q.s.emit('buzz', { ms: 500 });
  await P.until(phase('voting'));
  T.s.emit('vote', { correct: true }); R.s.emit('vote', { correct: true }); S.s.emit('vote', { correct: false });
  await P.until(phase('spending'));
  R.s.emit('spend', { value: 10 });
  await new Promise((r) => setTimeout(r, 100));
  P.s.emit('void');
  st = await S.until(phase('ready'));
  assert.ok(st.players.every((p) => p.score === 0 && p.chipsLeft === 10 && p.badVotes === 0), 'a void leaves no trace');

  // After a wrong answer the buzzer stays closed until the GM opens it; the GM can also close it early.
  P.s.emit('next');
  await Q.until(phase('armed'));
  Q.s.emit('buzz', { ms: 500 });
  await P.until(phase('voting'));
  [R, S, T].forEach((p) => p.s.emit('vote', { correct: false }));
  st = await Q.until((s) => s.phase === 'ready' && s.lastResult?.kind === 'wrong');
  assert.equal(score(st, 'Quin'), -3);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(Q.state.phase, 'ready', 'the buzzer never opens by itself');
  P.s.emit('next');
  st = await Q.until(phase('armed'));
  P.s.emit('void');
  st = await Q.until(phase('ready'));
  assert.equal(st.lastResult.kind, 'void');
  console.log('Next question and Void work.');
  [P, Q, R, S, T].forEach((p) => p.s.close());

  // A big screen opens the room; the first phone in is game master; the screen sees everything but plays nothing.
  const screen = io(URL, { forceNew: true });
  const screenStates = [];
  let screenAvatars = {};
  screen.on('state', (v) => screenStates.push(v));
  screen.on('avatars', (m) => (screenAvatars = m));
  const { code: code4 } = await new Promise((r) => screen.emit('host-screen', {}, r));
  assert.match(code4, /^[A-Z]{4}$/);
  const [K, L, M] = ['Kai', 'Lu', 'Mo'].map(player);
  for (const p of [K, L, M]) assert.ok((await p.call('join', { code: code4, name: p.name })).ok);
  st = await K.until((s) => s.players.length === 2);
  assert.ok(st.me.isGM, 'first phone in becomes game master');
  await new Promise((r) => setTimeout(r, 100));
  let view = screenStates.at(-1);
  assert.equal(view.me, null, 'the screen has no seat');
  assert.equal(view.host.name, 'Kai');
  assert.deepEqual(view.players.map((p) => p.name), ['Lu', 'Mo']);
  assert.equal(screenAvatars.Mo, DOT, 'the screen gets the drawings');
  L.s.emit('makeGM', { name: 'Mo' }); // only the game master can hand it over
  K.s.emit('makeGM', { name: 'Lu' });
  st = await L.until((s) => s.me.isGM);
  assert.ok(!st.players.some((p) => p.name === 'Lu') && st.players.some((p) => p.name === 'Kai'), 'Kai plays now, Lu hosts');
  const screenBuzz = new Promise((r) => screen.on('state', (v) => v.phase === 'voting' && r(v)));
  L.s.emit('start', { style: 'classic' });
  await K.until(phase('armed'));
  screen.emit('buzz', {}); // the screen can't buzz
  M.s.emit('buzz', {});
  view = await screenBuzz;
  assert.equal(view.buzzerName, 'Mo', 'the screen shows who got in');
  // A second screen can watch the same game, and a refreshed screen rejoins by code.
  const screen2 = io(URL, { forceNew: true });
  assert.ok((await new Promise((r) => screen2.emit('watch', { code: code4 }, r))).ok);
  assert.equal((await new Promise((r) => screen2.emit('watch', { code: 'ZZZZ' }, r))).ok, false);
  // EWP mode: only the big screen or the game master can switch the whole game's look.
  M.s.emit('setTheme', { theme: 'ewp' }); // a player can't
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(M.state.theme, 'fun');
  screen.emit('setTheme', { theme: 'ewp' });
  st = await M.until((s) => s.theme === 'ewp');
  L.s.emit('setTheme', { theme: 'fun' }); // Lu is game master now
  st = await M.until((s) => s.theme === 'fun');
  console.log('Big screen works.');
  [screen, screen2, K, L, M].forEach((p) => (p.s ?? p).close());

  // "Value before" scoring: everyone prices the question before the buzzer opens.
  const [N, O, Q2, R2] = ['Nia', 'Oz', 'Quy', 'Rex'].map((n) => Object.assign(player(n), { autoNext: false })); // Nia hosts
  const code5 = (await N.call('create', { name: 'Nia' })).code;
  for (const p of [O, Q2, R2]) assert.ok((await p.call('join', { code: code5, name: p.name })).ok);
  await N.until((s) => s.players.length === 3);
  N.s.emit('start', { style: 'classic', scoring: 'before' });
  st = await O.until(phase('ready'));
  assert.equal(st.scoring, 'before');
  N.s.emit('next'); // can't open before the question has a value
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(O.state.phase, 'ready');
  // Pricing can be cancelled without using anyone's chip.
  N.s.emit('price');
  await O.until(phase('pricing'));
  O.s.emit('spend', { value: 10 });
  await new Promise((r) => setTimeout(r, 50));
  N.s.emit('void');
  st = await O.until(phase('ready'));
  assert.equal(st.me.chips.length, 10, 'a cancelled pricing uses no chips');
  // Price it for real: 2, 4, 6 -> worth 4.
  N.s.emit('price');
  await O.until(phase('pricing'));
  N.s.emit('spend', { value: 5 }); // the game master has no chips to spend
  O.s.emit('spend', { value: 2 }); Q2.s.emit('spend', { value: 4 }); R2.s.emit('spend', { value: 6 });
  st = await O.until((s) => s.phase === 'ready' && s.questionValue !== null);
  assert.equal(st.questionValue, 4);
  assert.equal(st.lastResult.kind, 'priced');
  assert.ok(st.players.every((p) => p.chipsLeft === 9), 'everyone spent one chip');
  // Oz buzzes and is wrong: -3, the question keeps its value.
  N.s.emit('next');
  await O.until(phase('armed'));
  O.s.emit('buzz', {});
  await N.until(phase('voting'));
  Q2.s.emit('vote', { correct: false }); R2.s.emit('vote', { correct: false });
  st = await N.until((s) => s.phase === 'ready' && s.lastResult?.kind === 'wrong');
  assert.equal(st.questionValue, 4, 'a wrong answer keeps the value');
  assert.equal(score(st, 'Oz'), -3);
  // Reopen the same question: Quy gets it right and earns its value at once.
  N.s.emit('next');
  await O.until(phase('armed'));
  Q2.s.emit('buzz', {});
  await N.until(phase('voting'));
  O.s.emit('vote', { correct: true }); R2.s.emit('vote', { correct: true });
  st = await N.until((s) => s.phase === 'ready' && s.lastResult?.kind === 'correct');
  assert.equal(score(st, 'Quy'), 4);
  assert.equal(st.questionValue, null, 'the next question needs a new value');
  assert.ok(st.players.every((p) => p.chipsLeft === 9), 'no chips spent after a right answer');
  // Everyone spends a chip per question, so after 9 more questions the round is over.
  for (let q = 0; q < 9; q++) {
    N.s.emit('price');
    await O.until(phase('pricing'));
    for (const p of [O, Q2, R2]) p.s.emit('spend', { value: p.state.me.chips[0] });
    await O.until((s) => s.phase === 'ready' && s.questionValue !== null);
    N.s.emit('next');
    await O.until(phase('armed'));
    R2.s.emit('buzz', {});
    await N.until(phase('voting'));
    O.s.emit('vote', { correct: true }); Q2.s.emit('vote', { correct: true });
    st = await N.until((s) => (s.phase === 'ready' && s.lastResult?.kind === 'correct') || s.phase === 'roundover');
  }
  assert.equal(st.phase, 'roundover', 'everyone ran out together');
  assert.ok(st.players.every((p) => p.chipsLeft === 0));
  console.log('Value-before scoring works.');
  [N, O, Q2, R2].forEach((p) => p.s.close());

  // "Climbing" and "Same value" scoring: no chips; rounds are a fixed number of questions (3 in this test).
  const noChipGame = async (scoring, extra = {}) => {
    const [G, X, Y, Z] = ['Gia', 'Xu', 'Yas', 'Zo'].map((n) => Object.assign(player(n + scoring), { autoNext: false })); // Gia hosts
    const c = (await G.call('create', { name: G.name })).code;
    for (const p of [X, Y, Z]) assert.ok((await p.call('join', { code: c, name: p.name })).ok);
    await G.until((s) => s.players.length === 3);
    G.s.emit('start', { style: 'classic', scoring, ...extra });
    await X.until(phase('ready'));
    const ask = async (buzzer, right, fresh = false) => {
      G.s.emit('next', fresh ? { fresh: true } : {});
      await X.until(phase('armed'));
      buzzer.s.emit('buzz', {});
      await G.until(phase('voting'));
      [X, Y, Z].filter((p) => p !== buzzer).forEach((p) => p.s.emit('vote', { correct: right }));
      return G.until((s) => (s.phase === 'ready' && s.lastResult?.kind === (right ? 'correct' : 'wrong')) || s.phase === 'roundover');
    };
    return { G, X, Y, Z, ask, close: () => [G, X, Y, Z].forEach((p) => p.s.close()) };
  };
  const pts = (st, p) => score(st, p.name);

  const climb = await noChipGame('climb');
  st = await climb.ask(climb.X, true); // question 1: +1
  assert.equal(st.questionNo, 1);
  assert.equal(pts(st, climb.X), 1);
  st = await climb.ask(climb.Y, false); // question 2: Yas is wrong, -3; it stays worth 2
  assert.equal(st.questionValue, 2);
  st = await climb.ask(climb.Z, true); // reopened: Zo gets question 2 for 2 points
  assert.equal(pts(st, climb.Z), 2);
  assert.equal(st.questionNo, 2, 'reopening is the same question');
  st = await climb.ask(climb.X, true); // question 3: +3, and the round (3 questions) is over
  assert.equal(st.phase, 'roundover');
  assert.equal(pts(st, climb.X), 4);
  assert.equal(pts(st, climb.Y), -3);
  assert.ok(st.players.every((p) => p.chipsLeft === 10), 'no chips used');
  climb.G.s.emit('nextRound', { style: 'classic' });
  st = await climb.X.until((s) => s.round === 2);
  assert.equal(st.nextValue, 1, 'climbing starts over each round');
  climb.close();

  const flat = await noChipGame('flat', { flatValue: 7 });
  st = await flat.ask(flat.Y, true);
  assert.equal(pts(st, flat.Y), 7);
  st = await flat.ask(flat.Z, false); // question 2 nobody gets…
  st = await flat.ask(flat.X, true, true); // …so skip to question 3: worth 7 too, and the round ends
  assert.equal(pts(st, flat.X), 7);
  assert.equal(st.phase, 'roundover');
  flat.close();
  console.log('Same value and Climbing work.');

  // Library / Dictionary: fake answers, find the real one; the game master rotates; one round per player.
  const [LA, LB, LC, LD] = ['Lia', 'Lev', 'Lux', 'Lou'].map((n) => Object.assign(player(n), { autoNext: false }));
  const libCode = (await LA.call('create', { name: 'Lia', game: 'library' })).code;
  for (const p of [LB, LC, LD]) assert.ok((await p.call('join', { code: libCode, name: p.name })).ok);
  st = await LA.until((s) => s.players.length === 4);
  assert.equal(st.game, 'library');
  assert.ok(st.players.some((p) => p.name === 'Lia' && p.isGM), 'in Library the game master is listed and plays');
  LA.s.emit('start', {});
  st = await LB.until(phase('prompt'));
  assert.equal(st.lib.rounds, 4);
  LB.s.emit('lib-prompt', { prompt: 'nope', answer: 'nope' }); // only the game master writes the prompt
  LA.s.emit('lib-prompt', { prompt: 'Flibbertigibbet', answer: 'A frivolous, flighty person' });
  st = await LB.until(phase('writing'));
  assert.equal(st.lib.prompt, 'Flibbertigibbet');
  assert.equal(st.lib.key, undefined, "players never see the real answer early");
  LB.s.emit('lib-write', { text: 'A small songbird' });
  LC.s.emit('lib-write', { text: 'a frivolous flighty person!' }); // wrote the real answer by accident
  LD.s.emit('lib-write', { text: 'A spinning toy' });
  const showing = await LB.until(phase('showing'));
  assert.equal(showing.lib.entries.length, 3, "the duplicate of the real answer isn't shown");
  assert.ok(showing.lib.entries.every((e) => e.author === undefined && e.isKey === undefined), 'no authors or key before the reveal');
  st = await LB.until(phase('guessing'));
  const entriesOf = (p) => p.state.lib.entries;
  const keyId = LA.state.lib.entries.find((e) => e.isKey).id; // only the game master's phone knows
  const loursId = entriesOf(LD).find((e) => e.mine).id;
  LB.s.emit('lib-guess', { id: entriesOf(LB).find((e) => e.mine).id }); // can't pick your own
  LC.s.emit('lib-guess', { id: keyId }); // Lux already knows it: sits out
  LB.s.emit('lib-guess', { id: loursId }); // fooled by Lou
  LD.s.emit('lib-guess', { id: keyId }); // found it
  st = await LA.until(phase('reveal'));
  const libScore = (n) => st.players.find((p) => p.name === n).score;
  assert.equal(libScore('Lou'), 3, '+2 found it, +1 fooled Lev');
  assert.equal(libScore('Lux'), 2, 'wrote the real answer');
  assert.equal(libScore('Lev'), 0);
  assert.equal(libScore('Lia'), 0, 'somebody found it, so no stumper bonus');
  assert.ok(st.lib.entries.find((e) => e.isKey).author === 'Lia');
  LB.s.emit('lib-fav', { id: loursId });
  LD.s.emit('lib-fav', { id: loursId }); // not your own
  await new Promise((r) => setTimeout(r, 50));
  LA.s.emit('lib-continue');
  st = await LB.until((s) => s.phase === 'prompt' && s.lib.roundNo === 2);
  assert.ok(st.players.find((p) => p.name === 'Lev').isGM, 'the game master role moves to the next player');
  assert.equal(st.players.find((p) => p.name === 'Lou').likes, 1);
  // Round 2: nobody finds it -> the game master (Lev) gets +3.
  LB.s.emit('lib-prompt', { prompt: 'Quidnunc', answer: 'A gossip' });
  await LA.until(phase('writing'));
  for (const p of [LA, LC, LD]) p.s.emit('lib-write', { text: `${p.name}'s guess at a meaning` });
  await LA.until(phase('guessing'));
  const key2 = LB.state.lib.entries.find((e) => e.isKey).id; // Lev is game master: their phone knows
  for (const p of [LA, LC, LD]) p.s.emit('lib-guess', { id: entriesOf(p).find((e) => !e.mine && e.id !== key2).id }); // everyone picks a fake
  st = await LB.until(phase('reveal'));
  assert.equal(st.lib.results.stumped, true);
  assert.equal(st.players.find((p) => p.name === 'Lev').score, 3);
  // Rounds 3 and 4, moved along by the game master; then the game is over.
  let lastAsker = LB;
  for (const asker of [LC, LD]) {
    lastAsker.s.emit('lib-continue');
    await asker.until((s) => s.phase === 'prompt' && s.me.isGM);
    asker.s.emit('lib-prompt', { prompt: 'P', answer: 'A' });
    await asker.until(phase('writing'));
    asker.s.emit('lib-continue'); // don't wait for writers
    await asker.until(phase('showing'));
    asker.s.emit('lib-continue'); // skip the slideshow
    await asker.until(phase('guessing'));
    asker.s.emit('lib-continue'); // reveal now
    await asker.until(phase('reveal'));
    lastAsker = asker; // whoever is game master moves on next
  }
  LD.s.emit('lib-continue');
  st = await LA.until(phase('over'));
  console.log('Library works:', st.players.map((p) => `${p.name} ${p.score}${p.likes ? ' ❤️' + p.likes : ''}`).join(', '));
  [LA, LB, LC, LD].forEach((p) => p.s.close());

  // Anthill: 2–4 players, turns, hands, and every block accounted for until the game ends.
  const playAnthill = async (names) => {
    const ps = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const c = (await ps[0].call('create', { name: names[0], game: 'anthill' })).code;
    for (const p of ps.slice(1)) assert.ok((await p.call('join', { code: c, name: p.name })).ok);
    return { ps, code: c };
  };
  const { ps: AP, code: antCode } = await playAnthill(['Ana', 'Ben', 'Cal', 'Dot']);
  const fifth = player('Eve');
  assert.equal((await fifth.call('join', { code: antCode, name: 'Eve' })).ok, false, 'Anthill is for at most 4 players');
  fifth.s.close();
  AP.forEach((p) => p.s.close()); // that table was just for the cap

  const { ps: AT } = await playAnthill(['Ari', 'Bea']);
  await AT[0].until((s) => s.players.length === 2);
  AT[0].s.emit('start', {});
  st = await AT[1].until(phase('turn'));
  await AT[0].until(phase('turn')); // both phones have the game before anyone moves
  assert.equal(st.ant.myHand.length, 7, 'two players get 7 blocks each');
  assert.equal(st.ant.bag, 60 - 14);
  const total = (s) => s.ant.bag + s.players.reduce((n, p) => n + p.handCount, 0)
    + s.ant.board.reduce((n, stack) => n + stack.length, 0)
    + Object.values(s.ant.scored).flat().reduce((n, g) => n + g.size, 0);
  assert.equal(total(st), 60);
  // Someone not on turn can't place.
  const waiting = AT.find((p) => !p.state.ant.myTurn);
  waiting.s.emit('ant-place', { slot: 0, x: 0, y: 0 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(AT[0].state.ant.board.flat().length, 0);
  let moves = 0;
  for (;;) {
    const s0 = AT[0].state;
    if (s0.phase === 'over') break;
    if (s0.phase === 'choose') {
      const chooser = AT.find((p) => p.state.ant.choose?.mine);
      chooser.s.emit('ant-choose', { option: 0 });
    } else {
      const mover = AT.find((p) => p.state.ant.myTurn);
      const spots = mover.state.ant.legal;
      const [x, y] = spots[Math.floor(Math.random() * spots.length)];
      mover.s.emit('ant-place', { slot: Math.floor(Math.random() * mover.state.ant.myHand.length), x, y });
    }
    const sig = (s) => JSON.stringify(s.ant.board) + s.phase + s.ant.turnName + s.ant.bag;
    const before = sig(s0);
    st = await AT[0].until((s) => sig(s) !== before);
    await AT[1].until((s) => sig(s) === sig(st)); // both phones have the same update
    assert.equal(total(st), 60, 'no block lost or duplicated');
    assert.ok(st.ant.board.every((stack) => stack.length <= 3), 'never more than 3 high');
    moves++;
    assert.ok(moves < 200, 'the game ends');
  }
  const scoredPoints = Object.fromEntries(Object.entries(st.ant.scored).map(([n, g]) => [n, g.reduce((t, x) => t + x.points, 0)]));
  for (const p of st.players) assert.equal(p.score, scoredPoints[p.name], 'scores match the scored groups');
  console.log(`Anthill works: ${moves} moves, ${st.ant.instant ? `${st.ant.winner} won with three greens` : st.players.map((p) => `${p.name} ${p.score}`).join(', ')}.`);
  AT.forEach((p) => p.s.close());

  // Anthill team mode: everyone's points go in one pot; reach the target before the blocks run out.
  // Three connected greens lose, and a contested green is the placer's own call.
  const antTeamGame = async (names, level) => {
    const { ps } = await playAnthill(names);
    await ps[0].until((s) => s.players.length === names.length);
    ps[0].s.emit('start', { mode: 'team', level });
    let s1 = await ps[0].until(phase('turn'));
    for (const p of ps) await p.until((s) => s.phase === 'turn' && s.ant);
    assert.deepEqual([s1.ant.mode, s1.ant.target, s1.ant.pot], ['team', { easy: 35, normal: 45, hard: 55 }[level], 0]);
    let n = 0;
    while (s1.phase !== 'over') {
      const sig = (s) => JSON.stringify(s.ant.board) + s.phase + s.ant.turnName + s.ant.bag;
      const before = sig(s1);
      if (s1.phase === 'choose') {
        const chooser = ps.find((p) => p.state.ant.choose?.mine);
        assert.equal(chooser.name, s1.ant.turnName, 'in the team game, the placer picks');
        chooser.s.emit('ant-choose', { option: 0 });
      } else {
        const mover = ps.find((p) => p.state.ant.myTurn);
        const spots = mover.state.ant.legal;
        const [x, y] = spots[Math.floor(Math.random() * spots.length)];
        mover.s.emit('ant-place', { slot: Math.floor(Math.random() * mover.state.ant.myHand.length), x, y });
      }
      s1 = await ps[0].until((s) => sig(s) !== before);
      for (const p of ps) await p.until((s) => sig(s) === sig(s1)); // every phone has the update
      assert.equal(s1.ant.pot, s1.players.reduce((t, p) => t + p.score, 0), 'the pot is everyone together');
      if (s1.phase !== 'over') assert.ok(s1.ant.pot < s1.ant.target, 'reaching the target ends the game at once');
      assert.ok(++n < 200);
    }
    const a = s1.ant;
    if (a.result === 'won') assert.ok(a.pot >= a.target);
    else if (a.result === 'lost') assert.ok(a.pot < a.target && (a.bag === 0 || !a.legal.length));
    else assert.equal(a.result, 'greens');
    assert.equal(a.winner, null, 'no single winner in the team game');
    ps.forEach((p) => p.s.close());
    return a.result;
  };
  const antTeamResults = [];
  for (const [names, level] of [[['Ida', 'Ian'], 'easy'], [['Jo', 'Jay', 'Jen'], 'normal'], [['Kai', 'Kim', 'Kit', 'Kat'], 'easy']]) antTeamResults.push(await antTeamGame(names, level));
  console.log(`Anthill team mode works: ${antTeamResults.join(', ')}.`);

  // Prisoner's Dilemma: 2 to 8 players, a secret 5–11 rounds. With two, the standard table; with more,
  // everyone cooperating is 3 each, a lone defector 5, several 2, everyone 1, and cooperators 0 once anyone defects.
  const dilPts = (picks) => {
    const v = Object.values(picks), n = v.length, d = v.filter((c) => c === 'D').length;
    const pts = d === 0 ? 3 : d === n ? 1 : d === 1 ? 5 : 2;
    return Object.fromEntries(Object.entries(picks).map(([k, c]) => [k, c === 'D' || d === 0 ? pts : 0]));
  };
  const dilGame = async (names, { dropAfter } = {}) => {
    const P = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const dc = (await P[0].call('create', { name: names[0], game: 'dilemma' })).code;
    for (const p of P.slice(1)) assert.ok((await p.call('join', { code: dc, name: p.name })).ok);
    await P[0].until((s) => s.players.length === names.length);
    P[0].s.emit('start', {});
    let s1 = await P[0].until(phase('choosing'));
    const expect = Object.fromEntries(names.map((n) => [n, 0]));
    let played = 0, here = P;
    while (s1.phase !== 'over') {
      assert.equal(s1.dil.rounds, null, 'the number of rounds stays secret');
      if (played === dropAfter) { // someone leaves: the rest go on without them
        const gone = here.at(-1);
        gone.s.emit('leave');
        here = here.slice(0, -1);
        await P[0].until((s) => !s.players.find((x) => x.name === gone.name)?.connected);
      }
      const picks = Object.fromEntries(here.map((p) => [p.name, Math.random() < 0.5 ? 'C' : 'D']));
      const a = picks[names[0]];
      P[0].s.emit('dil-pick', { choice: a === 'C' ? 'D' : 'C' }); // change of mind…
      P[0].s.emit('dil-pick', { choice: a }); // …only the final choice counts
      await P[0].until((s) => s.dil.myPick === a);
      for (const p of here.slice(1)) p.s.emit('dil-pick', { choice: picks[p.name] });
      const round = s1.dil.round;
      s1 = await P[0].until((s) => s.phase === 'result' && s.dil.history.length === round);
      const pts = dilPts(picks);
      for (const n in pts) expect[n] += pts[n];
      assert.deepEqual(s1.dil.history.at(-1).picks, picks);
      assert.deepEqual(s1.dil.history.at(-1).points, pts);
      played++;
      s1 = await P[0].until((s) => s.phase === 'over' || (s.phase === 'choosing' && s.dil.round === round + 1));
    }
    assert.ok(played >= 5 && played <= 11, `5–11 rounds (got ${played})`);
    assert.equal(s1.dil.rounds, played, 'revealed at the end');
    for (const p of s1.players) assert.equal(p.score, expect[p.name]);
    P.forEach((p) => p.s.close());
    return played;
  };
  // Two is the classic; a ninth can't join a game of eight.
  const lengths = [];
  for (let g = 0; g < 2; g++) lengths.push(await dilGame(['Pia', 'Pax']));
  lengths.push(await dilGame(['Pia', 'Pax', 'Pip']));
  lengths.push(await dilGame(['Ola', 'Oz', 'Ova', 'Oak', 'Oro'], { dropAfter: 2 }));
  {
    const eight = ['Ra', 'Rb', 'Rc', 'Rd', 'Re', 'Rf', 'Rg', 'Rh'].map((n) => player(n));
    const rc = (await eight[0].call('create', { name: 'Ra', game: 'dilemma' })).code;
    for (const p of eight.slice(1)) assert.ok((await p.call('join', { code: rc, name: p.name })).ok);
    const ninth = player('Ri');
    assert.equal((await ninth.call('join', { code: rc, name: 'Ri' })).ok, false, 'eight at most');
    [...eight, ninth].forEach((p) => p.s.close());
  }
  console.log(`Prisoner's Dilemma works: 2, 2, 3 and 5 players (one leaving), games of ${lengths.join(', ')} rounds.`);

  // Any Four: Connect Four where everyone plays every color; the board and palette grow with the players.
  const fourGame = async (names, mode) => {
    const ps = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const fc = (await ps[0].call('create', { name: names[0], game: 'four' })).code;
    for (const p of ps.slice(1)) assert.ok((await p.call('join', { code: fc, name: p.name })).ok);
    await ps[0].until((s) => s.players.length === names.length);
    ps[0].s.emit('start', { mode });
    for (const p of ps) await p.until(phase('turn'));
    return { ps, code: fc };
  };
  const drop = async (ps, col, color) => {
    const mover = ps.find((p) => p.state.four.myTurn);
    const id = mover.state.four.moveId;
    mover.s.emit('four-drop', { col, color });
    for (const p of ps) await p.until((s) => s.four.moveId === id + 1);
    return mover;
  };
  // Two players, two colors, 7×6. Moves by mixed players; whoever drops the disc that completes a line scores it.
  let { ps: F2 } = await fourGame(['Fay', 'Fox']);
  st = F2[0].state;
  assert.deepEqual([st.four.cols.length, st.four.rows, st.four.colors], [7, 6, ['red', 'yellow']]);
  assert.equal(F2.filter((p) => p.state.four.myTurn).length, 1, 'one player at a time');
  const idle = F2.find((p) => !p.state.four.myTurn);
  idle.s.emit('four-drop', { col: 0, color: 'red' }); // not their turn: ignored
  F2.find((p) => p.state.four.myTurn).s.emit('four-drop', { col: 0, color: 'blue' }); // not a color in this game: ignored
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(F2[0].state.four.moveId, 0);
  let movers = [];
  for (let c = 0; c < 4; c++) movers.push(await drop(F2, c, 'red'));
  assert.notEqual(movers[0].name, movers[1].name, 'turns alternate');
  st = F2[0].state;
  assert.equal(st.phase, 'turn', 'a line scores; the game goes on');
  assert.deepEqual(st.four.cols.map((c) => c.length), [0, 0, 0, 0, 0, 0, 0], 'the line cleared');
  assert.equal(st.four.lastMove.points, 4);
  assert.equal(score(st, movers[3].name), 4, 'four in a row scores 4');
  assert.equal(score(st, movers[0] === movers[3] ? movers[1].name : movers[0].name), 0);

  // A chain: four reds clear, the yellow above falls into a row of yellows, and that clears too.
  // Both clears go to whoever dropped the last red.
  const before4 = Object.fromEntries(st.players.map((p) => [p.name, p.score]));
  movers = [];
  for (const [c, color] of [[0, 'yellow'], [1, 'yellow'], [2, 'yellow'], [3, 'red'], [3, 'yellow'], [4, 'red'], [5, 'red'], [6, 'red']]) movers.push(await drop(F2, c, color));
  st = F2[0].state;
  assert.equal(st.four.steps.length, 2, 'two clears');
  assert.deepEqual(st.four.steps[0].cleared.map((p) => p.join(',')).sort(), ['3,0', '4,0', '5,0', '6,0']);
  assert.deepEqual(st.four.steps[1].cleared.map((p) => p.join(',')).sort(), ['0,0', '1,0', '2,0', '3,0']);
  assert.deepEqual([st.four.lastMove.points, st.four.lastMove.chain], [8, 2]);
  assert.equal(score(st, movers[7].name), before4[movers[7].name] + 8, 'the chain scores for the last player');
  assert.deepEqual(st.four.cols.map((c) => c.length), [0, 0, 0, 0, 0, 0, 0]);

  // Five in a row scores 5. Then two lines of four crossing at one disc: 7 discs clear, worth 4 + 4.
  movers = [];
  for (const c of [0, 1, 3, 4, 2]) movers.push(await drop(F2, c, 'yellow'));
  assert.equal(F2[0].state.four.lastMove.points, 5, 'five in a row scores 5');
  const cross = [];
  for (const c of [0, 1, 2]) for (let k = 0; k < 3; k++) cross.push([c, 'yellow']);
  cross.push([3, 'red'], [3, 'red'], [3, 'red'], [0, 'red'], [1, 'red'], [2, 'red'], [3, 'red']);
  for (const [c, color] of cross) await drop(F2, c, color);
  st = F2[0].state;
  assert.equal(st.four.steps[0].cleared.length, 7);
  assert.equal(st.four.lastMove.points, 8, 'crossing lines each score in full');
  F2.forEach((p) => p.s.close());

  // Three players: three colors, 9×7. Play until the board is full; the top score wins.
  let { ps: F3 } = await fourGame(['Gil', 'Gus', 'Gwen']);
  st = F3[0].state;
  assert.deepEqual([st.four.cols.length, st.four.rows, st.four.colors], [9, 7, ['red', 'yellow', 'blue']]);
  const lineAt = (cols, c, r) => [[1, 0], [0, 1], [1, 1], [1, -1]].some(([dc, dr]) => {
    let n = 1;
    for (const k of [1, -1]) for (let i = 1; cols[c + dc * i * k]?.[r + dr * i * k] === cols[c][r]; i++) n++;
    return n >= 4;
  });
  let turns = 0, cleared4 = 0;
  while (F3[0].state.phase === 'turn') {
    const f = F3[0].state.four;
    const col = f.cols.findIndex((c) => c.length < f.rows);
    // Mostly avoid lines so the board fills up, but make one now and then.
    const safe = f.colors.filter((color) => { const t = f.cols.map((c) => [...c]); t[col].push(color); return !lineAt(t, col, t[col].length - 1); });
    const color = safe.length && turns % 9 ? safe[turns % safe.length] : f.colors[turns % f.colors.length];
    await drop(F3, col, color);
    cleared4 += F3[0].state.four.lastMove.points;
    assert.ok(++turns < 500, 'the board fills up');
  }
  st = F3[0].state;
  assert.equal(st.phase, 'over');
  assert.ok(st.four.cols.every((c) => c.length === 7), 'over when the board is full');
  assert.equal(st.players.reduce((t, p) => t + p.score, 0), cleared4, 'every point came from a clear');
  const topScore = Math.max(...st.players.map((p) => p.score));
  if (st.four.draw) assert.ok(st.players.filter((p) => p.score === topScore).length > 1);
  else assert.equal(score(st, st.four.winner), topScore, 'the top score wins');
  const f3Result = st.four.draw ? 'a tie' : `${st.four.winner} won`;
  F3.forEach((p) => p.s.close());

  // Together mode: one team fills the board without making lines. A move that clears costs a heart
  // (chain or not), nobody scores, and three of them lose the game.
  let { ps: T2 } = await fourGame(['Tam', 'Tia'], 'together');
  st = T2[0].state;
  assert.deepEqual([st.four.mode, st.four.hearts, st.four.result], ['together', 3, null]);
  for (const c of [0, 1, 2, 3]) await drop(T2, c, 'red');
  st = T2[0].state;
  assert.deepEqual([st.four.hearts, st.phase], [2, 'turn'], 'a line costs a heart and the line still clears');
  assert.ok(st.players.every((p) => p.score === 0), 'nobody scores');
  // The chain from before (two clears in one move) costs just one heart.
  for (const [c, color] of [[0, 'yellow'], [1, 'yellow'], [2, 'yellow'], [3, 'red'], [3, 'yellow'], [4, 'red'], [5, 'red'], [6, 'red']]) await drop(T2, c, color);
  assert.deepEqual([T2[0].state.four.lastMove.chain, T2[0].state.four.hearts], [2, 1]);
  for (const c of [0, 1, 2, 3]) await drop(T2, c, 'yellow');
  st = T2[0].state;
  assert.deepEqual([st.phase, st.four.result, st.four.hearts], ['over', 'lost', 0], 'out of hearts');
  T2.forEach((p) => p.s.close());
  // Three players fill the 9×7 board carefully: everyone wins.
  let { ps: T3 } = await fourGame(['Uma', 'Uri', 'Ula'], 'together');
  let tTurns = 0;
  while (T3[0].state.phase === 'turn') {
    const f = T3[0].state.four;
    const col = f.cols.findIndex((c) => c.length < f.rows);
    const safe = f.colors.filter((color) => { const t = f.cols.map((c) => [...c]); t[col].push(color); return !lineAt(t, col, t[col].length - 1); });
    await drop(T3, col, safe[tTurns % safe.length] ?? f.colors[0]);
    assert.ok(++tTurns < 200);
  }
  st = T3[0].state;
  assert.deepEqual([st.four.result, st.four.hearts, st.four.filled, tTurns], ['won', 3, 63, 63], 'a full board with no lines: a perfect win');
  T3.forEach((p) => p.s.close());

  // Ten players: ten colors on a 23×14 board, and an eleventh can't join.
  const tenNames = ['Ha', 'Hb', 'Hc', 'Hd', 'He', 'Hf', 'Hg', 'Hh', 'Hi', 'Hj'];
  const { ps: F10 } = await fourGame(tenNames);
  st = F10[0].state;
  assert.deepEqual([st.four.cols.length, st.four.rows, st.four.colors.length], [23, 14, 10]);
  assert.ok(st.four.colors.includes('white'));
  F10.forEach((p) => p.s.close());
  const extra = Array.from({ length: 10 }, (_, i) => player(`J${i}`));
  const jc = (await extra[0].call('create', { name: 'J0', game: 'four' })).code;
  for (const p of extra.slice(1)) assert.ok((await p.call('join', { code: jc, name: p.name })).ok);
  const eleventh = player('Jk');
  assert.equal((await eleventh.call('join', { code: jc, name: 'Jk' })).ok, false, 'ten players at most');
  [...extra, eleventh].forEach((p) => p.s.close());
  console.log(`Any Four works: clears, chains, a full board after ${turns} drops (${f3Result}), Together mode won and lost, 10 players.`);

  // Simpatico: 4–6 players; roll, answer (and predict), exchange tokens until someone runs out. Every style of play.
  for (const style of [undefined, 'match', 'reputation', 'shoes', 'constructor']) {
    const names = ['Sam', 'Sid', 'Sue', 'Sol', 'Sky'];
    const SP = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const sc = (await SP[0].call('create', { name: 'Sam', game: 'simpatico' })).code;
    for (const p of SP.slice(1, 3)) assert.ok((await p.call('join', { code: sc, name: p.name })).ok);
    await SP[0].until((s) => s.players.length === 3);
    SP[0].s.emit('start', { deck: 'values' }); // only 3: not enough
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(SP[0].state.phase, 'lobby', 'Simpatico needs at least 4');
    for (const p of SP.slice(3)) assert.ok((await p.call('join', { code: sc, name: p.name })).ok);
    const extra = [player('Six'), player('Sev')];
    assert.ok((await extra[0].call('join', { code: sc, name: 'Six' })).ok);
    assert.equal((await extra[1].call('join', { code: sc, name: 'Sev' })).ok, false, 'six players at most');
    extra.forEach((p) => p.s.close());
    await SP[0].until((s) => s.players.filter((p) => p.connected).length === 5);
    SP[0].s.emit('start', { deck: 'values', mode: style });
    for (const p of SP) await p.until(phase('sim-first'));
    SP[1].s.emit('sim-first', { name: 'Sue' }); // only the host picks
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(SP[0].state.phase, 'sim-first');
    SP[0].s.emit('sim-first', { name: 'Sue' });
    let st0 = await SP[0].until(phase('answer'));
    assert.equal(st0.sim.dealerName, 'Sue', 'the most unusual player deals first');
    const seenActs = new Set();
    let turns = 0, lastDealer = null;
    const sync = async (pred) => { for (const p of SP) await p.until(pred); };
    while (SP[0].state.phase !== 'over') {
      const dealerName = SP[0].state.sim.dealerName;
      if (lastDealer) assert.equal(names.indexOf(dealerName), (names.indexOf(lastDealer) + 1) % 5, 'the deal goes around in order');
      lastDealer = dealerName;
      const dealer = SP.find((p) => p.name === dealerName);
      await sync((s) => s.phase === 'answer' && s.sim.rollId === turns + 1); // the activity is picked for you
      const act = SP[0].state.sim.activity;
      seenActs.add(act);
      const only = ['match', 'reputation', 'shoes'].includes(style) ? style : null;
      assert.equal(SP[0].state.sim.style, only ?? 'mix', 'an unknown style means the wheel');
      if (only) assert.equal(act, only, 'just the activity the host chose');
      assert.ok(SP[0].state.sim.card, 'a card is drawn');
      assert.equal(dealer.state.sim.mustAnswer, act !== 'reputation', 'in Reputation the dealer predicts instead of answering');
      // Answers mostly bunch up, so there are exchanges.
      const pick = () => (Math.random() < 0.6 ? 4 : Math.floor(Math.random() * 6));
      const answerers = SP.filter((p) => p.state.sim.mustAnswer);
      for (const p of answerers) p.s.emit('sim-answer', { answer: pick() });
      if (act === 'reputation') {
        await sync(phase('predict'));
        assert.ok(!('answers' in dealer.state.sim) && dealer.state.sim.last === null, "the dealer can't see the answers before predicting");
        const preds = Object.fromEntries(dealer.state.sim.predictFor.map((n) => [n, pick()]));
        dealer.s.emit('sim-predict', { predictions: preds });
      }
      await sync((s) => s.phase === 'reveal' && s.sim.last?.turn === turns + 1);
      const sm = SP[0].state.sim;
      assert.equal(typeof sm.last.card, 'string', 'the reveal shows the card itself');
      // Tokens: whatever you've given is in someone else's hands, and exchanges are always two-way.
      for (const n of names) {
        const given = sm.friends.filter((f) => f.a === n || f.b === n).reduce((t, f) => t + f.n, 0);
        assert.equal(sm.tokens[n] + given, 10, `${n}'s tokens add up`);
      }
      for (const p of SP[0].state.players) assert.equal(p.score, Math.max(0, ...sm.friends.filter((f) => f.a === p.name || f.b === p.name).map((f) => f.n)), 'score = best friendship');
      turns++;
      assert.ok(turns < 300, 'the game ends');
      const bystander = SP.slice(1).find((p) => p !== dealer); // not the dealer or host: ignored
      bystander.s.emit('sim-next'); await new Promise((r) => setTimeout(r, 30));
      assert.equal(SP[0].state.phase, 'reveal', 'every round, the last one too, shows its results');
      if (sm.final) { // someone ran out: the last round's results, then the final results when the dealer (or host) says
        assert.ok(sm.outName.length && sm.best === null, "the last round's results come before the final results");
        dealer.s.emit('sim-next'); await sync(phase('over'));
      } else { dealer.s.emit('sim-next'); await sync((s) => s.phase === 'answer' && s.sim.rollId === turns + 1); }
    }
    const end = SP[0].state.sim;
    assert.ok(end.outName.length && end.outName.every((n) => end.tokens[n] === 0), 'over when someone is out of tokens');
    assert.ok(end.best.length && end.best.every((b) => b.n === end.friends[0].n), 'the closest pair wins');
    console.log(`Simpatico works (${style ?? 'mix'}): ${turns} turns (${[...seenActs].join(', ')}); ${end.best.map((b) => `${b.a} & ${b.b}`).join(', ')} exchanged ${end.best[0].n} times.`);
    SP.forEach((p) => p.s.close());
  }

  // nom de plume: invent prompts, pick, write, then match responses to authors until someone has 2n paperclips.
  {
    const names = ['Nia', 'Ned', 'Noa', 'Nat'];
    const NP = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const nc = (await NP[0].call('create', { name: 'Nia', game: 'plume' })).code;
    for (const p of NP.slice(1)) assert.ok((await p.call('join', { code: nc, name: p.name })).ok);
    await NP[0].until((s) => s.players.length === 4);
    NP[0].s.emit('start', {});
    const syncAll = async (pred) => { for (const p of NP) await p.until(pred); };
    const by = (n) => NP.find((p) => p.name === n);
    await syncAll(phase('plume-prompts'));
    assert.equal(NP[0].state.plume.target, 8, '2n paperclips to win');
    let rounds = 0, promptRounds = 0, rightGuesses = 0;
    const dealers = [];
    const secret = {}; // what each player wrote this round (the test knows; the views mustn't tell)
    while (NP[0].state.phase !== 'over') {
      const ph = NP[0].state.phase;
      if (ph === 'plume-prompts') {
        promptRounds++;
        for (const p of NP) p.s.emit('plume-prompt', { text: `${p.name}'s prompt #${promptRounds}` });
        await syncAll((s) => s.phase === 'plume-write');
      } else if (ph === 'plume-write') {
        const { dealerName, prompt } = NP[0].state.plume;
        assert.equal(prompt, `${dealerName}'s prompt #${promptRounds}`, 'whoever wrote the prompt deals');
        rounds++;
        dealers.push(dealerName);
        if (rounds % 4 === 0) assert.equal(new Set(dealers.slice(-4)).size, 4, 'everyone deals once per deck');
        for (const p of NP) { secret[p.name] = `${p.name} wrote this in round ${rounds}`; p.s.emit('plume-answer', { text: secret[p.name] }); }
        await syncAll((s) => s.phase !== 'plume-write');
        // Guessing starts left of the dealer.
        const dIdx = names.indexOf(NP[0].state.plume.dealerName);
        assert.equal(NP[0].state.plume.guesserName, names[(dIdx + 1) % 4], 'guessing starts left of the dealer');
        assert.ok(NP[0].state.plume.cards.every((c) => c.by === null), "responses are anonymous");
      } else if (ph === 'plume-guess') {
        const pl = NP[0].state.plume;
        const g = by(pl.guesserName);
        const mine = g.state.plume;
        const open = mine.cards.filter((c) => !c.by && !c.mine);
        // Own answer can't be guessed.
        const own = mine.cards.find((c) => c.mine);
        const before = pl.log.length;
        g.s.emit('plume-guess', { id: own.id, name: names.find((n) => n !== g.name) });
        // A real guess: right half the time.
        const card = open[Math.floor(Math.random() * open.length)];
        const author = Object.keys(secret).find((n) => secret[n] === card.text);
        const options = mine.suspects.filter((n) => n !== g.name && !card.wrong.includes(n));
        const pick = Math.random() < 0.5 ? author : options[Math.floor(Math.random() * options.length)];
        const score0 = g.state.players.find((p) => p.name === g.name).score;
        g.s.emit('plume-guess', { id: card.id, name: pick });
        await NP[0].until((s) => s.phase !== 'plume-guess' || s.plume.log.length > before);
        const log = NP[0].state.plume.log;
        assert.equal(log.length, before + 1, 'one guess counted (guessing your own answer is refused)');
        const last = log[log.length - 1];
        assert.equal(last.right, pick === author);
        if (last.right) {
          rightGuesses++;
          await g.until((s) => s.players.find((p) => p.name === g.name).score === score0 + 1);
          if (NP[0].state.phase === 'plume-guess') assert.equal(NP[0].state.plume.guesserName, g.name, 'a right guess guesses again');
          const st = NP[0].state.plume;
          if (st.identified.includes(author) && NP[0].state.phase === 'plume-guess') assert.notEqual(st.guesserName, author, 'identified players sit out');
        } else {
          // The same wrong match can't be tried twice.
          g.s.emit('plume-guess', { id: card.id, name: pick });
          await new Promise((r) => setTimeout(r, 40));
          assert.equal(NP[0].state.plume.log.length, before + 1, 'a ruled-out match is refused');
        }
        await syncAll((s) => s.plume.log.length === NP[0].state.plume.log.length || s.phase !== 'plume-guess');
      } else if (ph === 'plume-reveal') {
        assert.ok(NP[0].state.plume.cards.every((c) => c.by), 'the reveal shows every author');
        by(NP[0].state.plume.dealerName).s.emit('plume-next');
        await syncAll((s) => ['plume-write', 'plume-prompts'].includes(s.phase));
      }
      assert.ok(rounds < 60, 'the game ends');
    }
    const winner = NP[0].state.players.find((p) => p.name === NP[0].state.plume.winnerName);
    assert.ok(winner && winner.score === 8, 'the winner has 2n paperclips');
    assert.equal(promptRounds, Math.ceil(rounds / 4), 'a new prompt round whenever the deck runs out');
    console.log(`nom de plume works: ${winner.name} won with 8 📎 after ${rounds} rounds, ${promptRounds} prompt rounds, ${rightGuesses} right guesses.`);
    NP.forEach((p) => p.s.close());
  }

  // Half Right: questions, confidence chips 1..N, keep or lose them, writer bonus for exactly half right.
  {
    const names = ['Sia', 'Sol', 'Sam', 'Sal'];
    const SU = names.map((n) => Object.assign(player(n), { autoNext: false }));
    const code = (await SU[0].call('create', { name: 'Sia', game: 'sure' })).code;
    for (const p of SU.slice(1)) assert.ok((await p.call('join', { code, name: p.name })).ok);
    await SU[0].until((s) => s.players.length === 4);
    SU[0].s.emit('start', {});
    const syncAll = async (pred) => { for (const p of SU) await p.until(pred); };
    const by = (n) => SU.find((p) => p.name === n);
    await syncAll(phase('sure-write'));
    const KEY = { Sia: 'Pete Best', Sol: 'Novak Djokovic', Sam: 'Paris', Sal: '1969' };
    for (const p of SU) p.s.emit('sure-question', { q: `${p.name}'s question?`, a: KEY[p.name] });
    await syncAll((s) => s.phase === 'sure-answer');
    assert.equal(SU[0].state.sure.of, 4, 'one question per player');
    const expect = Object.fromEntries(names.map((n) => [n, 0]));
    let bonuses = 0;
    for (let qn = 1; qn <= 4; qn++) {
      await syncAll((s) => s.phase === 'sure-answer' && s.sure.no === qn);
      const author = SU[0].state.sure.authorName;
      for (const p of SU) assert.equal(p.state.sure.a, p.name === author ? KEY[author] : null, 'only the author sees the answer');
      assert.equal(by(author).state.sure.mustAnswer, false, "the author doesn't answer their own question");
      // The author can't answer; answering needs an unused chip.
      by(author).s.emit('sure-answer', { text: 'x', chip: 1 });
      const answerers = SU.filter((p) => p.name !== author);
      const plan = {};
      answerers.forEach((p, i) => {
        const left = p.state.sure.chips[p.name];
        const chip = left[(qn + i) % left.length];
        const right = (qn + i) % 2 === 0;
        plan[p.name] = { chip, right };
        p.s.emit('sure-answer', { text: 'nope', chip: 99 }); // not a chip they have: ignored
        p.s.emit('sure-answer', { text: right ? KEY[author].toLowerCase() : 'Ringo Starr', chip });
      });
      await syncAll((s) => s.phase === 'sure-judge');
      const judge = by(author).state.sure;
      assert.ok(judge.canJudge && judge.toJudge.length === 3, 'the author checks every answer');
      for (const x of judge.toJudge) assert.equal(x.right, plan[x.name].right, 'answers are pre-marked by matching');
      for (const p of answerers) assert.equal(p.state.sure.toJudge.length, 0, "answers stay hidden from the other players");
      // The author overrules one call: the first wrong answer counts after all ("close enough").
      // (On the last question everyone ends up right, so the writer pays the penalty.)
      for (const overrule of answerers.filter((p) => !plan[p.name].right).slice(0, qn === 4 ? 9 : 1)) {
        by(author).s.emit('sure-mark', { name: overrule.name, right: true });
        plan[overrule.name].right = true;
        await by(author).until((s) => s.sure.toJudge.find((x) => x.name === overrule.name)?.right);
      }
      by(author).s.emit('sure-reveal');
      await syncAll((s) => s.phase === 'sure-reveal');
      for (const [n, x] of Object.entries(plan)) if (x.right) expect[n] += x.chip;
      const nRight = Object.values(plan).filter((x) => x.right).length;
      const bonus = nRight === 1 || nRight === 2 ? 4 : -4; // 3 answering: 1 or 2 right earns the writer N = 4; all or none costs 4
      expect[author] += bonus;
      if (bonus > 0) bonuses++;
      const L = SU[0].state.sure.last;
      assert.equal(L.bonus, bonus, 'writer bonus for (nearly) half right');
      for (const p of SU[0].state.players) assert.equal(p.score, expect[p.name], `${p.name}'s score`);
      for (const p of answerers) {
        const sm = SU[0].state.sure;
        assert.ok(!sm.chips[p.name].includes(plan[p.name].chip), 'a chip is spent once');
        assert.ok((plan[p.name].right ? sm.kept : sm.lost)[p.name].includes(plan[p.name].chip), 'right keeps the chip, wrong loses it');
      }
      by(author).s.emit('sure-next');
      await syncAll((s) => s.phase === (qn === 4 ? 'over' : 'sure-answer'));
    }
    console.log(`Half Right works: 4 questions, scores ${SU[0].state.players.map((p) => `${p.name} ${p.score}`).join(', ')}, ${bonuses} writer bonuses.`);
    SU.forEach((p) => p.s.close());
  }

  console.log('All checks passed.');
  srv.kill();
  process.exit(0); // don't wait on any connection a step above left open
})().catch((e) => { console.error(e); srv.kill(); process.exit(1); });
