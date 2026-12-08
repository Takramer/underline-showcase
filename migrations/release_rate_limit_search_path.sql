-- Pin release_rate_limit's search_path.
--
-- APPLIED 2026-08-15. It sat here unapplied long enough that the Supabase
-- linter was still reporting it: proconfig read NULL while its two siblings
-- carried search_path=public. Verified after applying — all four functions in
-- public now pin it, and the 0011 warning has cleared.
--
-- Supabase's security linter flags it (0011_function_search_path_mutable) and
-- it is the odd one out: check_rate_limit and trim_reports both carry
-- `set search_path = public`, this one carries nothing. The exposure is small
-- because the function is invoker-rights, not SECURITY DEFINER, and anon and
-- authenticated have had execute revoked — only the service role can call it.
-- But "small" is doing work in that sentence, and matching its two siblings
-- costs one line.
--
-- Apply in the Supabase SQL editor. Nothing in the app changes.

alter function public.release_rate_limit(text, integer) set search_path = public;

-- Verify: proconfig should read {search_path=public} for all three.
--   select p.proname, p.prosecdef, p.proconfig
--     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--    where n.nspname = 'public';
