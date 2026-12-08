// Self-check for the money and security logic that needs no network: the
// fail-open/fail-closed split, client ids, quotas and refunds, quarter maths,
// the paywall, subscriptions, the prompt's rules, and the database grants.
// Bucket keying and tier limits live in lib/ratelimit.selfcheck.js.
// Run: node lib/selfcheck.js
// ponytail: plain asserts, no framework — the repo has no test runner.
//
// Runs with no SUPABASE_* env set on purpose: getServiceClient() then returns
// false, which is exactly the "guard unavailable" path we need to pin down.

import assert from 'node:assert/strict';
import { bucketKey, rateLimit, KINDS } from './ratelimit.js';
import { cleanClientId, ownerFor, presentedClientId, secretMatches } from './auth.js';
import { pickRevenueConcept } from './hindsight.js';
import { DAY, isoDay } from './quarters.js';

const req = { headers: { 'x-real-ip': '9.9.9.9' } };

// Sets env vars for one block and puts them back exactly, unset included.
// (Assigning undefined to process.env stores the string "undefined".)
async function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (k, v) => (v == null ? delete process.env[k] : (process.env[k] = v));
  for (const [k, v] of Object.entries(vars)) put(k, v);
  try { return await fn(); } finally { for (const [k, v] of Object.entries(before)) put(k, v); }
}

await withEnv({ GLOBAL_REPORTS_PER_DAY: null }, () => assert.equal(KINDS.global.limit(), 100));

// ─── fail-open vs fail-closed ────────────────────────────────────────────────
// This is the money guard. With the limiter unreachable, per-caller caps let
// traffic through (availability) but the global spend ceiling must refuse —
// otherwise a Supabase outage silently removes every bound on the bill.
assert.equal(KINDS.global.failClosed, true);
for (const kind of ['report', 'report_pro', 'random', 'storage']) {
  assert.equal(KINDS[kind].failClosed, undefined, `${kind} must fail open`);
  assert.equal((await rateLimit(req, kind)).ok, true, `${kind} must allow when limiter is down`);
}
assert.equal((await rateLimit(req, 'global', 'all')).ok, false, 'global must block when limiter is down');

// ─── anonymous client id ─────────────────────────────────────────────────────
const uuid = '3f1a9c2e-7b44-4d90-9f2a-1c8e5d6b0a37';
assert.equal(cleanClientId(uuid), uuid);
assert.equal(cleanClientId(`  ${uuid}  `), uuid);              // trimmed
assert.equal(cleanClientId('c-1751500000000-k3j9fq2'), 'c-1751500000000-k3j9fq2'); // legacy fallback id

// Too short to be unguessable — this is a bearer capability, not a nickname.
assert.equal(cleanClientId('abc'), null);
assert.equal(cleanClientId('anon-fallback'), null);            // the old shared bucket
assert.equal(cleanClientId('a'.repeat(15)), null);
assert.equal(cleanClientId('a'.repeat(16)), 'a'.repeat(16));   // floor is inclusive
assert.equal(cleanClientId('a'.repeat(65)), null);
assert.equal(cleanClientId(''), null);
assert.equal(cleanClientId(null), null);
assert.equal(cleanClientId(undefined), null);

// The "user:" namespace is server-minted only — a forged one must never resolve.
assert.equal(cleanClientId(`user:${uuid}`), null);
assert.equal(ownerFor(null, `user:${uuid}`), null);

// No token + a valid anonymous id resolves to that id, unprefixed.
assert.equal(ownerFor(null, uuid), uuid);
assert.equal(ownerFor(uuid, 'b'.repeat(20)), `user:${uuid}`); // a verified user wins over the body

// The anonymous id is a bearer capability. It must not be taken from the query
// string, where it lands in access logs.
assert.equal(presentedClientId({ headers: {}, query: { clientId: uuid }, body: {} }), null);
assert.equal(presentedClientId({ headers: { 'x-client-id': uuid }, query: { clientId: 'from-query' } }), uuid);
assert.equal(presentedClientId({ headers: {}, body: { clientId: uuid } }), uuid);
assert.equal(secretMatches('cron-secret', 'cron-secret'), true);
assert.equal(secretMatches('cron-secret', 'cron-secreT'), false);
assert.equal(secretMatches('cron-secret', ''), false, 'an empty secret fails closed');
assert.equal(secretMatches('', 'cron-secret'), false);
assert.equal(secretMatches(undefined, 'cron-secret'), false);

// ─── quota refund ────────────────────────────────────────────────────────────
// A failed generation must not cost a report. The refund has to target the SAME
// bucket the charge went to, or it credits a stranger; and with Supabase absent
// it must return false rather than throw, so the error response still goes out.
const { releaseRateLimit } = await import('./ratelimit.js');
await withEnv({ SUPABASE_URL: null, SUPABASE_SERVICE_ROLE_KEY: null }, async () => {
  assert.equal(await releaseRateLimit(req, 'report'), false);
  assert.equal(await releaseRateLimit(req, 'global', 'all'), false);
});

// The anonymous free look is keyed on the IP, not on anything the browser
// controls — a new tab, incognito, or cleared storage must not mint another.
assert.equal(KINDS.anon.limit(), 1);
assert.equal(bucketKey(req, 'anon'), 'anon:9.9.9.9');

// The market heading names the quarter it reports, so the wrong quarter is a
// wrong label on real numbers rather than a visible blank. Year rollover from
// Q1 back into the previous Q4 is the case that bites.
const { lastFullQuarter, defaultQuarter, calendarQuarter } = await import('./quarters.js');
const q = (s) => lastFullQuarter(new Date(s));
const iso = isoDay;
assert.equal(q('2026-07-31T00:00:00Z').label, 'Q2 2026');   // mid Q3 → Q2
assert.equal(q('2026-04-01T00:00:00Z').label, 'Q1 2026');   // first day of Q2
assert.equal(q('2026-03-31T00:00:00Z').label, 'Q4 2025');   // Q1 → previous year
assert.equal(q('2026-01-01T00:00:00Z').label, 'Q4 2025');
assert.equal(iso(q('2026-07-31T00:00:00Z').from), '2026-04-01');
assert.equal(iso(q('2026-07-31T00:00:00Z').to), '2026-06-30'); // full quarter, not day 31
assert.equal(iso(q('2026-01-15T00:00:00Z').to), '2025-12-31');
// The same rule names the quarter a company reporting on that day reports:
// February results are the December quarter, May results the March quarter.
assert.equal(q('2026-02-20T00:00:00Z').label, 'Q4 2025');
assert.equal(q('2026-05-05T00:00:00Z').label, 'Q1 2026');

// A Mon–Fri week can straddle a month or a year end. Printing only the end
// date's month silently loses the other one, which is a wrong label on a real
// week rather than a visible blank.
const { rangeLabel } = await import('./quarters.js');
const utc = (s) => new Date(`${s}T00:00:00Z`);
assert.equal(rangeLabel(utc('2026-07-27'), utc('2026-07-31')), '27 – 31 July 2026');
assert.equal(rangeLabel(utc('2026-06-29'), utc('2026-07-03')), '29 June – 3 July 2026');
assert.equal(rangeLabel(utc('2025-12-29'), utc('2026-01-02')), '29 December 2025 – 2 January 2026');

// Quota is peeked, never charged: a bucket with no row must read as a full
// allowance, and a lapsed window must too, because the next real call resets it.
const { peekRateLimit } = await import('./ratelimit.js');
assert.equal(await peekRateLimit(req, 'report', 'u-1'), null); // no Supabase configured → unknown, not zero

// The Top Five are warmed for the quarter the home page defaults to; both read
// defaultQuarter(). It lags each quarter close (April, July, October) by a
// month, because a just-closed quarter is not filed yet.
for (const [month, quarter, yearOff] of [
  [1, 'Q4', -1], [3, 'Q4', -1], [4, 'Q4', -1],   // lag: Q1 just closed, not filed
  [5, 'Q1', 0],  [7, 'Q1', 0],                   // lag: Q2 just closed
  [8, 'Q2', 0],  [10, 'Q2', 0],                  // lag: Q3 just closed
  [11, 'Q3', 0], [12, 'Q3', 0],
]) {
  const d = new Date(2026, month - 1, 15);
  const got = defaultQuarter(d);
  assert.equal(got.quarter, quarter, `month ${month} quarter`);
  assert.equal(got.year, 2026 + yearOff, `month ${month} year`);
}
// NVIDIA files its October quarter in late November: in mid-November the
// fallback is the July quarter, and in February it crosses the year.
{
  const { topFiveQuarters } = await import('./quarters.js');
  assert.deepEqual(topFiveQuarters(new Date(2026, 10, 18)), [{ quarter: 'Q3', year: 2026 }, { quarter: 'Q2', year: 2026 }]);
  assert.deepEqual(topFiveQuarters(new Date(2027, 1, 10)), [{ quarter: 'Q4', year: 2026 }, { quarter: 'Q3', year: 2026 }]);
  assert.deepEqual(topFiveQuarters(new Date(2026, 5, 10)), [{ quarter: 'Q1', year: 2026 }, { quarter: 'Q4', year: 2025 }]);
}

// The paywall. Free readers must not receive The Setup or more than the one
// Hindsight row, and Pro must receive the report untouched — the cache stores
// the FULL brief for everyone, so this function is the only thing standing
// between a free reader and paid content.
// ─── other SEC filings (lib/filings.js) ─────────────────────────────────────
// Offline parts only; `node lib/filings.js` runs them against live EDGAR.
{
  const { firstSentences, itemText, getFilings } = await import('./filings.js');
  assert.equal(firstSentences('Rivian Automotive, Inc. (the “Company”) drew the $1.0 billion loan from the U.S. Department of Energy. More.'),
    'Rivian Automotive, Inc. (the “Company”) drew the $1.0 billion loan from the U.S. Department of Energy. More.', 'Inc. and U.S. are not sentence ends');
  assert.equal(firstSentences('As previously reported, Tesla is party to a credit agreement with Citi as agent and lenders. On September 29, 2026, Tesla terminated it.'),
    'On September 29, 2026, Tesla terminated it.', 'a restatement of the last filing is skipped for the news');
  const doc = 'Item 1.01 Entry Into a Material Definitive Agreement. On September 29, 2026, Tesla entered into a $20.0 billion term loan facility. Item 2.03 Creation of a Direct Financial Obligation. The information set forth in Item 1.01 above is incorporated herein by reference. Item 9.01 Financial Statements and Exhibits.';
  assert.ok(itemText(doc, '1.01').startsWith('On September 29, 2026, Tesla'), 'the item body follows its own title');
  assert.equal(itemText(doc, '2.03'), null, 'an item that only points at another is not quoted');
  assert.ok(itemText('described under Item 8.01 are furnished. Item 8.01. Other Events. On August 10, 2026, Intel priced notes with banks.', '8.01').startsWith('On August 10'), 'a cross-reference is not the heading');
  const f = await getFilings('0000000001', {
    form: ['8-K', '8-K', 'SCHEDULE 13G', 'SC 13D/A', '424B5', '424B5', 'NT 10-Q', '10-Q'],
    filingDate: ['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05', '2026-05-06', '2026-05-07', '2026-05-08'],
    accessionNumber: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'],
    primaryDocument: Array(8).fill('d'), items: ['2.02,9.01', '5.07', '', '', '', '', '', ''],
  }, '2026-06-30', { skip: ['a8'] });
  assert.equal(f.routine, 1, 'an earnings-release 8-K is routine');
  assert.deepEqual(f.events.map((e) => e.items), [['5.07']]);
  assert.equal(f.families.find((r) => r.tag === '13G').count, 1, 'SCHEDULE 13G, the name since Dec 2024, counts');
  assert.equal(f.families.find((r) => r.tag === '13D').count, 1, 'SC 13D/A, the old name, counts too');
  assert.equal(f.families.find((r) => r.tag === 'Offer').count, 2, 'prospectuses collapse into one row');
  assert.equal(f.families[0].tag, 'Late', 'a late-filing notice sorts first');
}

const { gateReport } = await import('./gate.js');
const full = {
  ticker: 'AAPL',
  theSetup: { scenarios: [1, 2, 3], gradeMover: 'x' },
  hindsight: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'],
  summary: 'kept on both plans',
  claims: [{ concept: 'revenue', op: 'above', threshold: 1, unit: 'usd' }],
  desk: {
    bridge: ['q1', 'q2', 'q3', 'q4'],
    ceilings: [{ line: 'Revenue Quality', max: 62 }],
    settled: [{ outcome: 'miss' }],
    beatLabel: 'kept',
  },
};
const free = gateReport(full, false);
assert.equal(free.theSetup, null, 'free must not receive The Setup');
assert.deepEqual(free.hindsight, ['q6'], 'free gets the brief\'s own quarter, not the run');
assert.equal(free.summary, full.summary, 'the brief itself is not paywalled');
assert.deepEqual(free.claims, full.claims, 'this quarter\'s claims are not paywalled');
assert.deepEqual(free.desk.bridge, ['q4'], 'free keeps the current bridge row');
assert.deepEqual(free.desk.ceilings, full.desk.ceilings, 'ceilings ship with the score they explain');
assert.equal(free.desk.settled, undefined, 'the settled record is Pro');
assert.equal(free.desk.beatLabel, 'kept', 'the current label stays');
assert.equal(gateReport(full, true), full, 'Pro receives the report untouched');
assert.equal(free.gated, true, 'a trimmed copy says so, so a later Pro reader is offered a rebuild');
assert.equal(full.gated, undefined, 'the flag is on the copy, not the shared original');
// Trimming must not invent a row where the pipeline produced none.
assert.deepEqual(gateReport({ hindsight: [] }, false).hindsight, []);
assert.equal(gateReport({}, false).hindsight, undefined);
// Gating is a copy, never a mutation — the cached object is shared across
// requests, so stripping in place would poison the next Pro reader's copy.
assert.equal(full.theSetup.gradeMover, 'x');
assert.equal(full.hindsight.length, 6);
assert.equal(full.desk.bridge.length, 4, 'gating must not trim the cached bridge');
assert.equal(full.desk.settled.length, 1, 'gating must not drop the cached settlements');
// Statements: free gets this period and the year-ago column; the prior
// quarter, twelve months and the trend are Pro. Counts say what is locked.
{
  const c = (val) => ({ val, periodLabel: 'three months ended Sep 26, 2026', kind: 'quarterly', end: '2026-09-26' });
  const withSt = {
    ...full,
    statements: {
      end: '2026-09-26',
      income: [{ key: 'revenue', label: 'Revenue', current: c(114), yearAgo: c(102), priorQuarter: c(109), ttm: c(478) }],
      balance: [{ key: 'cash', label: 'Cash', current: c(36), yearAgo: c(35), priorQuarter: c(39), ttm: null }],
      cashflow: [{ key: 'capex', label: 'Capex', current: c(2), yearAgo: null, priorQuarter: null, ttm: c(9) }],
      quarters: Array.from({ length: 8 }, (_, i) => ({ end: `q${i}`, revenue: 777 + i })),
    },
  };
  const freeSt = gateReport(withSt, false);
  const lines = [...freeSt.statements.income, ...freeSt.statements.balance, ...freeSt.statements.cashflow];
  assert.ok(lines.every((l) => !('priorQuarter' in l) && !('ttm' in l)), 'a Pro-only statements column reached a free copy');
  assert.deepEqual(freeSt.statements.quarters, [], 'the trend is Pro');
  const { locked: counts, ...freeBody } = freeSt.statements;
  assert.ok(!/"(priorQuarter|ttm)"|\b(109|478|39|9|777|784)\b/.test(JSON.stringify(freeBody)), 'no Pro figure in the free statements');
  assert.equal(freeSt.statements.income[0].current.val, 114, 'this period stays free');
  assert.equal(freeSt.statements.income[0].yearAgo.val, 102, 'the year-ago column stays free');
  assert.deepEqual(counts, { priorQuarter: 2, ttm: 2, quarters: 8 }, 'locked counts what Pro adds');
  assert.equal(gateReport(withSt, true), withSt, 'Pro gets the statements untouched');
  assert.equal(withSt.statements.income[0].priorQuarter.val, 109, 'gating must not strip the cached statements');
  assert.equal(withSt.statements.quarters.length, 8, 'gating must not drop the cached trend');
  assert.equal(withSt.statements.locked, undefined, 'the counts are on the copy, not the cached original');
  assert.equal(gateReport({ hindsight: [] }, false).statements, undefined, 'no statements, nothing added');
}

// ── isPro and the legacy-view window (docs/DUNNING.md) ─────────────────────
// past_due keeps Pro (Stripe is retrying); unpaid/canceled drop it, but the
// full view of briefs survives 21 more days from the lapse EVENT, then gates.
const { isPro: isProChk, legacyUntil: legacyChk, hasLegacyAccess: hasLegacyChk, LEGACY_DAYS } =
  await import('./subscription.js');
const NOW = 1_800_000_000_000; // fixed clock — these checks must not drift
assert.equal(isProChk({ status: 'past_due' }), true, 'past_due rides through as Pro');
assert.equal(isProChk({ status: 'unpaid' }), false, 'unpaid is not Pro');
assert.equal(isProChk(null), false);
// Lapsed 5 days ago (webhook event) → 16 days of full view left.
const lapsed5d = { status: 'unpaid', event_created: (NOW - 5 * DAY) / 1000 };
assert.equal(hasLegacyChk(lapsed5d, NOW), true, 'inside the window: full view');
assert.equal(legacyChk(lapsed5d, NOW), new Date(NOW + (LEGACY_DAYS - 5) * DAY).toISOString());
// Lapsed 22 days ago → window over, free view.
assert.equal(hasLegacyChk({ status: 'unpaid', event_created: (NOW - 22 * DAY) / 1000 }, NOW), false,
  'past the window: gated');
// Reconciliation rows carry event_created 0 — updated_at is the fallback.
assert.equal(hasLegacyChk({ status: 'canceled', event_created: 0,
  updated_at: new Date(NOW - 2 * DAY).toISOString() }, NOW), true, 'updated_at fallback');
// No usable timestamp at all fails CLOSED (no legacy view, no banner).
assert.equal(legacyChk({ status: 'unpaid', event_created: 0 }, NOW), null);
// Live subscriptions never report a window — isPro already covers them.
assert.equal(legacyChk({ status: 'active', event_created: NOW / 1000 }, NOW), null);
assert.equal(legacyChk(null, NOW), null);

// Headlines are real or absent. The SYSTEM prompt must never ask the model to
// write one: a fabricated headline attributed to a real masthead is the single
// most damaging thing a brief can carry, and it shipped whenever Alpha Vantage
// was down or past its 25-a-day budget, because the real headlines were only an
// override. The prompt-side rule is pinned here because there is no test suite
// behind it and the failure is invisible in the output.
const { SYSTEM } = await import('./brief.js');
assert.ok(
  !/generate\s+\d+(-\d+)?\s+realistic headlines/i.test(SYSTEM),
  'SYSTEM must not ask the model to generate headlines',
);
assert.ok(
  /headlines MUST be an empty array/i.test(SYSTEM),
  'SYSTEM must forbid writing headlines outright',
);
assert.ok(
  !/"source":\s*"Bloomberg"/.test(SYSTEM),
  'the schema example must not model attributing a headline to a real outlet',
);

// ── Period discipline ────────────────────────────────────────────────────────
// A concept holds several facts that all END on the filing date and mean
// different things. Intel Q3 2025 tags revenue twice against 2025-09-27: a
// 90-day $13.65B and a 272-day $39.18B. The old picker matched on `end` alone
// and shipped the nine-month figure as the quarter, then divided a quarterly
// operating income by it and called the result a margin. Both halves of the fix
// are pinned: the picker (lib/edgarfacts.js `demo()` asserts the numbers against
// live EDGAR) and the rule that reaches the model.
assert.ok(
  /A NUMBER WITHOUT ITS PERIOD IS NOT A FACT/.test(SYSTEM),
  'SYSTEM must carry the period-discipline rule',
);
assert.ok(
  /Only compare periods of equal length/i.test(SYSTEM),
  'SYSTEM must forbid comparing periods of different length',
);
// The brief is for retail readers: professional judgement, plain words.
assert.ok(
  /═══ THE READER ═══/.test(SYSTEM) && /never\s+"basis points"/.test(SYSTEM),
  'SYSTEM must carry the reader rule',
);

// ── Segments come from the filing's own note ─────────────────────────────────
// Every brief in the audited corpus invented segment figures. The fix is not a
// better model, it is handing over the filer's own segment table — so the
// prompt must actually reference that block, and the pipeline must fetch it.
const { buildPrompt } = await import('./brief.js');
const fakeFin = { context: 'Revenue (three months ended Sep 27, 2025): $13.65B' };
const promptFor = (docs) => buildPrompt({ ticker: 'X', quarter: 'Q3', year: 2025, company: 'X Corp', form: '10-Q', financials: fakeFin, mdaText: 'mda', extraContext: '', docs });
const withSegments = promptFor({
  segmentTable: { title: 'Operating Segments', source: 'R36.htm', lines: ['Revenue | 1 | 2'] },
});
const withoutSegments = promptFor({});
assert.ok(/SEGMENT NOTE — VERBATIM FROM THIS FILING/.test(withSegments), 'the segment note must reach the prompt');
assert.ok(/Revenue \| 1 \| 2/.test(withSegments), 'segment rows must reach the prompt');
assert.ok(
  /return\s+segmentHighlights as an empty array/i.test(withoutSegments),
  'with no segment note the prompt must demand an empty array, not a guess',
);
assert.ok(
  /Not found for this quarter, so you have NO guidance/.test(withoutSegments),
  'with no earnings release the prompt must say guidance is unavailable',
);
// Source-text pins: the wiring below runs only against live APIs, so the
// calls themselves are checked by name.
const { readFile } = await import('node:fs/promises');
const grSrc = await readFile(new URL('../api/generate-report.js', import.meta.url), 'utf8');
const briefSrc = await readFile(new URL('./brief.js', import.meta.url), 'utf8');
assert.ok(
  /getSegmentTable\(cik, filing\.accNum\)/.test(grSrc) && /getEarningsRelease\(cik, recent, filing\.filed \|\| filing\.date\)/.test(grSrc),
  'the pipeline must fetch the segment note and the earnings release',
);

// ── The failsafe must actually run ───────────────────────────────────────────
// A prompt rule is a request; lib/verify.js is the enforcement. It is only
// worth anything if writeBrief calls it, acts on the verdict, and records it.
const { verifyBrief: _vb, applyVerdict: _av } = await import('../lib/verify.js');
assert.ok(/verifyBrief\(ai, verifyArgs\)/.test(briefSrc), 'every generated brief must be verified');
assert.ok(/applyVerdict\(ai, verdict\)/.test(briefSrc), 'the verdict must be acted on, not just logged');

// The two cases that matter most, end to end: an invented figure is caught,
// and a correctly derived one is not. A checker that fails the second is worse
// than no checker — it deletes the best sentences in the brief.
{
  const src = 'Revenue: $13.65B. Other operating charges fell to $58M from $1,044M.';
  const args = { sourceText: src, segmentText: 'x', hasRelease: true };
  const invented = _vb({ financialsNote: 'Cash of $47.31B backs it.' }, args);
  assert.ok(invented.violations.some((v) => v.code === 'unsupported_figure'), 'an invented figure must block');
  const derived = _vb({ financialsNote: 'Charges fell $986M.' }, args);
  assert.ok(!derived.violations.some((v) => v.code === 'unsupported_figure'),
    '$1,044M - $58M = $986M is derived and must pass');
  const stripped = _av({ summary: 'keep me', financialsNote: 'Cash of $47.31B backs it.' }, invented);
  assert.equal(stripped.summary, 'keep me', 'repair must not discard supported fields');
  assert.ok(stripped.verification, 'the verdict rides along so a stripped field is explicable');
}

// The statements block is part of what the verifier checks against: a figure
// the model takes from it passes, an invented one still blocks, and without
// the block the same figure has nothing to stand on.
{
  const c = { val: 24.3e9, periodLabel: 'three months ended Sep 26, 2026 (full year less nine months)', kind: 'quarterly', end: '2026-09-26', derived: true };
  const statements = { end: '2026-09-26', income: [], balance: [], cashflow: [{ key: 'buybacks', label: 'Share repurchases', current: c, yearAgo: null, priorQuarter: null, ttm: null }], quarters: [] };
  const ctx = { ticker: 'X', quarter: 'Q3', year: 2026, company: 'X Corp', form: '10-K', mdaText: 'mda', extraContext: '', docs: {} };
  const withSt = buildPrompt({ ...ctx, financials: { ...fakeFin, statements } });
  const withoutSt = buildPrompt({ ...ctx, financials: fakeFin });
  assert.ok(/^=== FINANCIAL STATEMENTS/m.test(withSt) && /^Share repurchases: \$24\.30B†$/m.test(withSt), 'the statements reach the prompt, derived figures marked');
  assert.ok(!/FINANCIAL STATEMENTS/.test(withoutSt), 'no statements, no empty block');
  const args = (sourceText) => ({ sourceText, segmentText: '', hasRelease: false });
  const code = (v) => v.violations.some((x) => x.code === 'unsupported_figure');
  assert.ok(!code(_vb({ financialsNote: 'Share repurchases took $24.30B in the fourth quarter.' }, args(withSt))), 'a figure from the statements passes');
  assert.ok(code(_vb({ financialsNote: 'Share repurchases took $26.10B in the fourth quarter.' }, args(withSt))), 'an invented figure still blocks');
  assert.ok(code(_vb({ financialsNote: 'Share repurchases took $24.30B in the fourth quarter.' }, args(withoutSt))), 'without the block the figure has no source');
  assert.ok(/sourceText: buildPrompt\(ctx\)/.test(briefSrc), 'the verifier must check against the prompt the model read');
  assert.ok(/statements: buildStatements\(loaded, date\)/.test(grSrc) && /statements:\s+financials\.statements/.test(grSrc), 'the pipeline builds the statements and stores them on the report');
}

// ── Model routing ────────────────────────────────────────────────────────────
// Defaults must stay a single call: the split is opt-in, and switching it on by
// accident would multiply the bill and put two rubrics on one Hindsight page.
const models = await import('../lib/models.js');
await withEnv({ REPORT_MODEL_LEDGER: null, REPORT_MODEL_JUDGEMENT: null, ANTHROPIC_API_KEY_OPUS: null, ANTHROPIC_API_KEY_SONNET: null }, () => {
  assert.ok(models.isSingleModel(), 'with nothing configured the pipeline makes ONE call');
  process.env.REPORT_MODEL_JUDGEMENT = 'claude-opus-5';
  assert.ok(!models.isSingleModel(), 'configuring a group must split the run');
  assert.equal(models.apiKeyFor('claude-opus-5'), process.env.ANTHROPIC_API_KEY, 'no per-family key means the shared one');
  process.env.ANTHROPIC_API_KEY_OPUS = 'k';
  assert.equal(models.apiKeyFor('claude-opus-5'), 'k', 'a per-family key must be used when present');
  assert.notEqual(models.apiKeyFor('claude-sonnet-5'), 'k', 'a per-family key must not leak across families');
});
// The scorecard belongs to the judgement group and nowhere else — a grade
// written by two different models across quarters is two rubrics in one column.
assert.ok(models.SECTION_GROUPS.judgement.includes('scorecard'), 'the scorecard is a judgement field');
assert.ok(!models.SECTION_GROUPS.ledger.includes('scorecard'), 'the scorecard must have exactly one owner');
// Claims are drafted by the clerk and written by lockBrief, never by a brief pass.
assert.ok(!Object.values(models.SECTION_GROUPS).flat().includes('claims'), 'no brief pass owns claims');
await withEnv({ REPORT_MODEL_CLERK: 'claude-opus-5' }, () =>
  assert.ok(!/opus/i.test(models.clerkRoute()), 'the clerk must not run on Opus'));
assert.ok(/gradedBy:\s*routeFor\('judgement'\)/.test(briefSrc),
  'a split run must stamp which model graded, so a rubric change is visible');

// The desk's claim ontology. A concept that is not in this list cannot be
// settled, and a concept that settles against the wrong tag is a wrong grade.
const { CLAIM_CONCEPTS, filterClaims } = await import('./desk.js');
assert.deepEqual(CLAIM_CONCEPTS, [
  'revenue', 'grossMargin', 'operatingMargin', 'epsDiluted', 'fcf',
  'accountsReceivable', 'inventory', 'deferredRevenue', 'dilutedShares', 'sbcToRevenue',
]);
assert.deepEqual(
  filterClaims([{ concept: 'price', op: 'above', threshold: 10, unit: 'usd' }], { latest: { price: 10 } }),
  [],
  'a claim off the allowlist is dropped',
);
assert.ok(/Street versus GAAP/.test(grSrc), 'the beat count line must be the street/GAAP label');
assert.ok(!/beat estimates in \$\{surprises/.test(grSrc), 'an unaligned beat count must not be pasted into the prompt');
assert.ok(/text: DESK_RULES/.test(briefSrc), 'Rule 9 rides as its own system block');
assert.ok(/syncClaims\(/.test(grSrc), 'settlement runs on the generate path the cron POSTs');
assert.ok(/insertClaims\(/.test(grSrc), 'surviving claims are written after the brief');

// A cached brief written under an older schema must not be re-served forever.
// Briefs generated before the three EDGAR sections existed lack them
// permanently, and Rebuild handed back the same stale copy. A row whose version
// does not match is a cache MISS, so the next request regenerates it in place.
// Hindsight is the deliberate exception — it reads a stored GRADE, which is a
// judgement about that quarter and stays valid across schema changes.
const { CACHE_VERSION } = await import('../lib/reportcache.js');
assert.ok(Number.isInteger(CACHE_VERSION) && CACHE_VERSION >= 2, 'cache version is set');
assert.ok(
  /getCachedReport\(k,\s*\{\s*anyVersion:\s*true\s*\}\)/.test(grSrc),
  'the Hindsight grade lookup must read cached briefs of any schema version',
);

// The global ceiling must not leak. check_rate_limit() increments on EVERY
// call, denied ones included, so a caller turned away by their own cap has
// already spent one unit of the deployment-wide daily ceiling charged a moment
// earlier. The three per-caller denials return rather than throw, so they never
// reach the catch that refunds — uncredited, one free user on a retry loop
// walks the only fail-closed guard to its limit and 503s generation for
// everybody. Both units must come back, global first.
const { pendingRefunds } = await import('./ratelimit.js');
assert.deepEqual(
  pendingRefunds({ kind: 'report', identity: 'u-1' }, true),
  [{ kind: 'global', identity: 'all' }, { kind: 'report', identity: 'u-1' }],
  'a denied per-caller cap must refund the global unit too',
);
// The anonymous caller has no identity — the refund follows the IP, like the charge.
assert.deepEqual(
  pendingRefunds({ kind: 'anon' }, true),
  [{ kind: 'global', identity: 'all' }, { kind: 'anon' }],
);
// The cron is uncapped per-caller but still charged the ceiling.
assert.deepEqual(pendingRefunds(null, true), [{ kind: 'global', identity: 'all' }]);
// Nothing charged yet (unknown ticker, unfiled quarter) refunds nothing — a
// spurious release_rate_limit would hand a free unit back to whoever holds
// that bucket next.
assert.deepEqual(pendingRefunds(null, false), []);
// And once the report is actually delivered, the charge stands.
assert.deepEqual(pendingRefunds(undefined, false), []);
// After paid work has run, the ceilings keep their units (they count real
// spend); only the caller's own unit comes back.
assert.deepEqual(
  pendingRefunds({ kind: 'anon' }, true, { anonGlobal: true, spent: true }),
  [{ kind: 'anon' }],
);
// Before paid work, the anonymous share is refunded along with the ceiling.
assert.deepEqual(
  pendingRefunds({ kind: 'anon' }, true, { anonGlobal: true }),
  [{ kind: 'global', identity: 'all' }, { kind: 'global_anon', identity: 'all' }, { kind: 'anon' }],
);

// A stale revenue tag must never win the Hindsight series. NVDA reports both
// `Revenues` (through today) and RevenueFromContractWithCustomerExcludingAssessed-
// Tax (dead since 2020); the old `a || b` took the dead one and rendered 2018
// quarters under a "last six quarters" heading. Synthetic concepts, no network.
{
  const frame = (end, val) => ({ start: new Date(new Date(end) - 90 * 864e5).toISOString().slice(0, 10), end, val, form: '10-Q', filed: end });
  const dead  = { units: { USD: [frame('2019-10-27', 3014e6), frame('2020-01-26', 3105e6)] } };
  const live  = { units: { USD: [frame('2025-10-26', 57006e6), frame('2026-04-26', 81615e6)] } };
  assert.equal(pickRevenueConcept(dead, live), live, 'pickRevenueConcept took the tag that existed over the tag that is current');
  assert.equal(pickRevenueConcept(live, dead), live, 'pickRevenueConcept is order-dependent — it must not be');
  assert.equal(pickRevenueConcept(null, undefined, dead), dead, 'pickRevenueConcept must survive null concepts');
  assert.equal(pickRevenueConcept(null, undefined), null, 'no usable concept must return null, not a crash');
}

// Hindsight keys the stored-grade lookup with the quarter the REST of the app
// means: calendar, taken from the period end, matching findFiling()'s
// month-within-one-of-3/6/9/12 rule and cacheKey(). XBRL is fiscal, and for
// AAPL/NVDA-style filers the two differ by a year — worse, fy is constant
// across a filing, so a fiscal key collapsed all six rows onto one or two and
// the grades were permanently blank.
const cq = (end) => `${calendarQuarter(end).quarter} ${calendarQuarter(end).year}`;
assert.equal(cq('2025-12-27'), 'Q4 2025');   // AAPL fiscal Q1 FY2026
assert.equal(cq('2026-03-28'), 'Q1 2026');   // AAPL fiscal Q2 FY2026
assert.equal(cq('2025-09-30'), 'Q3 2025');   // MSFT fiscal Q1 FY2026
assert.equal(cq('2025-04-27'), 'Q1 2025');   // NVDA fiscal Q1 FY2026
// Every month must land where findFiling() would put it: it matches a period
// end whose month is within one of the quarter end, so 2–4 is Q1 and so on.
for (const [m, want] of [[2,'Q1'],[3,'Q1'],[4,'Q1'],[5,'Q2'],[6,'Q2'],[7,'Q2'],
                         [8,'Q3'],[9,'Q3'],[10,'Q3'],[11,'Q4'],[12,'Q4']]) {
  assert.equal(calendarQuarter(`2026-${String(m).padStart(2, '0')}-15`).quarter, want, `month ${m}`);
  assert.equal(calendarQuarter(`2026-${String(m).padStart(2, '0')}-15`).year, 2026, `month ${m} year`);
}
// A January period end (NVDA's fiscal year end) is the previous year's Q4 —
// the nearest quarter end going backwards, not this year's Q1.
assert.deepEqual(calendarQuarter('2026-01-25'), { quarter: 'Q4', year: 2025 });

// What can break about the Top Five is CANDIDATES: topFive() ranks that list and nothing
// else, so a name warmed here but missing there is warmed for a card that can
// never appear. ⚠️ Changing either list means revisiting this.
const { TOP_FIVE, CANDIDATES, carryOver, withBriefs } = await import('./market.js');
{
  // A Top Five column opens only a quarter the cache holds: the newest of the
  // default and the one before, else none. A failed read changes nothing.
  const five = [{ ticker: 'AAPL' }, { ticker: 'NVDA', brief: { quarter: 'Q9', year: 1 } }, { ticker: 'MSFT' }];
  const d = new Date(2026, 10, 18);
  const got = await withBriefs(five, d, async () => new Set(['AAPL-Q3-2026', 'AAPL-Q2-2026', 'NVDA-Q2-2026']));
  assert.deepEqual(got.map((c) => c.brief), [{ quarter: 'Q3', year: 2026 }, { quarter: 'Q2', year: 2026 }, null]);
  assert.deepEqual(await withBriefs(five, d, async () => null), [{ ticker: 'AAPL' }, { ticker: 'NVDA' }, { ticker: 'MSFT' }], 'a failed read drops a stale brief and adds none');
}
{
  // The market snapshot must not re-buy answers that have not changed: FMP
  // allows 250 calls a day and an hourly 18-call rebuild spent 432.
  const now = 1_800_000_000_000, day = 864e5;
  const prev = { period: 'Q3 2026', indexes: [{ label: 'S&P 500', pct: 2.3 }], topFive: [{ ticker: 'AAPL' }], fiveAt: now - day / 2 };
  assert.ok(carryOver(prev, 'Q3 2026', now).indexes, 'a closed quarter\'s index move is reused');
  assert.equal(carryOver(prev, 'Q4 2026', now).indexes, null, 'a new quarter refetches the index move');
  assert.ok(carryOver(prev, 'Q3 2026', now).topFive, 'the Top Five is reused within a day');
  assert.equal(carryOver({ ...prev, fiveAt: now - 2 * day }, 'Q3 2026', now).topFive, null, 'and refetched after a day');
  assert.deepEqual(carryOver(null, 'Q3 2026', now), { indexes: null, topFive: null }, 'no previous snapshot, nothing reused');
  assert.equal(carryOver({ ...prev, fiveAt: undefined }, 'Q3 2026', now).topFive, null, 'a snapshot from before fiveAt existed is refetched');
}
assert.equal(TOP_FIVE.length, 5, 'the Top Five are five');
for (const tk of TOP_FIVE) {
  assert.ok(CANDIDATES.includes(tk), `${tk} is warmed but not in market.js CANDIDATES — it can never rank`);
}

// Webhook ordering. Stripe delivers out of order and retries for three days,
// so the failure this guards is a stale `updated` landing after `deleted` and
// un-cancelling a subscription — Pro handed out free until the next event.
const { isStaleEvent, isUuid, reconcileStamp } = await import('./subscription.js');
assert.equal(isStaleEvent(2000, 1000), true,  'an older event must be dropped');
assert.equal(isStaleEvent(1000, 2000), false, 'a newer event must be written');
// Equal is a redelivery of the event that already wrote the row. Rewriting the
// same values is harmless; treating it as stale would drop a genuinely
// simultaneous second event.
assert.equal(isStaleEvent(1000, 1000), false, 'a redelivery must not be treated as stale');
// Rows written before the column existed default to 0, and a missing value must
// not read as "newer than everything" — that would freeze the row forever.
assert.equal(isStaleEvent(0, 1000), false);
assert.equal(isStaleEvent(null, 1000), false, 'a null must not block the first guarded write');
assert.equal(isStaleEvent(undefined, 1000), false);
// A reconciliation stamp of 0 is older than every real event_created.
assert.equal(isStaleEvent(1000, 0), true, '0 must not overwrite a positive event_created');

assert.equal(isUuid('3f1a9c2e-7b44-4d90-9f2a-1c8e5d6b0a37'), true);
assert.equal(isUuid("x' OR metadata['user_id']:'y"), false, 'a non-uuid must not reach the Stripe search');
assert.equal(isUuid(''), false);
assert.equal(reconcileStamp(1000, 0, 5000), 1000, 'use the Stripe object created time');
assert.equal(reconcileStamp(1000, 4000, 5000), 4000, 'never store a stamp below an existing positive event_created');
assert.equal(reconcileStamp(0, 0, 5000), 5000, 'a missing Stripe created time still has to be a real timestamp');

// PUBLIC execute is the default on a new Postgres function. Revoking anon and
// authenticated leaves that grant in place, and PostgREST will expose the RPC
// to the anon key. Both the rebuild source and the incremental migration have
// to name the revoke; dropping either fails here.
const rpcRevokes = [
  'revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated',
  'revoke all on function public.release_rate_limit(text, integer) from public, anon, authenticated',
  'revoke all on function public.trim_reports(text, integer) from public, anon, authenticated',
  'grant execute on function public.check_rate_limit(text, integer, integer) to service_role',
  'grant execute on function public.release_rate_limit(text, integer) to service_role',
  'grant execute on function public.trim_reports(text, integer) to service_role',
];
for (const file of ['../migrations/schema.sql', '../migrations/lock_rpc_grants.sql']) {
  const sql = (await readFile(new URL(file, import.meta.url), 'utf8')).toLowerCase();
  for (const line of rpcRevokes) {
    assert.ok(sql.includes(line), `${file} dropped: ${line}`);
  }
  assert.ok(sql.includes('set search_path = \'\''), `${file} must pin search_path to empty`);
  assert.ok(
    sql.includes("revoke all on function %s from public, anon, authenticated"),
    `${file} must revoke PUBLIC on every signature, not only the three named above`,
  );
}
const schemaSql = await readFile(new URL('../migrations/schema.sql', import.meta.url), 'utf8');
for (const name of ['check_rate_limit', 'release_rate_limit', 'trim_reports']) {
  assert.match(
    schemaSql,
    new RegExp(`function public\\.${name}[\\s\\S]{0,240}set search_path = ''`),
    `${name} CREATE OR REPLACE must keep search_path pinned`,
  );
}
const apiSrc = await readFile(new URL('../src/lib/api.js', import.meta.url), 'utf8');
assert.ok(!apiSrc.includes('?clientId='), 'anonymous clientId must not travel in a query string');
for (const file of ['../api/reports.js', '../api/portfolio.js']) {
  const src = await readFile(new URL(file, import.meta.url), 'utf8');
  assert.ok(!src.includes('req.query.clientId'), `${file} must not read clientId from the query string`);
}

// ─── S-1 reader: the paid line, and the no-estimates rule ────────────────────
// The reading is cached once and shared by every caller, so the gate must
// return a copy; and a free reader must be told how much is locked without
// being sent any of it.
const { gateReading } = await import('./gate.js');
const reading = {
  company: { name: 'X' }, hash: 'abc', bridge: { net: { now: -1 } }, quarterly: { quarters: [] },
  capital: { rows: [{ label: 'Convertible notes payable', actual: 130502 }] },
  obligations: { rows: [] },
  decoder: [{ key: 'principal', label: 'What is actually owed', quotes: ['secret sentence'] }],
  redline: { revisedCount: 4, rolledCount: 36, revised: [{ was: 'a', now: 'b' }], rolled: [], risk: { addedCount: 6, removedCount: 3 } },
};
const freeReading = gateReading(reading, false);
assert.equal(gateReading(reading, true), reading, 'Pro receives the reading untouched');
assert.ok(reading.capital && reading.redline && reading.decoder.length === 1, 'gateReading must not mutate the shared cached reading');
assert.ok(freeReading.bridge && freeReading.quarterly && freeReading.hash === 'abc', 'free keeps the bridge and the quarterly run');
assert.equal(freeReading.capital, null);
assert.equal(freeReading.obligations, null);
assert.equal(freeReading.redline, null);
assert.deepEqual(freeReading.decoder, []);
assert.ok(!JSON.stringify(freeReading).includes('secret sentence') && !JSON.stringify(freeReading).includes('130502'), 'no Pro content may reach a free reader');
assert.deepEqual(freeReading.locked.redline, { revised: 4, rolled: 36, riskAdded: 6, riskRemoved: 3 });
assert.deepEqual(freeReading.locked.decoder, ['What is actually owed']);
// The reader reports what a filing prints. It has no model to call and must
// not grow one: a "pro forma" figure the company left blank is not ours to fill.
const s1Src = await readFile(new URL('./s1.js', import.meta.url), 'utf8');
assert.ok(!/anthropic-ai\/sdk|generateWithClaude|completeJson/.test(s1Src), 'lib/s1.js must stay model-free');
const ipoSrc = await readFile(new URL('../api/ipo.js', import.meta.url), 'utf8');
assert.ok(ipoSrc.includes("'private, max-age=0'"), '/api/ipo readings vary by plan and must not be shared-cached');

console.log('selfcheck ok');

// Filer HTML is untrusted: stripping must stay linear on unclosed tags.
{
  const { stripHtml } = await import('./edgar.js');
  assert.equal(stripHtml('<p>a</p><style>x{}</style>b<script>1</script>c').replace(/\s+/g, ' ').trim(), 'a b c');
  assert.equal(stripHtml('a <style> b <p>c').trim(), 'a', 'an unclosed <style> swallows the rest, as before');
  const t0 = Date.now();
  stripHtml('<style'.repeat(200_000));
  stripHtml('<'.repeat(2_000_000));
  assert.ok(Date.now() - t0 < 2000, 'pathological filer HTML must strip in linear time');
  console.log('stripHtml linear: ok');
}

// ROSCA and Cal. B&P 17602: price, interval, auto-renewal and how to cancel,
// shown at the button. Checkout must keep printing it above Subscribe.
{
  const { renewalTerms, PRICE } = await import('./plans.js');
  const { readFileSync } = await import('node:fs');
  for (const [cycle, price] of [['quarter', PRICE.quarter], ['year', PRICE.year]]) {
    const t = renewalTerms(cycle);
    assert.ok(t.includes(`$${price}`), `${cycle} terms state the price`);
    assert.match(t, /renews automatically/);
    assert.match(t, /Cancel any time/);
  }
  assert.ok(renewalTerms('bogus').includes(`$${PRICE.quarter} every three months`), 'an unknown cycle reads as quarterly, as checkout bills it');
  const billing = readFileSync(new URL('../api/billing.js', import.meta.url), 'utf8');
  assert.match(billing, /custom_text:\s*\{\s*submit:\s*\{\s*message:\s*renewalTerms\(cycle\)/, 'checkout prints the renewal terms');
  // The no-script shell once sold 5 free and 150 Pro briefs against caps of 3 and 50.
  const { PLANS } = await import('./plans.js');
  const shell = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(shell.includes(`${PLANS.pro.briefs} briefs a quarter`), 'index.html shell states the Pro brief cap from lib/plans.js');
  assert.equal(PLANS.free.briefs, 3, 'free cap changed: update "Three" in index.html and lib/pages.js');
  console.log('renewal disclosure: ok');
}

// ─── the PDF gate ───────────────────────────────────────────────────────────
// A free print is the upsell page alone. The rule used to hide the brief's
// parts by name; the plates redesign renamed them and a free print ran to
// eight pages of the brief. It now hides everything after .print-gate, which
// only holds while the gate is the first thing inside the brief's .wrap.
{
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8');
  assert.match(css, /:root\[data-plan="free"\] \.print-gate ~ \* \{ display: none !important; \}/, 'free print hides everything after the gate');
  const view = readFileSync(new URL('../src/components/ReportView.jsx', import.meta.url), 'utf8');
  assert.match(view, /<div className="wrap">\s*(\{\/\*[\s\S]*?\*\/\}\s*)?<div className="print-gate">/, '.print-gate must be the first child of the brief .wrap');
  console.log('pdf gate: ok');
}

// The analyst estimate is the fiscal year covering the brief, not the newest row.
// FMP sends annual estimates newest-first; taking row 0 printed FY2031 on a
// Q3 2026 brief (Dec 2026, all of the Top Five).
{
  const { fiscalYearEstimate } = await import('./quarters.js');
  const rows = [{ date: '2031-06-30' }, { date: '2030-06-30' }, { date: '2027-06-30' }, { date: '2026-06-30' }, { date: '2025-06-30' }];
  assert.equal(fiscalYearEstimate(rows, '2026-09-30')?.date, '2027-06-30', 'MSFT Q1 FY27 brief reads FY27, not FY31');
  assert.equal(fiscalYearEstimate(rows, '2026-06-30')?.date, '2026-06-30', 'a 10-K reads the year it closes');
  assert.equal(fiscalYearEstimate([{ date: '2025-06-30' }], '2026-09-30'), null, 'only past years: no estimate');
  assert.equal(fiscalYearEstimate(null, '2026-09-30'), null, 'FMP down: no estimate');
  console.log('fiscalYearEstimate OK — covering fiscal year, never a year five out');
}
