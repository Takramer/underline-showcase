// Claim ledger. A watch is a row, and the next brief's GAAP print settles it.
//
// The cron does not settle on its own. It POSTs /api/generate-report, and
// that handler calls syncClaims before the model runs, then insertClaims
// after the desk has filtered the claims. A cache hit does not settle: the
// print that would settle a claim is loaded with the companyfacts for a
// new quarter, which a cache hit never fetches.
//
// No Supabase config means an empty ledger, not a failed brief.

import { getServiceClient } from './supabase.js';
import { settleOutcome } from './desk.js';

const QN = { Q1: 1, Q2: 2, Q3: 3, Q4: 4 };

function quarterIndex(quarter, year) {
  const n = QN[quarter];
  const y = Number(year);
  if (!n || !Number.isFinite(y)) return null;
  return y * 4 + n;
}

function toDesk(row) {
  return {
    quarter: `${row.quarter} ${row.year}`,
    concept: row.concept,
    op: row.op,
    threshold: Number(row.threshold),
    outcome: row.status,
    actual: row.actual == null ? null : Number(row.actual),
  };
}

/**
 * Settle open claims from earlier quarters against this quarter's prints,
 * then return the four most recently settled rows for the desk.
 * `latest` is the desk's latest map, keyed by claim concept.
 */
export async function syncClaims(ticker, quarter, year, latest) {
  const db = getServiceClient();
  if (!db) return [];
  const here = quarterIndex(quarter, year);
  if (here == null) return [];

  const { data, error } = await db.from('claims').select('*').eq('ticker', ticker);
  if (error || !data) {
    if (error) console.warn('[claims] read', error.message);
    return [];
  }

  for (const row of data) {
    if (row.status !== 'open') continue;
    // A claim names NEXT quarter. Only that quarter's print may settle it; a
    // skipped quarter or an older brief generated later must leave it open.
    const idx = quarterIndex(row.quarter, row.year);
    if (idx == null || idx !== here - 1) continue;
    const actual = latest?.[row.concept];
    const outcome = settleOutcome(row, actual == null ? null : Number(actual));
    const { error: writeErr } = await db.from('claims').update({
      status: outcome,
      actual: actual == null || !Number.isFinite(Number(actual)) ? null : Number(actual),
      settled_by: `${quarter} ${year}`,
    }).eq('id', row.id).eq('status', 'open');
    if (writeErr) {
      console.warn('[claims] settle', writeErr.message);
      continue;
    }
    row.status = outcome;
    row.actual = actual ?? null;
    row.settled_by = `${quarter} ${year}`;
  }

  return data
    .filter((r) => r.status === 'hit' || r.status === 'miss' || r.status === 'unmeasurable')
    // A brief may only be judged by claims made before it. Without this, an
    // older quarter generated later was capped by a later quarter's miss.
    .filter((r) => (quarterIndex(r.quarter, r.year) ?? Infinity) < here)
    .sort((a, b) => quarterIndex(b.quarter, b.year) - quarterIndex(a.quarter, a.year))
    .slice(0, 4)
    .map(toDesk);
}

/** Store this quarter's surviving claims. A row already settled is left alone. */
export async function insertClaims(ticker, quarter, year, claims) {
  const db = getServiceClient();
  if (!db || !claims?.length) return;
  const { data, error: readErr } = await db.from('claims')
    .select('concept, status')
    .eq('ticker', ticker)
    .eq('quarter', quarter)
    .eq('year', year);
  if (readErr) {
    console.warn('[claims] read before insert', readErr.message);
    return;
  }
  const statusOf = new Map((data || []).map((r) => [r.concept, r.status]));
  for (const c of claims) {
    if (!c?.concept) continue;
    const status = statusOf.get(c.concept);
    // Already settled: leave threshold and op alone.
    if (status && status !== 'open') continue;
    if (status === 'open') {
      // The status predicate is the guard. A settlement that lands between
      // the read and this update matches zero rows and does not rewrite the
      // settled threshold.
      const { error } = await db.from('claims').update({
        op: c.op,
        threshold: c.threshold,
        unit: c.unit,
      }).eq('ticker', ticker).eq('quarter', quarter).eq('year', year)
        .eq('concept', c.concept).eq('status', 'open');
      if (error) console.warn('[claims] revise', error.message);
      continue;
    }
    const { error } = await db.from('claims').insert({
      ticker,
      quarter,
      year,
      concept: c.concept,
      op: c.op,
      threshold: c.threshold,
      unit: c.unit,
    });
    // 23505: another request inserted this claim (and may already have settled it).
    if (error && error.code !== '23505') console.warn('[claims] insert', error.message);
  }
}

function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  ok(quarterIndex('Q4', 2025) < quarterIndex('Q1', 2026), 'Q4 settles when Q1 is generated');
  ok(quarterIndex('Q2', 2026) === 2026 * 4 + 2, 'index');
  ok(quarterIndex('Q5', 2026) === null, 'unknown quarter');
  console.log('claims.js OK — quarter order');
}

if (process.argv[1]?.endsWith('claims.js')) demo();
