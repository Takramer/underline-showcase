// Market context for the shell: index moves for the last full quarter (which
// set the app's accent tone), the 10-year yield, earnings-season progress, and
// the five largest US companies by market cap.
//
// Everything here degrades: a provider that is missing, rate-limited or on a
// plan that doesn't include an endpoint returns null for that slice rather than
// failing the request. If the index move can't be resolved at all, tone falls
// back to 'flat' and the app renders graphite instead of inventing a direction.
import { fmp, fred, earningsCalendar } from './sources.js';
import { isoDay, lastFullQuarter, topFiveQuarters, HOUR, DAY } from './quarters.js';
import { readRow, writeRow, cacheKey, cachedKeys } from './reportcache.js';

// Cached for an hour in the report cache table, so a page load never costs an
// upstream call.
const SNAPSHOT_ID = '__market_snapshot';

/** The stored snapshot if it is under an hour old, else null. One with a
 *  slice missing is retried after ten minutes, not held for the hour. */
export async function freshSnapshot() {
  const row = await readRow(SNAPSHOT_ID);
  const life = row?.indexes && row?.topFive ? HOUR : HOUR / 6;
  return row?.at && Date.now() - row.at < life ? row : null;
}

// What a rebuild may reuse from the last snapshot, so it does not spend FMP
// calls on answers that have not changed. FMP's free plan allows 250 calls a
// day; the old rebuild made 18 every hour (432 a day), all at once, so by the
// afternoon FMP answered 429 and the home page lost its market strip and its
// Top Five, and brief generation lost its analyst data with them.
//   - The index move covers a quarter that has closed. It cannot change, so it
//     is fetched once per quarter.
//   - Market-cap rank moves slowly: once a day.
// Pure, so lib/selfcheck.js can pin it.
export function carryOver(prev, periodLabel, now = Date.now()) {
  return {
    indexes: prev?.indexes && prev.period === periodLabel ? prev.indexes : null,
    topFive: prev?.topFive && prev.fiveAt && now - prev.fiveAt < DAY ? prev.topFive : null,
  };
}

// ── index moves ─────────────────────────────────────────────────────────────
// ETFs, not the indices themselves. ^GSPC and friends sit behind FMP's paid
// tiers on some plans; SPY/QQQ/DIA track the same thing and are available on
// every tier, so this works regardless of which plan the key is on.
// QQQ and DIA are 402 "Premium Query Parameter" on this plan — only SPY
// resolves, so the other two are left out rather than fetched and thrown away
// twice an hour. Tone reads the S&P line, which is the one that works; the
// renderer maps whatever it's given, so adding them back is one line each if
// the plan changes.
const PROXIES = [
  ['S&P 500', 'SPY'],
];

async function indexMoves(period) {
  const from = isoDay(period.from);
  const to = isoDay(period.to);
  const out = await Promise.all(PROXIES.map(async ([label, sym]) => {
    // /stable returns a flat array of {date, price, volume} — no `historical`
    // wrapper and no `close`, unlike the v3 endpoint this replaced.
    const rows = await fmp('historical-price-eod/light', { symbol: sym, from, to }, 6000);
    if (!Array.isArray(rows) || rows.length < 2) return null;
    // FMP returns newest first
    const last = rows[0]?.price, first = rows[rows.length - 1]?.price;
    if (!(last > 0 && first > 0)) return null;
    const pct = ((last - first) / first) * 100;
    return { label, pct: Number(pct.toFixed(1)) };
  }));
  const clean = out.filter(Boolean);
  return clean.length ? clean : null;
}

// ── 10-year treasury, from FRED ─────────────────────────────────────────────
async function tenYear() {
  const obs = await fred('DGS10', { limit: 8 }, 6000);
  // FRED writes '.' for a non-trading day; walk back to the last real print.
  const v = obs?.find((o) => o.value && o.value !== '.')?.value;
  return v ? Number(v) : null;
}

// ── the five largest US companies by market cap ─────────────────────────────
// The screener endpoint is a paid add-on (402 on this plan), so the *universe*
// is this fixed list and only the market caps are live. Membership of the top
// five changes rarely; a company entering it for the first time has to be added
// here or it can't be found. One request per name — comma-separated symbols are
// a premium parameter too.
// ponytail: fixed candidate list. Swap back to /stable/company-screener if the
// plan ever covers it — that's the only reason this list exists.
//
// Verified against live market caps on 2026-07-30. Ranks 1–10 that day:
// AAPL 4.97T, NVDA 4.80T, GOOGL 4.06T, MSFT 3.35T, AMZN 2.54T, AVGO 1.85T,
// META 1.37T, TSLA 1.16T, BRK-B 1.14T, LLY 1.12T. Fifth place clears sixth by
// ~$700B, so the list has a lot of headroom before a miss is possible.
// Symbols are in FMP's format: BRK-B, not BRK.B.
export const CANDIDATES = [
  'AAPL', 'NVDA', 'MSFT', 'GOOGL', 'AMZN', 'META', 'AVGO', 'TSLA',
  'BRK-B', 'LLY', 'JPM', 'WMT', 'XOM', 'V', 'JNJ', 'MA', 'ORCL',
];

// The five the product gives away, warmed nightly by api/cron-watchlist.js.
// It lives here, next to CANDIDATES, because the two have to agree: this list
// is a snapshot of what topFive() returns, and a name that isn't in CANDIDATES
// can never be returned by it however large the company gets.
//
// ⚠️ Changing CANDIDATES, or the ranking moving, means changing this too —
// lib/selfcheck.js fails if a name here drops out of CANDIDATES, but nothing
// can check the live ranking for you. Five names once a quarter is a rounding
// error against the daily ceiling, so err towards warming a name too many.
export const TOP_FIVE = ['NVDA', 'AAPL', 'GOOGL', 'MSFT', 'AMZN'];

async function topFive() {
  // profile carries name, sector and market cap in one call, so this is one
  // request per candidate rather than two.
  const one = async (sym) => {
    const j = await fmp('profile', { symbol: sym }, 4000);
    const c = Array.isArray(j) ? j[0] : null;
    if (!(c?.marketCap > 0)) return null;
    return {
      ticker: c.symbol || sym,
      company: c.companyName || sym,
      marketCap: c.marketCap,
      sector: c.sector || null,
    };
  };
  // Six at a time: seventeen at once tripped FMP's burst limit.
  const rows = [];
  for (let i = 0; i < CANDIDATES.length; i += 6) {
    rows.push(...await Promise.all(CANDIDATES.slice(i, i + 6).map(one)));
  }
  const clean = rows.filter(Boolean);
  // A partial answer can rank the wrong five: all candidates, or nothing.
  if (clean.length < CANDIDATES.length) return null;
  return clean.sort((a, b) => b.marketCap - a.marketCap).slice(0, 5);
}

// Each column says which quarter it opens, and only one the cache holds: the
// card is sold as free and ready, and an uncached quarter would need an
// account and a paid generation. brief: null means none is cached yet; a
// failed read leaves the field off, and the page falls back to its default.
export async function withBriefs(five, d = new Date(), lookup = cachedKeys) {
  if (!five) return five;
  const qs = topFiveQuarters(d);
  const have = await lookup(five.flatMap((c) => qs.map((q) => cacheKey(c.ticker, q.quarter, q.year))));
  return five.map(({ brief, ...c }) => (have
    ? { ...c, brief: qs.find((q) => have.has(cacheKey(c.ticker, q.quarter, q.year))) || null }
    : c));
}

// ── how far into earnings season we are ─────────────────────────────────────
// Finnhub truncates the earnings calendar at 1500 rows. Asking for a whole
// quarter therefore returns 1500 rows of *future* dates and nothing in the
// past, which is why this used to read "0 of 1500" three weeks into a season
// that had already seen 500 companies report in a single week.
//
// Two changes fix it. The week counter is date arithmetic, so it is right
// whatever the feed does. The count asks only for the elapsed part of the
// season, a short enough window to sit under the cap.
const FINNHUB_ROW_CAP = 1500;
const WEEK_MS = 7 * DAY;

async function seasonProgress(period) {
  if (!process.env.FINNHUB_API_KEY) return null;
  // A quarter's results land from roughly two weeks after it closes, and the
  // season runs about eight weeks from there.
  const start = new Date(period.to.getTime() + 14 * 864e5);
  const weeks = 8;
  const week = Math.min(Math.max(Math.ceil((Date.now() - start.getTime()) / WEEK_MS), 1), weeks);

  // Even a fortnight of a busy season clears 1500 rows, so ask a week at a
  // time and add them up — the busiest week measured is ~530, comfortably
  // under the cap. At most eight calls, and the whole snapshot caches for an
  // hour, so this costs one round of requests per hour rather than per view.
  const spans = [];
  for (let t = start.getTime(); t < Date.now(); t += WEEK_MS) {
    spans.push([new Date(t), new Date(Math.min(t + WEEK_MS - 864e5, Date.now()))]);
  }
  const counts = await Promise.all(spans.map(async ([from, to]) => {
    const rows = await earningsCalendar(isoDay(from), isoDay(to), 6000);
    if (!rows) return null;
    // A week that somehow hits the cap is a floor, not a count — poison the
    // sum rather than report a total that is short by an unknown amount.
    return rows.length >= FINNHUB_ROW_CAP ? null : rows.length;
  }));

  return {
    week, weeks,
    // Null when any week failed or capped; the renderer drops the line.
    reported: counts.length && counts.every((c) => c != null)
      ? counts.reduce((a, b) => a + b, 0)
      : null,
  };
}

// ── tone ────────────────────────────────────────────────────────────────────
// The S&P's quarter decides the app's accent. A ±2% band reads as "flat" so the
// colour doesn't flicker between green and red on noise.
function toneFor(moves) {
  const sp = moves?.find((m) => m.label === 'S&P 500');
  if (!sp) return 'flat';
  if (sp.pct >= 2) return 'up';
  if (sp.pct <= -2) return 'down';
  return 'flat';
}

export async function buildSnapshot() {
  const period = lastFullQuarter();
  const prev = await readRow(SNAPSHOT_ID);
  const kept = carryOver(prev, period.label);
  const [freshMoves, yield10, freshFive, season] = await Promise.all([
    kept.indexes || indexMoves(period),
    tenYear(),
    kept.topFive || topFive(),
    seasonProgress(period),
  ]);
  const moves = freshMoves;
  // A failed refresh keeps yesterday's ranking: real, a day or two old, and
  // better than an empty plate. fiveAt stays old, so the next rebuild retries.
  const five = await withBriefs(freshFive || prev?.topFive || null);
  const fiveAt = kept.topFive || !freshFive ? prev?.fiveAt ?? null : Date.now();

  const payload = {
    at: Date.now(),
    tone: toneFor(moves),
    // The period the index figures cover, so the heading can name it rather
    // than saying "the quarter so far" over last quarter's numbers.
    period: period.label,
    indexes: moves,
    tenYear: yield10,
    topFive: five,
    fiveAt,
    season,
    // Named so the client can show what is actually missing rather than a blank.
    missing: [
      !moves && 'indexes',
      yield10 == null && 'tenYear',
      !five && 'topFive',
      !season && 'season',
    ].filter(Boolean),
  };

  writeRow(SNAPSHOT_ID, payload);
  return payload;
}
