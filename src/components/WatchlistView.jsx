import { useEffect, useState } from "react";
import { COMPANIES, getGrade, useCompanyNames } from "../lib/companies.js";
import { lookupCompanyName } from "../../lib/companyName.js";
import { apiNextReports } from "../lib/api.js";
import { GradeBlock, Segmented, WatchToggle } from "./ui.jsx";
import EmptySkyline from "./EmptySkyline.jsx";
import { cleanTicker } from "../../lib/plans.js";

const FILTERS = [["all", "All"], ["soon", "Reporting this week"], ["nobrief", "No brief yet"]];

export default function WatchlistView({ watchlist, reports, onToggleWatch, onAdd, onNav, onOpenReport, cap }) {
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("all");
  const [next, setNext] = useState({});

  // Real next-report dates from the earnings calendar. A followed company with
  // nothing scheduled reads "—" rather than inventing a date.
  useEffect(() => {
    let alive = true;
    apiNextReports(watchlist).then((n) => alive && setNext(n));
    return () => { alive = false; };
  }, [watchlist.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  // latest brief per ticker, so the table can show a grade without a lookup
  const latest = {};
  reports.forEach((r) => { if (!latest[r.ticker]) latest[r.ticker] = r; });

  const names = useCompanyNames(watchlist.some((t) => !COMPANIES[t]?.name && !latest[t]?.company));
  const all = watchlist.map((t) => ({
    ticker: t,
    company: COMPANIES[t]?.name || latest[t]?.company || lookupCompanyName(names, t) || "Not yet briefed",
    next: next[t]?.date
      ? new Date(`${next[t].date}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" })
      : "—",
    // "soon" is inside seven days
    soon: next[t]?.date ? (new Date(`${next[t].date}T00:00:00Z`) - Date.now()) < 7 * 864e5 : false,
    brief: latest[t] || null,
  }));
  const rows = all.filter((r) => (filter === "all" ? true : filter === "soon" ? r.soon : !r.brief));

  const add = () => {
    const t = draft.trim().toUpperCase();
    if (!t) return;
    onAdd(t);
    setDraft("");
  };

  const scores = all.map((r) => r.brief?.score).filter(Boolean);
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null;
  const atCap = cap != null && watchlist.length >= cap;

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Watchlist</h1>
          </div>
          <div className="add-row">
            <span className="add-field">
              <input
                value={draft} placeholder="TICKER" maxLength={7} aria-label="Add a ticker"
                autoCapitalize="characters" autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="done"
                onChange={(e) => setDraft(cleanTicker(e.target.value))}
                onKeyDown={(e) => e.key === "Enter" && add()}
              />
            </span>
            <button className="btn btn-sm" onClick={add} disabled={atCap}>Add</button>
          </div>
        </div>
        {atCap && (
          <p style={{ color: "var(--warn)", fontSize: 13 }}>
            Free plans follow up to {cap} companies.{" "}
            <button className="linky" onClick={() => onNav("plans")}>Pro removes the cap</button>.
          </p>
        )}
      </div>

      {watchlist.length > 0 && (
        <>
          <dl className="sum cellrow">
            <div><dt>Companies followed</dt><dd>{watchlist.length}</dd></div>
            <div><dt>Reporting this week</dt><dd>{all.filter((r) => r.soon).length}</dd></div>
            <div><dt>Briefed this quarter</dt><dd>{all.filter((r) => r.brief).length} <small className="faint">of {all.length}</small></dd></div>
            <div><dt>Average grade</dt><dd style={{ color: avg ? getGrade(avg).c : "var(--ink-3)" }}>{avg ? getGrade(avg).g : "—"}</dd></div>
          </dl>

          <div className="toolbar" style={{ marginTop: 26 }}>
            <span className="count">Sorted by next report date</span>
            <Segmented label="Show" value={filter} options={FILTERS} onChange={setFilter} />
          </div>
        </>
      )}

      {rows.length > 0 ? (
        <table className="wl">
          <thead>
            <tr>
              <th>Company</th>
              <th>Next report</th>
              <th>Last brief</th>
              <th>Grade</th>
              <th className="r">Revenue</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.ticker}>
                <td>
                  <span className="wl-tk">{r.ticker}</span>
                  <span className="wl-co">{r.company}</span>
                </td>
                <td><span className={`wl-next${r.soon ? " soon" : ""}`}>{r.next}</span></td>
                <td className="hide-sm faint">{r.brief ? `${r.brief.quarter} ${r.brief.year}` : "—"}</td>
                <td>{r.brief ? <GradeBlock score={r.brief.score} /> : <span className="faint">—</span>}</td>
                <td className="hide-sm r">{r.brief?.financials?.revenue?.value || "—"}</td>
                <td className="wl-actions">
                  <span className="wl-act">
                    {r.brief
                      ? <button className="btn btn-q btn-sm" onClick={() => onOpenReport(r.brief)}>Brief</button>
                      : <button className="btn btn-q btn-sm" onClick={() => onNav("home")}>Generate</button>}
                    <WatchToggle ticker={r.ticker} on onToggle={onToggleWatch} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="empty">
          <EmptySkyline />
          <h4>Your watchlist is empty for now</h4>
          <p>
            {cap != null
              ? `Follow up to ${cap} companies to see when each one reports next.`
              : "Follow a company and its brief is waiting the morning after it reports."}
            {" "}Add a ticker above, or pick some up from the earnings calendar.
          </p>
          <button className="btn btn-out btn-sm" onClick={() => onNav("calendar")}>Open the calendar</button>
        </div>
      )}
    </div>
  );
}
