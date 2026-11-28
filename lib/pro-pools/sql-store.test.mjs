import assert from "node:assert/strict";
import test from "node:test";

/*
 * The migrations themselves, run: the files applied to a throwaway database (`./fixtures/database.mjs` — a Postgres
 * server of one's own named by `RYNTRA_PRO_POOLS_PG`, or PGlite where `RYNTRA_PGLITE_DIR` names a folder whose
 * `node_modules` holds `@electric-sql/pglite`), and the indexer and the answers run over their own functions through
 * the store's adapter — the same code the deployment runs, only the transport is local. Once with v1 alone (the
 * server's old way: the day counted from the records), once with v2 on top (the day counted in the database). Skipped
 * where no database can be made; it never touches a real one.
 */

const { proPoolsDatabase, noDatabase: skip, SECRET } = await import("./fixtures/database.mjs");

const MAINNET = "mainnet";

for (const migrations of [["v1"], ["v1", "v2"], ["v1", "v2", "v3"], ["v1", "v2", "v3", "v4"], ["v1", "v2", "v3", "v4", "v5"]]) test(`the migrations ${migrations.join(" + ")} applied: the indexer and the answers over the database's own functions`, { skip }, async () => {
  const { indexerStep, INDEXER_LIMITS: SERVED_LIMITS } = await import("./indexer.server.ts");
  /* A changed pool counted every step, as before 28.11: these steps are about the database's own functions. */
  const INDEXER_LIMITS = { ...SERVED_LIMITS, countEvery: 0, recount: 120_000, countConcurrency: 6 };
  const { daysAnswer, tapeAnswer } = await import("./answers.server.ts");
  const { createSupabaseProStore } = await import("./supabase-store.ts");
  const { ProStoreUnavailable } = await import("./store.ts");
  const tape = await import("./tape.ts");
  const { chain, rowOf, addressOf } = await import("./fixtures/synthetic.mjs");

  const db = await proPoolsDatabase(migrations);
  try {
  const { rpc } = db;
  const store = createSupabaseProStore(rpc(SECRET));
  await assert.rejects(createSupabaseProStore(rpc("not-the-secret")).states(MAINNET), ProStoreUnavailable, "without the secret nothing answers");

  /* The database keeps its own clock, so the node's transactions land around now. */
  const nowS = Math.floor(Date.now() / 1000);
  const node = chain();
  const rows = ["BUSY", "QUIET"].map(rowOf);
  node.land("BUSY", nowS - 30 * 3600);
  for (let minute = 40; minute >= 1; minute -= 1) node.land("BUSY", nowS - minute * 60);
  node.land("QUIET", nowS - 48 * 3600);
  /* No gap between steps here: the test does not wait a minute. */
  const limits = { ...INDEXER_LIMITS, gapS: 0, readsPerStep: 25 };
  const step = () => indexerStep({ network: MAINNET, store, source: node.source, pools: async () => rows, limits });
  const memory = { days: async () => assert.fail("the store answers"), view: async () => assert.fail("the store answers") };
  const usd = async () => (await store.states(MAINNET)).pools.get(addressOf("BUSY"))?.summary?.stats.volume.usd ?? null;

  /* Before any step the store is there and empty: memory would answer, and a step is asked for. */
  const before = await daysAnswer({ network: MAINNET, store, pools: async () => rows, memory: async (asked) => ({ answer: { network: MAINNET, at: new Date().toISOString(), fresh: 300, days: asked.map((row) => ({ pool: row.address, state: "counting", at: null })) }, refresh: null }) });
  assert.deepEqual([before.from, before.step], ["memory", true]);

  /* Two steps at once: one runs. Then step by step the number only grows, to the whole day. */
  const [one, two] = await Promise.all([step(), step()]);
  assert.deepEqual([one.ran, two.ran].sort(), [false, true]);
  assert.equal([one, two].find((report) => !report.ran).reason, "lease");
  const seen = [await usd()];
  assert.equal(seen[0], 2500, "twenty-five read of the day's forty: a floor");
  node.land("BUSY", nowS - 5);
  for (let turn = 0; turn < 3; turn += 1) {
    const report = await step();
    assert.equal(report.ran, true);
    seen.push(await usd());
  }
  for (let at = 1; at < seen.length; at += 1) assert.ok(seen[at] >= seen[at - 1], `the number fell: ${seen.join(", ")}`);
  assert.equal(seen.at(-1), 4100);
  assert.equal(node.calls.events, 43, "each transaction read from the node once: forty-one of the day, and one before it for each pool's page");
  const idle = await step();
  assert.deepEqual([idle.ran, idle.listed, idle.read, idle.purged], [true, 0, 0, 0], "a step with nothing new reads and lets go of nothing");

  /* The table and the page read one row. */
  const days = await daysAnswer({ network: MAINNET, store, pools: async () => rows, memory: memory.days });
  assert.equal(days.from, "store");
  assert.ok(tape.isProDaysAnswer(days.answer));
  const [busy, quiet] = days.answer.days;
  assert.deepEqual([busy.state, busy.stats.volume.usd, busy.stats.trades.count, busy.depth.whole, busy.depth.stop], ["ready", 4100, 41, true, "window"]);
  assert.deepEqual([quiet.state, quiet.stats.volume.usd, quiet.depth.whole], ["ready", 0, true]);
  const page = await tapeAnswer({ network: MAINNET, store, row: rows[0], kind: "stats", limit: 50, memory: memory.view });
  assert.ok(tape.isProStatsAnswer(page.body));
  assert.deepEqual(page.body.stats, busy.stats);
  const trades = await tapeAnswer({ network: MAINNET, store, row: rows[0], kind: "trades", limit: 5, memory: memory.view });
  assert.ok(tape.isProTradesAnswer(trades.body));
  assert.deepEqual(trades.body.trades.map((trade) => node.labelOf(trade.signature)), ["BUSY42", "BUSY41", "BUSY40", "BUSY39", "BUSY38"]);
  const fills = await tapeAnswer({ network: MAINNET, store, row: rows[0], kind: "fills", limit: 5, memory: memory.view });
  assert.deepEqual([fills.from, fills.body.fills], ["store", []]);

  /* Rows as the database holds them: every one read, with its records; nothing else of the schema was written to. */
  const kept = await db.query(`select state, count(*)::int as n, bool_and(records is not null and read_at is not null) as full from private.pro_pool_txs group by state`);
  assert.deepEqual(kept, [{ state: "read", n: 43, full: true }]);
  const pools = await db.query(`select pool, summary is not null as counted, fails, lease_holder from private.pro_pool_state order by pool = 'lease', pool`);
  assert.deepEqual(pools.map((row) => [row.pool === "lease" ? "lease" : "pool", row.counted, row.fails, row.lease_holder]), [["pool", true, 0, null], ["pool", true, 0, null], ["lease", false, 0, null]]);

  /* Three days on, the broom: the day's rows go, the last hundred of a pool stay only up to `tapeMin`. */
  await db.exec(`update private.pro_pool_txs set block_time = block_time - interval '4 days', seen_at = seen_at - interval '4 days'`);
  const swept = await indexerStep({ network: MAINNET, store, source: node.source, pools: async () => rows, limits: { ...limits, tapeMin: 3 } });
  assert.deepEqual([swept.ran, swept.purged], [true, 39]);
  const left = await db.query(`select count(*)::int as n from private.pro_pool_txs`);
  assert.equal(left[0].n, 4, "the newest three of the busy pool and the quiet pool's one");
  } finally {
    await db.close();
  }
});

test("the broom's file: one transaction, the same function a few thousand rows a call, nothing else changed", async () => {
  const { migrationText } = await import("./fixtures/database.mjs");
  const sql = migrationText("v3");
  assert.match(sql, /^begin;$/m);
  assert.match(sql, /^commit;$/m);
  const code = sql.replace(/^\s*--.*$/gm, "");
  assert.deepEqual([...code.matchAll(/create (?:or replace )?function\s+([\w.]+)/g)].map((m) => m[1]), ["public.pro_pool_purge"], "one function, the broom");
  assert.match(code, /create or replace function public\.pro_pool_purge\(p_secret text, p_network text, p_holder text, p_days integer, p_keep integer\)/, "the same arguments");
  assert.match(code, /perform private\.beta_check_secret\(p_secret\)/);
  assert.match(code, /l\.lease_holder = p_holder/, "only the lease's holder");
  assert.match(code, /limit v_most/);
  assert.doesNotMatch(code, /\b(drop|truncate|grant|revoke|alter|create table|create index|create role)\b/i, "no table, index, role or grant touched");
});

test("the indexer's time file: one transaction, its own statement time for the four functions only it calls, nothing else", async () => {
  const { migrationText } = await import("./fixtures/database.mjs");
  const code = migrationText("v4").replace(/^\s*--.*$/gm, "");
  assert.match(code, /^begin;$/m);
  assert.match(code, /^commit;$/m);
  const altered = [...code.matchAll(/alter function public\.(pro_pool_\w+)\([^)]*\) set statement_timeout = '(\d+)s';/g)].map((m) => [m[1], Number(m[2])]);
  assert.deepEqual(altered.map(([name]) => name).sort(), ["pro_pool_day", "pro_pool_purge", "pro_pool_state_put", "pro_pool_txs_put"]);
  assert.ok(altered.every(([, seconds]) => seconds * 1000 < 20_000), "under the indexer's own wait for an answer");
  assert.match(code, /^notify pgrst, 'reload schema';$/m, "the Data API reads the settings again");
  assert.equal(code.replace(/alter function [^;]+;/g, "").replace(/notify pgrst, 'reload schema';/, "").replace(/begin;|commit;/g, "").trim(), "", "nothing but the four settings");
});

test("the light unread file: one transaction, the same function without `select *`, the indexer's time, nothing else", async () => {
  const { migrationText } = await import("./fixtures/database.mjs");
  const code = migrationText("v5").replace(/^\s*--.*$/gm, "");
  assert.match(code, /^begin;$/m);
  assert.match(code, /^commit;$/m);
  assert.deepEqual([...code.matchAll(/create (?:or replace )?function\s+([\w.]+)/g)].map((m) => m[1]), ["public.pro_pool_txs_unread"], "one function, the unread");
  assert.match(code, /create or replace function public\.pro_pool_txs_unread\(p_secret text, p_network text, p_limit integer\)/, "the same arguments");
  assert.match(code, /perform private\.beta_check_secret\(p_secret\)/);
  assert.match(code, /set statement_timeout = '18s'/, "the indexer's time, under its 20-second wait");
  assert.doesNotMatch(code, /select \*/i, "no row read whole");
  assert.match(code, /^notify pgrst, 'reload schema';$/m);
  assert.doesNotMatch(code, /\b(drop|truncate|grant|revoke|create table|create index|create role|insert|update|delete)\b/i, "no table, index, role, grant or row touched");
});

test("the light unread answers as before: the same rows, fields and order with and without v5", { skip }, async () => {
  const before = await proPoolsDatabase(["v1", "v2", "v3", "v4"]);
  const after = await proPoolsDatabase(["v1", "v2", "v3", "v4", "v5"]);
  try {
    const seed = `
      insert into private.pro_pool_txs (network, pool, signature, slot, block_time, state, misses, lost_at, records, seen_at, read_at)
      select 'mainnet', rpad('Poo' || (n % 3 + 1), 32, 'x'), rpad('Sig' || translate(n::text, '0', 'z') || 'y', 40, 'x'),
             1000 + (n / 2), case when n % 11 = 0 then null else timestamptz '2026-11-28 06:00:00+00' - make_interval(mins => n) end,
             case when n % 5 = 0 then 'read' when n % 7 = 0 then 'lost' else 'unread' end,
             n % 4, case when n % 7 = 0 and n % 5 <> 0 then timestamptz '2026-11-28 06:00:00+00' - make_interval(mins => n) end,
             case when n % 5 = 0 then jsonb_build_object('signature', n, 'pad', repeat('x', 900)) end,
             timestamptz '2026-11-28 06:00:00+00', case when n % 5 = 0 then timestamptz '2026-11-28 06:00:00+00' end
        from generate_series(1, 120) n;
      insert into private.pro_pool_txs (network, pool, signature, slot, state, misses, records, seen_at)
      values ('devnet', rpad('Poo1', 32, 'x'), rpad('Devnet', 40, 'x'), 5000, 'unread', 0, null, timestamptz '2026-11-28 06:00:00+00');`;
    await before.exec(seed);
    await after.exec(seed);
    for (const limit of [1, 10, 50, 5000]) {
      const [was, now] = await Promise.all([before.rpc(SECRET)("pro_pool_txs_unread", { p_network: MAINNET, p_limit: limit }), after.rpc(SECRET)("pro_pool_txs_unread", { p_network: MAINNET, p_limit: limit })]);
      assert.equal(was.ok && now.ok, true);
      assert.deepEqual(now.data, was.data, `p_limit=${limit}`);
    }
    const refused = await after.rpc("not-the-secret")("pro_pool_txs_unread", { p_network: MAINNET, p_limit: 10 });
    assert.equal(refused.ok, false, "without the secret nothing answers");
    const settings = await after.query(`select proconfig from pg_proc where proname = 'pro_pool_txs_unread'`);
    assert.ok(settings[0].proconfig.includes("statement_timeout=18s"));
  } finally {
    await before.close();
    await after.close();
  }
});
