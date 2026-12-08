// Hindsight — six quarters of real history for one company.
//
// Revenue and the filing dates come from the same XBRL concept the main brief
// already reads, so no extra EDGAR call beyond the one concept. "Since brief"
// is the actual total return from each quarter's filing date to today, priced
// from FMP's daily history in a single request covering the whole span.
//
// Grades are NOT recomputed. A grade is a judgement Claude made about a
// specific quarter with that quarter's context; re-deriving one from revenue
// alone would be a different number wearing the same label. Where we generated
// that quarter before, the stored grade is reused; otherwise the row shows the
// numbers and leaves the grade blank.
//
// Every part degrades on its own: no price key means rows without a return, a
// missing concept means no hindsight at all, and the brief renders regardless.

import { money } from './money.js';
import { alignEps, quarterlyFrames } from './edgarfacts.js';
import { fmp } from './sources.js';
import { isoDay, calendarQuarter, DAY } from './quarters.js';
import { cacheKey } from './reportcache.js';


const pct = (a, b) => (a == null || !b ? null : ((a - b) / Math.abs(b)) * 100);

// One price series for the whole window, then read the closes we need out of it.
async function priceLookup(ticker, fromDate) {
  // /stable returns a flat array of {date, price, volume} — the v3 endpoint
  // this replaced wrapped them in `historical` and named the field `close`.
  const rows = await fmp('historical-price-eod/light', { symbol: ticker, from: fromDate, to: isoDay(new Date()) });
  if (!Array.isArray(rows) || !rows.length) return null;
  // oldest first, so a lookup can walk forward to the next trading day
  const asc = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  return {
    latest: asc[asc.length - 1]?.price ?? null,
    // a filing date can land on a weekend or holiday; take the next close
    on(dateStr) {
      const hit = asc.find((r) => r.date >= dateStr);
      return hit?.price ?? null;
    },
  };
}

/**
 * @param {object} concept  XBRL revenue concept (already fetched by the caller)
 * @param {string} ticker
 * @param {(key:string)=>Promise<object|null>} lookupCachedGrade  reads a stored brief
 * @returns {Promise<Array>} newest last, at most six rows
 */
export async function buildHindsight(concept, ticker, lookupCachedGrade) {
  const frames = quarterlyFrames(concept);
  if (frames.length < 2) return [];

  const recent = frames.slice(-6);
  const oldest = recent[0];
  const prices = await priceLookup(ticker, oldest.filed || oldest.end);

  const rows = await Promise.all(recent.map(async (f) => {
    // year-ago comparison: the frame ending closest to 365 days before this one
    const target = new Date(f.end).getTime() - 365 * DAY;
    const yearAgo = frames.reduce((best, c) => {
      const d = Math.abs(new Date(c.end).getTime() - target);
      return d < 45 * DAY && d < (best?.d ?? Infinity) ? { ...c, d } : best;
    }, null);

    const yoy = pct(f.val, yearAgo?.val);
    const filedOn = f.filed || f.end;
    const then = prices?.on(filedOn);
    const since = then && prices.latest ? ((prices.latest - then) / then) * 100 : null;

    // Calendar, not fiscal — see calendarQuarter(). The label moves with the
    // key so a row can't show one quarter's name over another quarter's grade.
    const { quarter: q, year: qy } = calendarQuarter(f.end);
    const label = `${q} ${qy}`;

    const cached = lookupCachedGrade ? await lookupCachedGrade(cacheKey(ticker, q, qy)) : null;

    return {
      quarter: label,
      end: f.end,
      filed: filedOn,
      revenue: money(f.val),
      revenueScale: f.val ?? 0,          // drives the sidebar bar heights
      yoy: yoy == null ? null : `${yoy >= 0 ? '▲' : '▼'}${Math.abs(yoy).toFixed(0)}%`,
      yoyPositive: yoy == null ? null : yoy >= 0,
      since: since == null ? null : `${since >= 0 ? '▲' : '▼'} ${Math.abs(since).toFixed(1)}%`,
      sincePositive: since == null ? null : since >= 0,
      score: cached?.score ?? null,      // only a grade we actually issued
    };
  }));

  return rows;
}

// A filer that changed revenue tags mid-life keeps reporting BOTH — the old tag
// still exists, it just stopped carrying facts. NVDA's
// RevenueFromContractWithCustomerExcludingAssessedTax ends at 2020-01-26;
// `Revenues` runs to today. The caller's plain `a || b` therefore picked the tag
// that EXISTED over the tag that was CURRENT, and Hindsight rendered six
// quarters from 2018–19 under a "last six quarters" heading — the confidently
// wrong answer this product exists to avoid.
//
// Same rule pickFirst() already applies inside the financials table, which is
// why that table read $81.61B while Hindsight read $3.18B off the same filing:
// the tag with a fact for the period wins, not the first tag found.
export function pickRevenueConcept(...concepts) {
  let best = null, bestEnd = '';
  for (const c of concepts) {
    const frames = quarterlyFrames(c);
    const end = frames.length ? frames[frames.length - 1].end : '';
    if (end > bestEnd) { bestEnd = end; best = c; }
  }
  return best;
}

// Per-quarter EPS and what the Street expected, for the sidebar bar tooltip.
// GAAP EPS is the filer's own XBRL fact; the adjusted actual and the estimate
// come from the earnings-surprise history (up to eight quarters, so a six-row run with a missing Q4 is still covered); the
// revenue estimate from FMP's quarterly consensus. Each field is null when its
// source has nothing for that quarter: real or absent, never filled in.
const near = (a, b, days) => Math.abs(new Date(a) - new Date(b)) <= days * DAY;

export function annotateHindsight(rows, { epsConcepts, surprises, quarterlyEstimates } = {}) {
  return (rows || []).map((r) => {
    if (!r.end) return r;
    const fact = alignEps(r.end, epsConcepts);
    const street = (surprises || []).find((b) => b.period && near(b.period, r.end, 15));
    const est = (quarterlyEstimates || []).find((e) => e.date && near(e.date, r.end, 15));
    return {
      ...r,
      eps: fact ? Number(fact.val) : null,
      epsAdj: street?.actual ?? null,
      epsEst: street?.estimate ?? null,
      revEst: est?.revenueAvg ?? null,
    };
  });
}
