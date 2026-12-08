import { useState, useEffect, useRef } from "react";
import { headlineOf } from "../lib/flow.js";
import Flow from "./Flow.jsx";
import NumberFlow from "@number-flow/react";
import { QUARTERS, COMPANIES, getGrade, finFigures, useCompanyNames, apiUnnamed } from "../lib/companies.js";
import { defaultQuarter } from "../../lib/quarters.js";
import { lookupCompanyName, prettyCompanyName } from "../../lib/companyName.js";
import { isPenny, fixed } from "../../lib/money.js";
import { fetchRealReport, apiCalendar } from "../lib/api.js";
import { Modal, WatchToggle, NavLink } from "./ui.jsx";
import { pathFor } from "../lib/routes.js";
import Icon from "./Icon.jsx";
import { SkylineLoading } from "./EmptySkyline.jsx";
import { PLANS, PRICE, FIRST_YEAR, lastYear, yearOk, cleanTicker } from "../../lib/plans.js";

const SLOT_LONG = { AM: "Reports before the open", PM: "Reports after the close" };
// Raw EDGAR strings ("PVH Corp. /DE/") are cleaned here too: the calendar
// payload is cached server-side with whatever names it was stamped with.
const listedName = (e, names) => COMPANIES[e.ticker]?.name || prettyCompanyName(e.name || lookupCompanyName(names, e.ticker)) || "";
const hasEstimate = (e) => e.revenueEstimate != null || e.epsEstimate != null;
const qIndex = (b) => b.year * 4 + Number(b.quarter.slice(1));
// Why the ask arrived filled in. Said once, above the ask, so a reader sent
// here from the calendar or from a brief nobody has built knows what they are
// about to spend and why the quarter is the one it is.
function whyLine(w) {
  const job = `${w.ticker} ${w.quarter} ${w.year}`;
  if (w.why === "unbuilt") return `Nobody has run ${job} yet. Generating it uses one of your briefs.`;
  if (w.why !== "calendar") return null;
  const today = new Date().toLocaleDateString("en-CA");
  const day = w.date ? new Date(`${w.date}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" }) : null;
  const when = !day ? "reports this week" : w.date === today ? "reports today" : w.date < today ? `reported ${day}` : `reports ${day}`;
  return `${w.ticker} ${when}; its filing reaches the SEC days later. ${w.quarter} ${w.year} is the latest quarter on file.`;
}

// ─── Generation trace ─────────────────────────────────────────────────────────
// A minute of waiting used to be one line of text that swapped three times. The
// same minute is the best chance this product gets to show its own argument:
// the brief is built from the filing, and the order below is the order the
// server actually works in — EDGAR lookup, then one parallel pull of XBRL, MD&A
// and the segment note, then the model.
//
// The endpoint answers with the finished brief in a single POST, so the browser
// cannot see where one stage ends. These advance on estimates, which is why the
// figure check is listed but never ticks: it is the last thing the server does,
// and marking it complete while the model might still be writing would be
// exactly the kind of small confident wrongness the whole brief is built to
// avoid. The trace holds on "Writing the brief" until the report lands.
//
// ponytail: timed, not observed. Real boundaries need the endpoint to stream
// stage events (SSE, or a job id the page polls). Worth doing if the wait grows
// past a minute or the steps start reading as decoration.
const GEN_STEPS = [
  { at: 0,      label: "Locating the filing on EDGAR" },
  { at: 4_000,  label: "Reading XBRL financials, MD&A and the segment note" },
  { at: 14_000, label: "Writing the brief" },
];
const GEN_PENDING = "Checking every figure against the filing";
// Line widths for the sheet. Shape only — it carries no figures, because a
// number shown while we wait would be a number nobody read from the filing.
const SHEET = [1, 0.84, 0.93, 0.58, 1, 0.76, 0.88, 0.46];

function GenTrace({ step, seconds, job }) {
  return (
    <div className="gen" data-step={step}>
      {/* One sheet, three gestures, keyed to the stage: a scan while the
          filing is found, each line underlined as it is read, lines drawn in
          while the brief is written. */}
      <div className="gen-sheet" aria-hidden="true">
        <div className="gs-head"><b>{job.sym}</b><span>{job.q === "Q4" ? "10-K" : "10-Q"}</span></div>
        <div className="gs-sub">{job.q} {job.yr}</div>
        {SHEET.map((w, i) => <i key={i} style={{ "--w": w, "--i": i }} />)}
      </div>
      <div className="gen-trace">
        {/* One live region for the whole list: a screen reader hears each
            stage once, as it starts. The elapsed count is deliberately outside
            it — announcing a number every second would bury the stage names. */}
        <div role="status" aria-live="polite">
          {GEN_STEPS.map((s, i) => (
            <div key={s.label} className={`gen-step ${i < step ? "done" : i === step ? "now" : "todo"}`}>
              <Icon
                name={i < step ? "check" : i === step ? "working" : "none"}
                className={i === step ? "micon-busy" : ""}
              />
              <span>{s.label}</span>
            </div>
          ))}
          <div className="gen-step todo">
            <Icon name="none" />
            <span>{GEN_PENDING}</span>
          </div>
        </div>
        <div className="gen-elapsed" aria-hidden="true">
          <NumberFlow value={seconds} suffix="s" /> <span>· about a minute is normal</span>
        </div>
      </div>
    </div>
  );
}
// A missing cap must read as missing. Without the guard `null` falls through to
// Math.round(null / 1e9) === 0 and prints "$0B", which looks like a real
// company worth nothing rather than an absent number.
// Read once, guarded: a browser that blocks storage throws on access, and this
// used to run during render, so home crashed (and so did the error page's way back).
const DEV_TOOLS = (() => { try { return localStorage.getItem("underline:dev") === "1"; } catch { return false; } })();

const fmtCap = (c) =>
  !(c > 0) ? "—"
  : c >= 999.5e9 ? `$${fixed(c / 1e12, 2)}T`
  : `$${Math.round(c / 1e9)}B`;

export default function HomeView({
  onGenerate, onQuotaRefused, reports, onOpenReport, randomPick, clearRandom, onNav,
  token, market, watchlist, onToggleWatch, isPro, quotaLeft, quotaCap, signedIn, onSignIn, periodEnd,
  showPennies, onOpenBrief,
}) {
  const def = defaultQuarter();
  const [ticker, setTicker] = useState("");
  const [quarter, setQuarter] = useState(def.quarter);
  const [year, setYear] = useState(def.year);
  const [gen, setGen] = useState(false);
  const [genStep, setGenStep] = useState(0);
  const [genSec, setGenSec] = useState(0);
  const [genJob, setGenJob] = useState(null);
  const [genErr, setGenErr] = useState(null);
  const [rateLimited, setRateLimited] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importErr, setImportErr] = useState(null);
  const [cal, setCal] = useState(null);
  const [why, setWhy] = useState(null);
  const tRef = useRef(null);
  const timersRef = useRef([]);
  const abortRef = useRef(null);

  // Market payload comes from App (one /api/market call for tone + this panel).
  // Calendar still loads here — only Home paints it.
  useEffect(() => {
    let alive = true;
    apiCalendar(0).then((c) => alive && setCal(c || false));   // false: asked and failed
    return () => { alive = false; };
  }, []);

  useEffect(() => () => {
    timersRef.current.forEach(clearInterval);
    abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!randomPick) return;
    setTicker(randomPick.ticker);
    setQuarter(randomPick.quarter);
    setYear(randomPick.year);
    setWhy(randomPick.why ? randomPick : null);
    clearRandom();
    timersRef.current.push(setTimeout(() => tRef.current?.focus(), 80));
  }, [randomPick]); // eslint-disable-line react-hooks/exhaustive-deps


  const handleGenerate = () => {
    const sym = String(ticker).trim().toUpperCase();
    const q = quarter, yr = parseInt(year);
    if (gen || !sym || !yearOk(yr)) return;
    setGen(true); setGenErr(null); setRateLimited(false); setWhy(null);
    setGenJob({ sym, q, yr });

    // Advance once and hold. These used to cycle every 1.4s, so a job that
    // takes about a minute was back on "Locating SEC filing…" after six
    // seconds — a loop reads as stuck, not as working.
    //
    // One interval drives both the trace and the clock. Elapsed is measured
    // from a wall-clock stamp rather than counted in ticks, so a backgrounded
    // tab that throttles timers reports the real wait when it comes back.
    setGenStep(0); setGenSec(0);
    const t0 = Date.now();
    const statusInt = setInterval(() => {
      const ms = Date.now() - t0;
      setGenSec(Math.floor(ms / 1000));
      setGenStep(GEN_STEPS.reduce((at, s, i) => (ms >= s.at ? i : at), 0));
    }, 1000);
    timersRef.current.push(statusInt);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    fetchRealReport(sym, q, yr, token, ctrl.signal)
      .then((r) => {
        clearInterval(statusInt);
        setGen(false); setTicker("");
        onGenerate(r);
      })
      .catch((err) => {
        clearInterval(statusInt);
        if (err.name === "AbortError") return;
        if (err.needsAuth || err.status === 401) {
          setGen(false);
          setGenErr(err.message);
          setRateLimited(false);
          onSignIn();
          return;
        }
        if (err.status === 429) {
          setGen(false);
          setGenErr(err.message || "Quarterly report limit reached.");
          setRateLimited(err.fairUse ? "pro" : "free");
          onQuotaRefused?.();
          return;
        }
        // No mock fallback. This used to build a seeded fake brief — invented
        // revenue, margins, EPS and a grade — under the real ticker and save it
        // to the archive behind an amber banner. A banner is not enough: the
        // figures printed as a research document, the warning was `no-print`,
        // and the colophon underneath still claimed every number came from the
        // company's SEC filing. A brief we can't build has to say so.
        setGen(false);
        setGenErr(err.message || "We couldn't finish this brief. Please try again in a moment.");
      });
  };

  const handleImport = () => {
    setImportErr(null);
    try {
      const parsed = JSON.parse(importText);
      if (!parsed.ticker || !parsed.quarter || !parsed.year || !parsed.summary) {
        throw new Error("Missing required fields (ticker, quarter, year, summary).");
      }
      if (!parsed.id) parsed.id = `${parsed.ticker}-${parsed.quarter}-${parsed.year}`;
      if (!parsed.generatedAt) parsed.generatedAt = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
      onGenerate(parsed);
      setImportOpen(false);
      setImportText("");
    } catch (e) {
      setImportErr(e.message.includes("JSON") ? "Invalid JSON — check for a trailing comma or unescaped quote." : e.message);
    }
  };

  const dateline = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const latest = reports[0];
  const held = new Set(watchlist);
  const names = useCompanyNames(apiUnnamed(cal?.days));

  // Every name source has answered (the calendar page's rule), so a blank
  // name means the SEC's ticker list lacks it, not that it is still loading.
  const lookedUp = !apiUnnamed(cal?.days) || !!names;
  // This week's reporters from today on, ranked as the calendar page ranks
  // them: by day, then companies with an estimate, then the feed's own order
  // (largest revenue estimate first). On a Thursday the list used to open on
  // Monday's small caps. A ticker can report twice in a day (AM and PM); it
  // is listed once. Once the week is over, the whole week shows.
  const todayIso = new Date().toLocaleDateString("en-CA");
  const allRows = (cal?.days || []).flatMap((d) => {
    const seen = new Set();
    return d.entries
      .filter((e) => (showPennies || !isPenny(e.price) || held.has(e.ticker)) && !seen.has(e.ticker) && seen.add(e.ticker))
      .map((e, i) => ({
        day: d.date === todayIso ? "Today" : d.label, date: d.date, ticker: e.ticker, slot: e.slot,
        name: listedName(e, names), est: hasEstimate(e), i,
      }));
  }).sort((a, b) => a.date.localeCompare(b.date) || b.est - a.est || a.i - b.i);
  const ahead = allRows.filter((r) => r.date >= todayIso);
  const weekRows = ahead.length ? ahead : allRows;
  const years = [];
  for (let n = lastYear(); n >= FIRST_YEAR; n--) years.push(n);

  const topCap = Math.max(0, ...(market?.topFive || []).map((c) => c.marketCap || 0));
  // The quarter most of the five are on. A card a quarter behind says it is
  // the newest one on file, so "Q2" beside four "Q3"s reads as deliberate.
  const newestQ = Math.max(0, ...(market?.topFive || []).map((c) => (c.brief ? qIndex(c.brief) : 0)));
  // When the market values were read. The payload stamps the ranking (fiveAt)
  // and the whole response (at); the ranking's own stamp wins.
  const fiveStamp = market?.fiveAt || market?.at;
  const fiveAsOf = fiveStamp ? new Date(fiveStamp).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : null;
  const heldThisWeek = weekRows.filter((r) => held.has(r.ticker)).length;
  const g = latest && getGrade(latest.score);

  return (
    <div className="wrap hm">
      {/* ══ THE ASK ═══════════════════════════════════════════════════════ */}
      <section className="pl pl-top">
        <h1 className="sr-only">Underline: earnings briefs written from the SEC filing</h1>
        {/* A no-break space before each "·": a separator stays with the word before it, never opening a line. */}
        <span className="pl-lab">{dateline}{"\u00a0· any US‑listed company, from its own SEC filing"}</span>

        {why && whyLine(why) && <p className="hm-why" role="status">{whyLine(why)}</p>}

        <div className="hm-ask">
          <span>Brief me on</span>
          <input
            ref={tRef} type="text" placeholder="ticker" maxLength={7} value={ticker}
            aria-label="Ticker symbol" autoCapitalize="characters" autoComplete="off" spellCheck={false}
            autoCorrect="off" enterKeyHint="go" inputMode="text"
            onChange={(e) => { setTicker(cleanTicker(e.target.value)); setWhy(null); }}
            onKeyDown={(e) => e.key === "Enter" && handleGenerate()}
          />
          <span>for</span>
          <select value={quarter} aria-label="Quarter" onChange={(e) => { setQuarter(e.target.value); setWhy(null); }}>
            {QUARTERS.map((q) => <option key={q}>{q}</option>)}
          </select>
          <select value={year} aria-label="Year" onChange={(e) => { setYear(e.target.value); setWhy(null); }}>
            {years.map((y) => <option key={y}>{y}</option>)}
          </select>
          {/* Never disabled for an empty ticker: a disabled button is skipped by
              Tab and says nothing about why. Pressed empty, it sends the
              reader to the field. */}
          <button className="hm-go" disabled={gen} onClick={() => (ticker.trim() ? handleGenerate() : tRef.current?.focus())}>
            {gen ? "Working…" : "Generate brief"}
            <Icon name={gen ? "working" : "arrowRight"} className={gen ? "micon-busy" : ""} />
          </button>
        </div>

        {gen
          ? <GenTrace step={genStep} seconds={genSec} job={genJob} />
          : <p className="hm-fine">
              {/* A first-time visitor is about to spend their single anonymous
                  brief: say what generating costs before they pay it. The cap
                  comes from the server; unknown reads as the plan name, never
                  as a number. */}
              {quotaLeft != null
                ? `${quotaLeft} of ${quotaCap} briefs left this quarter`
                : signedIn ? (isPro ? "Pro plan" : "Free plan")
                // "Try one brief" sat right above "Read these free", and readers
                // could not tell whether reading spent the try. It doesn't.
                : `Generate one brief without an account, or ${PLANS.free.briefs} a quarter with a free one. Reading the Top Five below never counts.`}
              {/* Dev tool: set localStorage["underline:dev"] = "1" to show it. */}
              {DEV_TOOLS && <>
                {" · "}
                <button onClick={() => setImportOpen(true)}>Import JSON</button>
              </>}
            </p>}

        {genErr && (
          <div className={`notice ${rateLimited ? "notice-signal" : "notice-err"}`} role="alert" style={{ maxWidth: 620, marginTop: 20 }}>
            <div style={{ flex: 1 }}>
              {rateLimited && (
                <div style={{ fontWeight: 700, marginBottom: 3 }}>
                  {rateLimited === "pro" ? "Fair-use limit reached" : "Free plan limit reached"}
                </div>
              )}
              <div>{genErr}</div>
              {rateLimited === "free" && (
                <button className="btn" style={{ marginTop: 12 }} onClick={() => onNav("plans")}>
                  Upgrade to Pro <Icon name="arrowRight" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* The market, one row. The figures cover the last completed quarter,
            so the label names it. A slice that failed is left out, not zeroed. */}
        {(market?.indexes || market?.season) && (
          <div className="glance hm-mkt">
            {(market.indexes || []).map((m) => (
              <div key={m.label}>
                <span className="pl-lab">{m.label}{market.period ? ` · ${market.period}` : ""}</span>
                <b className={m.pct >= 0 ? "up" : "down"}>{m.pct >= 0 ? "▲" : "▼"} {Math.abs(m.pct)}%</b>
                {/* Read on 3 December, "Q3 2026" alone looked stale. */}
                {market.period && <small>last full quarter</small>}
              </div>
            ))}
            {market.tenYear != null && (
              <div><span className="pl-lab">10-year yield</span><b>{market.tenYear}%</b></div>
            )}
            {market.season && (
              <div>
                <span className="pl-lab">Earnings season</span>
                <b>Week {market.season.week} of {market.season.weeks}</b>
                {/* Omitted when the feed hit its row cap: a floor dressed as a
                    count is worse than no count. */}
                {market.season.reported != null && <small>{market.season.reported.toLocaleString()} reported</small>}
              </div>
            )}
          </div>
        )}
      </section>

      {importOpen && (
        <Modal title="Import report JSON" onClose={() => setImportOpen(false)} maxWidth={560}>
          <div className="modal-body">
            <p>Paste a full report JSON object to preview it without hitting the live API.</p>
            <textarea
              className="input" value={importText} aria-label="Report JSON"
              onChange={(e) => setImportText(e.target.value)}
              placeholder={'{ "ticker": "TSLA", "quarter": "Q1", "year": 2026, "summary": "..." }'}
              style={{ height: 240 }}
            />
            {importErr && <div style={{ marginTop: 10, fontSize: 12, color: "var(--neg)" }}>{importErr}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 16 }}>
              <button className="btn btn-q" onClick={() => setImportOpen(false)}>Cancel</button>
              <button className="btn" disabled={!importText.trim()} onClick={handleImport}>Import &amp; view</button>
            </div>
          </div>
        </Modal>
      )}

      {/* ══ LATEST BRIEF ══════════════════════════════════════════════════ */}
      {latest && (
        <section className="pl" style={{ "--gr": g.c }}>
          <div className="pl-bar">
            {/* The ticker and its quarter break as one: "TSLA ·" ended a line at 360. */}
            <span className="pl-lab">{"Latest brief\u00a0· "}{latest.ticker}{"\u00a0·\u00a0"}{latest.quarter}{"\u00a0"}{latest.year}{"\u00a0· graded "}{g.g}</span>
            <button className="btn btn-out btn-sm" onClick={() => onOpenReport(latest)}>Open the brief <Icon name="arrowRight" /></button>
          </div>
          <h2 className="hm-latest"><button onClick={() => onOpenReport(latest)}>{headlineOf(latest, 110)}</button></h2>
          {/* A demo brief's figures were invented; say so beside them. */}
          {latest.isDemo && <p className="hm-fine">Demo data. These figures were invented, and they are not from a filing.</p>}
          <div className="glance">
            {finFigures(latest).slice(0, 4).map((f) => (
              <div key={f.label}>
                <span className="pl-lab">{f.label}</span>
                <b>{f.value}</b>
                {f.change && <small className={f.positive ? "up" : "down"}>{f.change}</small>}
              </div>
            ))}
          </div>
          <Flow report={latest} />
        </section>
      )}

      {/* ══ THE TOP FIVE ══════════════════════════════════════════════════ */}
      <section className="pl pl-dark">
        {/* Readers could not tell whether opening one spent their free brief. */}
        <span className="pl-lab">The Top Five by market value{fiveAsOf ? `, as of ${fiveAsOf}` : ""}{"\u00a0· reading one never uses a brief"}</span>
        <h2 className="pl-h">Read these free</h2>
        {market?.topFive
          ? <div className="tfive">
              {market.topFive.map((c, i) => {
                // The cron warms these five and the market payload names the
                // quarter it holds for each (c.brief). A card is a link to that
                // brief: a plain click opens it through App's /brief resolver,
                // which reads the cache and never generates, so no trace shows
                // and nothing is spent; a middle click opens a new tab. null:
                // nothing is cached yet, so the card is not a link at all.
                // Each column stands as tall as its market value against the
                // largest, down to a floor that fits its text.
                const q = c.brief === undefined ? def : c.brief;
                const lags = q && newestQ > 0 && qIndex(q) < newestQ;
                const style = { "--h": topCap > 0 && c.marketCap > 0 ? `${Math.max(46, (c.marketCap / topCap) * 100)}%` : "46%" };
                const body = <>
                  <span className="pl-lab">
                    {String(i + 1).padStart(2, "0")} · {fmtCap(c.marketCap)}
                    {lags && <span className="tf-lag">{q.quarter} is the latest on file</span>}
                  </span>
                  <span>
                    <b>{c.ticker}</b>
                    <span className="tf-co">{c.company}</span>
                    {q
                      ? <span className="tf-go">Read {q.quarter} {q.year} free <Icon name="arrowRight" size={12} /></span>
                      : <span className="tf-go">No free brief yet</span>}
                  </span>
                </>;
                if (!q) return <div key={c.ticker} aria-disabled="true" style={style}>{body}</div>;
                const brief = { ticker: c.ticker, quarter: q.quarter, year: q.year };
                return (
                  <a
                    key={c.ticker} href={pathFor("report", brief)} style={style}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
                      e.preventDefault();
                      onOpenBrief(brief);
                    }}>
                    {body}
                  </a>
                );
              })}
            </div>
          : <p className="pl-note">We can't reach the market-cap ranking right now. Please check back shortly.</p>}
      </section>

      {/* ══ CALENDAR ══════════════════════════════════════════════════════ */}
      <section className="pl">
        <div className="pl-bar">
          <span className="pl-lab">
            {ahead.length ? "Reporting from today" : "Reported this week"}{weekRows.length ? ` · ${weekRows.length > 16 ? `16 of ${weekRows.length}` : weekRows.length} companies` : ""}
            {watchlist.length > 0 && ` · ${heldThisWeek} on your watchlist`}
          </span>
          <NavLink className="btn btn-out btn-sm" to="calendar" onNav={onNav}>Full calendar <Icon name="arrowRight" /></NavLink>
        </div>
        <h2 className="pl-h">On the calendar</h2>
        {cal === null && <SkylineLoading>Gathering this week's reports</SkylineLoading>}
        <ul className="hm-cal" hidden={cal === null}>
          {weekRows.slice(0, 16).map((r) => (
            <li key={`${r.date}-${r.ticker}`} className={held.has(r.ticker) ? "held" : undefined}>
              <span className="d">{r.day}</span>
              <NavLink className="tk" to="calendar" onNav={onNav} aria-label={`${r.ticker} on the calendar`}>{r.ticker}</NavLink>
              {r.name
                ? <span className="n" title={r.name}>{r.name}</span>
                // Same words as the calendar page: a ticker the SEC's list
                // lacks has usually left the SEC, and no brief can be built.
                : <span className="n un">{lookedUp ? "Not on the SEC's ticker list" : ""}</span>}
              <span className="tm" title={SLOT_LONG[r.slot]}>{r.slot}</span>
              <WatchToggle ticker={r.ticker} on={held.has(r.ticker)} onToggle={onToggleWatch} />
            </li>
          ))}
          {weekRows.length === 0 && (
            <li><span className="n">{cal ? "Nothing scheduled this week." : cal === false ? "The calendar didn't load." : "Loading the week…"}</span></li>
          )}
        </ul>
      </section>

      {/* ══ PLAN ══════════════════════════════════════════════════════════
          A sales table for a free reader, a usage table for a Pro one. A
          subscriber shown the comparison is being sold what they already
          bought; what they want here is how much of it is left. */}
      {isPro ? (
        <section className="pl">
          <div className="pl-bar">
            <span className="pl-lab">Your quarter{periodEnd ? ` · resets ${periodEnd}` : ""}</span>
            <NavLink className="btn btn-out btn-sm" to="billing" onNav={onNav}>Billing and usage <Icon name="arrowRight" /></NavLink>
          </div>
          <h2 className="pl-h">{quotaLeft != null ? `${quotaLeft} of ${quotaCap} briefs left` : "You're on Pro"}</h2>
          {quotaLeft != null && quotaCap > 0 && (
            <div className="hm-used" role="img" aria-label={`${quotaCap - quotaLeft} of ${quotaCap} briefs used this quarter`}>
              <i style={{ width: `${Math.min(100, ((quotaCap - quotaLeft) / quotaCap) * 100)}%` }} />
            </div>
          )}
          <table className="hm-plan">
            <tbody>
              <tr><th scope="row">Briefs used this quarter</th><td>{quotaLeft != null ? `${quotaCap - quotaLeft} of ${quotaCap}` : "—"}</td></tr>
              <tr><th scope="row">Companies on your watchlist</th><td>{watchlist.length}</td></tr>
              <tr><th scope="row">Briefs in your archive</th><td>{reports.length} of {PLANS.pro.archive}</td></tr>
            </tbody>
          </table>
          <button className="btn" onClick={() => onNav(watchlist.length ? "calendar" : "watchlist")}>
            {watchlist.length ? "See who reports next" : "Build your watchlist"} <Icon name="arrowRight" />
          </button>
        </section>
      ) : (
        <section className="pl">
          <div className="pl-bar">
            <span className="pl-lab">Plans · ${PRICE.quarter} a quarter, or ${PRICE.year} a year</span>
            <NavLink className="btn btn-out btn-sm" to="plans" onNav={onNav}>Compare plans <Icon name="arrowRight" /></NavLink>
          </div>
          <h2 className="pl-h">Free is {PLANS.free.briefs} briefs a quarter. Pro is {PLANS.pro.briefs}.</h2>
          <table className="hm-plan">
            <thead><tr><th><span className="sr-only">What you get</span></th><th>Free</th><th>Pro</th></tr></thead>
            <tbody>
              <tr><th scope="row">Briefs a quarter</th><td>{PLANS.free.briefs}</td><td>{PLANS.pro.briefs}</td></tr>
              <tr><th scope="row">Briefs run for your watchlist</th><td>No</td><td>Automatic</td></tr>
              <tr><th scope="row">Hindsight, six quarters back</th><td>This quarter</td><td>Six</td></tr>
              <tr><th scope="row">The Setup, scenarios for next quarter</th><td>No</td><td>Yes</td></tr>
              <tr><th scope="row">Companies you can follow</th><td>{PLANS.free.watch}</td><td>No cap</td></tr>
              <tr><th scope="row">Briefs kept in your archive</th><td>{PLANS.free.archive}</td><td>{PLANS.pro.archive}</td></tr>
              <tr><th scope="row">Save any brief as a PDF</th><td>No</td><td>Yes</td></tr>
              <tr><th scope="row">IPO filings</th><td>The loss, line by line</td><td>Every section</td></tr>
            </tbody>
          </table>
          <button className="btn" onClick={() => onNav("plans")}>Upgrade <Icon name="arrowRight" /></button>
        </section>
      )}

      {/* ══ YOUR ARCHIVE ══════════════════════════════════════════════════ */}
      {reports.length > 0 && (
        <section className="pl">
          <div className="pl-bar">
            <span className="pl-lab">Your archive · {reports.length} {reports.length === 1 ? "brief" : "briefs"}</span>
            <NavLink className="btn btn-out btn-sm" to="archive" onNav={onNav}>View all briefs <Icon name="arrowRight" /></NavLink>
          </div>
          <div className="shelf rail-on-mobile">
            {reports.slice(0, 5).map((r) => {
              const rg = getGrade(r.score);
              return (
                <button key={r.id} onClick={() => onOpenReport(r)} style={{ "--gr": rg.c }}>
                  <span className="tk">{r.ticker} · {r.quarter} {r.year}</span>
                  <h4>{headlineOf(r, 60)}</h4>
                  <span className="meta">
                    <span>{r.generatedAt}</span>
                    <span className="gr" style={{ color: rg.c }}>{rg.g}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
