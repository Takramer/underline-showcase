// ─── Icon — the site's one icon component, drawn from Lucide ────────────────
// Callers name an icon ("arrowRight", "close"…) instead of importing Lucide
// directly, so the set in use stays listed in one place and every icon gets the
// same size, stroke and accessibility defaults. Add an icon by adding it to
// ICONS, not by importing lucide-react somewhere else.
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check,
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Ellipsis, Menu, Minus,
  Moon, Plus, Sun, X,
} from "lucide-react";

const ICONS = {
  arrowRight: ArrowRight, arrowLeft: ArrowLeft, arrowDown: ArrowDown, arrowUp: ArrowUp,
  external: ArrowUpRight,
  chevronRight: ChevronRight, chevronLeft: ChevronLeft, chevronDown: ChevronDown, chevronUp: ChevronUp,
  plus: Plus, minus: Minus, close: X, check: Check, menu: Menu,
  // Three dots; .micon-busy makes them breathe while a brief is generating.
  working: Ellipsis,
  sun: Sun, moon: Moon,
};

export default function Icon({ name, size = 14, strokeWidth = 1.5, className = "" }) {
  const Glyph = ICONS[name];
  // "none" (or an unknown name) holds the space without drawing anything, so a
  // row of steps keeps its labels aligned.
  if (!Glyph) {
    return <svg className={`micon ${className}`.trim()} width={size} height={size} aria-hidden="true" focusable="false" />;
  }
  return (
    <Glyph
      className={`micon ${className}`.trim()}
      data-icon={name}
      size={size}
      // Stroke in screen pixels, not viewBox units, so a 12px chevron and a
      // 16px arrow draw the same line weight.
      strokeWidth={strokeWidth}
      absoluteStrokeWidth
      aria-hidden="true"
      focusable="false"
    />
  );
}
