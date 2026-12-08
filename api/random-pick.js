export const config = { maxDuration: 15 };

import { rateLimit, setRateHeaders } from '../lib/ratelimit.js';
import { endpoint } from '../lib/endpoint.js';
import { earningsCalendar } from '../lib/sources.js';
import { isoDay, lastFullQuarter, DAY } from '../lib/quarters.js';

// The 10-day lookback changes once a day, so one Finnhub answer per instance
// per hour serves every caller instead of one shared-key call per click.
let recent = null; // { from, at, items }

// Picks a real ticker that actually reported earnings in the last 10 days,
// using Finnhub's earnings calendar — replaces the static guess-a-quarter logic.
// Its own bucket, with the rate headers the Random button reads.
export default endpoint({ name: 'random-pick', methods: ['GET'], limit: null, fail: 'Unable to pick a ticker right now — try again in a moment.' }, async (req, res) => {
  if (!process.env.FINNHUB_API_KEY) return res.status(503).json({ error: 'FINNHUB_API_KEY not configured.' });

  const rl = await rateLimit(req, 'random');
  setRateHeaders(res, rl, !rl.ok);
  if (!rl.ok) return res.status(429).json({ error: 'Too many requests — try again later.' });

  const rows = await earningsCalendar(isoDay(new Date(Date.now() - 10 * DAY)), isoDay(new Date()));
  if (!rows) throw new Error('Finnhub earnings calendar unavailable');

  // Plain US tickers (no dots/exchange suffixes) with actual reported EPS
  const items = rows.filter(
    (e) => e.symbol && !e.symbol.includes('.') && e.epsActual != null
  );
  if (!items.length) throw new Error('No recent earnings found in the lookback window.');

  const pick = items[Math.floor(Math.random() * items.length)];
  // Finnhub's own quarter/year are fiscal; the app asks for calendar quarters.
  const { quarter, year } = lastFullQuarter(new Date(`${pick.date}T00:00:00Z`));

  res.setHeader('Cache-Control', 'no-store');
  res.json({ ticker: pick.symbol, quarter, year });
});
