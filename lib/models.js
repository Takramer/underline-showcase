// Which model writes which part of the brief, and which key pays for it.
//
// A brief is two jobs wearing one coat. Most of it is LEDGER work — read the
// segment note, take the right column, do the arithmetic, say what happened.
// A smaller part is JUDGEMENT — commit to a view, set thresholds the next
// filing can settle, decide what the quarter was worth. The 2026-08-10
// comparison measured the difference: on fidelity the models tied 2-2-2, but
// on commitment the stronger model won 6-0 and on numeric thresholds 5-0.
//
// So paying a premium for the whole brief buys sharpness on the third of it
// that needs sharpness, and pays it again on the two thirds that only need
// care. Splitting lets the premium land where it earns something.
//
// ⚠️ THE SCORECARD IS THE CONSTRAINT. Grades are never recomputed — a grade is
// a judgement about one quarter — and Hindsight shows six quarters side by
// side. Two models scoring identical data 4.8 points apart (the 2026-08-09
// result) silently turns that column into two different rubrics. Whatever
// scores must stay pinned, and `gradedBy` is stamped on every report so a
// change is visible instead of silent.
//
// Default is a single model for everything, which is exactly today's behaviour
// and today's cost. The split only happens when it is configured on.

export const SECTION_GROUPS = {
  // Extraction and arithmetic. Accuracy matters, flair does not.
  ledger: [
    'summary', 'financialsNote', 'segmentHighlights', 'keyRisks',
    'managementSignals', 'newsSentiment', 'undergroundMetrics', 'deepDiveRecs',
  ],
  // Commitment, thresholds, and the grade.
  judgement: ['forwardOutlook', 'theSetup', 'scorecard'],
};

// Env-driven so keys and models can change without a deploy.
//   REPORT_MODEL_LEDGER     e.g. claude-sonnet-5
//   REPORT_MODEL_JUDGEMENT  e.g. claude-opus-5
// Unset, both fall back to REPORT_MODEL_DEFAULT and the pipeline makes ONE call.
const DEFAULT_MODEL = () => process.env.REPORT_MODEL_DEFAULT || 'claude-fable-5-2';

export const routeFor = (group) =>
  process.env[`REPORT_MODEL_${group.toUpperCase()}`] || DEFAULT_MODEL();

// The clerk and the skeptic classify a desk the code already computed.
// Haiku by default: a small JSON classification over numbers the code already
// computed does not need the brief model. apiKeyFor() falls back to the shared
// key, so no Haiku key is required. Never Opus: these stages must not become
// the grade.
export function clerkRoute() {
  const candidates = [process.env.REPORT_MODEL_CLERK, process.env.REPORT_MODEL_HAIKU, 'claude-haiku-5-5'].filter(Boolean);
  return candidates.find((model) => !/opus/i.test(model)) || 'claude-haiku-5-5';
}

/** True when every group resolves to the same model — then one call does it all. */
export const isSingleModel = () =>
  new Set(Object.keys(SECTION_GROUPS).map(routeFor)).size === 1;

/**
 * The key that pays for a given model.
 *
 * Per-model keys let spend be attributed and capped separately — a premium
 * model on its own key cannot quietly drain the budget the rest of the product
 * runs on, and a key that expires takes down one section rather than the app.
 * Falls back to the shared key, so nothing breaks before the keys exist.
 *
 *   ANTHROPIC_API_KEY_OPUS / _SONNET / _HAIKU / _FABLE  → per family
 *   ANTHROPIC_API_KEY                                   → everything else
 */
export function apiKeyFor(model = '') {
  const family = String(model).match(/opus|sonnet|haiku|fable/i)?.[0]?.toUpperCase();
  return (family && process.env[`ANTHROPIC_API_KEY_${family}`]) || process.env.ANTHROPIC_API_KEY;
}

/** Keep only the fields a group owns, so a merge cannot have two owners. */
function pickGroup(brief, group) {
  const out = {};
  for (const k of SECTION_GROUPS[group] || []) if (brief && k in brief) out[k] = brief[k];
  return out;
}

/**
 * Merge group outputs into one brief.
 *
 * Later groups do not overwrite earlier ones outside their own fields — a
 * judgement pass that volunteers a `summary` must not silently replace the
 * ledger pass's, because the ledger pass is the one that read the numbers.
 */
export function mergeGroups(parts) {
  const out = {};
  for (const [group, brief] of Object.entries(parts)) Object.assign(out, pickGroup(brief, group));
  return out;
}

export function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const env = { ...process.env };
  const reset = () => {
    for (const k of Object.keys(process.env)) if (/^(REPORT_MODEL|ANTHROPIC_API_KEY)/.test(k)) delete process.env[k];
    Object.assign(process.env, Object.fromEntries(Object.entries(env).filter(([k]) => !/^(REPORT_MODEL|ANTHROPIC_API_KEY)/.test(k))));
  };

  reset();
  ok(isSingleModel(), 'with nothing configured the pipeline must make ONE call');
  ok(routeFor('ledger') === routeFor('judgement'), 'both groups default to the same model');

  process.env.REPORT_MODEL_JUDGEMENT = 'claude-opus-5';
  ok(!isSingleModel(), 'configuring one group must split the run');
  ok(routeFor('judgement') === 'claude-opus-5' && routeFor('ledger') === DEFAULT_MODEL(), 'routes resolve independently');

  process.env.ANTHROPIC_API_KEY = 'shared';
  ok(apiKeyFor('claude-opus-5') === 'shared', 'falls back to the shared key');
  process.env.ANTHROPIC_API_KEY_OPUS = 'opus-key';
  ok(apiKeyFor('claude-opus-5') === 'opus-key', 'a per-family key wins');
  ok(apiKeyFor('claude-sonnet-5') === 'shared', 'and does not leak to other families');

  // Every schema field must belong to exactly one group, or a merge drops it.
  const all = [...SECTION_GROUPS.ledger, ...SECTION_GROUPS.judgement];
  ok(new Set(all).size === all.length, 'no field may be owned by two groups');

  const merged = mergeGroups({
    ledger: { summary: 'L', scorecard: { total: 1 } },      // scorecard is NOT the ledger's
    judgement: { scorecard: { total: 9 }, summary: 'J' },   // summary is NOT the judgement's
  });
  ok(merged.summary === 'L', 'the ledger pass owns the summary');
  ok(merged.scorecard.total === 9, 'the judgement pass owns the scorecard');

  process.env.REPORT_MODEL_CLERK = 'claude-opus-5';
  ok(!/opus/i.test(clerkRoute()), 'the clerk and the skeptic do not run on Opus');
  delete process.env.REPORT_MODEL_CLERK;

  reset();
  console.log(`models.js OK — ${all.length} fields across ${Object.keys(SECTION_GROUPS).length} groups; single-call default, per-family keys`);
}

if (process.argv[1]?.endsWith('models.js')) demo();
