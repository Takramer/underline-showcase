// Decimal rounding for every figure a reader sees.
//
// Number.prototype.toFixed rounds the binary value, not the decimal one.
// NVDA's Q1 2026 revenue is 81,615,000,000; 81615000000 / 1e9 is stored as
// 81.61499999…, so (81.615).toFixed(2) prints "81.61" and the brief disagreed
// with the filing's own half-up "81.62". fixed() rounds the decimal the reader
// sees, half away from zero, and returns the same string shape as toFixed.

export function fixed(x, d = 0) {
  const n = Number(x);
  if (!Number.isFinite(n)) return n.toFixed(d);
  const s = String(Math.abs(n));
  // ponytail: exponent-form inputs (1e-7, 1e21) are far from any money figure; toFixed is fine there
  if (s.includes('e')) return n.toFixed(d);
  const r = Math.round(Number(`${s}e${d}`));
  return (Math.sign(n) * Number(`${r}e-${d}`)).toFixed(d);
}

// A dollar figure in the unit that suits it. Millions keep a decimal: billions
// to two places printed Peloton's $12.6M as "$0.01B", a 10x error bar on most
// line items. The sign goes before the "$" — "$-12.6M" is invisible to the
// verifier's money pattern. Null in, null out.
export function money(n) {
  if (n == null) return null;
  const v = Number(n);
  const sign = v < 0 ? '-' : '';
  const a = Math.abs(v);
  // Past a thousand billions it is trillions: a market value read "$1669.49B".
  // The line sits where billions would round to 1000.00, so nothing prints that.
  if (a >= 999.995e9) return `${sign}$${fixed(a / 1e12, 2)}T`;
  if (a >= 1e9) return `${sign}$${fixed(a / 1e9, 2)}B`;
  if (a >= 1e6) return `${sign}$${fixed(a / 1e6, 1)}M`;
  return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
}

/** Revenue at a glance: billions to two places, else whole millions. */
export const revenue = (n) => (n == null ? null : `${n < 0 ? '-' : ''}$${Math.abs(n) >= 1e9 ? `${fixed(Math.abs(n) / 1e9, 2)}B` : `${fixed(Math.abs(n) / 1e6, 0)}M`}`);

/** EPS with a true minus: "−$0.42", not "$-0.42". */
export const eps = (n) => (n == null ? null : `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`);

/** A guided or actual figure: revenue in billions, a margin as a percent. */
export const guideValue = (concept, v) => (concept === 'revenue' ? `$${fixed(v / 1e9, 2)}B` : `${(v * 100).toFixed(1)}%`);

/** The SEC penny-stock line. A missing price is not one: a failed quote must not hide a company. */
export const isPenny = (price) => typeof price === 'number' && price > 0 && price < 5;

function demo() {
  const ok = (c, m) => { if (!c) throw new Error(m); };
  ok((81615000000 / 1e9).toFixed(2) === '81.61', 'the bug this file exists for is still how toFixed behaves');
  ok(fixed(81615000000 / 1e9, 2) === '81.62', 'NVDA Q1 2026 revenue rounds half-up to $81.62B');
  ok(fixed(-81615000000 / 1e9, 2) === '-81.62', 'negatives round away from zero');
  ok(fixed(1.005, 2) === '1.01', '1.005 is 1.00499… in binary');
  ok(fixed(12.6, 1) === '12.6' && fixed(48.594, 2) === '48.59', 'ordinary values unchanged');
  ok(fixed(2.5) === '3' && fixed(0, 2) === '0.00', 'integers and zero');
  ok(fixed(NaN, 2) === 'NaN', 'non-finite passes through');
  ok(money(-12_600_000) === '-$12.6M' && money(81615000000) === '$81.62B' && money(null) === null, 'money picks the unit and puts the sign first');
  ok(money(1669.49e9) === '$1.67T' && money(-4.8e12) === '-$4.80T', 'a thousand billions and up read in trillions');
  ok(money(999.99e9) === '$999.99B' && money(999.996e9) === '$1.00T' && money(1e12) === '$1.00T', 'no figure prints as 1000.00B');
  ok(money(1e9) === '$1.00B' && money(999.9e6) === '$999.9M', 'the M/B line is unchanged');
  ok(eps(-0.42) === '−$0.42', 'eps uses a true minus');
  ok(isPenny(4.99) && !isPenny(5) && !isPenny(0) && !isPenny(null), 'penny line is under $5 and needs a price');
  console.log('money.js OK — decimal half-up rounding, NVDA $81.62B, trillions past 1,000B');
}

// Imported by the browser too (ReportView, CalendarView), where `process` does not exist.
if (typeof process !== 'undefined' && process.argv?.[1]?.endsWith('money.js')) demo();
