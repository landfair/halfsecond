// Anthill: a building game by Rowan Wojczuk Landfair (2–4 players).
// The rules engine, kept free of networking so it can be tested on its own.
//
// The board is a 4×4 grid of stacks, each up to 3 blocks high. A block at (x, y, z) is the
// z-th block from the bottom of stack (x, y). Stacks are arrays of colors, bottom first.
//
// A scoring group is 4+ like-colored blocks, connected face to face (sideways or up/down,
// never diagonally), all unobscured. Green blocks are wild and join any color. A group is
// worth its color's points plus 1 for each block past four. Three connected greens win
// the game outright. Scored groups leave the board; blocks above them drop down, and any
// group that forms as a result goes to the same player.

const SIZE = 4;
const MAX_HEIGHT = 3;
const COLORS = {
  wood: { name: 'Wood', count: 16, points: 1 },
  grey: { name: 'Grey', count: 14, points: 3 },
  brown: { name: 'Brown', count: 12, points: 5 },
  black: { name: 'Black', count: 10, points: 7 },
  green: { name: 'Green (wild)', count: 8, points: 0 },
};
const SCORING_COLORS = ['wood', 'grey', 'brown', 'black'];
const GROUP_SIZE = 4;
const GREEN_WIN = 3;

const idx = (x, y) => y * SIZE + x;
const inBounds = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function newBag(random = Math.random) {
  const bag = [];
  for (const [color, { count }] of Object.entries(COLORS)) for (let i = 0; i < count; i++) bag.push(color);
  for (let i = bag.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return bag;
}

const emptyBoard = () => Array.from({ length: SIZE * SIZE }, () => []);
const height = (board, x, y) => board[idx(x, y)].length;
const colorAt = (board, x, y, z) => (inBounds(x, y) ? board[idx(x, y)][z] : undefined);

/** A block can go on top of any stack, or on an empty square next to a stack. The first block goes anywhere. */
function canPlace(board, x, y) {
  if (!inBounds(x, y) || height(board, x, y) >= MAX_HEIGHT) return false;
  if (board.every((stack) => stack.length === 0)) return true;
  if (height(board, x, y) > 0) return true;
  return SIDES.some(([dx, dy]) => inBounds(x + dx, y + dy) && height(board, x + dx, y + dy) > 0);
}

function legalSquares(board) {
  const out = [];
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (canPlace(board, x, y)) out.push([x, y]);
  return out;
}

/** Unobscured: at least one face shows. The bottom always rests on something, so that means
 *  nothing on top, or a side with no block next to it (the board's edge counts as open). */
function isVisible(board, x, y, z) {
  if (z === height(board, x, y) - 1) return true;
  return SIDES.some(([dx, dy]) => !inBounds(x + dx, y + dy) || height(board, x + dx, y + dy) <= z);
}

function allBlocks(board) {
  const out = [];
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    board[idx(x, y)].forEach((color, z) => out.push({ x, y, z, color, visible: isVisible(board, x, y, z) }));
  }
  return out;
}

const key = (b) => `${b.x},${b.y},${b.z}`;
const NEIGHBORS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** Connected pieces of the visible blocks that pass `fits`. */
function components(board, fits) {
  const blocks = allBlocks(board).filter((b) => b.visible && fits(b.color));
  const byKey = new Map(blocks.map((b) => [key(b), b]));
  const seen = new Set();
  const groups = [];
  for (const start of blocks) {
    if (seen.has(key(start))) continue;
    const group = [];
    const queue = [start];
    seen.add(key(start));
    while (queue.length) {
      const b = queue.pop();
      group.push(b);
      for (const [dx, dy, dz] of NEIGHBORS) {
        const n = byKey.get(`${b.x + dx},${b.y + dy},${b.z + dz}`);
        if (n && !seen.has(key(n))) { seen.add(key(n)); queue.push(n); }
      }
    }
    groups.push(group);
  }
  return groups;
}

/** Three (or more) connected visible greens: an automatic win. */
function greenWin(board) {
  return components(board, (c) => c === 'green').some((g) => g.length >= GREEN_WIN);
}

const groupPoints = (color, size) => COLORS[color].points + Math.max(0, size - GROUP_SIZE);

/** Every group that would score right now, with greens counted as each color in turn. */
function scoringGroups(board) {
  const out = [];
  for (const color of SCORING_COLORS) {
    for (const g of components(board, (c) => c === color || c === 'green')) {
      if (g.length >= GROUP_SIZE && g.some((b) => b.color === color)) {
        out.push({ color, size: g.length, points: groupPoints(color, g.length), cells: g.map(({ x, y, z }) => [x, y, z]) });
      }
    }
  }
  return out;
}

const shareBlocks = (a, b) => a.cells.some(([x, y, z]) => b.cells.some(([u, v, w]) => x === u && y === v && z === w));

/** Groups that can score with no argument, and groups fighting over a shared green. */
function splitConflicts(groups) {
  const contested = (g) => groups.some((o) => o !== g && o.color !== g.color && shareBlocks(g, o));
  return { free: groups.filter((g) => !contested(g)), contested: groups.filter(contested) };
}

/** Take blocks off the board; whatever was above them drops down. */
function removeBlocks(board, cells) {
  const gone = new Set(cells.map(([x, y, z]) => `${x},${y},${z}`));
  return board.map((stack, i) => stack.filter((_, z) => !gone.has(`${i % SIZE},${Math.floor(i / SIZE)},${z}`)));
}

module.exports = {
  SIZE, MAX_HEIGHT, COLORS, SCORING_COLORS, GROUP_SIZE, GREEN_WIN,
  newBag, emptyBoard, height, colorAt, canPlace, legalSquares, isVisible, allBlocks,
  greenWin, scoringGroups, splitConflicts, removeBlocks, groupPoints, idx,
};
