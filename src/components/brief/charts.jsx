import { getGrade } from "../../lib/companies.js";
import { dollarsText, spanOf, plainChange } from "../../lib/brief.js";
import { fixed, guideValue } from "../../../lib/money.js";
import { usd, minus } from "../../lib/flow.js";

// The brief's drawings. Each one is CSS boxes sized by its figure, with the
// figures beside it as text: the boxes are hidden from a screen reader and the
// text is what it reads. Colour follows the system: ink is the level, cobalt
// is money kept or a rise, red is money spent or a fall, the hatch is cost.

// The first score of each letter, from getGrade() in lib/grades.js.
const BANDS = [["F", 0], ["D", 47], ["C", 60], ["B", 73], ["A", 87]];

/** The grade as a scale: the quarter's mark and the five lines under it, one axis. */
export function GradeScale({ score, lines, reasons }) {
  const grade = getGrade(score);
  const row = (label, n, all, reason) => (
    <div className={`gsc-r${all ? " all" : ""}`} key={label}>
      <dt>{label}</dt>
      <dd>
        <span className="gsc-t" aria-hidden="true"><i style={{ width: `${Math.min(Math.max(n, 0), 100)}%` }} /></span>
        <b>{n}</b><em>{getGrade(n).g}</em>
      </dd>
      {/* The reason is a cell of its own, so stacked it can run the full width under the label's line without the label's box covering the figures. */}
      {reasons && reason && <dd className="gsc-y">{reason}</dd>}
    </div>
  );
  return (
    <div className={`gsc${reasons ? " why" : ""}`} style={{ "--gr": grade.c }}>
      <div className="gsc-ax" aria-hidden="true">
        <span />
        <span className="gsc-b">
          {BANDS.map(([g, from], i) => (
            // The same arithmetic as the track's own band lines (a 1px line placed by percent), so the two meet.
            <i key={g} className={grade.g[0] === g ? "on" : undefined} style={{ left: `calc((100% - 1px) * ${from / 100})`, width: `calc((100% - 1px) * ${((BANDS[i + 1]?.[1] ?? 100) - from) / 100})` }}>{g}</i>
          ))}
        </span>
      </div>
      <dl>
        {row("This quarter", score, true)}
        {lines.map((d) => row(d.label, d.score, false, d.reason))}
      </dl>
    </div>
  );
}

const cents = (n) => `${fixed(n, 1)}¢`;
const at = (v, top) => `${Math.max(0, Math.min(100, (v / top) * 100))}%`;
// A 2px mark centred on its value: at the scale's end it stays inside the bar's box instead of hanging 1px past it.
const mark = (v, top) => `min(${at(v, top)}, calc(100% - 1px))`;

// ── the panel ───────────────────────────────────────────────────────────────
// One instrument for the Glance and for the figures in Full: a row a measure,
// its name on the left, its drawing in the middle, its figure on the right.
// One language for every row: ink is an amount now, the thin tick on a bar is
// the same amount a year earlier, cobalt is money kept or coming in, red is
// money spent or going out, the hatch is cost. A change is a coloured figure,
// never a coloured bar.
export function Panel({ children, className }) {
  return <dl className={`gp${className ? ` ${className}` : ""}`}>{children}</dl>;
}

function Row({ k, label, sub, graphic, fig, note, style }) {
  return (
    <div className={`gp-r gp-${k}`} style={style}>
      <dt>{label}{sub && <small>{sub}</small>}</dt>
      <dd className="gp-g" aria-hidden="true">{graphic}</dd>
      <dd className="gp-f">{fig}</dd>
      {note && <dd className="gp-n">{note}</dd>}
    </div>
  );
}

/** The grade on its 0 to 100 scale: the quarter's bar, a square for each scorecard line, the letter bands under it. */
export function GradeRow({ score, lines }) {
  const grade = getGrade(score);
  const by = [...lines].sort((a, b) => a.score - b.score);
  const lo = by[0], hi = by[by.length - 1];   // the lowest line is named; the ticks show the rest
  return (
    <Row
      k="grade" label="Grade" style={{ "--gr": grade.c }}
      // On a phone the squares and their key give way to the headline: the lowest line is named beside the label.
      sub={<>{grade.label}{by.length > 1 && lo.score !== hi.score && <span className="gs-lo">, lowest line {lo.label}</span>}</>}
      graphic={(
        <span className="gs">
          <span className="gs-t"><i className="gs-fill" style={{ width: at(score, 100) }} /></span>
          {/* The scorecard's lines are squares under the bar, the lowest one filled.
              Not ticks: on the money bars a tick means a year ago. */}
          {by.length > 1 && <span className="gs-m">{lines.map((l) => <i key={l.label} className={l === lo ? "lo" : undefined} style={{ left: at(l.score, 100) }} />)}</span>}
          <span className="gs-b">
            {BANDS.map(([g, from], i) => (
              <i key={g} className={grade.g[0] === g ? "on" : undefined} style={{ left: `${from}%`, width: `${(BANDS[i + 1]?.[1] ?? 100) - from}%` }}>{g}</i>
            ))}
          </span>
        </span>
      )}
      fig={<b className="gp-letter">{grade.g}<span className="sr-only">, {score} of 100</span></b>}
      note={by.length > 1 && lo.score !== hi.score && <>Squares: the scorecard’s lines. Filled is the lowest, {lo.label}.</>}
    />
  );
}

/** The scale the dollar rows share: the largest of them, which is revenue. */
export const moneyTop = (rows) => Math.max(...rows.filter((r) => r && r.unit !== "eps").map((r) => Math.max(r.now || 0, r.ago || 0, r.of || 0)), 0);

/**
 * Money now against a year ago. Rows in dollars share one scale, so profit
 * reads as its part of revenue; `scale` hands that scale to rows drawn apart
 * from revenue (cash). Per share is another unit: a figure, no bar.
 * `detail` adds the year-ago figure in words (Full); `period` is the block's
 * span, and a row on another one says so.
 */
export function MoneyRows({ rows, period, detail, scale: shared }) {
  const top = shared || moneyTop(rows);
  return rows.map((r) => {
    const off = r.period && spanOf(r.period) !== spanOf(period) ? r.period : null;
    // A dollar row larger than revenue, or a flow over another span (nine months
    // against a quarter), cannot sit on revenue's scale: it keeps its own, under
    // the heavier rule. A balance on a date can.
    const apart = shared && off && !/^(as of|on|balance)\b/i.test(off);
    const big = r.unit !== "eps" && r.of == null && (apart || Math.max(r.now || 0, r.ago || 0) > top);
    const own = big ? Math.max(r.now || 0, r.ago || 0) : top;
    const scale = r.of != null ? r.of : own;
    const draws = r.unit !== "eps" && scale > 0 && r.now >= 0;
    const under = [off, detail && r.agoText && `a year ago ${r.agoText}`].filter(Boolean).join(" · ");
    return (
      <Row
        key={r.key} k={big ? "money own" : "money"} label={r.label}
        graphic={draws && (
          <span className={`mb${r.of != null ? " of" : ""}`}>
            <i className={r.of != null ? "mb-kept" : "mb-now"} style={{ width: at(r.now, scale) }} />
            {r.of == null && r.ago > 0 && <i className="mb-ago" style={{ left: mark(r.ago, scale) }} />}
          </span>
        )}
        fig={<><b>{r.nowText}</b><em className={r.up == null ? undefined : r.up ? "up" : "down"}>{r.change}</em></>}
        note={under && under.charAt(0).toUpperCase() + under.slice(1)}
      />
    );
  });
}

// The strip's fills, and the words for them. Research, selling and other running costs are one colour: spent.
const FILL = { cost: "cost", rd: "spent", sga: "spent", opx: "spent", tax: "tax", kept: "kept" };
// One key on every brief: hatch is the cost side (cost of revenue, with whatever the filing does not
// split out), red is the named operating lines, grey is tax and the rest, cobalt is what was kept.
const FILL_WORD = { cost: "Cost", spent: "Operating", tax: "Tax, other" };

/** Each dollar of revenue as one strip, cut where the money went. */
export function DollarRow({ strip, detail }) {
  const kept = strip.parts[strip.parts.length - 1];
  const fills = [...new Set(strip.parts.map((p) => FILL[p.k]))];
  // The Glance draws one block a fill: research and selling are one red block there. Full keeps the split.
  const parts = detail ? strip.parts : fills.map((f) => strip.parts.filter((p) => FILL[p.k] === f).reduce((a, p) => ({ k: f, share: a.share + p.share, ago: a.ago + (p.ago || 0) }), { share: 0, ago: 0 }));
  const bar = (key, cls) => (
    <span className={`ds-bar${cls}`}>{parts.map((p) => <i key={p.k} className={`ds-${FILL[p.k] || p.k}`} style={{ flexGrow: p[key] }} />)}</span>
  );
  return (
    <Row
      k="dollar" label="Each dollar of revenue"
      graphic={<>{bar("share", "")}{detail && strip.agoKnown && bar("ago", " ago")}</>}
      fig={<><b>{cents(kept.share)}</b><span>kept</span></>}
      note={(
        <span className="gp-key">
          {detail
            // Full: every part by name with its cents, so the strip needs no table under it.
            ? strip.parts.map((p) => <span key={p.k} className="nb"><i className={`ds-${FILL[p.k]}`} aria-hidden="true" />{p.label} {cents(p.share)}{strip.agoKnown && ` (${cents(p.ago)})`}</span>)
            : fills.map((f) => <span key={f} className="nb"><i className={`ds-${f}`} aria-hidden="true" />{f === "kept" ? kept.label : f === "cost" && !fills.includes("spent") ? "Costs" : FILL_WORD[f]}</span>)}
          {detail && strip.agoKnown && <span>In brackets and the thin strip: a year ago</span>}
          {detail && strip.loss != null && <span>Operating loss: {fixed(strip.loss, 1)}% of revenue</span>}
        </span>
      )}
    />
  );
}

/**
 * Cash in from operations over cash out, one scale, each amount printed beside
 * its colour. Full adds what the outflows were.
 */
export function CashRows({ cash, period, detail, scale }) {
  const flow = cash.flow;
  const bal = cash.balance && { key: "cashOnHand", label: "Cash on hand", ...cash.balance, up: cash.balance.ago == null ? null : cash.balance.now >= cash.balance.ago };
  if (!flow) {
    // No cash-flow statement on the brief: what it does print, on revenue's scale like the rows above.
    return <MoneyRows rows={detail ? [...cash.rows, ...(bal ? [bal] : [])] : cash.rows.slice(0, 1)} period={period} detail={detail} scale={scale} />;
  }
  // Cash reads against the revenue rows above it, so it is drawn on their scale. Larger than revenue: its own.
  const most = Math.max(flow.in.val, flow.out);
  const big = !(scale >= most);
  const top = big ? most : scale;
  // A name and its figure stay on one line: a break may fall only between outflows.
  const names = flow.outs.flatMap((o, i) => [<span key={o.k} className="nb">{o.label.toLowerCase()} {o.text}{i < flow.outs.length - 1 ? "," : ""}</span>, " "]);
  return (
    <>
      <Row
        k={big ? "cash own" : "cash"} label="Cash"
        sub={flow.period && spanOf(flow.period) !== spanOf(period) ? flow.period : null}
        graphic={(
          <span className="cb">
            <i className="cb-in" style={{ width: at(flow.in.val, top) }} />
            {flow.outs.length > 0 && <i className="cb-out" style={{ width: at(flow.out, top) }} />}
          </span>
        )}
        fig={(
          <span className="gp-key gp-io">
            <span className="nb"><i className="cb-in" aria-hidden="true" /><b>{flow.in.text}</b> in</span>
            {flow.outs.length > 0 && <span className="nb"><i className="cb-out" aria-hidden="true" /><b>{flow.outText}</b> out</span>}
          </span>
        )}
        note={detail && <>In from operations. {flow.outs.length > 0 && <>Out: {names}</>}</>}
      />
      {detail && bal && <MoneyRows rows={[bal]} period={period} detail scale={scale} />}
    </>
  );
}

/**
 * What the next filing settles. The bar is today's figure from zero, the line
 * is the threshold, the strip under the bar is the side of it the brief is
 * watching for: how far the bar stops short of the line, or runs past it, is the read.
 */
export function WatchRows({ items, detail }) {
  if (!items.length) return null;
  return (
    <>
      {items.map((w) => {
        const top = Math.max(w.now || 0, w.threshold || 0) * 1.1;
        return (
          <Row
            key={w.key} k="watch" label={detail ? w.name : <><span className="gp-tag">Watch next</span>{w.name}</>}
            graphic={w.now != null && w.now >= 0 && w.threshold > 0 && (
              <span className="wm">
                <i className="wm-zone" style={w.op === "below" ? { left: 0, width: at(w.threshold, top) } : { left: at(w.threshold, top), right: 0 }} />
                <i className="wm-now" style={{ width: at(w.now, top) }} />
                <i className="wm-line" style={{ left: mark(w.threshold, top) }} />
              </span>
            )}
            fig={w.op === "guide" ? <b>{w.level}</b> : <><span>{w.op}</span><b>{w.level}</b></>}
            note={w.nowText && `Now ${w.nowText}${detail && w.nowPeriod ? ` ${w.nowPeriod}` : ""}`}
          />
        );
      })}
    </>
  );
}

/**
 * Segments as rows of the same panel: a bar a segment, on one scale. When the
 * segments add up to revenue the scale is revenue and each row prints its
 * share; otherwise the longest bar is the largest segment listed.
 */
export function SegmentRows({ segs, mix }) {
  const vals = segs.map((x) => usd(x.value));
  const top = mix ? vals.reduce((a, b) => a + b, 0) : Math.max(...vals.filter((v) => v > 0), 0);
  return segs.map((seg, i) => (
    <Row
      key={seg.name} k="seg" label={seg.name}
      graphic={vals[i] > 0 && top > 0 && <span className="mb"><i className="mb-now" style={{ width: at(vals[i], top) }} /></span>}
      fig={<>{mix && <span>{fixed(mix[i] * 100, 0)}%</span>}<b>{seg.value}</b><em className={seg.positive ? "up" : "down"}>{plainChange(seg.change)}</em></>}
      note={seg.note}
    />
  ));
}

/**
 * A figure the company gives outside its statements, as a row: its name, the
 * figure, and the change when the brief states one against a year earlier.
 * The bar is today at full width and the tick is where a year earlier stood.
 */
export function MetricRows({ rows }) {
  return rows.map((r) => {
    const top = Math.max(1, r.ago || 0);
    return (
      <Row
        key={r.key} k="metric" label={r.label}
        graphic={r.ago > 0 && <span className="mb"><i className="mb-now" style={{ width: at(1, top) }} /><i className="mb-ago" style={{ left: mark(r.ago, top) }} /></span>}
        fig={<><b>{r.figure}</b><em className={r.change ? (r.up ? "up" : "down") : undefined}>{r.change}</em></>}
        note={r.note}
      />
    );
  });
}

const TREND = { revenue: "Revenue", grossProfit: "Gross profit", operatingIncome: "Operating income", netIncome: "Net income", operatingCashFlow: "Operating cash flow", freeCashFlow: "Free cash flow" };

/** Eight quarters, a row a measure: eight columns on the measure's own scale, the last one cobalt, a loss red. */
export function TrendRows({ trend }) {
  const last = trend.labels.length - 1;
  return trend.series.map((s) => {
    const max = Math.max(...s.vals.map(Math.abs), 1);
    return (
      <Row
        key={s.key} k="trend" label={TREND[s.key] || s.key}
        graphic={<span className="tr-c">{s.vals.map((v, i) => <i key={i} className={`${i === last ? "now" : ""}${v < 0 ? " neg" : ""}`} style={{ height: `${(Math.abs(v) / max) * 100}%` }} />)}</span>}
        fig={<b>{dollarsText(s.vals[last])}</b>}
        note={<>{trend.labels[0]} {dollarsText(s.vals[0])} to {trend.labels[last]} {dollarsText(s.vals[last])}, three months to each date<span className="sr-only">: {s.vals.map((v, i) => `${trend.labels[i]} ${dollarsText(v)}${trend.derived[i] ? " (full year less nine months)" : ""}`).join(", ")}</span></>}
      />
    );
  });
}

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th … 21st, 81st. */
export const ordinal = (n) => {
  const t = n % 100, u = n % 10;
  return `${n}${t >= 11 && t <= 13 ? "th" : u === 1 ? "st" : u === 2 ? "nd" : u === 3 ? "rd" : "th"}`;
};

/** Where the company sits among every filer of the period: a bar to its percentile on a 0 to 100 line, the median marked at the middle. */
export function StandingRows({ metrics }) {
  return metrics.map((m) => (
    <Row
      key={m.label} k="stand" label={`${m.label}, among filers`}
      graphic={<span className="mb pc"><i className="mb-now" style={{ width: at(m.percentile, 100) }} /></span>}
      fig={<><b>{ordinal(m.percentile)}</b><span>percentile</span></>}
      note={`${m.value} against a median of ${m.median} across ${m.universe.toLocaleString()} US filers of the same period`}
    />
  ));
}

const shares = (n) => `${fixed(n / 1e6, 1)}M`;
const dayOf = (d) => {
  const t = d ? new Date(`${d}T12:00:00Z`) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : d;
};

/**
 * The market's two measures as rows: shares sold short at quarter end, and
 * where analysts' price targets sit (the band is the range, the line the
 * median, the bar the close after the release).
 */
export function MarketRows({ shortI, target, close }) {
  const pts = shortI ? [shortI.start, shortI.end, shortI.latest].filter(Boolean) : [];
  const top = Math.max(...pts.map((p) => p.shares || 0), 0);
  const lo = usd(target?.low), hi = usd(target?.high), mid = usd(target?.median);
  const scale = Math.max(hi || 0, mid || 0, close || 0) * 1.05;
  return (
    <>
      {shortI && top > 0 && (
        <Row
          k="short" label="Short interest"
          graphic={<span className="mb"><i className="mb-now" style={{ width: at(shortI.end.shares, top) }} /></span>}
          fig={<><b>{shares(shortI.end.shares)}</b>{shortI.changePct != null && <em className={shortI.changePct > 0 ? "down" : "up"}>{shortI.changePct > 0 ? "+" : shortI.changePct < 0 ? "−" : ""}{Math.abs(shortI.changePct)}%</em>}</>}
          note={<>Shares short at quarter end, {dayOf(shortI.end.date)}: {shortI.end.daysToCover ?? "—"} days to cover. Quarter start, {dayOf(shortI.start.date)}: {shares(shortI.start.shares)}, {shortI.start.daysToCover ?? "—"} days.{shortI.latest && <> Latest, {dayOf(shortI.latest.date)}: {shares(shortI.latest.shares)}, {shortI.latest.daysToCover ?? "—"} days.</>} From FINRA.</>}
        />
      )}
      {mid > 0 && (
        <Row
          k="target" label="Analysts’ price target"
          graphic={scale > 0 && (
            <span className="mb rg">
              {close > 0 && <i className="mb-now" style={{ width: at(close, scale) }} />}
              {lo > 0 && hi > lo && <i className="rg-band" style={{ left: at(lo, scale), width: `calc(${at(hi, scale)} - ${at(lo, scale)})` }} />}
              <i className="rg-mid" style={{ left: at(mid, scale) }} />
            </span>
          )}
          fig={<><b>{target.median}</b><span>median</span></>}
          note={<>{target.low && <>Targets run {target.low} to {target.high}, twelve months out. </>}{close > 0 && <>The bar is the close after the release, ${close.toFixed(2)}. </>}From analyst data feeds.</>}
        />
      )}
    </>
  );
}

const OUT = { above: ["Beat the top", "up"], inside: ["Inside the range", undefined], below: ["Missed the bottom", "down"], unsettled: ["Not yet settled", undefined] };

/** What management guided against what the filing reports: the guided range as a band, the actual as a mark. */
export function SaidLedger({ lines }) {
  return (
    <div className="sl">
      {lines.map((g) => {
        const [word, cls] = OUT[g.outcome] || OUT.unsettled;
        // The line runs past the range by its own width each side, and further to reach the actual.
        const span = g.high - g.low || Math.abs(g.high) * 0.02 || 1;
        const lo = Math.min(g.low - span, g.actual ?? g.low), hi = Math.max(g.high + span, g.actual ?? g.high);
        const at = (v) => `${((v - lo) / (hi - lo)) * 100}%`;
        return (
          <div className="sl-r" key={g.concept}>
            <div className="sl-h">
              <b>{g.concept === "revenue" ? "Revenue" : "GAAP gross margin"}</b>
              <em className={cls}>{word}</em>
            </div>
            <div className="sl-t" aria-hidden="true">
              <i className="band" style={{ left: at(g.low), width: `calc(${at(g.high)} - ${at(g.low)})` }} />
              {g.actual != null && <i className={`act${cls ? ` ${cls}` : ""}`} style={{ left: at(g.actual) }} />}
            </div>
            <p className="sl-f">
              <span>Guided <b>{guideValue(g.concept, g.low)}</b> to <b>{guideValue(g.concept, g.high)}</b></span>
              <span>Actual {g.actual == null ? "not reported" : <b>{guideValue(g.concept, g.actual)}</b>}</span>
            </p>
            <p className="sl-q">“{g.quote}”</p>
          </div>
        );
      })}
    </div>
  );
}
