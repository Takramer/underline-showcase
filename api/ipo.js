export const config = { maxDuration: 30 };

// The S-1 reader. Measured, not generated: every figure and sentence it
// returns is lifted from the prospectus on EDGAR (lib/s1.js), so it calls no
// model and costs nothing per read beyond the EDGAR fetch.
//   GET /api/ipo            → the newest registration statements on EDGAR
//   GET /api/ipo?q=reddit   → companies matching a name or ticker
//   GET /api/ipo?cik=123    → the reading of that company's newest S-1 / F-1
//
// A reading is keyed by the filing's accession number. A filing never changes
// once it is on EDGAR, so the row is written once and every reader after the
// first is served the same bytes — and when the company files an amendment
// the key changes by itself, with nothing to invalidate.

import { rateLimit, setRateHeaders, proxyTrust } from '../lib/ratelimit.js';
import { endpoint } from '../lib/endpoint.js';
import { getUserId } from '../lib/auth.js';
import { access } from '../lib/subscription.js';
import { HOUR } from '../lib/quarters.js';
import { getCachedBlob, saveCachedBlob } from '../lib/reportcache.js';
import { gateReading } from '../lib/gate.js';
import { searchFilers, latestRegistrations, withOffers, getRegistration, buildReading, readingKey } from '../lib/s1.js';

const RECENT_KEY = 's1-recent-v2'; // v2: rows carry `offer`

// Two readers asking for the same uncached filing at once should cost one
// build. This only joins requests that land on the same warm instance; across
// instances the worst case is the same reading built twice and written twice,
// which is wasteful and harmless — the result is identical by construction.
const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export default endpoint({ name: 'ipo', methods: ['GET'], limit: null }, async (req, res) => {

  const q = String(req.query.q || '').trim().slice(0, 80);
  const cik = String(req.query.cik || '').trim();

  // ── The front page: what was filed lately ──────────────────────────────────
  if (!q && !cik) {
    const hit = await getCachedBlob(RECENT_KEY);
    if (hit && Date.now() - hit.at < HOUR) {
      res.setHeader('Cache-Control', 'public, max-age=900');
      return res.json({ recent: hit.data.recent });
    }
    // Each row carries the offer read off the front of its prospectus. Rows
    // already read last hour are reused, so only new filings cost a fetch.
    const recent = await once(RECENT_KEY, async () => withOffers(await latestRegistrations(), hit?.data.recent || [])).catch(() => []);
    if (recent.length) await saveCachedBlob(RECENT_KEY, { recent });
    // An empty list is EDGAR having a bad minute, not a market with no IPOs;
    // serve the stale one rather than cache the failure.
    res.setHeader('Cache-Control', recent.length ? 'public, max-age=900' : 'no-store');
    return res.json({ recent: recent.length ? recent : hit?.data.recent || [] });
  }

  // Present only on a request forwarded by the Worker. "untrusted" means the
  // two hosts hold different PROXY_SECRETs and every reader arriving through
  // Cloudflare is being counted as one.
  const trust = proxyTrust(req);
  if (trust) res.setHeader('X-Underline-Proxy', trust);

  const rl = await rateLimit(req, 'ipo');
  setRateHeaders(res, rl, !rl.ok);
  if (!rl.ok) return res.status(429).json({ error: 'Too many filings opened today. Try again tomorrow.' });

  // ── Search ────────────────────────────────────────────────────────────────
  if (!cik) {
    if (q.length < 2) return res.status(400).json({ error: 'Type at least two characters.' });
    const matches = await searchFilers(q).catch(() => []);
    res.setHeader('Cache-Control', 'public, max-age=900');
    return res.json({ matches });
  }

  // ── One reading ───────────────────────────────────────────────────────────
  if (!/^\d{1,10}$/.test(cik)) return res.status(400).json({ error: 'Invalid company number.' });
  // Varies by plan, so no shared cache may hold it — same rule as /api/calendar.
  res.setHeader('Cache-Control', 'private, max-age=0');

  const { full } = await access(await getUserId(req));

  try {
    const reg = await getRegistration(cik);
    if (!reg) return res.status(404).json({ error: 'EDGAR has no company under that number.' });
    if (!reg.chain.length) {
      return res.status(404).json({ error: `${reg.name || 'This company'} has no S-1 or F-1 on EDGAR.`, company: { cik: reg.cik, name: reg.name } });
    }
    const key = readingKey(reg.cik, reg.chain.at(-1).accNum);
    const hit = await getCachedBlob(key);
    if (hit) return res.json(gateReading(hit.data, full));

    const reading = await once(key, async () => {
      const r = await buildReading(reg);
      if (r) await saveCachedBlob(key, r);
      return r;
    });
    if (!reading) return res.status(502).json({ error: 'EDGAR did not return the filing. Try again in a minute.' });
    return res.json(gateReading(reading, full));
  } catch (err) {
    console.error('[ipo]', err);
    return res.status(502).json({ error: 'Could not read that filing. Try again in a minute.' });
  }
});
