// Self-check for rate-limit bucket keying and tier limits.
//   node lib/ratelimit.selfcheck.js
// No framework, no network, no Supabase — pure assertions on the pure bits.

import assert from 'node:assert/strict';
import { KINDS, PRUNE_AFTER_SECS, bucketKey, ipIdentity, pruneRateLimits } from './ratelimit.js';
import { PRICE } from './plans.js';

const req = (headers = {}) => ({ headers });
const IP = { 'x-real-ip': '203.0.113.9' };
const QUARTER = 90 * 24 * 60 * 60;

// ── bucket identity ───────────────────────────────────────────────────────────
// A verified user id must win over the IP: a Pro cap that resets by changing
// network is not a cap.
assert.equal(bucketKey(req(IP), 'report_pro', 'user-abc'), 'report_pro:user-abc');

// Anything that is not a non-empty string falls back to the IP.
for (const identity of [undefined, null, '', 0, false, 123, {}, []]) {
  assert.equal(
    bucketKey(req(IP), 'report', identity),
    'report:203.0.113.9',
    `identity ${JSON.stringify(identity)} should fall back to the client IP`,
  );
}

// x-real-ip wins over a client-supplied x-forwarded-for (which is spoofable).
assert.equal(
  bucketKey(req({ ...IP, 'x-forwarded-for': '198.51.100.7' }), 'report'),
  'report:203.0.113.9',
);
// XFF is the local-dev fallback, first hop only.
assert.equal(
  bucketKey(req({ 'x-forwarded-for': '198.51.100.7, 10.0.0.1' }), 'report'),
  'report:198.51.100.7',
);
// No headers at all → loopback, not a crash.
assert.equal(bucketKey(req(), 'report'), 'report:127.0.0.1');

// The global ceiling is one shared bucket, whoever is calling.
assert.equal(bucketKey(req(IP), 'global', 'all'), 'global:all');
assert.equal(bucketKey(req({ 'x-real-ip': '1.1.1.1' }), 'global', 'all'), 'global:all');

// Kinds do not share a bucket.
assert.notEqual(
  bucketKey(req(IP), 'report', 'u1'),
  bucketKey(req(IP), 'report_pro', 'u1'),
);

// ── tier limits and windows ───────────────────────────────────────────────────
delete process.env.FREE_TIER_REPORTS_PER_MONTH;
delete process.env.PRO_TIER_REPORTS_PER_MONTH;
assert.equal(KINDS.report.limit(), 3, 'free defaults to 3 reports/quarter');
assert.equal(KINDS.report_pro.limit(), 50, 'pro defaults to 50 reports/quarter');

// Both report windows are a quarter, matching quarterly billing.
assert.equal(KINDS.report.windowSecs, QUARTER);
assert.equal(KINDS.report_pro.windowSecs, QUARTER);

// Env overrides are read per call, not frozen at import.
process.env.PRO_TIER_REPORTS_PER_MONTH = '250';
assert.equal(KINDS.report_pro.limit(), 250, 'pro cap is env-overridable at call time');
delete process.env.PRO_TIER_REPORTS_PER_MONTH;
assert.equal(KINDS.report_pro.limit(), 50);

// Pro must be strictly more generous than free, or the upsell is a downgrade.
assert.ok(KINDS.report_pro.limit() > KINDS.report.limit());

// A Pro user who maxes the cap must still be profitable on the cheaper (yearly)
// price, after Stripe's 2.9% + $0.30. Cost is measured, not estimated: Fable 5.2
// at medium effort billed $0.57 a brief across five tickers (bench, Nov 2026).
// Break-even is ~59 briefs; the cap must sit below it.
const COST_PER_REPORT = 0.57;
const NET_PER_QUARTER = (PRICE.year * (1 - 0.029) - 0.30) / 4;
const breakEven = NET_PER_QUARTER / COST_PER_REPORT;
assert.ok(
  KINDS.report_pro.limit() < breakEven,
  `pro cap ${KINDS.report_pro.limit()} must be under the ${breakEven.toFixed(0)}-report break-even`,
);

// The global backstop is the only kind that fails closed.
assert.equal(KINDS.global.failClosed, true);
assert.ok(!KINDS.report.failClosed && !KINDS.report_pro.failClosed);

// ─── split deployment: the Worker forwards the reader's address ─────────────
// Trusted only with the shared secret. Without it — or with a wrong one, or
// with no secret configured at all — the header is somebody typing.
{
  const saved = process.env.PROXY_SECRET;
  const fwd = (secret) => req({ ...IP, 'x-underline-client-ip': '198.51.100.44', ...(secret ? { 'x-underline-proxy-secret': secret } : {}) });
  process.env.PROXY_SECRET = 'correct-horse';
  assert.equal(bucketKey(fwd('correct-horse'), 'anon'), 'anon:198.51.100.44', 'the Worker\'s forwarded address must key the bucket');
  assert.equal(bucketKey(fwd('wrong'), 'anon'), 'anon:203.0.113.9', 'a wrong secret must not be believed');
  assert.equal(bucketKey(fwd(null), 'anon'), 'anon:203.0.113.9', 'no secret, no trust');
  assert.equal(bucketKey(req({ ...IP, 'x-underline-proxy-secret': 'correct-horse', 'x-underline-client-ip': 'all; drop' }), 'anon'), 'anon:203.0.113.9', 'a forwarded value that is not an address is ignored');
  delete process.env.PROXY_SECRET;
  assert.equal(bucketKey(fwd(''), 'anon'), 'anon:203.0.113.9');
  assert.equal(bucketKey(fwd('anything'), 'anon'), 'anon:203.0.113.9', 'with no PROXY_SECRET set the header is never trusted');
  if (saved !== undefined) process.env.PROXY_SECRET = saved;
}

console.log('ratelimit self-check ok');

// ── IPv6 aggregation ──────────────────────────────────────────────────────────
// Every address in one /64 shares a bucket; IPv4 and IPv4-mapped stay as-is.
assert.equal(ipIdentity('2001:db8:1:2:aaaa::1'), '2001:db8:1:2::/64');
assert.equal(ipIdentity('2001:0db8:0001:0002:ffff:1:2:3'), '2001:db8:1:2::/64');
assert.equal(ipIdentity('2001:db8::5'), '2001:db8:0:0::/64');
assert.equal(ipIdentity('::ffff:203.0.113.9'), '203.0.113.9');
assert.equal(ipIdentity('203.0.113.9'), '203.0.113.9');
assert.equal(bucketKey(req({ 'x-real-ip': '2001:db8:1:2::abcd' }), 'anon'), 'anon:2001:db8:1:2::/64');
assert.ok(KINDS.global_anon.failClosed, 'the anonymous share of the ceiling fails closed');
assert.ok(KINDS.global_anon.limit() < KINDS.global.limit(), 'anonymous share is below the whole ceiling');
console.log('ratelimit ipv6 + kinds: ok');

// ── pruning ────────────────────────────────────────────────
// Deleting a row early would hand back a spent allowance, so the cutoff must
// clear every window, including the 90-day report caps.
for (const [kind, cfg] of Object.entries(KINDS)) {
  assert.ok(PRUNE_AFTER_SECS >= cfg.windowSecs, `prune cutoff is inside the ${kind} window`);
}
{
  const NOW = Date.parse('2026-11-23T12:00:00Z');
  const calls = [];
  const fakeDb = (result) => ({
    from: (table) => ({
      delete: (opts) => ({
        lt: async (column, value) => {
          calls.push({ table, opts, column, value });
          if (result instanceof Error) throw result;
          return result;
        },
      }),
    }),
  });
  const warn = console.warn;
  console.warn = () => {};
  assert.equal(await pruneRateLimits(fakeDb({ error: null, count: 4 }), NOW), 4);
  assert.deepEqual(calls[0], {
    table: 'rate_limits',
    opts: { count: 'exact' },
    column: 'window_start',
    value: new Date(NOW - QUARTER * 1000).toISOString(),
  });
  // A failure must never stop the cron.
  assert.equal(await pruneRateLimits(fakeDb({ error: new Error('db down') }), NOW), null);
  assert.equal(await pruneRateLimits(fakeDb(new Error('network')), NOW), null);
  assert.equal(await pruneRateLimits(null, NOW), null);
  console.warn = warn;
}
console.log('ratelimit prune: ok');
