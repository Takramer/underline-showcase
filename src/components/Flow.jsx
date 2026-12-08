import { flowModel } from "../lib/flow.js";

// Where the quarter's revenue went: segments into revenue, revenue into cost
// and gross profit, gross profit into operating costs and what is left.
// Dollars for what the filing prints, percent of revenue for the rest. See
// src/lib/flow.js for what is drawn when a brief is missing a piece.
//
// Two drawings of one model: ribbons where the figure is at least 1040px wide,
// stacked bars below that. The ribbons are an SVG that scales with its box, so
// its 12-unit labels are 11px on screen only from there up (plates.css holds
// the container query). The revenue figure sits in the caption above both
// drawings: inside the diagram it sat on the hatched cost band and read as the cost.
// The figure carries the sentence; both drawings are hidden from a screen
// reader so it is not read three times.

const H = 340;           // drawn height of 100% of revenue
const TOP = 12;
const one = (n) => n.toFixed(1);   // 17 reads as rounder than its neighbours; 17.0 does not
const NODE = 12;

const ribbon = (x0, a0, b0, x1, a1, b1) => {
  const m = (x0 + x1) / 2;
  return `M${x0},${a0}C${m},${a0} ${m},${a1} ${x1},${a1}L${x1},${b1}C${m},${b1} ${m},${b0} ${x0},${b0}Z`;
};

function Label({ x, y, k, n, s, tone, small }) {
  return (
    <g className={tone ? `fl-${tone}` : undefined}>
      <text className="fl-k" x={x} y={small ? y + 11 : y}>{k}</text>
      <text className={`fl-n${small ? " sm" : ""}`} x={x} y={small ? y + 32 : y + 26}>{n}</text>
      {/* Small: the change follows its figure on one line, wherever the figure ends. */}
      {s && (small
        ? <text className="fl-s" x={x} y={y + 32}><tspan className="fl-n sm" visibility="hidden">{n}</tspan><tspan dx="8">{s}</tspan></text>
        : <text className="fl-s" x={x} y={y + 44}>{s}</text>)}
    </g>
  );
}

// One stacked bar and the words for its parts. `from` is where the bar starts,
// as a share of revenue: 2px gaps sit between parts, so the offset counts the
// gap the bar above has at that point and the edges line up to the pixel.
function row(parts, from = 0) {
  return (
    <div className="fr-row">
      <div className="fr-bar" style={from ? { paddingLeft: `calc((100% - 2px) * ${from} + 2px)` } : undefined}>
        {/* x100: flex-grow values that sum under 1 would leave the bar short of its width */}
        {parts.map((p) => <i key={p.t} className={p.c} style={{ flexGrow: p.v * 100 }} />)}
      </div>
      <div className="fr-key">
        {parts.map((p) => <span key={p.t} className={/down/.test(p.c) ? "down" : undefined}><i className={p.c} /><b>{p.n}</b>{p.t}{p.s && <em>{p.s}</em>}</span>)}
      </div>
    </div>
  );
}

export default function Flow({ report, plain }) {
  const m = flowModel(report);
  if (!m || (m.grossMargin == null && !m.segments.length)) return null;

  const hasSeg = m.segments.length > 0;
  // The last nodes leave 150 units for their labels, so the drawing ends near the column's right edge.
  const [B, C, D] = hasSeg ? [300, 630, 960] : [0, 480, 960];
  const gh = m.grossMargin == null ? 0 : (m.grossMargin / 100) * H;
  const cy = TOP + gh + 30;
  const oh = m.opMargin == null ? 0 : (m.opMargin / 100) * H;
  const ey = TOP + oh + 62;
  const eh = m.opCosts == null ? 0 : (m.opCosts / 100) * H;

  let sy = 0, ty = TOP;
  const segs = m.segments.map((s) => {
    const h = (s.value / m.revenue) * H;
    const out = { ...s, h, y: sy, ty };
    sy += h + 12; ty += h;
    return out;
  });

  const said = [
    `Revenue ${m.revenueLabel}.`,
    hasSeg && `${m.segments.map((s) => `${s.name} ${s.label}`).join(", ")}.`,
    m.grossMargin != null && `Cost of revenue ${m.cost}% of revenue, gross profit ${m.grossMargin}%.`,
    m.opMargin != null && `Operating costs ${m.opCosts}% of revenue, operating income ${m.opMargin}%.`,
    m.loss != null && `Operating loss ${m.loss}% of revenue.`,
  ].filter(Boolean).join(" ");

  return (
    <figure className="flow" role="img" aria-label={said}>
      {/* `plain`: inside a brief's section the caption is a sentence, not a second label. */}
      <figcaption className={plain ? "fl-cap" : "pl-lab"}>
        Where {m.revenueLabel} of revenue went{m.revenuePeriod && (plain ? `, ${m.revenuePeriod}.` : ` · ${m.revenuePeriod}`)}
      </figcaption>
      <svg viewBox="0 0 1124 384" aria-hidden="true" focusable="false">
        <defs>
          <pattern id="fl-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" className="fl-hatch-bg" />
            <line x1="0" y1="0" x2="0" y2="6" className="fl-hatch-ln" />
          </pattern>
        </defs>

        {segs.map((s) => (
          <g key={s.name}>
            <path className="fl-seg" d={ribbon(NODE, s.y, s.y + s.h, B, s.ty, s.ty + s.h)} />
            <rect className="fl-node" x="0" y={s.y} width={NODE} height={Math.max(s.h, 2)} />
            <Label x={26} y={s.h > 60 ? s.y + 22 : s.y} small={s.h <= 60} k={s.name} n={s.label} s={s.change} tone={s.down ? "down" : undefined} />
          </g>
        ))}

        <rect className="fl-node" x={B} y={TOP} width={NODE} height={H} />
        {m.grossMargin != null && (
          <>
            <path className="fl-kept" d={ribbon(B + NODE, TOP, TOP + gh, C, TOP, TOP + gh)} />
            <path fill="url(#fl-hatch)" d={ribbon(B + NODE, TOP + gh, TOP + H, C, cy, cy + H - gh)} />
            <rect className="fl-node" x={C} y={TOP} width={NODE} height={Math.max(gh, 2)} />
            <rect className="fl-node" x={C} y={cy} width={NODE} height={H - gh} />
            {/* On the ribbon when it is tall enough to hold three lines, else beside the node. */}
            {gh >= 58
              ? <Label x={B + 26} y={TOP + 16} k="Gross profit" n={`${one(m.grossMargin)}%`} s="of revenue" tone="on" />
              : <Label x={C + 26} y={TOP} small k="Gross profit" n={`${one(m.grossMargin)}%`} s="of revenue" tone="kept" />}
            <Label x={C + 26} y={cy + (H - gh) / 2 - 10} k="Cost of revenue" n={`${one(m.cost)}%`} s="of revenue" />
          </>
        )}

        {m.opMargin != null && (
          <>
            <path className="fl-kept" d={ribbon(C + NODE, TOP, TOP + oh, D, TOP, TOP + oh)} />
            <path className="fl-spent" d={ribbon(C + NODE, TOP + oh, TOP + gh, D, ey, ey + eh)} />
            <rect className="fl-node" x={D} y={TOP} width={NODE} height={Math.max(oh, 2)} />
            <rect className="fl-node" x={D} y={ey} width={NODE} height={Math.max(eh, 2)} />
            <Label x={D + 26} y={6} k="Operating income" n={`${one(m.opMargin)}%`} s="of revenue" tone="kept" />
            <Label x={D + 26} y={ey + 10} k="Operating costs" n={`${one(m.opCosts)}%`} s={`${m.opShare}% of gross profit`} tone="down" />
          </>
        )}
        {m.loss != null && m.grossMargin != null && (
          <Label x={C + 26} y={TOP + (gh >= 58 ? 0 : 60)} k="Operating loss" n={`${one(m.loss)}%`} s="of revenue" tone="down" />
        )}
      </svg>

      {/* Three bars on one scale: the full width is revenue. The third starts
          where gross profit starts, so operating income is never drawn wider
          than the gross profit it comes out of. Nothing is written inside a
          bar; a part too thin for its label would otherwise be widened to fit it. */}
      <div className="flow-rows" aria-hidden="true">
        {hasSeg && row(m.segments.map((s, i) => ({ c: `seg s${Math.min(i, 4)}${s.down ? " down" : ""}`, v: s.value / m.revenue, n: s.label, t: s.name, s: s.change })))}
        {m.grossMargin != null && row([
          { c: "hatch", v: m.cost / 100, n: `${one(m.cost)}%`, t: "Cost of revenue" },
          { c: "kept", v: m.grossMargin / 100, n: `${one(m.grossMargin)}%`, t: "Gross profit" },
        ])}
        {m.opMargin != null && row([
          { c: "spent", v: m.opCosts / 100, n: `${one(m.opCosts)}%`, t: "Operating costs" },
          { c: "kept", v: m.opMargin / 100, n: `${one(m.opMargin)}%`, t: "Operating income" },
        ], m.cost / 100)}
      </div>
    </figure>
  );
}
