// ── Routes ────────────────────────────────────────────────────────────────
// Every view used to be React state at "/", so nothing could be linked,
// shared, bookmarked, indexed, or reached with the back button. This maps the
// view names App.jsx already uses onto real URLs, in both directions.
//
// No router dependency: there are eight views and one parameterised path, and
// history.pushState + a popstate listener is the whole of what a router would
// give us here. If the view count triples, revisit.
//
// Any path added here must ALSO be added to the `rewrites` list in
// vercel.json, or the deployed site answers it with the 404 page — the rewrite
// list is deliberately not a catch-all so that unknown paths still 404 for
// real rather than soft-404ing into the home view. routes.selfcheck.js asserts
// the two lists agree.
//
// That note lives here because vercel.json cannot hold it. Vercel validates the
// file against a strict schema and rejects unknown top-level keys, so a
// "_comment" field fails the deployment before the build starts — with no build
// log, since there is no build. Do not add one back.

import { QUARTERS } from "./companies.js";
import { TICKER_RE, yearOk } from "../../lib/plans.js";
import { PAGES } from "../../lib/pages.js";

// Every view: its path and its document title, from the one table the Worker
// also reads (lib/pages.js). "home" is the root and "report" carries
// parameters, so neither has a static path here. A new view is one row in
// PAGES; the header, footer and palette choose their own subsets.
export const VIEWS = Object.fromEntries(
  Object.entries(PAGES).map(([name, p]) => [name, name === "home" ? { title: p.title } : { path: p.path, title: p.title }]),
);

const VIEW_PATHS = Object.fromEntries(
  Object.entries(VIEWS).filter(([, v]) => v.path).map(([name, v]) => [name, v.path]),
);

const PATH_VIEWS = Object.fromEntries(Object.entries(VIEW_PATHS).map(([v, p]) => [p, v]));

// The static paths vercel.json has to rewrite, so the two lists can't drift.
export const STATIC_PATHS = Object.values(VIEW_PATHS);

/** URL for a view. `report` needs the brief; without one it falls back home. */
export function pathFor(view, report) {
  if (view === "report") {
    if (!report?.ticker) return "/";
    return `/brief/${encodeURIComponent(report.ticker)}/${report.quarter}/${report.year}`;
  }
  return VIEW_PATHS[view] || "/";
}

/** URL for one company's S-1 reading. The CIK is EDGAR's company number. */
export function ipoPath(cik) {
  const n = parseInt(cik, 10);
  return Number.isFinite(n) && n > 0 ? `/ipo/${n}` : "/ipo";
}

/**
 * Read a pathname back into { view, brief }. `brief` is set only on a /brief/
 * URL and carries just the three identifiers — resolving those to a report is
 * App.jsx's job, since it may need the network.
 *
 * An unrecognised path lands on home rather than throwing. In production
 * Vercel 404s those before the app ever loads; this only catches a pushState
 * we got wrong ourselves, and a white screen would be a worse answer.
 */
export function parsePath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (PATH_VIEWS[path]) return { view: PATH_VIEWS[path], brief: null };

  // /ipo/<cik>: digits only, ten at most — a company before it lists has no
  // ticker, so EDGAR's own number is the one stable handle.
  const ipo = /^\/ipo\/(\d{1,10})$/.exec(path);
  if (ipo) return { view: "ipo", brief: null, cik: String(parseInt(ipo[1], 10)) };

  const m = /^\/brief\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path);
  if (m) {
    // decodeURIComponent throws a URIError on malformed input ("%zz"), which
    // anyone can put in the address bar. Uncaught, that white-screens the app
    // before React renders anything at all.
    let ticker;
    try { ticker = decodeURIComponent(m[1]).toUpperCase(); } catch { return { view: "home", brief: null }; }
    const quarter = m[2].toUpperCase();
    const year = parseInt(m[3], 10);
    // Validate here as well as on the server: a bad ticker in a hand-edited
    // URL should land on home, not fire a request that can only 400.
    if (TICKER_RE.test(ticker) && QUARTERS.includes(quarter) && yearOk(year)) {
      return { view: "report", brief: { ticker, quarter, year } };
    }
  }
  return { view: "home", brief: null };
}

/** Does this report answer this /brief/ URL? */
export function matchesBrief(report, brief) {
  return (
    !!report && !!brief &&
    report.ticker === brief.ticker &&
    report.quarter === brief.quarter &&
    Number(report.year) === Number(brief.year)
  );
}
