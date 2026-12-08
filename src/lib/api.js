import { AuthClient } from "@supabase/auth-js";

// ─── Supabase Auth (browser) ────────────────────────────────────────────────────
// Uses the public anon key (safe to ship in the bundle). Auth is passwordless:
// the browser asks Supabase to email a one-time magic link, and clicking it signs
// the user in — no password is ever entered, sent, or stored by this app. null if
// the env vars are missing, in which case the auth UI shows a "not configured"
// notice instead of breaking.
//
// The fallbacks are the production project's address and its public key. Both
// are public by design: they are compiled into the bundle either way, and the
// key can reach no table (row-level security, no policies) — it only lets the
// browser talk to Supabase sign-in. They are written here because the site is
// now built in three places (Vercel, GitHub Actions, Cloudflare's own Git
// builds), and a builder without the two VITE_ settings used to ship a site
// whose sign-in silently did nothing. A VITE_ value still wins when set.
const SB_URL = import.meta.env.VITE_SUPABASE_URL || "https://qdbjwhizezgaaydjprva.supabase.co";
const SB_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFkYmp3aGl6ZXpnYWF5ZGpwcnZhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwMTQxMDQsImV4cCI6MjA5ODU5MDEwNH0.8LN4DO9mA8U3rNtr1A4Xwgj--QOl3U0-VnIhiA1KIpY";
// PKCE, not the default implicit flow: implicit accepts any access_token in
// the URL fragment, so a crafted link could sign a visitor in as someone else
// (login CSRF). PKCE only completes a sign-in this browser started, because
// the code verifier lives in this browser's storage. Side effect: a magic link
// must be opened in the browser that requested it.
//
// Only the auth client: the browser never queries a table (every one is
// service-role only), so the rest of supabase-js was ~31 KB gzip of dead
// weight. These options mirror what createClient() built, including the
// storage key, so a session saved by the old client still signs in.
const supabase = SB_URL && SB_ANON
  ? { auth: new AuthClient({
      url: `${SB_URL}/auth/v1`,
      headers: { Authorization: `Bearer ${SB_ANON}`, apikey: SB_ANON },
      storageKey: `sb-${new URL(SB_URL).hostname.split(".")[0]}-auth-token`,
      autoRefreshToken: true, persistSession: true, detectSessionInUrl: true,
      flowType: "pkce",
    }) }
  : null;

const isValidEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Where a sign-in link or Google sends the reader back. Supabase only accepts a
// redirect that matches its allowlist exactly, and the allowlist holds the
// root WITH its trailing slash: `location.origin` has none, failed the match,
// and every sign-in from the Worker fell back to the Site URL, a different
// host behind Vercel's login wall (probed 3 Dec 2026, see
// .scratch/persona-pass/auth.md). The page the reader asked from is kept in
// localStorage (the link opens in a new tab, so sessionStorage would lose it)
// and App returns them there once the session lands.
const RETURN_KEY = "underline:returnTo";
function authReturnUrl() {
  try {
    const here = window.location.pathname + window.location.search;
    if (here !== "/") localStorage.setItem(RETURN_KEY, JSON.stringify({ p: here, t: Date.now() }));
    else localStorage.removeItem(RETURN_KEY);
  } catch {}
  return `${window.location.origin}/`;
}
function takeAuthReturn() {
  try {
    const { p, t } = JSON.parse(localStorage.getItem(RETURN_KEY) || "{}");
    localStorage.removeItem(RETURN_KEY);
    // A link unused for an hour has expired anyway; don't bounce a later visit.
    const fresh = Date.now() - t < 3600e3;
    return fresh && typeof p === "string" && p.startsWith("/") && !p.startsWith("//") ? p : null;
  } catch { return null; }
}

// Sends a passwordless magic link. shouldCreateUser lets first-time emails sign
// up on the same flow, so there's no separate signup step.
async function authMagicLink(email) {
  return supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: authReturnUrl(), shouldCreateUser: true },
  });
}
async function authGoogle() {
  return supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: authReturnUrl() } });
}
async function authSignOut() {
  return supabase.auth.signOut();
}

// ─── localStorage persistence ──────────────────────────────────────────────────
const LS_KEY = "underline:reports";
const LS_PORTFOLIO = "underline:portfolio";

function loadReports() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}
// Deliberately smaller than the 200 the server keeps and React state holds.
// A brief is ~15KB, so 200 of them is ~3MB against a ~5MB localStorage budget
// shared with everything else on the origin — writing the lot would start
// throwing QuotaExceededError and silently lose the cache entirely. 50 is the
// offline paint cache, not the archive; the archive lives in Postgres and
// hydrates over the top on load.
const LS_CACHE_MAX = 50;
function saveReports(reports) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(reports.slice(0, LS_CACHE_MAX))); } catch {}
}
function loadPortfolio() {
  try {
    const raw = localStorage.getItem(LS_PORTFOLIO);
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}
function savePortfolio(p) {
  try { localStorage.setItem(LS_PORTFOLIO, JSON.stringify(p)); } catch {}
}

// Who the localStorage cache belongs to: a user id, or "anon". The cache is a
// copy of server rows, so it may only be synced back to the same owner; without
// this marker a signed-in user's cached archive was copied into the anonymous
// bucket on the next load, and from there into whoever signed in next.
const LS_CACHE_OWNER = "underline:cacheOwner";
function loadCacheOwner() {
  try { return localStorage.getItem(LS_CACHE_OWNER); } catch { return null; }
}
function saveCacheOwner(owner) {
  try { localStorage.setItem(LS_CACHE_OWNER, owner); } catch {}
}
// Sign-out hands the browser a fresh anonymous id, so the next person on this
// browser does not inherit the anonymous archive from before the sign-in.
function rotateClientId() {
  try {
    localStorage.setItem(LS_CLIENT, newClientId());
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_PORTFOLIO);
    localStorage.setItem(LS_CACHE_OWNER, "anon");
  } catch {}
}

// ─── Anonymous client id + Supabase-backed persistence ─────────────────────────
// No user auth yet, so each browser gets a random client id (persisted in
// localStorage) that scopes its reports/portfolio server-side. localStorage still
// acts as an offline cache; Supabase (via the /api endpoints) is the source of truth.
const LS_CLIENT = "underline:clientId";
const newClientId = () => crypto?.randomUUID?.() || `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let memClientId = null; // used only when localStorage is unavailable

function getClientId() {
  try {
    let id = localStorage.getItem(LS_CLIENT);
    if (!id) {
      id = newClientId();
      localStorage.setItem(LS_CLIENT, id);
    }
    return id;
  } catch {
    // localStorage blocked (private mode, cookies off). This used to return the
    // fixed string "anon-fallback", which put every such browser into the SAME
    // server-side owner bucket — they read and wrote each other's reports and
    // portfolios. A per-session random id keeps them isolated; history simply
    // doesn't survive a reload, which is the honest behaviour with no storage.
    return (memClientId ||= newClientId());
  }
}

// When a token is passed the server scopes to the verified user (ignoring clientId);
// otherwise it falls back to the anonymous clientId capability.
function authHeaders(token, clientId) {
  const headers = token
    ? { "Content-Type": "application/json", Authorization: `Bearer ${token}` }
    : { "Content-Type": "application/json" };
  // Not a query param: the anonymous id is a bearer capability and was
  // showing up in request URLs. A verified session still wins server-side.
  if (clientId) headers["X-Client-Id"] = clientId;
  return headers;
}
async function apiGetReports(clientId, token) {
  const r = await fetch("/api/reports", { headers: authHeaders(token, clientId) });
  if (!r.ok) throw new Error("reports fetch failed");
  return r.json();
}
// Writes are optimistic (local state already updated), but an HTTP error must
// still reject so callers' .catch() logging fires — a 413/429 is not a sync.
//
// The status rides on the error because the two failure kinds need opposite
// handling: a 4xx is the server refusing for good (roll the optimistic update
// back), while a network throw means unreachable, and the app is designed to
// keep working off the local cache in that case — rolling back there would
// delete the user's work over a dropped connection.
async function checkOk(r) {
  if (!r.ok) {
    let body = null;
    try { body = await r.json(); } catch {}
    const err = new Error(body?.error || `HTTP ${r.status}`);
    err.status = r.status;
    err.rejected = r.status >= 400 && r.status < 500;
    throw err;
  }
  return r;
}
function apiSaveReport(clientId, report, token) {
  return fetch("/api/reports", { method: "POST", headers: authHeaders(token, clientId), body: JSON.stringify({ clientId, report }) }).then(checkOk);
}
async function apiGetPortfolio(clientId, token) {
  const r = await fetch("/api/portfolio", { headers: authHeaders(token, clientId) });
  if (!r.ok) throw new Error("portfolio fetch failed");
  return r.json();
}
function apiAddTicker(clientId, ticker, token) {
  return fetch("/api/portfolio", { method: "POST", headers: authHeaders(token, clientId), body: JSON.stringify({ clientId, ticker }) }).then(checkOk);
}
function apiRemoveTicker(clientId, ticker, token) {
  return fetch("/api/portfolio", { method: "DELETE", headers: authHeaders(token, clientId), body: JSON.stringify({ clientId, ticker }) }).then(checkOk);
}
// Erases every row this app holds for the caller, and the account itself when
// signed in. The local cache goes too — leaving it would repaint the archive
// the user just deleted, from a copy the server no longer has.
async function apiDeleteAccount(clientId, token) {
  const r = await fetch("/api/account", { method: "DELETE", headers: authHeaders(token, clientId), body: JSON.stringify({ clientId }) }).then(checkOk);
  try {
    localStorage.removeItem(LS_KEY);
    localStorage.removeItem(LS_PORTFOLIO);
    localStorage.removeItem(LS_CLIENT);
    // The Supabase session too. signOut() reaches the server to revoke it, and
    // the user it belongs to no longer exists — so that call can fail and leave
    // the token sitting here, booting the app as a signed-in ghost whose every
    // request 401s. Deleting the key locally is what actually has to happen.
    Object.keys(localStorage).filter((k) => k.startsWith("sb-")).forEach((k) => localStorage.removeItem(k));
  } catch {}
  return r.json();
}

// ─── Stripe billing (signed-in users only) ─────────────────────────────────────
async function apiBillingStatus(token) {
  const r = await fetch("/api/billing", { headers: authHeaders(token) });
  if (!r.ok) throw new Error("billing fetch failed");
  return r.json();
}
// Both return { url } — caller redirects the browser to Stripe.
async function apiCheckout(token, interval) {
  const r = await fetch("/api/billing", { method: "POST", headers: authHeaders(token), body: JSON.stringify({ action: "checkout", interval }) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "checkout failed");
  return data;
}
async function apiBillingPortal(token) {
  const r = await fetch("/api/billing", { method: "POST", headers: authHeaders(token), body: JSON.stringify({ action: "portal" }) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error || "portal failed");
  return data;
}

// ─── Real report API call ──────────────────────────────────────────────────────
async function fetchRealReport(ticker, quarter, year, token, signal) {
  let res;
  try {
    res = await fetch("/api/generate-report", {
      method: "POST",
      headers: authHeaders(token),
      body: JSON.stringify({ ticker, quarter, year }),
      signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new Error("Couldn't reach Underline. Check your connection and try again.");
  }
  // The endpoint answers JSON on every path it controls, but a gateway timeout,
  // a 502 or a cold-start failure returns HTML or nothing at all — and .json()
  // then throws "Unexpected end of JSON input" straight at the user. Since the
  // mock fallback that used to swallow this is gone, the message is now the
  // whole response, so it has to be one a person can act on.
  let data = null;
  try { data = await res.json(); } catch {}
  if (!data) {
    if (res.ok) throw new Error("The brief came back empty, which shouldn't happen. Please try again in a moment.");
    throw Object.assign(
      new Error(res.status >= 500
        ? "We couldn't build this brief right now, and it hasn't counted against your briefs. Please try again shortly."
        : `Couldn't build this brief (error ${res.status}).`),
      { status: res.status }
    );
  }
  if (!res.ok) {
    const err = new Error(data.error || "We couldn't build this brief.");
    err.status = res.status;
    err.fairUse = !!data.fairUse;   // Pro hit the fair-use cap — not an upsell moment
    err.needsAuth = !!data.needsAuth; // generating requires a free account
    throw err;
  }
  return data;
}

// Read a brief that already exists, for opening a /brief/… URL. Same endpoint,
// but `cachedOnly` makes it refuse to build one: following a link must never
// spend the reader's quarterly allowance. A brief that hasn't been built comes
// back 404 and the caller offers to generate it instead.
async function fetchCachedReport({ ticker, quarter, year }, token) {
  const res = await fetch("/api/generate-report", {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ ticker, quarter, year, cachedOnly: true }),
  });
  if (!res.ok) throw new Error("not cached");
  return res.json();
}

// Market context for the shell: index moves, the accent tone, the 10-year, the
// Top Five, season progress. Never throws — the UI shows what came back.
async function apiMarket() {
  try {
    const r = await fetch("/api/market");
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

// Earnings calendar. `week` is an offset from the current week. The token
// matters: browsing past this week is a Pro line, and the server decides —
// without it every caller is treated as free and pinned to week 0.
async function apiCalendar(week = 0, token) {
  try {
    const r = await fetch(`/api/calendar?week=${week}`, { headers: authHeaders(token) });
    if (!r.ok) return null;
    return withDevPrices(await r.json());
  } catch { return null; }
}

// The S-1 reader. `params` is {} for the latest filings, { q } to search, or
// { cik } for one reading. The token matters on a reading: the server strips
// the Pro sections for a free caller. Always resolves to an object; a failure
// carries `error` as a sentence, like fetchRealReport.
async function apiIpo(params = {}, token) {
  const qs = new URLSearchParams(params).toString();
  try {
    const r = await fetch(`/api/ipo${qs ? `?${qs}` : ""}`, { headers: authHeaders(token) });
    const body = await r.json().catch(() => null);
    if (!r.ok) return { error: body?.error || "Could not reach the filing reader. Try again in a minute.", status: r.status, company: body?.company };
    return body || { error: "The filing reader sent back nothing." };
  } catch {
    return { error: "Could not reach the filing reader. Check your connection and try again." };
  }
}

// The dev server proxies /api at production, which does not yet send a last
// price. /__prices fills that in so the penny-stock filter has something to
// read. Production stamps the price on the payload and this is a no-op.
async function withDevPrices(data) {
  if (!import.meta.env.DEV || !data?.days) return data;
  const missing = [];
  for (const day of data.days) {
    for (const e of day.entries || []) if (e.price == null && e.ticker) missing.push(e.ticker);
  }
  if (!missing.length) return data;
  try {
    const r = await fetch("/__prices?symbols=" + encodeURIComponent([...new Set(missing)].join(",")), {
      signal: AbortSignal.timeout(8000),
    });
    const j = r.ok ? await r.json() : null;
    if (!j?.prices) return data;
    return {
      ...data,
      days: data.days.map((day) => ({
        ...day,
        entries: (day.entries || []).map((e) => {
          const p = j.prices[e.ticker];
          return typeof p === "number" ? { ...e, price: p } : e;
        }),
      })),
    };
  } catch { return data; }
}

// Next scheduled report date per symbol, for the watchlist.
async function apiNextReports(symbols) {
  if (!symbols?.length) return {};
  try {
    const r = await fetch(`/api/calendar?symbols=${encodeURIComponent(symbols.join(","))}`);
    if (!r.ok) return {};
    const j = await r.json();
    return j.next || {};
  } catch { return {}; }
}

export { supabase, isValidEmail, authMagicLink, authGoogle, authSignOut, takeAuthReturn,
  loadReports, saveReports, loadPortfolio, savePortfolio, getClientId,
  loadCacheOwner, saveCacheOwner, rotateClientId,
  apiGetReports, apiSaveReport, apiGetPortfolio, apiAddTicker, apiRemoveTicker, fetchRealReport,
  fetchCachedReport,
  apiDeleteAccount,
  apiBillingStatus, apiCheckout, apiBillingPortal,
  apiMarket, apiCalendar, apiNextReports, apiIpo };
