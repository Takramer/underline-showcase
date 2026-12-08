// JSON schemas for the model calls, sent as structured outputs:
//   output_config: { format: { type: 'json_schema', schema } }
//
// They describe only what the MODEL writes. Everything the code adds after it
// (gradedBy, verification, claims, scorecard.reason/clamped, real headlines,
// deepDiveRecs[].url) is not here, and must not be: a field in the schema is a
// field the model is forced to fill.
//
// The API subset: every object closes with additionalProperties:false and lists
// every property in `required`; optional means nullable. No min/max, no
// length limits, no item counts. Ranges and counts stay prompt rules and code
// guards (clampScorecard, verifyBrief, cleanDeepDiveRecs, filterClaims).

const str = { type: 'string' };
const strs = { type: 'array', items: str };
// anyOf rather than type: [...]: the API documents anyOf; type arrays it does not.
const nullableStr = { anyOf: [{ type: 'string' }, { type: 'null' }] };
const int = { type: 'integer' };
const obj = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const arrOf = (properties) => ({ type: 'array', items: obj(properties) });
const oneOf = (...values) => ({ type: 'string', enum: values });

export const SCORE_LABELS = [
  'Revenue Quality', 'Margin Trajectory', 'Balance Sheet',
  'Management Credibility', 'Forward Visibility',
];

export const BRIEF_SCHEMA = obj({
  summary: str,
  financialsNote: str,
  // change is null when there is no prior-year column of the same length.
  segmentHighlights: arrOf({ name: str, value: str, change: nullableStr, positive: { type: 'boolean' }, note: str }),
  keyRisks: arrOf({ severity: oneOf('High', 'Medium', 'Low'), text: str }),
  managementSignals: strs,
  newsSentiment: obj({
    overall: oneOf('Positive', 'Mixed', 'Cautious'),
    // ponytail: no supported keyword forces an empty array (maxItems is out).
    // Null items carry no text, so the model cannot write a headline here;
    // generate-report.js replaces the array with real ones or [] regardless.
    headlines: { type: 'array', items: { type: 'null' } },
  }),
  // Scores 48-95 are a prompt rule; verifyBrief and clampScorecard enforce.
  scorecard: obj({
    total: int,
    breakdown: arrOf({ label: oneOf(...SCORE_LABELS), score: int }),
  }),
  forwardOutlook: obj({
    momentum: oneOf('Accelerating', 'Stable', 'Slowing', 'Deteriorating'),
    momNote: str,
    guideRev: str,
    guideMargin: str,
    guideCapex: str,
    catalysts: strs,
    callQuestions: strs,
    consensusView: str,
  }),
  // No current renderer reads this; the shape is the last one that did
  // (ReportView before ff5c9b0): metric, value, reason, trend.
  undergroundMetrics: arrOf({ metric: str, value: str, reason: str, trend: str }),
  theSetup: obj({
    scenarios: arrOf({ direction: oneOf('up', 'flat', 'down'), title: str, odds: str, body: str, watch: str }),
    gradeMover: str,
  }),
  deepDiveRecs: arrOf({ form: str, section: str, reason: str }),
});

/** The brief schema cut to these top-level fields, for one pass of a split run. */
export function schemaFor(fields) {
  const properties = {};
  for (const f of fields) {
    if (!(f in BRIEF_SCHEMA.properties)) throw new Error(`schemaFor: no brief field "${f}"`);
    properties[f] = BRIEF_SCHEMA.properties[f];
  }
  return obj(properties);
}

// Mirrors CLAIM_CONCEPTS, CLERK_CODES and ATTACK_LINE in lib/desk.js; demo()
// fails if they drift.
const CONCEPTS = [
  'revenue', 'grossMargin', 'operatingMargin', 'epsDiluted', 'fcf',
  'accountsReceivable', 'inventory', 'deferredRevenue', 'dilutedShares', 'sbcToRevenue',
];
const CLERK_CODES = [
  'ADJUSTED_BEAT', 'GAAP_BEAT', 'BOTH_MISS', 'GAAP_ONLY', 'UNALIGNED',
  'WIDE_DISPERSION', 'AR_OUTGROWS_REVENUE', 'INV_OUTGROWS_REVENUE', 'MARGIN_DOWN',
  'DILUTION', 'SBC_UP', 'PRIOR_MISS', 'NONE',
];
const ATTACK_CODES = [
  'AR_OUTGROWS_REVENUE', 'INV_OUTGROWS_REVENUE', 'MARGIN_DOWN', 'ADJUSTED_BEAT',
  'GAP_WIDENING', 'WIDE_DISPERSION', 'NO_RELEASE', 'PRIOR_MISS', 'DILUTION', 'SBC_UP',
];

export const CLERK_SCHEMA = obj({
  contradictions: arrOf({ code: oneOf(...CLERK_CODES), periodEnd: nullableStr, note: str }),
  claims: arrOf({
    concept: oneOf(...CONCEPTS),
    op: oneOf('above', 'below'),
    threshold: { type: 'number' },
    unit: oneOf('usd', 'ratio', 'usd_per_share'),
    horizon: oneOf('next_quarter'),
    tiedTo: oneOf(...CLERK_CODES),
  }),
});

export const SKEPTIC_SCHEMA = obj({
  attacks: arrOf({
    code: oneOf(...ATTACK_CODES),
    line: oneOf(...SCORE_LABELS),
    killsClaim: { anyOf: [oneOf(...CONCEPTS), { type: 'null' }] },
  }),
  survives: { type: 'array', items: oneOf(...CONCEPTS) },
});

// ─── self-check ───────────────────────────────────────────────────────────────

const KEYWORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum',
  'const', 'anyOf', 'allOf', '$ref', '$defs', 'format', 'description', 'title',
]);

// Every keyword in the API's subset, every object closed, every property required.
function lint(schema, path = '$') {
  const errs = [];
  for (const k of Object.keys(schema)) if (!KEYWORDS.has(k)) errs.push(`${path}: unsupported keyword "${k}"`);
  if (Array.isArray(schema.type)) errs.push(`${path}: type array, use anyOf`);
  const types = [].concat(schema.type || []);
  if (types.includes('object') || schema.properties) {
    if (schema.additionalProperties !== false) errs.push(`${path}: additionalProperties must be false`);
    for (const p of Object.keys(schema.properties || {})) {
      if (!(schema.required || []).includes(p)) errs.push(`${path}.${p}: not in required`);
      errs.push(...lint(schema.properties[p], `${path}.${p}`));
    }
  }
  if (schema.items) errs.push(...lint(schema.items, `${path}[]`));
  for (const k of ['anyOf', 'allOf']) for (const [i, s] of (schema[k] || []).entries()) errs.push(...lint(s, `${path}.${k}[${i}]`));
  return errs;
}

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array'
  : Number.isInteger(v) ? 'integer' : typeof v);

// Just enough JSON Schema to check a brief against the subset above.
export function validate(schema, v, path = '$') {
  const errs = [];
  if (schema.anyOf && !schema.anyOf.some((s) => !validate(s, v, path).length)) errs.push(`${path}: matches no anyOf branch`);
  if (schema.type) {
    const t = typeOf(v);
    const ok = [].concat(schema.type).some((x) => x === t || (x === 'number' && t === 'integer'));
    if (!ok) return [...errs, `${path}: expected ${schema.type}, got ${t}`];
  }
  if (schema.enum && !schema.enum.includes(v)) errs.push(`${path}: ${JSON.stringify(v)} not in enum`);
  if ('const' in schema && schema.const !== v) errs.push(`${path}: not ${JSON.stringify(schema.const)}`);
  if (schema.properties && v && typeof v === 'object') {
    for (const r of schema.required || []) if (!(r in v)) errs.push(`${path}.${r}: missing`);
    for (const k of Object.keys(v)) {
      if (!(k in schema.properties)) { if (schema.additionalProperties === false) errs.push(`${path}.${k}: not allowed`); continue; }
      errs.push(...validate(schema.properties[k], v[k], `${path}.${k}`));
    }
  }
  if (schema.items && Array.isArray(v)) v.forEach((x, i) => errs.push(...validate(schema.items, x, `${path}[${i}]`)));
  return errs;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const { SECTION_GROUPS } = await import('./models.js');
  const desk = await import('./desk.js');

  for (const [name, s] of Object.entries({ BRIEF_SCHEMA, CLERK_SCHEMA, SKEPTIC_SCHEMA })) {
    const errs = lint(s, name);
    ok(!errs.length, errs.join('\n'));
  }
  ok(lint({ type: 'object', properties: { a: str }, required: [] }).length === 2, 'the lint must catch an open object and a missing required');
  ok(lint({ type: 'integer', minimum: 48 }).length === 1, 'the lint must catch an unsupported keyword');

  const brief = {
    summary: 'Revenue rose to $13.65B from $13.28B, up 2.8% from a year ago.',
    financialsNote: 'Gross margin fell 2.1 percentage points.',
    segmentHighlights: [
      { name: 'Client Computing Group', value: '$8.54B', change: '+4.6% YoY', positive: true, note: 'Notebook volumes rose.' },
      { name: 'Intel Foundry', value: '$4.24B', change: null, positive: false, note: 'No prior-year column.' },
    ],
    keyRisks: [{ severity: 'High', text: 'Foundry losses widened.' }],
    managementSignals: ['Cut capex guidance.'],
    newsSentiment: { overall: 'Cautious', headlines: [] },
    scorecard: { total: 61, breakdown: SCORE_LABELS.map((label, i) => ({ label, score: 55 + i * 4 })) },
    forwardOutlook: {
      momentum: 'Slowing', momNote: 'Growth slowed.', guideRev: '$13.3B to $14.3B',
      guideMargin: 'Not provided', guideCapex: 'Not provided',
      catalysts: ['18A ramp'], callQuestions: ['What share of foundry revenue is external?'],
      consensusView: 'The market expects a flat quarter.',
    },
    undergroundMetrics: [],
    theSetup: {
      scenarios: ['up', 'flat', 'down'].map((direction) => ({ direction, title: 'If it goes right', odds: '35%', body: 'Body.', watch: 'Gross margin above 40%.' })),
      gradeMover: 'Revenue above $14B moves this up.',
    },
    deepDiveRecs: [{ form: '10-Q', section: 'Note 4 — Segments', reason: 'Foundry operating loss by quarter.' }],
  };
  const v = (b) => validate(BRIEF_SCHEMA, b);
  ok(!v(brief).length, 'a realistic brief must validate: ' + v(brief).join('; '));
  ok(v({ ...brief, gradedBy: 'x' }).some((e) => e.includes('gradedBy: not allowed')), 'an extra top-level field must fail');
  ok(v({ ...brief, keyRisks: [{ severity: 'Severe', text: 'x' }] }).length, 'a wrong enum must fail');
  const { summary, ...noSummary } = brief;
  ok(v(noSummary).some((e) => e.includes('summary: missing')), 'a missing field must fail');
  ok(v({ ...brief, newsSentiment: { overall: 'Mixed', headlines: [{ title: 'Reuters: x' }] } }).length, 'a written headline must fail');
  ok(v({ ...brief, scorecard: { ...brief.scorecard, total: 61.5 } }).length, 'a fractional score must fail');

  // Split run: each pass's schema, together, is exactly the brief.
  const top = Object.keys(BRIEF_SCHEMA.properties).sort();
  const covered = Object.values(SECTION_GROUPS).flatMap((g) => Object.keys(schemaFor(g).properties)).sort();
  ok(JSON.stringify(covered) === JSON.stringify(top), `SECTION_GROUPS ${covered} must cover exactly ${top}`);
  ok(JSON.stringify(schemaFor(Object.keys(BRIEF_SCHEMA.properties))) === JSON.stringify(BRIEF_SCHEMA), 'schemaFor(all) must equal BRIEF_SCHEMA');
  ok(!validate(schemaFor(SECTION_GROUPS.judgement), { forwardOutlook: brief.forwardOutlook, theSetup: brief.theSetup, scorecard: brief.scorecard }).length, 'a judgement pass must validate on its own');

  // The clerk and skeptic enums must match what desk.js accepts.
  ok(JSON.stringify(CONCEPTS) === JSON.stringify(desk.CLAIM_CONCEPTS), 'concept list drifted from desk.CLAIM_CONCEPTS');
  ok(desk.CLERK_SYSTEM.includes(CLERK_CODES.join(' | ')), 'clerk codes drifted from CLERK_SYSTEM');
  ok(desk.SKEPTIC_SYSTEM.includes(ATTACK_CODES.join(' | ')), 'attack codes drifted from SKEPTIC_SYSTEM');
  const clerk = {
    contradictions: [{ code: 'AR_OUTGROWS_REVENUE', periodEnd: '2025-09-27', note: 'Receivables grew faster than revenue.' }],
    claims: [{ concept: 'revenue', op: 'above', threshold: 13.8e9, unit: 'usd', horizon: 'next_quarter', tiedTo: 'AR_OUTGROWS_REVENUE' }],
  };
  ok(!validate(CLERK_SCHEMA, clerk).length, 'a clerk reply must validate: ' + validate(CLERK_SCHEMA, clerk).join('; '));
  ok(validate(CLERK_SCHEMA, { ...clerk, claims: [{ ...clerk.claims[0], horizon: 'next_year' }] }).length, 'a clerk horizon other than next_quarter must fail');
  const skeptic = { attacks: [{ code: 'MARGIN_DOWN', line: 'Margin Trajectory', killsClaim: null }], survives: ['revenue'] };
  ok(!validate(SKEPTIC_SCHEMA, skeptic).length, 'a skeptic reply must validate');
  ok(validate(SKEPTIC_SCHEMA, { ...skeptic, attacks: [{ ...skeptic.attacks[0], killsClaim: 'price' }] }).length, 'a skeptic killsClaim outside the concepts must fail');

  console.log(`briefSchema.js OK — ${top.length} brief fields, 3 schemas inside the structured-output subset`);
}

if (process.argv[1]?.endsWith('briefSchema.js')) await demo();
