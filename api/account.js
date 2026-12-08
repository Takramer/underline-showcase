export const config = { maxDuration: 15 };

// DELETE /api/account — erase everything this app holds about the caller.
//
// There was no way to do this before: reports and a watchlist went in and
// nothing took them out. An account you can open but not close is a privacy
// gap on its own, and it is the one thing a paying user looks for before
// handing over an email.
//
// Works for both owner kinds. A signed-in user loses their rows AND their
// Supabase auth record, so the email is gone too. An anonymous browser loses
// the rows behind its client_id — there is no account to delete, and the id
// itself lives in that browser's localStorage, which the client clears.

import { endpoint } from '../lib/endpoint.js';
import { ownerFor, getUserId, cleanClientId, presentedClientId } from '../lib/auth.js';
import { getSubscriptionReconciled, isEnded, stripeClient, deleteSubscription } from '../lib/subscription.js';

const FAILED = 'Could not complete the deletion. Nothing may have been removed — please try again.';

export default endpoint({ name: 'account', methods: ['DELETE'], storage: true, fail: FAILED }, async (req, res, supabase) => {
  try {
    const userId = await getUserId(req);
    const owner = ownerFor(userId, presentedClientId(req));
    if (!owner) return res.status(400).json({ error: 'Sign in or provide a valid clientId' });
    // A signed-in delete used to drop only user:<uid> rows and leave the
    // anonymous browser's reports behind. cleanClientId rejects colons, so
    // this cannot be aimed at someone else's user:<uid>.
    const anonOwner = cleanClientId(presentedClientId(req));
    const owners = [owner];
    if (userId && anonOwner && anonOwner !== owner) owners.push(anonOwner);

    // A subscription that outlives the account would keep charging a card for a
    // login that no longer exists. Cancel it at Stripe first, and stop rather
    // than half-delete if that call fails — a user left paying for nothing is a
    // worse outcome than a delete they have to retry.
    if (userId) {
      // Reconciled: if the webhook never landed there is a live subscription
      // at Stripe that this database has never heard of. Deleting the account
      // on a plain read would leave that subscription billing a card with no
      // login behind it — the exact thing the cancel below exists to prevent.
      const sub = await getSubscriptionReconciled(userId);
      if (sub?.stripe_subscription_id && !isEnded(sub)) {
        const stripe = await stripeClient();
        if (!stripe) return res.status(503).json({ error: 'Cancel your subscription first — billing is unavailable right now.' });
        try {
          await stripe.subscriptions.cancel(sub.stripe_subscription_id);
        } catch (err) {
          // Already gone at Stripe's end is fine; anything else stops the delete.
          if (err?.code !== 'resource_missing') {
            console.error('[account] cancel failed:', err.message);
            return res.status(502).json({ error: 'Could not cancel your subscription, so nothing was deleted. Try again, or cancel in Stripe first.' });
          }
        }
      }
    }

    for (const id of owners) {
      const { error: reportsErr } = await supabase.from('reports').delete().eq('client_id', id);
      if (reportsErr) throw reportsErr;
      const { error: portfolioErr } = await supabase.from('portfolio').delete().eq('client_id', id);
      if (portfolioErr) throw portfolioErr;
    }

    if (userId) {
      // The subscription row carries the Stripe customer id, so it goes with
      // the rest. Stripe keeps its own record of the payments, which is a legal
      // requirement on their side, not data this app controls.
      // Stop before deleteUser if this fails — an auth user removed while the
      // row delete errored leaves a subscription we can no longer see.
      await deleteSubscription(userId);
      const { error } = await supabase.auth.admin.deleteUser(userId);
      if (error) throw error;
    }

    return res.json({ ok: true, deletedAccount: !!userId });
  } catch (err) {
    if (!err?.subscriptionReadFailed) throw err;
    console.error('[account]', err.message);
    return res.status(503).json({ error: 'Could not confirm your subscription, so nothing was deleted. Try again.' });
  }
});
