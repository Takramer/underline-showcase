# Dunning — the failed-renewal experience

> Written 2026-08-20 (Fable 5, job F-2 from `Baseplate/TASK_ROUTING.md`).
> **Approved by Thomas 2026-08-20 and implemented the same day**, with one
> directed change: a lapsed subscriber's briefs keep their full view for 21
> days after the lapse, then gate to the free view (they were previously going
> to stay fully theirs). Copy below is what ships.

## What happens today

A quarterly renewal fails → Stripe retries on its own schedule → the webhook
writes `status: past_due` → `isPro()` (`lib/subscription.js`) returns false →
the person drops to Free instantly, silently. No email, no notice, no grace.
They find out when a brief they expected is gated. The billing page already
shows the real status and a working "Manage billing" portal link
(`api/billing.js` GET, `BillingView.jsx:71`), so the repair path exists — the
person is just never pointed at it.

## The design

Four decisions, smallest workable version of each.

### 1. Events — use what is already wired

No new webhook events. `customer.subscription.updated` already delivers every
status change (`past_due`, `unpaid`, `canceled`) with the out-of-order guard.
We ignore `invoice.payment_failed` — it adds granularity (attempt count) that
this design never displays.

**Stripe dashboard settings that ARE the retry policy** (Thomas, one sitting):
Settings → Billing → Revenue recovery: Smart Retries on, retry window ~3
weeks, and on final failure **mark the subscription `unpaid`** (not canceled —
canceled requires a new checkout; unpaid recovers in the portal).

### 2. Grace — Pro rides through `past_due`

The grace period is Stripe's retry window (~3 weeks), not a number we invent
or track. One code change when approved:

```js
export function isPro(sub) {
  // past_due: renewal failed, Stripe is retrying. A card that expired should
  // not gate a paying user mid-repair. Drops at unpaid/canceled.
  return !!sub && ['active', 'trialing', 'past_due'].includes(sub.status);
}
```

Why this is affordable: cached briefs cost nothing to serve, and the worst
case — a past_due user maxing the 50-brief cap on fresh generations — is
about $28.50 on Fable 5.2 (`.scratch/blind-q3-2026/bench/RESULTS.md`). The realistic
case is a couple of briefs during a three-week window. The quarterly unit cuts
the other way too: locking someone out over a card blip on a product they use
four times a year reads as punitive.

At `unpaid` or `canceled`, Pro ends. Nothing is deleted.

### 3. In-app — one banner, one place

While `status === 'past_due'`, `BillingView` and the report header show one
line (component reads the billing GET it already calls):

> **Your last payment didn't go through.** Cards expire — it happens. Stripe
> will retry automatically, and Pro stays on while it does. To fix it now,
> update your card in **Manage billing**.

No countdown, no red, no lockout warning. The `warn` style Underline already
uses for informational notes, not the danger style.

If it ends in `unpaid` or `canceled`, and for 21 days after (the legacy-view
window, `lib/subscription.js` → `legacyUntil`):

> **Your Pro subscription has ended.** Briefs you generated keep their full
> view until {date} — after that they show the free view, like any other
> brief. Nothing is deleted, and resubscribing restores full access at any
> time.

Unpaid gets an "Update card" button (portal); canceled gets "Resubscribe"
(plans). After the window the strip disappears — a permanent nag is noise.

### 4. Email — Stripe sends it, we don't

There is no transactional email provider wired up, and this design does not
add one. Stripe has built-in customer emails for exactly this: Settings →
Billing → Subscriptions and emails → **"Send emails when card payments fail"**
and **"Send a link to update card details"** (hosted page, no code). They come
from Stripe's domain, which for a payment problem is arguably more trustworthy
than a one-person brand's. Zero dependency, zero cost, revocable any time.

If Underline later gets a mail provider (the `underline.report` mailbox is
open item 1 in `nextsteps.md` §2), revisit; until then this is the whole email
story, and it is Thomas flipping two toggles.

## What the person keeps at the end

Account, watchlist, history rows and the free tier all remain; nothing is
deleted. **Paid sections gate**: 21 days after the lapse, briefs they generated
show the free view (The Setup stripped, one Hindsight row) — the same view any
free reader gets of a cached brief. Resubscribing ungates them instantly: the
cache always stores the full brief and only the serve-time gate decides. The
gate runs in three places so there is no leak — the cached-brief serve and
fresh generation (`api/generate-report.js`), and the saved-history GET
(`api/reports.js`, whose stored rows hold full briefs from the Pro days).

## Compliance check

No urgency theatre, no countdown, no "act now", no blame. Every string above
fits the compliance floor and both brands' register. Nothing sends mail from
us and nothing charges — Stripe's own retry does what it already does.

## Shipped 2026-08-20 (uncommitted, on `main` locally)

1. `lib/subscription.js` — `isPro` includes `past_due`; `legacyUntil` /
   `hasLegacyAccess` (21 days from the lapse webhook's `event_created`,
   `updated_at` fallback, fails closed with no timestamp). Selfcheck pins all
   of it; both selfchecks pass.
2. `lib/gate.js` — `gateReport` moved here (re-exported from
   `generate-report.js` so the selfcheck pin holds) so `api/reports.js` can
   gate history without importing the generation module.
3. Gate sites: cached serve + fresh generation use `isPro || hasLegacyAccess`
   for the VIEW; quota buckets still use plain `isPro`. History GET gates too.
4. `api/billing.js` GET returns `legacyUntil` (display only — the server gate
   never trusts it).
5. `src/components/DunningNotice.jsx` rendered at the top of `<main>`: past_due
   copy + Manage billing; lapsed-window copy + Update card / Resubscribe.
   `ReportView` gets `isPro || legacyView` so the served full brief renders.

**Still Thomas's, before this goes live:**
1. The two dashboard toggles — Revenue recovery: Smart Retries on, final
   failure → mark `unpaid` (not canceled); Emails: "send when card payments
   fail" + "send a link to update card details".
2. One test-mode rehearsal with Stripe's `4000 0000 0000 0341` failing card.
