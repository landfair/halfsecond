// blackout: erasure poems (1–6 players). Everyone gets the same page from a public-domain classic and blacks out most
// of it, and what's left is a poem. If most of the players vote for it, they all get a new page and start again.
// With three or more poems, everyone guesses who wrote each one and rates its heat; then they're compared.
//
// The pages (classics.json) are passages of about 200 words, taken from Standard Ebooks' editions.
// Line breaks are decided here, not on each phone, so a poem has the same shape on every screen.
const PAGES = require('./classics.json');

const MAX_PLAYERS = 6;
const MIN_POEMS_TO_VOTE = 3; // with two poems, each writer would know who wrote the other
const HEAT = 5; // the chili scale: 1 mild … 5 blazin' hot
const GUESS_POINTS = 2; // for naming a poem's poet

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
  // A different book from the last page's, as far as possible.
  const open = Object.values(bo.pages).map((i) => pages[i].title);
  const fresh = left.filter((i) => !open.includes(pages[i].title));
  const from = fresh.length ? fresh : left;
  const id = from[Math.floor(Math.random() * from.length)];
  bo.used.push(id);
  return id;
}

const create = () => ({ roundNo: 0, used: [], pages: {}, kept: {}, done: {}, wants: {}, switched: false, poems: [], past: [], judge: {}, at: 0 });

function newRound(bo, tokens) {
  // Last round's poems stay a while, so a quick game master doesn't cost anyone the chance to share theirs.
  Object.assign(bo, { roundNo: bo.roundNo + 1, past: bo.poems, poems: [], judge: {}, at: 0 });
  dealPage(bo, tokens);
  bo.switched = false;
}

/** The same new page for everyone. Whatever they'd done on the last one is gone. */
function dealPage(bo, tokens) {
  const id = drawPage(bo);
  Object.assign(bo, { pages: Object.fromEntries(tokens.map((t) => [t, id])), kept: {}, done: {}, wants: {}, switched: true });
}
/** How many of `n` players have to want a new page: more than half. */
const newPageNeeds = (n) => Math.floor(n / 2) + 1;

/** The words still showing (by number), tidied; null if that isn't a list of this page's words. */
function cleanKept(bo, token, kept) {
  const n = countWords(bo.pages[token]);
  if (!Array.isArray(kept) || kept.length > n || !kept.every((i) => Number.isInteger(i) && i >= 0 && i < n)) return null;
  return [...new Set(kept)].sort((a, b) => a - b);
}

/** Something blacked out, and something left to read. */
const isPoem = (bo, token) => token in bo.pages && bo.kept[token]?.length > 0 && bo.kept[token].length < countWords(bo.pages[token]);

/** Collect the poems in a random order, without saying whose they are. */
function collect(bo) {
  const by = Object.keys(bo.pages).filter((t) => isPoem(bo, t));
  for (let i = by.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [by[i], by[j]] = [by[j], by[i]]; }
  bo.poems = by.map((token, id) => ({ id, by: token, page: bo.pages[token], kept: bo.kept[token] }));
  bo.judge = {};
  bo.at = 0;
}

/** The poem this player could put in the anthology: the one just revealed, or last round's while they write the next. */
const shareable = (bo, token, phase) => ({ 'bo-reveal': bo.poems, 'bo-write': bo.past ?? [] }[phase] ?? []).find((p) => p.by === token);

// ----- the judging: each poem in turn, everyone guesses who wrote it and rates it 1-5 chilis -----
// (The poet picks too, so nobody can tell whose it is; their own picks don't count.)
const current = (bo) => bo.poems[bo.at ?? 0] ?? null;
/** The judgments that count for a poem: not its poet's. { token: { guess, heat } } */
const judgments = (bo, poem) => Object.fromEntries(Object.entries(bo.judge?.[poem.id] ?? {}).filter(([t]) => t !== poem.by));
const heatOf = (bo, poem) => Object.values(judgments(bo, poem)).reduce((n, j) => n + j.heat, 0);
/** The average, to one decimal; null if nobody rated it. */
function averageHeat(bo, poem) {
  const all = Object.values(judgments(bo, poem));
  return all.length ? Math.round((heatOf(bo, poem) / all.length) * 10) / 10 : null;
}
const rightGuessers = (bo, poem) => Object.entries(judgments(bo, poem)).filter(([, j]) => j.guess === poem.by).map(([t]) => t);
/** What each player earns this round: every chili for their poem, and points for each right guess. */
function roundPoints(bo) {
  const pts = {};
  for (const poem of bo.poems) {
    pts[poem.by] = (pts[poem.by] ?? 0) + heatOf(bo, poem);
    for (const t of rightGuessers(bo, poem)) pts[t] = (pts[t] ?? 0) + GUESS_POINTS;
  }
  return pts;
}
/** The hottest poem or poems, by average heat (none if nobody rated). */
function winners(bo) {
  const avg = bo.poems.map((p) => averageHeat(bo, p) ?? 0);
  const top = Math.max(0, ...avg);
  return top ? bo.poems.filter((_, i) => avg[i] === top).map((p) => p.id) : [];
}
/** Whoever named the most poets (none if nobody got one). */
function sharpest(bo) {
  const n = {};
  for (const poem of bo.poems) for (const t of rightGuessers(bo, poem)) n[t] = (n[t] ?? 0) + 1;
  const top = Math.max(0, ...Object.values(n));
  return top ? Object.keys(n).filter((t) => n[t] === top) : [];
}

module.exports = { MAX_PLAYERS, MIN_POEMS_TO_VOTE, HEAT, GUESS_POINTS, LINE_EM, pages, countWords, create, newRound, dealPage, newPageNeeds, cleanKept, isPoem, collect, shareable, current, judgments, heatOf, averageHeat, rightGuessers, roundPoints, winners, sharpest };
