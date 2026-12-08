// One `companyfacts` call carries every XBRL concept a filer has ever reported
// (626 us-gaap tags for NVDA, ~4MB gzipped, ~450ms cold / ~75ms warm). The
// pipeline used to make one `companyconcept` request per metric — ten round
// trips against a source that would hand over all of them at once.
import { secJson } from './edgar.js';
import { DAY, HOUR } from './quarters.js';

const _cache = new Map(); // cik -> { facts, t }
const TTL = HOUR;

async function getCompanyFacts(cik) {
  const hit = _cache.get(cik);
  if (hit && Date.now() - hit.t < TTL) return hit.facts;
  const facts = await secJson(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`, { ms: 15_000 });
  if (!facts) return null;
  // ponytail: a warm lambda would otherwise hold every company it ever saw.
  // Flat clear at 12 is fine — the report cache means repeats are rare.
  if (_cache.size > 12) _cache.clear();
  _cache.set(cik, { facts, t: Date.now() });
  return facts;
}

/**
 * Pull one concept out of a companyfacts payload in the exact shape
 * `companyconcept` returned — `{ units: { USD: [...] } }` — so
 * `buildHindsight()` consumes it without changes. Units are left untouched:
 * EarningsPerShareDiluted lives under `USD/shares`, and every consumer already
 * flattens `Object.values(units)`.
 */
function conceptFrom(facts, tag, taxonomy = 'us-gaap') {
  const node = facts?.facts?.[taxonomy]?.[tag];
  return node ? { tag, label: node.label, units: node.units } : null;
}

// ─── Picking the right fact ───────────────────────────────────────────────────
//
// ⚠️ A concept holds several facts that all END on the filing date and mean
// completely different things. Intel's Q3 2025 revenue is tagged twice against
// 2025-09-27: a 90-day fact of $13.65B (the quarter) and a 272-day fact of
// $39.18B (the nine months). Anything that matches on `end` alone picks
// whichever comes first in the array — the pipeline used to, and printed
// Intel's nine-month revenue as its quarterly revenue, 2.9x too high, then
// divided a quarterly operating income by it to get a "margin".
//
// So: every fact is classified by its DURATION, callers name the period they
// want, and the period travels with the number all the way into the prompt.


// Filers do not hit the calendar exactly — a 13-week quarter lands anywhere in
// the high 80s to mid 90s, and a 52/53-week fiscal year runs 364 or 371 days.
const SHAPES = [
  { kind: 'quarterly', min: 60,  max: 115, label: 'three months ended' },
  { kind: 'half',      min: 150, max: 200, label: 'six months ended' },
  { kind: 'ytd9',      min: 240, max: 300, label: 'nine months ended' },
  { kind: 'annual',    min: 330, max: 400, label: 'twelve months ended' },
];

const shapeOf = (days) => SHAPES.find((s) => days >= s.min && days <= s.max) || null;

export const fmtDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

/**
 * Every fact in a concept, classified and de-duplicated.
 *
 * companyfacts carries the same period several times over when a filer
 * restates or an annual report repeats a quarter, so identical periods collapse
 * to the most recently FILED one — that is the number that currently stands.
 */
export function classifyFacts(concept) {
  if (!concept?.units) return [];
  const seen = new Map();
  for (const fact of Object.values(concept.units).flat()) {
    if (!fact?.end || fact.val == null) continue;
    if (fact.form && !['10-Q', '10-K'].includes(fact.form)) continue;
    const days = fact.start ? Math.round((new Date(fact.end) - new Date(fact.start)) / DAY) : null;
    const shape = days == null ? { kind: 'instant', label: 'as of' } : shapeOf(days);
    if (!shape) continue; // an odd stub period, e.g. a partial period after an acquisition
    const key = `${fact.start || '-'}|${fact.end}`;
    const prior = seen.get(key);
    if (!prior || (fact.filed || '') > (prior.filed || '')) {
      seen.set(key, { ...fact, days, kind: shape.kind, periodLabel: `${shape.label} ${fmtDate(fact.end)}` });
    }
  }
  return [...seen.values()];
}

/**
 * The one fact of `kind` whose period ends nearest `targetEnd`.
 * Returns `{ val, end, days, kind, periodLabel }` or null — never a bare number,
 * because a number without its period is how the last version got this wrong.
 */
function pickFact(concept, targetEnd, kind = 'quarterly', windowDays = 95) {
  const target = new Date(targetEnd).getTime();
  return classifyFacts(concept)
    .filter((f) => f.kind === kind && Math.abs(new Date(f.end) - target) < windowDays * DAY)
    .sort((a, b) => Math.abs(new Date(a.end) - target) - Math.abs(new Date(b.end) - target)
      || (b.filed || '').localeCompare(a.filed || ''))[0] || null;
}

/**
 * First concept in `concepts` that actually has a fact for this period.
 *
 * Not "first concept that exists" — that is a different question and it is the
 * one the pipeline used to ask. JPMorgan reports `Revenues` for odd historical
 * periods but tags its actual top line `RevenuesNetOfInterestExpense`, so
 * `a || b` latched onto the empty one and every JPM brief ran with no revenue,
 * no margins, and a model reaching for balance-sheet lines to fill the hole.
 */
export function pickFirst(concepts, targetEnd, kind = 'quarterly', windowDays = 95) {
  for (const c of concepts) {
    const hit = pickFact(c, targetEnd, kind, windowDays);
    if (hit) return hit;
  }
  return null;
}

/**
 * Every three-month fact in a concept, newest last, one per period end.
 * 60–110 days: classifyFacts() allows 115, which is right for the financials
 * table and wrong for a street join that must not swallow a stub period.
 *
 * The value comes from the newest filing (a restatement wins), but `filed`
 * stays the ORIGINAL date. A quarter reappears a year later as the prior-year
 * column of the next 10-Q, and taking that later date made Q3 2025 read
 * "filed 2026-10-22" and priced Hindsight's "since brief" from the wrong day.
 */
export function quarterlyFrames(concept) {
  if (!concept?.units) return [];
  const seen = new Map();
  for (const f of Object.values(concept.units).flat()) {
    if (!f?.end || !f.start || f.val == null || !['10-Q', '10-K'].includes(f.form)) continue;
    const days = (new Date(f.end) - new Date(f.start)) / DAY;
    if (days < 60 || days > 110) continue;
    const prev = seen.get(f.end);
    if (!prev) seen.set(f.end, f);
    else {
      const filed = [prev.filed, f.filed].filter(Boolean).sort()[0];
      const newer = f.filed && prev.filed && f.filed > prev.filed ? f : prev;
      seen.set(f.end, { ...newer, filed });
    }
  }
  return [...seen.values()].sort((a, b) => a.end.localeCompare(b.end));
}

/** The diluted-EPS quarter ending within 15 days of `period`, across synonyms. */
export function alignEps(period, concepts) {
  if (!period) return null;
  const target = new Date(period).getTime();
  let best = null;
  let bestD = Infinity;
  for (const c of concepts || []) {
    for (const f of quarterlyFrames(c)) {
      const d = Math.abs(new Date(f.end) - target);
      if (d <= 15 * DAY && d < bestD) { bestD = d; best = f; }
    }
  }
  return best;
}

// Concept synonyms, most specific first. `pickFirst` takes the first that has a
// fact for THIS period, not the first that exists.
//
// The bank tags are not decoration. JPMorgan reports a `Revenues` concept (for
// old, unrelated periods) and tags its actual top line
// `RevenuesNetOfInterestExpense`, so every JPM brief ran with revenue N/A,
// margins N/A, and a model left to fill the gap from the balance sheet.
export const TAGS = {
  revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'RevenuesNetOfInterestExpense', 'RevenueFromContractWithCustomerIncludingAssessedTax'],
  gross: ['GrossProfit'],
  // Filers that print no gross profit line (SpaceX) still tag cost of revenue;
  // loadFacts() derives gross profit from it. See deriveGross().
  costOfRevenue: ['CostOfRevenue', 'CostOfGoodsAndServicesSold'],
  op: ['OperatingIncomeLoss'],
  pretax: ['IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest', 'IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments'],
  net: ['NetIncomeLoss', 'ProfitLoss'],
  eps: ['EarningsPerShareDiluted', 'EarningsPerShareBasicAndDiluted'],
  cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'],
  ocf: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'],
  capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
  receivables: ['AccountsReceivableNetCurrent', 'AccountsReceivableNet'],
  inventory: ['InventoryNet'],
  deferred: ['ContractWithCustomerLiabilityCurrent', 'DeferredRevenueCurrent'],
  sbc: ['ShareBasedCompensation', 'AllocatedShareBasedCompensationExpense'],
  dilutedShares: ['WeightedAverageNumberOfDilutedSharesOutstanding'],
  // For the fundamentals section (lib/fundamentals.js).
  equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'],
  assetsCurrent: ['AssetsCurrent'],
  liabilitiesCurrent: ['LiabilitiesCurrent'],
  debtTotal: ['LongTermDebt'],
  debtNoncurrent: ['LongTermDebtNoncurrent'],
  debtCurrent: ['LongTermDebtCurrent'],
  // The cover-page count, in the `dei` taxonomy. ⚠️ Absent for multi-class
  // filers (Alphabet): companyfacts drops dimensional facts, and the count per
  // class is one. lib/fundamentals.js falls back to diluted shares and says so.
  sharesOutstanding: ['dei:EntityCommonStockSharesOutstanding'],
  // For the statements section (lib/statements.js). Totals only: a synonym is
  // the same line under another tag, never a component standing in for a total
  // (CostsAndExpenses includes cost of revenue, so it is not OperatingExpenses).
  rnd: ['ResearchAndDevelopmentExpense', 'ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost'],
  sga: ['SellingGeneralAndAdministrativeExpense'],
  sm: ['SellingAndMarketingExpense'],
  ga: ['GeneralAndAdministrativeExpense'],
  opex: ['OperatingExpenses'],
  interestExpense: ['InterestExpense', 'InterestExpenseNonoperating', 'InterestExpenseDebt'],
  otherIncome: ['NonoperatingIncomeExpense', 'OtherNonoperatingIncomeExpense'],
  tax: ['IncomeTaxExpenseBenefit'],
  epsBasic: ['EarningsPerShareBasic', 'EarningsPerShareBasicAndDiluted'],
  shortInvest: ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent'],
  ppe: ['PropertyPlantAndEquipmentNet'],
  goodwill: ['Goodwill'],
  assets: ['Assets'],
  liabilities: ['Liabilities'],
  shortBorrowings: ['ShortTermBorrowings', 'CommercialPaper'],
  da: ['DepreciationDepletionAndAmortization', 'DepreciationAmortizationAndAccretionNet', 'DepreciationAndAmortization'],
  buybacks: ['PaymentsForRepurchaseOfCommonStock'],
  dividends: ['PaymentsOfDividends', 'PaymentsOfDividendsCommonStock'],
  acquisitions: ['PaymentsToAcquireBusinessesNetOfCashAcquired'],
};

/**
 * Every concept in TAGS for one filer, as `{ revenue: [concept, …], … }` with
 * missing tags dropped. One companyfacts request backs all of it; if that one
 * large response fails, the per-metric endpoint fills in rather than losing the
 * financials table — this is the backbone data source.
 */
export async function loadFacts(cik) {
  const facts = await getCompanyFacts(cik);
  // A tag may name its taxonomy ("dei:…"); the rest are us-gaap.
  const split = (tag) => (tag.includes(':') ? tag.split(':') : ['us-gaap', tag]);
  const get = facts
    ? async (tag) => { const [tax, name] = split(tag); return conceptFrom(facts, name, tax); }
    : (tag) => { const [tax, name] = split(tag); return secJson(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik}/${tax}/${name}.json`); };
  const loaded = Object.fromEntries(await Promise.all(Object.entries(TAGS).map(async ([key, tags]) =>
    [key, (await Promise.all(tags.map(get))).filter(Boolean)])));
  if (!loaded.gross.length) {
    const derived = deriveGross(loaded.revenue, loaded.costOfRevenue);
    if (derived) loaded.gross = [derived];
  }
  return loaded;
}

/**
 * Gross profit as revenue less cost of revenue, for a filer that tags the cost
 * line but no `GrossProfit` (SpaceX, Q3 2026: the brief printed gross margin
 * N/A). Only periods where both facts cover the exact same span are kept, so
 * the derived figure carries the same period rules as a tagged one. The
 * concept is marked `derived` so the prompt can say where the number came from.
 */
export function deriveGross(revenue, cost) {
  const key = (f) => `${f.start || '-'}|${f.end}`;
  const revBySpan = new Map();
  for (const c of revenue || []) for (const f of c.units?.USD || []) {
    if (!f.start || f.val == null) continue;
    const prior = revBySpan.get(key(f));
    if (!prior || (f.filed || '') > (prior.filed || '')) revBySpan.set(key(f), f);
  }
  const out = [];
  for (const c of cost || []) for (const f of c.units?.USD || []) {
    const r = f.start && f.val != null ? revBySpan.get(key(f)) : null;
    if (r) out.push({ ...f, val: r.val - f.val });
  }
  return out.length ? { tag: 'GrossProfit', label: 'Gross profit (revenue less cost of revenue)', derived: true, units: { USD: out } } : null;
}

// The quarter if the filer tagged one, otherwise whatever cumulative period it
// did tag. Cash-flow lines are usually only ever cumulative, and a 10-K often
// carries no discrete Q4 at all — so the fallback is normal, and the period
// that was actually used travels with the number into the table and the prompt.
const DURATIONS = ['quarterly', 'half', 'ytd9', 'annual'];

// ⚠️ Order of preference is NOT the deciding term — how close the period ENDS to
// the filing date is. Taking the shortest available duration first picked
// JPMorgan's six months ended 30 June as its Q3 operating cash flow, because a
// June figure still falls inside the 95-day window and 'half' outranks 'ytd9'.
// Nearest period end wins; the duration order only breaks ties, where it
// correctly prefers Intel's 90-day revenue over its 272-day revenue, both of
// which end on the very same day.
export function pickPeriod(concepts, date, order = DURATIONS) {
  const target = new Date(date).getTime();
  return order
    .map((kind) => pickFirst(concepts, date, kind))
    .filter(Boolean)
    .sort((a, b) =>
      Math.abs(new Date(a.end) - target) - Math.abs(new Date(b.end) - target)
      || order.indexOf(a.kind) - order.indexOf(b.kind))[0] || null;
}

// A ratio is only a ratio if both halves cover the same period. Mixing a
// quarterly numerator over a nine-month denominator is the specific defect
// this module exists to kill, so it is a guard and not a convention.
export const sameSpan = (a, b) => !!(a && b && a.end === b.end && a.kind === b.kind);

/**
 * The last twelve months ending at `date`, for a flow concept (revenue, net
 * income, EPS, cash flow): the fiscal year itself if `date` closes one, else
 * last fiscal year + this year to date − the same span a year earlier.
 *
 * ⚠️ Not four quarterly facts added up. A 10-K rarely tags a discrete fourth
 * quarter, so "sum the last four quarters" silently becomes three. The
 * year-to-date route uses only facts the filer printed, and every piece is
 * checked to line up: the year to date must start the day after the fiscal year
 * it is added to ends, and the year-earlier span must be the same shape. If
 * anything does not line up the answer is null, never a near miss.
 *
 * Returns { val, end, how } or null.
 */
export function trailing(concepts, date) {
  const near = (a, b, days) => Math.abs(new Date(a) - new Date(b)) <= days * DAY;
  for (const c of concepts || []) {
    const all = classifyFacts(c);
    const at = (kind, end, slack = 20) => all
      .filter((f) => f.kind === kind && near(f.end, end, slack))
      .sort((a, b) => Math.abs(new Date(a.end) - new Date(end)) - Math.abs(new Date(b.end) - new Date(end)))[0] || null;
    const fy = at('annual', date);
    if (fy) return { val: fy.val, end: fy.end, how: 'fiscal year' };
    for (const kind of ['ytd9', 'half', 'quarterly']) {
      const ytd = at(kind, date);
      if (!ytd?.start) continue;
      // The fiscal year this year-to-date follows on from.
      const prevFy = all.find((f) => f.kind === 'annual' && near(new Date(new Date(f.end).getTime() + DAY), ytd.start, 7));
      if (!prevFy) break; // a Q2 three-month fact does not start at the year: not a year to date
      const prior = at(kind, yearAgo(ytd.end));
      if (!prior?.start || !near(prior.start, prevFy.start, 7)) break;
      return { val: prevFy.val + ytd.val - prior.val, end: ytd.end, how: 'last four quarters' };
    }
  }
  return null;
}

export function yearAgo(iso) {
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${Number(y) - 1}-${m}-${d}`;
}

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  // Derived gross profit: same span only; a nine-month cost never meets a quarter.
  const g = deriveGross(
    [{ units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 14.57 }, { start: '2026-01-01', end: '2026-09-30', val: 27.08 }] } }],
    [{ units: { USD: [{ start: '2026-07-01', end: '2026-09-30', val: 5.48 }, { start: '2026-04-01', end: '2026-09-30', val: 9 }] } }],
  );
  ok(g?.derived && g.units.USD.length === 1 && Math.abs(g.units.USD[0].val - 9.09) < 1e-9, 'deriveGross pairs only matching spans');
  ok(deriveGross([], []) === null, 'deriveGross with nothing is null');
  const facts = await getCompanyFacts('0001045810');
  ok(facts, 'no companyfacts for NVDA');
  ok(Object.keys(facts.facts['us-gaap']).length > 100, 'suspiciously few us-gaap tags');

  const rev = conceptFrom(facts, 'Revenues');
  ok(rev?.units, 'Revenues missing units');
  const frames = Object.values(rev.units).flat();
  ok(frames.length > 20, 'too few revenue frames');
  ok(frames.every((f) => 'val' in f && 'end' in f), 'frame shape differs from companyconcept');

  // EPS is not USD-denominated — the adapter must not assume a USD key.
  const eps = conceptFrom(facts, 'EarningsPerShareDiluted');
  ok(eps && Object.keys(eps.units).some((u) => u.includes('shares')), 'EPS units lost');

  ok(conceptFrom(facts, 'NoSuchTagAnywhere') === null, 'unknown tag should be null');
  ok((await getCompanyFacts('0009999999')) === null, 'unknown CIK should be null');

  const warm = Date.now();
  await getCompanyFacts('0001045810');
  ok(Date.now() - warm < 50, 'second call should hit the cache');

  // ── the duration bug, pinned against the filing that exposed it ──
  // Intel Q3 2025: $13.65B is the quarter, $39.18B is the nine months, and
  // both end 2025-09-27. Getting the second one is the failure this exists for.
  const intc = conceptFrom(await getCompanyFacts('0000050863'), 'RevenueFromContractWithCustomerExcludingAssessedTax');
  ok(intc, 'INTC revenue concept missing');

  const q = pickFact(intc, '2025-09-27', 'quarterly');
  ok(q, 'no quarterly revenue fact for INTC Q3 2025');
  ok(Math.round(q.val / 1e8) === 137, `quarterly revenue should be ~$13.65B, got $${(q.val / 1e9).toFixed(2)}B`);
  ok(q.days >= 60 && q.days <= 115, `quarterly fact has a ${q.days}-day period`);
  ok(/three months ended/i.test(q.periodLabel), `period label wrong: ${q.periodLabel}`);

  const ytd = pickFact(intc, '2025-09-27', 'ytd9');
  ok(ytd && Math.round(ytd.val / 1e8) === 392, 'nine-month revenue should be ~$39.18B');
  ok(ytd.val !== q.val, 'quarterly and nine-month facts must not resolve to the same number');

  // ── the bank hole ──
  // `Revenues` EXISTS on JPM and carries no Q3 2025 fact. Choosing a concept by
  // existence rather than by coverage is what left every JPM brief revenue-less.
  const jpmFacts = await getCompanyFacts('0000019617');
  const jpmSynonyms = ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenuesNetOfInterestExpense']
    .map((t) => conceptFrom(jpmFacts, t));
  ok(jpmSynonyms[0], 'JPM should report a `Revenues` concept at all — premise of this check');
  ok(pickFact(jpmSynonyms[0], '2025-09-30', 'quarterly') === null, 'premise changed: JPM now tags Revenues quarterly');
  const jpmRev = pickFirst(jpmSynonyms, '2025-09-30', 'quarterly');
  ok(jpmRev, 'pickFirst found no JPM revenue — the bank hole is back');
  ok(jpmRev.val > 40e9 && jpmRev.val < 55e9, `JPM Q3 2025 net revenue out of range: $${(jpmRev.val / 1e9).toFixed(2)}B`);

  // Trailing twelve months, Intel Q3 2025: FY2024 + nine months 2025 − nine
  // months 2024. Intel's FY2024 revenue was $53.1B; the TTM must sit near it.
  const ttm = trailing([intc], '2025-09-27');
  ok(ttm && ttm.how === 'last four quarters' && ttm.val > 50e9 && ttm.val < 56e9, `INTC TTM revenue off: ${ttm && ttm.val}`);

  // An instant concept (cash) has no duration and must not be classed as one.
  const cash = pickFact(conceptFrom(facts, 'CashAndCashEquivalentsAtCarryingValue'), '2025-07-27', 'instant');
  ok(cash && cash.days === null, 'balance-sheet facts must classify as instant');

  console.log(`edgarfacts.js OK — ${Object.keys(facts.facts['us-gaap']).length} us-gaap tags in one call; INTC quarter $${(q.val / 1e9).toFixed(2)}B vs nine months $${(ytd.val / 1e9).toFixed(2)}B; JPM $${(jpmRev.val / 1e9).toFixed(2)}B`);
}

if (process.argv[1]?.endsWith('edgarfacts.js')) demo();
