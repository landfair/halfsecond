// blackout: erasure poems (1–6 players). Everyone gets a page from a public-domain classic, blacks out most of it,
// and what's left is a poem. With three or more poems, everyone votes for a favorite that isn't their own.
//
// The pages (classics.json) are passages of about 200 words, taken from Standard Ebooks' editions.
// Line breaks are decided here, not on each phone, so a poem has the same shape on every screen.
const PAGES = require('./classics.json');

const MAX_PLAYERS = 6;
const MAX_SWAPS = 3; // different pages you can ask for each round
const MIN_POEMS_TO_VOTE = 3; // with two poems, each writer could only vote for the other

// ---------- setting a page ----------
const LINE_EM = 19; // the width of a line, in ems (the page's styles use the same number)
const GAP_EM = 0.27; // between words, at least
// How wide EB Garamond's letters are, in hundredths of an em.
const WIDTHS = {};
for (const [w, letters] of Object.entries({
  24: 'ijl.,;:!’‘', 27: '-', 32: 'rstfIJ()', 39: 'acez?', 42: '“”', 44: 'gvxy', 48: 'kS0123456789', 52: 'bdhnopquF', 58: 'BEPLYZ', 69: 'wAKTVRX', 76: 'mCDGNOQUH', 92: 'MW—',
})) for (const ch of letters) WIDTHS[ch] = w / 100;
const widthOf = (word) => [...word].reduce((sum, ch) => sum + (WIDTHS[ch] ?? 0.5), 0);

/** A dash joins two words that a poet may want separately: "night—and" becomes "night—", "and". */
const wordsOf = (text) => text.split(/\s+/).flatMap((w) => w.split(/(?<=—)(?=[^—”’.,;!?])/)).filter(Boolean);

/** The passage as lines: { words, full } (a full line is stretched to both margins). */
function setPage({ text }) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = [], width = 1.2; // the first line is indented
    for (const word of wordsOf(paragraph)) {
      const w = widthOf(word);
      if (line.length && width + GAP_EM + w > LINE_EM) { lines.push({ words: line, full: true, first: !lines.length || lines.at(-1).last }); line = []; width = 0; }
      width += w + (line.length ? GAP_EM : 0);
      line.push(word);
    }
    lines.push({ words: line, full: false, first: !lines.length || !!lines.at(-1).last, last: true });
  }
  return lines.map(({ words, full, first }) => ({ words, full, first: !!first }));
}
const pages = PAGES.map((p) => ({ title: p.title, author: p.author, year: p.year, lines: setPage(p) }));
const countWords = (id) => pages[id].lines.reduce((n, l) => n + l.words.length, 0);

// ---------- a game ----------
function drawPage(bo) {
  let left = pages.map((_, i) => i).filter((i) => !bo.used.includes(i));
  if (!left.length) { bo.used = Object.values(bo.pages); left = pages.map((_, i) => i).filter((i) => !bo.used.includes(i)); }
  // Different books for everyone, as far as possible.
  const open = Object.values(bo.pages).map((i) => pages[i].title);
  const fresh = left.filter((i) => !open.includes(pages[i].title));
  const from = fresh.length ? fresh : left;
  const id = from[Math.floor(Math.random() * from.length)];
  bo.used.push(id);
  return id;
}

const create = () => ({ roundNo: 0, used: [], pages: {}, kept: {}, done: {}, swaps: {}, poems: [], past: [], votes: {} });

function newRound(bo, tokens) {
  // Last round's poems stay a while, so a quick game master doesn't cost anyone the chance to share theirs.
  Object.assign(bo, { roundNo: bo.roundNo + 1, pages: {}, kept: {}, done: {}, swaps: {}, past: bo.poems, poems: [], votes: {} });
  for (const t of tokens) bo.pages[t] = drawPage(bo);
}

/** The words still showing (by number), tidied; null if that isn't a list of this page's words. */
function cleanKept(bo, token, kept) {
  const n = countWords(bo.pages[token]);
  if (!Array.isArray(kept) || kept.length > n || !kept.every((i) => Number.isInteger(i) && i >= 0 && i < n)) return null;
  return [...new Set(kept)].sort((a, b) => a - b);
}

/** Something blacked out, and something left to read. */
const isPoem = (bo, token) => token in bo.pages && bo.kept[token]?.length > 0 && bo.kept[token].length < countWords(bo.pages[token]);

function swap(bo, token) {
  if (bo.done[token] || (bo.swaps[token] ?? 0) >= MAX_SWAPS) return false;
  bo.swaps[token] = (bo.swaps[token] ?? 0) + 1;
  bo.pages[token] = drawPage(bo);
  delete bo.kept[token];
  return true;
}

/** Collect the poems in a random order, without saying whose they are. */
function collect(bo) {
  const by = Object.keys(bo.pages).filter((t) => isPoem(bo, t));
  for (let i = by.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [by[i], by[j]] = [by[j], by[i]]; }
  bo.poems = by.map((token, id) => ({ id, by: token, page: bo.pages[token], kept: bo.kept[token] }));
  bo.votes = {};
}

/** The poem this player could put in the anthology: the one just revealed, or last round's while they write the next. */
const shareable = (bo, token, phase) => ({ 'bo-reveal': bo.poems, 'bo-write': bo.past ?? [] }[phase] ?? []).find((p) => p.by === token);

const canVote = (bo, token) => bo.poems.some((p) => p.by !== token);
const votesFor = (bo, id) => Object.values(bo.votes).filter((v) => v === id).length;
/** The poem or poems with the most votes (none if nobody voted). */
function winners(bo) {
  const most = Math.max(0, ...bo.poems.map((p) => votesFor(bo, p.id)));
  return most ? bo.poems.filter((p) => votesFor(bo, p.id) === most).map((p) => p.id) : [];
}

module.exports = { MAX_PLAYERS, MAX_SWAPS, MIN_POEMS_TO_VOTE, LINE_EM, pages, countWords, create, newRound, cleanKept, isPoem, swap, collect, shareable, canVote, votesFor, winners };
