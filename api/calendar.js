export const config = { maxDuration: 15 };

// Real earnings calendar, from Finnhub.
//   GET /api/calendar                → the current week
//   GET /api/calendar?week=-1|1|2    → weeks either side of it
//   GET /api/calendar?symbols=A,B    → next scheduled date per symbol
//
// Finnhub's `hour` field carries the session: 'bmo' before market open, 'amc'
// after market close. We normalise to AM/PM, which is the shorthand the UI uses.
//
// Degrades to an empty week rather than an error, so the calendar page renders
// its own empty state instead of the app showing a failure banner.

import { endpoint } from '../lib/endpoint.js';
import { getUserId } from '../lib/auth.js';
import { access } from '../lib/subscription.js';
import { lookupCompanyName, prettyCompanyName } from '../lib/companyName.js';
import { stampPrices } from '../lib/prices.js';
import { tickerIndex } from '../lib/edgar.js';
import { earningsCalendar } from '../lib/sources.js';
import { isoDay as iso, weekStart, rangeLabel, HOUR, DAY } from '../lib/quarters.js';
import { readRow, writeRow } from '../lib/reportcache.js';


// Finnhub's earnings calendar has a symbol and no company name. EDGAR's
// ticker file does.
let _names = null, _namesFrom = null;
async function companyNames() {
  const index = await tickerIndex();
  if (index && index !== _namesFrom) {
    _names = new Map();
    for (const [ticker, { name }] of index) {
      const pretty = prettyCompanyName(name);
      if (pretty) _names.set(ticker, pretty);
    }
    _namesFrom = index;
  }
  return _names;
}

async function stampNames(payload) {
  const map = await companyNames();
  if (!map || !payload?.days) return payload;
  return {
    ...payload,
    days: payload.days.map((d) => ({
      ...d,
      entries: (d.entries || []).map((e) => ({
        ...e,
        name: e.name || lookupCompanyName(map, e.ticker),
      })),
    })),
  };
}

// Names and last prices, applied on the way out so a warm calendar cache
// still picks them up. Prices are what decides a penny stock.
async function decorate(payload) {
  const named = await stampNames(payload);
  return stampPrices(named);
}

const SLOT = { bmo: 'AM', amc: 'PM' };
const DAY_LABEL = (dateStr) => {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][(d.getUTCDay() + 6) % 7]} ${String(d.getUTCDate()).padStart(2, '0')}`;
};

export default endpoint({ name: 'calendar', methods: ['GET'], limit: 'read' }, async (req, res) => {
  if (!process.env.FINNHUB_API_KEY) return res.json({ week: null, days: [], unavailable: 'FINNHUB_API_KEY not set' });

  const symbols = String(req.query.symbols || '').toUpperCase().split(',').map((s) => s.trim()).filter(Boolean).slice(0, 60);

  // ── per-symbol next report date, for the watchlist ──
  if (symbols.length) {
    const from = iso(new Date());
    const to = iso(new Date(Date.now() + 120 * DAY));
    const rows = (await earningsCalendar(from, to)) || [];
    const next = {};
    for (const e of rows) {
      if (!symbols.includes(e.symbol)) continue;
      if (!next[e.symbol] || e.date < next[e.symbol].date) {
        next[e.symbol] = { date: e.date, slot: SLOT[e.hour] || null };
      }
    }
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.json({ next });
  }

  // ── a week of the calendar ──
  // Free is this week; Pro browses the season. Enforced here rather than by
  // disabling the arrows, because the arrows are a suggestion and this is a
  // paid line on the plans page. A free caller asking for another week gets
  // this week back plus `locked`, so the UI can say why instead of quietly
  // showing the wrong dates.
  const requested = Math.max(-4, Math.min(4, parseInt(req.query.week ?? '0', 10) || 0));
  const { pro } = await access(await getUserId(req));
  const offset = pro ? requested : 0;
  const locked = !pro && requested !== 0;
  // Overlaps the cache read and the Finnhub fetch. A miss just leaves names off.
  const namesReady = companyNames();
  const start = weekStart(offset);
  const end = new Date(start); end.setUTCDate(end.getUTCDate() + 4); // Mon–Fri
  const cacheId = `__cal_${iso(start)}`;

  const row = await readRow(cacheId);
  if (row?.at && Date.now() - row.at < HOUR) {
    // The cached payload is plan-independent (offset is resolved above), so
    // `locked` is stamped on the way out rather than cached with it.
    res.setHeader('Cache-Control', 'private, max-age=0');
    return res.json({ ...(await decorate(row)), locked });
  }

  const fetched = await earningsCalendar(iso(start), iso(end));
  const rows = fetched || [];

  // Group by day, biggest names first. Finnhub gives no market cap here, so
  // revenue estimate is the best available proxy for "worth showing first".
  const byDay = {};
  for (const e of rows) {
    if (!e.symbol || !e.date) continue;
    (byDay[e.date] ||= []).push({
      ticker: e.symbol,
      slot: SLOT[e.hour] || 'PM',
      revenueEstimate: e.revenueEstimate ?? null,
      epsEstimate: e.epsEstimate ?? null,
    });
  }

  const days = [];
  for (let i = 0; i < 5; i++) {
    const d = new Date(start); d.setUTCDate(d.getUTCDate() + i);
    const key2 = iso(d);
    const entries = (byDay[key2] || [])
      .sort((a, b) => (b.revenueEstimate ?? 0) - (a.revenueEstimate ?? 0))
      .slice(0, 40);
    days.push({ date: key2, label: DAY_LABEL(key2), entries });
  }

  const today = iso(new Date());
  const payload = {
    at: Date.now(),
    offset,
    range: rangeLabel(start, end),
    todayIndex: days.findIndex((d) => d.date === today),
    days,
    total: rows.length,
  };

  // A failed Finnhub call renders as an empty week, but is not cached as one.
  if (fetched) writeRow(cacheId, payload);

  // Never `public`: the response now depends on who is asking, and a shared
  // cache would hand one reader's week to another.
  res.setHeader('Cache-Control', 'private, max-age=0');
  await namesReady;
  res.json({ ...(await decorate(payload)), locked });
});
