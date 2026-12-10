import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * A pool's rows kept at most (`PRO_POOL_ROW_CAP`, the broom's v7): the store lets go of a busy pool's oldest
 * past the cap, whatever their age, and before v8 the indexer counts such a pool's day as a floor, never as whole.
 * From v8 the day is summed in hours as it is read: a pool past the cap has its day whole and exact; only a
 * transaction of the day the cap lets go unread makes it a floor, and the store says so itself.
 */

const { indexerStep, INDEXER_LIMITS: SERVED_LIMITS } = await import("./indexer.server.ts");
const INDEXER_LIMITS = { ...SERVED_LIMITS, countEvery: 0, recount: 120_000, countConcurrency: 6 };
const { createMemoryProStore, PRO_POOL_ROW_CAP } = await import("./store.ts");
const { chain, rowOf, addressOf } = await import("./fixtures/synthetic.mjs");

const T0 = Date.parse("2026-12-06T12:00:00.000Z");
const S0 = T0 / 1000;
const HOUR = 3_600;
const MAINNET = "mainnet";

test("the served cap is the database's, ten thousand rows of a pool", () => {
  assert.equal(PRO_POOL_ROW_CAP, 10_000);
  assert.equal(SERVED_LIMITS.dayCap, PRO_POOL_ROW_CAP);
  const sql = readFileSync(new URL("../../supabase/migrations/20261206180000_pro_pools_row_cap_v7.sql", import.meta.url), "utf8");
  assert.match(sql, /v_cap constant integer := 10000;/, "the file keeps the same cap as the code");
});

test("a busy pool keeps its newest rows up to the cap, its day a floor; a quiet pool is untouched and whole", async () => {
  let now = T0;
  const store = createMemoryProStore(() => now, { rowCap: 4, v7: true });
  const node = chain();
  const rows = ["BUSY", "QUIET"].map(rowOf);
  for (let minute = 60; minute >= 1; minute -= 10) node.land("BUSY", S0 - minute * 60);
  node.land("QUIET", S0 - 30 * HOUR);
  node.land("QUIET", S0 - 2 * HOUR);
  const step = () => indexerStep({ network: MAINNET, store, source: node.source, pools: async () => rows, limits: { ...INDEXER_LIMITS, dayCap: 4 }, clock: () => now });

  const first = await step();
  assert.equal(first.ran, true);
  assert.equal(first.purged, 2, "six landed in the hour, the oldest two past the cap go");
  const kept = await store.recent(MAINNET, addressOf("BUSY"), { kind: "any", since: null, limit: 100, tries: 3 });
  assert.deepEqual(kept.txs.map((tx) => node.labelOf(tx.moment.signature)), ["BUSY6", "BUSY5", "BUSY4", "BUSY3"], "the newest four stay");

  /* The next count sees the cap reached: the day is a floor of what is kept, not whole. */
  now += 60_000;
  await step();
  const busy = (await store.states(MAINNET)).pools.get(addressOf("BUSY"));
  /* Counted before the step's broom: what the step read again is in it, and the pool at the cap is a floor. */
  assert.deepEqual([busy.summary.depth.whole, busy.summary.depth.stop], [false, "budget"]);
  assert.ok(busy.summary.depth.transactions >= 4);
  const quiet = (await store.states(MAINNET)).pools.get(addressOf("QUIET"));
  assert.deepEqual([quiet.summary.depth.whole, quiet.summary.depth.transactions], [true, 1]);
});

test("a pool past the cap has its day whole and exact — the hours keep what the rows do not", async () => {
  let now = T0;
  const store = createMemoryProStore(() => now, { rowCap: 4 });
  const node = chain();
  const rows = ["BUSY", "QUIET"].map(rowOf);
  node.land("BUSY", S0 - 30 * HOUR);
  for (let minute = 60; minute >= 1; minute -= 10) node.land("BUSY", S0 - minute * 60);
  node.land("QUIET", S0 - 30 * HOUR);
  node.land("QUIET", S0 - 2 * HOUR);
  const step = () => indexerStep({ network: MAINNET, store, source: node.source, pools: async () => rows, limits: { ...INDEXER_LIMITS, dayCap: 4 }, clock: () => now });

  await step();
  now += 60_000;
  await step();
  const busy = (await store.states(MAINNET)).pools.get(addressOf("BUSY"));
  assert.deepEqual([busy.summary.depth.whole, busy.summary.depth.stop, busy.summary.stats.trades.count, busy.summary.stats.volume.usd], [true, "window", 6, 600], "all six, past a cap of four");
  const quiet = (await store.states(MAINNET)).pools.get(addressOf("QUIET"));
  assert.deepEqual([quiet.summary.depth.whole, quiet.summary.depth.transactions], [true, 1]);
  assert.equal(node.calls.events, 9, "each transaction read once: the two of the quiet pool and the seven of the busy one");
});

test("what the cap lets go of unread inside the day makes the day a floor, and the store says so", async () => {
  let now = T0;
  const store = createMemoryProStore(() => now, { rowCap: 4 });
  const pool = addressOf("BUSY");
  await store.take(MAINNET, "h", 90, 0);
  await store.putStates(MAINNET, "h", [{ pool, summary: null, cursor: { head: null, tail: null, tailTime: null, end: true }, checkedAt: now, fails: 0, failedAt: null }]);
  const listed = Array.from({ length: 6 }, (_, at) => ({ pool, signature: `${"S".repeat(40)}${at}`, slot: 100 + at, blockTime: S0 - (6 - at) * 60, state: "unread", misses: 0, records: null }));
  await store.putTxs(MAINNET, "h", listed, []);
  assert.equal(await store.purge(MAINNET, "h", 1, 2), 2, "the two oldest past the cap go, unread");
  const day = await store.day(MAINNET, pool, { since: S0 - 24 * HOUR, tries: 3, collectedIn: "tokenY" });
  assert.deepEqual([day.hourly, day.truncated, day.pending], [true, true, 4]);
});
