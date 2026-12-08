// Two documents the filer already published that the pipeline was ignoring.
//
// The brief kept inventing segment tables and guidance because it was never
// given either one — not because the model is careless. Both are free, both
// live inside the filing we already located, and both are the difference
// between "Not disclosed" and a real number.
//
//   1. SEGMENTS — every XBRL filing ships pre-rendered "R-files" (the tables
//      the SEC viewer draws). One of them is the segment note, with real
//      segment names, real revenue and real operating income, in columns
//      labelled by period. FilingSummary.xml is the index of them.
//
//   2. GUIDANCE — a 10-Q almost never contains guidance. The earnings press
//      release does, and it is filed as EX-99.1 on the 8-K carrying Item 2.02
//      within a few weeks of the 10-Q. That exhibit is where "management
//      expects full-year revenue of $X" actually lives.
//
// Both degrade to null. A brief without them is thinner; a brief with invented
// versions of them is wrong, which is worse.
import { secJson, secText, archiveUrl, stripHtml, submissions } from './edgar.js';
import { DAY } from './quarters.js';

// ─── 1. Segments ──────────────────────────────────────────────────────────────

// The segment note, not its neighbours. "Goodwill by Business Segment" and
// "Loans - By Portfolio Segment" both match a naive /segment/ and neither
// carries segment revenue, so the exclusions matter as much as the match.
const SEGMENT_WANT = /(segment|disaggregat).*(detail|information)|(detail|information).*(segment|disaggregat)|revenue by (segment|business)/i;
// `unearned` earns its place: Microsoft's note list carries "Unearned Revenue by
// Segment (Detail)" ahead of the real segment P&L, it matches every naive
// segment pattern, and it holds deferred-revenue balances rather than segment
// revenue — picking it hands the model a table that looks right and is not.
const SEGMENT_SKIP = /goodwill|loan|narrative|unallocated|intangible|policies|tables\)|impair|geographic area|reconcil.*tax|deferred|unearned|contract balance|asset|liabilit/i;

// The segment P&L first, then any "(Details)" table, then the bare note — which
// is usually one text block with the numbers locked inside prose.
const segmentRank = (name) =>
  /operating income|financial information|segment (revenue|profit|result)|revenue.*operating/i.test(name) ? 0
    : /\(detail/i.test(name) ? 1 : 2;

function pickSegmentReports(filingSummaryXml) {
  const reports = [...filingSummaryXml.matchAll(/<Report[^>]*>([\s\S]*?)<\/Report>/g)].map((m) => ({
    name: stripHtml((m[1].match(/<ShortName>([\s\S]*?)<\/ShortName>/) || [])[1] || ''),
    file: ((m[1].match(/<HtmlFileName>([\s\S]*?)<\/HtmlFileName>/) || [])[1] || '').trim(),
  })).filter((r) => r.file);

  return reports
    .filter((r) => SEGMENT_WANT.test(r.name) && !SEGMENT_SKIP.test(r.name))
    .sort((a, b) => segmentRank(a.name) - segmentRank(b.name));
}

// R-files append the XBRL element definitions under each table — FASB citation
// URLs, namespace prefixes, data types. It is boilerplate about the *tags*, not
// the company, and on a thin note it is most of the file: Seaboard's
// "Segment Information (Details)" is one real fact ("Number of reportable
// segments | 6") wrapped in ~15 rows of it.
const BOILERPLATE = /^(—\s*X\s*—|[-+]\s*(Definition|References|Details)\b|Namespace Prefix:|Data Type:|Balance Type:|Period Type:|No definition available)/i;

function parseRows(html) {
  const rows = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map((m) => [...m[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => stripHtml(c[1])))
    .filter((cells) => cells.length && cells.some(Boolean));

  // The period row ("Sep. 30, 2025 | Sep. 30, 2024 | …") has no label cell — the
  // title above it spans that column — so treating its first cell as a label
  // shifts every heading one column left of the figures it describes. A
  // synthetic label puts the columns back over their own numbers.
  const isPeriodRow = (cells) => cells.filter(Boolean).length > 1
    && cells.filter(Boolean).every((c) => /^[A-Z][a-z]{2}\.?\s+\d{1,2},\s*\d{4}|^\d+\s+Months\s+Ended|^\[\d+\]$/i.test(c));

  const lines = [];
  for (const cells of rows) {
    const [label, ...rest] = isPeriodRow(cells) ? ['(period)', ...cells] : cells;
    // ⚠️ Empty cells are KEPT. They are the column positions — dropping them
    // slid JPMorgan's year-ago figure two columns left, so "Noninterest revenue
    // $22,461 | $19,249" read as this quarter against LAST quarter when the
    // second figure is the year-ago quarter. Compacting a cross-tab silently
    // relabels every number in it.
    while (rest.length && !rest[rest.length - 1]) rest.pop();
    if (/\[(line items|abstract|member|domain|axis)\]/i.test(label)) continue;
    if (BOILERPLATE.test(label)) continue;
    if (!rest.length && !label) continue;
    // A row of zeros carries no figure. Coca-Cola's note pads every segment
    // with them, and they used up the row cap before North America was reached.
    if (rest.length && rest.every((c) => !c || /^[(\[]?[0$—–-]*[)\]]?$/.test(c.replace(/[\s,]/g, '')))) continue;
    lines.push(rest.length ? `${label} | ${rest.join(' | ')}` : `— ${label} —`);
    // ponytail: JPM's note is 266 raw rows (130 once zero rows go); 160 holds every
    // segment P&L seen so far (Coca-Cola: 121). Raise it if a note is cut.
    if (lines.length >= 160) break;
  }
  return lines;
}

// A segment table earns its place by carrying figures. Seaboard's best-named
// candidate holds a single integer — the number of reportable segments — and
// picking it told the model "here is the segment note" while handing it nothing,
// which is worse than admitting there isn't one.
const numericRows = (lines) => lines.filter((l) => /\|/.test(l) && /\d{2,}/.test(l)).length;

/**
 * Real segment figures, as text, straight out of the filer's own segment note.
 *
 * Deliberately NOT parsed into `{ name, value, change }`. The R-file layout is
 * a dimensional cross-tab — a bare row of numbers under a segment-name header,
 * with the period columns declared two rows up — and every filer arranges it
 * differently (Intel splits Products/Foundry, JPM runs three segments across
 * ten columns). Structuring it would be a parser per filer. Trimming it to the
 * rows that carry numbers keeps every real figure, keeps the column headings
 * that say WHICH PERIOD each column is, and hands the reading to the thing that
 * is good at reading tables. The model may not invent; it may read.
 */
export async function getSegmentTable(cik, accNum) {
  const summary = await secText(archiveUrl(cik, accNum, 'FilingSummary.xml'), { ms: 16_000 });
  if (!summary) return null;

  // Try the best-named candidate, then fall back — the name only predicts which
  // table it is, not whether that table holds numbers.
  let best = null;
  for (const report of pickSegmentReports(summary).slice(0, 3)) {
    const html = await secText(archiveUrl(cik, accNum, report.file), { ms: 16_000 });
    if (!html) continue;
    const lines = parseRows(html);
    const score = numericRows(lines);
    if (!best || score > best.score) best = { title: report.name, source: report.file, lines, score };
    if (score >= 5) break;
  }
  return best && best.score >= 3 ? { title: best.title, source: best.source, lines: best.lines } : null;
}

// ─── 2. Guidance (the earnings press release) ─────────────────────────────────

// stripHtml collapses every newline, so a bare "Outlook" heading has no line
// start to anchor on — NVIDIA's "Outlook NVIDIA's outlook for the second
// quarter … is as follows" never matched, and the first hit was the safe-harbor
// paragraph ("business outlook … forward-looking statements"). Every NVDA brief
// was sent the legal boilerplate in place of the guidance.
const GUIDANCE_ANCHOR = /\boutlook\b(?=[^.]{0,120}(is as follows|for the (first|second|third|fourth) quarter|for (fiscal|the full year)))|business outlook|guidance|full[- ]year (outlook|guidance|expect)|fiscal (year )?20\d\d (outlook|guidance)|(is|are) expected to be|we (now )?expect|the company expects|continues? to expect|reaffirm/gi;
const SAFE_HARBOR = /forward-looking statements|safe harbor|Securities (Exchange )?Act/i;

// Priority, first hit outside the safe harbor wins: NVIDIA's "Outlook … is as
// follows", then a capitalised OUTLOOK heading (Tesla's section; "we expect"
// earlier in its text is a product date), then any guidance wording. NVIDIA
// also has a capitalised OUTLOOK, on its reconciliation table, so the order
// matters.
const STATED_OUTLOOK = /\boutlook\b(?=[^.]{0,120}(is as follows|for the (first|second|third|fourth) quarter|for (fiscal|the full year)))/gi;
function guidanceAt(text) {
  for (const re of [STATED_OUTLOOK, /\bOUTLOOK\b/g]) {
    for (const m of text.matchAll(re)) {
      if (!SAFE_HARBOR.test(text.slice(Math.max(0, m.index - 200), m.index + 400))) return m.index;
    }
  }
  for (const m of text.matchAll(GUIDANCE_ANCHOR)) {
    if (!SAFE_HARBOR.test(text.slice(Math.max(0, m.index - 200), m.index + 400))) return m.index;
  }
  return -1;
}

/**
 * The Item 2.02 earnings release attached to the quarter, as text.
 *
 * Returns the top of the release (headline figures and the management quote,
 * which is what the brief's "management signals" should rest on) plus the
 * outlook passage if there is one. Capped, because a full release can run
 * 100KB and the model does not need the reconciliation tables — those numbers
 * are already coming from XBRL.
 */
// `filingDate` is the date the 10-Q/10-K was FILED, not the period end. Tesla
// files two Item 2.02 8-Ks a quarter — deliveries two days after quarter end,
// earnings three weeks later — and measured from the period end the deliveries
// report won every time.
export async function getEarningsRelease(cik, recent, filingDate) {
  if (!recent?.form) return null;
  const filedAt = new Date(filingDate).getTime();

  let best = null;
  for (let i = 0; i < recent.form.length; i++) {
    if (recent.form[i] !== '8-K') continue;
    if (!String(recent.items?.[i] || '').includes('2.02')) continue;
    const gap = Math.round((new Date(recent.filingDate[i]).getTime() - filedAt) / DAY);
    // The release leads the 10-Q by a couple of weeks as often as it trails it,
    // so the window is two-sided; nearest to the filing wins.
    if (gap < -45 || gap > 45) continue;
    if (!best || Math.abs(gap) < Math.abs(best.gap)) {
      best = { gap, acc: recent.accessionNumber[i], date: recent.filingDate[i] };
    }
  }
  if (!best) return null;

  const index = await secJson(archiveUrl(cik, best.acc, 'index.json'), { ms: 16_000 });
  const items = index?.directory?.item || [];

  // ⚠️ Do not match on "ex99". Half the filers don't use it: Intel files
  // `q325earningsrelease.htm`, Coca-Cola `a2025q3earningsreleaseex-9.htm`,
  // Peloton `q1fy2026earningspressrelea.htm`. Matching the exhibit NUMBER found
  // the release on three of six tickers and silently returned null on the rest,
  // which reads exactly like "this company gave no guidance".
  //
  // What holds across all of them: the release is the biggest attached document
  // that isn't the 8-K cover page or viewer scaffolding.
  const candidates = items
    .filter((f) => /\.html?$/i.test(f.name))
    .filter((f) => !/-index|^R\d+\.htm|FilingSummary|^\d{10}-\d\d-\d{6}/i.test(f.name))
    .filter((f) => !/^[a-z]{1,5}-\d{8}\.htm/i.test(f.name)) // the 8-K cover itself, e.g. intc-20251023.htm
    .sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));

  const exhibit = candidates.find((f) => /ex-?99|earnings|press|release/i.test(f.name)) || candidates[0];
  if (!exhibit) return null;

  const text = stripHtml(await secText(archiveUrl(cik, best.acc, exhibit.name), { ms: 18_000 }));
  if (text.length < 400) return null;

  const head = text.slice(0, 3000);
  const at = guidanceAt(text);
  // Only worth appending if the anchor sits past what `head` already carries.
  const outlook = at > 3000 ? text.slice(at, at + 3000) : '';

  return { date: best.date, source: exhibit.name, head, outlook, tables: releaseTables(text) };
}

/**
 * The release's financial tables, as the number-dense stretches of its text.
 * Found in the flat text, not in <table> rows, because releases converted from
 * a slide deck (Tesla's) have no tables at all. These carry what XBRL alone
 * hides: revenue by business line when there is no segment note, and the
 * non-operating lines between operating income and net income — Tesla's Q2
 * 2026 profit was mostly a $1.0B paper gain on its SpaceX stake, visible only
 * in the cash-flow table.
 */
function releaseTables(text, cap = 14_000) {
  const SIZE = 300;
  const runs = [];
  for (let i = 0; i < text.length; i += SIZE) {
    const w = text.slice(i, i + SIZE);
    const tokens = w.split(/\s+/).filter(Boolean);
    const dense = (w.match(/\d/g) || []).length / w.length >= 0.22;
    // Chart axes ("3Q -2 02 3 4Q -2 02 3") are dense too, and mean nothing.
    const axis = tokens.filter((t) => t.length <= 2).length / tokens.length > 0.6;
    if (!dense || axis) continue;
    const last = runs.at(-1);
    if (last && last.end === i) last.end = i + SIZE;
    else runs.push({ start: Math.max(0, i - 120), end: i + SIZE }); // keep the row label cut at the edge
  }
  let out = '';
  for (const r of runs) {
    const piece = text.slice(r.start, r.end).trim();
    if (out.length + piece.length > cap) break;
    out += `${out ? '\n…\n' : ''}${piece}`;
  }
  return out;
}

// ─── self-check ───────────────────────────────────────────────────────────────

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  // Intel Q3 2025 — the ticker whose brief invented a whole segment table
  // because the pipeline handed it nothing.
  const intc = await getSegmentTable('0000050863', '0000050863-25-000179');
  ok(intc, 'INTC: no segment table found');
  const intcText = intc.lines.join('\n');
  ok(/Client Computing/i.test(intcText), 'INTC: real segment name missing');
  ok(/13,653/.test(intcText), 'INTC: quarterly revenue 13,653 missing from the table');
  ok(/3 Months Ended/i.test(intcText), 'INTC: period headings lost — a column with no period is unusable');

  // Microsoft — a clean quarterly-only note, and the Product/Service split the
  // audit called the most informative line in the corpus.
  const msft = await getSegmentTable('0000789019', '0001193125-25-256321');
  ok(msft, 'MSFT: no segment table found');
  ok(/Intelligent Cloud/i.test(msft.lines.join('\n')), 'MSFT: real segment name missing');

  // JPM — the one where firmwide balance-sheet lines got dressed as segments.
  const jpm = await getSegmentTable('0000019617', '0001628280-25-048859');
  ok(jpm, 'JPM: no segment table found');
  ok(!/goodwill/i.test(jpm.title), `JPM: picked the wrong note (${jpm.title})`);

  // Guidance, from the press release rather than from memory.
  const subs = await submissions('0000789019');
  const rel = await getEarningsRelease('0000789019', subs, '2025-09-30');
  ok(rel, 'MSFT: no earnings release found');
  ok(rel.head.length > 1000, 'MSFT: release text suspiciously short');
  ok(/revenue/i.test(rel.head), 'MSFT: release head carries no revenue line');

  // Tesla Q2 2026: a slide-deck release with a letter-spaced OUTLOOK heading,
  // no <table> rows, and a profit made mostly of a SpaceX mark.
  ok(stripHtml('<p>O U T L O O K Volume</p>') === 'OUTLOOK Volume', 'spaced heading not collapsed');
  const tsSubs = await submissions('0001318605');
  const ts = await getEarningsRelease('0001318605', tsSubs, '2026-07-23');
  ok(ts?.date === '2026-07-22', `TSLA: wrong release ${ts?.date}`);
  ok(/^OUTLOOK/.test(ts.outlook) && /Tesla Semi/.test(ts.outlook), `TSLA: outlook is not the OUTLOOK section: ${ts.outlook.slice(0, 80)}`);
  ok(/SpaceX equity investment unrealized gain/.test(ts.tables), 'TSLA: release tables lost the SpaceX gain');
  ok(/Energy generation and storage revenue 2,789/.test(ts.tables), 'TSLA: revenue-by-line table missing');
  const nvSubs = await submissions('0001045810');
  const nv = await getEarningsRelease('0001045810', nvSubs, '2026-08-27');
  ok(/is as follows/.test(nv?.outlook || nv?.head), 'NVDA: outlook passage lost');

  console.log(`filingdocs.js OK — INTC "${intc.title}" ${intc.lines.length} rows; MSFT release ${rel.date} (${rel.outlook ? 'with' : 'no'} outlook passage)`);
}

if (process.argv[1]?.endsWith('filingdocs.js')) demo();
