// Sea Battle: battleship, except you never name a square. Your cannon sits on the left edge of the
// enemy's sea; you slide it up or down (the Y axis), set its tilt and power, and fire. The shell flies
// across the sea like a real projectile, drifts with the wind, and lands wherever physics says.
//
// The sea is 10×10: x is the column (0–9, left to right, away from the cannon), y the row (0–9, A–J).
// Positions are continuous; a shell that lands at (6.4, 2.8) hits the square at column 6, row 2.

const SIZE = 10;
const FLEET = [
  { name: 'Carrier', size: 5 },
  { name: 'Battleship', size: 4 },
  { name: 'Cruiser', size: 3 },
  { name: 'Submarine', size: 3 },
  { name: 'Destroyer', size: 2 },
];
const LIMITS = { y: [0.5, SIZE - 0.5], angle: [15, 75], power: [20, 100] };
const MAX_RANGE = 12; // full power at 45° reaches 12 squares out: just past the far edge
const WIND_DRIFT = 1.2; // squares of sideways drift per unit of wind on a full-range shot
const SPREAD = 0.18; // a little randomness in every shot, in squares

const clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));

/** A random legal fleet: straight ships, inside the sea, never overlapping. */
function randomFleet(random = Math.random) {
  for (;;) {
    const taken = new Set();
    const ships = [];
    let ok = true;
    for (const { name, size } of FLEET) {
      let placed = false;
      for (let tries = 0; tries < 200 && !placed; tries++) {
        const across = random() < 0.5;
        const x0 = Math.floor(random() * (across ? SIZE - size + 1 : SIZE));
        const y0 = Math.floor(random() * (across ? SIZE : SIZE - size + 1));
        const cells = Array.from({ length: size }, (_, i) => (across ? [x0 + i, y0] : [x0, y0 + i]));
        if (cells.some(([x, y]) => taken.has(`${x},${y}`))) continue;
        cells.forEach(([x, y]) => taken.add(`${x},${y}`));
        ships.push({ name, size, cells, hits: cells.map(() => false) });
        placed = true;
      }
      if (!placed) { ok = false; break; }
    }
    if (ok) return ships;
  }
}

/** Where a shell lands. Range follows projectile motion: power² · sin(2·tilt). */
function landing({ y, angle, power, wind }, random = Math.random) {
  y = clamp(Number(y), LIMITS.y);
  angle = clamp(Number(angle), LIMITS.angle);
  power = clamp(Number(power), LIMITS.power);
  const range = MAX_RANGE * (power / 100) ** 2 * Math.sin((2 * angle * Math.PI) / 180);
  const flight = range / MAX_RANGE; // longer, higher shots spend longer in the wind
  const jitter = () => (random() * 2 - 1) * SPREAD;
  return {
    x: range + jitter(),
    y: y + wind * WIND_DRIFT * flight * (0.6 + angle / 75) + jitter(),
    from: { y, angle, power },
  };
}

/** Resolve a shot at a fleet. Returns what happened; marks the hit on the ship. */
function strike(fleet, x, y, earlierShots = []) {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= SIZE || cy >= SIZE) return { result: 'off', cx, cy };
  if (earlierShots.some((s) => s.cx === cx && s.cy === cy && s.result !== 'off')) return { result: 'again', cx, cy };
  for (const ship of fleet) {
    const i = ship.cells.findIndex(([sx, sy]) => sx === cx && sy === cy);
    if (i === -1) continue;
    ship.hits[i] = true;
    return ship.hits.every(Boolean) ? { result: 'sunk', cx, cy, ship: ship.name } : { result: 'hit', cx, cy, ship: ship.name };
  }
  return { result: 'miss', cx, cy };
}

const fleetSunk = (fleet) => fleet.every((s) => s.hits.every(Boolean));
const randomWind = (random = Math.random) => Math.round((random() * 2 - 1) * 10) / 10; // -1…1, negative blows toward row A

module.exports = { SIZE, FLEET, LIMITS, MAX_RANGE, randomFleet, landing, strike, fleetSunk, randomWind };
