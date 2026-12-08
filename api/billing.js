export const config = { maxDuration: 15 };

// Stripe billing for signed-in users only (a subscription must attach to a
// Supabase user, not an anonymous browser).
//   GET  → current plan ({ plan: 'free' } or { plan, status, periodEnd })
//   POST { action: 'checkout', interval: 'quarter'|'year' } → Stripe Checkout URL
//   POST { action: 'portal' } → Stripe billing-portal URL (manage/cancel)

import { endpoint, trustedHosts, publicOrigin } from '../lib/endpoint.js';
import { getUserId } from '../lib/auth.js';
import { getSubscriptionReconciled, isPro, isEnded, legacyUntil, stripeClient } from '../lib/subscription.js';
import { peekRateLimit } from '../lib/ratelimit.js';
import { PRICE, renewalTerms } from '../lib/plans.js';

// ponytail: prices are defined inline (no dashboard Products/Prices to manage).
// Stripe creates a product per checkout; if the dashboard gets cluttered, switch
// to fixed Price IDs in env vars.
// Quarterly, because earnings are quarterly — the billing period now matches the
// thing the user actually buys. Stripe has no 'quarter' interval; a quarter is
// interval:'month' with interval_count:3.
const PRICES = {
  quarter: { unit_amount: PRICE.quarter * 100, recurring: { interval: 'month', interval_count: 3 } },
  year:    { unit_amount: PRICE.year * 100,    recurring: { interval: 'year' } },
};

// Trusted origin for Stripe return/redirect URLs. Host is attacker-controlled,
// so it is only echoed when it matches a host this deployment owns: that keeps
// the user on the origin they started from (the Supabase session is
// per-origin). Anything else gets the configured public origin.
function baseUrl(req) {
  const host = req.headers.host;
  return trustedHosts().includes(host) ? `https://${host}` : publicOrigin();
}

export default endpoint({ name: 'billing', methods: ['GET', 'POST'], fail: 'Billing error' }, async (req, res) => {
  const stripe = await stripeClient();
  if (!stripe) return res.status(503).json({ error: 'Billing not configured.' });

  const userId = await getUserId(req);
  if (!userId) return res.status(401).json({ error: 'Sign in required.' });

  // Reconciled, not a plain read. A missing row is about to decide two things
  // that cost real money: whether this user is Pro, and whether the checkout
  // below is allowed to open. If the webhook never landed, an unreconciled read
  // says "free, no subscription" — so a user who has already paid gets shown a
  // Go Pro button and, on clicking it, a SECOND subscription and a second
  // charge. Recovering the row here closes that.
  // A failed Supabase read throws here and becomes the wrapper's 500, not "free".
  const sub = await getSubscriptionReconciled(userId);

  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    // Any existing subscription (even past_due/canceled) reports its real
    // status so the UI can offer "Manage billing" — otherwise a failed
    // payment would lock the user out of the portal that fixes it.
    //
    // Keyed on the row, not on stripe_customer_id: a comped account (granted
    // directly in the database, no Stripe customer behind it) is genuinely
    // Pro and has to read as Pro. `manageable` is what tells the UI whether
    // there is a Stripe portal to send anyone to.
    // Briefs left this quarter. The bucket has to match the one
    // generate-report.js will actually charge, or the number describes a
    // different allowance than the one being spent: Pro is report_pro keyed
    // on the user id, a signed-in free account is report keyed on the same
    // id. Peeked, never incremented — asking would cost a brief.
    const proNow = isPro(sub);
    const quota = await peekRateLimit(req, proNow ? 'report_pro' : 'report', userId);
    // null means the limiter could not be read. It travels as null so the UI
    // can say "unknown" rather than showing a paying user zero briefs left
    // because Supabase blipped.
    const usage = {
      remaining: quota?.remaining ?? null,
      limit: quota?.limit ?? null,
      used: quota?.used ?? null,
      quotaReset: quota?.reset ?? null,
    };

    if (!sub) return res.json({ plan: 'free', ...usage });
    return res.json({
      plan: proNow ? (sub.plan || 'quarterly') : 'free',
      status: sub.status,
      periodEnd: sub.current_period_end,
      cancelAtPeriodEnd: sub.cancel_at_period_end || false,
      manageable: !!sub.stripe_customer_id,
      // ISO date the lapsed-subscriber full view ends, else null. Drives the
      // dunning banner; the server-side gate does not trust this field.
      legacyUntil: legacyUntil(sub),
      ...usage,
    });
  }

  // A Host header is echoed only when baseUrl() matches it to a host we own:
  // `Host: evil.example` would otherwise turn checkout into an open redirect
  // off a trusted stripe.com page.
  const origin = baseUrl(req);
  const { action, interval } = req.body || {};

  if (action === 'portal') {
    if (!sub?.stripe_customer_id) return res.status(400).json({ error: 'No billing account yet.' });
    const session = await stripe.billingPortal.sessions.create({
      customer: sub.stripe_customer_id,
      return_url: `${origin}/?billing=done`,
    });
    return res.json({ url: session.url });
  }

  if (action === 'checkout') {
    // Block a second Checkout while any live subscription exists — a past_due
    // sub can recover, and two subscriptions would double-charge. Portal is
    // the right tool for fixing payment or resubscribing.
    const live = sub?.status && !isEnded(sub);
    if (live) return res.status(400).json({ error: 'You already have a subscription — manage it from your profile.' });
    const cycle = PRICES[interval] ? interval : 'quarter';
    const price = PRICES[cycle];
    const session = await stripe.checkout.sessions.create({
      // Printed directly above Stripe's Subscribe button, so the renewal
      // terms sit next to the consent and not only in the Terms.
      custom_text: { submit: { message: renewalTerms(cycle) } },
      mode: 'subscription',
      line_items: [{
        quantity: 1,
        price_data: { currency: 'usd', product_data: { name: 'Underline Pro' }, ...price },
      }],
      // Both links back to the Supabase user: client_reference_id on the
      // session, and metadata stamped onto the subscription itself so every
      // later webhook event (renewal, cancel) carries the user id.
      client_reference_id: userId,
      subscription_data: { metadata: { user_id: userId } },
      ...(sub?.stripe_customer_id ? { customer: sub.stripe_customer_id } : {}),
      success_url: `${origin}/?billing=success`,
      cancel_url: `${origin}/?billing=cancelled`,
      allow_promotion_codes: true,

      // ── Sales tax ──────────────────────────────────────────────────────
      // US sales tax on SaaS is live in roughly twenty states, and the
      // liability is the merchant's whether or not the price collected any.
      // Stripe Tax works out the rate from the customer's address; the three
      // settings below are what make that possible, and all three are needed:
      //
      //   automatic_tax          — turns the calculation on.
      //   billing_address_collection — Stripe cannot pick a rate without an
      //     address. Card country alone is not a tax address.
      //   customer_update.address — on a repeat checkout the address has to
      //     be written back to the existing Customer, or renewals bill at the
      //     address from the first purchase forever. Only legal when
      //     `customer` is set, hence the spread.
      //
      // Prices are tax-EXCLUSIVE by default, so $40 becomes $40 + tax rather
      // than $40 inclusive. Change that in the Stripe dashboard, not here.
      //
      // ⚠️ This does nothing until Stripe Tax is enabled and you have
      // registered in each state you owe. Until then Stripe calculates 0%
      // everywhere, which is the current behaviour — so shipping this is
      // safe, and switching it on later needs no code change.
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      ...(sub?.stripe_customer_id ? { customer_update: { address: 'auto', name: 'auto' } } : {}),
    });
    return res.json({ url: session.url });
  }

  return res.status(400).json({ error: 'Unknown action' });
});
