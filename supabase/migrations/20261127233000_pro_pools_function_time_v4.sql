-- Ryntra: the DLMM Pro pools' indexer gets the time its own calls need.
--
-- PREPARED 2026-11-27 as a file only. Not applied to any Supabase project.
-- It follows `20261120150000_pro_pools_store_v1.sql` and
-- `20261123120000_pro_pools_flags_v2.sql` and needs them applied first.
--
-- WHY
--   The server calls these functions through the Data API as `anon`, whose
--   statement time is short. The busiest pools' day (`pro_pool_day` over
--   tens of thousands of rows) runs past it every step: the indexer logs
--   `uncounted=… failed=pro_pool_day:timeout`, those pools keep the day
--   counted before, and their table cells fall back to the server's own
--   partial count («≥»).
--
-- WHAT THIS FILE DOES
--   * Gives four functions that only the indexer calls their own statement
--     time, 18 seconds — under the indexer's 20-second wait for an answer:
--     `pro_pool_day`, `pro_pool_txs_put`, `pro_pool_state_put`,
--     `pro_pool_purge`. The Data API (PostgREST 12.2 or later, with its
--     `db-hoisted-tx-settings` as they come, which name `statement_timeout`)
--     applies a function's own statement time when it calls it; every other
--     call keeps the role's time. Postgres alone would not: a function's own
--     setting does not lengthen the statement already running.
--   * Asks the Data API to read its schema again (`notify pgrst`), so the
--     settings hold from the next call.
--
-- HOW TO SEE IT HOLD
--   The indexer's line (`pro-pools step …`) stops saying
--   `failed=pro_pool_day:timeout` and `uncounted=`; the busiest pools' days
--   come back whole. If it still says so, the project's Data API does not
--   hoist the setting, and this file changes nothing.
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction, no person's data. No table, index,
--   role, grant or function body is changed; the answers people read keep
--   the role's time.

begin;

alter function public.pro_pool_day(text, text, text, timestamptz, integer, text) set statement_timeout = '18s';
alter function public.pro_pool_txs_put(text, text, text, jsonb, jsonb) set statement_timeout = '18s';
alter function public.pro_pool_state_put(text, text, text, jsonb) set statement_timeout = '18s';
alter function public.pro_pool_purge(text, text, text, integer, integer) set statement_timeout = '18s';

notify pgrst, 'reload schema';

commit;
