export const config = { maxDuration: 180 };

import { rateLimit, releaseRateLimit, setRateHeaders, pendingRefunds, KINDS } from '../lib/ratelimit.js';
import { buildHindsight, pickRevenueConcept, annotateHindsight } from '../lib/hindsight.js';
import { getUserId, secretMatches } from '../lib/auth.js';
import { access } from '../lib/subscription.js';
import { endpoint } from '../lib/endpoint.js';
import { gateReport } from '../lib/gate.js';
import { cacheKey, getCachedReport, saveCachedReport } from '../lib/reportcache.js';
import { loadFacts, pickFirst, pickPeriod, sameSpan, yearAgo } from '../lib/edgarfacts.js';
import { getPeerContext } from '../lib/peers.js';
import { getFundamentals } from '../lib/fundamentals.js';
import { buildStatements } from '../lib/statements.js';
import { getInsiderActivity } from '../lib/insiders.js';
import { getFilingLanguage, languageContext } from '../lib/filinglanguage.js';
import { getSegmentTable, getEarningsRelease } from '../lib/filingdocs.js';
import { tickerIndex, submissions, filingAt, secText, archiveUrl, stripHtml } from '../lib/edgar.js';
import { fmp, finnhub, fred, alphaVantage } from '../lib/sources.js';
import { isoDay, calendarQuarter, DAY, fiscalYearEstimate } from '../lib/quarters.js';
import { getFilingDiff, diffContext } from '../lib/filingdiff.js';
import { getEightKFlags, eightKContext } from '../lib/eightk.js';
import { getFilings, filingsContext } from '../lib/filings.js';
import { getShortInterest, getPriceReaction, reactionVerdict, shortContext } from '../lib/reaction.js';
import { getPriorGuidance, settleGuidance, saidContext } from '../lib/guidance.js';
import { writeBrief } from '../lib/brief.js';
import { buildDesk } from '../lib/desk.js';
import { syncClaims, insertClaims } from '../lib/claims.js';
import { fixed, money } from '../lib/money.js';
import { TICKER_RE, yearOk } from '../lib/plans.js';

// Marks an error whose message is safe to show the user (vs. internal detail).
const clientError = (message, status = 400) => Object.assign(new Error(message), { expose: true, status });

async function getCIK(ticker) {
  const index = await tickerIndex();
  if (!index) throw new Error('EDGAR ticker index unavailable');
  const entry = index.get(ticker.toUpperCase());
  if (!entry) throw clientError(`"${ticker.toUpperCase()}" not found in SEC EDGAR. Only US-listed companies are supported.`, 404);
  return entry;
}

// Returns the matching filing AND the raw `recent` index it came from — the
// insider slice reads Form 4 / SC 13D-G rows out of the same payload rather than
// fetching submissions a second time.
async function findFiling(cik, quarter, year) {
  const recent = await submissions(cik);
  if (!recent) throw new Error(`EDGAR submissions unavailable for CIK ${cik}`);
  for (let i = 0; i < recent.form.length; i++) {
    // A 10-K is the filing for whichever calendar quarter the fiscal year ends
    // in — Microsoft's June quarter is a 10-K.
    if (!['10-Q', '10-K'].includes(recent.form[i])) continue;
    const q = calendarQuarter(recent.reportDate[i]);
    if (q.quarter === quarter && q.year === year) {
      return { filing: filingAt(recent, i), recent };
    }
  }
  throw clientError(`No ${quarter} ${year} SEC filing found. The report may not be filed yet, or the company has a non-standard fiscal quarter.`, 404);
}

// ─── FMP: analyst estimates, price targets, grades ────────────────────────────
// These are FULL-YEAR estimates, not next-quarter. period=quarter is a premium
// parameter on this plan (402), and an annual revenue figure printed under a
// "next quarter" label would be off by roughly 4x — so the label travels with
// the data and every consumer says "FY". Switch back to period=quarter, and
// rename the fields with it, if the plan is ever upgraded.
async function getAnalystEstimates(ticker, periodEnd) {
  const data = await fmp('analyst-estimates', { symbol: ticker, period: 'annual', limit: 10 });
  const next = fiscalYearEstimate(data, periodEnd);
  if (!next) return null;
  return {
    revAvg:  next.revenueAvg ?? null,
    revLow:  next.revenueLow ?? null,
    revHigh: next.revenueHigh ?? null,
    epsAvg:  next.epsAvg ?? null,
    date:    next.date,
  };
}

async function getPriceTarget(ticker) {
  const data = await fmp('price-target-consensus', { symbol: ticker });
  if (!data?.length) return null;
  const d = data[0];
  return { low: d.targetLow, high: d.targetHigh, median: d.targetMedian, consensus: d.targetConsensus };
}

// `upgrades-downgrades` is 404 on /stable; `grades` is the replacement and
// carries the same fields, except the date is `date` rather than publishedDate.
async function getGrades(ticker) {
  const data = await fmp('grades', { symbol: ticker, limit: 3 });
  if (!Array.isArray(data)) return [];
  return data.slice(0, 3).map(d => ({ from: d.previousGrade, to: d.newGrade, firm: d.gradingCompany, action: d.action, date: d.date }));
}

// ─── Finnhub: earnings surprise history ───────────────────────────────────────
async function getEarningsSurprises(ticker) {
  const data = await finnhub('stock/earnings', { symbol: ticker });
  if (!Array.isArray(data) || !data.length) return null;
  const recent = data.slice(0, 4);
  const valid  = recent.filter(d => d.actual != null && d.estimate != null);
  const beats  = valid.filter(d => d.actual > d.estimate).length;
  // `recent` (four) feeds the desk's beat count; `history` (eight) feeds the
  // Hindsight tooltip, which covers six quarters.
  const history = data.slice(0, 8).filter(d => d.period && (d.actual != null || d.estimate != null));
  return { beatCount: beats, total: valid.length, recent: valid, history };
}

// ─── Alpha Vantage: real news + sentiment (25 req/day limit) ──────────────────
async function getNewsSentiment(ticker) {
  const data = await alphaVantage('NEWS_SENTIMENT', { tickers: ticker, limit: 8, sort: 'LATEST' });
  if (!Array.isArray(data?.feed) || !data.feed.length) return null; // quota hit or no coverage returns no `feed` key

  const headlines = data.feed.slice(0, 5).map(item => {
    const ts = item.ticker_sentiment?.find(t => t.ticker === ticker);
    const score = ts ? parseFloat(ts.ticker_sentiment_score) : parseFloat(item.overall_sentiment_score);
    const sentiment = score > 0.15 ? 'positive' : score < -0.15 ? 'negative' : 'mixed';
    // The URL is what makes a headline checkable. The renderer already links
    // it when present; without it the reader has to take our word for it.
    return { text: item.title, source: item.source, sentiment, url: item.url || null };
  });

  const avg = data.feed.reduce((s, i) => s + (parseFloat(i.overall_sentiment_score) || 0), 0) / data.feed.length;
  const overall = avg > 0.15 ? 'Positive' : avg < -0.15 ? 'Cautious' : 'Mixed';
  return { headlines, overall };
}

// Alpha Vantage allows 25 calls a day and then returns no `feed` key, which
// used to mean the news section simply vanished — or, before the prompt fix,
// that invented headlines carrying real mastheads shipped in its place.
// Finnhub's company-news is on the key this pipeline already holds, so the
// fallback costs nothing new. It carries no sentiment score, so `overall`
// stays with whatever produced it and each headline renders neutral.
async function getFinnhubNews(ticker, filingDate) {
  const to = new Date(filingDate);
  const data = await finnhub('company-news', { symbol: ticker, from: isoDay(new Date(to.getTime() - 21 * DAY)), to: isoDay(to) });
  if (!Array.isArray(data) || !data.length) return null;
  const headlines = data
    .filter((n) => n.headline && n.source)
    .slice(0, 5)
    .map((n) => ({ text: n.headline, source: n.source, sentiment: 'mixed', url: n.url || null }));
  return headlines.length ? { headlines, overall: null } : null;
}

// ─── FRED: macro snapshot (cached 24h, ticker-independent) ────────────────────
let _macroCache = null, _macroTime = 0;
async function getMacroSnapshot() {
  if (_macroCache && Date.now() - _macroTime < DAY) return _macroCache;
  const [cpi, ff, ur] = await Promise.all(['CPIAUCSL', 'FEDFUNDS', 'UNRATE'].map((id) => fred(id, { limit: 13 })));
  if (!cpi && !ff && !ur) return null;
  let cpiYoY = null;
  if (cpi?.length >= 13) {
    const latest = parseFloat(cpi[0].value), prior = parseFloat(cpi[12].value);
    if (!isNaN(latest) && !isNaN(prior)) cpiYoY = ((latest / prior - 1) * 100).toFixed(1);
  }
  _macroCache = {
    cpiYoY,
    fedFunds:     ff?.[0]?.value ? parseFloat(ff[0].value).toFixed(2) : null,
    unemployment: ur?.[0]?.value ? parseFloat(ur[0].value).toFixed(1) : null,
  };
  _macroTime = Date.now();
  return _macroCache;
}


function getFinancials(loaded, date) {
  const pd = yearAgo(date);

  const rev    = pickPeriod(loaded.revenue, date);
  const gross  = pickPeriod(loaded.gross, date);
  const op     = pickPeriod(loaded.op, date) || pickPeriod(loaded.pretax, date);
  const opIsPretax = !pickPeriod(loaded.op, date) && !!op;
  const net    = pickPeriod(loaded.net, date);
  const eps    = pickPeriod(loaded.eps, date);
  const cash   = pickFirst(loaded.cash, date, 'instant');
  const ocf    = pickPeriod(loaded.ocf, date);
  const capex  = pickPeriod(loaded.capex, date);

  // Year-ago comparisons match the SAME period shape. A quarter is never
  // compared to a nine-month figure, which is how the old code produced
  // "+184% YoY" on a company whose revenue barely moved.
  const yoyOf = (concepts, hit) => hit ? pickFirst(concepts, pd, hit.kind) : null;
  const revP = yoyOf(loaded.revenue, rev);
  const epsP = yoyOf(loaded.eps, eps);
  const opP  = yoyOf(opIsPretax ? loaded.pretax : loaded.op, op);
  const grossP = yoyOf(loaded.gross, gross);
  const cashP = cash ? pickFirst(loaded.cash, pd, 'instant', 10) : null;
  const ocfP = yoyOf(loaded.ocf, ocf), capexP = yoyOf(loaded.capex, capex);
  const grossDerived = !!loaded.gross?.[0]?.derived;
  const cost = grossDerived ? pickPeriod(loaded.costOfRevenue, date) : null;

  // ⚠️ Scale to the figure, not to a house style. Formatting everything in
  // billions printed Peloton's $12.6M prior-year operating income as "$0.01B",
  // and a model then correctly computed a 1.7% margin from it — the real figure
  // gives 2.15%. Two decimal places in billions is a 10x error bar on anything
  // under $100M, which is most line items for most companies on this platform.
  const fmt = (v) => money(v) ?? 'N/A';
  const B    = (f) => fmt(f?.val ?? null);
  // Sign before the dollar, as money() does: -$1.27, never $-1.27.
  const eFmt = (f) => f?.val != null ? `${f.val < 0 ? '-' : ''}$${Math.abs(f.val).toFixed(2)}` : 'N/A';
  const ratio = (a, b) => sameSpan(a, b) && b.val ? `${((a.val / b.val) * 100).toFixed(1)}%` : 'N/A';
  const yoy  = (a, b) => a?.val != null && b?.val != null && b.val !== 0
    ? `${a.val > b.val ? '+' : ''}${(((a.val - b.val) / Math.abs(b.val)) * 100).toFixed(1)}% YoY` : null;
  // A margin's change is the difference in margin points. The growth rate of
  // operating income is a different number and must not sit in this column.
  const marginPts = (profit, base, priorProfit, priorBase) => {
    if (!sameSpan(profit, base) || !sameSpan(priorProfit, priorBase) || !base.val || !priorBase.val) return null;
    const d = (profit.val / base.val - priorProfit.val / priorBase.val) * 100;
    return { change: `${d > 0 ? '+' : ''}${d.toFixed(1)} pts`, positive: d >= 0 };
  };
  // Short form for the table's sub-label; the prompt gets the full sentence.
  const span = (f) => f ? f.periodLabel.replace(/ ended .*/, '').replace('as of', 'balance') : null;

  const fcf = sameSpan(ocf, capex) ? { val: ocf.val - capex.val, kind: ocf.kind, end: ocf.end, periodLabel: ocf.periodLabel } : null;
  const opChg = marginPts(op, rev, opP, revP);
  const grossChg = marginPts(gross, rev, grossP, revP);
  const fcfP = fcf && sameSpan(ocfP, capexP) && ocfP.kind === fcf.kind ? { val: ocfP.val - capexP.val } : null;
  // A percentage change across a sign flip or between two outflows reads wrong
  // (-$9.7B to -$35.0B is "+259%"), so FCF states the year-ago figure instead.
  const fcfChg = fcfP ? { change: `from ${fmt(fcfP.val)}`, positive: fcf.val >= fcfP.val } : null;

  const line = (name, f, extra = '') =>
    f ? `${name} (${f.periodLabel}): ${f.val != null && Math.abs(f.val) > 1000 ? fmt(f.val) : eFmt(f)}${extra}`
      : `${name}: not reported under a standard XBRL tag in this filing`;

  // Cumulative figures, stated separately and never blended with the quarter.
  // Year to date means a longer span ending on the SAME day as the quarter. In a
  // fiscal Q1 (Microsoft, Sep 30) there is none, and the nearest "cumulative"
  // fact is the prior fiscal year ended Jun 30, which was mislabelled as YTD.
  const ytdHit = rev?.kind === 'quarterly' ? pickPeriod(loaded.revenue, date, ['ytd9', 'half', 'annual']) : null;
  const ytd = ytdHit && ytdHit.end === rev.end ? ytdHit : null;

  return {
    // The three statements and the eight-quarter trend (lib/statements.js),
    // from the same facts. buildPrompt prints them; the report stores them.
    statements: buildStatements(loaded, date),
    table: {
      revenue:     { label: 'Revenue',        value: B(rev),   note: span(rev),  change: yoy(rev, revP), positive: rev && revP ? rev.val > revP.val : null },
      grossMargin: { label: 'Gross Margin',   value: ratio(gross, rev), note: span(gross), change: grossChg?.change ?? null, positive: grossChg?.positive ?? null },
      opMargin:    { label: opIsPretax ? 'Pretax Margin' : 'Op. Margin', value: ratio(op, rev), note: span(op), change: opChg?.change ?? null, positive: opChg?.positive ?? null },
      // A loss on either side makes a percentage meaningless (-$0.22 to -$1.27
      // printed "-477.3%"), so the year-ago figure is stated instead.
      eps:         { label: 'EPS (Diluted)',  value: eFmt(eps), note: span(eps), change: eps && epsP && (eps.val < 0 || epsP.val < 0) ? `from ${eFmt(epsP)}` : yoy(eps, epsP), positive: eps && epsP ? eps.val > epsP.val : null },
      cash:        { label: 'Cash & Equiv.',  value: B(cash),  note: span(cash), change: yoy(cash, cashP), positive: cash && cashP ? cash.val > cashP.val : null },
      fcf:         { label: 'Free Cash Flow', value: B(fcf),   note: span(fcf),  change: fcfChg?.change ?? null, positive: fcfChg?.positive ?? null },
    },
    context: [
      `EVERY FIGURE BELOW CARRIES THE PERIOD IT COVERS. Do not compare figures across different periods.`,
      line('Revenue', rev) + (revP ? ` — prior year (${revP.periodLabel}): ${fmt(revP.val)}, ${yoy(rev, revP)}` : ' — no comparable year-ago figure'),
      ytd ? line('Revenue, cumulative year to date', ytd) + ' — this is a DIFFERENT, LONGER period than the quarterly revenue above' : null,
      grossDerived && cost ? line('Cost of Revenue', cost) : null,
      line(grossDerived ? 'Gross Profit (revenue less cost of revenue; the filing prints no gross profit line)' : 'Gross Profit', gross)
        + (sameSpan(gross, rev) ? ` — gross margin ${ratio(gross, rev)}` : '') + (grossChg ? `, ${grossChg.change} from a year earlier` : ''),
      line(opIsPretax ? 'Pretax Income' : 'Operating Income', op) + (sameSpan(op, rev) ? ` — ${opIsPretax ? 'pretax' : 'operating'} margin ${ratio(op, rev)}` : '') + (opP ? `, prior year ${fmt(opP.val)} (${yoy(op, opP)})` : ''),
      opIsPretax ? 'This filer does not tag an operating income line; the figure above is pretax income. Do not call it operating income.' : null,
      line('Net Income', net),
      eps ? `EPS, diluted (${eps.periodLabel}): ${eFmt(eps)}${epsP ? ` — prior year ${eFmt(epsP)}${eps.val < 0 || epsP.val < 0 ? '' : `, ${yoy(eps, epsP)}`}` : ''}` : 'EPS: not reported under a standard XBRL tag in this filing',
      line('Cash and equivalents', cash),
      line('Operating Cash Flow', ocf),
      line('Capital Expenditure', capex),
      fcf ? line('Free Cash Flow (operating cash flow less capex, same period)', fcf) + (fcfP ? ` — same period a year earlier: ${fmt(fcfP.val)}` : '') : 'Free Cash Flow: cannot be computed — operating cash flow and capex do not cover the same period in this filing',
    ].filter(Boolean).join('\n'),
  };
}

// ─── Filing text (MD&A) ───────────────────────────────────────────────────────
//
// ⚠️ Anchoring on the first "Item 2 — Management's Discussion" heading finds the
// TABLE OF CONTENTS, every time, because that is where the phrase first appears.
// Checked against three filings and it had never once found the real section:
// Microsoft and JPMorgan got 11,000 characters of contents page and financial
// statements, Intel got 1,497 characters of page-number index followed by the
// signature block — the "1,499-char MD&A" the model was then blamed for padding.
// Intel is also why this does not simply take the LAST match: its Item 2 is a
// pointer table ("Results of operations .... Pages 29-42") and the prose sits
// earlier under its own headings with no Item 2 above it.
//
// So: collect every plausible start and score what FOLLOWS each one. A contents
// page is short tokens, dots and page numbers; MD&A is sentences.
const MDA_ANCHORS = [
  /ITEM\s*[27][\s.:—-]*\s*MANAGEMENT[’'\s]*S?\s*DISCUSSION/gi,
  /\bMANAGEMENT[’'\s]*S?\s*DISCUSSION AND ANALYSIS\b/gi,
  /\bRESULTS OF OPERATIONS\b/gi,
  /\bLIQUIDITY AND CAPITAL RESOURCES\b/gi,
];

// Prose density alone is not enough — it ranks Item 1A Risk Factors and the
// accounting-policy notes just as highly as MD&A, and on Microsoft and JPMorgan
// it picked exactly those. What separates MD&A from every other well-written
// section of a filing is that MD&A EXPLAINS MOVEMENTS: it is saturated with
// "increased", "compared to", "primarily driven by", "for the three months
// ended". A risk factor never says any of that.
const MDA_VOICE = /\b(increase[ds]?|decrease[ds]?|declin(e|ed|ing)|grew|compared (to|with)|primarily (due|driven|attributable)|year[- ]over[- ]year|for the (three|six|nine) months ended|offset by|partially offset|as a percentage of (net )?revenue)\b/gi;

function proseScore(window) {
  if (window.length < 500) return 0;
  const letters = (window.match(/[A-Za-z]/g) || []).length;
  const digits = (window.match(/\d/g) || []).length;
  // Sentence endings are the other half of the contents-page signal: a table of
  // contents has almost none, and a stripped financial statement has none either.
  const stops = (window.match(/[a-z]{3}[.]\s+[A-Z]/g) || []).length;
  const voice = (window.match(MDA_VOICE) || []).length;
  return letters / window.length - digits / window.length
    + Math.min(stops, 25) / 100
    + Math.min(voice, 20) / 20;   // dominant term: this is what makes it MD&A
}

export function extractMDA(text, limit = 9000) {
  const starts = [];
  for (const re of MDA_ANCHORS) {
    for (const m of text.matchAll(re)) {
      starts.push(m.index);
      if (starts.length > 80) break; // ponytail: these headings repeat per segment in big filings
    }
  }
  if (!starts.length) return text.slice(0, 7000);

  // Score a wide window: MD&A opens with an overview paragraph before it starts
  // explaining movements, so 2,500 characters can miss the signal entirely.
  const best = starts
    .map((i) => ({ i, score: proseScore(text.slice(i, i + 6000)) }))
    .sort((a, b) => b.score - a.score)[0];

  // Stop at the next Item boundary, so the extract doesn't run on into the
  // financial statements.
  const stop = text.slice(best.i + 800).search(/ITEM\s*[3478][\s.:—-]+(QUANTITATIVE|CONTROLS|LEGAL|FINANCIAL STATEMENTS)/i);
  const end = stop >= 0 ? best.i + 800 + stop : text.length;
  const first = text.slice(best.i, Math.min(best.i + limit, end));

  // The overview alone stops before the line-by-line explanation: Tesla's ran
  // out at 11,000 characters, still in "Opportunities and Uncertainties". Add the
  // Results of Operations section when the first window did not reach it. The
  // phrase also turns up in risk prose ("could harm our results of
  // operations"), so the one that explains movements wins.
  const results = [...text.matchAll(/\bRESULTS OF OPERATIONS\b/gi)]
    .map((m) => m.index)
    // A real section runs on; a cross-reference ("see Results of Operations in
    // our Annual Report", NVIDIA) sits near the end of MD&A.
    .filter((i) => i >= best.i + first.length && i < end - 1500)
    .map((i) => ({ i, score: proseScore(text.slice(i, Math.min(i + 6000, end))) }))
    .sort((a, b) => b.score - a.score)[0];
  return results
    ? `${first}\n[…]\n${text.slice(results.i, Math.min(results.i + limit, end))}`
    : first;
}

async function getMDA(cik, filing) {
  const html = await secText(archiveUrl(cik, filing.accNum, filing.doc), { ms: 12_000, accept: 'text/html' });
  return html ? extractMDA(stripHtml(html)) : 'Filing text unavailable.';
}

// Pipeline internals, exported for the off-pipeline comparison harness
// (scripts that assemble the same grounded context and call the model
// directly, bypassing rate limits and the cache on purpose).
export { getCIK, findFiling, getFinancials, getMDA };

// Briefs cached before the fundamentals or statements sections existed get
// them on their next read. All of it is free (EDGAR + one Yahoo close), so it
// is done here rather than by a cache-version bump, which would re-run the
// paid model on every brief to add sections that do not involve the model.
// ⚠️ CACHE_VERSION 7 put the statements into the prompt as well, so v6 rows
// are misses and this path no longer reaches them; it still fills any v7 row
// whose statements failed at generation time. Drop the bump and it serves v6.
// Best-effort and bounded: on any failure or timeout the reader gets the brief
// as it was. Only what succeeded is written back: a brief whose quote failed,
// or whose statements came back empty, is left for a later read to fill.
async function backfillMeasured(report, key) {
  const needF = report.fundamentals === undefined, needS = report.statements === undefined;
  if ((!needF && !needS) || !report.ticker) return report;
  try {
    const work = (async () => {
      const { cik } = await getCIK(report.ticker);
      const { filing } = await findFiling(cik, report.quarter, report.year);
      const loaded = await loadFacts(cik);
      return {
        ...(needS ? { statements: buildStatements(loaded, filing.date) } : {}),
        ...(needF ? { fundamentals: await getFundamentals(loaded, report.ticker, filing) } : {}),
      };
    })();
    const got = await Promise.race([work, new Promise((r) => setTimeout(() => r(undefined), 6000))]);
    if (got === undefined) return report;
    const keep = {
      ...(needF && (got.fundamentals?.asOf || got.fundamentals === null) ? { fundamentals: got.fundamentals } : {}),
      ...(needS && got.statements ? { statements: got.statements } : {}),
    };
    if (Object.keys(keep).length) await saveCachedReport(key, { ...report, ...keep });
    return { ...report, ...got };
  } catch (err) {
    console.warn('[measured] backfill', key, err.message);
    return report;
  }
}

// ─── Handler ──────────────────────────────────────────────────────────────────
// No storage rate limit: this endpoint charges its own buckets below, after validation.
const FAIL = 'Unable to generate this report right now. Please try again later.';

// Model output, so keep only the three text fields the renderer shows, as
// short strings. A url is kept only when it points at SEC's own site; the
// prompt never asks for one, so anything else is the model's invention.
const SEC_URL = /^https:\/\/(www\.)?sec\.gov\//;
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
function cleanDeepDiveRecs(recs) {
  if (!Array.isArray(recs)) return [];
  return recs.slice(0, 8).filter((r) => r && typeof r === 'object').map((r) => {
    const out = { form: str(r.form, 20), section: str(r.section, 200), reason: str(r.reason, 400) };
    if (typeof r.url === 'string' && SEC_URL.test(r.url)) out.url = r.url;
    return out;
  });
}

export default endpoint({ name: 'generate-report', methods: ['POST'], limit: null, fail: FAIL }, async (req, res) => {

  // Validate the trust boundary before anything touches an upstream URL —
  // ticker is interpolated into third-party API paths, so shape it here.
  const { ticker, quarter, year, cachedOnly } = req.body || {};
  const t = String(ticker || '').toUpperCase().trim();
  const yr = parseInt(year);
  if (!TICKER_RE.test(t)) return res.status(400).json({ error: 'Invalid ticker symbol.' });
  if (!['Q1', 'Q2', 'Q3', 'Q4'].includes(quarter)) return res.status(400).json({ error: 'Quarter must be Q1–Q4.' });
  if (!yearOk(yr)) return res.status(400).json({ error: 'Year out of range.' });

  const key = cacheKey(t, quarter, yr);

  // A cached brief costs nothing to serve, so it stays open to anyone — that is
  // what makes the Top Five readable without an account.
  const cached = await getCachedReport(key);
  if (cached) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(gateReport(await backfillMeasured(cached, key), (await access(await getUserId(req))).full));
  }

  // Opening a /brief/… URL sets this. Reaching a brief by link must never
  // generate one: the reader did not ask for a brief to be built, and for a
  // signed-in reader it would silently spend a quarter's allowance on someone
  // else's link. Not-cached is a 404 the client turns into "we haven't built
  // this one yet — generate it?", which puts the choice back where it belongs.
  if (cachedOnly) return res.status(404).json({ error: 'No brief has been built for this quarter yet.' });

  if (!process.env.ANTHROPIC_API_KEY) return res.status(503).json({ error: 'ANTHROPIC_API_KEY not configured on this deployment.' });

  // Generating costs real money (EDGAR is free, Claude and the data APIs are
  // not), so it requires an account. An anonymous caller could otherwise burn
  // the bill from a loop and reset the per-IP cap with a new proxy for each
  // run. Reading is still open: the Top Five and any cached brief need no
  // account at all. Accounts are free and passwordless, so this is a speed
  // bump for a person and a wall for a script.
  const userId = await getUserId(req);

  // The nightly watchlist cron calls this endpoint as a system caller: no
  // account, no per-user quota, but still subject to the global spend ceiling.
  const cronHeader = req.headers['x-cron-secret'];
  const isCron = secretMatches(Array.isArray(cronHeader) ? cronHeader[0] : cronHeader, process.env.CRON_SECRET);

  const { pro, full: fullView } = await access(userId);

  // What this request has been charged for, so a later failure can hand it back.
  // rateLimit() increments on call, so once these are set the caller has paid;
  // the catch below refunds them unless generation actually returned a report.
  let charged = null;        // { kind, identity } for the per-caller cap
  let globalCharged = false; // the deployment-wide spend ceiling
  let anonGlobal = false;    // the anonymous share of that ceiling
  let spent = false;         // paid data APIs or the model have been called

  // Hands back everything charged so far. Used by both exits that can happen
  // after the gate: the per-caller denials below (which return, and so never
  // reach the catch) and the catch itself.
  const refund = async () => {
    for (const r of pendingRefunds(charged, globalCharged, { anonGlobal, spent })) {
      await releaseRateLimit(req, r.kind, r.identity);
    }
    charged = null;
    globalCharged = false;
    anonGlobal = false;
  };

  // EDGAR lookups below run before the cost gate, so they get their own
  // per-caller bound (never refunded: the lookup happened either way).
  if (!isCron) {
    const lookupRl = await rateLimit(req, 'lookup', userId ? `user:${userId}` : undefined);
    if (!lookupRl.ok) return res.status(429).json({ error: 'Too many requests. Please try again tomorrow.' });
  }

  try {

    // 1. CIK
    const { cik, name: companyName } = await getCIK(t);

    // 2. Filing (plus the submissions index, reused by the insider slice)
    const { filing, recent } = await findFiling(cik, quarter, yr);

    // ── Cost/abuse gate ──────────────────────────────────────────────────────
    // Everything above (EDGAR) is free and un-keyed. Everything below (the paid
    // data APIs and Claude) costs money, so both guards sit right here — after
    // the filing is confirmed to exist, so a typo'd ticker or an unfiled quarter
    // (the common failures) never burns anyone's quota.

    // 1. Deployment-wide daily ceiling. The per-caller caps below each bound one
    // caller; nothing bounds the bill, because rotating IPs reset the free cap
    // for the price of a proxy. Checked first so a request refused here doesn't
    // silently consume someone's quarterly quota, and it fails closed: if the
    // limiter is unreachable we decline to spend rather than spend blind.
    // Anonymous visitors first spend their own share of the ceiling, so they
    // cannot use up the whole day for paying users.
    if (!userId && !isCron) {
      const anonRl = await rateLimit(req, 'global_anon', 'all');
      anonGlobal = true;
      if (!anonRl.ok) {
        await refund();
        return res.status(401).json({
          error: `Free looks are used up for today. Create an account — one email, no password — for ${KINDS.report.limit()} briefs a quarter.`,
          needsAuth: true,
        });
      }
    }
    const globalRl = await rateLimit(req, 'global', 'all');
    if (!globalRl.ok) {
      if (anonGlobal) { await releaseRateLimit(req, 'global_anon', 'all'); anonGlobal = false; }
      console.error('[generate-report] global daily cap hit or unavailable — refusing to spend', globalRl);
      return res.status(503).json({ error: 'Report generation is paused for today. Please try again tomorrow.' });
    }
    globalCharged = true;

    // 2. Per-caller cap. Both tiers are capped, Pro just far higher (fair use).
    // Pro is keyed on the verified user id rather than the IP, so the cap
    // follows the account instead of resetting on a new network.
    // Signed-in tiers key on the verified user id, so a cap can't be reset by
    // changing network. A visitor with no account gets exactly one brief,
    // keyed on the IP — the only identifier a new tab, a fresh incognito
    // window or cleared storage cannot change. The cron runs uncapped here and
    // is bounded by the global ceiling above plus its own per-run limit.
    const rl = isCron
      ? { ok: true, disabled: true }
      : pro    ? await rateLimit(req, 'report_pro', userId)
      : userId ? await rateLimit(req, 'report', userId)
      :          await rateLimit(req, 'anon');
    setRateHeaders(res, rl, !rl.ok);
    // From here on the caller has been charged. Anything that throws below must
    // hand the unit back — see the catch at the end of the handler.
    charged = isCron ? null
      : pro    ? { kind: 'report_pro', identity: userId }
      : userId ? { kind: 'report', identity: userId }
      :          { kind: 'anon' };
    if (!rl.ok) {
      // Denied, but both buckets were charged getting here — the cap check
      // increments even when it says no. These three exits `return` rather than
      // throw, so the catch's refund never runs and every retry by a capped
      // user would burn a unit of the shared daily ceiling for nothing.
      await refund();
      if (pro) {
        const resetOn = rl.reset ? new Date(rl.reset).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'soon';
        return res.status(429).json({
          error: `You've hit the ${rl.limit}-reports-per-quarter fair-use limit. It resets on ${resetOn}.`,
          fairUse: true,
          reset: rl.reset,
        });
      }
      if (!userId) {
        return res.status(401).json({
          error: `That was your free look. Create an account — one email, no password — for ${KINDS.report.limit()} briefs a quarter.`,
          needsAuth: true,
        });
      }
      return res.status(429).json({ error: `Free-tier quarterly limit reached (${rl.limit} reports). Upgrade to Pro for ${KINDS.report_pro.limit()} reports a quarter.` });
    }

    // 3. Everything fetchable in parallel: EDGAR financials/MD&A + FMP + Finnhub + AlphaVantage + FRED
    // Hindsight reuses the revenue concept rather than re-walking EDGAR, and
    // reuses any grade we already issued for an earlier quarter.
    const loaded = await loadFacts(cik);
    // NOT `a || b`. A filer that changed tags mid-life still reports the old
    // one, empty — NVDA's ...ExcludingAssessedTax stops at 2020, `Revenues`
    // runs to today, and picking the first tag that EXISTED put six 2018
    // quarters under Hindsight's "last six quarters" heading while the
    // financials table above read the current figure off the same filing.
    // pickRevenueConcept() takes the tag with the newest quarterly fact.
    const revConcept = pickRevenueConcept(...loaded.revenue);

    // From here the paid data APIs and the model run; see pendingRefunds.
    spent = true;
    const workStarted = Date.now();
    // The release is awaited twice: by the brief, and by the price reaction,
    // which needs its date.
    const releaseP = getEarningsRelease(cik, recent, filing.filed || filing.date).catch(() => null);
    const [financials, mdaText, segmentTable, release, analystEst, priceTarget, grades, surprises, news, macro, hindsight, peers, insiders, language, filingDiff, eightK, filings, shortInterest, priorGuidance, priceMove, fundamentals] = await Promise.all([
      getFinancials(loaded, filing.date),
      getMDA(cik, filing),
      // The filer's own segment note and its own earnings release. Both were
      // sitting inside filings the pipeline had already located, and their
      // absence is what every fabricated segment table and every invented
      // guidance range in the audited corpus was filling in for.
      getSegmentTable(cik, filing.accNum).catch(() => null),
      releaseP,
      getAnalystEstimates(t, filing.date),
      getPriceTarget(t),
      getGrades(t),
      getEarningsSurprises(t),
      getNewsSentiment(t),
      getMacroSnapshot(),
      // The grade lives at scorecard.total — a cached brief has no top-level
      // `score` (normalizeReport() adds one, but only in the browser, long
      // after this), so reading r.score alone left every Hindsight row blank.
      // Read-side fix on purpose: the cache is shared and already holds
      // thousands of briefs written without the field.
      // anyVersion: a stored grade is a judgment about that quarter — a cache
      // schema bump does not invalidate it, so Hindsight reads old rows too.
      buildHindsight(revConcept, t, (k) => getCachedReport(k, { anyVersion: true }).then((r) => (r ? { score: r.scorecard?.total ?? r.score ?? null } : null))).catch(() => []),
      // Three free EDGAR slices. Like every other supplementary source they
      // degrade to null rather than failing the brief.
      getPeerContext(cik, quarter, yr).catch(() => null),
      getInsiderActivity(cik, recent, filing.date).catch(() => null),
      getFilingLanguage(cik, filing.date).catch(() => null),
      // What changed: free EDGAR and FINRA slices, measured like the three
      // above and degrading to null the same way.
      getFilingDiff(cik, recent, filing).catch(() => null),
      getEightKFlags(cik, recent, filing.date).catch(() => null),
      // Everything else filed around the quarter: material agreements, new
      // debt, offerings, merger and tender documents, late or amended
      // reports, 13D/13G stakes. Listed from the same payload; the telling
      // 8-K items are read and quoted (lib/filings.js).
      getFilings(cik, recent, filing.date, { skip: [filing.accNum] }).catch(() => null),
      getShortInterest(t, filing.date).catch(() => null),
      getPriorGuidance(cik, recent, filing).catch(() => null),
      releaseP.then((r) => (r ? getPriceReaction(t, r.date) : null)).catch(() => null),
      // Multiples and balance-sheet ratios: measured, and kept OUT of the
      // prompt (a multiple beside a grade reads as a call on the stock).
      getFundamentals(loaded, t, filing).catch(() => null),
    ]);

    // The desk is arithmetic over facts this request already fetched. Settlement
    // uses the same prints, so a miss lands in the ceilings before the model
    // writes. The cron reaches this by POSTing here; a cache hit never does.
    const deskBase = {
      surprises, analystEst, loaded,
      date: filing.date, hasRelease: !!release,
    };
    let settled = [];
    try { settled = await syncClaims(t, quarter, yr, buildDesk(deskBase).latest); }
    catch (err) { console.warn('[claims] sync', err.message); }
    const desk = buildDesk({ ...deskBase, settled });
    const saidVsDid = settleGuidance(priorGuidance, desk.latest);

    // Finnhub news is the Alpha Vantage miss fallback only. Calling both in
    // parallel burned a company-news request on every healthy AV day for
    // headlines that were thrown away. Keep the "real or absent" rule —
    // still never invent headlines when both sources are empty.
    const fallbackNews = news?.headlines?.length
      ? null
      : await getFinnhubNews(t, filing.date).catch(() => null);

    // 4. Build real, non-AI-generated analyst snapshot
    const analystSnapshot = (analystEst || priceTarget || surprises || grades.length) ? {
      priceTarget: priceTarget ? {
        low:    priceTarget.low    != null ? `$${priceTarget.low.toFixed(2)}`    : null,
        median: priceTarget.median != null ? `$${priceTarget.median.toFixed(2)}` : null,
        high:   priceTarget.high   != null ? `$${priceTarget.high.toFixed(2)}`   : null,
      } : null,
      fyRevEstimate: analystEst?.revAvg != null ? money(analystEst.revAvg) : null,
      fyEpsEstimate: analystEst?.epsAvg != null ? `$${analystEst.epsAvg.toFixed(2)}` : null,
      fyEstimateDate: analystEst?.date || null,
      beatHistory:      desk.beatLabel,
      recentGrades:     grades,
    } : null;

    // 5. Context block for Claude
    // The price target stays on the snapshot the reader sees. It does not enter
    // the prompt: a target next to no spot price becomes a pitch, and Rule 9
    // forbids one. A beat count that did not align to a GAAP EPS fact is
    // withheld rather than printed.
    const extraContext = [
      analystEst?.revAvg != null ? `Analyst consensus FULL-YEAR estimate (fiscal year ending ${analystEst.date}), not a quarterly figure: Revenue ~${money(analystEst.revAvg)}${analystEst.epsAvg != null ? `, EPS ~$${analystEst.epsAvg.toFixed(2)}` : ''}. Do not describe it as a next-quarter estimate.` : null,
      desk.beatLabel ? `Street versus GAAP: ${desk.beatLabel}. An adjusted beat is not a GAAP beat.` : null,
      grades.length ? `Recent analyst rating changes: ${grades.map(g => `${g.firm}: ${g.from}→${g.to}`).join('; ')}` : null,
      macro?.cpiYoY ? `Macro backdrop: CPI YoY ${macro.cpiYoY}%, Fed Funds Rate ${macro.fedFunds}%, Unemployment ${macro.unemployment}%` : null,
      peers ? `Standing against every US filer that reported ${peers.period} (SEC XBRL frames): ${peers.metrics.map(m => `${m.label} ${m.value}, ${m.percentile}th percentile of ${m.universe} filers (median ${m.median})`).join('; ')}` : null,
      insiders?.openMarket ? `Insider open-market activity in the quarter (SEC Form 4, excludes grants, option exercises and tax withholding): ${insiders.openMarket.buys} purchases totalling ${insiders.openMarket.buyValue}, ${insiders.openMarket.sells} sales totalling ${insiders.openMarket.sellValue}, net ${insiders.openMarket.net}.${insiders.topActors.length ? ` Largest: ${insiders.topActors.map(a => `${a.name} (${a.role}) ${a.action} ${a.value}`).join('; ')}.` : ''}` : null,
      insiders?.majorHolderFilings ? `${insiders.majorHolderFilings} Schedule 13D/13G filing(s) by >5% holders in the window.` : null,
      languageContext(language),
      eightKContext(eightK),
      filingsContext(filings),
      diffContext(filingDiff),
      shortContext(shortInterest),
      saidContext(saidVsDid),
      // The price move stays out of the prompt on purpose: it is shown beside
      // the grade to test it, so the grade must not have seen it.
    ].filter(Boolean).join('\n');

    // 6. Claude generation, then the failsafe (lib/brief.js).
    const docs = { segmentTable, release, desk };
    const { ai, claims } = await writeBrief(
      { ticker: t, quarter, year: yr, company: companyName, form: filing.form, financials, mdaText, extraContext, docs },
      workStarted,
    );

    // 7. Headlines are real or they are absent — never generated.
    //
    // This used to be an override: Claude was asked for "4-5 realistic
    // headlines" and real Alpha Vantage ones replaced them WHEN AVAILABLE.
    // Alpha Vantage allows 25 calls a day and degrades to null like every other
    // keyed source, so on any day it was down or spent, invented headlines
    // shipped to the reader carrying invented attributions — "Bloomberg" on a
    // sentence no one at Bloomberg wrote. The prompt no longer asks for them;
    // this strips any a future model volunteers anyway. The renderer drops the
    // section when the array is empty, which is the honest outcome.
    const realNews = news?.headlines?.length ? news : fallbackNews;
    ai.newsSentiment = realNews?.headlines?.length
      ? { overall: realNews.overall ?? ai.newsSentiment?.overall ?? 'Mixed', headlines: realNews.headlines }
      : { ...ai.newsSentiment, headlines: [] };

    // 8. Respond
    const report = {
      ...ai,
      // Identity after the spread: the model's JSON must not rename the
      // ticker, quarter or id of a brief stored in the shared cache.
      id:          `${t}-${quarter}-${yr}`,
      ticker:      t,
      quarter,
      year:        yr,
      company:     companyName,
      generatedAt: new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      // The filing this brief was built from, so the page can link it and a
      // crawler can cite it. Public, so it is not gated. Briefs cached before
      // this existed simply lack it; the renderer and the Worker check.
      source:      { form: filing.form, period: filing.date, filed: filing.filed, url: archiveUrl(cik, filing.accNum, filing.doc) },
      isReal:      true,
      deepDiveRecs: cleanDeepDiveRecs(ai.deepDiveRecs),
      // After the spread. A model key named financials or hindsight must not
      // replace the SEC table, the measured slices, or the analyst box.
      financials:  financials.table,
      statements:  financials.statements,
      analystSnapshot,
      macro,
      hindsight:   annotateHindsight(hindsight, { epsConcepts: loaded.eps, surprises: surprises?.history }),
      peers,
      fundamentals,
      insiders,
      filingLanguage: language,
      filingDiff,
      eightK,
      filings,
      shortInterest,
      saidVsDid,
      reaction: priceMove ? { ...priceMove, verdict: reactionVerdict(priceMove.movePct, ai.scorecard?.total) } : null,
      // The clamped scorecard is the one Hindsight will store.
      desk,
      claims: ai.claims || [],
      scorecard: ai.scorecard,
    };

    try { await insertClaims(t, quarter, yr, claims); }
    catch (err) { console.warn('[claims] insert', err.message); }

    await saveCachedReport(key, report);

    // The caller got a report, so the charge stands.
    charged = null;
    globalCharged = false;
    anonGlobal = false;

    res.setHeader('Cache-Control', 'no-store');
    res.json(gateReport(report, fullView));

  } catch (err) {
    console.error('[generate-report]', err.message);

    // A failure after the cap was consumed would charge for nothing. Hand the
    // unit back before responding, so "a brief we can't build doesn't cost you
    // one of your five" is true rather than aspirational. Failures BEFORE the
    // gate (unknown ticker, unfiled quarter) never set these, so there is
    // nothing to refund on the common paths.
    await refund();
    // Only surface messages explicitly marked safe; hide internal detail (URLs, stack).
    // User-caused failures (unknown ticker, unfiled quarter) carry their own 4xx.
    res.status(err.expose ? (err.status || 400) : 500)
       .json({ error: err.expose ? err.message : FAIL });
  }
});
