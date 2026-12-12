// Checks for Sure I'm Sure's answer matching and writer bonus. Run: node test/sure.test.js
const assert = require('assert');
const { matches, halfRight } = require('../sure');

const right = [['Pete Best', 'Pete Best'], ['pete best', 'Pete Best'], ['Best', 'Pete Best'], ['Peter Best', 'Pete Best'],
  ['Djokovic', 'Novak Djokovic'], ['Djokavic', 'Novak Djokovic'], ['I think it is Roger Federer', 'Roger Federer'],
  ['24', '24'], ['24 titles', '24'], ['July 1969', 'July 1969'], ['Pairs', 'Paris'], ['paris france', 'Paris'], ['The Beatles', 'Beatles'], ['Mount Everest', 'Everest']];
const wrong = [['Ringo Starr', 'Pete Best'], ['Ringo', 'Pete Best'], ['Federer', 'Novak Djokovic'], ['23', '24'], ['1968', '1969'],
  ['June 1969', 'July 1969'], ['Rome', 'Paris'], ['K2', 'Everest'], ['', 'Paris']];
for (const [a, k] of right) assert.ok(matches(a, k), `"${a}" should match "${k}"`);
for (const [a, k] of wrong) assert.ok(!matches(a, k), `"${a}" shouldn't match "${k}"`);

// The writer's bonus: exactly half right, or (odd number answering) either count nearest half.
assert.ok(halfRight(2, 4) && !halfRight(1, 4) && !halfRight(3, 4));
assert.ok(halfRight(2, 5) && halfRight(3, 5) && !halfRight(1, 5) && !halfRight(4, 5));
assert.ok(halfRight(1, 3) && halfRight(2, 3) && !halfRight(0, 3) && !halfRight(3, 3));
assert.ok(!halfRight(0, 0));
// Writer points: +n for the sweet spot, -n if everyone or nobody got it.
const { writerPoints } = require('../sure');
assert.equal(writerPoints(2, 4, 5), 5);
assert.equal(writerPoints(1, 4, 5), 0);
assert.equal(writerPoints(0, 4, 5), -5);
assert.equal(writerPoints(4, 4, 5), -5);
assert.equal(writerPoints(1, 3, 4), 4);
assert.equal(writerPoints(3, 3, 4), -4);
assert.equal(writerPoints(1, 2, 3), 3);
assert.equal(writerPoints(2, 2, 3), -3);
assert.equal(writerPoints(1, 1, 3), 0, "one answerer can't be half");

console.log("Sure I'm Sure matching and bonus work.");
