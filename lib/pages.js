// ── Page metadata, shared by the browser and the Worker ────────────────────
// One table of every view's path, title and description. src/lib/routes.js
// builds its VIEWS from it (document.title on every view switch) and
// worker/seo.js writes the same title, description and canonical into the
// HTML before any script runs. They used to live in two places, and a title
// that differs between the raw HTML and the rendered page files one headline
// with a crawler and shows another to the reader.
//
// No React and no Node built-ins here: the browser bundle and the Worker both
// import this file.

export const SITE = "https://underline.takramer.workers.dev";

// `index: false` marks a page that is only ever about the reader's own data
// (their archive, watchlist, billing). It has nothing for a search engine and
// is sent with a noindex tag and left out of the sitemap.
export const PAGES = {
  home: {
    path: "/",
    title: "Underline — Read the quarter, not the headline",
    description: "A research-desk brief on any US-listed company's quarter, built from that quarter's own SEC filing, in about a minute. Three free a quarter; Pro is $40 a quarter.",
  },
  report: { title: "Brief — Underline" },
  archive: { path: "/archive", title: "Archive — Underline", index: false, description: "The briefs you have generated on Underline." },
  watchlist: { path: "/watchlist", title: "Watchlist — Underline", index: false, description: "The companies you follow on Underline." },
  calendar: {
    path: "/calendar",
    title: "Earnings calendar — Underline",
    description: "Which US-listed companies report earnings this week, day by day and before or after the bell, with a brief built from each filing once it lands.",
  },
  ipo: {
    path: "/ipo",
    title: "IPO filings — Underline",
    description: "The newest S-1 and F-1 registrations on SEC EDGAR, read from the prospectus itself: how much of a headline loss is an accounting mark, what the offer values the company at, and what changed between amendments.",
  },
  method: {
    path: "/method",
    title: "How a brief is built — Underline",
    description: "Where every figure in an Underline brief comes from, what the model writes and what it is not allowed to, the check each brief passes before you see it, and how the grade works.",
  },
  plans: {
    path: "/plans",
    title: "Plans — Underline",
    description: "Free is three earnings briefs a quarter. Pro is 50 a quarter for $40, or $140 a year, with The Setup, six quarters of Hindsight, PDF export and briefs run for your watchlist.",
  },
  billing: { path: "/billing", title: "Billing — Underline", index: false, description: "Your Underline plan and usage." },
  legal: {
    path: "/legal",
    title: "Privacy and terms — Underline",
    description: "What Underline is and is not, the terms of the plans, what data is kept and who processes it, and how to reach a person.",
  },
};

/** Cut text to `max` characters at a word boundary, for a meta description. */
export function clip(text, max = 158) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** The brief's first sentence: its headline, as the brief page shows it. */
export function leadSentence(summary) {
  const s = String(summary || "").trim();
  const m = /^(.+?[.!?])(\s+[A-Z0-9$]|$)/.exec(s);
  return (m ? m[1] : s).trim();
}

/**
 * The title of one brief, in the tab and in search results. Built from the
 * three identifiers alone, so a reader who has the brief and a crawler that
 * was handed the cached copy see the same words.
 */
export function briefTitle(report) {
  if (!report?.ticker) return PAGES.report.title;
  const co = report.company && report.company !== report.ticker ? `${report.company} (${report.ticker})` : report.ticker;
  return `${co} ${report.quarter} ${report.year} earnings brief — Underline`;
}

/** The search snippet for a brief: its own summary, cut to length. */
export function briefDescription(report) {
  if (!report?.summary) return `An earnings brief on ${report?.ticker || "a US-listed company"}'s quarter, built from its SEC filing.`;
  return clip(report.summary);
}

// The order the pipeline writes the Key Financials table in (getFinancials()
// in api/generate-report.js). A brief that has been through Postgres comes
// back in JSONB key order (shortest key first), which put EPS, free cash flow
// and cash ahead of revenue on every brief read from the archive. Every list
// of figures goes through this, never Object.values() on its own.
export const FIN_ORDER = ["revenue", "grossMargin", "opMargin", "eps", "cash", "fcf"];
export function finFigures(report) {
  const fin = report?.financials || {};
  const rank = (k) => { const i = FIN_ORDER.indexOf(k); return i < 0 ? FIN_ORDER.length : i; };
  return Object.keys(fin)
    .filter((k) => fin[k] && fin[k].label)
    .sort((a, b) => rank(a) - rank(b))
    // Briefs saved before Nov 2026 print a loss as "$-1.27"; show it as "-$1.27".
    .map((k) => (/^\$-/.test(fin[k].value || '') ? { ...fin[k], value: `-$${fin[k].value.slice(2)}` } : fin[k]));
}
