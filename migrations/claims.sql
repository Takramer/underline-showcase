-- Integrity Desk claim ledger. Apply to a database that already has schema.sql.
-- Fresh projects get the same table from schema.sql. Service-role only.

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

alter table public.claims enable row level security;
revoke all on public.claims from anon, authenticated;
revoke all on sequence public.claims_id_seq from anon, authenticated;
