// Checks for the Anthill rules engine. Run: node test/anthill.test.js
const assert = require('assert');
const A = require('../anthill');

const board = (layout) => {
  // layout: { 'x,y': ['wood', 'grey', ...] } bottom first
  const b = A.emptyBoard();
  for (const [k, stack] of Object.entries(layout)) {
    const [x, y] = k.split(',').map(Number);
    b[A.idx(x, y)] = [...stack];
  }
  return b;
};

// The bag: 60 blocks in the right mix.
const bag = A.newBag();
assert.equal(bag.length, 60);
assert.equal(bag.filter((c) => c === 'wood').length, 16);
assert.equal(bag.filter((c) => c === 'green').length, 8);

// Placing: first block anywhere; then on a stack or next to one (no diagonals); 3 high at most.
let b = A.emptyBoard();
assert.equal(A.legalSquares(b).length, 16, 'first block anywhere');
b = board({ '1,1': ['wood'] });
assert.ok(A.canPlace(b, 1, 1), 'on top');
assert.ok(A.canPlace(b, 2, 1) && A.canPlace(b, 1, 0), 'beside');
assert.ok(!A.canPlace(b, 2, 2), 'not diagonal');
assert.ok(!A.canPlace(board({ '1,1': ['wood', 'wood', 'wood'] }), 1, 1), 'three high at most');

// Obscured: covered on top and all four sides.
b = board({ '1,1': ['black', 'wood'], '0,1': ['wood', 'wood'], '2,1': ['wood', 'wood'], '1,0': ['wood', 'wood'], '1,2': ['wood', 'wood'] });
assert.ok(!A.isVisible(b, 1, 1, 0), 'buried block is out of play');
assert.ok(A.isVisible(b, 0, 1, 0), 'an edge block shows its outer side');

// A flat group of 4 wood scores 1; a fifth block adds 1.
b = board({ '0,0': ['wood'], '1,0': ['wood'], '2,0': ['wood'], '2,1': ['wood'] });
let groups = A.scoringGroups(b);
assert.equal(groups.length, 1);
assert.deepEqual([groups[0].color, groups[0].size, groups[0].points], ['wood', 4, 1]);
b = board({ '0,0': ['black'], '1,0': ['black'], '2,0': ['black'], '3,0': ['black'], '3,1': ['black'] });
assert.equal(A.scoringGroups(b)[0].points, 8, 'black 7, plus 1 for the fifth');

// Up and down connect too.
b = board({ '0,0': ['grey', 'grey', 'grey'], '1,0': ['grey'] });
assert.equal(A.scoringGroups(b)[0].points, 3);

// Diagonals don't connect.
b = board({ '0,0': ['brown'], '1,1': ['brown'], '2,2': ['brown'], '3,3': ['brown'] });
assert.equal(A.scoringGroups(b).length, 0);

// Green is wild; when it could finish two different colors, that's a contest.
b = board({ '0,0': ['grey'], '1,0': ['grey'], '2,0': ['grey'], '3,0': ['green'], '3,1': ['brown'], '3,2': ['brown'], '3,3': ['brown'] });
groups = A.scoringGroups(b);
assert.deepEqual(groups.map((g) => g.color).sort(), ['brown', 'grey']);
const { free, contested } = A.splitConflicts(groups);
assert.equal(free.length, 0);
assert.equal(contested.length, 2);

// Three connected greens win outright; diagonal greens don't.
assert.ok(A.greenWin(board({ '0,0': ['green', 'green'], '1,0': ['green'] })));
assert.ok(!A.greenWin(board({ '0,0': ['green'], '1,1': ['green'], '2,2': ['green'] })));

// Removing a group drops what was on top (fig. 7) and can reveal a new group (fig. 8).
b = board({ '0,0': ['wood', 'grey'], '1,0': ['wood'], '2,0': ['wood'], '3,0': ['wood'] });
groups = A.scoringGroups(b);
assert.equal(groups.length, 1);
b = A.removeBlocks(b, groups[0].cells);
assert.deepEqual(b[A.idx(0, 0)], ['grey'], 'the grey dropped to the board');
// A white block buried under a black group becomes part of a white group once the black is gone.
b = board({
  '1,1': ['wood', 'black'], '0,1': ['wood', 'black'], '2,1': ['wood', 'black'], '1,0': ['black', 'black'], '1,2': ['wood', 'wood'],
});
groups = A.scoringGroups(b);
assert.ok(groups.some((g) => g.color === 'black'));
b = A.removeBlocks(b, groups.find((g) => g.color === 'black').cells);
assert.ok(A.scoringGroups(b).some((g) => g.color === 'wood'), 'the uncovered wood now scores');

console.log('Anthill rules engine works.');
