export const config = { maxDuration: 15 };

// Stripe → Supabase sync. Stripe calls this endpoint on subscription events;
// we verify the signature and upsert the user's row in `subscriptions`.
// The Supabase user id rides on subscription.metadata.user_id (stamped at
// checkout by api/billing.js), so every event self-identifies the user.
//
// The row shape and the out-of-order guard live in lib/subscription.js, because
// reconciliation writes the same row when this endpoint has failed.

import { endpoint } from '../lib/endpoint.js';
import { writeSubscription, stripeClient } from '../lib/subscription.js';

// Signature verification needs the exact raw bytes, so read the stream
// directly and never touch req.body (Vercel's parser consumes it lazily).
async function rawBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

// No rate limit: Stripe is the only caller and the signature check rejects anyone else.
// A 500 tells Stripe to retry.
export default endpoint({ name: 'stripe-webhook', methods: ['POST'], storage: true, limit: null, fail: 'Webhook handler failed' }, async (req, res) => {
  const stripe = await stripeClient();
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).json({ error: 'Webhook not configured.' });

  let event;
  try {
    event = stripe.webhooks.constructEvent(
      await rawBody(req),
      req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET
    );
  } catch (err) {
    console.error('[stripe-webhook] bad signature:', err.message);
    return res.status(400).json({ error: 'Invalid signature' });
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      // Fetch the full subscription so the upsert has status/price/period.
      const session = event.data.object;
      if (session.subscription) {
        const subscription = await stripe.subscriptions.retrieve(session.subscription);
        if (!subscription.metadata?.user_id && session.client_reference_id) {
          subscription.metadata = { ...subscription.metadata, user_id: session.client_reference_id };
        }
        await writeSubscription(subscription, event.created);
      }
      break;
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      // event.created is what orders these against each other — Stripe can
      // deliver them out of order, and retries for up to three days.
      await writeSubscription(event.data.object, event.created);
      break;
    default:
      break; // events we don't care about — ack them
  }
  return res.json({ received: true });
});
