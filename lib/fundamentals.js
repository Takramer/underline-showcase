// Fundamentals: valuation multiples and balance-sheet ratios, measured.
//
// Every input is the filer's own XBRL fact (the same companyfacts payload the
// brief already loaded) plus ONE number from outside the filing: the closing
// price on the day the filing went to the SEC. That date is fixed, so a cached
// brief keeps telling the truth a year later — "P/E 31x at the close on the
// day the 10-Q was filed" stays true; "P/E 31x" would rot by morning.
//
// Not in the prompt, on purpose. A multiple next to a grade reads as "cheap" or
// "expensive", which is a call on the stock, and the brief grades the quarter.
// Same reason the price reaction is kept out (CLAUDE.md, lib/reaction.js).
//
// ⚠️ WACC is deliberately absent. Every input to it except the risk-free rate
// and the capital structure is a modelling choice — beta (which index, which
// window), the equity risk premium (4–6% depending on whose survey), the cost
// of debt. Two careful analysts land at 7% and 10% for the same company. Next
// to measured figures it would borrow their authority without earning it.
//
// Rules that are easy to get wrong:
//   - A multiple needs a twelve-month denominator. One quarter's revenue under
//     a P/S label is 4x off. `trailing()` in edgarfacts.js builds it from facts
//     the filer printed, or returns null.
//   - Negative earnings or equity give "n/m", never a negative multiple.
//   - Multi-class filers print no single share count (Alphabet). Diluted
//     weighted-average shares stand in and the row says so. Where classes trade
//     at very different prices (BRK.A / BRK.B) no share count fits the quote, so
//     a class-suffixed ticker without a cover count gets no price-based rows.
//   - Banks have no current assets or current liabilities, and their debt is
//     their raw material, so EV and the current ratio drop out for them.

import { pickFirst, trailing } from './edgarfacts.js';
import { fixed, money } from './money.js';
import { DAY, isoDay } from './quarters.js';

const fmtDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** Yahoo close on `day`, or the last trading day before it. { close, date } or null. */
export async function closeOn(ticker, day) {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(at)) return null;
  const p1 = Math.floor((at - 8 * DAY) / 1000);
  const p2 = Math.floor((at + DAY) / 1000);
  const sym = encodeURIComponent(ticker.replace(/\./g, '-'));
  const r = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${sym}?interval=1d&period1=${p1}&period2=${p2}`,
    { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) },
  ).catch(() => null);
  if (!r?.ok) return null;
  const res = (await r.json().catch(() => null))?.chart?.result?.[0];
  const ts = res?.timestamp || [];
  const close = res?.indicators?.quote?.[0]?.close || [];
  const days = ts.map((t, i) => ({ date: isoDay(new Date(t * 1000)), close: close[i] }))
    .filter((d) => d.close != null && d.date <= day);
  const last = days.at(-1);
  return last ? { close: Math.round(last.close * 100) / 100, date: last.date } : null;
}

const x = (v) => `${fixed(v, 1)}x`;
const pct = (v) => `${fixed(v * 100, 1)}%`;
const shares = (n) => (n >= 1e9 ? `${fixed(n / 1e9, 2)}B` : `${fixed(n / 1e6, 1)}M`);

/**
 * Pure: the section from facts already loaded and one quote.
 * @param loaded  loadFacts() result
 * @param date    period end of the filing, 'YYYY-MM-DD'
 * @param quote   closeOn() result or null
 * @param ticker  for the share-class guard
 */
export function buildFundamentals(loaded, date, quote, ticker = '') {
  const inst = (k) => pickFirst(loaded[k] || [], date, 'instant', 20);
  const rev = trailing(loaded.revenue, date);
  const net = trailing(loaded.net, date);
  const epsT = trailing(loaded.eps, date);
  const ocf = trailing(loaded.ocf, date);
  const capex = trailing(loaded.capex, date);
  const revYearAgo = rev ? trailing(loaded.revenue, new Date(new Date(rev.end).getTime() - 365 * DAY).toISOString().slice(0, 10)) : null;

  const equity = inst('equity');
  const cash = inst('cash');
  const ca = inst('assetsCurrent');
  const cl = inst('liabilitiesCurrent');
  // Bank test: a classified balance sheet has current assets. JPMorgan does not.
  const classified = !!(ca && cl);
  const debtAll = inst('debtTotal');
  const debtNc = inst('debtNoncurrent');
  const debtCur = inst('debtCurrent');
  const debt = debtAll ? debtAll.val : debtNc ? debtNc.val + (debtCur?.val || 0) : null;

  // Share count: the cover if printed, else the quarter's diluted average.
  const cover = pickFirst(loaded.sharesOutstanding || [], date, 'instant', 95);
  const diluted = pickFirst(loaded.dilutedShares || [], date, 'quarterly');
  const sh = cover ? { val: cover.val, basis: `cover of the filing, ${fmtDate(cover.end)}` }
    : diluted ? { val: diluted.val, basis: 'diluted weighted average for the quarter (no single count on the cover)' }
    : null;
  const classSuffix = /[.-][A-Z]$/.test(ticker);
  const priced = !!(quote && sh && !(classSuffix && !cover));
  const mcap = priced ? quote.close * sh.val : null;

  const rows = { valuation: [], quality: [] };
  const add = (group, label, value, basis) => rows[group].push({ label, value, basis });
  const nm = 'n/m';

  if (priced) {
    add('valuation', 'Market value', money(mcap), `${shares(sh.val)} shares × $${quote.close.toFixed(2)}; shares from the ${sh.basis}`);
    const pe = epsT && epsT.val ? quote.close / epsT.val : net && net.val ? mcap / net.val : null;
    if (pe != null) {
      add('valuation', 'Price / earnings', pe > 0 ? x(pe) : nm,
        pe > 0
          ? (epsT ? `price ÷ diluted EPS of $${epsT.val.toFixed(2)}, ${epsT.how}` : `market value ÷ net income of ${money(net.val)}, ${net.how}`)
          : `a net loss over the ${(epsT || net).how}; a multiple of a loss means nothing`);
    }
    if (rev?.val > 0) add('valuation', 'Price / sales', x(mcap / rev.val), `market value ÷ revenue of ${money(rev.val)}, ${rev.how}`);
    if (equity) add('valuation', 'Price / book', equity.val > 0 ? x(mcap / equity.val) : nm,
      equity.val > 0 ? `market value ÷ shareholders' equity of ${money(equity.val)}` : 'shareholders\' equity is negative');
    if (classified && debt != null && cash && rev?.val > 0) {
      const ev = mcap + debt - cash.val;
      add('valuation', 'EV / sales', x(ev / rev.val), `enterprise value ${money(ev)} (market value + ${money(debt)} debt − ${money(cash.val)} cash) ÷ revenue`);
    }
    if (ocf && capex && ocf.end === capex.end) {
      const fcf = ocf.val - capex.val;
      add('valuation', 'Free cash flow yield', pct(fcf / mcap), `free cash flow of ${money(fcf)}, ${ocf.how}, ÷ market value`);
    }
  }

  if (rev?.val > 0) {
    const growth = revYearAgo?.val > 0 ? ` · ${rev.val >= revYearAgo.val ? '+' : ''}${fixed((rev.val / revYearAgo.val - 1) * 100, 1)}% on the twelve months before` : '';
    add('quality', 'Revenue', money(rev.val), `${rev.how}${growth}`);
  }
  if (net && rev?.val > 0 && net.end === rev.end) add('quality', 'Net margin', pct(net.val / rev.val), `net income ÷ revenue, ${net.how}`);
  if (net && equity) add('quality', 'Return on equity', equity.val > 0 ? pct(net.val / equity.val) : nm,
    equity.val > 0 ? `net income, ${net.how}, ÷ ending shareholders' equity` : 'shareholders\' equity is negative');
  if (classified && debt != null && equity) add('quality', 'Debt / equity', equity.val > 0 ? x(debt / equity.val) : nm,
    equity.val > 0 ? `${money(debt)} of debt ÷ ${money(equity.val)} of equity` : 'shareholders\' equity is negative');
  if (classified) add('quality', 'Current ratio', x(ca.val / cl.val), `current assets ${money(ca.val)} ÷ current liabilities ${money(cl.val)}`);

  if (!rows.valuation.length && !rows.quality.length) return null;
  return {
    asOf: quote && priced ? { close: quote.close, date: quote.date } : null,
    // Why there are no multiples, when there are none. Said, not left blank.
    unpriced: priced ? null : !quote ? 'No closing price was available for the filing date.'
      : !sh ? 'The filing carries no share count to price.'
      : 'This share class trades at a different price from the others, so no single share count fits the quote.',
    periodEnd: date,
    ...rows,
  };
}

/** Fetch the one quote and build. Null when nothing could be measured. */
export async function getFundamentals(loaded, ticker, filing) {
  const quote = await closeOn(ticker, filing.filed || filing.date).catch(() => null);
  return buildFundamentals(loaded, filing.date, quote, ticker);
}

// ─── Self-check: live EDGAR + Yahoo ──────────────────────────────────────────
export async function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  const { loadFacts } = await import('./edgarfacts.js');

  // Intel Q3 2025. Its last four quarters net out to a sliver of GAAP profit
  // (Q3 2025 carried one-off gains), so the P/E is real and enormous — the
  // honest reading. The check is that the multiple is the stated division.
  // The quotes here are fixed test prices, not history.
  const intc = await loadFacts('0000050863');
  const f = buildFundamentals(intc, '2025-09-27', { close: 38, date: '2025-10-31' }, 'INTC');
  const row = (g, l) => f[g].find((r) => r.label === l);
  const rev = row('quality', 'Revenue');
  ok(rev && /last four quarters/.test(rev.basis) && rev.value.startsWith('$53.'), `INTC TTM revenue: ${rev?.value}`);
  ok(row('valuation', 'Price / earnings')?.value === '633.3x', `INTC P/E: ${row('valuation', 'Price / earnings')?.value}`);
  ok(!row('valuation', 'Current ratio') && row('quality', 'Current ratio'), 'current ratio belongs in quality');

  // A loss over the trailing year is n/m, never a negative multiple (Peloton).
  const pton = buildFundamentals(await loadFacts('0001639825'), '2024-06-30', { close: 4, date: '2024-08-22' }, 'PTON');
  ok(pton.valuation.find((r) => r.label === 'Price / earnings')?.value === 'n/m', 'PTON loss should read n/m');

  // JPMorgan: no classified balance sheet, so no EV and no current ratio.
  const jpm = buildFundamentals(await loadFacts('0000019617'), '2025-09-30', { close: 300, date: '2025-11-04' }, 'JPM');
  ok(!jpm.valuation.some((r) => r.label === 'EV / sales') && !jpm.quality.some((r) => r.label === 'Current ratio'), 'bank got EV or a current ratio');

  // Alphabet: no cover count, so diluted shares stand in and the basis says so.
  const googFacts = await loadFacts('0001652044');
  const goog = buildFundamentals(googFacts, '2025-09-30', { close: 280, date: '2025-10-30' }, 'GOOGL');
  ok(/diluted weighted average/.test(goog.valuation[0]?.basis || ''), 'GOOGL share basis should name the fallback');

  // Class-suffixed ticker with no cover count: refuse rather than misprice.
  const brk = buildFundamentals({ ...googFacts, sharesOutstanding: [] }, '2025-09-30', { close: 480, date: '2025-10-30' }, 'BRK.B');
  ok(brk.valuation.length === 0 && /different price/.test(brk.unpriced), 'class-suffix guard did not fire');

  // A live quote, end to end. Some sandboxes cannot reach Yahoo; that is
  // reported as a skip, never as a pass.
  const live = await closeOn('NVDA', '2025-11-19');
  if (live) ok(live.close > 50 && live.date <= '2025-11-19', `NVDA close: ${JSON.stringify(live)}`);

  console.log(`fundamentals.js OK — INTC P/E ${row('valuation', 'Price / earnings').value} on TTM EPS; PTON n/m on a loss; JPM no EV; GOOGL on diluted shares; ${live ? `NVDA close $${live.close} on ${live.date}` : 'live quote SKIPPED (Yahoo unreachable here)'}`);
}

if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('fundamentals.js')) demo();
