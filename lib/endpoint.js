import { rateLimit, rateLimitCaller } from './ratelimit.js';
import { getServiceClient } from './supabase.js';

// Hosts this deployment owns. PUBLIC_BASE_URL may be set with or without a
// scheme or trailing slash.
export const trustedHosts = () => [
  process.env.PUBLIC_BASE_URL?.replace(/^https?:\/\//, '').replace(/\/$/, ''),
  process.env.VERCEL_PROJECT_PRODUCTION_URL,
  process.env.VERCEL_URL,
].filter(Boolean);

// Never localhost: a Stripe return URL or a cron call must reach a host this
// deployment owns.
export const publicOrigin = () => `https://${trustedHosts()[0] || 'underline-report.vercel.app'}`;

// The opening every endpoint shares, in the order that costs the caller least:
// a wrong method is refused before it spends a rate-limit slot, missing storage
// is a 503, then the rate limit, then the handler. Any throw becomes one logged
// 500 whose body never carries the error itself.
//
// storage: true hands the service-role client to the handler as its third
// argument. limit: null skips the rate limit, for endpoints that charge their
// own bucket (generate-report, random-pick) or carry their own secret (cron).
export function endpoint({ name, methods, storage = false, limit = 'storage', fail = 'Server error' }, fn) {
  return async function handler(req, res) {
    if (!methods.includes(req.method)) return res.status(405).json({ error: 'Method not allowed' });
    const db = storage ? getServiceClient() : null;
    if (storage && !db) return res.status(503).json({ error: 'Storage not configured.' });
    if (limit) {
      // 'storage' is per account when signed in (see rateLimitCaller), so
      // anonymous reads from the same network cannot lock a user out.
      const rl = limit === 'storage' ? await rateLimitCaller(req) : await rateLimit(req, limit);
      if (!rl.ok) return res.status(429).json({ error: 'Too many requests.' });
    }
    try {
      return await fn(req, res, db);
    } catch (err) {
      console.error(`[${name}]`, err.message);
      if (!res.headersSent) res.status(500).json({ error: fail });
    }
  };
}
