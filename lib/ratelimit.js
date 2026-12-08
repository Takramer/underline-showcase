// Shared per-IP rate limiter, backed by Supabase Postgres.
//
// Lives in /lib (not /api) so Vercel never routes it as an endpoint — only files
// under /api become functions, but the bundler still traces this import into each
// function that uses it.
//
// There is no user auth yet, so the pricing page's Free-tier cap ("5 reports per
// month") is enforced per client IP as an abuse / cost guard — this is what stops
// an unauthenticated loop from running up the Anthropic + third-party API bill.
// The cap is env-configurable (FREE_TIER_REPORTS_PER_MONTH) so a future Pro/auth
// path can raise it without a code change.
//
// The atomic increment lives in the Postgres function public.check_rate_limit
// (see migration create_rate_limits). We call it with the service-role key, which
// bypasses RLS; the rate_limits table is otherwise locked to the public anon key.
//
// If SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are absent, or the DB call errors,
// the limiter FAILS OPEN (allows the request) and logs a warning — availability is
// favored over hard enforcement so a DB blip can't take down report generation.

import { getServiceClient } from './supabase.js';
import { secretMatches, getUserId } from './auth.js';
import { PLANS, ANON_BRIEFS } from './plans.js';

// Per-kind window config. limit() is read per-call so env changes take effect
// on the next warm invocation without a code change.
export const KINDS = {
  // Windows are a QUARTER (90 days), matching quarterly billing and the
  // quarterly earnings cycle. Env var names keep their deployed spelling so an
  // already-set Vercel value is not silently ignored; they mean per-quarter.
  report:     { limit: () => parseInt(process.env.FREE_TIER_REPORTS_PER_MONTH || PLANS.free.briefs, 10), windowSecs: 90 * 24 * 60 * 60 },
  report_pro: { limit: () => parseInt(process.env.PRO_TIER_REPORTS_PER_MONTH || PLANS.pro.briefs, 10), windowSecs: 90 * 24 * 60 * 60 },
  // One brief for a visitor with no account — a taste, not a renewable
  // resource. Keyed on the client IP, which is the only identifier a new tab,
  // a fresh incognito window or a cleared localStorage cannot change. The
  // window is long on purpose: this is meant to be spent once.
  anon:       { limit: () => parseInt(process.env.ANON_REPORTS || ANON_BRIEFS, 10), windowSecs: 30 * 24 * 60 * 60 },
  random:     { limit: () => 60,  windowSecs: 24 * 60 * 60 },
  storage:    { limit: () => 200, windowSecs: 24 * 60 * 60 }, // reports/portfolio CRUD abuse guard
  // The public, cached reads every visitor's home page makes (market strip, Top
  // Five, the week's calendar). They used to share `storage`: a page load spends
  // three or four calls, so fifty visits from one network (an office, a campus,
  // one busy tab) emptied the bucket and the home page went blank for a day,
  // along with the archive sync it shares with. Their own, roomier bucket.
  read:       { limit: () => 3000, windowSecs: 24 * 60 * 60 },
  // The S-1 reader. No model and no paid API behind it, but an uncached read
  // pulls two 15MB prospectuses from EDGAR, which asks its users for restraint.
  ipo:        { limit: () => 120, windowSecs: 24 * 60 * 60 },
  // Deployment-wide ceiling on paid report generations per day, counted in one
  // bucket for everybody. The per-IP and per-user caps above only bound a single
  // caller — a botnet on rotating IPs slips past all of them and the bill is
  // whatever Anthropic + the data APIs charge. This is the backstop that turns
  // "unbounded" into a number, and it is the ONLY kind that fails closed: if we
  // can't consult it, we don't spend. Raise GLOBAL_REPORTS_PER_DAY as traffic grows.
  global:     { limit: () => parseInt(process.env.GLOBAL_REPORTS_PER_DAY || '100', 10), windowSecs: 24 * 60 * 60, failClosed: true },
  // The share of that ceiling anonymous visitors may use. Without it, rotating
  // IPs (one free brief each) could spend the whole day's ceiling and 503
  // generation for paying users. Fail-closed like the ceiling it carves up.
  global_anon: { limit: () => parseInt(process.env.GLOBAL_ANON_REPORTS_PER_DAY || '25', 10), windowSecs: 24 * 60 * 60, failClosed: true },
  // Generation attempts that reach EDGAR before the cost gate (ticker and
  // filing lookups). EDGAR is free but rate-limited per sender, so this bounds
  // how often one caller can make us ask.
  lookup:     { limit: () => 120, windowSecs: 24 * 60 * 60 },
  // Signed-in account actions (archive, billing, deletion), keyed on the
  // verified user so anonymous reads from the same IP cannot spend it.
  account:    { limit: () => 500, windowSecs: 24 * 60 * 60 },
};

// One bucket per IPv6 /64: a single host usually holds a whole /64, so keying
// on the full address gave it billions of fresh allowances. IPv4 (and
// IPv4-mapped IPv6) stays the plain address. Exported for the self-check.
export function ipIdentity(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/%.*$/, '');
  if (!s.includes(':')) return s;
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '') || '0').join(':')}::/64`;
}

// The split deployment: Cloudflare serves the site and hands the heavy
// endpoints to Vercel. Vercel then sees Cloudflare's address on the connection,
// not the reader's — and since an anonymous caller is keyed on their IP, every
// visitor would land in one bucket and the first to arrive would spend
// everyone's free brief. So the Worker passes the reader's address in a header
// and proves it is the Worker with a shared secret (PROXY_SECRET, set on both
// hosts). Without a matching secret the header is ignored: anyone can type a
// header, and believing it would let a caller choose their own bucket.
const IP_SHAPE = /^[0-9a-fA-F:.]{3,45}$/;
function forwardedIp(req) {
  if (!secretMatches(req.headers['x-underline-proxy-secret'], process.env.PROXY_SECRET)) return null;
  const ip = req.headers['x-underline-client-ip'];
  return typeof ip === 'string' && IP_SHAPE.test(ip) ? ipIdentity(ip) : null;
}

// Whether a request that claims to come through the Worker proved it. null
// when it makes no such claim. Lets the split be checked from outside: the
// heavy endpoint echoes this as a header, so "is PROXY_SECRET the same on both
// hosts" has an answer that does not involve reading either secret.
export function proxyTrust(req) {
  if (!req.headers['x-underline-proxy-secret']) return null;
  return secretMatches(req.headers['x-underline-proxy-secret'], process.env.PROXY_SECRET) ? 'trusted' : 'untrusted';
}

function clientIp(req) {
  const forwarded = forwardedIp(req);
  if (forwarded) return forwarded;
  // x-real-ip is set by Vercel from the actual connection and never taken from the
  // client, so it can't be spoofed. x-forwarded-for is only a local-dev fallback:
  // a client-sent XFF can survive in the comma chain, so it must not be primary.
  const real = req.headers['x-real-ip'];
  if (real) return ipIdentity(real);
  const xff = req.headers['x-forwarded-for'];
  if (xff) return ipIdentity(xff.split(',')[0].trim());
  return '127.0.0.1';
}

// Bucket identity: a caller-supplied id (e.g. a verified user id) when given,
// otherwise the client IP. Exported so the self-check can assert the fallback.
export function bucketKey(req, kind, identity) {
  return `${kind}:${identity && typeof identity === 'string' ? identity : clientIp(req)}`;
}

// Returns { ok, limit, remaining, reset }. ok is true when the request is allowed
// (including when disabled or on error — this NEVER throws). reset is a ms epoch.
// `identity` overrides the per-IP key — pass a verified user id so a signed-in
// cap can't be reset by switching networks.
export async function rateLimit(req, kind = 'report', identity) {
  const failClosed = !!(KINDS[kind]?.failClosed);
  try {
    const client = getServiceClient();
    if (!client) return { ok: !failClosed, disabled: true, unavailable: true };

    const cfg = KINDS[kind];
    const limit = cfg.limit();
    const { data, error } = await client.rpc('check_rate_limit', {
      p_bucket: bucketKey(req, kind, identity),
      p_limit: limit,
      p_window_secs: cfg.windowSecs,
    });
    if (error) throw error;

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return { ok: !failClosed, disabled: true, unavailable: true };
    return { ok: row.allowed, limit, remaining: row.remaining, reset: new Date(row.reset_at).getTime() };
  } catch (err) {
    // Per-caller caps favour availability and fail open. The global spend
    // ceiling does the opposite: an outage there means the one guard on the
    // bill is blind, so the request is refused rather than billed.
    console.warn(`[ratelimit] ${kind} check failed — failing ${failClosed ? 'CLOSED' : 'open'}:`, err.message);
    return { ok: !failClosed, disabled: true, unavailable: true };
  }
}

// Reads a bucket's state WITHOUT consuming anything.
//
// check_rate_limit() is an upsert-and-increment, so it cannot answer "how many
// do I have left" — asking would spend one. This reads the stored row and
// repeats that function's arithmetic on it: the same window rule (a window that
// started longer ago than windowSecs is already lapsed, and the next call resets
// the count) and the same greatest(0, limit - count).
//
// Never throws. Returns null when the limiter is unconfigured or unreachable,
// which callers must render as "unknown" — never as zero, which would tell a
// paying user they are out of briefs because a database blipped.
export async function peekRateLimit(req, kind = 'report', identity) {
  try {
    const client = getServiceClient();
    if (!client) return null;
    const cfg = KINDS[kind];
    const limit = cfg.limit();

    const { data, error } = await client
      .from('rate_limits')
      .select('count, window_start')
      .eq('bucket', bucketKey(req, kind, identity))
      .maybeSingle();
    if (error) throw error;

    const windowMs = cfg.windowSecs * 1000;
    const started = data?.window_start ? new Date(data.window_start).getTime() : null;
    // No row at all, or a window that has already lapsed, both mean a full
    // allowance — check_rate_limit restarts the count on the next call either way.
    const lapsed = started == null || started < Date.now() - windowMs;
    const used = lapsed ? 0 : (data.count || 0);
    return {
      limit,
      used,
      remaining: Math.max(0, limit - used),
      reset: (lapsed ? Date.now() : started) + windowMs,
    };
  } catch (err) {
    console.warn(`[ratelimit] ${kind} peek failed:`, err.message);
    return null;
  }
}

// Gives a consumed unit back. rateLimit() increments the moment it is called,
// so a generation that dies after that point would otherwise cost the caller a
// report and return nothing — which is exactly what the pricing page promises
// never happens. Call this on any failure path after the cap was consumed.
//
// Best-effort by design: it never throws and it never blocks the error response.
// Worst case the refund is lost and the caller is charged, which is the same
// behaviour as before this existed.
export async function releaseRateLimit(req, kind = 'report', identity) {
  try {
    const client = getServiceClient();
    if (!client) return false;
    const cfg = KINDS[kind];
    const { error } = await client.rpc('release_rate_limit', {
      p_bucket: bucketKey(req, kind, identity),
      p_window_secs: cfg.windowSecs,
    });
    if (error) throw error;
    return true;
  } catch (err) {
    console.warn(`[ratelimit] ${kind} refund failed — caller keeps the charge:`, err.message);
    return false;
  }
}

// Sets standard RateLimit-* headers (and Retry-After when blocked) on the response.
export function setRateHeaders(res, rl, blocked = false) {
  if (rl.disabled) return;
  if (rl.limit != null) res.setHeader('RateLimit-Limit', String(rl.limit));
  if (rl.remaining != null) res.setHeader('RateLimit-Remaining', String(Math.max(0, rl.remaining)));
  if (rl.reset != null) {
    res.setHeader('RateLimit-Reset', String(Math.ceil(rl.reset / 1000)));
    if (blocked) res.setHeader('Retry-After', String(Math.max(0, Math.ceil((rl.reset - Date.now()) / 1000))));
  }
}

// Rows can hold a client IP in the bucket key, and check_rate_limit resets them
// in place, so without this they stay forever. A row whose window began longer
// ago than the LONGEST window has lapsed for every kind, so deleting it changes
// nothing: the next call inserts count 1, as the reset branch would have.
export const PRUNE_AFTER_SECS = Math.max(...Object.values(KINDS).map((k) => k.windowSecs));

// Best-effort, called by the weekday cron. Never throws: housekeeping must not
// stop the briefs. Returns rows deleted, or null if the delete failed.
export async function pruneRateLimits(db, now = Date.now()) {
  try {
    const cutoff = new Date(now - PRUNE_AFTER_SECS * 1000).toISOString();
    const { error, count } = await db
      .from('rate_limits')
      .delete({ count: 'exact' })
      .lt('window_start', cutoff);
    if (error) throw error;
    return count ?? 0;
  } catch (err) {
    console.warn('[ratelimit] prune failed:', err.message);
    return null;
  }
}

// What a request still owes back, given how far through the cost gate it got.
//
// `check_rate_limit` increments the bucket on EVERY call, denied ones included,
// so a caller who is turned away by their own cap has still spent one unit of
// the global daily ceiling that was charged a moment earlier. That ceiling is
// the only fail-CLOSED guard, so left uncredited a single free user on a retry
// loop walks it to 250 and 503s generation for everybody.
//
// The global unit comes first because it is the one that costs other people.
//
// Once paid work has started (`spent`), the ceiling units stay charged: they
// count money already spent, and refunding them let failed generations run
// up the bill without ever touching the ceiling. The caller's own unit still
// comes back, so a brief we could not build does not cost them one.
export function pendingRefunds(charged, globalCharged, { anonGlobal = false, spent = false } = {}) {
  return [
    ...(globalCharged && !spent ? [{ kind: 'global', identity: 'all' }] : []),
    ...(anonGlobal && !spent ? [{ kind: 'global_anon', identity: 'all' }] : []),
    ...(charged ? [charged] : []),
  ];
}

// Storage-style routes: a signed-in caller is limited on their own account
// bucket, an anonymous one on the per-IP storage bucket. They used to share the
// IP bucket, so anonymous market/calendar reads from the same network could
// lock a user out of their archive, billing and account deletion.
export async function rateLimitCaller(req) {
  const uid = await getUserId(req);
  return uid ? rateLimit(req, 'account', uid) : rateLimit(req, 'storage');
}
