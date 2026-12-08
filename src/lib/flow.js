// The model behind the brief's flow diagram, and the headline split.
//
// The diagram draws where a quarter's revenue went. It uses only what a brief
// already states: revenue and segment revenue in dollars, and the two reported
// margins. Everything else is one subtraction between reported ratios (cost of
// revenue = 100 − gross margin; operating costs = gross margin − operating
// margin), so it is drawn in percent of revenue, never as a dollar figure the
// filing did not print. When a brief lacks a piece, the diagram loses that
// stage or does not draw at all; it never fills a gap.
//
// Self-check: node src/lib/flow.js

const SCALE = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };

/** "$28.05B" → 28050000000. "−$1.2M" and "($1.2M)" are negative. Else null. */
export function usd(text) {
  const m = /^\s*([(−-]?)\s*\$\s*([\d,]*\.?\d+)\s*([KMBT])?\s*\)?\s*$/i.exec(String(text ?? ""));
  if (!m) return null;
  const n = parseFloat(m[2].replace(/,/g, "")) * (SCALE[(m[3] || "").toUpperCase()] || 1);
  return m[1] ? -n : n;
}

/** "19.6%" → 19.6. "−3.2%" → −3.2. Else null. */
export function pct(text) {
  const m = /^\s*([−-]?)\s*(\d+\.?\d*)\s*%\s*$/.exec(String(text ?? ""));
  if (!m) return null;
  return (m[1] ? -1 : 1) * parseFloat(m[2]);
}

const r1 = (n) => Math.round(n * 10) / 10;

/** A typed hyphen before a figure becomes a true minus: "-3.7% YoY" → "−3.7% YoY". Dates and ranges are left alone. */
export const minus = (s) => (typeof s === "string" ? s.replace(/(^|[\s(])-(?=[$\d.])/g, "$1−") : s);

/**
 * { revenue, revenueLabel, revenuePeriod, revenueChange, segments[], grossMargin, cost,
 *   opMargin, opCosts, opShare } or null when there is no revenue to draw.
 * `segments` is empty unless every segment parses and they sum to within 3%
 * of revenue (a partial list drawn to scale would misstate each share).
 * `grossMargin` is null for filers that report none (banks); `opMargin` is
 * null when it is missing or the company lost money at the operating line,
 * and `loss` is then the operating loss as a share of revenue.
 */
export function flowModel(report) {
  const fin = report?.financials || {};
  const revenue = usd(fin.revenue?.value);
  if (!(revenue > 0)) return null;

  const segs = (Array.isArray(report.segmentHighlights) ? report.segmentHighlights : []).map((s) => ({
    name: String(s.name || "").replace(/\s+revenues?$/i, ""),
    value: usd(s.value), label: s.value, change: typeof s.change === "string" ? minus(s.change) : "", down: s.positive === false,
  }));
  const sum = segs.reduce((a, s) => a + (s.value > 0 ? s.value : NaN), 0);
  const segments = segs.length > 1 && Math.abs(sum - revenue) / revenue <= 0.03 ? segs : [];

  const gm = pct(fin.grossMargin?.value);
  const om = pct(fin.opMargin?.value);
  const grossMargin = gm != null && gm > 0 && gm < 100 ? gm : null;
  const split = grossMargin != null && om != null && om > 0 && om < grossMargin;

  return {
    revenue, revenueLabel: fin.revenue.value, revenuePeriod: typeof fin.revenue.note === "string" ? fin.revenue.note : "", revenueChange: typeof fin.revenue.change === "string" ? minus(fin.revenue.change) : "",
    segments,
    grossMargin, cost: grossMargin == null ? null : r1(100 - grossMargin),
    opMargin: split ? om : null,
    opCosts: split ? r1(grossMargin - om) : null,
    opShare: split ? Math.round(((grossMargin - om) / grossMargin) * 100) : null,
    loss: om != null && om < 0 ? r1(-om) : null,
  };
}

const ABBR = /(?:\b(?:Inc|Corp|Co|Ltd|Cos|vs|No|St|Jr|Sr|U\.S|U\.K|L\.P)|\b[A-Z])\.$/;

/**
 * Split a summary into its first sentence and the rest, so the first can be
 * set as the page's headline. Returns { head: null, rest: text } when the
 * first sentence is too long to set large or cannot be found: the words are
 * the model's, so the choice is to show them whole or not promote them.
 */
export function splitLead(text, max = 120) {
  const t = String(text || "").trim();
  const re = /[.!?](?=\s+["“$(]?[A-Z0-9])/g;
  let m;
  while ((m = re.exec(t))) {
    const head = t.slice(0, m.index + 1);
    if (ABBR.test(head)) continue;
    if (head.length > max) break;
    return { head, rest: t.slice(m.index + 1).trim() };
  }
  return { head: null, rest: t };
}

/**
 * A brief's headline for a card: its own, else its first sentence, else the
 * summary cut at a word with an ellipsis. Never cut mid-word: "Revenu" on the
 * home page read as a typo in a product that sells precision.
 */
export function headlineOf(report, max = 80) {
  if (report?.headline) return report.headline;
  const { head, rest } = splitLead(report?.summary, max);
  if (head) return head;
  if (rest.length <= max) return rest;
  const cut = rest.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,;:]+$/, "")}…`;
}

function demo() {
  const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  eq(usd("$28.05B"), 28050000000, "billions");
  eq(usd("−$1.2M"), -1200000, "unicode minus");
  eq(usd("($4,500)"), -4500, "parentheses");
  eq(usd("N/A"), null, "not money");
  eq(pct("19.6%"), 19.6, "percent");
  eq(pct("−3.2%"), -3.2, "negative percent");
  eq(pct("3.2 pts"), null, "points are not a percent");
  eq([minus("-0.2% YoY"), minus("from -$1.2M"), minus("2026-06-26 – 2026-09-26"), minus("+3%"), minus(null)], ["−0.2% YoY", "from −$1.2M", "2026-06-26 – 2026-09-26", "+3%", null], "a hyphen before a figure is a minus; dates keep theirs");

  // The diagram labels revenue with the brief's own period: Apple's Q3 brief
  // is a 10-K and its revenue is twelve months, not three.
  eq(flowModel({ financials: { revenue: { value: "$478.83B", note: "twelve months" } } }).revenuePeriod, "twelve months", "period from the brief");
  eq(flowModel({ financials: { revenue: { value: "$1B" } } }).revenuePeriod, "", "no period, no claim");

  const tsla = {
    financials: { revenue: { value: "$28.05B", change: "-0.2% YoY" }, grossMargin: { value: "19.6%" }, opMargin: { value: "2.6%" } },
    segmentHighlights: [
      { name: "Total automotive revenues", value: "$20.56B", change: "-3.0% YoY", positive: false },
      { name: "Services and other revenue", value: "$4.61B", change: "+32.5% YoY", positive: true },
      { name: "Energy generation and storage revenue", value: "$2.88B", change: "-15.6% YoY", positive: false },
    ],
  };
  const m = flowModel(tsla);
  eq([m.cost, m.opCosts, m.opMargin, m.opShare], [80.4, 17, 2.6, 87], "margins subtract exactly");
  eq(m.segments.map((s) => s.name), ["Total automotive", "Services and other", "Energy generation and storage"], "segment names");

  // Segments that do not add up to revenue are not drawn to scale.
  eq(flowModel({ ...tsla, segmentHighlights: tsla.segmentHighlights.slice(0, 2) }).segments, [], "partial segments dropped");
  // A bank: no gross margin, so no split at all, but revenue still draws.
  const bank = flowModel({ financials: { revenue: { value: "$46.4B" }, grossMargin: { value: "N/A" }, opMargin: { value: "38.0%" } }, segmentHighlights: [] });
  eq([bank.grossMargin, bank.opMargin, bank.opCosts], [null, null, null], "no gross margin, no split");
  // An operating loss: gross profit draws, the last split does not.
  const loss = flowModel({ financials: { revenue: { value: "$600M" }, grossMargin: { value: "48.0%" }, opMargin: { value: "−12.5%" } } });
  eq([loss.grossMargin, loss.opMargin, loss.loss], [48, null, 12.5], "loss");
  eq(flowModel({ financials: { revenue: { value: "N/A" } } }), null, "no revenue, no diagram");
  eq(flowModel({}), null, "empty report");

  eq(splitLead("Spending consumed most of gross profit. Revenue was $28.05B, down 0.2%."), { head: "Spending consumed most of gross profit.", rest: "Revenue was $28.05B, down 0.2%." }, "plain split");
  eq(splitLead("Tesla, Inc. grew revenue 3.0% to $28.05B. Margins fell.").head, "Tesla, Inc. grew revenue 3.0% to $28.05B.", "abbreviation and decimals");
  eq(splitLead("One sentence only.").head, null, "nothing to split");
  eq(splitLead(`${"A very long opening clause ".repeat(6)}ends here. Next.`).head, null, "too long to set as a headline");
  eq(headlineOf({ headline: "Own headline", summary: "Ignored. Yes." }), "Own headline", "a brief's own headline wins");
  eq(headlineOf({ summary: "Spending consumed most of gross profit. Revenue was flat." }, 60), "Spending consumed most of gross profit.", "first sentence");
  eq(headlineOf({ summary: "Revenue and margins and cash all moved in ways that take a while to say here. Next." }, 30), "Revenue and margins and cash…", "cut at a word, never inside one");
  eq(headlineOf({}), "", "no summary");
  console.log("flow: money and percent parse, margins subtract, partial data drops a stage, headlines split");
}

if (typeof process !== "undefined" && process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) demo();
