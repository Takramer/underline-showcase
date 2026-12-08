-- subscriptions.event_created — order Stripe webhook writes.
--
-- APPLIED to the live database on 8 August 2026. Kept here as the record.
--
-- Why: Stripe does not guarantee webhook delivery order, and it retries a
-- failed delivery for up to three days. So a `customer.subscription.updated`
-- stamped 10:00 can arrive after the `.deleted` stamped 10:01. The handler
-- wrote unconditionally, which meant that late `updated` un-cancelled the
-- subscription — the account keeps Pro, for free, until some later event
-- happens to correct the row.
--
-- This column holds the **envelope** timestamp (`event.created`) of the event
-- that last wrote the row. lib/subscription.js `writeSubscription()` drops any
-- event older than it, via `isStaleEvent()` — which lib/selfcheck.js pins.
-- The same comparison gives idempotency for nothing: a redelivered event
-- carries the same timestamp and rewrites the same values.
--
-- Default 0 matters. Rows that predate this column read 0, which is older than
-- every real timestamp, so the first guarded event always lands rather than
-- being compared against a null and dropped.

alter table public.subscriptions
  add column if not exists event_created bigint not null default 0;

-- Grants are unchanged by ALTER: the table stays service-role only (RLS on,
-- no policies, nothing granted to anon or authenticated). Verify with:
--   select grantee, string_agg(privilege_type, ',' order by privilege_type)
--     from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'subscriptions'
--    group by grantee;
