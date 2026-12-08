import { useState, useEffect, useRef, useLayoutEffect, Children, Fragment } from "react";
import { createPortal } from "react-dom";
import { getGrade, finFigures } from "../lib/companies.js";
import Icon from "./Icon.jsx";
import Glance from "./brief/Glance.jsx";
import { GradeScale, Panel, MoneyRows, moneyTop, DollarRow, CashRows, WatchRows, SegmentRows, MetricRows, TrendRows, StandingRows, MarketRows, SaidLedger } from "./brief/charts.jsx";
import { Segmented, NavLink, PhoneSheet, usePhone } from "./ui.jsx";
import { NAV, revealTab } from "./AppHeader.jsx";
import { splitLead, minus } from "../lib/flow.js";
import { glanceModel, readStatements, trendOf, dollarsText, metricRow, cleanQuote, uniqueQuotes, personIn, namesPerson } from "../lib/brief.js";
import { fixed, revenue, eps, money } from "../../lib/money.js";
import { PLANS, PRICE } from "../../lib/plans.js";

// Links in a brief come from stored report JSON, part of it model output and
// part third-party feeds. Only plain https links render as links; anything
// else (javascript:, data:, relative paths) renders as text.
const safeHref = (u) => (typeof u === "string" && /^https:\/\//i.test(u) ? u : null);

// per-headline sentiment: glyph + color, never color alone
const HEADLINE_SENT = {
  positive: { sym: "+", c: "var(--pos)", label: "Positive" },
  mixed:    { sym: "~", c: "var(--warn)", label: "Mixed" },
  negative: { sym: "−", c: "var(--neg)", label: "Negative" },
  // Older briefs stored a score below −0.15 as "cautious". Same glyph as negative.
  cautious: { sym: "−", c: "var(--neg)", label: "Negative" },
};
// Glance is one panel on one screen (src/components/brief/Glance.jsx); Full is the brief in seven sections.
const DEPTH = [["glance", "Glance"], ["full", "Full"]];
// Depth inside a section is one disclosure, and every section's carries the
// same plain label, so the seven section titles are the only names on the
// page. Inside it each part opens with a line saying what it is. A section
// with nothing more to show gets no disclosure. Defined out here so a
// re-render (the contents list re-renders on scroll) does not remount it and
// snap an opened one shut.
function Rest({ children }) {
  if (!Children.toArray(children).length) return null;
  return <div className="mores"><details className="more"><summary><span>The rest of this section</span></summary>{children}</details></div>;
}
function Part({ label, children }) {
  return <div className="rest-p"><p className="rest-lab">{label}</p>{children}</div>;
}
const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii"]; // one per chapter in `chapters` below
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

const fmtShares = (n) => `${fixed(n / 1e6, 1)}M`;

// "$12.34B" / "$450.2M" / "$1,204M" → dollars. Anything else → null.
const dollars = (s) => {
  const m = /^\s*\$\s?([\d,]+(?:\.\d+)?)\s*([BMK])?\b/i.exec(String(s || ""));
  if (!m) return null;
  const v = Number(m[1].replace(/,/g, "")) * ({ B: 1e9, M: 1e6, K: 1e3 }[(m[2] || "").toUpperCase()] || 1);
  return Number.isFinite(v) && v > 0 ? v : null;
};

// Revenue mix: each segment's share of the quarter's revenue. Shown only when
// every segment parses and together they add up to the quarter's revenue
// within 3%. That test is what makes the share a fact: segment rows that are
// operating income, a nine-month figure, or a partial list do not add up to
// the top line, and then no share is printed rather than a wrong one.
function revenueMix(segments, total) {
  const t = dollars(total);
  const vals = segments.map((x) => dollars(x.value));
  if (!t || segments.length < 2 || vals.some((v) => v == null)) return null;
  const sum = vals.reduce((a, b) => a + b, 0);
  if (Math.abs(sum / t - 1) > 0.03) return null;
  return vals.map((v) => v / sum);
}
const OUTCOME = { above: ["Beat the top", "up"], inside: ["Inside the range", undefined], below: ["Missed the bottom", "down"], unsettled: ["Not yet settled", undefined] };
// A note under a block: the brief's one caption style (--cap, brief.css).
const note = { marginTop: 12, font: "var(--cap)", color: "var(--ink-3)" };

const fmtEst = (n) => (n == null ? null : `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(Number.isInteger(Math.round(n * 100)) ? 2 : 3)}`);
// "Sep 30, 2026" stays on one line: a phone broke it before the year.
const keepDates = (s) => s.replace(/\b([A-Z][a-z]{2}) (\d{1,2}), (\d{4})\b/g, "$1\u00a0$2,\u00a0$3");
// A read line's "·" stays with the item before it, never opening a line, and a
// figure ("$352.50", "+28%", "33.0%") and a trailing "YoY" stay with the word before them.
const keepDot = (s) => s && s.replace(/ · /g, "\u00a0· ").replace(/ (?=[$+−\-▲▼]?\d|YoY\b|months\b)/g, "\u00a0");
// One date format in the brief: "Nov 9, 2026".
const fmtDay = (d) => {
  const t = d ? new Date(`${d}T12:00:00Z`) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
};
// Stored strings (a filing window, a table note) carry ISO dates; print them the same way.
const isoDates = (s) => String(s ?? "").replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => fmtDay(d) || d);
// Briefs stored before the formatter learned trillions print "$4823.23B".
const trillions = (s) => String(s ?? "").replace(/\$(\d{4,}(?:\.\d+)?)B\b/g, (_, n) => money(Number(n) * 1e9));
// "+7" / "−3.7" with a true minus, for a number the brief stores unsigned.
const signed = (n) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}`;
// "▲16%" and "▲ 14.2%" sat in one row; one pattern, and the arrow never leaves its figure.
const arrow = (s) => (typeof s === "string" ? s.replace(/([▲▼])\s*/, "$1\u00a0") : s);
// Does a headline name this company? The ticker as a word, or the company's
// first word ("Apple", "NVIDIA"); two words when the first is a common one.
// ponytail: misses a brand that differs from the legal name (Alphabet/Google);
// the section then drops, which is the safe side. Add an alias map if that bites.
const COMMON = /^(american|general|first|united|national|international|new|the|bank|global|advanced|applied)$/i;
function namesCompany(text, report) {
  const words = String(report.company || "").replace(/[^\p{L}\p{N}&' -]/gu, " ").split(/\s+/).filter(Boolean);
  const name = words.length && COMMON.test(words[0]) ? words.slice(0, 2).join(" ") : words[0];
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const t = String(text || "");
  return new RegExp(`\\b${esc(report.ticker)}\\b`).test(t) || (name && name.length > 2 && new RegExp(`\\b${esc(name)}\\b`, "i").test(t));
}
// Finnhub's feed has no sentiment score; the pipeline stores those headlines
// as "mixed". A mark there would present a missing score as a reading.
const scored = (h) => !!h.sentiment && !/^https:\/\/finnhub\.io\//i.test(h.url || "");

// Beat or miss, with the margin. A tie is "met"; the label carries the meaning
// so the color is never the only signal.
function versus(actual, est, fmt) {
  if (actual == null || est == null || !est) return null;
  const d = actual - est;
  const word = d > 0 ? "beat" : d < 0 ? "missed" : "met";
  return { word, cls: d > 0 ? "up" : d < 0 ? "down" : undefined, by: d === 0 ? "" : ` by ${fmt(Math.abs(d))}` };
}

// The six-quarter bars, each one a hit target. The card follows the pointer,
// up and to the right of it, and flips to the other side at a viewport edge.
// Keyboard focus shows the same card, anchored to the bar. Every value in the
// card is a stored fact (EDGAR, the surprise feed, the estimate feed) or blank.
function RunBars({ rows, max }) {
  const [on, setOn] = useState(null);           // { i, x, y }
  const tip = useRef(null);
  const [pos, setPos] = useState({ left: -9999, top: -9999 });

  useLayoutEffect(() => {
    if (!on || !tip.current) return;
    const { width: w, height: h } = tip.current.getBoundingClientRect();
    const gap = 14;
    let left = on.x + gap;
    let top = on.y - gap - h;
    if (left + w > window.innerWidth - 8) left = on.x - gap - w;
    if (top < 8) top = on.y + gap;
    setPos({ left, top });
  }, [on]);

  const r = on ? rows[on.i] : null;
  const rev = r ? versus(r.revenueScale, r.revEst, revenue) : null;
  const epsVs = r ? versus(r.epsAdj, r.epsEst, fmtEst) : null;
  const atBar = (i, el) => {
    const b = el.getBoundingClientRect();
    setOn({ i, x: b.right, y: b.top });
  };

  return (
    <>
      <div className="runbars" onPointerLeave={() => setOn(null)}>
        {rows.map((h, i, a) => (
          <button
            key={h.quarter}
            type="button"
            className={`rb${i === a.length - 1 ? " now" : ""}${on?.i === i ? " hot" : ""}`}
            aria-label={`${h.quarter}: revenue ${h.revenue}${h.eps != null ? `, GAAP EPS ${eps(h.eps)}` : ""}`}
            onPointerMove={(e) => setOn({ i, x: e.clientX, y: e.clientY })}
            onFocus={(e) => atBar(i, e.currentTarget)}
            onBlur={() => setOn(null)}
          >
            <i style={{ height: `${Math.max((h.revenueScale / max) * 100, 8)}%` }} />
          </button>
        ))}
      </div>
      {r && (
        <div className="runtip" ref={tip} role="tooltip" style={{ left: pos.left, top: pos.top }}>
          <div className="rt-h"><b>{r.quarter}</b>{r.filed && <span>filed {fmtDay(r.filed)}</span>}</div>
          <div className="rt-row"><b>{r.revenue}</b><span>Revenue{r.yoy && <em className={r.yoyPositive ? "up" : "down"}> {r.yoy} YoY</em>}</span></div>
          {r.revEst != null && (
            <div className="rt-sub">Street expected {revenue(r.revEst)}{rev && <> · <em className={rev.cls}>{rev.word}{rev.by}</em></>}</div>
          )}
          {r.eps != null && <div className="rt-row"><b>{eps(r.eps)}</b><span>EPS, GAAP diluted</span></div>}
          {r.epsAdj != null && <div className="rt-row"><b>{fmtEst(r.epsAdj)}</b><span>EPS, adjusted</span></div>}
          {r.epsEst != null && (
            <div className="rt-sub">Street expected {fmtEst(r.epsEst)} adjusted{epsVs && <> · <em className={epsVs.cls}>{epsVs.word}{epsVs.by}</em></>}</div>
          )}
          {r.revEst == null && r.epsEst == null && <div className="rt-sub">No Street estimate on file for this quarter.</div>}
        </div>
      )}
    </>
  );
}


// A statement cell: per-share to the cent, a share count in millions, the rest in dollars.
const stVal = (key, c) => (!c ? "—" : /^eps|pershare/i.test(key) ? eps(c.val) : /shares/i.test(key) ? (Math.abs(c.val) >= 1e9 ? `${fixed(c.val / 1e9, 2)}B` : fmtShares(c.val)) : dollarsText(c.val));

export default function ReportView({ report, isPro, onNav, watching, onToggleWatch, rebuild, onRebuild, signedIn, onSignIn, market }) {
  const phone = usePhone();
  const grade = getGrade(report.score);
  const fw = report.forwardOutlook;
  const setup = report.theSetup;
  const hindsightFull = report.hindsight || [];
  // A free reader can still be holding the six-row copy from localStorage.
  // The server trims on GET; this trims on paint, so rows past the brief's
  // own quarter never render an F for a quarter we never graded.
  // The free row is "this quarter only". On a brief built from a 10-K the last
  // stored row can be the quarter before (Apple Q3 2026 held Q2), with no grade
  // and a "since brief" move for a brief that is not this one; then no row.
  const ownQuarter = `${report.quarter} ${report.year}`;
  const hindsight = isPro ? hindsightFull : hindsightFull.slice(-1).filter((h) => h.quarter === ownQuarter);
  // The server ships free readers the last row only (the quarter this brief
  // covers) and Pro the full six. So a short run on a free plan is the gate
  // doing its job, not missing data — and it has to read that way.
  const hindsightLocked = !isPro && hindsightFull.length >= 1;
  // A Pro reader holding a copy trimmed while they were on Free. Rows saved
  // before the `gated` flag existed fall back to the trim's own fingerprint.
  const builtFree = isPro && (report.gated || (!setup && hindsight.length <= 1));
  const rebuildBtn = (
    <>
      <button className="btn btn-out btn-sm" disabled={rebuild === "busy"} onClick={onRebuild}>
        {rebuild === "busy" ? <>Rebuilding <Icon name="working" className="micon-busy" /></> : "Rebuild this brief"}
      </button>
      {rebuild && rebuild !== "busy" && (
        <p style={{ color: "var(--neg)", marginTop: 12, marginBottom: 0 }} role="alert">{rebuild}</p>
      )}
    </>
  );
  const peers = report.peers;
  const insiders = report.insiders;
  const language = report.filingLanguage;
  const diff = report.filingDiff;
  const flags = report.eightK;
  // Everything else on file around the quarter (lib/filings.js). Absent on
  // briefs built before it existed; the part drops out.
  const filed = report.filings && (report.filings.events?.length || report.filings.families?.length) ? report.filings : null;
  const said = report.saidVsDid;
  const shortI = report.shortInterest;
  const move = report.reaction;
  const fund = report.fundamentals;
  const snap = report.analystSnapshot;
  // The other Top Five briefs, free to read; only when the app hands the market data in.
  const freeBriefs = (market?.topFive || []).filter((c) => c?.ticker && c.brief?.quarter && c.brief?.year && c.ticker !== report.ticker);
  const fyDate = snap?.fyEstimateDate ? new Date(`${snap.fyEstimateDate}T12:00:00Z`) : null;
  const fyEnds = fyDate && !Number.isNaN(fyDate.getTime()) ? fyDate.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }) : null;
  const segs = Array.isArray(report.segmentHighlights) ? report.segmentHighlights : [];
  const mix = revenueMix(segs, report.financials?.revenue?.value);
  // Segments that parse but cover visibly less than revenue: say so, or a reader
  // who adds them up finds a gap and reads it as an error (Apple, 4 of 5 regions).
  const segShort = (() => {
    const t = dollars(report.financials?.revenue?.value), v = segs.map((x) => dollars(x.value));
    if (mix || !t || segs.length < 2 || v.some((x) => x == null)) return null;
    const sum = v.reduce((a, b) => a + b, 0);
    return sum < t * 0.97 && sum > t * 0.5 ? money(sum) : null; // under half: likely another period, say nothing
  })();
  const under = Array.isArray(report.undergroundMetrics) ? report.undergroundMetrics.filter((u) => u?.metric) : [];
  const claims = (report.claims || []).filter((c) => c.phrase);

  // The filing this brief was built from. Briefs stored before the field existed have none.
  const src = !report.isDemo && report.source?.form ? report.source : null;
  const annual = src?.form === "10-K";
  // Headlines that name the company; the feed also returns sector and market stories.
  const heads = report.newsSentiment.headlines.filter((h) => namesCompany(h.text, report));
  const headsScored = heads.some(scored);

  const fin = finFigures(report);
  // Measured statements when the brief carries them (lib/statements.js); else null.
  const st = readStatements(report);
  const model = glanceModel(report);
  const trendAll = trendOf(st, ["revenue", "grossProfit", "operatingIncome", "netIncome", "operatingCashFlow", "freeCashFlow"]);
  // A "quarter" brief built from a 10-K with no measured quarter: its figures
  // are the year's, and the page says so before the first number.
  const yearOnly = annual && !model.measured && fin.slice(0, 4).some((f) => /twelve months/i.test(f.note || ""));
  // The headline is the signal's first sentence. One too long to set large
  // (or a summary that is a single long sentence) leaves the company's name
  // as the title; the rest is the first part of chapter one.
  const split = splitLead(report.summary, 160);
  const lead = !split.head && split.rest.length <= 160 ? { head: split.rest, rest: "" } : split;

  // The Full brief's chapters. One with nothing in it drops out and the
  // numbering stays contiguous. This list drives the chapter heads, the
  // contents in the rail and on the phone's sheet, and the Glance's way in.
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const hasMarket = !!(shortI || move || snap || heads.length > 1 || hindsight.length > 0 || hindsightLocked);
  const hasRisks = !!(report.keyRisks.length || flags || insiders || language || diff || filed);
  const READ = {
    quarter: () => `${grade.g} · ${report.score} of 100 · ${grade.label}`,
    numbers: () => fin.filter((f) => !/^n\/a$/i.test(String(f.value).trim())).slice(0, 3).map((f) => `${f.label} ${minus(f.value)}`).join(" · ") + (/twelve|annual|year ended/i.test(fin[0]?.note || "") ? " · twelve months" : ""),
    business: () => segs.slice(0, 3).map((x) => `${x.name} ${minus(String(x.change || x.value)).replace(/ (?=YoY\b)/g, " ")}`).join(" · ") || plural(report.managementSignals.length, "management signal"),
    next: () => [fw?.momentum && `Momentum ${String(fw.momentum).toLowerCase()}`, fw?.guideRev && (/^not provided/i.test(fw.guideRev) ? "no revenue guidance" : `revenue guide ${fw.guideRev.split(/,? for the |; /)[0]}`), said?.lines.length > 0 && said.lines.map((x) => `${x.concept === "revenue" ? "revenue" : "gross margin"} ${OUTCOME[x.outcome][0].toLowerCase()}`).join(", ")].filter(Boolean).join(" · "),
    risks: () => [["High", "Medium", "Low"].map((lv) => [report.keyRisks.filter((r) => r.severity === lv).length, lv.toLowerCase()]).filter(([n]) => n).map(([n, lv]) => `${n} ${lv}`).join(", "), flags && (flags.flags.length ? plural(flags.flags.length, "flagged 8-K") : "no flagged 8-K"), insiders?.openMarket && `insiders net ${insiders.openMarket.net}`].filter(Boolean).join(" · "),
    market: () => [move && `Stock ${signed(move.movePct)}% around the release`, shortI?.changePct != null && `short interest ${signed(shortI.changePct)}%`, snap?.priceTarget?.median && `price target ${snap.priceTarget.median}`].filter(Boolean).join(" · "),
    further: () => [report.deepDiveRecs.length > 0 && plural(report.deepDiveRecs.length, "filing section"), src && `the ${src.form} on EDGAR`, "how a brief is built"].filter(Boolean).join(" · "),
  };
  const chapters = [
    { id: "quarter", title: "The quarter" },
    { id: "numbers", title: "The numbers" },
    (segs.length > 0 || report.managementSignals.length > 0 || under.length > 0) && { id: "business", title: "The business" },
    (fw || said || claims.length > 0) && { id: "next", title: "What’s next" },
    hasRisks && { id: "risks", title: "Risks and red flags" },
    hasMarket && { id: "market", title: "The market" },
    { id: "further", title: "Read further" },
  ].filter(Boolean).map((c, i) => ({ ...c, n: ROMAN[i], read: keepDot(READ[c.id]()) }));
  const numOf = (id) => chapters.find((c) => c.id === id)?.n || "";

  // A link to a chapter (#numbers) or to #full opens Full, so Full can be linked,
  // opened in a new tab and reached by tools that cannot press the switch.
  // A malformed hash ("#%") throws in decodeURIComponent; it opens nothing.
  const hashId = (() => { try { return typeof window === "undefined" ? "" : decodeURIComponent(window.location.hash.slice(1)); } catch { return ""; } })();
  const hashOpens = hashId === "full" || chapters.some((c) => c.id === hashId);
  const [full, setFull] = useState(() => { if (hashOpens) return true; try { return localStorage.getItem("ul-depth") === "full"; } catch { return false; } });
  // A chapter picked from the Glance opens Full there; the jump waits for the chapters to exist.
  const jumpAfter = useRef(hashOpens && hashId !== "full" ? hashId : null);
  const chooseDepth = (v) => {
    setFull(v === "full");
    try { localStorage.setItem("ul-depth", v); } catch { /* private mode: the choice lasts the visit */ }
    // The Glance is a screen or two: from deep in Full it opens at its top, not its foot.
    if (v !== "full") {
      window.scrollTo(0, 0);
      // A section's hash would reopen Full on the next load; the Glance has no sections.
      if (window.location.hash) history.replaceState(history.state, "", window.location.pathname + window.location.search);
    }
  };
  const openFull = (id) => (e) => { e.preventDefault(); history.replaceState(history.state, "", `#${id}`); jumpAfter.current = id; chooseDepth("full"); };
  const land = (id) => {
    const el = id && document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: "start" });
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!full || !jumpAfter.current) return;
    const id = jumpAfter.current;
    jumpAfter.current = null;
    land(id);
  }, [full]);

  const [activeId, setActiveId] = useState(null);
  const secKey = chapters.map((s) => s.id).join(",");
  useEffect(() => {
    // The Glance has no chapters on the page, so none is "the one being read".
    if (!full) { setActiveId(null); return; }
    const els = chapters.map((s) => document.getElementById(s.id)).filter(Boolean);
    if (!els.length) return;
    // On a phone the section bar names the chapter under it, so the line sits
    // just below the bar (44px) rather than a third of the way down.
    const line = phone ? 64 : window.innerHeight * 0.3;
    const pick = () => {
      let current = els[0].id;
      for (const el of els) {
        if (el.getBoundingClientRect().top <= line) current = el.id;
        else break;
      }
      setActiveId(current);
    };
    const band = phone ? `-${line}px 0px -${Math.max(window.innerHeight - line - 1, 0)}px 0px` : "-28% 0px -72% 0px";
    const obs = new IntersectionObserver(pick, { rootMargin: band, threshold: 0 });
    els.forEach((el) => obs.observe(el));
    // A jump that starts and ends in the gap between two chapters crosses
    // nothing the observer watches; the end of the scroll catches it.
    window.addEventListener("scrollend", pick);
    pick();
    return () => { obs.disconnect(); window.removeEventListener("scrollend", pick); };
  }, [secKey, phone, full]); // eslint-disable-line react-hooks/exhaustive-deps

  // The contents list sits in the app's rail on a wide screen (AppHeader owns
  // the slot); below that width The record carries the same list.
  const [railSlot, setRailSlot] = useState(null);
  useEffect(() => { setRailSlot(document.getElementById("rail-slot")); }, []);
  // One list for the rail and the phone's sheet: the chapters. From the Glance
  // a pick opens Full at that chapter; in Full it is a plain jump.
  const contents = (pick) => (
    <ul className="contents">
      {chapters.map((s) => (
        <li key={s.id}>
          <a href={`#${s.id}`} className={activeId === s.id ? "on" : undefined} aria-current={activeId === s.id ? "location" : undefined} onClick={pick ? pick(s.id) : full ? undefined : openFull(s.id)}>
            <i>{s.n}</i>{s.title}
          </a>
        </li>
      ))}
    </ul>
  );

  // Phone: a bar that names the chapter you are in and opens the contents as
  // a sheet. A pick closes the sheet first; the jump waits for it to be gone,
  // because the sheet's scroll lock puts the page back where it was.
  const [sheet, setSheet] = useState(false);
  const jumpTo = useRef(null);
  const pickSection = (id) => (e) => { e.preventDefault(); jumpTo.current = id; setSheet(false); };
  const afterSheet = (open) => {
    if (open) { jumpTo.current = null; return; }
    if (!jumpTo.current) return;
    if (full) land(jumpTo.current);
    else { jumpAfter.current = jumpTo.current; chooseDepth("full"); }
  };
  const here = chapters.find((x) => x.id === activeId);
  const depth = <Segmented label="How much to show" value={full ? "full" : "glance"} options={DEPTH} onChange={chooseDepth} />;

  // A section of Full: its numeral and title and, once, who is speaking in it.
  // These seven are the page's only named blocks: what sits inside one is prose,
  // a drawing, or a disclosure that opens on a press. A plain function, not a
  // component: a component defined in render would remount every section each
  // time the contents re-render on scroll.
  const sec = (id, by, body) => {
    const c = chapters.find((x) => x.id === id);
    if (!c) return null;
    return (
      <section className="pl sx" id={id}>
        <header className="sx-h">
          <h2><i>{c.n}</i>{c.title}</h2>
          {by && <p className="sx-by">{by}</p>}
        </header>
        <div className="doc sx-b">{body}</div>
      </section>
    );
  };
  // The span the panel's rows cover, said once under the headline.
  const period = model.pairs[0]?.period || "";
  const sourceLinks = (
    <span className="mh-links">
      {src && safeHref(src.url) && <><a href={safeHref(src.url)} target="_blank" rel="noopener noreferrer">Read the filing</a>{" · "}</>}
      <NavLink to="method" onNav={onNav}>How a brief is built</NavLink>
    </span>
  );
  const claimWatch = model.watch.filter((w) => w.op !== "guide");
  // A Pro lock is one quiet line with a plain link, never a filled button.
  const plansLink = <NavLink to="plans" onNav={onNav} className="linky">See what Pro includes</NavLink>;
  // iii: a figure from outside the statements that opens on a number is a row; the rest stay prose.
  const metrics = under.map((u) => [u, metricRow(u)]);
  const metricRows = metrics.filter(([, r]) => r).map(([, r]) => r);
  const metricProse = metrics.filter(([, r]) => !r).map(([u]) => u);
  // v: ten rows at most with the disclosure open. At rest: the model's risks,
  // flags, new phrases and one row for how much wording changed. Behind the
  // disclosure a row a group: risks that did not fit, wording, filings.
  const freshWords = language ? language.themes.filter((t) => t.emerging) : [];
  const oldWords = language ? language.themes.filter((t) => !t.emerging) : [];
  // Quotes fit to print: whole sentences, no flattened tables, no heading run
  // in, and a passage the filing repeats (or lists as both added and gone) once.
  const quotes = (list, kind) => (list || []).map((q) => ({ kind, section: q.section, text: cleanQuote(q.text) })).filter((q) => q.text);
  const wordQuotes = uniqueQuotes([...quotes(diff?.added, "Added"), ...quotes(diff?.removed, "Gone")]);
  // Three passages a kind under one label; the rest are counted and the filing linked.
  const quoteKinds = ["Added", "Gone"].map((kind) => {
    // ponytail: a bare number left between two words is most often a page number the
    // strip could not prove ("voters in 73 San Francisco"); such a passage goes last, so
    // it is shown only when fewer than three clean ones exist.
    const bare = (q) => /[a-z,] \d{1,3} [A-Za-z]/.test(q.text);
    const all = wordQuotes.filter((q) => q.kind === kind).sort((x, y) => bare(x) - bare(y)), shown = all.slice(0, 3);
    return { kind, shown, more: all.length - shown.length, from: [...new Set(shown.map((q) => q.section))] };
  }).filter((k) => k.shown.length > 0);
  // A risk that names the person a flagged 8-K names is that flag's event: it is
  // printed once, under the flag, in the model's words, and the flag's own quote is left out.
  const flagPeople = (flags?.flags || []).map((f) => personIn(f.quote));
  const flagOf = (risk) => flagPeople.findIndex((who) => namesPerson(risk.text, who));
  const ownRisks = report.keyRisks.filter((risk) => flagOf(risk) < 0);
  const flagRisks = report.keyRisks.filter((risk) => flagOf(risk) >= 0);
  const hasWording = oldWords.length > 0 || wordQuotes.length > 0;
  const hasFilings = Boolean(insiders || filed);
  const fixedRows = (flags?.flags.length || 0) + freshWords.length + (diff?.sections.length ? 1 : 0) + (hasWording ? 1 : 0) + (hasFilings ? 1 : 0);
  const riskFit = Math.max(10 - fixedRows, 0);
  const riskRoom = ownRisks.length > riskFit ? Math.max(riskFit - 1, 0) : riskFit;   // risks left over take a row of their own
  const riskRows = ownRisks.slice(0, riskRoom);
  const moreRisks = ownRisks.slice(riskRoom);
  // ii: the brief's key figures, less every one a chart or table in the section
  // already prints (the same string). A brief with no statements keeps them all.
  const FIN_LABEL = { "Gross Margin": "Gross margin", "Op. Margin": "Operating margin", "EPS (Diluted)": "Diluted EPS", "Cash & Equiv.": "Cash and equivalents", "Free Cash Flow": "Free cash flow" };
  const figureIn = (t) => String(t ?? "").match(/[−-]?\$[\d,.]+[KMBT]?|[\d.]+%|[\d.]+x/g) || [];
  const printed = new Set(!st ? [] : [
    ...model.pairs.flatMap((r) => [r.nowText, r.agoText]), model.eps?.nowText, model.eps?.agoText,
    model.cash?.flow?.in.text, model.cash?.flow?.outText, ...(model.cash?.flow?.outs || []).map((o) => o.text), model.cash?.balance?.nowText, model.cash?.balance?.agoText,
    ...[...st.income, ...st.balance, ...st.cash].flatMap((l) => ["cur", "ya", "prior", "ttm"].map((k) => l[k] && stVal(l.key, l[k]))),
    ...(fund ? [...fund.valuation, ...fund.quality].flatMap((r) => [...figureIn(trillions(r.value)), ...figureIn(trillions(r.basis))]) : []),
  ].filter(Boolean).map((x) => minus(String(x))));
  const keyFigures = fin.filter((f) => !printed.has(minus(String(f.value)))).map((f) => ({ ...f, label: FIN_LABEL[f.label] || f.label }));
  const segTable = (
    <>
      {/* A row a segment, in the panel's own form: name, bar, figure, and the model's note under it. */}
      <Panel className="gp-full"><SegmentRows segs={segs} mix={mix} /></Panel>
      {(segShort || mix || segs.some((x) => /yoy|year/i.test(x.change))) && (
        <p style={note}>
          {segs.some((x) => /yoy|year/i.test(x.change)) && "Changes are against a year earlier. "}
          {segShort && <>These segments add to {segShort} of the {report.financials.revenue.value} reported revenue{report.financials.revenue.note ? ` (${report.financials.revenue.note})` : ""}; the brief lists the largest, not every one. The full table is in the filing.</>}
          {mix && <>Share is each segment's revenue over the segments' total, which matches the quarter's reported revenue of {report.financials.revenue.value}.</>}
        </p>
      )}
    </>
  );

  const actions = (
    <>
      {/* Same icon slot either way: the download arrow swings a quarter
          turn to point at the plans page when the export is out of
          reach, so the gate reads as a redirect rather than a dead end. */}
      {isPro
        ? <button className="btn btn-out btn-sm" onClick={() => window.print()}>
            <Icon name="arrowDown" />Save as PDF
          </button>
        : <button className="btn btn-out btn-sm" onClick={() => onNav("plans")}>
            <Icon name="arrowRight" />Save as PDF · Pro
          </button>}
      <button
        className="btn btn-out btn-sm"
        aria-pressed={watching}
        onClick={() => onToggleWatch(report.ticker)}
      >
        <Icon name={watching ? "check" : "plus"} />
        {watching ? "On watchlist" : "Add to watchlist"}
      </button>
    </>
  );

  const runMax = Math.max(...hindsight.map((h) => h.revenueScale || 0), 1);
  const guide = fw ? [["Revenue", fw.guideRev], ["Margin", fw.guideMargin], ["Capital expenditure", fw.guideCapex]].filter(([, v]) => v) : [];
  const noGuide = guide.length > 0 && guide.every(([, v]) => /^not provided\.?$/i.test(String(v).trim()));
  // The three statements as one table, a body each: this period, a year ago,
  // and on Pro the prior quarter and twelve months. One name on the table; the
  // note under it gives each statement's periods, and a line on another period
  // (EPS over twelve months) says so itself.
  const stAll = () => {
    const groups = [["Income statement", st.income], ["Balance sheet", st.balance], ["Cash flow", st.cash]].filter(([, rows]) => rows.length);
    const all = groups.flatMap(([, rows]) => rows);
    const cols = [["cur", "Now"], ["ya", "A year ago"], ["prior", "Prior quarter"], ["ttm", "Twelve months"]].filter(([k]) => all.some((l) => l[k]));
    return (
      <>
        <table className={`fig st-t stk st-${cols.length}`}>
          <thead><tr><th scope="col">Income, balance sheet and cash flow</th>{cols.map(([k, t]) => <th scope="col" key={k}>{t}</th>)}</tr></thead>
          {groups.map(([name, rows]) => (
            <tbody key={name}>
              {rows.map((l) => (
                <tr key={l.key}>
                  <th scope="row" className="n">{l.label}{l.cur.periodLabel && l.cur.periodLabel !== rows[0].cur.periodLabel && <span className="sub">{keepDates(isoDates(l.cur.periodLabel))}</span>}</th>
                  {cols.map(([k, t]) => <td key={k} data-label={t}>{stVal(l.key, l[k])}</td>)}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
        <p style={note}>{groups.map(([name, rows]) => `${name}: ${cols.map(([k, t]) => [t, rows.find((l) => l[k]?.periodLabel)?.[k].periodLabel]).filter(([, pl]) => pl).map(([t, pl]) => `${t.toLowerCase()}, ${keepDates(isoDates(pl))}`).join("; ")}`).join(". ")}.</p>
      </>
    );
  };

  return (
    <div className="wrap">
      {/* Screen-invisible. It is the whole page when a free plan prints — see
          the print block in global.css. */}
      <div className="print-gate">
        Saving a brief as a PDF is part of Underline Pro.
        <small>
          {report.company} · {report.quarter} {report.year} — read the full brief at underline.takramer.workers.dev.
          Pro is ${PRICE.quarter} a quarter and includes PDF export, The Setup, and six quarters of Hindsight.
        </small>
      </div>

      {phone && (
        <div className="secbar no-print">
          <button className="secbar-at" onClick={() => setSheet(true)} aria-haspopup="dialog">
            <span className="sr-only">Contents, now at </span>
            {!here
              ? <span>{report.ticker} · {report.quarter} {report.year}</span>
              : <span><i>{here.n}</i>{here.title}</span>}
            <Icon name="chevronDown" size={14} />
          </button>
          {depth}
          <PhoneSheet open={sheet} onOpenChange={setSheet} onOpenChangeComplete={afterSheet} finalFocus={() => !jumpTo.current} title="In this brief">
            {contents(pickSection)}
            <div className="sheet-foot">
              <nav aria-label="Sections" onFocus={(e) => revealTab(e.currentTarget, e.target, true)}>
                {NAV.map(([label, to]) => <NavLink key={to} to={to} onNav={(v) => { setSheet(false); onNav(v); }}>{label}</NavLink>)}
              </nav>
            </div>
          </PhoneSheet>
        </div>
      )}

      {/* The masthead: the brief's title, the largest type on the page. Under it
          the Glance is one panel on one screen; Full is the seven sections. */}
      <header className={`pl pl-top mh${full ? "" : " is-glance"}`}>
        {/* On a phone the bar above already names the brief. The row is the same
            in Glance and Full, so the title does not move when the reader switches. */}
        {!phone && <div className="pl-id">
          <span className="pl-meta">
            <span className="chip">{report.ticker}</span>
            <span>{report.company}</span>
            <span>{report.quarter} {report.year}{annual && " · from the annual report (10-K)"}</span>
          </span>
          {!phone && <span className="pl-depth no-print">{actions}{depth}</span>}
        </div>}
        <h1>{lead.head || report.company}</h1>
        {report.verdict && <p className="bm-verdict">{report.verdict}</p>}
        {full ? (
          // Deliberately NOT `no-print`: a printed brief carries a grade too,
          // and that copy is the one that gets forwarded.
          <p className="mh-line" style={{ "--gr": grade.c }}>
            <b>{grade.g}</b> {report.score} of 100 · {grade.label}. The grade is for the quarter, not the stock.
            {phone && <> {report.company}, {report.quarter} {report.year}.</>}
            {src && <> Written by a model from the <span style={{ whiteSpace: "nowrap" }}>{src.form}</span>{src.filed && <> filed {keepDates(fmtDay(src.filed) || "")}</>}, on {keepDates(report.generatedAt || "")}.</>}
            {" "}{sourceLinks}
          </p>
        ) : (
          // One period for the whole panel, said once. A row on another span says so itself.
          <p className="mh-line">
            {cap(period)}{period && ". "}
            {model.pairs.some((p) => p.ago > 0) && "Ticks mark a year earlier. "}
            {yearOnly && "The annual report prints the full year, so these are twelve-month figures."}
          </p>
        )}

        {!full && <Glance score={report.score} lines={report.scorecard.breakdown} model={model} />}
        {!full && (
          <div className="gl-foot">
            <a className="btn" href="#full" onClick={openFull("quarter")}>Read the full brief<Icon name="arrowRight" /></a>
            <p>
              {report.isDemo
                ? "The figures above are placeholders, not this company's filing."
                : <>A model’s reading of the {src?.form || "filing"}{src && safeHref(src.url) && <> · <span className="mh-links"><a href={safeHref(src.url)} target="_blank" rel="noopener noreferrer">Read the filing</a></span></>}</>}
            </p>
          </div>
        )}
        {phone && <div className="pl-acts no-print">{actions}</div>}
      </header>

      {/* Nothing generates these any more — the mock fallback is gone. Kept for
          briefs already sitting in an archive from when it existed. Deliberately
          NOT `no-print`: a printed page of invented figures is the copy most
          likely to be forwarded to somebody, so it is the last place to drop the
          warning. */}
      {report.isDemo && (
        <div className="notice notice-warn" style={{ marginBottom: 20 }}>
          <span aria-hidden="true">⚠</span>
          <div>
            <div style={{ fontWeight: 700 }}>Demo data. Not this company's filing.</div>
            <div>Every figure below is invented. It was generated when live SEC data wasn't available for {report.ticker} {report.quarter} {report.year}. Do not rely on any number in this brief.</div>
          </div>
        </div>
      )}

      {railSlot && createPortal(<div className="rail-toc no-print"><span className="pl-lab">In this brief</span>{contents()}</div>, railSlot)}

      {full && (
        <>
          {/* Below the rail's width the sections are listed here; the rail carries them above it. */}
          <nav className="pl rec-pl" id="record" aria-label="Sections">
            <ol className="rec">
              {chapters.map((c) => (
                <li key={c.id}>
                  <a href={`#${c.id}`}>
                    <i>{c.n}</i>
                    <b>{c.title}</b>
                    <span>{c.read}</span>
                    <Icon name="arrowDown" size={13} />
                  </a>
                </li>
              ))}
            </ol>
          </nav>

          {/* ── i · The quarter ── */}
          {sec("quarter", "Written and graded by the model. Measured checks cap the grade.", (
            <>
              {lead.rest && <p className="lede-p">{lead.rest}</p>}
              {report.detail && <p className="lede-p">{report.detail}</p>}
              <GradeScale score={report.score} lines={report.scorecard.breakdown} reasons />
              {!report.theSetup && claims.length > 0 && (
                <p style={note}>Next quarter's filing settles {claims.length === 1 ? "one claim" : `${claims.length} claims`}: {claims.map((c) => c.phrase.replace(/ next quarter$/i, "")).join("; ")}.</p>
              )}
              {/* The Setup, the one part that reads forward. A lock is one quiet line, never a panel. */}
              {isPro && setup?.scenarios?.length > 0 ? (
                <Rest>
                  <Part label={`The Setup: ${plural(setup.scenarios.length, "scenario")} for next quarter`}>
                    <p className="doc-quiet">A reading of the filing. The company did not publish this as guidance.</p>
                    {/* One list: each scenario opens on its name, so the names are rows, not heads. */}
                    <div className="rows">
                      {setup.scenarios.map((s, i) => (
                        <div key={i}>
                          <p>
                            <strong style={{ color: s.direction === "up" ? "var(--pos)" : s.direction === "down" ? "var(--neg)" : "var(--warn)" }}>{s.title}.</strong>
                            {s.odds && <> {s.odds}.</>} {s.body}
                            {s.watch && <span className="quote">Watch: {s.watch}</span>}
                          </p>
                        </div>
                      ))}
                      {setup.gradeMover && <div><p><strong>What would move the grade.</strong> {setup.gradeMover}</p></div>}
                    </div>
                  </Part>
                </Rest>
              ) : isPro ? (
                // Pro, but this brief has no Setup: it was written on the free
                // plan, and the Setup is composed at generation time.
                <div className="lock"><span>This brief was built before you went Pro, so it has no Setup. A brief we already hold costs you nothing to rebuild.</span>{rebuildBtn}</div>
              ) : (
                <p className="lock"><span className="tag-box">Pro</span>The Setup: three scenarios for next quarter, what would confirm each, and what would move the grade. {plansLink}</p>
              )}
            </>
          ))}

          {/* ── ii · The numbers ── */}
          {sec("numbers", "Measured from SEC filings. The opening note is the model’s.", (
            <>
              {report.financialsNote && <p>{report.financialsNote}</p>}
              <Panel className="gp-full">
                <MoneyRows rows={[...model.pairs, ...(model.eps ? [model.eps] : [])]} period={period} detail />
                {model.strip && <DollarRow strip={model.strip} detail />}
                {model.cash && <CashRows cash={model.cash} period={period} detail scale={moneyTop(model.pairs)} />}
                {/* Eight quarters (Pro): rows of the same panel, a measure each. */}
                {trendAll && <TrendRows trend={trendAll} />}
              </Panel>
              <p style={note}>
                {cap(period)}{period && ". "}
                {model.pairs.some((p) => p.ago > 0) && "The tick on each bar marks a year earlier. "}
                {yearOnly && "The annual report prints the full year, so these are twelve-month figures."}
              </p>
              {/* One disclosure: the statements as one table, the brief's own key
                  figures with the ratios as another, and standing as rows. */}
              <Rest>
                {st && stAll()}
                <table className="fig fund">
                  <thead><tr><th scope="col">{fund ? (keyFigures.length ? "Key figures, valuation and returns" : "Valuation and returns") : "Key figures"}</th><th scope="col">{report.ticker}</th></tr></thead>
                  <tbody>
                    {keyFigures.map((f) => (
                      <tr key={f.label}>
                        <th scope="row" className="n">{f.label}<span className="sub">{[f.note && keepDates(f.note), f.change && minus(f.change)].filter(Boolean).join(" · ")}</span></th>
                        <td>{/^n\/a$/i.test(String(f.value).trim()) ? "Not reported" : minus(f.value)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {fund && [fund.valuation, fund.quality].map((rows, i) => rows.length > 0 && (
                    <tbody key={i}>
                      {rows.map((r) => (
                        <tr key={r.label}>
                          <th scope="row" className="n">{r.label}<span className="sub">{trillions(r.basis)}</span></th>
                          <td>{trillions(r.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
                {fund && (
                  <p style={note}>
                    {keyFigures.length > 0 && "The first rows are figures the written brief quotes that no chart or table above prints. "}The ratios are worked out from the filing's own figures.
                    {fund.asOf
                      ? <> Price is ${fund.asOf.close.toFixed(2)}, the close on {keepDates(fmtDay(fund.asOf.date) || "")}: the last close on or before the day this filing reached the SEC, so the multiples are as of that day, not today.</>
                      : fund.unpriced ? <> No multiples: {fund.unpriced.charAt(0).toLowerCase() + fund.unpriced.slice(1)}</> : null}
                    {" "}Twelve-month figures are the last fiscal year plus this year to date, less the same stretch a year earlier, all from SEC XBRL.
                    {" "}n/m means the multiple of a loss or of negative equity, which has no meaning. Not a valuation call; the grade is about the quarter.
                  </p>
                )}
                {peers && (
                  <>
                    <Panel className="gp-full"><StandingRows metrics={peers.metrics} /></Panel>
                    <p style={note}>Each bar runs to the company's percentile among US filers of the same period, from SEC XBRL frames; the line in the middle is the median filer. Size puts every large company at the top: compare the margin rows.</p>
                  </>
                )}
              </Rest>
              {!isPro && st?.locked && (
                <p className="lock"><span className="tag-box">Pro</span>Every statement line against the prior quarter and the last twelve months, and eight quarters of trend. {plansLink}</p>
              )}
            </>
          ))}

          {/* ── iii · The business ── */}
          {sec("business", "Names and figures from the filing, chosen and described by the model.", (
            <>
              {/* Segments once: a row each with its share, figure and change, the model's note under it. */}
              {segs.length > 0 && segTable}
              {/* Figures from outside the statements that open on a number: rows of the same form. */}
              {metricRows.length > 0 && <Panel className="gp-full"><MetricRows rows={metricRows} /></Panel>}
              {/* Management's signals, and any such figure that is words, as prose. */}
              {(report.managementSignals.length > 0 || metricProse.length > 0) && (
                <div className="rows ug">
                  {report.managementSignals.map((sig, i) => <div key={i}><p>{sig}</p></div>)}
                  {metricProse.map((u) => (
                    <div key={u.metric}>
                      <p><strong>{u.metric}:</strong> {u.value}{u.trend && <>. {u.trend}</>}. {u.reason}</p>
                    </div>
                  ))}
                </div>
              )}
            </>
          ))}

          {/* ── iv · What's next ── */}
          {sec("next", "Written by the model. Guidance and results are from the filings.", (
            <>
              {fw?.momNote && <p>{fw.momNote}</p>}
              {/* The brief's own call. */}
              {fw?.consensusView && <blockquote className="pull">{fw.consensusView}</blockquote>}
              {guide.length > 0 && !noGuide && (
                <>
                  <p className="doc-quiet">Management’s guidance for next quarter, from the earnings release:</p>
                  {/* "Margin", not "Operating margin": the value says which margin was guided (NVIDIA guides gross). */}
                  <div className="rows">
                    {guide.map(([k, v]) => <div key={k}><b className="lv">{k === "Capital expenditure" ? "Spending" : k}</b><p>{v}</p></div>)}
                  </div>
                </>
              )}
              {said?.lines.length > 0 && (
                <>
                  <SaidLedger lines={said.lines} />
                  <p style={note}>
                    What management guided last quarter against what this filing reports. Guidance from the earnings release filed <time dateTime={said.release.date}>{fmtDay(said.release.date) || said.release.date}</time>; actuals are this quarter's three-month figures from SEC XBRL.
                  </p>
                </>
              )}
              {/* Nothing to show is one quiet line, not a section each. */}
              {(noGuide || (said && !said.lines.length)) && (
                <p className="doc-quiet">
                  {noGuide && `No guidance for next quarter on ${guide.map(([k]) => k.toLowerCase()).join(", ").replace(/, ([^,]+)$/, " or $1")}. `}
                  {said && !said.lines.length && "Last quarter's release gave no revenue or gross margin guidance to settle."}
                </p>
              )}
              {claimWatch.length > 0 && (
                <>
                  <p className="doc-quiet">The next filing settles {claimWatch.length === 1 ? "this" : "these"}:</p>
                  <Panel className="gp-full"><WatchRows items={claimWatch} detail /></Panel>
                </>
              )}
              {/* One list behind the disclosure: what else is ahead, then the model's questions. */}
              <Rest>
                {(fw?.catalysts?.length > 0 || fw?.callQuestions?.length > 0) && (
                  <div className="rows">
                    {(fw.catalysts || []).map((c, i) => <div key={`a${i}`}><b className="lv">Ahead</b><p>{c}</p></div>)}
                    {(fw.callQuestions || []).map((q, i) => (
                      <div key={`q${i}`}><b className="lv" style={{ color: "var(--brand)" }}>Q{i + 1}</b><p>{q}</p></div>
                    ))}
                  </div>
                )}
                {fw?.callQuestions?.length > 0 && <p style={note}>The questions are the model's, for the next earnings call. No analyst asked them.</p>}
              </Rest>
            </>
          ))}

          {/* ── v · Risks and red flags ── */}
          {sec("risks", "Risks written by the model. Flags, insiders and filings are measured.", (
            <>
              {/* At rest: the risks, any flagged 8-K, any phrase new to the filings, and
                  one row for how much of the filing's wording changed. */}
              {(riskRows.length > 0 || flags?.flags.length > 0 || freshWords.length > 0 || diff) && (
                <div className="rows">
                  {riskRows.map((risk, i) => {
                    const c = risk.severity === "High" ? "var(--neg)" : risk.severity === "Medium" ? "var(--warn)" : "var(--ink-3)";
                    return (
                      <div key={i}>
                        <b className="lv" style={{ color: c }}>{risk.severity}</b>
                        <p>{risk.text}</p>
                      </div>
                    );
                  })}
                  {flags?.flags.map((f, fi) => {
                    const reads = flagRisks.filter((risk) => flagOf(risk) === fi);
                    const told = flagRisks.some((risk) => namesPerson(risk.text, flagPeople[fi]));
                    const quote = told ? null : cleanQuote(f.quote);
                    return (
                      <div key={`${f.url}-${f.item}`}>
                        <b className="lv" style={{ color: f.severity === "red" ? "var(--neg)" : "var(--warn)" }}>{f.severity === "red" ? "Red flag" : "Flag"}</b>
                        <p>
                          <strong>{f.label}</strong> — 8-K Item {f.item}, filed <time dateTime={f.date}>{fmtDay(f.date) || f.date}</time>. {safeHref(f.url) && <a href={safeHref(f.url)} target="_blank" rel="noopener noreferrer">Read the 8-K</a>}
                          {reads.map((risk, i) => <span key={i} className="quote">{risk.text}</span>)}
                          {quote && <span className="quote">“{quote}”</span>}
                        </p>
                      </div>
                    );
                  })}
                  {freshWords.map((th) => (
                    <div key={th.phrase}>
                      <b className="lv" style={{ color: "var(--neg)" }}>New</b>
                      <p><strong>“{th.phrase}”</strong> is new in the filings: {plural(th.recent, "filing")} in the last twelve months, {th.allTime} since 2001.</p>
                    </div>
                  ))}
                  {diff?.sections.length > 0 && (
                    <div>
                      <b className="lv">Changed</b>
                      <div className="grp">
                        {diff.sections.map((x) => (
                          <p key={x.key}><strong>{x.label}:</strong> {x.addedShare}% of its {x.sentences} sentences are new against the {diff.against.form} for the period ended <time dateTime={diff.against.period}>{fmtDay(diff.against.period) || diff.against.period}</time>, and {x.removedShare}% were dropped.</p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {flags && (
                <p style={note}>
                  {!flags.flags.length && "No auditor change, restatement, senior officer departure, impairment, restructuring, cyber incident or listing notice was filed on an 8-K in the window. "}
                  8-K filings {isoDates(flags.window)}, from SEC EDGAR. {flags.routine > 0 && `${flags.routine} officer filing${flags.routine > 1 ? "s" : ""} about pay or appointments left out. `}
                  {flags.skipped > 0 && `${flags.skipped} more officer filing${flags.skipped > 1 ? "s" : ""} not read. `}
                  {language && !freshWords.length && "No new risk phrases in the filings."}
                </p>
              )}
              {/* Everything else behind the one disclosure: a row a group, the
                  group's name as the row's label, its items as lines inside it. */}
              <Rest>
                {(moreRisks.length > 0 || hasWording || hasFilings) && (
                  <div className="rows rec-rows">
                    {moreRisks.length > 0 && (
                      <div>
                        <b className="lv">Risks</b>
                        <div className="grp">{moreRisks.map((risk, i) => <p key={i}><strong>{risk.severity}.</strong> {risk.text}</p>)}</div>
                      </div>
                    )}
                    {hasWording && (
                      <div>
                        <b className="lv">Wording</b>
                        <div className="grp">
                          {oldWords.map((th) => (
                            <p key={th.phrase}><strong>“{th.phrase}”</strong> is in {th.recent ? plural(th.recent, "filing") : "no filing"} of the last twelve months and {th.allTime} since 2001{th.dormant ? ": dormant" : ": it recurs"}.</p>
                          ))}
                          {quoteKinds.map((k) => (
                            <Fragment key={k.kind}>
                              <p className="sub">{k.kind}, from {k.from.join(" and ")}</p>
                              {k.shown.map((q, i) => <p key={i}>“{q.text}”</p>)}
                              {k.more > 0 && <p className="sub">{src && safeHref(src.url) ? <a href={safeHref(src.url)} target="_blank" rel="noopener noreferrer">{k.more} more in the filing</a> : `${k.more} more in the filing`}</p>}
                            </Fragment>
                          ))}
                        </div>
                      </div>
                    )}
                    {hasFilings && (
                      <div>
                        <b className="lv">Filings</b>
                        <div className="grp">
                          {insiders && (
                            <>
                              <p>
                                {insiders.openMarket
                                  ? <><strong>Open-market trades: net {insiders.openMarket.net}.</strong> {insiders.openMarket.buys ? `${plural(insiders.openMarket.buys, "purchase filing")} (${insiders.openMarket.buyValue})` : "No purchases"}, {insiders.openMarket.sells ? `${plural(insiders.openMarket.sells, "sale filing")} (${insiders.openMarket.sellValue})` : "no sales"}. </>
                                  : <>No open-market insider trades in the window. </>}
                                From SEC Form 4, {isoDates(insiders.window)}. Grants, option exercises, gifts and shares withheld for tax are pay, not a decision to buy or sell{insiders.routineCount > 0 && `: ${insiders.routineCount} such filings left out`}.
                                {insiders.truncated > 0 && ` Summarised from the first ${insiders.form4Count - insiders.truncated} of ${insiders.form4Count} Form 4s.`}
                                {insiders.majorHolderFilings > 0 && ` ${insiders.majorHolderFilings} Schedule 13D/13G filing${insiders.majorHolderFilings > 1 ? "s" : ""} by >5% holders.`}
                              </p>
                              {insiders.openMarket && insiders.topActors.map((a) => (
                                <p key={`${a.name}-${a.action}`}><strong>{a.name}</strong>, {a.role}: {a.action === "buy" ? "bought" : "sold"} {a.value}.</p>
                              ))}
                            </>
                          )}
                          {filed && (
                            <>
                              {filed.events.map((e) => (
                                <p key={e.url}>
                                  <strong>{e.labels.map((l, i) => (i ? l[0].toLowerCase() + l.slice(1) : l)).join("; ")}</strong> · 8-K Item{e.items.length > 1 ? "s" : ""} {e.items.join(", ")}, filed {fmtDay(e.date)}.{" "}
                                  {safeHref(e.url) && <a href={safeHref(e.url)} target="_blank" rel="noopener noreferrer">Read the 8-K</a>}
                                  {e.quotes.map((q) => [q.item, cleanQuote(q.text)]).filter(([, t]) => t).map(([item, t]) => <span key={item} className="quote">“{t}”</span>)}
                                </p>
                              ))}
                              {filed.families.map((r) => (
                                <p key={r.label}>
                                  <strong>{r.label}</strong> · {r.count > 1 ? `${r.count} filings` : "1 filing"} ({r.forms.join(", ")}), latest {fmtDay(r.latest.date)}.{" "}
                                  {safeHref(r.latest.url) && <a href={safeHref(r.latest.url)} target="_blank" rel="noopener noreferrer">Read the latest</a>}
                                </p>
                              ))}
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {(language || diff || filed) && (
                  <p style={note}>
                    {language && "Phrase counts are filings containing the phrase, from SEC full-text search; presence is not severity. "}
                    {diff && "Wording is compared sentence by sentence with numbers and dates masked, so only changed wording counts; quotes are whole sentences from the filings, and a passage gone from a 10-Q's risk factors may still apply, since a 10-Q often repeats only the risks that changed. "}
                    {filed && <>Other filings are SEC EDGAR filings {isoDates(filed.window)}, quoted in the filer's own first sentence.{filed.routine > 0 && ` ${plural(filed.routine, "routine 8-K")} (earnings releases, investor presentations, exhibits) left out.`}{filed.unread > 0 && ` ${plural(filed.unread, "8-K")} listed without a quote, not read.`}</>}
                  </p>
                )}
              </Rest>
            </>
          ))}

          {/* ── vi · The market ── */}
          {sec("market", "From market data feeds. Not written by the model.", (
            <>
              {move && (
                <>
                  <p>
                    The stock moved <strong className={move.movePct >= 0 ? "up" : "down"}>{signed(move.movePct)}%</strong> from
                    the close on <time dateTime={move.before.date}>{fmtDay(move.before.date)}</time> (${Number(move.before.close).toFixed(2)}) to the close on <time dateTime={move.after.date}>{fmtDay(move.after.date)}</time> (${Number(move.after.close).toFixed(2)}), around the earnings release on <time dateTime={move.release}>{fmtDay(move.release)}</time>.
                  </p>
                  {move.verdict === "market-harsher" && <p><strong>The market was harsher than this grade.</strong> A drop this size after a quarter graded this well usually means the market was pricing in more than the filing delivered, or reacting to guidance.</p>}
                  {move.verdict === "market-kinder" && <p><strong>The market was kinder than this grade.</strong> A rally this size after a quarter graded this low usually means expectations were lower still, or the outlook outweighed the quarter.</p>}
                  <p style={note}>Closing prices from Yahoo Finance. The price move is not an input to the grade.</p>
                </>
              )}
              {/* Short interest and the price target at rest, as two rows of the panel. */}
              {(shortI || snap?.priceTarget?.median) && (
                <Panel className="gp-full"><MarketRows shortI={shortI} target={snap?.priceTarget} close={move ? Number(move.after.close) : 0} /></Panel>
              )}
              <Rest>
                {snap && (snap.nextQRevEstimate || (fyEnds && (snap.fyRevEstimate || snap.fyEpsEstimate)) || snap.beatHistory || snap.recentGrades?.length > 0) && (
                  <div className="kvs">
                    {/* Briefs generated before the FMP /stable migration stored a real
                        next-quarter figure under the old key. Keep rendering it with
                        its own label rather than dropping the row or relabelling a
                        quarterly number as annual. */}
                    {!(fyEnds && snap.fyRevEstimate) && snap.nextQRevEstimate && (
                      <div className="kv"><span>Next-Q consensus</span><b>{snap.nextQRevEstimate}</b></div>
                    )}
                    {/* A full-year estimate with no year reads as next year's. The
                        feed's date says which fiscal year (it can be five out); with
                        no date the rows are left out rather than guessed at. */}
                    {fyEnds && snap.fyRevEstimate && (
                      <div className="kv"><span>Analysts’ revenue estimate · fiscal year ending {fyEnds}</span><b>{snap.fyRevEstimate}</b></div>
                    )}
                    {fyEnds && snap.fyEpsEstimate && (
                      <div className="kv"><span>Analysts’ EPS estimate · fiscal year ending {fyEnds}</span><b>{snap.fyEpsEstimate}</b></div>
                    )}
                    {/* A sentence, not a figure, and no label: it names itself, and a label made a third sub-head in vi. */}
                    {snap.beatHistory && <p className="kv-note">{String(snap.beatHistory).replace(/\.?\s*$/, ".")}</p>}
                    {(snap.recentGrades || []).map((g, i) => (
                      <div className="kv" key={`${g.firm}-${g.date}-${i}`}>
                        <span>Rating change · {g.firm}{fmtDay(g.date) && <> · {fmtDay(g.date)}</>}</span>
                        <b>{g.from && g.from !== g.to ? <>{g.from} → {g.to}</> : (g.to || g.action || "—")}</b>
                      </div>
                    ))}
                  </div>
                )}
                {heads.length > 1 && (
                  <Part label={`Headlines naming ${report.ticker}`}>
                    <ul className="heads">
                      {heads.map((item, i) => {
                        const hs = scored(item) ? HEADLINE_SENT[item.sentiment] || HEADLINE_SENT.mixed : null;
                        return (
                          <li key={i}>
                            {hs && (
                              <span className="sym" style={{ color: hs.c }} title={hs.label}>
                                {hs.sym}<span className="sr-only"> {hs.label} sentiment</span>
                              </span>
                            )}
                            {safeHref(item.url)
                              ? <a href={safeHref(item.url)} target="_blank" rel="noopener">{item.text}</a>
                              : <span>{item.text}</span>}
                            <span className="src">{item.source}</span>
                          </li>
                        );
                      })}
                    </ul>
                    <p style={note}>{headsScored && report.sentiment ? `Overall ${String(report.sentiment).toLowerCase()}. ` : ""}From news feeds. Not written by the model.</p>
                  </Part>
                )}
                {hindsight.length > 0 && (
                  <div className="rest-p">
                    <div className="hs">
                      {hindsight.length > 1 && (
                        <div className="hs-run">
                          <RunBars rows={hindsight.slice(-6)} max={runMax} />
                          <p style={note}>Revenue, {hindsight[0]?.quarter} to {hindsight[hindsight.length - 1]?.quarter}.</p>
                        </div>
                      )}
                      <div>
                        {/* On a phone each quarter is one block (quarter and grade, then three
                            labelled figures) instead of a table that scrolled sideways. */}
                        <div>
                          <table className="fig stk hs-t">
                            <thead>
                              <tr><th scope="col">Hindsight</th><th scope="col" className="g">Grade</th><th scope="col">Revenue</th><th scope="col">y/y</th><th scope="col">Since brief</th></tr>
                            </thead>
                            <tbody>
                              {hindsight.map((h) => {
                                // The brief's own quarter carries this brief's grade: the stored
                                // row is blank on a first build, before the brief is saved.
                                const sc = h.score ?? (h.quarter === ownQuarter ? report.score : null);
                                const hg = sc == null ? null : getGrade(sc);
                                // The brief's own quarter: the change section ii measured (one decimal), not the feed's rounded one.
                                const own = h.quarter === ownQuarter && model.pairs.find((x) => x.key === "revenue");
                                const yoy = own && own.change && own.nowText === minus(String(h.revenue)) ? own.change.replace(/^\+/, "▲").replace(/^−/, "▼") : h.yoy;
                                return (
                                  <tr key={h.quarter}>
                                    <th scope="row" className="n">{h.quarter}</th>
                                    <td className="g" style={hg ? { color: hg.c, fontWeight: 600 } : undefined}>{hg ? hg.g : "—"}</td>
                                    <td data-label="Revenue">{h.revenue}</td>
                                    <td data-label="y/y" className={h.yoyPositive ? "up" : "down"}>{arrow(yoy)}</td>
                                    <td data-label="Since brief" className={h.since ? (h.sincePositive ? "up" : "down") : undefined}>{arrow(h.since) || "—"}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                        <p style={note}>"Since brief" is the total return from each brief's generation date to today. Not a forecast.</p>
                      </div>
                    </div>
                  </div>
                )}
              </Rest>
              {hindsightLocked ? (
                <p className="lock"><span className="tag-box">Pro</span>Hindsight: {hindsight.length ? "five earlier quarters" : "six quarters"} of grades, revenue and the stock move after each brief. {plansLink}</p>
              ) : builtFree && hindsight.length <= 1 && (
                <div className="lock"><span>This brief was built before you went Pro. Rebuild it to add five more quarters of Hindsight; a brief we already hold costs you nothing.</span>{rebuildBtn}</div>
              )}
            </>
          ))}

          {/* ── vii · Read further ── */}
          {sec("further", report.deepDiveRecs.length > 0 ? "Reading list chosen by the model." : null, (
            <>
              {/* A row links only where there is somewhere to go: its own URL,
                  or the filing this brief was built from when the row points
                  into that same form. Otherwise it is a plain row. */}
              {report.deepDiveRecs.length > 0 && (
                <ul className="reads">
                  {report.deepDiveRecs.map((rec, i) => {
                    const to = safeHref(rec.url) || (src && rec.form === src.form ? safeHref(src.url) : null);
                    const row = (
                      <>
                        <span className="kind">{rec.form}</span>
                        <span>
                          <span className="rt">{rec.section}</span>
                          <span className="rm">{rec.reason}</span>
                        </span>
                        {to && <span className="ext"><Icon name="external" /></span>}
                      </>
                    );
                    return <li key={i}>{to ? <a href={to} target="_blank" rel="noopener noreferrer">{row}</a> : <div className="reads-row">{row}</div>}</li>;
                  })}
                </ul>
              )}
              {/* The filing itself, linked. Briefs built before this field
                  existed have no link to give and say nothing. */}
              {!report.isDemo && safeHref(report.source?.url) && (
                <p className="src-line">
                  Built from {report.company}'s {report.source.form}
                  {report.source.period && <> for the period ended {keepDates(fmtDay(report.source.period) || "")}</>}
                  {report.source.filed && <>, filed with the SEC on {keepDates(fmtDay(report.source.filed) || "")}</>}.{" "}
                  <a href={safeHref(report.source.url)} target="_blank" rel="noopener noreferrer">Read the filing on EDGAR<Icon name="external" size={12} /></a>
                </p>
              )}
              <div className="colophon">
                <p>
                  {report.isDemo
                    ? "The figures above are placeholders, not this company's filing. This brief was built when live SEC data was unavailable."
                    : <>The financial figures above come from the company's own filing with the SEC. Where the filing
                      doesn't answer a question, this brief says N/A rather than
                      inventing a figure.</>}
                </p>
                <p>
                  The measured parts come from the source data. The written parts are a model's
                  reading of the filing, checked before publication. That check blocks invented figures.
                  It does not catch a wrong conclusion. <NavLink to="method" onNav={onNav}>How a brief is built</NavLink>
                </p>
                <p>
                  Underline produces analysis, not investment advice, and is not a registered investment
                  adviser or broker‑dealer. Nothing here is a recommendation to buy or sell any security.
                  Investing carries risk of loss. Consult a licensed advisor before making investment
                  decisions.
                </p>
              </div>
            </>
          ))}
        </>
      )}

      {/* Where a reader lands at the end, at every width. Signed out, the ask
          is the free account. Neither action is filled: the header already
          carries the one filled Sign up. The band has no title and no label,
          so the brief's seven sections stay the page's only named blocks.
          The other free briefs are plain links, so they open in a tab. */}
      <footer className={`brief-end no-print${full ? "" : " be-left"}`} aria-label="Next">
        {(!signedIn || freeBriefs.length > 0) && (
          <p>
            {!signedIn && <>A free account gives you {PLANS.free.briefs} briefs a quarter, on any US-listed company. </>}
            {freeBriefs.length > 0 && "These are free to read now."}
          </p>
        )}
        <div className="be-acts">
          {!signedIn && <button className="btn btn-out" onClick={onSignIn}>Sign up free</button>}
          <NavLink to="home" onNav={onNav} className="btn btn-out">Brief another company</NavLink>
        </div>
        {freeBriefs.length > 0 && (
          <div className="be-free">
            <ul>
              {freeBriefs.map((c) => (
                <li key={c.ticker}>
                  <a href={`/brief/${encodeURIComponent(c.ticker)}/${c.brief.quarter}/${c.brief.year}`}>
                    <b>{c.ticker}</b><span>{c.company}</span><i>{c.brief.quarter} {c.brief.year}</i>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </footer>
    </div>
  );
}
