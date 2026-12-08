// What changed in the filing's own words since the last one.
//
// Compares this filing's Risk Factors and MD&A with the previous filing of the
// same form, sentence by sentence, and returns the passages that are new and the
// ones that were dropped. Numbers and dates are masked before comparing, so
// "revenue rose 12%" → "rose 15%" is the same sentence; only language counts.
//
// Basis: Cohen, Malloy & Nguyen, "Lazy Prices" (Journal of Finance, 2020) —
// companies whose filing text changes a lot tend to underperform afterwards,
// and the market is slow to notice. Free from EDGAR, and every line it shows
// is quoted from the filing, never paraphrased.
import { secText, archiveUrl, stripHtml, earlierFiling, submissions } from './edgar.js';

// Each section runs from its heading to the next Item heading. The table of
// contents matches the same heading, but its slice ends at the very next entry,
// so the longest slice is the real section. Cross-references ("see Part I,
// Item 2. Management's…") are not headings and must not end a section early.
const NOT_XREF = String.raw`(?<!(?:part\s+i{1,2},?|see|in|under|our)\s)`;
const SECTIONS = {
  risks: { label: 'Risk factors', start: /item\s*1a\s*[.:—–-]?\s*risk\s+factors/gi, stop: new RegExp(`${NOT_XREF}item\\s*(1b|1c|2|3|4|5|6)\\s*[.:—–-]`, 'i') },
  mdna: { label: 'MD&A', start: /item\s*[27]\s*[.:—–-]?\s*management['’]?s\s+discussion/gi, stop: new RegExp(`${NOT_XREF}item\\s*(3|4|7a|8)\\s*[.:—–-]`, 'i') },
};

function extractSection(text, { start, stop }) {
  let best = '';
  let seen = 0;
  for (const m of text.matchAll(start)) {
    // Each heading costs a 400k-char stop search; a filing that repeats the
    // heading thousands of times would multiply that. Real filings have a few.
    if (++seen > 50) break;
    const from = m.index + m[0].length;
    const rest = text.slice(from, from + 400_000);
    const end = rest.search(stop);
    const slice = end >= 0 ? rest.slice(0, end) : rest;
    if (slice.length > best.length) best = slice;
  }
  return best;
}

// Page footers ("Apple Inc. | Q2 2026 Form 10-Q | 23") land mid-sentence in
// the stripped text and make an unchanged sentence look new.
const FOOTER = /[A-Z][\w.,&' ]{1,40}\|\s*[^|]{0,30}Form\s+10-[QK]\s*\|\s*\d{1,3}/g;

// Sentences long enough to say something and not mostly table digits.
export function sentences(text) {
  return text
    .replace(FOOTER, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z“"(])/)
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/).length >= 8)
    .filter((s) => (s.match(/\d/g) || []).length / s.length < 0.15)
    .filter((s) => (s.match(/\$/g) || []).length <= 3) // table rows, not prose
    // "X increased $Y, or Z%, compared to…" is rewritten every quarter by
    // construction; the numbers are in the financials table already.
    .filter((s) => !/\b(increased|decreased|changed|grew|declined)\b[\s\S]{0,160}?\b(compared (to|with)|versus|from the prior)/i.test(s));
}

// Period words are masked with the numbers: a Q2 filing adds "six months
// ended" sentences that are the Q1 filing's "three months ended" ones, not news.
const MONTHS = /\b(january|february|march|april|may|june|july|august|september|october|november|december|first|second|third|fourth|q[1-4]|three|six|nine|twelve|half)\b/g;
export const normalize = (s) => s.toLowerCase()
  .replace(/[\d.,$%]+/g, '#')
  .replace(MONTHS, '@')
  .replace(/[^a-z#@ ]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const words = (n) => new Set(n.split(' ').filter((w) => w.length > 2));
function jaccard(a, b) {
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter || 1);
}

// Sentences in `cur` with no close match in `prev`. Exact (normalised) matches
// are dropped first, so the fuzzy pass only sees the small remainder.
export function unmatched(cur, prev, threshold = 0.5) {
  const prevNorm = prev.map(normalize);
  const exact = new Set(prevNorm);
  const prevSets = prevNorm.map(words);
  return cur.filter((s) => {
    const n = normalize(s);
    if (exact.has(n)) return false;
    const w = words(n);
    return !prevSets.some((p) => jaccard(w, p) >= threshold);
  });
}

// Consecutive changed sentences read as one passage, not a list of fragments.
export function passages(changed, all, section, cap) {
  const idx = new Map(all.map((s, i) => [s, i]));
  const runs = [];
  for (const s of changed) {
    const i = idx.get(s);
    const last = runs.at(-1);
    if (last && i === last.end + 1) { last.text.push(s); last.end = i; }
    else runs.push({ text: [s], end: i });
  }
  return runs
    .map((r) => ({ section, text: r.text.join(' ') }))
    .sort((a, b) => b.text.length - a.text.length)
    .slice(0, cap)
    .map((p) => ({ ...p, text: p.text.length > 700 ? `${p.text.slice(0, 700).replace(/\s+\S*$/, '')} …` : p.text }));
}

// The previous filing of the same form: last quarter's 10-Q, or last year's
// 10-K. A 10-Q compared with a 10-K differs by construction, not by news.
const previousFiling = (recent, filing) => earlierFiling(recent, filing, { forms: [filing.form], minDays: 45, maxDays: 400 });

async function filingText(cik, f) {
  const html = await secText(archiveUrl(cik, f.accNum, f.doc), { ms: 12_000, accept: 'text/html' });
  return html ? stripHtml(html) : null;
}

/** Pure: diff two filings' text. Exported for the self-check. */
function diffTexts(curText, prevText) {
  const out = { sections: [], added: [], removed: [] };
  for (const [key, def] of Object.entries(SECTIONS)) {
    const cur = sentences(extractSection(curText, def));
    const prev = sentences(extractSection(prevText, def));
    // Under 20 sentences is a pointer ("no material changes, see our 10-K"),
    // not a section — diffing a pointer against a full section is all noise.
    if (cur.length < 20 || prev.length < 20) continue;
    const added = unmatched(cur, prev);
    const removed = unmatched(prev, cur);
    out.sections.push({
      key, label: def.label,
      sentences: cur.length,
      addedShare: Math.round((added.length / cur.length) * 100),
      removedShare: Math.round((removed.length / prev.length) * 100),
    });
    out.added.push(...passages(added, cur, def.label, 4));
    out.removed.push(...passages(removed, prev, def.label, 3));
  }
  return out.sections.length ? out : null;
}

/**
 * @param cik    zero-padded CIK
 * @param recent submissions payload's filings.recent
 * @param filing { accNum, date, form, doc } from findFiling()
 * Null when there is no comparable earlier filing or neither section parses.
 */
export async function getFilingDiff(cik, recent, filing) {
  const prev = previousFiling(recent, filing);
  if (!prev) return null;
  const [curText, prevText] = await Promise.all([filingText(cik, filing), filingText(cik, prev)]);
  if (!curText || !prevText) return null;
  const diff = diffTexts(curText, prevText);
  if (!diff) return null;
  return { ...diff, against: { form: prev.form, period: prev.date, filed: prev.filed } };
}

/** One line per section plus the largest additions, for the model's context. */
export function diffContext(diff) {
  if (!diff) return null;
  const shares = diff.sections.map((s) => `${s.label}: ${s.addedShare}% of sentences new, ${s.removedShare}% of the prior filing's sentences dropped`).join('; ');
  const top = diff.added.slice(0, 3).map((p) => `[${p.section}, new] "${p.text.slice(0, 300)}"`).join('\n');
  return `Language changed since the ${diff.against.form} for the period ended ${diff.against.period} (sentence-level comparison, numbers masked): ${shares}.${top ? `\nLargest new passages:\n${top}` : ''}`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  // pure: masked numbers match, new language does not
  const a = ['Revenue increased 12% compared to the first quarter of fiscal 2026 due to data center demand.', 'We face competition from many companies in every market we serve today.'];
  const b = ['Revenue increased 15% compared to the second quarter of fiscal 2026 due to data center demand.', 'New export controls may restrict our ability to sell products to customers in China.'];
  const added = unmatched(b, a);
  ok(added.length === 1 && /export controls/.test(added[0]), `unmatched wrong: ${JSON.stringify(added)}`);

  // live: NVDA's 10-Q for July 2026 against April 2026
  const r = await submissions('0001045810');
  const i = r.reportDate.findIndex((d, k) => d === '2026-07-26' && r.form[k] === '10-Q');
  ok(i >= 0, 'NVDA July 2026 10-Q not found');
  const filing = { accNum: r.accessionNumber[i], date: r.reportDate[i], form: '10-Q', doc: r.primaryDocument[i] };
  const t0 = Date.now();
  const d = await getFilingDiff('0001045810', r, filing);
  ok(d, 'NVDA diff null');
  ok(d.against.period === '2026-04-26', `compared against ${d.against.period}`);
  ok(d.sections.every((s) => s.addedShare >= 0 && s.addedShare <= 100), 'share out of range');
  ok(d.sections.some((s) => s.addedShare < 60), 'every section >60% new — matching is broken');
  console.log(JSON.stringify(d.sections), `${Date.now() - t0}ms`);
  console.log(d.added.slice(0, 2).map((p) => `+ [${p.section}] ${p.text.slice(0, 200)}`).join('\n'));
  console.log(d.removed.slice(0, 2).map((p) => `- [${p.section}] ${p.text.slice(0, 200)}`).join('\n'));
  console.log('filingdiff.js OK');
}

if (process.argv[1]?.endsWith('filingdiff.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
