// Everything that reads or writes the `subscriptions` table.
//
// The table is service-role only (RLS on, no policies, grants revoked from
// anon/authenticated), and it is written from three places: the Stripe webhook, the
// reconciliation below for when that webhook never arrived, and account
// deletion. The first two go through writeSubscription() so the row shape is
// defined once.

import { getServiceClient } from './supabase.js';
import { DAY } from './quarters.js';

// Stripe search interpolates this into a query string. Anything else is rejected
// before that string is built.
export function isUuid(v) {
  return typeof v === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

// Stamp stored for a reconciliation write. At least the Stripe object's created
// time, and never below an event_created already on the row — equal still
// writes, so the live object can land without moving the cursor backwards.
export function reconcileStamp(stripeCreated, existingEventCreated, nowSec = Math.floor(Date.now() / 1000)) {
  const created = Number(stripeCreated);
  const base = Number.isFinite(created) && created > 0 ? Math.floor(created) : nowSec;
  const floor = Number(existingEventCreated) > 0 ? Math.floor(Number(existingEventCreated)) : 0;
  return Math.max(floor, base);
}

async function selectSubscription(userId) {
  if (!userId) return { data: null, error: null };
  const supabase = getServiceClient();
  if (!supabase) return { data: null, error: null };
  try {
    const { data, error } = await supabase
      .from('subscriptions')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return { data: null, error };
    return { data: data || null, error: null };
  } catch (err) {
    return { data: null, error: err };
  }
}

function readFailed(error) {
  const err = new Error(error?.message || 'subscription read failed');
  err.subscriptionReadFailed = true;
  return err;
}

// Returns the subscription row for a Supabase user id, or null when there is
// no row. Throws on a failed read — null used to mean both, and reconciliation
// then treated an outage as "no row" and overwrote a good one.
async function getSubscription(userId) {
  const { data, error } = await selectSubscription(userId);
  if (error) throw readFailed(error);
  return data;
}

// Entitlement checks (calendar, a cached brief, the watchlist cap). A failed
// read is not Pro. This does not reconcile and does not upsert.
async function getSubscriptionOrNull(userId) {
  try {
    return await getSubscription(userId);
  } catch (err) {
    if (err?.subscriptionReadFailed) return null;
    throw err;
  }
}

// past_due: the renewal failed and Stripe is retrying (~3 weeks). A card
// that expired should not gate a paying user mid-repair — Pro rides through
// the retry window and drops at unpaid/canceled. See docs/DUNNING.md.
const PRO_STATUSES = ['active', 'trialing', 'past_due'];

export const isPro = (sub) => !!sub && PRO_STATUSES.includes(sub.status);

/** Stripe will never bill this subscription again. */
export const isEnded = (sub) => ['canceled', 'incomplete_expired'].includes(sub?.status);

// ── The legacy-view window ──────────────────────────────────────────────────
// Product decision (Thomas, 2026-08-20): after a subscription ends, briefs the
// person could read in full stay fully viewable for 21 more days, then gate to
// the free view like any other cached brief. Resubscribing (isPro true again)
// unlocks them — nothing is ever deleted, only gated.
//
// Anchored on the lapse EVENT, not current_period_end: with past_due inside
// isPro, Stripe's retry window already runs ~3 weeks past the period end, so
// a period-end anchor would expire this window the day unpaid arrived.
// `event_created` is the envelope timestamp of the webhook that wrote the
// lapsed status. A row that still holds 0 (written before reconciliation
// stored a real timestamp) falls back to `updated_at`.
export const LEGACY_DAYS = 21;

// ISO date the full view ends, or null (not lapsed / window already over /
// no usable timestamp). Null means "no banner and no legacy access".
export function legacyUntil(sub, now = Date.now()) {
  if (!sub || !['unpaid', 'canceled'].includes(sub.status)) return null;
  const lapsed = sub.event_created > 0
    ? sub.event_created * 1000
    : Date.parse(sub.updated_at ?? '') || 0;
  if (!lapsed) return null;
  const until = lapsed + LEGACY_DAYS * DAY;
  return until > now ? new Date(until).toISOString() : null;
}

export function hasLegacyAccess(sub, now = Date.now()) {
  return legacyUntil(sub, now) != null;
}

// What a caller may see. `full` is the paid view: Pro, or the legacy window
// after a lapse. The window widens the view only, never the quota. A failed
// read is Free. Anonymous callers pass null.
export async function access(userId) {
  const sub = userId ? await getSubscriptionOrNull(userId) : null;
  const pro = isPro(sub);
  return { sub, pro, full: pro || hasLegacyAccess(sub) };
}

/** User ids of every live Pro subscription, for the watchlist cron. */
export async function proUserIds() {
  const { data, error } = await getServiceClient().from('subscriptions').select('user_id').in('status', PRO_STATUSES);
  if (error) throw readFailed(error);
  return data.map((r) => r.user_id);
}

export async function deleteSubscription(userId) {
  const { error } = await getServiceClient().from('subscriptions').delete().eq('user_id', userId);
  if (error) throw error;
}

// One Stripe client per instance, null when billing is not configured.
// Imported lazily: most requests never touch Stripe.
let _stripe;
export async function stripeClient() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  if (!_stripe) {
    const { default: Stripe } = await import('stripe');
    _stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return _stripe;
}

// The ordering comparison, pulled out so it can be checked without a database.
// Strictly older is stale. Equal is NOT — that is a redelivery of the event
// that already wrote the row, and rewriting the same values is harmless, while
// treating equal as fresh keeps two genuinely simultaneous events from being
// silently dropped. A row written before this column existed reads 0, which is
// older than every real timestamp, so the first guarded event always lands.
export function isStaleEvent(rowCreated, eventCreated) {
  return (rowCreated ?? 0) > eventCreated;
}

// Writes a Stripe subscription object into the table.
//
// `eventCreated` is the **envelope** timestamp of the webhook event that
// carried this object (`event.created`), not anything on the subscription
// itself. Stripe does not guarantee delivery order and retries a failed
// delivery for up to three days, so a `customer.subscription.updated` from
// 10:00 can arrive after the `.deleted` from 10:01 — and an unconditional
// write would un-cancel the subscription, handing out Pro for free until the
// next event happened to correct it. Anything older than the row already holds
// is dropped, which makes a redelivered event a no-op for free.
//
// Reconciliation passes reconcileStamp(), never 0. A 0 still must not replace
// a positive event_created: isStaleEvent(positive, 0) is true, and the SQL
// upsert repeats that comparison so two deliveries that both pass the read
// cannot let the older one land last.
export async function writeSubscription(subscription, eventCreated = 0) {
  const supabase = getServiceClient();
  if (!supabase) throw new Error('Storage not configured.');

  const userId = subscription.metadata?.user_id;
  if (!userId) {
    console.warn('[subscription] no user_id metadata on', subscription.id);
    return false;
  }

  const { data: existing, error: readErr } = await supabase
    .from('subscriptions').select('event_created').eq('user_id', userId).maybeSingle();
  // A failed read must not upsert. null used to look like "no row".
  if (readErr) throw readFailed(readErr);
  if (existing && isStaleEvent(existing.event_created, eventCreated)) {
    console.log(`[subscription] dropped stale event for ${userId}: ${eventCreated} < ${existing.event_created}`);
    return false;
  }

  const item = subscription.items?.data?.[0];
  const periodEnd = item?.current_period_end || subscription.current_period_end;
  const { data, error } = await supabase.rpc('upsert_subscription', {
    p_user_id: userId,
    p_stripe_customer_id: subscription.customer ?? null,
    p_stripe_subscription_id: subscription.id ?? null,
    p_status: subscription.status ?? null,
    // interval_count distinguishes quarterly (month x3) from monthly — without
    // it every quarterly subscription would be recorded as 'monthly'.
    p_plan: item?.price?.recurring?.interval === 'year'
      ? 'yearly'
      : (item?.price?.recurring?.interval_count === 3 ? 'quarterly' : 'monthly'),
    p_cancel_at_period_end: subscription.cancel_at_period_end || false,
    p_current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    p_event_created: eventCreated,
  });
  if (error) throw error;
  return data === true;
}

// Recovers a subscription the webhook never delivered.
//
// If the endpoint is down, misconfigured, or the signing secret is rotated
// while someone is paying, Stripe takes the money and this database learns
// nothing. The user is charged and sits on Free with no way to fix it — and
// worse, clicking "Go Pro" again would open a SECOND checkout, because the
// double-subscription guard in api/billing.js reads the row that was never
// written. So this runs wherever a missing row is about to be believed.
//
// Asks Stripe for a subscription stamped with this user id (billing.js writes
// that metadata at checkout, so every subscription carries it) and writes the
// row the webhook should have. Self-healing on the next page load — no cron,
// no queue, no reconciliation job.
//
// Never throws: this is a recovery path, and a Stripe outage must not take the
// billing page down with it. Returns the recovered row, or null.
//
// ponytail: one search per signed-in free user who opens a billing-aware view.
// Fine at this size. If that call volume ever matters, cache the negative
// result for an hour — a user who has never subscribed is the common case.
async function reconcileSubscription(userId) {
  // Reject before the id is interpolated into Stripe's search query.
  if (!isUuid(userId)) return null;
  const stripe = await stripeClient();
  if (!stripe) return null;
  // Throws on a failed read. Do not search and do not upsert over a row we
  // could not see.
  const prior = await getSubscription(userId);
  if (!getServiceClient()) return null;
  let sub;
  try {
    // Search lags real time by up to a minute, which is irrelevant here: the
    // client already retries for ten seconds after a Stripe return, and this
    // exists for the webhook that failed minutes or days ago.
    const found = await stripe.subscriptions.search({
      query: `metadata['user_id']:'${userId}'`,
      limit: 10,
    });
    // Search returns every status and guarantees no ordering, so a returning
    // subscriber can have an old canceled subscription alongside the live one.
    // Taking data[0] would record the dead one and leave a paying user on Free
    // — the precise bug this function exists to fix. So rank by status, live
    // first, rather than take the first match.
    const RANK = [...PRO_STATUSES, 'unpaid', 'incomplete'];
    // Search is an eventually consistent index: it can still say "active" for
    // a subscription the webhook already recorded as canceled, and the write
    // below would put that stale status back. Rank on each subscription as
    // Stripe holds it now (retrieve is read-after-write), not on the index.
    const rows = await Promise.all((found.data || []).slice(0, 10).map((s) => stripe.subscriptions.retrieve(s.id)));
    sub = rows.slice().sort((a, b) => {
      const ra = RANK.indexOf(a.status);
      const rb = RANK.indexOf(b.status);
      return (ra < 0 ? RANK.length : ra) - (rb < 0 ? RANK.length : rb);
    })[0];
  } catch (err) {
    console.error('[subscription] reconcile failed:', err.message);
    return null;
  }
  if (!sub) return null;
  const stamp = reconcileStamp(sub.created, prior?.event_created);
  console.warn(`[subscription] recovered ${sub.id} for ${userId} — the webhook never landed`);
  await writeSubscription(sub, stamp);
  return await getSubscription(userId);
}

// getSubscription, plus the recovery above when there is no live row: a missed
// webhook on a new checkout leaves a canceled or unpaid row while a live
// subscription keeps billing, and billing would open a second Checkout. Use this
// anywhere a missing or stale row would lead to a decision: granting Pro,
// opening a second checkout, or deleting an account with a live subscription
// behind it. A failed Supabase read throws. It is not "no row".
export async function getSubscriptionReconciled(userId) {
  const row = await getSubscription(userId);
  if (isPro(row)) return row;
  return (await reconcileSubscription(userId)) || row;
}
