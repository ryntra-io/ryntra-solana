import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { daysAnswer, ANSWER_LIMITS } = await import("./answers.server.ts");
const { geckoPoolToDayEntry, readGeckoProDays, resetGeckoProDaysCache } = await import("./gecko-fallback.server.ts");
const { indexerStep, INDEXER_LIMITS } = await import("./indexer.server.ts");
const { createSupabaseProStore } = await import("./supabase-store.ts");
const { isProDaysAnswer } = await import("./tape.ts");
const { chain, rowOf } = await import("./fixtures/synthetic.mjs");
const { createMemoryProStore } = await import("./store.ts");

test("GeckoTerminal batch parser maps 24h volume & swap counts and keeps fees honestly null", () => {
  const now = Date.UTC(2026, 10, 30, 21, 0, 0);
  const addr = "11111111111111111111111111111111";
  const entry = geckoPoolToDayEntry(
    {
      attributes: {
        address: addr,
        volume_usd: { h24: "18420.55" },
        transactions: { h24: { buys: 14, sells: 9, buyers: 11, sellers: 7 } },
      },
    },
    now,
  );
  assert.ok(entry && entry.state === "ready");
  assert.equal(entry.pool, addr);
  assert.equal(entry.stats.volume.usd, 18420.55);
  assert.deepEqual(entry.stats.trades, { count: 23, buys: 14, sells: 9, wallets: 11 });
  assert.equal(entry.stats.fees.total.usd, null, "never fabricates DLMM Pro fee splits");
  assert.equal(entry.stats.fees.lp.usd, null);
  assert.ok(isProDaysAnswer({ network: "mainnet", at: new Date(now).toISOString(), fresh: 60, days: [entry] }));
});

test("readGeckoProDays chunks by 30, caches hits, and backs off on 429", async () => {
  resetGeckoProDaysCache();
  const rows = Array.from({ length: 35 }, (_, i) => rowOf(`TAIL${i}`));
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    const addrs = decodeURIComponent(String(url).split("/multi/")[1]).split(",");
    return new Response(
      JSON.stringify({
        data: addrs.map((address, i) => ({
          attributes: {
            address,
            volume_usd: { h24: String(100 + i) },
            transactions: { h24: { buys: 2, sells: 1, buyers: 2, sellers: 1 } },
          },
        })),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  const now = Date.UTC(2026, 10, 30, 21, 0, 0);
  const first = await readGeckoProDays(rows, now, fakeFetch);
  assert.equal(calls.length, 2, "35 pools split into 30 + 5");
  assert.equal(first.size, 35);

  const second = await readGeckoProDays(rows, now + 60_000, fakeFetch);
  assert.equal(calls.length, 2, "served from 3m cache");
  assert.equal(second.size, 35);

  resetGeckoProDaysCache();
  let calls429 = 0;
  const limited = await readGeckoProDays(rows, now + 5 * 60_000, async () => {
    calls429 += 1;
    return new Response("rate limited", { status: 429 });
  });
  assert.equal(calls429, 1, "stops immediately on 429");
  assert.equal(limited.size, 0);
  resetGeckoProDaysCache();
});

test("daysAnswer serves top 64 from store/memory and tail pools 65..70 via tail reader without RPC overload", async () => {
  assert.equal(ANSWER_LIMITS.pools, 250);
  const rows = Array.from({ length: 70 }, (_, i) => rowOf(`POOL${i}`));
  const store = createMemoryProStore();
  const now = Date.UTC(2026, 10, 30, 21, 0, 0);
  await store.take("mainnet", "h1", 90, 0, now);
  await store.free("mainnet", "h1", now);

  const memoryAsked = [];
  const tailAsked = [];
  const res = await daysAnswer({
    network: "mainnet",
    store,
    pools: async () => rows,
    memory: async (asked) => {
      memoryAsked.push(...asked.map((r) => r.address));
      return {
        answer: { network: "mainnet", at: new Date(now).toISOString(), fresh: 60, days: [] },
        refresh: null,
      };
    },
    tail: async (asked) => {
      tailAsked.push(...asked.map((r) => r.address));
      const map = new Map();
      for (const r of asked) {
        const entry = geckoPoolToDayEntry(
          { attributes: { address: r.address, volume_usd: { h24: "555" }, transactions: { h24: { buys: 3, sells: 2, buyers: 2, sellers: 2 } } } },
          now,
        );
        if (entry) map.set(r.address, entry);
      }
      return map;
    },
    now,
  });
  assert.ok(res);
  assert.equal(res.answer.days.length, 70, "returns pools beyond 64");
  assert.equal(memoryAsked.length, 64, "RPC memory fallback bounded to top 64");
  assert.equal(tailAsked.length, 6, "tail pools 65..70 routed to lightweight Gecko fallback");
  const tail65 = res.answer.days[64];
  assert.equal(tail65.state, "ready");
  assert.equal(tail65.stats.volume.usd, 555);

  // Unlisted tail pools return "unknown" (never "counting") so clients don't poll every 6s forever.
  const unlisted = await daysAnswer({
    network: "mainnet",
    store,
    pools: async () => rows,
    memory: async () => ({ answer: { network: "mainnet", at: new Date(now).toISOString(), fresh: 60, days: [] }, refresh: null }),
    tail: async () => new Map(),
    now,
  });
  assert.equal(unlisted.answer.days[64].state, "unknown");
  assert.equal(unlisted.answer.days[0].state, "counting");

  // When DB is unavailable, memory covers top 64 and tail covers 65..70.
  const noDb = await daysAnswer({
    network: "mainnet",
    store: null,
    pools: async () => rows,
    memory: async (asked) => ({
      answer: { network: "mainnet", at: new Date(now).toISOString(), fresh: 60, days: asked.map((r) => ({ pool: r.address, state: "counting", at: null })) },
      refresh: null,
    }),
    tail: async (asked) => {
      const map = new Map();
      const first = asked[0];
      if (first) {
        const entry = geckoPoolToDayEntry(
          { attributes: { address: first.address, volume_usd: { h24: "777" }, transactions: { h24: { buys: 1, sells: 1, buyers: 1, sellers: 1 } } } },
          now,
        );
        if (entry) map.set(first.address, entry);
      }
      return map;
    },
    now,
  });
  assert.equal(noDb.answer.days.length, 70);
  assert.equal(noDb.answer.days[64].state, "ready");
  assert.equal(noDb.answer.days[65].state, "unknown");
});

test("indexer runs up to 3 bounded purge passes when backlog hits 2000/call and keeps 26 hours and the newest hundred of a pool", async () => {
  assert.equal(INDEXER_LIMITS.keepDays, 1);
  assert.equal(INDEXER_LIMITS.tapeKeep, 100);
  assert.equal(INDEXER_LIMITS.tapeMin, 30);
  const rows = [rowOf("A")];
  const node = chain();
  const base = createMemoryProStore();
  let purgeCalls = 0;
  const store = {
    ...base,
    async purge() {
      purgeCalls += 1;
      return purgeCalls <= 2 ? 2_000 : 450;
    },
  };
  const report = await indexerStep({
    network: "mainnet",
    store,
    source: node.source,
    pools: async () => rows,
    limits: { ...INDEXER_LIMITS, gapS: 0 },
  });
  assert.equal(report.ran, true);
  assert.equal(purgeCalls, 3);
  assert.equal(report.purged, 4_450);
});

test("supabase-store health() gracefully returns null when v6 pro_pool_health is not yet applied", async () => {
  const storeMissing = createSupabaseProStore(async (fn) =>
    fn === "pro_pool_health"
      ? { ok: false, error: "Could not find the function public.pro_pool_health in the schema cache" }
      : { ok: false, error: "unexpected" },
  );
  assert.equal(await storeMissing.health?.("mainnet"), null);

  const storeReady = createSupabaseProStore(async () => ({
    ok: true,
    data: { ok: true, tableBytes: 42_000_000, dbBytes: 120_000_000, liveRows: 45_000, deadRows: 1_200, unreadRows: 12, oldestSec: 1796000000 },
  }));
  const h = await storeReady.health?.("mainnet");
  assert.deepEqual(h, { tableBytes: 42_000_000, dbBytes: 120_000_000, liveRows: 45_000, deadRows: 1_200, unreadRows: 12, oldestSec: 1796000000 });
});

test("SQL migration v6 uses secret-gated SECURITY DEFINER functions and exact v1 signatures", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20261201000000_pro_pools_slim_v6.sql", import.meta.url), "utf8");
  assert.match(sql, /^begin;$/m);
  assert.match(sql, /^commit;$/m);
  assert.match(sql, /check \(state = 'read' or records is null\)/);
  const code = sql.replace(/^\s*--.*$/gm, "");
  for (const fn of ["pro_pool_txs_put", "pro_pool_txs_recent", "pro_pool_purge", "pro_pool_health"]) {
    assert.match(code, new RegExp(`create or replace function public\\.${fn}\\(`), fn);
  }
  // Exact v1 signature for pro_pool_txs_put (p_reset jsonb, never text[]) so PostgREST has zero overloads.
  assert.match(code, /pro_pool_txs_put\(\s*p_secret text,\s*p_network text,\s*p_holder text,\s*p_txs jsonb,\s*p_reset jsonb\s*\)/);
  assert.match(code, /notify pgrst, 'reload schema';/);
  for (const body of code.split(/create or replace function public\./).slice(1)) {
    assert.match(body, /security definer/);
    assert.match(body, /set search_path = ''/);
    assert.match(body, /perform private\.beta_check_secret\(p_secret\);/);
    assert.doesNotMatch(body.split("$$")[1], /\bexecute\b|format\(/i);
  }
  assert.match(code, /grant execute on function public\.pro_pool_health\(text, text\) to anon;/);
});
