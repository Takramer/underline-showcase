-- ── Full schema for the Underline database ─────────────────────────────────
-- Dumped from the live Supabase project (qdbjwhizezgaaydjprva) on 2026-08-08,
-- because the CREATE TABLEs, the rate-limit functions and the security
-- posture existed only in the live database (audit §6.8). This file is the
-- disaster-recovery source: applying it to an empty project rebuilds the
-- schema the code expects. It is idempotent (IF NOT EXISTS / OR REPLACE).
--
-- Security invariant (see CLAUDE.md → Persistence): every table has RLS ON
-- with ZERO policies, and anon/authenticated have all grants revoked — only
-- the service-role key (server-side) touches these tables. A table that
-- needs a policy is a table the browser is about to touch directly, which
-- is the thing to avoid.

-- ── Tables ──────────────────────────────────────────────────────────────────

create table if not exists public.reports (
  client_id  text not null,                 -- owner key: 'user:<uid>' or anon client_id
  report_id  text not null,                 -- '<TICKER>-<Q>-<YEAR>'
  data       jsonb not null,
  created_at timestamptz not null default now(),
  primary key (client_id, report_id)
);
create index if not exists reports_client_created_idx
  on public.reports (client_id, created_at desc);

create table if not exists public.portfolio (
  client_id  text not null,
  ticker     text not null,
  created_at timestamptz not null default now(),
  primary key (client_id, ticker)
);
create index if not exists portfolio_client_created_idx
  on public.portfolio (client_id, created_at);

create table if not exists public.subscriptions (
  user_id                uuid not null primary key references auth.users(id) on delete cascade,
  stripe_customer_id     text,
  stripe_subscription_id text,
  status                 text,
  plan                   text,
  cancel_at_period_end   boolean default false,
  current_period_end     timestamptz,
  updated_at             timestamptz default now(),
  event_created          bigint not null default 0   -- out-of-order webhook guard
);

create table if not exists public.report_cache (
  id         text not null primary key,     -- cacheKey(): '<TICKER>-<Q>-<YEAR>'
  data       jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.rate_limits (
  bucket       text not null primary key,
  count        integer not null default 0,
  window_start timestamptz not null default now()
);

-- Watches the next filing can settle. Service-role only, same posture as the
-- other tables. A regenerated quarter must not reopen a row already settled,
-- so the unique key is the claim, not the brief.
create table if not exists public.claims (
  id          bigint generated always as identity primary key,
  ticker      text not null,
  quarter     text not null,
  year        integer not null,
  concept     text not null,
  op          text not null,
  threshold   double precision not null,
  unit        text not null,
  status      text not null default 'open'
                check (status in ('open', 'hit', 'miss', 'unmeasurable')),
  actual      double precision,
  settled_by  text,
  created_at  timestamptz not null default now(),
  unique (ticker, quarter, year, concept)
);
create index if not exists claims_ticker_created_idx
  on public.claims (ticker, created_at desc);

-- ── Functions ───────────────────────────────────────────────────────────────

-- Atomic fixed-window increment. NOTE: increments on EVERY call, including
-- denied ones — the caller decides on `allowed`. generate-report.js charges
-- before the paid work and refunds via release_rate_limit on failure.
create or replace function public.check_rate_limit(p_bucket text, p_limit integer, p_window_secs integer)
returns table(allowed boolean, remaining integer, reset_at timestamptz)
language plpgsql security definer set search_path = ''
as $function$
declare
  v_count int;
  v_start timestamptz;
begin
  insert into public.rate_limits as rl (bucket, count, window_start)
    values (p_bucket, 1, now())
  on conflict (bucket) do update
    set
      count = case
        when rl.window_start < now() - make_interval(secs => p_window_secs) then 1
        else rl.count + 1
      end,
      window_start = case
        when rl.window_start < now() - make_interval(secs => p_window_secs) then now()
        else rl.window_start
      end
  returning rl.count, rl.window_start into v_count, v_start;

  return query
    select (v_count <= p_limit),
           greatest(0, p_limit - v_count),
           (v_start + make_interval(secs => p_window_secs));
end;
$function$;

-- Best-effort refund: hands one counted call back inside the same window.
create or replace function public.release_rate_limit(p_bucket text, p_window_secs integer)
returns integer
language plpgsql set search_path = ''
as $function$
declare
  v_count integer;
begin
  update public.rate_limits
     set count = greatest(count - 1, 0)
   where bucket = p_bucket
     and window_start > now() - make_interval(secs => p_window_secs)
  returning count into v_count;

  return coalesce(v_count, 0);
end;
$function$;

-- Keeps the newest p_keep briefs per owner (the Pro ceiling, for everybody,
-- so a downgrade never destroys briefs — see CLAUDE.md).
create or replace function public.trim_reports(p_client_id text, p_keep integer)
returns void
language sql security definer set search_path = ''
as $function$
  delete from public.reports
  where client_id = p_client_id
    and report_id not in (
      select report_id from public.reports
      where client_id = p_client_id
      order by created_at desc
      limit p_keep
    );
$function$;

-- Conditional subscription write. supabase-js cannot attach
-- WHERE event_created <= excluded to an upsert, and a read-then-upsert lets
-- two webhook deliveries both pass the stale check. Equal timestamps still
-- write (a redelivery). A 0 cannot replace a positive event_created, because
-- a positive value is not <= 0. SECURITY INVOKER: runs as service_role.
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

-- Free watchlist cap in one statement. The advisory lock serializes adds for
-- this owner so two parallel POSTs cannot both pass a count check. Re-adding
-- a ticker already on the list still succeeds at the cap. Pro does not call
-- this. SECURITY INVOKER: runs as service_role.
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

-- ── Security posture ────────────────────────────────────────────────────────
-- RLS on, zero policies, service-role only; browser roles fully revoked.

alter table public.reports       enable row level security;
alter table public.portfolio     enable row level security;
alter table public.subscriptions enable row level security;
alter table public.report_cache  enable row level security;
alter table public.rate_limits   enable row level security;
alter table public.claims        enable row level security;

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- Postgres grants EXECUTE to PUBLIC on every new function. REVOKE FROM anon,
-- authenticated does not remove that PUBLIC grant, and PostgREST exposes
-- /rpc/<fn> to the anon key while it remains. CREATE OR REPLACE keeps
-- search_path only when the definition above still says SET search_path = '',
-- and it does not re-grant PUBLIC — but a fresh CREATE does, so the revokes
-- below always run. service_role lost EXECUTE with the PUBLIC revoke, so it
-- is granted back. The loop covers any extra overload of these names.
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

-- Verification query (also in CLAUDE.md) — run after any schema work:
--   select table_name, grantee, string_agg(privilege_type, ',' order by privilege_type)
--   from information_schema.role_table_grants
--   where table_schema='public' and grantee in ('anon','authenticated','service_role')
--   group by table_name, grantee order by table_name, grantee;
