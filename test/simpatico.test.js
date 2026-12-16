// Checks for the Simpatico rules engine. Run: node test/simpatico.test.js
const assert = require('assert');
const S = require('../simpatico');

// The decks: both printed decks, no repeats, six answer cards.
assert.equal(S.SCALE.length, 6);
assert.equal(S.DECKS.personality.cards.length, 199);
assert.equal(S.DECKS.values.cards.length, 129);
assert.ok(S.DECKS.personality.cards.some((i) => S.QUESTIONS[i] === 'I like making to-do lists.'));
assert.ok(S.QUESTIONS[S.DECKS.values.cards[0]].startsWith('Social media'));
for (const d of Object.values(S.DECKS)) assert.equal(new Set(d.cards.map((i) => S.QUESTIONS[i])).size, d.cards.length, `no card twice in ${d.name}`);
assert.equal(S.DECKS.both.cards.length, 317, 'the 11 cards in both decks appear once when mixed');
assert.ok(S.QUESTIONS[S.DECKS.personality.cards[0]].startsWith("I'm a worrier"));
assert.deepEqual(Object.keys(S.ACTIVITIES).sort(), ['match', 'reputation', 'shoes']);

// Match up: every two players with the same answer.
let pairs = S.exchanges('match', 'd', { d: 2, a: 2, b: 2, c: 5 });
assert.deepEqual(pairs.map((p) => p.join('')).sort(), ['ab', 'da', 'db']);
// Reputation: the dealer exchanges with each player whose answer they predicted.
pairs = S.exchanges('reputation', 'd', { a: 1, b: 4, c: 0 }, { a: 1, b: 3, c: 0 });
assert.deepEqual(pairs, [['d', 'a'], ['d', 'c']]);
// Other's shoes: each player who predicted the dealer's own answer.
pairs = S.exchanges('shoes', 'd', { d: 3, a: 3, b: 2, c: 3 });
assert.deepEqual(pairs, [['d', 'a'], ['d', 'c']]);

// An exchange: each gives the other one of their own tokens, so the counts stay symmetric.
const tokens = { a: 2, b: 1, c: 5 };
const got = { a: {}, b: {}, c: {} };
const done = S.exchange(tokens, got, [['a', 'b'], ['a', 'c'], ['b', 'c']]);
assert.deepEqual(done, [['a', 'b'], ['a', 'c']], 'no exchange once someone is out of tokens');
assert.deepEqual(tokens, { a: 0, b: 0, c: 4 });
assert.equal(got.a.b, 1); assert.equal(got.b.a, 1); assert.equal(got.c.a, 1);
assert.deepEqual(S.friendships(got).map((f) => f.n), [1, 1]);

console.log('Simpatico rules engine works.');
