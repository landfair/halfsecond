// The two games where a page goes around the table, each player adding to it. Everyone starts one, and they all
// move on together, so nobody waits for a turn.
//   consequences:      drawings. You see only the strip at the bottom of the part before yours. 60 seconds, no erasing.
//   exquisite corpse:  stories, a sentence at a time. You see only the last line, or everything so far.
// Nobody is ever sent more than they may see: the server cuts the strip out of the drawing.
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const DRAW_MS = Number(process.env.DRAW_MS ?? 60000);
const WRITE_MS = Number(process.env.WRITE_MS ?? 60000); // a sentence in exquisite corpse
const READY_MS = Number(process.env.DRAW_READY_MS ?? 3000); // to look at the strip before the clock starts
const LATE_MS = Number(process.env.DRAW_LATE_MS ?? 1500); // for the last line to arrive after time's up
const MAX_SENTENCE = 240;

// ---------- a drawing ----------
// One part is W wide and H tall, in whole units. A line is { c: which color, p: its points }, each point four
// characters (two for x, two for y), so a long game stays small.
const W = 1000, H = 900, STRIP = 90;
const COLORS = 3;
const MAX_POINTS = 4000; // in one part: far more than anyone can draw in a minute
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const pack = (points) => points.map(([x, y]) => [x, y].map((v) => { const n = Math.round(v); return DIGITS[n >> 6] + DIGITS[n & 63]; }).join('')).join('');
const unpack = (p) => (p.match(/.{4}/g) ?? []).map((s) => [0, 2].map((i) => DIGITS.indexOf(s[i]) * 64 + DIGITS.indexOf(s[i + 1])));

/** A line as sent by a player, checked; null if it isn't one. */
function cleanLine(line) {
  const { c, p } = line && typeof line === 'object' ? line : {};
  if (!Number.isInteger(c) || c < 0 || c >= COLORS) return null;
  if (typeof p !== 'string' || p.length > MAX_POINTS * 4 || !/^([\w-]{4})+$/.test(p)) return null;
  return unpack(p).every(([x, y]) => x <= W && y <= H) ? { c, p } : null;
}
const pointsIn = (lines) => lines.reduce((n, l) => n + l.p.length / 4, 0);

/** What shows in the bottom strip of a part, measured from the strip's top. */
function strip(lines) {
  const top = H - STRIP, out = [];
  for (const { c, p } of lines) {
    const pts = unpack(p);
    let run = [];
    const end = () => { if (run.length) out.push({ c, p: pack(run.map(([x, y]) => [x, y - top])) }); run = []; };
    if (pts.length === 1 && pts[0][1] >= top) run.push(pts[0]);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], inA = a[1] >= top, inB = b[1] >= top;
      const cross = () => [a[0] + ((b[0] - a[0]) * (top - a[1])) / (b[1] - a[1]), top];
      if (inA && !run.length) run.push(a);
      if (inA !== inB) run.push(cross());
      if (inB) run.push(b); else end();
    }
    end();
  }
  return out;
}

// ---------- a game ----------
/** How many times the pages move: everyone adds equally often to a story, and a drawing has 3 to 6 parts. */
const turnsFor = (kind, n) => (kind === 'draw' ? Math.min(6, Math.max(3, n)) : n * Math.ceil(5 / n));

function create(kind, tokens, mode) {
  return { kind, mode: mode === 'all' ? 'all' : 'last', order: tokens, turns: turnsFor(kind, tokens.length), turn: 0, work: tokens.map(() => []), done: {}, endsAt: null, at: 0 };
}

/** Which page this player has this turn (they move one seat each time), or -1. */
function pageOf(g, token, turn = g.turn) {
  const seat = g.order.indexOf(token), n = g.order.length;
  return seat < 0 ? -1 : (((seat - turn) % n) + n) % n;
}
const writerOf = (g, page, turn) => g.order[(page + turn) % g.order.length];
const isBlank = (part) => !part || !part.length;
const partsBefore = (g, page, turn = g.turn) => Array.from({ length: turn }, (_, t) => g.work[page][t]).filter((part) => !isBlank(part));

/** What this player may see of the page in front of them. If the player before added nothing, that's the part before that. */
function before(g, token) {
  const parts = partsBefore(g, pageOf(g, token));
  if (g.kind === 'draw') return parts.length ? strip(parts.at(-1)) : null;
  return g.mode === 'all' ? parts : parts.slice(-1);
}

const mine = (g, token) => g.work[pageOf(g, token)]?.[g.turn] ?? null;
/** One more line on this player's part. Lines can only be added, so there's no erasing. */
function draw(g, token, line) {
  const page = pageOf(g, token), clean = cleanLine(line);
  if (page < 0 || !clean) return false;
  const part = (g.work[page][g.turn] ??= []);
  if (pointsIn(part) + clean.p.length / 4 > MAX_POINTS) return false;
  part.push(clean);
  return true;
}
function write(g, token, text) {
  const page = pageOf(g, token);
  if (page < 0) return false;
  g.work[page][g.turn] = text;
  return true;
}

/** Pass every page on. False when they've all been around. */
function next(g) {
  g.done = {};
  if (g.turn + 1 >= g.turns) return false;
  g.turn += 1;
  return true;
}

/** The finished pages that have anything on them, as [{ by, part }]. */
const finished = (g) => g.work.map((parts, page) => Array.from({ length: g.turns }, (_, t) => ({ by: writerOf(g, page, t), part: parts[t] })).filter(({ part }) => !isBlank(part))).filter((p) => p.length);

/** Take out everything a removed player added. */
function forget(g, token) {
  g.work.forEach((parts, page) => parts.forEach((_, t) => { if (writerOf(g, page, t) === token) parts[t] = null; }));
  delete g.done[token];
  g.at = Math.min(g.at, Math.max(0, finished(g).length - 1));
}

module.exports = { MIN_PLAYERS, MAX_PLAYERS, DRAW_MS, WRITE_MS, READY_MS, LATE_MS, MAX_SENTENCE, W, H, STRIP, MAX_POINTS, pack, unpack, strip, cleanLine, turnsFor, create, pageOf, before, mine, draw, write, next, finished, forget };
