  // Every picture on the site is one of these drawings (the <symbol>s at the top of the page). I.crown is ready-to-use HTML.
  const ICON_LABELS = { crown: 'game master', heart: 'heart', clip: 'paperclip', coin: 'tokens', check: 'right', cross: 'wrong' }; // read aloud, where the picture carries meaning
  const I = Object.fromEntries([...document.querySelectorAll('#icons symbol')].map(({ id }) => {
    const name = id.slice(2);
    const label = ICON_LABELS[name];
    return [name, `<svg class="ic" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}><use href="#${id}"/></svg>`];
  }));

  // ---------- identity: one token per browser tab, so a refresh rejoins the same seat ----------
  const store = sessionStorage;
  if (!store.getItem('token')) store.setItem('token', crypto.randomUUID?.() ?? String(Math.random()).slice(2) + Date.now());
  const token = store.getItem('token');
  // Stays with this browser, so someone removed from a game can't just open a new tab and walk back in.
  if (!localStorage.getItem('device')) localStorage.setItem('device', crypto.randomUUID?.() ?? String(Math.random()).slice(2) + Date.now());
  const device = localStorage.getItem('device');

  // On Firebase Hosting the page and the game server live on different hosts (see config.js).
  const socket = window.HALFSECOND_SERVER ? io(window.HALFSECOND_SERVER) : io();
  const app = document.getElementById('app');
  let state = null;
  let homeError = '';
  let homeNews = null; // why you're back on a game's page: { text, hash }, shown at the top of that page

  // Auto-rejoin the room this tab was in (after refresh or a dropped connection).
  // A big screen (laptop or TV) shows the game to everyone but doesn't play.
  let displayCode = store.getItem('display');
  socket.on('connect', () => {
    if (displayCode) {
      socket.emit('watch', { code: displayCode }, (res) => {
        if (!res.ok) { store.removeItem('display'); displayCode = null; state = null; homeError = res.error; render(); }
      });
      return;
    }
    const code = store.getItem('code');
    if (code) socket.emit('join', { code, token, device, name: store.getItem('name') }, (res) => {
      if (!res.ok) { store.removeItem('code'); state = null; homeError = res.error; render(); }
    });
  });

  let lastPhase = null;
  let holdStart = null; // half-second style: when you pressed the button, until you let go
  let circleDrawing = false; // a round-2 stroke is in progress: hold off re-rendering so it isn't wiped
  let myCircle = null; // the stroke you sent, to show while others finish
  socket.on('state', (s) => {
    openDeadline = s.open?.msLeft == null ? null : performance.now() + s.open.msLeft;
    if (s.phase !== 'armed') { holdStart = null; myCircle = null; }
    if (s.me) {
      // Phones buzz in your hand at the big moments. (The big screen has no seat, so no vibration.)
      if (s.phase === 'reveal' && lastPhase === 'armed') navigator.vibrate?.(40);
      if (s.phase === 'voting' && (lastPhase === 'armed' || lastPhase === 'reveal')) navigator.vibrate?.(s.me.isBuzzer ? [80, 40, 80] : 60);
      if (s.phase === 'armed' && lastPhase !== 'armed') navigator.vibrate?.(20);
    } else if (displayCode) {
      playCues(state, s);
    }
    if (s.phase !== 'bo-write') boDrag = null;
    passEnds = s.pass?.msLeft == null ? null : performance.now() + s.pass.msLeft;
    antho = null; // fetch it afresh after a game
    if (circleDrawing && s.phase === 'armed') { state = s; return; }
    circleDrawing = false;
    lastPhase = s.phase;
    state = s;
    render();
  });

  // ---------- tiny helpers ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const myStrikes = () => state.players.find((p) => p.isMe)?.badVotes ?? 0;
  const secs = (ms) => `${(ms / 1000).toFixed(3)} s`;

  // ---------- buzz styles (the game master picks one per round) ----------
  const STYLES = {
    classic: { name: 'Classic', icon: I.buzzer, how: 'First to buzz wins.' },
    half: { name: 'Half second', icon: I.stopwatch, how: 'Hold the button for exactly half a second. Closest wins.' },
    circle: { name: 'Circle', icon: I.circle, how: 'Draw the most perfect circle. Roundest wins.' },
  };
  const chosenStyle = { 1: 'half', 2: 'circle', 3: 'classic' }; // the game master's picks before each round starts

  function stylePicker(round) {
    return `<div class="card"><label>Round ${round}: how players buzz in</label>
      <div class="styles">${Object.entries(STYLES).map(([key, st]) =>
        `<button type="button" class="style-opt ${chosenStyle[round] === key ? 'on' : ''}" data-style="${key}" data-round="${round}">
          <span class="style-icon">${st.icon}</span><b>${st.name}</b><small>${st.how}</small></button>`).join('')}</div></div>`;
  }

  function wireStylePicker() {
    document.querySelectorAll('[data-scoring]').forEach((b) => (b.onclick = () => { chosenScoring = b.dataset.scoring; render(); }));
    const flatInput = document.getElementById('flat-value');
    if (flatInput) flatInput.oninput = () => { chosenFlatValue = Math.min(100, Math.max(1, Math.round(Number(flatInput.value) || 5))); };
    document.querySelectorAll('[data-style]').forEach((b) => (b.onclick = () => {
      chosenStyle[b.dataset.round] = b.dataset.style;
      render();
    }));
  }

  // ---------- scoring modes (the game master picks in the lobby) ----------
  const SCORINGS = {
    after: { name: 'Value after', icon: I.target, how: 'When an answer is right, everyone else spends a chip. The answerer earns the average.' },
    before: { name: 'Value before', icon: I.tag, how: 'Before the buzzer opens, every player spends a chip. The question is worth the average.' },
    flat: { name: 'Same value', icon: I.equals, how: 'Every question is worth the same. No chips; 10 questions a round.' },
    climb: { name: 'Climbing', icon: I.climb, how: 'Question 1 is worth 1 point, question 2 is worth 2, and so on. No chips; 10 questions a round.' },
  };
  let chosenScoring = 'after';
  let chosenFlatValue = 5;
  const noChips = () => state.game !== 'trivia' || state.scoring === 'flat' || state.scoring === 'climb';
  /** "Question 3 of 10 · worth 3 points" for the no-chip modes. */
  const questionLine = (n, value) => `Question ${n} of ${state.questionsPerRound} · worth <b>${fmt(value)}</b> ${value === 1 ? 'point' : 'points'}`;
  function scoringPicker() {
    return `<div class="card"><label>Scoring: when questions get their point value</label>
      <div class="styles">${Object.entries(SCORINGS).map(([key, sc]) =>
        `<button type="button" class="style-opt ${chosenScoring === key ? 'on' : ''}" data-scoring="${key}">
          <span class="style-icon">${sc.icon}</span><b>${sc.name}</b><small>${sc.how}</small></button>`).join('')}</div>
      ${chosenScoring === 'flat' ? `<label class="inline-field">Each question is worth
        <input id="flat-value" type="number" min="1" max="100" inputmode="numeric" value="${chosenFlatValue}"> points</label>` : ''}</div>`;
  }
  function chipGrid() {
    return `<div class="chipgrid">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => {
      const has = state.me.chips.includes(v);
      return `<button class="chip ${has ? '' : 'used'}" data-chip="${v}" ${has ? '' : 'disabled'}>${v}</button>`;
    }).join('')}</div>`;
  }
  /** "Worth 6.3 points", once a question has its value ("before" scoring). */
  const worthLine = () => (state.questionValue !== null && state.questionValue !== undefined
    ? `<p class="worth">Worth <b>${fmt(state.questionValue)}</b> ${state.questionValue === 1 ? 'point' : 'points'}</p>` : '');

  /** "Bo buzzed in first!" / "You were closest!" and so on, for the current style. */
  function winHeadline(who, mine) {
    const lines = {
      classic: ['buzzed in first!', 'You buzzed in first!'],
      half: ['was closest!', 'You were closest!'],
      circle: ['drew the roundest circle!', 'Your circle was roundest!'],
    }[state.style];
    return `<p class="big">${mine ? lines[1] : `${who} ${lines[0]}`}</p>`;
  }

  /** Half second: pressing starts the clock, letting go sends how long you held. */
  const canHold = () => state?.phase === 'armed' && state.style === 'half' && !state.me.isGM && state.me.myTap === undefined;
  function pressHold(time) {
    if (!canHold() || holdStart !== null) return;
    holdStart = time;
    navigator.vibrate?.(10);
    render();
  }
  function releaseHold(time) {
    if (holdStart === null) return;
    const ms = time - holdStart;
    holdStart = null;
    if (canHold()) {
      socket.emit('buzz', { ms });
      state.me.myTap = Math.round(ms); // show it right away; the server confirms
    }
    render();
  }
  // Listen on the whole page: the button is redrawn while you hold it, and you might slide off it.
  document.addEventListener('pointerup', (e) => releaseHold(e.timeStamp));
  document.addEventListener('pointercancel', () => { if (holdStart !== null) { holdStart = null; render(); } });

  function tapResults(taps = state.buzzResults) {
    if (!taps) return '';
    return `<ul class="taps">${taps.map((r) =>
      `<li class="${r.counts ? '' : 'out'}"><span>${esc(r.name)}</span><span>${'ms' in r ? `${secs(r.ms)} · ${r.off} ms off` : `${r.score}% round`}${r.counts ? '' : ' ✗'}</span></li>`).join('')}</ul>`;
  }

  // ---------- round 2: draw a circle ----------
  const num = (x) => Math.round(Number(x) * 1000) / 10; // pad units, with the pad 100 wide

  /** A drawn stroke, with the circle it was measured against (dashed) and its center. */
  function circleSvg(e, size = 88) {
    const pts = e.points.map(([x, y]) => `${num(x)},${num(y)}`).join(' ');
    const fit = e.cx === undefined ? '' :
      `<circle cx="${num(e.cx)}" cy="${num(e.cy)}" r="${num(e.r)}" fill="none" stroke="#8c93ad" stroke-width="1.2" stroke-dasharray="3 3"/>
       <circle cx="${num(e.cx)}" cy="${num(e.cy)}" r="1.6" fill="#8c93ad"/>`;
    return `<svg class="circ" viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true">
      <rect width="100" height="100" rx="8" fill="#fffdf7"/>${fit}
      <polyline points="${pts}" fill="none" stroke="#1d3557" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function setUpCirclePad() {
    const pad = document.getElementById('circle-pad');
    if (!pad) return;
    const ctx = pad.getContext('2d');
    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, pad.width, pad.height);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#1d3557';
    let pts = [];
    const at = (e) => {
      const r = pad.getBoundingClientRect();
      return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    };
    const line = (a, b) => { ctx.beginPath(); ctx.moveTo(a[0] * pad.width, a[1] * pad.height); ctx.lineTo(b[0] * pad.width, b[1] * pad.height); ctx.stroke(); };
    pad.onpointerdown = (e) => {
      if (circleDrawing) return;
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch { /* keep drawing without capture */ }
      circleDrawing = true;
      pts = [at(e)];
      line(pts[0], pts[0]);
    };
    pad.onpointermove = (e) => {
      if (!circleDrawing) return;
      const evs = e.getCoalescedEvents?.() ?? [];
      for (const ev of evs.length ? evs : [e]) {
        const p = at(ev);
        line(pts.at(-1), p);
        pts.push(p);
      }
    };
    pad.onpointerup = pad.onpointercancel = () => {
      if (!circleDrawing) return;
      circleDrawing = false;
      if (pts.length < 8) { render(); return; } // a stray tap: the pad stays open
      const step = Math.ceil(pts.length / 400);
      const sent = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
      socket.emit('buzz', { points: sent });
      myCircle = sent;
      state.me.submitted = true; // show it right away; the server confirms
      render();
    };
  }

  /** The beat after every buzz: everyone sees how each attempt scored. */
  function revealStage() {
    const rv = state.reveal;
    const items = rv.entries.map((e) => {
      const win = e.name === rv.winnerName;
      const result = rv.style === 'half' ? `${secs(e.ms)} · ${e.off} ms off` : `${e.score}%`;
      const mark = win ? I.trophy : e.counts ? '✓' : '✗';
      return `<li class="${win ? 'win' : ''} ${e.counts ? '' : 'out'}">${rv.style === 'half' ? avatar(e.name) : circleSvg({ points: e.points }, 64)}
        <span class="who">${esc(e.name)}</span><span class="result">${result} ${mark}</span></li>`;
    });
    const foot = rv.winnerName
      ? `<p class="sub"><b>${esc(rv.winnerName)}</b> answers. Judging starts in a moment…</p>`
      : `<p class="sub">Nobody counted. The buzzer reopens in a moment…</p>`;
    const skip = state.me?.isGM ? `<button class="secondary" id="continue">${rv.winnerName ? 'Skip to judging' : 'Skip'}</button>` : '';
    return `<ul class="math">${items.join('')}</ul>${foot}${skip}`;
  }

  // ---------- drawn profile pictures ----------
  const PAPER = '#fffdf7';
  const INK_PAIRS = [
    ['#1d3557', '#e63946'], ['#2b2d42', '#f4a261'], ['#264653', '#2a9d8f'], ['#3a0ca3', '#f72585'],
    ['#283618', '#bc6c25'], ['#03045e', '#00b4d8'], ['#6a040f', '#ffba08'], ['#22223b', '#9d4edd'],
  ];
  // Each tab gets its own random pair of inks, kept across refreshes.
  if (!store.getItem('inks')) store.setItem('inks', String(Math.floor(Math.random() * INK_PAIRS.length)));
  const inks = INK_PAIRS[Number(store.getItem('inks')) % INK_PAIRS.length];
  let inkIndex = 0;
  let avatars = {}; // player name -> PNG data URL (or null)
  socket.on('avatars', (m) => { avatars = m; if (state) render(); });

  function avatar(name, big = false) {
    const src = avatars[name];
    const cls = `av${big ? ' big' : ''}`;
    return src ? `<img class="${cls}" src="${src}" alt="">` : `<span class="${cls} blank">${esc((name || '?')[0].toUpperCase())}</span>`;
  }

  /** A pad with two inks and nothing else: no eraser, no undo, no clearing.
   *  The ink is translucent like a marker: where strokes cross, the ink gets darker. */
  const MARKER_ALPHA = 0.75;
  const STROKE_WIDTH = 11;

  /** A crayon-like grain: the ink color with small random gaps, tiled across the pad.
   *  It's fixed to the pad, so redrawing a stroke doesn't make the grain shimmer. */
  const grains = {};
  function crayonInk(ctx, color) {
    if (!grains[color]) {
      const g = document.createElement('canvas');
      g.width = g.height = 64;
      const gctx = g.getContext('2d');
      gctx.fillStyle = color;
      gctx.fillRect(0, 0, 64, 64);
      const img = gctx.getImageData(0, 0, 64, 64);
      for (let i = 3; i < img.data.length; i += 4) {
        const r = Math.random();
        img.data[i] = r < 0.12 ? 0 : r < 0.3 ? 160 : 255; // a few gaps, some thin spots, mostly solid
      }
      gctx.putImageData(img, 0, 0);
      grains[color] = g;
    }
    return ctx.createPattern(grains[color], 'repeat');
  }
  function setUpPad() {
    const pad = document.getElementById('pad');
    const ctx = pad.getContext('2d');
    // Everything already drawn lives on an offscreen "paper". The stroke in progress is redrawn on top
    // of it in one pass, so a single stroke stays even and only separate strokes stack up darker.
    const paper = document.createElement('canvas');
    paper.width = pad.width;
    paper.height = pad.height;
    const pctx = paper.getContext('2d');
    pctx.fillStyle = PAPER;
    pctx.fillRect(0, 0, paper.width, paper.height);
    const show = () => { ctx.globalAlpha = 1; ctx.drawImage(paper, 0, 0); };
    show();
    const saved = store.getItem('avatar');
    if (saved) {
      const img = new Image();
      img.onload = () => { pctx.drawImage(img, 0, 0, paper.width, paper.height); show(); };
      img.src = saved;
    }

    document.querySelectorAll('[data-ink]').forEach((b) => (b.onclick = () => {
      inkIndex = Number(b.dataset.ink);
      document.querySelectorAll('[data-ink]').forEach((x) => x.classList.toggle('on', x === b));
    }));

    const at = (e) => {
      const r = pad.getBoundingClientRect();
      return [(e.clientX - r.left) * pad.width / r.width, (e.clientY - r.top) * pad.height / r.height];
    };
    let stroke = null; // points of the stroke in progress
    const drawStroke = () => {
      show();
      ctx.globalAlpha = MARKER_ALPHA;
      ctx.strokeStyle = ctx.fillStyle = crayonInk(ctx, inks[inkIndex]);
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = STROKE_WIDTH;
      ctx.beginPath();
      if (stroke.length === 1) {
        // A tap leaves a dot. (A zero-length line doesn't show up in every browser, iPhone Safari included.)
        ctx.arc(...stroke[0], ctx.lineWidth / 2, 0, 2 * Math.PI);
        ctx.fill();
      } else {
        ctx.moveTo(...stroke[0]);
        for (const p of stroke.slice(1)) ctx.lineTo(...p);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    };
    pad.onpointerdown = (e) => {
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch { /* keep drawing without capture */ }
      stroke = [at(e)];
      drawStroke();
    };
    pad.onpointermove = (e) => {
      if (!stroke) return;
      const evs = e.getCoalescedEvents?.() ?? [];
      for (const ev of evs.length ? evs : [e]) stroke.push(at(ev));
      drawStroke();
    };
    pad.onpointerup = pad.onpointercancel = () => {
      if (!stroke) return;
      stroke = null;
      pctx.drawImage(pad, 0, 0); // the finished stroke becomes part of the paper
      store.setItem('avatar', pad.toDataURL('image/png'));
    };
  }


  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function enterRoom(event, payload) {
    store.setItem('name', payload.name);
    socket.emit(event, { ...payload, token, device, avatar: store.getItem('avatar') || undefined }, (res) => {
      if (res.ok) { store.setItem('code', res.code); store.removeItem('avatar'); store.removeItem('joinCode'); homeError = ''; homeNews = null; }
      else { homeError = res.error; render(); }
    });
  }

  // ---------- removing a player ----------
  // A quarter of the players (at least two) have to agree, or the game master does it (see server.js). It opens from a quiet
  // link at the bottom, so nobody taps it by accident.
  const keptPlayers = new Set(); // "Keep them" hides a vote's card for this player
  const removeDialog = document.getElementById('remove-dialog');
  const votesText = (b) => `${b.votes} of ${b.need} votes`;

  function bootControls() {
    if (!state.boot?.length) { if (removeDialog.open) removeDialog.close(); return; }
    app.insertAdjacentHTML('beforeend', '<button class="link remove-link" data-remove-open>Remove a player</button>');
    const called = state.boot.filter((b) => b.canVote && b.votes && !b.mine && !keptPlayers.has(`${state.code} ${b.name}`));
    if (called.length) {
      const cards = called.map((b) => `<div class="card vote-card"><p>Remove <b>${esc(b.name)}</b> from the game? ${votesText(b)}.</p>
        <div class="row"><button type="button" data-boot="${esc(b.name)}">Remove</button><button type="button" class="secondary" data-keep="${esc(b.name)}">Keep them</button></div></div>`).join('');
      const top = app.querySelector('.topbar');
      if (top) top.insertAdjacentHTML('afterend', cards); else app.insertAdjacentHTML('afterbegin', cards);
    }
    if (removeDialog.open) drawRemoveDialog();
  }

  function drawRemoveDialog() {
    const vote = state.boot.some((b) => b.canVote);
    removeDialog.innerHTML = `<h2>Remove a player</h2>
      <p>${vote ? `Someone being cruel, vulgar or spoiling the game? ${state.boot[0].canRemove ? 'As game master you can remove them yourself.' : `They go as soon as ${state.boot[0].need} players vote for it. They won't be told about the vote, and nobody sees who voted.`}`
        : 'As game master you can remove anyone who is spoiling the game.'} A removed player can't come back.</p>
      <ul>${state.boot.map((b) => `<li>${avatar(b.name)}<span class="name"><b>${esc(b.name)}</b>${b.votes ? `<small>${votesText(b)}</small>` : ''}</span>
        ${b.canRemove ? `<button type="button" data-remove="${esc(b.name)}">Remove</button>`
          : `<button type="button" class="${b.mine ? 'secondary' : ''}" data-boot="${esc(b.name)}" ${b.mine ? 'data-undo' : ''}>${b.mine ? 'Undo vote' : 'Vote to remove'}</button>`}</li>`).join('')}</ul>
      <button type="button" class="secondary" data-remove-close>Close</button>
      ${reportLink()}`;
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !state) return;
    if ('removeOpen' in b.dataset) { drawRemoveDialog(); removeDialog.showModal(); }
    if ('removeClose' in b.dataset) removeDialog.close();
    if ('boot' in b.dataset) socket.emit('boot-vote', { name: b.dataset.boot, on: !('undo' in b.dataset) });
    if ('keep' in b.dataset) { keptPlayers.add(`${state.code} ${b.dataset.keep}`); render(); }
    if ('remove' in b.dataset && confirm(`Remove ${b.dataset.remove}? They can't come back to this game.`)) socket.emit('boot', { name: b.dataset.remove });
  });
  socket.on('player-removed', () => toast('A player was removed.'));
  socket.on('booted', ({ by }) => {
    store.removeItem('code');
    const game = state?.game;
    state = null;
    if (removeDialog.open) removeDialog.close();
    if (game) location.hash = ({ trivia: 'buzzer', sure: 'halfright' })[game] ?? game;
    homeNews = { text: by === 'host' ? 'The game master removed you from that game.' : 'The other players voted to remove you from that game.', hash: location.hash };
    render();
  });

  // ---------- play with anyone ----------
  // Visitors are matched into a waiting room that starts by itself (see server.js).
  let waiting = {}; // game -> how many people are in its waiting room now
  socket.on('waiting', (counts) => { waiting = counts; showWaiting(); });
  const waitingText = (game) => (waiting[game] ? `${waiting[game] === 1 ? '1 person' : `${waiting[game]} people`} waiting now` : '');
  function showWaiting() {
    document.querySelectorAll('[data-waiting]').forEach((el) => { el.textContent = waitingText(el.dataset.waiting); });
  }
  function findGame(game) {
    socket.emit('find-game', { game, token, device }, (res) => {
      if (res.ok) { store.setItem('code', res.code); homeError = ''; homeNews = null; } else { homeError = res.error; render(); }
    });
  }
  socket.on('timed-out', () => {
    store.removeItem('code');
    const game = state?.game;
    state = null;
    if (game) location.hash = game;
    homeNews = { text: 'You ran out of time, so you lost your seat. You can find another game.', hash: location.hash };
    render();
  });
  const againControls = () => (state.open ? `<button data-find="${state.game}">Find another game</button>`
    : state.me.isGM ? '<button id="again">Play again with these players</button>' : `<p class="sub">The game master ${I.crown} can start a new game.</p>`);
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-find]'); if (b) findGame(b.dataset.find); });

  // Countdowns tick on their own between updates.
  let openDeadline = null;
  const openSeconds = () => Math.max(0, Math.ceil((openDeadline - performance.now()) / 1000));
  setInterval(() => document.querySelectorAll('[data-countdown]').forEach((el) => { if (openDeadline) el.textContent = openSeconds(); }), 250);

  function renderWaitingRoom() {
    const here = state.players.filter((p) => p.connected);
    const spots = state.open.seats - here.length;
    app.innerHTML = `
      <div class="topbar"><span>${GAMES[state.game].name}</span><button class="link" id="leave">Leave</button></div>
      <p class="big">${openDeadline ? `Starting in <span data-countdown>${openSeconds()}</span>` : 'Waiting for others…'}</p>
      <p class="sub">${openDeadline ? `Or as soon as ${plural(spots, 'more player')} ${spots === 1 ? 'joins' : 'join'}.` : `Keep this page open. The game starts by itself when ${state.game === 'simpatico' ? plural(spots, 'more person').replace('persons', 'people') : 'someone'} ${spots > 1 && state.game === 'simpatico' ? 'join' : 'joins'}.`}</p>
      <div class="card"><label>${here.length} of ${state.open.seats} players</label>
        ${playerList()}
        <p class="sub">Everyone plays under an animal name. You're <b>${esc(state.me.name)}</b>.</p></div>`;
    document.getElementById('leave').onclick = leave;
  }

  /** Whose move the game is waiting for, and how long they have. */
  function openClock() {
    const { waitingOn } = state.open;
    if (!waitingOn.length || !openDeadline) return;
    const mine = waitingOn.includes(state.me.name);
    document.querySelector('.topbar')?.insertAdjacentHTML('afterend', `<p class="open-clock ${mine ? 'mine' : ''}">${mine ? 'Your move' : `Waiting for ${waitingOn.map(esc).join(' and ')}`}: <b data-countdown>${openSeconds()}</b> s</p>`);
  }

  function renderDeserted() {
    app.innerHTML = `<p class="big">Everyone else left</p>
      <p class="sub">The game ended early. Here's where it stood.</p>
      <div class="card">${playerList()}</div>${againControls()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
  }

  function leave() {
    if (!(state?.open && ['lobby', 'over'].includes(state.phase)) && !confirm('Leave this game?')) return;
    socket.emit('leave');
    store.removeItem('code');
    state = null;
    render();
  }

  // ---------- screens ----------
  // ---------- Any Four ----------
  const FOUR_FILL = { red: '#ff5a4e', yellow: '#ffcb2e', blue: '#3d7be0', green: '#2fbf71', purple: '#8e5cf2',
    orange: '#ff8c1a', pink: '#ff6fb5', teal: '#19b5b0', brown: '#8a5530', white: '#f4f1ea' };
  const cap = (w) => w[0].toUpperCase() + w.slice(1);
  let fourColor = sessionStorage.getItem('fourColor') || 'red';
  let fourHover = null; // column under the mouse
  let fourPreview = null; // touch: column tapped once (tap again to drop)
  let fourAnim = { id: 0, start: 0, seen: null };
  let fourOpts = {};
  const FOUR_DROP_MS = 420;

  let fourMode = sessionStorage.getItem('fourMode') || 'compete';
  const FOUR_TOGETHER_HOW = `Everyone is on one team. Fill the whole board <b>without</b> making four in a row of any color.
        A line that forms still clears (and the discs above fall), but it costs the team a ${I.heart}. Fill the board to win;
        lose all ${I.heart.repeat(3)} and everyone loses. Talk it over!`;

  function fourLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    const cols = 7 + 2 * (count - 2), rows = 6 + (count - 2);
    setTimeout(() => app.querySelectorAll('[data-four-mode]').forEach((b) => (b.onclick = () => {
      fourMode = b.dataset.fourMode;
      sessionStorage.setItem('fourMode', fourMode);
      render();
    })));
    const together = fourMode === 'together';
    return `<div class="card"><label>Mode</label>
        <div class="styles">
          <button type="button" class="style-opt ${together ? '' : 'on'}" data-four-mode="compete"><span class="style-icon">${I.target}</span><b>Compete</b><small>Make lines to score points.</small></button>
          <button type="button" class="style-opt ${together ? 'on' : ''}" data-four-mode="together"><span class="style-icon">${I.together}</span><b>Together</b><small>One team: fill the board without making a line.</small></button>
        </div></div>
      <div class="card"><label>${together ? `${I.together} Together` : `${I.target} Compete`}</label>
        <p class="sub" style="text-align:left">${together ? FOUR_TOGETHER_HOW : `Connect Four, except everyone can drop <b>any</b> color, and there are as many colors as players.
        Pick a color, pick a column, and the disc drops. When <b>four or more of one color</b> line up (across, up and down,
        or diagonally), the line flashes and clears like Tetris, the discs above fall, and whoever dropped the disc scores
        <b>the line's length</b> (4 points for four, 5 for five…), no matter who placed the rest. If the falling discs make new lines, those clear
        and score for the same player. When the board fills up, the highest score wins.`} The board grows with more players.</p></div>
      <button id="start" ${count < 2 || count > 10 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player.' : count > 10 ? 'any four is for up to 10 players.' : `${count} players, ${count} colors, a ${cols}×${rows} board.`}</p>`;
  }

  const FOUR_FLASH_MS = 900; // three flashes
  const FOUR_FALL_MS = 380;
  const fourAnimMs = (f) => FOUR_DROP_MS + (f.steps?.length ?? 0) * (FOUR_FLASH_MS + FOUR_FALL_MS);

  /** What the board looks like `t` ms into the last move: the disc drops in, then each clear
   *  flashes three times and the discs above it fall. Returns discs as { c, r, color, flash }, r fractional. */
  function fourFrame(f, t) {
    const lm = f.lastMove, steps = f.steps ?? [];
    const discsOf = (board, skip) => board.flatMap((col, c) => col.map((color, r) => ({ c, r, color })).filter((d) => !skip?.(d)));
    if (!lm || t >= fourAnimMs(f)) return { discs: discsOf(f.cols) };
    const first = steps.length ? steps[0].board : f.cols;
    if (t < FOUR_DROP_MS) {
      const k = t / FOUR_DROP_MS;
      const discs = discsOf(first, (d) => d.c === lm.col && d.r === lm.row);
      discs.push({ c: lm.col, r: f.rows + (lm.row - f.rows) * k * k, color: lm.color }); // falls in from above, speeding up
      return { discs };
    }
    t -= FOUR_DROP_MS;
    for (let i = 0; i < steps.length; i++) {
      const { board, cleared } = steps[i];
      const gone = new Set(cleared.map((p) => p.join(',')));
      if (t < FOUR_FLASH_MS) {
        const on = Math.floor(t / (FOUR_FLASH_MS / 6)) % 2 === 0;
        return { discs: discsOf(board).map((d) => ({ ...d, flash: gone.has(`${d.c},${d.r}`) && on })), popup: { cleared, points: steps[i].points, chain: i } };
      }
      t -= FOUR_FLASH_MS;
      if (t < FOUR_FALL_MS) {
        const k = t / FOUR_FALL_MS;
        return { discs: board.flatMap((col, c) => {
          let to = 0;
          return col.flatMap((color, r) => (gone.has(`${c},${r}`) ? [] : [{ c, r: r + (to++ - r) * k * k, color }]));
        }) };
      }
      t -= FOUR_FALL_MS;
    }
    return { discs: discsOf(f.cols) };
  }

  /** The board, mid-animation if a move just happened. */
  function fourBoardSvg({ clickable = false } = {}) {
    fourOpts = { clickable };
    fourSyncAnim();
    const f = state.four, C = f.cols.length, R = f.rows, S = 50, pad = 10;
    const cx = (c) => pad + c * S + S / 2, cy = (r) => pad + (R - 1 - r) * S + S / 2;
    const t = fourAnim.id === f.moveId ? performance.now() - fourAnim.start : Infinity;
    const { discs, popup } = fourFrame(f, t);
    if (t < fourAnimMs(f)) clickable = false;
    let out = `<rect class="four-frame" x="2" y="2" width="${C * S + 2 * pad - 4}" height="${R * S + 2 * pad - 4}" rx="16"/>`;
    for (let c = 0; c < C; c++) for (let r = 0; r < R; r++) out += `<circle class="four-hole" cx="${cx(c)}" cy="${cy(r)}" r="${S * 0.39}"/>`;
    for (const d of discs) {
      out += `<circle class="four-disc ${d.flash ? 'flash' : ''}" cx="${cx(d.c)}" cy="${cy(d.r)}" r="${S * 0.39}" fill="${d.flash ? '#ffffff' : FOUR_FILL[d.color]}"/>`;
    }
    if (popup) {
      const W = C * S + 2 * pad, half = popup.chain ? 95 : 40; // keep the label on the board
      const mx = Math.min(W - half, Math.max(half, popup.cleared.reduce((a, [c]) => a + cx(c), 0) / popup.cleared.length));
      const my = popup.cleared.reduce((a, [, r]) => a + cy(r), 0) / popup.cleared.length;
      out += `<text class="four-pop" x="${mx}" y="${my}">${f.mode === 'together' ? (popup.chain ? 'chain!' : '−1') : `+${popup.points}${popup.chain ? ' chain!' : ''}`}</text>${f.mode === 'together' && !popup.chain ? `<use class="four-pop" href="#i-heart" x="${mx + 34}" y="${my - 34}" width="38" height="38"/>` : ''}`;
    }
    if (clickable) {
      const col = fourPreview ?? fourHover;
      if (col !== null && f.cols[col] && f.cols[col].length < R) {
        out += `<circle class="four-disc ghost" cx="${cx(col)}" cy="${cy(f.cols[col].length)}" r="${S * 0.39}" fill="${FOUR_FILL[fourColor]}"/>`;
      }
      for (let c = 0; c < C; c++) if (f.cols[c].length < R) out += `<rect class="four-col" data-col="${c}" x="${pad + c * S}" y="0" width="${S}" height="${R * S + 2 * pad}"/>`;
    }
    return `<svg class="four-board" viewBox="0 0 ${C * S + 2 * pad} ${R * S + 2 * pad}" style="--four-min:${C * 34}px" role="img" aria-label="The board">${out}</svg>`;
  }

  /** Play a new move's animation (once), redrawing the board until everything has settled. */
  /** Notice a new move as soon as the board is drawn, so its first frame is already the animation. */
  function fourSyncAnim() {
    const f = state.four;
    if (fourAnim.seen !== state.code) fourAnim = { id: f.moveId, start: -1e9, seen: state.code }; // don't replay on load
    if (f.moveId !== fourAnim.id) fourAnim = { id: f.moveId, start: performance.now(), seen: state.code, ticking: fourAnim.ticking };
  }

  function fourAnimate() {
    const f = state?.four;
    if (!f) return;
    fourSyncAnim();
    if (fourAnim.ticking) return;
    const tick = () => {
      const wrap = document.querySelector('.four-wrap');
      if (!wrap || !state?.four) { fourAnim.ticking = false; return; }
      const going = performance.now() - fourAnim.start < fourAnimMs(state.four);
      wrap.innerHTML = fourBoardSvg(fourOpts);
      if (going) requestAnimationFrame(tick);
      else { fourAnim.ticking = false; render(); }
    };
    if (performance.now() - fourAnim.start < fourAnimMs(f)) { fourAnim.ticking = true; requestAnimationFrame(tick); }
  }

  function fourWireBoard() {
    const redraw = () => { const w = document.querySelector('.four-wrap'); if (w) { w.innerHTML = fourBoardSvg(fourOpts); fourWireBoard(); } };
    app.querySelectorAll('.four-col').forEach((r) => {
      const col = Number(r.dataset.col);
      r.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && fourHover !== col) { fourHover = col; redraw(); } });
      r.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && fourHover === col) { fourHover = null; redraw(); } });
      r.addEventListener('pointerup', (e) => {
        if (e.pointerType !== 'mouse' && fourPreview !== col) { fourPreview = col; redraw(); return; } // touch: first tap previews
        fourPreview = null;
        fourHover = null;
        socket.emit('four-drop', { col, color: fourColor });
      });
    });
  }

  const fourTogether = () => state?.game === 'four' && state.four?.mode === 'together';
  /** Together mode: the team's hearts and how full the board is. */
  const fourHearts = (f) => I.heart.repeat(Math.max(0, f.hearts)) + I.heartless.repeat(Math.max(0, f.maxHearts - f.hearts));
  const fourTeamBar = () => {
    const f = state.four;
    if (f.mode !== 'together') return '';
    const total = f.cols.length * f.rows;
    return `<div class="four-team"><span class="four-hearts" aria-label="${f.hearts} hearts left">${fourHearts(f)}</span>
      <span>Board <b>${Math.round((100 * f.filled) / total)}%</b> full (${f.filled} of ${total})</span></div>`;
  };

  const fourLast = () => {
    const lm = state.four.lastMove;
    if (!lm) return '';
    if (state.four.mode === 'together') {
      const oops = lm.chain ? ` That made a line: −1 ${I.heart}${lm.chain > 1 ? ` (and a ${lm.chain}-clear chain)` : ''}.` : '';
      return `${esc(lm.name)} dropped ${lm.color} in column ${lm.col + 1}.${oops}`;
    }
    const scored = lm.points ? ` +${lm.points}${lm.chain > 1 ? ` (a ${lm.chain}-clear chain!)` : ''}` : '';
    return `${esc(lm.name)} dropped ${lm.color} in column ${lm.col + 1}.${scored}`;
  };

  function renderFour() {
    const f = state.four;
    if (!f.colors.includes(fourColor)) fourColor = f.colors[0];
    if (!f.myTurn) fourPreview = null;
    const status = f.myTurn
      ? `<p class="big">Your turn!</p><p class="sub">${f.mode === 'together' ? "Pick a color, then a column. Don't make four in a row of any color!" : 'Pick a color, then a column. Lines of 4+ of one color clear and score their length.'}</p>`
      : `<p class="big">${esc(f.turnName)}'s turn</p><p class="sub">${fourLast() || 'Watch the board…'}</p>`;
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${f.mode === 'together' ? I.together : I.target} any four · ${f.cols.length}×${f.rows}</span></span></div>
      ${fourTeamBar()}
      <section class="stage four-stage">
        ${status}
        <div class="four-colors">${f.colors.map((c) => `<button type="button" class="four-pick ${c === fourColor ? 'on' : ''}" data-color="${c}" style="--c:${FOUR_FILL[c]}" aria-label="${cap(c)}"></button>`).join('')}</div>
        <div class="four-wrap">${fourBoardSvg({ clickable: f.myTurn })}</div>
        ${f.myTurn ? `<p class="sub four-hint">${fourPreview !== null ? 'Tap the same column again to drop it.' : 'Point at a column to preview your disc. Click (or tap twice) to drop it.'}</p>` : ''}
      </section>
      ${playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-color]').forEach((b) => (b.onclick = () => {
      fourColor = b.dataset.color;
      sessionStorage.setItem('fourColor', fourColor);
      render();
    }));
    fourWireBoard();
    fourAnimate();
  }

  function screenFour() {
    const f = state.four;
    setTimeout(fourAnimate);
    return `<p class="screen-say"><b>${esc(f.turnName)}</b>'s turn${fourLast() ? ` · ${fourLast()}` : ''}</p>
      <div class="four-wrap">${fourBoardSvg()}</div>
      ${fourTeamBar()}
      <p class="screen-say">Colors: ${f.colors.map((c) => `<span style="color:${FOUR_FILL[c]};-webkit-text-stroke:1px #2a1f3d">⬤</span>`).join(' ')} · ${f.mode === 'together' ? 'fill the board together without making four in a row' : 'lines of 4+ clear and score their length'}</p>`;
  }

  /** The finished board. */
  const fourOverBoard = () => (setTimeout(fourAnimate), '') + `<p class="sub">${state.four.mode === 'together'
      ? (state.four.result === 'won' ? `The board is full${state.four.hearts === state.four.maxHearts ? ', and not a single line. Perfect!' : ` with ${fourHearts(state.four)} to spare.`}` : `Out of hearts, with the board ${Math.round((100 * state.four.filled) / (state.four.cols.length * state.four.rows))}% full.`)
      : `The board is full. ${state.four.draw ? "It's a tie at the top!" : `${esc(state.four.winner)} has the most points.`}`}</p>
    <div class="four-wrap">${fourBoardSvg()}</div>`;

  // ---------- Half Right ----------
  let surePick = null; // the chip chosen for the current question (before sending)
  let surePickFor = '';
  let sureDraft = ''; // the answer being typed (kept when tapping a chip redraws the screen)

  let sureWriting = null; // the question being written: { code, q, a } (kept when someone else's update redraws the screen)

  /** A poker chip in a player's color, numbered. */
  const sureChip = (n, color, cls = '', attrs = '') => `<span class="poker ${cls}" style="--c:${color}" ${attrs}><b>${n}</b></span>`;
  const sureColor = (name) => state.sure.colors[name] ?? '#999';

  function sureLobbyControls(count) {
    const n = Math.max(count, 3);
    const demo = Array.from({ length: Math.min(n, 10) }, (_, i) => sureChip(i + 1, '#e63946')).join('');
    if (!state.me.isGM) return `<div class="card sure-rules"><div class="sure-title">half right</div><p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p></div>`;
    return `<div class="card sure-rules"><div class="sure-title">half right</div><p class="sure-tag">How sure are you, really?</p>
        <ol><li><b>Write a stumper.</b> Everyone writes a hard trivia question, with its answer, that you think about <b>half</b> the table can answer.
          <small>Who was the Beatles' original drummer? Which man has won the most Grand Slam singles titles?</small></li>
          <li><b>Bet your confidence.</b> You get ${count >= 3 ? count : 'N'} chips, numbered 1 to ${count >= 3 ? count : 'N'} (one per player). For each question, answer it and bet one chip: high = sure, low = not so sure. Each chip can only be bet once.</li>
          <li><b>Keep or lose it.</b> The question's author checks the answers. Right: you keep the chip and score its number. Wrong: it's gone.</li>
          <li><b>Hit the sweet spot.</b> If exactly half the players who answered get your question right, you score ${count >= 3 ? count : 'N'} points (with an odd number answering, either count nearest half counts). But if <b>everyone</b> gets it, or <b>nobody</b> does, you lose ${count >= 3 ? count : 'N'}.</li>
          <li><b>Wrong answer key?</b> If the author's own answer was wrong, they can admit it, or everyone else can challenge it together. Then all the chips bet on it come back and the author loses ${count >= 3 ? count : 'N'}.</li></ol>
        ${state.ai ? `<p class="sure-ai-note">Claude, an AI, helps check the questions and answers, so what you type is sent to Anthropic (without your names).</p>` : ''}
        <div class="sure-rack demo">${demo}</div>
        <p>After every question has been asked, the highest total wins.</p></div>
      <button id="start" ${count < 3 || count > 10 ? 'disabled' : ''}>Everyone's in — deal!</button>
      <p class="sub">${count < 3 ? `half right needs at least 3 players: ${plural(3 - count, 'more')} to go.` : count > 10 ? "half right is for up to 10 players." : `${count} players · ${count} questions · chips 1–${count}.`}</p>`;
  }

  /** My chips: the ones left to bet (tappable while answering), plus what I've kept and lost. */
  function sureRack({ pick = false } = {}) {
    const sm = state.sure, me = state.me.name, c = sureColor(me);
    const left = sm.chips[me] ?? [];
    return `<div class="card sure-mine"><label>${pick ? 'Bet a chip: how sure are you?' : 'Your chips'}</label>
      <div class="sure-rack">${left.map((n) => pick
        ? `<button type="button" class="chip-btn ${surePick === n ? 'on' : ''}" data-chip="${n}" aria-label="Bet ${n}">${sureChip(n, c)}</button>`
        : sureChip(n, c)).join('') || '<small>None left.</small>'}</div>
      ${pick ? '<div class="sure-scale"><span>not sure</span><span>sure!</span></div>' : ''}
      ${(sm.kept[me]?.length || sm.lost[me]?.length) ? `<div class="sure-piles">
        <span>Kept ${sm.kept[me].map((n) => sureChip(n, c, 'small')).join('') || '—'}</span>
        <span>Lost ${sm.lost[me].map((n) => sureChip(n, c, 'small lost')).join('') || '—'}</span></div>` : ''}</div>`;
  }

  const sureQ = (sm, extra = '') => `<div class="sure-card"><span class="sure-qno"><span>Q ${sm.no} / ${sm.of}</span><span>from: ${esc(sm.authorName)}</span></span><p>${esc(sm.q)}</p>${extra}</div>`;

  /** The revealed question: the answer, then everyone's answer and chip, right or wrong. */
  function sureResults(L, big = false) {
    if (!L) return '';
    return `<div class="sure-card"><span class="sure-qno"><span>Q ${L.no} · answer</span><span>from: ${esc(L.author)}</span></span><p>${esc(L.q)}</p>
      <div class="sure-key ${L.cancelled ? 'struck' : ''}">${stShown('key') ? `<span class="sim-flip" ${stAt('key')}>${esc(L.a)}</span>` : stHidden('key')}</div></div>
      ${!stShown('bonus') ? '' : L.cancelled ? `<div class="sure-bonus miss">${L.cancelled === 'conceded' ? `${esc(L.author)} admits the answer was wrong` : 'Challenge upheld: the answer was wrong'}. All chips go back. ${esc(L.author)} <b>−${-L.bonus}</b></div>` : `<div class="sure-bonus ${L.bonus > 0 ? 'hit' : L.bonus < 0 ? 'miss' : ''}">${L.rightCount} of ${L.results.length} got it · ${L.bonus > 0 ? `${esc(L.author)} hit the sweet spot: <b>+${L.bonus}</b>`
        : L.bonus < 0 ? `${L.rightCount ? 'too easy' : 'too hard'}! ${esc(L.author)} <b>−${-L.bonus}</b>` : `nothing for ${esc(L.author)}`}</div>`}
      <ul class="sure-results ${big ? 'big' : ''}">${L.results.map((r, i) => !stShown(`r${i}`)
        ? `<li class="pending">${sureChip('?', '#bbb')}<span><b>${esc(r.name)}</b><small>…</small></span>${stHidden(`r${i}`)}</li>`
        : `<li class="${L.cancelled ? 'back' : r.right ? 'right' : 'wrong'} st-in" ${stAt(`r${i}`)}>
        ${sureChip(r.chip, sureColor(r.name), r.right || L.cancelled ? '' : 'lost')}<span><b>${esc(r.name)}</b><small>${esc(r.text)}</small></span>
        <em>${L.cancelled ? 'BACK' : r.right ? `+${r.chip}` : 'NO'}</em></li>`).join('')}</ul>`;
  }

  /** Where a challenge to the writer's answer stands (on every phone and the big screen). */
  function sureChallengeNews(sm) {
    const ch = sm.challenge;
    if (!ch) return '';
    if (ch.open) return `<b>${esc(ch.by)}</b> says ${esc(sm.authorName)}'s answer is wrong. ${ch.yes.length} of ${ch.need} agree.`;
    return ch.refused ? `${esc(ch.refused)} says the answer stands, so it counts.` : 'Not everyone agreed, so the answer stands.';
  }

  /** The challenge card at the reveal: raise one, vote on one, or (the writer) own up. */
  function sureChallengeCard(sm) {
    const ch = sm.challenge, news = sureChallengeNews(sm);
    const buttons = ch?.canVote ? `<div class="sure-vote"><button type="button" data-vote="1">It's wrong</button><button type="button" class="secondary" data-vote="">It stands</button></div>`
      : sm.canConcede ? '<button type="button" class="secondary" id="sure-concede">My answer was wrong</button>'
      : sm.canChallenge ? '<button type="button" class="secondary" id="sure-challenge">Challenge the answer</button>' : '';
    if (!news && !buttons) return '';
    const hint = ch?.canVote ? 'If everyone but the author agrees, all the chips go back.' : ch?.open && !sm.isAuthor ? 'Waiting for the others…' : '';
    return `<div class="card sure-challenge ${ch?.open ? 'open' : ''}">${news ? `<p>${news}</p>` : ''}${buttons}${hint ? `<small>${hint}</small>` : ''}</div>`;
  }

  function renderSure() {
    const sm = state.sure, me = state.me;
    const key = `${sm.no}`;
    if (surePickFor !== key) { surePick = sm.myAnswer?.chip ?? null; sureDraft = sm.myAnswer?.text ?? ''; surePickFor = key; }
    let stage = '';
    if (state.phase !== 'sure-write') sureWriting = null;
    if (state.phase === 'sure-write') {
      if (sureWriting?.code !== state.code) sureWriting = { code: state.code, q: sm.myQuestion?.q ?? '', a: sm.myQuestion?.a ?? '' };
      const left = state.players.filter((p) => p.connected && !sm.wroteQ[p.name]).map((p) => esc(p.name));
      stage = `<div class="sure-title">half right</div>
        <p class="sub">Write a hard trivia question that you think <b>half</b> the table can answer. If exactly half get it, you score ${sm.n} points; if everyone or no one does, you lose ${sm.n}. You'll check the answers.</p>
        ${sm.doubt ? `<div class="card sure-doubt"><label>Are you sure?</label><p>You wrote <b>${esc(sm.myQuestion?.a)}</b>, but the answer might be <b>${esc(sm.doubt)}</b>. A wrong answer can be challenged, and that costs you ${sm.n}. (The AI that checked can be wrong too.)</p>
          <button type="button" id="sure-keep">Keep my answer</button><button type="button" class="secondary" id="sure-fix">Let me change it</button></div>` : ''}
        <form class="card" id="sure-q-form"><label for="sure-q">${sm.myQuestion ? 'Your question (you can still change it)' : 'Your question'}</label>
          <textarea id="sure-q" maxlength="200" rows="3" placeholder="e.g. Who was the Beatles' original drummer?" required>${esc(sureWriting.q)}</textarea>
          <label for="sure-a">The answer</label>
          <input id="sure-a" maxlength="80" placeholder="e.g. Pete Best" value="${esc(sureWriting.a)}" required>
          <button type="submit">${sm.myQuestion ? 'Update' : 'Put it in the pot'}</button>${sm.checking ? '<small class="sure-busy">Checking your answer…</small>' : ''}</form>
        <p class="sub">${left.length ? `Waiting on ${left.join(', ')}…` : ''}</p>`;
    } else if (state.phase === 'sure-answer') {
      if (sm.mustAnswer) {
        stage = `${sureQ(sm)}
          <form class="card" id="sure-a-form"><label for="sure-ans">Your answer</label>
            <input id="sure-ans" maxlength="80" autocomplete="off" value="${esc(sureDraft)}" required></form>
          ${sureRack({ pick: true })}
          <button id="sure-send" ${surePick ? '' : 'disabled'}>${sm.myAnswer ? 'Update my bet' : surePick ? `Bet ${surePick}` : 'Pick a chip'}</button>
          <p class="sub">${sm.myAnswer ? `Locked in: “${esc(sm.myAnswer.text)}” for ${sm.myAnswer.chip}. You can change it until everyone's in. ` : ''}${sm.waitingOn.length ? `Waiting on ${sm.waitingOn.map(esc).join(', ')}…` : ''}</p>`;
      } else {
        stage = `${sureQ(sm, sm.a ? `<div class="sure-key small">Answer: ${esc(sm.a)}</div>` : '')}
          <p class="big">${sm.isAuthor ? "Your question! Everyone's betting…" : 'Everyone is answering…'}</p>
          <p class="sub">${sm.waitingOn.length ? `Waiting on ${sm.waitingOn.map(esc).join(', ')}…` : ''}</p>${sureRack()}`;
      }
    } else if (state.phase === 'sure-judge') {
      stage = sm.canJudge
        ? `${sureQ(sm, `<div class="sure-key">${esc(sm.a)}</div>`)}
           <p class="big">Check the answers</p><p class="sub">${sm.marking ? 'Marking them for you…' : "They're already marked; tap to change any call."} Close enough counts if you say so.</p>
           <ul class="sure-judge">${sm.toJudge.map((x) => `<li>${sureChip(x.chip, sureColor(x.name), 'small')}<span><b>${esc(x.name)}</b><small>${esc(x.text)}</small></span>
             <div class="sure-yn"><button type="button" class="${x.right ? 'on yes' : 'secondary'}" data-mark="${esc(x.name)}" data-right="1">✓</button><button type="button" class="${x.right ? 'secondary' : 'on no'}" data-mark="${esc(x.name)}" data-right="0">✗</button></div></li>`).join('')}</ul>
           <button id="sure-reveal" ${sm.marking ? 'disabled' : ''}>${sm.marking ? 'Checking…' : 'Reveal'}</button>`
        : `${sureQ(sm)}<p class="big">${esc(sm.authorName)} is checking the answers…</p>
           ${sm.myAnswer ? `<p class="sub">You said “${esc(sm.myAnswer.text)}” and bet ${sm.myAnswer.chip}.</p>` : ''}${sureRack()}`;
    } else if (state.phase === 'sure-reveal') {
      stage = !simShowDone() ? `${sureResults(sm.last)}${stSkip()}` : `${sureResults(sm.last)}
        ${sureChallengeCard(sm)}
        ${sm.challenge?.open ? '' : sm.canNext ? `<button id="sure-next">${sm.no >= sm.of ? 'Final scores' : 'Next question ➜'}</button>` : `<p class="sub">${esc(sm.authorName)} moves on when you're ready.</p>`}
        ${sureRack()}`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">half right${['sure-answer', 'sure-judge', 'sure-reveal'].includes(state.phase) ? ` · ${sm.no}/${sm.of}` : ''}</span></span></div>
      <section class="stage sure-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    document.getElementById('sure-q-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      socket.emit('sure-question', { q: document.getElementById('sure-q').value, a: document.getElementById('sure-a').value });
      document.activeElement?.blur();
    });
    for (const k of ['q', 'a']) document.getElementById(`sure-${k}`)?.addEventListener('input', (e) => { if (sureWriting) sureWriting[k] = e.target.value; });
    document.getElementById('sure-keep')?.addEventListener('click', () => socket.emit('sure-keep'));
    document.getElementById('sure-fix')?.addEventListener('click', () => { const el = document.getElementById('sure-a'); el.focus(); el.select(); });
    document.getElementById('sure-concede')?.addEventListener('click', () => { if (confirm(`Cancel this question? Everyone gets their chips back and you lose ${sm.n}.`)) socket.emit('sure-concede'); });
    document.getElementById('sure-challenge')?.addEventListener('click', () => socket.emit('sure-challenge'));
    app.querySelectorAll('[data-vote]').forEach((b) => (b.onclick = () => socket.emit('sure-vote', { agree: !!b.dataset.vote })));
    const send = () => {
      const text = document.getElementById('sure-ans').value.trim();
      if (!text) return document.getElementById('sure-ans').focus();
      if (surePick) { socket.emit('sure-answer', { text, chip: surePick }); document.activeElement?.blur(); }
    };
    document.getElementById('sure-ans')?.addEventListener('input', (e) => (sureDraft = e.target.value));
    document.getElementById('sure-a-form')?.addEventListener('submit', (e) => { e.preventDefault(); send(); });
    document.getElementById('sure-send')?.addEventListener('click', send);
    app.querySelectorAll('[data-chip]').forEach((b) => (b.onclick = () => { surePick = Number(b.dataset.chip); render(); }));
    app.querySelectorAll('[data-mark]').forEach((b) => (b.onclick = () => socket.emit('sure-mark', { name: b.dataset.mark, right: b.dataset.right === '1' })));
    document.getElementById('sure-reveal')?.addEventListener('click', () => socket.emit('sure-reveal'));
    document.getElementById('sure-next')?.addEventListener('click', () => socket.emit('sure-next'));
  }

  /** Half Right on the big screen. */
  function screenSure() {
    const sm = state.sure;
    if (state.phase === 'sure-write') {
      const left = state.players.filter((p) => p.connected && !sm.wroteQ[p.name]).map((p) => esc(p.name));
      return `<div class="sure-title big">half right</div><p class="screen-say">Everyone, write a hard trivia question on your phone. ${left.length ? `Waiting on ${left.join(', ')}.` : ''}</p>`;
    }
    if (state.phase === 'sure-answer') return `${sureQ(sm)}<p class="screen-say">Answer and bet a chip! ${sm.waitingOn.length ? `Waiting on ${sm.waitingOn.map(esc).join(', ')}.` : ''}</p>`;
    if (state.phase === 'sure-judge') return `${sureQ(sm)}<p class="screen-say">${esc(sm.authorName)} is checking the answers…</p>`;
    const news = simShowDone() && sureChallengeNews(sm);
    return `${sureResults(sm.last, true)}${news ? `<p class="screen-say">${news}</p>` : ''}`;
  }

  /** Everyone's kept chips, for the end. */
  function sureStandings() {
    const sm = state.sure;
    const rows = state.players.slice().sort((a, b) => b.score - a.score);
    return `<ul class="sure-standings">${rows.map((p) => `<li><b>${esc(p.name)}</b><span class="sure-rack small">${(sm.kept[p.name] ?? []).slice().sort((a, b) => b - a).map((n) => sureChip(n, sureColor(p.name), 'small')).join('') || '—'}${sm.bonus[p.name] ? `<span class="sure-bonus-chip ${sm.bonus[p.name] < 0 ? 'neg' : ''}">${sm.bonus[p.name] > 0 ? '+' : '−'}${Math.abs(sm.bonus[p.name])} as writer</span>` : ''}</span><em>${p.score}</em></li>`).join('')}</ul>`;
  }

  function sureOverHtml(big = false) {
    if (!simFinaleDone()) return `<div class="sure-title ${big ? 'big' : ''}">half right</div>${stSuspense(big)}`;
    const top = Math.max(...state.players.map((p) => p.score));
    const winners = state.players.filter((p) => p.score === top).map((p) => esc(p.name));
    return `${stConfetti()}<div class="sure-title ${big ? 'big' : ''}">half right</div>
      <p class="${big ? 'screen-big' : 'big'} sim-flip" ${simAt(simShow?.plan.names ?? 0)}>${winners.join(' & ')} ${winners.length > 1 ? 'tie' : 'wins'}!</p>
      <p class="sub">${plural(top, 'point')}${winners.length > 1 ? ' each' : ''}.</p>
      <div class="card"><label>Chips kept, plus points as a writer</label>${sureStandings()}</div>
      ${big ? '' : sureResults(state.sure.last)}`;
  }

  function renderSureOver() {
    app.innerHTML = `${sureOverHtml()}
      ${simFinaleDone() ? againControls() : ''}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // ---------- blackout (erasure poems) ----------
  // Every word is either showing or blacked out. A touch flips a word, and a swipe along a line does the same to
  // every word it crosses. While you work, blacked-out words can still be read faintly; the finished page is solid.
  let boWork = null; // your page in progress: { key, page, kept: Set of word numbers, sent }
  let boDrag = null; // the stroke being made: { hide, from: Set before it, last }
  let boSaveTimer;

  /** The kept words as lines of a poem, broken where the page breaks them. */
  function boLines(page, kept) {
    const keep = new Set(kept), out = [];
    let n = 0;
    for (const l of page.lines) {
      const words = l.words.filter((_, i) => keep.has(n + i));
      n += l.words.length;
      if (words.length) out.push(words.join(' ').replace(/— /g, '—'));
    }
    return out;
  }

  /** A book page. `edit` makes the words touchable and leaves the blacked-out ones faintly readable. */
  function boPage(page, kept, { edit = false, marks = null } = {}) {
    const keep = new Set(kept);
    let n = 0;
    const lines = page.lines.map((l) => {
      const start = n;
      const words = l.words.map((w, i) => {
        const id = n++, off = !keep.has(id), next = i + 1 < l.words.length;
        const gap = next ? `<i class="${off && !keep.has(id + 1) ? 'off' : ''} ${w.endsWith('—') ? 'tight' : ''}"></i>` : '';
        return `<span class="${off ? 'off' : marks?.[id] ?? ''}" ${edit ? `data-w="${id}" role="checkbox" tabindex="${id ? -1 : 0}" aria-checked="${!off}"` : ''}>${esc(w)}</span>${gap}`;
      }).join('');
      return `<div class="bo-line ${l.full ? 'full' : ''} ${l.first ? 'first' : ''}" data-start="${start}">${words}</div>`;
    }).join('');
    const poem = boLines(page, kept).join(' / ');
    return `<div class="bo-page ${edit ? 'edit' : ''}" ${edit ? 'id="bo-edit" aria-label="Your page. Words that are checked will show."' : `role="img" aria-label="${esc(`A poem from ${page.title}: ${poem}`)}"`}>
      <div class="bo-head"><em>${esc(page.title)}</em><span>${esc(page.author)}, ${page.year}</span></div>${lines}</div>`;
  }

  function boLobbyControls(count) {
    const rules = `<ol><li>Everyone gets the same page from a classic. If most of you want a different one, vote for a new page.</li><li>Black out words. Whatever you leave showing is your poem.</li><li>Guess who wrote each poem, and rate its heat. Then compare what you all found on the page.</li></ol>
      <p class="sub">With one or two players there's no guessing, just poems.</p>`;
    if (!state.me.isGM) return `<div class="card bo-rules">${rules}<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p></div>`;
    return `<div class="card bo-rules">${rules}</div>
      <button id="start" ${count > 6 ? 'disabled' : ''}>${count === 1 ? 'Start on my own' : 'Start'}</button>
      ${count > 6 ? '<p class="sub">blackout is for up to 6 players.</p>' : ''}`;
  }

  const boWaiting = (flags) => state.players.filter((p) => p.connected && !flags[p.name]).map((p) => p.name);
  const boWaitText = (names) => (names.length ? `Waiting on ${names.map(esc).join(', ')}…` : '');

  function boSend() {
    clearTimeout(boSaveTimer);
    boSaveTimer = setTimeout(() => { if (boWork && state?.phase === 'bo-write') socket.emit('bo-mark', { page: boWork.page, kept: [...boWork.kept] }); }, 500);
  }

  /** Redraw just the words that changed, so a stroke keeps going under the finger. */
  function boPaint() {
    const el = document.getElementById('bo-edit');
    if (!el) return;
    el.querySelectorAll('[data-w]').forEach((w) => {
      const id = Number(w.dataset.w), off = !boWork.kept.has(id);
      w.classList.toggle('off', off);
      w.setAttribute('aria-checked', !off);
      const gap = w.nextElementSibling;
      if (gap) gap.classList.toggle('off', off && !boWork.kept.has(id + 1));
    });
    const done = document.getElementById('bo-done'), n = boWork.kept.size;
    if (done) done.disabled = !n || n === boWork.total;
    const count = document.getElementById('bo-count');
    if (count) count.textContent = n === boWork.total ? 'Nothing blacked out yet' : n ? `${n === 1 ? '1 word' : `${n} words`} showing` : 'Now touch the words you want to keep';
  }

  function boSetUpPage() {
    const el = document.getElementById('bo-edit');
    const set = (id, hide) => { if (hide) boWork.kept.delete(id); else boWork.kept.add(id); };
    const wordAt = (e) => { const w = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('#bo-edit [data-w]'); return w ? Number(w.dataset.w) : null; };
    const lineOf = (id) => el.querySelector(`[data-w="${id}"]`).parentElement;
    el.onpointerdown = (e) => {
      const id = wordAt(e);
      if (id === null || boDrag || e.button) return;
      boDrag = { hide: boWork.kept.has(id), from: new Set(boWork.kept), last: id, pointer: e.pointerId };
      set(id, boDrag.hide);
      boPaint();
    };
    el.onpointermove = (e) => {
      if (!boDrag || e.pointerId !== boDrag.pointer) return;
      const id = wordAt(e);
      if (id === null || id === boDrag.last) return;
      // A quick swipe can jump over words on the same line: fill them in.
      const [a, b] = lineOf(id) === lineOf(boDrag.last) ? [Math.min(id, boDrag.last), Math.max(id, boDrag.last)] : [id, id];
      for (let i = a; i <= b; i++) set(i, boDrag.hide);
      boDrag.last = id;
      boPaint();
    };
    const end = (undo) => (e) => {
      if (!boDrag || e.pointerId !== boDrag.pointer) return;
      if (undo) boWork.kept = boDrag.from; // it was a scroll, not a stroke
      boDrag = null;
      boPaint();
      boSend();
      if (boStale) { boStale = false; render(); }
    };
    window.onpointerup = end(false);
    window.onpointercancel = end(true);
    // With a keyboard: arrows move between words, space flips one.
    el.onkeydown = (e) => {
      const id = Number(e.target.dataset?.w);
      if (Number.isNaN(id)) return;
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key] ?? { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); set(id, boWork.kept.has(id)); boPaint(); boSend(); return; }
      if (!step) return;
      e.preventDefault();
      let to = id + step;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const line = e.key === 'ArrowDown' ? lineOf(id).nextElementSibling : lineOf(id).previousElementSibling;
        to = line?.dataset.start === undefined ? -1 : Math.min(Number(line.dataset.start) + id - Number(lineOf(id).dataset.start), Number(line.dataset.start) + line.querySelectorAll('[data-w]').length - 1);
      }
      const next = el.querySelector(`[data-w="${to}"]`);
      if (!next) return;
      e.target.tabIndex = -1; next.tabIndex = 0; next.focus();
    };
    boPaint();
  }
  let boStale = false; // news came in mid-stroke: draw it when the stroke ends

  // ----- judging: who wrote each poem, and how hot is it (1 to 5 chilis) -----
  const HEAT_WORDS = ['mild', 'warm', 'hot', 'fiery', 'blazin’ hot'];
  let boPick = { key: null, guess: null, heat: null }; // this player's picks on the poem everyone's on
  /** Chilis for a heat: whole ones filled, the rest outlined. */
  const chiliRow = (h) => `<span class="chili-row" role="img" aria-label="${h == null ? 'not rated' : `${h} out of 5 chilis`}">${Array.from({ length: 5 }, (_, i) => `<span class="chili ${h != null && i < Math.round(h) ? 'on' : ''}">${I.chili}</span>`).join('')}</span>`;
  const heatText = (h) => (h == null ? 'nobody rated it' : `${h} ${h === 1 ? 'chili' : 'chilis'}: ${HEAT_WORDS[Math.min(4, Math.max(0, Math.round(h) - 1))]}`);
  const boGuessed = (p) => `${p.right.length ? `Guessed by ${p.right.map(esc).join(', ')}` : 'Nobody guessed it'}${p.my && !p.mine ? ` · you said ${esc(p.my.guess)}` : ''}`;
  function boHeadline(bo) {
    const won = bo.poems.filter((p) => p.won).map((p) => esc(p.by));
    return won.length ? `${won.join(' and ')} ${won.length > 1 ? 'tie for the hottest poem!' : 'wrote the hottest poem!'}` : 'The poems';
  }
  const boSharpest = (bo) => `Sharpest guess${bo.sharpest.length > 1 ? 'ers' : 'er'}: <b>${bo.sharpest.map(esc).join(' and ')}</b>`;

  /** One poem at a time: guess the poet, rate the heat. The poet sees the same buttons, so nobody can tell. */
  function boJudgeStage(bo, me) {
    const j = bo.judging, poem = bo.poems.find((p) => p.id === j.id), left = boWaiting(bo.voted);
    const key = `${state.code} ${bo.roundNo} ${j.id}`;
    if (boPick.key !== key) boPick = { key, guess: j.my?.guess ?? null, heat: j.my?.heat ?? null };
    return `<p class="sub">Poem ${j.at + 1} of ${j.of}</p>
      <p class="bo-read-big">${boLines(poem.page, poem.kept).map(esc).join('<br>')}</p>
      ${poem.mine ? '<p class="bo-yours">This one’s yours! Keep a straight face and pick anyone. Your picks don’t count.</p>' : ''}
      <p class="bo-ask">Who wrote it?</p>
      <div class="bo-who">${j.poets.map((n) => `<button type="button" class="${boPick.guess === n ? '' : 'secondary'}" data-bo-guess="${esc(n)}" aria-pressed="${boPick.guess === n}">${avatar(n)}<span>${esc(n)}</span></button>`).join('')}</div>
      <p class="bo-ask">How hot is it?</p>
      <div class="chilis">${HEAT_WORDS.map((w, i) => `<button type="button" class="chili ${i < (boPick.heat ?? 0) ? 'on' : ''}" data-bo-heat="${i + 1}" aria-label="${i + 1}: ${w}" aria-pressed="${boPick.heat === i + 1}">${I.chili}</button>`).join('')}</div>
      <p class="chili-word">${boPick.heat ? HEAT_WORDS[boPick.heat - 1] : 'mild … blazin’ hot'}</p>
      <p class="sub">${j.my ? `You’re in, and can change it until everyone is. ${boWaitText(left)}` : boPick.guess || boPick.heat ? 'Pick both, and you’re in.' : boWaitText(left)}</p>
      ${me.isGM && left.length && Object.values(bo.voted).some(Boolean) ? '<button class="link" id="bo-close">Move on without them</button>' : ''}
      <p class="sub">On the page, from <em>${esc(poem.page.title)}</em>:</p>${boPage(poem.page, poem.kept)}`;
  }

  /** The show: a drum roll for each poem as the game master turns to it. Then the hottest, if they were rated. */
  function boPlan(bo) {
    if (bo.show) return stagePlan([{ id: `p${bo.poems.at(-1).id}`, drum: 1800, gap: 400 }]); // (done as soon as it's shown)
    boTurn = bo.judged ? 0 : bo.poems.length; // the big screen starts with the winner, or with everyone's poems together
    return stagePlan([], { finale: bo.judged });
  }
  let boStep = null; // the page of the show this phone last drew, to start each at the top
  /** Who wrote it (hidden until its drum roll ends), its heat, and who guessed it. */
  function boCredit(p, big = false) {
    const id = `p${p.id}`;
    if (!stShown(id)) return `<p class="bo-reveal-by ${big ? 'big' : ''}">by ${stHidden(id)}</p>`;
    return `<div class="bo-reveal-by sim-flip" ${stAt(id)}><p class="${big ? 'big' : ''}">by <b>${esc(p.by)}</b>${p.mine ? ' (you)' : ''}</p>
      <p>${chiliRow(p.heat)} ${heatText(p.heat)}</p><p class="sub">${boGuessed(p)}</p></div>`;
  }
  /** Without judging, nobody has seen the poem yet: the drum roll is for the poem itself. */
  const boDrumming = (bo, big) => stSuspense(big, bo.poems.at(-1).mine && !big ? 'And you found…' : `And ${esc(bo.poems.at(-1).by)} found…`);

  /** The vote for a new page. Alone, it's just a button. */
  const boNewPage = ({ votes, need, mine }, solo) => (solo ? '<button class="link" id="bo-new-page">Give me a different page</button>'
    : `<div class="bo-new-page"><button type="button" class="link" id="bo-new-page">${mine ? 'Take back my vote for a new page' : 'Vote for a new page'}</button>
      ${votes ? `<p class="sub">${votes} of the ${need} votes needed for a new page</p>` : ''}</div>`);
  /** What everyone made of the same page: each word that anyone kept, and who kept the ones that more than one did. */
  function boShared(bo) {
    const { poems } = bo;
    if (poems.length < 2 || poems.some((p) => p.page.title !== poems[0].page.title || p.page.lines[0].words.join(' ') !== poems[0].page.lines[0].words.join(' '))) return null;
    const words = poems[0].page.lines.flatMap((l) => l.words), by = {};
    for (const p of poems) for (const i of p.kept) (by[i] ??= []).push(p.by);
    const kept = Object.keys(by).map(Number), shared = kept.filter((i) => by[i].length > 1).sort((a, b) => by[b].length - by[a].length || a - b);
    return { page: poems[0].page, kept, marks: Object.fromEntries(shared.map((i) => [i, by[i].length === poems.length ? 'all' : 'some'])),
      shared: shared.map((i) => ({ word: words[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || words[i], by: by[i], all: by[i].length === poems.length })) };
  }
  function boSharedList(t, most) {
    if (!t.shared.length) return '<p class="sub">Not one word was kept by more than one of you.</p>';
    const more = t.shared.length - most;
    return `<ul class="bo-shared">${t.shared.slice(0, most).map((w) => `<li><b class="${w.all ? 'all' : 'some'}">${esc(w.word)}</b> ${w.all ? (w.by.length > 2 ? 'everyone' : 'both of you') : w.by.map(esc).join(', ')}</li>`).join('')}</ul>${more > 0 ? `<p class="sub">and ${more} more</p>` : ''}`;
  }
  function boTogether(bo) {
    const t = boShared(bo);
    return t ? `<div class="bo-entry bo-together"><p class="big">All your poems on one page</p><p class="sub">Every word that anyone kept. The highlighted ones were kept by more than one of you.</p>${boPage(t.page, t.kept, { marks: t.marks })}${boSharedList(t, 12)}</div>` : '';
  }

  function renderBlackout() {
    if (boDrag && state.phase === 'bo-write' && !state.blackout.mine?.done) { boStale = true; return; }
    boDrag = null;
    const bo = state.blackout, me = state.me;
    let stage = '';
    const solo = state.players.length === 1;
    const host = esc(state.host?.name ?? 'the host');
    if (state.phase === 'bo-write' && bo.mine) {
      const { mine } = bo;
      const key = `${state.code} ${bo.roundNo} ${mine.id}`;
      const total = mine.page.lines.reduce((n, l) => n + l.words.length, 0);
      if (boWork?.key !== key) boWork = { key, page: mine.id, total, kept: new Set(mine.kept ?? Array.from({ length: total }, (_, i) => i)) };
      const left = boWaiting(bo.done);
      if (mine.done) {
        stage = `<p class="big">Your poem is in</p><p class="sub">${boWaitText(left)}</p>${boPage(mine.page, mine.kept)}
          <button class="secondary" id="bo-undo">Keep working on it</button>`;
      } else {
        stage = `${bo.newPage.switched && !solo ? '<p class="sub"><b>Most of you voted for a new page, so here it is.</b></p>' : ''}<p class="sub">${solo ? '' : 'Everyone has this same page. '}Touch a word to black it out, or swipe along a line. Touch it again to bring it back.</p>
          <div class="bo-tools"><button type="button" class="secondary" id="bo-all">Black out everything</button><button type="button" class="secondary" id="bo-clear">Start over</button></div>
          ${boPage(mine.page, boWork.kept, { edit: true })}
          <p class="sub" id="bo-count" aria-live="polite"></p>
          <button id="bo-done">${solo ? 'Finish my poem' : 'Hand in my poem'}</button>`;
      }
      stage += boNewPage(bo.newPage, solo);
      if (me.isGM && !solo && Object.values(bo.done).some(Boolean) && left.length) stage += `<button class="link" id="bo-close">Call time (unfinished pages are collected as they are)</button>`;
      stage += boInvitation();
    } else if (state.phase === 'bo-write') {
      stage = '<p class="big">Everyone is writing…</p><p class="sub">You\'ll be in the next round.</p>';
    } else if (state.phase === 'bo-vote' && bo.judging) {
      stage = boJudgeStage(bo, me);
    } else if (state.phase === 'bo-reveal' && bo.show) { // one poem at a time, as the game master turns the pages
      const p = bo.poems.at(-1), { at, of } = bo.show, last = at + 1 === of;
      const next = !simShowDone() ? '' : me.isGM ? `<button id="bo-show" class="bo-turn">${!last ? 'Next poem' : bo.judged ? 'And the hottest poem is…' : 'Compare them'}</button>` : `<p class="sub">${host} turns the page.</p>`;
      const count = `<p class="sub">Poem ${at + 1} of ${of}</p>`;
      if (bo.judged) stage = `${count}${boCredit(p)}${stSkip()}${boPage(p.page, p.kept)}${next}`;
      else if (!simShowDone()) stage = `${count}${boDrumming(bo)}`;
      else stage = `${count}<p class="big sim-flip" ${stAt(`p${p.id}`)}>${p.mine ? 'Your poem' : `${esc(p.by)}’s poem`}</p>${boPage(p.page, p.kept)}${next}`;
    } else if (state.phase === 'bo-reveal' && !simFinaleDone()) {
      stage = stSuspense(false, 'And the hottest poem is…');
    } else if (state.phase === 'bo-reveal') {
      const { judged } = bo;
      const poems = judged ? [...bo.poems].sort((a, b) => (b.heat ?? 0) - (a.heat ?? 0)) : bo.poems;
      stage = `${stConfetti()}<p class="big sim-flip" ${stWinner()}>${judged ? boHeadline(bo) : solo ? 'Your poem' : 'The poems'}</p>
        ${judged && bo.sharpest.length ? `<p class="sub">${boSharpest(bo)}</p>` : ''}
        ${boTogether(bo)}
        ${boInvitation()}
        ${poems.map((p) => `<div class="bo-entry ${p.won ? 'won' : ''}">${boPage(p.page, p.kept)}
          <div class="bo-by"><span>${p.won ? `${I.trophy} ` : ''}${solo ? '' : `<b>${esc(p.by)}</b>${p.mine ? ' (you)' : ''}`}${judged ? ` · ${chiliRow(p.heat)} ${p.heat ?? ''}` : ''}</span>
            <button type="button" class="link" data-bo-save="${p.id}">Save as a picture</button></div>
          ${judged ? `<p class="sub bo-guessed">${boGuessed(p)}</p>` : ''}</div>`).join('')}
        ${me.isGM ? `<button id="bo-next">${solo ? 'Another page' : 'New page, same players'}</button><button class="link" id="again">Back to the lobby${solo ? '' : ' (lets more people join, and resets points)'}</button>`
          : `<p class="sub">${host} can hand out a new page.</p>`}`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">blackout</span></span><span>Page ${bo.roundNo}</span></div>
      <section class="stage bo-stage">${stage}</section>
      ${solo ? '' : playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    const click = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
    if (document.getElementById('bo-edit')) boSetUpPage();
    wireInvitation();
    const all = () => Array.from({ length: boWork.total }, (_, i) => i);
    click('bo-all', () => { boWork.kept = new Set(); boPaint(); boSend(); });
    click('bo-clear', () => { boWork.kept = new Set(all()); boPaint(); boSend(); });
    click('bo-done', () => { clearTimeout(boSaveTimer); socket.emit('bo-done', { done: true, page: boWork.page, kept: [...boWork.kept] }); window.scrollTo(0, 0); });
    click('bo-undo', () => socket.emit('bo-done', { done: false }));
    click('bo-new-page', () => {
      const { votes, need, mine } = bo.newPage, decides = !mine && votes + 1 >= need;
      const lose = solo ? boWork.kept.size < boWork.total && 'Swap this page for another? What you have done here will be lost.' : 'Yours is the deciding vote: everyone gets a new page, and what you’ve all done on this one will be lost. Go ahead?';
      if (!decides || !lose || confirm(lose)) socket.emit('bo-new-page', { page: boWork.page, on: !mine });
    });
    click('bo-close', () => { if (confirm(state.phase === 'bo-vote' ? 'On to the next poem, without whoever hasn’t picked?' : 'Call time? Anyone still working hands in their page as it is.')) socket.emit('bo-close'); });
    click('bo-show', () => socket.emit('bo-show', { at: bo.show.at + 1 }));
    const step = `${state.code} ${bo.roundNo} ${state.phase} ${bo.show?.at}`;
    if (boStep !== step) { if (boStep && state.phase === 'bo-reveal') window.scrollTo(0, 0); boStep = step; }
    click('bo-next', () => { socket.emit('bo-next'); window.scrollTo(0, 0); });
    click('again', () => socket.emit('playAgain'));
    // A pick goes in once there's both a guess and a heat; either can change until everyone's in.
    const pick = () => { if (bo.judging && boPick.guess && boPick.heat) socket.emit('bo-judge', { id: bo.judging.id, guess: boPick.guess, heat: boPick.heat }); render(); };
    app.querySelectorAll('[data-bo-guess]').forEach((b) => (b.onclick = () => { boPick.guess = b.dataset.boGuess; pick(); }));
    app.querySelectorAll('[data-bo-heat]').forEach((b) => (b.onclick = () => { boPick.heat = Number(b.dataset.boHeat); pick(); }));
    app.querySelectorAll('[data-bo-save]').forEach((b) => (b.onclick = () => boSavePicture(bo.poems.find((p) => p.id === Number(b.dataset.boSave)))));
  }

  /** A finished page as a picture. */
  async function boSavePicture(poem) {
    const W = 1080, pad = 70, em = (W - 2 * pad) / state.blackout.lineEm, step = em * 1.85;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    const font = (style, size) => `${style} ${size}px "EB Garamond", Garamond, "Times New Roman", serif`;
    await Promise.all([document.fonts.load(font('400', em)), document.fonts.load(font('italic 400', em))]).catch(() => {});
    c.width = W;
    const signed = poem.by && state.players.length > 1;
    c.height = Math.round(pad * 2 + em * (signed ? 3.6 : 2) + step * poem.page.lines.length);
    ctx.fillStyle = '#f6f0e1';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#5d564a';
    ctx.textBaseline = 'middle';
    ctx.font = font('italic 400', em * 0.78);
    ctx.fillText(poem.page.title, pad, pad + em * 0.3);
    const credit = `${poem.page.author}, ${poem.page.year}`;
    ctx.font = font('400', em * 0.78);
    ctx.fillText(credit, W - pad - ctx.measureText(credit).width, pad + em * 0.3);
    if (signed) ctx.fillText(`${poem.by}, after ${poem.page.author}`, pad, c.height - pad - em * 0.2);
    const keep = new Set(poem.kept);
    let n = 0;
    ctx.font = font('400', em);
    poem.page.lines.forEach((l, row) => {
      const y = pad + em * 2 + step * (row + 0.5), indent = l.first ? em * 1.2 : 0;
      const widths = l.words.map((w) => ctx.measureText(w).width);
      const gaps = l.words.slice(0, -1).map((w) => (w.endsWith('—') ? 0 : 1)), loose = gaps.reduce((a, b) => a + b, 0);
      const free = W - 2 * pad - indent - widths.reduce((a, b) => a + b, 0);
      const gap = l.full && loose ? free / loose : em * 0.27;
      let x = pad + indent;
      l.words.forEach((w, i) => {
        const id = n++, off = !keep.has(id), space = (gaps[i] ?? 0) * gap;
        if (off) {
          const joined = i + 1 < l.words.length && !keep.has(id + 1);
          ctx.fillStyle = '#131313';
          ctx.fillRect(x - em * 0.08, y - step * 0.42, widths[i] + em * 0.16 + (joined ? space : 0), step * 0.84);
        } else { ctx.fillStyle = '#1c1915'; ctx.fillText(w, x, y); }
        x += widths[i] + space;
      });
    });
    return sharePicture(c, 'blackout-poem.png');
  }

  /** A finished canvas as a PNG: shared on a phone, downloaded elsewhere. */
  async function sharePicture(c, name) {
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], name, { type: 'image/png' });
    if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
      const shared = await navigator.share({ files: [file] }).then(() => true, (e) => e.name === 'AbortError'); // they closed the sheet
      if (shared) return;
    }
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: file.name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // On the big screen the poems take turns, each page beside its poem in large type.
  let boTurn = 0;
  setInterval(() => { if (displayCode && state?.game === 'blackout' && state.blackout?.poems.length > 1 && state.phase === 'bo-reveal' && !state.blackout.show && simFinaleDone()) { boTurn++; render(); } }, Number(new URLSearchParams(location.search).get('turn')) || 9000);
  /** A poem as big as the screen allows, with a line under it. */
  const boShow = (p, credit) => `<div class="bo-show" style="--lines:${p.page.lines.length};--poem:${boLines(p.page, p.kept).length || 1}">${boPage(p.page, p.kept)}
      <div class="bo-read"><p class="bo-poem">${boLines(p.page, p.kept).map(esc).join('<br>')}</p><div class="bo-credit">${credit}</div></div></div>`;
  function screenBlackout() {
    const bo = state.blackout;
    if (state.phase === 'bo-write') {
      const left = boWaiting(bo.done);
      const say = `${left.length === state.players.length ? 'Touch a word on your phone, or swipe along a line.' : boWaitText(left)}${bo.newPage.votes && state.players.length > 1 ? ` ${bo.newPage.votes} of the ${bo.newPage.need} votes needed for a new page.` : ''}`;
      if (!bo.page) return `<p class="screen-say">${say}</p>`;
      const words = bo.page.lines.reduce((n, l) => n + l.words.length, 0);
      return `<div class="bo-show" style="--lines:${bo.page.lines.length};--poem:4">${boPage(bo.page, Array.from({ length: words }, (_, i) => i))}
        <div class="bo-read"><p class="screen-big">One page.<br>${state.players.length > 1 ? `${state.players.length} poems.` : 'One poem.'}</p><p class="screen-say">${say}</p></div></div>`;
    }
    const from = (p) => `<p>from <em>${esc(p.page.title)}</em></p>`;
    if (state.phase === 'bo-vote' && bo.judging) {
      const j = bo.judging, p = bo.poems.find((x) => x.id === j.id);
      return `${boShow(p, from(p))}<p class="screen-say">Poem ${j.at + 1} of ${j.of}. Who wrote it? How hot is it? Pick on your phone. ${boWaitText(boWaiting(bo.voted))}</p>`;
    }
    const { judged } = bo;
    if (state.phase === 'bo-reveal' && bo.show) {
      if (!judged && !simShowDone()) return boDrumming(bo, true);
      const p = bo.poems.at(-1);
      return `${boShow(p, `${judged ? boCredit(p, true) : `<p>by <b>${esc(p.by)}</b></p>`}${from(p)}`)}<p class="screen-say">Poem ${bo.show.at + 1} of ${bo.show.of}</p>`;
    }
    if (state.phase === 'bo-reveal' && !simFinaleDone()) return stSuspense(true, 'And the hottest poem is…');
    const poems = state.phase === 'bo-reveal' && judged ? [...bo.poems].sort((a, b) => (b.heat ?? 0) - (a.heat ?? 0)) : bo.poems;
    if (!poems.length) return '<p class="screen-say">No poems this time.</p>';
    const together = boShared(bo), slides = poems.length + (together ? 1 : 0), at = boTurn % slides, p = poems[at];
    if (!p) return `<div class="bo-show" style="--lines:${together.page.lines.length};--poem:8">${boPage(together.page, together.kept, { marks: together.marks })}
      <div class="bo-read"><p class="screen-big">All together</p><p class="screen-say">Highlighted words were kept by more than one of you.</p>${boSharedList(together, 8)}</div></div>`;
    const credit = p.by ? `<p>${p.won ? `${I.trophy} ` : ''}<b>${esc(p.by)}</b>${judged ? ` · ${chiliRow(p.heat)} ${p.heat ?? ''}` : ''}</p>` : '';
    return `${judged ? stConfetti() : ''}${boShow(p, `${credit}${from(p)}`)}
      <p class="screen-say">${judged ? `${boHeadline(bo)} ${bo.sharpest.length ? `${boSharpest(bo)}. ` : ''}` : ''}${poems.length > 1 ? `Poem ${at + 1} of ${poems.length}. ` : ''}You can put yours in the anthology from your phone.</p>`;
  }

  // ---------- the anthology: shared blackout poems anyone can read and heart ----------
  let antho = null; // { sort, poems, next, total }, or { error }
  async function loadAnthology(sort, from = 0) {
    const res = await new Promise((r) => socket.timeout(15000).emit('anthology', { sort, from, device }, (err, x) => r(err ? { ok: false } : x)));
    const before = from && antho?.poems ? antho.poems : [];
    antho = res.ok ? { sort, next: res.next, total: res.total, poems: [...before, ...res.poems.filter((p) => !before.some((q) => q.id === p.id))] } : { sort, error: true };
    drawAnthology();
  }

  const heartLabel = (p) => `${p.hearts === 1 ? '1 heart' : `${p.hearts} hearts`}${p.mine ? '' : p.hearted ? '. Take back your heart' : '. Give this poem a heart'}`;
  const heartInside = (p) => `${p.hearted || p.mine ? I.heart : I.heartless}<span>${p.hearts}</span>`;

  /** The anthology on its own page. The blackout page shows the same poems under its form. */
  function renderAnthology() {
    app.innerHTML = `
      <a class="back" href="#">← All games</a>
      <header class="setup-head"><span class="tile-icon">${I.page}</span>
        <div><h2>the anthology</h2><p class="sub">Poems made by blacking out pages of classics.</p></div></header>
      <section id="antho-box"></section>
      <a class="antho-make" href="#blackout">Make a poem of your own</a>
      ${reportLink()}`;
    drawAnthology();
  }

  /** Fill in the poems, leaving the rest of the page (a half-filled form, say) alone. */
  function drawAnthology() {
    const box = document.getElementById('antho-box');
    if (!box) return;
    if (!antho) { antho = { sort: 'new', loading: true }; loadAnthology('new'); }
    const { poems, sort, next, total } = antho;
    const list = antho.error ? '<p class="sub">The anthology wouldn\'t open. <button type="button" class="link" id="antho-again">Try again</button></p>'
      : !poems ? '<p class="sub">Opening the anthology…</p>'
      : !poems.length ? '<p class="sub">No poems yet. Yours could be the first.</p>'
      : `<div class="antho">${poems.map((p) => `<article class="bo-entry" data-poem="${esc(p.id)}">${boPage(p.page, p.kept)}
          <div class="bo-by"><span>${p.by ? `${esc(p.by)}, after` : 'after'} ${esc(p.page.author)}${p.mine ? ' (yours)' : ''}</span>
            ${p.mine ? `<span class="antho-heart" role="img" aria-label="${heartLabel(p)}">${heartInside(p)}</span>`
              : `<button type="button" class="antho-heart" data-heart aria-pressed="${p.hearted}" aria-label="${heartLabel(p)}">${heartInside(p)}</button>`}</div>
          <button type="button" class="link antho-small" ${p.mine ? 'data-take-out>Take it out' : 'data-flag>Report this poem'}</button></article>`).join('')}</div>
        ${next === null ? '' : '<button type="button" class="secondary" id="antho-more">Show more poems</button>'}`;
    box.innerHTML = `
      ${poems?.length ? `<p class="sub">${total === 1 ? '1 poem' : `${total} poems`} so far</p><div class="antho-sort" role="group" aria-label="Order">${[['new', 'Newest'], ['loved', 'Most hearts']].map(([key, text]) => `<button type="button" class="secondary" data-sort="${key}" aria-pressed="${sort === key}">${text}</button>`).join('')}</div>` : ''}
      ${list}`;
    const click = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
    click('antho-again', () => { antho = null; drawAnthology(); });
    click('antho-more', (e) => { e.currentTarget.disabled = true; loadAnthology(sort, next); });
    box.querySelectorAll('[data-sort]').forEach((b) => (b.onclick = () => loadAnthology(b.dataset.sort)));
    const poemAt = (el) => antho.poems.find((p) => p.id === el.closest('[data-poem]').dataset.poem);
    const drop = (p) => { antho.poems = antho.poems.filter((x) => x !== p); antho.total--; drawAnthology(); };
    box.querySelectorAll('[data-heart]').forEach((b) => (b.onclick = () => {
      const p = poemAt(b);
      const show = () => { b.innerHTML = heartInside(p); b.setAttribute('aria-pressed', p.hearted); b.setAttribute('aria-label', heartLabel(p)); };
      p.hearted = !p.hearted;
      p.hearts += p.hearted ? 1 : -1;
      show();
      socket.emit('anthology-heart', { id: p.id, device, on: p.hearted }, (res) => {
        if (res.ok) p.hearts = res.hearts;
        else { p.hearted = !p.hearted; p.hearts += p.hearted ? 1 : -1; toast("That heart didn't go through."); }
        if (b.isConnected) show();
      });
    }));
    box.querySelectorAll('[data-flag]').forEach((b) => (b.onclick = () => {
      if (!confirm("Report this poem because it doesn't belong on a page for all ages? You won't see it again, and if others report it too, nobody will.")) return;
      const p = poemAt(b);
      socket.emit('anthology-report', { id: p.id, device }, (res) => { if (!res.ok) return toast("That report didn't go through."); drop(p); toast('Thank you. You won\'t see that poem again.'); });
    }));
    box.querySelectorAll('[data-take-out]').forEach((b) => (b.onclick = () => {
      if (!confirm('Take your poem out of the anthology? Its hearts will be lost.')) return;
      const p = poemAt(b);
      socket.emit('anthology-remove', { id: p.id, device }, (res) => (res.ok ? drop(p) : toast("That didn't work. Try again.")));
    }));
  }

  /** In a game of blackout: the invitation to put your poem in the anthology. */
  function boInvitation() {
    const { share } = state.blackout;
    if (!share) return '';
    const read = '<a href="/#anthology" target="_blank" rel="noopener">Read the anthology</a>';
    if (state.phase === 'bo-write') return share.id ? '' : `<button type="button" class="link" data-share ${share.busy ? 'disabled' : ''}>${share.busy ? 'Adding your last poem…' : 'Put my last poem in the anthology'}</button>`;
    return `<div class="card bo-share">${share.id ? `<p><b>Your poem is in the anthology.</b></p><p class="sub">${read} <button type="button" class="link" data-unshare>Take it out</button></p>`
      : `<p><b>Put your poem in the anthology?</b></p><p class="sub">Anyone who visits xandyland can read it and give it a heart. ${share.initial ? `It's signed with only your first initial, ${esc(share.initial)}` : "It won't be signed."}</p>
        <button type="button" data-share ${share.busy ? 'disabled' : ''}>${share.busy ? 'Adding it…' : 'Add my poem'}</button><p class="sub">${read}</p>`}</div>`;
  }
  function wireInvitation() {
    const send = (b, on) => {
      b.disabled = true;
      socket.emit('bo-share', { on, device }, (res) => {
        if (!res.ok) { toast(res.error ?? "That didn't work. Try again."); return render(); }
        if (on) toast('Your poem is in the anthology.');
      });
    };
    app.querySelectorAll('[data-share]').forEach((b) => (b.onclick = () => send(b, true)));
    app.querySelectorAll('[data-unshare]').forEach((b) => (b.onclick = () => { if (confirm('Take your poem out of the anthology?')) send(b, false); }));
  }

  // ---------- consequences and exquisite corpse: pages that go around the table ----------
  const PASS_INKS = [['Black', '#1d1a1a'], ['Red', '#b3122b'], ['Gold', '#f5ac00']];
  const PASS_PEN = 13; // how thick the pen is, where the page is 1000 wide
  const PASS_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; // points are packed as in pass.js
  const passPack = (pts) => pts.map((pt) => pt.map((v) => { const n = Math.round(v); return PASS_DIGITS[n >> 6] + PASS_DIGITS[n & 63]; }).join('')).join('');
  const passUnpack = (p) => (p.match(/.{4}/g) ?? []).map((s) => [0, 2].map((i) => PASS_DIGITS.indexOf(s[i]) * 64 + PASS_DIGITS.indexOf(s[i + 1])));
  const passPath = (pts) => `M${pts.map((p) => p.map((v) => Math.round(v * 10) / 10).join(' ')).join('L')}${pts.length === 1 ? 'h.1' : ''}`; // a tap leaves a dot
  const passLines = (lines) => lines.map(({ c, p }) => `<path d="${passPath(passUnpack(p))}" stroke="${PASS_INKS[c]?.[1]}"/>`).join('');

  /** The same line with far fewer points: drops any that sit (nearly) on the way between their neighbors. */
  function passSimplify(pts, off = 1.6) {
    if (pts.length < 3) return pts;
    const [a, b] = [pts[0], pts.at(-1)], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let far = 0, at = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i];
      const d = len ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / len : Math.hypot(p[0] - a[0], p[1] - a[1]);
      if (d > far) { far = d; at = i; }
    }
    if (far <= off) return len ? [a, b] : [a];
    return [...passSimplify(pts.slice(0, at + 1), off).slice(0, -1), ...passSimplify(pts.slice(at), off)];
  }

  let passMode = store.getItem('passMode') || 'last';
  function passLobbyControls(count) {
    const draws = state.game === 'consequences';
    const rules = draws
      ? `<ol><li>Everyone starts a drawing. You have 60 seconds, three colors and no eraser.</li><li>All the drawings move on to the next person, who sees only the bottom edge of yours and carries on from there.</li><li>At the end, each one unrolls.</li></ol>`
      : `<ol><li>Everyone starts a story by writing one sentence.</li><li>All the stories move on to the next person, who adds one sentence.</li><li>At the end, read them out loud.</li></ol>`;
    if (!state.me.isGM) return `<div class="card bo-rules">${rules}<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p></div>`;
    setTimeout(() => app.querySelectorAll('[data-pass-mode]').forEach((b) => (b.onclick = () => { passMode = b.dataset.passMode; store.setItem('passMode', passMode); render(); })));
    const pick = (key, icon, name, text) => `<button type="button" class="style-opt ${passMode === key ? 'on' : ''}" data-pass-mode="${key}" aria-pressed="${passMode === key}"><span class="style-icon">${icon}</span><b>${name}</b><small>${text}</small></button>`;
    return `<div class="card bo-rules">${rules}</div>
      ${draws ? '' : `<div class="card"><label>What you can see</label><div class="styles">${pick('last', I.fold, 'Only the last line', 'Nobody knows the whole story until the end.')}${pick('all', I.page, 'Everything so far', 'Build one story together.')}</div></div>`}
      <button id="start" ${count < 2 || count > 8 ? 'disabled' : ''}>Everyone's in. Start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player.' : count > 8 ? 'This game is for up to 8 players.' : `${count} ${draws ? 'drawings' : 'stories'}, all going around at once.`}</p>`;
  }

  // The clock: the server says how long is left, and this phone counts it down.
  let passEnds = null;
  const passLeft = () => (passEnds === null ? Infinity : passEnds - performance.now());
  function passTick() {
    const g = state?.pass;
    if (!g || state.phase !== 'pass-make' || passEnds === null) return;
    const left = passLeft(), ready = left > g.drawMs + 80;
    document.querySelectorAll('[data-pass-clock]').forEach((el) => {
      const secs = Math.max(0, Math.ceil(Math.min(left, g.drawMs) / 1000));
      if (el.textContent !== String(secs)) el.textContent = secs;
      el.classList.toggle('low', secs <= 10);
    });
    const cover = document.getElementById('pass-cover');
    if (cover) {
      const text = ready ? `Get ready… ${Math.ceil((left - g.drawMs) / 1000)}` : left <= 0 ? "Time's up!" : '';
      if (cover.textContent !== text) cover.textContent = text;
      cover.hidden = !text;
    }
    if (left <= 0) { passPenUp?.(); passTimeUp?.(); }
  }
  setInterval(passTick, 100);

  let passInk = 0;
  let passPenUp = null; // finishes the line being drawn
  function passSetUpPad() {
    const g = state.pass, { w, h, points } = g.size, turn = g.turn;
    const svg = document.getElementById('pass-pad'), ink = document.getElementById('pass-ink');
    let used = (g.mine.part ?? []).reduce((n, l) => n + l.p.length / 4, 0);
    let pen = null; // { id, pts, el }: the line being drawn. pts is null while the pen is off the page
    const open = () => passLeft() > 0 && passLeft() <= g.drawMs + 80 && !svg.classList.contains('locked');
    const at = (e) => { const r = svg.getBoundingClientRect(), v = svg.viewBox.baseVal; return [(e.clientX - r.left) * v.width / r.width + v.x, (e.clientY - r.top) * v.height / r.height + v.y]; };
    const inside = ([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h;
    const onPage = ([x, y]) => [Math.min(w, Math.max(0, x)), Math.min(h, Math.max(0, y))];
    const begin = (p) => {
      pen.pts = [p];
      pen.el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      pen.el.setAttribute('stroke', PASS_INKS[passInk][1]);
      pen.ink = passInk;
      ink.append(pen.el);
    };
    const finish = () => {
      if (!pen?.pts) return;
      const pts = passSimplify(pen.pts);
      used += pts.length;
      pen.el.setAttribute('d', passPath(pts));
      if (used <= points) socket.emit('pass-line', { turn, line: { c: pen.ink, p: passPack(pts) } }); else pen.el.remove();
      pen.pts = null;
    };
    const move = (p) => {
      if (inside(p)) { if (!pen.pts) begin(p); else pen.pts.push(p); } else if (pen.pts) { pen.pts.push(onPage(p)); pen.el.setAttribute('d', passPath(pen.pts)); return finish(); }
      if (pen.pts) pen.el.setAttribute('d', passPath(pen.pts));
    };
    svg.onpointerdown = (e) => {
      if (pen || e.button || !open()) return;
      e.preventDefault();
      try { svg.setPointerCapture(e.pointerId); } catch { /* keep drawing without capture */ }
      pen = { id: e.pointerId, pts: null };
      move(at(e));
    };
    svg.onpointermove = (e) => {
      if (!pen || e.pointerId !== pen.id) return;
      const evs = e.getCoalescedEvents?.() ?? [];
      for (const ev of evs.length ? evs : [e]) move(at(ev));
    };
    passPenUp = () => { finish(); pen = null; };
    svg.onpointerup = svg.onpointercancel = (e) => { if (pen && e.pointerId === pen.id) passPenUp(); };
  }

  const passWaiting = () => boWaitText(boWaiting(Object.fromEntries(state.players.map((p) => [p.name, state.pass.done[p.name] ?? true]))));
  const passPeople = () => `<div id="pass-people">${playerList({ showProgress: true })}</div>`;

  function renderPass() {
    const g = state.pass, key = `${state.code} ${g.id} ${g.turn}`;
    const pad = document.getElementById('pass-pad');
    // While you draw, news from the others changes only what's around the page.
    if (state.phase === 'pass-make' && g.kind === 'draw' && pad?.dataset.key === key) {
      app.querySelectorAll('.remove-link, .vote-card').forEach((el) => el.remove()); // put back by bootControls
      document.getElementById('pass-people').outerHTML = passPeople();
      return passDrawStatus();
    }
    passPenUp = null;
    const top = `<div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${GAMES[state.game].name}</span></span><span>${state.phase === 'pass-make' ? `Part ${g.turn} of ${g.turns}` : g.show.of ? `${g.kind === 'draw' ? 'Drawing' : 'Story'} ${g.show.at + 1} of ${g.show.of}` : ''}</span></div>`;
    app.innerHTML = `${top}<section class="stage bo-stage">${state.phase === 'pass-show' ? passShowStage() : !g.mine ? '<p class="big">A round is going on…</p><p class="sub">You\'ll be in the next one.</p>' : g.kind === 'draw' ? passDrawStage(key) : passWriteStage()}</section>
      ${state.phase === 'pass-make' ? passPeople() : ''}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    if (pad === null && g.kind === 'draw' && state.phase === 'pass-make') window.scrollTo(0, 0);
    if (state.phase === 'pass-show') return passWireShow();
    if (!g.mine) return;
    if (g.kind === 'draw') passWireDraw(); else passWireWrite();
  }

  // ----- drawing -----
  function passDrawStage(key) {
    const g = state.pass, { w, h, strip } = g.size, { before } = g.mine;
    const last = g.turn === g.turns;
    const how = !before ? 'Start a drawing. Anything at all.' : last ? 'You have the last part. Finish it off!' : 'Carry on from the strip at the top.';
    return `<div class="pass-top"><p>${how}${last ? '' : ' <b>Run your lines past the dotted line.</b>'}</p><span class="pass-clock" role="timer" aria-label="Seconds left"><span data-pass-clock></span></span></div>
      <div class="pass-paper"><svg id="pass-pad" data-key="${esc(key)}" viewBox="0 ${before ? -strip : 0} ${w} ${h + (before ? strip : 0)}" role="img" aria-label="Your page to draw on">
        ${before ? `<rect class="pass-before" x="0" y="${-strip}" width="${w}" height="${strip}"/><svg x="0" y="${-strip}" width="${w}" height="${strip}" viewBox="0 0 ${w} ${strip}"><g class="pass-lines">${passLines(before)}</g></svg><path class="pass-fold" d="M0 0H${w}"/>` : ''}
        ${last ? '' : `<path class="pass-edge" d="M0 ${h - strip}H${w}"/><text class="pass-note" x="${w - 14}" y="${h - strip - 14}" text-anchor="end">the next person sees only this strip</text>`}
        <g class="pass-lines" id="pass-ink">${passLines(g.mine.part ?? [])}</g></svg>
        <div class="pass-cover" id="pass-cover" role="status" hidden></div></div>
      <div class="pass-tools"><div class="pass-inks" role="group" aria-label="Pen color">${PASS_INKS.map(([name, color], i) => `<button type="button" class="pass-ink" data-pass-ink="${i}" aria-label="${name}" aria-pressed="${i === passInk}" style="--c:${color}"></button>`).join('')}</div>
        <button type="button" id="pass-done"></button></div>
      <p class="sub" id="pass-wait" aria-live="polite"></p>`;
  }
  function passDrawStatus() {
    const { done } = state.pass.mine, b = document.getElementById('pass-done');
    document.getElementById('pass-pad').classList.toggle('locked', done);
    b.textContent = done ? 'Keep drawing' : 'Done';
    b.classList.toggle('secondary', done);
    document.getElementById('pass-wait').innerHTML = done ? passWaiting() : '';
  }
  function passWireDraw() {
    passSetUpPad();
    passDrawStatus();
    passTick();
    app.querySelectorAll('[data-pass-ink]').forEach((b) => (b.onclick = () => {
      passInk = Number(b.dataset.passInk);
      app.querySelectorAll('[data-pass-ink]').forEach((x) => x.setAttribute('aria-pressed', x === b));
    }));
    const { turn } = state.pass;
    document.getElementById('pass-done').onclick = () => { passPenUp?.(); socket.emit('pass-done', { turn, done: !state.pass.mine.done }); };
  }

  // ----- writing -----
  let passTimeUp = null; // sends whatever's written when the clock runs out
  let passDraft = { key: null, text: '' }; // what's typed so far this turn, kept through redraws
  const passDraftKey = () => `${state.code} ${state.pass.id} ${state.pass.turn}`;
  function passWriteStage() {
    const g = state.pass, { before, done, part } = g.mine;
    const last = g.turn === g.turns;
    const story = before.length ? `<div class="pass-letter">${g.mode === 'last' && g.turn > 2 ? '<p class="pass-hidden">…</p>' : ''}${before.map((s) => `<p>${esc(s)}</p>`).join('')}</div>` : '';
    const close = state.me.isGM && Object.values(g.done).some(Boolean) && boWaiting(Object.fromEntries(state.players.map((p) => [p.name, g.done[p.name] ?? true]))).length
      ? '<button class="link" id="pass-close">Move on without them</button>' : '';
    if (done) return `<div class="pass-top"><p class="big">Passed on</p>${passWriteClock()}</div>${story}<div class="pass-letter mine"><p>${esc(part)}</p></div><p class="sub">${passWaiting()}</p><button type="button" class="secondary" id="pass-edit">Change my sentence</button>${close}`;
    return `<div class="pass-top"><p class="big">${!before.length ? 'Start a story' : last ? 'Write the ending' : 'What happens next?'}</p>${passWriteClock()}</div>
      ${before.length && g.mode === 'last' ? '<p class="sub">You can see only the last line.</p>' : ''}${story}
      <form id="pass-form"><label for="pass-text-${g.turn}">${!before.length ? 'Your first sentence' : 'Your sentence'}</label>
        <textarea id="pass-text-${g.turn}" rows="3" maxlength="240" placeholder="${!before.length ? 'One sentence to set it off' : 'One sentence'}">${esc(part ?? (passDraft.key === passDraftKey() ? passDraft.text : ''))}</textarea>
        <button type="submit">${last ? 'Finish the story' : 'Pass it on'}</button></form>${close}`;
  }
  /** The clock, beside the heading. */
  function passWriteClock() {
    return '<span class="pass-clock" role="timer" aria-label="Seconds left"><span data-pass-clock></span></span>';
  }
  function passWireWrite() {
    const { turn } = state.pass;
    const form = document.getElementById('pass-form'), box = form?.querySelector('textarea');
    const send = () => { const text = box.value.trim(); if (!text) return box.focus(); socket.emit('pass-done', { turn, text, done: true }); window.scrollTo(0, 0); };
    let sent = false;
    passTimeUp = () => { // time's up: what's in the box goes on as it is
      if (sent || !box?.isConnected || state.pass?.turn !== turn) return;
      sent = true;
      const text = box.value.trim();
      if (text) socket.emit('pass-done', { turn, text, done: true });
    };
    if (form) {
      form.onsubmit = (e) => { e.preventDefault(); send(); };
      box.oninput = () => { passDraft = { key: passDraftKey(), text: box.value }; };
      box.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } }; // one sentence, so Enter sends it
    }
    const click = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
    click('pass-edit', () => socket.emit('pass-done', { turn, done: false }));
    click('pass-close', () => { if (confirm('Move on now? Anyone still writing misses this turn.')) socket.emit('pass-close', { turn }); });
  }

  // ----- the reveal -----
  const PASS_SPEED = 2600; // to unroll one part, or read one sentence
  let passShown = null; // { key, since }, so news during a reveal doesn't start it over
  function passSince() {
    const key = `${state.code} ${state.pass.id} ${state.pass.show.at}`;
    if (passShown?.key !== key) passShown = { key, since: performance.now(), hold: false };
    return performance.now() - passShown.since;
  }
  const passStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const passPicture = (parts) => {
    const { w, h } = state.pass.size;
    return `<svg viewBox="0 0 ${w} ${h * parts.length}" role="img" aria-label="${esc(`A drawing by ${parts.map((p) => p.by).join(', ')}`)}">
      ${parts.map(({ by, part }, i) => `<g transform="translate(0 ${i * h})">${i ? `<path class="pass-fold" d="M0 0H${w}"/>` : ''}<g class="pass-lines">${passLines(part)}</g><text class="pass-by" x="${w - 18}" y="${h - 24}" text-anchor="end">${esc(by)}</text></g>`).join('')}</svg>`;
  };
  const passStory = (parts) => `<div class="pass-letter whole">${parts.map(({ by, part }) => `<p data-line>${esc(part)} <small>${esc(by)}</small></p>`).join('')}</div>`;

  function passShowStage() {
    const g = state.pass, { at, of, parts } = g.show, draws = g.kind === 'draw';
    const again = peopleIn() > 1 ? `<button id="pass-again" class="${at + 1 < of ? 'secondary' : ''}">${draws ? 'Draw again' : 'Write more stories'}</button>` : '';
    if (!of) return `<p class="big">Nothing to show</p><p class="sub">Nobody ${draws ? 'drew' : 'wrote'} anything this time.</p>${state.me?.isGM ? `${again}<button class="link" id="again">Back to the lobby</button>` : ''}`;
    return `${draws ? `<div class="pass-paper" id="pass-roll">${passPicture(parts)}</div>` : passStory(parts)}
      <button type="button" class="secondary" id="pass-save">${draws ? 'Save as a picture' : 'Copy this story'}</button>
      ${state.me.isGM ? `${at + 1 < of ? `<button data-pass-at="${at + 1}">Next ${draws ? 'drawing' : 'story'}</button>` : again}
        ${at ? `<button class="link" data-pass-at="${at - 1}">Back one</button>` : ''}<button class="link" id="again">Back to the lobby</button>`
        : `<p class="sub">${esc(state.host?.name ?? 'The host')} turns the page${at + 1 < of ? '' : ' when you play again'}.</p>`}`;
  }
  const peopleIn = () => state.players.filter((p) => p.connected).length;

  /** Unroll a drawing, or bring in a story line by line, from wherever it had got to. */
  function passPlay(parts, done) {
    const since = passSince(), total = parts.length * PASS_SPEED, still = passStill();
    const roll = document.getElementById('pass-roll');
    if (still || since > total) return done?.();
    if (roll) {
      const a = roll.animate([{ clipPath: 'inset(0 -20px 100% -20px)' }, { clipPath: 'inset(0 -20px 0 -20px)' }], { duration: total, fill: 'backwards' });
      a.currentTime = since;
    }
    document.querySelectorAll('[data-line]').forEach((el, i) => {
      const a = el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 700, delay: i * PASS_SPEED, fill: 'backwards', easing: 'ease-out' });
      a.currentTime = since;
    });
  }

  function passWireShow() {
    const g = state.pass, { parts } = g.show;
    const click = (sel, fn) => app.querySelectorAll(sel).forEach((b) => (b.onclick = () => fn(b)));
    click('[data-pass-at]', (b) => socket.emit('pass-show', { at: Number(b.dataset.passAt) }));
    click('#pass-again', () => socket.emit('pass-again'));
    click('#again', () => socket.emit('playAgain'));
    if (!parts.length) return;
    click('#pass-save', async (b) => {
      if (g.kind === 'draw') return passSave(parts);
      try { await navigator.clipboard.writeText(`${parts.map((p) => p.part).join(' ')}\n\nby ${[...new Set(parts.map((p) => p.by))].join(', ')}`); b.textContent = 'Copied!'; } catch { toast("Couldn't copy it."); }
    });
    if (passSince() < 100) window.scrollTo(0, 0);
    passPlay(parts);
    // Follow the edge down the page as it unrolls, until you scroll for yourself.
    const roll = document.getElementById('pass-roll'), mine = passShown, total = parts.length * PASS_SPEED;
    if (!roll || passStill()) return;
    const stop = () => { mine.hold = true; };
    roll.parentElement.onwheel = roll.parentElement.ontouchstart = stop;
    const follow = () => {
      const t = (performance.now() - mine.since) / total;
      if (mine.hold || mine !== passShown || !roll.isConnected || t > 1) return;
      const r = roll.getBoundingClientRect(), edge = r.top + r.height * t, limit = innerHeight * 0.8;
      if (edge > limit) window.scrollBy(0, edge - limit);
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
  }

  function passSave(parts) {
    const { w, h } = state.pass.size, foot = 90;
    const c = Object.assign(document.createElement('canvas'), { width: w, height: h * parts.length + foot });
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fffdf8';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = PASS_PEN;
    parts.forEach(({ part }, i) => part.forEach((l) => {
      ctx.strokeStyle = PASS_INKS[l.c][1];
      const pts = passUnpack(l.p);
      ctx.beginPath();
      pts.forEach(([x, y], k) => ctx[k ? 'lineTo' : 'moveTo'](x, y + i * h));
      if (pts.length === 1) ctx.lineTo(pts[0][0] + 0.1, pts[0][1] + i * h);
      ctx.stroke();
    }));
    ctx.fillStyle = '#6d5a57';
    ctx.font = '34px "Patrick Hand", sans-serif';
    ctx.fillText([...new Set(parts.map((p) => p.by))].join(', '), 30, c.height - 34, w - 60);
    return sharePicture(c, 'consequences.png');
  }

  // ----- the big screen -----
  function screenPass() {
    const g = state.pass, draws = g.kind === 'draw';
    if (state.phase === 'pass-make') {
      return `<p class="screen-big">${draws ? 'Draw.<br>Pass it on.' : 'One sentence.<br>Pass it on.'}</p>
        <p class="pass-clock huge"><span data-pass-clock></span></p><p class="screen-say">Part ${g.turn} of ${g.turns}. ${Object.values(g.done).some(Boolean) ? passWaiting() : ''}</p>`;
    }
    const { at, of, parts } = g.show;
    if (!of) return '<p class="screen-say">Nothing to show this time.</p>';
    const say = `<p class="screen-say">${draws ? 'Drawing' : 'Story'} ${at + 1} of ${of}</p>`;
    setTimeout(() => passPlayScreen(parts));
    return draws ? `<div class="pass-window"><div class="pass-paper" id="pass-roll">${passPicture(parts)}</div></div>${say}` : `${passStory(parts)}${say}`;
  }
  /** On the big screen the drawing is bigger than the window, so the view follows the edge down, then draws back to show it all. */
  let passCueKey = null, passCueTimers = [];
  /** On the big screen, with sound on: a tick as each part unrolls, and a chime when it's all there. */
  function passCues(parts) {
    if (passCueKey === passShown?.key) return;
    passCueKey = passShown?.key;
    passCueTimers.forEach(clearTimeout);
    const since = passSince(), play = (name) => () => { if (audio && soundOn && passCueKey === passShown?.key) SOUNDS[name](); };
    passCueTimers = [...parts.map((_, i) => [i * PASS_SPEED, 'tick']), [parts.length * PASS_SPEED, 'chime']]
      .filter(([at]) => at >= since - 200).map(([at, name]) => setTimeout(play(name), Math.max(0, at - since)));
  }
  function passPlayScreen(parts) {
    passPlay(parts);
    if (!passStill()) passCues(parts);
    const roll = document.getElementById('pass-roll');
    // A long story gets smaller letters, so all of it shows.
    const story = document.querySelector('.pass-letter.whole');
    if (story) for (let px = parseFloat(getComputedStyle(story).fontSize); px > 13 && story.scrollHeight > story.clientHeight + 1; px -= 1) story.style.fontSize = `${px}px`;
    if (!roll) return;
    const full = roll.offsetHeight, view = roll.parentElement.clientHeight, fit = Math.min(1, view / full);
    const unroll = parts.length * PASS_SPEED, total = unroll + 1500 + 1400, edge = view * 0.8;
    const end = { transform: `translateY(0) scale(${fit})` };
    const at = (y) => `translateY(${-y}px) scale(1)`;
    const a = roll.animate(full <= view ? [end, end] : [
      { transform: at(0), offset: 0 }, { transform: at(0), offset: (edge / full) * unroll / total },
      { transform: at(full - edge), offset: unroll / total }, { transform: at(full - edge), offset: (unroll + 1500) / total, easing: 'ease-in-out' }, { ...end, offset: 1 }],
    { duration: total, fill: 'both' });
    a.currentTime = passStill() ? total : Math.min(passSince(), total);
  }

  // ---------- nom de plume (by Aaron, Alexander & Rowan) ----------
  const PLUME_EXAMPLES = ['Worst pickup line ever', "Something you don't want to hear your partner say", "I'm not a conspiracy theorist, but…", 'Like Ma used to say…'];
  // The ghost from the box: a sheet of lined paper with a wavy hem.
  const PLUME_GHOST = `<svg class="plume-ghost" viewBox="0 0 120 140" aria-hidden="true"><defs><clipPath id="pg"><path d="M60 6C88 6 97 22 100 54C103 86 104 112 98 128C90 122 82 134 72 130C64 127 58 136 48 132C40 129 34 124 26 128C18 131 10 126 6 118C16 108 22 96 24 74C26 40 30 6 60 6Z"/></clipPath></defs>
    <g clip-path="url(#pg)"><rect width="120" height="140" fill="#ececec"/>${Array.from({ length: 12 }, (_, i) => `<line x1="0" x2="120" y1="${16 + i * 10}" y2="${16 + i * 10}" stroke="#999" stroke-width="1"/>`).join('')}</g>
    <path d="M60 6C88 6 97 22 100 54C103 86 104 112 98 128C90 122 82 134 72 130C64 127 58 136 48 132C40 129 34 124 26 128C18 131 10 126 6 118C16 108 22 96 24 74C26 40 30 6 60 6Z" fill="none" stroke="#111" stroke-width="4" stroke-linejoin="round"/></svg>`;
  let plumePickCard = null; // the answer the guesser has tapped, waiting for a name
  let plumePickRound = 0;

  /** The bot: a tap to add it once two people are here, and a note for everyone once it is. */
  function plumeBotCard() {
    const bot = state.players.find((p) => p.bot);
    const people = state.players.filter((p) => p.connected && !p.bot).length;
    if (!state.ai || (!bot && (!state.me.isGM || state.players.length >= 10))) return '';
    return `<div class="card"><label>${I.ghost} ${bot ? `${esc(bot.name)} is a bot` : 'add a bot?'}</label>
      <p class="sub">${bot ? 'It writes, deals and guesses like everyone else. Can you tell which words are its own?' : 'It plays as one more person: writing responses, dealing and guessing.'}
        It's Claude, an AI, so ${bot ? 'this game\'s' : 'the game\'s'} prompts and responses are sent to Anthropic (without your names).</p>
      ${!state.me.isGM ? '' : `<button type="button" class="secondary" id="plume-bot" ${!bot && people < 2 ? 'disabled' : ''}>${bot ? 'Remove the bot' : people < 2 ? 'Add a bot (once 2 people are here)' : 'Add a bot'}</button>`}</div>`;
  }

  function plumeLobbyControls(count) {
    const lonely = state.players.some((p) => p.bot) && state.players.filter((p) => p.connected && !p.bot).length < 2;
    if (!state.me.isGM) return `${plumeBotCard()}<div class="card plume-rules">${PLUME_GHOST}<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p></div>`;
    const target = 2 * count;
    return `${plumeBotCard()}<div class="card plume-rules"><div class="plume-title"><span>nom de plume</span><small>Who's behind the words?</small></div>${PLUME_GHOST}
        <h3>How to win</h3><p>Be the first to collect <b>2n paperclips</b> ${I.clip}, where <i>n</i> is the number of players${count >= 3 ? ` (with ${count} of you: <b>${target}</b>)` : ''}.</p>
        <h3>Gameplay</h3>
        <ol><li><b>Prompts.</b> Everyone invents a prompt, like <i>“${esc(PLUME_EXAMPLES[0])}”</i> or <i>“${esc(PLUME_EXAMPLES[3])}”</i>. They're the deck.</li>
          <li><b>Selection.</b> Each round, one prompt is drawn at random. Whoever wrote it is the dealer.</li>
          <li><b>Writing.</b> Everyone, dealer included, secretly writes a response. Lies and jokes are fine: deception is part of the game.</li>
          <li><b>Reading.</b> The responses appear, shuffled and anonymous.</li>
          <li><b>Guessing.</b> Starting left of the dealer, match responses to authors. Right: ${I.clip} and guess again. Wrong: your turn ends. Once you've been identified, you can't guess for the rest of the round.</li></ol>
        <h3>Strategy</h3><p>Recognize everyone else's style while disguising your own.</p></div>
      <button id="start" ${count < 3 || count > 10 || lonely ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${lonely ? 'With a bot, you need at least 2 people.' : count < 3 ? `nom de plume needs at least 3 players: ${plural(3 - count, 'more')} to go. Best with 6–10.` : count > 10 ? 'nom de plume is for up to 10 players.' : `${count} players · first to ${target} paperclips wins.`}</p>`;
  }

  const plumeCard = (text, extra = '') => `<div class="plume-card ${extra}"><p>${esc(text)}</p></div>`;
  const clips = (n) => `${n} ${I.clip}`;

  /** The anonymous responses. While guessing, the guesser taps one, then a name. */
  function plumeResponses({ pick = false, reveal = false } = {}) {
    const pl = state.plume;
    return `<ul class="plume-responses">${pl.cards.map((c) => {
      const can = pick && !c.by && !c.mine;
      const on = can && plumePickCard === c.id;
      return `<li class="${c.by && !reveal ? 'named' : ''} ${c.mine ? 'mine' : ''} ${on ? 'on' : ''}">
        ${can ? `<button type="button" class="plume-resp" data-resp="${c.id}">` : '<div class="plume-resp">'}
          <p>${esc(c.text)}</p>
          <span class="plume-by">${c.by && reveal && simShow?.plan.at?.[`c${c.id}`] && !c.mine ? (stShown(`c${c.id}`) ? `<span class="sim-flip" ${stAt(`c${c.id}`)}>— ${esc(c.by)}</span>` : stHidden(`c${c.id}`))
            : c.by ? `— ${esc(c.by)}${reveal ? '' : ' ✓'}` : c.mine ? '(yours)' : ''}${c.wrong.length && !c.by ? `<s>${c.wrong.map(esc).join(', ')}</s>` : ''}</span>
        ${can ? '</button>' : '</div>'}
        ${on ? `<div class="plume-names">${pl.suspects.filter((n) => n !== state.me?.name && !c.wrong.includes(n)).map((n) =>
          `<button type="button" class="secondary" data-author="${esc(n)}">${avatar(n)}${esc(n)}</button>`).join('')}</div>` : ''}
      </li>`;
    }).join('')}</ul>`;
  }

  /** The guesses so far this round, newest first. */
  function plumeLog() {
    const log = state.plume.log;
    if (!log.length) return '';
    const text = (id) => state.plume.cards.find((c) => c.id === id)?.text ?? '';
    return `<div class="card plume-log"><label>Guesses</label><ul>${log.slice().reverse().map((g) =>
      `<li class="${g.right ? 'right' : 'wrong'}">${g.right ? I.clip : '✗'} <b>${esc(g.guesser)}</b> guessed ${esc(g.by)} wrote “${esc(text(g.id).slice(0, 50))}${text(g.id).length > 50 ? '…' : ''}”${g.right ? '' : ' (no)'}</li>`).join('')}</ul></div>`;
  }

  /** What this round earned, for the reveal. */
  function plumeRoundSummary() {
    const got = {};
    for (const g of state.plume.log) if (g.right) got[g.guesser] = (got[g.guesser] ?? 0) + 1;
    const list = Object.entries(got).sort((a, b) => b[1] - a[1]);
    return list.length ? list.map(([n, k]) => `${esc(n)} +${k} ${I.clip}`).join(' · ') : 'Nobody found anyone this round.';
  }

  function renderPlume() {
    const pl = state.plume, d = esc(pl.dealerName), me = state.me;
    // The tapped response only lasts while it's still your guess in the same round.
    if (plumePickRound !== pl.roundNo || state.phase !== 'plume-guess' || !pl.myGuess) plumePickCard = null;
    plumePickRound = pl.roundNo;
    const waiting = (flag) => state.players.filter((p) => p.connected && !pl[flag][p.name]).map((p) => esc(p.name));
    let stage = '';
    if (state.phase === 'plume-prompts') {
      const left = waiting('wrotePrompt');
      const example = PLUME_EXAMPLES[(pl.roundNo + me.name.length) % PLUME_EXAMPLES.length];
      stage = `<p class="big">${pl.roundNo ? 'Out of prompts!' : 'Invent a prompt'}</p>
        <p class="sub">${pl.roundNo ? 'Everyone invents another one. ' : ''}Write something anyone could answer: a question, a category, the start of a sentence. When yours comes up, you're the dealer.</p>
        <form class="card" id="plume-prompt-form"><label for="plume-prompt">${pl.myPrompt ? 'Your prompt (you can still change it)' : 'Your prompt'}</label>
          <textarea id="plume-prompt" maxlength="120" rows="2" placeholder="e.g. ${esc(example)}" required>${esc(pl.myPrompt ?? '')}</textarea>
          <button type="submit">${pl.myPrompt ? 'Update' : 'Add to the deck'}</button></form>
        <p class="sub">${left.length ? `Waiting on ${left.join(', ')}…` : ''}</p>`;
    } else if (state.phase === 'plume-write') {
      const left = waiting('answered');
      stage = `<p class="sub">${pl.isDealer ? "Your prompt came up, so you're the dealer." : `${d}'s prompt, so ${d} is the dealer.`}</p>${plumeCard(pl.prompt)}
        <form class="card" id="plume-answer-form"><label for="plume-answer">${pl.myAnswer ? 'Your response (you can still change it)' : 'Your secret response'}</label>
          <textarea id="plume-answer" maxlength="200" rows="3" required>${esc(pl.myAnswer ?? '')}</textarea>
          <button type="submit">${pl.myAnswer ? 'Update' : 'Send'}</button></form>
        <p class="sub">Lies and jokes are fine: deception is part of the game. ${left.length ? `Waiting on ${left.join(', ')}…` : ''}</p>`;
    } else if (state.phase === 'plume-guess') {
      stage = `${plumeCard(pl.prompt)}
        ${pl.myGuess ? `<p class="big">Your guess!</p><p class="sub">${plumePickCard === null ? 'Tap a response, then who wrote it.' : 'Who wrote it?'}</p>`
          : `<p class="big">${esc(pl.guesserName)} is guessing…</p>${pl.identified.includes(me.name) ? '<p class="sub">You\'ve been identified, so you sit out the rest of this round.</p>' : ''}`}
        ${plumeResponses({ pick: pl.myGuess })}${plumeLog()}`;
    } else if (state.phase === 'plume-reveal') {
      stage = `${plumeCard(pl.prompt)}${simShowDone() ? `<div class="banner good">Round ${pl.roundNo}<small>${plumeRoundSummary()}</small></div>` : `<p class="sub">Who wrote the rest?</p>${stSkip()}`}
        ${plumeResponses({ reveal: true })}
        ${!simShowDone() ? '' : pl.isDealer || me.isGM ? '<button id="plume-next">Next round ➜</button>' : `<p class="sub">${state.players.find((p) => p.name === pl.dealerName)?.bot ? `${I.crown} ${esc(state.host?.name ?? 'The game master')}` : d} deals the next round when you're ready.</p>`}`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">nom de plume${pl.roundNo ? ` · round ${pl.roundNo}` : ''}</span></span><span title="First to ${pl.target} paperclips wins">${I.finish} ${clips(pl.target)}</span></div>
      <section class="stage plume-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    const submit = (form, field, ev) => document.getElementById(form)?.addEventListener('submit', (e) => {
      e.preventDefault();
      socket.emit(ev, { text: document.getElementById(field).value });
      document.activeElement?.blur();
    });
    submit('plume-prompt-form', 'plume-prompt', 'plume-prompt');
    submit('plume-answer-form', 'plume-answer', 'plume-answer');
    app.querySelectorAll('[data-resp]').forEach((b) => (b.onclick = () => { const id = Number(b.dataset.resp); plumePickCard = plumePickCard === id ? null : id; render(); }));
    app.querySelectorAll('[data-author]').forEach((b) => (b.onclick = () => { socket.emit('plume-guess', { id: plumePickCard, name: b.dataset.author }); plumePickCard = null; }));
    document.getElementById('plume-next')?.addEventListener('click', () => socket.emit('plume-next'));
  }

  /** nom de plume on the big screen. */
  function screenPlume() {
    const pl = state.plume, d = esc(pl.dealerName);
    const left = (flag) => state.players.filter((p) => p.connected && !pl[flag][p.name]).map((p) => esc(p.name));
    if (state.phase === 'plume-prompts') return `<div class="plume-title big"><span>nom de plume</span><small>Who's behind the words?</small></div>${PLUME_GHOST}
      <p class="screen-say">${pl.roundNo ? 'Out of prompts! ' : ''}Everyone, invent a prompt on your phone. ${left('wrotePrompt').length ? `Waiting on ${left('wrotePrompt').join(', ')}.` : ''}</p>`;
    if (state.phase === 'plume-write') return `${plumeCard(pl.prompt)}<p class="screen-say">It's ${d}'s prompt, so ${d} deals. Everyone, write a response. ${left('answered').length ? `Waiting on ${left('answered').join(', ')}.` : ''}</p>`;
    if (state.phase === 'plume-guess') return `${plumeCard(pl.prompt)}<p class="screen-say">${esc(pl.guesserName)} is guessing…</p>${plumeResponses()}${plumeLog()}`;
    return `${plumeCard(pl.prompt)}${simShowDone() ? `<div class="banner good">Round ${pl.roundNo}<small>${plumeRoundSummary()}</small></div>` : '<p class="screen-say">Who wrote the rest?</p>'}${plumeResponses({ reveal: true })}`;
  }

  // A Hall of Fame on each device, like the table in the rules: name, score, date.
  const plumeHall = () => JSON.parse(localStorage.getItem('plumeHall') || '[]');
  function plumeRecordHall() {
    const key = `${state.code}-${state.plume.roundNo}-${state.plume.winnerName}`;
    const hall = plumeHall();
    if (!state.plume.winnerName || hall.some((h) => h.key === key)) return;
    const w = state.players.find((p) => p.name === state.plume.winnerName);
    hall.unshift({ key, name: state.plume.winnerName, score: w?.score ?? state.plume.target, date: new Date().toLocaleDateString() });
    localStorage.setItem('plumeHall', JSON.stringify(hall.slice(0, 30)));
  }
  const plumeHallCard = () => `<div class="card"><h3 class="plume-hall-title">Hall of fame</h3><table class="plume-hall"><thead><tr><th>Name</th><th>Score</th><th>Date</th></tr></thead>
    <tbody>${plumeHall().slice(0, 10).map((h) => `<tr><td>${esc(h.name)}</td><td>${h.score}</td><td>${esc(h.date)}</td></tr>`).join('')}</tbody></table></div>`;

  function plumeOverHtml(big = false) {
    const pl = state.plume;
    const title = `<div class="plume-title ${big ? 'big' : ''}"><span>nom de plume</span><small>Who's behind the words?</small></div>`;
    if (!simFinaleDone()) { // the last round's authors, then a drum roll for the winner
      return `${title}${simT() >= simShow.plan.go ? stSuspense(big) : `${stSkip()}`}${pl.prompt ? `${plumeCard(pl.prompt)}${plumeResponses({ reveal: true })}` : ''}`;
    }
    plumeRecordHall();
    return `${stConfetti()}${title}
      <p class="${big ? 'screen-big' : 'big'} sim-flip" ${simAt(simShow?.plan.names ?? 0)}>${esc(pl.winnerName ?? 'Nobody')} wins!</p>
      <p class="sub">First to ${clips(pl.target)}, after ${plural(pl.roundNo, 'round')}.</p>
      ${pl.prompt ? `${plumeCard(pl.prompt)}${plumeResponses({ reveal: true })}` : ''}${plumeHallCard()}`;
  }

  function renderPlumeOver() {
    app.innerHTML = `${plumeOverHtml()}
      ${simFinaleDone() ? `<div class="card">${playerList()}</div>${againControls()}` : ''}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // ---------- Simpatico (by Alexander and Rowan) ----------
  const SIM_SHORT = ['Strongly\ndisagree', 'Disagree', 'Slightly\ndisagree', 'Slightly\nagree', 'Agree', 'Strongly\nagree'];
  let simDeck = sessionStorage.getItem('simDeck') || 'personality';
  let simStyle = sessionStorage.getItem('simStyle') || 'mix';
  let simPred = {}; // the dealer's predictions in progress (Reputation)
  let simPredFor = 0; // the roll they're for
  let simRoll = { id: 0, start: 0, seen: null };

  function simLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    setTimeout(() => {
      app.querySelectorAll('[data-sim-deck]').forEach((b) => (b.onclick = () => { simDeck = b.dataset.simDeck; sessionStorage.setItem('simDeck', simDeck); render(); }));
      app.querySelectorAll('[data-sim-style]').forEach((b) => (b.onclick = () => { simStyle = b.dataset.simStyle; sessionStorage.setItem('simStyle', simStyle); render(); }));
    });
    const styles = { mix: [I.die, 'A bit of everything', 'Each turn, a wheel picks one of the three below.'],
      match: [I.mirror, 'Match up', 'Everyone answers for themselves. Everyone who matches exchanges tokens.'],
      reputation: [I.speech, 'Reputation', 'Everyone answers about the dealer. The dealer predicts what each player said, and exchanges with each one they get right.'],
      shoes: [I.shoe, "Other's shoes", 'The dealer answers for themselves and everyone else predicts it. The dealer exchanges with each one who gets it.'] };
    const pick = (kind, on, options) => `<div class="styles">${Object.entries(options).map(([k, [icon, name, how]]) =>
      `<button type="button" class="style-opt ${on === k ? 'on' : ''}" data-sim-${kind}="${k}" aria-pressed="${on === k}"><span class="style-icon">${icon}</span><b>${name}</b><small>${how}</small></button>`).join('')}</div>`;
    const decks = { personality: [I.mirror, 'Personality', 'Inspired by the Myers-Briggs personality test: “I act on whims.” “I hide my feelings easily.” (199 cards)'],
      values: [I.scales, 'Values & opinions', 'Inspired by Gallup polls: society, morals, politics and old sayings. (129 cards)'],
      both: [I.cards, 'Everything', 'Both decks shuffled together. (317 cards)'] };
    return `<div class="card"><label>${I.fists} simpatico · by Alexander and Rowan</label>
        <p class="sub" style="text-align:left"><i>Find out who your real friends are!</i> Everyone starts with 10 tokens in their own color.
        Each turn a statement is drawn, and you answer on a scale from <b>strongly disagree</b> to <b>strongly agree</b>.</p>
        <p class="sub" style="text-align:left">In an exchange, you each give the other one of your tokens. The game ends when someone runs out, and
        <b>the two players holding the most of each other's tokens</b> win together.</p></div>
      <div class="card"><label>Style of play</label>${pick('style', simStyle, styles)}</div>
      <div class="card"><label>Question cards</label>${pick('deck', simDeck, decks)}
        <p class="sub" style="text-align:left;font-size:13px">simpatico isn't affiliated with or endorsed by Myers-Briggs or Gallup.</p></div>
      <button id="start" ${count < 4 || count > 6 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 4 ? `simpatico is for 4–6 players: ${plural(4 - count, 'more player')} to go.` : count > 6 ? 'simpatico is for up to 6 players.' : `${count} players, 10 tokens each.`}</p>`;
  }

  const simDot = (name) => `<span class="sim-dot" style="--c:${state.sim.colors[name] ?? '#999'}"></span>`;
  const simAct = (key) => state.sim.activities[key];
  const simAns = (i) => (i === null || i === undefined ? '—' : state.sim.scale[i]);

  /** The wheel: the highlight races through the three activities, slows down, and lands on this turn's. */
  const SIM_ORDER = ['match', 'reputation', 'shoes'];
  function simWheelAt(elapsed, target) {
    // Each step is a little slower than the last; the final step lands on the target.
    const steps = 9 + SIM_ORDER.indexOf(target); // steps % 3 lands on the target
    let t = 0, i = 0, gap = 55, end = 0;
    for (let k = 0, g = 55; k < steps; k++) { end += g; g *= 1.2; }
    while (i < steps && t + gap <= elapsed) { t += gap; i++; gap *= 1.2; }
    return { at: SIM_ORDER[i % 3], landed: elapsed >= end + 300 };
  }
  /** Is the wheel still going for this turn? (A turn that was already picked when the page loaded isn't replayed.) */
  // (With one activity there's nothing to spin.)
  const simSpinning = () => state.sim.style === 'mix' && simRoll.id === state.sim.rollId && !simWheelAt(performance.now() - simRoll.start, state.sim.activity).landed;
  function simWheelHtml() {
    const sm = state.sim;
    if (!sm.activity) return '';
    if (sm.style !== 'mix') { const a = simAct(sm.activity); return `<p class="sim-only">${I[a.icon]} <b>${a.name}</b></p>`; }
    const spin = simRoll.id === sm.rollId ? simWheelAt(performance.now() - simRoll.start, sm.activity) : { at: sm.activity, landed: true };
    const landed = spin.landed;
    return `<div class="sim-wheel ${landed ? 'landed' : ''}">${SIM_ORDER.map((k) => {
      const a = simAct(k);
      return `<div class="sim-slot ${spin.at === k ? 'on' : ''}"><span>${I[a.icon]}</span><b>${a.name}</b>${landed && spin.at === k ? `<small>${a.kind}</small>` : ''}</div>`;
    }).join('')}</div>`;
  }
  /** Notice a new roll before drawing, so the first frame already shows the die tumbling. */
  function simSyncRoll() {
    const sm = state.sim;
    if (simRoll.seen !== state.code) simRoll = { id: sm.rollId, start: -1e9, seen: state.code }; // don't replay on load
    if (sm.rollId !== simRoll.id) simRoll = { id: sm.rollId, start: performance.now(), seen: state.code, ticking: simRoll.ticking };
  }
  function simAnimate() {
    const sm = state?.sim;
    if (!sm) return;
    simSyncRoll();
    if (sm.activity && simSpinning() && !simRoll.ticking) {
      simRoll.ticking = true;
      const tick = () => {
        const el = document.querySelector('.sim-wheel');
        if (el) el.outerHTML = simWheelHtml();
        if (state.sim && simSpinning()) setTimeout(tick, 30);
        else { simRoll.ticking = false; render(); }
      };
      setTimeout(tick, 30);
    }
  }

  const simCard = (text) => `<div class="sim-card"><p>${esc(text)}</p><span class="sim-brand">simpatico</span></div>`;

  /** What this player is asked to do right now, in words. */
  function simTask() {
    const sm = state.sim, d = esc(sm.dealerName);
    if (sm.activity === 'match') return 'Answer for yourself. Anyone who gives the same answer as you exchanges tokens with you.';
    if (sm.activity === 'reputation') return sm.isDealer
      ? "Everyone is answering about <b>you</b>. Next you'll predict what each of them said."
      : `Answer about <b>${d}</b>: how much does this describe them? (Not what ${d} would say.) If ${d} predicts your answer, you exchange.`;
    return sm.isDealer
      ? 'Answer for yourself. Everyone else is predicting your answer; you exchange with each one who gets it.'
      : `How will <b>${d}</b> answer this about themselves? Get it right to exchange with ${d}.`;
  }

  const simScale = (chosen) => `<div class="sim-scale">${state.sim.scale.map((label, i) =>
    `<button type="button" class="sim-ans s${i} ${chosen === i ? 'on' : ''}" data-ans="${i}">${esc(label)}</button>`).join('')}</div>`;

  // ----- the reveal, like a game show -----
  // Answers turn over one at a time around the table from the dealer's left, each after a drum roll, and the dealer's comes last.
  // Every screen in the room runs the same timeline from the moment the turn ends, so they all stay together. Until it's over,
  // the tokens, friendships and scores stay as they were, so nothing gives the answers away.
  let simShow = null; // { key, start, live, plan }
  let simShowSeen = null; // the room this page has watched a turn being played in (a page opened mid-reveal shows it all at once)
  let simShowTimer = null;
  let simCuesDone = 0;
  const SIM_FINALE = { names: 2700 }; // the final results: a drum roll, then the most simpatico

  /** When each answer is drummed and turned over, when each exchange lands, and the sounds. Times in ms from the start. */
  function simPlan(L, seats) {
    const d = L.dealerName, i = seats.indexOf(d);
    const ring = [...seats.slice(i + 1), ...seats.slice(0, i + 1)].filter((n) => n in L.answers);
    const rows = {}, cues = [];
    let t = 600;
    if (L.activity === 'shoes') { // everyone's guess, quickly; then the dealer's own answer, with the long roll
      for (const n of ring) if (n !== d) { rows[n] = { drum: t, show: t }; cues.push({ at: t, name: 'tick' }); t += 650; }
      if (d in L.answers) { t += 300; rows[d] = { drum: t, show: t + 2400 }; cues.push({ at: t, name: 'drum', dur: 2.4 }, { at: t + 2400, name: 'crash' }); t += 3300; }
    } else {
      for (const n of ring) {
        const guess = L.activity === 'reputation' ? t : null; // first what the dealer guessed, then what they really said
        const drum = t + (guess === null ? 0 : 700);
        rows[n] = { guess, drum, show: drum + 900 };
        cues.push({ at: drum, name: 'drum', dur: 0.9 }, { at: drum + 900, name: 'crash' });
        t = drum + 1500;
      }
    }
    const pairs = L.exchanges.map(([a, b]) => ({ a, b, at: Math.max(rows[a]?.show ?? 0, rows[b]?.show ?? 0) + 250 }));
    for (const at of new Set(pairs.map((p) => p.at))) cues.push({ at, name: 'chime' });
    const end = t + 300;
    if (!pairs.length) cues.push({ at: end - 200, name: 'aww' });
    cues.sort((x, y) => x.at - y.at);
    const marks = [...new Set([...Object.values(rows).flatMap((r) => [r.guess, r.drum, r.show]), ...pairs.map((p) => p.at), end].filter((m) => m !== null))].sort((x, y) => x - y);
    return { ring, rows, pairs, cues, marks, end };
  }

  function simShowSync(s) {
    if (['sim-first', 'answer', 'predict'].includes(s.phase)) simShowSeen = s.code;
    const L = s.sim?.last;
    if (!L || !['reveal', 'over'].includes(s.phase)) return;
    const final = s.phase === 'over';
    const key = `${s.code}-${L.turn}-${L.card}-${L.dealerName}${final ? '-final' : ''}`; // a rematch starts again at turn 1
    if (simShow?.key !== key) {
      // The final results are a show of their own: a drum roll, then the most simpatico, with a fanfare.
      const N = SIM_FINALE.names;
      simShow = { key, start: performance.now(), live: simShowSeen === s.code, plan: final
        ? { final, names: N, ring: [], rows: {}, pairs: [], end: 0, marks: [N, N + 4500], cues: [{ at: 0, name: 'drum', dur: N / 1000 }, { at: N, name: 'crash' }, { at: N + 100, name: 'fanfare' }] }
        : simPlan(L, Object.keys(s.sim.colors)) };
      simCuesDone = 0;
    }
    if (s.sim.final) simShowSeen = s.code; // a page that saw the last round gets the drum roll too
  }
  const simT = () => (simShow?.live ? performance.now() - simShow.start : Infinity);
  const simShowDone = () => !simShow || simT() >= simShow.plan.end;
  const simFinaleDone = () => !simShow?.plan.final || simT() >= simShow.plan.names;
  /** Animate something that appeared at `ms`, from where it has got to (so a redraw doesn't start it over). */
  const simAt = (ms) => (Number.isFinite(simT()) ? `style="animation-delay:${Math.round(ms - simT())}ms"` : 'data-still');

  /** The game as it was before this turn's exchanges, while the reveal is still getting to them. */
  function simHeld(s) {
    const tokens = { ...s.sim.tokens };
    const friends = s.sim.friends.map((f) => ({ ...f }));
    for (const [a, b] of s.sim.last.exchanges) {
      tokens[a] += 1; tokens[b] += 1;
      const f = friends.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      if (f) f.n -= 1;
    }
    const kept = friends.filter((f) => f.n > 0).sort((p, q) => q.n - p.n);
    const best = (n) => Math.max(0, ...kept.filter((f) => f.a === n || f.b === n).map((f) => f.n));
    return { ...s, phase: 'reveal', players: s.players.map((p) => ({ ...p, score: best(p.name) })), sim: { ...s.sim, tokens, friends: kept, best: null } };
  }

  // Sound: the big screen once it's turned on, or else the game master's phone (it can be switched off there).
  const simPhoneSound = () => !!state?.me?.isGM && !state.screens && localStorage.getItem('simSound') !== 'off';
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-sim-skip]')) simSkip(); });
  document.addEventListener('pointerdown', () => { // phones may only make sound after a tap
    if (state?.game !== 'simpatico' || !simPhoneSound()) return;
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
  }, true);
  function simCue({ name, dur }) {
    if (name === 'crash' && state?.me) navigator.vibrate?.(25);
    if (audio && (displayCode ? soundOn : state?.game === 'simpatico' && simPhoneSound())) SOUNDS[name]?.(dur);
  }

  /** Redraw at the next moment in the reveal, and play the sounds for moments just reached. */
  function simShowDrive() {
    clearTimeout(simShowTimer);
    if (!simShow?.live) return;
    const { cues, marks } = simShow.plan, t = simT();
    while (simCuesDone < cues.length && cues[simCuesDone].at <= t) { const c = cues[simCuesDone++]; if (t - c.at < 500) simCue(c); }
    const next = marks.find((m) => m > t);
    if (next !== undefined) simShowTimer = setTimeout(render, next - t + 8);
  }
  function simSkip() { if (simShow) { simShow.live = false; simCuesDone = simShow.plan.cues.length; } render(); }

  // ----- staged reveals in the other games, on the same timeline as simpatico's -----
  // library, nom de plume and half right turn their results over one at a time, with drum rolls; and at the end of
  // those games and the buzzer, a drum roll comes before the winner. Until a reveal is over, the scores stay as they were.
  const STAGED = { // the phases while a round is being played (a page that saw one gets the show; one opened later sees it all)
    library: ['writing', 'showing', 'guessing'],
    plume: ['plume-write', 'plume-guess'],
    sure: ['sure-answer', 'sure-judge'],
    trivia: ['ready', 'armed', 'reveal', 'voting', 'tiebreak', 'spending', 'pricing', 'roundover'],
    dilemma: ['choosing'],
    commons: ['com-choose'],
    diner: ['din-order'],
    gerry: ['gx-turn'],
    blackout: ['bo-write', 'bo-vote'],
    anthill: ['turn', 'choose'],
    four: ['turn'],
  };
  const FINALES = ['library', 'sure', 'trivia', 'dilemma', 'commons', 'diner', 'gerry', 'anthill', 'four']; // a drum roll before the winner (plume's is in its own show)
  /** A team game that the team lost: the finale ends with a sad trombone, not a fanfare and confetti. */
  const teamLost = (s) => (s.game === 'commons' && s.com?.winners && !s.com.winners.length) || (s.game === 'diner' && s.din?.winners && !s.din.winners.length) || (s.game === 'dilemma' && s.dil?.winners && !s.dil.winners.length) || (s.game === 'four' && s.four?.mode === 'together' && s.four.result !== 'won') || (s.game === 'anthill' && s.ant?.mode === 'team' && s.ant.result !== 'won');
  let stageScores = {};

  /** A show from steps, one after another: each is drummed (for `drum` ms, if any) and turned over with a sound. Then, if `finale`, the winner. */
  function stagePlan(steps, { finale = false, after = null, sad = false } = {}) {
    const at = {}, cues = [];
    let t = 500;
    for (const st of steps) {
      if (st.drum) cues.push({ at: t, name: 'drum', dur: st.drum / 1000 });
      const show = t + (st.drum || 0);
      cues.push({ at: show, name: st.sound ?? (st.drum ? 'crash' : 'tick') });
      at[st.id] = { drum: t, show };
      t = show + (st.gap ?? 700);
    }
    const end = steps.length ? t - 400 : 0;
    if (after && steps.length) cues.push({ at: end, name: after });
    const plan = { at, cues, end, marks: [...Object.values(at).flatMap((a) => [a.drum, a.show]), end] };
    if (finale) {
      const go = end + (steps.length ? 900 : 0), names = go + SIM_FINALE.names;
      Object.assign(plan, { final: true, go, names, sad });
      cues.push({ at: go, name: 'drum', dur: SIM_FINALE.names / 1000 }, { at: names, name: 'crash' }, { at: names + 100, name: sad ? 'aww' : 'fanfare' });
      plan.marks.push(go, names, names + 4500);
    }
    cues.sort((a, b) => a.at - b.at);
    plan.marks = [...new Set(plan.marks)].sort((a, b) => a - b);
    return plan;
  }

  /** library: the fakes, least-voted first, then the real answer with the long roll. */
  function libPlan(lib) {
    const fakes = lib.entries.filter((e) => !e.isKey).sort((a, b) => a.votes.length - b.votes.length || a.n - b.n);
    const key = lib.entries.find((e) => e.isKey);
    const steps = fakes.map((e) => (e.votes.length ? { id: `e${e.id}`, drum: 900, gap: 800 } : { id: `e${e.id}`, gap: 500 }));
    if (key) steps.push({ id: `e${key.id}`, drum: 2200 });
    return stagePlan(steps, { after: key?.votes.length ? 'chime' : 'aww' });
  }
  /** nom de plume: who wrote each response nobody found. */
  function plumePlan(pl, finale) {
    const found = new Set((pl.log ?? []).filter((g) => g.right).map((g) => g.id));
    return stagePlan((pl.cards ?? []).filter((c) => c.by && !found.has(c.id)).map((c) => ({ id: `c${c.id}`, drum: 1100 })), { finale, after: 'chime' });
  }
  /** half right: the answer, then each bet, then how the writer did. */
  function surePlan(L) {
    return stagePlan([{ id: 'key', drum: 1800 },
      ...L.results.map((r, i) => ({ id: `r${i}`, drum: 700, gap: 500, sound: L.cancelled ? 'tick' : r.right ? 'right' : 'wrong' })),
      { id: 'bonus', gap: 300, sound: L.cancelled ? 'tick' : L.bonus > 0 ? 'chime' : L.bonus < 0 ? 'aww' : 'tick' }]);
  }

  /** prisoner's dilemma: every choice face down, a drum roll, then all at once. */
  function dilPlan(r) {
    const all = Object.values(r.picks);
    return stagePlan([{ id: 'picks', drum: 1300 }], { after: all.every((c) => c === 'C') ? 'chime' : all.every((c) => c === 'D') ? 'aww' : null });
  }

  function stageShowFor(s) {
    if (s.game === 'diner' && s.phase === 'din-bill' && s.din.history.length) return { key: `din-${s.din.history.length}`, plan: dinPlan };
    if (s.game === 'commons' && s.phase === 'com-year' && s.com.history.length) return { key: `com-${s.com.history.length}`, plan: () => comPlan(s.com.history.at(-1), s.com.ruined) };
    if (s.game === 'dilemma' && s.phase === 'result' && s.dil.history.length) return { key: `dil-${s.dil.history.length}`, plan: () => dilPlan(s.dil.history.at(-1)) };
    if (s.game === 'blackout' && s.phase === 'bo-reveal') return { key: `bo-${s.blackout.roundNo}-${s.blackout.show?.at ?? 'end'}`, plan: () => boPlan(s.blackout) };
    if (s.game === 'library' && s.phase === 'reveal') return { key: `lib-${s.lib.roundNo}`, plan: () => libPlan(s.lib) };
    if (s.game === 'plume' && ['plume-reveal', 'over'].includes(s.phase)) return { key: `plume-${s.plume.roundNo}-${s.phase}`, plan: () => plumePlan(s.plume, s.phase === 'over') };
    if (s.game === 'sure' && s.phase === 'sure-reveal' && s.sure.last) return { key: `sure-${s.sure.last.no}`, plan: () => surePlan(s.sure.last) };
    if (s.phase === 'over' && FINALES.includes(s.game) && !(s.game === 'commons' && s.com?.ruined)) return { key: `${s.game}-over`, plan: () => stagePlan([], { finale: true, sad: teamLost(s) }) };
    return null;
  }
  function stageSync(s) {
    if (STAGED[s.game].includes(s.phase)) { // a round is being played: remember the scores, for while the next reveal runs
      simShowSeen = s.code; simShow = null;
      stageScores = Object.fromEntries(s.players.map((p) => [p.name, p.score]));
      return;
    }
    const show = stageShowFor(s);
    const key = show && `${s.code}-${show.key}`;
    if (!show || simShow?.key === key) return;
    simShow = { key, start: performance.now(), live: simShowSeen === s.code, plan: show.plan() };
    simCuesDone = 0;
    if (s.blackout?.show) { // a page opened partway through still gets the rest of the show
      simShowSeen = s.code;
      stageScores = Object.fromEntries(s.players.map((p) => [p.name, p.score]));
    }
  }
  const stageHeld = (s) => ({ ...s, players: s.players.map((p) => ({ ...p, score: stageScores[p.name] ?? p.score })) });
  /** Whether a step has been turned over (true if there's no such step, as in a page opened afterwards). */
  const stShown = (id) => { const a = simShow?.plan.at?.[id]; return !a || simT() >= a.show; };
  const stAt = (id) => simAt(simShow?.plan.at?.[id]?.show ?? 0);
  const stHidden = (id) => { const a = simShow?.plan.at?.[id], t = simT(); return `<span class="sim-hidden ${a && t >= a.drum ? 'drum' : ''}">?</span>`; };
  const stSkip = () => (simShowDone() ? '' : '<p class="sub"><button type="button" class="link" data-sim-skip>skip ahead</button></p>');
  const stSuspense = (big = false, text = 'And the winner is…') => `<p class="${big ? 'screen-big' : 'big'} sim-suspense">${text}</p>
    <p class="sim-drumline" aria-hidden="true">${I.coin}${I.coin}${I.coin}</p><p class="sub"><button type="button" class="link" data-sim-skip>skip ahead</button></p>`;
  const stConfetti = () => (simShow?.plan.final && !simShow.plan.sad && Number.isFinite(simT()) && simT() < simShow.plan.names + 4500 ? simConfetti() : '');
  const stWinner = () => simAt(simShow?.plan.names ?? 0); // the winner's line flips in as the drum roll ends
  const stFinaleWords = (s) => (s.game === 'commons' ? 'Who made 3,000 lb?' : s.game === 'diner' ? 'Who got their money’s worth?' : s.game === 'dilemma' ? 'Who averaged 3 a round?' : teamLost(s) || (s.game === 'four' && s.four?.mode === 'together') || (s.game === 'anthill' && s.ant?.mode === 'team') ? 'How did the team do?' : 'And the winner is…');

  function simConfetti() {
    const colors = state.sim ? Object.values(state.sim.colors) : ['#e63946', '#f4a261', '#e9c46a', '#2a9d8f', '#457b9d', '#8ab17d'];
    return `<div class="sim-confetti" aria-hidden="true">${Array.from({ length: 48 }, (_, i) =>
      `<i style="--x:${(i * 37) % 100}vw;--c:${colors[i % colors.length]};--r:${(i * 53) % 360}deg;animation-delay:${Math.round(((i * 71) % 900) + simShow.plan.names - simT())}ms"></i>`).join('')}</div>`;
  }

  /** The revealed turn: everyone's answers (and the dealer's predictions), turned over one by one, and who exchanged. */
  function simReveal({ note = '' } = {}) {
    const L = state.sim.last;
    if (!L || !simShow) return '';
    const a = simAct(L.activity), P = simShow.plan, t = simT();
    const rows = P.ring.map((n) => {
      const r = P.rows[n], v = L.answers[n], shown = t >= r.show;
      const pred = L.activity === 'reputation' && n in L.predictions && r.guess !== null && t >= r.guess ? L.predictions[n] : null;
      const hit = P.pairs.find((p) => (p.a === n || p.b === n) && t >= p.at);
      const said = shown ? `<b class="sim-flip" ${simAt(r.show)}>${esc(simAns(v))}</b>` : `<span class="sim-hidden ${t >= r.drum ? 'drum' : ''}">?</span>`;
      return `<li class="${hit ? 'hit' : ''}">${simDot(n)}<b>${esc(n)}</b>${n === L.dealerName ? ' <small>(dealer)</small>' : ''}
        <span class="sim-said">${said}${pred !== null ? `<small>${esc(L.dealerName)} guessed: ${esc(simAns(pred))} ${shown ? (pred === v ? I.check : I.cross) : ''}</small>` : ''}</span>
        ${hit ? `<span class="sim-hit" ${simAt(hit.at)}>${I.together}</span>` : ''}</li>`;
    }).join('');
    const landed = P.pairs.filter((p) => t >= p.at);
    const ex = landed.length ? landed.map((p) => `<span class="sim-pair" ${simAt(p.at)}>${simDot(p.a)}${esc(p.a)} ${I.together} ${simDot(p.b)}${esc(p.b)}</span>`).join('')
      : t >= P.end ? '<small>Nobody was in sync this time.</small>' : '';
    return `<div class="card sim-reveal"><label>${I[a.icon]} ${a.name} · ${esc(L.dealerName)} dealt${simShowDone() ? note : ' <button type="button" class="link sim-skip" data-sim-skip>skip ahead</button>'}</label>${simCard(L.card)}
      <ul class="sim-answers">${rows}</ul><div class="sim-exchanges">${ex}</div></div>`;
  }

  /** Whose tokens each player holds, from the friendships (an exchange is one token each way). */
  const simHeldBy = (name) => state.sim.friends.filter((f) => f.a === name || f.b === name).map((f) => ({ by: f.a === name ? f.b : f.a, n: f.n })).sort((x, y) => y.n - x.n);
  const simCoin = (name, extra = '') => `<i class="sim-tok" style="--c:${state.sim.colors[name] ?? '#999'}" ${extra}></i>`;

  /** A player's tray, as on the table: their own tokens left, then everyone else's they've collected. Always 10 in all. */
  function simTray(name) {
    const sm = state.sim, mine = sm.tokens[name] ?? 0, held = simHeldBy(name);
    // Tokens that arrived this turn pop in as the reveal ends (while it plays, the trays show the turn before).
    const fresh = {};
    if (sm.last && simShow?.live && simShowDone() && simT() < simShow.plan.end + 2000) for (const pair of sm.last.exchanges) if (pair.includes(name)) { const from = pair[0] === name ? pair[1] : pair[0]; fresh[from] = (fresh[from] ?? 0) + 1; }
    const label = [`${mine} of ${name}'s own`, ...held.map((h) => `${h.n} of ${h.by}'s`)].join(', ');
    return `<span class="sim-tray" role="img" aria-label="${esc(`${name} holds ${label}`)}">${simCoin(name).repeat(mine)}${held.map((h) =>
      Array.from({ length: h.n }, (_, k) => simCoin(h.by, k >= h.n - (fresh[h.by] ?? 0) ? `data-new ${simAt(simShow.plan.end)}` : '')).join('')).join('')}</span>`;
  }

  /** Who holds the most of each player's tokens. The pair holding the most of each other's wins. */
  function simFriends({ title = 'Who has whose tokens', win = [] } = {}) {
    const sm = state.sim;
    return `<div class="card"><label>${title}</label><ul class="sim-friends">${Object.keys(sm.colors).filter((n) => n in sm.tokens).map((n) => {
      const held = simHeldBy(n), top = held[0]?.n, lead = held.filter((h) => h.n === top);
      const won = lead.some((h) => win.some((b) => (b.a === n && b.b === h.by) || (b.b === n && b.a === h.by)));
      return `<li class="${won ? 'win' : ''}">${simCoin(n)}<span>Most of <b>${esc(n)}'s</b>:</span>${lead.length
        ? `<b class="sim-lead">${lead.map((h) => `${simCoin(h.by)}${esc(h.by)}`).join(' &amp; ')} <small>(${top})</small></b>`
        : '<small class="sim-lead">nobody yet</small>'}</li>`;
    }).join('')}</ul></div>`;
  }


  function renderSimpatico() {
    simSyncRoll();
    const sm = state.sim, d = esc(sm.dealerName);
    if (simPredFor !== sm.rollId) { simPred = {}; simPredFor = sm.rollId; }
    let stage = '';
    const rolling = sm.activity && simSpinning();
    if (state.phase === 'sim-first') {
      stage = state.me.isGM
        ? `<p class="big">Who's the most unusual player?</p><p class="sub">They deal first; then the deal goes around in join order.</p>
           <div class="sim-pick">${state.players.filter((p) => p.connected).map((p) => `<button class="secondary" data-first="${esc(p.name)}">${simDot(p.name)}${esc(p.name)}</button>`).join('')}</div>
           <button data-first="">${I.die} Leave it to chance</button>`
        : `<p class="big">Who's the most unusual player?</p><p class="sub">${I.crown} ${esc(state.host?.name ?? 'The host')} is deciding who deals first…</p>`;
    } else if (state.phase === 'answer') {
      stage = `${simWheelHtml()}${rolling ? '' : `${simCard(sm.card)}
        ${sm.mustAnswer ? `<p class="sub">${simTask()}</p>${simScale(sm.myAnswer)}` : `<p class="sub">${simTask()}</p>`}
        <p class="sub">${sm.waitingOn.length ? `Waiting on ${sm.waitingOn.map(esc).join(', ')}…` : ''}</p>`}`;
    } else if (state.phase === 'predict') {
      if (sm.isDealer) {
        const done = sm.predictFor.every((n) => n in simPred);
        stage = `${simWheelHtml()}${simCard(sm.card)}<p class="big">What did they say about you?</p>
          <p class="sub">Predict each player's answer. You exchange with everyone you get right.</p>
          ${sm.predictFor.map((n) => `<div class="sim-predict"><span>${simDot(n)}<b>${esc(n)}</b></span><div class="sim-scale small">${sm.scale.map((label, i) =>
            `<button type="button" class="sim-ans s${i} ${simPred[n] === i ? 'on' : ''}" data-pred="${esc(n)}" data-i="${i}" title="${esc(label)}">${esc(SIM_SHORT[i])}</button>`).join('')}</div></div>`).join('')}
          <button id="sim-predict" ${done ? '' : 'disabled'}>Lock in my predictions</button>`;
      } else {
        stage = `${simWheelHtml()}${simCard(sm.card)}<p class="big">${d} is predicting what everyone said…</p>
          <p class="sub">You said: <b>${esc(simAns(sm.myAnswer))}</b></p>`;
      }
    } else if (state.phase === 'reveal') {
      const canNext = sm.isDealer || state.me.isGM;
      stage = `${simReveal()}${!simShowDone() ? '' : sm.final ? `${simLastRound()}${canNext ? '<button id="sim-next">Final results ➜</button>' : state.open ? `<p class="sub">Final results in <b data-countdown>${openSeconds()}</b> seconds.</p>` : `<p class="sub">${d} will show the final results.</p>`}`
        : canNext ? '<button id="sim-next">Next turn ➜</button>' : state.open ? `<p class="sub">Next turn in <b data-countdown>${openSeconds()}</b> seconds.</p>` : `<p class="sub">Talk it over! ${d} starts the next turn when you're ready.</p>`}`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.fists} simpatico${sm.activity ? ` · ${esc(sm.dealerName)} deals` : ''}</span></span>${state.me.isGM && !state.screens ? `<button type="button" class="link" id="sim-sound" aria-label="${simPhoneSound() ? 'Turn off the drum roll' : 'Turn on the drum roll'}" title="Sounds play on your phone, since there's no big screen">${simPhoneSound() ? I.sound : I.mute}</button>` : ''}</div>
      <section class="stage sim-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      ${simFriends()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-first]').forEach((b) => (b.onclick = () => socket.emit('sim-first', { name: b.dataset.first || null })));
    app.querySelectorAll('[data-ans]').forEach((b) => (b.onclick = () => socket.emit('sim-answer', { answer: Number(b.dataset.ans) })));
    app.querySelectorAll('[data-pred]').forEach((b) => (b.onclick = () => { simPred[b.dataset.pred] = Number(b.dataset.i); render(); }));
    document.getElementById('sim-predict')?.addEventListener('click', () => socket.emit('sim-predict', { predictions: simPred }));
    document.getElementById('sim-next')?.addEventListener('click', () => socket.emit('sim-next'));
    document.getElementById('sim-sound')?.addEventListener('click', () => { localStorage.setItem('simSound', simPhoneSound() ? 'off' : 'on'); render(); });
    simAnimate();
  }

  /** Simpatico on the big screen. */
  function screenSimpatico() {
    simSyncRoll();
    const sm = state.sim, d = esc(sm.dealerName);
    setTimeout(simAnimate);
    let main = '';
    if (state.phase === 'sim-first') main = `<p class="screen-big">Who's the most unusual player?</p><p class="screen-say">They deal first.</p>`;
    else if (state.phase === 'answer' || state.phase === 'predict') {
      const a = simAct(sm.activity);
      const how = { match: 'Everyone answers for themselves.', reputation: `Everyone answers about ${d}.`, shoes: `${d} answers for themselves; everyone else predicts it.` }[sm.activity];
      const rolling = sm.activity && simSpinning();
      main = rolling ? simWheelHtml() : `${simWheelHtml()}${simCard(sm.card)}<p class="screen-say">${state.phase === 'predict' ? `${d} is predicting what everyone said about them…` : `${I[a.icon]} ${how} ${sm.waitingOn.length ? `Waiting on ${sm.waitingOn.map(esc).join(', ')}.` : ''}`}</p>`;
    } else if (state.phase === 'reveal') main = simReveal({ note: sm.final ? simLastRound(true) : '' }); // in the card's heading: a TV doesn't scroll
    return `${main}${simFriends()}`;
  }

  // A Hall of Fame on each device, like the one in the back of the rulebook.
  const simHall = () => JSON.parse(localStorage.getItem('simHall') || '[]');
  function simRecordHall() {
    if (state.open) return; // made-up names don't belong in the Hall of Fame
    const key = `${state.code}-${state.sim.last?.turn}`;
    const hall = simHall();
    if (!state.sim.best?.length || hall.some((h) => h.key === key)) return;
    hall.unshift(...state.sim.best.map((b) => ({ key, names: `${b.a} & ${b.b}`, n: b.n, date: new Date().toLocaleDateString() })));
    localStorage.setItem('simHall', JSON.stringify(hall.slice(0, 30)));
  }

  const simList = (names) => esc(new Intl.ListFormat('en', { type: 'conjunction' }).format(names)); // Ann, Bo and Cy

  /** Under the last round's results: someone's out, so that's the game. */
  const simLastRound = (big = false) => `<${big ? 'span' : 'p'} class="${big ? '' : 'big'} sim-out">${simList(state.sim.outName)} ${state.sim.outName.length > 1 ? 'are' : 'is'} out of tokens. That was the last round!</${big ? 'span' : 'p'}>`;

  function renderSimOver() {
    const done = simFinaleDone();
    app.innerHTML = `${simOverHtml()}
      ${done ? againControls() : ''}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  /** The final results: a drum roll, then the most simpatico pair (or pairs), and who ended up with whose tokens. */
  function simOverHtml(big = false) {
    const sm = state.sim;
    if (!simFinaleDone()) {
      return `<p class="${big ? 'screen-big' : 'big'} sim-suspense">And the most simpatico are…</p><p class="sim-drumline" aria-hidden="true">${I.coin}${I.coin}${I.coin}</p>
        <p class="sub"><button type="button" class="link" data-sim-skip>skip ahead</button></p>`;
    }
    simRecordHall();
    const best = sm.best ?? [];
    const pair = (b) => `<p class="sim-best-pair">${simCoin(b.a)}<b>${esc(b.a)}</b> <span>&amp;</span> ${simCoin(b.b)}<b>${esc(b.b)}</b></p>`;
    return `${Number.isFinite(simT()) && simT() < SIM_FINALE.names + 4500 ? simConfetti() : ''}
      <div class="card sim-best ${big ? 'big' : ''} sim-flip" ${simAt(SIM_FINALE.names)}><label>Most simpatico</label>
        ${best.length ? `${best.map(pair).join('')}<p class="sub">${best.length > 1 ? 'A tie: each pair holds' : 'They hold'} <b>${best[0].n}</b> of each other's tokens.</p>` : '<p class="sim-best-pair">Nobody exchanged!</p>'}</div>
      ${simFriends({ title: 'Who ended up with whose tokens', win: best })}`;
  }




    // ---------- Prisoner's Dilemma ----------
  const DIL = { C: { icon: I.together, name: 'Cooperate', past: 'cooperated' }, D: { icon: I.dagger, name: 'Defect', past: 'defected' } };

  function dilLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    return `<div class="card"><label>${I.chain} prisoner's dilemma</label>
        <p class="sub" style="text-align:left">Each round, everyone secretly chooses to <b>cooperate</b> or <b>defect</b>.
        ${count > 2 ? `Everyone cooperates: 3 points each. One defects: 5 for them, 0 for the rest. Some defect, not all: 2 each for them, 0 for the rest. Everyone defects: 1 each.`
          : 'Both cooperate: 3 points each. Both defect: 1 each. If one defects and the other cooperates, the defector gets 5 and the cooperator 0.'}
        The game lasts somewhere between 5 and 11 rounds, and nobody knows how many until it's over.
        Everyone who averages 3 points a round or better (what cooperating every time earns) wins.</p></div>
      ${botControls()}<button id="start" ${count < 2 || count > 8 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player.' : count > 8 ? "prisoner's dilemma is for up to 8 players." : 'Ready when you are. Two to eight can play.'}</p>`;
  }

  /** The points: a two-way table for two players, the four outcomes for more. */
  const dilMatrix = (you = 'You', them = 'Them') => (state.players.length > 2 ? `<div class="card dil-matrix-card"><label>Points each round</label>
    <table class="dil-matrix dil-rules">
      <tr><th>Everyone ${DIL.C.icon}</th><td>3 each</td></tr>
      <tr><th>One ${DIL.D.icon}</th><td>5 for them, 0 for the rest</td></tr>
      <tr><th>Some ${DIL.D.icon}, not all</th><td>2 each for them, 0 for the rest</td></tr>
      <tr><th>Everyone ${DIL.D.icon}</th><td>1 each</td></tr></table></div>` : dilMatrix2(you, them));
  const dilMatrix2 = (you, them) => `<div class="card dil-matrix-card"><label>Points (${esc(you)} / ${esc(them)})</label>
    <table class="dil-matrix"><tr><th></th><th>${esc(them)} ${DIL.C.icon}</th><th>${esc(them)} ${DIL.D.icon}</th></tr>
    <tr><th>${esc(you)} ${DIL.C.icon}</th><td>3 / 3</td><td>0 / 5</td></tr>
    <tr><th>${esc(you)} ${DIL.D.icon}</th><td>5 / 0</td><td>1 / 1</td></tr></table></div>`;

  /** Every round so far. On a phone, "you" comes first; on the big screen, join order. */
  function dilHistory() {
    const h = state.dil.history.slice(0, state.phase === 'result' && !stShown('picks') ? -1 : undefined);
    if (!h.length) return '';
    const names = dilNames();
    return `<div class="card"><label>${state.phase === 'over' ? 'Every round' : 'Rounds so far'}</label><table class="dil-history">
      <tr><th>Round</th>${names.map((n) => `<th>${esc(n)}${state.me && n === state.me.name ? ' (you)' : ''}</th>`).join('')}</tr>
      ${h.map((r) => `<tr><td>${r.round}</td>${names.map((n) => `<td>${r.picks[n] ? `${DIL[r.picks[n]].icon} <small>+${r.points[n]}</small>` : '<small>out</small>'}</td>`).join('')}</tr>`).join('')}
    </table></div>`;
  }

  /** Everyone in the game: on a phone, you first; on the big screen, join order. Removed players are left out. */
  const dilNames = () => {
    const all = state.players.filter((p) => !p.booted).map((p) => p.name);
    return state.me ? [state.me.name, ...all.filter((n) => n !== state.me.name)] : all;
  };
  /** "Everyone cooperated", "Bo defected on everyone!", "You and Cy defected"… */
  function dilOutcome(r, me, other) {
    const who = Object.keys(r.picks);
    if (who.length > 2 || !other) {
      const d = who.filter((n) => r.picks[n] === 'D'), you = (n) => (state.me && n === state.me.name ? 'You' : esc(n));
      if (!d.length) return 'Everyone cooperated.';
      if (d.length === who.length) return 'Everyone defected.';
      if (d.length === 1) return `${you(d[0])} defected on everyone!`;
      const named = [...d].sort((a, b) => (state.me && a === state.me.name ? -1 : state.me && b === state.me.name ? 1 : 0)).map(you);
      return `${named.slice(0, -1).join(', ')} and ${named.at(-1).replace(/^You$/, 'you')} defected.`;
    }
    const a = r.picks[me], b = r.picks[other];
    if (a === 'C' && b === 'C') return state.me ? 'You both cooperated.' : `${esc(me)} and ${esc(other)} both cooperated.`;
    if (a === 'D' && b === 'D') return state.me ? 'You both defected.' : `${esc(me)} and ${esc(other)} both defected.`;
    const [traitor, victim] = a === 'D' ? [me, other] : [other, me];
    if (!state.me) return `${esc(traitor)} defected on ${esc(victim)}!`;
    return traitor === me ? `You defected on ${esc(other)}!` : `${esc(other)} defected on you!`;
  }

  function renderDilemma() {
    const d = state.dil;
    const me = state.me.name;
    const others = dilNames().slice(1), group = others.length > 1;
    const other = group ? 'Them' : others[0] ?? 'Them';
    const waitingOn = others.filter((n) => !d.picked[n]);
    let stage;
    if (state.phase === 'choosing') {
      stage = d.myPick
        ? `<p class="big">You chose ${DIL[d.myPick].icon} ${DIL[d.myPick].name}</p>
           <p class="sub">${!waitingOn.length ? 'Revealing…' : `Waiting for ${waitingOn.map(esc).join(', ')}… You can still change your mind.`}</p>
           <button class="secondary" data-pick="${d.myPick === 'C' ? 'D' : 'C'}">Switch to ${DIL[d.myPick === 'C' ? 'D' : 'C'].icon} ${DIL[d.myPick === 'C' ? 'D' : 'C'].name}</button>`
        : `<p class="big">Round ${d.round}</p><p class="sub">Cooperate or defect? ${group ? 'Everyone else is' : `${esc(other)} is`} deciding too.</p>
           <div class="row dil-choices"><button class="yes" data-pick="C">${DIL.C.icon}<br>Cooperate</button><button class="no" data-pick="D">${DIL.D.icon}<br>Defect</button></div>`;
    } else {
      const r = d.history.at(-1), shown = stShown('picks');
      const mine = r.picks[me] ? `<div class="card dil-card ${r.picks[me]}"><label>You</label><span class="dil-icon">${DIL[r.picks[me]].icon}</span><b>${DIL[r.picks[me]].name}</b>${shown ? `<span class="dil-pts">+${r.points[me]}</span>` : ''}</div>` : '';
      stage = `<p class="sub">Round ${r.round}</p><p class="big">${shown ? `<span class="sim-flip" ${stAt('picks')}>${dilOutcome(r, me, group ? null : other)}</span>` : group ? 'And they chose…' : `${esc(other)} chose…`}</p>
        <div class="row dil-reveal ${group ? 'many' : ''}">${mine}${others.filter((n) => r.picks[n]).map((n) => dilCard(r, n, esc(n), shown)).join('')}</div>
        <p class="sub">${d.lastRound ? '<b>That was the last round!</b>' : 'Next round coming up…'}</p>`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.chain} Round ${d.round}</span></span><span>Rounds: ?</span></div>
      <section class="stage dil-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      ${dilHistory()}${dilMatrix('You', other)}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-pick]').forEach((b) => (b.onclick = () => socket.emit('dil-pick', { choice: b.dataset.pick })));
  }

  /** The end: everyone who averaged 3 a round or better wins. */
  function dilOverHtml(big) {
    const d = state.dil, everyone = dilNames();
    const avg = (n) => (d.average[n] == null ? '–' : fmt(Math.round(d.average[n] * 10) / 10));
    return `${d.winners.length ? stConfetti() : ''}<p class="${big ? 'screen-big' : 'big'} sim-flip" ${stWinner()}>${barHeadline(d.winners, everyone)}</p>
      <p class="${big ? 'screen-say' : 'sub'}">The game lasted <b>${d.rounds} rounds</b>. Winning takes an average of ${d.bar} points a round, what cooperating every time earns.</p>
      <div class="${big ? 'final-board ' : ''}card"><label>Points</label>${playerList()}</div>${botsSaid(d.bots, big)}
      ${big ? '' : `<div class="card"><label>Average a round</label><table class="dil-history">${everyone.map((n) => `<tr><td>${esc(n)}</td><td><b>${avg(n)}</b> ${d.winners.includes(n) ? I.check : I.cross}</td></tr>`).join('')}</table></div>
      ${dilHistory()}`}`;
  }
  function renderDilOver() {
    app.innerHTML = `${dilOverHtml(false)}${againControls()}<button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  /** A player's choice: face down (drumming) until it's turned over. */
  function dilCard(r, n, label, shown) {
    if (!shown) return `<div class="card dil-card"><label>${label}</label><span class="dil-icon">${stHidden('picks')}</span></div>`;
    return `<div class="card dil-card ${r.picks[n]} st-in" ${stAt('picks')}><label>${label}</label><span class="dil-icon">${DIL[r.picks[n]].icon}</span><b>${DIL[r.picks[n]].name}</b><span class="dil-pts">+${r.points[n]}</span></div>`;
  }

  function screenDilemma() {
    const d = state.dil;
    const names = dilNames(), [a, b] = names, many = names.length > 2 ? 'many' : '';
    if (state.phase === 'choosing') {
      return `<p class="screen-big">Round ${d.round}</p>
        <div class="row dil-reveal ${many}">${names.map((n) => `<div class="card dil-card"><label>${esc(n)}</label>${avatar(n, true)}
          <b>${d.picked[n] ? '✓ Locked in' : 'Thinking…'}</b></div>`).join('')}</div>
        <p class="screen-say">Cooperate or defect? Nobody knows how many rounds are left.</p>${dilHistory()}`;
    }
    const r = d.history.at(-1), shown = stShown('picks');
    return `<p class="screen-say">Round ${r.round}</p><p class="screen-big">${shown ? `<span class="sim-flip" ${stAt('picks')}>${dilOutcome(r, a, many ? null : b)}</span>` : 'And they chose…'}</p>
      <div class="row dil-reveal ${many}">${names.filter((n) => r.picks[n]).map((n) => dilCard(r, n, esc(n), shown)).join('')}</div>
      <p class="screen-say">${d.lastRound ? '<b>That was the last round!</b>' : 'Next round coming up…'}</p>${dilHistory()}`;
  }

  // ---------- bots for the dilemma games ----------
  /** The game master's buttons to add up to two bots, or take one out; everyone sees who they are. */
  function botControls() {
    const bots = state.players.filter((p) => p.bot).length;
    if (!state.me.isGM) return '';
    return `<div class="bot-row"><button type="button" class="secondary" data-bot="add" ${bots >= 2 || state.players.length >= 8 ? 'disabled' : ''}>Add a bot</button>
      ${bots ? '<button type="button" class="secondary" data-bot="remove">Remove a bot</button>' : ''}</div>
      <p class="sub">${bots ? `Each bot gets a secret personality: it might be forgiving, vengeful, sneaky, or anything in between. You'll find out at the end.` : 'No one else here? Add one or two bots to play against.'}</p>`;
  }
  /** At the end: who each bot really was. */
  const botsSaid = (bots, big) => (bots && Object.keys(bots).length ? `<div class="card bot-minds"><label>The bots were playing…</label>${Object.entries(bots).map(([n, m]) => `<p class="${big ? 'bot-mind' : 'sub bot-mind'}"><b>${esc(n)}</b>: ${esc(m)}</p>`).join('')}</div>` : '');
  document.addEventListener('click', (e) => { const b = e.target.closest?.('[data-bot]'); if (b) socket.emit('add-bot', { add: b.dataset.bot === 'add' }); });

  // ---------- gerryxander ----------
  // District colors, chosen to be as far apart as they can be (with red-green color blindness too) without hiding the dots.
  const GX_FILLS = { 5: ['#f5e839', '#47b5fa', '#e9a73f', '#b8f1e4', '#e49cc4'], 9: ['#f5e839', '#7eb6c0', '#daa89f', '#cbb2f8', '#a8c515', '#3bf4f4', '#d583f8', '#c8efce', '#e5ca7e'] };
  const gxFill = (d) => GX_FILLS[state.gx.seats][d];
  const GX_OUT = -1; // a square that's in no district yet, while you're drawing
  const GX_WON = { red: '#f2c3c3', blue: '#c3d3f2', green: '#c0e3cb', tie: '#dcdcdc' };
  const gxColors = () => Object.keys(state.gx.cells[0]); // red and blue, and green with three players
  const gxCount = (v) => gxColors().reduce((t, c) => t + v[c], 0);
  const gxAnd = (list) => (list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
  let gxDraft = null; // your move in progress: { id, step, freeze, map, brush }
  let gxPainting = null; // while you're dragging: the last point
  const gxMine = () => state.game === 'gerry' && state.phase === 'gx-turn' && state.gx?.turn === state.me?.name;
  const gxFrozen = () => [...Object.keys(state.gx.frozen).map(Number), ...(gxDraft?.freeze != null ? [gxDraft.freeze] : [])];
  const gxOpen = () => [...Array(state.gx.seats).keys()].filter((d) => !gxFrozen().includes(d));
  const gxNeeds = () => gxMine() && state.gx.step > 0 && gxDraft?.freeze == null && state.gx.freezable.length > 0; // waiting for you to pick a district to freeze
  function gxSync() {
    const g = state.gx;
    if (!gxMine()) { gxDraft = null; return; }
    if (!gxDraft || gxDraft.id !== g.id || gxDraft.step !== g.step) gxDraft = { id: g.id, step: g.step, freeze: null, map: [...g.map], brush: null };
    if (gxDraft.brush == null || gxFrozen().includes(gxDraft.brush)) gxDraft.brush = gxOpen()[0] ?? null;
  }
  const gxMap = () => (gxDraft ? gxDraft.map : state.gx.map);
  const gxPeople = (n) => `${n} voter${n === 1 ? '' : 's'}`;
  const gxNeed = () => `${state.gx.band[0]} to ${state.gx.band[1]} voters`;
  /** The squares that touch this one, side to side or corner to corner. */
  function gxNear(i) {
    const S = state.gx.size, r = Math.floor(i / S), c = i % S, out = [];
    for (let y = -1; y < 2; y++) for (let x = -1; x < 2; x++) if ((x || y) && r + y >= 0 && r + y < S && c + x >= 0 && c + x < S) out.push(i + y * S + x);
    return out;
  }
  /** Where two districts cross at the same corner, which isn't allowed: the top left square of each such four. */
  const gxCrossed = (map) => { const S = state.gx.size; return map.map((d, i) => i).filter((i) => i % S < S - 1 && i < S * (S - 1) && map[i] !== GX_OUT && map[i + 1] !== GX_OUT && map[i] === map[i + S + 1] && map[i + 1] === map[i + S] && map[i] !== map[i + 1]); };
  /** Each district: its voters, who's ahead, and what's wrong with it. */
  function gxDistricts(map) {
    const g = state.gx;
    return [...Array(g.seats).keys()].map((d) => {
      const squares = map.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);
      const votes = Object.fromEntries(gxColors().map((color) => [color, squares.reduce((s, i) => s + g.cells[i][color], 0)])), n = gxCount(votes);
      const most = gxColors().filter((color) => votes[color] === Math.max(...Object.values(votes)));
      const seen = new Set(squares.slice(0, 1)), todo = [...seen];
      while (todo.length) for (const j of gxNear(todo.pop())) if (map[j] === d && !seen.has(j)) { seen.add(j); todo.push(j); }
      const [lo, hi] = g.band;
      const problem = !squares.length ? 'is empty' : n < lo ? `has ${gxPeople(n)} (${lo} at least)` : n > hi ? `has ${gxPeople(n)} (${hi} at most)` : seen.size < squares.length ? 'is in more than one piece' : '';
      return { d, ...votes, n, squares: squares.length, winner: most.length === 1 ? most[0] : 'tie', problem };
    });
  }
  /** Everything that's wrong with your draft, in sentences. */
  function gxErrors(map) {
    const open = gxOpen(), blank = map.filter((d) => d === GX_OUT).length, S = state.gx.size;
    return [...(blank ? [`${blank} ${blank === 1 ? 'circle isn’t' : 'circles aren’t'} in a district yet.`] : []),
      ...gxDistricts(map).filter((x) => open.includes(x.d) && x.problem).map((x) => `District ${x.d + 1} ${x.problem}.`),
      ...gxCrossed(map).map((i) => { const [a, b] = [map[i], map[i + 1]].sort((x, y) => x - y); return `Districts ${a + 1} and ${b + 1} cross between ${gxSquare(i)} and ${gxSquare(i + S + 1)}.`; })];
  }
  const gxWho = (color) => Object.entries(state.gx.colors).find(([, c]) => c === color)?.[0] ?? color;
  const gxYou = (n) => (state.me && n === state.me.name ? 'You' : esc(n));
  /** "If the vote were today: Sally (red) 5 · Ronny (blue) 4 · 0 tied" */
  function gxProjection(map) {
    const t = gxDistricts(map), k = (w) => t.filter((x) => x.n && x.winner === w).length;
    return `<p class="gx-proj">If the vote were today: ${gxColors().map((c) => `<b class="gx-${c}">${esc(gxWho(c))} ${k(c)}</b>`).join(' · ')}${k('tie') ? ` · ${k('tie')} tied` : ''}</p>`;
  }
  /**
   * The districts, drawn as circles joined by links, 32 units a square. Side by side, the link is wide; corner to
   * corner, it's a narrow bridge, drawn only where it's the only way across. Each district is drawn twice, the outline
   * and then the color on top, so its circles and links run together into one shape.
   */
  function gxShapes(map, { fill, chosen = null, frozen = [] }) {
    const S = state.gx.size, at = (i) => [16 + (i % S) * 32, 16 + Math.floor(i / S) * 32];
    const shape = (d, color, grow) => {
      let h = '';
      map.forEach((x, i) => {
        if (x !== d) return;
        const c = i % S, down = i + S < S * S, same = (j, ok) => ok && map[j] === d, [cx, cy] = at(i);
        const right = same(i + 1, c < S - 1), below = same(i + S, down);
        const link = (j, w) => { const [bx, by] = at(j); h += `<line x1="${cx}" y1="${cy}" x2="${bx}" y2="${by}" stroke="${color}" stroke-width="${w + 2 * grow}"/>`; };
        h += `<circle cx="${cx}" cy="${cy}" r="${12.5 + grow}" fill="${color}"/>`;
        if (right) link(i + 1, 21);
        if (below) link(i + S, 21);
        if (same(i + S + 1, down && c < S - 1)) { if (right && below) link(i + S + 1, 20); else if (!right && !below) link(i + S + 1, 9); }
        if (same(i + S - 1, down && c > 0) && !below && !same(i - 1, c > 0)) link(i + S - 1, 9);
      });
      return h;
    };
    const used = [...new Set(map)].filter((d) => d !== GX_OUT).sort((a, b) => (a === chosen) - (b === chosen)); // the chosen one goes on top
    return `<svg class="gx-shapes" viewBox="0 0 ${S * 32} ${S * 32}" aria-hidden="true">
      <defs><pattern id="gx-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M1 0v6" stroke="#1f2a44" stroke-width="1.6"/></pattern></defs>
      ${map.map((d, i) => (d === GX_OUT ? `<circle class="gx-blank" cx="${at(i)[0]}" cy="${at(i)[1]}" r="12.5"/>` : '')).join('')}
      ${used.map((d) => shape(d, '#1f2a44', d === chosen ? 3 : 1.3) + shape(d, fill(d), 0) + (frozen.includes(d) ? `<g opacity=".3">${shape(d, 'url(#gx-hatch)', 0)}</g>` : '')).join('')}
      ${gxCrossed(map).map((i) => { const [x, y] = at(i); return `<path class="gx-cross" d="M${x + 11} ${y + 11}l10 10m0 -10l-10 10"/>`; }).join('')}</svg>`;
  }
  /** The map: districts as linked circles, frozen ones hatched, with the columns (a–f) and rows (1–6) labeled for the
   *  dice. During the census it shows the frame's voters and squares. */
  function gxBoard(map, { result = null, big = false, frame = null } = {}) {
    const g = state.gx, size = g.size, frozen = result ? [] : gxFrozen(), freezing = gxNeeds() && !frame;
    const live = gxMine() && !result && !frame;
    const chosen = live && !gxNeeds() && gxOpen().length > 1 ? gxDraft.brush : null; // the district you're painting is outlined
    const label = {}; // each district's number goes in its first circle
    map.forEach((d, i) => { if (d !== GX_OUT) label[d] ??= i; });
    const cells = (frame?.cells ?? g.cells).map((c, i) => {
      const d = map[i], fresh = frame?.fresh?.i === i ? frame.fresh.color : null;
      const cls = `gx-cell${freezing && g.freezable.includes(d) ? ' pick' : ''}${frame?.hi === i ? ' hit' : ''}`;
      const dot = (color, n) => [...Array(n)].map((_, k) => `<i class="gx-dot ${color}${fresh === color && k === n - 1 ? ' new' : ''}"></i>`).join('');
      return `<div class="${cls}" data-cell="${i}">${label[d] === i ? `<b class="gx-num">${d + 1}</b>` : ''}${Object.keys(c).map((color) => dot(color, c[color])).join('')}</div>`;
    }).join('');
    return `<div class="gx-wrap ${big ? 'big' : ''}" style="--gx-n:${size}"><div class="gx-cols" aria-hidden="true">${[...'abcdef'].map((x) => `<span>${x}</span>`).join('')}</div>
      <div class="gx-rows" aria-hidden="true">${[...Array(size)].map((_, k) => `<span>${k + 1}</span>`).join('')}</div>
      <div class="gx-board ${big ? 'big' : ''} ${live ? 'live' : ''}" role="img" aria-label="The map">${gxShapes(map, { fill: (d) => (result ? GX_WON[result[d].winner] : gxFill(d)), chosen, frozen })}${cells}</div></div>`;
  }

  // The census, played back from the server's dice rolls: the dice tumble, land, light up a square, and a voter
  // moves in. Each screen plays each census once (a reload plays it again); Skip jumps to the end.
  const gxSquare = (i) => `${'abcdef'[i % state.gx.size]}${Math.floor(i / state.gx.size) + 1}`;
  let gxPlay = null; // { key, frames, k, timer }
  const gxPlayed = new Set();
  function gxFrames(g) {
    const ev = g.census.events, S = g.size, cells = g.cells.map((c) => ({ ...c })), frames = [];
    for (const e of ev) cells[e.i][e.color]--;
    const snap = () => cells.map((c) => ({ ...c })), die = () => 1 + Math.floor(Math.random() * 6);
    ev.forEach((e, n) => {
      const title = `${g.census.step === 0 ? 'The first voters' : g.counting ? 'The last census' : 'Census'}: ${n + 1} of ${ev.length}`;
      e.rolls.forEach(([c, r], k) => {
        for (let t = 0; t < 4; t++) frames.push({ ms: 75, title, dice: [die(), die()], rolling: true, cells: snap() });
        const i = (r - 1) * S + (c - 1), last = k === e.rolls.length - 1, at = { title, dice: [c, r], labels: [`column ${gxSquare(i)[0]}`, `row ${r}`], hi: i };
        if (last) cells[i][e.color]++;
        frames.push(last ? { ms: 850, ...at, cells: snap(), fresh: { i, color: e.color }, note: `A <b class="gx-${e.color}">${e.color}</b> voter moves in at <b>${gxSquare(i)}</b>.` }
          : { ms: 1100, ...at, cells: snap(), note: `<b>${gxSquare(i)}</b> is full. Roll again.` });
      });
    });
    return frames;
  }
  /** The census frame to show now, or null. */
  function gxFrame() {
    const g = state.gx, c = g?.census;
    if (state.phase !== 'gx-turn' || !c || c.step !== g.step) return null;
    const key = `${g.id}:${c.step}`;
    if (gxPlay?.key !== key) {
      if (gxPlayed.has(key)) return null;
      gxPlayed.add(key);
      clearTimeout(gxPlay?.timer);
      gxPlay = { key, frames: gxFrames(g), k: 0 };
      gxTick(gxPlay);
    }
    return gxPlay.frames[gxPlay.k] ?? null;
  }
  function gxTick(p) {
    p.timer = setTimeout(() => { if (gxPlay !== p) return; p.k++; render(); if (p.k < p.frames.length) gxTick(p); else gxSeen(); }, p.frames[p.k].ms);
  }
  function gxSkip() { if (!gxPlay) return; clearTimeout(gxPlay.timer); gxPlay.k = gxPlay.frames.length; render(); gxSeen(); }
  const gxSeen = () => { if (state?.gx && state.me) socket.emit('gx-seen', { step: state.gx.step }); }; // a bot waits for the dice
  document.addEventListener('click', (e) => { if (e.target.closest?.('#gx-skip')) gxSkip(); });
  function gxDice(f, big) {
    return `<div class="gx-dice ${big ? 'big' : ''}"><p class="gx-dice-title">${f.title}</p>
      <div class="gx-dice-row">${f.dice.map((x, k) => `<div class="gx-die-wrap"><svg class="gx-die ${f.rolling ? 'rolling' : ''} ${k ? 'dark' : ''}" viewBox="0 0 64 58" aria-label="${x}"><rect x="8" y="5" width="48" height="48" rx="9"/><text x="32" y="38">${x}</text></svg><small>${f.rolling ? '&nbsp;' : f.labels?.[k] ?? ''}</small></div>`).join('')}</div>
      <p class="gx-dice-note">${f.rolling ? '&nbsp;' : f.note || '&nbsp;'}</p>${big ? '' : '<button type="button" class="link" id="gx-skip">Skip</button>'}</div>`;
  }
  /** What the last census did, in words. */
  function gxCensusNote() {
    const g = state.gx, c = g.census;
    if (!c || c.step !== g.step || g.counting) return '';
    if (c.step === 0) return `<p class="gx-census">The dice placed the first ${c.events.length} voters. Districts need <b>${gxNeed()}</b>.</p>`;
    const added = c.events.map((e) => `<b class="gx-${e.color}">${gxSquare(e.i)}</b>`);
    const list = (ds) => gxAnd(ds.map((d) => d + 1));
    return `<p class="gx-census">Census: new voters at ${gxAnd(added)}. Districts now need <b>${gxNeed()}</b>.
      ${c.unfrozen.length ? `<br><b>District${c.unfrozen.length > 1 ? 's' : ''} ${list(c.unfrozen)} fell out of bounds and unfroze.</b>` : ''}
      ${c.stuck.length ? `<br><b>District${c.stuck.length > 1 ? 's' : ''} ${list(c.stuck)} unfroze so a legal map is still possible.</b>` : ''}</p>`;
  }
  /** Your paintbox: one swatch per district you can redraw. */
  function gxPalette() {
    const t = gxDistricts(gxDraft.map);
    return `<div class="gx-palette">${gxOpen().map((d) => {
      const x = t[d];
      return `<button type="button" class="gx-swatch ${gxDraft.brush === d ? 'on' : ''}" data-brush="${d}" style="--sw:${gxFill(d)}" aria-pressed="${gxDraft.brush === d}">
        <span class="gx-chip"></span><b>${d + 1}</b><small>${x.n}</small>${x.problem ? I.cross : `<i class="gx-dot ${x.winner}"></i>`}</button>`;
    }).join('')}</div>`;
  }
  function gxLast() {
    const l = state.gx.last, passed = state.gx.passed;
    if (!l) return '';
    return `${gxDid(l)}${passed.length ? ` Every district was frozen, so ${gxAnd(passed.map((n) => (gxYou(n) === 'You' ? 'you' : esc(n))))} passed.` : ''}`;
  }
  function gxDid(l) {
    return l.freeze != null ? `${gxYou(l.by)} froze district ${l.freeze + 1} and redrew the rest.` : state.gx.step === 1 ? `${gxYou(l.by)} drew the first map.` : `${gxYou(l.by)} redrew the map.`;
  }

  function gxBotButtons(count) {
    const bots = state.players.filter((p) => p.bot).length;
    const add = count < 3 && bots < 2 ? `<button type="button" class="secondary" data-bot="add">${bots ? 'Add another bot' : count < 2 ? 'Play against a bot' : 'Add a bot'}</button>` : '';
    const remove = bots ? `<button type="button" class="secondary" data-bot="remove">Remove ${bots > 1 ? 'a' : 'the'} bot</button>` : '';
    return add || remove ? `<div class="bot-row">${add}${remove}</div>` : '';
  }
  function gxLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    return `<div class="card"><label>${I.gerry} gerryxander</label>
        <p class="sub" style="text-align:left">Split a map into voting districts so that your color carries the most of them.
        Someone picked at random draws the first map. Then you take turns: <b>freeze</b> one district, and <b>redraw</b> the rest.
        Every district has to be in one piece, with about the same number of voters. Circles can join side to side or corner to corner.
        The map starts with only 6 voters. After every round comes a <b>census</b>: two dice bring in 3 more of each color,
        and a frozen district that's now too big or too small unfreezes.
        After 4 rounds and a last census, the votes are counted. A district goes to the color with the most voters in it.
        Pack your ${count > 2 ? 'opponents\'' : 'opponent\'s'} voters into a few districts, and spread yours thin.</p></div>
      ${gxBotButtons(count)}
      <button id="start" ${count < 2 || count > 3 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player. No one else here? Play against a bot.' : count > 3 ? 'gerryxander is for 2 or 3 players.' : count === 2 ? 'Ready when you are. A third player can join too.' : 'Ready when you are.'}</p>`;
  }

  function gxStage() {
    const g = state.gx, mine = gxMine(), frame = gxFrame();
    const color = g.myColor ? `<span class="gx-badge ${g.myColor}">You're ${g.myColor}</span>` : '';
    if (frame) return `<p class="sub">${color} ${gxLast()}</p>${gxDice(frame)}${gxBoard(g.map, { frame })}`;
    if (g.counting) return `<p class="sub">${color} ${gxLast()}</p><p class="big">Counting the votes…</p>${gxBoard(g.map)}`;
    if (!mine) {
      const theirs = g.step === 0 ? 'draw the first map' : 'freeze a district and redraw the rest';
      return `<p class="sub">${color} ${gxLast()}</p>${gxCensusNote()}${gxBoard(g.map)}${gxProjection(g.map)}
        <p class="sub">Waiting for ${esc(g.turn)} to ${theirs}…</p>`;
    }
    const open = gxOpen(), errors = gxErrors(gxDraft.map);
    if (gxNeeds()) {
      const some = g.freezable.length < gxOpen().length;
      return `<p class="sub">${color} ${gxLast()}</p>${gxCensusNote()}<p class="big">Your turn: freeze a district</p>
        <p class="sub">Tap a district to freeze it. Then you'll redraw the rest.${some ? ' Only the districts that are within bounds, and leave a legal map possible, can be frozen.' : ''}</p>
        ${gxBoard(gxDraft.map)}${gxProjection(gxDraft.map)}`;
    }
    const last = open.length === 1, final = g.step + 1 >= g.maxMoves, none = g.step > 0 && gxDraft.freeze == null;
    const how = 'tap a district to select it, then drag from it to add circles.', end = final ? ' <b>This is the last move: then comes the last census, and the vote.</b>' : '';
    const say = g.step === 0 ? `You draw the first map: ${how} Each district needs ${gxNeed()}, in one piece.`
      : last ? `Freezing district ${gxDraft.freeze + 1} freezes the last one too.${end || ' Turns are passed until a census unfreezes something.'}`
      : `${none ? 'No district can be frozen this turn, so just redraw' : `District ${gxDraft.freeze + 1} is frozen. Now redraw`} the other ${open.length}: ${how} Each needs ${gxNeed()}.${end}`;
    return `<p class="sub">${color} ${g.step ? gxLast() : 'You\'re the cutter.'}</p>${gxCensusNote()}<p class="big">${g.step === 0 ? 'Draw the map' : last ? 'The last freeze' : none ? 'Redraw the map' : 'Redraw the rest'}</p>
      <p class="sub">${say}</p>
      ${gxBoard(gxDraft.map)}${last ? '' : gxPalette()}${gxProjection(gxDraft.map)}
      ${errors.length ? `<ul class="gx-errors">${errors.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
      <div class="row"><button type="button" id="gx-done" ${errors.length ? 'disabled' : ''}>${g.step === 0 ? 'Done' : last ? 'Freeze' : none ? 'Redraw' : 'Freeze and redraw'}</button>
      ${errors.length ? '<button type="button" class="secondary" id="gx-fix">Make it legal</button>' : ''}
      ${last ? '' : '<button type="button" class="secondary" id="gx-clear">Clear the lines</button>'}
      <button type="button" class="secondary" id="gx-reset">Start over</button></div>`;
  }

  function gxHow() {
    const g = state.gx;
    return `Each dot is a voter. A district must be in one piece: its circles join side to side or corner to corner, but two districts can't cross at the same corner. It must be within 1 voter of the average (rounded): ${gxNeed()} now.
        Freeze a district and redraw the rest, taking turns. After every ${g.censusEvery} turns, a census: two dice (column a–f, row 1–6) place 3 new voters of each color. A frozen district that's now too big or too small unfreezes. While every district is frozen, turns are passed.
        After ${g.maxMoves} turns and a last census, the votes are counted. Each district goes to the color with the most voters in it; a tie goes to nobody. Carry the most districts to win. If that's a tie, it goes to whoever has more of their own voters in the districts they carried.`;
  }

  function renderGerry() {
    gxSync();
    const g = state.gx;
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.gerry} ${g.counting ? 'The vote' : `Move ${g.step + 1} of ${g.maxMoves}`}</span></span><span>Frozen: ${Object.keys(g.frozen).length} of ${g.seats}</span></div>
      <section class="stage gx-stage">${gxStage()}</section>
      ${playerList()}
      <div class="card gx-rules"><label>How it works</label><p class="sub">${gxHow()}</p></div>
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    document.getElementById('gx-done')?.addEventListener('click', () => {
      socket.emit('gx-move', { freeze: gxDraft.freeze, map: gxDraft.map }, (r) => { if (!r?.ok) toast(r?.error ?? 'That map isn’t allowed.'); });
    });
    document.getElementById('gx-fix')?.addEventListener('click', () => {
      const draft = gxDraft;
      socket.emit('gx-fix', { freeze: draft.freeze, map: draft.map }, (r) => {
        if (!r?.ok) return toast(r?.error ?? 'That didn’t work.');
        if (gxDraft === draft) { draft.map = r.map; renderGerry(); }
      });
    });
    document.getElementById('gx-reset')?.addEventListener('click', () => { gxDraft = null; renderGerry(); });
    document.getElementById('gx-clear')?.addEventListener('click', () => { // every line that isn't frozen; the voters stay where they are
      const frozen = gxFrozen();
      gxDraft.map = gxDraft.map.map((d) => (frozen.includes(d) ? d : GX_OUT));
      gxDraft.brush = gxOpen()[0];
      renderGerry();
    });
    app.querySelectorAll('[data-brush]').forEach((b) => (b.onclick = () => { gxDraft.brush = Number(b.dataset.brush); renderGerry(); }));
  }
  /** Select a district and paint with it (or choose one to freeze) by tapping or dragging across the map. */
  function gxTouch(i, pressed) {
    if (i == null || !gxDraft) return;
    const d = gxDraft.map[i];
    if (gxNeeds()) {
      if (!pressed || !state.gx.freezable.includes(d)) return;
      gxDraft.freeze = d;
      if (gxFrozen().includes(gxDraft.brush)) gxDraft.brush = gxOpen()[0] ?? null;
      gxPainting = null; // that tap froze it; the next one draws
      return renderGerry();
    }
    if (gxFrozen().includes(d) || gxDraft.brush == null || d === gxDraft.brush || gxOpen().length < 2) return;
    // Pressing a district selects it, and dragging on from there adds circles to it. A blank circle is filled in.
    if (pressed && d !== GX_OUT) gxDraft.brush = d;
    else gxDraft.map[i] = gxDraft.brush;
    renderGerry();
  }
  /** The square at a point of the screen. While dragging, only its circle counts, so you can slip between two corner to corner. */
  function gxAt(x, y, circle) {
    const b = document.querySelector('.gx-board.live')?.getBoundingClientRect();
    if (!b) return null;
    const S = state.gx.size, c = ((x - b.left) / b.width) * S, r = ((y - b.top) / b.height) * S;
    if (c < 0 || r < 0 || c >= S || r >= S || (circle && Math.hypot((c % 1) - 0.5, (r % 1) - 0.5) > 0.42)) return null;
    return Math.floor(r) * S + Math.floor(c);
  }
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.gx-board.live')) return; e.preventDefault(); gxPainting = [e.clientX, e.clientY]; gxTouch(gxAt(e.clientX, e.clientY), true); });
  document.addEventListener('pointermove', (e) => { // every circle on the way from the last point to this one
    if (!gxPainting) return;
    const [x, y] = gxPainting, dx = e.clientX - x, dy = e.clientY - y, n = Math.ceil(Math.hypot(dx, dy) / 12) || 1;
    gxPainting = [e.clientX, e.clientY];
    for (let k = 1; k <= n; k++) gxTouch(gxAt(x + (dx * k) / n, y + (dy * k) / n, true), false);
  });
  document.addEventListener('pointerup', () => { gxPainting = null; });
  document.addEventListener('pointercancel', () => { gxPainting = null; });

  function screenGerry() {
    const g = state.gx, frozen = Object.keys(g.frozen).length, frame = gxFrame();
    if (frame) return `<div class="gx-screen">${gxBoard(g.map, { big: true, frame })}<div class="gx-side">${gxDice(frame, true)}</div></div>`;
    if (g.counting) return `<div class="gx-screen">${gxBoard(g.map, { big: true })}<div class="gx-side"><p class="screen-big gx-title">Counting the votes…</p></div></div>`;
    return `<div class="gx-screen">${gxBoard(g.map, { big: true })}
      <div class="gx-side"><p class="screen-big gx-title">Move ${g.step + 1}</p>
        <p class="screen-say">${g.step === 0 ? `${esc(g.turn)} is drawing the first map.` : `${esc(g.turn)} is freezing a district and redrawing the rest.`}</p>
        <p class="screen-say">${gxLast()}</p>
        <p class="screen-say">Frozen: <b>${frozen} of ${g.seats}</b> · districts of <b>${gxNeed()}</b></p>
        <p class="screen-say">Census in ${g.censusEvery - (g.step % g.censusEvery)} move${g.censusEvery - (g.step % g.censusEvery) > 1 ? 's' : ''}</p>
        ${gxProjection(g.map)}
        <p class="gx-legend">${gxColors().map((c) => `<span class="gx-badge ${c}">${esc(gxWho(c))}: ${c}</span>`).join(' ')}</p></div></div>`;
  }

  /** A player's own voters in the districts they carried: the tiebreaker. */
  const gxOwn = (p) => (state.game === 'gerry' ? state.gx?.result?.own?.[state.gx.colors[p.name]] ?? 0 : 0);
  /** The vote: every district tinted by who carried it. */
  function gxOverHtml(big) {
    const g = state.gx, res = g.result, colors = gxColors(), n = colors.length, seats = colors.map((c) => res.seats[c]).sort((a, b) => b - a);
    const first = colors.filter((c) => res.seats[c] === seats[0]), names = (list) => gxAnd(list.map((c) => esc(gxWho(c))));
    const winner = res.winner ?? (first.length === 1 ? first[0] : null); // (a game finished before there was a third color has no winner noted)
    const head = res.tiebreak ? `${esc(gxWho(winner))} wins the tiebreaker!` : winner ? `${esc(gxWho(winner))} wins ${seats.join('–')}!` : n > 2 && first.length < 3 ? `${names(first)} tie, ${seats.join('–')}!` : `It's a${n > 2 ? ' three-way' : ''} tie, ${seats.join('–')}!`;
    const broke = res.tiebreak ? `${names(first)} carried ${seats[0]} districts each. Their own voters in those districts: ${gxAnd(first.sort((a, b) => res.own[b] - res.own[a]).map((c) => `<b class="gx-${c}">${res.own[c]} ${c}</b>`))}.` : '';
    const lead = (x) => { const v = colors.map((c) => x[c]).sort((a, b) => b - a); return v[0] - v[1]; };
    const rows = [...res.districts].sort((a, b) => a.d - b.d).map((x) => `<tr><td><span class="gx-chip" style="--sw:${GX_WON[x.winner]}"></span> ${x.d + 1}</td>${colors.map((c) => `<td class="gx-${c}">${x[c]}</td>`).join('')}
      <td>${x.winner === 'tie' ? 'tied' : `<b class="gx-${x.winner}">${esc(gxWho(x.winner))}</b> by ${lead(x)}`}${g.frozen[x.d] ? `<br><small>frozen by ${esc(g.frozen[x.d])}</small>` : ''}</td></tr>`).join('');
    const each = g.cells.reduce((t, c) => t + c.red, 0); // the dice bring in the same number of each
    const board = `<div class="card"><label>Districts</label><table class="dil-history gx-results"><tr><th>District</th>${colors.map((c) => `<th>${c[0].toUpperCase()}${c.slice(1)}</th>`).join('')}<th>Carried</th></tr>${rows}</table></div>`;
    return `${winner ? stConfetti() : ''}<p class="${big ? 'screen-big' : 'big'} sim-flip" ${stWinner()}>${head}</p>
      <p class="${big ? 'screen-say' : 'sub'}">${broke || `${n > 2 ? 'Each color' : 'Both colors'} had exactly ${each} voters. The districts decided it.`}</p>
      ${big ? `<div class="gx-screen done">${gxBoard(g.map, { result: res.districts, big: true })}<div class="gx-side"><div class="final-board card"><label>Districts carried</label>${playerList()}</div></div></div>` : `${gxBoard(g.map, { result: res.districts })}<div class="card"><label>Districts carried</label>${playerList()}</div>${board}`}`;
  }
  function renderGxOver() {
    app.innerHTML = `${gxOverHtml(false)}${againControls()}<button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // ---------- diner's dilemma ----------
  const DIN = { cheap: { name: 'Cheap', icon: I.bowl, did: 'ordered cheap' }, dear: { name: 'Expensive', icon: I.lobster, did: 'splurged' } };
  const money = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
  const worth = (w) => (w ?? 0).toFixed(2);
  const dinNames = () => {
    const all = state.players.filter((p) => !p.booted && p.name in state.din.totals).map((p) => p.name);
    return state.me ? [state.me.name, ...all.filter((n) => n !== state.me.name)].filter((n) => all.includes(n)) : all;
  };
  /** "Everyone ordered cheap.", "3 splurged, 1 ordered cheap." */
  function dinOutcome(r) {
    const v = Object.values(r.orders), d = v.filter((x) => x === 'dear').length;
    if (!d) return 'Everyone ordered cheap.';
    if (d === v.length) return 'Everyone splurged!';
    return `${d} splurged, ${v.length - d} ordered cheap.`;
  }
  /** A player's order tonight: face down (drumming) until it's turned over. */
  function dinCard(r, n, shown, label) {
    if (!shown) return `<div class="card dil-card din-card"><label>${label}</label><span class="dil-icon">${stHidden('orders')}</span></div>`;
    const k = r.orders[n], m = state.din.menu[k];
    return `<div class="card dil-card din-card ${k} st-in" ${stAt('orders')}><label>${label}</label><span class="dil-icon">${DIN[k].icon}</span><b>${esc(r.dishes[k === 'dear' ? 1 : 0])}</b><span class="din-hedons">${m.hedons} hedons</span></div>`;
  }
  /** Last night's dinner: everyone's order turned over at once, then the bill. */
  function dinNightHtml(big) {
    const d = state.din, r = d.history.at(-1), shown = stShown('orders'), billed = stShown('bill');
    const names = dinNames().filter((n) => n in r.orders), you = (n) => (state.me && n === state.me.name ? 'You' : esc(n));
    const me = state.me && r.orders[state.me.name];
    return `${big ? '' : `<p class="sub">Night ${r.night}</p>`}
      <p class="${big ? 'screen-big' : 'big'} com-outcome">${shown ? `<span class="sim-flip" ${stAt('orders')}>${dinOutcome(r)}</span>` : 'And they ordered…'}</p>
      <div class="row dil-reveal ${names.length > 2 ? 'many' : ''}">${names.map((n) => dinCard(r, n, shown, you(n))).join('')}</div>
      ${billed ? `<div class="card din-bill st-in" ${stAt('bill')}><label>The bill</label><p class="din-total">${money(r.bill)} ÷ ${names.length} = <b>${money(r.share)} each</b></p>
        ${me ? `<p class="sub">You got ${d.menu[me].hedons} hedons for ${money(r.share)}. So far: ${dinTally(state.me.name)}</p>` : ''}</div>
        <p class="${big ? 'screen-say' : 'sub'}">${d.lastNight ? '<b>That was the last night of the cruise!</b>' : 'Next night coming up…'}</p>` : stSkip()}`;
  }
  /** "52 hedons for $46.67: 1.11 a dollar" */
  const dinTally = (n) => { const t = state.din.totals[n]; return t ? `${t.eaten} hedons for ${money(t.paid)}: <b>${worth(t.worth)}</b> a dollar${t.paid ? (t.worth >= 1 - 1e-9 ? ` ${I.check}` : ` ${I.cross}`) : ''}` : ''; };
  const dinPlan = () => stagePlan([{ id: 'orders', drum: 1300 }, { id: 'bill', gap: 1000, sound: 'tick' }]);

  function dinHistory() {
    const h = state.din.history.slice(0, state.phase === 'din-bill' && !stShown('bill') ? -1 : undefined);
    if (!h.length) return '';
    return `<div class="card"><label>${state.phase === 'over' ? 'Every night' : 'Nights so far'}</label><table class="dil-history">
      <tr><th>Night</th><th>${I.lobster} splurged</th><th>Bill</th><th>Each paid</th></tr>
      ${h.map((r) => `<tr><td>${r.night}</td><td>${Object.values(r.orders).filter((x) => x === 'dear').length} of ${Object.keys(r.orders).length}</td><td>${money(r.bill)}</td><td>${money(r.share)}</td></tr>`).join('')}
    </table></div>`;
  }
  const dinRules = () => { const m = state.din?.menu ?? { cheap: { price: 20, hedons: 20 }, dear: { price: 40, hedons: 32 } };
    return `<div class="card com-rules"><label>How it works</label><p class="sub">Every night: a cheap dish (${money(m.cheap.price)}, ${m.cheap.hedons} hedons of enjoyment) or an expensive one (${money(m.dear.price)}, ${m.dear.hedons} hedons).
    The bill is split evenly. Everyone who ends the cruise with at least 1 hedon per dollar gets their money's worth and wins.</p></div>`; };
  /** A dish on tonight's menu. */
  const dinDish = (k, d, big = false) => `${DIN[k].icon}<b>${esc(d.dishes[k === 'dear' ? 1 : 0])}</b><small>${money(d.menu[k].price)} · ${d.menu[k].hedons} hedons</small>`;

  function dinLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    return `<div class="card"><label>${I.cloche} diner's dilemma</label>
        <p class="sub" style="text-align:left">You're on a cruise, and every night you all eat together and split the bill evenly.
        Each night, everyone secretly orders a <b>cheap</b> dish ($20, 20 hedons of enjoyment) or an <b>expensive</b> one ($40, 32 hedons).
        The cruise lasts somewhere between 5 and 9 nights, and nobody knows how many.
        Everyone who ends it with at least 1 hedon per dollar gets their money's worth and wins.</p></div>
      ${botControls()}<button id="start" ${count < 2 || count > 8 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player.' : count > 8 ? "diner's dilemma is for up to 8 players." : 'Ready when you are. Two to eight can play.'}</p>`;
  }

  function renderDiner() {
    const d = state.din, me = state.me.name;
    let stage;
    if (state.phase === 'din-order') {
      const waiting = dinNames().filter((n) => n !== me && !d.picked[n]);
      stage = `<p class="big">Night ${d.night}</p><p class="sub">Tonight's menu. The bill is split evenly.</p>
        <div class="com-choices din-choices">${['cheap', 'dear'].map((k) => `<button type="button" class="${d.myPick === k ? '' : 'secondary'}" data-din="${k}" aria-pressed="${d.myPick === k}">${dinDish(k, d)}</button>`).join('')}</div>
        <p class="sub">${d.myPick ? `You ordered ${DIN[d.myPick].icon} <b>${esc(d.dishes[d.myPick === 'dear' ? 1 : 0])}</b>. ${waiting.length ? `Waiting for ${waiting.map(esc).join(', ')}… You can still change your order.` : 'Serving…'}`
          : 'What will you have? Everyone is ordering at once.'}</p>
        ${d.totals[me]?.paid ? `<p class="com-mine">So far: ${dinTally(me)}</p>` : ''}`;
    } else {
      stage = dinNightHtml(false);
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.cloche} Night ${d.night}</span></span><span>Nights: ?</span></div>
      <section class="stage dil-stage com-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      ${dinHistory()}${dinRules()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-din]').forEach((b) => (b.onclick = () => socket.emit('din-order', { choice: b.dataset.din })));
  }

  function screenDiner() {
    const d = state.din;
    if (state.phase === 'din-order') {
      const names = dinNames();
      return `<p class="screen-big">Night ${d.night}</p>
        <div class="row din-menu">${['cheap', 'dear'].map((k) => `<div class="card din-dish ${k}">${dinDish(k, d, true)}</div>`).join('')}</div>
        <div class="row dil-reveal ${names.length > 2 ? 'many' : ''}">${names.map((n) => `<div class="card dil-card com-card"><label>${esc(n)}</label>${avatar(n, true)}
          <b>${d.picked[n] ? 'Ordered' : 'Reading the menu…'}</b></div>`).join('')}</div>
        <p class="screen-say">The bill is split evenly. Nobody knows how many nights are left.</p>`;
    }
    return dinNightHtml(true);
  }

  /** "Sally and Cy win!", "Everyone wins!", "Nobody wins." */
  function barHeadline(winners, everyone) {
    if (!winners.length) return `${I.heartbreak} Nobody wins`;
    if (winners.length === everyone.length && everyone.length > 1) return 'Everyone wins!';
    return `${winners.map(esc).join(' and ')} win${winners.length > 1 ? '' : 's'}!`;
  }
  function dinOverHtml(big) {
    const d = state.din, everyone = dinNames();
    return `${d.winners.length ? stConfetti() : ''}<p class="${big ? 'screen-big' : 'big'} sim-flip" ${stWinner()}>${barHeadline(d.winners, everyone)}</p>
      <p class="${big ? 'screen-say' : 'sub'}">The cruise lasted <b>${d.nights} nights</b>. ${d.winners.length ? 'Winners got their money’s worth: at least 1 hedon per dollar.' : 'Nobody got their money’s worth (1 hedon per dollar).'}</p>
      <div class="${big ? 'final-board ' : ''}card"><label>Hedons per dollar</label>${playerList()}</div>${botsSaid(d.bots, big)}
      ${big ? '' : `<div class="card"><label>Who ate what</label><table class="dil-history">${everyone.map((n) => { const t = d.totals[n]; return `<tr><td>${esc(n)}</td><td>${t.eaten} hedons</td><td>${money(t.paid)}</td><td><b>${worth(t.worth)}</b> ${d.winners.includes(n) ? I.check : I.cross}</td></tr>`; }).join('')}</table></div>
      ${dinHistory()}`}`;
  }
  function renderDinOver() {
    app.innerHTML = `${dinOverHtml(false)}${againControls()}<button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // ---------- strategy of the commons ----------
  const COM = {
    add: { name: 'Buy a cow', did: 'bought a cow', what: 'A new 1,000 lb cow', icon: I.cow },
    wait: { name: 'Wait', did: 'waited', what: 'Leave things as they are', icon: I.moon },
    butcher: { name: 'Butcher', did: 'butchered', what: 'Your thinnest cow: half its weight goes in your larder', icon: I.cleaver },
    sow: { name: 'Sow', did: 'sowed', what: 'The pasture feeds 1 cow fewer this year, then 2 more for good', icon: I.sprout },
  };
  const COM_ORDER = ['add', 'wait', 'butcher', 'sow'];
  const lb = (n) => `${Math.round(Number(n)).toLocaleString('en-US')}\u00a0lb`;
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  /** Everyone with a herd: on a phone, you first; on the big screen, join order. */
  const comNames = () => {
    const all = state.players.filter((p) => !p.booted && p.name in state.com.herds).map((p) => p.name);
    return state.me ? [state.me.name, ...all.filter((n) => n !== state.me.name)].filter((n) => all.includes(n)) : all;
  };
  /** While a year is being turned over, everyone's herd stays as it was. */
  const comRevealing = () => state.phase === 'com-year' && !stShown('pasture');
  const comHerd = (n) => {
    const c = state.com;
    if (!comRevealing()) return { cows: c.herds[n] ?? [], larder: c.larders[n] ?? 0 };
    const r = c.history.at(-2);
    return { cows: r ? r.herds[n] ?? [] : [c.cowLb], larder: r ? r.larders[n] ?? 0 : 0 };
  };
  /** "2 cows (1,800 lb) + 500 lb in the larder = 2,300 lb" */
  function comHerdText(n, short = false) {
    const { cows, larder } = comHerd(n), total = sum(cows) + larder;
    if (short) return `${plural(cows.length, 'cow')}${larder ? ` + larder` : ''} · ${lb(total)}`;
    return `${plural(cows.length, 'cow')} (${lb(sum(cows))})${larder ? ` + ${lb(larder)} in the larder` : ''} = <b>${lb(total)}</b>`;
  }

  /** The pasture: a spot of grass for each cow it feeds, and every cow on it (the ones over are on bare ground). */
  function comPasture({ feeds, cows }, big = false, note = '') {
    const over = Math.max(0, cows - feeds);
    const spots = Array.from({ length: Math.max(feeds, cows) }, (_, i) => `<span class="com-spot ${i < feeds ? 'grass' : 'bare'}">${i < cows ? I.cow : ''}</span>`).join('');
    return `<div class="card com-pasture ${big ? 'wide' : ''}"><label>The pasture</label>
      <div class="com-field" role="img" aria-label="${cows} cows on a pasture that feeds ${feeds}">${spots}</div>
      <p class="com-facts">Feeds <b>${feeds}</b> · <b>${cows}</b> cows${over ? ` · <span class="com-over">${over} too many</span>` : ''}${note}</p></div>`;
  }

  /** "Everyone bought a cow!", "2 bought a cow, 1 sowed." */
  function comOutcome(r) {
    const v = Object.values(r.picks);
    for (const k of COM_ORDER) if (v.length > 1 && v.every((x) => x === k)) return `Everyone ${COM[k].did}!`;
    return `${COM_ORDER.filter((k) => v.includes(k)).map((k) => `${v.filter((x) => x === k).length} ${COM[k].did}`).join(', ')}.`;
  }
  /** What happened to the cows. */
  function comNews(r) {
    const c = state.com, a = r.after, dead = sum(Object.values(r.died));
    const grazing = a.over ? `${plural(a.over, 'cow')} too many: every cow lost <b>${lb(c.loss * a.over)}</b>.`
      : a.cows ? `Grass to spare: every cow gained up to ${lb(c.gain)}.` : '';
    const starved = dead ? ` <b>${dead === a.cows ? 'Every cow' : plural(dead, 'cow')} starved.</b>` : '';
    const sown = a.sowing ? ` From next year the pasture feeds <b>${a.next}</b>.` : '';
    const end = c.ruined && r === c.history.at(-1) ? ' <b>The pasture is ruined.</b>' : c.lastYear ? ' <b>That was the last year!</b>' : ' Next year coming up…';
    return `${grazing}${starved}${sown}${end}`;
  }

  /** A player's choice this year: face down (drumming) until it's turned over. */
  function comCard(r, n, shown, label) {
    if (!shown) return `<div class="card dil-card com-card"><label>${label}</label><span class="dil-icon">${stHidden('picks')}</span></div>`;
    const k = r.picks[n];
    return `<div class="card dil-card com-card ${k} st-in" ${stAt('picks')}><label>${label}</label><span class="dil-icon">${COM[k].icon}</span><b>${COM[k].name}</b>
      <span class="com-herd">${comHerdText(n, true)}</span></div>`;
  }
  /** The year just played: everyone's choice turned over at once, then the grazing. */
  function comYearHtml(big) {
    const c = state.com, r = c.history.at(-1), shown = stShown('picks'), done = stShown('pasture');
    const names = comNames().filter((n) => n in r.picks);
    const you = (n) => (state.me && n === state.me.name ? 'You' : esc(n));
    const mine = state.me && !big && done && state.me.name in r.picks ? `<p class="com-mine">Your herd: ${comHerdText(state.me.name)}</p>` : '';
    return `${big ? '' : `<p class="sub">Year ${r.year}</p>`}
      <p class="${big ? 'screen-big' : 'big'} com-outcome">${shown ? `<span class="sim-flip" ${stAt('picks')}>${comOutcome(r)}</span>` : 'And they chose…'}</p>
      <div class="row dil-reveal ${names.length > 2 ? 'many' : ''}">${names.map((n) => comCard(r, n, shown, you(n))).join('')}</div>
      <div class="${done ? 'st-in' : ''}" ${done ? stAt('pasture') : ''}>${comPasture(done ? { feeds: r.after.feeds, cows: r.after.cows } : r.before, big)}</div>
      ${done ? `<p class="${big ? 'screen-say' : 'sub'} sim-flip" ${stAt('pasture')}>${comNews(r)}</p>${mine}` : stSkip()}`;
  }
  function comPlan(r, ruined) {
    const dead = sum(Object.values(r.died));
    return stagePlan([{ id: 'picks', drum: 1300 }, { id: 'pasture', gap: 900, sound: ruined || dead ? 'aww' : r.after.over ? 'wrong' : 'right' }]);
  }

  /** Every year so far (the one being turned over joins once it has been). */
  function comHistory() {
    const h = state.com.history.slice(0, state.phase === 'com-year' && !stShown('pasture') ? -1 : undefined);
    if (!h.length) return '';
    const n = (r, k) => Object.values(r.picks).filter((x) => x === k).length;
    const change = (r) => (r.after.over ? `−${lb(state.com.loss * r.after.over)}` : r.after.cows ? `+${lb(state.com.gain)}` : '–');
    return `<div class="card"><label>${state.phase === 'over' ? 'Every year' : 'Years so far'}</label><table class="dil-history com-history">
      <tr><th>Year</th><th>${I.cow} bought</th><th>${I.cleaver} butchered</th><th>${I.sprout} sowed</th><th>Cows / feeds</th><th>Each cow</th></tr>
      ${h.map((r) => `<tr><td>${r.year}</td><td>${n(r, 'add')}</td><td>${n(r, 'butcher')}</td><td>${n(r, 'sow')}</td><td>${r.after.cows} / ${r.after.feeds}</td><td>${change(r)}</td></tr>`).join('')}
    </table></div>`;
  }
  const comRules = () => `<div class="card com-rules"><label>How it works</label><p class="sub">Grazing counts heads. With more cows than the pasture feeds, every cow loses ${lb(100)} for each cow over;
    otherwise every cow gains ${lb(100)}, up to ${lb(1000)}. A cow that gets down to 0 starves, and if they all do, the pasture is ruined.
    When the years run out (nobody knows when), everyone with at least <b>${lb(3000)}</b> of cows and larder wins.</p></div>`;

  function comLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    return `<div class="card"><label>${I.cow} strategy of the commons</label>
        <p class="sub" style="text-align:left">You share a pasture that feeds one cow for each of you, and you each start with one ${lb(1000)} cow.
        Each year, everyone secretly chooses: <b>buy a cow</b>, <b>wait</b>, <b>butcher</b> your thinnest cow (half its weight goes in your larder),
        or <b>sow</b> the pasture (it feeds one cow fewer this year, then two more for good).
        Too many cows and they all go thin; a cow that gets down to 0 starves.
        After somewhere between 8 and 13 years (nobody knows how many), everyone with at least ${lb(3000)} of cows and larder wins.</p></div>
      ${botControls()}<button id="start" ${count < 2 || count > 8 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'Waiting for a second player.' : count > 8 ? 'strategy of the commons is for up to 8 players.' : 'Ready when you are. Two to eight can play.'}</p>`;
  }

  function renderCommons() {
    const c = state.com, me = state.me.name;
    let stage;
    if (state.phase === 'com-choose') {
      const waiting = comNames().filter((n) => n !== me && !c.picked[n]), none = !(c.herds[me] ?? []).length;
      stage = `<p class="big">Year ${c.year}</p>
        ${comPasture(c)}
        <p class="com-mine">Your herd: ${comHerdText(me)}${(c.herds[me] ?? []).length > 1 ? `<br><small>${c.herds[me].map(lb).join(' · ')}</small>` : ''}</p>
        <p class="sub">${c.myPick ? `You chose ${COM[c.myPick].icon} <b>${COM[c.myPick].name}</b>. ${waiting.length ? `Waiting for ${waiting.map(esc).join(', ')}… You can still change your mind.` : 'Revealing…'}`
          : `What will you do this year? Everyone is deciding at once. Winning takes ${lb(c.bar)}.`}</p>
        <div class="com-choices">${COM_ORDER.map((k) => `<button type="button" class="${c.myPick === k ? '' : 'secondary'}" data-com="${k}" aria-pressed="${c.myPick === k}" ${k === 'butcher' && none ? 'disabled' : ''}>${COM[k].icon}<b>${COM[k].name}</b><small>${COM[k].what}</small></button>`).join('')}</div>`;
    } else {
      stage = comYearHtml(false);
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.cow} Year ${c.year}</span></span><span>Years: ?</span></div>
      <section class="stage dil-stage com-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      ${comHistory()}${comRules()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-com]').forEach((b) => (b.onclick = () => socket.emit('com-pick', { choice: b.dataset.com })));
  }

  function screenCommons() {
    const c = state.com;
    if (state.phase === 'com-choose') {
      const names = comNames();
      return `<p class="screen-big com-yearno">Year ${c.year}</p>
        ${comPasture(c, true)}
        <div class="row dil-reveal ${names.length > 2 ? 'many' : ''}">${names.map((n) => `<div class="card dil-card com-card"><label>${esc(n)}</label>${avatar(n, true)}
          <b>${c.picked[n] ? 'Decided' : 'Thinking…'}</b><span class="com-herd">${comHerdText(n, true)}</span></div>`).join('')}</div>
        <p class="screen-say">Buy, wait, butcher or sow? Winning takes ${lb(c.bar)}.</p>`;
    }
    return comYearHtml(true);
  }

  /** The end: everyone with 3,000 lb of cows and larder wins. */
  function comOverHtml(big) {
    const c = state.com, everyone = comNames();
    const head = c.ruined ? `${I.heartbreak} The pasture is ruined` : barHeadline(c.winners, everyone);
    const say = c.ruined ? `Every cow starved in year ${c.history.at(-1).year}. ${c.winners.length ? `Only larders were left, and ${c.winners.map(esc).join(' and ')} had enough.` : 'Only larders were left, and nobody had enough.'} The game would have lasted ${c.years} years.`
      : `The game lasted <b>${c.years} years</b>. Winning took ${lb(c.bar)} of cows and larder.`;
    return `${c.winners.length ? stConfetti() : ''}<p class="${big ? 'screen-big' : 'big'} sim-flip" ${stWinner()}>${head}</p>
      <p class="${big ? 'screen-say' : 'sub'}">${say}</p>${big ? '' : comPasture(c)}
      <div class="${big ? 'final-board ' : ''}card"><label>Cow-pounds</label>${playerList()}</div>${botsSaid(c.bots, big)}
      ${big ? '' : `<div class="card"><label>Herds and larders</label><table class="dil-history">${everyone.map((n) => `<tr><td>${esc(n)}</td><td>${plural(c.herds[n].length, 'cow')}</td><td>${lb(c.larders[n])} larder</td><td><b>${lb(sum(c.herds[n]) + c.larders[n])}</b> ${c.winners.includes(n) ? I.check : I.cross}</td></tr>`).join('')}</table></div>${comHistory()}`}`;
  }
  function renderComOver() {
    app.innerHTML = `${comOverHtml(false)}${againControls()}<button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // ---------- Anthill (a building game by Rowan) ----------
  const ANT_COLORS = {
    wood: { name: 'Wood', fill: '#e6c995', points: 1 },
    grey: { name: 'Grey', fill: '#9ea3a8', points: 3 },
    brown: { name: 'Brown', fill: '#8a5530', points: 5 },
    black: { name: 'Black', fill: '#2c2b30', points: 7 },
    green: { name: 'Green', fill: '#2f9b5f', points: null },
  };
  let antSlot = 0; // the block picked from your hand
  // Which way this device looks at the board: 0–3 quarter turns. Each phone (and the big screen)
  // turns its own view; nobody else's changes.
  let antTurns = Number(sessionStorage.getItem('antTurns')) || 0;
  /** Where board square (x, y) appears after turning the view. */
  const antView = (x, y) => [[x, y], [3 - y, x], [3 - x, 3 - y], [y, 3 - x]][antTurns];
  function antRotate(step) {
    antTurns = (antTurns + step + 4) % 4;
    sessionStorage.setItem('antTurns', antTurns);
    render();
  }
  const antRotateButtons = () => `<div class="ant-rotate">
    <button type="button" class="secondary small" data-rotate="-1" aria-label="Turn the board left">↺ Turn</button>
    <span>${['Front', 'Right side', 'Back', 'Left side'][antTurns]} view</span>
    <button type="button" class="secondary small" data-rotate="1" aria-label="Turn the board right">Turn ↻</button></div>`;
  const wireAntRotate = () => app.querySelectorAll('[data-rotate]').forEach((b) => (b.onclick = () => antRotate(Number(b.dataset.rotate))));

  function shade(hex, f) {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(Math.min(255, Math.max(0, f > 1 ? v + (255 - v) * (f - 1) : v * f))));
    return `rgb(${c.join(',')})`;
  }

  /** The board in 3D (isometric). Glowing squares are where a block can go; tap one to place. */
  let antPreview = null; // "x,y" of the square showing a see-through preview (touch: tap again to place)
  let antHover = null; // "x,y" under the mouse, kept across redraws
  // ---------- Anthill scoring animation ----------
  // A scoring group flashes three times. Then a line of ants marches in from the nearest edge of
  // the board, one ant per block; each lifts its block onto its back and carries it off the board.
  // When they're gone, whatever was on top drops into the gap. A chain (blocks dropping into a new
  // group) plays one step after another.
  const ANT_FLASH_MS = 900; // three flashes
  const ANT_STAGGER_MS = 70; // between ants in the line
  const ANT_WALK_MS = 550; // edge of the board to the block
  const ANT_LIFT_MS = 200; // block onto the ant's back
  const ANT_CARRY_MS = 650; // back off the board
  const ANT_FALL_MS = 450;
  const ANT_LOAD = 0.42; // a carried block's size
  let antAnim = { id: 0, start: 0 };
  let antBoardOpts = {}; // the board's last drawing options, for redrawing each animation frame
  const antCarryEnd = (n) => ANT_FLASH_MS + (n - 1) * ANT_STAGGER_MS + ANT_WALK_MS + ANT_LIFT_MS + ANT_CARRY_MS;
  const antStepMs = (step) => antCarryEnd(step.removed.length) + ANT_FALL_MS;
  const lerp = (p, q, k) => p.map((v, i) => v + (q[i] - v) * k);

  /** The ants' way on and off the board: the edge nearest the group, and each ant's spot just past it. */
  function antExit(removed) {
    const cx = removed.reduce((t, c) => t + c[0] + 0.5, 0) / removed.length;
    const cy = removed.reduce((t, c) => t + c[1] + 0.5, 0) / removed.length;
    const side = [['-x', cx], ['+x', 4 - cx], ['-y', cy], ['+y', 4 - cy]].sort((p, q) => p[1] - q[1])[0][0];
    const edge = ([x, y]) => ({ '-x': [-0.8, y + 0.5, 0], '+x': [4.8, y + 0.5, 0], '-y': [x + 0.5, -0.8, 0], '+y': [x + 0.5, 4.8, 0] })[side];
    const dist = ([x, y]) => ({ '-x': x, '+x': 3 - x, '-y': y, '+y': 3 - y })[side];
    return { edge, order: [...removed].sort((p, q) => dist(p) - dist(q) || p[2] - q[2]) };
  }

  /** What to draw at this moment of the animation: { cubes, ants }, or null when it's over.
   *  Cubes are boxes in board space ({ x, y, z } is the low corner, s the size); ants are points. */
  function antFrame(now = performance.now()) {
    const a = state?.ant;
    if (!a || antAnim.id !== a.moveId || !a.steps?.length) return null;
    let t = now - antAnim.start;
    for (const step of a.steps) {
      if (t >= antStepMs(step)) { t -= antStepMs(step); continue; }
      const { edge, order } = antExit(step.removed);
      const which = new Map(order.map((c, i) => [c.join(','), i]));
      const carryEnd = antCarryEnd(order.length);
      const cubes = [], ants = [];
      step.before.forEach((stack, i) => {
        const x = i % 4, y = Math.floor(i / 4);
        let kept = 0;
        stack.forEach((color, z) => {
          const n = which.get(`${x},${y},${z}`);
          if (n === undefined) {
            const to = kept++;
            const u = t < carryEnd ? 0 : Math.min(1, (t - carryEnd) / ANT_FALL_MS);
            cubes.push({ x, y, z: z + (to - z) * u * u, s: 1, color }); // falling speeds up, like gravity
            return;
          }
          if (t < ANT_FLASH_MS) {
            cubes.push({ x, y, z, s: 1, color, flash: Math.floor(t / (ANT_FLASH_MS / 6)) % 2 === 0 });
            return;
          }
          const me = t - ANT_FLASH_MS - n * ANT_STAGGER_MS; // this ant's own clock
          const block = [x + 0.5, y + 0.5, z + 0.5], out = edge([x, y]);
          const back = (p) => [p[0], p[1], p[2] + 0.55 + ANT_LOAD / 2]; // where a load rides on an ant at p
          const load = (c, size) => cubes.push({ x: c[0] - size / 2, y: c[1] - size / 2, z: c[2] - size / 2, s: size, color, picked: true, top: true });
          if (me < ANT_WALK_MS) {
            cubes.push({ x, y, z, s: 1, color, picked: true });
            if (me >= 0) ants.push({ at: lerp(out, block, me / ANT_WALK_MS), from: out, to: block });
          } else if (me < ANT_WALK_MS + ANT_LIFT_MS) {
            const k = (me - ANT_WALK_MS) / ANT_LIFT_MS;
            ants.push({ at: block, from: block, to: out });
            load(lerp(block, back(block), k), 1 + (ANT_LOAD - 1) * k);
          } else if (me < ANT_WALK_MS + ANT_LIFT_MS + ANT_CARRY_MS) {
            const at = lerp(block, out, (me - ANT_WALK_MS - ANT_LIFT_MS) / ANT_CARRY_MS);
            ants.push({ at, from: block, to: out });
            load(back(at), ANT_LOAD);
          }
        });
      });
      return { cubes, ants };
    }
    return null;
  }

  /** A little ant, drawn facing right around (0, 0), legs scuttling. */
  function antSprite(sx, sy, angle, now) {
    const w = Math.sin(now / 45) * 3;
    const legs = [-4, 0, 4].map((lx, i) => {
      const sw = i % 2 ? w : -w;
      return `<path d="M${lx} 0 L${lx + sw} -7.5 M${lx} 0 L${lx - sw} 7.5"/>`;
    }).join('');
    return `<g class="ant-walker" transform="translate(${sx.toFixed(1)} ${sy.toFixed(1)}) rotate(${angle.toFixed(1)}) scale(1.35)">
      <g class="legs">${legs}<path d="M7 -1 L12 -5 M7 1 L12 5"/></g>
      <ellipse cx="-7" cy="0" rx="5.2" ry="3.8"/><ellipse cx="0" cy="0" rx="3" ry="2.4"/><circle cx="6" cy="0" r="2.9"/></g>`;
  }

  /** Start the animation for a new move (once), and redraw the board every frame until it ends. */
  function antAnimate() {
    const a = state?.ant;
    if (!a) return;
    // The first time this screen sees the game (joining, or a reload), don't replay an old move.
    if (antAnim.seen !== state.code) antAnim = { id: a.moveId, start: -1e9, seen: state.code };
    if (a.moveId !== antAnim.id) antAnim = { id: a.moveId, start: performance.now(), seen: state.code };
    if (!antFrame()) return;
    const tick = () => {
      const wrap = document.querySelector('.ant-board-wrap');
      if (!wrap || !state?.ant) return;
      wrap.innerHTML = antBoardSvg(antBoardOpts);
      if (antFrame()) requestAnimationFrame(tick);
      else render(); // done: back to the real board, ready to play
    };
    requestAnimationFrame(tick);
  }

  function antBoardSvg({ clickable = false, outline = [], ghost = null } = {}) {
    antBoardOpts = { clickable, outline, ghost };
    const a = state.ant;
    const frame = antFrame();
    if (frame) clickable = false; // let the animation finish before the next placement
    const W = 60, H = 30, C = 34; // tile width, tile depth, block height
    const pt = (x, y, l) => [(x - y) * W / 2, (x + y) * H / 2 - l * C];
    const poly = (pts) => pts.map((p) => p.join(',')).join(' ');
    const hidden = new Set(a.hidden.map((c) => c.join(',')));
    const marked = new Set(outline.map((c) => c.join(',')));
    const last = a.lastMove ? `${a.lastMove.x},${a.lastMove.y},${a.lastMove.z}` : null;
    let out = '';
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      out += `<polygon class="ant-floor" points="${poly([pt(x, y, 0), pt(x + 1, y, 0), pt(x + 1, y + 1, 0), pt(x, y + 1, 0)])}"/>`;
    }
    // A little ant marks one corner of the board, so everyone can tell which way it's turned.
    const [mx, my] = antView(0, 0);
    const mark = pt(mx + 0.5, my + 0.5, 0);
    out += `<use class="ant-mark" href="#i-ant" x="${mark[0] - 11}" y="${mark[1] - 11}" width="22" height="22"/>`;
    // Board space to this device's turned view, for any point (not just whole squares).
    const viewPt = (x, y) => [[x, y], [4 - y, x], [4 - x, 4 - y], [y, 4 - x]][antTurns];
    const cubes = [];
    if (frame) {
      for (const c of frame.cubes) {
        const [vx, vy] = viewPt(c.x + c.s / 2, c.y + c.s / 2);
        cubes.push({ ...c, x: vx - c.s / 2, y: vy - c.s / 2, k: `anim${c.x},${c.y},${c.z}` });
      }
    } else {
      a.board.forEach((stack, i) => stack.forEach((color, z) => {
        const [bx, by] = [i % 4, Math.floor(i / 4)];
        const [x, y] = antView(bx, by);
        cubes.push({ x, y, z, s: 1, color, k: `${bx},${by},${z}` });
      }));
    }
    const cubeSvg = ({ x, y, z, s, color, k, flash, picked }) => {
      const base = flash ? '#ffd60a' : ANT_COLORS[color].fill; // a scoring group flashes bright yellow
      const edge = flash ? '#ffffff' : picked ? '#ffd60a' : marked.has(k) ? 'var(--sunny)' : k === last ? '#ffffff' : 'rgba(0,0,0,.45)';
      const sw = flash || picked || marked.has(k) || k === last ? (s < 1 ? 2 : 3) : 1;
      return `<g class="ant-cube ${hidden.has(k) ? 'hid' : ''}" stroke="${edge}" stroke-width="${sw}" stroke-linejoin="round">
        <polygon fill="${shade(base, 0.72)}" points="${poly([pt(x, y + s, z), pt(x + s, y + s, z), pt(x + s, y + s, z + s), pt(x, y + s, z + s)])}"/>
        <polygon fill="${shade(base, 0.86)}" points="${poly([pt(x + s, y, z), pt(x + s, y + s, z), pt(x + s, y + s, z + s), pt(x + s, y, z + s)])}"/>
        <polygon fill="${shade(base, 1.12)}" points="${poly([pt(x, y, z + s), pt(x + s, y, z + s), pt(x + s, y + s, z + s), pt(x, y + s, z + s)])}"/>
        ${color === 'green' && s === 1 ? `<text x="${pt(x + .5, y + .5, z + 1)[0]}" y="${pt(x + .5, y + .5, z + 1)[1] + 5}" class="ant-wild">★</text>` : ''}</g>`;
    };
    cubes.filter((c) => !c.top).sort((p, q) => p.x + p.y - (q.x + q.y) || p.z - q.z).forEach((c) => (out += cubeSvg(c)));
    if (frame) {
      // The ants walk over everything (they climb), each with its load on its back.
      const now = performance.now();
      const walkers = frame.ants.map((w) => {
        const [x, y] = viewPt(w.at[0], w.at[1]);
        const [fx, fy] = viewPt(w.from[0], w.from[1]), [tx, ty] = viewPt(w.to[0], w.to[1]);
        const p = pt(fx, fy, w.from[2]), q = pt(tx, ty, w.to[2]);
        return { x, y, z: w.at[2], angle: (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI };
      });
      const loads = cubes.filter((c) => c.top);
      for (const w of walkers.sort((p, q) => p.x + p.y - (q.x + q.y))) {
        const [sx, sy] = pt(w.x, w.y, w.z);
        out += antSprite(sx, sy, w.angle, now);
        const mine = loads.find((c) => Math.abs(c.x + c.s / 2 - w.x) < 0.01 && Math.abs(c.y + c.s / 2 - w.y) < 0.01);
        if (mine) { out += cubeSvg(mine); loads.splice(loads.indexOf(mine), 1); }
      }
      loads.forEach((c) => (out += cubeSvg(c))); // a block still settling onto its ant
    }
    if (clickable) {
      // The places a block can go are invisible. Pointing at one (or a first tap on a touchscreen)
      // shows a see-through preview of your block right where it would land.
      const spots = a.legal.map(([bx, by]) => {
        const [x, y] = antView(bx, by);
        return { bx, by, x, y, l: a.board[by * 4 + bx].length };
      }).sort((p, q) => p.x + p.y - (q.x + q.y) || p.l - q.l); // nearer squares on top
      const base = ANT_COLORS[ghost ?? 'wood'].fill;
      for (const { bx, by, x, y, l } of spots) {
        const on = antPreview === `${bx},${by}` || antHover === `${bx},${by}`;
        out += `<g class="ant-ghost ${on ? 'on' : ''}" data-ghost="${bx},${by}">
          <polygon fill="${shade(base, 0.72)}" points="${poly([pt(x, y + 1, l), pt(x + 1, y + 1, l), pt(x + 1, y + 1, l + 1), pt(x, y + 1, l + 1)])}"/>
          <polygon fill="${shade(base, 0.86)}" points="${poly([pt(x + 1, y, l), pt(x + 1, y + 1, l), pt(x + 1, y + 1, l + 1), pt(x + 1, y, l + 1)])}"/>
          <polygon fill="${shade(base, 1.12)}" points="${poly([pt(x, y, l + 1), pt(x + 1, y, l + 1), pt(x + 1, y + 1, l + 1), pt(x, y + 1, l + 1)])}"/></g>`;
      }
      for (const { bx, by, x, y, l } of spots) {
        out += `<polygon class="ant-spot" data-x="${bx}" data-y="${by}" points="${poly([pt(x, y, l), pt(x + 1, y, l), pt(x + 1, y + 1, l), pt(x, y + 1, l)])}"/>`;
      }
    }
    return `<svg class="ant-board" viewBox="${-2 * W - 6} ${-3 * C - 8} ${4 * W + 12} ${4 * H + 3 * C + 16}" role="img" aria-label="The anthill board">${out}</svg>`;
  }

  const antBlock = (color, extra = '') => `<span class="ant-chip ${color}" style="--c:${ANT_COLORS[color].fill}" ${extra}></span>`;

  function antEventsBanner() {
    const ev = state.ant.events;
    if (!ev.length) return '';
    const total = ev.reduce((t, e) => t + e.points, 0);
    return `<div class="banner good">${esc(ev[0].name)} scores ${total} ${total === 1 ? 'point' : 'points'}!
      <small>${ev.map((e) => `${ANT_COLORS[e.color].name} group of ${e.size} (+${e.points})`).join(' · ')}</small></div>`;
  }

  function antScoredCard() {
    const rows = Object.entries(state.ant.scored).map(([name, groups]) => `<li><b>${esc(name)}</b>
      <span class="ant-groups">${groups.length ? groups.map((g) => `<span class="ant-group" title="${ANT_COLORS[g.color].name} ×${g.size}">${antBlock(g.color)}×${g.size}<small>+${g.points}</small></span>`).join('') : '<small>no groups yet</small>'}</span></li>`).join('');
    return `<div class="card"><label>Scored groups</label><ul class="ant-scored">${rows}</ul></div>`;
  }

  const antLegend = () => `<p class="ant-legend">${Object.entries(ANT_COLORS).map(([c, v]) => `${antBlock(c)} ${v.points === null ? 'wild' : v.points}`).join('')}
    <span>· +1 per block past 4 · ★★★ green = ${antTeam() ? 'team loses' : 'instant win'}</span></p>`;

  /** Team mode: the shared pot, filling up toward the target. */
  const antTeamBar = () => {
    if (!antTeam()) return '';
    const a = state.ant, pct = Math.min(100, Math.round((100 * a.pot) / a.target));
    return `<div class="ant-team"><div class="ant-team-head"><span>${I.together} Team: <b>${a.pot}</b> of ${a.target} points</span><span>${plural(a.bag, 'block')} in the bag</span></div>
      <div class="ant-meter"><span style="width:${pct}%"></span></div></div>`;
  };

  let antMode = sessionStorage.getItem('antMode') || 'compete';
  let antLevel = sessionStorage.getItem('antLevel') || 'normal';
  const ANT_LEVELS = { easy: [I.sprout, 'Easy', 35], normal: [I.ant, 'Normal', 45], hard: [I.flame, 'Hard', 55] };
  const antTeam = () => state?.game === 'anthill' && state.ant?.mode === 'team';

  function antLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for ${I.crown} ${esc(state.host?.name ?? 'the host')} to start…</p>`;
    setTimeout(() => {
      app.querySelectorAll('[data-ant-mode]').forEach((b) => (b.onclick = () => { antMode = b.dataset.antMode; sessionStorage.setItem('antMode', antMode); render(); }));
      app.querySelectorAll('[data-ant-level]').forEach((b) => (b.onclick = () => { antLevel = b.dataset.antLevel; sessionStorage.setItem('antLevel', antLevel); render(); }));
    });
    const team = antMode === 'team';
    return `<div class="card"><label>Mode</label><div class="styles">
          <button type="button" class="style-opt ${team ? '' : 'on'}" data-ant-mode="compete"><span class="style-icon">${I.trophy}</span><b>Compete</b><small>Score the most points.</small></button>
          <button type="button" class="style-opt ${team ? 'on' : ''}" data-ant-mode="team"><span class="style-icon">${I.together}</span><b>Team</b><small>Everyone's points go in one pot. Reach the target before the blocks run out.</small></button>
        </div>
        ${team ? `<label style="margin-top:12px">Target</label><div class="styles">${Object.entries(ANT_LEVELS).map(([k, [icon, name, pts]]) =>
          `<button type="button" class="style-opt ${antLevel === k ? 'on' : ''}" data-ant-level="${k}"><span class="style-icon">${icon}</span><b>${name}: ${pts} points</b><small>${{ easy: 'A comfortable start.', normal: 'Takes some planning.', hard: 'Every block has to count.' }[k]}</small></button>`).join('')}</div>` : ''}
      </div>
      <div class="card"><label>${I.ant} anthill · a building game by Rowan</label>
        <p class="sub" style="text-align:left">Take turns placing a block from your hand on the 4×4 board: on top of a stack (up to 3 high) or next to one, never diagonally.
        Then draw a new block. Make groups of <b>4 or more</b> connected blocks of one color (up and down counts) to score them:
        wood 1, grey 3, brown 5, black 7, +1 for each block past four. Green is wild, and ${team
          ? `<b>three connected greens lose the game</b> for the team. Work together (talking is allowed!) to reach <b>${ANT_LEVELS[antLevel][2]} points</b> before the blocks run out.`
          : '<b>three connected greens win instantly</b>.'}</p></div>
      <button id="start" ${count < 2 || count > 4 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 2 ? 'You need at least 2 players.' : count > 4 ? 'anthill is for 2–4 players.' : `${count} players, ${count === 2 ? '7' : '4'} blocks each. A random player goes first.`}</p>`;
  }

  function renderAnthill() {
    const a = state.ant;
    if (!a.myTurn || (antPreview && !a.legal.some(([x, y]) => `${x},${y}` === antPreview))) antPreview = null;
    const hand = a.myHand ?? [];
    if (antSlot >= hand.length) antSlot = 0;
    let status;
    if (state.phase === 'choose') {
      status = a.choose.mine
        ? `<div class="card ant-choose"><label>You decide</label><p>${antTeam() ? 'Your' : `${esc(a.turnName)}'s`} green block could finish two groups. Which one scores?</p>
            ${a.choose.options.map((o, i) => `<button class="secondary" data-option="${i}">${antBlock(o.color)} ${ANT_COLORS[o.color].name} group of ${o.size} · ${o.points} points</button>`).join('')}</div>`
        : `<p class="big">${esc(a.choose.chooserName)} is deciding…</p><p class="sub">A green block could finish two groups. ${esc(a.choose.chooserName)} picks which one scores.</p>`;
    } else if (a.myTurn) {
      status = `<p class="big">Your turn!</p><p class="sub">${hand.length ? 'Pick a block, then choose where it goes on the board.' : 'You have no blocks.'}</p>`;
    } else {
      status = `<p class="big">${esc(a.turnName)}'s turn</p><p class="sub">${a.lastMove ? `Last move: ${esc(a.lastMove.name)} placed ${ANT_COLORS[a.lastMove.color].name.toLowerCase()}.` : `${esc(a.firstName)} goes first.`}</p>`;
    }
    const outline = state.phase === 'choose' ? a.choose.options.flatMap((o) => o.cells) : [];
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.ant} anthill · ${plural(a.bag, 'block')} in the bag</span></span></div>
      <section class="stage ant-stage">
        ${antTeamBar()}${antEventsBanner()}${status}
        <div class="ant-board-wrap ${a.myTurn ? 'my-turn' : ''}">${antBoardSvg({ clickable: a.myTurn && hand.length > 0, outline, ghost: hand[antSlot] })}</div>
        ${a.myTurn && hand.length ? `<p class="sub ant-hint">${antPreview ? 'Tap the same spot again to place it there.' : 'Point at a spot on the board to preview your block. Click (or tap twice) to place it.'}</p>` : ''}
        ${antRotateButtons()}
        <div class="card ant-hand"><label>Your blocks</label>
          <div class="ant-hand-row">${hand.length ? hand.map((c, i) => `<button class="ant-pick ${i === antSlot ? 'on' : ''}" data-slot="${i}" aria-label="${ANT_COLORS[c].name}">${antBlock(c)}<small>${ANT_COLORS[c].name}</small></button>`).join('') : '<small>None left</small>'}</div>
        </div>
        ${antLegend()}
      </section>
      ${playerList({ showProgress: true })}
      ${antScoredCard()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    app.querySelectorAll('[data-slot]').forEach((b) => (b.onclick = () => { antSlot = Number(b.dataset.slot); render(); })); // the preview takes the new color
    wireAntRotate();
    const ghostFor = (spot) => app.querySelector(`[data-ghost="${spot.dataset.x},${spot.dataset.y}"]`);
    app.querySelectorAll('.ant-spot').forEach((p) => {
      p.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse') return;
        antHover = `${p.dataset.x},${p.dataset.y}`;
        ghostFor(p)?.classList.add('on');
      });
      p.addEventListener('pointerleave', (e) => {
        if (e.pointerType !== 'mouse') return;
        if (antHover === `${p.dataset.x},${p.dataset.y}`) antHover = null;
        if (antPreview !== `${p.dataset.x},${p.dataset.y}`) ghostFor(p)?.classList.remove('on');
      });
      p.addEventListener('pointerup', (e) => {
        const at = `${p.dataset.x},${p.dataset.y}`;
        if (e.pointerType !== 'mouse' && antPreview !== at) { antPreview = at; render(); return; } // touch: first tap previews
        antPreview = null;
        antHover = null;
        socket.emit('ant-place', { slot: antSlot, x: Number(p.dataset.x), y: Number(p.dataset.y) });
        antSlot = 0;
      });
    });
    app.querySelectorAll('[data-option]').forEach((b) => (b.onclick = () => socket.emit('ant-choose', { option: Number(b.dataset.option) })));
    antAnimate();
  }

  /** Anthill on the big screen: the board, whose turn it is, and what just scored. */
  function screenAnthill() {
    const a = state.ant;
    const status = state.phase === 'choose'
      ? `<b>${esc(a.choose.chooserName)}</b> is choosing which group ${esc(a.turnName)}'s green block finishes…`
      : `<b>${esc(a.turnName)}</b>'s turn · ${plural(a.bag, 'block')} in the bag`;
    const outline = state.phase === 'choose' ? a.choose.options.flatMap((o) => o.cells) : [];
    return `${antTeamBar()}${antEventsBanner()}<p class="screen-say">${status}</p>
      <div class="ant-board-wrap big">${antBoardSvg({ outline })}</div>${antRotateButtons()}${antLegend()}${antScoredCard()}`;
  }

  // ---------- Library / Dictionary ----------
  function libLobbyControls(count) {
    if (!state.me.isGM) return `<p class="sub">Waiting for the first game master ${I.crown} to start…</p>`;
    return `<div class="card"><label>${I.books} library / dictionary</label>
        <p class="sub" style="text-align:left">Each round, the game master gives a prompt and its real answer. Everyone else writes a convincing fake.
        Then everyone guesses which answer is real: <b>+2</b> for finding it, <b>+1</b> for each player your fake fools,
        and <b>+3</b> to the game master if nobody finds it. The game master role moves on each round, one round per player.</p></div>
      <button id="start" ${count < 3 ? 'disabled' : ''}>Everyone's in — start!</button>
      <p class="sub">${count < 3 ? 'You need at least 3 players.' : `${count} rounds: everyone asks once. You go first.`}</p>`;
  }

  function mostLiked() {
    const top = Math.max(0, ...state.players.map((p) => p.likes || 0));
    if (!top) return '';
    return `${I.heart} Most liked: ${state.players.filter((p) => p.likes === top).map((p) => esc(p.name)).join(' & ')} (${top}).`;
  }

  const promptCard = () => (state.lib.prompt ? `<div class="card prompt-card"><label>The prompt</label><p class="prompt">${esc(state.lib.prompt)}</p></div>` : '');

  /** The answers, numbered. Players can pick one (to guess, or to like); after the reveal, who wrote what. */
  function answerList({ pick = null, reveal = false, showKey = false } = {}) {
    const lib = state.lib;
    return `<ol class="answers ${lib.entries.length > 4 ? 'many' : ''}">${lib.entries.map((e) => {
      const chosen = pick === 'guess' ? lib.myGuess === e.id : pick === 'fav' ? lib.myFav === e.id : false;
      const shown = !reveal || stShown(`e${e.id}`); // turned over yet, in the reveal
      const key = e.isKey && (reveal ? shown : showKey);
      let by = '';
      if (reveal && !shown) by = `<p class="by">${stHidden(`e${e.id}`)}</p>`;
      else if (reveal) {
        const who = e.votes.length ? ` · ${e.isKey ? 'found by' : 'fooled'} ${e.votes.map(esc).join(', ')}` : '';
        by = `<p class="by"><span class="sim-flip" ${stAt(`e${e.id}`)}>${e.isKey ? `${I.check} The real answer, from ${esc(e.author)}` : `Fake by ${esc(e.author)}`}${who}</span></p>`;
      } else if (e.mine) by = '<p class="by">Yours</p>';
      else if (key) by = `<p class="by">${I.check} The real one (only you can see this)</p>`;
      const button = pick && !e.mine
        ? `<button class="pick ${chosen ? 'on' : ''}" data-${pick}="${e.id}">${pick === 'guess' ? (chosen ? '✓ Picked' : 'Pick') : `${I.heart}${e.likes ? ` ${e.likes}` : ''}`}</button>`
        : reveal && e.likes ? `<span class="likes">${I.heart} ${e.likes}</span>` : '';
      return `<li class="answer ${key ? 'key' : ''} ${chosen ? 'chosen' : ''} ${e.mine ? 'mine' : ''}">
        <span class="num">${e.n}</span><div class="answer-body"><p>${esc(e.text)}</p>${by}</div>${button}</li>`;
    }).join('')}</ol>`;
  }

  function libResultsBanner() {
    const r = state.lib.results;
    if (!r) return '';
    const gains = Object.entries(r.gained).map(([name, n]) => `${esc(name)} +${n}`).join(' · ');
    const head = r.stumped ? `Nobody found it! ${I.crown} ${esc(r.gmName)} +3` : 'The real answer is revealed';
    return `<div class="banner ${r.stumped ? 'warn' : 'good'}">${head}<small>${gains || 'No points this round'}${r.wroteReal.length ? ` · ${r.wroteReal.map(esc).join(', ')} wrote the real answer!` : ''}</small></div>`;
  }

  function renderLibrary() {
    const { phase, me, lib } = state;
    const gm = esc(state.host?.name ?? 'The game master');
    const left = (flag) => state.players.filter((p) => p.connected && !p.isGM && !p[flag]).length;
    let stage = '';
    if (phase === 'prompt') {
      stage = me.isGM
        ? `<p class="big">Your turn to ask!</p>
           <p class="sub">Give a prompt (a word, a book title, a strange fact…) and its real answer. Everyone else writes a fake.</p>
           <form class="card" id="lib-prompt-form">
             <label for="lib-prompt">Prompt</label><input id="lib-prompt" maxlength="200" placeholder="e.g. Flibbertigibbet" required>
             <label for="lib-answer">The real answer (secret)</label>
             <textarea id="lib-answer" maxlength="300" rows="3" placeholder="e.g. A frivolous, flighty person" required></textarea>
             <button type="submit">Send the prompt</button></form>`
        : `<p class="big">${I.crown} ${gm} is choosing a prompt…</p><p class="sub">Get ready to write a convincing fake answer.</p>`;
    } else if (phase === 'writing') {
      if (me.isGM) {
        stage = `${promptCard()}<div class="card"><label>Your real answer (secret)</label><p>${esc(lib.key)}</p></div>
          <p class="sub">Everyone is writing a fake. Waiting on ${plural(left('wrote'), 'player')}…</p>
          <button class="secondary" id="lib-continue">Move on without them</button>`;
      } else {
        const sent = lib.myEntry || lib.wroteReal;
        stage = `${promptCard()}${lib.wroteReal ? '<div class="banner good">You wrote the real answer! +2<small>It won\'t be shown, so it doesn\'t give anything away.</small></div>' : ''}
          <form class="card" id="lib-write-form"><label for="lib-text">${sent ? 'Your answer (you can still change it)' : 'Write a fake answer that sounds real'}</label>
            <textarea id="lib-text" maxlength="300" rows="4" required>${esc(lib.myEntry ?? '')}</textarea>
            <button type="submit">${sent ? 'Update' : 'Send'}</button></form>
          ${sent ? `<p class="sub">Sent! Waiting on ${plural(left('wrote'), 'more player')}…</p>` : ''}`;
      }
    } else if (phase === 'showing') {
      const one = lib.showIndex >= 0 ? lib.entries[lib.showIndex] : null;
      stage = `${promptCard()}${one
        ? `<p class="sub">Answer ${one.n} of ${lib.entries.length}</p><div class="card answer-flash"><span class="num">${one.n}</span><p>${esc(one.text)}</p></div>`
        : `<p class="sub">Here are all the answers. One of them is real.</p>${answerList({ showKey: me.isGM })}`}
        ${me.isGM ? '<button class="secondary" id="lib-continue">Skip to voting</button>' : ''}`;
    } else if (phase === 'guessing') {
      if (me.isGM) {
        stage = `${promptCard()}${answerList({ showKey: true })}<p class="sub">Players are voting. Waiting on ${plural(left('guessed'), 'player')}…</p>
          <button class="secondary" id="lib-continue">Reveal now</button>`;
      } else if (lib.wroteReal) {
        stage = `${promptCard()}<p class="sub">You already know the real answer, so you sit this vote out.</p>${answerList()}`;
      } else {
        stage = `${promptCard()}<p class="big">Which one is real?</p>${answerList({ pick: 'guess' })}
          ${lib.myGuess ? `<p class="sub">You can change your pick until everyone's in. Waiting on ${plural(left('guessed'), 'player')}…</p>` : ''}`;
      }
    } else if (phase === 'reveal') {
      stage = `${promptCard()}${simShowDone() ? libResultsBanner() : stSkip()}${answerList({ reveal: true, pick: 'fav' })}<p class="sub">Tap ${I.heart} on your favorite.</p>
        ${me.isGM && simShowDone() ? `<button id="lib-continue">${lib.roundNo >= lib.rounds ? 'Final results' : 'Next round'}</button>` : ''}`;
    }
    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">${I.books} Round ${lib.roundNo} of ${lib.rounds}</span></span>
        <span>${me.isGM ? `${I.crown} You ask this round` : `${I.crown} ${gm} asks`}</span></div>
      <section class="stage lib-stage">${stage}</section>
      ${playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('leave').onclick = leave;
    document.getElementById('lib-continue')?.addEventListener('click', () => socket.emit('lib-continue'));
    document.getElementById('lib-prompt-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      socket.emit('lib-prompt', { prompt: document.getElementById('lib-prompt').value, answer: document.getElementById('lib-answer').value });
    });
    document.getElementById('lib-write-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      socket.emit('lib-write', { text: document.getElementById('lib-text').value });
    });
    app.querySelectorAll('[data-guess]').forEach((b) => (b.onclick = () => socket.emit('lib-guess', { id: Number(b.dataset.guess) })));
    app.querySelectorAll('[data-fav]').forEach((b) => (b.onclick = () => socket.emit('lib-fav', { id: Number(b.dataset.fav) })));
  }

  /** Library on the big screen. */
  function screenLibrary() {
    const s = state;
    const lib = s.lib;
    const gm = esc(s.host?.name ?? '');
    const prompt = lib.prompt ? `<div class="card prompt-card big-prompt"><label>Round ${lib.roundNo} of ${lib.rounds} · ${I.crown} ${gm} asks</label><p class="prompt">${esc(lib.prompt)}</p></div>` : '';
    const left = (flag) => s.players.filter((p) => p.connected && !p.isGM && !p[flag]).length;
    switch (s.phase) {
      case 'prompt':
        return `<p class="screen-big">Round ${lib.roundNo}</p><p class="screen-say">${I.crown} <b>${gm}</b> is choosing a prompt…</p>`;
      case 'writing':
        return `${prompt}<p class="screen-say">Write a fake answer that sounds real. Waiting on <b>${left('wrote')}</b>…</p>`;
      case 'showing': {
        const one = lib.showIndex >= 0 ? lib.entries[lib.showIndex] : null;
        return one
          ? `${prompt}<div class="card answer-flash huge"><span class="num">${one.n}</span><p>${esc(one.text)}</p></div>
             <p class="screen-say">Answer ${one.n} of ${lib.entries.length}</p>`
          : `${prompt}<p class="screen-say">One of these is real…</p>${answerList()}`;
      }
      case 'guessing':
        return `${prompt}${answerList()}<p class="screen-say">Which one is real? Vote on your phone. Waiting on <b>${left('guessed')}</b>…</p>`;
      case 'reveal':
        return `${prompt}${simShowDone() ? libResultsBanner() : ''}${answerList({ reveal: true })}<p class="screen-say">${simShowDone() ? `${I.heart} your favorite on your phone.` : 'Which ones fooled you?'}</p>`;
      default:
        return '';
    }
  }

  // ---------- the big screen ----------
  let audio = null;
  let soundOn = false;
  function tone(freq, at, dur, type = 'triangle', gain = 0.12) {
    const t = audio.currentTime + at;
    const osc = audio.createOscillator();
    const amp = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    amp.gain.setValueAtTime(gain, t);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(amp).connect(audio.destination);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  }
  const SOUNDS = {
    open: () => [523, 784].forEach((f, i) => tone(f, i * 0.09, 0.18)),
    buzz: () => { tone(110, 0, 0.45, 'sawtooth', 0.1); tone(165, 0, 0.45, 'square', 0.05); },
    right: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.22)),
    wrong: () => [330, 233].forEach((f, i) => tone(f, i * 0.22, 0.3, 'square', 0.07)),
    miss: () => tone(196, 0, 0.4, 'triangle', 0.1),
    void: () => tone(262, 0, 0.2, 'sine', 0.08),
    fanfare: () => [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => tone(f, i * 0.13, i === 6 ? 0.6 : 0.2, 'square', 0.06)),
    // simpatico's reveal: a snare roll that builds, a crash as the card turns, a chime for friends in sync, and a sad trombone.
    drum: (dur = 1) => noise(dur, { freq: 1700, gain: 0.55, roll: 18 }),
    crash: () => { noise(0.5, { freq: 6000, gain: 0.35, decay: true, type: 'highpass' }); tone(90, 0, 0.25, 'sine', 0.25); },
    tick: () => tone(1320, 0, 0.06, 'square', 0.03),
    chime: () => [784, 1175, 1568].forEach((f, i) => tone(f, i * 0.07, 0.35, 'sine', 0.09)),
    aww: () => [392, 370, 349, 311].forEach((f, i) => tone(f, i * 0.32, i === 3 ? 0.9 : 0.3, 'sawtooth', 0.045)),
  };
  function play(name) { if (soundOn && audio) SOUNDS[name]?.(); }
  /** Filtered noise: a crash that dies away, or a roll of quick strokes getting louder. */
  function noise(dur, { freq, gain, roll = 0, decay = false, type = 'bandpass' }) {
    const rate = audio.sampleRate, n = Math.max(1, Math.floor(rate * dur));
    const buf = audio.createBuffer(1, n, rate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      const env = roll ? Math.exp(-((t * roll) % 1) * 7) * (0.3 + 0.7 * t / dur) : decay ? Math.exp(-t * 7) : 1;
      d[i] = (Math.random() * 2 - 1) * env;
    }
    const src = audio.createBufferSource(), filter = audio.createBiquadFilter(), amp = audio.createGain();
    src.buffer = buf;
    Object.assign(filter, { type });
    filter.frequency.value = freq;
    amp.gain.value = gain;
    src.connect(filter).connect(amp).connect(audio.destination);
    src.start();
  }
  function toggleSound() {
    // Browsers only allow sound after a click, so the big screen starts muted.
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    soundOn = !soundOn;
    if (soundOn) { audio.resume(); SOUNDS.open(); }
    render();
  }

  /** Sounds for what just happened, worked out by comparing the old and new game state. */
  function playCues(prev, next) {
    if (next.game === 'simpatico') return; // its reveal has its own sounds (simCue)
    if (!prev || prev.phase === next.phase && JSON.stringify(prev.lastResult) === JSON.stringify(next.lastResult)) return;
    if (next.phase === 'armed' && prev.phase !== 'armed') return play('open');
    if ((next.phase === 'reveal' || next.phase === 'voting') && prev.phase === 'armed') return play('buzz');
    if (next.phase === 'spending' && prev.phase !== 'spending') return play('right');
    if (next.phase === 'over' && STAGED[next.game]) return; // its finale has its own drum roll and fanfare
    if (next.phase === 'roundover' || next.phase === 'over') return play('fanfare');
    const kind = next.lastResult?.kind;
    if (kind && JSON.stringify(prev.lastResult) !== JSON.stringify(next.lastResult)) play({ wrong: 'wrong', miss: 'miss', void: 'void' }[kind]);
  }

  function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  }

  function screenStage() {
    const s = state;
    if (s.game === 'library' && !['lobby', 'over'].includes(s.phase)) return screenLibrary();
    if (s.game === 'anthill' && !['lobby', 'over'].includes(s.phase)) return screenAnthill();
    if (s.game === 'dilemma' && !['lobby', 'over'].includes(s.phase)) return screenDilemma();
    if (s.game === 'commons' && !['lobby', 'over'].includes(s.phase)) return screenCommons();
    if (s.game === 'diner' && !['lobby', 'over'].includes(s.phase)) return screenDiner();
    if (s.game === 'gerry' && !['lobby', 'over'].includes(s.phase)) return screenGerry();
    if (s.game === 'four' && !['lobby', 'over'].includes(s.phase)) return screenFour();
    if (s.game === 'simpatico' && !['lobby', 'over'].includes(s.phase)) return screenSimpatico();
    if (s.game === 'plume' && !['lobby', 'over'].includes(s.phase)) return screenPlume();
    if (s.game === 'blackout' && s.phase !== 'lobby') return screenBlackout();
    if (s.pass && s.phase !== 'lobby') return screenPass();
    if (s.game === 'sure' && !['lobby', 'over'].includes(s.phase)) return screenSure();
    const st = STYLES[s.style];
    const who = `<span class="who">${esc(s.buzzerName)}</span>`;
    const left = (flag) => s.players.filter((p) => p.connected && !p.isBuzzer && !p[flag]).length;
    switch (s.phase) {
      case 'lobby': {
        const url = `${location.origin}${location.pathname}?code=${s.code}${s.theme === 'ewp' ? '&theme=ewp' : ''}`;
        const tiles = s.players.map((p) => `<div class="tile">${avatar(p.name, true)}<span>${esc(p.name)}</span></div>`).join('');
        return `<div class="screen-join card">
            <div class="qr">${qrSvg(url)}</div>
            <div class="join-text">
              <p class="label">Join on your phone at</p>
              <p class="screen-url">${esc(location.host)}</p>
              <p class="label">with the code</p>
              <p class="room-code">${s.code}</p>
            </div>
          </div>
          <p class="screen-say">${s.host ? `${I.crown} <b>${esc(s.host.name)}</b> is the game master and starts the game when everyone's in.` : `The first player to join becomes the game master ${I.crown}.`}</p>
          <div class="tiles">${s.host && s.game === 'trivia' ? `<div class="tile gm">${avatar(s.host.name, true)}<span>${I.crown} ${esc(s.host.name)}</span></div>` : ''}${tiles}</div>`;
      }
      case 'pricing': {
        const left = s.players.filter((p) => p.connected && !p.spent && p.chipsLeft).length;
        return `<p class="screen-big">What's it worth?</p>
          <p class="screen-say">Every player is spending a chip. The question is worth the average. Waiting on ${plural(left, 'player')}…</p>`;
      }
      case 'ready':
        if (noChips()) {
          const pending = s.questionValue !== null && s.questionValue !== undefined;
          return `${resultBanner()}${badSportBanners()}<p class="screen-big">Listen…</p>
            <p class="worth">${pending ? `Same question · worth <b>${fmt(s.questionValue)}</b>` : questionLine(s.questionNo + 1, s.nextValue)}</p>`;
        }
        if (s.scoring === 'before' && s.questionValue !== null) {
          return `${resultBanner()}<p class="screen-big">Get ready…</p>${worthLine()}`;
        }
        return `${resultBanner()}${badSportBanners()}<p class="screen-big">Listen…</p>
          <p class="screen-say">${s.host ? `${I.crown} <b>${esc(s.host.name)}</b> is reading the question.` : ''} ${st.icon} ${st.name}: ${st.how}</p>`;
      case 'armed': {
        const players = s.players.filter((p) => p.connected);
        const call = { classic: 'BUZZ!', half: 'HOLD!', circle: 'DRAW!' }[s.style];
        return `<p class="screen-big go">${call}</p>${worthLine()}<p class="screen-say">${st.how}</p>
          ${s.style === 'classic' ? '' : `<p class="screen-say"><b>${players.filter((p) => p.tapped).length}</b> of ${players.length} in</p>`}`;
      }
      case 'reveal':
        return revealStage();
      case 'voting':
        return `${avatar(s.buzzerName, true)}${winHeadline(who)}<p class="screen-say">Is the answer right? Waiting on ${plural(left('voted'), 'vote')}…</p>${tapResults()}`;
      case 'tiebreak':
        return `${avatar(s.buzzerName, true)}<p class="screen-big">It's a tie: ${s.tally.yes}–${s.tally.no}</p>
          <p class="screen-say"><b>${esc(s.tiebreakerName)}</b> was picked at random to decide.</p>`;
      case 'spending':
        return `${avatar(s.buzzerName, true)}<p class="big">${who} got it right!</p>
          <p class="screen-say">Everyone else is spending a chip. Waiting on ${plural(left('spent'), 'player')}…</p>`;
      case 'roundover':
        return `${resultBanner()}<p class="screen-big">Round ${s.round} of ${s.rounds} is over!</p>
          <p class="screen-say">${noChips() ? `${s.questionsPerRound} more questions.` : 'Fresh chips for everyone.'} Scores carry over. ${I.crown} ${esc(s.host?.name ?? '')} is picking how to buzz in for round ${s.round + 1}…</p>`;
      case 'over': {
        if (FINALES.includes(s.game) && !simFinaleDone()) return stSuspense(true, stFinaleWords(s));
        const top = [...s.players].sort((a, b) => b.score - a.score).slice(0, 3);
        if (s.game === 'simpatico') return simOverHtml(true);
        if (s.game === 'plume') return plumeOverHtml(true);
        if (s.game === 'sure') return sureOverHtml(true);
        if (s.game === 'four' && s.four.mode === 'together') return `${stConfetti()}<p class="screen-big sim-flip" ${stWinner()}>${s.four.result === 'won' ? `${I.together} You filled the board!` : `${I.heartbreak} Out of hearts!`}</p>${fourOverBoard()}`;
        if (s.game === 'four') return `${stConfetti()}<p class="screen-big sim-flip" ${stWinner()}>${s.four.draw ? "It's a draw!" : `${I.trophy} ${esc(s.four.winner)} wins!`}</p>${fourOverBoard()}`;
        if (s.game === 'commons') return comOverHtml(true);
        if (s.game === 'diner') return dinOverHtml(true);
        if (s.game === 'gerry') return gxOverHtml(true);
        if (s.game === 'dilemma') return dilOverHtml(true);
        if (s.game === 'anthill' && s.ant.mode === 'team') return `${stConfetti()}<p class="screen-big sim-flip" ${stWinner()}>${antTeamHeadline()}</p><p class="screen-say">${antTeamSummary()}</p>
          <div class="ant-board-wrap big">${antBoardSvg()}</div>${antScoredCard()}`;
        if (s.ant?.instant) return `${stConfetti()}<p class="screen-big sim-flip" ${stWinner()}>${I.ant} ${esc(s.ant.winner)} wins!</p><p class="screen-say">Three connected green blocks: an automatic win.</p>
          <div class="ant-board-wrap big">${antBoardSvg()}</div><div class="final-board card"><label>Final standings</label>${playerList()}</div>`;
        const order = [1, 0, 2].filter((i) => top[i]);
        return `${stConfetti()}<p class="screen-big sim-flip" ${stWinner()}>${I.trophy} ${esc(top[0]?.name ?? '')} wins!</p>
          <div class="podium-row">${order.map((i) => `<div class="step step-${i + 1}">${avatar(top[i].name, true)}
            <span class="step-name">${esc(top[i].name)}</span><span class="step-score">${fmt(top[i].score)}</span><div class="block">${i + 1}</div></div>`).join('')}</div>
          <div class="final-board card"><label>Final standings</label>${playerList()}</div>`;
      }
      default:
        return '';
    }
  }

  function renderDisplay() {
    document.body.classList.add('screen');
    // Remember where each leaderboard row was, so rows can glide to their new places.
    const before = {};
    app.querySelectorAll('.screen-board li[data-name]').forEach((li) => (before[li.dataset.name] = li.getBoundingClientRect().top));
    const st = GAMES[state.game]?.passes ? GAMES[state.game] : state.game === 'blackout' ? { icon: I.page, name: 'blackout' } : state.game === 'sure' ? { icon: I.half, name: "half right" } : state.game === 'plume' ? { icon: I.feather, name: 'nom de plume' } : state.game === 'simpatico' ? { icon: I.fists, name: 'simpatico' } : state.game === 'four' ? { icon: I.four, name: 'any four' } : state.game === 'dilemma' ? { icon: I.chain, name: "prisoner's dilemma" } : state.game === 'commons' ? { icon: I.cow, name: 'strategy of the commons' } : state.game === 'diner' ? { icon: I.cloche, name: "diner's dilemma" } : state.game === 'gerry' ? { icon: I.gerry, name: 'gerryxander' } : state.game === 'library' ? { icon: I.books, name: 'library' } : state.game === 'anthill' ? { icon: I.ant, name: 'anthill' } : STYLES[state.style];
    const board = ['lobby', 'over'].includes(state.phase) ? '' : `<aside class="screen-board card"><label>${fourTogether() || antTeam() ? 'The team' : state.game === 'simpatico' ? "Everyone's tokens" : state.game === 'plume' ? `Paperclips · first to ${state.plume?.target}` : state.pass ? 'Players' : state.game === 'blackout' ? 'Points' : state.game === 'sure' ? 'Points' : 'Leaderboard'}</label>${playerList({ showProgress: true })}</aside>`;
    app.innerHTML = `
      <div class="screen-top">
        <div class="screen-logo">Xandy<span>land</span></div>
        <div class="screen-info">${state.phase === 'lobby' ? '' : `<span class="round-tag">${state.pass ? `${GAMES[state.game].icon} ${GAMES[state.game].name}` : state.game === 'blackout' ? `${I.page} blackout · page ${state.blackout?.roundNo ?? 1}` : state.game === 'sure' ? `half right${state.sure && state.phase !== 'sure-write' ? ` · ${state.sure.no}/${state.sure.of}` : ''}` : state.game === 'plume' ? `nom de plume${state.plume?.roundNo ? ` · round ${state.plume.roundNo}` : ''}` : state.game === 'simpatico' ? `${I.fists} simpatico` : state.game === 'four' ? `${I.four} any four` : state.game === 'dilemma' ? `${I.chain} prisoner's dilemma · Round ${state.dil?.round ?? 1}` : state.game === 'commons' ? `${I.cow} strategy of the commons · year ${state.com?.year ?? 1}` : state.game === 'diner' ? `${I.cloche} diner's dilemma · night ${state.din?.night ?? 1}` : state.game === 'gerry' ? `${I.gerry} gerryxander · ${state.phase === 'over' || state.gx?.counting ? 'the vote' : `move ${(state.gx?.step ?? 0) + 1}`}` : state.game === 'anthill' ? `${I.ant} anthill` : state.game === 'library' ? `${I.books} library · round ${state.lib?.roundNo ?? 1} of ${state.lib?.rounds ?? '?'}` : `Round ${state.round} · ${st.icon} ${st.name}`}</span>`}
          <span>Join: <b>${esc(location.host)}</b> · code <b>${state.code}</b></span></div>
        <div class="screen-actions"><button class="secondary small" id="sound">${soundOn ? `${I.sound} Sound on` : `${I.mute} Turn on sound`}</button>
          <button class="link" id="stop-screen">Stop</button></div>
      </div>
      <div class="screen-body ${board ? '' : 'solo'}"><section class="screen-stage">${screenStage()}</section>${board}</div>`;
    document.getElementById('sound').onclick = toggleSound;
    wireAntRotate();
    if (state.game === 'anthill') antAnimate();
    document.getElementById('stop-screen').onclick = () => {
      if (!confirm('Stop showing this game on this screen?')) return;
      store.removeItem('display');
      location.href = location.pathname;
    };
    app.querySelectorAll('.screen-board li[data-name]').forEach((li) => {
      const was = before[li.dataset.name];
      if (was === undefined) return;
      const dy = was - li.getBoundingClientRect().top;
      if (!dy) return;
      li.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => { li.style.transition = 'transform .6s cubic-bezier(.2,.8,.2,1)'; li.style.transform = ''; });
    });
  }

  // ---------- EWP mode: the Konami code switches to an NYU Expository Writing Program look ----------
  // In a game, the game's theme wins (the big screen or game master sets it for everyone);
  // otherwise this device's own choice, which a ?theme=ewp link can preset.
  const urlTheme = new URLSearchParams(location.search).get('theme');
  if (urlTheme === 'ewp' || urlTheme === 'fun') localStorage.setItem('theme', urlTheme);
  const currentTheme = () => state?.theme ?? localStorage.getItem('theme') ?? 'fun';
  function applyTheme() {
    const ewp = currentTheme() === 'ewp';
    document.body.classList.toggle('ewp', ewp);
    // nom de plume has its own look, from the printed rules: gray and white, typewriter type, blue headings.
    const place = state ? state.game : homeView();
    document.body.classList.toggle('anthology', place === 'anthology');
    const game = place === 'anthology' ? 'blackout' : place;
    document.body.classList.toggle('landing', game === 'landing');
    document.body.classList.toggle('plume', !ewp && game === 'plume');
    // Half Right: a typed quiz card (grey cover, pale gold, ruled index cards, rubber-stamp chips).
    document.body.classList.toggle('sure', !ewp && game === 'sure');
    // The other games (and the join page) share a printed look, each with its own paper, inks and type.
    const printed = ['trivia', 'library', 'anthill', 'dilemma', 'commons', 'diner', 'gerry', 'four', 'simpatico', 'blackout', 'consequences', 'corpse'];
    for (const g of printed) document.body.classList.toggle(g, !ewp && game === g);
    document.body.classList.toggle('print', !ewp && (game === 'join' || printed.includes(game)));
    document.querySelector('meta[name="theme-color"]').content = ewp ? '#57068c' : getComputedStyle(document.body).getPropertyValue('--page').trim();
    document.title = state?.open && state.phase === 'lobby' ? 'waiting… · xandyland' : state?.open && state.open.waitingOn.includes(state.me?.name) ? 'your move! · xandyland' : ewp ? 'xandyland · NYU Expository Writing Program' : 'xandyland';
  }
  function toast(text) {
    const el = document.getElementById('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('show'), 2200);
  }
  function toggleTheme() {
    const next = currentTheme() === 'ewp' ? 'fun' : 'ewp';
    localStorage.setItem('theme', next);
    const runsGame = state && (!state.me || state.me.isGM); // the big screen or the game master
    if (runsGame) {
      state.theme = next;
      socket.emit('setTheme', { theme: next });
    }
    render();
    toast(next === 'ewp' ? 'NYU Expository Writing Program mode' : 'Party mode');
  }

  // ↑ ↑ ↓ ↓ ← → ← → B A on a keyboard. On a phone: swipe those directions, then tap twice.
  const KONAMI = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
  let konamiAt = 0;
  function konami(key) {
    if (key === KONAMI[konamiAt]) {
      if (++konamiAt === KONAMI.length) { konamiAt = 0; toggleTheme(); }
    } else {
      konamiAt = key === KONAMI[0] ? 1 : 0;
    }
  }
  document.addEventListener('keydown', (e) => konami(e.key.length === 1 ? e.key.toLowerCase() : e.key));
  let swipeFrom = null;
  document.addEventListener('touchstart', (e) => {
    swipeFrom = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!swipeFrom) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipeFrom[0];
    const dy = t.clientY - swipeFrom[1];
    swipeFrom = null;
    const dist = Math.hypot(dx, dy);
    if (dist < 12) return konami(KONAMI[konamiAt] === 'b' || KONAMI[konamiAt] === 'a' ? KONAMI[konamiAt] : 'tap');
    if (dist > 40) konami(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (dy > 0 ? 'ArrowDown' : 'ArrowUp'));
  }, { passive: true });

  // ---------- animated scores ----------
  // When a score changes, it counts to its new value, the row pulses, and "+7.5" floats up.
  // Screens redraw often, so each animation is remembered by player and picks up where it was.
  const SCORE_ANIM_MS = 1100;
  const shownScores = {}; // player name -> the score last drawn
  const scoreAnims = {}; // player name -> { from, to, start }
  const ease = (t) => 1 - (1 - t) ** 3;
  function animateScores() {
    const now = performance.now();
    const decided = new Set();
    app.querySelectorAll('li[data-name]').forEach((li) => {
      const el = li.querySelector('.score[data-score]');
      if (!el) return;
      const name = li.dataset.name;
      const to = Number(el.dataset.score);
      if (!decided.has(name)) {
        decided.add(name);
        const prev = shownScores[name];
        const running = scoreAnims[name];
        if (prev !== undefined && prev !== to && running?.to !== to) {
          const t = running ? Math.min(1, (now - running.start) / SCORE_ANIM_MS) : 1;
          const from = running ? running.from + (running.to - running.from) * ease(t) : prev;
          scoreAnims[name] = { from, to, start: now };
        }
        shownScores[name] = to;
      }
      const a = scoreAnims[name];
      const elapsed = a ? now - a.start : Infinity;
      if (elapsed >= SCORE_ANIM_MS) return;
      const diff = Math.round((a.to - a.from) * 10) / 10;
      li.classList.add('scored', diff < 0 ? 'down' : 'up');
      li.style.setProperty('--since', `-${Math.round(elapsed)}ms`); // so a redraw doesn't restart the effect
      li.insertAdjacentHTML('beforeend', `<span class="delta">${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}</span>`);
      const step = () => {
        const t = Math.min(1, (performance.now() - a.start) / SCORE_ANIM_MS);
        el.textContent = fmt(Math.round((a.from + (a.to - a.from) * ease(t)) * 10) / 10);
        if (t < 1 && el.isConnected) requestAnimationFrame(step);
      };
      step();
    });
  }

  function render() {
    // Keep whatever is being typed (and the cursor) when an update redraws the screen.
    const typing = document.activeElement?.matches?.('textarea[id], input[id]') ? document.activeElement : null;
    const draft = typing && { id: typing.id, value: typing.value, a: typing.selectionStart, b: typing.selectionEnd };
    renderNow();
    if (draft) {
      const el = document.getElementById(draft.id);
      if (el && el !== typing) { el.value = draft.value; el.focus(); try { el.setSelectionRange(draft.a, draft.b); } catch {} }
    }
  }
  function renderNow() {
    const real = state;
    if (real?.game === 'simpatico' && real.sim) {
      simShowSync(real);
      if (real.sim.last && ['reveal', 'over'].includes(real.phase) && !simShowDone()) state = simHeld(real);
    }
    else if (real && STAGED[real.game]) {
      stageSync(real);
      if (!simShowDone() || !simFinaleDone()) state = stageHeld(real); // scores move once it's all turned over
    }
    try { renderScreen(); } finally { state = real; }
    if (real?.game === 'simpatico' || STAGED[real?.game]) simShowDrive();
  }
  function renderScreen() {
    applyTheme();
    if (displayCode && state && !state.me) { renderDisplay(); return animateScores(); }
    document.body.classList.remove('screen');
    if (!state) return renderHome();
    if (state.open && state.phase === 'lobby') return renderWaitingRoom();
    if (state.open?.deserted) return renderDeserted();
    const screens = { lobby: renderLobby, over: renderOver, roundover: renderRoundOver };
    (screens[state.phase] || ({ library: renderLibrary, anthill: renderAnthill, dilemma: renderDilemma, commons: renderCommons, diner: renderDiner, gerry: renderGerry, four: renderFour, simpatico: renderSimpatico, plume: renderPlume, sure: renderSure, blackout: renderBlackout, consequences: renderPass, corpse: renderPass }[state.game] ?? renderGame))();
    if (state.open) openClock();
    bootControls();
    animateScores();
  }

  // ---------- the games ----------
  const GAMES = {
    trivia: { name: 'buzzer', icon: I.buzzer, players: '3+ players', color: 'var(--tomato)',
      how: 'A buzzer for trivia or any game: buzz in by being first, holding for half a second, or drawing a circle.' },
    library: { name: 'library', icon: I.books, players: '3+ players', color: 'var(--sky)',
      how: 'library / dictionary: write fake answers to a prompt, then find the real one.' },
    anthill: { name: 'anthill', icon: I.ant, players: '2–4 players', open: 4, color: 'var(--mint)',
      how: 'A building game by Rowan. Stack blocks; groups of four score.' },
    dilemma: { name: "prisoner's dilemma", icon: I.chain, players: '2–8 players', open: 2, color: 'var(--sunny)',
      how: 'Cooperate or defect, round after round. Nobody knows when it ends.' },
    commons: { name: 'strategy of the commons', icon: I.cow, players: '2–8 players', color: '#5b7f2a',
      how: 'Share a pasture. Each year, buy a cow, wait, butcher one, or sow. Too many cows and they all go thin.' },
    gerry: { name: 'gerryxander', icon: I.gerry, players: '2–3 players', color: '#5a3fa0',
      how: 'Draw the districts on a map full of voters. Freeze one, redraw the rest, and carry the most.' },
    diner: { name: "diner's dilemma", icon: I.cloche, players: '2–8 players', color: '#1d2b4f',
      how: 'A cruise where the dinner bill is split evenly. Order cheap or splurge, and try to get your money’s worth.' },
    four: { name: 'any four', icon: I.four, players: '2–10 players', open: 4, color: 'var(--tomato)',
      how: 'Connect Four meets Tetris: everyone plays every color, lines of four clear, and the falling discs can chain.' },
    simpatico: { name: 'simpatico', icon: I.fists, players: '4–6 players', open: 4, color: 'var(--grape)',
      how: 'By Alexander and Rowan. Agree or disagree, guess each other, and find out who your real friends are.' },
    sure: { name: "half right", icon: I.half, players: '3–10 players', color: '#c0392b',
      how: 'Write a stumper, then bet numbered confidence chips on your answers. Right: keep the chip. Wrong: lose it.' },
    plume: { name: 'nom de plume', icon: I.feather, players: '3–10 players', color: '#666',
      how: "By Aaron, Alexander & Rowan. Who's behind the words? Write anonymous answers, then unmask each other." },
    blackout: { name: 'blackout', icon: I.page, players: '1–6 players', color: '#1b1b1b',
      how: 'Everyone gets the same page from a classic, like Moby-Dick. Black out words until a poem is left, then guess the poets and compare.' },
    consequences: { name: 'consequences', icon: I.fold, players: '2–8 players', color: '#e9aaa0', passes: true,
      how: 'Draw for 60 seconds, then pass it on. The next person sees only the bottom edge, and carries on from there.' },
    corpse: { name: 'exquisite corpse', icon: I.letter, players: '2–8 players', color: '#5a1a26', passes: true,
      how: 'Write one sentence and pass it on. See the whole story so far, or only the last line.' },
  };

  // The home screen is a landing page of game tiles (#), a game's setup page (#trivia, #library…),
  // or the join page (#join, or a ?code= link). The address keeps the browser's back button working.
  const params0 = new URLSearchParams(location.search);
  function homeView() {
    const hash = ({ buzzer: 'trivia', halfright: 'sure' })[location.hash.slice(1)] ?? location.hash.slice(1); // Buzzer's id is still "trivia", Half Right's "sure"
    if (GAMES[hash] && !GAMES[hash].soon) return hash;
    if (hash === 'anthology') return 'anthology';
    if (hash === 'join' || params0.get('code')) return 'join';
    return 'landing';
  }
  let chosenGame = 'trivia';
  window.addEventListener('hashchange', () => { antho = null; if (homeNews?.hash !== location.hash) homeNews = null; if (!state) { homeError = ''; render(); window.scrollTo(0, 0); } });

  /** Draws the board's trail: a winding line through every stop, cut into colored spaces. */
  const TRAIL = ['#d8315b', '#f2b632', '#3a9d5d', '#2f7fc1', '#7a4fb5', '#ee7b30'];
  function drawTrail(trail) {
    const box = trail.getBoundingClientRect();
    const p = [...trail.querySelectorAll('.stop-icon')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - box.left + r.width / 2, y: r.top - box.top + r.height / 2 };
    });
    let d = `M${p[0].x} ${p[0].y}`;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      if (Math.abs(dy) < 20) { // along a row: a gentle wave
        const wave = i % 2 ? 34 : -34;
        d += ` C${a.x + dx / 3} ${a.y + wave} ${b.x - dx / 3} ${b.y - wave} ${b.x} ${b.y}`;
      } else if (Math.abs(dx) < 20) { // down to the next row: swing out around the words
        const out = a.x > box.width / 2 ? 176 : -176;
        d += ` C${a.x + out} ${a.y} ${b.x + out} ${b.y} ${b.x} ${b.y}`;
      } else { // a phone's zigzag
        d += ` C${a.x} ${a.y + dy / 2} ${b.x} ${b.y - dy / 2} ${b.x} ${b.y}`;
      }
    }
    const space = 23;
    trail.querySelector('svg').innerHTML = `<g fill="none"><path d="${d}" stroke="#2b2b2b" stroke-width="32"/><path d="${d}" stroke="#fff" stroke-width="27"/>${
      TRAIL.map((c, i) => `<path d="${d}" stroke="${c}" stroke-width="27" stroke-dasharray="${space - 3} ${space * (TRAIL.length - 1) + 3}" stroke-dashoffset="${-i * space}"/>`).join('')}</g>`;
  }
  // Redrawn whenever the page's width or fonts move the stops.
  const trailWatcher = new ResizeObserver(([entry]) => { if (entry.target.isConnected) drawTrail(entry.target); });

  // ---------- reporting a problem ----------
  // The address isn't in this code or on any page. The server shows it once you've circled the right picture (human.js).
  const reportDialog = document.getElementById('report-dialog');
  const reportLink = () => '<p class="report"><button type="button" class="link" data-report>Report a problem</button></p>';
  const REPORT_CLOSE = '<button type="button" class="secondary" data-report-close>Close</button>';

  function reportPuzzle(p, note = '') {
    if (!p.ok) { reportDialog.innerHTML = `<h2>Report a problem</h2><p role="alert">${esc(p.error)}</p>${REPORT_CLOSE}`; return; }
    reportDialog.innerHTML = `<h2>Report a problem</h2>
      <p>To see the address to write to, show you're not a robot: <b>draw a circle around the ${esc(p.what)}</b>.</p>
      ${note ? `<p class="report-note" role="alert">${esc(note)}</p>` : ''}
      <canvas id="report-pad" class="pad" width="640" height="640" aria-label="Draw a circle around the ${esc(p.what)}"></canvas>
      ${REPORT_CLOSE}`;
    const pad = document.getElementById('report-pad');
    const ctx = pad.getContext('2d');
    const img = new Image();
    img.onload = () => ctx.drawImage(img, 0, 0, pad.width, pad.height);
    img.src = p.image;
    Object.assign(ctx, { lineCap: 'round', lineJoin: 'round', lineWidth: 8, strokeStyle: '#d8352a' });
    let pts = null;
    const add = (e) => {
      const r = pad.getBoundingClientRect();
      const q = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, e.timeStamp];
      const last = pts.at(-1) ?? q;
      ctx.beginPath(); ctx.moveTo(last[0] * pad.width, last[1] * pad.height); ctx.lineTo(q[0] * pad.width, q[1] * pad.height); ctx.stroke();
      pts.push(q);
    };
    pad.onpointerdown = (e) => {
      if (pts) return;
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch { /* keep drawing without capture */ }
      pts = [];
      add(e);
    };
    pad.onpointermove = (e) => { if (pts) add(e); };
    pad.onpointerup = pad.onpointercancel = () => {
      if (!pts) return;
      const drawn = pts, step = Math.ceil(pts.length / 400);
      if (drawn.length < 10) { pts = null; return; } // a stray tap
      pad.onpointerdown = null;
      pts = null;
      const points = drawn.filter((_, i) => i % step === 0 || i === drawn.length - 1).map(([x, y, t]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, Math.round(t - drawn[0][2])]);
      socket.emit('report-check', { points }, (r) => {
        if (!r.email) return reportPuzzle(r.ok ? r : { ok: false, error: r.error }, 'Not quite. Try this one: a single loop, drawn by hand.');
        // The address is spelled out ("name at place dot edu"), so it's plain text, not a link.
        reportDialog.innerHTML = `<h2>Report a problem</h2><p>Email:</p>
          <p class="report-email">${esc(r.email)}</p>
          <p>Say which game it was${state?.code ? ` (this one is ${esc(state.code)})` : ''}, when, and what happened. If someone is in danger, call your local emergency number first.</p>${REPORT_CLOSE}`;
      });
    };
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('reportClose' in b.dataset) reportDialog.close();
    if ('report' in b.dataset) {
      reportDialog.innerHTML = `<h2>Report a problem</h2><p>One moment…</p>${REPORT_CLOSE}`;
      if (!reportDialog.open) reportDialog.showModal();
      socket.emit('report', {}, (p) => reportPuzzle(p));
    }
  });
  reportDialog.addEventListener('close', () => { reportDialog.innerHTML = ''; });

  function renderLanding() {
    app.innerHTML = `
      <header class="landing-head">
        <h1>xandyland</h1>
        <p class="sub">${currentTheme() === 'ewp' ? 'Games for the classroom. Students play on their phones.' : 'Games to play together, each on your own phone.'}</p>
      </header>
      <form class="card join-bar" id="quick-join">
        <label for="quick-code">Have a game code?</label>
        <div class="join-row">
          <input id="quick-code" maxlength="4" autocomplete="off" autocapitalize="characters" placeholder="ABCD">
          <button type="submit">Join</button>
        </div>
      </form>
      <h2 class="tiles-title">Start a game</h2>
      <nav class="trail" aria-label="Games"><svg aria-hidden="true"></svg>${Object.entries(GAMES).filter(([, g]) => !g.soon).map(([key, g]) =>
        `<a class="stop" href="#${({ trivia: 'buzzer', sure: 'halfright' })[key] ?? key}"><span class="stop-icon" aria-hidden="true">${g.icon}</span>
          <span class="stop-text"><b>${g.name}</b><small>${g.how}</small><i>${g.players}${g.open ? ', friends or anyone online' : ''}</i>${g.open ? `<em class="waiting-now" data-waiting="${key}">${waitingText(key)}</em>` : ''}</span></a>`).join('')}</nav>
      <p class="antho-link">${I.heart} <a href="#anthology">Read the anthology</a> of poems made in blackout.</p>
      <p class="sub small-note">Hosting a room? Pick a game, then choose <b>${I.tv} Host on a big screen</b> on a laptop or TV.</p>
      ${reportLink()}`;
    trailWatcher.disconnect();
    trailWatcher.observe(document.querySelector('.trail'));
    document.getElementById('quick-join').onsubmit = (e) => {
      e.preventDefault();
      const code = document.getElementById('quick-code').value.trim().toUpperCase();
      if (code) store.setItem('joinCode', code);
      location.hash = 'join';
    };
  }

  // Show a problem without redrawing the form, so nothing typed or drawn is lost.
  function showHomeError(text) {
    homeError = text;
    const el = document.querySelector('.error');
    if (el) el.textContent = text;
  }

  function renderHome() {
    const view = homeView();
    if (view === 'landing') return renderLanding();
    if (view === 'anthology') return renderAnthology();
    const joining = view === 'join';
    if (!joining) chosenGame = view;
    const g = GAMES[chosenGame];
    const name = store.getItem('name') || '';
    const code = (params0.get('code') || store.getItem('joinCode') || '').toUpperCase();
    app.innerHTML = `
      <a class="back" href="#">← All games</a>
      <header class="setup-head" style="--tile:${joining ? 'var(--sunny)' : g.color}">
        <span class="tile-icon">${joining ? I.ticket : g.icon}</span>
        <div><h2>${joining ? 'Join a game' : g.name}</h2><p class="sub">${joining ? 'Enter the code from the host’s screen.' : g.how}</p></div>
      </header>
      ${view === 'blackout' ? '<p class="antho-link"><button type="button" class="link" id="antho-jump">Read the anthology</button></p>' : ''}
      ${homeNews?.hash === location.hash ? `<p class="home-news" role="alert">${esc(homeNews.text)}</p>` : ''}
      ${joining || !g.open ? '' : `<div class="card find-card"><label>Play with anyone</label>
        <button type="button" data-find="${chosenGame}">Find players online</button>
        <p class="sub">${g.open === 2 ? 'The game starts when one other person joins.' : `The game starts when ${g.open} people have joined${chosenGame === 'simpatico' ? '' : ', or 20 seconds after the second'}.`}
        No name or drawing needed. <b class="waiting-now" data-waiting="${chosenGame}">${waitingText(chosenGame)}</b></p></div>
      <p class="or-friends">Or play with friends</p>`}
      <form class="card" id="join-form">
        <label for="name-input">Your name</label>
        <input id="name-input" maxlength="16" autocomplete="nickname" value="${esc(name)}" placeholder="Name" required>
        <label>Draw yourself (required)</label>
        <canvas id="pad" class="pad" width="240" height="240" aria-label="Drawing pad for your profile picture"></canvas>
        <div class="inks">${inks.map((c, i) => `<button type="button" class="ink ${i === inkIndex ? 'on' : ''}" data-ink="${i}" style="background:${c}" aria-label="Ink ${i + 1}"></button>`).join('')}</div>
        ${joining ? `<label for="code-input">Game code</label>
        <input id="code-input" maxlength="4" autocomplete="off" autocapitalize="characters" value="${esc(code)}" placeholder="ABCD">
        <button type="submit">Join game</button>`
        : `<button type="button" id="create-btn">Start a new ${g.name} game</button>
        <p class="sub">Friends join with the code you'll get.</p>`}
      </form>
      <p class="error">${esc(homeError)}</p>
      ${joining ? '' : `<div class="card screen-offer">
        <button type="button" class="secondary" id="screen-btn">${I.tv} Host ${g.name} on a big screen</button>
        <p class="sub">Open this on a laptop or TV everyone can see. It shows the game code, the leaderboard and what's happening. Players join on their phones, and the first one in is the game master.</p>
      </div>`}
      ${view === 'blackout' ? `<section class="antho-part" id="antho-part"><h2>the anthology</h2><p class="sub">Poems people made in blackout and chose to share.</p><div id="antho-box"></div></section>` : ''}
      ${reportLink()}`;
    drawAnthology();
    document.getElementById('antho-jump')?.addEventListener('click', () => document.getElementById('antho-part').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
    document.getElementById('screen-btn')?.addEventListener('click', () => {
      socket.emit('host-screen', { game: chosenGame }, (res) => {
        if (!res.ok) return showHomeError(res.error);
        store.setItem('display', res.code);
        displayCode = res.code;
      });
    });
    const nameEl = document.getElementById('name-input');
    const codeEl = document.getElementById('code-input');
    if (!name && joining && code) nameEl.focus();
    setUpPad();
    document.getElementById('join-form').onsubmit = (e) => {
      e.preventDefault();
      if (!joining) return document.getElementById('create-btn').click();
      if (!codeEl.value.trim()) return showHomeError('Enter the game code.');
      if (!store.getItem('avatar')) return showHomeError('Draw your profile picture first.');
      enterRoom('join', { name: nameEl.value, code: codeEl.value });
    };
    document.getElementById('create-btn')?.addEventListener('click', () => {
      if (!nameEl.value.trim()) return showHomeError('Enter your name first.');
      if (!store.getItem('avatar')) return showHomeError('Draw your profile picture first.');
      enterRoom('create', { name: nameEl.value, game: chosenGame });
    });
  }

  function playerList({ showProgress = false, handoff = false } = {}) {
    // (simpatico keeps the seating order: everyone's tray of tokens is the score.)
    const players = state.phase === 'lobby' || state.game === 'simpatico' ? state.players : [...state.players].sort((a, b) => b.score - a.score || gxOwn(b) - gxOwn(a));
    return `<ul class="players ${state.game === 'simpatico' ? 'unranked' : ''}">${players.map((p) => {
      let tag = '';
      if (showProgress && !p.isBuzzer && p.connected) {
        const done = state.phase === 'voting' ? p.voted : ['spending', 'pricing'].includes(state.phase) ? p.spent : null;
        if (done !== null) tag = `<span class="tag ${done ? 'done' : ''}">${done ? 'done' : 'thinking…'}</span>`;
        if (state.phase === 'armed' && p.tapped) tag = '<span class="tag done">done</span>';
        if (state.game === 'anthill') tag = p.isTurn ? '<span class="tag done">turn</span>' : '';
        if (state.game === 'four') tag = state.four.turnName === p.name ? '<span class="tag done">turn</span>' : '';
        if (state.game === 'sure' && state.sure) {
          const sm = state.sure;
          tag = state.phase === 'sure-write' ? (sm.wroteQ[p.name] ? '<span class="tag done">question in</span>' : '<span class="tag">writing…</span>')
            : sm.authorName === p.name && state.phase !== 'over' ? '<span class="tag warn">asking</span>'
            : state.phase === 'sure-answer' ? (sm.answered[p.name] ? '<span class="tag done">bet in</span>' : '<span class="tag">thinking…</span>') : '';
        }
        if (state.game === 'blackout' && state.blackout) {
          const flags = { 'bo-write': state.blackout.done, 'bo-vote': state.blackout.voted }[state.phase];
          tag = flags ? (flags[p.name] ? `<span class="tag done">${state.phase === 'bo-vote' ? 'picked' : 'handed in'}</span>` : `<span class="tag">${state.phase === 'bo-vote' ? 'deciding…' : 'writing…'}</span>`) : '';
        }
        if (state.pass) tag = !(p.name in state.pass.done) || state.phase !== 'pass-make' ? '' : state.pass.done[p.name] ? '<span class="tag done">passed on</span>' : `<span class="tag">${state.pass.kind === 'draw' ? 'drawing…' : 'writing…'}</span>`;
        if (state.game === 'plume' && state.plume) {
          const pl = state.plume;
          tag = state.phase === 'plume-prompts' ? (pl.wrotePrompt[p.name] ? '<span class="tag done">prompt in</span>' : '<span class="tag">thinking…</span>')
            : state.phase === 'plume-write' ? (pl.answered[p.name] ? '<span class="tag done">written</span>' : '<span class="tag">writing…</span>')
            : state.phase === 'plume-guess' && pl.guesserName === p.name ? '<span class="tag warn">guessing</span>'
            : state.phase === 'plume-guess' && pl.identified.includes(p.name) ? '<span class="tag">identified</span>'
            : pl.dealerName === p.name && state.phase !== 'over' ? '<span class="tag done">dealer</span>' : '';
        }
        if (state.game === 'simpatico' && state.sim) {
          const sm = state.sim;
          tag = state.phase === 'answer' && (sm.waitingOn.includes(p.name) || sm.answered[p.name])
            ? (sm.answered[p.name] ? '<span class="tag done">answered</span>' : '<span class="tag">thinking…</span>')
            : sm.dealerName === p.name && state.phase !== 'sim-first' ? '<span class="tag done">dealer</span>' : '';
        }
        if (state.game === 'gerry' && state.phase === 'gx-turn') tag = state.gx.turn === p.name ? '<span class="tag">drawing…</span>' : '';
        if (state.game === 'diner' && state.phase === 'din-order') tag = state.din.picked[p.name] ? '<span class="tag done">ordered</span>' : '<span class="tag">ordering…</span>';
        if (state.game === 'commons' && state.phase === 'com-choose') tag = state.com.picked[p.name] ? '<span class="tag done">decided</span>' : '<span class="tag">thinking…</span>';
        if (state.game === 'dilemma' && state.phase === 'choosing') tag = state.dil.picked[p.name] ? '<span class="tag done">locked in</span>' : '<span class="tag">thinking…</span>';
        if (state.game === 'library') {
          const libDone = state.phase === 'writing' ? p.wrote : state.phase === 'guessing' ? p.guessed : null;
          tag = p.isGM && ['prompt', 'writing', 'guessing'].includes(state.phase) ? `<span class="tag">${I.crown} asking</span>`
            : libDone === null ? '' : `<span class="tag ${libDone ? 'done' : ''}">${libDone ? 'done' : 'thinking…'}</span>`;
        }
      }
      if (p.badVotes >= state.badSport.warnAt && !tag) tag = `<span class="tag warn">${I.warn} bad sport</span>`;
      if (!p.connected) tag = '<span class="tag">away</span>';
      if (p.bot && state.phase === 'lobby') tag = '<span class="tag">bot</span>';
      else if (handoff && p.connected) tag = `<button class="tag handoff" data-gm="${esc(p.name)}">make ${I.crown}</button>`;
      return `<li data-name="${esc(p.name)}" class="${p.isMe ? 'me' : ''} ${p.connected ? '' : 'off'} ${p.isBuzzer ? 'buzzed' : ''}">
        ${avatar(p.name)}<span class="name">${p.isGM && (!['anthill', 'dilemma', 'commons', 'diner', 'gerry', 'four', 'simpatico', 'plume', 'sure', 'blackout', 'consequences', 'corpse'].includes(state.game) || state.phase === 'lobby') ? `${I.crown} ` : ''}${esc(p.name)}${p.isMe ? ' (you)' : ''}</span>
        ${tag}
        ${state.phase === 'lobby' || state.pass ? '' : `${state.game === 'sure' ? `<span class="chips sure-left" title="Chips left">${(state.sure?.chips[p.name] ?? []).length} left</span>` : state.game === 'plume' ? `<span class="chips">${I.clip}</span>` : state.game === 'simpatico' ? (state.sim ? simTray(p.name) : '') : state.game === 'four' ? (state.four?.mode === 'together' ? '' : '<span class="chips">points</span>') : state.game === 'anthill' ? `<span class="chips">${I.block} ${p.handCount ?? 0}</span>` : state.game === 'library' ? (p.likes ? `<span class="chips">${I.heart} ${p.likes}</span>` : '') : state.game === 'gerry' ? (state.gx?.colors[p.name] ? `<span class="chips gx-party ${state.gx.colors[p.name]}">${state.gx.colors[p.name]}</span>` : '') : state.game === 'commons' ? (state.com && p.name in state.com.herds ? `<span class="chips" title="Cows">${I.cow} ${comHerd(p.name).cows.length}</span>` : '') : noChips() ? '' : `<span class="chips">${plural(p.chipsLeft, 'chip')}</span>`}${fourTogether() || state.game === 'simpatico' ? '' : state.game === 'diner' ? `<span class="score" title="Hedons per dollar">${p.score ? worth(p.score) : '–'}</span>` : `<span class="score" data-score="${p.score}">${fmt(p.score)}</span>`}`}
      </li>`;
    }).join('')}</ul>`;
  }

  function hostLine() {
    const h = state.host;
    if (!h) return '';
    return `<ul class="players"><li class="${state.me.isGM ? 'me' : ''} ${h.connected ? '' : 'off'}">${avatar(h.name)}
      <span class="name">${I.crown} ${esc(h.name)}${state.me.isGM ? ' (you)' : ''}</span><span class="tag">game master</span></li></ul>`;
  }

  function renderLobby() {
    const count = state.players.filter((p) => p.connected).length;
    const shareUrl = `${location.origin}${location.pathname}?code=${state.code}${state.theme === 'ewp' ? '&theme=ewp' : ''}`;
    app.innerHTML = `
      <div class="topbar"><span>game code</span><button class="link" id="leave">Leave</button></div>
      <p class="room-code">${state.code}</p>
      <p class="sub">Friends join at <b>${esc(location.host)}</b> with this code.</p>
      <div class="card">
        ${state.game !== 'trivia' ? '' : hostLine()}
        <label>${plural(count, 'player')}</label>
        ${count ? playerList({ handoff: state.me.isGM }) : '<p class="sub">Nobody yet. Share the code!</p>'}
      </div>
      ${GAMES[state.game]?.passes ? passLobbyControls(count) : state.game === 'blackout' ? boLobbyControls(count) : state.game === 'library' ? libLobbyControls(count) : state.game === 'anthill' ? antLobbyControls(count) : state.game === 'dilemma' ? dilLobbyControls(count) : state.game === 'commons' ? comLobbyControls(count) : state.game === 'diner' ? dinLobbyControls(count) : state.game === 'gerry' ? gxLobbyControls(count) : state.game === 'four' ? fourLobbyControls(count) : state.game === 'simpatico' ? simLobbyControls(count) : state.game === 'plume' ? plumeLobbyControls(count) : state.game === 'sure' ? sureLobbyControls(count) : state.me.isGM
        ? `${scoringPicker()}${stylePicker(1)}<button id="start" ${count < 2 ? 'disabled' : ''}>Everyone's in — start!</button>
           <p class="sub">${count < 2 ? 'You need at least 2 players (not counting you).' : `You're the game master ${I.crown}: you host and don't play. You'll read each question, open the buzzer the instant you finish it, and void any buzz that came too early.`}</p>`
        : `<p class="sub">Waiting for the game master ${I.crown} to start…</p>`}
      <button class="secondary" id="share">Copy invite link</button>`;
    document.getElementById('leave').onclick = leave;
    document.getElementById('start')?.addEventListener('click', () => socket.emit('start', { style: chosenStyle[1], scoring: chosenScoring, flatValue: chosenFlatValue, mode: state.game === 'anthill' ? antMode : state.game === 'corpse' ? passMode : state.game === 'simpatico' ? simStyle : fourMode, level: antLevel, deck: simDeck }));
    wireStylePicker();
    app.querySelectorAll('[data-gm]').forEach((b) => (b.onclick = () => {
      if (confirm(`Make ${b.dataset.gm} the game master? You'll become a player.`)) socket.emit('makeGM', { name: b.dataset.gm });
    }));
    document.getElementById('plume-bot')?.addEventListener('click', () => socket.emit('plume-bot', { add: !state.players.some((p) => p.bot) }));
    document.getElementById('share').onclick = async (e) => {
      try {
        if (navigator.share) await navigator.share({ title: 'Join my xandyland game', url: shareUrl });
        else { await navigator.clipboard.writeText(shareUrl); e.target.textContent = 'Link copied!'; }
      } catch { /* share sheet dismissed */ }
    };
  }

  function resultBanner() {
    const r = state.lastResult;
    if (!r) return '';
    if (r.kind === 'priced') {
      const chips = r.spent.map((x) => `${esc(x.name)} ${x.value}`).join(' · ');
      return `<div class="banner warn">This question is worth ${fmt(r.value)} points<small>${chips}</small></div>`;
    }
    if (r.kind === 'void') {
      return `<div class="banner warn">The game master voided that buzz<small>Nobody's points or strikes changed.</small></div>`;
    }
    if (r.kind === 'miss') {
      const what = r.style === 'circle' ? `Nobody's circle scored ${state.minCircleScore}% or more` : `Nobody was within ${secs(state.maxOffMs)} of half a second`;
      return `<div class="banner bad">${what}<small>Nobody answers this time.</small></div>${tapResults(r.taps)}`;
    }
    if (r.kind === 'wrong') {
      return `<div class="banner bad">${esc(r.name)} was wrong: −${r.penalty} points<small>Votes: ${r.yes} correct, ${r.no} wrong</small></div>`;
    }
    const chips = r.spent.map((s) => `${esc(s.name)} ${s.value}`).join(' · ');
    return `<div class="banner good">${esc(r.name)} earns ${fmt(r.points)} points<small>${chips || (noChips() ? `Question ${state.questionNo} of ${state.questionsPerRound}` : state.scoring === 'before' ? 'The value set before the buzzer opened' : 'No chips spent')}</small></div>`;
  }

  function badSportBanners() {
    return (state.notes || []).map((n) => {
      const mine = n.name === state.me?.name;
      if (n.kind === 'warning') {
        return `<div class="banner warn">${I.warn} ${mine ? 'Bad sport warning for you!' : `Bad sport warning: ${esc(n.name)}`}
          <small>${mine ? 'You' : 'They'}'ve voted Wrong ${state.badSport.warnAt} times when most people said Correct. ${n.left} more and ${mine ? 'you lose' : 'they lose'} half ${mine ? 'your' : 'their'} points.</small></div>`;
      }
      return `<div class="banner bad">${I.flag} ${mine ? 'You were' : `${esc(n.name)} was`} a bad sport ${state.badSport.penaltyAt} times
        <small>${mine ? 'You lose' : 'They lose'} half ${mine ? 'your' : 'their'} points (−${fmt(n.lost)}). The count starts over.</small></div>`;
    }).join('');
  }

  /** Game master only: cancel a buzz that came too early, or anything else that went wrong. */
  function voidButton() {
    if (!state.me.isGM) return '';
    if (state.phase === 'armed') return '<button class="link" id="void">Close the buzzer (opened too early)</button>';
    if (['voting', 'tiebreak', 'spending'].includes(state.phase)) return '<button class="secondary" id="void">Void this buzz (asked too early?)</button>';
    if (state.phase === 'pricing') return '<button class="link" id="void">Cancel (nobody\'s chip is used)</button>';
    return '';
  }

  function renderGame() {
    const { phase, me } = state;
    const who = `<span class="who">${esc(state.buzzerName)}</span>`;
    let stage = '';

    if (phase === 'ready' && state.scoring === 'before' && state.questionValue === null) {
      // "Before" scoring: a new question starts with everyone setting its value.
      const gm = state.host;
      stage = me.isGM
        ? `${resultBanner()}<button class="buzzer primed flash wordy" id="price">SET<br>VALUE<small>for this question</small></button>
           <p class="sub">Read the question out loud, then tap. Every player spends a chip, and the question is worth the average.</p>`
        : `${resultBanner()}<button class="buzzer off" disabled>Listen…</button>
           <p class="sub">${I.crown} ${esc(gm?.name ?? 'The game master')} is reading the question. Then you'll pick what it's worth.</p>`;
    } else if (phase === 'ready' && state.scoring === 'before') {
      const gm = state.host;
      const sameQuestion = ['wrong', 'miss'].includes(state.lastResult?.kind);
      stage = me.isGM
        ? `${resultBanner()}<button class="buzzer primed flash" id="next">OPEN<small>the buzzer</small></button>${worthLine()}
           <p class="sub">${sameQuestion ? 'Nobody got it yet. Reopen for the same question, or ' : 'Tap when everyone is ready. Or '}<button class="link" id="price">start a new question</button>.</p>`
        : `${resultBanner()}<button class="buzzer off" disabled>Get ready…</button>${worthLine()}
           <p class="sub">The buzzer opens when ${I.crown} ${esc(gm?.name ?? 'the game master')} taps.</p>`;
    } else if (phase === 'pricing') {
      const waiting = state.players.filter((p) => p.connected && !p.spent && p.chipsLeft).length;
      if (me.isGM) {
        stage = `<p class="big">Setting the value…</p><p class="sub">Every player is choosing a chip. Waiting on ${plural(waiting, 'more player')}…</p>`;
      } else if (me.mySpend === undefined && me.chips.length) {
        stage = `<p class="big">What's this question worth?</p><p class="sub">Spend one chip. The question is worth the average of everyone's chips.</p>${chipGrid()}`;
      } else {
        stage = `<p class="big">${me.mySpend ? `You spent a ${me.mySpend}` : 'No chips left'}</p><p class="sub">Waiting on ${plural(waiting, 'more player')}…</p>`;
      }
    } else if (phase === 'ready' && noChips()) {
      const gm = state.host;
      const pending = state.questionValue !== null && state.questionValue !== undefined; // a question nobody has gotten yet
      const last = state.questionNo >= state.questionsPerRound;
      stage = me.isGM
        ? (pending
          ? `${resultBanner()}<button class="buzzer primed flash" id="next">OPEN<small>same question</small></button>${worthLine()}
             <p class="sub">Nobody got it yet. Reopen it, or <button class="link" id="next-fresh">${last ? 'end the round' : `skip to question ${state.questionNo + 1}`}</button>.</p>`
          : `${resultBanner()}<button class="buzzer primed flash" id="next">OPEN<small>the buzzer</small></button>
             <p class="sub">${questionLine(state.questionNo + 1, state.nextValue)}.<br>Tap <b>the instant you finish reading the question</b>.</p>`)
        : `${resultBanner()}<button class="buzzer off" disabled>Listen…</button>
           <p class="sub">${pending ? `Same question, ${worthLine().replace(/<\/?p[^>]*>/g, '').toLowerCase()}` : questionLine(state.questionNo + 1, state.nextValue)}.<br>The buzzer opens the moment ${I.crown} ${esc(gm?.name ?? 'the game master')} finishes the question.</p>`;
    } else if (phase === 'ready') {
      const gm = state.host;
      const sameQuestion = ['wrong', 'miss'].includes(state.lastResult?.kind);
      stage = me.isGM
        ? `${resultBanner()}<button class="buzzer primed flash" id="next">OPEN<small>the buzzer</small></button>
           <p class="sub">${sameQuestion ? 'Nobody got it yet. Reopen for the same question, or read a new one. ' : ''}Tap <b>the instant you finish reading the question</b>.</p>`
        : `${resultBanner()}<button class="buzzer off" disabled>Listen…</button>
           <p class="sub">The buzzer opens the moment ${I.crown} ${esc(gm?.name ?? 'the game master')} finishes the question.</p>`;
    } else if (phase === 'armed' && me.isGM) {
      const players = state.players.filter((p) => p.connected);
      const what = { classic: 'waiting to buzz', half: 'done', circle: 'circles in' }[state.style];
      stage = state.style === 'classic'
        ? `<button class="buzzer off" disabled>Buzzer open<small>first to buzz wins</small></button>`
        : `<button class="buzzer off" disabled>Buzzer open<small>${players.filter((p) => p.tapped).length} of ${players.length} ${what}</small></button>`;
    } else if (phase === 'armed' && state.style === 'classic') {
      stage = `<button class="buzzer" id="classic-buzz">BUZZ</button><p class="sub">First to buzz wins.</p>`;
    } else if (phase === 'armed' && state.style === 'circle') {
      if (me.submitted) {
        const left = state.players.filter((p) => p.connected && !p.tapped).length;
        stage = `${myCircle ? circleSvg({ points: myCircle }, 200) : ''}<p class="big">Circle sent!</p>
          <p class="sub">${left ? `Waiting on ${plural(left, 'more player')}…` : 'Doing the math…'} Scores are revealed together.</p>`;
      } else {
        stage = `<p class="big">Draw a perfect circle!</p>
          <canvas id="circle-pad" class="pad circle-pad" width="320" height="320" aria-label="Draw a circle here"></canvas>
          <p class="sub">One stroke. Lift your finger to send it. Under ${state.minCircleScore}% doesn't count.</p>`;
      }
    } else if (phase === 'reveal') {
      stage = revealStage();
    } else if (phase === 'armed') {
      if (me.myTap !== undefined) {
        const left = state.players.filter((p) => p.connected && !p.tapped).length;
        const off = Math.abs(me.myTap - state.targetMs);
        stage = `<button class="buzzer off" disabled>${secs(me.myTap)}<small>${off} ms off${off > state.maxOffMs ? ' · too far, doesn\'t count' : ''}</small></button>
          <p class="sub">${left ? `Waiting on ${plural(left, 'more player')}…` : 'Checking who was closest…'}</p>`;
      } else {
        stage = holdStart === null
          ? `<button class="buzzer" id="buzz">HOLD<small>for half a second, then let go</small></button>
             <p class="sub">Within ${secs(state.maxOffMs)} of half a second to count.</p>`
          : `<button class="buzzer primed" id="buzz">HOLDING…<small>let go at half a second</small></button>
             <p class="sub">Within ${secs(state.maxOffMs)} of half a second to count.</p>`;
      }
    } else if (phase === 'voting' && me.isGM) {
      const waiting = state.players.filter((p) => p.connected && !p.isBuzzer && !p.voted).length;
      stage = `${winHeadline(who)}<p class="sub">The players are judging the answer. Waiting on ${plural(waiting, 'more vote')}…</p>${tapResults()}`;
    } else if (phase === 'voting') {
      const waiting = state.players.filter((p) => p.connected && !p.isBuzzer && !p.voted).length;
      if (me.isBuzzer) {
        stage = `${winHeadline(who, true)}<p class="sub">Give your answer out loud. The others are judging it.</p>${tapResults()}`;
      } else if (me.myVote === undefined) {
        stage = `${winHeadline(who)}<p class="sub">Was their answer right?${myStrikes() >= state.badSport.warnAt ? ` <br>${I.warn} You have ${myStrikes()} of ${state.badSport.penaltyAt} bad-sport strikes.` : ''}</p>
          <div class="row"><button class="yes" data-vote="1">Correct</button><button class="no" data-vote="0">Wrong</button></div>${tapResults()}`;
      } else {
        stage = `${winHeadline(who)}<p class="sub">You voted <b>${me.myVote ? 'correct' : 'wrong'}</b>. Waiting on ${plural(waiting, 'more vote')}…</p>${tapResults()}`;
      }
    } else if (phase === 'tiebreak') {
      const t = state.tally;
      stage = `<p class="big">It's a tie: ${t.yes}–${t.no}</p>`;
      stage += me.isTiebreaker
        ? `<p class="sub">You were picked at random to break the tie. Was ${who} right?</p>
           <div class="row"><button class="yes" data-tie="1">Correct</button><button class="no" data-tie="0">Wrong</button></div>`
        : `<p class="sub"><b>${esc(state.tiebreakerName)}</b> was picked at random to decide whether ${who} was right.</p>`;
    } else if (phase === 'spending') {
      const waiting = state.players.filter((p) => p.connected && !p.isBuzzer && !p.spent).length;
      if (me.isGM) {
        stage = `<p class="big">${who} got it right!</p><p class="sub">The players are choosing chips. Waiting on ${plural(waiting, 'more player')}…</p>`;
      } else if (me.isBuzzer) {
        stage = `<p class="big">You got it right!</p><p class="sub">Everyone else is choosing a chip. You earn the average.</p>`;
      } else if (me.mySpend === undefined) {
        stage = `<p class="big">${who} got it right!</p><p class="sub">Spend one chip. ${esc(state.buzzerName)} earns the average of all chips spent.</p>${chipGrid()}`;
      } else {
        stage = `<p class="big">You spent a ${me.mySpend}</p><p class="sub">Waiting on ${plural(waiting, 'more player')}…</p>`;
      }
    }

    if (['voting', 'tiebreak', 'spending'].includes(phase)) stage = avatar(state.buzzerName, true) + stage;

    app.innerHTML = `
      <div class="topbar"><span><b>${state.code}</b> · <span class="round-tag">Round ${state.round} · ${STYLES[state.style].name}</span></span><span>${me.isGM ? `${I.crown} Game master` : noChips() ? `Question ${Math.max(1, state.questionNo)} of ${state.questionsPerRound}` : plural(me.chips.length, 'chip') + ' left'}</span></div>
      <section class="stage">${badSportBanners()}${stage}${['armed', 'reveal', 'voting', 'tiebreak'].includes(phase) ? worthLine() : ''}${voidButton()}</section>
      ${playerList({ showProgress: true })}
      <button class="link" id="leave">Leave game</button>`;

    document.getElementById('leave').onclick = leave;
    const buzz = document.getElementById('buzz');
    if (buzz) {
      buzz.addEventListener('pointerdown', (e) => { e.preventDefault(); pressHold(e.timeStamp); });
      buzz.addEventListener('contextmenu', (e) => e.preventDefault()); // a long press mustn't open a menu
    }
    app.querySelectorAll('[data-vote]').forEach((b) => (b.onclick = () => socket.emit('vote', { correct: b.dataset.vote === '1' })));
    app.querySelectorAll('[data-tie]').forEach((b) => (b.onclick = () => socket.emit('tiebreak', { correct: b.dataset.tie === '1' })));
    document.getElementById('next')?.addEventListener('click', () => socket.emit('next'));
    document.getElementById('price')?.addEventListener('click', () => socket.emit('price'));
    document.getElementById('next-fresh')?.addEventListener('click', () => socket.emit('next', { fresh: true }));
    document.getElementById('continue')?.addEventListener('click', () => socket.emit('continue'));
    document.getElementById('classic-buzz')?.addEventListener('pointerdown', (e) => { e.preventDefault(); socket.emit('buzz', {}); }, { once: true });
    setUpCirclePad();
    document.getElementById('void')?.addEventListener('click', () => {
      const early = state.phase === 'armed';
      if (confirm(early ? 'Close the buzzer until you open it again?' : 'Void this buzz? Nobody gains or loses anything.')) socket.emit('void');
    });
    app.querySelectorAll('[data-chip]').forEach((b) => (b.onclick = () => socket.emit('spend', { value: Number(b.dataset.chip) })));
  }

  function renderRoundOver() {
    const next = state.round + 1;
    app.innerHTML = `
      <p class="podium">${I.finish}</p>
      <p class="big">Round ${state.round} of ${state.rounds} is over!</p>
      ${badSportBanners()}${resultBanner()}
      <div class="card">${playerList()}</div>
      <p class="sub">Round ${next}: ${noChips() ? `${state.questionsPerRound} more questions` : 'everyone gets a fresh set of chips'}, and scores carry over.</p>
      ${state.me.isGM ? `${stylePicker(next)}<button id="next-round">Start round ${next}</button>` : `<p class="sub">The game master ${I.crown} is picking how to buzz in for round ${next}…</p>`}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('next-round')?.addEventListener('click', () => socket.emit('nextRound', { style: chosenStyle[next] }));
    wireStylePicker();
    document.getElementById('leave').onclick = leave;
  }

  const antTeamHeadline = () => ({ won: `${I.together} Target reached!`, greens: `${I.block} Three greens!`, lost: `${I.block} Out of blocks!` })[state.ant.result];
  const antTeamSummary = () => {
    const a = state.ant;
    if (a.result === 'won') return `The team scored <b>${a.pot}</b> of ${a.target} points${a.bag ? ` with ${plural(a.bag, 'block')} still in the bag` : ''}. Everyone wins!`;
    if (a.result === 'greens') return `Three green blocks connected, so the team loses, with ${a.pot} of ${a.target} points.`;
    return `The blocks ran out at <b>${a.pot}</b> of ${a.target} points: ${a.target - a.pot} short.`;
  };
  function renderAntTeamOver() {
    setTimeout(antAnimate);
    app.innerHTML = `
      ${stConfetti()}<p class="podium">${state.ant.result === 'won' ? I.together : I.ant}</p>
      <p class="big sim-flip" ${stWinner()}>${antTeamHeadline()}</p>
      <p class="sub">${antTeamSummary()}</p>
      <div class="ant-board-wrap" style="max-width:420px;margin:0 auto;width:100%">${antBoardSvg()}</div>
      ${antScoredCard()}
      <div class="card">${playerList()}</div>
      ${againControls()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  function renderOver() {
    if (FINALES.includes(state.game) && !simFinaleDone()) { // a drum roll, then the winner
      app.innerHTML = `${stSuspense(false, stFinaleWords(state))}<button class="link" id="leave">Leave game</button>`;
      document.getElementById('leave').onclick = leave;
      return;
    }
    if (state.game === 'simpatico') return renderSimOver();
    if (state.game === 'plume') return renderPlumeOver();
    if (state.game === 'sure') return renderSureOver();
    if (state.game === 'commons') return renderComOver();
    if (state.game === 'diner') return renderDinOver();
    if (state.game === 'gerry') return renderGxOver();
    if (state.game === 'dilemma') return renderDilOver();
    if (antTeam()) return renderAntTeamOver();
    if (state.game === 'four' && state.four.mode === 'together') return renderFourTogetherOver();
    const ranked = [...state.players].sort((a, b) => b.score - a.score);
    const instant = state.ant?.instant;
    const top = instant ? state.players.find((p) => p.name === state.ant.winner) : ranked[0];
    const tied = instant ? [top] : ranked.filter((p) => p.score === top.score);
    app.innerHTML = `${stConfetti()}
      ${tied.length > 1 ? `<p class="podium">${I.trophy}</p>` : avatar(top.name, true)}
      <p class="big sim-flip" ${simAt(simShow?.plan.names ?? 0)}>${tied.length > 1 ? `It's a tie between ${tied.map((p) => esc(p.name)).join(' & ')}!` : `${esc(top.name)} wins!`}</p>
      ${badSportBanners()}${resultBanner()}
      ${state.game === 'four' ? fourOverBoard() : ''}
      ${state.game === 'dilemma' ? `<p class="sub">The game lasted <b>${state.dil.rounds} rounds</b>.</p>${dilHistory()}` : ''}
      <p class="sub">${['dilemma', 'four'].includes(state.game) ? '' : state.game === 'anthill' ? (instant ? `${esc(top.name)} connected three green blocks: an automatic win! ${I.ant}` : 'Every block has been played, so the game is over.')
        : state.game === 'library' ? "That's every round. " + mostLiked() : 'Someone spent their last chip in the final round, so the game is over.'}</p>
      ${state.game === 'anthill' ? antScoredCard() : ''}
      <div class="card">${playerList()}</div>
      ${againControls()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  function renderFourTogetherOver() {
    const won = state.four.result === 'won';
    app.innerHTML = `
      ${stConfetti()}<p class="podium">${won ? I.together : I.heartbreak}</p>
      <p class="big sim-flip" ${stWinner()}>${won ? 'Everyone wins!' : 'Out of hearts!'}</p>
      ${fourOverBoard()}
      <div class="card">${playerList()}</div>
      ${againControls()}
      <button class="link" id="leave">Leave game</button>`;
    document.getElementById('again')?.addEventListener('click', () => socket.emit('playAgain'));
    document.getElementById('leave').onclick = leave;
  }

  // The spacebar works as the button on a laptop: press to buzz (classic), or hold and let go (half second).
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || e.repeat || state?.phase !== 'armed' || state.me.isGM) return;
    if (state.style === 'classic') { e.preventDefault(); socket.emit('buzz', {}); }
    if (state.style === 'half') { e.preventDefault(); pressHold(e.timeStamp); }
  });
  document.addEventListener('keyup', (e) => { if (e.code === 'Space') releaseHold(e.timeStamp); });

  render();
