// gerryxander: a two-player districting game on an 8×8 map of red and blue voters, played by cut and freeze.
// Each square (a town) holds up to 4 dots, each dot 100 voters. There are exactly 90 dots, 45 of each color, so
// the map splits into 9 districts of 900–1,100 voters (9–11 dots), each made of orthogonally connected squares.
// Districts are numbered 0–8 for good: a redrawn district takes one of the numbers that aren't frozen.
// As the game goes on, a census adds voters and moves some (see grow), so a district's legal size is measured
// against the average: within 15% of it, in whole dots. At the start (90 dots) that's 9–11 dots.
// Any square may be left out of every district (OUT): its voters don't vote. The districts' minimum size is what
// limits how many. With the at-large rule, one district at a time may be in more than one piece.
const OUT = -1;
const SIZE = 8;
const SQUARES = SIZE * SIZE;
const SEATS = 9;
const MIN_DOTS = 9;
const MAX_DOTS = 11;
const TOTAL = 90;
const PER_SQUARE = 4;
const TOLERANCE = 0.15;
const total = (cells) => cells.reduce((s, c) => s + c.red + c.blue, 0);
/** The smallest and largest legal district, in dots, for a map with these voters. */
const band = (cells) => { const avg = total(cells) / SEATS; return [Math.ceil(avg * (1 - TOLERANCE) - 1e-9), Math.floor(avg * (1 + TOLERANCE) + 1e-9)]; };
const people = (n) => (n * 100).toLocaleString('en-US');
/** How many of these squares can't be reached from the first one: 0 if the district is in one piece. */
function strays(map, d, squares) {
  const seen = new Set([squares[0]]), todo = [squares[0]];
  while (todo.length) for (const j of neighbors(todo.pop())) if (map[j] === d && !seen.has(j)) { seen.add(j); todo.push(j); }
  return squares.length - seen.size;
}
const squaresOf = (map, d) => map.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);
/** How many dots a district holds. */
const population = (map, cells, d) => map.reduce((s, x, i) => s + (x === d ? cells[i].red + cells[i].blue : 0), 0);

const neighbors = (i) => {
  const r = Math.floor(i / SIZE), c = i % SIZE, out = [];
  if (r > 0) out.push(i - SIZE);
  if (r < SIZE - 1) out.push(i + SIZE);
  if (c > 0) out.push(i - 1);
  if (c < SIZE - 1) out.push(i + 1);
  return out;
};
const dots = (cell) => cell.red + cell.blue;

/** Grow 9 districts from random seeds, always adding to the smallest one that can still grow. */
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
    if (!left && size.every((n) => n * PER_SQUARE >= MAX_DOTS)) return map;
  }
}

/** A new map: a plain legal districting, voters scattered over it, and the colors clustered into towns of each party. */
function generate(rand = Math.random) {
  const plain = plainMap(rand);
  // Each district gets 9–11 dots, 90 in all.
  const want = Array(SEATS).fill(TOTAL / SEATS);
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
  // Color: three centers for each party; a dot leans toward the nearer party, with some mixing.
  const centers = Array.from({ length: 6 }, (_, k) => ({ party: k % 2 ? 'blue' : 'red', r: rand() * (SIZE - 1), c: rand() * (SIZE - 1) }));
  const lean = (i) => {
    const r = Math.floor(i / SIZE), c = i % SIZE;
    let red = 0, blue = 0;
    for (const p of centers) { const w = Math.exp(-((p.r - r) ** 2 + (p.c - c) ** 2) / 6); if (p.party === 'red') red += w; else blue += w; }
    return red / (red + blue + 1e-9);
  };
  const all = [];
  count.forEach((n, i) => { for (let k = 0; k < n; k++) all.push({ i, key: lean(i) + (rand() - 0.5) * 0.5 }); });
  all.sort((a, b) => b.key - a.key);
  const cells = Array.from({ length: SQUARES }, () => ({ red: 0, blue: 0 }));
  all.forEach((d, k) => { cells[d.i][k < TOTAL / 2 ? 'red' : 'blue']++; });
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
    if (n < lo) errors.push({ d, text: `has only ${people(n)} people (${people(lo)} at least)` });
    if (n > hi) errors.push({ d, text: `has ${people(n)} people (${people(hi)} at most)` });
    if (strays(out, d, squares)) apart.push(d);
  }
  const used = atLarge && frozen.some((d) => { const q = squaresOf(out, d); return q.length && strays(out, d, q); });
  if (apart.length > (atLarge && !used ? 1 : 0)) for (const d of apart) errors.push({ d, text: atLarge ? 'is in more than one piece, and only one district may be' : 'is in more than one piece' });
  return { ok: !errors.length, map: out, errors };
}

/** Each district's voters and who carries it ('red', 'blue' or 'tie'). */
function tally(map, cells) {
  return [...Array(SEATS).keys()].map((d) => {
    let red = 0, blue = 0;
    map.forEach((x, i) => { if (x === d) { red += cells[i].red; blue += cells[i].blue; } });
    return { d, red, blue, winner: red > blue ? 'red' : blue > red ? 'blue' : 'tie' };
  });
}

/**
 * The census, played with two eight-sided dice as it would be on a table. One die gives the column (a–h, left to
 * right), the other the row (1–8, top to bottom).
 * - Two new voters move in, one red and one blue: roll for a square, rerolling while it's full.
 * - Then two voters move next door: roll for a square, rerolling until it has a voter with an open square beside it;
 *   then roll one die for who goes where: 1 red north, 2 blue north, 3 red east, 4 blue east, 5 red south,
 *   6 blue south, 7 red west, 8 blue west. Reroll if that way is off the board or full; if there's no voter of
 *   that color in the square, the other color goes.
 * Changes `cells`, and returns every roll, so the screens can play them back: { events: [...] }.
 */
const DIRS = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // north, east, south, west, as [column, row] steps
function grow(cells, rand = Math.random) {
  const d8 = () => 1 + Math.floor(rand() * 8), room = (i) => dots(cells[i]) < PER_SQUARE;
  const step = (i, dir) => { const c = (i % SIZE) + DIRS[dir][0], r = Math.floor(i / SIZE) + DIRS[dir][1]; return c >= 0 && c < SIZE && r >= 0 && r < SIZE ? r * SIZE + c : -1; };
  const square = (ok) => {
    const rolls = [];
    for (let t = 0; t < 500; t++) { const c = d8(), r = d8(), i = (r - 1) * SIZE + (c - 1); rolls.push([c, r]); if (ok(i)) return { i, rolls }; }
    return null; // can't happen with fewer than about 250 voters
  };
  const events = [];
  for (const color of ['red', 'blue']) {
    const at = square(room);
    if (!at) continue;
    cells[at.i][color]++;
    events.push({ kind: 'add', color, rolls: at.rolls, i: at.i });
  }
  for (let n = 0; n < 2; n++) {
    const at = square((i) => dots(cells[i]) > 0 && DIRS.some((_, k) => step(i, k) >= 0 && room(step(i, k))));
    if (!at) continue;
    const turns = [];
    let to = -1, face;
    while (to < 0) { face = d8(); turns.push(face); const j = step(at.i, Math.floor((face - 1) / 2)); if (j >= 0 && room(j)) to = j; }
    let color = face % 2 ? 'red' : 'blue';
    if (!cells[at.i][color]) color = color === 'red' ? 'blue' : 'red';
    cells[at.i][color]--; cells[to][color]++;
    events.push({ kind: 'move', color, rolls: at.rolls, turns, from: at.i, to });
  }
  return { events };
}

/** A square's name on the board: column a–h, row 1–8 (top to bottom). */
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

module.exports = { OUT, repair, squareName, SIZE, SQUARES, SEATS, MIN_DOTS, MAX_DOTS, TOTAL, PER_SQUARE, TOLERANCE, neighbors, generate, check, tally, band, total, population, grow };
