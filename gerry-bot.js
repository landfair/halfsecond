// The gerryxander bot: no AI service, just a search. It knows only what both players can see.
// What a district is worth to it once frozen: a seat if it's winning there (or a loss, if a rival is), and the voters
// that takes out of play. Winning by a little is good; so is losing one packed with the other side's voters.
// On its turn it freezes the district worth most to it, then redraws the rest so that whichever one its opponent
// freezes next, it does well: the worst of them counts as much as the average. When its map is the one that gets
// voted on, it just wins all it can. The two numbers below were tuned by playing it against itself: it beats a bot
// that only ever draws the best map for right now about 57% to 29% (the rest are ties).
const Gerry = require('./gerry');
const { OUT } = Gerry;
const PACKING = 0.1; // what one voter's lead, locked away in a frozen district, is worth in seats
const AVERAGE = 1; // how much the average open district counts, next to the worst one

/** gx: { cells, map, order (frozen districts), freezable, known, atLarge, step }. Returns { freeze, map }. */
function plan(gx, color, { maxMoves = 16, steps = 25000, rand = Math.random, packing = PACKING, average = AVERAGE } = {}) {
  const { SQUARES, SEATS, neighbors, check, repair, band } = Gerry.boardOf(gx.cells), NEAR = Array.from({ length: SQUARES }, (_, i) => neighbors(i));
  const { cells, atLarge } = gx, colors = Gerry.colorsOf(cells), N = colors.length, me = colors.indexOf(color), rivals = N - 1;
  const votes = cells.map((c) => colors.map((x) => c[x])), weight = cells.map(Gerry.dots);
  /** The seat (1 for it, 0 for a tie, and a rival's seat shared out as a loss), and its lead over the best rival. */
  const result = (v) => {
    let top = 0, tied = false;
    for (let p = 0; p < N; p++) if (p !== me) { if (v[p] > top) { top = v[p]; tied = false; } else if (v[p] === top) tied = true; }
    return { seat: v[me] > top ? 1 : v[me] === top || tied ? 0 : -1 / rivals, lead: v[me] - top };
  };
  const worth = (v) => { let others = 0; for (let p = 0; p < N; p++) if (p !== me) others += v[p]; return result(v).seat - packing * (v[me] - others / rivals); };
  const votesIn = (map, d) => colors.map((_, p) => map.reduce((t, x, i) => t + (x === d ? votes[i][p] : 0), 0));
  const last = gx.step + 1 >= maxMoves;

  let freeze = null;
  if (gx.step > 0 && gx.freezable.length) {
    const value = (d) => worth(votesIn(gx.map, d)) + rand() * 0.01;
    freeze = gx.freezable.map((d) => [value(d), d]).sort((a, b) => b[0] - a[0])[0][1];
  }
  const frozen = [...gx.order, ...(freeze != null ? [freeze] : [])], open = [...Array(SEATS).keys()].filter((d) => !frozen.includes(d));
  if (open.length < 2) return { freeze, map: gx.map };
  const legal = (m) => check(m, gx.map, cells, frozen, atLarge).ok;
  const start = legal(gx.map) ? gx.map : gx.known?.[freeze ?? 'none'] ?? repair(gx.map, cells, frozen, { atLarge });
  if (!start) return null;

  // Search: change a square or two at a time, always staying legal, and slowly stop accepting changes for the worse.
  const [lo, hi] = band(cells), m = [...start];
  const pop = new Int32Array(SEATS), held = Array.from({ length: SEATS }, () => Array(N).fill(0)), size = new Int32Array(SEATS), apart = new Uint8Array(SEATS);
  const seen = new Int32Array(SQUARES), todo = new Int32Array(SQUARES);
  let mark = 0;
  const scattered = (d) => {
    const s = m.indexOf(d);
    if (s < 0) return 0;
    let n = 1, reached = 1;
    mark++; todo[0] = s; seen[s] = mark;
    while (n) for (const j of NEAR[todo[--n]]) if (m[j] === d && seen[j] !== mark) { seen[j] = mark; reached++; todo[n++] = j; }
    return reached < size[d] ? 1 : 0;
  };
  const count = (i, d, by) => { pop[d] += by * weight[i]; size[d] += by; for (let p = 0; p < N; p++) held[d][p] += by * votes[i][p]; };
  m.forEach((d, i) => { if (d !== OUT) count(i, d, 1); });
  for (let d = 0; d < SEATS; d++) apart[d] = scattered(d);
  const put = (i, d) => {
    if (m[i] !== OUT) count(i, m[i], -1);
    if (d !== OUT) count(i, d, 1);
    m[i] = d;
  };
  const score = () => {
    let worst = Infinity, sum = 0, seats = 0;
    for (const d of open) {
      const v = worth(held[d]), r = result(held[d]);
      if (v < worst) worst = v;
      sum += v; seats += r.seat + 0.1 * Math.max(-2, Math.min(2, r.lead));
    }
    return last || open.length === 2 ? seats : worst + average * (sum / open.length);
  };
  const isOpen = (d) => d === OUT || !frozen.includes(d);
  let now = score(), best = now, bestMap = [...m];
  for (let k = 0; k < steps; k++) {
    const heat = 0.6 * (1 - k / steps) + 0.01, changes = [], touched = new Set();
    for (let n = rand() < 0.5 ? 1 : 2; n > 0; n--) {
      const i = Math.floor(rand() * SQUARES);
      if (!isOpen(m[i])) continue;
      const r = rand();
      const to = r < 0.08 ? OUT : atLarge && r < 0.2 ? open[Math.floor(rand() * open.length)] : m[NEAR[i][Math.floor(rand() * NEAR[i].length)]];
      if (to === m[i] || !isOpen(to)) continue;
      changes.push([i, m[i]]);
      if (m[i] !== OUT) touched.add(m[i]);
      if (to !== OUT) touched.add(to);
      put(i, to);
    }
    if (!changes.length) continue;
    let fine = true;
    for (const d of touched) if (!size[d] || pop[d] < lo || pop[d] > hi) { fine = false; break; }
    const were = [];
    if (fine) {
      for (const d of touched) { were.push([d, apart[d]]); apart[d] = scattered(d); }
      let pieces = 0;
      for (let d = 0; d < SEATS; d++) pieces += apart[d];
      fine = pieces <= (atLarge ? 1 : 0);
    }
    const next = fine ? score() : -Infinity;
    if (fine && (next >= now || rand() < Math.exp((next - now) / heat))) {
      now = next;
      if (now > best) { best = now; bestMap = [...m]; }
      continue;
    }
    for (const [d, a] of were) apart[d] = a;
    for (const [i, d] of changes.reverse()) put(i, d);
  }
  return { freeze, map: legal(bestMap) ? bestMap : [...start] };
}

module.exports = { plan };
