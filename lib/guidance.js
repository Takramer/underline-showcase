// Said vs did: last quarter's guidance, settled against this quarter's filing.
//
// Read from the previous quarter's earnings release (the Item 2.02 8-K), the
// same document getEarningsRelease() already finds, and settled against the
// three-month XBRL figures the desk already holds (`desk.latest`). Parsed by
// pattern, not by a model, so every range shown is a phrase the company wrote.
// Revenue and GAAP gross margin only: they are the two lines companies guide
// most and the two a quarterly XBRL fact settles cleanly.
// ponytail: operating expenses and EPS guidance are common too; add a concept
// here and a field in desk.latest when they matter.
import { getEarningsRelease } from './filingdocs.js';
import { earlierFiling, submissions } from './edgar.js';
import { guideValue } from './money.js';

const SCALE = { billion: 1e9, million: 1e6 };
const num = (s) => parseFloat(String(s).replace(/,/g, ''));

// Full-year guidance sits in the same paragraph and must never settle against a
// quarter. A full-year revenue figure is ~4x a quarter's, so a wrong match here
// reads as a huge miss.
const FULL_YEAR = /full[- ]year|fiscal year|for the year|annual|full fiscal|calendar year/i;

/**
 * Pure: pull quarterly revenue and GAAP gross margin guidance from release
 * text. Returns [{ concept, low, high, quote }]; low/high in dollars or as a
 * fraction (0.749 for 74.9%).
 */
function parseGuidance(text) {
  const out = [];
  const near = (i) => text.slice(Math.max(0, i - 160), i);

  const REV = /(?:total\s+)?(?:net\s+)?revenues?\s+(?:is|are|was)?\s*(?:expected|projected|anticipated)\s+to\s+(?:be\s+)?(?:in\s+the\s+range\s+of\s+|between\s+|approximately\s+|about\s+)?\$\s?([\d.,]+)\s*(billion|million)(?:\s*,?\s*plus\s+or\s+minus\s+([\d.]+)\s*%|\s*(?:to|and|-|–)\s*\$\s?([\d.,]+)\s*(billion|million))?/gi;
  for (const m of text.matchAll(REV)) {
    if (FULL_YEAR.test(near(m.index)) || FULL_YEAR.test(text.slice(m.index, m.index + m[0].length + 60))) continue;
    const a = num(m[1]) * SCALE[m[2].toLowerCase()];
    let low = a, high = a;
    if (m[3]) { low = a * (1 - num(m[3]) / 100); high = a * (1 + num(m[3]) / 100); }
    else if (m[4]) { high = num(m[4]) * SCALE[(m[5] || m[2]).toLowerCase()]; }
    else { low = a * 0.99; high = a * 1.01; } // "approximately $X": ±1% so a point guide can be met
    out.push({ concept: 'revenue', low, high, quote: m[0].trim() });
    break; // the first quarterly revenue guide is the headline one
  }

  // "GAAP and non-GAAP gross margins are expected to be 74.9% and 75.0%,
  // respectively, plus or minus 50 basis points" — the GAAP figure comes first.
  const GM = /\bGAAP\s+(?:and\s+non-GAAP\s+)?gross\s+margins?\s+(?:is|are)\s+expected\s+to\s+be\s+(?:approximately\s+|between\s+)?([\d.]+)\s*%(?:\s*(?:and|to|-|–)\s*([\d.]+)\s*%)?(\s*,\s*respectively)?(?:\s*,?\s*plus\s+or\s+minus\s+(\d+)\s*basis\s+points)?/gi;
  for (const m of text.matchAll(GM)) {
    if (/non-GAAP\s+gross/i.test(text.slice(m.index - 9, m.index + 4))) continue; // "non-GAAP gross margin" alone
    if (FULL_YEAR.test(near(m.index))) continue;
    const a = num(m[1]) / 100;
    const band = m[4] ? num(m[4]) / 10000 : 0.005;
    // With "respectively" the second figure is non-GAAP, not the top of a range.
    const top = m[2] && !m[3] ? num(m[2]) / 100 : a;
    out.push({ concept: 'grossMargin', low: a - band, high: top + band, quote: m[0].trim() });
    break;
  }
  return out;
}

/** Pure: where the actual landed against the guided range. */
function settle(g, actual) {
  if (actual == null || !Number.isFinite(actual)) return { ...g, actual: null, outcome: 'unsettled' };
  const outcome = actual > g.high ? 'above' : actual < g.low ? 'below' : 'inside';
  return { ...g, actual, outcome };
}

// The filing for the quarter before this one, of either form: a Q1 10-Q's
// previous quarter is the 10-K.
const priorQuarterFiling = (recent, filing) => earlierFiling(recent, filing, { forms: ['10-Q', '10-K'], minDays: 60, maxDays: 120 });

/**
 * Fetch half: last quarter's release and the guidance it gave. Runs in the
 * pipeline's parallel fetch, before the desk has this quarter's actuals.
 * @param cik    zero-padded CIK
 * @param recent submissions payload's filings.recent
 * @param filing { date } from findFiling()
 * Null when last quarter's release could not be found.
 */
export async function getPriorGuidance(cik, recent, filing) {
  const prior = priorQuarterFiling(recent, filing);
  if (!prior) return null;
  const rel = await getEarningsRelease(cik, recent, prior.filed);
  if (!rel) return null;
  return { release: { date: rel.date, source: rel.source }, guides: parseGuidance(`${rel.head} ${rel.outlook}`) };
}

/**
 * Settle half, pure: `latest` is desk.latest — three-month figures for this
 * quarter. `lines` may be empty: the company gave no numeric quarterly guide.
 */
export function settleGuidance(prior, latest) {
  if (!prior) return null;
  const lines = prior.guides
    .map((g) => settle(g, latest?.[g.concept]))
    // A guide 2x off the actual is not this quarter's guide (a full-year
    // figure that slipped past the wording check). Drop it rather than call
    // it a miss.
    .filter((g) => g.concept !== 'revenue' || g.actual == null || (g.actual / g.high < 2 && g.low / g.actual < 2));
  return { release: prior.release, lines };
}

const guideLabel = (g) => `${guideValue(g.concept, g.low)}–${guideValue(g.concept, g.high)}`;
const actualLabel = (g) => (g.actual == null ? '—' : guideValue(g.concept, g.actual));

export function saidContext(s) {
  if (!s?.lines?.length) return null;
  return `Last quarter's guidance (earnings release filed ${s.release.date}) against this quarter's three-month actuals: ${s.lines.map((g) => `${g.concept === 'revenue' ? 'revenue' : 'GAAP gross margin'} guided ${guideLabel(g)}, actual ${actualLabel(g)} — ${g.outcome} the range`).join('; ')}.`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  const nv = 'Outlook NVIDIA’s outlook for the second quarter of fiscal 2027 is as follows: • Revenue is expected to be $91.0 billion, plus or minus 2%. • GAAP and non-GAAP gross margins are expected to be 74.9% and 75.0%, respectively, plus or minus 50 basis points. For the full year fiscal 2027, revenue is expected to be $400 billion.';
  const g = parseGuidance(nv);
  ok(g.length === 2, `expected 2 lines, got ${JSON.stringify(g)}`);
  ok(Math.abs(g[0].low - 89.18e9) < 1e6 && Math.abs(g[0].high - 92.82e9) < 1e6, `revenue band ${g[0].low} ${g[0].high}`);
  ok(Math.abs(g[1].low - 0.744) < 1e-9 && Math.abs(g[1].high - 0.754) < 1e-9, `GM band ${g[1].low} ${g[1].high}`);

  const range = parseGuidance('We expect fourth quarter revenue to be in the range of $1.20 billion to $1.25 billion. Revenue is expected to be between $4.8 billion and $5.0 billion for the full year.');
  ok(range.length === 0, 'unanchored "we expect … revenue" is out of scope; full-year range must be skipped');
  const r2 = parseGuidance('Revenue is expected to be in the range of $1.20 billion to $1.25 billion.');
  ok(r2[0].low === 1.2e9 && r2[0].high === 1.25e9, `range ${JSON.stringify(r2)}`);
  ok(parseGuidance('For fiscal year 2027, revenue is expected to be approximately $400 billion.').length === 0, 'full year leaked');

  ok(settle({ low: 1, high: 2 }, 2.5).outcome === 'above', 'above');
  ok(settle({ low: 1, high: 2 }, 1.5).outcome === 'inside', 'inside');
  ok(settle({ low: 1, high: 2 }, null).outcome === 'unsettled', 'unsettled');

  // live: NVDA's May release guided the July quarter
  const s = settleGuidance(await getPriorGuidance('0001045810', await submissions('0001045810'), { date: '2026-07-26' }), { revenue: 93e9, grossMargin: 0.75 });
  ok(settleGuidance({ release: {}, guides: [{ concept: 'revenue', low: 400e9, high: 410e9 }] }, { revenue: 93e9 }).lines.length === 0, 'a full-year guide that slipped through must be dropped');
  ok(s?.release?.date === '2026-05-20', `NVDA prior release ${JSON.stringify(s?.release)}`);
  ok(s.lines.some((l) => l.concept === 'revenue' && l.low > 80e9), `NVDA revenue guide missing: ${JSON.stringify(s.lines)}`);
  console.log(saidContext(s));
  console.log('guidance.js OK');
}

if (process.argv[1]?.endsWith('guidance.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
