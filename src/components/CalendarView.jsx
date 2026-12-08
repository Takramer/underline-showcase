import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiCalendar } from "../lib/api.js";
import { COMPANIES, useCompanyNames, apiUnnamed } from "../lib/companies.js";
import { lookupCompanyName, prettyCompanyName } from "../../lib/companyName.js";
import { Segmented, WatchToggle } from "./ui.jsx";
import EmptySkyline from "./EmptySkyline.jsx";
import Icon from "./Icon.jsx";
import { fixed, eps, isPenny } from "../../lib/money.js";

const SLOT = { AM: "AM · before the open", PM: "PM · after the close" };
const FILTERS = [["all", "All"], ["watch", "Watchlist"], ["est", "Has estimates"]];

// Consensus revenue spans five orders of magnitude across a week's filers, so
// the unit follows the number rather than forcing everything into billions.
const fmtRev = (n) =>
  n == null ? null
  : Math.abs(n) >= 1e9 ? `$${fixed(n / 1e9, 1)}B`
  : Math.abs(n) >= 1e6 ? `$${Math.round(n / 1e6)}M`
  : Math.abs(n) >= 1e3 ? `$${Math.round(n / 1e3)}K`
  : `$${Math.round(n)}`;

const hasEstimate = (e) => e.revenueEstimate != null || e.epsEstimate != null;

// The week stops fitting one row at 1000px (the 3-column rule in global.css).
const NARROW = "(max-width: 1000px)";
const narrowQ = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(NARROW) : null);
const subNarrow = (cb) => { const m = narrowQ(); m?.addEventListener("change", cb); return () => m?.removeEventListener("change", cb); };
const useNarrow = () => useSyncExternalStore(subNarrow, () => !!narrowQ()?.matches, () => false);


// Curated names win (Nike, Micron). Then the API, then the SEC snapshot — the
// live calendar feed has no company name of its own.
const companyName = (e, names) =>
  COMPANIES[e.ticker]?.name || prettyCompanyName(e.name || lookupCompanyName(names, e.ticker)) || null;

export default function CalendarView({ watchlist, onToggleWatch, onNav, token, isPro, onAsk, watchCap, showPennies, onPennies }) {
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [openQuiet, setOpenQuiet] = useState({});
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  // Bumped to re-run the fetch for the same week. Retrying by re-setting
  // `offset` to its current value does nothing — React bails out on an
  // unchanged value, so the effect never fires and the button looks broken.
  const [reload, setReload] = useState(0);
  const narrow = useNarrow();
  // Signing in or out changes the week a caller may see; an hourly token
  // refresh does not, so it must not refetch and reset the page.
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const signedIn = !!token;
  const held = new Set(watchlist);
  const atCap = watchCap != null && watchlist.length >= watchCap;
  const q = query.trim().toLowerCase();
  const names = useCompanyNames(apiUnnamed(data?.days));
  // Every name source has answered: the API stamped names, or the SEC snapshot
  // it falls back on has loaded. Until then a blank name is only pending.
  const lookedUp = !apiUnnamed(data?.days) || !!names;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    apiCalendar(offset, tokenRef.current).then((d) => {
      if (!alive) return;
      setData(d);
      // The server pins a free caller to this week and says so. Snap the arrows
      // back to match, or they would point at a week the page isn't showing.
      if (d?.locked) setOffset(0);
      setLoading(false);
    });
    return () => { alive = false; };
  }, [offset, reload, signedIn]);

  // A new week should not inherit which "no estimate" piles were opened.
  useEffect(() => { setOpenQuiet({}); }, [offset]);

  const matchesQuery = (e) => {
    if (!q) return true;
    const name = companyName(e, names) || "";
    return e.ticker.toLowerCase().includes(q) || name.toLowerCase().includes(q);
  };

  // A followed company stays, and a search hit stays, even while penny stocks
  // are hidden — otherwise the name you typed looks like it isn't reporting.
  const listed = (e) => showPennies || !isPenny(e.price) || held.has(e.ticker) || !!q;

  const passes = (e) =>
    listed(e) && matchesQuery(e) && (
      filter === "all" ? true
      : filter === "watch" ? held.has(e.ticker)
      : hasEstimate(e)
    );

  // apiCalendar swallows network errors and returns null, so "finished loading
  // with nothing" is the failure signal. Without this the page kept the word
  // "Loading…" in the toolbar forever and told the user their filter matched
  // nothing, when in fact the request never came back.
  const failed = !loading && data == null;
  // "Today" is the reader's own date, read the way the home page reads it. The
  // server's todayIndex is the UTC date (and cached for an hour), so at 23:30
  // in New York this page marked Friday while home said Thursday.
  const todayIso = new Date().toLocaleDateString("en-CA");
  const todayIndex = (data?.days || []).findIndex((d) => d.date === todayIso);

  let shown = 0, total = 0, estimated = 0, hiddenPennies = 0;
  const counts = { all: 0, watch: 0, est: 0 };
  const days = (data?.days || []).map((d, di) => {
    d.entries.forEach((e) => {
      if (isPenny(e.price) && !held.has(e.ticker)) hiddenPennies += 1;
      if (!listed(e) || !matchesQuery(e)) return;
      total += 1;
      counts.all += 1;
      if (held.has(e.ticker)) counts.watch += 1;
      if (hasEstimate(e)) counts.est += 1;
    });
    const keep = d.entries.filter(passes);
    shown += keep.length;
    estimated += keep.filter(hasEstimate).length;
    // Names the street priced sit up front. The rest collapse, unless the
    // reader is searching or looking at the watchlist — a hit buried under
    // "no estimate" would look like the search had failed.
    const featured = [];
    const quiet = [];
    keep.forEach((e) => {
      const row = { ...e, name: companyName(e, names), named: lookedUp };
      if (hasEstimate(e) || q || filter === "watch") featured.push(row);
      else quiet.push(row);
    });
    return { ...d, keep, featured, quiet, isToday: di === todayIndex && keep.length > 0 };
  });

  const filtered = filter !== "all" || !!q;
  const prevLocked = !isPro || loading || offset <= -4;
  const nextLocked = !isPro || loading || offset >= 4;
  const status = loading && !data
    ? "Loading the week."
    : failed
      ? ""
      : filtered
        ? `Showing ${shown} of ${total}.`
        : `${total} reporting · ${estimated} with an estimate.`;

  const clearFilters = () => { setFilter("all"); setQuery(""); };

  // Below the one-row week, today was off screen: on a phone the week scrolled
  // sideways from Monday with 1,600 px of blank page under it, and at 768 the
  // third row held today 2,300 px down. On this week, unfiltered, days already
  // over now fold away below today. A search or filter shows every day, so a
  // hit is never hidden in the fold. Each week sets its column count (--n).
  const fold = narrow && !filtered && offset === 0 && todayIndex > 0;
  const pastCount = fold ? days.slice(0, todayIndex).reduce((n, d) => n + d.keep.length, 0) : 0;

  const renderDay = (d) => (
    <section className={`day${d.isToday ? " today" : ""}`} key={d.date} aria-labelledby={`day-${d.date}`}>
      <div className="dh">
        <h2 id={`day-${d.date}`}>{d.label}</h2>
        {d.isToday && <span className="now">Today</span>}
      </div>
      {d.keep.length === 0 ? (
        d.entries.some((e) => listed(e)) ? null
        // Nothing listed but something scheduled means every entry is
        // a hidden penny stock. Say so — "Nothing scheduled" was false.
        : d.entries.length > 0 ? (
          <p className="none">
            {d.entries.length} hidden under $5.{" "}
            <button type="button" className="linky" onClick={() => onPennies(true)}>Show</button>
          </p>
        ) : <p className="none">No reports scheduled.</p>
      ) : ["AM", "PM"].map((s) => {
        const inSlot = d.featured.filter((e) => e.slot === s);
        const quiet = d.quiet.filter((e) => e.slot === s);
        const key = `${d.date}-${s}`;
        const opened = !!openQuiet[key];
        if (inSlot.length === 0 && quiet.length === 0) {
          return (
            <div key={s}>
              <h3 className="slot">{SLOT[s]}</h3>
              <p className="none">Nothing here.</p>
            </div>
          );
        }
        return (
          <div key={s}>
            <h3 className="slot">{SLOT[s]}</h3>
            {inSlot.length > 0 && (
              <ul className="ents">
                {inSlot.map((e) => (
                  <Entry
                    key={e.ticker}
                    e={e}
                    held={held.has(e.ticker)}
                    atCap={atCap}
                    onToggleWatch={onToggleWatch}
                    onAsk={onAsk}
                    date={d.date}
                  />
                ))}
              </ul>
            )}
            {quiet.length > 0 && (
              <>
                <button
                  type="button"
                  className="quiet-toggle"
                  aria-expanded={opened}
                  onClick={() => setOpenQuiet((o) => ({ ...o, [key]: !o[key] }))}
                >
                  {opened ? "Hide" : inSlot.length === 0
                    ? `${quiet.length} ${quiet.length === 1 ? "company" : "companies"}, no estimate`
                    : `${quiet.length} more, no estimate`}
                </button>
                {opened && (
                  <ul className="ents">
                    {quiet.map((e) => (
                      <Entry
                        key={e.ticker}
                        e={e}
                        held={held.has(e.ticker)}
                        atCap={atCap}
                        onToggleWatch={onToggleWatch}
                        onAsk={onAsk}
                        date={d.date}
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
        );
      })}
    </section>
  );

  return (
    <div className="wrap">
      <div className="page-head">
        <div className="ph-row">
          <div>
            <h1>Earnings calendar</h1>
            <p>This week's earnings reports, with the analysts' consensus estimates. Companies with an estimate come first.</p>
          </div>
          <button className="btn btn-out btn-sm" onClick={() => onNav("watchlist")}>Open watchlist</button>
        </div>
      </div>

      <div className="toolbar cal-tools">
        <div className="wk">
          <span className="wk-nav">
            <button
              className="chip"
              aria-label="Previous week"
              aria-disabled={prevLocked || undefined}
              disabled={isPro && (loading || offset <= -4)}
              aria-describedby={!isPro ? "cal-pro-note" : undefined}
              onClick={() => { if (!prevLocked) setOffset((n) => n - 1); }}
            >
              <Icon name="arrowLeft" />
            </button>
            <b>{data?.range || (loading ? "Loading…" : "Unavailable")}</b>
            <button
              className="chip"
              aria-label="Next week"
              aria-disabled={nextLocked || undefined}
              disabled={isPro && (loading || offset >= 4)}
              aria-describedby={!isPro ? "cal-pro-note" : undefined}
              onClick={() => { if (!nextLocked) setOffset((n) => n + 1); }}
            >
              <Icon name="arrowRight" />
            </button>
          </span>
          {/* One unit, so a narrow screen wraps the pair and never strands the badge. */}
          {((offset === 0 && data?.range) || !isPro) && (
            <span className="wk-note">
              {offset === 0 && data?.range && <span className="sub">this week</span>}
              {!isPro && <span className="tag-box">Pro</span>}
            </span>
          )}
        </div>
        <label className="cal-find">
          <span className="sr-only">Find a company this week</span>
          <input
            value={query}
            placeholder="Find a company"
            aria-label="Find a company this week"
            autoComplete="off" autoCorrect="off" spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="cal-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <Icon name="close" />
            </button>
          )}
        </label>
        <Segmented
          label="Show"
          value={filter}
          options={FILTERS.map(([k, label]) => [k, data ? `${label} ${counts[k]}` : label])}
          onChange={setFilter}
        />
      </div>

      {/* The season is a paid line. Say so once, above the week, rather than
          leaving two dead arrows to explain themselves. */}
      {!isPro && (
        <div className="notice notice-signal cal-lock" id="cal-pro-note">
          <p><strong>This week only.</strong> Pro opens the four weeks either side.</p>
          <button className="btn btn-sm" onClick={() => onNav("plans")}>Compare plans</button>
        </div>
      )}

      {atCap && (
        <p className="cal-cap" role="status">
          Free plans follow {watchCap} companies.{" "}
          <button className="linky" onClick={() => onNav("plans")}>Pro removes the cap</button>.
        </p>
      )}

      {failed ? (
        <div className="empty">
          <EmptySkyline />
          <h4>We couldn't load the calendar just now</h4>
                    <button className="btn btn-out btn-sm" onClick={() => setReload((n) => n + 1)}>Try again</button>
        </div>
      ) : data?.unavailable ? (
        <div className="empty">
          <EmptySkyline />
          <h4>The calendar feed isn't configured</h4>
          <p>{data.unavailable}</p>
        </div>
      ) : loading && !data ? (
        <div className="week" aria-busy="true" aria-label="Loading the week">
          {Array.from({ length: 5 }, (_, i) => (
            <div className="day" key={i} aria-hidden="true">
              <div className="dh"><span className="skel-bar" /></div>
              {Array.from({ length: 5 }, (_, j) => <div className="skel-row" key={j} />)}
            </div>
          ))}
        </div>
      ) : shown > 0 ? (
        fold ? (
          <>
            <div className="week" style={{ "--n": Math.min(3, days.length - todayIndex) }}>{days.slice(todayIndex).map(renderDay)}</div>
            <details className="more">
              <summary>
                {/* Short enough for one line at 320: the + and the dates say what it holds. */}
                {days[0].label}{todayIndex > 1 ? ` to ${days[todayIndex - 1].label}` : ""}
                {pastCount ? ` · ${pastCount} ${pastCount === 1 ? "company" : "companies"}` : ""}
              </summary>
              <div className="week" style={{ "--n": Math.min(3, todayIndex) }}>{days.slice(0, todayIndex).map(renderDay)}</div>
            </details>
          </>
        ) : <div className="week">{days.map(renderDay)}</div>
      ) : (
        <div className="empty">
          <EmptySkyline />
          <h4>{q ? `Nothing matches "${query.trim()}"` : "Nothing this week matches"}</h4>
          <p>
            {q
              ? "No company reporting between these dates has that ticker or name."
              : "No company reporting between these dates passes that filter."}
          </p>
          <button className="btn btn-out btn-sm" onClick={clearFilters}>Show everything</button>
        </div>
      )}

      <div className="wire-foot cal-foot">
        <span className="held-key"><i aria-hidden="true" /> On your watchlist</span>
        <span role="status">
          {status}{status && !loading && !failed && data && !data.unavailable ? " Consensus, not reported results." : ""}
          {!showPennies && !q && hiddenPennies > 0 && !loading && data && !failed ? (
            <> <button type="button" className="linky" onClick={() => onPennies(true)}>Show {hiddenPennies} under $5</button></>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function Entry({ e, held, atCap, onToggleWatch, onAsk, date }) {
  const rev = fmtRev(e.revenueEstimate);
  const epsLabel = eps(e.epsEstimate);
  return (
    <li className={`ent${held ? " held" : ""}`}>
      <div className="et">
        {/* Fills in the ask on home; it does not generate or spend a brief. */}
        <button
          type="button"
          className="cal-brief"
          onClick={() => onAsk(e.ticker, date)}
          aria-label={e.name ? `Set up a brief for ${e.ticker}, ${e.name}` : `Set up a brief for ${e.ticker}`}
        >
          {e.ticker}
        </button>
        {e.name
          ? <span className="cal-co" title={e.name}>{e.name}</span>
          // Names come from the SEC's ticker file. A ticker missing there has
          // usually left the SEC (MGIC: Magic Software filed to deregister in
          // March 2026) while the earnings feed still lists it, and no brief
          // can be built for it. Say that instead of leaving the line blank.
          : e.named && <span className="cal-co">Not on the SEC's ticker list</span>}
      </div>
      <WatchToggle ticker={e.ticker} on={held} disabled={!held && atCap} onToggle={onToggleWatch} />
      {(rev || epsLabel) && (
        <span className="cn est">
          {/* Four readers took these for reported results. */}
          {rev && <b>Rev est. <span>{rev}</span></b>}
          {epsLabel && <b>EPS est. <span>{epsLabel}</span></b>}
        </span>
      )}
    </li>
  );
}
