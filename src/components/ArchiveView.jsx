import { useMemo, useState } from "react";
import { getGrade } from "../lib/companies.js";
import { BriefCard, Segmented } from "./ui.jsx";
import EmptySkyline from "./EmptySkyline.jsx";
import Icon from "./Icon.jsx";
import { pathFor } from "../lib/routes.js";

const FILTERS = [
  ["all", "All"],
  ["watch", "Watchlist"],
  ["A", "Graded A"],
  ["low", "C and below"],
];

export default function ArchiveView({ reports, onOpenReport, onOpenBrief, onNav, watchlist, cap, topFive }) {
  const [filter, setFilter] = useState("all");
  // Period applies on Search, not on every click — picking Q1 shouldn't
  // immediately dump every Q1 you have ever generated.
  const [draft, setDraft] = useState({ q: "", y: "" });
  const [period, setPeriod] = useState({ q: "", y: "" });

  const years = useMemo(
    () => [...new Set(reports.map((r) => String(r.year)))].sort().reverse(),
    [reports]
  );
  const held = new Set(watchlist);

  const rows = reports
    .filter((r) => (!period.q || r.quarter === period.q) && (!period.y || String(r.year) === period.y))
    .filter((r) => {
      if (filter === "all") return true;
      if (filter === "watch") return held.has(r.ticker);
      if (filter === "A") return getGrade(r.score).g.startsWith("A");
      return r.score < 70;
    });

  const filtered = period.q || period.y || filter !== "all";

  const free = (topFive || []).filter((c) => c.brief).map((c) => ({ ticker: c.ticker, company: c.company, ...c.brief }));
  const open = (b) => (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    onOpenBrief(b);
  };

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Archive</h1>
            <p>Every brief you've run, kept here so you can come back to it.</p>
          </div>
          {/* An empty archive offers this under the free briefs instead. */}
          {reports.length > 0 && <button className="btn" onClick={() => onNav("home")}>Generate a brief</button>}
        </div>
      </div>

      {reports.length > 0 && (
        <>
          <div className="toolbar">
            <div className="period">
              <select value={draft.q} aria-label="Quarter" onChange={(e) => setDraft({ ...draft, q: e.target.value })}>
                <option value="">Any quarter</option>
                <option>Q1</option><option>Q2</option><option>Q3</option><option>Q4</option>
              </select>
              <select value={draft.y} aria-label="Year" onChange={(e) => setDraft({ ...draft, y: e.target.value })}>
                <option value="">Any year</option>
                {years.map((y) => <option key={y}>{y}</option>)}
              </select>
              <button className="btn btn-sm" onClick={() => setPeriod(draft)}>Search</button>
              {(period.q || period.y) && (
                <button className="chip" onClick={() => { setDraft({ q: "", y: "" }); setPeriod({ q: "", y: "" }); }}>Clear</button>
              )}
            </div>
            <Segmented label="Show" value={filter} options={FILTERS} onChange={setFilter} />
          </div>

          <div className="toolbar" style={{ borderBottom: 0, paddingBottom: 0 }}>
            <span className="count">
              <b>{rows.length}</b> {rows.length === 1 ? "brief" : "briefs"}
              {cap ? ` · we keep your last ${cap}` : ""}
            </span>
          </div>
        </>
      )}

      {rows.length > 0 ? (
        <div className="arc-grid">
          {rows.map((r) => <BriefCard key={r.id} report={r} onOpen={onOpenReport} />)}
        </div>
      ) : (
        <div className="empty">
          <EmptySkyline />
          <h4>{filtered ? "Nothing matches that filter" : "No briefs yet"}</h4>
          {!filtered && <p>{cap ? `We keep your last ${cap} briefs here. ` : ""}The five largest companies are briefed already, free to read:</p>}
          {/* The Top Five the market payload says are cached (c.brief): links,
              so they open in a new tab too, and reading one costs nothing. */}
          {!filtered && free.length > 0 && (
            <ul className="empty-five">
              {free.map((c) => (
                <li key={c.ticker}>
                  <a href={pathFor("report", c)} onClick={open(c)}>
                    <b>{c.ticker}</b><span>{c.company}</span><span>{c.quarter} {c.year}</span>
                    <Icon name="arrowRight" size={12} />
                  </a>
                </li>
              ))}
            </ul>
          )}
          <button className="btn btn-out btn-sm" onClick={() => onNav("home")}>Generate a brief</button>
        </div>
      )}
    </div>
  );
}
