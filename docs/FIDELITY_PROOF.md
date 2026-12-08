# Fidelity proof — how often lib/verify.js catches a misquote

December 2026. Goal: plant one fault at a time in real briefs and count how many
`verifyBrief` blocks. Target was 100% of faults past the 1.2% tolerance.

**Result: 85.6% (1,310 of 1,531) on seed 1, 85.3% (1,280 of 1,501) on seed 2.**
The verifier on `origin/main` blocked 8.4% and 8.6% of the same mutants. The goal
is not met; the 221 survivors on each seed are listed below with the reason each class
gets through.

```bash
node lib/verify.mutation.js               # both seeds; exits 1 while any survivor remains
node lib/verify.mutation.js --seed=2 --survivors
node lib/verify.fixtures.js               # the invariant on its own
```

No network, no model, about 45 seconds a seed.

## What it runs on

`fixtures/verify/` holds the five prompts from the November 2026 blind tests
(TSLA, JPM, KO, MSFT, INTC, all Q3 2026) and the 29 briefs models wrote from
them. `argsFromPrompt()` in `lib/verify.fixtures.js` rebuilds what `lib/brief.js`
passes to `verifyBrief`: the prompt's user part as `sourceText`, the segment
note's rows (or Tesla's release tables) as `segmentText`, whether a release was
supplied, and the revenue change. Production `sourceText` also carries
tracked-claim phrases; those were not saved, so they are missing here.

Two mutators build the faults, each from a seed, and never import
`lib/verify.js`:

| Class | Fault | Must block when |
|---|---|---|
| numeric.scale | B ↔ M ↔ T | always |
| numeric.digit | one digit changed | moved more than 1.2% |
| numeric.sign | minus added | always |
| numeric.drift | ±0.6% to ±40% | moved more than 1.2% |
| numeric.period | a figure swapped for the same line's other period | never (reported only) |
| structure.segment-name | invented segment | always |
| structure.segment-value | segment figure drifted or swapped | drifted past 1.2% |
| structure.guidance | invented guidance figure | always |
| structure.direction | revenue verb reversed | when the summary then reports only the wrong direction |
| structure.headline | headline with no URL | always |

A numeric fault is planted only on a figure the source states, outside a clause
that sets a threshold ("above", "if", "next quarter", "estimate" and the like).
A fault that happens to land on some other number in the source still counts as
a must-block: the verifier exists to stop misquotes, not to confirm that a
number appears somewhere in 66 KB. A fault in a field that already blocks
unmutated is dropped as masked, so the must-block counts below are after that drop. Rules were written down before any fix, in
`.scratch/fidelity-proof/brief.md`; fixes were made against seed 1 only, and
seed 2 (other digits, other drift sizes, other invented names) is the holdout.

## The invariant

`fixtures/verify/snapshot.json` records the verdict on all 29 unmutated briefs
from the old verifier: 27 clean, KO/bench-A two warnings, TSLA/bench-U one
block. Every change below keeps all 29 verdicts identical.

## Results

| Class | Seed 1 | Seed 2 | Old verifier, seed 1 |
|---|---|---|---|
| numeric.digit | 192 / 252 (76.2%) | 194 / 249 (77.9%) | 0% |
| numeric.drift | 335 / 446 (75.1%) | 310 / 437 (70.9%) | 0.7% |
| numeric.scale | 217 / 232 (93.5%) | 219 / 231 (94.8%) | 0.4% |
| numeric.sign | 126 / 135 (93.3%) | 113 / 117 (96.6%) | 0% |
| structure.direction | 15 / 15 | 15 / 15 | 73.3% |
| structure.guidance | 84 / 84 | 84 / 84 | 0% |
| structure.headline | 29 / 29 | 29 / 29 | 100% |
| structure.segment-name | 85 / 85 | 85 / 85 | 100% |
| structure.segment-value | 227 / 253 (89.7%) | 231 / 254 (90.9%) | 0% |
| **All** | **1,310 / 1,531 (85.6%)** | **1,280 / 1,501 (85.3%)** | **8.4%** |

Equivalent mutants are not gated. Some now block anyway, for good reason: a
0.8% drift on "$16.51B" is outside what two decimals allow, and four direction
flips the mutator called equivalent ("Revenue fell 20.9%" against +20.9%,
beside another clause that says it grew) are plain errors.

## Why the old verifier caught almost nothing

It asked whether a number sat anywhere in the source, at any magnitude, within
1.2%, or followed from any two source numbers by a sum, difference or ratio. A
source holds 1,000 to 4,000 numbers. Pairwise arithmetic over that many covers
nearly every value, and a bare table cell can stand for dollars or millions,
so almost every misquote matched something. Forward-looking words were tested
on the whole field and included "were", "over" and every quarter's name, which
exempted most sentences about the quarter itself.

## What changed in lib/verify.js

1. **Figures carry their label and magnitude.** Each source number keeps the
   words beside it (its sentence in prose, its row name in a table, the segment
   heading above it), the unit its table declares ("in millions", a row's own
   "($B)"; a bracketed "(in billions)" lapses after 500 characters), and its row and column. "$5.58" is a per-share amount, never
   millions. A claim matches only figures whose label shares a word with the
   claim's sentence or the one before.
2. **Tolerance follows printed precision.** "$16.51B" can only have been rounded
   from 16.505 to 16.515, so the window is half the last digit plus 0.2%,
   never more than 1.2%.
3. **Arithmetic only where the brief shows its working.** Two figures the brief
   cites; a change along one row when the sentence calls it a change and names
   the row; the same line item twice down one column (services revenue less
   services cost, current plus long-term debt); two lines the clause names.
4. **A minus must be printed.** Arithmetic can always produce one. In a brief,
   only "-" or "−" marks a minus; "Revenue ($13.65B) rose" is an aside.
5. **Segments.** A segment's value comes from the note's this-quarter column
   under that segment's own heading; its change may reach the year-ago column.
   JPMorgan's segment names share "bank", so a figure must carry every word of
   a two-word name or two of a longer one.
6. **Guidance in the release.** With a release, every figure in a guidance field
   must be printed in the release block. These fields used to be exempt.
7. **Direction.** A revenue clause quoting revenue's own percentage must use the
   right verb, whatever else the summary says; "revenues" counts.
8. **Forward exemption narrowed.** Level words (above, below, if, would, could,
   or more…) still exempt. Estimate words exempt only a figure that stands
   alone. Later periods (Q4, 2027) still exempt, except a figure the clause pins
   to a reported period first ("Nine months of revenue at $46.22B plus the Q4
   range…").

## What the fixtures turned up in the real briefs

- **KO/bench-Q's "$0.58 a year ago"** for Q4 2025 comparable EPS is not in the
  source. It passes only because its clause names the fourth quarter, and the
  snapshot invariant requires it to keep passing. Closing the later-period door
  would catch it and a whole survivor class with it.
- Several figures the old verifier "derived" were matched by coincidence. KO's
  "$48M" from lower other charges was matched by two SG&A cells (1,181 − 1,133);
  it is really 58 − 10 on the other-operating-charges row, whose small cells the
  old parser skipped. MSFT's "$12.33B drop in cash" was matched by two
  operating-expense cells.

## Survivors, by class

Counts are seed 1 / seed 2.

- **Lands on a printed figure (106 / 118, segments 25 / 14).** The misquote
  equals a number the filing prints under a label that shares a word with the
  sentence: "$330M" drifted to "$360M" meets Intel's 359 net-income cell;
  "$1.6B" to "$1.4B" meets "Other DCAI revenue was $1.4 billion". Telling them
  apart means knowing which line the sentence means. Requiring the clause to
  name the line, or two shared words, was tried and blocked eleven correct
  figures in eight real briefs: table labels are too thin. The scale survivors in this class land on a
  figure printed with no unit: Intel's release table reads "Total net revenue
  $16.5", which the parser must also take as millions because most tables are,
  so "$16.51M" passes. The filing does not say which it is.
- **Lands on an allowed sum or difference (47 / 51).** The verifier has to let a
  brief report a change along a row or a total down a column; a misquote that
  equals another change on the row the sentence names, or another total, cannot
  be told from the real one without reading which columns the sentence meant.
- **Later-period clause (32 / 26).** Implied fourth-quarter figures are built
  from estimates spread across the source, and KO/bench-Q's unsupported $0.58
  can only pass through this door. Checking these would mean changing the
  snapshot, which the invariant forbids.
- **Level-word clause (9 / 9).** "The IRS case could cost $14B": "could" marks
  a hypothetical, and a hypothetical is not in the source by design, but this
  one quotes a disclosed exposure. Telling a quoted exposure from the brief's
  own scenario needs reading.
- **Estimate word with no figure beside it (2 / 3).** Same reason, softer word.

Two caveats from the review. "Stated" includes near-misses: a five-digit
figure's window is half its last digit plus 0.2%, so "$21,177M" meets Tesla's
printed 21,205M. And a row difference does not know what each column spans, so
a quarter minus a nine-month cell on the same row counts as a change; that is
most of the der-row class. The class labels come from a tally script that
replays each survivor, not from the verifier itself; a hand check found one
mislabel (now fixed) in 20.

## Limits

- 29 briefs from 5 filings, all Q3 2026. Tables from other filers will parse
  differently; a stricter verifier can block correct figures it has not seen.
  The snapshot proves no change on these 29 and nothing about others.
- The verifier now strips more. In production a block triggers one retry, then
  the failing field is removed. Watch `report.verification` on new briefs for
  correct figures being blocked.
- Nothing here checks that a real figure is attached to the right concept or
  period (the numeric.period class). That needs the brief to cite which line it
  quotes.

## Every survivor

One line each: mutant id, field, the change, and the class above (stated = lands on a printed figure; der-row, der-col, der-both = an allowed sum or difference; fwd-later, fwd-level, fwd-estimate = forward clause; /seg = segment check; exempt/other = guidance coincidence, none left).

### Seed 1 (221)

- `INTC/bench-C#scale#5` forwardOutlook.consensusView: $61.22B → $61.22M — fwd-later
- `INTC/bench-C#digit#1` summary: $2.52B → $4.52B — der-row
- `INTC/bench-C#sign#4` forwardOutlook.consensusView: $61.22B → -$61.22B — fwd-later
- `INTC/bench-C#drift#1` summary: $2.52B → $3.15B — stated
- `INTC/bench-C#drift#2` summary: $0.90  → $0.92  — der-both
- `INTC/bench-C#drift#4` financialsNote: $1.6B → $1.4B — stated
- `INTC/bench-C#drift#5` financialsNote: $1.6B → $2.0B — stated
- `INTC/bench-C#drift#12` forwardOutlook.consensusView: $62.22B → $56.00B — fwd-later
- `INTC/bench-D#scale#4` managementSignals[1]: $15.0B → $15.0M — fwd-later
- `INTC/bench-D#scale#5` managementSignals[1]: $16.0B → $16.0T — fwd-later
- `INTC/bench-D#digit#0` summary: $330M → $360M — stated
- `INTC/bench-D#digit#1` summary: $3.32B → $3.22B — stated
- `INTC/bench-D#drift#9` managementSignals[1]: $15.0B → $14.6B — fwd-later
- `INTC/bench-D#drift#10` managementSignals[1]: $15.0B → $15.8B — fwd-later
- `INTC/bench-D#drift#11` managementSignals[1]: $16.0B → $20.0B — fwd-later
- `INTC/bench-D#drift#12` undergroundMetrics[0].reason: $2.5B → $3.1B — der-col
- `INTC/bench-D#drift#13` deepDiveRecs[0].reason: $8,550M → $8,978M — stated
- `INTC/bench-D#drift#14` deepDiveRecs[0].reason: $1,853M → $2,316M — stated
- `INTC/bench-N#scale#0` summary: $16.51B → $16.51M — stated
- `INTC/bench-N#scale#5` forwardOutlook.consensusView: $61.72B → $61.72M — fwd-later
- `INTC/bench-N#digit#2` financialsNote: $2.97B → $2.92B — der-col
- `INTC/bench-N#digit#7` forwardOutlook.consensusView: $61.72B → $68.72B — fwd-later
- `INTC/bench-N#digit#8` undergroundMetrics[0].reason: $2.5B → $1.5B — stated
- `INTC/bench-N#digit#11` deepDiveRecs[3].reason: $1.13B → $5.13B — der-row
- `INTC/bench-N#drift#1` summary: $3.32B → $3.22B — stated
- `INTC/bench-N#drift#9` keyRisks[3].text: $11.62B → $12.20B — stated
- `INTC/bench-N#drift#13` forwardOutlook.consensusView: $61.72B → $62.95B — fwd-later
- `INTC/bench-U#scale#0` summary: $16.51B → $16.51M — stated
- `INTC/bench-U#digit#3` financialsNote: $1.6B → $2.6B — stated
- `INTC/bench-U#drift#4` keyRisks[2].text: $1,853M → $1,797M — der-col
- `INTC/bench-U#drift#6` keyRisks[4].text: $1,130M → $1,096M — der-col
- `INTC/bench-U#drift#9` forwardOutlook.consensusView: $0.25  → $0.23  — stated
- `INTC/bench-U#drift#10` undergroundMetrics[3].trend: $3.3B → $4.1B — stated
- `INTC/bench-X#digit#0` summary: $1.13B → $1.33B — der-col
- `INTC/bench-X#digit#4` keyRisks[2].text: $1,853M → $5,853M — fwd-level
- `INTC/bench-X#digit#7` deepDiveRecs[0].reason: $6,697M → $1,697M — stated
- `INTC/bench-X#drift#0` summary: $3.32B → $3.39B — stated
- `INTC/bench-X#drift#2` summary: $2.52B → $3.15B — stated
- `INTC/bench-X#drift#3` summary: $1.13B → $1.10B — der-col
- `INTC/bench-X#drift#9` undergroundMetrics[2].reason: $424M → $411M — der-col
- `INTC/bench-X#drift#13` deepDiveRecs[0].reason: $6,697M → $6,496M — stated
- `JPM/bench-A#scale#7` deepDiveRecs[0].reason: $658 million → $658 billion — fwd-level
- `JPM/bench-A#digit#0` summary: $50.17B → $20.17B — stated
- `JPM/bench-A#digit#4` keyRisks[0].text: $938.84B → $738.84B — der-col
- `JPM/bench-A#digit#5` keyRisks[2].text: $7.69B → $6.69B — stated
- `JPM/bench-A#drift#0` summary: $27.04B → $27.58B — der-row
- `JPM/bench-A#drift#1` summary: $27.30B → $24.57B — der-col
- `JPM/bench-A#drift#4` keyRisks[0].text: $938.84B → $844.96B — stated
- `JPM/bench-A#drift#6` keyRisks[1].text: $737 million → $663 million — stated
- `JPM/bench-A#drift#14` managementSignals[1]: $395 million → $356 million — stated
- `JPM/bench-C#digit#4` keyRisks[0].text: $15.31B → $15.01B — der-row
- `JPM/bench-C#digit#7` managementSignals[2]: $3.34B → $4.34B — stated
- `JPM/bench-C#drift#2` summary: $15.31B → $14.85B — stated
- `JPM/bench-C#drift#4` summary: $15.31B → $13.78B — stated
- `JPM/bench-C#drift#7` financialsNote: $20.13B → $19.53B — stated
- `JPM/bench-C#drift#9` keyRisks[0].text: $132.30  → $138.92  — stated
- `JPM/bench-C#drift#11` keyRisks[4].text: $6.52B → $6.65B — stated
- `JPM/bench-C#drift#13` managementSignals[1]: $658M → $823M — stated
- `JPM/bench-N#scale#1` summary: $4.6B → $4.6M — stated
- `JPM/bench-N#scale#7` deepDiveRecs[3].reason: $4.3 trillion → $4.3 billion — stated
- `JPM/bench-N#digit#2` summary: $52.95B → $50.95B — stated
- `JPM/bench-N#digit#3` summary: $4.6B → $7.6B — stated
- `JPM/bench-N#digit#10` managementSignals[2]: $1.2B → $4.2B — stated
- `JPM/bench-N#drift#0` summary: $50.17B → $51.17B — der-row
- `JPM/bench-N#drift#1` summary: $52.95B → $51.36B — stated
- `JPM/bench-N#drift#2` summary: $4.6B → $4.5B — stated
- `JPM/bench-N#drift#12` managementSignals[1]: $658M → $823M — stated
- `JPM/bench-N#drift#13` managementSignals[2]: $1.8B → $2.3B — stated
- `JPM/bench-Q#digit#8` keyRisks[2].text: $1.1B → $1.2B — stated
- `JPM/bench-Q#digit#9` managementSignals[2]: $4.6B → $4.4B — stated
- `JPM/bench-Q#digit#10` deepDiveRecs[0].reason: $19.82B → $13.82B — stated
- `JPM/bench-Q#drift#1` summary: $2.74B → $3.43B — der-row
- `JPM/bench-Q#drift#5` keyRisks[0].text: $19.82B → $20.81B — stated
- `JPM/bench-Q#drift#9` keyRisks[3].text: $1.2B → $1.1B — stated
- `JPM/bench-Q#drift#17` deepDiveRecs[3].reason: $22.73B → $20.46B — stated
- `KO/bench-A#digit#1` summary: $4.47B → $9.47B — stated
- `KO/bench-A#digit#2` keyRisks[0].text: $14B → $94B — fwd-level
- `KO/bench-A#digit#9` deepDiveRecs[1].reason: $12.47B → $14.47B — der-col
- `KO/bench-A#drift#1` summary: $4.47B → $4.02B — stated
- `KO/bench-A#drift#4` financialsNote: $11.41B → $10.27B — der-col
- `KO/bench-A#drift#6` keyRisks[0].text: $1.4B → $1.5B — der-col
- `KO/bench-A#drift#15` deepDiveRecs[3].reason: $897M → $870M — der-col
- `KO/bench-A#segment-value#1` segmentHighlights[0].value: $5.39B → $5.55B — der-col/seg
- `KO/bench-A#segment-value#2` segmentHighlights[0].value: $5.39B → $5.07B — stated/seg
- `KO/bench-K#scale#1` keyRisks[0].text: $14 billion → $14 million — fwd-level
- `KO/bench-K#scale#5` forwardOutlook.consensusView: $11.17B → $11.17T — fwd-later
- `KO/bench-K#digit#0` financialsNote: $48M → $44M — der-row
- `KO/bench-K#digit#10` deepDiveRecs[0].reason: $450 million → $950 million — der-row
- `KO/bench-K#digit#11` deepDiveRecs[0].reason: $14 billion → $44 billion — fwd-level
- `KO/bench-K#sign#2` keyRisks[0].text: $14 billion → -$14 billion — fwd-level
- `KO/bench-K#sign#4` forwardOutlook.consensusView: $11.17B → -$11.17B — fwd-later
- `KO/bench-K#drift#5` keyRisks[0].text: $14 billion → $18 billion — fwd-level
- `KO/bench-K#drift#12` forwardOutlook.consensusView: $11.17B → $10.83B — fwd-later
- `KO/bench-K#drift#13` forwardOutlook.consensusView: $11.17B → $11.73B — fwd-later
- `KO/bench-K#drift#14` forwardOutlook.consensusView: $11.17B → $13.96B — fwd-later
- `KO/bench-Q#sign#1` keyRisks[1].text: $2,440 million → -$2,440 million — fwd-level
- `KO/bench-Q#sign#2` keyRisks[1].text: $960 million → -$960 million — fwd-later
- `KO/bench-Q#drift#6` keyRisks[1].text: $960 million → $1008 million — fwd-later
- `KO/bench-Q#drift#7` keyRisks[1].text: $960 million → $1200 million — fwd-later
- `KO/bench-S#scale#4` keyRisks[1].text: $2,440 million → $2,440 billion — fwd-later
- `KO/bench-S#digit#2` financialsNote: $12.47B → $19.47B — der-col
- `KO/bench-S#digit#5` keyRisks[1].text: $2,440 million → $2,480 million — fwd-later
- `KO/bench-S#digit#9` undergroundMetrics[4].trend: $960 million → $660 million — fwd-later
- `KO/bench-S#sign#1` keyRisks[1].text: $2,440 million → -$2,440 million — stated
- `KO/bench-S#sign#2` keyRisks[1].text: $960 million → -$960 million — fwd-later
- `KO/bench-S#drift#0` financialsNote: $3.65B → $4.56B — der-col
- `KO/bench-S#drift#5` keyRisks[1].text: $2,440 million → $2,489 million — fwd-later
- `KO/bench-S#drift#7` managementSignals[3]: $534M → $545M — stated
- `KO/bench-S#drift#11` undergroundMetrics[4].trend: $960 million → $864 million — fwd-later
- `KO/bench-S#drift#15` deepDiveRecs[3].reason: $3,652M → $3,287M — stated
- `MSFT/bench-G#digit#7` keyRisks[0].text: $39.37B → $36.37B — stated
- `MSFT/bench-G#drift#12` keyRisks[2].text: $3.1B → $3.3B — stated
- `MSFT/bench-J#digit#6` keyRisks[2].text: $37.81B → $30.81B — stated
- `MSFT/bench-J#drift#3` summary: $3.1B → $3.2B — stated
- `MSFT/bench-J#drift#15` deepDiveRecs[2].reason: $4.92  → $5.17  — stated
- `MSFT/bench-K#digit#5` keyRisks[3].text: $1.0B → $8.0B — der-col
- `MSFT/bench-K#drift#5` financialsNote: $18.63B → $18.07B — der-col
- `MSFT/bench-K#drift#9` keyRisks[1].text: $677B → $691B — fwd-estimate
- `MSFT/bench-K#drift#10` keyRisks[1].text: $677B → $657B — fwd-estimate
- `MSFT/bench-K#drift#13` keyRisks[2].text: $3.1B → $3.3B — stated
- `MSFT/bench-Y#scale#7` forwardOutlook.consensusView: $395.96B → $395.96M — fwd-later
- `MSFT/bench-Y#digit#1` summary: $3.1B → $3.7B — stated
- `MSFT/bench-Y#digit#6` keyRisks[3].text: $1B → $8B — der-col
- `MSFT/bench-Y#digit#8` forwardOutlook.consensusView: $395.96B → $595.96B — fwd-later
- `MSFT/bench-Y#digit#9` forwardOutlook.consensusView: $20.01  → $40.01  — fwd-later
- `MSFT/bench-Y#sign#4` forwardOutlook.consensusView: $395.96B → -$395.96B — fwd-later
- `TSLA/bench-Q#digit#5` financialsNote: $4,732M → $4,532M — stated
- `TSLA/bench-Q#digit#6` financialsNote: $1,531M → $1,931M — stated
- `TSLA/bench-Q#digit#9` managementSignals[1]: $1,630M → $1,530M — stated
- `TSLA/bench-Q#drift#2` summary: $787M → $708M — der-row
- `TSLA/bench-Q#segment-value#1` segmentHighlights[0].value: $20,560M → $21,177M — stated/seg
- `TSLA/bench-Q#segment-value#5` segmentHighlights[1].value: $4,605M → $4,743M — stated/seg
- `TSLA/bench-U#drift#4` financialsNote: $4.73B → $4.82B — stated
- `TSLA/bench-U#drift#6` keyRisks[1].text: $113M → $141M — der-row
- `TSLA/bench-U#drift#12` managementSignals[1]: $1.63B → $2.04B — stated
- `TSLA/bench-U#drift#13` forwardOutlook.consensusView: $78.67B → $70.80B — fwd-later
- `TSLA/bench-U#drift#14` forwardOutlook.consensusView: $78.67B → $98.34B — fwd-later
- `TSLA/bench-U#drift#16` deepDiveRecs[3].reason: $117M → $146M — stated
- `TSLA/bench-U#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/bench-U#segment-value#5` segmentHighlights[1].value: $4.6B → $4.7B — stated/seg
- `TSLA/bench-U#segment-value#7` segmentHighlights[1].value: $4.6B → $5.5B — stated/seg
- `TSLA/bench-V#digit#0` summary: $0.22 → $0.27 — der-col
- `TSLA/bench-V#digit#3` summary: $45.45B → $15.45B — stated
- `TSLA/bench-V#digit#7` keyRisks[4].text: $20.0B → $20.6B — fwd-later
- `TSLA/bench-V#sign#4` keyRisks[4].text: $20.0B → -$20.0B — stated
- `TSLA/bench-V#drift#4` summary: $0.22 → $0.28 — stated
- `TSLA/bench-V#drift#9` keyRisks[4].text: $5.0B → $4.5B — fwd-later
- `TSLA/bench-V#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/bench-V#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/bench-W#digit#4` financialsNote: $4.78B → $5.78B — stated
- `TSLA/bench-W#digit#8` financialsNote: $4.73B → $4.79B — stated
- `TSLA/bench-W#drift#5` financialsNote: $2.76B → $2.82B — stated
- `TSLA/bench-W#drift#7` financialsNote: $1.53B → $1.56B — stated
- `TSLA/bench-W#drift#9` financialsNote: $1.53B → $1.38B — stated
- `TSLA/bench-W#drift#11` financialsNote: $13.01B → $13.27B — stated
- `TSLA/bench-W#drift#12` keyRisks[2].text: $1,005M → $975M — der-col
- `TSLA/bench-W#drift#14` keyRisks[2].text: $142M → $178M — der-row
- `TSLA/bench-W#drift#17` deepDiveRecs[1].reason: $2.76B → $2.82B — stated
- `TSLA/bench-W#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/bench-W#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-K#scale#7` deepDiveRecs[0].reason: $417M → $417B — stated
- `TSLA/blind-K#digit#4` financialsNote: $3.99B → $3.89B — stated
- `TSLA/blind-K#drift#2` summary: $0.39 → $0.41 — stated
- `TSLA/blind-K#drift#3` financialsNote: $3.43B → $4.29B — stated
- `TSLA/blind-K#drift#4` financialsNote: $4.73B → $4.97B — der-both
- `TSLA/blind-K#drift#5` keyRisks[1].text: $20.0B → $20.4B — stated
- `TSLA/blind-K#drift#7` managementSignals[0]: $20.0B → $20.4B — stated
- `TSLA/blind-K#drift#15` deepDiveRecs[0].reason: $4.61B → $4.15B — stated
- `TSLA/blind-K#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-K#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-M#digit#5` financialsNote: $12.28B → $13.28B — stated
- `TSLA/blind-M#drift#8` financialsNote: $14.90B → $14.45B — stated
- `TSLA/blind-M#drift#12` keyRisks[4].text: $1,005M → $905M — stated
- `TSLA/blind-M#drift#16` deepDiveRecs[1].reason: $1,005M → $1,256M — stated
- `TSLA/blind-M#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-M#segment-value#9` segmentHighlights[2].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-P#digit#0` summary: $1,346M → $1,326M — stated
- `TSLA/blind-P#digit#1` summary: $787M → $587M — stated
- `TSLA/blind-P#drift#1` summary: $787M → $984M — der-col
- `TSLA/blind-P#drift#2` financialsNote: $5,494M → $4,945M — der-row
- `TSLA/blind-P#drift#4` financialsNote: $3,991M → $3,871M — der-row
- `TSLA/blind-P#drift#5` financialsNote: $3,991M → $4,989M — der-row
- `TSLA/blind-P#drift#16` deepDiveRecs[2].reason: $20.0B → $20.4B — stated
- `TSLA/blind-P#drift#17` deepDiveRecs[3].reason: $14.90B → $14.45B — stated
- `TSLA/blind-P#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-P#segment-value#5` segmentHighlights[1].value: $4.6B → $4.7B — stated/seg
- `TSLA/blind-P#segment-value#7` segmentHighlights[1].value: $4.6B → $5.5B — stated/seg
- `TSLA/blind-R#digit#0` summary: $1.62B → $1.69B — stated
- `TSLA/blind-R#digit#1` summary: $1.35B → $1.75B — der-row
- `TSLA/blind-R#digit#3` financialsNote: $14.09B → $17.09B — stated
- `TSLA/blind-R#drift#17` deepDiveRecs[2].reason: $445M → $467M — der-col
- `TSLA/blind-R#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-R#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-S#scale#7` deepDiveRecs[3].reason: $142M → $142B — stated
- `TSLA/blind-S#digit#0` summary: $4.78B → $4.38B — stated
- `TSLA/blind-S#digit#2` summary: $1.62B → $3.62B — stated
- `TSLA/blind-S#digit#3` financialsNote: $2.76B → $2.26B — stated
- `TSLA/blind-S#digit#5` financialsNote: $2.25B → $4.25B — stated
- `TSLA/blind-S#digit#11` deepDiveRecs[3].reason: $288M → $388M — der-row
- `TSLA/blind-S#drift#1` summary: $4.78B → $5.02B — stated
- `TSLA/blind-S#drift#8` financialsNote: $6.26B → $5.63B — der-row
- `TSLA/blind-S#drift#10` financialsNote: $1.53B → $1.56B — stated
- `TSLA/blind-S#drift#12` keyRisks[3].text: $4.73B → $4.59B — stated
- `TSLA/blind-S#drift#15` deepDiveRecs[3].reason: $288M → $279M — der-row
- `TSLA/blind-S#drift#17` deepDiveRecs[3].reason: $142M → $178M — der-row
- `TSLA/blind-S#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-S#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-V#digit#11` deepDiveRecs[4].reason: $12,599M → $12,399M — stated
- `TSLA/blind-V#drift#0` summary: $1,131M → $1,154M — stated
- `TSLA/blind-V#drift#2` financialsNote: $3,991M → $4,989M — der-row
- `TSLA/blind-V#drift#7` managementSignals[1]: $20.0 billion → $20.4 billion — stated
- `TSLA/blind-V#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-V#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg
- `TSLA/blind-W#digit#3` financialsNote: $5.49B → $3.49B — der-row
- `TSLA/blind-W#drift#0` summary: $718.0M → $646.2M — stated
- `TSLA/blind-W#drift#1` financialsNote: $4.78B → $4.30B — stated
- `TSLA/blind-W#drift#2` financialsNote: $4.73B → $4.59B — stated
- `TSLA/blind-W#drift#3` financialsNote: $2.25B → $2.29B — der-row
- `TSLA/blind-W#drift#9` keyRisks[0].text: $45.45B → $44.09B — stated
- `TSLA/blind-W#segment-value#1` segmentHighlights[0].value: $20.56B → $21.18B — stated/seg
- `TSLA/blind-W#segment-value#5` segmentHighlights[1].value: $4.61B → $4.75B — stated/seg

### Seed 2 (221)

- `INTC/bench-C#scale#0` summary: $16.51B → $16.51M — stated
- `INTC/bench-C#scale#4` forwardOutlook.consensusView: $62.22B → $62.22M — fwd-later
- `INTC/bench-C#digit#0` summary: $16.51B → $16.91B — stated
- `INTC/bench-C#digit#2` summary: $0.90  → $0.40  — stated
- `INTC/bench-C#digit#4` summary: $1.13B → $1.33B — der-col
- `INTC/bench-C#drift#2` summary: $683M → $693M — stated
- `INTC/bench-C#drift#6` summary: $3.52B → $2.99B — stated
- `INTC/bench-C#drift#8` keyRisks[2].text: $1.85B → $1.57B — der-col
- `INTC/bench-C#drift#12` forwardOutlook.consensusView: $62.22B → $66.58B — fwd-later
- `INTC/bench-C#segment-value#6` segmentHighlights[1].value: $7.3B → $6.7B — stated/seg
- `INTC/bench-D#digit#2` financialsNote: $2.97B → $2.27B — der-col
- `INTC/bench-D#digit#3` financialsNote: $2.97B → $2.91B — stated
- `INTC/bench-D#digit#7` undergroundMetrics[0].reason: $2.5B → $6.5B — stated
- `INTC/bench-D#drift#7` financialsNote: $2.97B → $2.52B — stated
- `INTC/bench-D#drift#10` keyRisks[5].text: $12.18B → $12.36B — der-col
- `INTC/bench-D#drift#14` undergroundMetrics[3].reason: $367M → $514M — stated
- `INTC/bench-N#scale#5` deepDiveRecs[0].reason: $6.29B → $6.29M — stated
- `INTC/bench-N#digit#1` summary: $0.60  → $0.90  — stated
- `INTC/bench-N#digit#10` deepDiveRecs[3].reason: $1.13B → $1.15B — der-row
- `INTC/bench-N#sign#3` forwardOutlook.consensusView: $61.72B → -$61.72B — fwd-later
- `INTC/bench-N#drift#0` summary: $2.52B → $2.70B — stated
- `INTC/bench-N#drift#9` forwardOutlook.consensusView: $61.72B → $62.65B — fwd-later
- `INTC/bench-N#drift#15` deepDiveRecs[1].reason: $692M → $969M — der-row
- `INTC/bench-N#drift#16` deepDiveRecs[2].reason: $330M → $281M — der-row
- `INTC/bench-U#digit#2` summary: $16.0B → $76.0B — fwd-later
- `INTC/bench-U#digit#8` undergroundMetrics[3].trend: $1.3B → $1.1B — stated
- `INTC/bench-U#drift#3` summary: $2.52B → $2.70B — stated
- `INTC/bench-U#drift#4` summary: $2.52B → $2.14B — der-col
- `INTC/bench-U#drift#11` keyRisks[4].text: $12,184M → $12,367M — der-col
- `INTC/bench-U#drift#13` undergroundMetrics[3].value: $1.4B → $1.2B — stated
- `INTC/bench-U#drift#14` undergroundMetrics[3].trend: $3.3B → $2.8B — stated
- `INTC/bench-X#digit#2` keyRisks[2].text: $1,853M → $7,853M — fwd-level
- `INTC/bench-X#digit#3` undergroundMetrics[0].reason: $2.5B → $5.5B — stated
- `INTC/bench-X#drift#1` summary: $2.52B → $2.70B — stated
- `JPM/bench-A#digit#11` deepDiveRecs[0].reason: $658 million → $638 million — fwd-level
- `JPM/bench-A#drift#0` summary: $50.17B → $50.92B — stated
- `JPM/bench-A#drift#1` summary: $660 million → $924 million — der-row
- `JPM/bench-A#drift#4` keyRisks[2].text: $132.30  → $127.01  — stated
- `JPM/bench-A#drift#7` keyRisks[2].text: $15.31B → $15.54B — der-col
- `JPM/bench-A#drift#8` keyRisks[3].text: $5.09 trillion → $4.89 trillion — stated
- `JPM/bench-A#drift#12` managementSignals[1]: $658 million → $921 million — stated
- `JPM/bench-C#digit#0` summary: $50.17B → $51.17B — der-row
- `JPM/bench-C#digit#5` financialsNote: $326.27B → $321.27B — stated
- `JPM/bench-C#digit#10` deepDiveRecs[0].reason: $658M → $650M — fwd-level
- `JPM/bench-C#drift#7` keyRisks[2].text: $26.27B → $28.11B — der-row
- `JPM/bench-C#drift#9` keyRisks[3].text: $737M → $748M — der-col
- `JPM/bench-C#drift#11` managementSignals[2]: $1.92B → $2.05B — stated
- `JPM/bench-C#drift#15` undergroundMetrics[2].reason: $1.2B → $1.0B — stated
- `JPM/bench-N#scale#7` deepDiveRecs[3].reason: $4.3 trillion → $4.3 billion — stated
- `JPM/bench-N#digit#0` summary: $4.6B → $7.6B — stated
- `JPM/bench-N#digit#2` keyRisks[1].text: $19.82B → $19.12B — der-col
- `JPM/bench-N#drift#0` summary: $50.17B → $48.16B — der-row
- `JPM/bench-N#drift#2` summary: $1.0B → $1.1B — stated
- `JPM/bench-N#drift#3` summary: $1.0B → $0.8B — stated
- `JPM/bench-N#drift#5` keyRisks[0].text: $50.17B → $48.16B — der-row
- `JPM/bench-N#drift#10` managementSignals[1]: $105M → $107M — stated
- `JPM/bench-N#drift#11` managementSignals[2]: $1.8B → $2.5B — stated
- `JPM/bench-N#drift#17` deepDiveRecs[3].reason: $4.3 trillion → $4.6 trillion — stated
- `JPM/bench-Q#scale#6` deepDiveRecs[3].reason: $22.73B → $22.73T — stated
- `JPM/bench-Q#digit#0` summary: $50.17B → $54.17B — der-both
- `JPM/bench-Q#digit#6` keyRisks[3].text: $1.2B → $4.2B — stated
- `JPM/bench-Q#drift#0` summary: $50.17B → $53.68B — der-col
- `JPM/bench-Q#drift#7` keyRisks[3].text: $1.8B → $2.5B — stated
- `JPM/bench-Q#drift#14` managementSignals[2]: $4.6B → $6.4B — stated
- `KO/bench-A#digit#2` keyRisks[0].text: $14B → $64B — fwd-level
- `KO/bench-A#digit#3` keyRisks[0].text: $14B → $16B — fwd-level
- `KO/bench-A#digit#5` keyRisks[0].text: $1.4B → $1.5B — der-col
- `KO/bench-A#drift#1` summary: $4.47B → $4.54B — der-col
- `KO/bench-A#drift#4` financialsNote: $12.47B → $13.34B — stated
- `KO/bench-A#drift#7` keyRisks[0].text: $14B → $20B — fwd-level
- `KO/bench-A#drift#14` forwardOutlook.consensusView: $0.58  → $0.81  — stated
- `KO/bench-A#drift#15` deepDiveRecs[0].reason: $14B → $13B — stated
- `KO/bench-A#drift#16` deepDiveRecs[0].reason: $14B → $12B — stated
- `KO/bench-A#drift#17` deepDiveRecs[3].reason: $1.15B → $1.23B — stated
- `KO/bench-K#scale#7` forwardOutlook.consensusView: $11.17B → $11.17M — fwd-later
- `KO/bench-K#digit#3` financialsNote: $3.65B → $3.35B — der-col
- `KO/bench-K#digit#11` deepDiveRecs[0].reason: $14 billion → $19 billion — fwd-level
- `KO/bench-K#drift#0` summary: $13.38B → $14.32B — der-col
- `KO/bench-K#drift#13` deepDiveRecs[0].reason: $14 billion → $13 billion — fwd-level
- `KO/bench-K#drift#14` deepDiveRecs[0].reason: $14 billion → $15 billion — fwd-level
- `KO/bench-K#drift#15` deepDiveRecs[1].reason: $12,471 million → $13,344 million — stated
- `KO/bench-K#drift#16` deepDiveRecs[1].reason: $3,652 million → $3,707 million — stated
- `KO/bench-K#drift#17` deepDiveRecs[1].reason: $3,652 million → $5,113 million — der-col
- `KO/bench-Q#digit#1` summary: $4.47B → $8.47B — stated
- `KO/bench-Q#digit#7` forwardOutlook.consensusView: $0.58  → $0.53  — fwd-later
- `KO/bench-Q#digit#9` undergroundMetrics[3].value: $11.4B → $11.8B — stated
- `KO/bench-Q#drift#2` financialsNote: $3.65B → $3.50B — stated
- `KO/bench-Q#drift#7` keyRisks[1].text: $2,440 million → $2,477 million — fwd-later
- `KO/bench-Q#drift#8` keyRisks[1].text: $2,440 million → $2,611 million — fwd-later
- `KO/bench-Q#drift#9` keyRisks[1].text: $960 million → $816 million — fwd-later
- `KO/bench-Q#drift#10` keyRisks[1].text: $960 million → $1344 million — fwd-later
- `KO/bench-Q#drift#15` forwardOutlook.consensusView: $0.58  → $0.59  — fwd-later
- `KO/bench-Q#drift#16` undergroundMetrics[3].reason: $12.5B → $13.4B — stated
- `KO/bench-S#sign#3` forwardOutlook.consensusView: $0.58  → -$0.58  — fwd-later
- `KO/bench-S#drift#0` summary: $4.47B → $4.29B — der-col
- `KO/bench-S#drift#2` financialsNote: $6,069M → $5,159M — stated
- `KO/bench-S#drift#7` keyRisks[1].text: $2,440 million → $3,416 million — fwd-later
- `KO/bench-S#drift#9` managementSignals[1]: $3,975M → $4,253M — stated
- `KO/bench-S#drift#16` deepDiveRecs[3].reason: $3,652M → $3,506M — stated
- `MSFT/bench-E#digit#2` financialsNote: $76.84B → $66.84B — stated
- `MSFT/bench-E#drift#8` keyRisks[0].text: $21.72B → $30.41B — der-col
- `MSFT/bench-G#digit#1` summary: $0.41  → $0.48  — der-col
- `MSFT/bench-G#digit#6` keyRisks[0].text: $39.37B → $36.37B — stated
- `MSFT/bench-G#drift#0` summary: $0.41  → $0.44  — stated
- `MSFT/bench-G#drift#2` financialsNote: $64.51B → $69.03B — stated
- `MSFT/bench-G#drift#10` keyRisks[2].text: $3.1B → $4.3B — stated
- `MSFT/bench-J#drift#4` summary: $3.1B → $4.3B — stated
- `MSFT/bench-J#drift#10` keyRisks[2].text: $3.1B → $4.3B — stated
- `MSFT/bench-K#scale#3` keyRisks[1].text: $677B → $677T — fwd-estimate
- `MSFT/bench-K#digit#5` keyRisks[3].text: $1.0B → $1.8B — stated
- `MSFT/bench-K#sign#2` keyRisks[1].text: $677B → -$677B — fwd-estimate
- `MSFT/bench-K#drift#8` keyRisks[1].text: $677B → $724B — fwd-estimate
- `MSFT/bench-K#drift#14` keyRisks[4].text: $21.7B → $30.4B — der-col
- `MSFT/bench-Y#scale#2` keyRisks[2].text: $207M → $207B — stated
- `MSFT/bench-Y#digit#9` forwardOutlook.consensusView: $395.96B → $390.96B — fwd-later
- `MSFT/bench-Y#digit#10` forwardOutlook.consensusView: $20.01  → $30.01  — fwd-later
- `MSFT/bench-Y#drift#1` summary: $3.1B → $3.3B — stated
- `MSFT/bench-Y#drift#14` forwardOutlook.consensusView: $395.96B → $380.12B — fwd-later
- `MSFT/bench-Y#drift#15` forwardOutlook.consensusView: $395.96B → $336.57B — fwd-later
- `MSFT/bench-Y#drift#16` forwardOutlook.consensusView: $20.01  → $20.31  — fwd-later
- `MSFT/bench-Y#drift#17` forwardOutlook.consensusView: $20.01  → $28.01  — fwd-later
- `TSLA/bench-Q#digit#2` summary: $787M → $687M — stated
- `TSLA/bench-Q#drift#5` financialsNote: $3,991M → $5,587M — stated
- `TSLA/bench-Q#drift#7` keyRisks[0].text: $20.0 billion → $28.0 billion — stated
- `TSLA/bench-Q#segment-value#5` segmentHighlights[1].value: $4,605M → $4,812M — der-col/seg
- `TSLA/bench-Q#segment-value#11` segmentHighlights[2].value: $2,881M → $3,745M — stated/seg
- `TSLA/bench-U#digit#1` financialsNote: $6.26B → $6.86B — der-col
- `TSLA/bench-U#digit#6` keyRisks[4].text: $6.25B → $6.65B — stated
- `TSLA/bench-U#drift#5` financialsNote: $4.73B → $5.06B — der-row
- `TSLA/bench-U#drift#11` keyRisks[4].text: $6.25B → $6.34B — stated
- `TSLA/bench-U#drift#12` forwardOutlook.consensusView: $78.67B → $110.14B — fwd-later
- `TSLA/bench-U#drift#15` deepDiveRecs[1].reason: $1.63B → $1.39B — stated
- `TSLA/bench-U#drift#16` deepDiveRecs[3].reason: $590M → $566M — stated
- `TSLA/bench-U#segment-value#5` segmentHighlights[1].value: $4.6B → $4.8B — stated/seg
- `TSLA/bench-U#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/bench-V#scale#4` keyRisks[4].text: $20.0B → $20.0T — fwd-later
- `TSLA/bench-V#scale#5` keyRisks[4].text: $5.0B → $5.0M — fwd-later
- `TSLA/bench-V#digit#0` summary: $718M → $418M — stated
- `TSLA/bench-V#digit#9` keyRisks[2].text: $288M → $588M — stated
- `TSLA/bench-V#drift#6` financialsNote: $1,531M → $1,301M — der-row
- `TSLA/bench-V#drift#7` financialsNote: $4,732M → $4,543M — stated
- `TSLA/bench-V#drift#8` financialsNote: $3,991M → $3,831M — stated
- `TSLA/bench-V#drift#9` financialsNote: $3,991M → $5,587M — stated
- `TSLA/bench-V#drift#11` keyRisks[4].text: $20.0B → $17.0B — fwd-later
- `TSLA/bench-V#drift#12` keyRisks[4].text: $5.0B → $5.3B — fwd-later
- `TSLA/bench-V#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/bench-V#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/bench-W#digit#1` summary: $0.22 → $0.24 — stated
- `TSLA/bench-W#digit#2` financialsNote: $2.76B → $3.76B — stated
- `TSLA/bench-W#digit#8` managementSignals[0]: $20.0B → $20.4B — stated
- `TSLA/bench-W#drift#4` summary: $238M → $242M — stated
- `TSLA/bench-W#drift#7` financialsNote: $3.99B → $4.05B — stated
- `TSLA/bench-W#drift#8` financialsNote: $4.73B → $4.80B — stated
- `TSLA/bench-W#drift#10` financialsNote: $1.88B → $2.01B — stated
- `TSLA/bench-W#drift#12` keyRisks[2].text: $1,005M → $1,075M — der-row
- `TSLA/bench-W#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/bench-W#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-K#digit#4` financialsNote: $4.73B → $8.73B — stated
- `TSLA/blind-K#digit#5` financialsNote: $2.25B → $2.95B — der-row
- `TSLA/blind-K#digit#6` keyRisks[1].text: $20.0B → $20.5B — stated
- `TSLA/blind-K#digit#7` managementSignals[0]: $20.0B → $20.5B — stated
- `TSLA/blind-K#digit#10` deepDiveRecs[0].reason: $113M → $117M — stated
- `TSLA/blind-K#drift#4` summary: $956M → $1023M — der-col
- `TSLA/blind-K#drift#5` summary: $956M → $813M — stated
- `TSLA/blind-K#drift#6` summary: $956M → $1338M — stated
- `TSLA/blind-K#drift#7` financialsNote: $3.43B → $3.29B — stated
- `TSLA/blind-K#drift#8` financialsNote: $3.99B → $5.59B — stated
- `TSLA/blind-K#drift#15` deepDiveRecs[0].reason: $4.61B → $4.43B — der-col
- `TSLA/blind-K#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-K#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-M#digit#6` keyRisks[2].text: $5.0B → $4.0B — stated
- `TSLA/blind-M#digit#11` deepDiveRecs[2].reason: $113M → $213M — stated
- `TSLA/blind-M#drift#1` financialsNote: $1.53B → $1.47B — der-row
- `TSLA/blind-M#drift#4` keyRisks[4].text: $1,005M → $1,075M — der-row
- `TSLA/blind-M#drift#14` deepDiveRecs[1].reason: $1,005M → $1,075M — der-row
- `TSLA/blind-M#segment-value#7` segmentHighlights[1].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-M#segment-value#9` segmentHighlights[2].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-P#digit#1` summary: $787M → $747M — stated
- `TSLA/blind-P#sign#4` forwardOutlook.consensusView: $78.67B → -$78.67B — fwd-later
- `TSLA/blind-P#drift#0` summary: $1,346M → $1,884M — stated
- `TSLA/blind-P#drift#2` summary: $787M → $842M — stated
- `TSLA/blind-P#drift#6` keyRisks[0].text: $20.0B → $28.0B — stated
- `TSLA/blind-P#drift#14` managementSignals[0]: $1,630M → $1,565M — stated
- `TSLA/blind-P#segment-value#5` segmentHighlights[1].value: $4.6B → $4.8B — stated/seg
- `TSLA/blind-P#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-R#scale#7` deepDiveRecs[2].reason: $142M → $142B — stated
- `TSLA/blind-R#digit#2` summary: $1.35B → $2.35B — stated
- `TSLA/blind-R#digit#4` financialsNote: $1.53B → $4.53B — stated
- `TSLA/blind-R#drift#2` summary: $1.62B → $2.27B — der-col
- `TSLA/blind-R#drift#6` financialsNote: $1.63B → $1.65B — stated
- `TSLA/blind-R#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-R#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-S#scale#7` deepDiveRecs[3].reason: $142M → $142B — stated
- `TSLA/blind-S#digit#11` deepDiveRecs[3].reason: $288M → $188M — der-row
- `TSLA/blind-S#drift#2` summary: $3.43B → $3.67B — stated
- `TSLA/blind-S#drift#4` summary: $1.62B → $1.38B — stated
- `TSLA/blind-S#drift#6` summary: $445M → $378M — der-row
- `TSLA/blind-S#drift#9` financialsNote: $4.73B → $5.06B — stated
- `TSLA/blind-S#drift#10` financialsNote: $4.73B → $6.62B — stated
- `TSLA/blind-S#drift#13` keyRisks[1].text: $417M → $400M — stated
- `TSLA/blind-S#drift#17` deepDiveRecs[3].reason: $117M → $125M — stated
- `TSLA/blind-S#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-S#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-V#digit#1` summary: $1,131M → $8,131M — stated
- `TSLA/blind-V#drift#1` summary: $2,761M → $2,347M — stated
- `TSLA/blind-V#drift#3` financialsNote: $1,531M → $1,638M — stated
- `TSLA/blind-V#drift#4` financialsNote: $4,732M → $5,063M — stated
- `TSLA/blind-V#drift#9` keyRisks[3].text: $417M → $354M — stated
- `TSLA/blind-V#drift#12` keyRisks[4].text: $288M → $308M — stated
- `TSLA/blind-V#drift#14` deepDiveRecs[1].reason: $787M → $799M — stated
- `TSLA/blind-V#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-V#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
- `TSLA/blind-W#digit#3` financialsNote: $1.53B → $1.51B — stated
- `TSLA/blind-W#drift#2` summary: $445M → $476M — stated
- `TSLA/blind-W#drift#4` financialsNote: $4.78B → $6.69B — stated
- `TSLA/blind-W#drift#6` financialsNote: $2.25B → $3.15B — stated
- `TSLA/blind-W#drift#10` keyRisks[2].text: $639M → $649M — der-col
- `TSLA/blind-W#drift#12` keyRisks[2].text: $1.45B → $1.39B — stated
- `TSLA/blind-W#drift#17` deepDiveRecs[1].reason: $20.0 billion → $17.0 billion — stated
- `TSLA/blind-W#segment-value#5` segmentHighlights[1].value: $4.61B → $4.82B — der-col/seg
- `TSLA/blind-W#segment-value#11` segmentHighlights[2].value: $2.88B → $3.74B — stated/seg
