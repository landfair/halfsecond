// gerryxander: a districting game played by cut and freeze, on a map of colored voters. There are two boards:
// - small, for two players: 6×6, up to 2 dots a square (a dot is a voter), 5 districts. It starts with 3 dots of each
//   color, and every census rolls in 3 more of each, so it fills up as you play. A legal district is within 1 dot of
//   the average (rounded).
// - big, for three: 8×8, up to 4 dots a square (a dot is 100 voters), 9 districts. It starts with 90 dots, shared
//   equally, and a census adds one of each color and moves two. A legal district is within 15% of the average, in
//   whole dots: 9–11 at the start.
// Every district is made of orthogonally connected squares. They're numbered from 0 for good: a redrawn district takes
// one of the numbers that aren't frozen. Any square may be left out of every district (OUT): its voters don't vote.
// With the at-large rule, one district at a time may be in more than one piece.
const OUT = -1;
const PARTIES = ['red', 'blue', 'green']; // the first two, with two players
const colorsOf = (cells) => Object.keys(cells[0]); // a square is { red: 2, blue: 1 }, or with three, { red, blue, green }
const dots = (cell) => { let n = 0; for (const color in cell) n += cell[color]; return n; };
const total = (cells) => cells.reduce((s, c) => s + dots(c), 0);
const squaresOf = (map, d) => map.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);

function board({ SIZE, SEATS, PER_SQUARE, START, ADDS, MOVES, range, say }) {
  const SQUARES = SIZE * SIZE;
  /** The smallest and largest legal district, in dots, for a map with these voters. */
  const band = (cells) => range(total(cells) / SEATS);
  /** How many of these squares can't be reached from the first one: 0 if the district is in one piece. */
  function strays(map, d, squares) {
    const seen = new Set([squares[0]]), todo = [squares[0]];
    while (todo.length) for (const j of neighbors(todo.pop())) if (map[j] === d && !seen.has(j)) { seen.add(j); todo.push(j); }
    return squares.length - seen.size;
  }
  /** How many dots a district holds. */
  const population = (map, cells, d) => map.reduce((s, x, i) => s + (x === d ? dots(cells[i]) : 0), 0);

  const neighbors = (i) => {
    const r = Math.floor(i / SIZE), c = i % SIZE, out = [];
    if (r > 0) out.push(i - SIZE);
    if (r < SIZE - 1) out.push(i + SIZE);
    if (c > 0) out.push(i - 1);
    if (c < SIZE - 1) out.push(i + 1);
    return out;
  };

  /** Grow the districts from random seeds, always adding to the smallest one that can still grow. */
  function plainMap(rand) {
    for (;;) {
      const map = Array(SQUARES).fill(-1), size = Array(SEATS).fill(1);
      const seeds = [];
      while (seeds.length < SEATS) { const s = Math.floor(rand() * SQUARES); if (!seeds.includes(s)) seeds.push(s); }
      seeds.forEach((s, d) => { map[s] = d; });
      let left = SQUARES - SEATS;
      while (left) {
        const growable = [...Array(SEATS).keys()].filter((d) => map.some((x, i) => x === d && neighbors(i).some((j) => map[j] === -1)));
        if (!growable.length) break;
        const d = growable.sort((a, b) => size[a] - size[b])[0];
        const edge = [];
        map.forEach((x, i) => { if (x === d) for (const j of neighbors(i)) if (map[j] === -1 && !edge.includes(j)) edge.push(j); });
        map[edge[Math.floor(rand() * edge.length)]] = d;
        size[d]++; left--;
      }
      if (!left && size.every((n) => n * PER_SQUARE >= range(START / SEATS)[1])) return map;
    }
  }

  /** A new map: a plain legal districting, voters scattered over it, and the colors clustered into towns of each party. */
  function generate(rand = Math.random, parties = 2) {
    const plain = plainMap(rand);
    if (START < SEATS * 2) { // a nearly empty board: the dice place the first voters, as they will the rest
      for (;;) {
        const cells = Array.from({ length: SQUARES }, () => Object.fromEntries(PARTIES.slice(0, parties).map((color) => [color, 0])));
        const { events } = grow(cells, rand, 0), map = repair(plain, cells, [], { rand });
        if (map) return { cells, map, events };
      }
    }
    const [MIN_DOTS, MAX_DOTS] = range(START / SEATS);
    // Each district gets 9–11 dots, 90 in all.
    const want = Array(SEATS).fill(START / SEATS);
    for (let n = 0; n < 4; n++) {
      const a = Math.floor(rand() * SEATS), b = Math.floor(rand() * SEATS);
      if (a !== b && want[a] < MAX_DOTS && want[b] > MIN_DOTS) { want[a]++; want[b]--; }
    }
    const count = Array(SQUARES).fill(0);
    want.forEach((n, d) => {
      const squares = plain.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);
      for (let k = 0; k < n; k++) {
        const open = squares.filter((i) => count[i] < PER_SQUARE);
        count[open[Math.floor(rand() * open.length)]]++;
      }
    });
    // Color: three centers for each party; a dot leans toward the parties near it, with some mixing, and each party
    // gets the same number of dots.
    const colors = PARTIES.slice(0, parties);
    const centers = Array.from({ length: 3 * parties }, (_, k) => ({ color: colors[k % parties], r: rand() * (SIZE - 1), c: rand() * (SIZE - 1) }));
    const pull = (i, color) => centers.reduce((t, p) => t + (p.color === color ? Math.exp(-((p.r - Math.floor(i / SIZE)) ** 2 + (p.c - (i % SIZE)) ** 2) / 6) : 0), 0);
    const wishes = [];
    let dot = 0;
    count.forEach((n, i) => {
      const pulls = colors.map((color) => pull(i, color)), all = pulls.reduce((a, b) => a + b, 1e-9);
      for (let k = 0; k < n; k++, dot++) colors.forEach((color, p) => wishes.push({ dot, i, color, key: pulls[p] / all + (rand() - 0.5) * 0.35 }));
    });
    wishes.sort((a, b) => b.key - a.key);
    const cells = Array.from({ length: SQUARES }, () => Object.fromEntries(colors.map((color) => [color, 0])));
    const left = Object.fromEntries(colors.map((color) => [color, START / parties])), placed = new Set();
    for (const w of wishes) if (!placed.has(w.dot) && left[w.color]) { placed.add(w.dot); left[w.color]--; cells[w.i][w.color]++; }
    return { cells, map: plain };
  }

  /**
   * Is `map` a legal districting of the squares outside the frozen districts? Frozen squares are taken from `old`;
   * every other square must carry one of the unfrozen district numbers or be left out (OUT). Each of those districts
   * must be used, connected, and within the band. With `atLarge`, one district may be in more than one piece; a frozen
   * one that is uses that up. Returns { ok, map, errors }.
   */
  function check(map, old, cells, frozen, atLarge = false) {
    const open = [...Array(SEATS).keys()].filter((d) => !frozen.includes(d));
    if (!Array.isArray(map) || map.length !== SQUARES) return { ok: false, errors: ['That isn’t a whole map.'] };
    const out = map.map((d, i) => (frozen.includes(old[i]) ? old[i] : d));
    const errors = [], [lo, hi] = band(cells), apart = [];
    if (out.some((d, i) => !frozen.includes(old[i]) && d !== OUT && !open.includes(d))) return { ok: false, errors: ['Every square has to be in an open district, or left out.'] };
    for (const d of open) {
      const squares = squaresOf(out, d);
      if (!squares.length) { errors.push({ d, text: 'is empty' }); continue; }
      const n = squares.reduce((s, i) => s + dots(cells[i]), 0);
      if (n < lo) errors.push({ d, text: `has only ${say(n)} (${say(lo)} at least)` });
      if (n > hi) errors.push({ d, text: `has ${say(n)} (${say(hi)} at most)` });
      if (strays(out, d, squares)) apart.push(d);
    }
    const used = atLarge && frozen.some((d) => { const q = squaresOf(out, d); return q.length && strays(out, d, q); });
    if (apart.length > (atLarge && !used ? 1 : 0)) for (const d of apart) errors.push({ d, text: atLarge ? 'is in more than one piece, and only one district may be' : 'is in more than one piece' });
    return { ok: !errors.length, map: out, errors };
  }

  /** Each district's voters by color, and who carries it: the color with the most there, or 'tie'. */
  function tally(map, cells) {
    const colors = colorsOf(cells);
    return [...Array(SEATS).keys()].map((d) => {
      const votes = Object.fromEntries(colors.map((color) => [color, map.reduce((t, x, i) => t + (x === d ? cells[i][color] : 0), 0)]));
      const most = Math.max(...Object.values(votes)), first = colors.filter((color) => votes[color] === most);
      return { d, ...votes, winner: first.length === 1 ? first[0] : 'tie' };
    });
  }

  /**
   * The census, played with two dice as it would be on a table: six-sided for the small board, eight-sided for the big
   * one. One die gives the column (a, b, c…, left to right), the other the row (1, 2, 3…, top to bottom).
   * - New voters move in, the colors taking turns (3 of each on the small board, 1 on the big one): roll for a square,
   *   rerolling while it's full.
   * - On the big board, two voters then move next door: roll for a square, rerolling until it has a voter with an open square beside it;
   *   then roll one die for who goes where: 1 red north, 2 blue north, 3 red east, 4 blue east, 5 red south,
   *   6 blue south, 7 red west, 8 blue west. Reroll if that way is off the board or full; if there's no voter of
   *   that color in the square, the other color goes.
   *   With three colors, roll both dice for that: one for the way (1–2 north, 3–4 east, 5–6 south, 7–8 west), the other
   *   for the color (1–2 red, 3–4 blue, 5–6 green, 7–8 roll again). If that color isn't there, the next one goes.
   * Changes `cells`, and returns every roll, so the screens can play them back: { events: [...] }.
   */
  const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // north, east, south, west, as [column, row] steps
  function grow(cells, rand = Math.random, moves = MOVES) {
    const colors = colorsOf(cells);
    const die = () => 1 + Math.floor(rand() * SIZE), d8 = () => 1 + Math.floor(rand() * 8), room = (i) => dots(cells[i]) < PER_SQUARE;
    const step = (i, dir) => { const c = (i % SIZE) + DIRS[dir][0], r = Math.floor(i / SIZE) + DIRS[dir][1]; return c >= 0 && c < SIZE && r >= 0 && r < SIZE ? r * SIZE + c : -1; };
    const square = (ok) => {
      const rolls = [];
      for (let t = 0; t < 500; t++) { const c = die(), r = die(), i = (r - 1) * SIZE + (c - 1); rolls.push([c, r]); if (ok(i)) return { i, rolls }; }
      return null; // can't happen: neither board gets close to full
    };
    const events = [];
    for (let k = 0; k < ADDS * colors.length; k++) {
      const color = colors[k % colors.length], at = square(room);
      if (!at) continue;
      cells[at.i][color]++;
      events.push({ kind: 'add', color, rolls: at.rolls, i: at.i });
    }
    for (let n = 0; n < moves; n++) {
      const at = square((i) => dots(cells[i]) > 0 && DIRS.some((_, k) => step(i, k) >= 0 && room(step(i, k))));
      if (!at) continue;
      const turns = [];
      let to = -1, pick;
      while (to < 0) {
        const way = d8(), who = colors.length > 2 ? d8() : null;
        turns.push(who ? [way, who] : way);
        pick = who ? Math.floor((who - 1) / 2) : (way + 1) % 2; // which color: with two, odd is red and even is blue
        const j = step(at.i, Math.floor((way - 1) / 2));
        if (pick < colors.length && j >= 0 && room(j)) to = j;
      }
      while (!cells[at.i][colors[pick]]) pick = (pick + 1) % colors.length;
      const color = colors[pick];
      cells[at.i][color]--; cells[to][color]++;
      events.push({ kind: 'move', color, rolls: at.rolls, turns, from: at.i, to });
    }
    return { events };
  }

  /** A square's name on the board: its column's letter, then its row (top to bottom). */
  const squareName = (i) => `${'abcdefgh'[i % SIZE]}${Math.floor(i / SIZE) + 1}`;

  /**
   * Look for a legal map that keeps the frozen districts, starting from `map`: a local search that moves one square at a
   * time to a neighboring district, or leaves it out, preferring moves that bring the districts closer to legal. Squares
   * it had to leave out go back into a district where they fit. Returns the legal map, or null if it found none. Used
   * to make sure a census never leaves the players without a legal move.
   */
  function repair(map, cells, frozen, { atLarge = false, rand = Math.random, tries = 20, steps = 3000 } = {}) {
    const [lo, hi] = band(cells), open = [...Array(SEATS).keys()].filter((d) => !frozen.includes(d));
    const used = atLarge && frozen.some((d) => { const q = squaresOf(map, d); return q.length && strays(map, d, q); });
    const roam = atLarge && !used; // one open district may be scattered
    // This runs thousands of times a search, so it's written for speed: one flood fill over the whole board.
    const near = Array.from({ length: SQUARES }, (_, i) => neighbors(i)), weight = cells.map(dots);
    const seen = new Uint8Array(SQUARES), todo = new Uint8Array(SQUARES), pop = new Int32Array(SEATS), size = new Int32Array(SEATS), first = new Int32Array(SEATS);
    const badness = (m) => {
      let b = 0, most = 0;
      pop.fill(0); size.fill(0); seen.fill(0); first.fill(-1);
      for (let i = 0; i < SQUARES; i++) { const d = m[i]; if (d !== OUT) { pop[d] += weight[i]; size[d]++; if (first[d] < 0) first[d] = i; } }
      for (const d of open) {
        if (!size[d]) { b += 100; continue; }
        let n = 1, reached = 1;
        todo[0] = first[d]; seen[first[d]] = 1;
        while (n) for (const j of near[todo[--n]]) if (m[j] === d && !seen[j]) { seen[j] = 1; reached++; todo[n++] = j; }
        const far = (size[d] - reached) * 3;
        b += (pop[d] < lo ? lo - pop[d] : pop[d] > hi ? pop[d] - hi : 0) + far;
        if (far > most) most = far;
      }
      return roam ? b - most : b;
    };
    for (let t = 0; t < tries; t++) {
      let m = [...map], b = badness(m);
      for (let k = 0; k < steps && b > 0; k++) {
        const i = Math.floor(rand() * SQUARES);
        if (frozen.includes(m[i])) continue;
        const to = [...near[i].map((j) => m[j]).filter((d) => d !== m[i] && d !== OUT && !frozen.includes(d)), ...open.filter((d) => !m.includes(d))];
        if (m[i] !== OUT) to.push(OUT);
        if (roam && rand() < 0.3) { const d = open[Math.floor(rand() * open.length)]; if (d !== m[i]) to.push(d); }
        if (!to.length) continue;
        const next = [...m]; next[i] = to[Math.floor(rand() * to.length)];
        const nb = badness(next);
        if (nb <= b || rand() < 0.02) { m = next; b = nb; }
      }
      if (b !== 0) continue;
      for (let more = true; more;) {
        more = false;
        for (let i = 0; i < SQUARES; i++) {
          if (m[i] !== OUT || map[i] === OUT) continue; // left out on purpose: leave it
          const d = neighbors(i).map((j) => m[j]).find((x) => { if (x === OUT || frozen.includes(x)) return false; const next = [...m]; next[i] = x; return badness(next) === 0; });
          if (d != null) { m[i] = d; more = true; }
        }
      }
      if (check(m, m, cells, frozen, atLarge).ok) return m;
    }
    return null;
  }

  return { OUT, PARTIES, colorsOf, dots, repair, squareName, SIZE, SQUARES, SEATS, START, PER_SQUARE, neighbors, generate, check, tally, band, total, population, grow };
}

const big = board({
  SIZE: 8, SEATS: 9, PER_SQUARE: 4, START: 90, ADDS: 1, MOVES: 2,
  range: (avg) => [Math.ceil(avg * 0.85 - 1e-9), Math.floor(avg * 1.15 + 1e-9)],
  say: (n) => `${(n * 100).toLocaleString('en-US')} people`,
});
const small = board({
  SIZE: 6, SEATS: 5, PER_SQUARE: 2, START: 6, ADDS: 3, MOVES: 0,
  range: (avg) => [Math.max(0, Math.round(avg) - 1), Math.round(avg) + 1],
  say: (n) => `${n} voter${n === 1 ? '' : 's'}`,
});
/** The board these squares are from. */
const boardOf = (cells) => (cells.length === small.SQUARES ? small : big);

module.exports = { big, small, boardOf, OUT, PARTIES, colorsOf, dots, total };
