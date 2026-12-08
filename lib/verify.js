// The failsafe. A prompt can only ask; this checks.
//
// Everything in a brief is read as if it came from the filing, so the one
// failure that must never ship is a confident wrong number. The SYSTEM prompt
// forbids invention in seven rule blocks and the models mostly comply — but
// "mostly" is not a guarantee, and nothing was verifying it. This runs after
// generation, against the exact source text the model was given, and it is
// mechanical: string search and arithmetic, no judgement, no second model.
//
// What it can prove:
//   • a figure appears in the source, or follows arithmetically from figures
//     that do (difference, sum, ratio, percentage change, per-period split)
//   • a segment name appears in the segment note it was supposed to come from
//   • guidance was not conjured when no earnings release was supplied
//   • a stated year-over-year direction matches the supplied figures
//   • the scorecard is in range and actually discriminates
//
// What it cannot prove: that an interpretation is sound, or that a real number
// has been attached to the right concept. Those need a reader. This is the
// floor, and the floor is where the damage is.
//
// Severity decides what happens to the brief — see applyVerdict():
//   'block'  a claim that is materially unsupported. The brief does not ship
//            as-is; the pipeline retries once and then strips the field.
//   'warn'   worth recording, not worth withholding.

const MONEY = /\$\s?(\d[\d,]*\.?\d*)\s*(billion|million|trillion|bn|B|M|T)?\b/gi;
const TOL = 0.012; // 1.2% — filings round to the nearest tenth of a billion

// ─── figures in the source, and what they are figures OF ─────────────────────
//
// ⚠️ "Is this number anywhere in the source" is not a check. A brief's source
// is ~66 KB holding 1,000–4,000 numbers, and a bare table figure can stand for
// any magnitude, so nearly every value lands within 1.2% of something. The
// December 2026 mutation test (lib/verify.mutation.js) moved real figures 5%
// and the old matcher blocked 6% of them. So each source figure now carries
// two things the old one threw away: the magnitude it was printed at, and the
// words it was printed next to. A claim matches only a figure whose label
// shares a word with the claim's own sentence (and the one before), and
// derives only from figures the brief cites or from one table row or column
// it names — see supported(). Measured on 29 real briefs: 84% of planted
// misquotes blocked (6% before), docs/FIDELITY_PROOF.md.

const UNITS = { trillion: 1e12, t: 1e12, billion: 1e9, bn: 1e9, b: 1e9, million: 1e6, m: 1e6, thousand: 1e3, k: 1e3 };

// Words that say when or how much, not what. A label made only of these
// anchors nothing.
const STOP = new Set(('three nine six twelve months month ended ending quarter quarters fiscal year years prior '
  + 'total change changes compared period dollars million millions billion billions thousand thousands trillion '
  + 'approximately about from with that this were which their there these those than into same also percent basis '
  + 'points january february march april june july august september october november december details detail '
  + 'table contents page usd per cent share shares rose fell grew increased decreased declined higher lower').split(' '));

// Same thing, different words: "bought" in a brief, "purchases" in a Form 4
// summary; "sold" and "sales"; "capex" and "Capital Expenditure"; "EPS" and
// "Diluted earnings per share"; the desk's JSON keys ("streetEstimate") split
// into words. Plural s is dropped before cutting to six letters.
const SAME = { bought: 'purcha', buy: 'purcha', buys: 'purcha', buying: 'purcha', sold: 'sale', sell: 'sale', sells: 'sale', selling: 'sale', capex: 'expend', pretax: 'before' };
const stems = (text) => new Set((String(text || '')
  .replace(/([a-z])([A-Z])/g, '$1 $2').replace(/earnings per (diluted )?share/gi, ' eps ')
  .replace(/research and development|\bR&D\b/gi, ' rnd ').toLowerCase()
  .match(/[a-z][a-z&]{3,}|\b(eps|rnd)\b/g) || [])
  .filter((w) => !STOP.has(w))
  .map((w) => SAME[w] || w.replace(/(?<=(ss|x|sh|ch))es$/, '').replace(/(?<=...[^s])s$/, '').slice(0, 6)));

const shares = (a, b) => { for (const x of a) if (b.has(x)) return true; return false; };
// Two rows name the same line item: "Services and other" under revenues and
// under cost of revenues, or "Current portion of debt and finance leases" and
// "Debt and finance leases, net of current portion" (the same words). Rows that
// merely share two words ("Income before income tax" / "Income tax expense")
// are different items.
// The clause names a row: two of its words, or its only one.
const named = (words, clause) => [...words].filter((x) => clause.has(x)).length >= Math.min(2, words.size) && words.size > 0;
// One word is not enough: "Net income" and "Income tax" both come down to it.
const sameItem = (a, b) => a.head === b.head && a.words.size > 1 && a.words.size === b.words.size && [...a.words].every((x) => b.words.has(x));

/**
 * Every number in the source with its magnitude, sign, position and label. A
 * figure with a unit ("$28.05B", "$265 million") counts at that unit; a bare
 * table figure counts at the unit the nearest "in millions"/"in billions"
 * before it declares (millions when none does), or as itself when small enough
 * to be a per-share amount. The label is the words just before it on its line,
 * plus the segment heading ("— Client Computing —") it sits under, if any.
 */
function sourceFigures(text) {
  const s = String(text || '');
  // "(in billions)" heads one row or one small table, so it lapses after 500
  // characters; JPM's auto-loan row otherwise put a later loan book in trillions.
  const decls = [...s.matchAll(/(\(?)\bin (thousand|million|billion|trillion)s\b/gi)].map((m) => [m.index, UNITS[m[2].toLowerCase()], m[1] ? m.index + 500 : Infinity]);
  const heads = [...s.matchAll(/^—\s*(.+?)\s*—\s*$/gm)].map((m) => [m.index, m[1]]);
  const blocks = [...s.matchAll(/^=== /gm)].map((m) => m.index);
  const last = (list, pos) => { let hit = null; for (const x of list) { if (x[0] < pos) hit = x; else break; } return hit; };
  const out = [];
  let row = 0, col = 0, prevEnd = 0, rowUnit = null;
  let item = { words: new Set(), head: '' };
  // "6.2 %" is a percentage too: the space used to hide it.
  for (const m of s.matchAll(/(\(|-|−)?\$?\s?(\d[\d,]*\.?\d*)\)?\s*(trillion|billion|million|thousand|bn|B|M|K|T)?\b(\s?%)?/g)) {
    if (m[4]) continue;
    const n = parseFloat(m[2].replace(/,/g, ''));
    if (!n || isNaN(n)) continue;
    const sign = m[1] ? -1 : 1;
    const pos = m.index + (m[1] ? 1 : 0);
    const unit = m[3] && UNITS[m[3].toLowerCase()];
    // Dates, years, footnote marks and column counts are not figures: a bare
    // whole number under 100 (a day, a page) or a year. ("27," in "Sep 27,
    // 2025" ends in a comma that is punctuation, not a thousands mark.)
    const bare = !unit && !m[0].includes('$') && !/[.,]/.test(m[2].replace(/,$/, ''));
    // ⚠️ Except a small figure in a table row, followed by another figure
    // ("Other income (expense), net 38 (3,660)"); a "(1)" footnote mark is not.
    // A cell of a pipe table ("Other operating charges | 10 | 58") always is.
    const next = s.slice(m.index + m[0].length).match(/^\s*\(?(\d[\d,]*\.\d+|\d{1,3}(,\d{3})+)\b/);
    const piped = /\|\s*\$?\s*\(?$/.test(s.slice(Math.max(0, m.index - 6), m.index + (m[1] ? 1 : 0)));
    const cell = piped || (n >= 10 && next);
    if (bare && ((n < 100 && !cell) || (n >= 1990 && n < 2100))) continue;
    // A bare figure is in the unit the nearest "in millions/billions" declares,
    // or in millions (most tables, and a declaration can be pages stale), or
    // in dollars when small (per-share) or too big to be millions (raw JSON
    // amounts, "$1,000,000,000 aggregate principal").
    const decl = last(decls.filter((d) => d[2] > pos), pos)?.[1] || 1e6;
    let values = unit ? [sign * n * unit] : n >= 1e7 ? [sign * n] : [...new Set([decl, 1e6])].map((u) => sign * n * u);
    if (!unit && n < 1e4) values.push(sign * n);
    // "$5.58" — a dollar sign and cents — is a per-share amount, not millions.
    if (!unit && m[0].includes('$') && /\.\d\d$/.test(m[2]) && n < 1000) values = [sign * n];
    const lineStart = s.lastIndexOf('\n', pos) + 1;
    // Words before it on its line, and the words after it up to the next
    // number: "$20.0 billion senior unsecured … term loan facility".
    const lineEnd = s.indexOf('\n', pos) < 0 ? s.length : s.indexOf('\n', pos);
    const after = s.slice(pos + m[0].length, Math.min(lineEnd, pos + m[0].length + 60)).split(/\d/)[0];
    // In prose the subject can sit further back ("Capital expenditures
    // amounted to $13.01 billion …, compared to $6.13 billion"), so a prose
    // figure's label runs back to its sentence start, up to 200 characters.
    // Its object can come after it, past other figures ("included $6,069
    // million of the $6,1xx million fairlife … payment"), so it runs on to the
    // sentence end too.
    const sentence = s.lastIndexOf('. ', pos);
    const prose = sentence > pos - 200 && sentence > lineStart;
    const from = prose ? sentence : Math.max(lineStart, pos - 150);
    const stop = s.indexOf('. ', pos);
    let label = s.slice(from, pos) + ' ' + (prose ? s.slice(pos, Math.min(lineEnd, stop < 0 ? s.length : stop, pos + 200)) : after);
    // The two headings above it: KO nests "— Net operating revenues: —"
    // under "— Latin America | Operating Segments —".
    for (const head of heads.filter((h) => h[0] < pos).slice(-2)) {
      if (!blocks.some((b) => b > head[0] && b < pos)) label += ' ' + head[1];
    }
    // A row is a run of figures on one line with nothing but filler between
    // them ("Research and development 1,630 1,783 1,946 2,371 2,761").
    const gap = s.slice(prevEnd, pos);
    // `item` is the row's own label ("Services and other"), kept for the
    // whole row so a column sum can check both rows are the same line item.
    // The segment heading joins it: "Revenue" under "— CCPG —" is not the
    // same item as "Revenue" under "— DCAI —".
    if (gap.includes('\n') || stems(gap).size) {
      row++; col = 0;
      const head = last(heads, pos);
      const inBlock = head && !blocks.some((b) => b > head[0] && b < pos);
      // Capitals are a section heading run into the row ("OPERATING EXPENSES
      // Research and development"), not part of its name.
      const name = (gap.split(/\n|\|/).filter((x) => /[a-z]/i.test(x)).pop() || '').replace(/\b[A-Z][A-Z&'-]+\b/g, ' ');
      item = { words: stems(name), head: inBlock ? head[1] : '' };
      // A row can declare its own unit: "Revenue ($B) $16.5 $13.7".
      const u = name.match(/\((?:\$\s?|in )(B|M|bn|billions?|millions?)\)/i)?.[1].toLowerCase();
      rowUnit = u ? (u.startsWith('b') ? 1e9 : 1e6) : null;
    } else col++;
    prevEnd = pos + m[0].length;
    if (rowUnit && !unit) values = [sign * n * rowUnit];
    out.push({ values, pos, row, col, item, prose, label: stems(label) });
  }
  return out;
}

// How close a source figure must be to a claim. ⚠️ Not a flat 1.2%: "$16.51B"
// can only have been rounded from 16.505–16.515, and a 1.2% window around it is
// fifty times wider than that — wide enough that, in a 66 KB source, some
// other figure nearly always falls inside it. So the window is what the
// printed precision allows (half a unit in the last printed digit, plus
// SLACK for a figure rounded twice), never more than TOL.
const SLACK = 0.002;
const tolFor = (num, raw) => Math.min(TOL, (0.5 * 10 ** -((num.split('.')[1] || '').length)) / raw + SLACK);
const matches = (c, x) => {
  const v = c.negative ? -x : Math.abs(x);
  return v > 0 && Math.abs(v - c.value) / Math.max(v, c.value) <= c.tol;
};

/**
 * Is a money claim supported by the source? `claim.negative` says it was
 * printed with a minus. `levels` are stem sets for the words around it; the
 * first that names anything the source labels decides which figures it may
 * come from, and `where` narrows them further.
 *
 * Stated: one of those figures matches at the claim's printed precision. A
 * negative claim must be printed negative.
 * Derived, a sum or difference of two of them, only where the brief shows its
 * working:
 * - both are figures the brief cites beside the claim (`cited`), anywhere:
 *   "revenue of $157.36B leaves $50.39B" against a $207.75B estimate;
 * - a change along one table row, when the sentence calls it a change
 *   (`change`) and names the row (`clause`) or cites the other end — "R&D
 *   grew $1,131M", "rose $440M to $5,494M";
 * - down one column, the same line item twice (services revenue less services
 *   cost, current plus long-term debt) or two items the clause names.
 * Row, column and single-cite pairs must sit within ~700 characters.
 * ⚠️ Any-two-figures arithmetic is what let misquotes through: a table holds
 * hundreds of figures, and their pairwise sums and differences cover almost
 * every value (536 of the mutation test's survivors, Dec 2026).
 */
function supported(claim, levels, figs, where = () => true, cited = [], change = false, clause = null) {
  let pool = [];
  for (const ctx of levels) {
    pool = figs.filter((f) => where(f) && shares(f.label, ctx));
    if (pool.length) break;
  }
  for (const f of pool) {
    for (const x of f.values) {
      if (matches(claim, x)) return true;
    }
  }
  // A minus is a fact about the source figure. Arithmetic can always produce
  // one (b − a for any a − b), so a negative claim must be printed negative.
  if (claim.negative) return false;
  const isCited = (f) => cited.some((c) => f.values.some((x) => matches(c, x)));
  for (const f of pool) {
    const fc = isCited(f);
    for (const g of pool) {
      if (g === f) continue;
      const both = fc && isCited(g);
      if (!both && Math.abs(g.pos - f.pos) >= 700) continue;
      // Along a row, only a change the brief calls a change ("grew $1,131M");
      // a sum of two periods means nothing.
      // …and names that row in its own clause.
      // (One word will do for a sentence in the filing's prose: "Other
      // operating charges fell to $58M from $1,044M" → "charges fell $986M".)
      const row = f.row === g.row && change && (fc || !clause || named(f.item.words, clause) || (f.prose && shares(f.item.words, clause)));
      // Down a column: the same item twice, or two items the clause names
      // ("$1.46B … from interest and other income and equity investment gains").
      const col = f.col === g.col && f.row !== g.row && (sameItem(f.item, g.item) ||
        (clause && f.item.head === g.item.head && named(f.item.words, clause) && named(g.item.words, clause)));
      if (!both && !row && !col) continue;
      for (const a of f.values) for (const b of g.values) {
        if (matches(claim, a - b) || matches(claim, b - a) || (!row || both) && matches(claim, a + b)) return true;
      }
    }
  }
  return false;
}

// ─── field walking ────────────────────────────────────────────────────────────

// Walks to leaf strings, remembering the path, so a violation can name the
// field it lives in rather than "somewhere in the brief".
// `near` carries the short strings beside a leaf (a metric's name, a risk's
// title): "Up 45% YoY from $33M" says what $33M is only through its sibling.
function walkFields(node, path = '', out = [], near = '') {
  if (typeof node === 'string') out.push({ path, text: node, near });
  else if (Array.isArray(node)) node.forEach((n, i) => walkFields(n, `${path}[${i}]`, out));
  else if (node && typeof node === 'object') {
    const sib = Object.values(node).filter((v) => typeof v === 'string' && v.length < 80).join(' ');
    for (const [k, v] of Object.entries(node)) walkFields(v, path ? `${path}.${k}` : k, out, sib);
  }
  return out;
}

// The span of the sentence, or clause, holding position i. A sentence ends at
// ". " before a capital (not inside "$12.46 billion"); a clause also at ", "
// and "; ".
function spanAt(text, i, clause = false) {
  const end = clause ? /(?:[\w%)\]]\.|[,;])\s+/g : /[\w%)\]]\.\s+(?=[A-Z])/g;
  let a = 0, b = text.length;
  for (const m of text.matchAll(end)) {
    const stop = m.index + m[0].length;
    if (stop <= i) a = stop; else if (m.index >= i) { b = m.index + 1; break; }
  }
  return [a, b];
}

// The other money figures in the claim's sentence and the one before.
function citedNear(text, claim) {
  const [a] = spanAt(text, claim.index);
  const [p] = a > 1 ? spanAt(text, a - 2) : [a];
  const [, b] = spanAt(text, claim.index);
  return moneyClaims(text).filter((c) => c.index !== claim.index && c.index >= p && c.index < b);
}

// The words that say what a figure is: its sentence and the one before
// ("…fell to $113M from $417M. The remaining $113M can still go to zero").
// `extra` (a sibling field: a metric's name, a risk's title) joins them.
// ⚠️ Clause-first levels were tried and blocked 18 correct figures: a brief
// names the line once and then reports two figures for it.
function contextLevels(text, i, extra = '') {
  const [a, b] = spanAt(text, i);
  const [p] = a > 1 ? spanAt(text, a - 2) : [a];
  return [stems(`${text.slice(p, b)} ${extra}`)];
}

// "$108.0 billion, plus or minus 2%" → the two ends, 105.84e9 and 110.16e9.
// The band must follow its figure within the clause (no "$", ";" or full stop
// between), so a percentage elsewhere in the sentence cannot widen a figure.
const BAND = /\$\s?(\d[\d,]*\.?\d*)\s*(billion|million|trillion|bn|B|M|T)?\b[^$;]{0,40}?(?:plus or minus|±|\+\/[-−])\s*(\d+(?:\.\d+)?)\s*%/gi;
export function guidanceBounds(text) {
  const out = [];
  for (const m of String(text || '').matchAll(BAND)) {
    if (/\.\s/.test(m[0])) continue;   // the band sits in a later sentence
    const raw = parseFloat(m[1].replace(/,/g, ''));
    const u = (m[2] || '').toLowerCase();
    const v = raw * (u.startsWith('t') ? 1e12 : u.startsWith('b') ? 1e9 : u.startsWith('m') ? 1e6 : 1);
    const p = parseFloat(m[3]) / 100;
    if (v > 0 && p > 0 && p < 0.5) out.push(v * (1 - p), v * (1 + p));
  }
  return out;
}

function moneyClaims(text) {
  const out = [];
  for (const m of String(text || '').matchAll(MONEY)) {
    const raw = parseFloat(m[1].replace(/,/g, ''));
    if (isNaN(raw)) continue;
    const u = (m[2] || '').toLowerCase();
    const mult = u.startsWith('t') ? 1e12 : u.startsWith('b') ? 1e9 : u.startsWith('m') ? 1e6 : 1;
    // "-$203.88B" is negative; "$15.0B - $16.0B" and "$15.0B-$16.0B" are a range.
    const before = String(text).slice(Math.max(0, m.index - 2), m.index);
    out.push({ text: m[0].trim(), value: raw * mult, tol: tolFor(m[1].replace(/,/g, ''), raw), index: m.index, negative: /(^|[^\w.%)])[-−]$/.test(before) });
  }
  return out;
}

// Forward-looking clauses state thresholds that MUST NOT be in the source —
// "revenue above $13.8 billion moves this up" is a level the analyst is
// setting, not a figure being reported. Checking those for grounding would
// punish exactly the behaviour Rule 6 demands, so they are exempt.
// ⚠️ Tested on the figure's own CLAUSE, and only with words that set a level.
// It used to be tested on the whole field with "were", "over", "in 2026" and
// every quarter's name in the list, which exempted almost every sentence about
// the quarter itself: 411 of the mutation test's surviving misquotes went
// through that door (Dec 2026).
const FORWARD = /\b(above|below|at or (above|below)|under|beyond|exceeds?|tops?|falls? (to|below)|reach|would|could|if|unless|next quarter|next year|target|threshold|moves? (this|it) (up|down))\b/i;
// Words about estimates mark a forward figure only when it stands alone
// ("revenue estimates of $99.6B"). Beside other figures it is arithmetic and
// is checked. (A later period — "the fourth quarter", "2027" — still exempts
// on its own: implied fourth-quarter figures are built from estimates the
// source spreads across pages, and KO/bench-Q's "$0.58 a year ago" for a
// quarter the source never prints passes only through this door.)
const SOFT = /\b(reach(es|ing)|guidance|guided?|outlook|forecasts?|expects?|consensus|estimates?)\b/i;

// Wording that makes a figure a change rather than a level.
const CHANGE = /\b(rose|rise[ns]?|fell|falls?|grew|grow[ns]?|increase[ds]?|decrease[ds]?|declined?|declines|drop(ped|s)?|up|down|added|adds?|cuts?|lower|higher|gain(ed|s)?|lost|swung|swings?|jump(ed|s)?|changed?|improved?|widened|narrowed|shrank|expanded|more|less)\b/i;

// Words that pin a figure to a period already reported (the reported
// quarter's own name is added per source, in pastPeriods).
const PAST = 'nine[- ]months?|six[- ]months?|year[- ]to[- ]date|ytd|this quarter|the quarter|a year (earlier|ago)|last year|prior year|year[- ]end';
// ⚠️ A 10-K reports the filer's FISCAL fourth quarter whatever calendar quarter
// it closes: Apple's September 10-K is "Q3" by calendar, and its statements
// block labels the derived three months as the fourth quarter. Read as a later
// period, every figure the brief gives for that quarter went unchecked.
const annual = (sourceText) => /\(from SEC 10-K filing\)/.test(String(sourceText || ''));
function pastPeriods(sourceText) {
  const q = String(sourceText || '').match(/Reporting Period: Q([1-4])/)?.[1];
  const name = q && ['first', 'second', 'third', 'fourth'][q - 1];
  return new RegExp(`\\b(${PAST}${q ? `|${name}[- ]quarter|q${q}` : ''}${annual(sourceText) ? '|fourth[- ]quarter|q4' : ''})\\b`, 'i');
}
const lastAt = (text, re) => { let i = -1; for (const m of text.matchAll(new RegExp(re.source, 'gi'))) i = m.index; return i; };

// Quarters and years after the one being reported are forward too.
function laterPeriods(sourceText) {
  const m = String(sourceText || '').match(/Reporting Period: Q([1-4]) (\d{4})/);
  if (!m) return /\b(fourth|first|second|third)[- ]quarter\b|\bin 20\d\d\b/i; // unknown: the old, wide rule
  const top = annual(sourceText) ? 3 : 4; // a 10-K's own quarter is the fourth
  const names = ['first', 'second', 'third', 'fourth'].slice(Number(m[1]), top);
  const y = Number(m[2]);
  return new RegExp(`\\b(${[...names.map((n) => `${n}[- ]quarter`), ...(Number(m[1]) < top ? [`Q[${Number(m[1]) + 1}-${top}]`] : []), y + 1, y + 2].join('|')})\\b`, 'i');
}

// Fields that are forward-looking by definition.
const FORWARD_FIELDS = /^(theSetup|forwardOutlook\.(catalysts|callQuestions|guide|momNote))/;

// The pipeline verifies a brief, then its retry, against the same source.
// ponytail: one-entry memo; a Map if callers ever interleave sources.
let lastSource = { src: null, figs: null };

// ─── the checks ───────────────────────────────────────────────────────────────

export function verifyBrief(brief, { sourceText, segmentText, hasRelease, financials } = {}) {
  const violations = [];
  const add = (severity, code, field, detail) => violations.push({ severity, code, field, detail });

  // The segment note is part of the source, so its figures count as stated.
  // Callers normally pass the whole assembled prompt as sourceText (which
  // already contains the note); concatenating is belt and braces for callers
  // that pass only the financial block.
  const src = `${sourceText || ''}\n${segmentText || ''}`;
  if (lastSource.src !== src) lastSource = { src, figs: sourceFigures(src) };
  const figs = lastSource.figs;
  const segSrc = String(segmentText || '').toLowerCase();
  const fullSrc = `${sourceText || ''}\n${segmentText || ''}`.toLowerCase();
  const noteStart = String(sourceText || '').length + 1;

  // 1. Headlines are real or absent. The handler also strips these, but a
  //    generated headline carrying a real masthead is the single most damaging
  //    thing a brief can contain, so it is checked as well as stripped.
  const heads = brief?.newsSentiment?.headlines;
  if (Array.isArray(heads) && heads.length && heads.some((h) => h && !h.url)) {
    add('block', 'generated_headline', 'newsSentiment.headlines',
      `${heads.filter((h) => h && !h.url).length} headline(s) with no source URL — the platform attaches real ones, the model must not write any`);
  }

  // 2. Segment names must come from the segment note. When no note was supplied
  //    the array must be empty; a name from memory is the failure that started
  //    all of this.
  for (const [i, seg] of (brief?.segmentHighlights || []).entries()) {
    const name = String(seg?.name || '').trim();
    if (!name) continue;
    if (!segSrc) {
      add('block', 'segment_without_source', `segmentHighlights[${i}]`,
        `"${name}" — no segment note was supplied for this filing, so segmentHighlights must be empty`);
      continue;
    }
    // ⚠️ Two different questions, two different severities. The failure that
    // matters is a segment named from MEMORY — so the blocking test is against
    // the WHOLE source. A name that is in the MD&A but not in the segment note
    // has still been read rather than recalled: Seaboard's note is consolidated
    // and does not break out CT&M or Marine, but its MD&A discusses both, and
    // blocking those would delete correct work and teach the operator to
    // distrust the checker.
    const inText = (hay) => {
      const words = name.replace(/[^A-Za-z0-9& ]/g, ' ').split(/\s+/).filter((w) => w.length > 3);
      return words.length
        ? words.filter((w) => hay.includes(w.toLowerCase())).length / words.length >= 0.6
        : hay.includes(name.toLowerCase());
    };
    if (!inText(fullSrc)) {
      add('block', 'invented_segment', `segmentHighlights[${i}]`,
        `"${name}" appears nowhere in the supplied filing text`);
    } else if (!inText(segSrc)) {
      add('warn', 'segment_outside_note', `segmentHighlights[${i}]`,
        `"${name}" is in the filing text but not in the segment note — check the figures came with it`);
    }
    // A segment's figure comes from the segment table (or release tables)
    // under its own name; only a segment the note does not carry may take its
    // figure from the rest of the filing.
    const inNote = inText(segSrc);
    const isNote = segSrc.includes(' | ');
    // …and, in a segment note, from this quarter's or the year-ago column (its
    // first two): a misquote otherwise finds a home among a segment's
    // nine-month figures. (Release tables, Tesla's stand-in, run oldest
    // quarter first, so they keep every column.)
    const fromNote = (f, cols = 1) => !inNote || (f.pos >= noteStart && (!isNote || f.col <= cols));
    const valueLen = String(seg?.value || '').length;
    for (const claim of moneyClaims(`${seg?.value || ''} ${seg?.change || ''}`)) {
      const cited = moneyClaims(`${seg?.value || ''} ${seg?.change || ''} ${seg?.note || ''}`).filter((c) => c.index !== claim.index || c.text !== claim.text);
      // Every word of a two-word name, or two of a longer one: JPMorgan's
      // "Commercial & Investment Bank" and "Consumer & Community Banking" share
      // "bank", which let one segment's revenue verify under the other.
      const nameStems = stems(name);
      // A segment's value is this quarter's figure (the note's first column); its
      // change may also reach the year-ago column.
      const isChange = claim.index > valueLen;
      const mine = (f) => fromNote(f, isChange ? 1 : 0) && [...nameStems].filter((x) => f.label.has(x)).length >= Math.min(2, nameStems.size);
      if (!supported(claim, [nameStems], figs, mine, cited, isChange)) {
        add('block', 'segment_figure_unsupported', `segmentHighlights[${i}].value`,
          `${claim.text} for "${name}" is neither in the source nor derivable from it`);
      }
    }
  }

  // 3. Guidance is management's, or it does not exist. With no earnings release
  //    there is nothing to quote, and a range back-solved from reported results
  //    is a forecast wearing management's clothes.
  //    With a release, a guidance figure is a quote: it must be printed in the
  //    release itself. (These fields used to be exempt as forward-looking, so
  //    an invented range sailed through whenever a release existed.)
  if (hasRelease) {
    const rel = String(sourceText || '').search(/^=== EARNINGS PRESS RELEASE/m);
    const relEnd = rel < 0 ? -1 : String(sourceText).indexOf('\n=== ', rel + 1);
    const inRelease = (f) => rel >= 0 && f.pos > rel && (relEnd < 0 || f.pos < relEnd);
    // A range stated as a midpoint and a band ("$108.0 billion, plus or minus
    // 2%") prints neither end, but both are the release's own figures: NVDA's
    // $105.84B and $110.16B were blocked as invented (gen3, 5 Dec 2026).
    const bounds = rel < 0 ? [] : guidanceBounds(String(sourceText).slice(rel, relEnd < 0 ? undefined : relEnd));
    for (const k of ['guideRev', 'guideMargin', 'guideCapex']) {
      for (const claim of moneyClaims(brief?.forwardOutlook?.[k])) {
        if (!figs.some((f) => inRelease(f) && f.values.some((x) => matches(claim, x))) && !bounds.some((x) => matches(claim, x))) {
          add('block', 'guidance_not_in_release', `forwardOutlook.${k}`,
            `${claim.text} is not printed in the earnings release, the only place guidance comes from`);
        }
      }
    }
  }
  if (!hasRelease) {
    for (const k of ['guideRev', 'guideMargin', 'guideCapex']) {
      const v = String(brief?.forwardOutlook?.[k] ?? '').trim();
      if (v && !/^(not provided|not disclosed|none|n\/a|—|-)$/i.test(v) && /\d/.test(v)) {
        add('block', 'guidance_without_release', `forwardOutlook.${k}`,
          `"${v}" — no earnings release was found for this quarter, so no guidance figure can be quoted`);
      }
    }
  }

  // 4. Every backward-looking money claim must be stated or derivable.
  const later = laterPeriods(sourceText), past = pastPeriods(sourceText);
  for (const { path, text, near: sib } of walkFields(brief)) {
    if (FORWARD_FIELDS.test(path)) continue;
    // segmentHighlights are checked against the segment note above, with a
    // message that names the segment. Checking them again here would report
    // the same figure twice under a vaguer code.
    if (path.startsWith('segmentHighlights')) continue;
    for (const claim of moneyClaims(text)) {
      // A clause setting a future level is exempt — see FORWARD.
      const [a, b] = spanAt(text, claim.index, true);
      const clause = text.slice(a, b);
      const cited = citedNear(text, claim);
      // A later period exempts what follows it, not a figure the clause pins
      // to a reported period first: "Nine months of revenue at $46.22B plus the
      // Q4 range gives $61.22B" checks the $46.22B and exempts the $61.22B.
      const lead = text.slice(a, claim.index);
      const pinned = lastAt(lead, past) > lastAt(lead, later);
      if (FORWARD.test(clause) || (later.test(clause) && !pinned) || (!cited.length && SOFT.test(clause))) continue;
      const [p, q] = spanAt(text, claim.index);
      if (supported(claim, contextLevels(text, claim.index, sib), figs, () => true, cited, CHANGE.test(text.slice(p, q)), stems(clause))) continue;
      add('block', 'unsupported_figure', path,
        `${claim.text} appears nowhere in the source and does not follow from it`);
    }
  }

  // 5. A stated direction must match the supplied figures. The model is given
  //    revenue and its year-ago comparable; claiming growth against a decline
  //    is a contradiction the data can settle on its own.
  const revChange = financials?.table?.revenue?.change;
  if (revChange) {
    const fell = /^-/.test(revChange);
    const summary = String(brief?.summary || '');
    // ⚠️ A brief legitimately says both. Coca-Cola's summary reports firmwide
    // revenue up 5.1% AND "Latin America's revenue fell 4.2%" — both true, and
    // a bare regex flagged it as a contradiction. Only an UNCONTRADICTED claim
    // in the wrong direction is evidence of anything, so each direction counts
    // only when the other is absent.
    // Classify per sentence. A proximity window measured in characters cannot
    // be used here: "$12.46 billion" contains a full stop, so any window built
    // from [^.] stops dead inside the very figure it needs to read, and the
    // growth clause goes unseen. Split on sentence ends that are not decimals.
    const sentences = summary.split(/(?<=[a-z%)\]])\.\s+(?=[A-Z])/);
    // ⚠️ And per clause, not per sentence: "Revenue was $28.05B, down 0.2%, while
    // gross margin rose" read as revenue growth and blanked a correct Tesla
    // summary (bench, Nov 2026). The verb has to sit in the clause naming revenue.
    const clauses = sentences.flatMap((x) => x.split(/[;,]\s+|\s+(?:while|but|and|whereas|as)\s+/i));
    const withRevenue = clauses.filter((x) => /\brevenues?\b/i.test(x));
    const claimsGrowth = withRevenue.some((x) => /\b(grew|rose|increased|climbed|expanded|up \d)/i.test(x));
    const claimsFall = withRevenue.some((x) => /\b(fell|declined|dropped|shrank|contracted|slipped|down \d)/i.test(x));
    // A clause that quotes revenue's own percentage settles it outright, whatever
    // else the summary says: "Revenue fell 8.1%" against +8.1% is wrong even
    // beside "costs rose faster than revenue".
    const pct = Math.abs(parseFloat(revChange));
    const quoted = withRevenue.filter((x) => [...x.matchAll(/(\d+(?:\.\d+)?)%/g)].some((m) => Math.abs(Number(m[1]) - pct) < 0.15));
    const wrongWay = quoted.some((x) => (fell ? /\b(grew|rose|increased|climbed|expanded|up)\b/i : /\b(fell|declined|dropped|shrank|contracted|slipped|down)\b/i).test(x));
    if (wrongWay) add('block', 'direction_contradiction', 'summary', `revenue ${revChange} but the summary quotes that figure moving the other way`);
    else if (fell && claimsGrowth && !claimsFall) add('block', 'direction_contradiction', 'summary', `revenue ${revChange} but the summary says only that it grew`);
    else if (!fell && claimsFall && !claimsGrowth) add('block', 'direction_contradiction', 'summary', `revenue ${revChange} but the summary says only that it fell`);
  }

  // 6. Scorecard sanity. Not a judgement about whether the grade is right —
  //    only that it is inside the stated range and that the five lines
  //    discriminate, which Rule 7 demands and the old corpus never did.
  const bd = brief?.scorecard?.breakdown || [];
  const scores = bd.map((b) => Number(b?.score)).filter((n) => Number.isFinite(n));
  const total = Number(brief?.scorecard?.total);
  if (!Number.isFinite(total) || total < 0 || total > 100) {
    add('block', 'score_out_of_range', 'scorecard.total', `total is ${brief?.scorecard?.total}`);
  }
  if (scores.length !== 5) add('warn', 'breakdown_shape', 'scorecard.breakdown', `${scores.length} lines, expected 5`);
  if (scores.some((s) => s < 0 || s > 100)) add('block', 'score_out_of_range', 'scorecard.breakdown', JSON.stringify(scores));
  if (scores.length >= 5 && Math.max(...scores) - Math.min(...scores) < 6) {
    add('warn', 'breakdown_clustered', 'scorecard.breakdown', `spread of ${Math.max(...scores) - Math.min(...scores)} — the five lines are not discriminating`);
  }
  if (Number.isFinite(total) && scores.length && (total > Math.max(...scores) + 8 || total < Math.min(...scores) - 8)) {
    add('warn', 'total_off_breakdown', 'scorecard.total', `total ${total} sits outside its own breakdown ${JSON.stringify(scores)}`);
  }

  const blocking = violations.filter((v) => v.severity === 'block');
  return {
    ok: blocking.length === 0,
    checkedAt: new Date().toISOString(),
    violations,
    blocking: blocking.length,
    warnings: violations.length - blocking.length,
  };
}

/**
 * What the reader gets when a claim cannot be supported.
 *
 * Not a hard failure: a brief is a dozen sections and one bad figure should not
 * cost the reader the other eleven. Blocking violations have their field
 * removed — an absent section is honest, a wrong number is not — and the report
 * carries the verdict so the UI and the operator can both see what happened.
 */
export function applyVerdict(brief, verdict) {
  if (verdict.ok) return { ...brief, verification: verdict };
  const out = structuredClone(brief);

  for (const v of verdict.violations.filter((x) => x.severity === 'block')) {
    const seg = v.field.match(/^segmentHighlights\[(\d+)\]/);
    if (seg) { out._dropSegments = out._dropSegments || new Set(); out._dropSegments.add(Number(seg[1])); continue; }
    if (v.field === 'newsSentiment.headlines') { out.newsSentiment = { ...out.newsSentiment, headlines: [] }; continue; }
    if (v.field.startsWith('forwardOutlook.guide')) {
      const k = v.field.split('.')[1];
      out.forwardOutlook = { ...out.forwardOutlook, [k]: 'Not provided' };
      continue;
    }
    // Anything else: blank the leaf rather than ship an unsupported claim.
    const parts = v.field.replace(/\[(\d+)\]/g, '.$1').split('.');
    let ref = out;
    for (let i = 0; i < parts.length - 1 && ref; i++) ref = ref[parts[i]];
    const leaf = parts[parts.length - 1];
    if (ref && typeof ref === 'object' && typeof ref[leaf] === 'string') ref[leaf] = '';
  }

  if (out._dropSegments) {
    out.segmentHighlights = (out.segmentHighlights || []).filter((_, i) => !out._dropSegments.has(i));
    delete out._dropSegments;
  }
  return { ...out, verification: verdict };
}

/** One line an operator can read in a log. */
export const verdictLine = (t, q, y, v) =>
  `[verify] ${t} ${q} ${y} — ${v.ok ? 'clean' : `${v.blocking} blocking`}${v.warnings ? `, ${v.warnings} warning(s)` : ''}` +
  (v.ok ? '' : ': ' + v.violations.filter((x) => x.severity === 'block').map((x) => `${x.field} ${x.code}`).join('; '));

// ─── self-check ───────────────────────────────────────────────────────────────

export function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  const source = `
Revenue (three months ended Sep 27, 2025): $13.65B — prior year: $13.28B, +2.8% YoY
Operating Income (three months ended Sep 27, 2025): $683.0M — operating margin 5.0%
Other operating charges fell to $58M from $1,044M.
`;
  const segments = 'Revenue | 13,653 | 13,284\n— Client Computing —\nRevenue | 8,535 | 8,161';
  const figs = sourceFigures(source);
  const rev = [stems('Revenue rose')], charges = [stems('operating charges')];

  const c = (t) => moneyClaims(t)[0];
  ok(supported(c('$13.65B'), rev, figs), 'a stated figure must verify');
  ok(supported(c('$986M'), charges, figs, undefined, [], true), '"fell $986M": $1,044M − $58M must verify as a change');
  ok(!supported(c('$986M'), charges, figs), 'a difference the brief does not call a change must NOT verify');
  ok(!supported(c('$4.2B'), rev, figs), 'an invented figure must NOT verify');
  ok(!supported(c('$13.65M'), rev, figs), 'the right digits at the wrong magnitude must NOT verify');
  ok(!supported(c('-$13.65B'), rev, figs), 'a figure the source prints positive must not verify with a minus');
  ok(!supported(c('$683.0M'), rev, figs), 'a real figure for another line must not verify as revenue');
  ok(!supported(c('$13.80B'), rev, figs), '$13.80B is 1.1% from $13.65B: inside the old flat window, outside what two decimals allow');
  ok(supported(c('$13.7B'), rev, figs), 'a figure printed to fewer digits gets the wider window its rounding needs');

  const base = {
    summary: 'Revenue rose to $13.65B from $13.28B.',
    segmentHighlights: [{ name: 'Client Computing', value: '$8.54B', change: '+4.6% YoY' }],
    newsSentiment: { overall: 'Mixed', headlines: [] },
    scorecard: { total: 64, breakdown: [58, 80, 52, 62, 68].map((s, i) => ({ label: `L${i}`, score: s })) },
    forwardOutlook: { guideRev: 'Not provided', guideMargin: 'Not provided', guideCapex: 'Not provided' },
    theSetup: { gradeMover: 'Revenue above $13.8 billion moves this up.' },
  };
  const args = { sourceText: source, segmentText: segments, hasRelease: false, financials: { table: { revenue: { change: '+2.8% YoY' } } } };

  const clean = verifyBrief(base, args);
  ok(clean.ok, 'a grounded brief must pass: ' + JSON.stringify(clean.violations));

  // A forward threshold is not in the source and must not be treated as one.
  ok(!clean.violations.some((v) => v.field === 'theSetup.gradeMover'),
    'a forward threshold must be exempt — Rule 6 requires those numbers');

  // Each failure mode, one at a time.
  const invented = verifyBrief({ ...base, segmentHighlights: [{ name: 'Mobileye Robotaxi Division', value: '$2.10B' }] }, args);
  ok(!invented.ok && invented.violations.some((v) => v.code === 'invented_segment'), 'an invented segment must block');

  const noNote = verifyBrief(base, { ...args, segmentText: '' });
  ok(!noNote.ok && noNote.violations.some((v) => v.code === 'segment_without_source'),
    'segments with no supplied note must block');

  const guided = verifyBrief({ ...base, forwardOutlook: { guideRev: '$14.0B – $15.0B' } }, args);
  ok(!guided.ok && guided.violations.some((v) => v.code === 'guidance_without_release'),
    'guidance with no earnings release must block');

  const madeUp = verifyBrief({ ...base, financialsNote: 'Cash stood at $47.31B.' }, args);
  ok(!madeUp.ok && madeUp.violations.some((v) => v.code === 'unsupported_figure'), 'an invented figure must block');

  const backwards = verifyBrief({ ...base, summary: 'Revenue fell sharply this quarter.' }, args);
  ok(!backwards.ok && backwards.violations.some((v) => v.code === 'direction_contradiction'),
    'a direction that contradicts the data must block');

  // Both of these were FALSE POSITIVES against real briefs and are pinned so
  // they cannot come back: a mixed summary that reports firmwide growth and a
  // regional decline, and a segment the MD&A names but the note does not.
  const mixed = verifyBrief({ ...base, summary: 'Revenue rose 2.8% to $13.65B, though Latin America revenue fell 4.2%.' }, args);
  ok(!mixed.violations.some((v) => v.code === 'direction_contradiction'),
    'a summary reporting firmwide growth AND a regional decline is not a contradiction');
  const down = { ...args, financials: { table: { revenue: { change: '-0.2% YoY' } } } };
  const tesla = verifyBrief({ ...base, summary: 'Tesla kept revenue flat and improved gross margin this quarter. Revenue was $28.05B, down 0.2% from $28.10B a year ago, while gross margin rose to 19.6% from 18.0%.' }, down);
  ok(!tesla.violations.some((v) => v.code === 'direction_contradiction'),
    'another metric rising in the same sentence is not a revenue growth claim');
  const grewWhenFell = verifyBrief({ ...base, summary: 'Revenue grew to $13.65B this quarter.' }, down);
  ok(grewWhenFell.violations.some((v) => v.code === 'direction_contradiction'), 'growth claimed on falling revenue must still block');
  const flipped = verifyBrief({ ...base, summary: 'Costs rose faster than revenue. Revenue fell 2.8% to $13.65B.' }, args);
  ok(flipped.violations.some((v) => v.code === 'direction_contradiction'), "revenue's own +2.8% quoted as a fall must block, whatever else rose");

  // Table reading (December 2026 mutation test): a row's own unit, a per-share
  // amount, and arithmetic only down one line item.
  const t = sourceFigures('Revenue ($B) $16.5 $13.7\nEPS $ 5.58 $ 4.64\nServices and other 4,605 3,475\nCost of revenues\nServices and other 3,871 3,109\nNet income 3,520 4,270\nIncome tax 1,895 1,630');
  ok(supported(c('$16.5B'), [stems('revenue')], t) && !supported(c('$16.5M'), [stems('revenue')], t), '"Revenue ($B) $16.5" is $16.5B, not $16.5M');
  ok(!supported(c('$4.6M'), [stems('eps')], t), '"$ 4.64" is a per-share amount, not millions');
  ok(supported(c('$734M'), [stems('services gross profit')], t), 'services revenue less services cost, down one column, must verify');
  ok(!supported(c('$5.415B'), [stems('net income tax')], t), 'two different lines the sentence does not name must not add up');

  const offNote = verifyBrief({ ...base, segmentHighlights: [{ name: 'Marine', value: '$1.20B' }] },
    { ...args, sourceText: source + '\nThe Marine segment reported revenue of $1.20B on higher volumes.' });
  // …but another segment's figure under its name is a misquote, not a warning.
  const borrowed = verifyBrief({ ...base, segmentHighlights: [{ name: 'Marine', value: '$8.54B' }] },
    { ...args, sourceText: source + '\nThe Marine segment reported higher volumes.' });
  ok(borrowed.violations.some((v) => v.code === 'segment_figure_unsupported'), "Client Computing's $8.54B must not verify as Marine's");
  ok(offNote.ok, 'a segment named in the MD&A but absent from the note must not block');
  ok(offNote.violations.some((v) => v.code === 'segment_outside_note'), 'it should warn, though');

  const fakeHead = verifyBrief({ ...base, newsSentiment: { overall: 'Positive', headlines: [{ text: 'Intel surges', source: 'Bloomberg' }] } }, args);
  ok(!fakeHead.ok && fakeHead.violations.some((v) => v.code === 'generated_headline'), 'a headline with no URL must block');

  // And the repair keeps the rest of the brief.
  const repaired = applyVerdict({ ...base, segmentHighlights: [{ name: 'Invented Unit', value: '$9.99B' }] },
    verifyBrief({ ...base, segmentHighlights: [{ name: 'Invented Unit', value: '$9.99B' }] }, args));
  ok(repaired.segmentHighlights.length === 0, 'the unsupported segment must be dropped');
  ok(repaired.summary === base.summary, 'the rest of the brief must survive');

  // A Q4 brief: no Q5 to look forward to, and next year is still forward.
  const q4 = verifyBrief({ ...base, summary: 'Revenue was $13.65B. It could reach $15.0B in 2026.' }, { ...args, sourceText: 'Reporting Period: Q4 2025\n' + source });
  ok(q4.ok, 'a Q4 brief must verify, with 2026 read as forward');
  // With no later quarter the old pattern had an empty alternative, "(|2026|2027)",
  // which matched every clause: every figure in every Q4 brief went unchecked.
  ok(!verifyBrief({ ...base, summary: 'Revenue was $19.99B.' }, { ...args, sourceText: 'Reporting Period: Q4 2025\n' + source }).ok, 'an invented figure in a Q4 brief blocks');
  // A September 10-K is calendar Q3 but reports the fiscal fourth quarter:
  // a figure for it is checked, not waved through as a later period.
  const tenK = (summary) => verifyBrief({ ...base, summary }, { ...args, sourceText: 'Reporting Period: Q3 2025\n=== MANAGEMENT DISCUSSION & ANALYSIS (from SEC 10-K filing) ===\n' + source });
  ok(tenK('Fourth-quarter revenue was $13.65B.').ok, 'a 10-K\'s fourth-quarter figure from the source passes');
  ok(!tenK('Fourth-quarter revenue was $14.20B.').ok, 'an invented 10-K fourth-quarter figure blocks');
  ok(verifyBrief({ ...base, summary: 'Revenue was $13.65B. Fourth-quarter revenue could be $14.20B.' }, { ...args, sourceText: 'Reporting Period: Q3 2025\n' + source }).ok, 'in a 10-Q the fourth quarter is still later');
  // "($13.65B)" is an aside, not a minus.
  ok(verifyBrief({ ...base, summary: 'Revenue ($13.65B) rose 2.8%.' }, args).ok, 'a figure in brackets is not negative');
  // "(in billions)" lapses; a loan book 3,000 characters on is in millions again.
  const lapsed = sourceFigures('Origination volume (in billions) $ 10.8 $ 12.3\n' + 'x '.repeat(1500) + '\nTotal loans 938,842 900,000');
  ok(lapsed[0].values.includes(10.8e9) && lapsed.at(-1).values.every((v) => v < 1e12), 'a bracketed unit must not carry to a later table');
  ok(repaired.verification.blocking > 0, 'the verdict must ride along on the report');

  // A range given as a midpoint and a band: both ends are the release's figures.
  const banded = (guideRev, release) => verifyBrief({ ...base, forwardOutlook: { ...base.forwardOutlook, guideRev } }, { ...args, hasRelease: true, sourceText: source + '\n=== EARNINGS PRESS RELEASE (8-K Item 2.02) ===\n' + release });
  const nvda = 'Revenue is expected to be $108.0 billion, plus or minus 2%. Gross margins are expected to be 75.0%.';
  ok(banded('$105.84B to $110.16B', nvda).ok, 'the ends of "plus or minus 2%" pass');
  ok(banded('$105.84B to $110.16B', 'Revenue is expected to be $108.0 billion ± 2%.').ok, '"±" reads as plus or minus');
  ok(!banded('$104.76B to $111.24B', nvda).ok, 'a band wider than stated blocks');
  ok(!banded('$105.84B to $110.16B', 'Revenue is expected to be $108.0 billion. Margins are expected to be up plus or minus 2% points.').ok, 'a band in a later sentence does not belong to the figure');

  console.log(`verify.js OK — ${figs.length} source figures; blocked invented segments, invented figures, ungrounded guidance, fake headlines and a reversed direction; passed derived arithmetic and forward thresholds`);
}

if (process.argv[1]?.endsWith('verify.js')) demo();
