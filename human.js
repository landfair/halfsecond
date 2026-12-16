// "Are you a person?" Asked before the address for reporting problems is shown.
// Four of the site's pictures are drawn at random places in one unlabelled image, and the visitor circles the one
// asked for. The stroke has to go around the right picture and look hand-drawn: not instant, not perfectly round,
// not evenly paced. That stops the programs that collect addresses. It can't stop someone who writes a program
// just for this page.
const fs = require('fs');
const path = require('path');
const { analyzeCircle } = require('./circle');

const PICTURES = { ant: 'ant', books: 'books', crown: 'crown', heart: 'heart', ghost: 'ghost', trophy: 'trophy', stopwatch: 'stopwatch', shoe: 'shoe', flame: 'flame' };
const MIN_WAIT_MS = 1000; // nobody finds the picture and circles it faster than this
const MAX_WAIT_MS = 5 * 60 * 1000;

const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
const art = Object.fromEntries(Object.keys(PICTURES).map((id) => {
  const [, attrs, inner] = html.match(new RegExp(`<symbol id="i-${id}" viewBox="0 0 48 48"([^>]*)>(.*?)</symbol>`, 's'));
  return [id, { attrs, inner }];
}));
const between = (a, b) => a + Math.random() * (b - a);

/** A new puzzle: `image` and `what` go to the visitor; `spots` and `asked` stay here. */
function newPuzzle() {
  const ids = Object.keys(PICTURES).sort(() => Math.random() - 0.5).slice(0, 4);
  const spots = [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]].map(([x, y]) => [x + between(-0.04, 0.04), y + between(-0.04, 0.04)]);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320" color="#1d2433">${ids.map((id, i) => {
    const size = between(62, 76);
    return `<g transform="translate(${(spots[i][0] * 320).toFixed(1)} ${(spots[i][1] * 320).toFixed(1)}) rotate(${between(-14, 14).toFixed(1)}) scale(${(size / 48).toFixed(3)}) translate(-24 -24)"><g${art[id].attrs}>${art[id].inner}</g></g>`;
  }).join('')}</svg>`;
  const asked = Math.floor(Math.random() * 4);
  return { what: PICTURES[ids[asked]], image: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, spots, asked, at: Date.now() };
}

/** Did a person circle the right picture? `points` are [x, y, ms since the stroke began]. */
function isHuman(puzzle, points) {
  const waited = Date.now() - puzzle.at;
  if (waited < MIN_WAIT_MS || waited > MAX_WAIT_MS) return false;
  if (!Array.isArray(points) || points.length < 10 || points.length > 600 || !points.every((p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return false;
  const c = analyzeCircle(points.map(([x, y]) => [x, y]));
  if (!c || c.turns < 0.8 || c.turns > 2.5 || c.gapShare > 0.2) return false; // one closed loop
  const from = (i) => Math.hypot(puzzle.spots[i][0] - c.cx, puzzle.spots[i][1] - c.cy);
  if (from(puzzle.asked) > Math.min(0.15, c.r) || puzzle.spots.some((_, i) => i !== puzzle.asked && from(i) < c.r)) return false;
  // By hand?
  const times = points.map((p) => p[2]);
  const took = times.at(-1) - times[0];
  if (took < 200 || took > waited + 500 || times.some((t, i) => i && t < times[i - 1])) return false;
  const steps = points.slice(1).map((p, i) => Math.hypot(p[0] - points[i][0], p[1] - points[i][1]));
  const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
  const spread = Math.sqrt(steps.reduce((a, b) => a + (b - mean) ** 2, 0) / steps.length) / mean;
  return c.roundness < 0.985 && spread > 0.08;
}

module.exports = { newPuzzle, isHuman };
