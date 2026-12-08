import { pathFor } from "../lib/routes.js";
// ─── Shared UI primitives — "Issue" design system ────────────────────────────
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Drawer } from "@base-ui/react/drawer";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { Toggle } from "@base-ui/react/toggle";
import { headlineOf } from "../lib/flow.js";
import { getGrade } from "../lib/companies.js";
import Icon from "./Icon.jsx";

// The underline sits tight to the baseline — it is the brand, and the same
// 2px rule marks the active nav item.
// A control that goes to another view is a link: it has an address, opens in
// a new tab, and shows in a screen reader's links list. A plain click still
// swaps the view in place. `href` overrides the view's own path (an S-1 read).
export function NavLink({ to, href, onNav, children, ...rest }) {
  const go = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    onNav(to);
  };
  return <a href={href || pathFor(to)} onClick={go} {...rest}>{children}</a>;
}

export function Wordmark() {
  return <span className="mark">Under<u>line</u></span>;
}

// Modal shell. Base UI's Dialog owns the behaviour: focus moves in and is
// held, Escape and a click outside close it, the page behind is inert and
// does not scroll, and focus returns to the opener. Callers mount it only
// while it is open.
//
// Two things it cannot know, because the dialog is born open with no trigger
// of its own: which control opened it, and that the app behind should be out
// of reach. Without the first, focus was dropped on close; without the second,
// Tab walked from the last field to the page behind in Chromium and WebKit
// (measured, redesign/lab/interact.mjs). So the opener is remembered here and
// the app root is made inert while a modal is up.
//
// On a phone the same dialog is a bottom sheet, built like every other panel
// there (PhoneSheet below).
export function Modal({ title, onClose, children, maxWidth = 460 }) {
  const opener = useRef(typeof document === "undefined" ? null : document.activeElement);
  const phone = usePhone();
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.inert = true;
    return () => { root.inert = false; };
  }, []);
  if (phone) {
    return (
      <PhoneSheet open onOpenChange={(open) => { if (!open) onClose(); }} finalFocus={opener} title={title}>
        {children}
      </PhoneSheet>
    );
  }
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-overlay" />
        <Dialog.Popup className="modal" style={{ maxWidth }} finalFocus={opener}>
          <div className="modal-head">
            <Dialog.Title render={<h3 />}>{title}</Dialog.Title>
            <Dialog.Close className="modal-x" aria-label="Close"><Icon name="close" /></Dialog.Close>
          </div>
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// Phone layout, by width alone: a reader at 400% zoom on a laptop gets the
// same layout as a phone. Keep in step with the 700px queries in plates.css.
const PHONE = "(max-width: 700px)";
const phoneQ = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(PHONE) : null);
const subPhone = (cb) => { const q = phoneQ(); q?.addEventListener("change", cb); return () => q?.removeEventListener("change", cb); };
export const usePhone = () => useSyncExternalStore(subPhone, () => !!phoneQ()?.matches, () => false);

// Bottom sheet for phones: the brief's contents, the header panels and the
// dialogs all use it, so all three look and move alike. Base UI's Drawer owns
// focus, Escape, the scrim click, swipe-to-close and scroll lock; this only
// gives it the house frame. The handle, title and close stay put; only the
// body under them scrolls.
export function PhoneSheet({ open, onOpenChange, onOpenChangeComplete, finalFocus, title, children }) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <Drawer.Portal>
        <Drawer.Backdrop className="sheet-bd" />
        <Drawer.Viewport className="sheet-vp">
          <Drawer.Popup className="sheet" finalFocus={finalFocus}>
            <div className="sheet-handle" aria-hidden="true" />
            <div className="sheet-head">
              <Drawer.Title render={<h2 />} className="sheet-title">{title}</Drawer.Title>
              <Drawer.Close className="modal-x" aria-label="Close"><Icon name="close" /></Drawer.Close>
            </div>
            <Drawer.Content className="sheet-body">{children}</Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

// One indicator that slides between options instead of each option painting
// its own state. Measures the pressed (or current) child of the row and hands
// its box to CSS as --seg-x / --seg-w; with nothing current, --seg-o fades it
// out where it stands. `ready` lands a frame after the first measurement, so
// the indicator appears in place rather than sliding in from the left edge —
// and until then the pressed child draws its own state, which is also what a
// reader without JavaScript sees.
export function useIndicator(current) {
  const ref = useRef(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const place = () => {
      const on = row.querySelector(':scope > [aria-pressed="true"], :scope > [aria-current]');
      row.style.setProperty("--seg-o", on ? "1" : "0");
      if (!on) return;
      row.style.setProperty("--seg-x", `${on.offsetLeft}px`);
      row.style.setProperty("--seg-w", `${on.offsetWidth}px`);
    };
    place();
    // Labels change width when the webfont lands, and the row is hidden
    // (zero-size) at some breakpoints; both are a resize of the row.
    const ro = new ResizeObserver(place);
    ro.observe(row);
    document.fonts?.ready.then(place);
    return () => ro.disconnect();
  }, [current]);
  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return [ref, ready];
}

// Segmented control: a short set of mutually exclusive views of one thing.
// `options` is [value, label] pairs; a label may carry markup. Base UI's
// ToggleGroup gives it one Tab stop and arrow keys between options; pressing
// the current option keeps it (a view switch always has one answer).
export function Segmented({ label, value, options, onChange, size }) {
  const [ref, ready] = useIndicator(value);
  return (
    <ToggleGroup
      ref={ref} aria-label={label} value={[value]}
      onValueChange={(next) => { if (next.length) onChange(next[0]); }}
      className={`${size === "sm" ? "seg-sm" : "seg"}${ready ? " is-ready" : ""}`}
    >
      <span className="seg-ind" aria-hidden="true" />
      {options.map(([v, text]) => <Toggle key={v} value={v}>{text}</Toggle>)}
    </ToggleGroup>
  );
}

export const THEME_OPTIONS = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];

// A grade in its own tinted block. Ties one color to one brief, rather than
// a bar across a card edge — with cards touching, those read as one stripe.
export function GradeBlock({ score, grade }) {
  const g = grade || getGrade(score);
  return <span className="grade-block" style={{ "--gr": g.c }}>{g.g}</span>;
}

// Add/remove a ticker from the watchlist. Square, unlabelled: it repeats down
// long lists, where the word cost more room than it earned. The plus folds into
// the check on the way in — the same two strokes, so the control reads as one
// thing changing state rather than two icons swapping places.
export function WatchToggle({ ticker, on, onToggle, disabled = false }) {
  return (
    <button
      className="watch"
      aria-pressed={on}
      disabled={disabled}
      aria-label={disabled
        ? `Watchlist is full, cannot add ${ticker}`
        : `${on ? "Remove" : "Add"} ${ticker} ${on ? "from" : "to"} watchlist`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (!disabled) onToggle(ticker); }}
    >
      <Icon name={on ? "check" : "plus"} />
    </button>
  );
}

// Compact archive card used on the home strip and the archive page.
export function BriefCard({ report, onOpen, className = "arc-card" }) {
  const g = getGrade(report.score);
  return (
    <button
      className={className}
      style={{ "--gr": g.c }}
      onClick={() => onOpen(report)}
      aria-label={`${report.ticker} ${report.quarter} ${report.year}, grade ${g.g}`}
    >
      <span className="ac-top">
        <span className="ac-tk">{report.ticker}</span>
        <GradeBlock grade={g} />
      </span>
      <span className="ac-per">{report.company || report.ticker} · {report.quarter} {report.year}</span>
      <span className="ac-h">{headlineOf(report, 70) || "Brief"}</span>
      <span className="ac-foot">
        <span className="rev">{report.financials?.revenue?.value || ""}</span>
        {report.isDemo
          ? <span className="ac-demo">Demo data</span>
          : <span>{report.generatedAt}</span>}
      </span>
    </button>
  );
}

export function GoogleG() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
    </svg>
  );
}
