--
-- APPLIED 2026-12-01 to production Supabase (`ryntra`, `lbphobwqzwdkbmyedlwb`) by owner word («1 застосовуй»):
-- reduced `private.pro_pool_txs` from 973 MB → 129 MB (DB 993 MB → 149 MB, −844 MB / −85%).
-- Follows v1..v5 (`20261120150000` .. `20261128100000`).
--
-- WHAT THIS FILE DOES
--   0. Relaxes `pro_pool_txs_check` from `(state = 'read') = (records IS NOT NULL)` to
--      `state = 'read' or records is null` (NOT VALID + VALIDATE) so slim `read` rows
--      may hold `records = NULL` while `unread`/`lost` rows still forbid `records`.
--   1. Replaces `public.pro_pool_txs_put(text, text, text, jsonb, jsonb)` (exact v1
--      signature — no overload): incoming `state = 'read'` rows that hold NO trades,
--      NO placed orders, NO collects and `created = false` (≈92.5% of landed pool txs)
--      are stored with `records = NULL` instead of ~1 KB of empty JSONB.
--      Keeping the slim tombstone preserves `catchUp` signature dedup and `pro_pool_day`
--      transaction counts while eliminating ~95% of TOAST/JSONB bloat.
--   2. Replaces `public.pro_pool_txs_recent` (`p_kind = 'any'`): synthesizes the empty
--      record shape from `(signature, slot, block_time)` when `records IS NULL` so
--      `catchUp` sees every already-read signature without re-fetching from Helius.
--   3. Replaces `public.pro_pool_purge`:
--      - lowers retention floor from 2 days to 1 day (26h window covers STATS_HOURS = 24);
--      - computes per-pool `edge_slot` once per active pool via LATERAL index seeks
--        (no per-row correlated subquery and no full-table `row_number()` sort);
--      - raises per-call deletion cap from 2 000 to 5 000 rows (`statement_timeout = '18s'`).
--   4. Adds `public.pro_pool_health(p_secret, p_network)` (SECURITY DEFINER, secret-gated,
--      granted to `anon`) returning table size, database size, live/dead tuple estimates,
--      unread backlog count, and oldest read block_time (index-backed) for operator alerts.
--   5. Notifies PostgREST (`notify pgrst, 'reload schema'`) so the new RPC and hoisted
--      `statement_timeout` take effect immediately.
--
-- OPTIONAL ONE-TIME SPACE RECLAIM (owner runs in chunks AFTER applying v6):
--   UPDATE private.pro_pool_txs
--      SET records = NULL
--    WHERE ctid IN (
--      SELECT ctid FROM private.pro_pool_txs
--       WHERE state = 'read' AND records IS NOT NULL
--         AND NOT has_trade AND NOT has_order
--         AND coalesce(records -> 'created' = 'true'::jsonb, false) = false
--       LIMIT 10000
--    );
--   -- Repeat until 0 rows, then run VACUUM (or VACUUM FULL during a quiet window).

begin;

set local lock_timeout = '5s';

-- Allow slim `read` tombstones (`records IS NULL`) while keeping `unread`/`lost` strictly `records IS NULL`.
alter table private.pro_pool_txs drop constraint if exists pro_pool_txs_check;
alter table private.pro_pool_txs add constraint pro_pool_txs_check check (state = 'read' or records is null) not valid;

-- Exact v1 signature (text, text, text, jsonb, jsonb) so PostgREST has zero ambiguous overloads.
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
  v_count integer := 0;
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
    from jsonb_to_recordset(p_txs) as x(pool text, signature text, slot bigint, "blockTime" double precision, state text, misses integer, records jsonb)
  on conflict (network, pool, signature) do update
     set state = excluded.state,
         misses = excluded.misses,
         lost_at = excluded.lost_at,
         records = excluded.records,
         read_at = excluded.read_at
   where t.state <> 'read' and excluded.state <> 'unread';
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'written', true, 'rows', v_count);
end;
$$;

-- Synthesizes minimal TapeTxRecords on `p_kind = 'any'` when an empty read row kept `records = NULL`.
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
  end if;
  select count(*)::integer, (count(*) filter (where t.misses >= v_tries))::integer into v_pending, v_refused
    from private.pro_pool_txs t
   where t.network = p_network and t.pool = p_pool and t.state <> 'read'
     and (p_since is null or t.block_time is null or t.block_time >= p_since);
  return jsonb_build_object('ok', true, 'txs', coalesce(v_txs, '[]'::jsonb), 'pending', v_pending, 'refused', v_refused);
end;
$$;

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
  v_most constant integer := 5000;
  v_txs integer := 0;
  v_pools integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  if not exists (
    select 1 from private.pro_pool_state l
     where l.network = p_network and l.pool = 'lease' and l.lease_holder = p_holder and l.lease_until > v_now
  ) then
    return jsonb_build_object('ok', true, 'purged', false);
  end if;

  -- Compute per-pool keep threshold ONCE per active pool via LATERAL index seek on pro_pool_txs_recent_idx.
  with pools as (
    select s.pool
      from private.pro_pool_state s
     where s.network = p_network
       and s.pool <> 'lease'
  ),
  edges as (
    select p.pool, k.slot as edge_slot
      from pools p
      left join lateral (
        select t.slot
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool
         order by t.slot desc
         offset greatest(v_keep - 1, 0) limit 1
      ) k on v_keep > 0
  ),
  doomed as (
    select t.ctid as id
      from private.pro_pool_txs t
      left join edges e on e.pool = t.pool
     where t.network = p_network
       and coalesce(t.block_time, t.seen_at) < v_before
       and (
         v_keep = 0
         or e.pool is null
         or (e.edge_slot is not null and t.slot < e.edge_slot)
       )
     limit v_most
  )
  delete from private.pro_pool_txs t using doomed d where t.ctid = d.id;
  get diagnostics v_txs = row_count;

  delete from private.pro_pool_state s
   where s.network = p_network and s.pool <> 'lease' and s.updated_at < v_before;
  get diagnostics v_pools = row_count;

  return jsonb_build_object('ok', true, 'purged', true, 'txs', v_txs, 'pools', v_pools, 'more', v_txs >= v_most);
end;
$$;

create or replace function public.pro_pool_health(p_secret text, p_network text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '8s'
as $$
declare
  v_table_bytes bigint := 0;
  v_db_bytes bigint := 0;
  v_live bigint := 0;
  v_dead bigint := 0;
  v_unread bigint := 0;
  v_oldest double precision := null;
begin
  perform private.beta_check_secret(p_secret);
  select pg_total_relation_size('private.pro_pool_txs'), pg_database_size(current_database())
    into v_table_bytes, v_db_bytes;
  select coalesce(n_live_tup, 0), coalesce(n_dead_tup, 0)
    into v_live, v_dead
    from pg_stat_user_tables
   where schemaname = 'private' and relname = 'pro_pool_txs';
  select count(*)::bigint
    into v_unread
    from private.pro_pool_txs
   where network = p_network and state <> 'read';
  -- Index-backed read over `pro_pool_txs_day_idx` (network, pool, block_time) where state = 'read'.
  select extract(epoch from min(block_time))
    into v_oldest
    from private.pro_pool_txs
   where network = p_network and state = 'read' and block_time is not null;
  return jsonb_build_object(
    'ok', true,
    'tableBytes', v_table_bytes,
    'dbBytes', v_db_bytes,
    'liveRows', v_live,
    'deadRows', v_dead,
    'unreadRows', v_unread,
    'oldestSec', v_oldest
  );
end;
$$;

revoke all on function public.pro_pool_health(text, text) from public, anon, authenticated, service_role;
grant execute on function public.pro_pool_health(text, text) to anon;

notify pgrst, 'reload schema';

commit;

alter table private.pro_pool_txs validate constraint pro_pool_txs_check;
