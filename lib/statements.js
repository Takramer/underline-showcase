// The three statements and an eight-quarter trend, measured from the
// companyfacts payload loadFacts() already fetched. No new network call, no
// model: every figure is a fact the filer tagged, or one subtraction of two
// facts it tagged, and each carries the period it covers.
//
//   statements = {
//     end,                                   the brief's period end
//     income | balance | cashflow: [line],
//     quarters: [{ end, periodLabel, revenue, grossProfit, operatingIncome,
//                  netIncome, operatingCashFlow, freeCashFlow, derived? }],
//   }                                     derived: the keys derived, present only if any
//   The free copy (lib/gate.js) drops priorQuarter, ttm and the quarters and
//   adds statements.locked = { priorQuarter, ttm, quarters } counts.
//   line = { key, label, current, yearAgo, priorQuarter, ttm }
//   cell = { val, periodLabel, kind, end, derived? } or null
//
// A line with no fact for this period is left out, never zero.
//
// ⚠️ A 10-K closing a calendar quarter rarely tags the discrete fourth quarter.
// It is derived as the full year less the nine months to date, but only when
// both are the filer's own facts under the same tag, start on the same day, and
// end a quarter apart. The same subtraction gives a cash-flow quarter from a
// 10-Q's six or nine months (cash-flow lines are tagged cumulatively). Flows
// only: a balance-sheet level does not subtract, and neither does EPS or a
// weighted share count (different share bases). Derived figures say so.

import { classifyFacts, pickFirst, pickPeriod, trailing, yearAgo, fmtDate } from './edgarfacts.js';
import { fixed, money } from './money.js';
import { DAY } from './quarters.js';

const QMIN = 60, QMAX = 115; // the classifier's quarter shape
const SPAN = { quarterly: 'three months', half: 'six months', ytd9: 'nine months', annual: 'full year' };
const days = (a, b) => Math.round((new Date(b) - new Date(a)) / DAY);
const isQuarterGap = (a, b) => { const d = days(a, b); return d >= QMIN && d <= QMAX; };
const near = (a, b, slack) => Math.abs(days(a, b)) <= slack;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

const cell = (f) => (f ? { val: f.val, periodLabel: f.periodLabel, kind: f.kind, end: f.end, ...(f.derived ? { derived: true } : {}) } : null);

/**
 * Every discrete quarter one concept supports, by period end: the three-month
 * facts it tagged, plus (when `subtract`) each gap between two cumulative
 * facts that start on the same day and end a quarter apart.
 */
function discrete(concept, subtract) {
  const facts = classifyFacts(concept).filter((f) => f.kind !== 'instant');
  const out = new Map();
  for (const f of facts) {
    if (f.kind !== 'quarterly') continue;
    const prior = out.get(f.end);
    if (!prior || (f.filed || '') > (prior.filed || '')) out.set(f.end, f);
  }
  if (!subtract) return out;
  const byStart = new Map();
  for (const f of facts) if (f.start) byStart.set(f.start, [...(byStart.get(f.start) || []), f]);
  for (const chain of byStart.values()) {
    chain.sort((a, b) => a.end.localeCompare(b.end));
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1], chain[i]];
      if (out.has(b.end) || !isQuarterGap(a.end, b.end)) continue;
      out.set(b.end, {
        val: b.val - a.val, end: b.end, kind: 'quarterly', derived: true,
        periodLabel: `three months ended ${fmtDate(b.end)} (${SPAN[b.kind]} less ${SPAN[a.kind]})`,
      });
    }
  }
  return out;
}

/** Discrete quarters across synonyms, tagged ahead of derived. Map end → fact. */
export function quarterSeries(concepts, subtract = true) {
  const tagged = new Map(), derived = new Map();
  for (const c of concepts || []) {
    for (const [end, f] of discrete(c, subtract)) {
      const m = f.derived ? derived : tagged;
      if (!m.has(end)) m.set(end, f);
    }
  }
  return new Map([...derived, ...tagged]);
}

const nearestIn = (series, end, slack) => {
  let best = null;
  for (const [e, f] of series) if (near(e, end, slack) && (!best || Math.abs(days(e, end)) < Math.abs(days(best.end, end)))) best = f;
  return best;
};
const before = (series, end) => {
  let best = null;
  for (const [e, f] of series) if (isQuarterGap(e, end) && (!best || e > best.end)) best = f;
  return best;
};

/** A flow line (income or cash flow). `subtract: false` for EPS and share counts. */
function flowLine(key, label, concepts, date, { subtract = true } = {}) {
  if (!concepts?.length) return null;
  const q = quarterSeries(concepts, subtract);
  let cur = nearestIn(q, date, 20);
  if (!cur) {
    // No quarter: whatever span the filer tagged that ends on this date
    // (a 10-K's EPS is the year's), with its own label.
    const p = pickPeriod(concepts, date);
    cur = p && near(p.end, date, 20) ? p : null;
  }
  if (!cur) return null;
  const quarterly = cur.kind === 'quarterly';
  const yearAgoF = quarterly ? nearestIn(q, yearAgo(cur.end), 20) : pickFirst(concepts, yearAgo(cur.end), cur.kind, 20);
  let ttm = null;
  if (cur.kind !== 'annual') {
    const t = trailing(concepts, date);
    if (t && near(t.end, cur.end, 20) && (subtract || t.how === 'fiscal year')) {
      ttm = {
        val: t.val, end: t.end, kind: t.how === 'fiscal year' ? 'annual' : 'ttm',
        periodLabel: `twelve months ended ${fmtDate(t.end)}${t.how === 'fiscal year' ? '' : ' (last fiscal year plus this year to date, less the same span a year earlier)'}`,
        ...(t.how === 'fiscal year' ? {} : { derived: true }),
      };
    }
  }
  return { key, label, current: cell(cur), yearAgo: cell(yearAgoF), priorQuarter: quarterly ? cell(before(q, cur.end)) : null, ttm };
}

/** A balance-sheet line: levels on dates. */
function levelLine(key, label, concepts, date) {
  if (!concepts?.length) return null;
  const cur = pickFirst(concepts, date, 'instant', 10);
  if (!cur) return null;
  const all = new Map();
  for (const c of concepts) for (const f of classifyFacts(c)) if (f.kind === 'instant' && !all.has(f.end)) all.set(f.end, f);
  return {
    key, label, current: cell(cur),
    yearAgo: cell(pickFirst(concepts, yearAgo(cur.end), 'instant', 10)),
    priorQuarter: cell(before(all, cur.end)),
    ttm: null,
  };
}

/** Operating cash flow less capex, column by column, only where both cover the same span. */
function fcfLine(ocf, capex) {
  if (!ocf || !capex) return null;
  const pair = (o, c) => (o && c && o.end === c.end && o.kind === c.kind
    ? { val: o.val - c.val, periodLabel: o.periodLabel.replace(/ \(.*\)$/, '') + (o.derived || c.derived ? ' (from derived inputs)' : ''), kind: o.kind, end: o.end, ...(o.derived || c.derived ? { derived: true } : {}) }
    : null);
  const cur = pair(ocf.current, capex.current);
  if (!cur) return null;
  return {
    key: 'freeCashFlow', label: 'Free cash flow (operating cash flow less capex)', current: cur,
    yearAgo: pair(ocf.yearAgo, capex.yearAgo), priorQuarter: pair(ocf.priorQuarter, capex.priorQuarter), ttm: pair(ocf.ttm, capex.ttm),
  };
}

/**
 * The statements for the period ending `date`, from a loadFacts() result.
 * Null when the filer tagged nothing usable for this period.
 */
export function buildStatements(loaded, date) {
  if (!loaded || !date) return null;
  const L = (k) => loaded[k] || [];
  const sga = flowLine('sga', 'Selling, general and administrative', L('sga'), date);
  const income = [
    flowLine('revenue', 'Revenue', L('revenue'), date),
    flowLine('costOfRevenue', 'Cost of revenue', L('costOfRevenue'), date),
    flowLine('grossProfit', L('gross')[0]?.derived ? 'Gross profit (revenue less cost of revenue)' : 'Gross profit', L('gross'), date),
    flowLine('rnd', 'Research and development', L('rnd'), date),
    sga,
    sga ? null : flowLine('salesMarketing', 'Sales and marketing', L('sm'), date),
    sga ? null : flowLine('generalAdmin', 'General and administrative', L('ga'), date),
    flowLine('opex', 'Total operating expenses', L('opex'), date),
    flowLine('operatingIncome', 'Operating income', L('op'), date),
    flowLine('interestExpense', 'Interest expense', L('interestExpense'), date),
    flowLine('otherIncome', 'Other income (expense), net', L('otherIncome'), date),
    flowLine('pretaxIncome', 'Pretax income', L('pretax'), date),
    flowLine('incomeTax', 'Income tax', L('tax'), date),
    flowLine('netIncome', 'Net income', L('net'), date),
    flowLine('epsBasic', 'EPS, basic', L('epsBasic'), date, { subtract: false }),
    flowLine('epsDiluted', 'EPS, diluted', L('eps'), date, { subtract: false }),
    flowLine('dilutedShares', 'Diluted shares, weighted average', L('dilutedShares'), date, { subtract: false }),
  ].filter(Boolean);
  const balance = [
    levelLine('cash', 'Cash and equivalents', L('cash'), date),
    levelLine('shortInvestments', 'Short-term investments', L('shortInvest'), date),
    levelLine('receivables', 'Accounts receivable', L('receivables'), date),
    levelLine('inventory', 'Inventory', L('inventory'), date),
    levelLine('currentAssets', 'Total current assets', L('assetsCurrent'), date),
    levelLine('ppe', 'Property, plant and equipment, net', L('ppe'), date),
    levelLine('goodwill', 'Goodwill', L('goodwill'), date),
    levelLine('totalAssets', 'Total assets', L('assets'), date),
    levelLine('currentLiabilities', 'Total current liabilities', L('liabilitiesCurrent'), date),
    levelLine('deferredRevenue', 'Deferred revenue, current', L('deferred'), date),
    levelLine('shortTermBorrowings', 'Short-term borrowings and commercial paper', L('shortBorrowings'), date),
    levelLine('currentDebt', 'Long-term debt, current portion', L('debtCurrent'), date),
    levelLine('longTermDebt', 'Long-term debt, non-current', L('debtNoncurrent'), date),
    levelLine('totalLiabilities', 'Total liabilities', L('liabilities'), date),
    levelLine('equity', "Shareholders' equity", L('equity'), date),
  ].filter(Boolean);
  const ocf = flowLine('operatingCashFlow', 'Operating cash flow', L('ocf'), date);
  const capex = flowLine('capex', 'Capital expenditure', L('capex'), date);
  const cashflow = [
    ocf, capex, fcfLine(ocf, capex),
    flowLine('depreciation', 'Depreciation and amortization', L('da'), date),
    flowLine('stockComp', 'Stock-based compensation', L('sbc'), date),
    flowLine('buybacks', 'Share repurchases', L('buybacks'), date),
    flowLine('dividends', 'Dividends paid', L('dividends'), date),
    flowLine('acquisitions', 'Acquisitions, net of cash acquired', L('acquisitions'), date),
  ].filter(Boolean);
  if (!income.length && !balance.length && !cashflow.length) return null;
  return { end: date, income, balance, cashflow, quarters: trend(loaded, date) };
}

/** The last eight discrete quarters up to `date`, oldest first. */
function trend(loaded, date) {
  const S = {
    revenue: quarterSeries(loaded.revenue), grossProfit: quarterSeries(loaded.gross),
    operatingIncome: quarterSeries(loaded.op), netIncome: quarterSeries(loaded.net),
    operatingCashFlow: quarterSeries(loaded.ocf),
  };
  const capex = quarterSeries(loaded.capex);
  // Eight quarters span about 640 days; a quarter with nothing to show is a
  // missing row, not a reason to reach further back.
  const from = iso(new Date(date).getTime() - 700 * DAY), to = iso(new Date(date).getTime() + 5 * DAY);
  const ends = [...new Set([...S.revenue.keys(), ...S.netIncome.keys()])].filter((e) => e > from && e <= to).sort().slice(-8);
  return ends.map((end) => {
    const row = { end, periodLabel: `three months ended ${fmtDate(end)}` };
    const derived = [];
    for (const [k, s] of Object.entries(S)) {
      const f = s.get(end);
      row[k] = f ? f.val : null;
      if (f?.derived) derived.push(k);
    }
    const o = S.operatingCashFlow.get(end), c = capex.get(end);
    row.freeCashFlow = o && c ? o.val - c.val : null;
    if (o && c && (o.derived || c.derived)) derived.push('freeCashFlow');
    if (derived.length) row.derived = derived;
    return row;
  });
}

// ─── The prompt block ────────────────────────────────────────────────────────

const PER_SHARE = new Set(['epsBasic', 'epsDiluted']);
const fig = (key, v) => PER_SHARE.has(key) ? `${v < 0 ? '-' : ''}$${fixed(Math.abs(v), 2)}`
  : key === 'dilutedShares' ? (Math.abs(v) >= 1e9 ? `${fixed(v / 1e9, 2)}B shares` : `${fixed(v / 1e6, 1)}M shares`)
  : money(v);
const base = (label) => String(label || '').replace(/ \(.*\)$/, '');
const COLS = [['current', 'this period'], ['yearAgo', 'a year earlier'], ['priorQuarter', 'prior quarter'], ['ttm', 'trailing twelve months']];
const cellOf = (line, col) => line[col];

/**
 * The statements as prompt text: one line per figure set, each column headed
 * by its period, and any figure whose period differs from its column labelled
 * in place. The line item leads every row, so lib/verify.js reads each figure
 * under its own name. "†" (not a word) marks a derived figure without breaking
 * the row the verifier reads.
 */
export function statementsContext(st) {
  if (!st) return null;
  const section = (title, lines) => {
    if (!lines?.length) return null;
    const cols = COLS.filter(([c]) => lines.some((l) => cellOf(l, c)));
    const head = cols.map(([c, name]) => {
      const counts = new Map();
      for (const l of lines) { const x = cellOf(l, c); if (x) counts.set(base(x.periodLabel), (counts.get(base(x.periodLabel)) || 0) + 1); }
      const label = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      return [c, name, label];
    });
    const rows = lines.map((l) => `${l.label}: ${head.map(([c, , label]) => {
      const x = cellOf(l, c);
      if (!x) return '—';
      return `${fig(l.key, x.val)}${x.derived ? '†' : ''}${base(x.periodLabel) === label ? '' : ` (${base(x.periodLabel)})`}`;
    }).join(' | ')}`);
    return `${title} — columns: ${head.map(([, name, label]) => `${name} = ${label}`).join(' | ')}\n${rows.join('\n')}`;
  };
  const money0 = (v) => (v == null ? '—' : money(v));
  const q = st.quarters || [];
  const trendRows = q.length ? [
    `TREND — the last ${q.length} quarters, three months each, oldest first`,
    `Quarter ended: ${q.map((r) => fmtDate(r.end)).join(' | ')}`,
    ...[['revenue', 'Revenue'], ['grossProfit', 'Gross profit'], ['operatingIncome', 'Operating income'], ['netIncome', 'Net income'], ['operatingCashFlow', 'Operating cash flow'], ['freeCashFlow', 'Free cash flow']]
      .filter(([k]) => q.some((r) => r[k] != null))
      .map(([k, name]) => `${name}: ${q.map((r) => money0(r[k]) + (r[k] != null && r.derived?.includes(k) ? '†' : '')).join(' | ')}`),
  ].join('\n') : null;
  return [
    '† = derived by subtracting figures the filer printed under the same tag. A three-month figure is the longer cumulative period less the shorter one (a 10-K\'s fourth quarter is the full year less the nine months); a twelve-month figure is the last fiscal year plus this year to date, less the same span a year earlier. "—" = not reported. Balance-sheet lines are levels on a date.',
    section('INCOME STATEMENT', st.income),
    section('BALANCE SHEET', st.balance),
    section('CASH FLOW', st.cashflow),
    trendRows,
  ].filter(Boolean).join('\n\n');
}

// ─── Self-check against live EDGAR ───────────────────────────────────────────

export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error('statements.js FAIL — ' + m); };
  const { loadFacts, TAGS } = await import('./edgarfacts.js');
  const { submissions } = await import('./edgar.js');

  // Offline: the subtraction refuses pieces that do not line up.
  const fake = (facts) => [{ units: { USD: facts.map((f) => ({ form: '10-K', filed: '2026-11-01', ...f })) } }];
  const good = quarterSeries(fake([{ start: '2025-09-28', end: '2026-06-27', val: 300 }, { start: '2025-09-28', end: '2026-09-26', val: 400 }]));
  ok(good.get('2026-09-26')?.val === 100 && good.get('2026-09-26').derived, 'FY less 9M gives the fourth quarter');
  const offStart = quarterSeries(fake([{ start: '2025-10-05', end: '2026-06-27', val: 300 }, { start: '2025-09-28', end: '2026-09-26', val: 400 }]));
  ok(!offStart.has('2026-09-26'), 'different fiscal-year starts must not subtract');
  const gap = quarterSeries(fake([{ start: '2025-09-28', end: '2026-03-28', val: 200 }, { start: '2025-09-28', end: '2026-09-26', val: 400 }]));
  ok(!gap.has('2026-09-26'), 'full year less six months is not a quarter');
  ok(!quarterSeries(fake([{ start: '2025-09-28', end: '2026-06-27', val: 3 }, { start: '2025-09-28', end: '2026-09-26', val: 4 }]), false).size, 'EPS never subtracts');
  ok(TAGS.revenue && TAGS.rnd && TAGS.buybacks, 'statement tags live in TAGS');

  const latest = async (cik, form) => {
    const r = await submissions(cik);
    const i = r.form.findIndex((f) => f === form);
    return i < 0 ? null : r.reportDate[i];
  };
  const line = (st, sec, key) => st[sec].find((l) => l.key === key);

  // AAPL FY2026 10-K: the fourth quarter is derived and labelled.
  const aaplEnd = await latest('0000320193', '10-K');
  const aapl = await loadFacts('0000320193');
  const a = buildStatements(aapl, aaplEnd);
  const revLine = line(a, 'income', 'revenue'), rev = revLine?.current;
  const fy = pickFirst(aapl.revenue, aaplEnd, 'annual', 20), nine = pickFirst(aapl.revenue, aaplEnd, 'ytd9');
  ok(rev?.derived && rev.kind === 'quarterly', `AAPL ${aaplEnd}: revenue should be a derived quarter, got ${JSON.stringify(rev && { kind: rev.kind, derived: rev.derived })}`);
  ok(fy && nine && fy.start === nine.start && rev.val === fy.val - nine.val, 'AAPL derived Q4 revenue must equal FY less nine months');
  ok(/full year less nine months/.test(rev.periodLabel), `AAPL label: ${rev.periodLabel}`);
  const cells = (l) => [l.current, l.yearAgo, l.priorQuarter, l.ttm].filter(Boolean);
  ok(cells(line(a, 'income', 'epsDiluted')).every((c) => !c.derived) && a.balance.flatMap(cells).every((c) => !c.derived), 'EPS and balance-sheet levels are never derived');
  ok(revLine.yearAgo?.derived && revLine.priorQuarter && !revLine.priorQuarter.derived && revLine.ttm?.kind === 'annual', 'AAPL: derived year-ago Q4, tagged prior quarter, fiscal-year TTM');
  ok(a.quarters.length === 8 && a.quarters.at(-1).end === aaplEnd, `AAPL trend: ${a.quarters.length} quarters ending ${a.quarters.at(-1)?.end}`);

  // NVDA latest 10-Q: prior-quarter column present.
  const nvdaEnd = await latest('0001045810', '10-Q');
  const n = buildStatements(await loadFacts('0001045810'), nvdaEnd);
  const nrev = line(n, 'income', 'revenue');
  ok(nrev?.current.kind === 'quarterly' && nrev.priorQuarter?.val > 0 && nrev.yearAgo?.val > 0 && nrev.ttm?.val > nrev.current.val, `NVDA ${nvdaEnd}: revenue columns incomplete`);
  ok(line(n, 'cashflow', 'operatingCashFlow')?.current.kind === 'quarterly', 'NVDA: the quarter\'s operating cash flow is tagged or derived');
  ok(n.quarters.some((r) => !r.derived) && n.quarters.every((r) => !r.derived || r.derived.length), 'a trend row says derived only when something in it is');

  // JPM: a bank prints no gross profit, and nothing crashes.
  const jpmEnd = await latest('0000019617', '10-Q');
  const j = buildStatements(await loadFacts('0000019617'), jpmEnd);
  ok(j && !line(j, 'income', 'grossProfit') && line(j, 'income', 'revenue') && line(j, 'balance', 'totalAssets'), `JPM ${jpmEnd}: expected revenue and assets, no gross profit`);

  // BAC: a bank-style balance sheet has no current assets or liabilities.
  const bacEnd = await latest('0000070858', '10-Q');
  const b = buildStatements(await loadFacts('0000070858'), bacEnd);
  ok(b && !line(b, 'balance', 'currentAssets') && !line(b, 'balance', 'currentLiabilities') && line(b, 'balance', 'totalAssets'), `BAC ${bacEnd}: no current assets expected`);

  const text = statementsContext(a);
  ok(/^Revenue: \$[\d.]+B†/m.test(text) && /TREND — the last 8 quarters/.test(text), 'prompt block carries the derived mark and the trend');
  const count = (st) => st.income.length + st.balance.length + st.cashflow.length;
  console.log(`statements.js OK — AAPL ${aaplEnd} Q4 revenue ${money(rev.val)} (${money(fy.val)} less ${money(nine.val)}), ${count(a)} lines; NVDA ${nvdaEnd} prior quarter ${money(nrev.priorQuarter.val)}; JPM ${count(j)} lines, no gross profit; BAC ${count(b)} lines, no current assets; AAPL block ${text.length} chars`);
}

if (process.argv[1]?.endsWith('statements.js')) demo().catch((e) => { console.error(e.message); process.exit(1); });
