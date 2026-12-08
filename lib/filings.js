// Everything else the company filed with the SEC around the quarter.
//
// The brief already reads the 10-Q or 10-K, the earnings release (8-K Item
// 2.02), Form 4 insider trades and the rare red-flag 8-K items. That left out
// most of what a company tells the SEC between its quarterly reports, and some
// of it changes the reading of the quarter more than the 10-Q does:
//   - a material agreement, an acquisition or a sale of assets (Items 1.01,
//     1.02, 2.01): Tesla's $20.0B term loan facility (Sep 2026) arrived as one
//   - new debt (2.03), and shares sold or offered (3.02, S-3 shelves, 424B
//     prospectuses): dilution and leverage the 10-Q reports a quarter late
//   - "other events" (8.01), where Intel filed its $14.2B buyout of Apollo's
//     share of its Ireland fab (Apr 2026)
//   - merger and tender-offer documents, late-filing notices, delisting and
//     deregistration, amended reports, activist (13D) and passive (13G) stakes,
//     the proxy statement, SEC staff comment letters
//
// Everything comes from the submissions payload findFiling() already fetched,
// so listing it costs nothing. An 8-K item worth quoting is then read, bounded
// like the other slices, and its first sentence is kept verbatim: measured,
// not generated. The model is given the same quotes as context, so a figure
// it repeats from them passes the verifier as stated in the source.
//
// ⚠️ Beneficial-ownership forms were renamed in December 2024: "SC 13G" is
// now "SCHEDULE 13G" (and 13D likewise). Match both, or every stake disclosed
// since then reads as none.
//
// Red-flag 8-K items (4.01, 4.02, 1.05, 3.01, 1.03, 2.04-2.06, 5.02) stay in
// lib/eightk.js and are not repeated here.

import { secText, archiveUrl, stripHtml, submissions } from './edgar.js';
import { isoDay } from './quarters.js';

// 8-K items this slice reports. `rank` orders which are read first when there
// are more than MAX_READ; `title` finds the item's own heading in the text
// (the bare number also appears in cross-references: "Item 1.01 above").
const ITEMS = {
  '2.01': { tag: 'Deal', rank: 1, group: 'deals', label: 'Completed an acquisition or sale of assets', title: /completion\s+of\s+acquisition/i , full: /^\W{0,3}completion\s+of\s+acquisition\s+or\s+disposition\s+of\s+assets\.?\s*/i },
  '1.01': { tag: 'Deal', rank: 2, group: 'deals', label: 'Entered a material agreement', title: /entry\s+into\s+a\s+material\s+definitive/i , full: /^\W{0,3}entry\s+into\s+a\s+material\s+definitive\s+agreements?\.?\s*/i },
  '2.03': { tag: 'Debt', rank: 3, group: 'debt', label: 'Took on a material debt or obligation', title: /creation\s+of\s+a\s+direct\s+financial/i , full: /^\W{0,3}creation\s+of\s+a\s+direct\s+financial\s+obligation(\s+or\s+an\s+obligation\s+under\s+an\s+off-?\s*balance\s+sheet\s+arrangement(\s+of\s+a\s+registrant)?)?\.?\s*/i },
  '3.02': { tag: 'Shares', rank: 4, group: 'equity', label: 'Sold shares without registering them', title: /unregistered\s+sales?\s+of\s+equity/i , full: /^\W{0,3}unregistered\s+sales?\s+of\s+equity\s+securities\.?\s*/i },
  '1.02': { tag: 'Deal', rank: 5, group: 'deals', label: 'Ended a material agreement', title: /termination\s+of\s+a\s+material\s+definitive/i , full: /^\W{0,3}termination\s+of\s+a\s+material\s+definitive\s+agreements?\.?\s*/i },
  '3.03': { tag: 'Shares', rank: 6, group: 'equity', label: 'Changed the rights of its shareholders', title: /material\s+modifications?\s+to\s+rights/i , full: /^\W{0,3}material\s+modifications?\s+to\s+(the\s+)?rights\s+of\s+security\s+holders\.?\s*/i },
  '5.03': { tag: 'Bylaws', rank: 7, group: 'governance', label: 'Amended its charter or bylaws', title: /amendments?\s+to\s+articles\s+of\s+incorporation/i , full: /^\W{0,3}amendments?\s+to\s+articles\s+of\s+incorporation\s+or\s+bylaws(;\s*change\s+in\s+fiscal\s+year)?\.?\s*/i },
  '8.01': { tag: 'Event', rank: 8, group: 'other', label: 'Reported another event', title: /other\s+events/i , full: /^\W{0,3}other\s+events\.?\s*/i },
  '5.07': { tag: 'Vote', rank: 9, group: 'governance', label: 'Reported a shareholder vote', title: null },
};
// Filed alongside almost every 8-K or every quarter; counted, not listed.
const ROUTINE_ITEMS = new Set(['2.02', '7.01', '9.01']);

// Other forms, by family. A bank files hundreds of 424B2 structured-note
// prospectuses a quarter, so a family is one row with a count, never a row
// per filing. `severity`: red, watch, or none.
const FORMS = [
  { re: /^NT 10-[KQ]|^NT 20-F/, tag: 'Late', group: 'late', label: 'Told the SEC a report would be late', severity: 'red' },
  { re: /^25(-NSE)?$/, tag: 'Delist', group: 'late', label: 'Securities removed from an exchange', severity: 'red' },
  { re: /^15-1[25][BG]?$|^15F-1[25][BG]?$/, tag: 'Dereg.', group: 'late', label: 'Filed to stop reporting to the SEC', severity: 'red' },
  { re: /^10-[KQ]\/A$|^20-F\/A$/, tag: 'Amend', group: 'late', label: 'Amended a quarterly or annual report', severity: 'watch' },
  { re: /^SC TO-T|^SC 14D-?9/, tag: 'Tender', group: 'deals', label: 'Tender offer for its shares, or its response to one', severity: 'watch' },
  { re: /^SC TO-I/, tag: 'Buyback', group: 'equity', label: 'Offered to buy back its own shares (issuer tender)', severity: null },
  { re: /^(DEFM14A|PREM14A|DEFM14C|PREM14C)$/, tag: 'Merger', group: 'deals', label: 'Proxy for a shareholder vote on a merger', severity: 'watch' },
  { re: /^[SF]-4(\/A)?$/, tag: 'Merger', group: 'deals', label: 'Registered shares for a merger or exchange offer', severity: 'watch' },
  { re: /^[SF]-3(ASR)?(\/A)?$/, tag: 'Shelf', group: 'equity', label: 'Registered securities it can sell later (a shelf)', severity: null },
  { re: /^424B[1-8]$/, tag: 'Offer', group: 'equity', label: 'Prospectus for an offering of its securities', severity: null },
  { re: /^(SC 13D|SCHEDULE 13D)(\/A)?$/, tag: '13D', group: 'owners', label: 'A holder of over 5% disclosed a stake with intent to influence (13D)', severity: 'watch' },
  { re: /^(SC 13G|SCHEDULE 13G)(\/A)?$/, tag: '13G', group: 'owners', label: 'A passive holder of over 5% disclosed its stake (13G)', severity: null },
  { re: /^144$/, tag: '144', group: 'owners', label: 'An insider gave notice of a planned sale (Form 144)', severity: null },
  { re: /^(DEF 14A|PRE 14A|DEFC14A|PREC14A)$/, tag: 'Proxy', group: 'governance', label: 'Proxy statement for its shareholder meeting', severity: null },
  { re: /^UPLOAD$/, tag: 'SEC', group: 'sec', label: 'Comment letter from SEC staff', severity: 'watch' },
  { re: /^CORRESP$/, tag: 'SEC', group: 'sec', label: 'Reply to SEC staff', severity: null },
];

export const GROUPS = {
  late: 'Late, amended or delisting filings',
  deals: 'Agreements, deals and tender offers',
  debt: 'New debt',
  equity: 'Shares sold, registered or bought back',
  owners: 'Large holders and insiders',
  governance: 'Governance',
  sec: 'Correspondence with SEC staff',
  other: 'Other disclosed events',
};

const MAX_READ = 6;
const QUOTE_MAX = 420;

// ─── reading an 8-K item ─────────────────────────────────────────────────────

const ABBR = /(?:\b(?:Inc|Corp|Co|Ltd|LLC|L\.P|N\.A|S\.A|U\.S|No|Nos|Mr|Ms|Mrs|Dr|St|vs|approx|e\.g|i\.e|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)|\b[A-Z])\.$/;

/** First sentence, or the first two when the first is short. Pure; exported for the self-check. */
export function firstSentences(text, max = QUOTE_MAX) {
  const s = String(text).replace(/\s+/g, ' ').replace(/([“"(])\s+/g, '$1').replace(/\s+([”")])/g, '$1').trim();
  const out = [];
  let from = 0;
  const end = /[.!?][”")]?(?=\s+[A-Z“"(•$]|$)/g;
  for (let m; (m = end.exec(s)); ) {
    const piece = s.slice(from, m.index + m[0].length);
    if (ABBR.test(piece.replace(/[”")]$/, ''))) continue;
    from = m.index + m[0].length;
    // "As previously reported, …" restates the last filing; the news is next.
    if (!out.length && /^As\s+(previously|described|disclosed)\b/i.test(piece.trim()) && from < s.length) continue;
    out.push(piece.trim());
    if (out.join(' ').length >= 120 || out.length === 2) break;
  }
  let q = (out.length ? out.join(' ') : s).trim();
  if (q.length > max) {
    const cut = q.slice(0, max - 1);
    q = `${cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : cut.length).replace(/[\s,;:]+$/, '')}…`;
  }
  return q;
}

/**
 * The text of one item in an 8-K, from its own heading to the next heading or
 * the signature block. Null when the heading is not found or the item only
 * points at another one ("The information set forth in Item 1.01 above is
 * incorporated herein by reference"). Pure; exported for the self-check.
 */
export function itemText(doc, item) {
  const spec = ITEMS[item];
  const num = item.replace('.', '\\.');
  const head = new RegExp(`Item\\s*${num}\\s*[.:\\-–—]?\\s*`, 'gi');
  let start = -1;
  for (let m; (m = head.exec(doc)); ) {
    // The title must come straight after the number: "Item 8.01 are furnished
    // … Item 8.01. Other Events" has the title nearby but not here.
    const after = doc.slice(m.index + m[0].length, m.index + m[0].length + 120);
    if (!spec?.title || new RegExp(`^\\W{0,3}${spec.title.source}`, 'i').test(after)) { start = m.index + m[0].length; break; }
  }
  if (start < 0) return null;
  // Skip the item's own title. SEC fixes each title's wording, so the full
  // title is matched and dropped, with or without a full stop after it.
  const full = spec?.full ? spec.full.exec(doc.slice(start, start + 260)) : null;
  const titleEnd = full && full.index < 4 ? full.index + full[0].length : 0;
  let body = doc.slice(start + titleEnd);
  const stop = body.search(/\bItem\s*\d\.\d\d\s*[.:\-–—]?\s*[A-Z][a-z]|\bSIGNATURES?\b/);
  if (stop > 0) body = body.slice(0, stop);
  // A filer's own sub-heading with no full stop ("Termination of Revolving
  // Credit Facility As previously reported, …") is not part of the sentence.
  body = body.trim().replace(/^(?:(?:[A-Z][\w’'&-]*|of|and|the|to|for|in|on|under|with|a|an)\s+){2,10}?(?=(?:On|As|In|Effective|Pursuant|Following|During|Upon|At|Under|Prior|Subject)\s)/, '');
  if (body.length < 40) return null;
  // "[^.]" alone stops at the dot in "Item 1.01"; a dot before a digit is allowed.
  if (/^(The\s+)?information\s+(set\s+forth|contained|included|provided)(?:[^.]|\.(?=\d)){0,160}incorporated\s+(herein\s+)?by\s+reference/i.test(body)) return null;
  return body;
}

// ─── the slice ───────────────────────────────────────────────────────────────

/**
 * @param cik       zero-padded CIK
 * @param recent    submissions payload's filings.recent
 * @param periodEnd 'YYYY-MM-DD' end of the reported quarter
 * @param skip      accession numbers already used elsewhere (the 10-Q itself)
 * Returns { window, events, families, routine, unread }, or null on bad input.
 *   events:   one per 8-K that carries a reported item, newest first
 *   families: one per other form family, with a count and the latest filing
 */
export async function getFilings(cik, recent, periodEnd, { skip = [] } = {}) {
  const end = new Date(periodEnd);
  if (isNaN(end) || !recent?.form) return null;
  const start = new Date(end); start.setDate(start.getDate() - 92);
  // Same tail as the red-flag and insider slices: what was filed in the weeks
  // after quarter end lands before the reader opens this brief.
  const cutoff = new Date(end); cutoff.setDate(cutoff.getDate() + 45);
  const skipped = new Set(skip);

  const events = [];
  const fam = new Map();
  let routine = 0;
  for (let i = 0; i < recent.form.length; i++) {
    const filed = new Date(recent.filingDate[i]);
    if (filed < start || filed > cutoff) continue;
    const acc = recent.accessionNumber[i];
    if (skipped.has(acc)) continue;
    const form = String(recent.form[i]);
    const url = archiveUrl(cik, acc, recent.primaryDocument[i]);
    const date = recent.filingDate[i];

    if (/^8-K/.test(form)) {
      const items = String(recent.items[i] || '').split(',').map((s) => s.trim()).filter(Boolean);
      const ours = items.filter((it) => ITEMS[it]).sort((a, b) => ITEMS[a].rank - ITEMS[b].rank);
      if (ours.length) events.push({ date, form, url, items: ours, labels: ours.map((it) => ITEMS[it].label), group: ITEMS[ours[0]].group, tag: ITEMS[ours[0]].tag, quotes: [] });
      else if (items.length && items.every((it) => ROUTINE_ITEMS.has(it))) routine++;
      continue;
    }
    const spec = FORMS.find((f) => f.re.test(form));
    if (!spec) continue;
    const row = fam.get(spec.label) || { ...spec, re: undefined, forms: new Set(), count: 0, latest: null };
    row.forms.add(form);
    row.count++;
    if (!row.latest || date > row.latest.date) row.latest = { date, url, form };
    fam.set(spec.label, row);
  }

  // Read the most telling 8-Ks; the rest are listed by item without a quote.
  const order = [...events].sort((a, b) => ITEMS[a.items[0]].rank - ITEMS[b.items[0]].rank || b.date.localeCompare(a.date));
  const toRead = order.filter((e) => e.items.some((it) => ITEMS[it].title)).slice(0, MAX_READ);
  await Promise.all(toRead.map(async (e) => {
    const html = await secText(e.url, { ms: 7000 });
    if (!html) return;
    const doc = stripHtml(html);
    for (const it of e.items) {
      if (!ITEMS[it].title || e.quotes.length >= 2) continue;
      const body = itemText(doc, it);
      if (body) e.quotes.push({ item: it, text: firstSentences(body) });
    }
    e.read = true;
  }));

  events.sort((a, b) => b.date.localeCompare(a.date));
  const families = [...fam.values()]
    .map(({ forms, ...r }) => ({ ...r, forms: [...forms].sort() }))
    .sort((a, b) => (a.severity === 'red' ? 0 : a.severity === 'watch' ? 1 : 2) - (b.severity === 'red' ? 0 : b.severity === 'watch' ? 1 : 2) || b.latest.date.localeCompare(a.latest.date));

  return {
    window: `${isoDay(start)} – ${isoDay(cutoff)}`,
    events,
    families,
    routine, // 8-Ks carrying only an earnings release, a Reg FD furnishing or exhibits
    unread: events.filter((e) => !e.read && e.items.some((it) => ITEMS[it].title)).length,
  };
}

/** The same facts as one context block for the prompt. */
export function filingsContext(f) {
  if (!f || (!f.events.length && !f.families.length)) return null;
  const lines = [];
  for (const e of f.events.slice(0, 10)) {
    const q = e.quotes.map((x) => `Item ${x.item}: "${x.text}"`).join(' ');
    lines.push(`- ${e.date} 8-K Items ${e.items.join(', ')} (${e.labels.join('; ').toLowerCase()})${q ? `. ${q}` : ''}`);
  }
  for (const r of f.families) {
    lines.push(`- ${r.label}: ${r.count} filing${r.count > 1 ? 's' : ''} (${r.forms.join(', ')}), latest ${r.latest.date}`);
  }
  return `Other SEC filings ${f.window}, besides the 10-Q/10-K, the earnings release and the red-flag items (from EDGAR; quoted text is the filer's own):\n${lines.join('\n')}`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  // pure
  ok(firstSentences('On April 8, 2026, Intel Corporation (“Intel”) repurchased the stake. The price was $14.2 billion.') === 'On April 8, 2026, Intel Corporation (“Intel”) repurchased the stake. The price was $14.2 billion.', 'two short sentences kept');
  ok(firstSentences('Rivian Automotive, Inc. (the “Company”) announced the funding of the committed $1.0 billion loan from the U.S. Department of Energy. Other text follows here at length to be dropped.').startsWith('Rivian Automotive, Inc. (the “Company”) announced the funding of the committed $1.0 billion loan from the U.S. Department of Energy.'), 'Inc. and U.S. are not sentence ends');
  { const cut = firstSentences('word '.repeat(200)); ok(cut.length <= QUOTE_MAX && cut.endsWith('…'), 'long text is cut at a word, with an ellipsis'); }
  const doc = 'Item 1.01 Entry Into a Material Definitive Agreement. On September 29, 2026, Tesla, Inc. (“ Tesla ”) entered into a $20.0 billion term loan facility. Item 2.03 Creation of a Direct Financial Obligation. The information set forth in Item 1.01 above is incorporated herein by reference. Item 9.01 Financial Statements and Exhibits. SIGNATURES';
  ok(itemText(doc, '1.01')?.startsWith('On September 29, 2026, Tesla'), 'item 1.01 body found');
  ok(itemText(doc, '2.03') === null, 'incorporation by reference is not a quote');
  ok(itemText('Copies are furnished as described under Item 8.01 are furnished as Exhibits. Item 8.01. Other Events. On August 10, 2026, Intel entered into an underwriting agreement with banks. Item 9.01', '8.01')?.startsWith('On August 10, 2026, Intel'), 'a cross-reference is not the heading');
  const fake = { form: ['8-K', '8-K', 'SCHEDULE 13G', 'SC 13D/A', '424B5', '424B5', '4', '10-Q'], filingDate: ['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06', '2026-05-07', '2026-05-08'], accessionNumber: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'], primaryDocument: ['d', 'd', 'd', 'd', 'd', 'd', 'd', 'd'], items: ['2.02,9.01', '5.07', '', '', '', '', '', ''] };
  const f = await getFilings('0000000001', fake, '2026-06-30');
  ok(f.routine === 1 && f.events.length === 1 && f.events[0].items[0] === '5.07', 'earnings-only 8-K is routine, a vote is listed');
  ok(f.families.find((r) => r.group === 'owners' && r.severity === 'watch')?.count === 1, 'a 13D/A under the old name counts as 13D');
  ok(f.families.find((r) => /13G/.test(r.label))?.count === 1, 'SCHEDULE 13G (the 2024 name) counts');
  ok(f.families.find((r) => /Prospectus/.test(r.label))?.count === 2, '424B5s collapse into one row');
  ok(await getFilings('1', { form: [] }, 'nope') === null, 'bad date is null');

  // live
  for (const [name, cik, end] of [['TSLA', '0001318605', '2026-09-30'], ['INTC', '0000050863', '2026-06-27'], ['RIVN', '0001874178', '2026-09-30']]) {
    const k = await getFilings(cik, await submissions(cik), end);
    ok(k && Array.isArray(k.events) && Array.isArray(k.families), `${name}: no result`);
    ok(k.events.every((e) => e.url.startsWith('https://www.sec.gov/') && e.date && e.labels.length), `${name}: malformed event`);
    console.log(name, k.window, `routine ${k.routine}, unread ${k.unread}`);
    for (const e of k.events) console.log(`  ${e.date} 8-K ${e.items.join(',')} ${e.quotes.map((q) => `| ${q.item}: ${q.text.slice(0, 150)}`).join(' ')}`);
    for (const r of k.families) console.log(`  ${r.latest.date} ${r.forms.join('/')} ×${r.count} ${r.severity || ''} ${r.label}`);
  }
  console.log('filings.js OK');
}

if (process.argv[1]?.endsWith('filings.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
