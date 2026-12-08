-- release_rate_limit — give back one consumed unit in the current window.
--
-- Why this exists: check_rate_limit() increments the moment it is called, which
-- is what makes it a safe atomic guard. But generate-report.js calls it before
-- the paid work runs, so a failure after that point charged the caller a report
-- and returned nothing. The pricing page promises the opposite. This is the
-- refund half of that promise.
--
-- Safety:
--   * floors at 0, so a double refund can't mint free reports
--   * only touches a row inside its current window; an expired window is left
--     alone, because check_rate_limit resets it on the next call anyway
--   * SECURITY INVOKER (the default) — reachable only by the service-role key,
--     same as check_rate_limit. No grants to anon or authenticated.
--
-- Apply with:  supabase db execute -f migrations/release_rate_limit.sql
--          or: paste into the Supabase SQL editor

create or replace function public.release_rate_limit(
  p_bucket      text,
  p_window_secs integer
)
returns integer
language plpgsql
as $$
declare
  v_count integer;
begin
  update public.rate_limits
     set count = greatest(count - 1, 0)
   where bucket = p_bucket
     and window_start > now() - make_interval(secs => p_window_secs)
  returning count into v_count;

  -- No live window means nothing to refund; report 0 rather than raising.
  return coalesce(v_count, 0);
end;
$$;

-- Match check_rate_limit's lockdown: service-role only, nothing for the
-- browser-facing roles.
revoke all on function public.release_rate_limit(text, integer) from public;
revoke all on function public.release_rate_limit(text, integer) from anon, authenticated;
