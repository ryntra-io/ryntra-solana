--
-- PREPARED 2026-12-06 as a file.
-- Follows v6 (`20261201000000_pro_pools_slim_v6.sql`) and needs it applied first.
--
-- WHY
--   06.12 the market of the listed pools ran at ~24 thousand transactions an hour (order bots on six to eight
--   pools, 60–90 thousand a day each). With the 26-hour window (v6, `keepDays: 1`) and an indexer that reads all
--   of it, `private.pro_pool_txs` heads for ~930 MB again — the small database that choked on 28.11.
--
-- WHAT THIS FILE DOES
--   * Replaces one function, `public.pro_pool_purge`, with the same name, arguments, answer, secret, lease and
--     statement time. It lets go of what v6 lets go of, and besides, of a pool's rows past its newest ten thousand
--     (`v_cap`), whatever their age — at most 5 000 rows a call, as before. The indexer (`INDEXER_LIMITS.dayCap`)
--     counts such a pool's day as a floor («≥»), never as whole.
--   * Its grants stay as they were (`create or replace` keeps them). No `notify pgrst`: the arguments are the same.
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction, no person's data. No table, index, role or other function is changed.

begin;

set local lock_timeout = '5s';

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
  -- A pool's newest rows kept at most, whatever their age (`INDEXER_LIMITS.dayCap`).
  v_cap constant integer := 10000;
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

  -- Per active pool, once: the slot of its p_keep-th newest row and of its v_cap-th (index seeks on pro_pool_txs_recent_idx).
  with pools as (
    select s.pool
      from private.pro_pool_state s
     where s.network = p_network
       and s.pool <> 'lease'
  ),
  edges as (
    select p.pool, k.slot as edge_slot, c.slot as cap_slot
      from pools p
      left join lateral (
        select t.slot
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool
         order by t.slot desc
         offset greatest(v_keep - 1, 0) limit 1
      ) k on v_keep > 0
      left join lateral (
        select t.slot
          from private.pro_pool_txs t
         where t.network = p_network and t.pool = p.pool
         order by t.slot desc
         offset v_cap - 1 limit 1
      ) c on true
  ),
  doomed as (
    select t.ctid as id
      from private.pro_pool_txs t
      left join edges e on e.pool = t.pool
     where t.network = p_network
       and (
         (
           coalesce(t.block_time, t.seen_at) < v_before
           and (
             v_keep = 0
             or e.pool is null
             or (e.edge_slot is not null and t.slot < e.edge_slot)
           )
         )
         or (e.cap_slot is not null and t.slot < e.cap_slot)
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

commit;
