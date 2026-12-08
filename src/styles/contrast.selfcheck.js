// Asserts every text tier, signal and tone in tokens.css clears WCAG AA on
// every surface it is drawn on, in both themes. Reads the real file, so a
// token edited in the stylesheet is the token checked here.
//   node src/styles/contrast.selfcheck.js
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

// Declarations inside the first block whose selector matches exactly.
// Anchored to line start: `[data-tone="up"]` also appears inside the dark
// selector `[data-theme="dark"][data-tone="up"]`.
function block(selector) {
  const esc = selector.replace(/[[\]().*+?^$|\\]/g, "\\$&");
  const at = css.search(new RegExp(`^${esc}\\s*\\{`, "m"));
  assert.ok(at >= 0, `missing block ${selector}`);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  const out = {};
  for (const m of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function parse(v) {
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) return { rgb: [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)), a: 1 };
  m = v.match(/^rgb\((\d+)\s+(\d+)\s+(\d+)\s*\/\s*([\d.]+)\)$/);
  if (m) return { rgb: [+m[1], +m[2], +m[3]], a: +m[4] };
  return null;
}

// Alpha colours are what the eye sees over the page, so composite first.
const over = (fg, bg) => fg.rgb.map((c, i) => c * fg.a + bg[i] * (1 - fg.a));

const lum = (rgb) => {
  const [r, g, b] = rgb.map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const light = block(":root");
const dark = { ...light, ...block('[data-theme="dark"]') };
const tone = (theme, t) => ({
  ...(theme === "dark" ? dark : light),
  ...block(theme === "dark" ? `[data-theme="dark"][data-tone="${t}"]` : `[data-tone="${t}"]`),
});

const fails = [];
function check(theme, fgName, bgName, vars, min = 4.5, base = vars.canvas) {
  const bgTok = parse(vars[bgName]);
  const fgTok = parse(vars[fgName]);
  assert.ok(bgTok && fgTok, `${theme}: unparsable ${fgName} or ${bgName}`);
  const bg = over(bgTok, parse(base).rgb);
  const r = ratio(over(fgTok, bg), bg);
  if (r < min) fails.push(`${theme}: --${fgName} on --${bgName} is ${r.toFixed(2)}:1, needs ${min}:1`);
}

for (const [theme, v] of [["light", light], ["dark", dark]]) {
  const surfaces = ["canvas", "surface-1", "surface-2"];
  if (parse(v["surface-hover"]).a === 1) surfaces.push("surface-hover");
  for (const s of surfaces) {
    for (const t of ["text-1", "text-2", "text-3", "pos", "neg", "warn"]) check(theme, t, s, v);
  }
  for (const s of ["pos", "neg", "warn"]) check(theme, s, `${s}-bg`, v);
  check(theme, "on-ink", "text-1", v);

  for (const t of ["up", "down", "flat", "warn"]) {
    const tv = tone(theme, t);
    // Fill labels run at reduced opacity (dateline, meters), so the plane
    // needs headroom well past 4.5 for those to stay readable.
    check(`${theme}/${t}`, "on-brand", "brand-fill", tv, 7);
    check(`${theme}/${t}`, "brand", "canvas", tv);
    check(`${theme}/${t}`, "brand", "brand-bg", tv);
  }
}

if (fails.length) {
  console.error(fails.join("\n"));
  process.exit(1);
}
console.log("contrast: every tier, signal and tone clears AA in both themes");
