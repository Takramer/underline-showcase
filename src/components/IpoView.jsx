import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { apiIpo } from "../lib/api.js";
import { Segmented, NavLink } from "./ui.jsx";
import { ipoPath } from "../lib/routes.js";
import Icon from "./Icon.jsx";
import { SkylineLoading } from "./EmptySkyline.jsx";
import { fixed } from "../../lib/money.js";

// The S-1 reader. Everything on this page is lifted from the prospectus by
// lib/s1.js — the filer's own tables and sentences, no model in between. So
// this file never computes a figure the filing does not print, with three
// exceptions it labels: the fair-value share of the net result, the change
// between two columns of the same table, and the multiples at the price range
// (lib/s1.js offerMultiples(): implied value over the filer's twelve months).

const MULT = { billions: 1e9, millions: 1e6, thousands: 1e3 };

// A table's figures in its own units, written the way a person says them.
// A table that states no units ("4,842,415") is in whole dollars: a
// prospectus says "in thousands" whenever it is not. Printing the bare number
// left readers asking which it was.
function money(v, units) {
  if (v == null) return "—";
  // `units` undefined (the offer) or null (no units line) means dollars.
  const m = units == null ? 1 : MULT[units];
  if (!m) return `${v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("en-US")}`;
  const x = Math.abs(v * m);
  const sign = v < 0 ? "−" : "";
  if (x >= 999.95e9) return `${sign}$${fixed(x / 1e12, 2)}T`;
  if (x >= 1e9) return `${sign}$${fixed(x / 1e9, x >= 1e10 ? 1 : 2)}B`;
  if (x >= 1e6) return `${sign}$${fixed(x / 1e6, x >= 1e8 ? 0 : 1)}M`;
  if (x >= 1e3) return `${sign}$${fixed(x / 1e3, 0)}K`;
  return `${sign}$${fixed(x, 0)}`;
}

// What the deal values the company at: the filing's price range times the
// shares it says will exist afterwards. Until a price is printed there is no
// figure, and the row says so rather than borrowing one from elsewhere.
const price = (n) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
// "17.8x to 19.0x"; one figure when the range is a single price.
const mult = ({ low, high }) => (fixed(low, 1) === fixed(high, 1) ? `${fixed(low, 1)}x` : `${fixed(low, 1)}x to ${fixed(high, 1)}x`);
function offerValue(o) {
  if (!o) return null;
  if (o.valueLow != null) {
    return o.valueHigh > o.valueLow ? `${money(o.valueLow)} to ${money(o.valueHigh)}` : money(o.valueLow);
  }
  return null;
}
function offerPrice(o) {
  if (!o || o.priceLow == null) return null;
  const unit = o.per === "share" ? "a share" : o.per === "ADS" ? "per ADS" : "a unit";
  return o.priceHigh > o.priceLow ? `${price(o.priceLow)} to ${price(o.priceHigh)} ${unit}` : `${price(o.priceLow)} ${unit}`;
}

const day = (iso) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "");
const lower = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : "");
// "Nine Months Ended September 30, 2026" is a column heading; in a sentence
// only the month keeps its capital.
const inProse = (period) => period.replace(/^for the /i, "").replace(/\b(Three|Six|Nine|Twelve|Months|Ended|Year|Years|Quarter|Fiscal|The)\b/g, (w) => w.toLowerCase());
const note = { fontSize: "var(--fs-sm)", color: "var(--ink-3)", marginTop: 12 };

// Every section a free reader cannot open, in one plate with one button.
// It used to be a box per section, each with the same button.
function Locked({ items, onNav }) {
  return (
    <div className="locked ipo-locked">
      <ul>
        {items.map(([title, body]) => <li key={title}><b>{title}</b><span>{body}</span></li>)}
      </ul>
      <NavLink className="btn btn-sm" to="plans" onNav={onNav}>See what Pro includes</NavLink>
    </div>
  );
}
const COUNT = ["No", "One", "Two", "Three", "Four"];
// "17 new risk-factor sentences, 5 dropped": only the counts that are not
// zero, so a plate never opens on "0 figures were revised".
function redlineCounts({ revised, rolled, riskAdded, riskRemoved }) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const parts = [
    revised && n(revised, "figure revised for the same period", "figures revised for the same period"),
    rolled && n(rolled, "figure moved to a later period", "figures moved to a later period"),
    riskAdded && n(riskAdded, "new risk-factor sentence", "new risk-factor sentences"),
    riskRemoved && (riskAdded ? `${riskRemoved} dropped` : n(riskRemoved, "risk-factor sentence dropped", "risk-factor sentences dropped")),
  ].filter(Boolean);
  if (!parts.length) return "This amendment against the filing before it, sentence by sentence.";
  const all = parts.join(", ");
  return `Against the filing before it: ${all}. Each shown as it was and as it is now.`;
}

// ─── The list: search, and what was filed lately ────────────────────────────
function Landing({ onOpen, token }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [recent, setRecent] = useState(null);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const signedIn = !!token;

  useEffect(() => {
    let alive = true;
    apiIpo({}, tokenRef.current).then((d) => { if (alive) setRecent(d.recent || []); });
    return () => { alive = false; };
  }, [signedIn]);

  const search = async (e) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2 || busy) return;
    setBusy(true); setErr(null);
    const d = await apiIpo({ q }, token);
    setBusy(false);
    if (d.error) { setErr(d.error); setMatches(null); return; }
    // One clear answer opens straight away; several are a choice.
    if (d.matches?.length === 1) return onOpen(d.matches[0].cik);
    setMatches(d.matches || []);
  };

  return (
    <div className="wrap">
      <section className="pl pl-top">
        <span className="pl-lab">S-1 and F-1 registrations on SEC EDGAR</span>
        <h1 className="pl-h">IPO filings</h1>
        <p className="lede-p">
          A company going public files an S-1. Its headline numbers are true and can still mislead:
          a loss that is mostly an accounting mark, a liability that turns into shares the day the
          deal closes. We read the filing's own tables and footnotes and set them side by side, so
          you can see what each number is made of.
        </p>
        <form className="ipo-find" onSubmit={search} role="search">
          <input
            value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Company name or ticker" aria-label="Company name or ticker" autoComplete="off" spellCheck="false"
            autoCorrect="off" enterKeyHint="search"
          />
          <button className="hm-go" disabled={busy || query.trim().length < 2}>{busy ? "Searching" : "Find filing"} <Icon name={busy ? "working" : "arrowRight"} className={busy ? "micon-busy" : ""} /></button>
        </form>
        {err && <p role="alert" style={{ ...note, color: "var(--neg)" }}>{err}</p>}
      </section>

      {matches && (
        <section className="pl">
          <h2 className="pl-h">{matches.length ? "Which company?" : "No company by that name"}</h2>
          {matches.length === 0 && (
            <p style={note}>EDGAR lists a company under its legal name, which is not always its brand: Instacart files as Maplebear Inc.</p>
          )}
          <div className="ipo-list">
            {matches.map((m) => (
              <NavLink key={m.cik} href={ipoPath(m.cik)} to={m.cik} onNav={onOpen}>
                <b>{m.name || `CIK ${parseInt(m.cik, 10)}`}</b>
                <span className="mono">{m.ticker || ""}</span>
                <Icon name="arrowRight" />
              </NavLink>
            ))}
          </div>
        </section>
      )}

      <section className="pl">
        <h2 className="pl-h">Filed lately</h2>
        {recent == null && <SkylineLoading>Asking EDGAR for the newest filings</SkylineLoading>}
        {recent?.length === 0 && <p style={note}>EDGAR did not answer. The search above still works.</p>}
        {recent?.length > 0 && (
          <>
            <details className="more">
              <summary>How to read this list</summary>
              <p className="lede-p">
              The newest S-1 and F-1 registrations on SEC EDGAR, in the order they arrived. Most are small
              companies; a form ending in /A is an amendment to one already filed. The value is the filing's own
              price range multiplied by the shares it says will exist after the offering. A company usually files
              with the price left blank and fills it in shortly before it lists, so "not priced yet" is the normal
              first state, not a gap in the data.
              </p>
            </details>
            <div className="ipo-list">
              {recent.map((r) => (
                <NavLink key={r.cik} href={ipoPath(r.cik)} to={r.cik} onNav={onOpen} className="ipo-row">
                  <span className="who">
                    <b>{r.name}</b>
                    <span className="mono tk">{r.offer?.ticker || "No ticker yet"}</span>
                  </span>
                  <span className="val">
                    {offerValue(r.offer)
                      ? <><em>{offerValue(r.offer)}</em><small>implied value at {offerPrice(r.offer)}</small></>
                      : offerPrice(r.offer)
                        ? <><em className="dim">{offerPrice(r.offer)}</em><small>{r.offer.per === "share" ? "share count not filed" : r.offer.per === "ADS" ? "foreign listing, priced per ADS" : "sold in units, not shares"}</small></>
                        : <em className="dim">{r.offer === undefined ? "…" : "Not priced yet"}</em>}
                  </span>
                  <span className="tag-box neutral">{r.form}</span>
                  <span className="mono">{day(r.filed)}</span>
                  <Icon name="arrowRight" />
                </NavLink>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

// ─── 01 The bridge ──────────────────────────────────────────────────────────
function Bridge({ b }) {
  const loss = b.net.now < 0;
  const u = b.units;
  const peak = Math.max(...[b.revenue, b.operating, ...b.below, b.net].map((r) => Math.abs(r.now || 0)), 1);
  // A heading can parse as nothing but a zero-width space (Encore Medical);
  // then the sentence names no period rather than "for the ."
  const period = (b.period || "").replace(/[\s​-‍﻿]+/g, " ").trim();
  // A bare year means the span heading over it did not parse; "for the 2026"
  // read as a typo, and "for 2026" would claim a full year.
  const span = !period ? "" : /^\d{4}$/.test(period) ? ` in the filing's ${period} column` : ` for the ${inProse(period)}`;
  // The sign is the word, so a loss never reads as a positive figure.
  const netWord = b.net.now < 0 ? "Net loss" : b.net.now > 0 ? "Net income" : b.net.label;
  // Fair-value marks pointing the same way as the net line and larger than
  // it: without them the sign of the year would flip. That is the page's point,
  // so the lead says it (Guerrilla RF: a −$8.1M warrant mark, a −$4.8M loss).
  const marks = b.below.filter((r) => r.nonCash && r.now);
  const outsized = b.nonCashShare == null && b.nonCash && b.net.now && Math.sign(b.nonCash) === Math.sign(b.net.now) && Math.abs(b.nonCash) > Math.abs(b.net.now);
  return (
    <>
      <p className="ipo-lede">
        {netWord} of <b>{money(Math.abs(b.net.now), u)}</b>{span}.
        {b.nonCashShare != null && (
          <> <b>{money(Math.abs(b.nonCash), u)}</b> of it, {fixed(b.nonCashShare, 1)}%, is a change in fair value: the company repricing its own notes and warrants, not paying anyone.</>
        )}
        {" "}From operations the company {b.operating.now < 0 ? "lost" : "made"} <b>{money(Math.abs(b.operating.now), u)}</b> on revenue of <b>{money(b.revenue.now, u)}</b>.
        {outsized && (
          <> {marks.length === 1 ? "One line below the operating line is" : "The fair-value lines below the operating line are"} larger than the whole {loss ? "loss" : "profit"}:
          {" "}{marks.length === 1 ? <>“{marks[0].label}”, </> : "together "}<b>{money(b.nonCash, u)}</b>. It is the company repricing its own notes and warrants, not paying anyone.</>
        )}
      </p>
      {period && <span className="pl-lab">{period.replace(/^for the /i, "")}</span>}
      <div className="glance">
        <div><span className="pl-lab">{b.revenue.label}</span><b>{money(b.revenue.now, u)}</b></div>
        <div><span className="pl-lab">{b.operating.label}</span><b className={b.operating.now < 0 ? "down" : undefined}>{money(b.operating.now, u)}</b></div>
        <div><span className="pl-lab">{b.net.label}</span><b className={loss ? "down" : undefined}>{money(b.net.now, u)}</b></div>
        {(b.nonCashShare != null || outsized) && (
          <div><span className="pl-lab">Fair-value marks</span><b>{money(b.nonCash, u)}</b><small>{outsized ? "larger than the net line" : `${fixed(b.nonCashShare, 1)}% of the net line`}</small></div>
        )}
      </div>
      {/* One bar per printed line, each as wide as its figure against the
          largest on the page. Hatched is a fair-value mark: no cash moved.
          A line below the operating line keeps the filer's sign, and a
          positive figure there can be a cost (a tax provision), so only
          revenue, the operating line and the net line are coloured by sign. */}
      {/* The drawing is for the eye; a screen reader gets the same lines as a
          table with row headers (it used to get them only as an image label). */}
      {/* The wrapper is the hidden box: a table grows to its content whatever
          width it is given, and pushed a phone 257px sideways. */}
      <div className="sr-only"><table>
        <caption>From revenue to the net line{period ? `, ${period.replace(/^for the /i, "")}` : ""}</caption>
        <thead><tr><th scope="col">Line</th><th scope="col">Amount</th></tr></thead>
        <tbody>
          {[b.revenue, b.operating, ...b.below, b.net].map((r) => (
            <tr key={r.label}><th scope="row">{r.label}</th><td>{money(r.now, u)}{r.nonCash ? ", a fair-value mark, no cash moved" : ""}</td></tr>
          ))}
        </tbody>
      </table></div>
      <div className="brg" aria-hidden="true">
        {[{ ...b.revenue, edge: true }, { ...b.operating, edge: true }, ...b.below, { ...b.net, edge: true }].map((r) => (
          <div key={r.label} className={r.edge ? "edge" : undefined}>
            <span>{r.label}</span>
            <i><b className={r.nonCash ? "hatch" : !r.edge ? "flat" : r.now < 0 ? "neg" : "pos"} style={{ width: `${(Math.abs(r.now || 0) / peak) * 100}%` }} /></i>
            <em>{money(r.now, u)}</em>
          </div>
        ))}
      </div>
      <details className="more">
      <summary>The table as printed{b.priorPeriod ? ", with a year earlier" : ""}</summary>
      <table className="fig">
        <thead>
          <tr>
            <th>As printed in the filing</th>
            <th>{period.replace(/^for the /i, "") || "Latest period"}</th>
            {b.priorPeriod && <th>A year earlier</th>}
          </tr>
        </thead>
        <tbody>
          <tr><td className="n">{b.revenue.label}</td><td>{money(b.revenue.now, u)}</td>{b.priorPeriod && <td className="prev">{money(b.revenue.then, u)}</td>}</tr>
          <tr className="ipo-sum"><td className="n">{b.operating.label}</td><td>{money(b.operating.now, u)}</td>{b.priorPeriod && <td className="prev">{money(b.operating.then, u)}</td>}</tr>
          {b.below.map((r) => (
            <tr key={r.label}>
              <td>{r.label}{r.nonCash && <span className="sub">Fair-value mark. No cash moved.</span>}</td>
              <td className={r.nonCash ? "n" : undefined}>{money(r.now, u)}</td>
              {b.priorPeriod && <td className="prev">{money(r.then, u)}</td>}
            </tr>
          ))}
          <tr className="ipo-sum"><td className="n">{b.net.label}</td><td className="n">{money(b.net.now, u)}</td>{b.priorPeriod && <td className="prev">{money(b.net.then, u)}</td>}</tr>
        </tbody>
      </table>
      <p style={note}>
        Rows run from the operating line to the bottom line with the filer's labels and signs. Subtotals are left out.
        {loss && b.nonCashShare != null && " A fair-value loss on a company's own convertible notes grows as the company becomes more valuable."}
      </p>
      </details>
    </>
  );
}

// ─── 03 Before and after the offering ───────────────────────────────────────
function Capital({ c }) {
  const [col, setCol] = useState("proForma");
  const filed = col === "proForma" ? c.proFormaFiled : c.asAdjustedFiled;
  const u = c.units;
  return (
    <>
      <p>
        The capitalization table{c.asOf ? ` as of ${c.asOf}` : ""}. <b>Actual</b> is the balance sheet today.
        {" "}<b>Pro forma</b> is the same sheet after the conversions that happen at the offering.
        {" "}<b>As adjusted</b> adds the money the offering raises.
      </p>
      <Segmented label="Column" value={col} onChange={setCol} options={[["proForma", "Pro forma"], ["asAdjusted", "As adjusted"]]} />
      {!filed && (
        <p className="ipo-blank" role="status">
          The company has left this column blank. It is filled in once the price range is set, usually in a later amendment.
          Nothing here is estimated in its place.
        </p>
      )}
      <table className="fig" style={{ marginTop: 14 }}>
        <thead><tr><th>Line</th><th>Actual</th><th>{col === "proForma" ? "Pro forma" : "As adjusted"}</th></tr></thead>
        <tbody>
          {c.rows.map((r) => {
            const after = r[col];
            const moved = after != null && after !== r.actual;
            return (
              <tr key={r.label}>
                <td className={moved ? "n" : undefined}>{r.label}</td>
                <td>{money(r.actual, u)}</td>
                <td className={moved ? "n" : "prev"}>{filed ? money(after, u) : "Not filed"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

// ─── 04 What is owed, by year ───────────────────────────────────────────────
function Owed({ o }) {
  const total = o.rows.find((r) => r.isTotal) || o.rows.at(-1);
  const peak = Math.max(...total.byYear.map((v) => Math.abs(v || 0)), 1);
  return (
    <>
      <p>Payments the company is already committed to, by the year they fall due. These sit in the notes, not on the balance sheet.</p>
      <div className="owed">
        {o.years.map((y, i) => (
          <div key={y}>
            <span>{y}</span>
            <i><b style={{ width: `${(Math.abs(total.byYear[i] || 0) / peak) * 100}%` }} /></i>
            <em>{money(total.byYear[i], o.units)}</em>
          </div>
        ))}
      </div>
      <table className="fig" style={{ marginTop: 18 }}>
        <thead><tr><th>Obligation</th><th>Total</th>{o.years.map((y) => <th key={y}>{y}</th>)}</tr></thead>
        <tbody>
          {o.rows.map((r) => (
            <tr key={r.label} className={r.isTotal ? "ipo-sum" : undefined}>
              <td className="n">{r.label}</td>
              <td className="n">{money(r.total, o.units)}</td>
              {r.byYear.map((v, i) => <td key={i}>{money(v, o.units)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <p style={note}>From the contractual-obligations table. A filing often names further commitments in the text beside it that the table leaves out; the quotes below carry those.</p>
    </>
  );
}

// ─── 06 The redline ─────────────────────────────────────────────────────────
function WasNow({ items }) {
  return (
    <div className="rows">
      {items.map((p, i) => (
        <div key={i} className="wasnow">
          <p><b className="lv" style={{ color: "var(--ink-3)" }}>Was</b><span>{p.was}</span></p>
          <p><b className="lv" style={{ color: "var(--warn)" }}>Now</b><span>{p.now}</span></p>
        </div>
      ))}
    </div>
  );
}

function Redline({ r, against }) {
  return (
    <>
      <p>
        This filing against the {against.form} of {day(against.filed)}, sentence by sentence.
        {" "}<b>{r.revisedCount}</b> {r.revisedCount === 1 ? "sentence kept its wording and changed a figure" : "sentences kept their wording and changed a figure"} for the same period.
        {" "}<b>{r.rolledCount}</b> more moved to a later period.
      </p>
      {r.revised.length > 0 && (<><h4>Same period, different figure</h4><WasNow items={r.revised} /></>)}
      {r.rolled.length > 0 && (
        <details className="ipo-more">
          <summary>Updated to a later period ({r.rolledCount})</summary>
          <WasNow items={r.rolled} />
        </details>
      )}
      {r.risk && (r.risk.added.length > 0 || r.risk.removed.length > 0) && (
        <>
          <h4>Risk factors: {r.risk.addedCount} new {r.risk.addedCount === 1 ? "sentence" : "sentences"}, {r.risk.removedCount} dropped, of {r.risk.sentences.toLocaleString("en-US")}</h4>
          <div className="rows">
            {r.risk.added.map((t, i) => <div key={`a${i}`}><b className="lv" style={{ color: "var(--warn)" }}>New</b><p>“{t}”</p></div>)}
            {r.risk.removed.map((t, i) => <div key={`r${i}`}><b className="lv" style={{ color: "var(--ink-3)" }}>Gone</b><p>“{t}”</p></div>)}
          </div>
        </>
      )}
      <p style={note}>Figures are compared with wording held fixed; risk-factor language is compared with numbers and dates masked, so a changed figure alone does not count as new wording.</p>
    </>
  );
}

// ─── One reading ────────────────────────────────────────────────────────────
function Reading({ r, onNav, onOpen }) {
  const L = r.locked || {};
  const sections = [
    (r.capital || L.capital) && ["capital", "Before and after the offering", !r.capital],
    (r.obligations || L.obligations) && ["owed", "What is owed, by year", !r.obligations],
    (r.decoder.length > 0 || L.decoder?.length > 0) && ["words", "In the filing's own words", !r.decoder.length],
    (r.redline || L.redline) && ["redline", "What this amendment changed", !r.redline],
  ].filter(Boolean);
  // Open sections are numbered; the locked ones share one plate at the end.
  const open = sections.filter((s) => !s[2]);
  const shut = sections.filter((s) => s[2]);
  const num = (id) => String(open.findIndex((s) => s[0] === id) + 1).padStart(2, "0");
  const Head = ({ id }) => <h3><i>{num(id)}</i>{open.find((x) => x[0] === id)[1]}</h3>;
  const has = (id) => open.some((s) => s[0] === id);
  // What each locked section holds, said from this filing where it can be.
  const lockedBody = {
    capital: "The filing's capitalization table: what the company holds and owes today, and the same lines after its notes and preferred stock convert at the offering.",
    owed: "Leases and purchase commitments by the year they fall due, from the contractual-obligations table in the notes.",
    words: L.decoder?.length ? `Sentences quoted from the prospectus on ${L.decoder.map(lower).join(", ")}.` : "",
    redline: L.redline ? redlineCounts(L.redline) : "",
  };
  // The list reads the proposed symbol off the prospectus cover; so does this
  // page. EDGAR can carry another one for a company already quoted elsewhere
  // (Encore Medical: ENMD proposed, EMI on EDGAR), and the offer plate says so.
  const ticker = r.offer?.ticker || r.company.ticker;
  const otherTicker = r.offer?.ticker && r.company.ticker && r.company.ticker !== r.offer.ticker ? r.company.ticker : null;
  const nothing = !sections.length && !r.bridge && !r.quarterly;
  // The tab and the history entry name the company, not the list it came from.
  useEffect(() => {
    document.title = `${r.company.name} ${r.filing.form} — Underline`;
    return () => { document.title = "IPO filings — Underline"; };
  }, [r.company.name, r.filing.form]);
  // The contents list sits in the app's rail on a wide screen, as on a brief.
  // The plates above the numbered sections are listed without a number.
  const toc = [
    r.bridge && ["loss", "The loss, line by line", ""],
    ["offer", "The offer", ""],
    r.quarterly && ["quarters", "Quarter by quarter", ""],
    ...open.map(([id, title]) => [id, title, num(id)]),
    shut.length > 0 && ["pro", "On Pro", ""],
  ].filter(Boolean);
  const [railSlot, setRailSlot] = useState(null);
  useEffect(() => { setRailSlot(document.getElementById("rail-slot")); }, []);
  const [activeId, setActiveId] = useState(toc[0][0]);
  const tocKey = toc.map((t) => t[0]).join(",");
  useEffect(() => {
    const els = toc.map((t) => document.getElementById(t[0])).filter(Boolean);
    if (!els.length) return;
    const pick = () => {
      const line = window.innerHeight * 0.3;
      let current = els[0].id;
      for (const el of els) { if (el.getBoundingClientRect().top <= line) current = el.id; else break; }
      setActiveId(current);
    };
    const obs = new IntersectionObserver(pick, { rootMargin: "-28% 0px -72% 0px", threshold: 0 });
    els.forEach((el) => obs.observe(el));
    pick();
    return () => obs.disconnect();
  }, [tocKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const qMax = Math.max(...(r.quarterly?.quarters || []).map((q) => Math.abs(q.revenue || 0)), 1);
  const m = r.multiples;

  return (
    <div className="wrap">
      <header className="pl pl-top" id={r.bridge ? "loss" : undefined}>
        <div className="pl-id">
          <span className="chip">{ticker || r.filing.form}</span>
          {ticker && <span>{r.filing.form}</span>}
          <span>Filed {day(r.filing.filed)}</span>
          {r.chain.length > 1 && <span>Filing {r.chain.length} of {r.chain.length} on this registration</span>}
          {r.company.sic && <span>{r.company.sic}</span>}
          <span className="pl-depth no-print">
            <NavLink className="btn btn-out btn-sm" to={null} href="/ipo" onNav={onOpen}><Icon name="arrowLeft" />All filings</NavLink>
          </span>
        </div>
        <div className="pl-head"><h1>{r.company.name}</h1></div>
        {r.bridge && <Bridge b={r.bridge} />}
      </header>

      <section className="pl pl-dark ipo-offer" id="offer">
        <h2 className="pl-h">The offer</h2>
        <div className="figs txt">
          <div><span className="pl-lab">Proposed ticker</span><b>{ticker || "Not named"}</b>{otherTicker && <small>EDGAR lists it as {otherTicker} today</small>}</div>
          <div><span className="pl-lab">Price range</span><b>{offerPrice(r.offer) || "Not filed"}</b></div>
          <div><span className="pl-lab">Implied value · price × shares after the offering</span><b>{offerValue(r.offer) || "Not priced yet"}</b></div>
          {m && (
            <>
              <div><span className="pl-lab">Revenue · last twelve months</span><b>{money(m.revenue)}</b>{m.net != null && <small className={m.net > 0 ? "up" : "down"}>{money(m.net)} net</small>}</div>
              <div><span className="pl-lab">Price / sales at the range</span><b>{m.ps ? mult(m.ps) : "Not priced yet"}</b></div>
              <div><span className="pl-lab">Price / earnings at the range</span><b>{m.pe ? mult(m.pe) : m.loss ? "n/m" : m.ps ? "No net figure" : "Not priced yet"}</b>{m.loss && <small className="down">net loss over the year</small>}</div>
            </>
          )}
        </div>
        {m && (
          <p className="pl-note">
            Revenue and net cover the {m.basis}, from the filing's own tables.
            {m.ps ? " Each multiple is the implied value above divided by that figure. A multiple of a loss means nothing, so a loss-making company gets none." : ` No multiple: ${m.unpriced}.`}
          </p>
        )}
      </section>

      {r.quarterly && (
        <section className="pl" id="quarters">
          <h2 className="pl-h">Quarter by quarter</h2>
          <p className="lede-p">Three months at a time, as the filing prints them. The operating line is the business; the gap to the bottom line is everything else.</p>
          {/* A column per quarter, as tall as its revenue. Hidden on a narrow
              screen, where the table below carries the same figures. */}
          <div className="qcols" aria-hidden="true" style={{ "--n": r.quarterly.quarters.length }}>
            {r.quarterly.quarters.map((q) => (
              <div key={q.label}>
                <div className="sc-well"><div className="q-bar" style={{ height: `${(Math.abs(q.revenue || 0) / qMax) * 100}%` }} /></div>
                <span className="pl-lab">{q.label}</span>
                <b>{money(q.revenue, r.quarterly.units)}</b>
                <small className={q.operating > 0 ? "up" : "down"}>{money(q.operating, r.quarterly.units)} operating</small>
              </div>
            ))}
          </div>
          <div className="q-table">
          <table className="fig">
            <thead><tr><th>Quarter ended</th><th>Revenue</th><th>Operating</th><th>Net</th></tr></thead>
            <tbody>
              {r.quarterly.quarters.map((q) => (
                <tr key={q.label}>
                  <td className="n">{q.label}</td>
                  <td>{money(q.revenue, r.quarterly.units)}</td>
                  <td style={q.operating > 0 ? { color: "var(--pos)" } : undefined}>{money(q.operating, r.quarterly.units)}</td>
                  <td className="prev">{money(q.net, r.quarterly.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>
      )}

      <div className="spread">
        <aside className="side">
          <div className="sbox">
            <h5>This filing</h5>
            <div className="kv"><span>Form</span><b>{r.filing.form}</b></div>
            <div className="kv"><span>Filed</span><b>{day(r.filing.filed)}</b></div>
            {r.against && <div className="kv"><span>Compared with</span><b>{r.against.form}, {day(r.against.filed)}</b></div>}
            <div className="kv"><span>Accession</span><b>{r.filing.accNum}</b></div>
            <div className="kv"><span>Reading</span><b>{r.hash}</b></div>
          </div>
          <p style={note}>
            Read from the filing, not written by a model. A filing never changes once it is on EDGAR, so every reader
            of this one sees the same page; the reading number above is its fingerprint.
          </p>
          <a className="linky ipo-src" href={r.filing.url} target="_blank" rel="noopener noreferrer">Open the filing on SEC.gov <Icon name="external" /></a>
        </aside>

        <div className="doc ipo-doc">
          {nothing && (
            <div className="empty">
              <h4>We couldn't read this filing's tables</h4>
              <p>Every company lays out its prospectus a little differently, and this one doesn't match what we can read yet. The filing itself is linked on this page.</p>
            </div>
          )}

          {has("capital") && (
            <section id="capital">
              <Head id="capital" />
              <Capital c={r.capital} />
            </section>
          )}

          {has("owed") && (
            <section id="owed">
              <Head id="owed" />
              <Owed o={r.obligations} />
            </section>
          )}

          {has("words") && (
            <section id="words">
              <Head id="words" />
              <p>Sentences quoted from the prospectus, grouped by the question each one answers.</p>
              {r.decoder.map((d) => (
                <div key={d.key} className="lens">
                  <h4>{d.label}</h4>
                  <p className="why">{d.why}</p>
                  {d.quotes.map((q, i) => <blockquote key={i}>{q}</blockquote>)}
                </div>
              ))}
            </section>
          )}

          {has("redline") && (
            <section id="redline">
              <Head id="redline" />
              <Redline r={r.redline} against={r.against} />
            </section>
          )}

          {shut.length > 0 && (
            <section id="pro">
              <h3>{COUNT[shut.length] || shut.length} more {shut.length === 1 ? "reading" : "readings"} of this filing, on Pro</h3>
              <Locked items={shut.map(([id, title]) => [title, lockedBody[id]])} onNav={onNav} />
            </section>
          )}

          <p className="colophon">
            Every figure and quotation on this page comes from {r.company.name}'s {r.filing.form}, filed with the SEC on {day(r.filing.filed)}.
            {" "}A prospectus is the company's own account and is not audited in full. This page is not investment advice.
          </p>
        </div>
      </div>
      {railSlot && createPortal(
        <div className="rail-toc no-print">
          <span className="pl-lab">In this filing</span>
          <ul className="contents">
            {toc.map(([id, title, n]) => (
              <li key={id}><a href={`#${id}`} className={activeId === id ? "on" : undefined}><i>{n}</i>{title}</a></li>
            ))}
          </ul>
        </div>, railSlot)}
    </div>
  );
}

export default function IpoView({ cik, onOpen, onNav, token }) {
  const [state, setState] = useState({ loading: false, reading: null, error: null });
  const [reload, setReload] = useState(0);
  // Supabase refreshes the token about hourly. Keying the fetch on the token
  // string re-read the filing and threw away the page mid-read; only signing
  // in or out should.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const signedIn = !!token;

  useEffect(() => {
    if (!cik) { setState({ loading: false, reading: null, error: null }); return; }
    let alive = true;
    setState({ loading: true, reading: null, error: null });
    apiIpo({ cik }, tokenRef.current).then((d) => {
      if (!alive) return;
      setState(d.error ? { loading: false, reading: null, error: d.error } : { loading: false, reading: d, error: null });
    });
    return () => { alive = false; };
  }, [cik, signedIn, reload]);

  if (!cik) return <Landing onOpen={onOpen} token={token} />;

  if (state.reading) return <Reading r={state.reading} onNav={onNav} onOpen={onOpen} />;

  return (
    <div className="wrap" style={{ paddingTop: 64 }}>
      {state.loading && <SkylineLoading>Reading the filing on EDGAR</SkylineLoading>}
      {state.error && (
        <div className="empty" role="alert">
          <h4>We couldn't read that filing</h4>
          <p>{state.error}</p>
          <button className="btn btn-sm" onClick={() => setReload((n) => n + 1)}>Try again</button>{" "}
          <button className="btn btn-out btn-sm" onClick={() => onOpen(null)}>All filings</button>
        </div>
      )}
    </div>
  );
}
