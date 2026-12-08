// The S-1 reader: an IPO filing read between the lines, with no model in it.
//
// A prospectus prints numbers that are true and misleading at once. A
// convertible note the company owes $6B on can sit on the balance sheet at
// $130B, because GAAP marks it to what the shares it converts into are worth,
// and the same mark runs through the income statement as a "loss" nobody paid.
// The filing says so itself — in a footnote, a capitalization table and a
// contractual-obligations table a headline never reaches.
//
// So this does not interpret. It finds the filer's own tables and sentences
// and lines them up:
//   bridge       operating result → each line below it → net result, as printed
//   capital      the capitalization table: actual, pro forma, as adjusted
//   obligations  payments due by year, from the contractual-obligations table
//   decoder      verbatim sentences on principal, conversion, lock-ups, control
//   redline      what moved between this amendment and the filing before it
//
// ⚠️ S-1 financials are NOT in the XBRL API. `companyfacts` only carries
// periodic reports; Anthropic's holds five filing-fee tags and nothing else.
// Everything here is read out of the prospectus HTML, which is why each table
// keeps its own column labels and units instead of being mapped onto concepts.
//
// ⚠️ A blank is a fact. Before the price range is set the pro forma columns
// are printed empty ("$      "). They come back as null and the page says the
// company has not filled them in yet. Never estimate one.
import { createHash } from 'node:crypto';
import { stripHtml } from './edgar.js';
import { sentences as proseSentences, unmatched, normalize, passages } from './filingdiff.js';
import { prettyCompanyName } from './companyName.js';

const UA = { 'User-Agent': 'Underline/1.0 you@example.com', 'Accept-Encoding': 'gzip' };

// Bump when the shape of a reading changes; it is part of the cache key.
//   v2 — 2026-11-10: `offer` (proposed ticker, price range, implied value).
//   v3 — 2026-11-12: `bridge.fy` (the last full year) and `multiples` (P/S, P/E at the range).
export const S1_VERSION = 3;

const REG_FORMS = new Set(['S-1', 'S-1/A', 'F-1', 'F-1/A']);
const pad = (cik) => String(parseInt(cik, 10)).padStart(10, '0');
const archive = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${parseInt(cik, 10)}/${String(acc).replace(/-/g, '')}`;

async function get(url, ms = 12_000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
      if (r.ok) return r;
      if (r.status === 404) return null;
    } catch { /* one retry */ }
  }
  return null;
}

// ─── 1. Which company, which filing ──────────────────────────────────────────

const decode = (s) => s
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&[lr]squo;/g, "'").replace(/&[lr]dquo;/g, '"').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–');

/**
 * EDGAR's company search, restricted to filers with a registration statement.
 * A company that has not listed yet has no ticker, so the name is the only
 * handle a reader has. Returns [{ cik, name }], best match first.
 */
let _listed = null;
let _listedAt = 0;
// Every listed company, for the ones that have already priced: a reader types
// "RDDT" or "Reddit" and EDGAR's name search, restricted to S-1 filers, can
// come back empty for a company whose S-1 is two years old.
async function listed() {
  if (_listed && Date.now() - _listedAt < 6 * 3600_000) return _listed;
  const r = await get('https://www.sec.gov/files/company_tickers.json');
  if (!r) return _listed || [];
  _listed = Object.values(await r.json()).map((v) => ({ cik: pad(v.cik_str), ticker: String(v.ticker).toUpperCase(), name: prettyCompanyName(v.title) }));
  _listedAt = Date.now();
  return _listed;
}

export async function searchFilers(query) {
  const q = String(query || '').trim();
  if (/^\d{1,10}$/.test(q)) return [{ cik: pad(q), name: null }];
  const out = [];
  const seen = new Set();
  const all = await listed();
  const lower = q.toLowerCase();
  const exact = all.find((c) => c.ticker === q.toUpperCase());
  const named = all.filter((c) => c.name?.toLowerCase().startsWith(lower)).slice(0, 6);
  for (const c of [exact, ...named]) {
    if (!c || seen.has(parseInt(c.cik, 10))) continue;
    seen.add(parseInt(c.cik, 10));
    out.push({ cik: c.cik, name: c.name, ticker: c.ticker });
  }
  for (const type of ['S-1', 'F-1']) {
    const r = await get(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&company=${encodeURIComponent(q)}&type=${type}&dateb=&owner=include&count=40&output=atom`);
    if (!r) continue;
    const xml = await r.text();
    // One match: the feed is that company's filings, with a <company-info> head.
    const solo = /<company-info>[\s\S]*?<cik>(\d+)<\/cik>[\s\S]*?<conformed-name>([^<]+)<\/conformed-name>/.exec(xml);
    if (solo) { if (!seen.has(parseInt(solo[1], 10))) { seen.add(parseInt(solo[1], 10)); out.push({ cik: pad(solo[1]), name: prettyCompanyName(decode(solo[2])) }); } continue; }
    // Several: one <entry> per company.
    for (const m of xml.matchAll(/<entry>[\s\S]*?<cik>(\d+)<\/cik>[\s\S]*?<title>([^<]+)<\/title>[\s\S]*?<\/entry>/g)) {
      if (seen.has(parseInt(m[1], 10))) continue;
      seen.add(parseInt(m[1], 10));
      out.push({ cik: pad(m[1]), name: prettyCompanyName(decode(m[2])) });
    }
  }
  return out.slice(0, 12);
}

/** The newest registration statements across the market, newest first. */
export async function latestRegistrations() {
  const out = [];
  const seen = new Set();
  for (const type of ['S-1', 'F-1']) {
    const r = await get(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=${type}&company=&dateb=&owner=include&count=40&output=atom`);
    if (!r) continue;
    const xml = await r.text();
    for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
      const title = /<title>([^<]+)<\/title>/.exec(m[1])?.[1] || '';
      // "S-1/A - Some Company, Inc. (0001234567) (Filer)"
      const t = /^(\S+)\s+-\s+(.+?)\s+\((\d{10})\)/.exec(decode(title));
      if (!t || !REG_FORMS.has(t[1]) || seen.has(t[3])) continue;
      seen.add(t[3]);
      out.push({ cik: t[3], name: prettyCompanyName(t[2]), form: t[1], filed: (/<updated>(\d{4}-\d{2}-\d{2})/.exec(m[1]) || [])[1] || null });
    }
  }
  return out.sort((a, b) => String(b.filed).localeCompare(String(a.filed))).slice(0, 30);
}

/**
 * The registration a company is on: its newest S-1/F-1 and every amendment
 * since, oldest first. A company with two offerings years apart has two
 * chains; the newest filing decides which one this is.
 */
export function registrationChain(recent) {
  const rows = [];
  for (let i = 0; i < recent.form.length; i++) {
    if (!REG_FORMS.has(recent.form[i])) continue;
    rows.push({ form: recent.form[i], accNum: recent.accessionNumber[i], filed: recent.filingDate[i], doc: recent.primaryDocument[i] });
  }
  if (!rows.length) return [];
  rows.sort((a, b) => b.filed.localeCompare(a.filed) || b.accNum.localeCompare(a.accNum));
  const chain = [];
  for (const r of rows) {
    chain.push(r);
    if (!r.form.endsWith('/A')) break; // reached the original
  }
  return chain.reverse();
}

// ─── 2. Tables, as the filer drew them ───────────────────────────────────────

const cellText = (html) => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// "1,531" "(1,531" "$(1,531)" "23.04" "12%". A bare year is a number too, and
// the caller decides whether the row it sits in is a heading.
const NUM = /^\(?\$?\s*\(?\s*(\d[\d,]*\.?\d*|\.\d+)\s*\)?\s*%?\)?$/;
const DASH = /^[—–-]$/;

function toNumber(text) {
  const m = NUM.exec(text);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  return text.includes('(') ? -n : n;
}

// Footnote markers ride on labels: "Net loss(2)", "Total(4)(5)".
// So do dot leaders ("Revenue ........") and the odd trailing semicolon.
const cleanLabel = (s) => s.replace(/\s+\)/g, ')').replace(/(\d)-\s+(\d)/g, '$1-$2').replace(/\s*\.{3,}[\s.]*$/, '').replace(/(\s*\(\d+\))+\s*$/g, '').replace(/\s*[:;.,]$/, '').replace(/\s+/g, ' ').trim();

/**
 * Every table in the document as { header, columns, rows, units }.
 *
 * A filing table is a grid of spacer cells: one printed column is three cells
 * wide ("$", the number, the closing bracket), and a heading spans them with
 * colspan. Position in that grid is the only thing that ties a number to its
 * heading, so each cell is placed by the sum of the colspans before it. A
 * number then belongs to the heading whose span covers it. Reading cells in
 * order instead goes wrong on the first row with a blank — which, in a
 * prospectus, is the whole pro forma column.
 */
export function parseTables(html, { minRows = 3 } = {}) {
  const tables = [];
  for (const tm of html.matchAll(/<table[\s\S]*?<\/table>/gi)) {
    const rows = [];
    for (const rm of tm[0].matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
      const cells = [];
      let col = 0;
      for (const cm of rm[0].matchAll(/<t[dh]([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        const span = parseInt(/colspan\s*=\s*["']?(\d+)/i.exec(cm[1])?.[1] || '1', 10);
        const text = cellText(cm[2]);
        if (text) cells.push({ col, span, text });
        col += span;
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length < minRows) continue;

    // A data row is a label followed by at least one figure. Everything above
    // the first one is heading.
    const isData = (cells) => {
      const first = cells[0];
      if (!first || NUM.test(first.text) || DASH.test(first.text) || first.text === '$') return false;
      const nums = cells.slice(1).filter((c) => NUM.test(c.text) || DASH.test(c.text));
      // "(in millions) | 2024 | 2025 | 2026" is the year row of the heading,
      // with the units note sitting where a label would.
      if (nums.length && nums.every((c) => /^(19|20)\d{2}$/.test(c.text))) return false;
      return nums.length > 0;
    };
    const firstData = rows.findIndex(isData);
    if (firstData < 0) continue;
    const head = rows.slice(0, firstData);
    const labelEnd = Math.min(...rows.slice(firstData).filter(isData).map((r) => r[1]?.col ?? Infinity));

    // The heading is two or three rows in no fixed order: a row of spans
    // ("Year Ended December 31," over three columns), a row with one cell per
    // column (the years), and often a units or "(unaudited)" row. The row with
    // the most cells is the per-column one; the spans above or below it are
    // folded into the columns they sit over.
    const note = (t) => /^\(.*\)$/.test(t) || /\b(in|usd|\$) ?(millions|thousands|billions)\b/i.test(t);
    const headCells = head.map((r) => r.filter((c) => c.col + c.span > labelEnd && !note(c.text)));
    let base = -1;
    headCells.forEach((r, i) => { if (r.length && r.length >= (headCells[base]?.length || 0)) base = i; });
    let columns = [];
    if (base >= 0) {
      const cells = headCells[base];
      const over = cells.map(() => []);
      for (const [i, r] of headCells.entries()) {
        if (i === base || !r.length || r.length >= cells.length) continue;
        // Spans are matched to columns by counting, not by position: the span
        // row is often drawn on a different grid from the rows under it. A
        // span as wide as n columns and the gaps between them covers n.
        const pitch = cells.length > 1 ? cells[1].col - cells[0].col : cells[0].span;
        const gap = Math.max(0, pitch - cells[0].span);
        const counts = r.map((h) => Math.max(1, Math.round((h.span + gap) / pitch)));
        if (counts.reduce((x, y) => x + y, 0) !== cells.length) continue;
        let k = 0;
        r.forEach((h, j) => { for (let n = 0; n < counts[j]; n++) over[k++].push(h.text); });
      }
      columns = cells.map((c, i) => ({ from: c.col, to: c.col + c.span, label: cleanLabel([...over[i], c.text].join(' ')) }));
    }

    const data = [];
    for (const cells of rows.slice(firstData)) {
      if (!isData(cells)) continue;
      const nums = cells.slice(1).filter((c) => NUM.test(c.text) || DASH.test(c.text));
      let values;
      if (columns.length) {
        values = columns.map((col) => {
          const hit = nums.find((c) => c.col >= col.from - 1 && c.col < col.to);
          return hit ? (DASH.test(hit.text) ? 0 : toNumber(hit.text)) : null;
        });
      } else {
        values = nums.map((c) => (DASH.test(c.text) ? 0 : toNumber(c.text)));
      }
      data.push({ label: cleanLabel(cells[0].text), values });
    }
    if (!columns.length) {
      const n = Math.max(...data.map((r) => r.values.length));
      columns = Array.from({ length: n }, (_, i) => ({ label: `Column ${i + 1}` }));
    }

    const flat = rows.slice(0, firstData + 1).flat().map((c) => c.text).join(' ');
    const units = /\b(?:in|usd|\$) ?(millions|thousands|billions)\b/i.exec(flat)?.[1]?.toLowerCase() || null;
    tables.push({ at: tm.index, columns: columns.map((c) => c.label), rows: data, units });
  }
  return tables;
}

const yearOf = (label) => Math.max(0, ...(label.match(/\b(19|20)\d{2}\b/g) || []).map(Number));

// ─── 3. The bridge: operating result to net result, line by line ─────────────

// Filers name the same three lines a dozen ways, and decorate them ("Total
// revenue and reserve income from continuing operations"). Each is a short
// list of patterns tried in order, strictest first, so the plain bottom line
// wins over "Net loss attributable to common stockholders".
const REVENUE = [/^total\s+(net\s+)?revenues?\b/i, /^(net\s+)?revenues?(,\s*net)?$/i, /^(net\s+)?(revenues?|sales)\b(?!.*\b(cost|share|deferred)\b)/i];
const OP = String.raw`(operating\s+(loss|income|profit)|(loss|income|profit)\s+from\s+operations|operating\s+(income\s*\(loss\)|\(loss\)\s*income|loss\s*\(income\)|profit\s*\(loss\))|(income\s*\(loss\)|\(loss\)\s*income)\s+from\s+operations)`;
const OPERATING = [new RegExp(`^(total\\s+)?${OP}(\\s+from\\s+continuing\\s+operations)?$`, 'i')];
const NET_WORD = String.raw`net\s+(loss|income|profit|earnings|\(loss\)\s*income|income\s*\(loss\)|profit\s*\(loss\)|loss\s*\(income\))`;
const NET = [new RegExp(`^${NET_WORD}(\\s+and\\s+comprehensive\\s+(loss|income))?(\\s+for\\s+the\\s+(period|year))?$`, 'i'), new RegExp(`^${NET_WORD}\\b(?!.*\\b(before|per\\s+share|attributable|continuing|discontinued)\\b)`, 'i')];
const firstRow = (t, list, from = 0) => {
  for (const re of list) {
    const i = t.rows.findIndex((r, k) => k >= from && re.test(r.label));
    if (i >= 0) return i;
  }
  return -1;
};
// Lines that move the result without moving cash: marks on the company's own
// notes, warrants and SAFEs, and the accounting when one is retired.
const NON_CASH = /fair\s+value|remeasurement|extinguishment|mark[- ]to[- ]market/i;

/**
 * The income statement with the most periods on it, cut down to the path from
 * the operating line to the net line. Every row is the filer's, label and
 * figure; the only arithmetic is the non-cash share of the net result.
 */
export function incomeBridge(tables) {
  // A "preliminary results" table (Low / High estimates for the quarter just
  // ended) has all three lines too, and is a range, not a result.
  const candidates = tables.filter((t) => t.columns.length >= 2 && !t.columns.some((c) => /\b(low|high|estimate[ds]?|range)\b/i.test(c)) && firstRow(t, REVENUE) >= 0 && firstRow(t, OPERATING) >= 0 && firstRow(t, NET, firstRow(t, OPERATING)) >= 0);
  if (!candidates.length) return null;
  // The first one is the summary near the front, and it is the one that sets
  // the interim period beside the full years. The table with the most columns
  // is the quarterly run, which is a different question (see quarterly()).
  const t = candidates.slice().sort((a, b) => a.at - b.at)[0];

  // Latest column: the highest year named, the last such column if two share it.
  let latest = 0;
  t.columns.forEach((c, i) => { if (yearOf(c) >= yearOf(t.columns[latest])) latest = i; });
  // The comparable one a year earlier: same heading with the year swapped.
  const sameSpan = (c) => c.replace(/\b(19|20)\d{2}\b/g, '').replace(/\s+/g, ' ').trim();
  const prior = t.columns.findIndex((c, i) => i !== latest && yearOf(c) === yearOf(t.columns[latest]) - 1 && sameSpan(c) === sameSpan(t.columns[latest]));

  const iOp = firstRow(t, OPERATING);
  const iNet = firstRow(t, NET, iOp);
  const pick = (r) => ({ label: r.label, now: r.values[latest] ?? null, then: prior >= 0 ? r.values[prior] ?? null : null });

  const below = t.rows.slice(iOp + 1, iNet)
    // Subtotals restate the lines above them and would double the walk.
    .filter((r) => !/^total\b|\bbefore\b|^net\s+(loss|income|profit)/i.test(r.label))
    .filter((r) => r.values[latest] != null)
    .map((r) => ({ ...pick(r), nonCash: NON_CASH.test(r.label) }));

  const net = pick(t.rows[iNet]);
  // The latest full fiscal year, when the table prints one beside an interim
  // period. Kept for offerMultiples(): a multiple needs twelve months of
  // revenue, and the interim column alone is six or nine.
  let iFy = -1;
  t.columns.forEach((c, i) => {
    if (/\b(year|fiscal)\b/i.test(c) && !/\bmonths?\b|\bquarter\b|\bweeks?\b/i.test(c) && (iFy < 0 || yearOf(c) > yearOf(t.columns[iFy]))) iFy = i;
  });
  const fyCol = (r) => (iFy >= 0 ? r?.values[iFy] ?? null : null);
  const nonCash = below.filter((r) => r.nonCash).reduce((a, r) => a + (r.now || 0), 0);
  return {
    units: t.units,
    period: t.columns[latest],
    priorPeriod: prior >= 0 ? t.columns[prior] : null,
    revenue: pick(t.rows[firstRow(t, REVENUE)]),
    operating: pick(t.rows[iOp]),
    below,
    net,
    fy: iFy >= 0 ? { period: t.columns[iFy], revenue: fyCol(t.rows[firstRow(t, REVENUE)]), net: fyCol(t.rows[iNet]) } : null,
    // Only meaningful when both point the same way: a non-cash gain inside a
    // net loss is not a "share" of that loss.
    nonCash: below.some((r) => r.nonCash) ? nonCash : null,
    nonCashShare: net.now && nonCash && Math.sign(net.now) === Math.sign(nonCash) && Math.abs(nonCash) <= Math.abs(net.now)
      ? Math.round((nonCash / net.now) * 1000) / 10 : null,
  };
}

/** Quarter by quarter, when the filing prints the run. Oldest first. */
export function quarterly(tables) {
  const t = tables
    .filter((x) => x.columns.length >= 4 && x.columns.every((c) => /\b(19|20)\d{2}\b/.test(c) && !/change/i.test(c) && (/three months ended|quarter ended/i.test(c) || /^[A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}$/.test(c))))
    .filter((x) => firstRow(x, REVENUE) >= 0 && firstRow(x, OPERATING) >= 0)
    .sort((a, b) => a.at - b.at)[0];
  if (!t) return null;
  const short = (c) => c.replace(/three months ended|quarter ended/i, '').trim();
  const row = (list) => t.rows[firstRow(t, list)]?.values || [];
  const [rev, op, net] = [row(REVENUE), row(OPERATING), row(NET)];
  const out = t.columns.map((c, i) => ({ label: short(c), revenue: rev[i] ?? null, operating: op[i] ?? null, net: net[i] ?? null }));
  // Filers print the run in either direction; the dates say which.
  const at = (q) => Date.parse(q.label) || 0;
  if (at(out[0]) > at(out.at(-1))) out.reverse();
  return { units: t.units, quarters: out };
}

// ─── 3b. What the price range values the business at ─────────────────────────

const UNIT = { thousands: 1e3, millions: 1e6, billions: 1e9 };

/**
 * Pure: price / sales and price / earnings at the bottom and top of the range.
 *
 * The value is the offer's (price × shares after the offering, both filed);
 * the denominator is twelve months of the filer's own revenue and net result:
 *   1. the latest column, if it is itself a full year;
 *   2. else the last full year + the interim period − the same interim a year
 *      earlier, when the summary table prints all three;
 *   3. else the last four quarters of the quarterly run.
 * Anything else is null. A nine-month figure under a P/S label is a third off.
 *
 * No price, no multiple: the reason is returned instead, and the page says it.
 */
export function offerMultiples({ bridge, quarterly: q, offer }) {
  let ttm = null;
  const u = UNIT[bridge?.units];
  const fullYear = (p) => /\b(year|fiscal)\b/i.test(p || '') && !/\bmonths?\b|\bquarter\b/i.test(p || '');
  if (bridge && u && bridge.revenue?.now != null) {
    if (fullYear(bridge.period)) {
      ttm = { revenue: bridge.revenue.now * u, net: bridge.net?.now != null ? bridge.net.now * u : null, basis: inProse(bridge.period) };
    } else if (bridge.fy?.revenue != null && bridge.revenue.then != null && yearOf(bridge.fy.period) === yearOf(bridge.period) - 1) {
      const add = (fy, now, then) => (fy != null && now != null && then != null ? (fy + now - then) * u : null);
      ttm = {
        revenue: add(bridge.fy.revenue, bridge.revenue.now, bridge.revenue.then),
        net: add(bridge.fy.net, bridge.net?.now, bridge.net?.then),
        // "twelve months to March 31, 2025 (full year 2024, plus the three months of 2025, less the same three months of 2024)"
        basis: `twelve months to ${(/[A-Z][a-z]+\.? \d{1,2}, \d{4}/.exec(bridge.period) || [bridge.period])[0]} (full year ${yearOf(bridge.fy.period)}, plus the ${spanWords(bridge.period)} of ${yearOf(bridge.period)}, less the same ${spanWords(bridge.period)} of ${yearOf(bridge.period) - 1})`,
      };
    }
  }
  const qu = UNIT[q?.units];
  if (!ttm?.revenue && qu && q.quarters.length >= 4) {
    const last = q.quarters.slice(-4);
    if (last.every((r) => r.revenue != null)) {
      ttm = {
        revenue: last.reduce((a, r) => a + r.revenue, 0) * qu,
        net: last.every((r) => r.net != null) ? last.reduce((a, r) => a + r.net, 0) * qu : null,
        basis: `four quarters to ${last[3].label}`,
      };
    }
  }
  if (!ttm?.revenue || ttm.revenue <= 0) return null;

  const priced = offer?.valueLow != null;
  const range = (num, den) => ({ low: num.valueLow / den, high: num.valueHigh / den });
  return {
    revenue: Math.round(ttm.revenue),
    net: ttm.net == null ? null : Math.round(ttm.net),
    basis: ttm.basis,
    ps: priced ? range(offer, ttm.revenue) : null,
    // A multiple of a loss means nothing; `loss` lets the page say so.
    pe: priced && ttm.net > 0 ? range(offer, ttm.net) : null,
    loss: ttm.net != null && ttm.net <= 0,
    unpriced: priced ? null : offer?.priceLow != null && offer.per !== 'share'
      ? `priced per ${offer.per}, so the shares-after count does not fit the price`
      : 'the filing has no price range yet',
  };
}

// "Nine Months Ended September 30, 2026" → "nine months".
const spanWords = (period) => (/\b(three|six|nine|twelve) months\b/i.exec(period)?.[0] || 'interim period').toLowerCase();
// "Nine Months Ended September 30, 2026" → "nine months ended September 30, 2026".
const inProse = (period) => String(period).replace(/^for the /i, '').replace(/\b(Three|Six|Nine|Twelve|Months|Ended|Year|Years|Quarter|Fiscal|The)\b/g, (w) => w.toLowerCase());

// ─── 4. Capitalization: actual against pro forma ─────────────────────────────

/** The table that sets "Actual" beside "Pro Forma". Blank columns stay null. */
export function capitalization(tables) {
  const candidates = tables.filter((t) => t.columns.some((c) => /\bactual\b/i.test(c)) && t.columns.some((c) => /pro\s*forma|as\s+adjusted/i.test(c)));
  if (!candidates.length) return null;
  // The Capitalization section's table is the long one; the summary balance
  // sheet near the front is a six-line abstract of it.
  const t = candidates.slice().sort((a, b) => b.rows.length - a.rows.length)[0];
  const role = (c) => (/as\s+adjusted/i.test(c) ? 'asAdjusted' : /pro\s*forma/i.test(c) ? 'proForma' : /actual/i.test(c) ? 'actual' : null);
  const idx = { actual: -1, proForma: -1, asAdjusted: -1 };
  t.columns.forEach((c, i) => { const r = role(c); if (r && idx[r] < 0) idx[r] = i; });
  const rows = t.rows
    .map((r) => ({
      // Share-class rows carry a paragraph of par value and authorised counts.
      label: cleanLabel(r.label.replace(/,?\s*(\$[\d.]+\s+)?par value[\s\S]*$/i, '').replace(/[;,]\s*[\d,]+ (thousand |million )?shares[\s\S]*$/i, '')),
      actual: r.values[idx.actual] ?? null,
      proForma: idx.proForma >= 0 ? r.values[idx.proForma] ?? null : null,
      asAdjusted: idx.asAdjusted >= 0 ? r.values[idx.asAdjusted] ?? null : null,
    }))
    .filter((r) => r.label && r.actual != null);
  if (rows.length < 3) return null;
  const filled = (k) => rows.some((r) => r[k] != null);
  return {
    units: t.units,
    asOf: (/as of ([A-Z][a-z]+ \d{1,2}, \d{4})/i.exec(t.columns.join(' ')) || [])[1] || null,
    rows,
    proFormaFiled: filled('proForma'),
    asAdjustedFiled: filled('asAdjusted'),
  };
}

// ─── 5. Contractual obligations: what is owed, and when ──────────────────────

export function obligations(tables) {
  const t = tables.find((x) => x.columns.some((c) => /thereafter|more than (5|five) years|after (5|five) years/i.test(c)) && x.columns.some((c) => /total/i.test(c)) && x.rows.some((r) => /total/i.test(r.label)));
  if (!t) return null;
  const iTotal = t.columns.findIndex((c) => /\btotal\b/i.test(c));
  const short = (c) => c.replace(/payments due by (year|period)s?/i, '').replace(/\s+/g, ' ').trim();
  const cols = t.columns.map(short);
  const years = cols.map((c, i) => ({ label: c, i })).filter((c) => c.i !== iTotal);
  const rows = t.rows.filter((r) => r.values.some((v) => v != null)).map((r) => ({
    label: r.label,
    total: iTotal >= 0 ? r.values[iTotal] ?? null : null,
    byYear: years.map((y) => r.values[y.i] ?? null),
    isTotal: /^total/i.test(r.label),
  }));
  return { units: t.units, years: years.map((y) => y.label), rows };
}

// ─── 6. The decoder: the filer's own sentences ───────────────────────────────

// Each lens is a question a headline answers wrongly, and the pattern of the
// sentence in a prospectus that answers it properly. Quoted, never paraphrased.
const LENSES = [
  { key: 'principal', label: 'What is actually owed', why: 'The cash the company borrowed, against the fair value its balance sheet shows.',
    re: /(aggregate principal amount[^.]{0,120}(remain|outstanding)|total indebtedness (was|of)|principal amount outstanding)/i, need: /\$[\d.,]+\s*(billion|million)/i },
  { key: 'conversion', label: 'What converts at the offering', why: 'Notes, preferred stock and SAFEs that become shares when the deal closes stop being liabilities that day.',
    re: /(convertible (promissory )?notes|convertible preferred stock|SAFEs?)[^.]{0,240}\bconver(t|sion)[^.]{0,240}(completion of this offering|initial public offering|qualified (public offering|financing))|\bconver(t|sion)[^.]{0,200}(convertible (promissory )?notes|convertible preferred stock)[^.]{0,200}(completion of this offering|initial public offering)/i },
  { key: 'fairValue', label: 'Why the loss is so large', why: 'A change in fair value is a mark, not a payment.',
    re: /change(s)? in (the )?fair value[^.]{0,200}(were|was|of \$|primarily|driven|resulting)/i, need: /\$[\d.,]+\s*(billion|million)/i },
  { key: 'commitments', label: 'What is promised but not yet on the balance sheet', why: 'Purchase commitments are owed in the future and appear only in the notes.',
    re: /(purchase commitments|purchase obligations|take-or-pay|non-cancell?able)[^.]{0,260}\$[\d.,]+\s*(billion|million)/i },
  { key: 'stockComp', label: 'Stock pay that lands at the offering', why: 'Awards that vest on a listing are expensed all at once, the quarter it happens.',
    re: /(unrecognized stock-based compensation|stock-based compensation expense[^.]{0,160}(effectiveness|completion of this offering|liquidity event|performance-based vesting condition))/i, need: /\$[\d.,]+\s*(billion|million)/i },
  { key: 'concentration', label: 'Who the revenue depends on', why: 'A few customers or one channel carrying the revenue line.',
    re: /(accounted for|represented)[^.]{0,60}\d+(\.\d+)?%\s+of\s+(our\s+)?(total\s+)?(net\s+)?revenue/i },
  { key: 'lockup', label: 'When insiders can sell', why: 'Shares held back from the market at the offering, and the date they are released.',
    re: /(\b\d{2,3}[- ]day\b[^.]{0,80}lock-?up|lock-?up[^.]{0,160}\b\d{2,3}\s+days\b|market stand-?off[^.]{0,160}\b\d{2,3}\s+days\b)/i },
  { key: 'control', label: 'Who controls the vote', why: 'Share classes with unequal votes, and who holds them after the offering.',
    re: /(votes? per share|of the (combined |total |outstanding )?voting power)[^.]{0,200}/i, need: /(\d+(\.\d+)?%|\b(ten|twenty|fifty|\d+)\s+votes)/i },
];

// Stripping tags leaves a space where each one was ("$6.2 billion , which"),
// and page furniture lands mid-sentence ("at 61 Table of Contents the").
export const tidy = (text) => text
  .replace(/\b(F-)?\d{1,3} Table of Contents\b/g, ' ')
  .replace(/\s+([,.;:)%])/g, '$1').replace(/([(“])\s+/g, '$1').replace(/\s+”/g, '”')
  .replace(/\s{2,}/g, ' ');

// Whole sentences from collapsed text. Looser than the diff's splitter: these
// are wanted *for* their figures. A table flattens into one long "sentence"
// of "$ 7,059 $ 11,128 …" — prose writes "$7.1 billion" with no gap, so the
// gap is what tells them apart.
export function allSentences(text) {
  return tidy(text).split(/(?<=[.!?])\s+(?=[A-Z“"(])/).map((s) => s.trim()).filter((s) => {
    const w = s.split(/\s+/).length;
    return w >= 8 && w <= 110 && !s.includes('|') && !s.includes('____') && (s.match(/\$ \(?\d/g) || []).length < 2
      && !/\(in (millions|thousands)/.test(s) && (s.match(/\(\d\)|N\/A/g) || []).length < 3;
  });
}

const wordSet = (s) => new Set(normalize(s).split(' ').filter((w) => w.length > 2));
const alike = (a, b) => { let n = 0; for (const w of a) if (b.has(w)) n++; return n / (a.size + b.size - n || 1); };

export function decode_(sents, perLens = 3) {
  const out = [];
  for (const lens of LENSES) {
    const seen = [];
    const quotes = [];
    for (const s of sents) {
      if (!lens.re.test(s) || (lens.need && !lens.need.test(s))) continue;
      // A prospectus repeats itself — summary, risk factors, MD&A, notes — and
      // rarely word for word.
      const w = wordSet(s);
      if (seen.some((p) => alike(w, p) >= 0.6)) continue;
      seen.push(w);
      // Before pricing, share counts and percentages are printed as gaps
      // ("approximately % of", "$ per share"). A sentence built around a gap
      // says nothing yet.
      if (/(approximately|and|of|representing|have|additional)\s?% |\$ (per|in|of)\b|\b(have|additional|aggregate of) shares of/.test(s)) continue;
      const q = s.replace(/^\(\d+\)\s*/, '');
      quotes.push(q.length > 520 ? `${q.slice(0, 520).replace(/\s+\S*$/, '')} …` : q);
      if (quotes.length >= perLens) break;
    }
    if (quotes.length) out.push({ key: lens.key, label: lens.label, why: lens.why, quotes });
  }
  return out;
}

// ─── 7. The redline: this amendment against the filing before it ─────────────

const figures = (s) => s.match(/\$?\d[\d,]*\.?\d*\s*(%|billion|million|thousand)?/g)?.map((x) => x.trim()) || [];
const periodWords = (s) => (s.toLowerCase().match(/\b(january|february|march|april|may|june|july|august|september|october|november|december|three|six|nine|twelve)\b/g) || []).join(' ');
const yearsIn = (s) => (s.match(/\b(19|20)\d{2}\b/g) || []).join(' ');
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const asNumber = (f) => parseFloat(f.replace(/[$,%]|billion|million|thousand/g, ''));

// How much a sentence's biggest figure moved, for ranking.
function magnitude(s) {
  let best = 0;
  for (const m of s.matchAll(/\$\s?([\d,]+\.?\d*)\s*(billion|million|thousand)?/gi)) {
    const n = parseFloat(m[1].replace(/,/g, '')) * ({ billion: 1e9, million: 1e6, thousand: 1e3 }[(m[2] || '').toLowerCase()] || 1);
    if (n > best) best = n;
  }
  return best;
}

/**
 * Sentences that kept their wording and changed their numbers.
 *
 * Two different things produce one, and they are kept apart:
 *   revised  same period, new figure — the company changed what it said
 *   rolled   the period itself moved forward (six months → nine months)
 * A reader hunting for a quiet revision should not have to wade through every
 * line that updated because a quarter ended.
 */
export function figureChanges(curSents, prevSents, cap = 14) {
  const byKey = new Map();
  for (const s of prevSents) {
    if (!/\d/.test(s)) continue;
    const k = normalize(s);
    const hit = byKey.get(k);
    // The same wording twice with different figures is two statements about
    // two things; there is no telling which one a new sentence replaced.
    if (hit && squash(hit) !== squash(s)) byKey.set(k, null);
    else if (hit === undefined) byKey.set(k, s);
  }
  const seen = new Set();
  const out = [];
  for (const s of curSents) {
    if (!/\d/.test(s)) continue;
    const k = normalize(s);
    const was = byKey.get(k);
    if (!was || seen.has(k)) continue;
    const a = figures(was), b = figures(s);
    if (a.join('|') === b.join('|')) continue;
    seen.add(k);
    // Page numbers and cross-references renumber on every amendment.
    if (!/\$|%/.test(s)) continue;
    // "$15 billion" → "$15.0 billion" is a typesetter, not a revision.
    const moved = b.filter((x, i) => a[i] == null || asNumber(x) !== asNumber(a[i]));
    if (!moved.some((x) => /\$|%|billion|million/.test(x))) continue;
    out.push({
      was: squash(was), now: squash(s),
      rolled: periodWords(was) !== periodWords(s) || yearsIn(was) !== yearsIn(s),
      size: Math.max(magnitude(was), magnitude(s)),
    });
  }
  const trim = (t) => (t.length > 420 ? `${t.slice(0, 420).replace(/\s+\S*$/, '')} …` : t);
  const rank = (list) => list.sort((x, y) => y.size - x.size).slice(0, cap).map(({ was, now }) => ({ was: trim(was), now: trim(now) }));
  const revised = out.filter((x) => !x.rolled);
  const rolled = out.filter((x) => x.rolled);
  return { revisedCount: revised.length, rolledCount: rolled.length, revised: rank(revised), rolled: rank(rolled) };
}

// Risk Factors, from its heading to the forward-looking-statements note that
// follows it in every prospectus. "Risk Factors" appears hundreds of times as
// a cross-reference, so the heading is the one followed by the section's own
// opening words, and the end is the note's heading followed by *its* opening.
export function riskSection(text) {
  const end = /(special|cautionary) (note|statement) regarding forward[- ]looking statements\s+(this prospectus|some of the|certain statements|statements (in|contained)|we (have made|make))/i.exec(text)
    || /\buse of proceeds\s+we (estimate|will not|intend|expect)/i.exec(text);
  if (!end) return '';
  let start = -1;
  for (const m of text.slice(0, end.index).matchAll(/risk factors\s+(investing in|an investment in|you should (carefully )?consider|any investment|our business)/gi)) start = m.index;
  return start >= 0 ? text.slice(start, end.index) : '';
}

export function redline(curText, prevText) {
  const changes = figureChanges(allSentences(curText), allSentences(prevText));
  const cur = proseSentences(tidy(riskSection(curText)));
  const prev = proseSentences(tidy(riskSection(prevText)));
  let risk = null;
  if (cur.length >= 20 && prev.length >= 20) {
    const added = unmatched(cur, prev);
    const removed = unmatched(prev, cur);
    risk = {
      sentences: cur.length,
      addedCount: added.length,
      removedCount: removed.length,
      added: passages(added, cur, 'Risk factors', 5).map((p) => p.text),
      removed: passages(removed, prev, 'Risk factors', 3).map((p) => p.text),
    };
  }
  return { ...changes, risk };
}

// ─── 8. The offer: ticker, price, and what that values the company at ────────

const num = (x) => parseFloat(String(x).replace(/,/g, ''));
const SYMBOL = /under the (?:ticker |trading )?symbols? [“"']?([A-Z]{1,5})[.,”"']/;
const PER = String.raw`per (share|ADS|unit|American depositary share|ordinary share)`;

/**
 * What the front of the prospectus says about the deal itself.
 *
 * The value is the one calculation on the page that is not printed in the
 * filing: the price range times the shares that will exist after the offering,
 * both taken from the filing. It is the figure a headline calls "valuation".
 *
 * ⚠️ Every part of it can be blank, and usually is at first. A company files
 * with a gap for the price and gaps for the share counts, then fills them in
 * an amendment a week or two before it prices. No price means no value —
 * null, shown as "not priced yet". There is no other honest source: the size
 * of a private round is not in the filing, and guessing one is not reading.
 *
 * Two cases are refused on purpose rather than half-computed. A foreign filer
 * prices per ADS and counts ordinary shares, and one ADS can be several
 * shares, so the product is wrong by that ratio. A blank-cheque company
 * prices per unit (a share plus a warrant). Both keep their price and get no
 * value.
 */
export function coverFacts(text) {
  // Non-breaking spaces and line breaks sit inside "between $31.00 and $34.00"
  // on some filers' covers; every pattern below is written with plain spaces.
  const t = tidy(text.replace(/&[lr]dquo;/g, '"').replace(/&[lr]squo;/g, "'").replace(/\s+/g, ' '));
  const front = t.slice(0, 60_000); // cover and summary; the symbol is named here first

  const sym = SYMBOL.exec(front) || SYMBOL.exec(t);
  const exch = /(Nasdaq (?:Global Select|Global|Capital) Market|New York Stock Exchange|NYSE American|Nasdaq|NYSE|Cboe)/.exec(front);

  let low = null;
  let high = null;
  let per = 'share';
  // "…offering price per share will be between $24.00 and $26.00." The unit
  // can sit on either side of the figures, so it is read from the sentence.
  const range = /offering price[^.$]{0,140}?between (?:US)?\$\s?(\d[\d,]*\.?\d*) and (?:US)?\$\s?(\d[\d,]*\.?\d*)([^.]{0,40})/i.exec(front);
  const fixed = new RegExp(String.raw`offering price (?:of|is|will be) (?:US)?\$\s?(\d[\d,]*\.?\d*) ${PER}`, 'i').exec(front);
  if (range) { low = num(range[1]); high = num(range[2]); per = /per (ADS|unit|American depositary)/i.exec(range[0])?.[1] || 'share'; }
  else if (fixed) { low = high = num(fixed[1]); per = fixed[2]; }
  if (!(low > 0 && high >= low)) { low = null; high = null; }
  per = /ads|depositary/i.test(per) ? 'ADS' : /unit/i.test(per) ? 'unit' : 'share';
  // An ADS deal says so on its cover even where the price sentence says "share".
  if (/American depositary shares?|\bADSs?\b/.test(front)) per = per === 'unit' ? 'unit' : 'ADS';
  if (/\beach unit (consists|consisting)|units?, each (consisting|consists)/i.test(front)) per = 'unit';

  // "Class A common stock to be outstanding after this offering 1,234,567 shares".
  // A total line wins; otherwise one count per class, added up.
  const after = [...t.slice(0, 900_000).matchAll(/((?:total )?(?:shares of )?(?:class [a-z] )?(?:common stock|ordinary shares|common shares))(?: to be)? outstanding (?:immediately )?after (?:this|the) offering[^\d$]{0,60}?(\d[\d,]{4,})(?: shares)?/gi)]
    // "Class A, Class B, and Class C common stock to be outstanding…" is the
    // total, though it ends in the same words as Class C's own line.
    .map((m) => ({ label: (/class [a-z],? (and )?$/i.test(t.slice(Math.max(0, m.index - 24), m.index)) ? 'total ' : '') + m[1].toLowerCase().replace(/^shares of /, ''), n: num(m[2]) }))
    .filter((m) => m.n >= 100_000);
  let shares = null;
  const total = after.find((m) => m.label.startsWith('total'));
  if (total) shares = total.n;
  else {
    const classes = new Map();
    for (const m of after) if (!classes.has(m.label)) classes.set(m.label, m.n);
    const byClass = [...classes].filter(([k]) => /class [a-z]/.test(k));
    if (byClass.length) shares = byClass.reduce((a, [, n]) => a + n, 0);
    else if (classes.size) shares = [...classes.values()][0];
  }

  const valued = low != null && shares != null && per === 'share';
  const out = {
    ticker: sym ? sym[1] : null,
    exchange: exch ? exch[1] : null,
    priceLow: low, priceHigh: high, per,
    sharesAfter: shares,
    valueLow: valued ? Math.round(low * shares) : null,
    valueHigh: valued ? Math.round(high * shares) : null,
  };
  // A product under $1M is a parsing accident, not a company.
  if (out.valueLow != null && out.valueLow < 1e6) { out.valueLow = null; out.valueHigh = null; }
  return out;
}

// The offer sits at the front, and a prospectus is 15MB, so the list page
// reads only the first stretch of each and hangs up. EDGAR ignores Range
// requests; cancelling the stream is what stops the download.
async function filingFront(cik, f, chars = 1_800_000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 12_000);
  let html = '';
  try {
    const r = await fetch(`${archive(cik, f.accNum)}/${f.doc}`, { headers: UA, signal: ctl.signal });
    if (!r.ok || !r.body) return null;
    const dec = new TextDecoder();
    for await (const chunk of r.body) {
      html += dec.decode(chunk, { stream: true });
      if (html.length >= chars) { ctl.abort(); break; }
    }
  } catch { /* the abort lands here; what was read is kept */ } finally { clearTimeout(timer); }
  return html || null;
}

/** Offer facts for one company's newest registration, from the front of it. */
export async function getOffer(cik) {
  const reg = await getRegistration(cik);
  const filing = reg?.chain.at(-1);
  if (!filing) return null;
  const html = await filingFront(reg.cik, filing);
  if (!html) return null;
  const facts = coverFacts(stripHtml(html));
  // EDGAR puts the symbol on the company record once it is reserved, which
  // can be before the prospectus prints it.
  return { accNum: filing.accNum, ...facts, ticker: facts.ticker || reg.ticker || null };
}

/**
 * The latest-filings list with each row's offer attached.
 *
 * `prev` is the list as last stored. A row whose company and filing date have
 * not changed keeps the offer it already has, so an hourly refresh only reads
 * the filings that arrived since. The rest are read five at a time, inside a
 * time budget: a row that does not make it carries `offer: undefined` and is
 * picked up on the next refresh, which is better than a list that times out.
 */
export async function withOffers(list, prev = [], budgetMs = 16_000) {
  const known = new Map(prev.filter((r) => r.offer !== undefined).map((r) => [`${r.cik}|${r.filed}`, r.offer]));
  const out = list.map((r) => ({ ...r, offer: known.get(`${r.cik}|${r.filed}`) }));
  const todo = out.filter((r) => r.offer === undefined);
  const deadline = Date.now() + budgetMs;
  for (let i = 0; i < todo.length && Date.now() < deadline; i += 5) {
    await Promise.all(todo.slice(i, i + 5).map(async (r) => {
      const o = await getOffer(r.cik).catch(() => null);
      // null is an answer ("nothing readable"); it is stored so the row is not retried hourly.
      r.offer = o ? { ticker: o.ticker, priceLow: o.priceLow, priceHigh: o.priceHigh, per: o.per, valueLow: o.valueLow, valueHigh: o.valueHigh } : null;
    }));
  }
  return out;
}

// ─── 9. One reading ──────────────────────────────────────────────────────────

async function filingHtml(cik, f) {
  // A prospectus runs to 15MB of HTML; the timeout is for the body, not the head.
  const r = await get(`${archive(cik, f.accNum)}/${f.doc}`, 25_000);
  return r ? r.text() : null;
}

export const readingKey = (cik, accNum) => `s1-${parseInt(cik, 10)}-${accNum}-v${S1_VERSION}`;

/** The submissions record and the chain on it. Null when the CIK is unknown. */
export async function getRegistration(cik) {
  const r = await get(`https://data.sec.gov/submissions/CIK${pad(cik)}.json`);
  if (!r) return null;
  const subs = await r.json();
  let chain = registrationChain(subs.filings?.recent || { form: [] });
  // `recent` is the last thousand filings. A company a year past its IPO has
  // filed that many Form 4s since, and its S-1 has moved to an older page.
  const complete = () => chain.length && !chain[0].form.endsWith('/A');
  for (const page of (subs.filings?.files || []).slice(0, 2)) {
    if (complete()) break;
    const older = await get(`https://data.sec.gov/submissions/${page.name}`);
    if (!older) break;
    const o = await older.json();
    const merged = { form: [], accessionNumber: [], filingDate: [], primaryDocument: [] };
    for (const src of [subs.filings.recent, o]) for (const k of Object.keys(merged)) merged[k].push(...(src[k] || []));
    chain = registrationChain(merged);
  }
  return {
    cik: pad(cik),
    name: prettyCompanyName(subs.name),
    ticker: subs.tickers?.[0] || null,
    exchange: subs.exchanges?.[0] || null,
    sic: subs.sicDescription || null,
    chain,
  };
}

/** Pure: a reading from the documents themselves. Exported for the self-check. */
export function readFiling(html, prevHtml = null) {
  const tables = parseTables(html);
  const text = stripHtml(html);
  const reading = {
    bridge: incomeBridge(tables),
    quarterly: quarterly(tables),
    capital: capitalization(tables),
    obligations: obligations(tables),
    offer: coverFacts(text),
    decoder: decode_(allSentences(text)),
    redline: prevHtml ? redline(text, stripHtml(prevHtml)) : null,
  };
  reading.multiples = offerMultiples(reading);
  return reading;
}

/**
 * @param reg  getRegistration()'s result, with a non-empty chain
 * The newest filing on the chain, read against the one before it.
 */
export async function buildReading(reg) {
  const filing = reg.chain.at(-1);
  if (!filing) return null;
  const prev = reg.chain.length > 1 ? reg.chain.at(-2) : null;
  const [html, prevHtml] = await Promise.all([filingHtml(reg.cik, filing), prev ? filingHtml(reg.cik, prev) : null]);
  if (!html) return null;
  const body = readFiling(html, prevHtml);
  const reading = {
    company: { cik: reg.cik, name: reg.name, ticker: reg.ticker || body.offer?.ticker || null, exchange: reg.exchange, sic: reg.sic },
    filing: { ...filing, url: `${archive(reg.cik, filing.accNum)}/${filing.doc}` },
    against: prev && body.redline ? { form: prev.form, filed: prev.filed, accNum: prev.accNum } : null,
    chain: reg.chain.map(({ form, filed, accNum }) => ({ form, filed, accNum })),
    ...body,
  };
  // The reading is a pure function of two immutable filings, so its hash is a
  // receipt: two readers holding the same one are looking at the same page.
  reading.hash = createHash('sha256').update(JSON.stringify(reading)).digest('hex').slice(0, 16);
  return reading;
}

// ─── Self-check ──────────────────────────────────────────────────────────────

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  // pure: a blank pro forma column is null, not the next number along
  const html = `<table>
    <tr><td></td><td colspan="9">As of June 30, 2026</td></tr>
    <tr><td>(in millions)</td><td colspan="3">Actual</td><td colspan="3">Pro Forma(1)</td><td colspan="3">Pro Forma As Adjusted(2)</td></tr>
    <tr><td>Cash and cash equivalents</td><td>$</td><td>1,200</td><td></td><td>$</td><td></td><td></td><td>$</td><td></td><td></td></tr>
    <tr><td>Convertible notes payable</td><td>$</td><td>900</td><td></td><td></td><td>—</td><td></td><td></td><td></td><td></td></tr>
    <tr><td>Total stockholders' deficit</td><td></td><td>(400</td><td>)</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
  </table>`;
  const cap = capitalization(parseTables(html));
  ok(cap && cap.rows.length === 3, 'capitalization table not found');
  ok(cap.rows[0].actual === 1200 && cap.rows[0].proForma === null, `blank pro forma read as ${cap.rows[0].proForma}`);
  ok(cap.rows[1].proForma === 0, 'a dash is zero, not blank');
  ok(cap.rows[2].actual === -400, 'bracketed figure should be negative');
  ok(cap.proFormaFiled && !cap.asAdjustedFiled, 'filed flags wrong');
  ok(cap.units === 'millions' && cap.asOf === 'June 30, 2026', `units/asOf wrong: ${cap.units} ${cap.asOf}`);

  // pure: multiples need twelve months, and a loss gets no P/E.
  // Figma's S-1/A (Jul 2025): FY2024 $749.0M + Q1 2025 $228.2M − Q1 2024 $156.2M.
  const fig = offerMultiples({
    bridge: { units: 'thousands', period: 'Three Months Ended March 31, 2025', revenue: { now: 228201, then: 156239 }, net: { now: 44867, then: 13519 }, fy: { period: 'Year Ended December 31, 2024', revenue: 749011, net: -732120 } },
    offer: { valueLow: 14_623_827_090, valueHigh: 15_598_748_896, priceLow: 30, per: 'share' },
  });
  ok(fig && Math.round(fig.revenue / 1e6) === 821, `Figma TTM revenue: ${fig?.revenue}`);
  ok(fig.ps.low.toFixed(1) === '17.8' && fig.ps.high.toFixed(1) === '19.0', `Figma P/S: ${fig.ps.low}–${fig.ps.high}`);
  ok(fig.pe === null && fig.loss, 'a trailing loss must give no P/E');
  ok(fig.basis.startsWith('twelve months to March 31, 2025 (full year 2024, plus the three months of 2025'), `basis: ${fig.basis}`);
  // A nine-month column alone is never a denominator.
  ok(offerMultiples({ bridge: { units: 'millions', period: 'Nine Months Ended September 30, 2026', revenue: { now: 30000, then: null }, net: { now: -1 }, fy: null }, offer: {} }) === null, 'interim-only revenue must not become a multiple');
  // Unpriced: figures, no multiple, and the reason.
  const unp = offerMultiples({ bridge: { units: 'millions', period: 'Year Ended December 31, 2025', revenue: { now: 100 }, net: { now: 10 } }, offer: { valueLow: null } });
  ok(unp && unp.ps === null && /no price range/.test(unp.unpriced), 'unpriced filing should say so');

  // pure: a revision and a roll-forward are different things
  const prev = ['We have entered into purchase commitments with an aggregate committed spend of approximately $834.0 billion as of the date of this prospectus.', 'These changes were $10.9 billion and $72.4 billion for the six months ended June 30, 2025 and 2026, respectively, in each case.'];
  const cur = ['We have entered into purchase commitments with an aggregate committed spend of approximately $895.4 billion as of the date of this prospectus.', 'These changes were $20.1 billion and $94.3 billion for the nine months ended September 30, 2025 and 2026, respectively, in each case.'];
  const fc = figureChanges(cur, prev);
  ok(fc.revisedCount === 1 && /895\.4/.test(fc.revised[0].now) && /834/.test(fc.revised[0].was), `revision not caught: ${JSON.stringify(fc)}`);
  ok(fc.rolledCount === 1 && /nine months/.test(fc.rolled[0].now), 'roll-forward not separated');

  // pure: the offer. A price and a share count make a value; a blank makes none.
  const priced = coverFacts('We expect that the initial public offering price per share will be between $30.00 and $32.00. We have applied to list our Class A common stock on the New York Stock Exchange under the symbol "FIG." Class A common stock to be outstanding after this offering 407,680,914 shares. Class B common stock to be outstanding after this offering 79,779,989 shares. Class C common stock to be outstanding after this offering None. Total Class A, Class B, and Class C common stock to be outstanding after this offering 487,460,903 shares.');
  ok(priced.ticker === 'FIG' && priced.priceLow === 30 && priced.priceHigh === 32, `offer price: ${JSON.stringify(priced)}`);
  ok(priced.sharesAfter === 487460903, `the total line must win over the sum of classes: ${priced.sharesAfter}`);
  ok(priced.valueLow === 30 * 487460903 && priced.valueHigh === 32 * 487460903, 'value is price times shares after the offering');
  const blank = coverFacts('It is currently estimated that the initial public offering price per share will be between $ and $ . We have applied to list our Class A common stock under the symbol "ANT." Class A common stock to be outstanding after this offering shares.');
  ok(blank.ticker === 'ANT' && blank.priceLow === null && blank.valueLow === null, `a blank price must not produce a value: ${JSON.stringify(blank)}`);
  const ads = coverFacts('We are offering American depositary shares, or ADSs. The initial public offering price will be between $16.00 and $18.00 per ADS. Ordinary shares outstanding immediately after this offering 58,038,748 ordinary shares.');
  ok(ads.priceLow === 16 && ads.per === 'ADS' && ads.valueLow === null, 'an ADS price times an ordinary-share count is wrong by the ADS ratio');

  // live: Anthropic's S-1/A of 2 November 2026 against the S-1 of 26 October
  const reg = await getRegistration('2130357');
  ok(reg?.chain.length >= 2, 'Anthropic registration chain not found');
  const i = reg.chain.findIndex((f) => f.accNum === '0001628280-26-068676');
  ok(i >= 1, 'S-1/A 0001628280-26-068676 not on the chain');
  const t0 = Date.now();
  const r = await buildReading({ ...reg, chain: reg.chain.slice(0, i + 1) });
  ok(r, 'reading null');
  ok(r.bridge?.units === 'millions' && /Nine Months Ended September 30, 2026/i.test(r.bridge.period), `period: ${r.bridge?.period}`);
  ok(r.bridge.net.now === -104039 && r.bridge.operating.now === -1260 && r.bridge.revenue.now === 33242, `bridge figures: ${JSON.stringify([r.bridge.net, r.bridge.operating, r.bridge.revenue])}`);
  ok(r.bridge.nonCash === -94324 && r.bridge.nonCashShare === 90.7, `non-cash: ${r.bridge.nonCash} ${r.bridge.nonCashShare}`);
  ok(/2025/.test(r.bridge.priorPeriod) && r.bridge.net.then === -25107, `prior period: ${r.bridge.priorPeriod} ${r.bridge.net.then}`);
  const notes = r.capital?.rows.find((x) => /convertible notes payable/i.test(x.label));
  ok(notes?.actual === 130502 && notes.proForma === null, `convertible notes: ${JSON.stringify(notes)}`);
  ok(r.capital.proFormaFiled === false, 'pro forma columns are blank in this amendment');
  const total = r.obligations?.rows.find((x) => x.isTotal);
  ok(total?.total === 319993 && r.obligations.years.at(-1) === 'Thereafter' && total.byYear.at(-1) === 148418, `obligations: ${JSON.stringify(total)}`);
  ok(total.byYear.reduce((a, b) => a + b, 0) === total.total, 'years do not sum to the total');
  ok(r.decoder.find((d) => d.key === 'principal')?.quotes.some((q) => /\$6\.2 billion/.test(q)), 'principal sentence missing');
  ok(r.redline && r.against.form === 'S-1' && r.redline.rolledCount > 5, `redline: ${JSON.stringify(r.redline && [r.redline.revisedCount, r.redline.rolledCount])}`);
  ok(r.offer.ticker === 'ANT' && r.offer.valueLow === null, `Anthropic has a symbol and no price yet: ${JSON.stringify(r.offer)}`);
  ok(/^[0-9a-f]{16}$/.test(r.hash), 'hash missing');
  console.log(`${r.company.name} ${r.filing.form} ${r.filing.filed} · net ${r.bridge.net.now} · non-cash ${r.bridge.nonCashShare}% · ${r.redline.revisedCount} revised / ${r.redline.rolledCount} rolled · ${Date.now() - t0}ms · ${r.hash}`);
  console.log('s1.js OK');
}

if (process.argv[1]?.endsWith('/s1.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
