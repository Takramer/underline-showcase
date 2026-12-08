// Real briefs and the exact source they were written from, for proving
// lib/verify.js. Each fixtures/verify/<TICKER>/prompt.txt is the prompt a model
// was given in the November 2026 blind tests (.scratch/blind-q3-2026); every
// *.json beside it is one model's reply to that prompt. No network, no model.
//
// `node lib/verify.fixtures.js` checks the verdict on every unmutated brief
// against fixtures/verify/snapshot.json. `--record` rewrites the snapshot; only
// do that on purpose, because the snapshot is what keeps a stricter verifier
// from quietly blocking correct briefs.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { verifyBrief } from './verify.js';

const DIR = new URL('../fixtures/verify/', import.meta.url);
const SNAPSHOT = new URL('snapshot.json', DIR);

// Rebuilds the arguments lib/brief.js passes to verifyBrief from the prompt
// text alone: sourceText is buildPrompt(ctx) (the USER part), segmentText is
// the segment note's rows or, failing that, the release tables.
export function argsFromPrompt(prompt) {
  const user = prompt.slice(prompt.indexOf('=== USER ===\n') + 13);
  const block = (start) => {
    const i = user.indexOf(start);
    if (i < 0) return '';
    const rest = user.slice(i);
    const end = rest.slice(1).search(/\n=== /);
    return end < 0 ? rest : rest.slice(0, end + 1);
  };
  const note = block('=== SEGMENT NOTE — VERBATIM');
  const noteRows = note ? note.split('The three-month column is this quarter.\n\n')[1] || '' : '';
  const release = block('=== EARNINGS PRESS RELEASE (8-K');
  const tables = release.split(/--- RELEASE TABLES[^\n]*\n[^\n]*---\n/)[1] || '';
  const change = user.match(/^Revenue \(three months[^\n]*?,\s*([+-]?\d+\.\d% YoY)\s*$/m)?.[1] || null;
  return {
    sourceText: user,
    segmentText: noteRows.trim() || tables.trim(),
    hasRelease: !!release,
    financials: change ? { table: { revenue: { change } } } : undefined,
  };
}

export function loadFixtures() {
  const out = [];
  for (const ticker of readdirSync(DIR).filter((d) => !d.includes('.')).sort()) {
    const args = argsFromPrompt(readFileSync(new URL(`${ticker}/prompt.txt`, DIR), 'utf8'));
    for (const f of readdirSync(new URL(`${ticker}/`, DIR)).filter((f) => f.endsWith('.json')).sort()) {
      const brief = JSON.parse(readFileSync(new URL(`${ticker}/${f}`, DIR), 'utf8'));
      out.push({ id: `${ticker}/${f.slice(0, -5)}`, ticker, brief, args });
    }
  }
  return out;
}

// ─── shared by the mutators and the runner ──────────────────────────────────
// Kept apart from lib/verify.js on purpose: the oracle that decides whether a
// mutant SHOULD be caught must not borrow the code it is judging.

export const TOL = 0.012; // verify.js's tolerance, restated here, not imported

const UNIT = { trillion: 1e12, t: 1e12, billion: 1e9, bn: 1e9, b: 1e9, million: 1e6, m: 1e6, thousand: 1e3, k: 1e3 };

/** Money figures in brief text, as verify.js reads them: "$" then a number then an optional unit. */
export function moneyTokens(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/\$\s?(\d[\d,]*\.?\d*)\s*(billion|million|trillion|bn|B|M|T)?\b/gi)) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (isNaN(n)) continue;
    const unit = (m[2] || '').toLowerCase();
    out.push({ index: m.index, text: m[0], num: m[1], unit: m[2] || '', value: n * (UNIT[unit] || 1) });
  }
  return out;
}

/**
 * Every figure the source STATES, at the magnitude it states it. A number with
 * a unit ("$28.05B", "$265 million") counts only at that unit; a bare table
 * figure counts as millions (every fixture's tables are "in millions") or, for
 * a small dollar amount like EPS, as itself. Bare numbers under 100 with no
 * comma or decimal are dates, counts and footnote marks, so they are left out.
 * Signed: a figure printed in parentheses or after a minus is negative.
 */
export function statedFigures(sourceText) {
  const out = [];
  const re = /(\(|-|−)?\$?\s?(\d[\d,]*\.?\d*)\)?\s*(trillion|billion|million|thousand|bn|B|M|K|T)?\b(%)?/g;
  for (const m of String(sourceText || '').matchAll(re)) {
    if (m[4]) continue; // a percentage is not a money figure
    const n = parseFloat(m[2].replace(/,/g, ''));
    if (!n || isNaN(n)) continue;
    const sign = m[1] ? -1 : 1;
    const unit = m[3] && UNIT[m[3].toLowerCase()];
    if (unit) { out.push(sign * n * unit); continue; }
    if (n < 100 && !/[.,]/.test(m[2])) continue;
    out.push(sign * n * 1e6);
    if (n < 1e4) out.push(sign * n);
  }
  return out;
}

const near = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)) < TOL;

/** Is `value` a figure the source states (within tolerance, at its magnitude)? A positive claim matches either sign, since briefs write "fell $49M" for a table's (49). */
export const isStatedFigure = (value, figures) =>
  value !== 0 && figures.some((f) => value > 0 ? near(value, Math.abs(f)) : f < 0 && near(value, f));

// A clause that sets a level rather than reporting one. Mutating it is not an
// error, so such figures are never mutation targets.
export const THRESHOLD = /\b(above|below|at or above|at or below|under|exceeds?|beyond|falls? (to|below)|reach|would|if |next quarter|guid(e|ance)|target|threshold|outlook|expects?|forecast|consensus|estimate)\b/i;

/** The clause around position `i` of `text` (split the way verify.js splits sentences). */
export function clauseAt(text, i) {
  const s = String(text);
  const left = Math.max(s.lastIndexOf('. ', i), s.lastIndexOf('; ', i), s.lastIndexOf(', ', i));
  const rightCands = ['. ', '; ', ', '].map((d) => s.indexOf(d, i)).filter((x) => x >= 0);
  return s.slice(left < 0 ? 0 : left + 2, rightCands.length ? Math.min(...rightCands) : s.length);
}

/** Leaf strings with the paths verify.js reports violations under. */
export function leaves(node, path = '', out = []) {
  if (typeof node === 'string') out.push({ path, text: node });
  else if (Array.isArray(node)) node.forEach((n, i) => leaves(n, `${path}[${i}]`, out));
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) leaves(v, path ? `${path}.${k}` : k, out);
  return out;
}

/** Deep-clone `brief` and replace the leaf at `path` with `text`. */
export function withLeaf(brief, path, text) {
  const out = structuredClone(brief);
  const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  let ref = out;
  for (const p of parts.slice(0, -1)) ref = ref[p];
  ref[parts.at(-1)] = text;
  return out;
}

// The parts of a verdict that matter; checkedAt changes every run.
export const verdictKey = (v) => ({
  ok: v.ok, blocking: v.blocking, warnings: v.warnings,
  violations: v.violations.map((x) => `${x.severity} ${x.code} ${x.field}`).sort(),
});

export function checkSnapshot({ record = false } = {}) {
  const now = Object.fromEntries(loadFixtures().map((fx) => [fx.id, verdictKey(verifyBrief(fx.brief, fx.args))]));
  if (record) {
    writeFileSync(SNAPSHOT, JSON.stringify(now, null, 2) + '\n');
    return { recorded: Object.keys(now).length, diffs: [] };
  }
  const want = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  const ids = new Set([...Object.keys(want), ...Object.keys(now)]);
  const diffs = [...ids].filter((id) => JSON.stringify(want[id]) !== JSON.stringify(now[id]))
    .map((id) => ({ id, want: want[id], now: now[id] }));
  return { checked: ids.size, diffs };
}

if (process.argv[1]?.endsWith('verify.fixtures.js')) {
  const fx = loadFixtures();
  const ok = (c, m) => { if (!c) { console.error('verify.fixtures.js FAIL — ' + m); process.exit(1); } };
  ok(fx.length >= 28, `expected 28 briefs, found ${fx.length}`);
  for (const t of new Set(fx.map((f) => f.ticker))) {
    const a = fx.find((f) => f.ticker === t).args;
    ok(a.sourceText.startsWith('Company:'), `${t}: sourceText must be the USER part of the prompt`);
    ok(a.segmentText.length > 200, `${t}: no segment text recovered`);
    ok(a.hasRelease, `${t}: every fixture has an earnings release`);
    ok(a.financials?.table.revenue.change, `${t}: no revenue change recovered`);
  }
  const r = checkSnapshot({ record: process.argv.includes('--record') });
  if (r.recorded) { console.log(`verify.fixtures.js — snapshot recorded for ${r.recorded} briefs`); process.exit(0); }
  for (const d of r.diffs) console.error(`${d.id}\n  want ${JSON.stringify(d.want)}\n  now  ${JSON.stringify(d.now)}`);
  ok(!r.diffs.length, `${r.diffs.length} of ${r.checked} unmutated verdicts changed`);
  console.log(`verify.fixtures.js OK — ${fx.length} briefs from ${new Set(fx.map((f) => f.ticker)).size} filings, verdicts match the snapshot`);
}
