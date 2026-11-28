-- Ryntra: the entries' broom — rows of pool positions nobody asked about let go.
--
-- PREPARED 2026-11-25 as a file only. Not applied to any Supabase project.
-- It follows `20261125120000_earn_position_entries_v1.sql` (the table it
-- tidies) and needs it applied first. Until it is applied the cron's call is a
-- store that did not answer: nothing is let go, and nothing else changes.
--
-- WHAT THIS FILE DOES
--   * One index on `private.earn_position_entries (checked_at)`, so the broom
--     reads only the old rows.
--   * One function, `public.earn_entries_purge`, gated by the app secret
--     (`private.beta_check_secret`), the same way the DLMM Pro pools' broom is
--     (`pro_pool_purge`, `20261120150000_pro_pools_store_v1.sql`). It lets go of
--     rows not written for p_days (never fewer than 7): a position nobody
--     asked about since — closed, or named once at random. A device's row
--     stays while the chain's row of the same position is still written
--     within those days: what only the opening device could say is kept while
--     the position is still looked at. At most 5 000 rows a call, oldest first.
--     It takes no table's name and no statement.
--   * One function, `public.earn_entries_touch`, gated the same way: a
--     device's rows of the positions an answer was asked about are marked as
--     asked about now (`checked_at`), once a day at most — so a device's row
--     of a position still asked about stays even where the chain keeps no row
--     of it (a DLMM position Meteora's index says nothing of). It changes no
--     row's status, payload or owner, and never a chain's row: a chain row's
--     age is when the chain was last read.
--   * The server calls the broom once an hour from the existing DLMM Pro
--     pools' cron (`/api/cron/pro-pools`, `lib/earn/entries-node.server.ts`),
--     and the mark from the entries' answer (`lib/earn/entries.server.ts`).
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction. No other table, function or row is
--   changed; a row let go is read again from the public chain the next time
--   its position is asked about.

begin;

create index earn_position_entries_checked_at on private.earn_position_entries (checked_at);

create function public.earn_entries_purge(p_secret text, p_days integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before timestamptz := clock_timestamp() - make_interval(days => greatest(coalesce(p_days, 30), 7));
  v_rows integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  delete from private.earn_position_entries e
   where (e.network, e.kind, e.position, e.source) in (
     select o.network, o.kind, o.position, o.source
       from private.earn_position_entries o
      where o.checked_at < v_before
        and not (
          o.source = 'device'
          and exists (
            select 1 from private.earn_position_entries c
             where c.network = o.network and c.kind = o.kind and c.position = o.position
               and c.source = 'chain' and c.checked_at >= v_before
          )
        )
      order by o.checked_at
      limit 5000
   )
     -- A row written or marked again since it was picked (a write at the same moment) stays.
     and e.checked_at < v_before;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('ok', true, 'rows', v_rows);
end;
$$;

-- A device's rows of the positions asked about, marked as asked about now — those last marked or written a day ago or more.
create function public.earn_entries_touch(p_secret text, p_network text, p_keys jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_rows integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_network not in ('devnet', 'mainnet') or p_keys is null or jsonb_typeof(p_keys) <> 'array' or jsonb_array_length(p_keys) > 96 then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  update private.earn_position_entries e
     set checked_at = v_now
    from (select distinct k.kind, k.position from jsonb_to_recordset(p_keys) as k(kind text, position text)) as k
   where e.network = p_network
     and e.source = 'device'
     and e.kind = k.kind
     and e.position = k.position
     and e.checked_at < v_now - interval '1 day';
  get diagnostics v_rows = row_count;
  return jsonb_build_object('ok', true, 'rows', v_rows);
end;
$$;

revoke all on function public.earn_entries_purge(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.earn_entries_touch(text, text, jsonb) from public, anon, authenticated, service_role;

grant execute on function public.earn_entries_purge(text, integer) to anon;
grant execute on function public.earn_entries_touch(text, text, jsonb) to anon;

commit;
