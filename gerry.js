// gerryxander: a two-player districting game on an 8×8 map of red and blue voters, played by cut and freeze.
// Each square (a town) holds up to 4 dots, each dot 100 voters. There are exactly 90 dots, 45 of each color, so
// the map splits into 9 districts of 900–1,100 voters (9–11 dots), each made of orthogonally connected squares.
// Districts are numbered 0–8 for good: a redrawn district takes one of the numbers that aren't frozen.
const SIZE = 8;
const SQUARES = SIZE * SIZE;
const SEATS = 9;
const MIN_DOTS = 9;
const MAX_DOTS = 11;
const TOTAL = 90;
const PER_SQUARE = 4;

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
 * every other square must carry one of the unfrozen district numbers, each of which must be used, connected, and
 * hold 9–11 dots. Returns { ok, map, errors }.
 */
function check(map, old, cells, frozen) {
  const open = [...Array(SEATS).keys()].filter((d) => !frozen.includes(d));
  if (!Array.isArray(map) || map.length !== SQUARES) return { ok: false, errors: ['That isn’t a whole map.'] };
  const out = map.map((d, i) => (frozen.includes(old[i]) ? old[i] : d));
  const errors = [];
  if (out.some((d, i) => !frozen.includes(old[i]) && !open.includes(d))) return { ok: false, errors: ['Every square has to be in a district.'] };
  for (const d of open) {
    const squares = out.map((x, i) => (x === d ? i : -1)).filter((i) => i >= 0);
    if (!squares.length) { errors.push({ d, text: 'is empty' }); continue; }
    const n = squares.reduce((s, i) => s + dots(cells[i]), 0);
    if (n < MIN_DOTS) errors.push({ d, text: `has only ${(n * 100).toLocaleString('en-US')} people (900 at least)` });
    if (n > MAX_DOTS) errors.push({ d, text: `has ${(n * 100).toLocaleString('en-US')} people (1,100 at most)` });
    const seen = new Set([squares[0]]), todo = [squares[0]];
    while (todo.length) for (const j of neighbors(todo.pop())) if (out[j] === d && !seen.has(j)) { seen.add(j); todo.push(j); }
    if (seen.size !== squares.length) errors.push({ d, text: 'is in more than one piece' });
  }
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

module.exports = { SIZE, SQUARES, SEATS, MIN_DOTS, MAX_DOTS, TOTAL, PER_SQUARE, neighbors, generate, check, tally };
