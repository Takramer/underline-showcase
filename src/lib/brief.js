// The model behind the brief's Glance, and the reader for `report.statements`.
//
// Two sources for one picture. A brief that carries measured statements
// (`report.statements`, from lib/statements.js) draws from them. Every brief
// cached before that field existed draws from `report.financials`, where a
// year-ago figure is known only through the printed change: the bar is drawn
// to that scale and its label carries only what the brief prints.
//
// Nothing here invents a number. A piece that is missing drops its row, its
// segment or its whole block.
//
// Self-check: node src/lib/brief.js

import { usd, pct, minus, flowModel, splitLead } from "./flow.js";
import { money, eps as epsText, fixed } from "../../lib/money.js";

// ── statements ──────────────────────────────────────────────────────────────
// Expected (B1-backend.md §1): statements.{income, balance, cashflow} are lists
// of lines { key, label, current, yearAgo, prior, ttm }, each cell
// { val, periodLabel, end, derived? }; statements.quarters is up to eight rows,
// oldest first; statements.locked counts what the free copy left out.
// ponytail: the alias lists below cover the spellings the ticket leaves open;
// trim them to the real ones once lib/statements.js has shipped.
const CELL = { cur: ["current", "cur", "now"], ya: ["yearAgo", "priorYear", "ya"], prior: ["prior", "priorQuarter", "pq"], ttm: ["ttm", "twelveMonths", "trailing"] };
const cell = (line, names) => {
  for (const n of names) {
    const c = line?.[n];
    if (c && c.val != null && Number.isFinite(Number(c.val))) return { ...c, val: Number(c.val) };
  }
  return null;
};

export function readStatements(report) {
  const st = report?.statements;
  if (!st || typeof st !== "object") return null;
  const group = (...names) => (names.map((n) => st[n]).find(Array.isArray) || [])
    .map((l) => ({ key: String(l?.key || ""), label: l?.label || l?.key, cur: cell(l, CELL.cur), ya: cell(l, CELL.ya), prior: cell(l, CELL.prior), ttm: cell(l, CELL.ttm) }))
    .filter((l) => l.key && l.cur);
  const out = {
    income: group("income", "incomeStatement"),
    balance: group("balance", "balanceSheet"),
    cash: group("cashflow", "cashFlow", "cash"),
    quarters: Array.isArray(st.quarters) ? st.quarters.filter((q) => q && typeof q === "object") : [],
    locked: st.locked && typeof st.locked === "object" ? st.locked : null,
  };
  return out.income.length || out.balance.length || out.cash.length ? out : null;
}

const K = {
  revenue: /^(revenues?|netSales|sales)$/i, cost: /^cost/i, gross: /^gross/i,
  rd: /^(rd|rnd|research)/i, sga: /^(sga|selling)/i,
  opInc: /^(operatingIncome|opIncome)$/i, net: /^netIncome/i, eps: /^(epsDiluted|dilutedEps)$/i,
  ocf: /^(operatingCashFlow|ocf|cashFromOperations)$/i, capex: /^cap(ex|ital)/i, fcf: /^(fcf|freeCashFlow)$/i,
  buybacks: /buyback|repurchase/i, dividends: /dividend/i, acquisitions: /acqui/i, cashBal: /^cash/i,
};
const find = (rows, re) => rows.find((l) => re.test(l.key)) || null;

// ── small formats ───────────────────────────────────────────────────────────
const r1 = (n) => Math.round(n * 10) / 10;
const sign = (n, unit) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${fixed(Math.abs(n), 1)}${unit}`;
export const dollarsText = (n) => minus(money(n));
/** "+11.7%" from two figures; null across a sign change, where a percent means nothing. */
export const growth = (now, ago) => (now != null && ago > 0 && now >= 0 ? sign(r1((now / ago - 1) * 100), "%") : null);
const yoyOf = (s) => { const m = /([+−-]?)\s*(\d+(?:\.\d+)?)\s*%/.exec(String(s ?? "")); return m ? (m[1] && m[1] !== "+" ? -1 : 1) * Number(m[2]) : null; };
const ptsOf = (s) => { const m = /([+−-]?)\s*(\d+(?:\.\d+)?)\s*pts/.exec(String(s ?? "")); return m ? (m[1] && m[1] !== "+" ? -1 : 1) * Number(m[2]) : null; };
const fromOf = (s) => { const m = /^from\s+(.+)$/i.exec(String(s ?? "").trim()); return m ? usd(m[1]) : null; };
const day = (d) => {
  const t = d ? new Date(`${d}T12:00:00Z`) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
};
/** "three months" + the filing's period end → "three months to Sep 26, 2026". */
export function periodWords(note, end) {
  const n = String(note || "").trim();
  if (!n) return "";
  return /months?$/i.test(n) && day(end) ? `${n} to ${day(end)}` : n;
}
/** A period without how it was reached: "(full year less nine months)" is a method, not a different span. */
export const spanOf = (p) => String(p || "").replace(/\s*\(.*\)$/, "");
/**
 * Does a now-against-a-year-ago row get a bar? Only when both figures are zero
 * or more: across a loss the base would be negative and the change wider than the bar.
 * A row with `of` (a share of revenue) needs no year-ago figure.
 */
export const drawsBar = (r) => r.now >= 0 && (r.ago != null ? r.ago >= 0 : r.of != null);

// ── the Glance ──────────────────────────────────────────────────────────────
// A pair is one measure now against the same span a year earlier:
// { key, label, now, ago, nowText, agoText, change, up, unit, period }.
// `ago` scales the bar; `agoText` is null when the brief prints no such figure.
function pairsFromStatements(st) {
  const row = (re, label, unit = "usd") => {
    const l = find(st.income, re);
    if (!l) return null;
    const now = l.cur.val, ago = l.ya?.val ?? null;
    const txt = unit === "eps" ? epsText : dollarsText;
    return { key: l.key, label, now, ago, nowText: txt(now), agoText: ago == null ? null : txt(ago), change: growth(now, ago), up: ago == null ? null : now >= ago, unit, period: l.cur.periodLabel || "", derived: !!l.cur.derived };
  };
  return [row(K.revenue, "Revenue"), row(K.opInc, "Operating income"), row(K.net, "Net income"), row(K.eps, "Diluted EPS", "eps")].filter(Boolean);
}

function pairsFromFinancials(report) {
  const fin = report?.financials || {};
  const end = report?.source?.period;
  const out = [];
  const rev = usd(fin.revenue?.value), revYoy = yoyOf(fin.revenue?.change);
  const revAgo = rev > 0 && revYoy != null && revYoy > -100 ? rev / (1 + revYoy / 100) : null;
  if (rev > 0) out.push({ key: "revenue", label: "Revenue", now: rev, ago: revAgo, nowText: minus(fin.revenue.value), agoText: null, change: revYoy == null ? null : sign(revYoy, "%"), up: revYoy == null ? null : revYoy >= 0, unit: "usd", period: periodWords(fin.revenue.note, end) });
  // Operating income as the brief prints it: a share of revenue. The bar is
  // that share of the revenue bar, so both sit on one dollar scale.
  const om = pct(fin.opMargin?.value), omPts = ptsOf(fin.opMargin?.change);
  if (rev > 0 && om != null && om > 0 && fin.opMargin.note === fin.revenue.note) {
    const agoM = omPts == null ? null : r1(om - omPts);
    out.push({ key: "operatingIncome", label: "Operating income", now: rev * om / 100, ago: revAgo != null && agoM != null && agoM > 0 ? revAgo * agoM / 100 : null, nowText: `${fixed(om, 1)}% of revenue`, agoText: agoM == null ? null : `${fixed(agoM, 1)}%`, change: omPts == null ? null : sign(omPts, " pts"), up: omPts == null ? null : omPts >= 0, unit: "usd", period: periodWords(fin.opMargin.note, end) });
  }
  const e = usd(fin.eps?.value), eYoy = yoyOf(fin.eps?.change);
  if (e != null) out.push({ key: "epsDiluted", label: "Diluted EPS", now: e, ago: e > 0 && eYoy != null && eYoy > -100 ? e / (1 + eYoy / 100) : null, nowText: minus(fin.eps.value), agoText: null, change: eYoy == null ? null : sign(eYoy, "%"), up: eYoy == null ? null : eYoy >= 0, unit: "eps", period: periodWords(fin.eps.note, end) });
  return out;
}

// Where each dollar of revenue went: parts that add to 100 cents, or nothing.
// { parts: [{ k, label, share, ago }], period, agoKnown }
const PART = { cost: "Cost of revenue", rd: "Research and development", sga: "Selling and admin", opx: "Operating costs", tax: "Tax, interest and other" };
function stripFromStatements(st) {
  const col = (c) => {
    // Only lines on revenue's span: one that fell back to the full year would be cut out of a quarter.
    const on = spanOf(find(st.income, K.revenue)?.[c]?.periodLabel);
    const v = (re) => { const x = find(st.income, re)?.[c]; return x && spanOf(x.periodLabel) === on ? x.val : null; };
    const rev = v(K.revenue);
    if (!(rev > 0)) return null;
    const cost = v(K.cost) ?? (v(K.gross) != null ? rev - v(K.gross) : null);
    const gross = cost == null ? null : rev - cost, op = v(K.opInc), net = v(K.net);
    const parts = [];
    if (cost != null) parts.push(["cost", PART.cost, cost]);
    if (gross != null && op != null) {
      const rd = v(K.rd), sga = v(K.sga), opex = gross - op;
      if (rd > 0 && sga > 0 && rd + sga <= opex * 1.005) {
        parts.push(["rd", PART.rd, rd], ["sga", PART.sga, sga]);
        if ((opex - rd - sga) / rev >= 0.005) parts.push(["opx", "Other operating costs", opex - rd - sga]);
      } else parts.push(["opx", PART.opx, opex]);
    } else if (cost == null && op != null) {
      // No cost-of-revenue line (Uber). The named operating lines are drawn as on every
      // other brief; what is left of costs and expenses holds the cost of revenue, so it
      // takes the cost fill. With no named lines the one block is all costs: the cost fill too.
      const rd = v(K.rd), sell = v(K.sga) ?? ((v(/^sales/i) ?? 0) + (v(/^general/i) ?? 0) || null);
      const rest = rev - op - (rd || 0) - (sell || 0);
      if (rd > 0 && sell > 0 && rest / rev >= 0.005) parts.push(["cost", "Cost of revenue and other costs", rest], ["rd", PART.rd, rd], ["sga", PART.sga, sell]);
      else parts.push(["cost", "Costs and expenses", rev - op]);
    }
    if (op != null && net != null && net <= op) parts.push(["tax", PART.tax, op - net], ["kept", "Net income", net]);
    else if (op != null) parts.push(["kept", "Operating income", op]);
    else if (gross != null) parts.push(["kept", "Gross profit", gross]);
    // A loss has no "kept" part of the dollar: fall back to the gross split.
    if (parts.some((p) => !(p[2] >= 0))) return gross != null && gross >= 0 && cost >= 0 ? [["cost", PART.cost, cost], ["kept", "Gross profit", gross]].map(([k, label, val]) => ({ k, label, share: r1((val / rev) * 100) })) : null;
    return parts.length > 1 ? parts.map(([k, label, val]) => ({ k, label, share: r1((val / rev) * 100) })) : null;
  };
  const now = col("cur");
  if (!now) return null;
  const ago = col("ya");
  // The year-ago strip is drawn only when it splits the same way.
  const same = ago && ago.length === now.length && ago.every((p, i) => p.k === now[i].k);
  return { parts: now.map((p, i) => ({ ...p, ago: same ? ago[i].share : null })), agoKnown: !!same, period: find(st.income, K.revenue).cur.periodLabel || "" };
}

function stripFromFinancials(report) {
  const fin = report?.financials || {};
  const m = flowModel(report);
  if (!m) return null;
  const om = pct(fin.opMargin?.value);
  const gmAgo = m.grossMargin != null && ptsOf(fin.grossMargin?.change) != null ? r1(m.grossMargin - ptsOf(fin.grossMargin.change)) : null;
  const omAgo = om != null && ptsOf(fin.opMargin?.change) != null ? r1(om - ptsOf(fin.opMargin.change)) : null;
  let parts = null;
  if (m.grossMargin != null && m.opMargin != null) {
    const ok = gmAgo != null && omAgo != null && omAgo > 0 && omAgo < gmAgo;
    parts = [
      { k: "cost", label: PART.cost, share: m.cost, ago: ok ? r1(100 - gmAgo) : null },
      { k: "opx", label: PART.opx, share: m.opCosts, ago: ok ? r1(gmAgo - omAgo) : null },
      { k: "kept", label: "Operating income", share: m.opMargin, ago: ok ? omAgo : null },
    ];
  } else if (m.grossMargin != null) {
    parts = [
      { k: "cost", label: PART.cost, share: m.cost, ago: gmAgo == null ? null : r1(100 - gmAgo) },
      { k: "kept", label: "Gross profit", share: m.grossMargin, ago: gmAgo },
    ];
  } else if (om != null && om > 0 && om < 100) {
    const ok = omAgo != null && omAgo > 0 && omAgo < 100;
    parts = [
      { k: "cost", label: "Costs and expenses", share: r1(100 - om), ago: ok ? r1(100 - omAgo) : null },
      { k: "kept", label: "Operating income", share: om, ago: ok ? omAgo : null },
    ];
  }
  if (!parts) return null;
  return { parts, agoKnown: parts.every((p) => p.ago != null), period: periodWords(fin.revenue?.note, report?.source?.period), loss: m.loss };
}

// Cash in against cash out, one scale. Outflows are magnitudes whatever sign the filing gives them.
function cashFromStatements(st) {
  const ocf = find(st.cash, K.ocf);
  const bal = find(st.balance, K.cashBal);
  const balance = bal ? { now: bal.cur.val, ago: bal.ya?.val ?? null, nowText: dollarsText(bal.cur.val), agoText: bal.ya ? dollarsText(bal.ya.val) : null, change: growth(bal.cur.val, bal.ya?.val), period: bal.cur.periodLabel || "" } : null;
  if (!ocf || !(ocf.cur.val > 0)) return balance ? { flow: null, rows: [], balance } : null;
  // Outflows on the same span as the cash that came in, or not at all.
  const on = spanOf(ocf.cur.periodLabel);
  const outs = [[K.capex, "capex", "Capital spending"], [K.buybacks, "buybacks", "Buybacks"], [K.dividends, "dividends", "Dividends"], [K.acquisitions, "acquisitions", "Acquisitions"]]
    .map(([re, k, label]) => { const l = find(st.cash, re); return l && Math.abs(l.cur.val) > 0 && spanOf(l.cur.periodLabel) === on ? { k, label, val: Math.abs(l.cur.val), text: dollarsText(Math.abs(l.cur.val)) } : null; })
    .filter(Boolean);
  const out = outs.reduce((a, o) => a + o.val, 0);
  return { flow: { in: { label: "Cash from operations", val: ocf.cur.val, text: dollarsText(ocf.cur.val), change: growth(ocf.cur.val, ocf.ya?.val) }, outs, out, outText: dollarsText(out), period: ocf.cur.periodLabel || "" }, rows: [], balance };
}

function cashFromFinancials(report) {
  const fin = report?.financials || {};
  const end = report?.source?.period;
  const rows = [];
  const fcf = usd(fin.fcf?.value), rev = usd(fin.revenue?.value);
  if (fcf != null) {
    const ago = fromOf(fin.fcf.change);
    const share = ago == null && fcf > 0 && rev > 0 && fin.fcf.note && fin.fcf.note === fin.revenue?.note ? r1((fcf / rev) * 100) : null;
    rows.push({ key: "fcf", label: "Free cash flow", now: fcf, ago, of: share != null ? rev : null, nowText: minus(fin.fcf.value), agoText: ago == null ? null : dollarsText(ago), change: ago == null ? (share != null ? `${fixed(share, 1)}% of revenue` : null) : growth(fcf, ago), up: ago == null ? null : fcf >= ago, unit: "usd", period: periodWords(fin.fcf.note, end) });
  }
  const cash = usd(fin.cash?.value), cYoy = yoyOf(fin.cash?.change);
  if (cash != null) rows.push({ key: "cash", label: "Cash on hand", now: cash, ago: cash > 0 && cYoy != null && cYoy > -100 ? cash / (1 + cYoy / 100) : null, nowText: minus(fin.cash.value), agoText: null, change: cYoy == null ? null : sign(cYoy, "%"), up: cYoy == null ? null : cYoy >= 0, unit: "usd", period: String(fin.cash.note || "").replace(/^balance\s+/i, "on ") });
  return rows.length ? { flow: null, rows, balance: null } : null;
}

// What the next filing settles: the brief's tracked claims, each one line
// item, one direction, one threshold, with today's figure where the brief holds it.
const RATIO = new Set(["grossMargin", "operatingMargin", "sbcToRevenue"]);
// desk.latest holds three-month figures, except these levels on the period's last day.
const LEVEL = new Set(["accountsReceivable", "inventory", "deferredRevenue"]);
function watchItems(report) {
  const latest = report?.desk?.latest || {};
  const end = report?.source?.period;
  const when = (concept) => (LEVEL.has(concept) ? (day(end) ? `on ${day(end)}` : null) : `in the ${periodWords("three months", end) || "three months"}`);
  const level = (concept, v) => (v == null ? null : RATIO.has(concept) ? `${fixed(v * 100, 1)}%` : concept === "epsDiluted" ? epsText(v) : concept === "dilutedShares" ? Math.round(v).toLocaleString("en-US") : dollarsText(v));
  const items = (Array.isArray(report?.claims) ? report.claims : []).filter((c) => c?.phrase && Number.isFinite(Number(c.threshold))).slice(0, 3).map((c) => {
    const m = /^(.*?)\s+(above|below)\s+(.+?)(?:\s+next quarter)?$/i.exec(c.phrase);
    const name = m ? m[1] : c.phrase;
    const now = latest[c.concept] != null && Number.isFinite(Number(latest[c.concept])) ? Number(latest[c.concept]) : null;
    return { key: c.concept, name: name.charAt(0).toUpperCase() + name.slice(1), op: c.op === "below" ? "below" : "above", level: m ? minus(m[3]) : "", threshold: Number(c.threshold), now, nowText: level(c.concept, now), nowPeriod: now == null ? null : when(c.concept) };
  });
  // Room left: management's own number is a line to hold them to.
  const guide = String(report?.forwardOutlook?.guideRev || "");
  const short = guide.split(/,? for the |; /)[0].trim();
  if (items.length < 3 && short && !/^not provided/i.test(short) && short.length <= 48) items.push({ key: "guideRev", name: "Revenue, as guided", op: "guide", level: short, threshold: null, now: null, nowText: null, nowPeriod: null });
  return items;
}

/** Eight quarters, oldest first, for the measures that every row carries. */
export function trendOf(st, keys = ["revenue", "netIncome"]) {
  if (!st || st.quarters.length < 4) return null;
  const rows = st.quarters.slice(-8);
  const series = keys.map((key) => ({ key, vals: rows.map((q) => (Number.isFinite(Number(q[key])) && q[key] != null ? Number(q[key]) : null)) })).filter((s) => s.vals.every((v) => v != null));
  if (!series.length) return null;
  return { labels: rows.map((q) => q.label || q.quarter || day(q.end) || ""), derived: rows.map((q) => !!q.derived), series };
}

export function glanceModel(report) {
  const st = readStatements(report);
  const pairs = (st && pairsFromStatements(st)) || [];
  const use = pairs.length ? pairs : pairsFromFinancials(report);
  const money = use.filter((p) => p.unit !== "eps");
  // Per share sits in the block only on the block's span. A 10-K tags EPS for
  // the year alone; under "three months ended" a reader takes it for the
  // quarter's. Full prints it, labelled.
  const e = use.find((p) => p.unit === "eps") || null;
  return {
    measured: !!(st && pairs.length),
    pairs: money,
    eps: e && (!money.length || spanOf(e.period) === spanOf(money[0].period)) ? e : null,
    trend: trendOf(st),
    trendLocked: Number(st?.locked?.quarters) || 0,
    strip: (st && stripFromStatements(st)) || stripFromFinancials(report),
    cash: (st && cashFromStatements(st)) || cashFromFinancials(report),
    watch: watchItems(report),
  };
}

// ── a figure a company gives outside its statements ────────────────────────
// "Gross Bookings: $59.82B. Up 20% YoY. …" opens on a label and a number, so
// it is drawn as a row: the label, the figure, the change when the text states
// one against a year earlier, and the rest of the words as the row's note.
// An item whose value does not open on a number returns null and stays prose.
const FIGURE = /^([+−-]?\$?\d[\d,]*(?:\.\d+)?\s?(?:%|percentage points?|pts\b|x\b|(?:million|billion|trillion|thousand)\b|[KMBT]\b)?)\s*/i;
const sentence = (t) => { const x = String(t || "").trim().replace(/[.;,]+$/, ""); return x ? `${x.charAt(0).toUpperCase()}${x.slice(1)}.` : ""; };
const YOY = /\s*\b(?:yoy|y\/y|year over year|year-over-year)\b\.?/i;
// A change as the brief's text states it, less the "YoY": "+11% YoY" → "+11%".
export const plainChange = (t) => minus(String(t || "").replace(YOY, "").trim());
// "215 million", "$59.82B": the amount, so two of them can be compared. Null for a percentage or a ratio.
const SCALE = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, b: 1e9, billion: 1e9, t: 1e12, trillion: 1e12 };
const amount = (t) => {
  const x = String(t || "").trim();
  if (/%|percentage|pts\b|\dx\b/i.test(x)) return null;
  const m = /^[+−-]?\$?(\d[\d,]*(?:\.\d+)?)\s?(thousand|million|billion|trillion|[KMBT]\b)?/i.exec(x);
  return m ? Number(m[1].replace(/,/g, "")) * (m[2] ? SCALE[m[2].toLowerCase()] : 1) : null;
};
// The figure as the tables print one: "$95 million" → "$95M", "1 percentage point" → "1 pt".
const UNIT = { thousand: "K", million: "M", billion: "B", trillion: "T" };
const shortFigure = (t) => minus(String(t).trim())
  .replace(/\s?(thousand|million|billion|trillion)$/i, (_, w) => UNIT[w.toLowerCase()])
  .replace(/^(\D*)([\d,.]+)\s?percentage points?$/i, (_, a, n) => `${a}${n} ${Number(n.replace(/,/g, "")) === 1 ? "pt" : "pts"}`);
export function metricRow(u) {
  const value = String(u?.value || "").trim();
  const m = FIGURE.exec(value);
  if (!u?.metric || !m) return null;
  const trend = String(u.trend || "").trim();
  // A change against a year earlier: "Up 20% YoY", "Down 3.5% year over year", or the value itself ("+127% YoY").
  const y = /\b(up|down)\s+(\d+(?:\.\d+)?)%\s*(?:yoy|year over year)/i.exec(trend) || /^([+−-])(\d+(?:\.\d+)?)%\s*(?:yoy|year over year)/i.exec(value);
  const down = y && /^(down|[−-])$/i.test(y[1]);
  const ownChange = y && y.input === value;   // the figure is itself the change
  // The figure stands alone in its cell, in one face row to row; the words
  // after it open the note. "YoY" after a change becomes a sentence there.
  const tail = value.slice(m[0].length).trim();
  const restOfValue = YOY.test(tail) && !tail.replace(YOY, "").trim() ? "Against a year earlier" : tail;
  // "Up 14% YoY from 189 million": with a year-ago figure on the row's own
  // scale the change is worked out to one decimal, as every measured change
  // is. Without one it is printed as the text states it.
  const from = y && y.input === trend ? /^\s*,?\s*from\s+(\S+(?:\s(?:thousand|million|billion|trillion))?)/i.exec(trend.slice(y.index + y[0].length)) : null;
  const now = amount(m[1]), ago = from ? amount(from[1]) : null;
  const worked = now != null && ago > 0 && (now >= ago) === !down ? (now / ago - 1) * 100 : null;
  const pctYoy = worked != null ? worked : y ? (down ? -1 : 1) * Number(y[2]) : null;
  const restOfTrend = y && y.input === trend ? trend.replace(y[0], "").replace(/^\s*(from|,)?\s*/i, (x) => (/from/i.test(x) ? "from " : "")) : trend;
  return {
    key: u.metric, label: u.metric, figure: shortFigure(m[1]),
    change: pctYoy == null || ownChange ? null : worked != null ? sign(r1(worked), "%") : `${down ? "−" : "+"}${y[2]}%`, up: pctYoy == null ? null : pctYoy >= 0,
    // The bar is today at full width; the tick is where a year earlier stood on the same scale.
    ago: pctYoy != null && pctYoy > -100 ? 1 / (1 + pctYoy / 100) : null,
    note: [sentence(restOfValue), sentence(restOfTrend), String(u.reason || "").trim()].filter(Boolean).join(" "),
  };
}

// ── a quote lifted from a filing ────────────────────────────────────────────
// The pipeline quotes filings by the sentence, and some quotes arrive broken:
// a table flattened to a run of numbers, a section heading run into the
// sentence under it, or a cut in the middle of a sentence. This returns the
// quote fit to print, or null when nothing whole is left.
const STARTER = /^(The|Our|We|In|On|As|During|For|This|These|It|A|An|Effective|Following|Beginning)$/;
const TITLE = /^(?:[A-Z][\w’'&-]*,?|and|of|the|for|in|to|&)$/;
const ENDS_ABBR = /(?:\b(?:Mr|Mrs|Ms|Dr|Inc|Corp|Co|Ltd|Cos|vs|No|St|Jr|Sr|U\.S|U\.K|L\.P)|\b[A-Z])\.$/;
// ponytail: a word list, not grammar. A page number before a noun ("on our 40 earnings") stays; widen NO_COUNT if one shows up often.
const NO_COUNT = "with|while|which|that|who|whose|where|when|because|although|though|including|is|are|was|were|has|have|had|will|would|could|may|might|can|should|we|us|our|its|their|it|they|the|this|these|those";
const PAGE_NO = new RegExp(String.raw`(?<![$€£#])(?<=\b(?!(?:than|of|to|by|at|in|over|under|about|approximately|nearly|least|most|between|and|or|from|note|notes|item|items|page|pages|part|section|rule|topic|level|tier|phase|form|schedule|exhibit|age|aged|top|fiscal|year|quarter)\b)[a-z]+)(,?) \d{1,3}(?= (?:${NO_COUNT})\b)`, "g");
// A page number before a noun ("tax expense on our 40 earnings, the deferred…") is
// told from a count ("our 2 segments", "in 40 countries") by the noun: one that takes
// no count, standing alone (a comma, a full stop or a joining word after it, so
// "3 cash pools" is left). ponytail: nine nouns; a page number before any other noun stays.
const PAGE_NO_MASS = /(?<=\b(?:our|its|their|the) )\d{1,3} (?=(?:earnings|income|cash|debt|equity|liquidity|growth|profitability|indebtedness)(?:[,.;:]| (?:and|or|the|of|in|from|to|was|were|is|are|for|by|before|after|as|that|which)\b))/g;
// A sentence that says nothing was found: printed as a change in wording it tells the reader nothing.
const BOILERPLATE = /\bnone of which (?:was|were|is|are) (?:individually )?(?:significant|material)\b|\b(?:was|were|is|are) not (?:individually )?(?:significant|material)(?: individually or in the aggregate)?\.?$/i;
export function cleanQuote(text) {
  // "(b) On June 28…": the item's own marker is not part of the sentence.
  let t = String(text || "").replace(/\s+/g, " ").trim().replace(/^\((?:[a-z]{1,3}|\d{1,2})\)\s+/i, "");
  if (!t) return null;
  // A heading run into its sentence: Title Case words, then a word a sentence opens on.
  const toks = t.split(" ");
  let i = 0;
  while (i < toks.length && i < 8 && TITLE.test(toks[i]) && !(i === 0 && STARTER.test(toks[0]))) {
    if (i > 0 && STARTER.test(toks[i])) break;
    i += 1;
  }
  if (i > 0 && i < toks.length && STARTER.test(toks[i]) && /^[A-Z]/.test(toks[0])) t = toks.slice(i).join(" ");
  // A heading the sentence then opens on: "Services Services net sales rose…".
  t = t.replace(/^(.{3,80}?) \1(?= )/, "$1");
  // A page number the PDF left in the middle of a sentence ("compete 31 with
  // us"): one to three bare digits after a plain word, before a word no count
  // can precede. "in 2 segments", "Section 232 of" and "$31 million" are untouched.
  t = t.replace(PAGE_NO, "$1").replace(PAGE_NO_MASS, "");
  // Sentence by sentence: keep whole ones from the start, stop at a flattened
  // table (dollar figures in a run, or more numbers than its words can carry)
  // or at a sentence cut off before its end. Nothing whole kept: nothing shown.
  const table = (x) => {
    const nums = (x.match(/\d[\d,.]*/g) || []).length, words = (x.match(/[A-Za-z][A-Za-z’'-]+/g) || []).length;
    return /\$\s?[\d,.]+\s+\$\s?[\d,.]+/.test(x) || /•/.test(x) || (nums >= 3 && words < nums * 2);
  };
  const whole = (x) => /[.!?]["”’)]?$/.test(x) && !/(\.\.\.|…)["”’)]?$/.test(x) && !ENDS_ABBR.test(x.replace(/["”’)]$/, ""));
  const cuts = [];
  const re = /[.!?]["”’)]?(?=\s+["“(]?[A-Z0-9$€•])/g;
  let mm;
  while ((mm = re.exec(t))) { if (!ENDS_ABBR.test(t.slice(0, mm.index + 1))) cuts.push(mm.index + mm[0].length); }
  cuts.push(t.length);
  // A heading run into a later sentence ("…of 2026. Pending Acquisition of Blacklane On March 28…"):
  // two or more Title Case words, then a word a sentence opens on. The quote stops before it.
  const headed = (x) => { const k = x.split(" "); let n = 0; while (n < k.length && n < 8 && TITLE.test(k[n]) && !STARTER.test(k[n])) n += 1; return n >= 2 && n < k.length && STARTER.test(k[n]) && /^[A-Z]/.test(k[0]); };
  let end = 0, from = 0;
  for (const c of cuts) {
    const one = t.slice(from, c).trim();
    if (table(one) || !whole(one) || (from > 0 && headed(one))) break;
    end = c; from = c;
  }
  const kept = end > 0 ? t.slice(0, end).trim() : null;
  // One sentence of boilerplate is dropped; inside a longer passage it stays as context.
  return kept && !(cuts.indexOf(end) === 0 && BOILERPLATE.test(kept)) ? kept : null;
}

// The person an 8-K item names ("…announced that Jill Hazelbaker, President…",
// "On June 28, 2026, Ajay K. Puri, Executive Vice President…"): the first
// run of capitalised names before a comma. A risk that names the same person
// is the same event, and the page prints it once.
export function personIn(quote) {
  const m = /\b([A-Z][a-z]+(?: [A-Z]\.)?(?: [A-Z][a-z’'-]+)+),/.exec(String(quote || "").replace(/^(?:On|In|Effective) [A-Z][a-z]+ \d{1,2}, \d{4},?\s*/, ""));
  return m ? m[1] : null;
}
export const namesPerson = (text, person) => Boolean(person) && String(text || "").includes(person.split(" ").pop());

// The same passage under two rows (a risk factor repeated in the MD&A, or a
// sentence listed as both added and gone after a small edit) is printed once:
// the first. Two quotes are the same passage when a quarter of the shorter
// one's four-word runs are in the other, numbers and spacing masked. On the
// live briefs repeats score 0.35 to 1.00 and unrelated passages 0.18 at most.
const runs = (x) => { const w = String(x).toLowerCase().replace(/\d[\d,.]*/g, "#").match(/[a-z#]+/g) || []; const s = new Set(); for (let i = 0; i + 4 <= w.length; i += 1) s.add(w.slice(i, i + 4).join(" ")); return s; };
export function uniqueQuotes(list) {
  const kept = [];
  for (const q of list) {
    const a = runs(q.text);
    const same = kept.some((k) => { let n = 0; for (const x of a) if (k.runs.has(x)) n += 1; return n / Math.max(1, Math.min(a.size, k.runs.size)) >= 0.25; });
    if (!same) kept.push({ q, runs: a });
  }
  return kept.map((k) => k.q);
}

function demo() {
  const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  const ok = (c, msg) => { if (!c) throw new Error(msg); };

  // A brief with no statements: bars from the printed change, labels from the printed figures.
  const aapl = {
    source: { period: "2026-09-26" },
    financials: {
      revenue: { value: "$478.83B", change: "+15.1% YoY", note: "twelve months" },
      opMargin: { value: "33.0%", change: "+1.0 pts", note: "twelve months" },
      grossMargin: { value: "48.8%", change: null, note: "twelve months" },
      eps: { value: "$8.98", change: "+20.4% YoY", note: "twelve months" },
      fcf: { value: "$136.06B", change: null, note: "twelve months" },
      cash: { value: "$36.31B", change: null, note: "balance Sep 26, 2026" },
    },
    claims: [{ op: "above", concept: "accountsReceivable", threshold: 46e9, phrase: "receivables above $46.00B next quarter" }],
    desk: { latest: { accountsReceivable: 43817000000 } },
    forwardOutlook: { guideRev: "Not provided" },
  };
  const g = glanceModel(aapl);
  eq(g.measured, false, "no statements, not measured");
  eq(g.pairs.map((p) => [p.label, p.nowText, p.agoText, p.change]), [["Revenue", "$478.83B", null, "+15.1%"], ["Operating income", "33.0% of revenue", "32.0%", "+1.0 pts"]], "fallback pairs print only what the brief prints");
  ok(Math.abs(g.pairs[0].ago - 478.83e9 / 1.151) < 1, "the year-ago bar is the printed change, undone");
  eq(g.pairs[0].period, "twelve months to Sep 26, 2026", "period in words");
  eq(g.eps.nowText, "$8.98", "eps apart from the dollar scale, on the same twelve months as revenue");
  eq(g.watch[0].nowPeriod, "on Sep 26, 2026", "a level is on a day");
  eq(g.strip.parts.map((p) => [p.k, p.share, p.ago]), [["cost", 51.2, null], ["opx", 15.8, null], ["kept", 33, null]], "strip from two margins; no year-ago strip without both changes");
  eq(g.strip.parts.reduce((a, p) => a + p.share, 0), 100, "the dollar adds up");
  eq(g.cash.rows.map((r) => [r.label, r.nowText, r.change, r.period]), [["Free cash flow", "$136.06B", "28.4% of revenue", "twelve months to Sep 26, 2026"], ["Cash on hand", "$36.31B", null, "on Sep 26, 2026"]], "cash rows");
  eq(g.watch, [{ key: "accountsReceivable", name: "Receivables", op: "above", level: "$46.00B", threshold: 46e9, now: 43817000000, nowText: "$43.82B", nowPeriod: "on Sep 26, 2026" }], "a claim with its threshold and today's figure");
  eq(glanceModel({ source: { period: "2026-09-30" }, claims: [{ op: "above", concept: "epsDiluted", threshold: 0.33, phrase: "diluted EPS above $0.33 next quarter" }], desk: { latest: { epsDiluted: 0.25 } } }).watch[0].nowPeriod, "in the three months to Sep 30, 2026", "a flow is three months");
  // A year-ago loss, or a loss now, draws no bar: the figures print, the base would be negative.
  ok(!drawsBar({ now: 5e9, ago: -1e9 }) && !drawsBar({ now: -1e9, ago: 5e9 }) && drawsBar({ now: 5e9, ago: 4e9 }) && drawsBar({ now: 5e9, ago: null, of: 9e9 }) && !drawsBar({ now: 5e9, ago: null }), "bars only between figures of zero or more");
  const negFcf = glanceModel({ financials: { fcf: { value: "$2.00B", change: "from -$1.00B", note: "three months" } } }).cash.rows[0];
  ok(negFcf.ago === -1e9 && negFcf.change === null && !drawsBar(negFcf), "free cash flow up from a negative year: no percent, no bar");
  // Free cash flow over a different span from revenue is never set against it.
  eq(glanceModel({ financials: { revenue: { value: "$96.22B", note: "three months" }, fcf: { value: "$69.99B", change: "from $39.66B", note: "six months" } } }).cash.rows[0].change, "+76.5%", "a printed prior figure is a comparison");
  eq(glanceModel({ financials: { revenue: { value: "$96.22B", note: "three months" }, fcf: { value: "$69.99B", note: "six months" } } }).cash.rows[0].change, null, "mismatched spans: no ratio");
  // No gross margin (a platform, a bank): two parts.
  eq(glanceModel({ financials: { revenue: { value: "$14.77B" }, grossMargin: { value: "N/A" }, opMargin: { value: "9.8%", change: "+1.5 pts" } } }).strip.parts.map((p) => [p.k, p.share, p.ago]), [["cost", 90.2, 91.7], ["kept", 9.8, 8.3]], "no gross margin: one block, all costs, in the cost fill");
  eq(glanceModel({}).strip, null, "empty report: no strip");
  eq(glanceModel({}).pairs, [], "empty report: no pairs");

  // The same brief with measured statements.
  const c = (val, periodLabel = "three months ended Sep 26, 2026", derived) => ({ val, periodLabel, end: "2026-09-26", ...(derived ? { derived } : {}) });
  const line = (key, label, cur, ya) => ({ key, label, current: c(cur, undefined, true), yearAgo: c(ya, "three months ended Sep 27, 2025") });
  const st = {
    income: [line("revenue", "Revenue", 114.48e9, 102.47e9), line("costOfRevenue", "Cost of revenue", 59.64e9, 54.13e9), line("researchAndDevelopment", "R&D", 11.73e9, 8.87e9), line("sga", "SG&A", 7.48e9, 7.05e9), line("operatingIncome", "Operating income", 35.63e9, 32.42e9), line("netIncome", "Net income", 30.4e9, 27.47e9), line("epsDiluted", "EPS, diluted", 2.1, 1.85)],
    balance: [{ key: "cash", label: "Cash", current: c(36.31e9, "on Sep 26, 2026"), yearAgo: c(35.93e9, "on Sep 27, 2025") }],
    cashflow: [line("operatingCashFlow", "Operating cash flow", 28.1e9, 29.7e9), line("capex", "Capital expenditure", -3.2e9, -3.24e9), line("buybacks", "Buybacks", -20.1e9, -20.5e9), line("dividends", "Dividends", -3.8e9, -3.9e9)],
    quarters: Array.from({ length: 8 }, (_, i) => ({ label: `Q${(i % 4) + 1}`, revenue: 90e9 + i * 3e9, netIncome: 20e9 + i * 1e9 })),
    locked: null,
  };
  const s = glanceModel({ ...aapl, statements: st });
  eq(s.measured, true, "statements win");
  eq(s.pairs.map((p) => [p.label, p.nowText, p.agoText, p.change]), [["Revenue", "$114.48B", "$102.47B", "+11.7%"], ["Operating income", "$35.63B", "$32.42B", "+9.9%"], ["Net income", "$30.40B", "$27.47B", "+10.7%"]], "measured pairs print both figures");
  eq([s.eps.nowText, s.eps.agoText, s.eps.change], ["$2.10", "$1.85", "+13.5%"], "measured eps on the quarter's span");
  // A 10-K tags EPS for the year only: it stays out of a three-month block.
  const yearEps = { ...st, income: st.income.map((l) => (l.key === "epsDiluted" ? { ...l, current: c(8.98, "twelve months ended Sep 26, 2026"), yearAgo: c(7.46, "twelve months ended Sep 27, 2025") } : l)) };
  eq(glanceModel({ ...aapl, statements: yearEps }).eps, null, "twelve-month EPS left out of a three-month block");
  // A line that fell back to the full year is not cut out of a quarter's dollar.
  const yearRd = { ...st, income: st.income.map((l) => (l.key === "researchAndDevelopment" ? { ...l, current: c(34.55e9, "twelve months ended Sep 26, 2026") } : l)) };
  eq(glanceModel({ ...aapl, statements: yearRd }).strip.parts.map((p) => p.k), ["cost", "opx", "tax", "kept"], "a full-year line drops out of the quarter's strip");
  const yearBuy = { ...st, cashflow: st.cashflow.map((l) => (l.key === "buybacks" ? { ...l, current: c(-90e9, "twelve months ended Sep 26, 2026") } : l)) };
  eq(glanceModel({ ...aapl, statements: yearBuy }).cash.flow.outs.map((o) => o.k), ["capex", "dividends"], "a full-year outflow drops out of the quarter's cash");
  eq(s.strip.parts.map((p) => p.k), ["cost", "rd", "sga", "tax", "kept"], "the dollar, from revenue to net income");
  ok(Math.abs(s.strip.parts.reduce((a, p) => a + p.share, 0) - 100) < 0.31, "measured parts add to a dollar within rounding");
  ok(s.strip.agoKnown, "year-ago strip splits the same way");
  eq([s.cash.flow.in.text, s.cash.flow.outText, s.cash.flow.outs.map((o) => o.k)], ["$28.10B", "$27.10B", ["capex", "buybacks", "dividends"]], "cash in against cash out, magnitudes");
  eq(s.cash.balance.nowText, "$36.31B", "cash on hand from the balance sheet");
  eq(s.trend.series.map((x) => x.key), ["revenue", "netIncome"], "eight quarters, both measures");
  // A free copy: no trend, a count of what Pro adds.
  const free = glanceModel({ ...aapl, statements: { ...st, quarters: [], locked: { quarters: 8 } } });
  eq([free.trend, free.trendLocked], [null, 8], "locked trend says how much");
  // An operating loss: the dollar shows the gross split only.
  const loss = glanceModel({ statements: { income: [line("revenue", "Revenue", 100, 90), line("costOfRevenue", "Cost", 60, 50), line("operatingIncome", "Op", -5, 2), line("netIncome", "Net", -8, 1)] } });
  eq(loss.strip.parts.map((p) => [p.k, p.share]), [["cost", 60], ["kept", 40]], "a loss keeps no part of the dollar");
  eq(loss.pairs[1].change, null, "no percent across a sign change");
  eq(readStatements({ statements: { income: [] } }), null, "empty statements read as none");
  // The sentence under the headline: the first after it with a figure, 200 characters at most.
  // A figure outside the statements: label, number, change, note.
  eq(metricRow({ metric: "Gross Bookings", value: "$59.82B", trend: "Up 20% YoY", reason: "The total customers spent." }), { key: "Gross Bookings", label: "Gross Bookings", figure: "$59.82B", change: "+20%", up: true, ago: 1 / 1.2, note: "The total customers spent." }, "label, figure and the change as the text states it; no year-ago figure, so no decimal is invented");
  eq([metricRow({ metric: "MAPCs", value: "215 million", trend: "Up 14% YoY from 189 million", reason: "" }).change, metricRow({ metric: "MAPCs", value: "215 million", trend: "Up 14% YoY from 189 million", reason: "" }).note], ["+13.8%", "From 189 million."], "with a year-ago figure the change is worked out to one decimal; the rest of the trend stays in the note");
  eq(metricRow({ metric: "MAPCs", value: "215 million", trend: "Down 14% YoY from 189 million" }).change, "−14%", "a year-ago figure that contradicts the text's direction is not used");
  eq([metricRow({ metric: "Share", value: "3.9%", trend: "Up from 3.4% a year earlier" }).change, metricRow({ metric: "Share", value: "3.9%", trend: "Up from 3.4% a year earlier" }).note], [null, "Up from 3.4% a year earlier."], "a level against a level is not a percentage change");
  eq(metricRow({ metric: "R&D on compute", value: "+127% YoY", trend: "Growing faster than revenue" }), { key: "R&D on compute", label: "R&D on compute", figure: "+127%", change: null, up: true, ago: 1 / 2.27, note: "Against a year earlier. Growing faster than revenue." }, "a figure that is itself the change is printed once, and YoY becomes words in the note");
  eq([metricRow({ metric: "Driverless vehicles", value: "700 expected by year-end", trend: "Over 2,000 expected in 2027" }).figure, metricRow({ metric: "Driverless vehicles", value: "700 expected by year-end", trend: "Over 2,000 expected in 2027" }).note], ["700", "Expected by year-end. Over 2,000 expected in 2027."], "the figure stands alone; the words after it open the note");
  eq(cleanQuote("The increase was driven by various factors. Provision for income taxes $ 27,062 $ 20,719 Effective tax rate 17.0 % 15.6 %"), "The increase was driven by various factors.", "the sentence before a flattened table survives it");
  eq(metricRow({ metric: "Tariff refund benefit", value: "1 percentage point of gross margin and $0.05 of diluted EPS in the September quarter", trend: "One-time benefit", reason: "" }).note, "Of gross margin and $0.05 of diluted EPS in the September quarter. One-time benefit.", "a long tail opens the note and the figure is not printed twice");
  eq(metricRow({ metric: "Customer mix", value: "Mostly enterprise", trend: "" }), null, "no leading number: stays prose");
  eq([plainChange("+11% YoY"), plainChange("-2.1% YoY"), plainChange("+22.6% year over year"), plainChange("+5%")], ["+11%", "−2.1%", "+22.6%", "+5%"], "a segment's change is printed as stated, without YoY");
  // Quotes lifted from filings.
  eq(cleanQuote("Provision for income taxes $ 27,062 $ 20,719 Effective tax rate 17.0 % 15.6 %"), null, "a flattened table is dropped");
  eq(cleanQuote("Selling, General and Administrative The growth in selling expense was due to headcount."), "The growth in selling expense was due to headcount.", "a heading run into its sentence is stripped");
  eq(cleanQuote("Wearables, Home and Accessories Wearables, Home and Accessories net sales during 2026 compared to 2025 were relatively flat."), "Wearables, Home and Accessories net sales during 2026 compared to 2025 were relatively flat.", "a heading the sentence repeats is printed once");
  eq(cleanQuote("Australia Payroll Tax On November 3, 2026, the High Court of Australia ruled against us."), "On November 3, 2026, the High Court of Australia ruled against us.", "a heading before a dated sentence");
  eq(cleanQuote("Cook’s termination due to retirement on or after the first anniversary of the grant date, Mr."), null, "cut mid-sentence with nothing whole: dropped");
  eq(cleanQuote("The Company distributes apps through the App Store. Where applicable, the Company may reta"), "The Company distributes apps through the App Store.", "trimmed back to the last whole sentence");
  eq(cleanQuote("We have incurred significant losses, including in the United States and other major markets."), "We have incurred significant losses, including in the United States and other major markets.", "a whole sentence is left alone");
  eq(cleanQuote("The rule was issued by the U.S."), null, "an abbreviation is not a sentence end");
  eq(cleanQuote("On August 6, 2026, we entered into a €4.0 billion term loan credit agreement, reducing the commitments under the bridge credit agreement by the same amount."), "On August 6, 2026, we entered into a €4.0 billion term loan credit agreement, reducing the commitments under the bridge credit agreement by the same amount.", "a sentence with three numbers is not a table");
  eq(cleanQuote("Other companies compete 31 with us on a wide range of parameters."), "Other companies compete with us on a wide range of parameters.", "a page number mid-sentence is stripped");
  eq(cleanQuote("CCG serves the world’s largest consumer internet companies, 24 while ACIE addresses our growth opportunities."), "CCG serves the world’s largest consumer internet companies, while ACIE addresses our growth opportunities.", "a page number after a comma is stripped");
  eq(cleanQuote("We report in 2 segments, which the chief operating decision maker reviews, and recorded $31 million with the first."), "We report in 2 segments, which the chief operating decision maker reviews, and recorded $31 million with the first.", "a count and a dollar figure survive");
  eq(cleanQuote("An investigation under Section 232 of the Trade Expansion Act was opened, and note 12 which follows has the detail on over 90 while the rest is pending."), "An investigation under Section 232 of the Trade Expansion Act was opened, and note 12 which follows has the detail on over 90 while the rest is pending.", "a section or note number, and a number a preposition introduces, survive");
  const q3 = [
    { kind: "Added", text: "For example, in November 2026, the High Court of Australia ruled against us in our challenge to New South Wales payroll tax assessments, resulting in an accrual." },
    { kind: "Added", text: "On November 3, 2026, the High Court of Australia ruled against us in our challenge to New South Wales (“NSW”) payroll tax assessments for July 2014 through June 2020." },
    { kind: "Gone", text: "Competition could adversely impact our market share and financial results." },
  ];
  eq(uniqueQuotes(q3).map((q) => q.text.slice(0, 11)), ["For example", "Competition"], "a passage quoted twice is printed once, the first; an unrelated one stays");
  eq(uniqueQuotes([{ text: "Cyberthreats are constantly evolving and employing more sophisticated attack techniques, and artificial intelligence may help attackers." }, { text: "Cyberthreats are   constantly evolving and employing more sophisticated attack techniques." }]).length, 1, "added and gone nearly word for word: one quote");
  eq(cleanQuote("(b) On June 28, 2026, Ajay K. Puri, Executive Vice President, notified the Company of his intention to retire."), "On June 28, 2026, Ajay K. Puri, Executive Vice President, notified the Company of his intention to retire.", "an item marker opening a quote is stripped");
  eq(cleanQuote("The increase was driven by various factors, none of which were significant individually or in the aggregate."), null, "one sentence of boilerplate is dropped");
  eq(cleanQuote("Net sales rose on higher iPhone volume. The increase in other costs was driven by various factors, none of which were significant individually or in the aggregate."), "Net sales rose on higher iPhone volume. The increase in other costs was driven by various factors, none of which were significant individually or in the aggregate.", "boilerplate inside a longer passage stays");
  eq(cleanQuote("The change is primarily driven by the tax expense on our 40 earnings, the deferred U.S. tax impact and other items."), "The change is primarily driven by the tax expense on our earnings, the deferred U.S. tax impact and other items.", "a page number before a noun that takes no count is stripped");
  eq(cleanQuote("We manage our 2 segments separately, operate in 40 countries and hold our 3 cash pools apart."), "We manage our 2 segments separately, operate in 40 countries and hold our 3 cash pools apart.", "counts before nouns survive");
  eq([personIn("On November 4, 2026, the Company announced that Jill Hazelbaker, President and Chief Corporate Affairs Officer, will step down."), personIn("On June 28, 2026, Ajay K. Puri, Executive Vice President, Worldwide Field Operations of NVIDIA Corporation, notified the Company."), personIn("The Company filed its annual report.")], ["Jill Hazelbaker", "Ajay K. Puri", null], "the person an 8-K item names");
  eq([namesPerson("Jill Hazelbaker, President, steps down on November 30.", "Jill Hazelbaker"), namesPerson("Debt has climbed.", "Jill Hazelbaker"), namesPerson("Debt has climbed.", null)], [true, false, false], "a risk naming a flagged person is the same event");
  eq([metricRow({ metric: "VaR", value: "$560 million", trend: "" }).figure, metricRow({ metric: "MAPCs", value: "215 million", trend: "" }).figure, metricRow({ metric: "Tariff", value: "1 percentage point of gross margin", trend: "" }).figure, metricRow({ metric: "Drag", value: "0.8 percentage points", trend: "" }).figure, metricRow({ metric: "GB", value: "$59.82B", trend: "" }).figure], ["$560M", "215M", "1 pt", "0.8 pts", "$59.82B"], "a metric's figure is set as the tables set one");
  const uber = { income: [{ key: "revenue", current: { val: 14766, periodLabel: "three months ended Sep 30, 2026" } }, { key: "rnd", current: { val: 1273, periodLabel: "three months ended Sep 30, 2026" } }, { key: "salesMarketing", current: { val: 1563, periodLabel: "three months ended Sep 30, 2026" } }, { key: "generalAdmin", current: { val: 1047, periodLabel: "three months ended Sep 30, 2026" } }, { key: "operatingIncome", current: { val: 1447, periodLabel: "three months ended Sep 30, 2026" } }, { key: "netIncome", current: { val: 512, periodLabel: "three months ended Sep 30, 2026" } }], balance: [], cashflow: [] };
  eq(glanceModel({ statements: uber }).strip?.parts.map((p) => p.k), ["cost", "rd", "sga", "tax", "kept"], "no cost-of-revenue line: the named operating lines split out, the rest takes the cost fill");
  eq(cleanQuote("The proceeds are for general corporate purposes in the second half of 2026. Pending Acquisition of Blacklane On March 28, 2026, we entered into an agreement to acquire Blacklane."), "The proceeds are for general corporate purposes in the second half of 2026.", "a heading run into a later sentence ends the quote before it");
  eq(cleanQuote("We signed the agreement in July. Delivery Hero SE and Uber Technologies agreed the terms, and Hugging Face In Paris joined later."), "We signed the agreement in July. Delivery Hero SE and Uber Technologies agreed the terms, and Hugging Face In Paris joined later.", "a company name opening a sentence, or one in mid-sentence, survives");
  console.log("brief: fallback prints only printed figures, the dollar adds up, statements win, one span per block, a loss and a free copy degrade");
}

if (typeof process !== "undefined" && process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) demo();
