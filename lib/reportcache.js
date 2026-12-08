// Shared, cross-user cache for generated reports — keyed by ticker+quarter+year,
// not by owner. A report for AAPL Q3 2026 is the same for every user, so the
// first generation is persisted here and every later request for the same
// ticker/quarter/year is served from it instead of re-running EDGAR + Claude.
//
// Fails open: on any Supabase error this returns null / no-ops so a cache
// outage degrades to "always regenerate," never to a hard failure.

import { getServiceClient } from './supabase.js';

// Bump when the report schema or the generating model changes in a way that
// makes old cached briefs stale. A row with an older (or missing) version is
// treated as a cache MISS on the serve path, so the next request regenerates
// it in place — briefs from before the three EDGAR sections existed stop being
// re-served forever. Regeneration is lazy and bounded by the same rate limits
// as any generation; nothing sweeps the table.
//   v2 — 2026-08-09: versioning introduced; pre-v2 rows lack Standing /
//        Insider Activity / Risk Language and are regenerated on demand.
//   v3 — 2026-10-11: What changed (filing diff, 8-K flags, short interest,
//        said vs did, price reaction); NVDA-style outlooks now reach the prompt.
//   v4 — 2026-10-12: the reader rule; briefs written for retail readers.
//   v5 — 2026-10-12: release tables, results-of-operations MD&A, spaced headings.
//   v6 — 2026-11-12: other SEC filings (material 8-K items quoted, offerings,
//        merger and tender documents, late or amended reports, 13D/13G
//        stakes) reach the prompt and render as their own section.
//   v7 — 2026-12-03: the three statements and an eight-quarter trend
//        (lib/statements.js) reach the prompt and the report.
//   v8 — 2026-12-08: the analyst estimate is the fiscal year covering the brief
//        (it was FY2030/2031 on every Top Five brief, and its band fed the desk).
export const CACHE_VERSION = 8;

export function cacheKey(ticker, quarter, year) {
  return `${ticker}-${quarter}-${year}`;
}

// `anyVersion` is for readers that want the historical judgment, not the
// current schema — Hindsight reads only the stored grade, and a grade is a
// statement about a specific quarter that a schema bump does not invalidate.
export async function getCachedReport(key, { anyVersion = false } = {}) {
  const report = await readRow(key);
  if (!report) return null;
  if (!anyVersion && report._v !== CACHE_VERSION) return null;
  return report;
}

// created_at is stamped on every write, not only the first. The upsert used
// to leave it at the first insert, so a brief regenerated after a version
// bump kept the old date; the sitemap's <lastmod> and the brief's
// dateModified read this column, and Google trusts lastmod only when it is
// accurate.
export const saveCachedReport = (key, report) => writeRow(key, { ...report, _v: CACHE_VERSION }, { stamp: true });

// The same table also holds a few non-report rows: the market snapshot, a
// calendar week, the last-price store. Their ids start with `__`, so they can
// never collide with a TICKER-Qn-YYYY key.
export async function readRow(id) {
  const db = getServiceClient();
  if (!db) return null;
  const { data, error } = await db.from('report_cache').select('data').eq('id', id).maybeSingle();
  if (error) { console.warn('[reportcache] read failed:', id, error.message); return null; }
  return data?.data ?? null;
}

export async function writeRow(id, data, { stamp = false } = {}) {
  const db = getServiceClient();
  if (!db) return;
  const { error } = await db.from('report_cache').upsert(stamp ? { id, data, created_at: new Date().toISOString() } : { id, data });
  if (error) console.warn('[reportcache] write failed:', id, error.message);
}

/** Which of `keys` hold a brief the serve path would return. One query; null if it failed. */
export async function cachedKeys(keys) {
  const db = getServiceClient();
  if (!db || !keys.length) return null;
  const { data, error } = await db.from('report_cache').select('id, v:data->_v').in('id', keys);
  if (error) { console.warn('[reportcache] key read failed:', error.message); return null; }
  return new Set(data.filter((r) => Number(r.v) === CACHE_VERSION).map((r) => r.id));
}

// ── Unversioned blobs ───────────────────────────────────────────────────────
// For things whose key already says everything that could make them stale. An
// S-1 reading is keyed by the filing's accession number and the reader's
// version: a filing never changes after it is filed, so its row is written
// once and is right forever. Same table, same fail-open rule.
export async function getCachedBlob(id) {
  const db = getServiceClient();
  if (!db) return null;
  const { data, error } = await db.from('report_cache').select('data, created_at').eq('id', id).maybeSingle();
  if (error) { console.warn('[reportcache] blob read failed:', error.message); return null; }
  return data ? { data: data.data, at: new Date(data.created_at).getTime() } : null;
}

export async function saveCachedBlob(id, blob) {
  const db = getServiceClient();
  if (!db) return;
  const { error } = await db.from('report_cache').upsert({ id, data: blob, created_at: new Date().toISOString() });
  if (error) console.warn('[reportcache] blob write failed:', error.message);
}
