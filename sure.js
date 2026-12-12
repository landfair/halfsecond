// Sure I'm Sure: rules helpers. Everyone writes a hard trivia question (one they think about half the
// table can answer) with its answer; if exactly half get it right, the writer scores N points, and if
// everyone or no one gets it, the writer loses N. Each player has confidence chips numbered 1..N (N = players). For each
// question, everyone but its author answers and bets one unused chip: right keeps the chip (its number is
// points), wrong loses it. The game ends after every question; the highest total wins.

/** Lowercase, no accents or punctuation, no leading article, single spaces. */
function norm(text) {
  return String(text ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(the|a|an) /, '');
}

/** Edit distance (for typos), counting two swapped letters as one edit. */
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const FILLER = new Set(['and', 'of', 'the', 'a', 'an', 'in', 'on', 'it', 'is', 'its', 'was', 'i', 'think']);
const typo = (a, b) => distance(a, b) <= Math.max(1, Math.floor(b.length * 0.2));

/**
 * A first guess at whether an answer matches the author's: the same after tidying, a small typo away,
 * the key's last word ("Best" for "Pete Best", "Federer"), or every word of the key in the answer.
 * The question's author has the final say.
 */
function matches(answer, key) {
  const a = norm(answer), k = norm(key);
  if (!a || !k) return false;
  if (a === k) return true;
  // Numbers have to be exact: every number in the key, and no others.
  const nums = (x) => (x.match(/\d+/g) ?? []).join(' ');
  if (nums(k)) return nums(a) === nums(k) && (k.replace(/\d+/g, '').trim() === '' || matches(a.replace(/\d+/g, ''), k.replace(/\d+/g, '')));
  if (typo(a, k)) return true;
  const kw = k.split(' ').filter((w) => !FILLER.has(w));
  const aw = a.split(' ').filter((w) => !FILLER.has(w));
  if (!kw.length || !aw.length) return false;
  // The key's surname (or last word) alone, if it's a real word.
  if (kw.length > 1 && aw.length === 1 && kw[kw.length - 1].length >= 3 && typo(aw[0], kw[kw.length - 1])) return true;
  // Every word of the key appears (allowing typos), e.g. "I think it's Roger Federer".
  return kw.every((w) => aw.some((x) => x === w || (w.length >= 4 && typo(x, w))));
}

/**
 * The question writer's bonus: N points if half the players who answered got it right. With an odd
 * number of answerers, either count nearest half counts (e.g. 2 or 3 of 5).
 */
function halfRight(right, answered) {
  if (!answered) return false;
  return right === Math.floor(answered / 2) || right === Math.ceil(answered / 2);
}

/**
 * The question writer's points for one question, with n players: +n for (nearly) half right, -n if
 * everyone got it or nobody did, otherwise nothing. (One answerer can't be "half", so that scores 0.)
 */
function writerPoints(right, answered, n) {
  if (answered < 2) return 0;
  if (right === 0 || right === answered) return -n;
  return halfRight(right, answered) ? n : 0;
}

module.exports = { norm, matches, distance, halfRight, writerPoints };
