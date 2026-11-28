-- Ryntra: what went into each pool position, kept in the database.
--
-- PREPARED 2026-11-25 as a file only. Not applied to any Supabase project.
-- Until it is applied the route answers as before it was there, from the
-- instance's own memory (`lib/earn/entries-store.ts`): a function that is not
-- there is a store that did not answer, and the chain is read again.
--
-- WHAT THIS FILE DOES
--   * One table, nothing else of the schema touched:
--     `private.earn_position_entries` — one row per position and source:
--     `chain` — the engine's fold of the position's public history on the
--     chain (DLMM Pro: the fold and where it was read to; DLMM: the entry);
--     `device` — what the device that opened the position kept, written only
--     by the server after the wallet proved itself and only for a position
--     the wallet holds on the chain (`owner` keeps which wallet wrote it).
--     The two sources are separate rows: a device's row never replaces the
--     chain's, and the server answers with the chain's first.
--     Row level security forced, no policies, every grant revoked.
--   * The server reads and writes only through the two
--     `public.earn_entries_*` functions below, each gated by the app secret
--     (`private.beta_check_secret`) and each one transaction, the same way the
--     DLMM Pro pools' store is (`20261120150000_pro_pools_store_v1.sql`).
--     Neither takes a table's name or a statement; each takes at most 96 rows.
--
-- WHAT IT DOES NOT DO
--   No money, no key, no transaction. The positions are public facts of a
--   public chain; a device's row holds amounts of the wallet's own position
--   and the wallet's public address. No existing table, function or row is
--   changed.

begin;

create table private.earn_position_entries (
  network text not null check (network in ('devnet', 'mainnet')),
  kind text not null check (kind in ('pro', 'dlmm')),
  position text not null check (position ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  source text not null check (source in ('chain', 'device')),
  status text not null check (status in ('known', 'changed', 'unknown')),
  payload jsonb,
  owner text check (owner is null or owner ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
  checked_at timestamptz not null,
  created_at timestamptz not null,
  primary key (network, kind, position, source),
  -- A device's row always names the proven wallet that wrote it; the chain's never does.
  check ((source = 'device') = (owner is not null)),
  check (payload is null or octet_length(payload::text) <= 16384)
);

alter table private.earn_position_entries enable row level security;
alter table private.earn_position_entries force row level security;
revoke all privileges on table private.earn_position_entries from public, anon, authenticated, service_role;

-- ------------------------------------------------------- the server's API --

-- The rows of the positions asked for (both sources), with how long ago each was written on the database's own clock.
create function public.earn_entries_read(p_secret text, p_network text, p_keys jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_network not in ('devnet', 'mainnet') or p_keys is null or jsonb_typeof(p_keys) <> 'array' or jsonb_array_length(p_keys) > 96 then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  return jsonb_build_object(
    'ok', true,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'kind', e.kind,
        'position', e.position,
        'source', e.source,
        'status', e.status,
        'payload', e.payload,
        'owner', e.owner,
        'checkedAgo', greatest(0, floor(extract(epoch from (v_now - e.checked_at)) * 1000))::bigint
      ))
        from private.earn_position_entries e
        join jsonb_to_recordset(p_keys) as k(kind text, position text) on k.kind = e.kind and k.position = e.position
       where e.network = p_network
    ), '[]'::jsonb)
  );
end;
$$;

-- Writes rows: a row replaces only the row of its own position and source. A device's row must name its wallet.
create function public.earn_entries_write(p_secret text, p_network text, p_rows jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_count integer := 0;
begin
  perform private.beta_check_secret(p_secret);
  if p_network is null or p_network not in ('devnet', 'mainnet') or p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 96 then
    return jsonb_build_object('ok', false, 'error', 'bad_request');
  end if;
  insert into private.earn_position_entries as e (network, kind, position, source, status, payload, owner, checked_at, created_at)
  select p_network, x.kind, x.position, x.source, x.status, nullif(x.payload, 'null'::jsonb), x.owner, v_now, v_now
    from jsonb_to_recordset(p_rows) as x(kind text, position text, source text, status text, payload jsonb, owner text)
  on conflict (network, kind, position, source) do update
     set status = excluded.status, payload = excluded.payload, owner = excluded.owner, checked_at = excluded.checked_at;
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'rows', v_count);
end;
$$;

revoke all on function public.earn_entries_read(text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.earn_entries_write(text, text, jsonb) from public, anon, authenticated, service_role;

grant execute on function public.earn_entries_read(text, text, jsonb) to anon;
grant execute on function public.earn_entries_write(text, text, jsonb) to anon;

commit;
