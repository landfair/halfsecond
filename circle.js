// Round 2 scoring: how close is a finger-drawn stroke to a perfect circle?
//
// Points arrive as [x, y] pairs in 0–1 pad coordinates. The stroke is resampled
// to evenly spaced points so drawing speed doesn't matter, then scored as
//
//   score = roundness × ends meet × goes around
//
//   roundness   = 1 − (widest radius − narrowest radius) ÷ average radius
//   ends meet   = 1 − (gap between first and last point ÷ circumference)
//   goes around = share of a full turn the stroke sweeps around its center (capped at 1)
//
// Every number is sent to the players for the "show the math" beat.

const SAMPLES = 64;
const MIN_POINTS = 8;
const MAX_POINTS = 600;
const MIN_RADIUS = 0.1; // a fifth of the pad across: no scoring a tiny dot

const round = (n, places = 3) => Math.round(n * 10 ** places) / 10 ** places;
const clamp01 = (n) => Math.min(1, Math.max(0, n));

function cleanPoints(points) {
  if (!Array.isArray(points) || points.length < MIN_POINTS || points.length > MAX_POINTS) return null;
  const out = [];
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const [x, y] = p.map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.2 || x > 1.2 || y < -0.2 || y > 1.2) return null;
    out.push([x, y]);
  }
  return out;
}

/** Evenly spaced points along the stroke. */
function resample(points, n) {
  const seg = [];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const d = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    seg.push(d);
    total += d;
  }
  if (total === 0) return null;
  const out = [points[0]];
  let i = 0, walked = 0;
  for (let k = 1; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (i < seg.length - 1 && walked + seg[i] < target) walked += seg[i++];
    const t = seg[i] ? (target - walked) / seg[i] : 0;
    const [a, b] = [points[i], points[i + 1]];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

/** Returns null for unusable input, otherwise every number behind the score. */
function analyzeCircle(rawPoints) {
  const points = cleanPoints(rawPoints);
  if (!points) return null;
  const pts = resample(points, SAMPLES);
  if (!pts) return null;

  // Center: the average of the evenly spaced points (leave out the last if it repeats the first).
  const body = pts.slice(0, -1);
  const cx = body.reduce((s, p) => s + p[0], 0) / body.length;
  const cy = body.reduce((s, p) => s + p[1], 0) / body.length;
  const radii = pts.map(([x, y]) => Math.hypot(x - cx, y - cy));
  const r = radii.reduce((s, v) => s + v, 0) / radii.length;
  const rMax = Math.max(...radii);
  const rMin = Math.min(...radii);

  // How far around the center the stroke travels, in full turns.
  let swept = 0;
  for (let i = 1; i < pts.length; i++) {
    let d = Math.atan2(pts[i][1] - cy, pts[i][0] - cx) - Math.atan2(pts[i - 1][1] - cy, pts[i - 1][0] - cx);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d < -Math.PI) d += 2 * Math.PI;
    swept += d;
  }
  const turns = Math.abs(swept) / (2 * Math.PI);

  const gap = Math.hypot(pts.at(-1)[0] - pts[0][0], pts.at(-1)[1] - pts[0][1]);
  const gapShare = r > 0 ? gap / (2 * Math.PI * r) : 1;

  const roundness = r > 0 ? clamp01(1 - (rMax - rMin) / r) : 0;
  const endsMeet = clamp01(1 - gapShare);
  const goesAround = clamp01(turns);
  const tooSmall = r < MIN_RADIUS;
  const score = tooSmall ? 0 : Math.round(roundness * endsMeet * goesAround * 1000) / 10;

  return {
    points: pts.map(([x, y]) => [round(x), round(y)]),
    cx: round(cx), cy: round(cy), r: round(r), rMax: round(rMax), rMin: round(rMin),
    roundness: round(roundness), gapShare: round(gapShare), endsMeet: round(endsMeet),
    turns: round(turns, 2), goesAround: round(goesAround), tooSmall, score,
  };
}

module.exports = { analyzeCircle };
