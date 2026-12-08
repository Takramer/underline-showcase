export const config = { maxDuration: 15 };

import { endpoint } from '../lib/endpoint.js';
import { buildSnapshot, freshSnapshot } from '../lib/market.js';

// The hour the cache lapses, every reader on the front page misses at once and
// the write is fire-and-forget, so each one used to start its own ~26-call
// rebuild against FMP and Finnhub. One promise collapses them onto a single run.
// ponytail: module-level, so it only coalesces within a warm instance — N
// instances still cost N rebuilds. Move the lock into Postgres if that ever
// shows up in the upstream bill; per-instance is the cheap 90% of it.
let _inflight = null;

// Rate-limited like every read. A miss costs at most ~26 upstream calls, and far fewer on most: see carryOver() in lib/market.js.
export default endpoint({ name: 'market', methods: ['GET'], limit: 'read' }, async (req, res) => {
  const cached = await freshSnapshot();
  if (cached) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return res.json(cached);
  }

  if (!_inflight) _inflight = buildSnapshot().finally(() => { _inflight = null; });
  const payload = await _inflight;

  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(payload);
});
