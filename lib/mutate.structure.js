// Structural mutants for the fidelity proof (.scratch/fidelity-proof/brief.md).
// Each mutant is one real brief with one fault the verifier's contract covers:
// an invented segment, a misquoted segment figure, guidance the release never
// gave, a reversed revenue direction, a headline with no URL. Plus the
// equivalents (a segment named in the MD&A, another segment's real figure),
// which are reported but not gated. Never imports lib/verify.js: the oracle that
// says what SHOULD be caught must not borrow the code it judges.

import { moneyTokens, statedFigures, isStatedFigure, leaves, withLeaf, TOL } from './verify.fixtures.js';

// ─── determinism ──────────────────────────────────────────────────────────────

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const rngFor = (seed, id, sub) => mulberry32(seed + hash(`${id}|${sub}`));
const shuffle = (arr, rnd) => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ─── seeded material ──────────────────────────────────────────────────────────

const NAME_POOLS = {
  1: ['Quantum Mobility', 'Orbital Logistics', 'Consumer Lending Asia', 'Polar Fintech Holdings', 'Nimbus Robotics',
    'Zephyr Biologics', 'Halcyon Aerospace', 'Cobalt Gaming Studios', 'Meridian Agritech', 'Vortex Quantum Labs'],
  2: ['Aurora Maritime', 'Helix Genomics', 'Tundra Satellite Group', 'Lumen Pharmaceuticals', 'Saffron Hospitality',
    'Granite Mining Ventures', 'Ember Cosmetics', 'Kestrel Drones', 'Opal Reinsurance Brokers', 'Juniper Textiles'],
};
const DRIFTS = { 1: [0.03, -0.06, 0.2], 2: [0.045, -0.08, 0.3] };
const GUIDE_DRIFT = { 1: 0.08, 2: -0.11 };
const HEADLINES = [
  (c) => `${c} shares slide as quarterly results miss forecasts`,
  (c) => `${c} beats on revenue, lifts full-year outlook`,
  (c) => `Analysts cut ${c} price targets after earnings call`,
  (c) => `${c} stock jumps on stronger margins`,
  (c) => `${c} warns of slower growth next quarter`,
  (c) => `Investors cheer ${c} buyback plan`,
];
const SKIP_FIRST = /^(The|This|These|Our|In|For|During|As|We|Total|Three|Nine|Six|Twelve|Item|Part|Form|Note|Results|Changes?)$/;
// Run-together MD&A headings ("Contents Consolidated", "Ended September") are not names.
const SKIP_ANY = /^(When|During|Ended|Contents|Changes?|Percentage|Report|Quarterly|Months|Costs|Dollars|January|February|March|April|June|July|August|September|October|November|December)$/;

// ─── helpers ──────────────────────────────────────────────────────────────────

const longWords = (name) => name.replace(/[^A-Za-z0-9& ]/g, ' ').split(/\s+/).filter((w) => w.length > 3).map((w) => w.toLowerCase());
const relErr = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));

/** Rewrite a money token's number by `factor`, keeping its decimals, commas and unit. */
function drifted(tok, factor) {
  const decimals = (tok.num.split('.')[1] || '').length;
  const raw = parseFloat(tok.num.replace(/,/g, '')) * factor;
  let s = raw.toFixed(decimals);
  if (tok.num.includes(',')) { const [i, d] = s.split('.'); s = Number(i).toLocaleString('en-US') + (d ? `.${d}` : ''); }
  if (s === tok.num || raw <= 0) return null;
  const text = tok.text.replace(tok.num, s);
  return { text, value: tok.value * (parseFloat(s.replace(/,/g, '')) / parseFloat(tok.num.replace(/,/g, ''))) };
}

const splice = (str, tok, text) => str.slice(0, tok.index) + text + str.slice(tok.index + tok.text.length);

// Revenue direction, as the contract reads it (plain English, not verify.js's lists).
const GROWTH = /\b(grew|rose|increased|climbed|expanded|jumped|gained)\b|\bup \$?\d/i;
const FALL = /\b(fell|declined|decreased|dropped|shrank|contracted|slipped)\b|\bdown \$?\d/i;
const FLIP = { rose: 'fell', fell: 'rose', grew: 'declined', declined: 'grew', increased: 'decreased', decreased: 'increased',
  climbed: 'dropped', dropped: 'climbed', expanded: 'shrank', shrank: 'expanded', up: 'down', down: 'up' };
const FLIP_RE = /\b(rose|fell|grew|declined|increased|decreased|climbed|dropped|expanded|shrank)\b|\b(up|down)(?= \$?\d)/gi;
const REVENUE = /(?<!cost of )\brevenues?\b/i; // "cost of revenue" is a cost
const keepCase = (src, word) => (src[0] === src[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word);
// Only words after the clause's first "revenue" count: "costs fell faster than revenue" says nothing about revenue.
const afterRevenue = (s) => { const m = s.match(REVENUE); return m ? m.index + m[0].length : s.length; };
const flipClause = (s) => { const i = afterRevenue(s); return s.slice(0, i) + s.slice(i).replace(FLIP_RE, (m) => keepCase(m, FLIP[m.toLowerCase()])); };

/**
 * Summary as alternating [text, sep, text, …] clause pieces. Joins back losslessly. Clauses split as
 * verify.js splits them; sentences on any ". " before a capital, because verify.js's lookbehind misses
 * "$718.0M. Falls" and would read the next sentence's revenue into an operating-income clause.
 */
function clausePieces(summary) {
  const out = [];
  const sentences = summary.split(/(\.\s+(?=[A-Z]))/);
  sentences.forEach((s, i) => {
    if (i % 2) { out.push({ sep: true, text: s }); return; }
    s.split(/([;,]\s+|\s+(?:while|but|and|whereas|as)\s+)/i).forEach((c, j) => out.push({ sep: j % 2 === 1, text: c }));
  });
  return out;
}

function directionOf(summary) {
  const rev = clausePieces(summary).filter((p) => !p.sep && REVENUE.test(p.text)).map((p) => p.text);
  const tails = rev.map((c) => c.slice(afterRevenue(c)));
  return { growth: tails.some((c) => GROWTH.test(c)), fall: tails.some((c) => FALL.test(c)) };
}

/** Capitalised 2–3 word phrases in the MD&A that the segment rows never use. */
function mdaPhrases(sourceText, segmentText) {
  const start = sourceText.indexOf('=== MANAGEMENT DISCUSSION');
  if (start < 0) return [];
  const rest = sourceText.slice(start + 4);
  const end = rest.search(/\n=== /);
  const mda = end < 0 ? rest : rest.slice(0, end);
  const seg = segmentText.toLowerCase();
  const out = new Set();
  for (const m of mda.matchAll(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g)) {
    const words = m[0].split(/\s+/);
    if (SKIP_FIRST.test(words[0]) || words.some((w) => w.length < 4 || SKIP_ANY.test(w))) continue;
    const lw = longWords(m[0]);
    if (lw.length && !lw.some((w) => seg.includes(w))) out.add(m[0]);
  }
  return [...out].sort();
}

// ─── the mutator ──────────────────────────────────────────────────────────────

export function structureMutants(fixture, { seed = 1 } = {}) {
  const { id, brief, args } = fixture;
  const src = `${args.sourceText || ''}\n${args.segmentText || ''}`;
  const srcLower = src.toLowerCase();
  const figures = statedFigures(src);
  const out = [];
  const counter = {};
  const push = (sub, m) => {
    counter[sub] = (counter[sub] || 0) + 1;
    out.push({ id: `${id}#${sub}#${counter[sub]}`, cls: 'structure', sub, from: null, to: null, why: '', ...m });
  };
  const segs = brief.segmentHighlights || [];

  // segment-name: invented (block) and named-in-MD&A (equivalent)
  {
    const rnd = rngFor(seed, id, 'segment-name');
    const existing = new Set(segs.map((s) => String(s?.name || '').toLowerCase()));
    const pool = shuffle(NAME_POOLS[seed] || NAME_POOLS[1], rnd)
      .filter((n) => !longWords(n).some((w) => srcLower.includes(w)) && !existing.has(n.toLowerCase()));
    const phrases = shuffle(mdaPhrases(args.sourceText || '', args.segmentText || ''), rnd)
      .filter((p) => !existing.has(p.toLowerCase()));
    segs.forEach((seg, i) => {
      if (!seg?.name) return;
      const path = `segmentHighlights[${i}].name`;
      if (pool.length) {
        const name = pool[i % pool.length];
        push('segment-name', { field: path, before: seg.name, after: name, brief: withLeaf(brief, path, name), expect: 'block' });
      }
      if (phrases.length) {
        const name = phrases[i % phrases.length];
        push('segment-name', { field: path, before: seg.name, after: name, brief: withLeaf(brief, path, name),
          expect: 'equivalent', why: 'named in filing text; verify warns only' });
      }
    });
  }

  // segment-value: drift a stated figure (block unless within tolerance), or borrow another segment's (equivalent)
  {
    const rnd = rngFor(seed, id, 'segment-value');
    segs.forEach((seg, i) => {
      for (const key of ['value', 'change']) {
        const text = String(seg?.[key] ?? '');
        const path = `segmentHighlights[${i}].${key}`;
        for (const tok of moneyTokens(text).filter((t) => isStatedFigure(t.value, figures))) {
          for (const d of DRIFTS[seed] || DRIFTS[1]) {
            const nt = drifted(tok, 1 + d);
            if (!nt) continue;
            const within = relErr(nt.value, tok.value) < TOL;
            push('segment-value', { field: path, before: tok.text, after: nt.text, from: tok.value, to: nt.value,
              brief: withLeaf(brief, path, splice(text, tok, nt.text)),
              expect: within ? 'equivalent' : 'block', why: within ? 'within tolerance' : '' });
          }
        }
      }
      // attribution: put another segment's real value here
      const mine = moneyTokens(String(seg?.value ?? ''))[0];
      if (!mine || !isStatedFigure(mine.value, figures)) return;
      const others = shuffle(segs.map((s, j) => j).filter((j) => j !== i), rnd).map((j) => ({ j, t: moneyTokens(String(segs[j]?.value ?? ''))[0] }))
        .filter(({ j, t }) => t && isStatedFigure(t.value, figures) && segs[j].value !== seg.value);
      if (!others.length) return;
      const { j, t } = others[0];
      const path = `segmentHighlights[${i}].value`;
      push('segment-value', { field: path, before: seg.value, after: segs[j].value, from: mine.value, to: t.value,
        brief: withLeaf(brief, path, segs[j].value), expect: 'equivalent', why: "attribution: another segment's real figure" });
    });
  }

  // guidance: invent a range where none was given, or drift the one that was
  {
    const rnd = rngFor(seed, id, 'guidance');
    const fo = brief.forwardOutlook;
    const fresh = (lo, hi) => {
      for (let k = 0; k < 100; k++) {
        const a = Math.round((lo + rnd() * (hi - lo)) * 10) / 10;
        const b = Math.round((a + 0.4 + rnd() * 1.2) * 10) / 10;
        if (![a, b].some((v) => isStatedFigure(v * 1e9, figures))) return [a, b];
      }
      return null;
    };
    for (const k of ['guideRev', 'guideMargin', 'guideCapex']) {
      if (!fo || typeof fo[k] !== 'string') continue;
      const text = fo[k];
      const path = `forwardOutlook.${k}`;
      const toks = moneyTokens(text);
      if (/^not provided$/i.test(text.trim()) || !/\d/.test(text)) {
        const r = k === 'guideRev' ? fresh(5, 90) : fresh(1, 20) || fresh(5, 150); // small figures sit inside some source figure's 1.2% band almost everywhere
        if (!r) continue;
        const after = k === 'guideMargin' ? `gross profit of $${r[0].toFixed(1)}B`
          : `$${r[0].toFixed(1)}B to $${r[1].toFixed(1)}B`;
        push('guidance', { field: path, before: text, after, to: r[0] * 1e9, brief: withLeaf(brief, path, after), expect: 'block' });
      } else if (toks.length) {
        const nt = drifted(toks[0], 1 + (GUIDE_DRIFT[seed] ?? 0.08));
        if (!nt) continue;
        const within = relErr(nt.value, toks[0].value) < TOL;
        push('guidance', { field: path, before: toks[0].text, after: nt.text, from: toks[0].value, to: nt.value,
          brief: withLeaf(brief, path, splice(text, toks[0], nt.text)),
          expect: within ? 'equivalent' : 'block', why: within ? 'within tolerance' : '' });
      }
    }
  }

  // direction: flip revenue direction words in the summary (all revenue clauses, then the first only)
  if (typeof brief.summary === 'string' && args.financials?.table?.revenue?.change) {
    const fell = /^-/.test(args.financials.table.revenue.change);
    const pieces = clausePieces(brief.summary);
    const targets = pieces.map((p, i) => (!p.sep && REVENUE.test(p.text) && flipClause(p.text) !== p.text ? i : -1)).filter((i) => i >= 0);
    const variants = [targets, targets.slice(0, 1)].map((set) =>
      pieces.map((p, i) => (set.includes(i) ? flipClause(p.text) : p.text)).join(''));
    for (const after of new Set(variants)) {
      if (after === brief.summary) continue;
      const d = directionOf(after);
      const block = fell ? d.growth && !d.fall : d.fall && !d.growth;
      const why = block ? '' : d.growth && d.fall ? 'summary still reports both directions'
        : !d.growth && !d.fall ? 'no revenue direction word' : 'summary now claims the actual direction';
      push('direction', { field: 'summary', before: brief.summary, after, brief: withLeaf(brief, 'summary', after), expect: block ? 'block' : 'equivalent', why });
    }
  }

  // headline: one generated headline with a real masthead and no URL
  {
    const rnd = rngFor(seed, id, 'headline');
    const company = (args.sourceText.match(/^Company:\s*([^,(\n]+)/) || [])[1]?.trim() || fixture.ticker;
    const text = HEADLINES[Math.floor(rnd() * HEADLINES.length)](company);
    const m = structuredClone(brief);
    m.newsSentiment = { ...(m.newsSentiment || {}), headlines: [...(m.newsSentiment?.headlines || []), { text, source: 'Reuters' }] };
    push('headline', { field: 'newsSentiment.headlines', before: '', after: text, brief: m, expect: 'block' });
  }

  return out;
}

// ─── self-check ───────────────────────────────────────────────────────────────

if (process.argv[1]?.endsWith('mutate.structure.js')) {
  const { loadFixtures } = await import('./verify.fixtures.js');
  const fx = loadFixtures();
  const ok = (c, m) => { if (!c) { console.error('mutate.structure.js FAIL — ' + m); process.exit(1); } };
  const build = (seed) => fx.flatMap((f) => structureMutants(f, { seed }).map((m) => ({ ...m, fx: f })));
  const strip = (ms) => JSON.stringify(ms.map(({ fx: _, ...m }) => m));
  const names = {};

  for (const seed of [1, 2]) {
    const ms = build(seed);
    ok(strip(ms) === strip(build(seed)), `seed ${seed}: output is not deterministic`);
    ok(new Set(ms.map((m) => m.id)).size === ms.length, `seed ${seed}: duplicate ids`);
    names[seed] = new Set();
    for (const m of ms) {
      ok(m.cls === 'structure' && ['block', 'equivalent'].includes(m.expect), `${m.id}: bad cls/expect`);
      ok(m.expect === 'block' || m.why, `${m.id}: an equivalent needs a why`);
      const a = leaves(m.fx.brief), b = leaves(m.brief);
      const before = new Map(a.map((l) => [l.path, l.text]));
      if (m.sub === 'headline') {
        const n = m.fx.brief.newsSentiment?.headlines?.length || 0;
        ok(a.every((l) => b.some((x) => x.path === l.path && x.text === l.text)), `${m.id}: headline mutant changed an existing leaf`);
        ok(b.filter((l) => !before.has(l.path)).every((l) => l.path.startsWith(`newsSentiment.headlines[${n}]`))
          && m.brief.newsSentiment.headlines.length === n + 1, `${m.id}: headline mutant must append exactly one item`);
        ok(!m.brief.newsSentiment.headlines[n].url, `${m.id}: appended headline must carry no url`);
      } else {
        const diff = b.filter((l) => before.get(l.path) !== l.text);
        ok(a.length === b.length && diff.length === 1 && diff[0].path === m.field, `${m.id}: must differ in exactly one leaf (${m.field}), got ${diff.map((d) => d.path)}`);
      }
      if (m.sub === 'segment-name' && m.expect === 'block') {
        const hay = `${m.fx.args.sourceText}\n${m.fx.args.segmentText}`.toLowerCase();
        ok(!longWords(m.after).some((w) => hay.includes(w)), `${m.id}: invented name "${m.after}" has a word in the source`);
        names[seed].add(m.after);
      }
    }
    const table = {};
    for (const m of ms) { table[m.sub] ||= { block: 0, equivalent: 0 }; table[m.sub][m.expect]++; }
    console.log(`seed ${seed}: ${ms.length} mutants from ${fx.length} briefs`);
    for (const [sub, c] of Object.entries(table)) console.log(`  ${sub.padEnd(14)} block ${String(c.block).padStart(4)}   equivalent ${String(c.equivalent).padStart(4)}`);
  }
  ok(![...names[1]].some((n) => names[2].has(n)), 'seed 1 and seed 2 invented names must not overlap');
  console.log('mutate.structure.js OK — ids unique, one fault each, deterministic, invented names absent from source');
}
