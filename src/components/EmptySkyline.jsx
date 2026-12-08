import { useId } from "react";
import { cityForSession, skyAt } from "../lib/skyline.js";

// Skylines engraved the way a banknote or a stock certificate engraves a city:
// no fills, only lines. Tone is line spacing; direction says which plane a
// line lies on. Each block is seen on its corner from street level, lit face
// left, shaded face right, top edges falling toward the horizon (the ground);
// windows are cut marks between floor lines; contours are thin on the lit side
// and heavy on the shaded one. Behind the city, a far row in fine level lines.
// Every line is generated here,
// seeded per city, so a city always engraves the same way.
// Units: 320 wide, ground at y=100.

const W = 320, G = 100, JT = 9, JB = 12; // jib top and bottom chords
const n2 = (v) => Math.round(v * 100) / 100;
const pt = (p) => `${n2(p[0])} ${n2(p[1])}`;
const seg = (p, q) => `M${pt(p)}L${pt(q)}`;
const line = (ps) => "M" + ps.map(pt).join("L");
const poly = (ps) => line(ps) + "Z";
const mix = (p, q, u) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
const dist = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);
const ring = (cx, cy, r) => `M${n2(cx - r)} ${n2(cy)}A${n2(r)} ${n2(r)} 0 1 0 ${n2(cx + r)} ${n2(cy)}A${n2(r)} ${n2(r)} 0 1 0 ${n2(cx - r)} ${n2(cy)}`;
const rad = (deg) => (deg * Math.PI) / 180;
// A cubic Bézier cut in two at u (de Casteljau).
function splitCubic([p0, p1, p2, p3], u) {
  const a = mix(p0, p1, u), b = mix(p1, p2, u), c = mix(p2, p3, u), d = mix(a, b, u), e = mix(b, c, u), f = mix(d, e, u);
  return [[p0, a, d, f], [f, e, c, p3]];
}

function seeded(str) {
  let s = [...str].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Line spacing per tone: lit face, shaded face, cross-hatch on the shade (0 = none).
// Nothing closer than MIN: at 640px wide a unit is 2px, and anything finer
// than about 2.5px beats against the pixel grid on a 1x screen.
const MIN = 1.25;
const TONES = { pale: [3, 1.4, 0], mid: [2.4, 1.3, 1.9], dark: [1.6, 1.25, 1.6], plain: [0, 1.3, 1.9] };

// Lines across the plane p0 p1 (top edge) p2 p3 (bottom edge), each running
// between its side edges, so their slope follows the plane. `ease` packs them
// toward the bottom: a shade that deepens toward the street.
function hatch(out, p0, p1, p2, p3, gap, ease = 0) {
  if (!gap) return 0;
  // `ease` packs the last gap to gap * (1 - ease); widen the even gap so that one stays >= MIN.
  gap = Math.max(gap, MIN / (1 - Math.max(0, ease)));
  const n = Math.max(2, Math.round(Math.max(dist(p0, p3), dist(p1, p2)) / gap));
  for (let j = 1; j < n; j++) {
    const v = j / n, u = v + ease * v * (1 - v);
    out.push(seg(mix(p0, p3, u), mix(p1, p2, u)));
  }
  return n;
}
// The other way: lines from the top edge to the bottom edge.
function rake(out, p0, p1, p2, p3, gap) {
  const n = Math.max(2, Math.round(Math.max(dist(p0, p1), dist(p3, p2)) / gap));
  for (let j = 1; j < n; j++) out.push(seg(mix(p0, p1, j / n), mix(p3, p2, j / n)));
}
// A cut mark in each bay between two floor lines; a few bays stay dark.
function windows(out, p0, p1, p2, p3, rows, rnd, gap = 2) {
  const cols = Math.max(1, Math.round(Math.max(dist(p0, p1), dist(p3, p2)) / gap));
  const at = (u, v) => mix(mix(p0, p3, u), mix(p1, p2, u), v);
  for (let i = 0; i < rows; i++) for (let k = 0; k < cols; k++) {
    if (rnd() < 0.14) continue;
    const v = (k + 0.5) / cols;
    out.push(seg(at((i + 0.3) / rows, v), at((i + 0.78) / rows, v)));
  }
}
// X-bracing down a face, one X per module (Hancock, Bank of China).
function braces(out, p0, p1, p2, p3, n) {
  const at = (u, v) => mix(mix(p0, p3, u), mix(p1, p2, u), v);
  for (let k = 0; k < n; k++) out.push(seg(at(k / n, 0), at((k + 1) / n, 1)), seg(at(k / n, 1), at((k + 1) / n, 0)));
}

// `knock`: strokes cut out of the far row behind them, for a shape (a palm's
// fronds) that is lines rather than an area. `roof`: the crown and roof
// details, drawn after the rest of the building.
const part = () => ({ lit: [], sh: [], dp: [], win: [], out: [], hv: [], clip: [], pts: [], knock: [] });
const roofOf = (a) => (a.roof ??= part());

// One block seen on its corner from street level: lit face left of the corner,
// shaded face right of it, both top edges falling away from the corner. `base`
// is the bottom edge (the ground, or the top of the block below). Returns its
// own top edge, for the block above.
function box(a, xl, xr, xc, t, base, tone, rnd, k = 0.12) {
  const A = [xl, t + (xc - xl) * k], C = [xc, t], B = [xr, t + (xr - xc) * k];
  const a0 = [xl, base(xl)], c0 = [xc, base(xc)], b0 = [xr, base(xr)];
  const [lit, sh, x] = TONES[tone];
  const rows = hatch(a.lit, A, C, c0, a0, lit);
  if (rows) windows(a.win, A, C, c0, a0, rows, rnd);
  hatch(a.sh, C, B, b0, c0, sh, 0.35);
  if (x) rake(a.dp, C, B, b0, c0, x);
  a.out.push(line([a0, A, C, c0]));
  a.hv.push(line([C, B, b0]));
  const sil = [[xl, G], A, C, B, [xr, G]];
  a.clip.push(poly(sil));
  a.pts.push(...sil);
  return (x) => t + Math.abs(x - xc) * k;
}

function tower(a, s, rnd) {
  const tone = s.tone || "mid", k = s.k ?? 0.12;
  let xl = s.x, xr = s.x + s.w, top = s.t;
  const xc = s.x + s.w * (s.cf ?? 0.6);
  let y = box(a, xl, xr, xc, top, () => G, tone, rnd, k);
  for (const [d, h] of s.tiers || []) {
    xl += d; xr -= d; top -= h;
    y = box(a, xl, xr, xc, top, y, tone, rnd, k);
  }
  const roof = { xl, xr, xc, top, y };
  if (s.crown) CROWNS[s.crown](roofOf(a), roof, s, rnd);
  return roof;
}

const CROWNS = {
  // A timber water tank on legs, banded, its round side shaded.
  water(a, r) {
    const x = Math.min(r.xl + 3, r.xc - 0.5), y = r.y(x);
    a.out.push(`M${n2(x - 1.5)} ${n2(y)}V${n2(y - 1.8)}M${n2(x + 1.5)} ${n2(y)}V${n2(y - 1.8)}`);
    a.out.push(line([[x - 2, y - 1.8], [x - 2, y - 5.2], [x, y - 6.8], [x + 2, y - 5.2]]));
    a.hv.push(line([[x + 2, y - 5.2], [x + 2, y - 1.8], [x - 2, y - 1.8]]));
    a.out.push(seg([x - 2, y - 2.9], [x + 2, y - 2.9]), seg([x - 2, y - 4.1], [x + 2, y - 4.1]));
    rake(a.sh, [x + 0.3, y - 5.2], [x + 2, y - 5.2], [x + 2, y - 1.8], [x + 0.3, y - 1.8], 0.6);
    const sil = [[x - 2, y], [x - 2, y - 5.2], [x, y - 6.8], [x + 2, y - 5.2], [x + 2, y]];
    a.clip.push(poly(sil)); a.pts.push(...sil);
  },
  spire(a, r, s) {
    const x = r.xc, y = r.top, h = s.sp || 8;
    const L = [x - 1, y], T = [x, y - h], R = [x + 1, y];
    a.out.push(line([L, T]), seg(T, [x, y - h - 3]));
    a.hv.push(line([T, R]));
    a.clip.push(poly([L, T, R])); a.pts.push(L, R, [x, y - h - 3]);
  },
  antenna(a, r, s) {
    const x = r.xc, y = r.top, h = s.sp || 7;
    a.hv.push(seg([x, y], [x, y - h]));
    a.out.push(seg([x - 0.8, y - h * 0.45], [x + 0.8, y - h * 0.45]));
    a.pts.push([x - 0.8, y - h]);
  },
  twin(a, r, s) {
    const h = s.sp || 8, x1 = r.xl + (r.xc - r.xl) * 0.5, x2 = r.xc + (r.xr - r.xc) * 0.5;
    a.hv.push(seg([x1, r.y(x1)], [x1, r.y(x1) - h]), seg([x2, r.y(x2)], [x2, r.y(x2) - h * 0.82]));
    a.pts.push([x1, r.y(x1) - h], [x2, r.y(x2) - h]);
  },
  pyramid(a, r, s) {
    const P = [r.xc, r.top - (s.ph || 5)], A = [r.xl, r.y(r.xl)], C = [r.xc, r.top], B = [r.xr, r.y(r.xr)];
    hatch(a.lit, P, P, C, A, 1.6);
    hatch(a.sh, P, P, B, C, 1);
    a.out.push(line([A, P, C])); a.hv.push(line([P, B]));
    a.clip.push(poly([A, P, B, C])); a.pts.push(P);
  },
  // The Chrysler crown: terraced arches, each smaller one set back behind the
  // one below, so only the crescent above the arch in front shows. Sunburst
  // cut marks in each crescent, then the needle. The first arch stands on the
  // roof's corners.
  arches(a, r) {
    const cx = r.xc, q = [];
    for (let k = 0, y = r.top, hw = Math.min(r.xc - r.xl, r.xr - r.xc); k < 4; k++, y -= hw * 0.7, hw *= 0.74) q.push({ y, hw, ry: hw * 1.1 });
    const at = (o, d, f = 1) => [cx - Math.cos(rad(d)) * o.hw * f, o.y - Math.sin(rad(d)) * o.ry * f];
    // Above the outline of the arch in front, with a margin for its stroke.
    const shows = (k, p) => !k || p[1] < q[k - 1].y - q[k - 1].ry * Math.sqrt(Math.max(0, 1 - ((p[0] - cx) / q[k - 1].hw) ** 2)) - 0.35;
    q.forEach((o, k) => {
      const arc = [];
      for (let d = 0; d <= 180; d += 5) arc.push(at(o, d));
      const vis = arc.filter((p) => shows(k, p)), mid = vis.findIndex((p) => p[0] >= cx);
      if (vis.length < 2 || mid < 0) return;
      if (k === 0) { vis.unshift([cx - o.hw, r.y(cx - o.hw)]); vis.push([cx + o.hw, r.y(cx + o.hw)]); }
      const m = k === 0 ? mid + 1 : mid;
      a.out.push(line(vis.slice(0, m + 1)));
      a.hv.push(line(vis.slice(m)));
      for (let d = 20; d < 180; d += 20) {
        const p = at(o, d, 0.9), p2 = at(o, d, 0.62);
        if (shows(k, p) && shows(k, p2)) a.win.push(seg(p, p2));
      }
      for (let x = cx + 0.5; x < cx + o.hw - 0.2; x += 1) {
        const top = o.y - o.ry * Math.sqrt(1 - ((x - cx) / o.hw) ** 2);
        const bot = k ? q[k - 1].y - q[k - 1].ry * Math.sqrt(Math.max(0, 1 - ((x - cx) / q[k - 1].hw) ** 2)) : o.y;
        if (bot - top > 0.4) a.sh.push(seg([x, top], [x, Math.min(bot, o.y)]));
      }
      a.clip.push(poly(k === 0 ? [[cx - o.hw, r.y(cx - o.hw)], ...arc, [cx + o.hw, r.y(cx + o.hw)]] : arc)); a.pts.push(...arc);
    });
    const apex = q[3].y - q[3].ry;
    a.hv.push(seg([cx, apex], [cx, apex - 9]));
    a.pts.push([cx, apex - 9]);
  },
};

// An irregular silhouette: level lines across it, a shaded band down its
// right side packed toward the edge, the way a turned surface darkens.
function blob(a, d, pts, left, right, shadeAt, tone) {
  const [g, sg] = TONES[tone];
  const xs = pts.map((p) => p[0]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...pts.map((p) => p[1]));
  for (let y = G - g; y > y0; y -= g) a.lit.push(seg([x0, y], [x1, y]));
  // Packed toward the edge as (j/n)^1.5: the tightest gap is L / n^1.5, kept >= MIN.
  const L = x1 - shadeAt, n = Math.min(Math.round(L / (sg * 0.7)), Math.floor((L / MIN) ** (2 / 3)));
  for (let j = 0; j < n; j++) { const x = x1 - (x1 - shadeAt) * (j / n) ** 1.5; a.sh.push(seg([x, y0], [x, G])); }
  a.clip.push(d); a.pts.push(...pts); a.out.push(left); a.hv.push(right);
}

const TYPES = {
  box: tower,
  // The tower being built: finished floors, then three floors of bare frame
  // waiting for the cobalt floor the crane is bringing.
  site(a, s, rnd) {
    const r = tower(a, { ...s, k: 0 }, rnd);
    const x0 = s.x, x1 = s.x + s.w, top = s.t - 7.8, f = roofOf(a);
    for (const x of [x0 + 0.3, r.xc, x1 - 0.3]) f.out.push(seg([x, s.t], [x, top]));
    for (let j = 1; j <= 3; j++) f.hv.push(seg([x0, s.t - j * 2.6], [x1, s.t - j * 2.6]));
    f.out.push(seg([x0 + 0.3, s.t], [r.xc, s.t - 2.6]), seg([r.xc, s.t - 2.6], [x1 - 0.3, s.t - 5.2]));
    a.pts.push([x0, top - 1.8], [x1, top - 1.8]);
    a.site = { x0, x1, top };
  },
  // St Paul's: the nave, a drum of columns, the dome in meridians, the lantern.
  dome(a, s, rnd) {
    const cx = s.x + s.w / 2;
    const nave = tower(a, { x: s.x, w: s.w, t: s.t, tone: "pale", cf: 0.5 }, rnd), ny = nave.y;
    // The drum stands on the nave roof, which falls away from the middle.
    const R = s.w * 0.31, y0 = s.t, dh = R * 0.72, dl = cx - R, dr = cx + R, yd = y0 - dh - 0.9;
    for (let x = dl + 0.9; x < dr - 0.3; x += 1.25) a.out.push(seg([x, ny(x)], [x, y0 - dh]));
    for (let x = cx + 0.5; x < dr; x += 1) a.sh.push(seg([x, ny(x)], [x, y0 - dh]));
    a.out.push(seg([dl, ny(dl)], [dl, y0 - dh]), seg([dl - 0.5, yd], [dr + 0.5, yd]));
    a.hv.push(seg([dr, y0 - dh], [dr, ny(dr)]), seg([dl - 0.8, y0 - dh], [dr + 0.8, y0 - dh]));
    a.clip.push(poly([[dl, ny(dl)], [dl, yd], [dr, yd], [dr, ny(dr)], [cx, y0]]));
    const rx = R * 0.94, ry = R * 0.98, top = yd - ry;
    a.clip.push(`M${n2(cx - rx)} ${n2(yd)}A${n2(rx)} ${n2(ry)} 0 0 1 ${n2(cx + rx)} ${n2(yd)}Z`);
    for (const deg of [-62, -34, -8, 14, 32, 46, 57, 66, 73, 79, 84, 88]) {
      const dx = rx * Math.sin(rad(deg));
      a.sh.push(`M${n2(cx + dx)} ${n2(yd)}A${n2(Math.abs(dx))} ${n2(ry)} 0 0 ${dx > 0 ? 0 : 1} ${n2(cx)} ${n2(top)}`);
    }
    a.out.push(`M${n2(cx - rx)} ${n2(yd)}A${n2(rx)} ${n2(ry)} 0 0 1 ${n2(cx)} ${n2(top)}`);
    a.hv.push(`M${n2(cx)} ${n2(top)}A${n2(rx)} ${n2(ry)} 0 0 1 ${n2(cx + rx)} ${n2(yd)}`);
    // The lantern, its cupola, the ball and cross.
    const f = roofOf(a);
    f.out.push(line([[cx - 1.1, top + 0.4], [cx - 1.1, top - 3.4], [cx + 1.1, top - 3.4]]));
    f.hv.push(seg([cx + 1.1, top - 3.4], [cx + 1.1, top + 0.4]));
    f.out.push(`M${n2(cx - 1.1)} ${n2(top - 3.4)}A1.1 1.3 0 0 1 ${n2(cx + 1.1)} ${n2(top - 3.4)}`);
    f.hv.push(seg([cx, top - 4.7], [cx, top - 7.6]));
    f.out.push(seg([cx - 0.8, top - 6.7], [cx + 0.8, top - 6.7]));
    a.pts.push([cx - rx, yd], [cx + rx, yd], [cx, top - 7.6]);
  },
  // The Elizabeth Tower: shaft, a clock stage wider than it, belfry, spire.
  clock(a, s, rnd) {
    const { x, w, t } = s, xc = x + w * 0.6, k = 0.12;
    const shaft = tower(a, { x, w, t, cf: 0.6 }, rnd);
    const st = t - 6.2;
    const sy = box(a, x - 0.8, x + w + 0.8, xc, st, shaft.y, "plain", rnd, k);
    // The face clears the stage's walls by its own stroke and a margin.
    const fx = (x - 0.8 + xc) / 2, fy = (st + t) / 2 + 0.4, fr = Math.min((xc - x + 0.8) / 2 - 0.75, 2.3);
    a.out.push(ring(fx, fy, fr));
    for (let d = 0; d < 360; d += 30) {
      const c = Math.cos(rad(d)), sn = Math.sin(rad(d));
      a.win.push(seg([fx + c * fr * 0.62, fy + sn * fr * 0.62], [fx + c * fr * 0.88, fy + sn * fr * 0.88]));
    }
    a.out.push(seg([fx, fy], [fx, fy - fr * 0.55]), seg([fx, fy], [fx + fr * 0.4, fy + fr * 0.2]));
    const bt = st - 3.6;
    const by = box(a, x + 0.3, x + w - 0.3, xc, bt, sy, "mid", rnd, k);
    const f = roofOf(a);
    CROWNS.pyramid(f, { xl: x + 0.3, xr: x + w - 0.3, xc, top: bt, y: by }, { ph: 9 });
    f.hv.push(seg([xc, bt - 9], [xc, bt - 12.5]));
    f.out.push(seg([x + 0.3, by(x + 0.3)], [x + 0.3, by(x + 0.3) - 2.4]));
    f.hv.push(seg([x + w - 0.3, by(x + w - 0.3)], [x + w - 0.3, by(x + w - 0.3) - 2.4]));
    a.pts.push([xc, bt - 12.5]);
  },
  // 30 St Mary Axe: the bullet, its diagrid, one spiral darker than the rest.
  gherkin(a, s) {
    const { x, w, t } = s, cx = x + w / 2, h = G - t;
    // Level at the tip, so the two halves meet as one rounded nose.
    const c1 = `C${n2(x - 1.4)} ${n2(G - h * 0.45)} ${n2(x + w * 0.16)} ${n2(t)} ${n2(cx)} ${n2(t)}`;
    const q = [[cx, t], [x + w * 0.84, t], [x + w + 1.4, G - h * 0.45], [x + w - 1.2, G]];
    const c2 = `C${pt(q[1])} ${pt(q[2])} ${pt(q[3])}`;
    a.clip.push(`M${n2(x + 1.2)} ${G}${c1}${c2}Z`);
    // The heavy stroke takes over a third of the way down the right flank, not
    // at the nose, where a butt end would stand proud of the thin one.
    const [l, r] = splitCubic(q, 0.3);
    a.out.push(`M${n2(x + 1.2)} ${G}${c1}C${pt(l[1])} ${pt(l[2])} ${pt(l[3])}`);
    a.hv.push(`M${pt(r[0])}C${pt(r[1])} ${pt(r[2])} ${pt(r[3])}`);
    for (let x0 = x - h * 0.6, k = 0; x0 < x + w + h * 0.6; x0 += 2.4, k++) {
      a.lit.push(seg([x0, G], [x0 + h * 0.6, t]));
      (k % 4 ? a.lit : a.win).push(seg([x0, G], [x0 - h * 0.6, t]));
    }
    const n = 14;
    for (let j = 0; j < n; j++) { const xx = x + w + 1.3 - w * 0.5 * (j / n) ** 1.5; a.sh.push(seg([xx, t], [xx, G])); }
    a.pts.push([x - 0.6, G], [x - 0.6, t + h * 0.3], [cx, t], [x + w + 0.6, t + h * 0.3], [x + w + 0.6, G]);
  },
  // The Shard: two glass planes rising to a broken top.
  shard(a, s) {
    const { x, w, t } = s, m = x + w * 0.5, A = [x, G], B = [x + w, G], S = [x + w * 0.6, G];
    const tips = [[m - 2.1, t + 7], [m - 1.2, t + 2.4], [m - 0.5, t + 5.2], [m + 0.2, t], [m + 0.9, t + 4], [m + 1.6, t + 1.8], [m + 2.4, t + 6.6]];
    const apex = tips[3];
    a.clip.push(poly([A, ...tips, B])); a.pts.push(A, ...tips, B);
    // One direction per plane: lines that rake up both faces all meet in the
    // broken top and clot there.
    hatch(a.lit, tips[0], apex, S, A, 2.2);
    hatch(a.sh, apex, tips[6], B, S, 1.1, 0.35);
    // The broken top in the thin line; four heavy strokes in two units clot.
    a.out.push(line([A, ...tips]), seg(apex, S));
    a.hv.push(line([tips[6], B]));
  },
  // 20 Fenchurch Street: wider at the top than at the street.
  walkie(a, s, rnd) {
    const { x, w, t } = s, P = [[x + 2.4, G], [x, t + 5], [x + w + 0.8, t + 1.4], [x + w - 1.4, G]];
    const q = `Q${n2(x + w * 0.45)} ${n2(t - 1.6)} ${n2(x + w + 0.8)} ${n2(t + 1.4)}`;
    const rows = hatch(a.lit, P[1], P[2], P[3], P[0], 2.2);
    windows(a.win, P[1], P[2], P[3], P[0], rows, rnd, 2.2);
    const xs = x + w * 0.68;
    for (let j = 0; j < 9; j++) { const xx = x + w + 0.8 - (x + w + 0.8 - xs) * (j / 9) ** 1.4; a.sh.push(seg([xx, t - 1], [xx, G])); }
    a.clip.push(`M${pt(P[0])}L${pt(P[1])}${q}L${pt(P[3])}Z`); a.pts.push(...P, [x + w * 0.45, t]);
    a.out.push(`M${pt(P[0])}L${pt(P[1])}${q}`); a.hv.push(line([P[2], P[3]]));
  },
  // The Leadenhall Building: a wedge leaning back from St Paul's.
  wedge(a, s, rnd) {
    const { x, w, t } = s, xc = x + w * 0.7, A = [x, G - 9], C = [xc, t + (G - 9 - t) * 0.3], B = [x + w, t];
    // The sloped front in level lines (its floors), cut off by the slope, so
    // they cannot fan into the short left edge; the megaframe's X braces
    // between them, one per band.
    const fx = (y) => (y >= A[1] ? x : x + ((A[1] - y) / (A[1] - C[1])) * (xc - x));
    for (let y = G - 2; y > C[1] + 0.6; y -= 2) a.lit.push(seg([fx(y), y], [xc, y]));
    const hm = (G - C[1]) / 4;
    for (let k = 0; k < 3; k++) {
      const y0 = G - k * hm, y1 = y0 - hm;
      a.win.push(seg([fx(y0), y0], [xc, y1]), seg([xc, y0], [fx(y1), y1]));
    }
    // The shaded face rises to the right above the corner; level lines, cut
    // off by the clip, keep one spacing up into that triangle.
    for (let y = G - 1.1; y > t + 0.4; y -= 1.1) a.sh.push(seg([xc, y], [x + w, y]));
    a.out.push(line([[x, G], A, C, [xc, G]])); a.hv.push(line([C, B, [x + w, G]]));
    a.clip.push(poly([[x, G], A, C, B, [x + w, G]])); a.pts.push(A, B, [x + w, G]);
  },
  // Bank of China Tower: prisms stepping down to the right, X-braced, two masts.
  boc(a, s) {
    const { x, w, t } = s, X = (f) => x + w * f;
    const sil = [[x, G], [x, t + 5], [X(0.42), t], [X(0.42), t + 17], [X(0.74), t + 12], [X(0.74), t + 29], [x + w, t + 25], [x + w, G]];
    a.clip.push(poly(sil)); a.pts.push(...sil);
    const xm = X(0.56);
    for (let y = G - 2; y > t; y -= 2) a.lit.push(seg([x, y], [xm, y]));
    for (let y = G - 1; y > t; y -= 1) a.sh.push(seg([xm, y], [x + w, y]));
    a.dp.push(seg([xm, t], [xm, G]));
    for (let y = G; y > t - w; y -= w) a.win.push(seg([x, y], [x + w, y - w]), seg([x + w, y], [x, y - w]), seg([x, y], [x + w, y]));
    a.out.push(line(sil.slice(0, 3)), line([sil[3], sil[4]]), line([sil[5], sil[6]]));
    a.hv.push(line([sil[2], sil[3]]), line([sil[4], sil[5]]), line(sil.slice(6)));
    roofOf(a).hv.push(seg([X(0.1), t + 3.8], [X(0.1), t - 6]), seg([X(0.34), t + 1], [X(0.34), t - 8]));
    a.pts.push([X(0.34), t - 8]);
  },
  // A tapered tower. Two faces split at the corner (Hancock, with its X
  // braces), or three triangular facets (One World Trade Center).
  taper(a, s, rnd) {
    const { x, w, t } = s, tone = s.tone || "dark", x1 = x + w, ins = w * (s.ins ?? 0.18);
    const TL = [x + ins, t], TR = [x1 - ins, t], BL = [x, G], BR = [x1, G];
    if (s.facets) {
      const BC = [x + w * 0.5, G];
      hatch(a.lit, TL, TL, BC, BL, 2.4);
      hatch(a.lit, TL, TR, BC, BC, 1.6);
      hatch(a.sh, TR, TR, BR, BC, 1.1, 0.3);
      rake(a.dp, TR, TR, BR, BC, 1.6);
      a.out.push(line([BL, TL, TR]), line([TL, BC, TR]));
      a.hv.push(line([TR, BR]));
    } else {
      const TC = [x + ins + (w - 2 * ins) * 0.6, t], BC = [x + w * 0.6, G];
      litFace(a, [TL, TC, BC, BL], tone, rnd);
      shadeFace(a, [TC, TR, BR, BC], tone);
      const n = Math.round((G - t) / (w * 0.62));
      if (s.brace) { braces(a.win, TL, TC, BC, BL, n); braces(a.win, TC, TR, BR, BC, n); }
      a.out.push(line([BL, TL, TC, BC]));
      a.hv.push(line([TC, TR, BR])); // the shaded face's roof edge closes it
    }
    a.clip.push(poly([BL, TL, TR, BR])); a.pts.push(BL, TL, TR, BR);
    if (s.crown) CROWNS[s.crown](roofOf(a), { xl: TL[0], xr: TR[0], xc: x + w * 0.5, top: t, y: () => t }, s);
  },
  // A drum (US Bank Tower): meridians bunching toward both edges, floors as
  // shallow ellipses, a stepped crown.
  cyl(a, s) {
    const { x, w, t } = s, cx = x + w / 2;
    let r = w / 2, top = t;
    const clip = [];
    for (let y = G - 2.6; y > t + 1; y -= 2.6) a.lit.push(`M${n2(cx - r)} ${n2(y)}A${n2(r)} 0.9 0 0 0 ${n2(cx + r)} ${n2(y)}`);
    for (const [f, h] of [[1, G - t], [0.84, 3], [0.68, 2.4]]) {
      r = (w / 2) * f;
      const bot = f === 1 ? G : top, y0 = f === 1 ? t : top - h;
      // A meridian runs between the front arcs of its tier's top and base,
      // which sag 0.9 below their ends at the middle.
      const m = (d, sh) => { const xx = cx + r * Math.sin(rad(d)), e = 0.9 * Math.cos(rad(d)); (sh ? a.sh : a.lit).push(seg([xx, y0 + e], [xx, f === 1 ? G : bot + e])); };
      for (let d = -80; d <= 80; d += 16) m(d, false);
      for (let d = 22; d < 88; d += 6) m(d, true);
      a.out.push(seg([cx - r, bot], [cx - r, y0]), `M${n2(cx - r)} ${n2(y0)}A${n2(r)} 0.9 0 0 0 ${n2(cx + r)} ${n2(y0)}`);
      a.hv.push(seg([cx + r, y0], [cx + r, bot]));
      clip.push(poly([[cx - r, bot + 1], [cx - r, y0], [cx + r, y0], [cx + r, bot + 1]]));
      top = y0;
    }
    a.out.push(seg([cx - r - 0.6, top], [cx + r + 0.6, top]));
    a.clip.push(...clip); a.pts.push([x, G], [x, t], [x + w, t], [cx, top]);
  },
  // A block whose top is a half-round vault (Wells Fargo Center, Denver).
  vault(a, s, rnd) {
    const { x, w, t } = s, x1 = x + w, r = w / 2, cx = x + r, sh = t + r * 0.95;
    tower(a, { x, w, t: sh, k: 0, cf: 0.62, tone: s.tone }, rnd);
    const d = `M${n2(x)} ${n2(sh)}A${n2(r)} ${n2(sh - t)} 0 0 1 ${n2(x1)} ${n2(sh)}Z`;
    a.clip.push(d);
    for (let f = 0.25; f < 1; f += 0.25) a.lit.push(`M${n2(cx - r * f)} ${n2(sh)}A${n2(r * f)} ${n2((sh - t) * f)} 0 0 1 ${n2(cx + r * f)} ${n2(sh)}`);
    for (let xx = x + w * 0.62; xx < x1; xx += 1) a.sh.push(seg([xx, t], [xx, sh]));
    a.out.push(`M${n2(x)} ${n2(sh)}A${n2(r)} ${n2(sh - t)} 0 0 1 ${n2(cx)} ${n2(t)}`);
    a.hv.push(`M${n2(cx)} ${n2(t)}A${n2(r)} ${n2(sh - t)} 0 0 1 ${n2(x1)} ${n2(sh)}`);
    a.pts.push([cx, t]);
  },
  // A fan palm: a ringed trunk and fronds with their leaflets cut in.
  palm(a, s, rnd) {
    const { x, t } = s, h = G - t, lean = s.lean ?? 1.2, tx = x + lean;
    const mid = (u) => [x + lean * u * u, G - h * u];
    const L = `M${n2(x - 0.5)} ${G}Q${n2(x - 0.35)} ${n2(G - h * 0.5)} ${n2(tx - 0.3)} ${n2(t)}`;
    a.out.push(L);
    a.hv.push(`M${n2(x + 0.5)} ${G}Q${n2(x + 0.65)} ${n2(G - h * 0.5)} ${n2(tx + 0.3)} ${n2(t)}`);
    // The far row is cut away along the ink itself: the trunk as an area,
    // the fronds as strokes. A polygon round the crown cut halos in the hills.
    a.clip.push(`${L}L${n2(tx + 0.3)} ${n2(t)}Q${n2(x + 0.65)} ${n2(G - h * 0.5)} ${n2(x + 0.5)} ${G}Z`);
    a.noclip = true;
    for (let u = 0.04; u < 0.97; u += 1.1 / h) { const [px, py] = mid(u); a.win.push(seg([px - 0.4, py], [px + 0.4, py + 0.3])); }
    for (const deg of [-170, -140, -112, -80, -52, -22, 8]) {
      const L = 5.2 + rnd() * 1.4, c = Math.cos(rad(deg)), sn = Math.sin(rad(deg));
      const tip = [tx + c * L, t + sn * L + L * 0.55], ctl = [tx + c * L * 0.6, t + sn * L * 0.9 - 0.6];
      const fr = `M${n2(tx)} ${n2(t)}Q${pt(ctl)} ${pt(tip)}`;
      a.out.push(fr); a.knock.push(fr);
      for (let u = 0.25; u < 0.95; u += 0.12) {
        const p = mix(mix([tx, t], ctl, u), mix(ctl, tip, u), u), ln = 1.1 * (1 - u * 0.6);
        const lf = seg(p, [p[0] - ln * 0.3, p[1] + ln]) + seg(p, [p[0] + ln * 0.3, p[1] + ln]);
        a.lit.push(lf); a.knock.push(lf);
      }
      a.pts.push(tip, ctl);
    }
    a.pts.push([x, G]);
  },
};

function litFace(a, q, tone, rnd) { const rows = hatch(a.lit, ...q, TONES[tone][0]); if (rows) windows(a.win, ...q, rows, rnd); }
function shadeFace(a, q, tone) { const [, g, x] = TONES[tone]; hatch(a.sh, ...q, g, 0.35); if (x) rake(a.dp, ...q, x); }

// The far row: lower towers and, for Denver, Los Angeles and Hong Kong, the
// hills, all in fine level lines on one shared ruling, so where two overlap
// they read as one tone.
function farRow(rnd, f) {
  const clip = [], out = [];
  let top = G;
  if (f.ridge) {
    const [y0, rise] = f.ridge, ps = [[0, y0 + rnd() * 6]];
    for (let x = 10; x <= W; x += 10) ps.push([x, y0 + rnd() * rise]);
    // Two passes of midpoint displacement: the ridge gains shoulders, not noise.
    let rid = ps;
    for (const amp of [5, 2.2]) rid = rid.flatMap((p, i) => (i ? [[(rid[i - 1][0] + p[0]) / 2, (rid[i - 1][1] + p[1]) / 2 + (rnd() - 0.5) * amp], p] : [p]));
    clip.push(poly([[0, G], ...rid, [W, G]]));
    out.push(line(rid));
    top = Math.min(top, ...rid.map((p) => p[1]));
  }
  for (let x = 2; x < W - 6;) {
    const w = 6 + rnd() * 10, t = f.t[0] + rnd() * (f.t[1] - f.t[0]);
    if (rnd() > (f.gaps ?? 0.15)) {
      const sil = [[x, G], [x, t], [x + w, t], [x + w, G]];
      clip.push(poly(sil)); out.push(line(sil.slice(0, 3)), line(sil.slice(2)));
      top = Math.min(top, t);
    }
    x += w + rnd() * 2.5;
  }
  const lines = [];
  for (let y = G - 1.4; y > top; y -= 1.4) lines.push(seg([0, y], [W, y]));
  return { clip: clip.join(""), out: out.join(""), lines: lines.join("") };
}

// The tower crane, engraved as the machine: a lattice mast, the slewing ring
// and cab, an A-frame head with pendant ties, a triangulated jib, a
// counter-jib with its counterweights, and on the jib a trolley whose hook
// block carries the cobalt floor. Drawn in its resting pose (trolley over the
// site, hook up, floor set); the CSS moves it from there.
function crane(cr, site) {
  const { m, dir: s } = cr, xs = (site.x0 + site.x1) / 2;
  const tip = xs + s * 10, back = m - s * 16;
  const P = { mast: [], lat: [], head: [], jib: [], cj: [], cw: [], cwh: [], cab: [] };
  // Mast: chords, then strut and diagonal panel by panel, from the ground up.
  P.mast.push(`M${m - 2} ${G}V${JB + 1.8}`, `M${m + 2} ${G}V${JB + 1.8}`);
  let zz = `M${m - 2} ${G}`;
  for (let y = G, k = 0; y > JB + 2; y -= 3.2, k++) zz += `H${m + 2}L${m - 2} ${n2(Math.max(y - 3.2, JB + 1.8))}`;
  P.lat.push(zz);
  // Slewing ring, cab with its window, A-frame head and pendants.
  P.head.push(poly([[m - 2.8, JB + 1.8], [m - 2.8, JB], [m + 2.8, JB], [m + 2.8, JB + 1.8]]));
  const cx0 = m + s * 2.8, cx1 = m + s * 6.2; // the cab shares the ring's wall
  P.cab.push(poly([[cx0, JB + 0.2], [cx1, JB + 0.2], [cx1, JB + 3.6], [cx0, JB + 3.6]]));
  for (let y = JB + 0.9; y < JB + 2.6; y += 0.42) P.cwh.push(seg([cx0 + s * 1.4, y], [cx1 - s * 0.5, y]));
  P.head.push(line([[m - 2, JT], [m, JT - 7], [m + 2, JT]]), seg([m, JT - 7], [m, JT]));
  P.head.push(seg([m, JT - 7], [m + s * (Math.abs(tip - m) * 0.62), JT]), seg([m, JT - 7], [back + s * 1, JT + 0.6]));
  // Jib: top chord, bottom chord, a Warren truss between them, the tip closed.
  const tipTop = tip - s * 3;
  P.jib.push(`M${m} ${JT}H${n2(tipTop)}L${n2(tip)} ${JB}M${m} ${JB}H${n2(tip)}`);
  let wz = `M${m + s * 2} ${JB}`;
  for (let x = m + s * 2, k = 0; s * (tipTop - x) > 0; x += s * 1.6, k++) wz += `L${n2(x + s * 1.6)} ${k % 2 ? JB : JT}`;
  P.jib.push(wz);
  // Counter-jib, shallower, with a walkway rail and the counterweight stack.
  P.cj.push(`M${m} ${JT}V${JT + 0.6}H${back}V${JB}H${m}`); // stepped down from the jib's chord at the mast
  let cz = `M${m - s * 2} ${JB}`;
  for (let x = m - s * 2, k = 0; s * (x - back) > 1.6; x -= s * 1.6, k++) cz += `L${n2(x - s * 1.6)} ${k % 2 ? JB : JT + 0.6}`;
  P.cj.push(cz);
  const wx0 = back + s * 0.6, wx1 = back + s * 5;
  for (let j = 0; j < 3; j++) {
    const y0 = JB + j * 2.3; // hung from the chord
    P.cw.push(poly([[wx0, y0], [wx1, y0], [wx1, y0 + 2.1], [wx0, y0 + 2.1]]));
    for (let x = Math.min(wx0, wx1) + 0.45; x < Math.max(wx0, wx1); x += 0.45) P.cwh.push(seg([x, y0], [x, y0 + 2.1]));
  }
  // Trolley, hoist falls, hook block, slings, floor.
  const cableTop = JB + 1.4, hookTop = JB + 5.4, c0 = hookTop - cableTop;
  const hk = hookTop + 2.6, slabHigh = hk + 4.2, sw = site.x1 - site.x0, yP = site.top - 1.8;
  const up = yP - slabHigh, dG = G - site.top; // floor travel: hung high to set down; set down to the yard
  const pick = m + s * 8.5;
  return {
    P, m, s, xs, tip, back,
    trolley: poly([[xs - 1.8, JB + 0.2], [xs + 1.8, JB + 0.2], [xs + 1.8, cableTop], [xs - 1.8, cableTop]]) + ring(xs - 1.1, JB, 0.45) + ring(xs + 1.1, JB, 0.45),
    cable: `M${n2(xs - 0.45)} ${cableTop}V${hookTop}M${n2(xs + 0.45)} ${cableTop}V${hookTop}`,
    block: poly([[xs - 1.4, hookTop], [xs + 1.4, hookTop], [xs + 1, hk], [xs - 1, hk]]) + ring(xs, hookTop + 1.1, 0.6),
    hook: `M${n2(xs)} ${hk}v1.1a0.95 0.95 0 1 1 -1.3 0.9`,
    slings: line([[site.x0 + 0.6, yP], [xs, yP - (slabHigh - hk - 1.4)], [site.x1 - 0.6, yP]]), // rides with the floor
    slab: { x: n2(site.x0), y: n2(yP), width: n2(sw), height: 1.8 }, // as wide as the floors under it
    // In the loop each set floor is built in: its cobalt fades to this.
    built: poly([[site.x0, yP], [site.x1, yP], [site.x1, yP + 1.8], [site.x0, yP + 1.8]]) + seg([site.x0, yP + 0.6], [site.x1, yP + 0.6]) + seg([site.x0, yP + 1.2], [site.x1, yP + 1.2]),
    origin: `${n2(xs)}px ${cableTop}px`,
    vars: {
      "--px": n2(pick - xs), "--up": n2(up), "--dg": n2(dG),
      "--hs": n2(up), "--hg": n2(up + dG), "--ks": n2((c0 + up) / c0), "--kg": n2((c0 + up + dG) / c0),
    },
  };
}

// Each city: a row laid left to right ([type, width, top, options], with
// `g` the gap before it), the crane slot and the tower it serves, and the far row.
const CITIES = {
  // Setbacks, water tanks, the Chrysler crown, the Empire State's spire, One WTC.
  "New York": {
    far: { t: [44, 70] },
    row: [["box", 13, 62, { crown: "water" }], ["box", 11, 54, { tone: "pale" }], ["box", 15, 46, { tiers: [[2, 6]], crown: "water" }],
      ["box", 12, 40, { tiers: [[1.6, 7]], crown: "arches", cf: 0.5 }], ["box", 13, 60, { tone: "pale" }],
      ["box", 20, 46, { tiers: [[3, 10], [2.6, 9], [2.2, 5]], crown: "spire", sp: 9 }], ["box", 11, 54, { crown: "water" }],
      ["box", 15, 38, { tone: "dark", crown: "antenna" }], ["taper", 17, 20, { facets: true, ins: 0.2, crown: "spire", sp: 10 }],
      ["box", 12, 58, { crown: "water", tone: "pale" }], ["box", 14, 48, { tiers: [[2, 5]] }],
      ["crane", 1], ["site", 10, 56], ["box", 14, 50, { g: 2 }], ["box", 15, 60, { crown: "water" }],
      ["box", 12, 42, { tiers: [[2, 6]], crown: "pyramid", ph: 5 }], ["box", 16, 56, { tone: "pale" }], ["box", 12, 46, { crown: "water" }], ["box", 14, 62]],
  },
  // Willis's bundled tubes and antennas, Hancock's braced taper, the river gap.
  Chicago: {
    far: { t: [48, 72] },
    row: [["box", 14, 62], ["box", 12, 52, { tone: "pale" }], ["box", 15, 44, { crown: "water" }],
      ["box", 24, 40, { tone: "dark", tiers: [[3.2, 12], [3, 8], [2.6, 5]], crown: "twin", sp: 10 }],
      ["box", 15, 22, { tone: "pale" }], ["box", 12, 50], ["box", 13, 38, { tiers: [[1.6, 9], [1.6, 7]], crown: "spire", sp: 8 }],
      ["box", 11, 64, { g: 9, tone: "pale" }], ["taper", 17, 24, { brace: true, crown: "twin", sp: 9, g: 3 }], ["box", 13, 54],
      ["box", 14, 46, { tiers: [[2, 5]] }], ["site", 10, 58], ["crane", -1], ["box", 16, 52, { tone: "pale" }], ["box", 12, 60], ["box", 14, 66]],
  },
  // A short downtown under the Front Range.
  Denver: {
    far: { t: [74, 86], gaps: 0.55, ridge: [50, 22] },
    row: [["box", 16, 70, { tone: "pale" }], ["box", 12, 62, { crown: "water" }], ["box", 18, 52, { g: 6 }],
      ["vault", 16, 34, { tone: "mid" }], ["box", 18, 26, { tone: "dark", crown: "antenna", sp: 5 }], ["box", 14, 44, { tiers: [[2, 5]] }],
      ["box", 12, 58], ["crane", 1], ["site", 10, 60], ["box", 14, 54, { g: 2 }], ["box", 12, 66, { tone: "pale" }],
      ["box", 16, 72, { g: 14, tone: "pale" }], ["box", 12, 78, { tone: "pale" }]],
  },
  // A low ridge of towers, the US Bank drum, Wilshire Grand's sail, palms.
  "Los Angeles": {
    far: { t: [76, 88], gaps: 0.4, ridge: [62, 14] },
    row: [["palm", 0, 70, { g: 6 }], ["palm", 0, 66, { g: 7, lean: -1 }], ["box", 14, 54, { g: 5 }], ["box", 12, 46, { tone: "pale" }],
      ["cyl", 14, 26], ["box", 16, 40, { tone: "dark", tiers: [[2, 4]] }], ["taper", 15, 30, { ins: 0.14, tone: "mid", crown: "spire", sp: 8 }],
      ["box", 13, 50], ["palm", 0, 68, { g: 4 }], ["palm", 0, 72, { g: 6, lean: -1.4 }], ["box", 15, 56, { g: 5 }],
      ["crane", 1], ["site", 10, 58], ["box", 14, 52, { g: 2 }], ["box", 12, 62, { tone: "pale" }], ["palm", 0, 70, { g: 6 }], ["box", 14, 64, { g: 6 }]],
  },
  // The Elizabeth Tower, St Paul's, the Leadenhall wedge, the Gherkin, the
  // Walkie-Talkie, the Shard.
  London: {
    far: { t: [60, 76] },
    row: [["box", 12, 66, { tone: "pale" }], ["clock", 7, 34, { g: 3 }], ["box", 18, 70, { tone: "pale", g: 1 }], ["box", 10, 62],
      ["dome", 30, 72, { g: 3 }], ["box", 11, 58, { g: 3 }], ["wedge", 14, 26], ["gherkin", 15, 32, { g: 2 }], ["box", 11, 54, { g: 2 }],
      ["walkie", 15, 36, { g: 2 }], ["box", 10, 60], ["shard", 20, 8, { g: 6 }], ["site", 10, 60, { g: 4 }], ["crane", -1],
      ["box", 13, 56, { tone: "pale" }], ["box", 12, 64]],
  },
  // Packed thin towers under the Peak; the braced Bank of China among them.
  "Hong Kong": {
    far: { t: [56, 74], ridge: [34, 22] },
    row: [["box", 9, 44, { tone: "pale" }], ["box", 10, 30], ["box", 9, 50, { tone: "pale" }], ["box", 11, 22, { tone: "dark", tiers: [[1.4, 6]], crown: "antenna", sp: 5 }],
      ["box", 10, 40], ["boc", 18, 10], ["box", 10, 36, { tone: "pale" }], ["taper", 13, 22, { ins: 0.16, tone: "mid", crown: "pyramid", ph: 6 }],
      ["box", 10, 46], ["box", 14, 16, { tiers: [[1.6, 6], [1.6, 4]], crown: "twin", sp: 4 }], ["box", 9, 34, { tone: "pale" }],
      ["box", 11, 42, { tone: "dark" }], ["box", 9, 52, { tone: "pale" }], ["crane", 1], ["site", 10, 52],
      ["box", 10, 38, { g: 2 }], ["box", 11, 28], ["box", 9, 46, { tone: "pale" }], ["box", 12, 34, { crown: "antenna", sp: 4 }], ["box", 10, 50]],
  },
};

// Lay a row out and engrave it. Cached per city: the lines never change.
const built = new Map();
function engrave(city) {
  if (built.has(city)) return built.get(city);
  const def = CITIES[city], rnd = seeded(city);
  const items = [];
  // Spread the row over the full width: what the widths leave goes into the gaps.
  const gaps = def.row.map(([, , , o = {}]) => o.g ?? 1.2);
  const used = def.row.reduce((s, [type, w], i) => s + gaps[i] + (type === "crane" ? 16 : w), 0);
  const spare = (W - 4 - used) / def.row.length;
  let x = 2, cr = null, site = null;
  for (const [i, [type, w, t, o = {}]] of def.row.entries()) {
    x += Math.max(0, gaps[i] + spare);
    if (type === "crane") {
      cr = { dir: w, m: w > 0 ? x + 2 : x + 14 };
      x += 16;
      continue;
    }
    const a = part();
    TYPES[type](a, { ...o, x, w, t }, rnd);
    if (a.site) site = a.site;
    if (a.roof) { a.clip.push(...a.roof.clip); a.pts.push(...a.roof.pts); }
    items.push({ a });
    x += w;
  }
  const c = crane(cr, site);
  const res = { items, c, far: farRow(rnd, def.far), width: x };
  built.set(city, res);
  return res;
}

// The sun or moon rides an arc across the sky: up on the left at rise, at the
// top at noon (or midnight), down on the right at set. skyAt gives the
// fraction of the way across; the arc is this drawing's own, and its top
// keeps the sun's rays inside the plate. It always sits where the clock puts
// it and goes behind the city: towers and the far row hide what they cover,
// the way a real sun rises behind a skyline.
const ARC = { x0: 16, x1: 304, low: 58, high: 11.6 };
function placeSky(hour) {
  const s = skyAt(hour), t = (s.x - 20) / 200;
  return { night: s.night, x: n2(ARC.x0 + t * (ARC.x1 - ARC.x0)), y: n2(ARC.low - Math.sin(Math.PI * t) * (ARC.low - ARC.high)) };
}

function Sun({ x, y }) {
  const rays = [];
  for (let k = 0; k < 40; k++) {
    const t = rad(k * 9), r1 = k % 2 ? 8.2 : 10.6;
    rays.push(seg([x + Math.cos(t) * 6.1, y + Math.sin(t) * 6.1], [x + Math.cos(t) * r1, y + Math.sin(t) * r1]));
  }
  return (
    <g className="e-sun">
      <g className="e-rays"><path className="e-lit" d={rays.join("")} /></g>
      <path className="e-hv" pathLength="1" d={ring(x, y, 4.6)} />
      <path className="e-lit" pathLength="1" d={ring(x, y, 3.3)} />
      <path className="e-lit" pathLength="1" d={ring(x, y, 2)} />
    </g>
  );
}

// The moon: a disc whose dark part is hatched up to a curved terminator.
function Moon({ x, y }) {
  const r = 5, rows = [];
  for (let dy = -r + 0.5; dy < r; dy += 0.85) {
    const half = Math.sqrt(r * r - dy * dy);
    rows.push(seg([x - half, y + dy], [x - half * 0.15, y + dy]));
  }
  return (
    <g className="e-sun">
      <g className="e-mh"><path className="e-lit" d={rows.join("")} /></g>
      <path className="e-hv" pathLength="1" d={ring(x, y, r)} />
      <g className="e-rays"><path className="e-out" d={ring(x + 2, y - 1.6, 0.8) + ring(x + 1.4, y + 2.2, 0.55) + ring(x + 3.4, y + 0.9, 0.4)} /></g>
    </g>
  );
}

// A dash draws every subpath of a path from its start at once, so only a
// one-subpath path can be drawn on by its dash: outlines go out as one path
// per subpath. Hatching is revealed by a wipe instead (motion.css).
const Strokes = ({ className, d }) => d.split(/(?=M)/).filter(Boolean).map((p, k) => <path key={k} className={className} pathLength="1" d={p} />);
function Fill({ a, clip, keys, className }) {
  const ps = keys.filter((k) => a[k].length).map((k) => <path key={k} className={`e-${k}`} d={a[k].join("")} />);
  if (!ps.length) return null;
  return clip ? <g clipPath={clip}><g className={className}>{ps}</g></g> : <g className={className}>{ps}</g>;
}

// The drawing itself. Empty state: the border rule is drawn; each tower, left
// to right, is outlined, then its hatching and its windows are cut in from
// the top down, then its roof details rise; the far row follows, the crane
// goes up and its trolley brings the cobalt floor out and sets it on the
// unfinished tower, and the sun or moon comes last. `busy` is the loading state: the
// plate stands finished and the crane works in a loop, fetching a floor from
// the yard and setting it down, until the wait ends. All of the motion is CSS
// (motion.css, "skylines"); at rest, and with reduced motion, it is the
// finished plate.
export function Drawing({ busy = false, city = cityForSession() }) {
  const uid = useId().replace(/:/g, "");
  const { items, c, far } = engrave(CITIES[city] ? city : "New York");
  const now = new Date();
  const sky = placeSky(now.getHours() + now.getMinutes() / 60);
  const front = items.map((it) => it.a.clip.join("")).join("");
  const knock = items.map((it) => it.a.knock.join("")).join("");
  const id = (k) => `${uid}${k}`;
  return (
    <svg viewBox="0 0 320 102.6" className={busy ? "sky eng is-busy" : "sky eng"}>
      <defs>
        {items.map((it, i) => <clipPath key={i} id={id(`b${i}`)}><path d={it.a.clip.join("")} /></clipPath>)}
        <clipPath id={id("far")}><path d={far.clip} /></clipPath>
        <mask id={id("mf")} maskUnits="userSpaceOnUse" x="-5" y="-5" width="330" height="110">
          <rect x="2" y="-5" width="316" height="110" fill="#fff" />
          <path d={front} fill="#000" />
          {knock && <path d={knock} fill="none" stroke="#000" strokeWidth="1.2" />}
        </mask>
        <mask id={id("ms")} maskUnits="userSpaceOnUse" x="-5" y="-5" width="330" height="110">
          <rect x="-5" y="-5" width="330" height="110" fill="#fff" />
          <path d={front + far.clip} fill="#000" />
          {/* The crane at rest, stroked wide: the disc goes behind its open lattice too, with a knock-out round every member. */}
          <path d={craneInk(c)} fill="none" stroke="#000" strokeWidth="2" strokeLinejoin="round" />
          <path d={c.P.cw.join("") + c.P.cab.join("") + c.block + c.trolley} fill="#000" />
        </mask>
      </defs>
      <g mask={`url(#${id("ms")})`}>{sky.night ? <Moon {...sky} /> : <Sun {...sky} />}</g>
      <g className="e-far" mask={`url(#${id("mf")})`}>
        <path className="e-fl" clipPath={`url(#${id("far")})`} d={far.lines} />
        <path className="e-fo" d={far.out} />
      </g>
      {items.map(({ a }, i) => {
        const clip = a.noclip ? null : `url(#${id(`b${i}`)})`, r = a.roof;
        return (
          <g key={i} className="e-b" style={{ "--i": i }}>
            <g className="e-o"><Strokes className="e-out" d={a.out.join("")} /><Strokes className="e-hv" d={a.hv.join("")} /></g>
            <Fill a={a} clip={clip} keys={["lit", "sh", "dp"]} className="e-h" />
            <Fill a={a} clip={clip} keys={["win"]} className="e-w" />
            {r && (
              <g className="e-r">
                <Fill a={r} clip={clip} keys={["lit", "sh", "dp", "win"]} />
                {r.out.length > 0 && <path className="e-out" d={r.out.join("")} />}
                {r.hv.length > 0 && <path className="e-hv" d={r.hv.join("")} />}
              </g>
            )}
          </g>
        );
      })}
      <Crane c={c} />
      <path className="e-g" pathLength="1" d={`M2 ${G}H318`} />
      <path className="e-g2" pathLength="1" d={`M2 102.2H318`} />
    </svg>
  );
}

const craneInk = (c) => { const P = c.P; return P.mast.join("") + P.lat.join("") + P.head.join("") + P.cj.join("") + P.jib.join("") + c.trolley + c.cable + c.block + c.hook + c.built; };

function Crane({ c }) {
  const P = c.P;
  return (
    <g className="crane" style={c.vars}>
      <g className="c-mast"><Strokes className="e-hv" d={P.mast.join("")} /></g>
      <path className="e-sh c-mast" pathLength="1" d={P.lat.join("")} />
      <g className="c-head"><Strokes className="e-out" d={P.head.join("") + P.cj.join("")} /><Strokes className="e-hv" d={P.jib[0]} /></g>
      <path className="e-sh c-head" pathLength="1" d={P.jib[1]} />
      <g className="c-cw">
        <path className="e-dp" d={P.cwh.join("")} />
        <path className="e-out" d={P.cw.join("") + P.cab.join("")} />
      </g>
      <path className="e-out e-built" d={c.built} />
      <rect className="e-placed" {...c.slab} />
      <g className="c-tro">
        <path className="e-out" d={c.trolley} />
        <path className="e-sh c-cable" style={{ transformOrigin: c.origin }} d={c.cable} />
        <g className="c-hook">
          <path className="e-out" d={c.block} />
          <path className="e-hv" d={c.hook} />
        </g>
        <g className="c-load">
          <path className="e-sh c-slings" d={c.slings} />
          <rect className="e-slab" {...c.slab} />
        </g>
      </g>
    </g>
  );
}

export default function EmptySkyline() {
  return <div className="empty-fig" aria-hidden="true"><Drawing /></div>;
}

// A loading state: the finished plate with the crane at work, over the line
// saying what for.
export function SkylineLoading({ children }) {
  return (
    <div className="sky-load" role="status">
      <div className="sky-load-fig" aria-hidden="true"><Drawing busy /></div>
      <p>{children}</p>
    </div>
  );
}
