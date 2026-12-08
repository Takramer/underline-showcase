export const config = { maxDuration: 300 };

// Watchlist briefs for Pro subscribers.
//
// Runs once a morning. Finds every company that filed yesterday, matches them
// against Pro users' watchlists, and generates a brief for each match so it is
// waiting when they open the app.
//
// Cost control, in order:
//   1. Only Pro users are considered at all.
//   2. Work is deduplicated by ticker+quarter+year BEFORE generating — twenty
//      users watching NVDA costs one generation, not twenty, because the report
//      cache is cross-user.
//   3. A hard ceiling per run (CRON_MAX_BRIEFS, default 40) bounds the bill even
//      if the calendar returns a huge day.
//   4. Each generation still passes through the global daily spend ceiling.
//
// Auth: Vercel Cron sends a bearer token in `authorization`. Without a matching
// CRON_SECRET the endpoint refuses, so it can't be triggered by a stranger.

import { secretMatches } from '../lib/auth.js';
import { endpoint, publicOrigin } from '../lib/endpoint.js';
import { cacheKey, getCachedReport } from '../lib/reportcache.js';
import { TOP_FIVE } from '../lib/market.js';
import { proUserIds } from '../lib/subscription.js';
import { earningsCalendar } from '../lib/sources.js';
import { isoDay, topFiveQuarters, lastFullQuarter, DAY } from '../lib/quarters.js';
import { pruneRateLimits } from '../lib/ratelimit.js';

// ~$0.57 a brief on Fable 5.2 medium, so 20 caps a run at ~$11.
const MAX = parseInt(process.env.CRON_MAX_BRIEFS || '20', 10);

// How many generations run at once, and how long new ones may still start.
// Sequentially, 40 briefs needed forty minutes and the run was killed mid-loop
// — the summary never returned and nothing recorded what had been left out.
// Three at a time against a deadline finishes, and says what it skipped.
// No new generation starts after BUDGET_MS, so the last one (up to 185s, see
// the timeout below) still returns inside the 300s function.
// ponytail: the budget, not MAX, is the real bound — ~6 briefs a run at
// ~100s each, so a busy day finishes over consecutive runs (cached work is
// skipped for one row read). Raise CONCURRENCY if SEC and Anthropic tolerate
// it; watch for EDGAR 429s first, three generations is ~9 concurrent SEC calls.
const CONCURRENCY = 3;
const BUDGET_MS = 105_000;

// Vercel's scheduler sends GET. The secret, not a rate limit, keeps others out.
export default endpoint({ name: 'cron-watchlist', methods: ['GET'], storage: true, limit: null }, async (req, res, db) => {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  const presented = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  // Empty CRON_SECRET fails closed inside secretMatches.
  if (!secretMatches(presented, secret)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // Before anything that can fail: the privacy page promises this deletion.
  const pruned = await pruneRateLimits(db);

  if (!process.env.FINNHUB_API_KEY) return res.status(503).json({ error: 'FINNHUB_API_KEY not set.', pruned });

  const started = Date.now();
  const log = { pruned, scanned: 0, matched: 0, topFive: 0, cached: 0, generated: 0, failed: 0, skipped: 0 };

  try {
    // Deduplicate the WORK, not the users: the report cache is cross-user, so
    // one generation serves everybody watching that company.
    const wanted = new Map(); // key -> { ticker, quarter, year }

    // ── the free Top Five, warmed for everyone ──
    // The plans page sells them as "included, free"; warming them here is what
    // makes that true. First, and unconditionally: they must not depend on
    // somebody having filed yesterday or on there being a paying subscriber.
    // The quarter is the one the home page offers by default, so a warmed brief
    // is the one a reader lands on. Already-cached ones cost nothing below.
    // A company whose fiscal year runs a month behind the calendar (NVIDIA)
    // has not filed that quarter yet for a few weeks a year; its job carries
    // the quarter before as a fallback, queued below on a not-filed 404.
    const [tf, before] = topFiveQuarters();
    for (const tk of TOP_FIVE) wanted.set(cacheKey(tk, tf.quarter, tf.year), { ticker: tk, ...tf, fallback: before });
    log.topFive = wanted.size;

    // ── who filed yesterday ──
    const y = new Date(Date.now() - DAY);
    const reported = (await earningsCalendar(isoDay(y), isoDay(y), 10_000)) || [];
    // A company reporting yesterday is reporting the quarter before yesterday's.
    const { quarter, year } = lastFullQuarter(y);
    log.scanned = reported.length;
    const filedToday = new Set(reported.map((e) => e.symbol).filter(Boolean));

    // ── Pro users, and what they follow ──
    // A quiet day or an empty subscriber list used to return here, which is
    // now wrong: the Top Five above still want warming either way.
    // A failed read skips watchlists for today; the Top Five still warm.
    const proIds = filedToday.size
      ? await proUserIds().catch((err) => { console.warn('[cron-watchlist] subscriptions', err.message); return []; })
      : [];

    if (proIds.length) {
      const owners = proIds.map((id) => `user:${id}`);
      // Paged: PostgREST caps one response at its max-rows setting, so a single
      // select silently dropped every row past it, and one large watchlist
      // could push other subscribers' tickers out. Owners go in chunks so the
      // filter stays inside a URL's length.
      const rows = [];
      const PAGE = 1000;
      for (let o = 0; o < owners.length; o += 100) {
        const chunk = owners.slice(o, o + 100);
        for (let from = 0; ;) {
          const { data, error } = await db
            .from('portfolio')
            .select('client_id, ticker')
            .in('client_id', chunk)
            .order('client_id')
            .order('ticker')
            .range(from, from + PAGE - 1);
          if (error) throw error;
          if (!data?.length) break; // stop on empty, not short: max-rows may be below PAGE
          rows.push(...data);
          from += data.length; // advance by what actually came back
        }
      }

      for (const row of rows) {
        const tk = String(row.ticker || '').toUpperCase();
        if (!tk || !filedToday.has(tk)) continue;
        wanted.set(cacheKey(tk, quarter, year), { ticker: tk, quarter, year });
      }
    }
    log.matched = wanted.size - log.topFive;

    // ── generate what isn't already cached ──
    const base = publicOrigin();

    // Insertion order is the priority order, and the Top Five went in first —
    // workers pull from one cursor, so they are still the first work started.
    const queue = [...wanted];
    let cursor = 0;
    let stopped = null;
    const deadline = started + BUDGET_MS;

    const worker = async () => {
      while (cursor < queue.length) {
        // Stop with time in hand and account for the rest, rather than being
        // killed mid-generation with the remainder silently unexplained.
        const reason = log.generated >= MAX ? 'max' : Date.now() > deadline ? 'budget' : null;
        if (reason) {
          stopped = reason;
          log.skipped += queue.length - cursor;
          cursor = queue.length;
          return;
        }
        const [key, job] = queue[cursor++];
        if (await getCachedReport(key)) { log.cached++; continue; }

        try {
          // Called with the cron secret so generate-report treats it as a
          // system run: no user quota is consumed, but the global daily spend
          // ceiling still applies. Settlement of open claims rides this POST:
          // generate-report loads the filing and settles the prior quarter
          // before it writes the new one. A cache hit above does not.
          // On Cloudflare the Worker hands itself the request in-process
          // (req.selfFetch); on Vercel this is an ordinary HTTP call.
          const gen = await (req.selfFetch || fetch)(`${base}/api/generate-report`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-cron-secret': secret },
            body: JSON.stringify({ ticker: job.ticker, quarter: job.quarter, year: job.year }),
            // generate-report's own maxDuration is 180s; waiting longer only ever
            // waits on a function that is already dead.
            signal: AbortSignal.timeout(185_000),
          });
          if (gen.ok) log.generated++;
          else if (gen.status === 404 && job.fallback) {
            // Not filed yet: the quarter before stands in until it is. Already
            // cached costs nothing at the top of the loop.
            const fb = job.fallback;
            queue.push([cacheKey(job.ticker, fb.quarter, fb.year), { ticker: job.ticker, ...fb }]);
          } else log.failed++;
        } catch {
          log.failed++;
        }
      }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    if (stopped) console.warn(`[cron-watchlist] stopped on ${stopped} with ${log.skipped} left`);
    return res.json({ ok: true, ...log, stopped, ms: Date.now() - started });
  } catch (err) {
    console.error('[cron-watchlist]', err.message);
    return res.status(500).json({ error: 'Cron run failed', ...log });
  }
});
