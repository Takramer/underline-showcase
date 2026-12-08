# Underline Design System: "Plates"

Rewritten November 2026, when the redesign replaced "Issue". How the direction was chosen:
`redesign/answers.md` and `redesign/synthesis/direction-7.md`.

**The rule.** A page reads at a glance, as a few large plates each carrying one thing. The
depth is one press away and never removed.

Cream paper, black ink. Cobalt is money kept or a rise; red is money spent or a fall. There is
no green. Everything is square. Charts carry meaning by size: a column as tall as its score, a
ribbon as wide as its share.

Tokens live in `src/styles/tokens.css`. Component classes are in `src/styles/global.css`
(which `@import`s the tokens) and `src/styles/plates.css` (loaded after it; holds everything the
redesign added, and should fold into `global.css` in a later tidy). No CSS-in-JS, no CSS framework.
Behaviour comes from three small libraries (see "Behaviour libraries and motion").

`npm run check:design` (`src/styles/contrast.selfcheck.js`) parses `tokens.css` and fails if
any text tier, signal or tone drops below WCAG AA on a surface it is drawn on, in either theme.
Run it after touching a colour.

## Tokens

Three layers. **Primitives** are raw values per theme (`--canvas`, `--text-1`, `--border`).
**Roles** are what components read (`--bg`, `--ink`, `--line`) and map onto primitives.
**Tone** sets the accent (`data-tone`). Components read roles and tone only.

### Surfaces, text, lines

| Role | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F3EDE0` | `#0E0E0E` | The page: paper, or ink |
| `--surface` | `#FAF6EC` | `#201E1B` | Raised: menus, modals |
| `--control` | `#FAF6EC` | `#171614` | Field and secondary-button fill |
| `--sunken` | `#E9E2D2` | `#171614` | The well: segmented track, locked blocks |
| `--ink` | `#0E0E0E` | `#F3EDE0` | Primary text, primary buttons, bars and columns |
| `--ink-2` | `#45413A` | `#B9B2A3` | Body, secondary |
| `--ink-3` | `#5E5A52` | `#9A9385` | Labels, units, timestamps |
| `--hair` | ink at 12% | white at 7% | Row dividers |
| `--line` / `--line-strong` | ink at 22% / 40% | white at 11% / 16% | Control borders at rest / on hover |
| `--rule` | `#0E0E0E` | cream at 45% | The rule that opens a plate or a section |

`color-scheme` is set per theme on `<html>`, so native controls follow the app's theme and not
the OS. The dark blocks sit inside `@media screen`, so a brief printed from dark mode prints on
the light palette.

### Signals

| Token | Light | Dark | Means |
|---|---|---|---|
| `--pos` | `#1B35F5` | `#6F8BFF` | Money kept, a rise, a beat |
| `--neg` | `#B42A0E` | `#FF6B47` | Money spent, a fall, a miss (as text) |
| `--hot` | `#F0431C` | `#F0431C` | The same red as a fill: a ribbon, a bar, the rail's dot |
| `--warn` | `#8A5200` | `#F5B03E` | Caution: a C grade, a "Watch" flag |

Each has a `-bg` tint. Signals mark deltas, severity, grades and notices, never decoration.
Letter grades (`getGrade()` in `src/lib/companies.js`) carry the variable, never a hex. The
cobalt fill in charts is `#1B35F5` in both themes, with cream text on it.

A positive number is not always good news. On the S-1 bridge only revenue, the operating line
and the net line are coloured by sign; a line below the operating line keeps the filer's sign,
and a positive figure there can be a cost.

### The tone

`--brand` is never hard-coded: `data-tone` on `<html>` sets it. It follows the S&P's quarter
move on shell views and the open brief's grade while one is open. `up` is cobalt, `down` is
red, `flat` is ink, `warn` is amber. Each tone defines `--brand`, `--brand-2`, `--brand-bg`,
`--brand-fill` and `--on-brand`; the contrast check holds `--on-brand` on `--brand-fill` to 7:1.

The redesign uses the tone lightly: the watchlist key, held rows, the Pro column and the plan
card. The large coloured planes of "Issue" (hero, brief masthead) are gone.

**Primary actions are ink, not tone.** `.btn` and `.hm-go` are `--ink` on `--bg` in every tone.
A button that turns red on a down day says something it doesn't mean.

### Voice

On NN/g's four tone dimensions (humour, formality, respect, enthusiasm), Underline is serious,
respectful, a little less formal than a filing, and one step warm of matter-of-fact. In
practice: "we" for the product and "you" for the reader; contractions; say why a thing is so
and what to do next ("We couldn't load the calendar just now", not "The calendar didn't
load"); "please" on a request after a failure. Never a joke, an exclamation mark, "Oops", or a
promise the code doesn't keep. Warmth never changes a fact: a figure, a limit or a refund
claim reads the same in any tone.

### Type

Three families, shipped with the app through `@fontsource-variable/*` (imported in
`src/main.jsx`). No third-party font host; the CSP allows fonts from `'self'` only.

- `--disp` and `--ff` **Epilogue**: headlines, large figures and all interface text. Plate
  titles (`.pl-h`) are 800 weight, 40 to 72px, tracking −0.06em, line height 0.92.
- `--read` **Literata**: anything a person settles into reading (`.lede-p`, `.doc p`, `.rows p`,
  `.pull`, company names in lists).
- `--mono` **Spline Sans Mono**: labels (`.pl-lab`: 11px, uppercase, 0.07em) and table figures.

**Instrument Serif is banned**, and so is any tall narrow display serif (owner's rule, 9 Nov
2026). `public/404.html` is static and cannot load the bundled fonts, so it uses system fonts.

Every figure is `tabular-nums`; numbers right-align in their column. Scale: `--fs-2xs 11` ·
`xs 12` · `sm 13` · `base 14` · `md 15` · `lg 17` · `xl 20` · `2xl 26` (px). Nothing is below 11px.

### Space and shape

- 4px spacing scale, `--s1` to `--s10` (4, 8, 12, 16, 20, 24, 32, 40, 56, 80). `--gutter` is
  32px, 16px below 860px.
- **Everything is square.** `--r-ctl` and `--r-pop` are 0. `.avatar` is the one circle.
- **One shadow**, `--shadow-pop`, on popovers in light. None in dark.
- **Rules open things.** A plate opens on a 1px `--rule`; rows inside it divide on `--hair`.

## Plates

A plate (`.pl`) is a full-width band holding one idea: a label (`.pl-lab`), a title (`.pl-h`),
and one chart, strip or table. `.pl-top` is the first on a page (no rule above it).

- **One inverted plate per page at most** (`.pl-dark`): the page's ink as ground, edge to edge.
  Black on the cream theme, cream on the black one. Its bleed is clipped by
  `.app-shell > main { overflow-x: clip }`.
- **Glance, then depth.** The long text of a plate sits in `<details class="more">`. On the
  brief a Glance/Full switch (`ul-depth` in localStorage) opens or closes all of them.
- `.pl-bar`: a label on the left, one small button on the right.
- `.glance`: a strip of up to four figures. `.figs`: the same figures very large, for the
  inverted plate (`.figs.txt` when the values are words).

### What each view is made of

| View | Plates |
|---|---|
| Home | The ask (`.hm-ask`, a sentence with three blanks) and the market strip · latest brief with its flow diagram · Top Five as columns as tall as market value (`.tfive`, inverted) · this week's calendar (`.hm-cal`) · plans or usage (`.hm-plan`) · archive strip |
| Brief | Headline, grade, four figures, flow diagram; PDF and watchlist actions sit in the top row · Key financials as a table, figure and period · value · change (`.fin-t`, inverted; the glance strip already holds four of the six, so this plate adds the periods and changes rather than repeating them larger) · Scorecard as columns (`.sc-cols`) · Hindsight (`.hs`) · The record (`.rec`, shown only below 1180px, where the rail's contents list is absent: one list of sections per screen) · then the sections in `.doc-wide`: title and one-line read in a left column, content beside it. No side column and nothing sticky |
| S-1 read | Company, the lede, four figures, a bar per printed line (`.brg`) · The offer (inverted) · Quarter by quarter as columns (`.qcols`) · then the Pro sections in `.spread` / `.doc` |
| IPO list | Title, intro, search (`.ipo-find`) · Filed lately (`.ipo-list`) |
| Others | `.page-head` with a plate-sized title, then the view's own table or grid |

### The flow diagram

`src/components/Flow.jsx`, model in `src/lib/flow.js` (self-check: `node src/lib/flow.js`).
Ribbons on a wide screen, stacked bars under 760px. **Dollars only for what the filing prints**
(revenue, segments); cost, gross profit, operating costs and operating income are drawn in
percent of revenue, because each is one subtraction between two reported margins and the
dollar version came out $11M off the reported figure. A missing piece drops a stage; nothing
is filled in.

### The rail

At 1180px and wider the header bar becomes a fixed left rail. Nav items are real links.
`#rail-slot` in `AppHeader` takes a view's own contents list: the brief portals its section
list there, and shows the same list in its side column below that width.

### Phones (700px and narrower)

Width decides layout; pointer decides target size. Under `(any-pointer: coarse)` every control
is 44px and fields are 16px; hover lives only under `(hover: hover)` and a press shows on
`:active`. Where a control reads smaller (header Sign up and avatar 36px, the section bar's
Glance/Full 30px, the watch square 32px, strip links), a `::after` stretches the target to 44px.

- **Header** is one static 48px row: wordmark, then Sign up or the avatar. Theme and Log in
  move into the panels, which open as bottom sheets.
- **Index views** keep the five-link strip, 45px with its hairline, sticky at the top; at 360 it
  scrolls sideways and cuts the last link mid-word.
- **The brief** swaps the strip for a section bar: the current section's numeral and name
  (`TSLA · Q3 2026` above the first), Glance/Full on the right. The name opens the contents as
  a bottom sheet; a pick closes it, scrolls the section under the bar and focuses it.
- **Sheets and dialogs** come up from the bottom edge, at most 92dvh (`PhoneSheet` in `ui.jsx`,
  `.modal` and `.menu-pos` in motion.css). Print shows none of the strip, bar or sheets.

### Motion

**Tier 1 — tokens.** Three curves: `--ease-out-quart` (state changes), `--ease-out-expo`
(anything that travels), `--ease-in-out-cubic` (the theme cross-fade). Four durations:
`--dur-1 120ms` (press, row hover), `--dur-2 160ms` (colour, border), `--dur-3 200ms`
(indicators, popovers, disclosure), `--dur-4 480ms` (a meter moving to a new value). The old
`--ease` / `--t-*` names alias onto these.

**Tier 2 — native, no library.** Every one of these degrades to an instant state change:
- **Sliding indicators.** `<Segmented>` and the header nav measure the pressed/current child
  (`useIndicator` in `ui.jsx`) and hand its box to CSS as `--seg-x` / `--seg-w`; one plate
  slides. Until measured (or without JS) the pressed child paints its own state.
- **Press and lean.** Everything pressable takes `scale(.985)` on `:active`; an arrow icon in a
  control moves 2px the way it points on hover (`.micon[data-icon="arrowRight"]`).
- **Entrances.** Menus and modals land from 4–6px away via `@starting-style`. Nothing else enters: page content and charts are at rest on first paint.
- **Disclosure.** FAQ answers animate height via `::details-content` + `interpolate-size`.
- **View swaps** cross-fade (`::view-transition-*(root)`). The header is its own transition
  layer (`site-header`) and stays live, so the nav indicator is seen sliding.

Motion confirms what the reader did or lands what just arrived. The loops are
`.micon-busy`, the loading skyline and the filing sheet (`.gen-sheet`) while a brief generates. The sheet acts out the stage the trace names — a scan band while the filing
is located, each line underlined in turn while it is read, lines drawn in while the brief is
written — and carries the ticker, quarter and form type only, never a figure. `prefers-reduced-motion:
reduce` kills every transition, keyframe and view transition in one rule.

### Layout & z-scale

`--page-max: 1168px`, `--header-h: 56px` (0 at 1180px and wider, where the bar is a rail of `--rail: 216px`). A named z-scale (`--z-sticky` 30 → `--z-palette` 90);
the header (`--z-header: 35`) outranks the sticky nav strip beneath it from 701px to 860px.
At 700px and narrower the header is static, so the strip (or the brief's section bar) is the
top sticky layer at `top: 0`, and `--header-h` is its 45px.

## Theme mechanics

- **Three preferences, two themes.** System (default), Light, Dark. What persists is the
  *preference*: `ul-theme` holds `light` or `dark`, and System is the absence of the key. The
  first edition wrote the resolved theme back on every load, which froze whatever the OS said
  on the first visit.
- `public/theme.js` runs before first paint (a file, not inline — CSP is `script-src 'self'`):
  resolves the preference, sets `data-theme` / `data-tone`, and points both `theme-color` metas
  at the theme actually showing. `index.html` paints the canvas colour from `data-theme` in its
  inline `<style>`, so the first frame is right even before the CSS bundle (and in dev, where
  Vite injects CSS from JS).
- `App.jsx` holds `themePref`, listens to `prefers-color-scheme` while on System, and swaps via
  `paintTheme()`: inside a View Transition the page cross-fades as one image (`.vt-theme`);
  without one, `.theme-shift` holds every transition off for the frame so the hover fades on
  each element don't all run at once.
- Controls: signed out, a one-tap flip in the bar (`.theme-btn`, a half-filled disc that
  turns), at every width. Signed in, the bar drops it and System/Light/Dark sits as a
  `<Segmented>` in the account menu instead.
- `index.html` keeps `<meta name="color-scheme" content="light dark">` and
  `<meta name="darkreader-lock">` — the app ships both palettes; the lock stops the Dark Reader
  extension recolouring either.

## Icons

One icon component, `src/components/Icon.jsx`, drawing from [Lucide](https://lucide.dev)
(`lucide-react`). Callers pass a name (`<Icon name="arrowRight" />`), never a Lucide import, so
the set in use is listed in one place: the `ICONS` map in `Icon.jsx`. Add an icon there, not by
importing `lucide-react` somewhere else or adding a second icon system.

Rules:
- Default 14px, 1.5px stroke. `absoluteStrokeWidth` keeps the stroke 1.5 screen pixels at every
  size, so a 12px chevron and a 14px arrow draw the same weight.
- Icons inherit `currentColor` — a control's hover/pressed/disabled rules move the icon with the
  label; nothing icon-specific needs to stay in sync.
- Size at the call site (`size` prop), never from `font-size`.
- Always `aria-hidden`, never the accessible name on its own — pair with a visible label or an
  `aria-label` on the control.
- The svg carries `data-icon={name}`, which CSS uses for directional hover (the arrow lean).
- `name="none"` renders an empty box of the same size, to hold alignment in a list.
- `working` is Lucide's `Ellipsis`; with `.micon-busy` its three dots breathe left to right
  (`micon-breathe`). Lucide draws them centre, right, left, so the CSS delays key on `cx`.
- Link arrows are icons, not `→` text. Data notation (the `→` between two analyst grades, the
  `▲`/`▼` on market moves) stays as type.

## Behaviour libraries and motion (November 2026)

Three small libraries own behaviour that is easy to get wrong by hand. None of them styles
anything: every look is still our CSS.

| Library | Owns | Where |
|---|---|---|
| **Base UI** (`@base-ui/react`) | The dialog (focus held, Escape, scroll lock), the header's account and sign-up panels (placement, outside click), and `<Segmented>` (one Tab stop, arrow keys) | `Modal` and `Segmented` in `ui.jsx`; `AppHeader.jsx` |
| **Sonner** | Toasts: one ink slip, bottom corner, four seconds. Used for watchlist changes, with Undo | `<Toaster>` in `App.jsx`, portaled to `<body>` |
| **NumberFlow** | A figure that changes in place rolls to its new value: the plan price, the build clock | `PlansView`, `HomeView` |

Two things to keep:
- **`Modal` makes `#root` inert and remembers its opener itself.** It is mounted already open
  with no trigger, so Base UI cannot know either; without them Tab reached the page behind in
  Chromium and WebKit. The toaster sits outside `#root` for the same reason: a live region
  inside the root stops Base UI hiding the page behind a dialog.
- **A NumberFlow figure is `aria-hidden` with the value beside it in `.sr-only`.** Its digit
  reel is otherwise read out as "0 1 2 3 4 5 6 7 8 9".

`redesign/lab/interact.mjs` exercises all of it (28 checks, three engines) against the local
preview. Tailwind is not installed: nothing here needs it. Add it only with a component that does.

**Motion lives in `src/styles/motion.css`** (loaded last), under three rules written at its top:
motion says something happened; nothing is hidden at rest (every hidden state is a keyframe's
`from`); only transform, opacity and clip-path move. What it does:

- **No arrivals and no reveals (removed 12 Nov 2026).** A view's first plate used to rise in
  with its figures staggered, and charts and section titles drew themselves as they scrolled
  into view (`animation-timeline: view()`). Both went. A staggered page-load entrance and
  fade-on-scroll are the two most-cited motion defaults of generated interfaces; worse, a
  scroll-linked column was as tall as the scroll position, not its value, until it was fully
  on screen, which broke principle 3, and a full-page capture showed whole charts as blank
  space. Charts are at their true size on first paint. Do not add a reveal back.
- **Depth opens.** `details.more` animates its height.
- **Skylines.** `EmptySkyline` draws the city for the reader's timezone (`src/lib/skyline.js`)
  under their own sun or moon (`skyAt(hour)`: day is 6 to 18). Buildings are architect's
  elevations: a hairline outline with its own roof (setback, spire, dome, water tank, palm, and
  each city's landmarks) over a half-weight texture of floors, mullions or bracing, clipped to
  the outline (`CITIES` in `EmptySkyline.jsx`). In an empty state it is built once (about 3s):
  the ground draws, each building goes up a floor at a time left to right (a stepped clip, never
  a stretch) with a cobalt line on its working floor, one lattice tower crane climbs its mast
  and slews into view, and once its own building is up the hook lowers a cobalt floor onto it,
  lets go and rises; the sun or moon comes up last. One crane per city, placed so the mast
  clears every wall and a full slew clears every roof (keep every roof below y=12 within the
  slab's reach, and every roof below the jib).
  The sun or moon slides up to 40 units sideways, then lifts, to clear sky if the clock puts it on
  a tower, the mast, the cable or the jib's sweep (checked for all six cities at every hour).
  The working-floor line is clipped to its building's outline, so it never overhangs a taper. In
  an empty state the drawing sits under the copy, never behind it. Lines draw by a clip wipe, never a dash: with `non-scaling-stroke` Chrome
  measures dashes in screen pixels, so `pathLength` dashes stop short when the drawing scales
  up. `SkylineLoading` is the finished city, still, while the crane slews half a turn and back
  with the floor hanging, over a one-line label: use
  it wherever a whole region is waiting on the network (IPO list, an S-1 read, the home
  calendar). It is the one sanctioned loop. A button that is busy shows the three breathing
  dots (`<Icon name="working" className="micon-busy" />`) after its label.
- **Controls answer.** Arrows lean the way they point, record rows step in, the rail's dot
  arrives, the watch mark gives one beat. Archive cards answer hover with their ground, not a
  lift.

## Print styles

PDF export is `window.print()` with `@media print` blocks at the bottom of `global.css` and
`plates.css`. Chrome, the rail, the footer and anything marked `.no-print`
are hidden. On a **free** plan the brief (`.pl`, `.spread`) is hidden and replaced by
`.print-gate`. The gate is CSS-only on purpose: by print time the content is in the DOM, and
the content worth protecting is gated server-side. The printed page is black on white whatever
the screen theme; `details.more` prints open; the inverted plate prints as plain text.

## Principles

1. **Glance first, depth one press away, nothing removed.**
2. **Square, and one inverted plate per page.**
3. **Size carries meaning.** A bar, column or ribbon is drawn to scale or not drawn. A floor
   that keeps a label readable is named in a comment where it is set.
4. **A blank is a fact.** A figure the source does not print is shown as missing, in words.
5. **Blue kept, red spent, no green.** Colour by meaning, never by sign alone.
6. **No CSS-in-JS, no framework, no motion library.** Compose roles and tone; add a token
   before hard-coding a value.
7. **Everything survives 320px with no sideways scroll** in Chromium, WebKit and Firefox, with
   script off, reduced motion and 400% zoom.
8. **Neutral chrome.** Focus rings are cobalt, primary buttons are ink.
9. **Nothing performs.** Motion answers the reader (a press, a disclosure, a value that
   changed, a real wait). No entrance on load, no reveal on scroll, no hover lift, no
   shimmer, no meter without something to measure.
10. **Mono is for figures that line up.** Spline Sans Mono sets table figures and short
    labels. A word value ("Included", "Never charged") is set in the UI face.

### Tells we keep out

Researched 12 Nov 2026 (Krebs' scan of 1,590 Show HN pages, Impeccable's slop list, NN/g,
Bushell's "Death to Scroll Fade"). Any one alone proves nothing; several together read as
generated. Each has an answer in this system:

| Tell | Here instead |
|---|---|
| Stat banner: big number, small label, repeated | One glance strip; depth is a table with periods |
| Fade-up on scroll, staggered entrance | Nothing moves unless the reader did something |
| Cards that lift on hover; cards in cards | Flat plates divided by rules |
| Coloured stripe on one edge of a card | Full-width rules; colour lives in the figure |
| Mono worn as a "data" costume | Mono only where columns align |
| Shimmer skeleton for a long job | Named stages (`.gen-sheet`), the skyline for region loads |
| Progress bar toward an invented number | No bar where there is no limit |
| ✨ or "AI-powered" badges | Say what produced the text: "written by a model from the filing, checked against it" |

## Core classes

- `.btn` (ink) / `.btn-out` / `.btn-q` (quiet) / `.btn-danger` / `.btn-sm`; `.hm-go` (the large
  ink action on the ask and the IPO search)
- `.pl`, `.pl-top`, `.pl-dark`, `.pl-h`, `.pl-lab`, `.pl-bar`, `.pl-note`, `.pl-id`, `.pl-head`,
  `.pl-grade`, `.glance`, `.figs`, `details.more`
- `.flow` (+ `.flow-rows`), `.sc-cols`, `.tfive`, `.qcols`, `.brg`, `.hs`, `.rec`
- `.tag-box` / `.tag-box.neutral`; `.seg` (rendered by `<Segmented>`; don't hand-roll one);
  `.chip`; `.watch`
- `.input` / `.notice` + `.notice-err` / `-warn` / `-signal`
- `.wrap` / `.page-head` / `.rule-head` / `.toolbar` / `.empty`
- `.spread` / `.side` / `.sbox` / `.doc` / `table.fig` / `.rows` / `.locked`
- Framed grids `.shelf`, `.arc-grid`, `.week`
- `.menu` / `.modal-overlay` / `.modal`

**Known leftovers.** `global.css` still carries rules for `.brief-mast` and a few other
"Issue" classes nothing renders; `plates.css` overrides some `global.css` rules it could
replace. One tidy pass should fold the two files together.
