--
-- PREPARED 2026-12-07 as a file.
-- APPLIED 2026-12-08 ~16:05 UTC to production Supabase (`ryntra`, `lbphobwqzwdkbmyedlwb`) by owner word («Так,
-- виконуй»), as migration `pro_pools_hours_v8`; every function body checked by md5 against this file. Then, from
-- `scripts/pro-pools/reclaim-v8.sql`, steps 1 and 2a (no VACUUM FULL): `private.pro_pool_txs` 631 MB → 335 MB
-- (indexes 311 MB → 14 MB), the pools' tables together 360 MB, the database 652 MB → 381 MB.
-- Follows v7 (`20261206180000_pro_pools_row_cap_v7.sql`) and needs v1..v7 applied first.
-- After it, the space the old rows held is given back by `scripts/pro-pools/reclaim-v8.sql` (by hand, step by step).
--
-- WHY
--   Since v7 a pool keeps at most its newest ten thousand rows, so the day of the six to eight order-bot pools
--   (60–90 thousand transactions a day each) is a floor («≥»). And the table still grows with the market: 07.12
--   `private.pro_pool_txs` stood at 609 MB (heap 313, indexes 296) for ≈291 thousand rows, ≈12 MB more an hour.
--
-- WHAT THIS FILE DOES
--   * Five small private tables, under forced row security with every grant revoked, as v1's:
--     `pro_pool_hours`  — one row per pool and UTC hour: transactions, trades, buys, sells, the signers (as 64-bit
--                         hashes, each once), volume, the six fees in both coins, orders placed / filled / partial /
--                         unfilled / unknown, the makers' bonus and referral paid, the pool's price after the hour's
--                         first and last priced trade (with the slot, signature and place that order them), the
--                         oldest and newest time, and how many of the hour's transactions the broom let go unread.
--     `pro_pool_seen`   — the 64-bit key of every transaction already added to its hour (26 hours): a transaction
--                         listed or read again is never counted twice.
--     `pro_pool_orders` — the side of every order placed (26 hours), for the orders collected later.
--     `pro_pool_loose`  — an order collected whose placing is not read yet: counted by its payout until the placing
--                         comes, then moved into its hour with the placing's side.
--     `pro_pool_alarms` — the last state of the indexer's alarms, so an alarm is sent when it changes, not each check.
--   * `private.pro_pool_fold` adds transactions read for the first time to their hours, in the same statement that
--     writes them (`public.pro_pool_txs_put`), so the day is summed, never recounted from rows.
--   * Replaces, with the same names, arguments, secret and lease:
--     `pro_pool_txs_put`    — folds what is read the first time; a transaction already counted is not written again.
--     `pro_pool_day`        — the day is the sum of the hours from the hour `p_since` falls in (24 to 25 hours: never
--                             short of the day); the same answer, plus `hours: true`, `from` (that hour, unix seconds)
--                             and `truncated`.
--     `pro_pool_txs_recent` — the same answer; for `any` it also gives the pool's rows still to read (`pendingTxs`).
--     `pro_pool_fills`      — the same answer; the sides from `pro_pool_orders`.
--     `pro_pool_purge`      — keeps a pool's raw rows only for its page (the newest 100, the newest 100 with a trade,
--                             the newest 300 with an order, the newest 100 with an order filled) and what is still to
--                             read; a read row goes only once its key is counted (`pro_pool_seen`), and a read row no
--                             put of v8 counted (one written by v7's put that waited on this file's lock) is added to
--                             its hour before it goes. Lets go of the hours, keys and orders past 26 hours. The
--                             ten-thousand cap stays for rows still to read, and what it lets go of in the day is
--                             counted in its hour (`dropped`): such a day says «≥».
--     `pro_pool_health`     — `tableBytes` is now all the pools' tables together, with each one's size beside it.
--   * Adds `public.pro_pool_alarm(p_secret, p_network, p_name, p_on)` — stores an alarm's state and says whether it
--     changed.
--   * Moves today's data, without losing it: under a lock that holds the writers back (readers go on), every read row
--     whose key is not counted yet is folded into its hour, its key remembered, every order's side kept — run again,
--     the file counts nothing twice. A pool v7 kept at its ten thousand newest rows has lost the start of its day: the
--     hour of its oldest row kept says so (`dropped`), so its day says «≥» until that hour leaves the day. The raw rows
--     themselves stay; the broom lets them go over the next steps, 5 000 a pass.
--   * Nothing reads the day from the raw rows any more: `pro_pool_txs_day_idx` is dropped afterwards, concurrently,
--     by `scripts/pro-pools/reclaim-v8.sql` — not here, where it would hold every reader for the file's length.
--
-- HOW LONG AND WHAT IT LOCKS (07.12: ≈291 thousand rows, 167 pools)
--   * `lock_timeout` 5 s: if the indexer holds the table, the file gives up and is run again.
--   * The table is held in SHARE ROW EXCLUSIVE mode for the whole file: the indexer's writes wait (its own statement
--     time is 18 s; a step cut short is the next step's to redo, nothing is lost), every read answers as before.
--   * The fold reads every row once: on a copy of 07.12's shape (287 thousand rows, 167 pools, `bench-store.mjs
--     size`) the whole file took 9.8 s; on production's smaller instance expect up to half a minute of writes held.
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction, no person's data. No existing row is changed or deleted by this file.
--   Run a second time it counts nothing twice: tables and indexes `if not exists`, functions `create or replace`, and
--   the move adds to the hours only the rows whose key it remembers for the first time.

begin;

set local lock_timeout = '5s';
set local statement_timeout = 0;

-- ------------------------------------------------------------------ tables --

create table if not exists private.pro_pool_hours (
  network text not null check (network in ('devnet', 'mainnet')),
  pool text not null check (pool ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  hour timestamptz not null,
  transactions integer not null default 0,
  created boolean not null default false,
  oldest timestamptz,
  newest timestamptz,
  trades integer not null default 0,
  buys integer not null default 0,
  sells integer not null default 0,
  filling integer not null default 0,
  wallets bigint[] not null default '{}',
  coin_raw numeric not null default 0,
  quote_raw numeric not null default 0,
  fee_total_x numeric not null default 0,
  fee_total_y numeric not null default 0,
  fee_lp_x numeric not null default 0,
  fee_lp_y numeric not null default 0,
  fee_orders_x numeric not null default 0,
  fee_orders_y numeric not null default 0,
  fee_protocol_x numeric not null default 0,
  fee_protocol_y numeric not null default 0,
  fee_referral_x numeric not null default 0,
  fee_referral_y numeric not null default 0,
  fee_partner_x numeric not null default 0,
  fee_partner_y numeric not null default 0,
  placed integer not null default 0,
  filled integer not null default 0,
  partial integer not null default 0,
  unfilled integer not null default 0,
  unknown integer not null default 0,
  bonus_x numeric not null default 0,
  bonus_y numeric not null default 0,
  referral_paid_x numeric not null default 0,
  referral_paid_y numeric not null default 0,
  first_slot bigint,
  first_sig text collate "C",
  first_at bigint,
  first_price numeric,
  last_slot bigint,
  last_sig text collate "C",
  last_at bigint,
  last_price numeric,
  dropped integer not null default 0,
  updated_at timestamptz not null,
  primary key (network, pool, hour)
);

-- The key of a transaction already in its hour, and when it was read: kept 26 hours.
create table if not exists private.pro_pool_seen (
  key bigint primary key,
  at timestamptz not null
);
create index if not exists pro_pool_seen_at_idx on private.pro_pool_seen using brin (at);

-- The side of an order placed, by the key of its pool and account; `at` — when its placing was read.
create table if not exists private.pro_pool_orders (
  key bigint primary key,
  side text not null check (side in ('ask', 'bid')),
  at timestamptz not null
);
create index if not exists pro_pool_orders_at_idx on private.pro_pool_orders using brin (at);

-- An order collected before its placing was read: the collect as read, in the hour it is counted in.
create table if not exists private.pro_pool_loose (
  network text not null check (network in ('devnet', 'mainnet')),
  pool text not null check (pool ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  hour timestamptz not null,
  order_key bigint not null,
  collect jsonb not null,
  at timestamptz not null
);
create index if not exists pro_pool_loose_order_idx on private.pro_pool_loose (order_key);
create index if not exists pro_pool_loose_hour_idx on private.pro_pool_loose (network, pool, hour);

create table if not exists private.pro_pool_alarms (
  network text not null check (network in ('devnet', 'mainnet')),
  name text not null check (name ~ '^[a-z][a-z0-9_-]{1,40}$'),
  is_on boolean not null,
  since timestamptz not null,
  primary key (network, name)
);

alter table private.pro_pool_hours enable row level security;
alter table private.pro_pool_hours force row level security;
revoke all privileges on table private.pro_pool_hours from public, anon, authenticated, service_role;
alter table private.pro_pool_seen enable row level security;
alter table private.pro_pool_seen force row level security;
revoke all privileges on table private.pro_pool_seen from public, anon, authenticated, service_role;
alter table private.pro_pool_orders enable row level security;
alter table private.pro_pool_orders force row level security;
revoke all privileges on table private.pro_pool_orders from public, anon, authenticated, service_role;
alter table private.pro_pool_loose enable row level security;
alter table private.pro_pool_loose force row level security;
revoke all privileges on table private.pro_pool_loose from public, anon, authenticated, service_role;
alter table private.pro_pool_alarms enable row level security;
alter table private.pro_pool_alarms force row level security;
revoke all privileges on table private.pro_pool_alarms from public, anon, authenticated, service_role;

-- ----------------------------------------------------------------- helpers --

-- One 64-bit key for a pool's transaction or order (network, pool, signature or order account).
create or replace function private.pro_pool_key(p_network text, p_pool text, p_id text)
returns bigint
language sql
immutable
parallel safe
set search_path = ''
as $$
  select hashtextextended(p_network || ':' || p_pool || ':' || p_id, 0);
$$;

-- The UTC hour a moment (unix seconds) falls in — whatever the session's time zone.
create or replace function private.pro_pool_hour(p_epoch double precision)
returns timestamptz
language sql
immutable
parallel safe
set search_path = ''
as $$
  select to_timestamp(floor(p_epoch / 3600) * 3600);
$$;

-- Whether a transaction's records hold an order collected filled, whole or a part — what `pro_pool_fills` shows. The
-- side from its placing (`pro_pool_orders`) where it is known: then the pool's fee coin does not matter; else the payout
-- in either fee coin (the broom keeps a row either would show).
create or replace function private.pro_pool_has_fill(p_network text, p_pool text, p_records jsonb)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from jsonb_array_elements(private.pro_pool_list(p_records -> 'collects')) as c(value)
      left join private.pro_pool_orders s on s.key = private.pro_pool_key(p_network, p_pool, c.value ->> 'order')
     where case
             when s.side is not null then private.pro_pool_fill_state(c.value, s.side, 'tokenY') in ('filled', 'partial')
             else private.pro_pool_fill_state(c.value, null, 'tokenY') in ('filled', 'partial')
               or private.pro_pool_fill_state(c.value, null, 'output') in ('filled', 'partial')
           end
  );
$$;

-- Adds transactions read for the first time to their hours (the caller has made sure of «first time» through
-- `pro_pool_seen`). p_rows: [{pool, signature, slot, blockTime, records, readAt?}]. A transaction with no time is
-- counted in the hour it was read (`readAt`, unix seconds, else p_now). Returns how many were added.
create or replace function private.pro_pool_fold(p_network text, p_rows jsonb, p_now timestamptz)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_now_epoch double precision := extract(epoch from p_now);
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return 0;
  end if;

  -- 1. The orders placed: each one's side, its oldest placing's where two are read together.
  insert into private.pro_pool_orders (key, side, at)
  select distinct on (k.key) k.key, p.value ->> 'side', p_now
    from jsonb_to_recordset(p_rows) as d(pool text, signature text, slot bigint, records jsonb)
   cross join lateral jsonb_array_elements(private.pro_pool_list(d.records -> 'placed')) as p(value)
   cross join lateral (select private.pro_pool_key(p_network, d.pool, p.value ->> 'order') as key) k
   where p.value ->> 'side' in ('ask', 'bid') and p.value ->> 'order' is not null
   order by k.key, d.slot, d.signature collate "C"
  on conflict (key) do nothing;

  -- 2. Orders collected before their placing was read: now counted in their hour with the placing's side.
  with placed as (
    select distinct private.pro_pool_key(p_network, d.pool, p.value ->> 'order') as key
      from jsonb_to_recordset(p_rows) as d(pool text, records jsonb)
     cross join lateral jsonb_array_elements(private.pro_pool_list(d.records -> 'placed')) as p(value)
     where p.value ->> 'order' is not null
  ),
  moved as (
    delete from private.pro_pool_loose l
     using private.pro_pool_orders o
     where l.order_key = o.key and l.network = p_network and o.key in (select key from placed)
    returning l.pool, l.hour, private.pro_pool_fill_state(l.collect, o.side, 'tokenY') as state
  )
  insert into private.pro_pool_hours as h (network, pool, hour, filled, partial, unfilled, unknown, updated_at)
  select p_network, m.pool, m.hour,
         (count(*) filter (where m.state = 'filled'))::integer,
         (count(*) filter (where m.state = 'partial'))::integer,
         (count(*) filter (where m.state = 'unfilled'))::integer,
         (count(*) filter (where m.state is null))::integer,
         p_now
    from moved m
   group by m.pool, m.hour
  on conflict (network, pool, hour) do update
     set filled = h.filled + excluded.filled,
         partial = h.partial + excluded.partial,
         unfilled = h.unfilled + excluded.unfilled,
         unknown = h.unknown + excluded.unknown,
         updated_at = excluded.updated_at;

  -- 3. The hours' sums. `lib/pro-pools/tape.ts` `tallyOf`, statement for statement.
  with d as materialized (
    select x.pool, x.signature, x.slot, x."blockTime" as bt, x.records,
           private.pro_pool_hour(coalesce(x."blockTime", x."readAt", v_now_epoch)) as hour
      from jsonb_to_recordset(p_rows) as x(pool text, signature text, slot bigint, "blockTime" double precision, records jsonb, "readAt" double precision)
  ),
  head as (
    select d.pool, d.hour,
           count(*)::integer as n,
           coalesce(bool_or(d.records -> 'created' = 'true'::jsonb), false) as created,
           to_timestamp(min(d.bt)) as oldest,
           to_timestamp(max(d.bt)) as newest,
           coalesce(sum(jsonb_array_length(private.pro_pool_list(d.records -> 'placed'))), 0)::integer as placed
      from d
     group by d.pool, d.hour
  ),
  trade as materialized (
    select d.pool, d.hour, d.slot, d.signature, x.side, x.wallet, x.filled, x."coinRaw", x."quoteRaw", x."poolPrice", x.fee, x.at
      from d
     cross join lateral rows from (
       jsonb_to_recordset(private.pro_pool_list(d.records -> 'trades')) as (side text, wallet text, filled text, "coinRaw" numeric, "quoteRaw" numeric, "poolPrice" jsonb, fee jsonb)
     ) with ordinality as x(side, wallet, filled, "coinRaw", "quoteRaw", "poolPrice", fee, at)
  ),
  tsum as (
    select t.pool, t.hour,
           count(*)::integer as trades,
           (count(*) filter (where t.side = 'buy'))::integer as buys,
           (count(*) filter (where t.side = 'sell'))::integer as sells,
           (count(*) filter (where t.filled is not null))::integer as filling,
           coalesce(array_agg(distinct hashtextextended(t.wallet, 0) order by hashtextextended(t.wallet, 0)) filter (where t.wallet is not null), '{}') as wallets,
           coalesce(sum(t."coinRaw"), 0) as coin_raw,
           coalesce(sum(t."quoteRaw"), 0) as quote_raw,
           coalesce(sum(f."totalRaw") filter (where f.token = 'x'), 0) as fee_total_x,
           coalesce(sum(f."totalRaw") filter (where f.token = 'y'), 0) as fee_total_y,
           coalesce(sum(f."lpRaw") filter (where f.token = 'x'), 0) as fee_lp_x,
           coalesce(sum(f."lpRaw") filter (where f.token = 'y'), 0) as fee_lp_y,
           coalesce(sum(f."ordersRaw") filter (where f.token = 'x'), 0) as fee_orders_x,
           coalesce(sum(f."ordersRaw") filter (where f.token = 'y'), 0) as fee_orders_y,
           coalesce(sum(f."protocolRaw") filter (where f.token = 'x'), 0) as fee_protocol_x,
           coalesce(sum(f."protocolRaw") filter (where f.token = 'y'), 0) as fee_protocol_y,
           coalesce(sum(f."referralRaw") filter (where f.token = 'x'), 0) as fee_referral_x,
           coalesce(sum(f."referralRaw") filter (where f.token = 'y'), 0) as fee_referral_y,
           coalesce(sum(f."partnerRaw") filter (where f.token = 'x'), 0) as fee_partner_x,
           coalesce(sum(f."partnerRaw") filter (where f.token = 'y'), 0) as fee_partner_y
      from trade t
     cross join lateral jsonb_to_record(t.fee) as f(token text, "totalRaw" numeric, "lpRaw" numeric, "ordersRaw" numeric, "protocolRaw" numeric, "referralRaw" numeric, "partnerRaw" numeric)
     group by t.pool, t.hour
  ),
  priced as (
    select t.pool, t.hour, t.slot, t.signature, t.at, (t."poolPrice")::numeric as price
      from trade t
     where jsonb_typeof(t."poolPrice") = 'number'
  ),
  pf as (
    select distinct on (p.pool, p.hour) p.pool, p.hour, p.slot, p.signature, p.at, p.price
      from priced p
     order by p.pool, p.hour, p.slot, p.signature collate "C", p.at
  ),
  pl as (
    select distinct on (p.pool, p.hour) p.pool, p.hour, p.slot, p.signature, p.at, p.price
      from priced p
     order by p.pool, p.hour, p.slot desc, p.signature collate "C" desc, p.at desc
  ),
  coll as materialized (
    select d.pool, d.hour, c.value as c, private.pro_pool_key(p_network, d.pool, c.value ->> 'order') as order_key, o.side
      from d
     cross join lateral jsonb_array_elements(private.pro_pool_list(d.records -> 'collects')) as c(value)
      left join private.pro_pool_orders o on o.key = private.pro_pool_key(p_network, d.pool, c.value ->> 'order')
  ),
  loose as (
    insert into private.pro_pool_loose (network, pool, hour, order_key, collect, at)
    select p_network, k.pool, k.hour, k.order_key, k.c, p_now
      from coll k
     where k.side is null
    returning 1
  ),
  csum as (
    select k.pool, k.hour,
           (count(*) filter (where k.side is not null and s.state = 'filled'))::integer as filled,
           (count(*) filter (where k.side is not null and s.state = 'partial'))::integer as partial,
           (count(*) filter (where k.side is not null and s.state = 'unfilled'))::integer as unfilled,
           (count(*) filter (where k.side is not null and s.state is null))::integer as unknown,
           coalesce(sum((k.c ->> 'bonusXRaw')::numeric), 0) as bonus_x,
           coalesce(sum((k.c ->> 'bonusYRaw')::numeric), 0) as bonus_y,
           coalesce(sum((k.c ->> 'referralRaw')::numeric) filter (where k.c ->> 'referralToken' = 'x'), 0) as referral_paid_x,
           coalesce(sum((k.c ->> 'referralRaw')::numeric) filter (where k.c ->> 'referralToken' = 'y'), 0) as referral_paid_y
      from coll k
     cross join lateral (select case when k.side is null then null else private.pro_pool_fill_state(k.c, k.side, 'tokenY') end as state) s
     group by k.pool, k.hour
  )
  insert into private.pro_pool_hours as h (
    network, pool, hour, transactions, created, oldest, newest, placed,
    trades, buys, sells, filling, wallets, coin_raw, quote_raw,
    fee_total_x, fee_total_y, fee_lp_x, fee_lp_y, fee_orders_x, fee_orders_y,
    fee_protocol_x, fee_protocol_y, fee_referral_x, fee_referral_y, fee_partner_x, fee_partner_y,
    filled, partial, unfilled, unknown, bonus_x, bonus_y, referral_paid_x, referral_paid_y,
    first_slot, first_sig, first_at, first_price, last_slot, last_sig, last_at, last_price, updated_at
  )
  select p_network, hd.pool, hd.hour, hd.n, hd.created, hd.oldest, hd.newest, hd.placed,
         coalesce(ts.trades, 0), coalesce(ts.buys, 0), coalesce(ts.sells, 0), coalesce(ts.filling, 0), coalesce(ts.wallets, '{}'),
         coalesce(ts.coin_raw, 0), coalesce(ts.quote_raw, 0),
         coalesce(ts.fee_total_x, 0), coalesce(ts.fee_total_y, 0), coalesce(ts.fee_lp_x, 0), coalesce(ts.fee_lp_y, 0),
         coalesce(ts.fee_orders_x, 0), coalesce(ts.fee_orders_y, 0), coalesce(ts.fee_protocol_x, 0), coalesce(ts.fee_protocol_y, 0),
         coalesce(ts.fee_referral_x, 0), coalesce(ts.fee_referral_y, 0), coalesce(ts.fee_partner_x, 0), coalesce(ts.fee_partner_y, 0),
         coalesce(cs.filled, 0), coalesce(cs.partial, 0), coalesce(cs.unfilled, 0), coalesce(cs.unknown, 0),
         coalesce(cs.bonus_x, 0), coalesce(cs.bonus_y, 0), coalesce(cs.referral_paid_x, 0), coalesce(cs.referral_paid_y, 0),
         pf.slot, pf.signature, pf.at, pf.price, pl.slot, pl.signature, pl.at, pl.price, p_now
    from head hd
    left join tsum ts on ts.pool = hd.pool and ts.hour = hd.hour
    left join csum cs on cs.pool = hd.pool and cs.hour = hd.hour
    left join pf on pf.pool = hd.pool and pf.hour = hd.hour
    left join pl on pl.pool = hd.pool and pl.hour = hd.hour
  on conflict (network, pool, hour) do update
     set transactions = h.transactions + excluded.transactions,
         created = h.created or excluded.created,
         oldest = least(h.oldest, excluded.oldest),
         newest = greatest(h.newest, excluded.newest),
         placed = h.placed + excluded.placed,
         trades = h.trades + excluded.trades,
         buys = h.buys + excluded.buys,
         sells = h.sells + excluded.sells,
         filling = h.filling + excluded.filling,
         wallets = case
           when cardinality(excluded.wallets) = 0 then h.wallets
           else array(select distinct w from unnest(h.wallets || excluded.wallets) as w order by w)
         end,
         coin_raw = h.coin_raw + excluded.coin_raw,
         quote_raw = h.quote_raw + excluded.quote_raw,
         fee_total_x = h.fee_total_x + excluded.fee_total_x,
         fee_total_y = h.fee_total_y + excluded.fee_total_y,
         fee_lp_x = h.fee_lp_x + excluded.fee_lp_x,
         fee_lp_y = h.fee_lp_y + excluded.fee_lp_y,
         fee_orders_x = h.fee_orders_x + excluded.fee_orders_x,
         fee_orders_y = h.fee_orders_y + excluded.fee_orders_y,
         fee_protocol_x = h.fee_protocol_x + excluded.fee_protocol_x,
         fee_protocol_y = h.fee_protocol_y + excluded.fee_protocol_y,
         fee_referral_x = h.fee_referral_x + excluded.fee_referral_x,
         fee_referral_y = h.fee_referral_y + excluded.fee_referral_y,
         fee_partner_x = h.fee_partner_x + excluded.fee_partner_x,
         fee_partner_y = h.fee_partner_y + excluded.fee_partner_y,
         filled = h.filled + excluded.filled,
         partial = h.partial + excluded.partial,
         unfilled = h.unfilled + excluded.unfilled,
         unknown = h.unknown + excluded.unknown,
         bonus_x = h.bonus_x + excluded.bonus_x,
         bonus_y = h.bonus_y + excluded.bonus_y,
         referral_paid_x = h.referral_paid_x + excluded.referral_paid_x,
         referral_paid_y = h.referral_paid_y + excluded.referral_paid_y,
         first_slot = case when excluded.first_slot is not null and (h.first_slot is null or (excluded.first_slot, excluded.first_sig, excluded.first_at) < (h.first_slot, h.first_sig, h.first_at)) then excluded.first_slot else h.first_slot end,
         first_sig = case when excluded.first_slot is not null and (h.first_slot is null or (excluded.first_slot, excluded.first_sig, excluded.first_at) < (h.first_slot, h.first_sig, h.first_at)) then excluded.first_sig else h.first_sig end,
         first_at = case when excluded.first_slot is not null and (h.first_slot is null or (excluded.first_slot, excluded.first_sig, excluded.first_at) < (h.first_slot, h.first_sig, h.first_at)) then excluded.first_at else h.first_at end,
         first_price = case when excluded.first_slot is not null and (h.first_slot is null or (excluded.first_slot, excluded.first_sig, excluded.first_at) < (h.first_slot, h.first_sig, h.first_at)) then excluded.first_price else h.first_price end,
         last_slot = case when excluded.last_slot is not null and (h.last_slot is null or (excluded.last_slot, excluded.last_sig, excluded.last_at) > (h.last_slot, h.last_sig, h.last_at)) then excluded.last_slot else h.last_slot end,
         last_sig = case when excluded.last_slot is not null and (h.last_slot is null or (excluded.last_slot, excluded.last_sig, excluded.last_at) > (h.last_slot, h.last_sig, h.last_at)) then excluded.last_sig else h.last_sig end,
         last_at = case when excluded.last_slot is not null and (h.last_slot is null or (excluded.last_slot, excluded.last_sig, excluded.last_at) > (h.last_slot, h.last_sig, h.last_at)) then excluded.last_at else h.last_at end,
         last_price = case when excluded.last_slot is not null and (h.last_slot is null or (excluded.last_slot, excluded.last_sig, excluded.last_at) > (h.last_slot, h.last_sig, h.last_at)) then excluded.last_price else h.last_price end,
         updated_at = excluded.updated_at;
  return jsonb_array_length(p_rows);
end;
$$;

revoke all on function private.pro_pool_key(text, text, text) from public, anon, authenticated, service_role;
revoke all on function private.pro_pool_hour(double precision) from public, anon, authenticated, service_role;
revoke all on function private.pro_pool_has_fill(text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function private.pro_pool_fold(text, jsonb, timestamptz) from public, anon, authenticated, service_role;

-- ------------------------------------------------------- the server's API --

-- The v6 put, and: a transaction read for the first time is remembered (`pro_pool_seen`) and added to its hour; one
-- already counted is not written again, read or listed. The same arguments and answer (plus `folded`).
create or replace function public.pro_pool_txs_put(
  p_secret text,
  p_network text,
  p_holder text,
  p_txs jsonb,
  p_reset jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '18s'
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_new bigint[];
  v_count integer := 0;
  v_folded integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  if p_txs is null or jsonb_typeof(p_txs) <> 'array' or jsonb_array_length(p_txs) > 2000
     or (p_reset is not null and jsonb_typeof(p_reset) <> 'array') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  if not exists (
    select 1 from private.pro_pool_state l
     where l.network = p_network and l.pool = 'lease' and l.lease_holder = p_holder and l.lease_until > v_now
  ) then
    return jsonb_build_object('ok', true, 'written', false);
  end if;
  if p_reset is not null then
    delete from private.pro_pool_txs t
     where t.network = p_network and t.pool in (select jsonb_array_elements_text(p_reset));
  end if;

  -- Read for the first time: remembered once.
  with ins as (
    insert into private.pro_pool_seen as s (key, at)
    select distinct private.pro_pool_key(p_network, x.pool, x.signature), v_now
      from jsonb_to_recordset(p_txs) as x(pool text, signature text, state text)
     where x.state = 'read' and x.pool is not null and x.signature is not null
    on conflict (key) do nothing
    returning s.key
  )
  select coalesce(array_agg(ins.key), '{}') into v_new from ins;

  if cardinality(v_new) > 0 then
    v_folded := private.pro_pool_fold(p_network, (
      select jsonb_agg(r.e)
        from (
          select distinct on (k.key) e.value as e
            from jsonb_array_elements(p_txs) as e(value)
           cross join lateral (select private.pro_pool_key(p_network, e.value ->> 'pool', e.value ->> 'signature') as key) k
           where e.value ->> 'state' = 'read' and k.key = any(v_new)
           order by k.key
        ) r
    ), v_now);
  end if;

  insert into private.pro_pool_txs as t (network, pool, signature, slot, block_time, state, misses, lost_at, records, seen_at, read_at)
  select p_network,
         x.pool,
         x.signature,
         x.slot,
         to_timestamp(x."blockTime"),
         x.state,
         coalesce(x.misses, 0),
         case when x.state = 'lost' then v_now end,
         case
           when x.state = 'read'
            and x.records is not null
            and jsonb_typeof(x.records) = 'object'
            and (
              jsonb_array_length(private.pro_pool_list(x.records -> 'trades')) > 0
              or jsonb_array_length(private.pro_pool_list(x.records -> 'placed')) > 0
              or jsonb_array_length(private.pro_pool_list(x.records -> 'collects')) > 0
              or coalesce(x.records -> 'created' = 'true'::jsonb, false)
            )
           then x.records
           else null
         end,
         v_now,
         case when x.state = 'read' then v_now end
    from (
      select distinct on (y.pool, y.signature) y.*
        from jsonb_to_recordset(p_txs) as y(pool text, signature text, slot bigint, "blockTime" double precision, state text, misses integer, records jsonb)
       order by y.pool, y.signature, (y.state = 'read') desc, (y.state = 'lost') desc
    ) as x
   cross join lateral (select private.pro_pool_key(p_network, x.pool, x.signature) as key) k
   where (x.state = 'read' and k.key = any(v_new))
      or (x.state <> 'read' and not exists (select 1 from private.pro_pool_seen s where s.key = k.key))
  on conflict (network, pool, signature) do update
     set state = excluded.state,
         misses = excluded.misses,
         lost_at = excluded.lost_at,
         records = excluded.records,
         read_at = excluded.read_at
   where t.state <> 'read' and excluded.state <> 'unread';
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'written', true, 'rows', v_count, 'folded', v_folded);
end;
$$;

-- The v6 answer; for `any` it also gives the pool's rows still to read in the span, newest first (`pendingTxs`), so
-- the indexer reads a quiet pool's last few without listing it again.
create or replace function public.pro_pool_txs_recent(
  p_secret text,
  p_network text,
  p_pool text,
  p_kind text,
  p_since timestamptz,
  p_limit integer,
  p_tries integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set jit = off
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 5000));
  v_tries integer := greatest(1, coalesce(p_tries, 3));
  v_txs jsonb;
  v_pending integer;
  v_refused integer;
  v_pending_txs jsonb;
begin
  perform private.beta_check_secret(p_secret);
  if p_kind is null or p_kind not in ('any', 'trades', 'orders') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  if p_kind = 'trades' then
    select jsonb_agg(r.records order by r.slot desc, r.signature desc) into v_txs
      from (
        select t.records, t.slot, t.signature
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p_pool and t.has_trade
           and (p_since is null or t.block_time is null or t.block_time >= p_since)
         order by t.slot desc, t.signature desc
         limit v_limit
      ) r;
  elsif p_kind = 'orders' then
    select jsonb_agg(r.records order by r.slot desc, r.signature desc) into v_txs
      from (
        select t.records, t.slot, t.signature
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p_pool and t.has_order
           and (p_since is null or t.block_time is null or t.block_time >= p_since)
         order by t.slot desc, t.signature desc
         limit v_limit
      ) r;
  else
    select jsonb_agg(r.records order by r.slot desc, r.signature desc) into v_txs
      from (
        select coalesce(
                 t.records,
                 jsonb_build_object(
                   'moment', jsonb_build_object(
                     'signature', t.signature,
                     'slot', t.slot,
                     'blockTime', floor(extract(epoch from t.block_time))::bigint
                   ),
                   'trades', '[]'::jsonb,
                   'placed', '[]'::jsonb,
                   'collects', '[]'::jsonb,
                   'created', false
                 )
               ) as records,
               t.slot,
               t.signature
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p_pool and t.state = 'read'
           and (p_since is null or t.block_time is null or t.block_time >= p_since)
         order by t.slot desc, t.signature desc
         limit v_limit
      ) r;
    select jsonb_agg(jsonb_build_object(
             'pool', u.pool,
             'signature', u.signature,
             'slot', u.slot,
             'blockTime', floor(extract(epoch from u.block_time))::bigint,
             'state', u.state,
             'misses', u.misses,
             'lostAt', floor(extract(epoch from u.lost_at) * 1000)::bigint
           ) order by u.slot desc, u.signature desc) into v_pending_txs
      from (
        select t.pool, t.signature, t.slot, t.block_time, t.state, t.misses, t.lost_at
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p_pool and t.state <> 'read'
           and (p_since is null or t.block_time is null or t.block_time >= p_since)
         order by t.slot desc, t.signature desc
         limit v_limit
      ) u;
  end if;
  select count(*)::integer, (count(*) filter (where t.misses >= v_tries))::integer into v_pending, v_refused
    from private.pro_pool_txs t
   where t.network = p_network and t.pool = p_pool and t.state <> 'read'
     and (p_since is null or t.block_time is null or t.block_time >= p_since);
  return jsonb_build_object('ok', true, 'txs', coalesce(v_txs, '[]'::jsonb), 'pending', v_pending, 'refused', v_refused)
    || case when p_kind = 'any' then jsonb_build_object('pendingTxs', coalesce(v_pending_txs, '[]'::jsonb)) else '{}'::jsonb end;
end;
$$;

-- A pool's day: the sum of its hours from the hour p_since falls in — that hour whole, so the day is 24 to 25 hours
-- and never short of the 24 it names (its raw rows are let go, an hour cannot be cut) —, the orders collected
-- before their placing was read counted by their payout (p_collected_in — the pool's fee coin), and how many of the
-- span are still not read (p_tries misses is the node's refusal). The v2 answer, plus `hours`, `from` and `truncated`
-- (the broom let go of a transaction of the span unread: the day is a floor).
create or replace function public.pro_pool_day(p_secret text, p_network text, p_pool text, p_since timestamptz, p_tries integer, p_collected_in text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '18s'
set jit = off
as $$
declare
  v_tries integer := greatest(1, coalesce(p_tries, 3));
  v_from timestamptz;
  v_sum record;
  v_wallets integer;
  v_first numeric;
  v_last numeric;
  v_loose record;
  v_pending integer;
  v_refused integer;
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_pool is null or p_since is null or p_collected_in is null or p_collected_in not in ('output', 'tokenY') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  v_from := private.pro_pool_hour(extract(epoch from p_since));

  select coalesce(sum(h.transactions), 0)::integer as transactions,
         coalesce(bool_or(h.created), false) as created,
         floor(extract(epoch from min(h.oldest)))::bigint as oldest,
         floor(extract(epoch from max(h.newest)))::bigint as newest,
         coalesce(sum(h.trades), 0)::integer as trades,
         coalesce(sum(h.buys), 0)::integer as buys,
         coalesce(sum(h.sells), 0)::integer as sells,
         coalesce(sum(h.filling), 0)::integer as filling,
         coalesce(sum(h.coin_raw), 0) as coin_raw,
         coalesce(sum(h.quote_raw), 0) as quote_raw,
         coalesce(sum(h.fee_total_x), 0) as fee_total_x, coalesce(sum(h.fee_total_y), 0) as fee_total_y,
         coalesce(sum(h.fee_lp_x), 0) as fee_lp_x, coalesce(sum(h.fee_lp_y), 0) as fee_lp_y,
         coalesce(sum(h.fee_orders_x), 0) as fee_orders_x, coalesce(sum(h.fee_orders_y), 0) as fee_orders_y,
         coalesce(sum(h.fee_protocol_x), 0) as fee_protocol_x, coalesce(sum(h.fee_protocol_y), 0) as fee_protocol_y,
         coalesce(sum(h.fee_referral_x), 0) as fee_referral_x, coalesce(sum(h.fee_referral_y), 0) as fee_referral_y,
         coalesce(sum(h.fee_partner_x), 0) as fee_partner_x, coalesce(sum(h.fee_partner_y), 0) as fee_partner_y,
         coalesce(sum(h.placed), 0)::integer as placed,
         coalesce(sum(h.filled), 0)::integer as filled,
         coalesce(sum(h.partial), 0)::integer as partial,
         coalesce(sum(h.unfilled), 0)::integer as unfilled,
         coalesce(sum(h.unknown), 0)::integer as unknown,
         coalesce(sum(h.bonus_x), 0) as bonus_x, coalesce(sum(h.bonus_y), 0) as bonus_y,
         coalesce(sum(h.referral_paid_x), 0) as referral_paid_x, coalesce(sum(h.referral_paid_y), 0) as referral_paid_y,
         coalesce(sum(h.dropped), 0)::integer as dropped
    into v_sum
    from private.pro_pool_hours h
   where h.network = p_network and h.pool = p_pool and h.hour >= v_from;

  select count(distinct w)::integer into v_wallets
    from private.pro_pool_hours h
   cross join lateral unnest(h.wallets) as w
   where h.network = p_network and h.pool = p_pool and h.hour >= v_from;

  select h.first_price into v_first
    from private.pro_pool_hours h
   where h.network = p_network and h.pool = p_pool and h.hour >= v_from and h.first_slot is not null
   order by h.first_slot, h.first_sig, h.first_at
   limit 1;
  select h.last_price into v_last
    from private.pro_pool_hours h
   where h.network = p_network and h.pool = p_pool and h.hour >= v_from and h.last_slot is not null
   order by h.last_slot desc, h.last_sig desc, h.last_at desc
   limit 1;

  -- Orders collected whose placing is not read: what the payout tells (`lib/pro-pools/tape.ts` `fillOf`).
  select (count(*) filter (where s.state = 'filled'))::integer as filled,
         (count(*) filter (where s.state = 'partial'))::integer as partial,
         (count(*) filter (where s.state = 'unfilled'))::integer as unfilled,
         (count(*) filter (where s.state is null))::integer as unknown
    into v_loose
    from private.pro_pool_loose l
   cross join lateral (select private.pro_pool_fill_state(l.collect, null, p_collected_in) as state) s
   where l.network = p_network and l.pool = p_pool and l.hour >= v_from;

  select count(*)::integer, (count(*) filter (where u.misses >= v_tries))::integer into v_pending, v_refused
    from private.pro_pool_txs u
   where u.network = p_network and u.pool = p_pool and u.state <> 'read'
     and (u.block_time is null or u.block_time >= p_since);

  return jsonb_build_object(
    'ok', true,
    'hours', true,
    'from', floor(extract(epoch from v_from))::bigint,
    'transactions', v_sum.transactions,
    'created', v_sum.created,
    'oldest', v_sum.oldest,
    'newest', v_sum.newest,
    'pending', v_pending,
    'refused', v_refused,
    'truncated', v_sum.dropped > 0,
    'tally', jsonb_build_object(
      'trades', v_sum.trades,
      'buys', v_sum.buys,
      'sells', v_sum.sells,
      'wallets', coalesce(v_wallets, 0),
      'filling', v_sum.filling,
      'coinRaw', v_sum.coin_raw::text,
      'quoteRaw', v_sum.quote_raw::text,
      'fees', jsonb_build_object(
        'total', jsonb_build_object('xRaw', v_sum.fee_total_x::text, 'yRaw', v_sum.fee_total_y::text),
        'lp', jsonb_build_object('xRaw', v_sum.fee_lp_x::text, 'yRaw', v_sum.fee_lp_y::text),
        'orders', jsonb_build_object('xRaw', v_sum.fee_orders_x::text, 'yRaw', v_sum.fee_orders_y::text),
        'protocol', jsonb_build_object('xRaw', v_sum.fee_protocol_x::text, 'yRaw', v_sum.fee_protocol_y::text),
        'referral', jsonb_build_object('xRaw', v_sum.fee_referral_x::text, 'yRaw', v_sum.fee_referral_y::text),
        'partner', jsonb_build_object('xRaw', v_sum.fee_partner_x::text, 'yRaw', v_sum.fee_partner_y::text)
      ),
      'placed', v_sum.placed,
      'filled', v_sum.filled + coalesce(v_loose.filled, 0),
      'partial', v_sum.partial + coalesce(v_loose.partial, 0),
      'unfilled', v_sum.unfilled + coalesce(v_loose.unfilled, 0),
      'unknown', v_sum.unknown + coalesce(v_loose.unknown, 0),
      'bonusPaid', jsonb_build_object('xRaw', v_sum.bonus_x::text, 'yRaw', v_sum.bonus_y::text),
      'referralPaid', jsonb_build_object('xRaw', v_sum.referral_paid_x::text, 'yRaw', v_sum.referral_paid_y::text),
      'priceFirst', coalesce(to_jsonb(v_first), 'null'::jsonb),
      'priceLast', coalesce(to_jsonb(v_last), 'null'::jsonb)
    )
  );
end;
$$;

-- The v2 answer; the side of an order collected comes from `pro_pool_orders` (the placings of 26 hours), else from
-- its payout.
create or replace function public.pro_pool_fills(p_secret text, p_network text, p_pool text, p_collected_in text, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
set jit = off
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 1000));
  v_txs jsonb;
  v_sides jsonb;
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_pool is null or p_collected_in is null or p_collected_in not in ('output', 'tokenY') then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  with hit as materialized (
    select distinct o.slot, o.signature
      from private.pro_pool_txs o
     cross join lateral jsonb_array_elements(private.pro_pool_list(o.records -> 'collects')) as c(value)
      left join private.pro_pool_orders s on s.key = private.pro_pool_key(p_network, p_pool, c.value ->> 'order')
     where o.network = p_network and o.pool = p_pool and o.has_order
       and private.pro_pool_fill_state(c.value, s.side, p_collected_in) in ('filled', 'partial')
     order by o.slot desc, o.signature desc
     limit v_limit
  ),
  hit_txs as materialized (
    select o.slot, o.signature, o.records
      from private.pro_pool_txs o
      join hit h on h.slot = o.slot and h.signature = o.signature
     where o.network = p_network and o.pool = p_pool
  ),
  collected as (
    select distinct c.value ->> 'order' as id
      from hit_txs t
     cross join lateral jsonb_array_elements(private.pro_pool_list(t.records -> 'collects')) as c(value)
  )
  select (select jsonb_agg(t.records order by t.slot desc, t.signature desc) from hit_txs t),
         (select jsonb_object_agg(k.id, s.side)
            from collected k
            join private.pro_pool_orders s on s.key = private.pro_pool_key(p_network, p_pool, k.id))
    into v_txs, v_sides;
  return jsonb_build_object('ok', true, 'txs', coalesce(v_txs, '[]'::jsonb), 'sides', coalesce(v_sides, '{}'::jsonb));
end;
$$;

-- The broom: a pool's raw rows are its page and what is still to read.
--   * read rows: the newest p_keep (100), the newest p_keep with a trade, the newest 3 × p_keep with an order and the
--     newest p_keep with an order filled (what `pro_pool_fills` shows) stay; the rest go once their key is counted
--     (`pro_pool_seen`) — their numbers are in their hours. One of the day whose key is not counted — written by v7's
--     put, which waited on this file's lock and went on with its own code after it — stays this pass and is added to
--     its hour, once; it goes the next (by the page or by the cap);
--   * rows still to read: older than 26 hours (p_days = 1) go, past a pool's newest ten thousand rows go whatever
--     their age, and those of the last 26 hours are counted in their hour (`dropped`): such a day is a floor;
--   * the hours, the keys counted and the orders' sides past 26 hours go.
-- At most 5 000 rows of each a call, as before.
create or replace function public.pro_pool_purge(
  p_secret text,
  p_network text,
  p_holder text,
  p_days integer,
  p_keep integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '18s'
as $$
declare
  v_now timestamptz := clock_timestamp();
  -- 26-hour floor (p_days = 1) covers STATS_HOURS = 24 with 2h buffer; higher p_days honored directly.
  v_before timestamptz := case
    when coalesce(p_days, 2) <= 1 then v_now - interval '26 hours'
    else v_now - make_interval(days => p_days)
  end;
  v_keep integer := greatest(0, least(coalesce(p_keep, 0), 1000));
  -- A pool's newest rows kept at most, whatever their age (v7).
  v_cap constant integer := 10000;
  v_most constant integer := 5000;
  v_txs integer := 0;
  v_pools integer := 0;
  v_other integer := 0;
  v_count integer := 0;
  v_uncounted jsonb;
  v_folded integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  if not exists (
    select 1 from private.pro_pool_state l
     where l.network = p_network and l.pool = 'lease' and l.lease_holder = p_holder and l.lease_until > v_now
  ) then
    return jsonb_build_object('ok', true, 'purged', false);
  end if;

  -- Per active pool, once: the slots of its p_keep-th newest row, p_keep-th with a trade, 3 × p_keep-th with an order,
  -- p_keep-th with an order filled, and v_cap-th (index seeks on pro_pool_txs_recent_idx, _trades_idx, _orders_idx).
  with pools as (
    select s.pool
      from private.pro_pool_state s
     where s.network = p_network
       and s.pool <> 'lease'
  ),
  edges as (
    select p.pool, k.slot as edge_slot, tr.slot as trade_slot, od.slot as order_slot, fl.slot as fill_slot, c.slot as cap_slot
      from pools p
      left join lateral (
        select t.slot from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool
         order by t.slot desc
         offset greatest(v_keep - 1, 0) limit 1
      ) k on v_keep > 0
      left join lateral (
        select t.slot from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool and t.has_trade
         order by t.slot desc, t.signature desc
         offset greatest(v_keep - 1, 0) limit 1
      ) tr on v_keep > 0
      left join lateral (
        select t.slot from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool and t.has_order
         order by t.slot desc, t.signature desc
         offset greatest(3 * v_keep - 1, 0) limit 1
      ) od on v_keep > 0
      left join lateral (
        select t.slot from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool and t.has_order
           and private.pro_pool_has_fill(p_network, t.pool, t.records)
         order by t.slot desc, t.signature desc
         offset greatest(v_keep - 1, 0) limit 1
      ) fl on v_keep > 0
      left join lateral (
        select t.slot from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool
         order by t.slot desc
         offset v_cap - 1 limit 1
      ) c on true
  ),
  scanned as (
    select t.ctid as id, t.pool, t.signature, t.state,
           -- A read row past the page.
           (
             t.state = 'read'
             and (e.pool is null or v_keep = 0 or (e.edge_slot is not null and t.slot < e.edge_slot))
             and not (t.has_trade and e.pool is not null and v_keep > 0 and (e.trade_slot is null or t.slot >= e.trade_slot))
             and not (t.has_order and e.pool is not null and v_keep > 0 and (e.order_slot is null or t.slot >= e.order_slot))
             and not (
               t.has_order and e.pool is not null and v_keep > 0 and (e.fill_slot is null or t.slot >= e.fill_slot)
               and private.pro_pool_has_fill(p_network, t.pool, t.records)
             )
           ) as paged,
           -- Any row past 26 hours and past the page (v6).
           (
             coalesce(t.block_time, t.seen_at) < v_before
             and (v_keep = 0 or e.pool is null or (e.edge_slot is not null and t.slot < e.edge_slot))
           ) as aged,
           -- Past the cap, whatever its age (v7).
           (e.cap_slot is not null and t.slot < e.cap_slot) as capped
      from private.pro_pool_txs t
      left join edges e on e.pool = t.pool
     where t.network = p_network
  ),
  doomed as materialized (
    -- A read row goes once its key is counted — its numbers are in its hour; one not counted stays this pass. A row
    -- past the day (aged) or still to read goes as it is.
    select s.id,
           s.aged or s.state <> 'read'
             or exists (select 1 from private.pro_pool_seen k where k.key = private.pro_pool_key(p_network, s.pool, s.signature)) as counted
      from scanned s
     where s.paged or s.aged or s.capped
     limit v_most
  ),
  gone as (
    delete from private.pro_pool_txs t using doomed d where t.ctid = d.id and d.counted
    returning t.pool, t.state, t.block_time, t.seen_at
  ),
  lost as (
    -- What of the last 26 hours goes unread: its hour says the day is a floor.
    insert into private.pro_pool_hours as h (network, pool, hour, dropped, updated_at)
    select p_network, g.pool, private.pro_pool_hour(extract(epoch from coalesce(g.block_time, g.seen_at))), count(*)::integer, v_now
      from gone g
     where g.state <> 'read' and coalesce(g.block_time, g.seen_at) >= v_now - interval '26 hours'
     group by 2, 3
    on conflict (network, pool, hour) do update set dropped = h.dropped + excluded.dropped, updated_at = excluded.updated_at
    returning 1
  )
  select (select count(*)::integer from gone),
         (select jsonb_agg(jsonb_build_object(
                   'pool', t.pool,
                   'signature', t.signature,
                   'slot', t.slot,
                   'blockTime', extract(epoch from t.block_time),
                   'records', t.records,
                   'readAt', extract(epoch from coalesce(t.read_at, t.seen_at))
                 ))
            from doomed d
            join private.pro_pool_txs t on t.ctid = d.id
           where not d.counted)
    into v_txs, v_uncounted;

  -- A read row of the day whose key is not counted — v7's put, which waited on this file's lock, wrote it after — is
  -- counted now, once: its key remembered, its numbers added to its hour. The next pass lets it go.
  if v_uncounted is not null then
    with remembered as (
      insert into private.pro_pool_seen as s (key, at)
      select private.pro_pool_key(p_network, r.pool, r.signature), v_now
        from jsonb_to_recordset(v_uncounted) as r(pool text, signature text)
      on conflict (key) do nothing
      returning s.key
    )
    select jsonb_agg(u.value) into v_uncounted
      from jsonb_array_elements(v_uncounted) as u(value)
     where private.pro_pool_key(p_network, u.value ->> 'pool', u.value ->> 'signature') in (select r.key from remembered r);
    if v_uncounted is not null then
      v_folded := private.pro_pool_fold(p_network, v_uncounted, v_now);
    end if;
  end if;

  delete from private.pro_pool_seen s
   where s.ctid in (select x.ctid from private.pro_pool_seen x where x.at < v_now - interval '26 hours' limit v_most);
  get diagnostics v_count = row_count;
  v_other := v_other + v_count;
  delete from private.pro_pool_orders o
   where o.ctid in (select x.ctid from private.pro_pool_orders x where x.at < v_now - interval '26 hours' limit v_most);
  get diagnostics v_count = row_count;
  v_other := v_other + v_count;
  delete from private.pro_pool_loose l
   where l.network = p_network and l.ctid in (select x.ctid from private.pro_pool_loose x where x.network = p_network and x.hour < v_now - interval '27 hours' limit v_most);
  get diagnostics v_count = row_count;
  v_other := v_other + v_count;
  delete from private.pro_pool_hours h
   where h.network = p_network and h.hour < v_now - interval '27 hours';
  get diagnostics v_count = row_count;
  v_other := v_other + v_count;

  delete from private.pro_pool_state s
   where s.network = p_network and s.pool <> 'lease' and s.updated_at < v_before;
  get diagnostics v_pools = row_count;

  return jsonb_build_object('ok', true, 'purged', true, 'txs', v_txs, 'pools', v_pools, 'other', v_other, 'more', v_txs >= v_most, 'folded', v_folded);
end;
$$;

-- The v6 health; `tableBytes` is every pools' table together (the raw rows, the hours, the keys, the orders' sides and
-- the loose collects), each one's size beside it; `oldestSec` — the oldest hour kept.
create or replace function public.pro_pool_health(p_secret text, p_network text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '8s'
as $$
declare
  v_txs bigint := pg_total_relation_size('private.pro_pool_txs');
  v_hours bigint := pg_total_relation_size('private.pro_pool_hours');
  v_seen bigint := pg_total_relation_size('private.pro_pool_seen');
  v_orders bigint := pg_total_relation_size('private.pro_pool_orders');
  v_loose bigint := pg_total_relation_size('private.pro_pool_loose');
  v_db_bytes bigint := pg_database_size(current_database());
  v_live bigint := 0;
  v_dead bigint := 0;
  v_unread bigint := 0;
  v_oldest double precision := null;
begin
  perform private.beta_check_secret(p_secret);
  select coalesce(n_live_tup, 0), coalesce(n_dead_tup, 0)
    into v_live, v_dead
    from pg_stat_user_tables
   where schemaname = 'private' and relname = 'pro_pool_txs';
  select count(*)::bigint
    into v_unread
    from private.pro_pool_txs
   where network = p_network and state <> 'read';
  select extract(epoch from min(hour))
    into v_oldest
    from private.pro_pool_hours
   where network = p_network;
  return jsonb_build_object(
    'ok', true,
    'tableBytes', v_txs + v_hours + v_seen + v_orders + v_loose,
    'tables', jsonb_build_object('txs', v_txs, 'hours', v_hours, 'seen', v_seen, 'orders', v_orders, 'loose', v_loose),
    'dbBytes', v_db_bytes,
    'liveRows', v_live,
    'deadRows', v_dead,
    'unreadRows', v_unread,
    'oldestSec', v_oldest
  );
end;
$$;

-- An alarm's state stored: says whether it changed (`changed`), so the server sends one message when it is raised and
-- one when it falls, whatever instance checks it. A first state stored «off» is not a change.
create or replace function public.pro_pool_alarm(p_secret text, p_network text, p_name text, p_on boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '8s'
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_was boolean;
  v_since timestamptz;
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_network not in ('devnet', 'mainnet') or p_name is null or p_name !~ '^[a-z][a-z0-9_-]{1,40}$' or p_on is null then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  select a.is_on, a.since into v_was, v_since
    from private.pro_pool_alarms a
   where a.network = p_network and a.name = p_name
   for update;
  if v_was is null then
    insert into private.pro_pool_alarms (network, name, is_on, since) values (p_network, p_name, p_on, v_now)
    on conflict (network, name) do nothing;
    return jsonb_build_object('ok', true, 'changed', p_on, 'on', p_on, 'since', floor(extract(epoch from v_now) * 1000)::bigint);
  end if;
  if v_was = p_on then
    return jsonb_build_object('ok', true, 'changed', false, 'on', p_on, 'since', floor(extract(epoch from v_since) * 1000)::bigint);
  end if;
  update private.pro_pool_alarms a set is_on = p_on, since = v_now where a.network = p_network and a.name = p_name;
  return jsonb_build_object('ok', true, 'changed', true, 'on', p_on, 'since', floor(extract(epoch from v_now) * 1000)::bigint);
end;
$$;

revoke all on function public.pro_pool_alarm(text, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.pro_pool_alarm(text, text, text, boolean) to anon;

-- ------------------------------------------------------------ today's data --

-- Writers wait (readers go on) while today's rows are folded: none is read between the fold and the new put.
lock table private.pro_pool_txs in share row exclusive mode;

-- Every read row, pool by pool: its key remembered and, where the key is new, its numbers added to its hour (the
-- placings of a pool before its collects, in the same fold). A row whose key is already remembered is counted already:
-- the file run again adds nothing.
do $$
declare
  v_pool record;
  v_new bigint[];
begin
  for v_pool in select distinct t.network, t.pool from private.pro_pool_txs t where t.state = 'read' loop
    with remembered as (
      insert into private.pro_pool_seen as s (key, at)
      select private.pro_pool_key(t.network, t.pool, t.signature), coalesce(t.read_at, t.seen_at)
        from private.pro_pool_txs t
       where t.network = v_pool.network and t.pool = v_pool.pool and t.state = 'read'
      on conflict (key) do nothing
      returning s.key
    )
    select coalesce(array_agg(r.key), '{}') into v_new from remembered r;
    if cardinality(v_new) > 0 then
      perform private.pro_pool_fold(
        v_pool.network,
        (select jsonb_agg(jsonb_build_object(
                  'pool', t.pool,
                  'signature', t.signature,
                  'slot', t.slot,
                  'blockTime', extract(epoch from t.block_time),
                  'records', t.records,
                  'readAt', extract(epoch from coalesce(t.read_at, t.seen_at))
                ))
           from private.pro_pool_txs t
           join unnest(v_new) as n(key) on n.key = private.pro_pool_key(t.network, t.pool, t.signature)
          where t.network = v_pool.network and t.pool = v_pool.pool and t.state = 'read'),
        clock_timestamp()
      );
    end if;
  end loop;
end;
$$;

-- A pool v7 kept at its newest ten thousand rows (`v_cap` of v7's broom) lost what came before its oldest row kept,
-- and that is in no hour. The hour of that row says so (`dropped`; how many is not known — one marks it), so the pool's
-- day says «≥» until the hour leaves the day, and is whole and exact after.
insert into private.pro_pool_hours as h (network, pool, hour, dropped, updated_at)
select t.network, t.pool, private.pro_pool_hour(extract(epoch from min(coalesce(t.block_time, t.seen_at)))), 1, clock_timestamp()
  from private.pro_pool_txs t
 group by t.network, t.pool
having count(*) >= 10000
on conflict (network, pool, hour) do update set dropped = greatest(h.dropped, excluded.dropped), updated_at = excluded.updated_at;

notify pgrst, 'reload schema';

commit;
