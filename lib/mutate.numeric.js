// Single-fault numeric mutants of real briefs, for mutation-testing
// lib/verify.js. Rules and the Mutant contract: .scratch/fidelity-proof/brief.md.
// Each mutant replaces exactly one money token in one leaf. Never imports
// lib/verify.js: the oracle must not borrow the code it judges.
//
// `node lib/mutate.numeric.js` runs the self-check.

import {
  loadFixtures, leaves, moneyTokens, clauseAt, THRESHOLD, statedFigures, isStatedFigure, withLeaf, TOL,
} from './verify.fixtures.js';

const SKIP = /^(theSetup|forwardOutlook\.(catalysts|callQuestions|guide|momNote))/;
const DRIFTS = { 1: [0.02, -0.03, 0.05, -0.10, 0.25, 0.008], 2: [0.015, -0.04, 0.07, -0.15, 0.4, -0.006] };
// Per brief, per sub. Keeps a brief near 45 mutants instead of ~300.
const QUOTA = { scale: 8, digit: 12, sign: 6, period: 10, drift: 18 };
const STEP = { b: ['t', 'm'], billion: ['trillion', 'million'], m: ['b'], million: ['billion'], t: ['b'], trillion: ['billion'] };

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const rng = (seed, key) => mulberry32((seed * 0x9e3779b1) ^ hash(key));
const rel = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));

// Print `value` (already in the token's unit) with the token's decimals and commas.
function printNum(value, core) {
  const dec = core.includes('.') ? core.split('.')[1].length : 0;
  let s = Math.abs(value).toFixed(dec);
  if (core.includes(',')) s = s.replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
  return s;
}

const caseLike = (unit, orig) => (orig === orig.toUpperCase() ? unit.toUpperCase() : orig[0] === orig[0].toUpperCase() ? unit[0].toUpperCase() + unit.slice(1) : unit);

// ─── per-ticker caches ──────────────────────────────────────────────────────
const figsCache = new Map();
const periodCache = new Map();
const figsFor = (fx) => figsCache.get(fx.ticker) ?? figsCache.set(fx.ticker, statedFigures(fx.args.sourceText)).get(fx.ticker);

// The metrics block: three-month figures, and the same concept for another period.
function periodsFor(fx) {
  if (periodCache.has(fx.ticker)) return periodCache.get(fx.ticker);
  const src = fx.args.sourceText;
  const block = src.slice(src.indexOf('=== ACTUAL FINANCIAL METRICS')).split(/\n\n/)[0];
  const money = (s) => { const t = moneyTokens(s)[0]; return t && (/^-/.test(s) ? -t.value : t.value); };
  const ytd = {};
  for (const m of block.matchAll(/^(.+?), cumulative year to date \(([^)]*)\): (-?\$[\d.,]+\s*[BMT]?)/gm)) ytd[m[1]] = { value: money(m[3]), label: m[2] };
  const out = [];
  for (const m of block.matchAll(/^(.+?) \(three months ended [^)]*\): (-?\$[\d.,]+\s*[BMT]?)(.*)$/gm)) {
    const alts = [];
    if (ytd[m[1]]) alts.push({ kind: 'ytd', value: ytd[m[1]].value, label: ytd[m[1]].label });
    const p = m[3].match(/prior year(?: \(([^)]*)\):)? (-?\$[\d.,]+\s*[BMT]?)/);
    if (p) alts.push({ kind: 'prior', value: money(p[2]), label: p[1] || 'prior year' });
    if (alts.length) out.push({ concept: m[1], value: money(m[2]), alts });
  }
  periodCache.set(fx.ticker, out);
  return out;
}

// ─── candidates ─────────────────────────────────────────────────────────────

/** Rebuild a token with a new number (in the token's own unit) and optionally a new unit word. */
function retoken(tok, core, numInUnit, unit = tok.unit) {
  const at = tok.text.indexOf(tok.num);
  const head = tok.text.slice(0, at) + printNum(numInUnit, core) + tok.num.slice(core.length);
  const tail = tok.text.slice(at + tok.num.length);
  return head + (tok.unit ? tail.slice(0, tail.length - tok.unit.length) + unit : tail);
}

function candidates(fx, seed) {
  const figs = figsFor(fx);
  const periods = periodsFor(fx);
  const dr = rng(seed, 'drift');
  const deltas = DRIFTS[seed] || Array.from({ length: 6 }, () => (dr() - 0.5) * 0.6);
  const out = [];
  for (const { path, text } of leaves(fx.brief)) {
    if (SKIP.test(path) || path.startsWith('segmentHighlights')) continue;
    for (const tok of moneyTokens(text)) {
      if (THRESHOLD.test(clauseAt(text, tok.index))) continue;
      if (!isStatedFigure(tok.value, figs)) continue;
      const core = tok.num.replace(/[.,]+$/, ''); // "$5." at a sentence end keeps its full stop
      const perUnit = tok.value / parseFloat(core.replace(/,/g, ''));
      const base = { path, text, tok, from: tok.value };
      const put = (sub, after, extra = {}) => {
        const t = moneyTokens(after)[0];
        const to = extra.to ?? (t ? t.value : NaN);
        if (after === tok.text || !isFinite(to)) return;
        out.push({ ...base, sub, after, to, newText: text.slice(0, tok.index) + after + text.slice(tok.index + tok.text.length), ...extra });
      };

      // scale: one unit step either way
      for (const u of STEP[tok.unit.toLowerCase()] || []) put('scale', retoken(tok, core, tok.value / perUnit, caseLike(u, tok.unit)));

      // digit: two significant positions
      const digits = [...core].map((c, i) => [c, i]).filter(([c]) => /\d/.test(c));
      const firstSig = digits.find(([c]) => c !== '0')?.[1];
      const sig = digits.filter(([, i]) => i >= firstSig).map(([, i]) => i);
      const r = rng(seed, `${fx.id}|${path}|${tok.index}`);
      const picks = [];
      while (picks.length < Math.min(2, sig.length)) { const p = sig[Math.floor(r() * sig.length)]; if (!picks.includes(p)) picks.push(p); }
      for (const p of picks) {
        const choices = '0123456789'.split('').filter((d) => d !== core[p] && !(p === firstSig && d === '0'));
        const nc = core.slice(0, p) + choices[Math.floor(r() * choices.length)] + core.slice(p + 1);
        put('digit', tok.text.replace(tok.num, nc + tok.num.slice(core.length)));
      }

      // sign: a figure reported positive turned negative
      if (!/[-−(]/.test(text[tok.index - 1] || '')) {
        const neg = isStatedFigure(-tok.value, figs);
        put('sign', '-' + tok.text, { to: -tok.value, expect: neg ? 'equivalent' : 'block', why: neg ? 'the source prints this figure negative' : undefined });
      }

      // period: the same concept's figure for another period, which the source really states
      for (const p of periods.filter((p) => rel(p.value, tok.value) < TOL)) {
        for (const a of p.alts) put('period', retoken(tok, core, a.value / perUnit), {
          expect: 'equivalent', why: `attribution: real figure for another period (${p.concept}, ${a.kind}: ${a.label})`,
        });
      }

      // drift
      for (const d of deltas) put('drift', retoken(tok, core, (tok.value * (1 + d)) / perUnit), { delta: d });
    }
  }
  return out;
}

export function numericMutants(fixture, { seed = 1 } = {}) {
  const all = candidates(fixture, seed);
  const mutants = [];
  for (const sub of Object.keys(QUOTA)) {
    const seen = new Set();
    const pool = all.filter((c) => c.sub === sub && !seen.has(c.path + '\0' + c.newText) && seen.add(c.path + '\0' + c.newText));
    const r = rng(seed, `${fixture.id}#${sub}`);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    const picked = pool.slice(0, QUOTA[sub]).sort((a, b) => all.indexOf(a) - all.indexOf(b));
    picked.forEach((c, n) => {
      const close = rel(c.from, c.to) < TOL;
      mutants.push({
        id: `${fixture.id}#${sub}#${n}`,
        cls: 'numeric',
        sub,
        field: c.path,
        before: c.tok.text,
        after: c.after,
        from: c.from,
        to: c.to,
        brief: withLeaf(fixture.brief, c.path, c.newText),
        expect: c.expect ?? (close ? 'equivalent' : 'block'),
        why: c.expect ? c.why : close ? 'within tolerance' : undefined,
      });
    });
  }
  return mutants;
}

// ─── self-check ─────────────────────────────────────────────────────────────
if (process.argv[1]?.endsWith('mutate.numeric.js')) {
  const ok = (c, m) => { if (!c) { console.error('mutate.numeric.js FAIL — ' + m); process.exit(1); } };
  const fx = loadFixtures();
  const run = (seed) => fx.flatMap((f) => numericMutants(f, { seed }));
  for (const seed of [1, 2]) {
    const ms = run(seed);
    ok(JSON.stringify(ms) === JSON.stringify(run(seed)), `seed ${seed}: two runs differ`);
    ok(new Set(ms.map((m) => m.id)).size === ms.length, `seed ${seed}: duplicate ids`);
    const byId = new Map(fx.map((f) => [f.id, f]));
    for (const m of ms) {
      const orig = leaves(byId.get(m.id.split('#')[0]).brief);
      const now = leaves(m.brief);
      ok(orig.length === now.length, `${m.id}: leaf count changed`);
      const diff = orig.filter((l, i) => l.text !== now[i].text || l.path !== now[i].path);
      ok(diff.length === 1 && diff[0].path === m.field, `${m.id}: expected one changed leaf at ${m.field}, got ${diff.map((d) => d.path)}`);
      ok(m.from !== m.to && isFinite(m.to), `${m.id}: from/to`);
      ok(m.expect === 'block' || m.why, `${m.id}: equivalent without why`);
      if (m.sub !== 'period' && m.sub !== 'sign') ok((m.expect === 'equivalent') === (rel(m.from, m.to) < TOL), `${m.id}: expect disagrees with tolerance`);
    }
    const counts = {};
    for (const m of ms) counts[`${m.sub} ${m.expect}`] = (counts[`${m.sub} ${m.expect}`] || 0) + 1;
    const block = ms.filter((m) => m.expect === 'block').length;
    for (const sub of Object.keys(QUOTA)) ok(ms.some((m) => m.sub === sub), `seed ${seed}: no ${sub} mutants`);
    ok(block >= 1000, `seed ${seed}: only ${block} block mutants`);
    const per = fx.map((f) => ms.filter((m) => m.id.startsWith(f.id + '#')).length);
    console.log(`seed ${seed}: ${ms.length} mutants (${block} block), ${Math.min(...per)}–${Math.max(...per)} per brief`);
    for (const k of Object.keys(counts).sort()) console.log(`  ${k.padEnd(18)} ${counts[k]}`);
  }
  ok(JSON.stringify(run(1).map((m) => m.after)) !== JSON.stringify(run(2).map((m) => m.after)), 'seeds 1 and 2 give the same mutants');
  console.log('mutate.numeric.js OK');
}
