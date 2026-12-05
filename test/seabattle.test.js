// Checks for the Sea Battle engine. Run: node test/seabattle.test.js
const assert = require('assert');
const S = require('../seabattle');
const still = () => 0.5; // no randomness: jitter of zero

// Fleets: five ships, 17 squares, all inside the sea, none overlapping.
for (let i = 0; i < 200; i++) {
  const fleet = S.randomFleet();
  assert.deepEqual(fleet.map((s) => s.size), [5, 4, 3, 3, 2]);
  const cells = fleet.flatMap((s) => s.cells.map(([x, y]) => `${x},${y}`));
  assert.equal(new Set(cells).size, 17, 'no overlaps');
  assert.ok(fleet.flatMap((s) => s.cells).every(([x, y]) => x >= 0 && y >= 0 && x < 10 && y < 10));
}

// Ballistics: 45° goes farthest; tilts that add to 90° reach the same distance; more power, more distance.
const at = (angle, power, y = 5, wind = 0) => S.landing({ y, angle, power, wind }, still);
assert.ok(Math.abs(at(45, 100).x - 12) < 1e-9, 'full power at 45° reaches 12');
assert.ok(at(45, 80).x > at(30, 80).x && at(45, 80).x > at(60, 80).x);
assert.ok(Math.abs(at(30, 80).x - at(60, 80).x) < 1e-9, 'complementary tilts land together');
assert.ok(at(45, 60).x < at(45, 70).x);
assert.equal(at(45, 60).y, 5, 'no wind, no drift');
assert.ok(at(45, 80, 5, 1).y > 5 && at(45, 80, 5, -1).y < 5, 'wind pushes shots sideways');
assert.ok(at(45, 100, 5, 1).y - 5 > at(45, 50, 5, 1).y - 5, 'longer shots drift more');
// Out-of-range settings are clamped.
assert.equal(S.landing({ y: 50, angle: 5, power: 500, wind: 0 }, still).from.y, 9.5);

// Hits, sinking, repeats, and shots that leave the sea.
const fleet = [{ name: 'Destroyer', size: 2, cells: [[3, 4], [4, 4]], hits: [false, false] }];
const shots = [];
const fire = (x, y) => { const r = S.strike(fleet, x, y, shots); shots.push(r); return r; };
assert.equal(fire(0.5, 0.5).result, 'miss');
assert.equal(fire(3.2, 4.9).result, 'hit');
assert.equal(fire(3.7, 4.1).result, 'again', 'the same square twice does nothing');
assert.equal(fire(12, 4).result, 'off');
assert.equal(fire(-1, 4).result, 'off');
assert.ok(!S.fleetSunk(fleet));
const last = fire(4.5, 4.5);
assert.deepEqual([last.result, last.ship], ['sunk', 'Destroyer']);
assert.ok(S.fleetSunk(fleet));

console.log('Sea Battle engine works.');
