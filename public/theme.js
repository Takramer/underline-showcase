// Resolve theme and tone before first paint, so a dark-mode reader never gets
// a white flash. Loaded from a file rather than inlined because the site's CSP
// is script-src 'self' — an inline script would be blocked in production.
// Mirrors paintTheme() and the tone effect in App.jsx.
//
// ul-theme holds an explicit choice ("light" | "dark"). No key means the
// reader picked System, or never picked: follow the OS.
(function () {
  try {
    var d = document.documentElement;
    var t = localStorage.getItem("ul-theme");
    // The color-scheme meta mirrors the stored choice: "light dark" is System.
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (cs) cs.content = t === "light" || t === "dark" ? t : "light dark";
    if (t !== "light" && t !== "dark") {
      t = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    d.dataset.theme = t;
    // An explicit choice can disagree with the OS, and the theme-color metas
    // are keyed on the OS — so point both at the theme actually showing.
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].content = t === "dark" ? "#0E0E0E" : "#F3EDE0";

    var tone = localStorage.getItem("ul-tone");
    d.dataset.tone = ["up", "down", "flat", "warn"].indexOf(tone) >= 0 ? tone : "flat";
  } catch (e) {
    document.documentElement.dataset.theme = "light";
    document.documentElement.dataset.tone = "flat";
  }
})();
