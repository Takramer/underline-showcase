// Underline on Cloudflare Workers.
//
// One Worker does what Vercel did with three things: it serves the built site
// (dist/, through the ASSETS binding), runs the endpoints in api/ (through
// worker/adapter.js, unchanged), and fires the nightly watchlist run (a Cron
// Trigger in wrangler.jsonc instead of the `crons` block in vercel.json).
//
// vercel.json stays the single source for which paths are app pages and which
// security headers go on a response. It is imported here and read at startup,
// so the two hosts cannot drift while both are live. When Vercel is switched
// off, move those two lists into this folder and delete the file.
//
// Phase 1 of the move: hosting only. The database and sign-in are still
// Supabase, reached over HTTPS exactly as before — see docs/CLOUDFLARE.md for
// what comes next and why it is staged.

import vercel from '../vercel.json' with { type: 'json' };
import { runHandler } from './adapter.js';
import { pageMeta, rewritePage, cachedUrls, sitemapXml } from './seo.js';
import { getServiceClient } from '../lib/supabase.js';

import account from '../api/account.js';
import billing from '../api/billing.js';
import calendar from '../api/calendar.js';
import cronWatchlist from '../api/cron-watchlist.js';
import generateReport from '../api/generate-report.js';
import ipo from '../api/ipo.js';
import market from '../api/market.js';
import portfolio from '../api/portfolio.js';
import randomPick from '../api/random-pick.js';
import reports from '../api/reports.js';
import stripeWebhook from '../api/stripe-webhook.js';

// Path → endpoint. Explicit on purpose: a file dropped into api/ is not
// public here until it is listed, and worker/selfcheck.js fails when the list
// and the folder disagree.
export const ROUTES = {
  '/api/account': { handler: account },
  '/api/billing': { handler: billing },
  '/api/calendar': { handler: calendar },
  '/api/cron-watchlist': { handler: cronWatchlist },
  '/api/generate-report': { handler: generateReport },
  '/api/ipo': { handler: ipo },
  '/api/market': { handler: market },
  '/api/portfolio': { handler: portfolio },
  '/api/random-pick': { handler: randomPick },
  '/api/reports': { handler: reports },
  // Signature is checked over the exact bytes Stripe sent.
  '/api/stripe-webhook': { handler: stripeWebhook, raw: true },
};

// "/brief/:ticker/:quarter/:year" and "/(archive|plans)" → anchored patterns.
const toPattern = (source) => new RegExp(`^${source.replace(/:[a-z]+/gi, '[^/]+')}/?$`);
export const PAGE_PATTERNS = (vercel.rewrites || []).map((r) => toPattern(r.source));
const HEADER_RULES = (vercel.headers || []).map((h) => ({ match: toPattern(h.source), headers: h.headers }));

export const isAppPage = (pathname) => pathname === '/' || PAGE_PATTERNS.some((re) => re.test(pathname));

function withHeaders(response, pathname) {
  const res = new Response(response.body, response);
  for (const rule of HEADER_RULES) {
    if (!rule.match.test(pathname)) continue;
    for (const { key, value } of rule.headers) res.headers.set(key, value);
  }
  return res;
}

// ─── The split: what stays on Vercel ─────────────────────────────────────────
// Cloudflare's free plan gives a request 10ms of CPU. Measured on 10 Nov 2026,
// an S-1 reading was killed on 8 calls of 31, and a killed brief generation
// would cost a reader a quota unit with nothing to show for it (the kill never
// reaches the refund). So while HEAVY_ORIGIN is set, these are handed to the
// Vercel deployment at that address and everything else runs here. Unset it
// (after moving to the paid plan) and the Worker runs them itself again.
export function isHeavy(url) {
  const path = url.pathname.replace(/\/+$/, '');
  if (path === '/api/generate-report' || path === '/api/cron-watchlist') return true;
  // One company's reading parses two 15MB prospectuses. The list and the
  // search on the same endpoint are light and stay here.
  return path === '/api/ipo' && url.searchParams.has('cik');
}

async function forwardHeavy(request, env, url) {
  // Vercel keys an anonymous reader on their IP. Without the secret it cannot
  // tell this Worker from a stranger and would ignore the address we send,
  // putting every visitor in one bucket. Refusing is the honest failure.
  if (!env.PROXY_SECRET) return Response.json({ error: 'This part of Underline is not set up yet. Try again shortly.' }, { status: 503 });
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.set('x-underline-client-ip', request.headers.get('cf-connecting-ip') || '');
  headers.set('x-underline-proxy-secret', env.PROXY_SECRET);
  const target = new URL(url.pathname + url.search, env.HEAVY_ORIGIN);
  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual',
  });
  // The body is passed through as a stream; nothing is buffered here.
  return new Response(upstream.body, upstream);
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (env.HEAVY_ORIGIN && isHeavy(url)) return forwardHeavy(request, env, url);
  const hit = ROUTES[url.pathname.replace(/\/+$/, '') || '/'];
  if (hit) {
    // Lets the cron call generate-report inside this Worker instead of over
    // the public internet.
    const selfFetch = (target, init) => route(new Request(new URL(target, url.origin), init), env, ctx);
    return runHandler(hit.handler, request, ctx, { raw: hit.raw, selfFetch });
  }
  if (url.pathname.startsWith('/api/')) return Response.json({ error: 'Not found' }, { status: 404 });

  // An app page is index.html whatever the path; React reads the URL. Any
  // other path is a real file or a real 404 — the list is deliberately not a
  // catch-all, so a mistyped URL does not soft-404 into the home page.
  // No ASSETS binding means an endpoints-only deploy (used to test the API on
  // its own); there is no site to serve, so say so instead of throwing.
  if (!env.ASSETS) return new Response('Not found', { status: 404 });

  // Built per request from the cache, so a brief appears in it the day it is
  // written. Static pages only if the database does not answer.
  if (url.pathname === '/sitemap.xml') {
    const extra = await cachedUrls(getServiceClient());
    return new Response(sitemapXml(extra || []), {
      headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': `public, max-age=${extra ? 3600 : 300}` },
    });
  }

  if (isAppPage(url.pathname)) {
    const page = await env.ASSETS.fetch(new Request(new URL('/', url.origin), request));
    // Title, description, canonical, structured data and the pre-script text
    // for this path (worker/seo.js). Only a real HTML page is rewritten; a
    // HEAD, an error or a not-modified answer passes through untouched.
    if (request.method !== 'GET' || !page.ok || !/text\/html/i.test(page.headers.get('content-type') || '')) return page;
    const meta = await pageMeta(url.pathname);
    return meta ? rewritePage(page, meta) : page;
  }
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    try {
      return withHeaders(await route(request, env, ctx), pathname);
    } catch (err) {
      console.error(JSON.stringify({ at: 'worker.fetch', path: pathname, error: String(err?.stack || err) }));
      return withHeaders(Response.json({ error: 'Something went wrong on our side.' }, { status: 500 }), pathname);
    }
  },

  // The nightly watchlist run. Vercel Cron called the endpoint over HTTP with
  // a bearer token; here the trigger calls the same handler directly with the
  // same token, so its own check still passes and a stranger still cannot.
  async scheduled(controller, env, ctx) {
    const origin = env.PUBLIC_BASE_URL || 'https://underline.invalid';
    const request = new Request(`${origin}/api/cron-watchlist`, {
      headers: { authorization: `Bearer ${env.CRON_SECRET || ''}` },
    });
    const res = await route(request, env, ctx);
    console.log(JSON.stringify({ at: 'worker.scheduled', cron: controller.cron, status: res.status, body: (await res.text()).slice(0, 2000) }));
  },
};
