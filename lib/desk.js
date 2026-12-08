// Integrity Desk — the numbers the model does not own.
//
// Street EPS, GAAP EPS, the estimate band, and the accrual spreads are each
// already fetched on a brief. None of them meet. This file is that meeting.
// It does no I/O. Ceilings, claim bands, and skeptic kills are predicates
// over a desk object, so a model that names a code the math does not support
// changes nothing.
//
// Period rules are lib/edgarfacts.js's, the same ones the financials table
// uses: a nine-month fact ending on the quarter's last day is not the quarter.

import { pickFirst, pickPeriod, sameSpan, yearAgo, alignEps } from './edgarfacts.js';
import { fixed, money } from './money.js';
import { DAY, isoDay } from './quarters.js';

export const CLAIM_CONCEPTS = [
  'revenue', 'grossMargin', 'operatingMargin', 'epsDiluted', 'fcf',
  'accountsReceivable', 'inventory', 'deferredRevenue', 'dilutedShares', 'sbcToRevenue',
];

// Dollar and per-share levels use a ±40% band. Ratios use ±15 percentage points.
// Diluted shares are a count; the band is the level rule, and the unit the
// schema allows for a level is `usd`. The watch phrase does not call them dollars.
const UNIT_OF = {
  revenue: 'usd',
  grossMargin: 'ratio',
  operatingMargin: 'ratio',
  epsDiluted: 'usd_per_share',
  fcf: 'usd',
  accountsReceivable: 'usd',
  inventory: 'usd',
  deferredRevenue: 'usd',
  dilutedShares: 'usd',
  sbcToRevenue: 'ratio',
};

const RATIO_CONCEPTS = new Set(['grossMargin', 'operatingMargin', 'sbcToRevenue']);

const CLERK_CODES = new Set([
  'ADJUSTED_BEAT', 'GAAP_BEAT', 'BOTH_MISS', 'GAAP_ONLY', 'UNALIGNED',
  'WIDE_DISPERSION', 'AR_OUTGROWS_REVENUE', 'INV_OUTGROWS_REVENUE', 'MARGIN_DOWN',
  'DILUTION', 'SBC_UP', 'PRIOR_MISS', 'NONE',
]);

const ATTACK_LINE = {
  AR_OUTGROWS_REVENUE: 'Revenue Quality',
  INV_OUTGROWS_REVENUE: 'Revenue Quality',
  DILUTION: 'Revenue Quality',
  SBC_UP: 'Revenue Quality',
  MARGIN_DOWN: 'Margin Trajectory',
  ADJUSTED_BEAT: 'Management Credibility',
  GAP_WIDENING: 'Management Credibility',
  PRIOR_MISS: 'Management Credibility',
  WIDE_DISPERSION: 'Forward Visibility',
  NO_RELEASE: 'Forward Visibility',
};

const CONCEPT_WORDS = {
  revenue: /\brevenue\b/i,
  grossMargin: /gross margin/i,
  operatingMargin: /operating margin|op(?:erating)?\.? margin/i,
  epsDiluted: /\beps\b|earnings per share/i,
  fcf: /free cash flow|\bfcf\b/i,
  accountsReceivable: /receivable/i,
  inventory: /inventory/i,
  deferredRevenue: /deferred revenue|contract liability/i,
  dilutedShares: /diluted share/i,
  sbcToRevenue: /share-based compensation|stock-based compensation/i,
};

const CONCEPT_NAME = {
  revenue: 'revenue',
  grossMargin: 'gross margin',
  operatingMargin: 'operating margin',
  epsDiluted: 'diluted EPS',
  fcf: 'free cash flow',
  accountsReceivable: 'receivables',
  inventory: 'inventory',
  deferredRevenue: 'deferred revenue',
  dilutedShares: 'diluted shares',
  sbcToRevenue: 'share-based compensation as a share of revenue',
};

const round1 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10) / 10);
const round4 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 1e4) / 1e4);

function growth(now, prior) {
  if (now?.val == null || prior?.val == null || prior.val === 0) return null;
  return (now.val - prior.val) / Math.abs(prior.val);
}

function yoyFlow(concepts, date) {
  const hit = pickPeriod(concepts, date);
  if (!hit) return { hit: null, yoy: null };
  const prior = pickFirst(concepts, yearAgo(hit.end || date), hit.kind);
  return { hit, prior, yoy: growth(hit, prior) };
}

function yoyInstant(concepts, date) {
  const hit = pickFirst(concepts, date, 'instant');
  if (!hit) return { hit: null, yoy: null };
  const prior = pickFirst(concepts, yearAgo(hit.end || date), 'instant');
  return { hit, prior, yoy: growth(hit, prior) };
}

function marginNow(profitConcepts, revHit) {
  const profit = profitConcepts?.length ? pickPeriod(profitConcepts, revHit.end) : null;
  if (!sameSpan(profit, revHit) || !revHit.val) return null;
  return { profit, ratio: profit.val / revHit.val };
}

function marginDelta(profitConcepts, revConcepts, date) {
  const rev = pickPeriod(revConcepts, date);
  if (!rev) return null;
  const now = marginNow(profitConcepts, rev);
  if (!now) return null;
  const revP = pickFirst(revConcepts, yearAgo(rev.end), rev.kind);
  const profitP = pickFirst(profitConcepts, yearAgo(rev.end), rev.kind);
  if (!sameSpan(profitP, revP) || !revP?.val) return null;
  return (now.ratio - profitP.val / revP.val) * 100;
}

function klassOf(streetActual, streetEstimate, gaap) {
  if (gaap == null || streetActual == null || streetEstimate == null) return 'unaligned';
  const streetBeat = streetActual > streetEstimate;
  const gaapBeat = gaap > streetEstimate;
  if (streetBeat && gaapBeat) return 'gaap_beat';
  if (streetBeat && gaap <= streetEstimate) return 'adjusted_beat';
  if (!streetBeat && gaapBeat) return 'gaap_only';
  return 'both_miss';
}

function alignBridge(surprises, epsConcepts) {
  const rows = Array.isArray(surprises?.recent) ? surprises.recent : Array.isArray(surprises) ? surprises : [];
  const bridge = rows.slice(0, 4).map((row) => {
    const fact = alignEps(row?.period, epsConcepts);
    const gaap = fact ? round4(Number(fact.val)) : null;
    const streetActual = row?.actual == null ? null : round4(Number(row.actual));
    const streetEstimate = row?.estimate == null ? null : round4(Number(row.estimate));
    const gap = gaap == null || streetActual == null ? null : round4(streetActual - gaap);
    return {
      periodEnd: row?.period || fact?.end || null,
      streetActual,
      streetEstimate,
      gaapEps: gaap,
      gap,
      klass: klassOf(streetActual, streetEstimate, gaap),
    };
  }).filter((r) => r.periodEnd);
  bridge.sort((a, b) => String(a.periodEnd).localeCompare(String(b.periodEnd)));
  return bridge;
}

function currentBridge(bridge, date) {
  if (!bridge?.length) return null;
  if (!date) return bridge[bridge.length - 1];
  const t = new Date(date).getTime();
  let best = null;
  let bestD = Infinity;
  for (const row of bridge) {
    const d = Math.abs(new Date(row.periodEnd) - t);
    if (d < bestD) { bestD = d; best = row; }
  }
  if (!best || bestD > 45 * DAY) return null;
  return best;
}

function beatLabelFor(bridge, current) {
  if (!current || current.klass === 'unaligned') return null;
  const aligned = (bridge || []).filter((r) => r.klass !== 'unaligned');
  const n = aligned.filter((r) => r.klass === current.klass).length;
  const m = aligned.length;
  if (current.klass === 'adjusted_beat') return `Adjusted EPS beat the estimate and GAAP EPS came in below it in ${n} of the last ${m} aligned quarters. The estimate is on an adjusted basis, not GAAP`;
  if (current.klass === 'gaap_beat') return `Adjusted and GAAP EPS both beat the estimate in ${n} of the last ${m} aligned quarters`;
  if (current.klass === 'both_miss') return `Adjusted and GAAP EPS both missed the estimate in ${n} of the last ${m} aligned quarters`;
  if (current.klass === 'gaap_only') return `GAAP EPS beat the estimate and adjusted EPS missed it in ${n} of the last ${m} aligned quarters`;
  return null;
}

function dispersionOf(analystEst) {
  if (!analystEst) return null;
  const revLow = analystEst.revLow ?? null;
  const revHigh = analystEst.revHigh ?? null;
  const revAvg = analystEst.revAvg ?? null;
  const width = revLow == null || revHigh == null || !revAvg
    ? null
    : round4((revHigh - revLow) / Math.abs(revAvg));
  return { revLow, revHigh, revAvg, width };
}

function spreadPp(flowYoy, revYoy) {
  if (flowYoy == null || revYoy == null) return null;
  return round1((flowYoy - revYoy) * 100);
}

function accrualFrom(loaded, date) {
  const rev = yoyFlow(loaded?.revenue, date);
  const ar = yoyInstant(loaded?.receivables, date);
  const inv = yoyInstant(loaded?.inventory, date);
  const def = yoyInstant(loaded?.deferred, date);
  const shares = yoyFlow(loaded?.dilutedShares, date);

  let sbcToRevenue = null;
  let sbcToRevenueDeltaPp = null;
  const sbcHit = pickPeriod(loaded?.sbc, date);
  const revHit = rev.hit;
  if (sameSpan(sbcHit, revHit) && revHit.val) {
    sbcToRevenue = round4(sbcHit.val / revHit.val);
    const sbcP = pickFirst(loaded.sbc, yearAgo(revHit.end), revHit.kind);
    const revP = rev.prior;
    if (sameSpan(sbcP, revP) && revP?.val) {
      sbcToRevenueDeltaPp = round1((sbcHit.val / revHit.val - sbcP.val / revP.val) * 100);
    }
  }

  let marginDeltaPp = null;
  let marginKind = null;
  const opDelta = marginDelta(loaded?.op, loaded?.revenue, date);
  const grossDelta = marginDelta(loaded?.gross, loaded?.revenue, date);
  if (opDelta != null && opDelta < -1) { marginDeltaPp = round1(opDelta); marginKind = 'operating'; }
  else if (grossDelta != null && grossDelta < -1) { marginDeltaPp = round1(grossDelta); marginKind = 'gross'; }
  else if (opDelta != null) { marginDeltaPp = round1(opDelta); marginKind = 'operating'; }
  else if (grossDelta != null) { marginDeltaPp = round1(grossDelta); marginKind = 'gross'; }

  // `latest` is what a claim is drafted against and what settles the previous
  // quarter's claims, so it must be a three-month figure on this period end.
  // pickPeriod falls through to the full year on a 10-K and to year-to-date
  // cash flow in Q2/Q3, which made "revenue above $250B next quarter" claims.
  // ponytail: a 10-K with no Q4 tag gives null here; derive Q4 as annual
  // minus nine-month if Q4 claims matter.
  const q = (concepts) => pickFirst(concepts || [], date, 'quarterly', 15);
  const revQ = q(loaded?.revenue);
  const gross = revQ ? marginNow(loaded?.gross, revQ) : null;
  const op = revQ ? marginNow(loaded?.op, revQ) : null;
  const fcfHit = (() => {
    const ocf = q(loaded?.ocf);
    const capex = q(loaded?.capex);
    return sameSpan(ocf, capex) ? round4(ocf.val - capex.val) : null;
  })();
  const sbcQ = q(loaded?.sbc);
  const sbcQRatio = sameSpan(sbcQ, revQ) && revQ.val ? round4(sbcQ.val / revQ.val) : null;

  return {
    accrual: {
      revenueYoy: round4(rev.yoy),
      receivablesYoy: round4(ar.yoy),
      receivablesSpreadPp: spreadPp(ar.yoy, rev.yoy),
      inventorySpreadPp: spreadPp(inv.yoy, rev.yoy),
      deferredSpreadPp: spreadPp(def.yoy, rev.yoy),
      sbcToRevenue,
      sbcToRevenueDeltaPp,
      dilutedSharesYoy: round4(shares.yoy),
      marginDeltaPp,
      marginKind,
    },
    latest: {
      revenue: revQ?.val ?? null,
      grossMargin: gross ? round4(gross.ratio) : null,
      operatingMargin: op ? round4(op.ratio) : null,
      epsDiluted: q(loaded?.eps)?.val ?? null,
      fcf: fcfHit,
      accountsReceivable: ar.hit?.val ?? null,
      inventory: inv.hit?.val ?? null,
      deferredRevenue: def.hit?.val ?? null,
      dilutedShares: q(loaded?.dilutedShares)?.val ?? null,
      sbcToRevenue: sbcQRatio,
    },
  };
}

function gapWidening(bridge) {
  const aligned = (bridge || []).filter((r) => r.klass !== 'unaligned' && r.gap != null);
  if (aligned.length < 2) return false;
  const sorted = [...aligned].sort((a, b) => String(a.periodEnd).localeCompare(String(b.periodEnd)));
  const oldest = Math.abs(sorted[0].gap);
  const newest = Math.abs(sorted[sorted.length - 1].gap);
  if (newest - oldest > 0.05) return true;
  if (oldest > 0 && newest > oldest * 1.5) return true;
  return false;
}

// True when the desk itself supports the code. Ceilings are narrower than this
// for ADJUSTED_BEAT (current quarter only); the clerk may cite any row.
function predicateTrue(code, desk) {
  const bridge = desk?.bridge || [];
  const acc = desk?.accrual || {};
  switch (code) {
    case 'ADJUSTED_BEAT': return bridge.some((r) => r.klass === 'adjusted_beat');
    case 'GAAP_BEAT': return bridge.some((r) => r.klass === 'gaap_beat');
    case 'BOTH_MISS': return bridge.some((r) => r.klass === 'both_miss');
    case 'GAAP_ONLY': return bridge.some((r) => r.klass === 'gaap_only');
    case 'UNALIGNED': return bridge.some((r) => r.klass === 'unaligned');
    case 'WIDE_DISPERSION': return (desk?.dispersion?.width ?? 0) > 0.15;
    case 'AR_OUTGROWS_REVENUE': return (acc.receivablesSpreadPp ?? 0) > 10;
    case 'INV_OUTGROWS_REVENUE': return (acc.inventorySpreadPp ?? 0) > 10;
    case 'MARGIN_DOWN': return (acc.marginDeltaPp ?? 0) < -1;
    case 'DILUTION': return (acc.dilutedSharesYoy ?? 0) > 0.02;
    case 'SBC_UP': return (acc.sbcToRevenueDeltaPp ?? 0) > 2;
    case 'PRIOR_MISS': return (desk?.settled || []).some((s) => s.outcome === 'miss');
    case 'GAP_WIDENING': return gapWidening(bridge);
    case 'NO_RELEASE': return desk?.hasRelease === false;
    case 'NONE': return true;
    default: return false;
  }
}

function reasonFor(code, desk) {
  const acc = desk?.accrual || {};
  const pp = (n) => (n == null ? '' : String(Math.abs(n)));
  switch (code) {
    case 'AR_OUTGROWS_REVENUE':
      return `receivables grew ${pp(acc.receivablesSpreadPp)} points faster than revenue`;
    case 'INV_OUTGROWS_REVENUE':
      return `inventory grew ${pp(acc.inventorySpreadPp)} points faster than revenue`;
    case 'MARGIN_DOWN':
      return `${acc.marginKind || 'operating'} margin fell ${pp(acc.marginDeltaPp)} points year over year`;
    case 'ADJUSTED_BEAT':
      return 'the street figure beat and GAAP earnings per share did not';
    case 'GAP_WIDENING':
      return 'the gap between street and GAAP earnings per share widened';
    case 'NO_RELEASE':
      return 'this quarter has no earnings release';
    case 'WIDE_DISPERSION': {
      const w = desk?.dispersion?.width;
      return `the full-year revenue estimate band is ${w == null ? '' : `${Math.round(w * 100)}%`} of the average`;
    }
    case 'PRIOR_MISS':
      return 'a prior claim on this company missed';
    case 'DILUTION':
      return `diluted shares rose ${acc.dilutedSharesYoy == null ? '' : `${round1(acc.dilutedSharesYoy * 100)}%`} year over year`;
    default:
      return '';
  }
}

function ceilingsFor(desk) {
  const current = currentBridge(desk?.bridge, desk?.date);
  const acc = desk?.accrual || {};
  const candidates = [];
  if ((acc.receivablesSpreadPp ?? 0) > 10) candidates.push(['Revenue Quality', 62, 'AR_OUTGROWS_REVENUE']);
  if ((acc.inventorySpreadPp ?? 0) > 10) candidates.push(['Revenue Quality', 62, 'INV_OUTGROWS_REVENUE']);
  if ((acc.marginDeltaPp ?? 0) < -1) candidates.push(['Margin Trajectory', 60, 'MARGIN_DOWN']);
  if (gapWidening(desk?.bridge)) candidates.push(['Management Credibility', 68, 'GAP_WIDENING']);
  if (desk?.hasRelease === false) candidates.push(['Forward Visibility', 62, 'NO_RELEASE']);
  if ((desk?.dispersion?.width ?? 0) > 0.15) candidates.push(['Forward Visibility', 68, 'WIDE_DISPERSION']);
  if ((desk?.settled || []).some((s) => s.outcome === 'miss')) candidates.push(['Management Credibility', 70, 'PRIOR_MISS']);
  if ((acc.dilutedSharesYoy ?? 0) > 0.02) candidates.push(['Revenue Quality', 74, 'DILUTION']);

  const caps = new Map();
  for (const [line, max, code] of candidates) {
    const prev = caps.get(line);
    if (!prev || max < prev.max) caps.set(line, { line, max, code, reason: reasonFor(code, desk) });
  }
  return [...caps.values()];
}

export function buildDesk({
  surprises, analystEst, loaded, date, hasRelease, settled,
} = {}) {
  const bridge = alignBridge(surprises, loaded?.eps);
  const current = currentBridge(bridge, date);
  const { accrual, latest } = accrualFrom(loaded, date);
  const desk = {
    bridge,
    beatLabel: beatLabelFor(bridge, current),
    dispersion: dispersionOf(analystEst),
    accrual,
    hasRelease: !!hasRelease,
    settled: Array.isArray(settled) ? settled : [],
    latest,
    date: date || null,
  };
  desk.ceilings = ceilingsFor(desk);
  delete desk.date;
  return desk;
}

function nearlyEqual(a, b) {
  const scale = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  return Math.abs(a - b) / scale < 1e-6;
}

function inBand(concept, threshold, latest) {
  if (!CLAIM_CONCEPTS.includes(concept)) return false;
  if (latest == null || !Number.isFinite(threshold) || !Number.isFinite(Number(latest))) return false;
  const base = Number(latest);
  if (nearlyEqual(threshold, base)) return false;
  if (RATIO_CONCEPTS.has(concept)) return Math.abs(threshold - base) <= 0.15 + 1e-9;
  if (base === 0) return false;
  return Math.abs(threshold - base) / Math.abs(base) <= 0.40 + 1e-9;
}

export function filterClaims(claims, desk) {
  const latest = desk?.latest || {};
  const seen = new Set();
  const out = [];
  for (const raw of claims || []) {
    const concept = raw?.concept;
    if (!CLAIM_CONCEPTS.includes(concept) || seen.has(concept)) continue;
    if (raw?.op !== 'above' && raw?.op !== 'below') continue;
    if (raw?.horizon && raw.horizon !== 'next_quarter') continue;
    const threshold = Number(raw?.threshold);
    if (!inBand(concept, threshold, latest[concept])) continue;
    seen.add(concept);
    out.push({
      concept,
      op: raw.op,
      threshold,
      unit: UNIT_OF[concept],
      horizon: 'next_quarter',
    });
    if (out.length === 3) break;
  }
  return out;
}

function noteDigitsOk(note, desk) {
  const src = JSON.stringify(desk ?? {});
  const nums = String(note ?? '').match(/\d[\d,]*(?:\.\d+)?/g) || [];
  return nums.every((n) => src.includes(n.replace(/,/g, '')));
}

export function filterClerkOutput(parsed, desk) {
  const contradictions = [];
  for (const item of parsed?.contradictions || []) {
    if (!item?.code || item.code === 'NONE') continue;
    if (!CLERK_CODES.has(item.code) || !predicateTrue(item.code, desk)) continue;
    if (item.note && !noteDigitsOk(item.note, desk)) continue;
    contradictions.push({ code: item.code, periodEnd: item.periodEnd || null });
  }
  if (!contradictions.length) return { contradictions: [{ code: 'NONE', periodEnd: null }], claims: [] };
  return { contradictions, claims: filterClaims(parsed?.claims, desk) };
}

export function applySkeptic(parsed, claims, desk) {
  const list = Array.isArray(claims) ? claims : [];
  const killed = new Set();
  const seen = new Set();
  for (const attack of parsed?.attacks || []) {
    if (!attack?.code || seen.has(attack.code)) continue;
    seen.add(attack.code);
    if (!predicateTrue(attack.code, desk)) continue;
    const line = ATTACK_LINE[attack.code];
    if (line && attack.line && attack.line !== line) continue;
    if (attack.killsClaim && list.some((c) => c.concept === attack.killsClaim)) killed.add(attack.killsClaim);
  }
  return list.filter((c) => !killed.has(c.concept));
}

export function clampScorecard(scorecard, ceilings) {
  if (!scorecard) return scorecard;
  const caps = new Map((ceilings || []).map((c) => [c.line, c]));
  const clamped = [];
  const breakdown = (scorecard.breakdown || []).map((row) => {
    const cap = caps.get(row?.label);
    const from = Number(row?.score);
    if (!cap || !Number.isFinite(from)) return { ...row };
    const next = { ...row };
    if (cap.reason) next.reason = cap.reason;
    if (from > cap.max) {
      next.score = cap.max;
      clamped.push({ line: row.label, from, to: cap.max, code: cap.code, reason: cap.reason });
    }
    return next;
  });
  let total = scorecard.total;
  if (clamped.length) {
    const scores = breakdown.map((r) => Number(r.score)).filter((n) => Number.isFinite(n));
    if (scores.length && Number.isFinite(Number(total))) {
      // The total carries the clamp too: each point taken off a line comes off
      // the total as if the five lines weighed the same. Capping the total only
      // at the highest line left most clamped briefs on their original letter.
      const cut = clamped.reduce((sum, c) => sum + (c.from - c.to), 0) / scores.length;
      total = Math.min(Math.round(Number(total) - cut), Math.max(...scores));
    }
  }
  return { ...scorecard, total, breakdown, ...(clamped.length ? { clamped } : {}) };
}

function ratioText(n) {
  const pct = Math.round(Number(n) * 1000) / 10;
  return Number.isInteger(pct) ? `${pct.toFixed(0)}%` : `${pct}%`;
}

function watchPhrase(claim) {
  const name = CONCEPT_NAME[claim?.concept] || claim?.concept;
  let level;
  if (RATIO_CONCEPTS.has(claim?.concept)) level = ratioText(claim.threshold);
  else if (claim?.concept === 'epsDiluted') level = `$${Number(claim.threshold).toFixed(2)}`;
  else if (claim?.concept === 'dilutedShares') level = Math.round(Number(claim.threshold)).toLocaleString('en-US');
  else level = money(claim.threshold);
  return `${name} ${claim.op} ${level} next quarter`;
}

function watchNamesConcept(watch, concept) {
  const re = CONCEPT_WORDS[concept];
  return !!(re && re.test(String(watch || '')));
}

export function applyWatches(theSetup, claims) {
  if (!theSetup?.scenarios) return theSetup;
  const dirs = ['up', 'flat', 'down'];
  const scenarios = theSetup.scenarios.map((s) => ({ ...s }));
  const used = new Set();
  (claims || []).forEach((claim, i) => {
    const dir = dirs[i];
    let idx = scenarios.findIndex((s, j) => !used.has(j) && s.direction === dir);
    if (idx < 0) idx = scenarios.findIndex((_, j) => !used.has(j));
    if (idx < 0) return;
    used.add(idx);
    const cur = scenarios[idx].watch;
    const phrase = watchPhrase(claim);
    const level = phrase.replace(/^.*?\b(above|below)\s+/i, '').replace(/\s+next quarter$/, '');
    // A watch that names the concept but a different level would settle one
    // number and show another. Keep the model's sentence only when it carries
    // this claim's level.
    const agrees = watchNamesConcept(cur, claim.concept) && String(cur).includes(level);
    scenarios[idx] = { ...scenarios[idx], watch: agrees ? cur : phrase };
  });
  scenarios.forEach((s, i) => {
    if (used.has(i)) return;
    if (/\d/.test(s.watch || '')) scenarios[i] = { ...s, watch: '' };
  });
  return { ...theSetup, scenarios };
}

export function settleOutcome(claim, actual) {
  if (actual == null || !Number.isFinite(Number(actual))) return 'unmeasurable';
  const v = Number(actual);
  const t = Number(claim?.threshold);
  if (!Number.isFinite(t)) return 'unmeasurable';
  if (claim?.op === 'above') return v > t ? 'hit' : 'miss';
  if (claim?.op === 'below') return v < t ? 'hit' : 'miss';
  return 'unmeasurable';
}

export function withPhrases(claims) {
  return (claims || []).map((c) => ({ ...c, phrase: watchPhrase(c) }));
}

// Prompt text withheld from the public copy.
export const CLERK_SYSTEM = `[withheld]`;

// Prompt text withheld from the public copy.
export const SKEPTIC_SYSTEM = `[withheld]`;

// Prompt text withheld from the public copy.
export const DESK_RULES = `[withheld]`;

function qFact(end, val, days = 90) {
  const start = isoDay(new Date(Date.parse(`${end}T00:00:00Z`) - days * DAY));
  return { end, start, val, form: '10-Q', filed: '2025-11-01' };
}

function concept(facts, unit = 'USD') {
  return { units: { [unit]: facts } };
}

function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };

  // The nine-month EPS fact ends the same day as the quarter and must not join.
  const eps = concept([
    qFact('2025-09-27', 0.98, 90),
    qFact('2025-09-27', 2.50, 272),
    qFact('2025-06-28', 0.96, 90),
    qFact('2025-03-29', 0.80, 90),
    qFact('2024-12-28', 0.70, 90),
  ], 'USD/shares');
  const surprises = {
    recent: [
      { period: '2025-09-27', actual: 1.12, estimate: 1.05 },
      { period: '2025-06-28', actual: 1.00, estimate: 0.90 },
      { period: '2025-03-29', actual: 0.70, estimate: 0.75 },
      { period: '2024-12-28', actual: 0.60, estimate: 0.65 },
    ],
  };
  const bridge = alignBridge(surprises, [eps]);
  ok(bridge.length === 4, 'four bridge rows');
  const cur = currentBridge(bridge, '2025-09-27');
  ok(cur.gaapEps === 0.98, `GAAP EPS must be the quarter, got ${cur.gaapEps}`);
  ok(cur.klass === 'adjusted_beat', cur.klass);
  ok(cur.gap === 0.14, `gap ${cur.gap}`);
  ok(beatLabelFor(bridge, cur).startsWith('Adjusted EPS beat the estimate and GAAP EPS came in below it in 1 of the last 4'), beatLabelFor(bridge, cur));

  // A quarterly fact 20 days off, and only a 272-day fact on the street date:
  // unaligned. Do not publish a beat count.
  const stray = concept([
    qFact('2025-09-27', 3, 272),
    qFact('2025-09-07', 1.2, 90),
  ], 'USD/shares');
  const strayBridge = alignBridge({ recent: [{ period: '2025-09-27', actual: 1.4, estimate: 1.0 }] }, [stray]);
  ok(strayBridge[0].klass === 'unaligned', 'a nine-month fact is not a street join');
  ok(beatLabelFor(strayBridge, strayBridge[0]) === null, 'an unaligned quarter withholds the beat count');

  // Prior adjusted beat must not ceiling the current GAAP beat.
  const mixed = alignBridge({
    recent: [
      { period: '2025-09-27', actual: 1.20, estimate: 1.00 },
      { period: '2025-06-28', actual: 1.10, estimate: 1.00 },
    ],
  }, [concept([
    qFact('2025-09-27', 1.10, 90),
    qFact('2025-06-28', 0.90, 90),
  ], 'USD/shares')]);
  ok(mixed.find((r) => r.periodEnd === '2025-09-27').klass === 'gaap_beat', 'current is a GAAP beat');
  ok(mixed.find((r) => r.periodEnd === '2025-06-28').klass === 'adjusted_beat', 'prior row is the adjusted beat');
  ok(predicateTrue('ADJUSTED_BEAT', { bridge: mixed }), 'clerk may cite any adjusted row');
  const mixedDesk = { bridge: mixed, date: '2025-09-27', accrual: {}, hasRelease: true, dispersion: { width: 0 }, settled: [] };
  ok(!ceilingsFor(mixedDesk).some((c) => c.code === 'ADJUSTED_BEAT'), 'an adjusted beat is never a ceiling');

  // Gap wider by more than five cents.
  ok(gapWidening([
    { periodEnd: '2025-03-29', klass: 'gaap_beat', gap: 0.02 },
    { periodEnd: '2025-09-27', klass: 'adjusted_beat', gap: 0.10 },
  ]), 'gap widened by 0.08');
  ok(!gapWidening([
    { periodEnd: '2025-03-29', klass: 'gaap_beat', gap: 0.10 },
    { periodEnd: '2025-09-27', klass: 'gaap_beat', gap: 0.04 },
  ]), 'a narrowing gap is not GAP_WIDENING');
  ok(gapWidening([
    { periodEnd: '2025-03-29', klass: 'gaap_beat', gap: 0.04 },
    { periodEnd: '2025-09-27', klass: 'gaap_beat', gap: 0.07 },
  ]), 'a gap 1.5× the oldest counts');

  // Accrual: quarterly revenue, not the nine-month fact on the same end date.
  // Receivables are an instant. SBC that exists only as a nine-month fact
  // must not be divided by the quarter.
  const loaded = {
    revenue: [concept([
      qFact('2025-09-27', 110e6, 90), qFact('2024-09-27', 100e6, 90),
      qFact('2025-09-27', 400e6, 272), qFact('2024-09-27', 200e6, 272),
    ])],
    receivables: [concept([
      { end: '2025-09-27', val: 130e6, form: '10-Q', filed: '2025-11-01' },
      { end: '2024-09-27', val: 100e6, form: '10-Q', filed: '2024-11-01' },
    ])],
    inventory: [],
    deferred: [],
    sbc: [concept([qFact('2025-09-27', 40e6, 272), qFact('2024-09-27', 20e6, 272)])],
    dilutedShares: [concept([
      qFact('2025-09-27', 103e6, 90), qFact('2024-09-27', 100e6, 90),
    ], 'shares')],
    gross: [concept([qFact('2025-09-27', 40e6, 90), qFact('2024-09-27', 50e6, 90)])],
    op: [concept([qFact('2025-09-27', 20e6, 90), qFact('2024-09-27', 25e6, 90)])],
    eps: [],
    ocf: [concept([qFact('2025-09-27', 30e6, 90)])],
    capex: [concept([qFact('2025-09-27', 5e6, 90)])],
  };
  const { accrual, latest } = accrualFrom(loaded, '2025-09-27');
  ok(accrual.revenueYoy === 0.1, `revenue yoy must be the quarter, got ${accrual.revenueYoy}`);
  ok(accrual.receivablesSpreadPp === 20, `AR spread ${accrual.receivablesSpreadPp}`);
  ok(accrual.inventorySpreadPp === null, 'a missing inventory tag stays null');
  ok(accrual.sbcToRevenue === null, 'nine-month SBC over quarterly revenue is not a ratio');
  ok(accrual.dilutedSharesYoy === 0.03, `dilution ${accrual.dilutedSharesYoy}`);
  ok(accrual.marginDeltaPp != null && accrual.marginDeltaPp < -1, `margin delta ${accrual.marginDeltaPp}`);
  ok(latest.fcf === 25e6, `fcf ${latest.fcf}`);
  ok(!predicateTrue('SBC_UP', { accrual }), 'SBC_UP does not fire without a same-span ratio');

  const desk = buildDesk({
    surprises,
    analystEst: { revLow: 80, revHigh: 120, revAvg: 100 },
    loaded: { ...loaded, eps: [eps] },
    date: '2025-09-27',
    hasRelease: false,
    settled: [{ quarter: 'Q2 2026', concept: 'grossMargin', op: 'above', threshold: 0.54, outcome: 'miss', actual: 0.521 }],
  });
  ok(desk.dispersion.width === 0.4, `width ${desk.dispersion.width}`);
  const byLine = Object.fromEntries(desk.ceilings.map((c) => [c.line, c]));
  ok(byLine['Revenue Quality'].max === 62 && byLine['Revenue Quality'].code === 'AR_OUTGROWS_REVENUE',
    `AR cap must beat the dilution cap, got ${JSON.stringify(byLine['Revenue Quality'])}`);
  ok(byLine['Margin Trajectory'].max === 60, 'margin ceiling');
  ok(byLine['Management Credibility'].max === 70 && byLine['Management Credibility'].code === 'PRIOR_MISS',
    `an adjusted beat is not a ceiling, the prior miss is, got ${JSON.stringify(byLine['Management Credibility'])}`);
  ok(byLine['Forward Visibility'].max === 62 && byLine['Forward Visibility'].code === 'NO_RELEASE',
    `missing release outranks dispersion, got ${JSON.stringify(byLine['Forward Visibility'])}`);
  ok(/receivables grew 20 points/.test(byLine['Revenue Quality'].reason), byLine['Revenue Quality'].reason);

  // Exactly 2% dilution does not fire. Exactly 10 points of AR spread does not.
  ok(!predicateTrue('DILUTION', { accrual: { dilutedSharesYoy: 0.02 } }), '2% is not more than 2%');
  ok(!predicateTrue('AR_OUTGROWS_REVENUE', { accrual: { receivablesSpreadPp: 10 } }), '10 points is not more than 10');

  const claimsIn = [
    { concept: 'revenue', op: 'above', threshold: latest.revenue * 1.1, unit: 'usd', horizon: 'next_quarter' },
    { concept: 'revenue', op: 'below', threshold: latest.revenue * 0.9, unit: 'usd' },
    { concept: 'grossMargin', op: 'above', threshold: 0.46, unit: 'ratio' },
    { concept: 'grossMargin', op: 'above', threshold: latest.grossMargin, unit: 'ratio' },
    { concept: 'price', op: 'above', threshold: 10, unit: 'usd' },
    { concept: 'epsDiluted', op: 'above', threshold: 9, unit: 'usd_per_share' },
  ];
  // grossMargin latest is 40/110. 0.54 is within 15 points. Equal-to-latest drops.
  // eps 9 is not within 40% of null latest (eps concepts empty) — drop.
  const kept = filterClaims(claimsIn, desk);
  ok(kept.length === 2, `expected revenue and gross margin, got ${kept.map((c) => c.concept).join(',')}`);
  ok(kept[0].concept === 'revenue' && kept[1].concept === 'grossMargin', 'first of a duplicate concept wins');
  ok(kept[1].threshold === 0.46, 'margin threshold stays a ratio');
  ok(watchPhrase({ concept: 'grossMargin', op: 'above', threshold: 0.54 }) === 'gross margin above 54% next quarter',
    watchPhrase({ concept: 'grossMargin', op: 'above', threshold: 0.54 }));

  const clerk = filterClerkOutput({
    contradictions: [
      { code: 'AR_OUTGROWS_REVENUE', note: 'Receivables ran 20 points ahead.' },
      { code: 'ADJUSTED_BEAT', note: 'The gap was 99.' },
      { code: 'NO_RELEASE', note: 'No release was filed.' },
    ],
    claims: claimsIn,
  }, desk);
  ok(clerk.contradictions.some((c) => c.code === 'AR_OUTGROWS_REVENUE'), 'a supported code with a desk digit stays');
  ok(!clerk.contradictions.some((c) => c.code === 'ADJUSTED_BEAT'), 'a digit that is not in the desk drops the note');
  ok(!clerk.contradictions.some((c) => c.code === 'NO_RELEASE'), 'NO_RELEASE is a ceiling, not a clerk code');

  const killed = applySkeptic({
    attacks: [
      { code: 'AR_OUTGROWS_REVENUE', line: 'Revenue Quality', killsClaim: 'revenue' },
      { code: 'SBC_UP', line: 'Revenue Quality', killsClaim: 'grossMargin' },
      { code: 'ADJUSTED_BEAT', line: 'Balance Sheet', killsClaim: 'grossMargin' },
    ],
  }, kept, desk);
  ok(killed.length === 1 && killed[0].concept === 'grossMargin', 'only a true predicate on the right line kills');

  const clamped = clampScorecard({
    total: 90,
    breakdown: [
      { label: 'Revenue Quality', score: 88 },
      { label: 'Margin Trajectory', score: 70 },
      { label: 'Balance Sheet', score: 80 },
      { label: 'Management Credibility', score: 75 },
      { label: 'Forward Visibility', score: 66 },
    ],
  }, desk.ceilings);
  ok(clamped.breakdown[0].score === 62, 'the model cannot score over the ceiling');
  ok(clamped.total === 80, `total clamps to the highest line, got ${clamped.total}`);
  const mild = clampScorecard({ total: 78, breakdown: [
    { label: 'Revenue Quality', score: 88 }, { label: 'Margin Trajectory', score: 70 },
    { label: 'Balance Sheet', score: 80 }, { label: 'Management Credibility', score: 75 },
    { label: 'Forward Visibility', score: 66 },
  ] }, desk.ceilings);
  // Cuts of 26 + 10 + 5 + 4 points over five lines: 78 − 9 → 69.
  ok(mild.total === 69, `the clamp must lower the total, got ${mild.total}`);
  ok(clamped.clamped[0].code === 'AR_OUTGROWS_REVENUE', 'the clamp records the code');

  const watched = applyWatches({
    scenarios: [
      { direction: 'up', watch: 'inventory above $999B next quarter' },
      { direction: 'flat', watch: 'gross margin above 46% next quarter' },
      { direction: 'down', watch: 'revenue above $4B next quarter' },
    ],
  }, kept);
  ok(watched.scenarios[0].watch === watchPhrase(kept[0]), 'a watch on the wrong concept is replaced');
  ok(watched.scenarios[1].watch === 'gross margin above 46% next quarter', 'a watch that names the concept and the level stays');
  const wrongLevel = applyWatches({
    scenarios: [{ direction: 'up', watch: 'revenue above $999B next quarter' }],
  }, [kept[0]]);
  ok(wrongLevel.scenarios[0].watch === watchPhrase(kept[0]), 'a different level is replaced with the claim');
  ok(watched.scenarios[2].watch === '', 'a numeric watch with no claim does not survive');
  ok(applyWatches({ scenarios: [{ direction: 'up', watch: 'revenue above $4B' }] }, []).scenarios[0].watch === '',
    'with no claims a numeric watch does not survive');

  ok(settleOutcome({ op: 'above', threshold: 0.54 }, 0.521) === 'miss', 'at the line is not above it');
  ok(settleOutcome({ op: 'above', threshold: 0.54 }, 0.55) === 'hit', 'clearing the line hits');
  ok(settleOutcome({ op: 'below', threshold: 10 }, null) === 'unmeasurable', 'a missing print does not miss');


  ok(CLERK_SYSTEM.includes('DESK is the only numeric'), 'clerk prompt is present');
  ok(SKEPTIC_SYSTEM.includes('you do not invent a ceiling'), 'skeptic prompt is present');
  ok(DESK_RULES.includes('RULE 9'), 'rule 9 is present');

  console.log('desk.js OK — street/GAAP join, accrual ceilings, claim band, skeptic kill');
}

if (process.argv[1]?.endsWith('desk.js')) demo();
