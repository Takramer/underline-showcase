// Self-check for the Cloudflare Worker entry. Runs in plain Node, no network.
//   node worker/selfcheck.js
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import worker, { ROUTES, isAppPage, isHeavy } from './index.js';
import { runHandler } from './adapter.js';
import { STATIC_PATHS } from '../src/lib/routes.js';

// ─── every endpoint is routed, and nothing else is ───────────────────────────
// Vercel publishes a file by its being in api/. Here the list is explicit, so
// the failure to guard against is a new endpoint that works on one host only.
const files = (await readdir(new URL('../api/', import.meta.url))).filter((f) => f.endsWith('.js')).map((f) => `/api/${f.replace(/\.js$/, '')}`);
assert.deepEqual(Object.keys(ROUTES).sort(), files.sort(), 'worker ROUTES must list exactly the files in api/');
assert.equal(ROUTES['/api/stripe-webhook'].raw, true, 'the Stripe webhook must receive raw bytes');
assert.equal(Object.values(ROUTES).filter((r) => r.raw).length, 1, 'only the webhook reads the raw body');

// ─── app pages: the same list the browser router and vercel.json use ─────────
for (const path of ['/', ...STATIC_PATHS, '/brief/AAPL/Q2/2026', '/ipo/2130357']) {
  assert.ok(isAppPage(path), `${path} should be served index.html`);
}
for (const path of ['/nope', '/brief/AAPL', '/ipo/1/2', '/assets/index.js', '/archive/extra', '/api/ipo']) {
  assert.ok(!isAppPage(path), `${path} must not soft-404 into the app`);
}

// ─── the adapter ─────────────────────────────────────────────────────────────
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
const call = (handler, url, init, opts) => runHandler(handler, new Request(url, init), ctx, opts);

// query, parsed JSON body, status and header chaining
let r = await call((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(201).json({ q: req.query.q, n: req.body.n, m: req.method });
}, 'https://x.test/api/t?q=hi', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"n":7}' });
assert.equal(r.status, 201);
assert.equal(r.headers.get('cache-control'), 'no-store');
assert.deepEqual(await r.json(), { q: 'hi', n: 7, m: 'POST' });

// The caller's address comes from Cloudflare, never from the caller. The rate
// limiter trusts x-real-ip; a client able to set it mints itself free briefs.
r = await call((req, res) => res.json({ ip: req.headers['x-real-ip'], xff: req.headers['x-forwarded-for'] ?? null }),
  'https://x.test/api/t', { headers: { 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '203.0.113.9' } });
assert.deepEqual(await r.json(), { ip: '203.0.113.9', xff: null });
r = await call((req, res) => res.json({ ip: req.headers['x-real-ip'] }), 'https://x.test/api/t', { headers: { 'x-real-ip': '6.6.6.6' } });
assert.equal((await r.json()).ip, '127.0.0.1', 'a client-sent x-real-ip must be discarded');

// raw mode: the exact bytes, and req.body left alone
r = await call(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return res.json({ raw: Buffer.concat(chunks).toString(), body: req.body ?? null });
}, 'https://x.test/api/t', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{ "a" : 1 }' }, { raw: true });
assert.deepEqual(await r.json(), { raw: '{ "a" : 1 }', body: null });

// malformed JSON is the caller's fault, not a crash
r = await call((req, res) => res.json({}), 'https://x.test/api/t', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
assert.equal(r.status, 400);

// a throw becomes a 500 with a sentence, and never leaks the error text
r = await call(() => { throw new Error('secret detail'); }, 'https://x.test/api/t');
assert.equal(r.status, 500);
assert.ok(!(await r.text()).includes('secret detail'));

// a handler that returns without answering must not hang the request
r = await call(() => {}, 'https://x.test/api/t');
assert.equal(r.status, 204);

// work after the answer is kept alive, not dropped
let later = false;
r = await call(async (req, res) => { res.json({ ok: true }); await new Promise((d) => setTimeout(d, 20)); later = true; }, 'https://x.test/api/t');
assert.equal(later, false, 'the response must not wait for trailing work');
await Promise.all(pending);
assert.equal(later, true, 'trailing work must be handed to waitUntil');

// ─── the split: heavy endpoints go to Vercel, with the reader's address ──────
const u = (p) => new URL(`https://x.test${p}`);
for (const p of ['/api/generate-report', '/api/cron-watchlist', '/api/ipo?cik=2130357']) assert.ok(isHeavy(u(p)), `${p} is heavy`);
for (const p of ['/api/ipo', '/api/ipo?q=figma', '/api/market', '/api/billing', '/api/stripe-webhook', '/api/reports']) assert.ok(!isHeavy(u(p)), `${p} runs on the Worker`);

const realFetch = globalThis.fetch;
let seen = null;
globalThis.fetch = async (target, init) => { seen = { url: String(target), headers: init.headers, method: init.method }; return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }); };
try {
  const env = { HEAVY_ORIGIN: 'https://vercel.test', PROXY_SECRET: 's3cret' };
  const hit = await worker.fetch(new Request('https://x.test/api/ipo?cik=2130357', { headers: { 'cf-connecting-ip': '203.0.113.9', 'x-underline-client-ip': '6.6.6.6', authorization: 'Bearer abc' } }), env, ctx);
  assert.equal(hit.status, 200);
  assert.equal(seen.url, 'https://vercel.test/api/ipo?cik=2130357');
  assert.equal(seen.headers.get('x-underline-client-ip'), '203.0.113.9', 'the forwarded address is Cloudflare\'s, not one the caller sent');
  assert.equal(seen.headers.get('x-underline-proxy-secret'), 's3cret');
  assert.equal(seen.headers.get('authorization'), 'Bearer abc', 'the sign-in token must reach Vercel');

  // No secret: refuse, rather than forward and put every reader in one bucket.
  seen = null;
  const refused = await worker.fetch(new Request('https://x.test/api/generate-report', { method: 'POST', body: '{}' }), { HEAVY_ORIGIN: 'https://vercel.test' }, ctx);
  assert.equal(refused.status, 503);
  assert.equal(seen, null, 'nothing may be forwarded without the shared secret');

  // Light endpoints never leave the Worker.
  await worker.fetch(new Request('https://x.test/api/ipo?q=a'), env, ctx);
  assert.equal(seen, null, 'a light endpoint must not be forwarded');
} finally { globalThis.fetch = realFetch; }

// ─── what the raw HTML says (worker/seo.js) ──────────────────────────────────
// Every crawler but Google's and Apple's reads only this, so each path has to
// carry its own title, canonical and text, and a brief's text has to be the
// free copy and nothing more.
{
  const { resolveRoute, pageMeta, cachedUrls, pageBody, sitemapXml, esc } = await import('./seo.js');
  const { createClient } = await import('@supabase/supabase-js');
  const { PAGES, SITE } = await import('../lib/pages.js');

  assert.deepEqual(resolveRoute('/brief/tsla/q3/2026'), { kind: 'brief', ticker: 'TSLA', quarter: 'Q3', year: 2026 });
  assert.deepEqual(resolveRoute('/ipo/0002130357'), { kind: 'ipo', cik: '2130357' });
  assert.deepEqual(resolveRoute('/plans/'), { kind: 'page', view: 'plans' });
  for (const bad of ['/brief/%zz/Q1/2026', '/brief/AAPL/Q5/2026', '/nope', '/brief/AAPL/Q1/1999']) assert.equal(resolveRoute(bad), null, bad);

  // Every static page: its own canonical, and the right indexing call.
  for (const [view, page] of Object.entries(PAGES)) {
    if (!page.path) continue;
    const m = await pageMeta(page.path, null);
    assert.equal(m.canonical, SITE + page.path, `${view} canonical`);
    assert.equal(m.title, page.title);
    assert.equal(!!m.noindex, page.index === false, `${view} noindex`);
    const ld = JSON.parse(m.ld);
    assert.ok(!JSON.stringify(ld).includes('FAQPage'), 'no FAQPage markup: Google dropped it, and it did not match the page');
  }
  assert.equal(pageBody('home'), null, 'home keeps the shell index.html ships');
  assert.ok(pageBody('plans').includes('Before you decide'), 'the plans shell carries the questions the page shows');

  // A brief: the cached copy gated as an anonymous reader gets it. A Pro
  // section in the raw HTML would hand it to anyone who views source.
  const brief = {
    _v: (await import('../lib/reportcache.js')).CACHE_VERSION,
    ticker: 'TSLA', quarter: 'Q3', year: 2026, company: 'Tesla, Inc.', generatedAt: 'Nov 3, 2026', score: 62,
    summary: 'Spending on SI consumed most of gross profit. Revenue was <b>$28.05B</b>.',
    financials: { eps: { label: 'EPS (Diluted)', value: '$0.22', note: 'three months' }, revenue: { label: 'Revenue', value: '$28.05B', note: 'three months', change: '-0.2% YoY' } },
    scorecard: { total: 62, breakdown: [{ label: 'Balance Sheet', score: 82 }] },
    theSetup: { scenarios: [{ title: 'PRO-ONLY-SCENARIO' }], gradeMover: 'PRO-ONLY-MOVER' },
    hindsight: [{ quarter: 'Q2 2026', revenue: 'PRO-ONLY-ROW' }, { quarter: 'Q3 2026', revenue: '$28.05B' }],
    source: { form: '10-Q', period: '2026-09-30', filed: '2026-10-22', url: 'https://www.sec.gov/Archives/edgar/data/1318605/x/tsla.htm' },
  };
  // A real supabase-js client over a stubbed network: the queries the Worker
  // sends are the ones checked here.
  let respond = async () => Response.json([]);
  const db = createClient('https://db.test', 'sb_secret_selfcheck', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (target, init) => respond(decodeURIComponent(String(target)), init) },
  });
  respond = async (url) => {
    if (url.includes('id=eq.TSLA-Q3-2026')) return Response.json([{ data: brief, created_at: '2026-11-03T23:38:00Z' }]);
    if (url.includes('id=match.')) return Response.json([{ id: 'TSLA-Q3-2026', created_at: '2026-11-03T23:38:00Z', v: String(brief._v) }, { id: 'OLD-Q1-2024', created_at: '2025-01-01T00:00:00Z', v: '1' }]);
    if (url.includes('id=like.s1-')) return Response.json([{ id: 's1-2130357-0001628280-26-072484-v3', created_at: '2026-11-10T15:32:21Z' }, { id: 's1-2130357-0001628280-26-068676-v3', created_at: '2026-11-09T00:00:00Z' }]);
    return Response.json([]);
  };
  {
    const m = await pageMeta('/brief/TSLA/Q3/2026', db);
    assert.equal(m.title, 'Tesla, Inc. (TSLA) Q3 2026 earnings brief — Underline');
    assert.equal(m.canonical, `${SITE}/brief/TSLA/Q3/2026`);
    assert.ok(!m.noindex);
    for (const leak of ['PRO-ONLY-SCENARIO', 'PRO-ONLY-MOVER', 'PRO-ONLY-ROW']) {
      assert.ok(!m.body.includes(leak) && !m.ld.includes(leak), `${leak} must not reach the raw HTML`);
    }
    assert.ok(m.body.indexOf('Revenue') < m.body.indexOf('EPS (Diluted)'), 'figures in pipeline order, not JSONB key order');
    assert.ok(m.body.includes('&lt;b&gt;') && !m.body.includes('<b>$28'), 'brief text is escaped');
    assert.ok(m.body.includes('https://www.sec.gov/Archives/edgar/data/1318605/x/tsla.htm'), 'the source filing is linked');
    const art = JSON.parse(m.ld)['@graph'].find((n) => [].concat(n['@type']).includes('Article'));
    assert.equal(art.about.tickerSymbol, 'TSLA');
    assert.equal(art.isBasedOn, brief.source.url);
    assert.equal(art.author['@id'], `${SITE}/#org`, 'authored by the organization, never an invented person');

    // The sitemap: current-version briefs only, one row per company's S-1.
    const urls = await cachedUrls(db);
    assert.deepEqual(urls.map((u) => u.loc), ['/brief/TSLA/Q3/2026', '/ipo/2130357']);

    // Not built: noindex. Database down: unknown, so stay indexable.
    assert.equal((await pageMeta('/brief/AAPL/Q1/2026', db)).noindex, true);
    respond = async () => new Response('{"message":"down"}', { status: 503, headers: { 'content-type': 'application/json' } });
    assert.equal(!!(await pageMeta('/brief/TSLA/Q3/2026', db)).noindex, false, 'an unreachable cache must not deindex a brief');
    assert.equal(await cachedUrls(db), undefined);
    assert.equal(!!(await pageMeta('/brief/TSLA/Q3/2026', null)).noindex, false, 'no client at all is unknown too');
    // A stale cache version is a miss in the app, so it is one here.
    respond = async () => Response.json([{ data: { ...brief, _v: 1 }, created_at: '2026-01-01T00:00:00Z' }]);
    assert.equal((await pageMeta('/brief/TSLA/Q3/2026', db)).noindex, true);
  }

  const xml = sitemapXml([{ loc: '/brief/TSLA/Q3/2026', lastmod: '2026-11-03T23:38:00Z' }]);
  assert.ok(!/priority|changefreq/.test(xml), 'Google ignores priority and changefreq');
  assert.ok(xml.includes(`<loc>${SITE}/brief/TSLA/Q3/2026</loc><lastmod>2026-11-03T23:38:00.000Z</lastmod>`));
  assert.ok(!xml.includes('/billing') && !xml.includes('/archive'), 'personal pages stay out of the sitemap');
  assert.equal(esc('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
}

console.log('worker selfcheck ok');
