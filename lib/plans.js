// What each plan gets and what it costs, shared by the server and the browser.
// The server enforces these; the pages describe them. Both read this file, so a
// price or a cap changes in one place.
//
// The brief caps can still be raised per deployment with env vars (see
// lib/ratelimit.js); the server then reports its real cap on /api/billing and
// the app shows that number instead of the default here.

export const PLANS = {
  // archive: how many the archive page lists. The server keeps KEEP_REPORTS for
  // everyone, so a downgrade never deletes briefs someone already generated.
  // Brief caps are set by cost: a new brief costs ~$0.57 (Fable 5.2, medium
  // effort, Nov 2026). 50 Pro briefs is ~$28.50, under the ~$34 a quarter Pro
  // nets on the yearly price after Stripe. A cached brief costs nothing.
  free: { briefs: 3, watch: 10, archive: 20 },
  pro: { briefs: 50, watch: Infinity, archive: 200 },
};

/** Briefs a visitor with no account can generate, ever (per IP, 30 days). */
export const ANON_BRIEFS = 1;

export const KEEP_REPORTS = PLANS.pro.archive;

/** Pro, in whole US dollars, before tax. */
export const PRICE = { quarter: 40, year: 140 };
export const YEARLY_SAVING = PRICE.quarter * 4 - PRICE.year;

// The auto-renewal disclosure. ROSCA (15 U.S.C. 8403) and California's
// auto-renewal law (B&P 17602) want price, interval, auto-renewal and how to
// cancel next to the button that takes consent. The plans page prints it at
// Go Pro and Stripe Checkout prints it above Subscribe (api/billing.js
// custom_text). Stripe keeps each Checkout session: the record of what was
// shown, to whom, and when.
export const renewalTerms = (cycle) => {
  const year = cycle === "year";
  return `Pro is $${year ? PRICE.year : PRICE.quarter} ${year ? "a year" : "every three months"}, plus any tax, ` +
    `and renews automatically ${year ? "each year" : "every three months"} until you cancel. ` +
    "Cancel any time from Billing and usage. You keep Pro until the end of the period you paid for.";
};

// EDGAR's XBRL does not usefully reach back before 2009.
export const FIRST_YEAR = 2009;
export const lastYear = () => new Date().getFullYear() + 1;
export const yearOk = (y) => Number.isInteger(y) && y >= FIRST_YEAR && y <= lastYear();

// Class shares carry a dot or a dash (BRK.B, BF-B).
export const TICKER_RE = /^[A-Z][A-Z.-]{0,6}$/;
/** What a ticker input keeps of what was typed. */
export const cleanTicker = (v) => String(v || '').toUpperCase().replace(/[^A-Z.-]/g, '').slice(0, 7);
