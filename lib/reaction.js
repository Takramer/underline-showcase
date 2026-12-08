// How the market read the quarter, next to how the filing reads.
//
// Short interest: FINRA's consolidated short-interest data, public and un-keyed,
// twice a month. ⚠️ Not FINRA's daily "short sale volume" files — those count
// trades flagged short on the day, most of them market-maker hedging, and are
// the standard way free tools misreport "short interest".
//
// Price reaction: Yahoo's chart endpoint (already a disclosed source for the
// calendar), close the day before the earnings release to close the day after,
// so it covers a pre-market and an after-close release alike.

import { fixed } from './money.js';
const FINRA = 'https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest';
import { isoDay as iso } from './quarters.js';
const addDays = (s, n) => { const d = new Date(s); d.setDate(d.getDate() + n); return d; };

/** Nearest point on or before `date`, else the first after it. */
function nearest(points, date) {
  const before = points.filter((p) => p.date <= date);
  return before.at(-1) || points.find((p) => p.date > date) || null;
}

/**
 * @param ticker    exchange symbol
 * @param periodEnd 'YYYY-MM-DD' end of the reported quarter
 * Returns { start, end, latest, changePct } with { date, shares, daysToCover }
 * points, or null when FINRA has nothing for the symbol.
 */
export async function getShortInterest(ticker, periodEnd) {
  const end = new Date(periodEnd);
  if (isNaN(end)) return null;
  const r = await fetch(FINRA, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      limit: 60,
      compareFilters: [{ compareType: 'equal', fieldName: 'symbolCode', fieldValue: ticker }],
      dateRangeFilters: [{ fieldName: 'settlementDate', startDate: iso(addDays(periodEnd, -110)), endDate: iso(new Date()) }],
      fields: ['settlementDate', 'currentShortPositionQuantity', 'daysToCoverQuantity'],
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) return null;
  const rows = await r.json().catch(() => null);
  if (!Array.isArray(rows) || !rows.length) return null;
  const points = rows
    .map((x) => ({ date: x.settlementDate, shares: x.currentShortPositionQuantity, daysToCover: x.daysToCoverQuantity }))
    .filter((p) => p.date && Number.isFinite(p.shares))
    .sort((a, b) => a.date.localeCompare(b.date));
  const start = nearest(points, iso(addDays(periodEnd, -92)));
  const stop = nearest(points, periodEnd);
  if (!start || !stop || start.date === stop.date) return null;
  const latest = points.at(-1);
  return {
    start, end: stop,
    latest: latest.date > stop.date ? latest : null,
    changePct: start.shares ? Math.round(((stop.shares - start.shares) / start.shares) * 1000) / 10 : null,
  };
}

/**
 * @param ticker      exchange symbol
 * @param releaseDate 'YYYY-MM-DD' the earnings release (Item 2.02 8-K) date
 * Returns { release, before, after, movePct } or null.
 */
export async function getPriceReaction(ticker, releaseDate) {
  const rel = new Date(`${releaseDate}T00:00:00Z`);
  if (isNaN(rel)) return null;
  const p1 = Math.floor(rel.getTime() / 1000) - 10 * 86400;
  const p2 = Math.floor(rel.getTime() / 1000) + 10 * 86400;
  const sym = encodeURIComponent(ticker.replace(/\./g, '-'));
  const r = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d&period1=${p1}&period2=${p2}`,
    { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) },
  );
  if (!r.ok) return null;
  const res = (await r.json().catch(() => null))?.chart?.result?.[0];
  const ts = res?.timestamp;
  const close = res?.indicators?.quote?.[0]?.close;
  if (!ts?.length || !close?.length) return null;
  const days = ts.map((t, i) => ({ date: iso(new Date(t * 1000)), close: close[i] })).filter((d) => d.close != null);
  const before = days.filter((d) => d.date < releaseDate).at(-1);
  const after = days.find((d) => d.date > releaseDate);
  if (!before || !after) return null;
  const round2 = (v) => Math.round(v * 100) / 100;
  return {
    release: releaseDate,
    before: { date: before.date, close: round2(before.close) },
    after: { date: after.date, close: round2(after.close) },
    movePct: Math.round(((after.close - before.close) / before.close) * 1000) / 10,
  };
}

/**
 * Pure: does the market's move disagree with the grade? A 5% move is about
 * twice a large-cap's typical earnings-day move, so smaller ones are noise.
 * Grade bands follow getGrade(): B− starts at 73, D+ ends below 60.
 */
export function reactionVerdict(movePct, score) {
  if (movePct == null || score == null) return null;
  if (movePct <= -5 && score >= 73) return 'market-harsher';
  if (movePct >= 5 && score < 60) return 'market-kinder';
  return 'agree';
}

export function shortContext(s) {
  if (!s) return null;
  const m = (v) => `${fixed(v / 1e6, 1)}M`;
  return `Short interest (FINRA, settlement dates): ${m(s.start.shares)} shares on ${s.start.date} → ${m(s.end.shares)} on ${s.end.date} (${s.changePct > 0 ? '+' : ''}${s.changePct}%), ${s.end.daysToCover} days to cover.`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  ok(reactionVerdict(-9, 84) === 'market-harsher', 'harsher');
  ok(reactionVerdict(7, 55) === 'market-kinder', 'kinder');
  ok(reactionVerdict(-3, 90) === 'agree', 'small move is not a disagreement');
  ok(reactionVerdict(null, 90) === null, 'null move');
  ok(nearest([{ date: '2026-03-31' }, { date: '2026-04-15' }], '2026-04-01').date === '2026-03-31', 'nearest before');

  for (const [t, end, rel] of [['NVDA', '2026-07-26', '2026-08-26'], ['AAPL', '2026-06-27', '2026-07-30'], ['TSLA', '2026-06-30', '2026-07-22']]) {
    const s = await getShortInterest(t, end);
    ok(s && s.start.date < s.end.date && s.end.shares > 0, `${t}: short interest`);
    const p = await getPriceReaction(t, rel);
    ok(p && p.before.date < rel && p.after.date > rel && Math.abs(p.movePct) < 50, `${t}: price reaction ${JSON.stringify(p)}`);
    console.log(t, shortContext(s), '| latest', s.latest?.date, '| move', p.before.date, '→', p.after.date, `${p.movePct}%`);
  }
  console.log('reaction.js OK');
}

if (process.argv[1]?.endsWith('reaction.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
