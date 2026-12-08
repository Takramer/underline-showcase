import { useLayoutEffect, useRef, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Wordmark, Segmented, THEME_OPTIONS, useIndicator, usePhone, PhoneSheet } from "./ui.jsx";
import Icon from "./Icon.jsx";
import { pathFor } from "../lib/routes.js";
import { authGoogle } from "../lib/api.js";
import { PLANS } from "../../lib/plans.js";

export const NAV = [
  ["Today", "home"],
  ["Archive", "archive"],
  ["Calendar", "calendar"],
  ["IPO filings", "ipo"],
  ["Watchlist", "watchlist"],
];

// Scroll the strip so a tab shows whole and the first whole tab sits on the
// gutter: no sliver of the one before it. A strip already showing the tab
// whole stays put when `keep` is set (a Tab press). When the strip can't
// scroll that far, its end padding grows to let it.
export function revealTab(strip, a, keep) {
  if (!strip || !a || !strip.contains(a) || a.tagName !== "A") return;
  const pad = parseFloat(getComputedStyle(strip).paddingInlineStart) || 0;
  const W = strip.clientWidth, s = strip.scrollLeft;
  const x0 = strip.getBoundingClientRect().left - s;
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left - x0, r.right - x0]; };
  const [l, r] = box(a);
  if (keep && l >= s + pad - 0.5 && r <= s + W - pad + 0.5) return;
  let to = 0;
  if (l < s + pad) to = l - pad;
  else {
    const need = r + pad - W;
    to = [...strip.querySelectorAll("a")].map((el) => box(el)[0] - pad).find((v) => v >= need - 0.5) ?? l - pad;
  }
  to = Math.max(0, Math.round(to * devicePixelRatio) / devicePixelRatio);
  strip.style.paddingInlineEnd = "";
  const max = strip.scrollWidth - W;
  if (to > max) strip.style.paddingInlineEnd = `${pad + to - max}px`;
  strip.scrollLeft = to;
}

// The brief view isn't its own nav section. A brief the reader saved belongs
// under Archive; any other (a free Top Five read, a shared link) under Today,
// so the rail never claims an archive the reader doesn't have.
const sectionOf = (view, saved) => (view === "report" ? (saved ? "archive" : "home") : view);

export default function AppHeader({
  view, briefSaved, onNav, signedIn, showUpgrade, email, onSignIn, onSignOut,
  theme, themePref, onTheme, showPennies, onPennies,
}) {
  const [menu, setMenu] = useState(null); // 'profile' | 'signup' | null
  const section = sectionOf(view, briefSaved);
  const [navRef, navReady] = useIndicator(section);
  const [stripRef, stripReady] = useIndicator(section);
  // A page opened at a tab past the strip's edge showed it cut ("Wat" at
  // 360). Bring the current tab into view at once, not with a slide; again
  // when the webfont lands and the labels change width, and on resize.
  useLayoutEffect(() => {
    const show = () => revealTab(stripRef.current, stripRef.current?.querySelector("[aria-current]"));
    show();
    document.fonts?.ready.then(show);
    addEventListener("resize", show);
    return () => removeEventListener("resize", show);
  }, [section]); // eslint-disable-line react-hooks/exhaustive-deps
  const phone = usePhone();
  const opener = useRef(null);

  const go = (target) => { setMenu(null); onNav(target); };

  // Real links, so a section opens in a new tab and shows up in a screen
  // reader's links list. A plain click still swaps the view in place.
  const follow = (target) => (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    go(target);
  };
  const links = NAV.map(([label, target]) => (
    <a key={target} href={pathFor(target)} aria-current={section === target ? "page" : undefined} onClick={follow(target)}>
      {label}
    </a>
  ));

  // Signed out, the theme is the one-tap button in the bar. Signed in it moves
  // into the account menu, which can also offer System.
  const appearance = (
    <div className="mrow">
      Appearance
      <Segmented size="sm" label="Appearance" value={themePref} options={THEME_OPTIONS} onChange={onTheme} />
    </div>
  );
  const next = theme === "dark" ? "light" : "dark";

  const pennies = (
    <div className="mrow">
      Penny stocks
      <Segmented
        size="sm" label="Penny stocks, share price under $5" value={showPennies ? "show" : "hide"}
        options={[["hide", "Hide"], ["show", "Show"]]} onChange={(v) => onPennies(v === "show")}
      />
    </div>
  );

  const initials = (email || "?").slice(0, 2).toUpperCase();
  const profileItems = (
    <>
      <div className="mhead"><b>Signed in</b><span>{email}</span></div>
      {appearance}
      {pennies}
      <button onClick={() => go("watchlist")}>Watchlist</button>
      <button onClick={() => go("billing")}>Billing and usage</button>
      <hr />
      <button onClick={() => { setMenu(null); onSignOut(); }}>Sign out</button>
    </>
  );
  // On a phone the bar keeps only Sign up; Log in and the theme move in here.
  // Penny stocks is not here: it is a calendar setting, on the calendar's own
  // toolbar and in the account menu, not part of signing up.
  const signupItems = (
    <>
      {phone && <><button onClick={() => { setMenu(null); onSignIn("login"); }}>Log in</button><hr /></>}
      <div className="mhead"><b>Create a free account</b><span>{PLANS.free.briefs} briefs a quarter, no password</span></div>
      <button onClick={() => { setMenu(null); authGoogle(); }}>Continue with Google</button>
      <button onClick={() => { setMenu(null); onSignIn("signup"); }}>Email me a sign-in link</button>
      {phone && <><hr />{appearance}</>}
    </>
  );

  return (
    <>
      <header className="bar no-print">
        <a href="/" onClick={follow("home")} aria-label="Underline, home"><Wordmark /></a>
        <nav ref={navRef} className={`nav${navReady ? " is-ready" : ""}`} aria-label="Primary">
          <span className="nav-ind" aria-hidden="true" />
          {links}
        </nav>
        {/* Rail only: the page that says where every figure comes from, one
            quiet line under the sections rather than a sixth of them. */}
        <a className="rail-sub" href={pathFor("method")} aria-current={view === "method" ? "page" : undefined} onClick={follow("method")}>
          How a brief is built
        </a>

        {/* A view may put its own contents list here (the brief does). Shown
            only when the bar is a rail; see plates.css. */}
        <div id="rail-slot" />

        <div className="bar-r">
          {!signedIn && (
            <button className="theme-btn ph-hide" onClick={() => onTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
              <Icon name={theme === "dark" ? "sun" : "moon"} />
            </button>
          )}
          {showUpgrade && <button className="btn btn-out btn-sm ph-hide" onClick={() => go("plans")}>Go Pro</button>}

          {/* Above 700px, Base UI's Popover places each panel (below the bar,
              above the rail's foot), closes it on Escape or a click outside,
              and hands focus back to its button. A popover, not a menu: the
              panels hold settings as well as actions. On a phone the same
              items open in a bottom sheet, like every panel there. */}
          {signedIn ? (
            <div className="who">
              {phone ? (
                <>
                  <button ref={opener} className="avatar" aria-label="Account" aria-haspopup="dialog" aria-expanded={menu === "profile"} onClick={() => setMenu("profile")}>{initials}</button>
                  <PhoneSheet open={menu === "profile"} onOpenChange={(o) => setMenu(o ? "profile" : null)} finalFocus={opener} title="Account">
                    <div className="menu-list">{profileItems}</div>
                  </PhoneSheet>
                </>
              ) : (
                <Popover.Root open={menu === "profile"} onOpenChange={(o) => setMenu(o ? "profile" : null)}>
                  <Popover.Trigger className="avatar" aria-label="Account">{initials}</Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner side="bottom" align="end" sideOffset={8} className="menu-pos">
                      <Popover.Popup className="menu">{profileItems}</Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
              )}
            </div>
          ) : (
            <div className="who">
              <button className="btn btn-q btn-sm ph-hide" onClick={() => onSignIn("login")}>Log in</button>
              {phone ? (
                <>
                  <button ref={opener} className="btn btn-sm" aria-haspopup="dialog" aria-expanded={menu === "signup"} onClick={() => setMenu("signup")}>
                    Sign up <Icon name="chevronDown" size={12} />
                  </button>
                  <PhoneSheet open={menu === "signup"} onOpenChange={(o) => setMenu(o ? "signup" : null)} finalFocus={opener} title="Log in or sign up">
                    <div className="menu-list">{signupItems}</div>
                  </PhoneSheet>
                </>
              ) : (
                <Popover.Root open={menu === "signup"} onOpenChange={(o) => setMenu(o ? "signup" : null)}>
                  {/* The chevron turns to point up while the panel is open. */}
                  <Popover.Trigger className="btn btn-sm">
                    Sign up
                    <Icon name={menu === "signup" ? "chevronUp" : "chevronDown"} size={12} />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner side="bottom" align="end" sideOffset={8} className="menu-pos">
                      <Popover.Popup className="menu">{signupItems}</Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
              )}
            </div>
          )}
        </div>
      </header>

      {/* below 860px the links leave the bar and run as a scrolling strip */}
      <nav ref={stripRef} className={`navstrip no-print${stripReady ? " is-ready" : ""}${view === "report" ? " on-brief" : ""}`} aria-label="Sections" onFocus={(e) => revealTab(e.currentTarget, e.target, true)}>
        <span className="nav-ind" aria-hidden="true" />
        {links}
        {showUpgrade && <a href={pathFor("plans")} aria-current={section === "plans" ? "page" : undefined} onClick={follow("plans")}>Go Pro</a>}
      </nav>
    </>
  );
}
