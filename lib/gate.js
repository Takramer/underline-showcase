// Strips the paid sections from a brief before it leaves the server.
//
// Not hidden in CSS — a free reader would get them for nothing by opening the
// network tab. The cache always stores the FULL report, so a Pro reader is
// never served a stripped copy that a free reader happened to generate first;
// this runs on the way out, on both the cache-hit and fresh paths.
//
// Hindsight is trimmed, not dropped. The plans page sells free as "current
// quarter only" and Pro as "six quarters", so the free copy keeps the last row
// — the quarter this brief is actually about — and loses the history in front
// of it. buildHindsight returns oldest-first, so that is slice(-1).
//
// Its own file so api/reports.js can gate history without loading the
// generation module and its SDK.
//
// Any new PAID field must be added here, and gateReport must stay a copy,
// never a mutation — the cached brief object is shared across requests.
export function gateReport(report, full) {
  if (full) return report;
  // Current-quarter bridge, ceilings, and this quarter's claims stay. The
  // four-quarter bridge and the settled record are the Pro history, same
  // cut as hindsight. Copy, never mutate — the cache is shared.
  let desk = report.desk;
  if (desk) {
    const { settled, ...rest } = desk;
    desk = {
      ...rest,
      bridge: Array.isArray(desk.bridge) && desk.bridge.length ? desk.bridge.slice(-1) : desk.bridge,
    };
  }
  // Statements: free keeps this period and the year-ago column; the prior
  // quarter, the trailing twelve months and the eight-quarter trend are Pro.
  // `statements.locked` says how much is behind the line (counts, never
  // figures), as gateReading's `locked` does, so the page can say what Pro adds.
  const st = report.statements;
  let statements = st;
  if (st) {
    const open = (lines) => (lines || []).map(({ priorQuarter, ttm, ...rest }) => rest);
    const all = [...(st.income || []), ...(st.balance || []), ...(st.cashflow || [])];
    statements = {
      ...st,
      income: open(st.income), balance: open(st.balance), cashflow: open(st.cashflow), quarters: [],
      locked: {
        priorQuarter: all.filter((l) => l.priorQuarter).length,
        ttm: all.filter((l) => l.ttm).length,
        quarters: st.quarters?.length || 0,
      },
    };
  }
  // `gated` travels with the copy into the archive, so a reader who later goes
  // Pro is told this brief was trimmed and offered a rebuild, rather than
  // seeing one Hindsight row and reading it as the company's whole history.
  return {
    ...report,
    gated: true,
    theSetup: null,
    hindsight: report.hindsight?.length ? report.hindsight.slice(-1) : report.hindsight,
    desk,
    statements,
  };
}

// The S-1 reader's line. Free reads the bridge — how much of the headline loss
// is a mark rather than a payment — and the quarterly run, which is the part
// worth sharing. The capitalization table, the obligations calendar, the
// decoder and the amendment redline are Pro, and a free reader is told how
// much is behind the line (counts and headings, never the content).
// Same rule as above: a copy, never a mutation — the cached reading is shared.
export function gateReading(reading, pro) {
  if (pro) return reading;
  const { capital, obligations, decoder, redline, ...open } = reading;
  return {
    ...open,
    gated: true,
    capital: null,
    obligations: null,
    decoder: [],
    redline: null,
    locked: {
      capital: !!capital,
      obligations: !!obligations,
      decoder: (decoder || []).map((d) => d.label),
      redline: redline ? {
        revised: redline.revisedCount, rolled: redline.rolledCount,
        riskAdded: redline.risk?.addedCount ?? null, riskRemoved: redline.risk?.removedCount ?? null,
      } : null,
    },
  };
}
