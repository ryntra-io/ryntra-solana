-- Ryntra: the DLMM Pro pools' indexer reads its unread rows light.
--
-- PREPARED 2026-11-28 as a file only.
-- It follows
-- `20261120150000_pro_pools_store_v1.sql`, `20261123120000_pro_pools_flags_v2.sql`,
-- `20261127230000_pro_pools_purge_bounded_v3.sql` and
-- `20261127233000_pro_pools_function_time_v4.sql` and needs them applied first.
--
-- WHY
--   From 06:00 UTC 28.11 every step of the indexer stopped at its third call:
--   `failed=pro_pool_txs_unread:timeout`. The function picks the newest
--   unread rows with `select *` — every column of every row, the transaction's
--   decoded records among them — and then keeps seven of them. On the
--   production database, 5 000 rows took 13.4 s that way and 0.41 s with the
--   seven columns alone (EXPLAIN ANALYZE, 28.11, the same index and plan). The
--   call runs as `anon`, whose statement time is 3 s; it was cut every step,
--   the step read nothing, and the pools' days stood still.
--
-- WHAT THIS FILE DOES
--   * Replaces `public.pro_pool_txs_unread` with the same name, arguments,
--     secret, answer and order: the subquery names the seven columns the
--     answer uses instead of `*`.
--   * Gives it the indexer's statement time, 18 seconds, as v4 gave the other
--     functions only the indexer calls (under the indexer's 20-second wait).
--   * Its grants stay as they were (`create or replace` keeps them).
--   * Asks the Data API to read its schema again (`notify pgrst`).
--
-- HOW TO SEE IT HOLD
--   The indexer's line (`pro-pools step …`) stops saying
--   `failed=pro_pool_txs_unread:timeout` and says `step ran … reads=…`.
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction, no person's data. No table, index, role,
--   grant or other function is changed; no row is written or let go.

begin;

create or replace function public.pro_pool_txs_unread(p_secret text, p_network text, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '18s'
as $$
begin
  perform private.beta_check_secret(p_secret);
  return jsonb_build_object('ok', true, 'txs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'pool', u.pool,
      'signature', u.signature,
      'slot', u.slot,
      'blockTime', floor(extract(epoch from u.block_time))::bigint,
      'state', u.state,
      'misses', u.misses,
      'lostAt', floor(extract(epoch from u.lost_at) * 1000)::bigint
    ) order by u.slot desc, u.signature desc)
      from (
        select t.pool, t.signature, t.slot, t.block_time, t.state, t.misses, t.lost_at
          from private.pro_pool_txs t
         where t.network = p_network and t.state <> 'read'
         order by t.slot desc, t.signature desc
         limit greatest(1, least(coalesce(p_limit, 1000), 5000))
      ) u
  ), '[]'::jsonb));
end;
$$;

notify pgrst, 'reload schema';

commit;
