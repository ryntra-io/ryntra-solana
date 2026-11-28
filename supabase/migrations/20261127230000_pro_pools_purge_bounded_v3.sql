-- Ryntra: the DLMM Pro pools' broom, a few thousand rows a call.
--
-- PREPARED 2026-11-27 as a file only. Not applied to any Supabase project.
-- It follows `20261120150000_pro_pools_store_v1.sql` and
-- `20261123120000_pro_pools_flags_v2.sql` and needs them applied first. Until
-- it is applied the indexer's broom is the v1 one: one statement for every old
-- row, which after a pause of days runs past the database's time for a
-- statement — the indexer then writes the days and leaves the broom for the
-- next step (`failed=pro_pool_purge:timeout` in its line), and the table keeps
-- what it should have let go.
--
-- WHAT THIS FILE DOES
--   * Replaces one function, `public.pro_pool_purge`, with the same name,
--     arguments, answer, secret and lease: it lets go of the same rows as
--     before — a pool's transactions older than p_days (never fewer than 2),
--     past its newest p_keep, by v1's own rule — but at most 2 000 of them a call,
--     and says whether more are left (`more`). The indexer calls it once a
--     step, every minute.
--   * Its grants stay as they were (`create or replace` keeps them).
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction, no person's data. No table, index,
--   role or other function is changed; no row is let go that v1 would keep.

begin;

create or replace function public.pro_pool_purge(p_secret text, p_network text, p_holder text, p_days integer, p_keep integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_before timestamptz := v_now - make_interval(days => greatest(coalesce(p_days, 3), 2));
  v_keep integer := greatest(0, least(coalesce(p_keep, 0), 1000));
  v_most constant integer := 2000;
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
  -- v1's own rule, row by row — past the pool's p_keep-th newest row — for at most v_most old rows a call.
  with doomed as (
    select t.ctid as id
      from private.pro_pool_txs t
     where t.network = p_network
       and coalesce(t.block_time, t.seen_at) < v_before
       and (v_keep = 0 or t.slot < coalesce((
         select k.slot from private.pro_pool_txs k
          where k.network = t.network and k.pool = t.pool
          order by k.slot desc
          offset greatest(v_keep - 1, 0) limit 1
       ), 0))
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
