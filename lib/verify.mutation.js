// Mutation test for lib/verify.js. Takes 29 real briefs, plants one fault in
// each copy (a misquoted figure, an invented segment, conjured guidance, a
// reversed direction, a fake headline) and counts how many verifyBrief blocks.
//
//   node lib/verify.mutation.js              seeds 1 and 2, summary per class
//   node lib/verify.mutation.js --seed=2     one seed
//   node lib/verify.mutation.js --survivors  every survivor, one per line
//
// Exits non-zero when any must-kill mutant survives, when there are fewer than
// 1,000 of them, or when a verdict on an unmutated brief has moved off
// fixtures/verify/snapshot.json. Rules: .scratch/fidelity-proof/brief.md and
// docs/FIDELITY_PROOF.md.

import { verifyBrief } from './verify.js';
import { loadFixtures, checkSnapshot } from './verify.fixtures.js';
import { numericMutants } from './mutate.numeric.js';
import { structureMutants } from './mutate.structure.js';

const blockKeys = (v) => new Set(v.violations.filter((x) => x.severity === 'block').map((x) => `${x.code} ${x.field}`));

export function runMutation(seed) {
  const rows = [];
  for (const fx of loadFixtures()) {
    const base = blockKeys(verifyBrief(fx.brief, fx.args));
    const baseFields = new Set([...base].map((k) => k.split(' ')[1]));
    for (const m of [...numericMutants(fx, { seed }), ...structureMutants(fx, { seed })]) {
      // A fault planted in a field that already blocks cannot be told apart.
      if ([...baseFields].some((f) => m.field === f || m.field.startsWith(f + '.') || m.field.startsWith(f + '['))) continue;
      const fresh = [...blockKeys(verifyBrief(m.brief, fx.args))].filter((k) => !base.has(k));
      rows.push({ ...m, brief: undefined, killed: fresh.length > 0, by: fresh });
    }
  }
  return rows;
}

function summarise(rows) {
  const by = {};
  for (const r of rows) {
    const k = `${r.cls}.${r.sub}`;
    const s = (by[k] ||= { must: 0, killed: 0, equivalent: 0, eqBlocked: 0 });
    if (r.expect === 'block') { s.must++; if (r.killed) s.killed++; }
    else { s.equivalent++; if (r.killed) s.eqBlocked++; }
  }
  return by;
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : '—');

if (process.argv[1]?.endsWith('verify.mutation.js')) {
  const argSeed = process.argv.find((a) => a.startsWith('--seed='));
  const seeds = argSeed ? [Number(argSeed.slice(7))] : [1, 2];
  const showAll = process.argv.includes('--survivors');
  let failed = false;

  const snap = checkSnapshot();
  if (snap.diffs.length) {
    failed = true;
    console.error(`INVARIANT BROKEN — ${snap.diffs.length} unmutated verdict(s) moved off the snapshot: ${snap.diffs.map((d) => d.id).join(', ')}`);
  } else console.log(`invariant: ${snap.checked} unmutated verdicts match the snapshot`);

  for (const seed of seeds) {
    const rows = runMutation(seed);
    const by = summarise(rows);
    const must = rows.filter((r) => r.expect === 'block');
    const killed = must.filter((r) => r.killed).length;
    console.log(`\nseed ${seed} — ${rows.length} mutants, ${must.length} must-kill, ${killed} killed (${pct(killed, must.length)})`);
    console.log('class                    must  killed   rate    equivalent (blocked anyway)');
    for (const [k, s] of Object.entries(by).sort()) {
      console.log(`${k.padEnd(24)} ${String(s.must).padStart(5)} ${String(s.killed).padStart(7)} ${pct(s.killed, s.must).padStart(7)}    ${s.equivalent} (${s.eqBlocked})`);
    }
    const survivors = must.filter((r) => !r.killed);
    for (const r of showAll ? survivors : survivors.slice(0, 15)) {
      console.log(`  survivor ${r.id}  ${r.field}  "${r.before}" → "${r.after}"`);
    }
    if (!showAll && survivors.length > 15) console.log(`  … ${survivors.length - 15} more (--survivors)`);
    if (must.length < 1000) { failed = true; console.error(`FAIL — only ${must.length} must-kill mutants for seed ${seed}; the goal is 1,000+`); }
    if (survivors.length) { failed = true; console.error(`FAIL — ${survivors.length} must-kill mutant(s) survived for seed ${seed}`); }
  }
  process.exit(failed ? 1 : 0);
}
