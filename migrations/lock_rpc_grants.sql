-- Lock service-only RPCs. Apply to a database that already has schema.sql.
-- Applied to production before 2026-10-07 (checked in pg_proc: both functions
-- exist, PUBLIC execute revoked, search_path pinned). Re-run it on any fresh
-- database before the code that calls upsert_subscription / add_portfolio_ticker.
--
-- Postgres grants EXECUTE to PUBLIC on every new function. REVOKE FROM anon,
-- authenticated does not remove that grant, so PostgREST can expose
-- /rpc/trim_reports and /rpc/check_rate_limit to the anon key. release_rate_limit
-- was revoked from PUBLIC only in release_rate_limit.sql; schema.sql used to
-- recreate it without that revoke. This re-applies the lockdown for every
-- signature and pins search_path to empty (table names are already
-- schema-qualified; pg_catalog stays on the implicit path).
--
-- Idempotent. CREATE OR REPLACE below repeats SET search_path = '' so a
-- later replace does not drop the pin, and the REVOKEs run again because a
-- fresh CREATE grants PUBLIC.

alter function public.check_rate_limit(text, integer, integer) set search_path = '';
alter function public.release_rate_limit(text, integer) set search_path = '';
alter function public.trim_reports(text, integer) set search_path = '';

create or replace function public.upsert_subscription(
  p_user_id uuid,
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_status text,
  p_plan text,
  p_cancel_at_period_end boolean,
  p_current_period_end timestamptz,
  p_event_created bigint
) returns boolean
language plpgsql security invoker set search_path = ''
as $function$
declare
  v_wrote boolean;
begin
  -- exists() is one row even when the conflict WHERE skips the update, so a
  -- stale event returns false instead of "query returned no rows".
  with written as (
    insert into public.subscriptions (
      user_id, stripe_customer_id, stripe_subscription_id, status, plan,
      cancel_at_period_end, current_period_end, event_created, updated_at
    ) values (
      p_user_id, p_stripe_customer_id, p_stripe_subscription_id, p_status, p_plan,
      coalesce(p_cancel_at_period_end, false), p_current_period_end,
      coalesce(p_event_created, 0), pg_catalog.now()
    )
    on conflict (user_id) do update set
      stripe_customer_id = excluded.stripe_customer_id,
      stripe_subscription_id = excluded.stripe_subscription_id,
      status = excluded.status,
      plan = excluded.plan,
      cancel_at_period_end = excluded.cancel_at_period_end,
      current_period_end = excluded.current_period_end,
      event_created = excluded.event_created,
      updated_at = pg_catalog.now()
    where public.subscriptions.event_created <= excluded.event_created
    returning user_id
  )
  select exists (select 1 from written) into v_wrote;

  return coalesce(v_wrote, false);
end;
$function$;

create or replace function public.add_portfolio_ticker(
  p_client_id text,
  p_ticker text,
  p_cap integer
) returns boolean
language plpgsql security invoker set search_path = ''
as $function$
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_client_id, 0));

  insert into public.portfolio (client_id, ticker)
  select p_client_id, p_ticker
  where (
    select count(*) from public.portfolio where client_id = p_client_id
  ) < p_cap
  or exists (
    select 1 from public.portfolio
    where client_id = p_client_id and ticker = p_ticker
  )
  on conflict (client_id, ticker) do nothing;

  return exists (
    select 1 from public.portfolio
    where client_id = p_client_id and ticker = p_ticker
  );
end;
$function$;

revoke all on function public.check_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.release_rate_limit(text, integer) from public, anon, authenticated;
revoke all on function public.trim_reports(text, integer) from public, anon, authenticated;
revoke all on function public.upsert_subscription(uuid, text, text, text, text, boolean, timestamptz, bigint) from public, anon, authenticated;
revoke all on function public.add_portfolio_ticker(text, text, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, integer, integer) to service_role;
grant execute on function public.release_rate_limit(text, integer) to service_role;
grant execute on function public.trim_reports(text, integer) to service_role;
grant execute on function public.upsert_subscription(uuid, text, text, text, text, boolean, timestamptz, bigint) to service_role;
grant execute on function public.add_portfolio_ticker(text, text, integer) to service_role;

-- Every overload, not only the signatures named above.
do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'check_rate_limit', 'release_rate_limit', 'trim_reports',
        'upsert_subscription', 'add_portfolio_ticker'
      )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    execute format('grant execute on function %s to service_role', r.sig);
    execute format('alter function %s set search_path = %L', r.sig, '');
  end loop;
end
$$;
