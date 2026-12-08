// Writing a brief: the prompt, the model calls, and the failsafe.
//
// api/generate-report.js gathers the context; this turns it into a verified
// brief. `ctx` is that context, one object so the prompt the model reads and
// the source text the verifier checks against are built from the same thing:
//   { ticker, quarter, year, company, form, financials, mdaText, extraContext,
//     docs: { segmentTable, release, desk } }

import Anthropic from '@anthropic-ai/sdk';
import { SECTION_GROUPS, routeFor, isSingleModel, apiKeyFor, mergeGroups, clerkRoute } from './models.js';
import {
  filterClerkOutput, filterClaims, applySkeptic,
  clampScorecard, applyWatches, withPhrases,
  CLERK_SYSTEM, SKEPTIC_SYSTEM, DESK_RULES,
} from './desk.js';
import { verifyBrief, applyVerdict, verdictLine } from './verify.js';
import { BRIEF_SCHEMA, schemaFor, CLERK_SCHEMA, SKEPTIC_SCHEMA } from './briefSchema.js';
import { statementsContext } from './statements.js';

// The function budget is 180s: Fable 5.2 at medium effort took 62–118s per
// brief across five tickers (bench, 17 Nov 2026), so 120s left no room.
// Claims are skipped once the fetches have used this much of it, measured from
// when the slow fetches began.
const CLAIMS_CUTOFF_MS = 20_000;
// A corrective retry starts only this soon after the slow fetches began (the
// same clock as the claims cutoff). A retry is a full generation, so one started
// later would hit the deadline below; it would throw and refund, but the reader
// gets nothing they would not have had from the stripped first draft.
const RETRY_CUTOFF_MS = 55_000;
// Every brief call, retry included, aborts this long after the slow fetches
// began. An abort throws, and a throw reaches the quota refund; a function the
// platform kills at 180s never does. Leaves ~5s before workStarted (CIK,
// filing, facts) and ~10s after for verify, save and response.
const BRIEF_DEADLINE_MS = 165_000;

const clients = new Map();
function clientFor(model) {
  const key = apiKeyFor(model);
  if (!clients.has(key)) clients.set(key, new Anthropic({ apiKey: key }));
  return clients.get(key);
}

// Current models think before they answer unless told otherwise, and the
// thinking is billed against max_tokens. At the old 4,096 cap and the default
// `high` effort, Sonnet 5 spent the whole budget thinking and returned no
// JSON (17 Nov 2026: 49s, ~9 cents, nothing to show). The larger cap means
// thinking can no longer starve the answer. Every model call goes through here.
// Medium for the brief: the blind test (.scratch/blind-q3-2026/RESULTS.md) had
// Opus medium within 5 points of the winner at half its cost. The clerk and
// skeptic stay low: Haiku at its default (medium) ran past their 12s limit.
const EFFORT = 'medium';
// An annual report runs at low. Thinking counts against max_tokens, and a 10-K
// carries the full year, the derived fourth quarter and an annual MD&A side by
// side: AAPL's FY2026 10-K at medium spent all 16,000 tokens in 159s and
// returned nothing (5 Dec 2026), where 10-Qs at medium used 8,150-12,650. At
// low, Fable used 3,300-10,100 on the same bench and scored 83.5 against
// medium's 90.2 (.scratch/blind-q3-2026/bench/RESULTS.md).
// ponytail: effort by form, so a fourth-quarter grade comes from a lower effort
// than the other three; if 10-Ks fit at medium once measured, drop this, or
// raise the 165s deadline (Vercel allows 300s) and the cap together.
const ANNUAL_EFFORT = 'low';

// `schema` makes the API hold the reply to that JSON shape (structured outputs),
// so a reply that parses is guaranteed; a cut-off or a refusal still throws below.
async function ask(model, params, schema, options, effort = EFFORT) {
  const msg = await clientFor(model).messages.create({
    model,
    output_config: { effort, format: { type: 'json_schema', schema } },
    ...params,
  }, options);
  const u = msg.usage || {};
  console.log(`[model] ${model} stop=${msg.stop_reason} in=${u.input_tokens} cached=${u.cache_read_input_tokens || 0} out=${u.output_tokens}`);
  if (msg.stop_reason === 'max_tokens') throw new Error(`${model} hit max_tokens (${params.max_tokens}) before finishing`);
  if (msg.stop_reason === 'refusal') throw new Error(`${model} declined (${msg.stop_details?.category || 'no category'})`);
  return msg.content?.find((part) => part.type === 'text')?.text;
}

// Prompt text withheld from the public copy.
export const SYSTEM = `[withheld]`;

/**
 * `docs` carries the two sources added after the fidelity audit — the filer's
 * own segment note and its own earnings release. Both are optional and both
 * change what the model is ALLOWED to write, so their absence is stated
 * explicitly rather than left as a silent gap for the model to fill.
 */
export function buildPrompt({ ticker, quarter, year, company, form, financials, mdaText, extraContext, docs = {} }) {
  const { segmentTable, release, desk } = docs;
  // Claims are drafted beside the brief, not before it, and lockBrief writes
  // them into the watches afterwards — so the model never needs them here.
  const deskBlock = desk
    ? `=== DESK (computed, not a filing) ===
${JSON.stringify(desk)}

`
    : '';

  const segmentBlock = segmentTable
    ? `=== SEGMENT NOTE — VERBATIM FROM THIS FILING ("${segmentTable.title}") ===
The filer's own segment table, rendered from the XBRL in this filing. Segment
names and figures come from here and nowhere else.

How to read it: the first rows are headings that name the period each column
covers — often a "3 Months Ended" group and a "9 Months Ended" group side by
side, each with this year and last year. Figures are in the units stated in the
first row (usually millions). A row written as — Name — is a segment heading;
the rows under it belong to that segment until the next such heading. Empty
cells are held open with consecutive | so that column positions still line up.

Match each figure to a period by counting its column position against the
heading row. If a row's cells do not line up with the heading row, you do not
know which period that figure covers: report the segment without a change
figure rather than guessing. The three-month column is this quarter.

${segmentTable.lines.join('\n')}`
    : release?.tables
    ? `=== SEGMENT NOTE ===
Not available for this filing. If the RELEASE TABLES below break revenue into
business lines, those lines are your segments: names spelled exactly as the
release spells them, the current quarter's figure, and the change against the
same quarter a year earlier from the same table. Otherwise return
segmentHighlights as an empty array.`
    : `=== SEGMENT NOTE ===
Not available for this filing, so there are no segment figures to report.
Return segmentHighlights as an empty array.`;

  const releaseBlock = release
    ? `=== EARNINGS PRESS RELEASE (8-K Item 2.02, filed ${release.date}) ===
Management's own words about this quarter, and the only place guidance appears:
a 10-Q does not contain guidance. Quote guidance figures from here, or say the
company gave none.

${release.head}${release.outlook ? `\n\n--- outlook passage ---\n${release.outlook}` : ''}${release.tables ? `

--- RELEASE TABLES (the release's financial tables, flattened to text; rows run
label then figures, in the column order of the heading that precedes them) ---
${release.tables}` : ''}`
    : `=== EARNINGS PRESS RELEASE ===
Not found for this quarter, so you have NO guidance figures. Set guideRev,
guideMargin and guideCapex to "Not provided".`;

  const statements = statementsContext(financials.statements);
  const statementsBlock = statements
    ? `=== FINANCIAL STATEMENTS (from SEC EDGAR XBRL data; measured, not generated) ===
${statements}

`
    : '';

  // An annual report: the metrics block is the full year and the statements'
  // "this period" column is the derived fourth quarter. Saying which one the
  // brief is about, once and up front, spares the model reconciling the two.
  const annualNote = /^10-K/.test(form || '') && statements
    ? `Filing: annual report (10-K). The ACTUAL FINANCIAL METRICS block is the full fiscal year. This brief is about the fourth quarter: lead with the FINANCIAL STATEMENTS "this period" column, and name any full-year figure as the full year.
`
    : '';

  return `Company: ${company} (${ticker})
Reporting Period: ${quarter} ${year}
${annualNote}
=== ACTUAL FINANCIAL METRICS (from SEC EDGAR XBRL data) ===
${financials.context}

${statementsBlock}${deskBlock}
${segmentBlock}

=== MANAGEMENT DISCUSSION & ANALYSIS (from SEC ${form} filing) ===
${mdaText}

${releaseBlock}

=== REAL ANALYST & MACRO DATA ===
${extraContext || 'Not available for this ticker — proceed without it.'}

Write the earnings brief for ${company} from the data above.`;
}

async function callModel(ctx, model, appendix = '', schema = BRIEF_SCHEMA, signal) {
  const text = await ask(model, {
    max_tokens: 16_000,
    // SYSTEM is identical on every call — cache it so repeat generations only
    // pay full input price for the per-ticker prompt.
    system: [
      { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } },
      // Filing text stays untrusted under SYSTEM. The desk is our arithmetic,
      // so its rules are a second block the filer cannot write.
      ...(ctx.docs?.desk ? [{ type: 'text', text: DESK_RULES, cache_control: { type: 'ephemeral' } }] : []),
    ],
    messages: [{ role: 'user', content: buildPrompt(ctx) + appendix }],
  }, schema, { signal }, /^10-K/.test(ctx.form || '') ? ANNUAL_EFFORT : EFFORT);
  return parseModelJson(text);
}

/**
 * One brief, from one model or two.
 *
 * With no routing configured this is a single call. Configure
 * `REPORT_MODEL_JUDGEMENT` and the run splits: a ledger pass that reads the
 * numbers and a judgement pass that commits to a view and sets the grade.
 *
 * The two passes run CONCURRENTLY off the same grounded context rather than
 * sequentially. A judgement pass fed the ledger's prose would be more
 * internally consistent, but it would also serialise two 15-25s calls inside a
 * 60s function budget, and a brief that times out is worth less than one whose
 * halves phrase a shared fact two ways. Both read the same numbers, and the
 * verifier checks both against those numbers either way.
 *
 * `appendix` rides on every pass, which is how the corrective retry reaches the
 * same models as the first attempt.
 */
async function generateBrief(ctx, appendix = '', signal) {
  // A grade is only comparable to grades from the same scorer. Stamping it
  // means a later model change shows up in the data instead of quietly
  // reinterpreting every Hindsight row that came before it.
  if (isSingleModel()) return { ...(await callModel(ctx, routeFor('ledger'), appendix, BRIEF_SCHEMA, signal)), gradedBy: routeFor('judgement') };

  const pass = (group) => {
    const only = SECTION_GROUPS[group];
    const scope = `\n\n=== THIS PASS ===\nAnother pass is writing the rest of this brief. Write only these top-level\nfields: ${only.join(', ')}.\nEvery rule above still applies to what you do write.`;
    return callModel(ctx, routeFor(group), scope + appendix, schemaFor(only), signal).then((r) => [group, r]);
  };

  const parts = Object.fromEntries(await Promise.all(Object.keys(SECTION_GROUPS).map(pass)));
  return {
    ...mergeGroups(parts),
    gradedBy: routeFor('judgement'),
  };
}

// Strips a code fence, and falls back to the outermost braces when the model
// wrapped the object in prose.
function parseModelJson(raw) {
  const cleaned = String(raw || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(cleaned); } catch { /* the model wrapped the object */ }
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
  throw new Error('model returned no JSON');
}

async function completeJson(model, system, user, maxTokens, schema) {
  const text = await ask(model, {
    max_tokens: maxTokens,
    system,
    messages: [{ role: 'user', content: user }],
  }, schema, { signal: AbortSignal.timeout(12_000) }, 'low');
  return parseModelJson(text);
}

// Stage 1 then Stage 2. Skipped when the fetches already used the 20s that
// Stage 3 needs. A thrown stage degrades to the code desk: ceilings still apply.
async function draftClaims(desk, financials, segmentTable, workStarted) {
  if (Date.now() - workStarted >= CLAIMS_CUTOFF_MS) return [];
  const model = clerkRoute();
  const segment = segmentTable?.lines?.length
    ? segmentTable.lines.join('\n')
    : 'Not available for this filing.';
  let claims;
  try {
    const clerk = await completeJson(
      model, CLERK_SYSTEM,
      `DESK:\n${JSON.stringify(desk)}\n\nLATEST PRINTS:\n${financials?.context || ''}\n\nSEGMENT NOTE:\n${segment}`,
      8000, CLERK_SCHEMA,
    );
    claims = filterClerkOutput(clerk, desk).claims;
  } catch (err) {
    console.warn('[desk] clerk', err.message);
    return [];
  }
  if (Date.now() - workStarted >= CLAIMS_CUTOFF_MS) return claims;
  try {
    const skeptic = await completeJson(
      model, SKEPTIC_SYSTEM,
      `DESK:\n${JSON.stringify(desk)}\n\nCLAIMS:\n${JSON.stringify(claims)}`,
      4000, SKEPTIC_SCHEMA,
    );
    claims = applySkeptic(skeptic, claims, desk);
  } catch (err) {
    console.warn('[desk] skeptic', err.message);
  }
  return filterClaims(claims, desk);
}

function lockBrief(ai, desk, claims) {
  return {
    ...ai,
    claims: withPhrases(claims),
    scorecard: clampScorecard(ai?.scorecard, desk.ceilings),
    theSetup: ai?.theSetup ? applyWatches(ai.theSetup, claims) : ai?.theSetup,
  };
}


/**
 * The brief, its claims, and the failsafe.
 *
 * The prompt asks the model not to invent; lib/verify.js checks whether it did,
 * against the exact text it was given. A blocking violation gets ONE corrective
 * pass naming the specific claims, because the usual cause is a slip rather
 * than a refusal, and a regenerated brief is worth more to the reader than a
 * stripped one. Whatever still fails after that is removed — an absent section
 * is honest, a wrong number is not.
 *
 * The clerk and the skeptic run beside the brief. Run in front of it they spent
 * up to 24s of the 60s budget, and the brief does not read their output:
 * lockBrief writes the claims into the watches afterwards. draftClaims never
 * throws, so a failed clerk costs claims, not the brief.
 */
export async function writeBrief(ctx, workStarted) {
  const { ticker, quarter, year, financials, docs } = ctx;
  const { segmentTable, release, desk } = docs;
  const signal = AbortSignal.timeout(Math.max(1_000, workStarted + BRIEF_DEADLINE_MS - Date.now()));
  const [claims, drafted] = await Promise.all([
    draftClaims(desk, financials, segmentTable, workStarted),
    generateBrief(ctx, '', signal),
  ]);
  const verifyArgs = {
    // The tracked levels are ours, so verify may find them in the source.
    sourceText: buildPrompt(ctx)
      + `\n=== TRACKED CLAIMS ===\n${withPhrases(claims).map((c) => c.phrase).join('\n')}`,
    // No segment note: the release tables are where segment figures may come from.
    segmentText: (segmentTable?.lines || []).join('\n') || release?.tables || '',
    hasRelease: !!release,
    financials,
  };

  let ai = lockBrief(drafted, desk, claims);
  let verdict = verifyBrief(ai, verifyArgs);

  if (!verdict.ok && Date.now() - workStarted < RETRY_CUTOFF_MS) {
    console.warn(verdictLine(ticker, quarter, year, verdict), '— regenerating once');
    const corrections = verdict.violations
      .filter((v) => v.severity === 'block')
      .map((v) => `- ${v.field}: ${v.detail}`)
      .join('\n');
    const retry = await generateBrief(
      ctx,
      `\n\n=== YOUR PREVIOUS ATTEMPT FAILED VERIFICATION ===\nEach line below is a claim that could not be traced to the data above.\nRewrite the brief. Fix exactly these, change nothing else, and do not\nsubstitute a different unsupported figure for the one you are removing.\nIf a claim cannot be supported by the supplied data, leave it out.\n\n${corrections}`,
      signal,
    ).catch((e) => { console.warn('[brief] retry failed:', e.message); return null; });
    if (retry) {
      const locked = lockBrief(retry, desk, claims);
      const second = verifyBrief(locked, verifyArgs);
      // Keep the retry only if it is genuinely cleaner. A ceiling is not a
      // reason to retry: lockBrief is the last writer of the five scores.
      if (second.blocking < verdict.blocking) { ai = locked; verdict = second; }
    }
  }

  if (!verdict.ok) console.error(verdictLine(ticker, quarter, year, verdict));
  return { ai: applyVerdict(ai, verdict), claims };
}
