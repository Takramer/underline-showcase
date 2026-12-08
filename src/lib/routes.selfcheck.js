// Self-check for URL routing: parsePath is a parser fed straight from the
// address bar, so it has to be total — every string in, a usable view out.
// Run: node src/lib/routes.selfcheck.js
// ponytail: plain asserts, no framework — matches lib/selfcheck.js.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathFor, parsePath, matchesBrief, ipoPath, STATIC_PATHS } from './routes.js';

// ─── static views round-trip ─────────────────────────────────────────────────
for (const view of ['archive', 'watchlist', 'calendar', 'plans', 'billing', 'legal']) {
  const path = pathFor(view);
  assert.equal(parsePath(path).view, view, `${view} should round-trip through ${path}`);
  assert.ok(STATIC_PATHS.includes(path), `${path} must be in STATIC_PATHS so vercel.json can rewrite it`);
}
assert.equal(pathFor('home'), '/');
assert.equal(parsePath('/').view, 'home');

// A trailing slash is the same page, not a 404 — Vercel is set to
// trailingSlash:false but a hand-typed URL still reaches the client.
assert.equal(parsePath('/plans/').view, 'plans');
// Class shares carry a dash or a dot; both must open, and so must next year.
assert.equal(parsePath('/brief/BRK-B/Q2/2026').brief?.ticker, 'BRK-B');
assert.equal(parsePath(`/brief/AAPL/Q1/${new Date().getFullYear() + 1}`).view, 'report');
assert.equal(parsePath('/brief/AAPL/Q1/2008').view, 'home', 'before EDGAR XBRL');
assert.equal(parsePath('/plans//').view, 'plans');
assert.equal(parsePath('').view, 'home');

// ─── brief URLs ──────────────────────────────────────────────────────────────
const brief = { ticker: 'AAPL', quarter: 'Q2', year: 2026 };
assert.equal(pathFor('report', brief), '/brief/AAPL/Q2/2026');

const parsed = parsePath('/brief/AAPL/Q2/2026');
assert.equal(parsed.view, 'report');
assert.deepEqual(parsed.brief, brief);

// Lowercase in a typed or copied URL still resolves.
assert.deepEqual(parsePath('/brief/aapl/q2/2026').brief, brief);

// Tickers with a dot or a dash (BRK.B, BF-B) survive the round trip.
for (const t of ['BRK.B', 'BF-B']) {
  const p = pathFor('report', { ...brief, ticker: t });
  assert.equal(parsePath(p).brief.ticker, t, `${t} should survive ${p}`);
}

// A report with no ticker must not produce "/brief/undefined/..." — the server
// would 400 it and the reader would see a dead link.
assert.equal(pathFor('report', null), '/');
assert.equal(pathFor('report', {}), '/');

// ─── everything invalid lands on home, nothing throws ────────────────────────
const junk = [
  '/brief/AAPL/Q2',                 // too few segments
  '/brief/AAPL/Q2/2026/extra',      // too many
  '/brief/TOOLONGTICKER/Q2/2026',   // fails the ticker shape
  '/brief/AAPL/Q5/2026',            // not a quarter
  '/brief/AAPL/Q2/1999',            // before XBRL in EDGAR
  '/brief/AAPL/Q2/2031',            // past the server's window
  '/brief/AAPL/Q2/notayear',
  '/brief///',
  '/nope',
  '/plans/extra',
  '/%E2%9C%93',                     // a non-ASCII escape
  '/brief/%zz/Q2/2026',             // malformed percent-encoding
  // Punctuation-only "tickers". The old /^[A-Z.-]{1,7}$/ accepted all of these
  // because it never required a letter. Contained downstream — getCIK is an
  // allowlist lookup against SEC's own ticker map, so ".." 404s rather than
  // reaching anything — but a validator that accepts ".." is one refactor away
  // from mattering. Every real US ticker starts with a letter.
  '/brief/../Q2/2026',
  '/brief/.../Q2/2026',
  '/brief/-/Q2/2026',
  '/brief/.-/Q2/2026',
];
for (const path of junk) {
  const out = parsePath(path);
  assert.equal(out.view, 'home', `${path} should fall back to home, got ${out.view}`);
  assert.equal(out.brief, null, `${path} should carry no brief`);
}

// ─── matchesBrief ────────────────────────────────────────────────────────────
// The archive stores year as a number, a parsed URL as a number, but a report
// round-tripped through JSON or a <select> can hold "2026". Both must match, or
// opening a shared link re-fetches a brief that is already on screen.
assert.ok(matchesBrief({ ticker: 'AAPL', quarter: 'Q2', year: 2026 }, brief));
assert.ok(matchesBrief({ ticker: 'AAPL', quarter: 'Q2', year: '2026' }, brief));
assert.ok(!matchesBrief({ ticker: 'MSFT', quarter: 'Q2', year: 2026 }, brief));
assert.ok(!matchesBrief({ ticker: 'AAPL', quarter: 'Q1', year: 2026 }, brief));
assert.ok(!matchesBrief(null, brief));
assert.ok(!matchesBrief({ ticker: 'AAPL', quarter: 'Q2', year: 2026 }, null));

// ─── vercel.json has to know about every route ───────────────────────────────
// The failure this catches: add a view, forget the rewrite, and the path works
// in `vite preview` (which falls back to index.html for everything) but 404s in
// production. That is the worst shape of bug — invisible until it is live.
const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url)));
const sources = (vercel.rewrites || []).map((r) => r.source).join(' ');

// vercel.json must survive Vercel's schema validation. An unknown top-level key
// fails the deployment BEFORE the build starts, so there is no build log to read
// and the site silently keeps serving the previous version — which is exactly
// what a "_comment_rewrites" key did on 2026-08-15. JSON has no comments; notes
// about this file go in routes.js.
const VERCEL_KEYS = new Set([
  'buildCommand', 'outputDirectory', 'framework', 'installCommand', 'devCommand',
  'ignoreCommand', 'trailingSlash', 'cleanUrls', 'rewrites', 'redirects', 'headers',
  'functions', 'crons', 'regions', 'public', 'git', 'images', 'redirectsSource',
]);
for (const key of Object.keys(vercel)) {
  assert.ok(
    VERCEL_KEYS.has(key),
    `vercel.json has top-level key "${key}" — Vercel rejects unknown keys and the deploy will fail with no build log. ` +
      `If it is a real Vercel option, add it to VERCEL_KEYS here.`
  );
}

for (const path of STATIC_PATHS) {
  assert.ok(
    sources.includes(path.slice(1)),
    `${path} is a route but no vercel.json rewrite mentions it — it would 404 in production`
  );
}
assert.ok(sources.includes('/brief/'), 'vercel.json must rewrite /brief/ URLs');

// ─── S-1 readings ────────────────────────────────────────────────────────────
assert.equal(ipoPath('0002130357'), '/ipo/2130357');
assert.equal(ipoPath('junk'), '/ipo', 'a bad CIK falls back to the list, never "/ipo/NaN"');
assert.deepEqual(parsePath('/ipo/2130357'), { view: 'ipo', brief: null, cik: '2130357' });
assert.equal(parsePath('/ipo').view, 'ipo');
for (const path of ['/ipo/abc', '/ipo/12345678901', '/ipo/123/extra', '/ipo/-1']) {
  assert.equal(parsePath(path).view, 'home', `${path} should fall back to home`);
}
assert.ok(sources.includes('/ipo/:cik'), 'vercel.json must rewrite /ipo/<cik> URLs');
// The rewrite list must NOT be a catch-all, or public/404.html never gets used
// and every unknown path soft-404s into the home view.
assert.ok(!sources.includes('/(.*)'), 'rewrites must not be a catch-all — it would defeat 404.html');

console.log('routes.selfcheck.js — ok');
