// Which calendar quarter a date means. Shared by the server and the browser.
//
// The app is calendar, not fiscal: the year box on the home page, cacheKey()
// and findFiling() all mean the calendar quarter a period ended in. XBRL and
// Finnhub are fiscal (Apple's December quarter is their fiscal Q1), so nothing
// here reads their quarter labels.

/** YYYY-MM-DD of a Date, in UTC. */
export const isoDay = (d) => d.toISOString().slice(0, 10);

/**
 * The quarter before the one `d` falls in: what a company reporting on `d` is
 * reporting, and the last quarter the market has finished.
 */
export function lastFullQuarter(d = new Date()) {
  const qi = Math.floor(d.getUTCMonth() / 3);      // quarter in progress, 0–3
  const year = qi === 0 ? d.getUTCFullYear() - 1 : d.getUTCFullYear();
  const q = qi === 0 ? 3 : qi - 1;                 // the one before it
  return {
    quarter: `Q${q + 1}`,
    year,
    label: `Q${q + 1} ${year}`,
    from: new Date(Date.UTC(year, q * 3, 1)),
    to: new Date(Date.UTC(year, q * 3 + 3, 0)),    // day 0 of the next quarter
  };
}

/**
 * The quarter the home page offers by default, and the one the cron warms for
 * the Top Five. It lags the calendar by a month more than lastFullQuarter,
 * because a quarter that closed last week has not been filed yet.
 */
export function defaultQuarter(d = new Date()) {
  const m = d.getMonth() + 1, y = d.getFullYear();
  if (m <= 4) return { quarter: 'Q4', year: y - 1 };
  if (m <= 7) return { quarter: 'Q1', year: y };
  if (m <= 10) return { quarter: 'Q2', year: y };
  return { quarter: 'Q3', year: y };
}

/** The calendar quarter before `{ quarter, year }`. */
export function prevQuarter({ quarter, year }) {
  const n = Number(quarter.slice(1));
  return n === 1 ? { quarter: 'Q4', year: year - 1 } : { quarter: `Q${n - 1}`, year };
}

/**
 * The quarters a free Top Five brief may be for, newest first. NVIDIA's
 * October quarter is filed in late November, so for a few weeks a year
 * defaultQuarter() names a quarter that does not exist yet for a company
 * whose fiscal year runs a month behind the calendar. The one before it does.
 */
export const topFiveQuarters = (d = new Date()) => {
  const q = defaultQuarter(d);
  return [q, prevQuarter(q)];
};

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/**
 * The quarter a fiscal period ending on `end` (YYYY-MM-DD) belongs to: round
 * the end month to the nearest quarter end. findFiling() and Hindsight both
 * use it, so a filing and its Hindsight row always carry the same label.
 * January rounds to 0, which is the previous year's Q4.
 */
export function calendarQuarter(end) {
  const m = Number(end.slice(5, 7));
  const qi = Math.round(m / 3);
  return qi === 0
    ? { quarter: 'Q4', year: Number(end.slice(0, 4)) - 1 }
    : { quarter: `Q${qi}`, year: Number(end.slice(0, 4)) };
}

// Monday of the week `offset` weeks from today.
export function weekStart(offset = 0) {
  const d = new Date();
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - day + offset * 7);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

// A Mon–Fri week can straddle a month or a year, and printing only the end
// date's month loses the start of it: 29 June – 3 July read as "29 – 3 July".
// Each part is named only when it differs from the other end.
export function rangeLabel(start, end) {
  const mon = (d) => d.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const sameMonth = sameYear && start.getUTCMonth() === end.getUTCMonth();
  if (sameMonth) return `${start.getUTCDate()} – ${end.getUTCDate()} ${mon(end)} ${end.getUTCFullYear()}`;
  if (sameYear) return `${start.getUTCDate()} ${mon(start)} – ${end.getUTCDate()} ${mon(end)} ${end.getUTCFullYear()}`;
  return `${start.getUTCDate()} ${mon(start)} ${start.getUTCFullYear()} – ${end.getUTCDate()} ${mon(end)} ${end.getUTCFullYear()}`;
}

// The full-year estimate that covers a filing: the earliest fiscal year ending
// on or after the period the brief is about. FMP returns annual estimates
// newest-first, so taking the first row printed a fiscal year five years out
// (FY2031 on a 2026 brief). Rows dated before the period are years already
// reported; with none on or after it, there is no estimate to show.
export function fiscalYearEstimate(rows, periodEnd) {
  if (!Array.isArray(rows) || !periodEnd) return null;
  return rows
    .filter((r) => r?.date && r.date >= periodEnd)
    .sort((a, b) => a.date.localeCompare(b.date))[0] || null;
}
