// gerryxander: a districting game played by cut and freeze, on a 6×6 map of colored voters, up to 2 a square. Two
// players share it out into 5 districts, three into 9. It starts with 6 voters, the same number of each color, and
// every census rolls in 3 more of each, so it fills up as you play.
// Every square belongs to a district. A district is all in one piece: its squares touch side to side or corner to
// corner, but two districts can't cross at the same corner. It holds within 1 voter of the average (rounded).
// Districts are numbered from 0 for good: a redrawn district takes one of the numbers that aren't frozen. A square can
// be OUT, in no district, only while someone's drawing.
const OUT = -1;
const PARTIES = ['red', 'blue', 'green']; // the first two, with two players
const SIZE = 6, SQUARES = SIZE * SIZE, PER_SQUARE = 2;
const START = 6; // voters on a new map, in all
const ADDS = 3; // voters of each color in a census
const colorsOf = (cells) => Object.keys(cells[0]); // a square is { red: 2, blue: 0 }, or with three, { red, blue, green }
const dots = (cell) => { let n = 0; for (const color in cell) n += cell[color]; return n; };
const total = (cells) => cells.reduce((s, c) => s + dots(c), 0);
const squaresOf = (map, d) => map.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);
/** How many voters a district holds. */
const population = (map, cells, d) => map.reduce((s, x, i) => s + (x === d ? dots(cells[i]) : 0), 0);
const voters = (n) => `${n} voter${n === 1 ? '' : 's'}`;

/** The squares that touch this one: side to side, then (unless `sides` is all you want) corner to corner. */
function around(i, sides = false) {
  const r = Math.floor(i / SIZE), c = i % SIZE, out = [];
  for (const [y, x] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]].slice(0, sides ? 4 : 8)) {
    if (r + y >= 0 && r + y < SIZE && c + x >= 0 && c + x < SIZE) out.push(i + y * SIZE + x);
  }
  return out;
}
const NEAR = Array.from({ length: SQUARES }, (_, i) => around(i)), SIDES = Array.from({ length: SQUARES }, (_, i) => around(i, true));
const neighbors = (i) => NEAR[i];

/** Where four squares meet with one district on one diagonal and another on the other, they cross: [[d, e], …]. */
const CORNERS = [];
for (let i = 0; i < SQUARES - SIZE; i++) if (i % SIZE < SIZE - 1) CORNERS.push(i); // the top left square of each four
const crossed = (m, i) => m[i] === m[i + SIZE + 1] && m[i + 1] === m[i + SIZE] && m[i] !== m[i + 1] && m[i] !== OUT && m[i + 1] !== OUT;
const crossings = (m) => CORNERS.filter((i) => crossed(m, i)).map((i) => [m[i], m[i + 1]].sort((a, b) => a - b));

/** A square's name on the board: its column's letter, then its row (top to bottom). */
const squareName = (i) => `${'abcdef'[i % SIZE]}${Math.floor(i / SIZE) + 1}`;

/**
 * The census, played with two six-sided dice as it would be on a table: one gives the column (a, b, c…, left to
 * right), the other the row (1, 2, 3…, top to bottom). The colors take turns, 3 voters each; roll again if the square
 * is full. Changes `cells`, and returns every roll, so the screens can play them back: { events: [...] }.
 */
function grow(cells, rand = Math.random) {
  const colors = colorsOf(cells), die = () => 1 + Math.floor(rand() * SIZE), events = [];
  for (let k = 0; k < ADDS * colors.length; k++) add(cells, colors[k % colors.length], die, events);
  return { events };
}
function add(cells, color, die, events) {
  if (total(cells) >= SQUARES * PER_SQUARE) return; // can't happen: a game ends with far fewer
  const rolls = [];
  for (;;) {
    const c = die(), r = die(), i = (r - 1) * SIZE + (c - 1);
    rolls.push([c, r]);
    if (dots(cells[i]) >= PER_SQUARE) continue;
    cells[i][color]++;
    events.push({ color, rolls, i });
    return;
  }
}

function board(SEATS, players) {
  const ALL = [...Array(SEATS).keys()];
  /** The smallest and largest legal district, in voters, for a map with these voters. */
  const band = (cells) => { const avg = Math.round(total(cells) / SEATS); return [Math.max(0, avg - 1), avg + 1]; };

  /** Grow the districts from random seeds, side to side, always adding to the smallest one that can still grow. */
  function plainMap(rand) {
    for (;;) {
      const map = Array(SQUARES).fill(OUT), size = Array(SEATS).fill(1), seeds = [];
      while (seeds.length < SEATS) { const s = Math.floor(rand() * SQUARES); if (!seeds.includes(s)) seeds.push(s); }
      seeds.forEach((s, d) => { map[s] = d; });
      let left = SQUARES - SEATS;
      while (left) {
        const growable = ALL.filter((d) => map.some((x, i) => x === d && SIDES[i].some((j) => map[j] === OUT)));
        const d = growable.sort((a, b) => size[a] - size[b])[0], edge = [];
        map.forEach((x, i) => { if (x === d) for (const j of SIDES[i]) if (map[j] === OUT && !edge.includes(j)) edge.push(j); });
        map[edge[Math.floor(rand() * edge.length)]] = d;
        size[d]++; left--;
      }
      if (size.every((n) => n > 1)) return map;
    }
  }

  /** A new map: the dice place the first voters, on a plain legal districting. `events` are the rolls, as in a census. */
  function generate(rand = Math.random) {
    const colors = PARTIES.slice(0, players), die = () => 1 + Math.floor(rand() * SIZE);
    for (;;) {
      const cells = Array.from({ length: SQUARES }, () => Object.fromEntries(colors.map((color) => [color, 0]))), events = [];
      for (let k = 0; k < START; k++) add(cells, colors[k % colors.length], die, events);
      const map = repair(plainMap(rand), cells, [], { rand });
      if (map) return { cells, map, events };
    }
  }

  /** How many of these squares can't be reached from the first one: 0 if the district is in one piece. */
  function strays(map, d, squares) {
    const seen = new Set([squares[0]]), todo = [squares[0]];
    while (todo.length) for (const j of NEAR[todo.pop()]) if (map[j] === d && !seen.has(j)) { seen.add(j); todo.push(j); }
    return squares.length - seen.size;
  }

  /**
   * Is `map` a legal districting of the squares outside the frozen districts? Frozen squares are taken from `old`;
   * every other square must carry one of the unfrozen district numbers. Each of those districts must be used, in one
   * piece, and within the band, and no two may cross at a corner. Returns { ok, map, errors }: an error is a sentence,
   * or { d, text } for one district.
   */
  function check(map, old, cells, frozen) {
    if (!Array.isArray(map) || map.length !== SQUARES) return { ok: false, errors: ['That isn’t a whole map.'] };
    const open = ALL.filter((d) => !frozen.includes(d)), out = map.map((d, i) => (frozen.includes(old[i]) ? old[i] : d));
    if (out.some((d, i) => !frozen.includes(old[i]) && !open.includes(d))) return { ok: false, errors: ['Every square has to be in a district that isn’t frozen.'] };
    const errors = [], [lo, hi] = band(cells);
    for (const d of open) {
      const squares = squaresOf(out, d), n = population(out, cells, d);
      if (!squares.length) { errors.push({ d, text: 'is empty' }); continue; }
      if (n < lo) errors.push({ d, text: `has only ${voters(n)} (${lo} at least)` });
      if (n > hi) errors.push({ d, text: `has ${voters(n)} (${hi} at most)` });
      if (strays(out, d, squares)) errors.push({ d, text: 'is in more than one piece' });
    }
    for (const [a, b] of crossings(out)) errors.push(`Districts ${a + 1} and ${b + 1} cross at a corner.`);
    return { ok: !errors.length, map: out, errors };
  }

  /** Each district's voters by color, and who carries it: the color with the most there, or 'tie'. */
  function tally(map, cells) {
    const colors = colorsOf(cells);
    return ALL.map((d) => {
      const votes = Object.fromEntries(colors.map((color) => [color, map.reduce((t, x, i) => t + (x === d ? cells[i][color] : 0), 0)]));
      const most = Math.max(...Object.values(votes)), first = colors.filter((color) => votes[color] === most);
      return { d, ...votes, winner: first.length === 1 ? first[0] : 'tie' };
    });
  }

  /**
   * Look for a legal map that keeps the frozen districts, starting from `map` (which may have OUT squares): a local
   * search that moves one square at a time to a district it touches, preferring moves that bring the map closer to
   * legal. Returns the legal map, or null if it found none. Used for "make it legal", and to make sure a census never
   * leaves the players without a legal move.
   */
  function repair(map, cells, frozen, { rand = Math.random, tries = 20, steps = 3000 } = {}) {
    const [lo, hi] = band(cells), open = ALL.filter((d) => !frozen.includes(d));
    // This runs thousands of times a search, so it's written for speed: one flood fill over the whole board.
    const weight = cells.map(dots), seen = new Uint8Array(SQUARES), todo = new Uint8Array(SQUARES), pop = new Int32Array(SEATS), size = new Int32Array(SEATS), first = new Int32Array(SEATS);
    const badness = (m) => {
      let b = 0;
      pop.fill(0); size.fill(0); seen.fill(0); first.fill(-1);
      for (let i = 0; i < SQUARES; i++) { const d = m[i]; if (d === OUT) { b += 3; continue; } pop[d] += weight[i]; size[d]++; if (first[d] < 0) first[d] = i; }
      for (const i of CORNERS) if (crossed(m, i)) b += 2;
      for (const d of open) {
        if (!size[d]) { b += 100; continue; }
        let n = 1, reached = 1;
        todo[0] = first[d]; seen[first[d]] = 1;
        while (n) for (const j of NEAR[todo[--n]]) if (m[j] === d && !seen[j]) { seen[j] = 1; reached++; todo[n++] = j; }
        b += (pop[d] < lo ? lo - pop[d] : pop[d] > hi ? pop[d] - hi : 0) + (size[d] - reached) * 3;
      }
      return b;
    };
    for (let t = 0; t < tries; t++) {
      let m = [...map], b = badness(m);
      for (let k = 0; k < steps && b > 0; k++) {
        const i = Math.floor(rand() * SQUARES);
        if (frozen.includes(m[i])) continue;
        const to = [...NEAR[i].map((j) => m[j]).filter((d) => d !== m[i] && d !== OUT && !frozen.includes(d)), ...open.filter((d) => !m.includes(d))];
        if (!to.length) continue;
        const next = [...m]; next[i] = to[Math.floor(rand() * to.length)];
        const nb = badness(next);
        if (nb <= b || rand() < 0.02) { m = next; b = nb; }
      }
      if (b === 0 && check(m, m, cells, frozen).ok) return m;
    }
    return null;
  }

  return { SEATS, generate, check, tally, band, repair };
}

const two = board(5, 2), three = board(9, 3);
/** The rules for the number of colors on this map. */
const boardOf = (cells) => (colorsOf(cells).length > 2 ? three : two);

module.exports = { two, three, boardOf, OUT, PARTIES, SIZE, SQUARES, PER_SQUARE, START, ADDS, CORNERS, colorsOf, dots, total, population, neighbors, crossings, crossed, squareName, grow };
