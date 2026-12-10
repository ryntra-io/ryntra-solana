import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { Connection } from "@solana/web3.js";

/*
 * The indexer of the DLMM Pro pools' tape over a store in memory that keeps the database's own rules and a node made
 * up for the case (`./fixtures/synthetic.mjs`): one step lists, reads, counts and writes; it is safe to run again;
 * two never run together; the node's budget holds; the day is read before anything older and the newest of every pool
 * before any pool's backlog; a node that fails is counted, not fatal; what is older than three days is let go; and a
 * pool's number never falls from one step to the next. The last test runs the program's own recorded transactions
 * through it and gets the day the instance's own reader counts.
 */

const { indexerStep, planReads, readable, stepLine, failedIn, INDEXER_LIMITS: SERVED_LIMITS } = await import("./indexer.server.ts");
/* These steps are about what is listed, read and written: a changed pool counted every step, as before 28.11 (`indexer-pace.test.mjs` holds the served pace). */
const INDEXER_LIMITS = { ...SERVED_LIMITS, countEvery: 0, recount: 120_000, countConcurrency: 6 };
const { createMemoryProStore, ProStoreUnavailable } = await import("./store.ts");
const { createTapeReader, TAPE_LIMITS } = await import("./tape.server.ts");
const tape = await import("./tape.ts");
const { earnProVenue } = await import("../earn-pro/venue.server.ts");
const { chain, rowOf, addressOf } = await import("./fixtures/synthetic.mjs");

const T0 = Date.parse("2026-11-20T12:00:00.000Z");
const S0 = T0 / 1000;
const HOUR = 3_600;
const MAINNET = "mainnet";

/** A clock the test moves, a store on it, a node, and a step over them. */
function stand(names, limits = {}, storeOptions = {}) {
  let now = T0;
  const clock = () => now;
  const store = createMemoryProStore(clock, storeOptions);
  const node = chain();
  const rows = names.map(rowOf);
  const step = (over = {}) => indexerStep({ network: MAINNET, store, source: node.source, pools: async () => rows, limits: { ...INDEXER_LIMITS, ...limits, ...over }, clock });
  const stateOf = async (name) => (await store.states(MAINNET)).pools.get(addressOf(name));
  return { store, node, rows, step, stateOf, clock, move: (ms) => (now += ms) };
}

const usdOf = (state) => state?.summary?.stats.volume.usd ?? null;

test("a step lists every pool, reads what landed, counts the day from the stored rows and writes each pool's row", async () => {
  const { node, step, stateOf, store } = stand(["BUSY", "QUIET"]);
  node.land("BUSY", S0 - 30 * HOUR);
  for (let hour = 5; hour >= 1; hour -= 1) node.land("BUSY", S0 - hour * HOUR);
  node.land("QUIET", S0 - 48 * HOUR);

  const report = await step();
  assert.deepEqual([report.ran, report.pools, report.unlisted, report.listed, report.read, report.lost, report.counted], [true, 2, 0, 7, 7, 0, 2]);

  const busy = await stateOf("BUSY");
  assert.deepEqual([busy.summary.depth.whole, busy.summary.depth.stop, busy.summary.depth.transactions], [true, "window", 5], "the list reaches back past the day's start, and all of the day is read");
  assert.deepEqual([busy.summary.stats.trades.count, busy.summary.stats.volume.usd, busy.summary.stats.fees.lp.yRaw, busy.summary.stats.whole], [5, 500, "5000", true]);
  assert.equal(busy.summary.depth.from, new Date((S0 - 5 * HOUR) * 1000).toISOString(), "from the oldest transaction counted");
  assert.deepEqual([busy.fails, busy.checkedAt, busy.cursor.end], [0, T0, true]);

  const quiet = await stateOf("QUIET");
  assert.deepEqual([quiet.summary.depth.whole, quiet.summary.stats.trades.count, quiet.summary.stats.volume.usd], [true, 0, 0], "a quiet day is zeros, counted whole — never «counting» for ever");
  const last = await store.recent(MAINNET, addressOf("QUIET"), { kind: "trades", since: null, limit: 10, tries: 3 });
  assert.equal(last.txs.length, 1, "a quiet pool keeps its last trades for its page");
});

test("a step is safe to run again: nothing is read twice, nothing is counted twice — after a step that died half way too", async () => {
  const { node, step, stateOf, store, move } = stand(["A"]);
  node.land("A", S0 - 30 * HOUR);
  for (let hour = 4; hour >= 1; hour -= 1) node.land("A", S0 - hour * HOUR);

  /* The first step dies before it writes the pool's day: its transactions are kept, and where its list stands; no day. */
  const putStates = store.putStates;
  let writes = 0;
  const dying = { ...store, putStates: async (...args) => (++writes === 1 ? putStates(...args) : Promise.reject(new ProStoreUnavailable("pro_pool_state_put: the database went away"))) };
  const died = await indexerStep({ network: MAINNET, store: dying, source: node.source, pools: async () => [rowOf("A")], limits: INDEXER_LIMITS, clock: () => T0 });
  assert.deepEqual([died.ran, died.reason, died.failed], [false, "store", "pro_pool_state_put:other"]);
  assert.deepEqual([(await stateOf("A")).summary, (await stateOf("A")).cursor.head !== null], [null, true], "where the list stands is kept before anything is read");
  assert.equal(node.calls.events, 5);
  assert.equal(store.putStates, putStates);

  move(60_000);
  const again = await step();
  assert.deepEqual([again.ran, again.read], [true, 0], "listed again from the start, and every transaction is already read");
  assert.equal(node.calls.events, 5, "the node is not asked for a transaction twice");
  assert.deepEqual([usdOf(await stateOf("A")), (await stateOf("A")).summary.stats.trades.count], [400, 4]);

  move(60_000);
  const third = await step();
  assert.deepEqual([third.ran, third.listed, third.read], [true, 0, 0], "nothing landed: only what landed since the cursor is listed");
  assert.deepEqual([usdOf(await stateOf("A")), (await stateOf("A")).summary.stats.trades.count], [400, 4], "the same day, the same number");
});

test("a step that dies after its lists lists from where it stopped next time: a pause never grows into a backlog listed again every minute", async () => {
  const { node, step, stateOf, store, move } = stand(["A"]);
  node.land("A", S0 - 20 * 60);
  assert.equal((await step()).ran, true);
  const before = (await stateOf("A")).summary;

  /* More lands; the next step dies once the lists are written — the database does not answer its reads of what is unread. */
  for (let second = 50; second >= 10; second -= 10) node.land("A", S0 - second);
  move(60_000);
  const dying = { ...store, unread: async () => { throw new ProStoreUnavailable("pro_pool_txs_unread: timeout"); } };
  const died = await indexerStep({ network: MAINNET, store: dying, source: node.source, pools: async () => [rowOf("A")], limits: INDEXER_LIMITS, clock: () => T0 + 60_000 });
  assert.deepEqual([died.ran, died.listed, died.failed], [false, 5, "pro_pool_txs_unread:wait"]);
  assert.deepEqual((await stateOf("A")).summary, before, "the day counted before stands");

  move(60_000);
  const again = await step();
  assert.deepEqual([again.ran, again.listed, again.read], [true, 0, 5], "nothing listed twice; what was listed is read");
  assert.equal((await stateOf("A")).summary.stats.trades.count, 6);
});

test("a pool that starts over keeps its rows — nothing is let go in a write — and the lists are written a hundred rows at a time", async () => {
  const { node, step, store, move } = stand(["A"]);
  node.land("A", S0 - 20 * 60);
  assert.equal((await step()).ran, true);
  for (let at = 0; at < 30; at += 1) node.land("A", S0 - 30 + at);
  move(60_000);
  const calls = [];
  const putTxs = store.putTxs;
  const watched = { ...store, putTxs: async (network, holder, txs, reset) => (calls.push([txs.length, reset.length]), putTxs(network, holder, txs, reset)) };
  const report = await indexerStep({ network: MAINNET, store: watched, source: node.source, pools: async () => [rowOf("A")], limits: { ...INDEXER_LIMITS, page: 5, bridgePages: 2, listBatch: 4 }, clock: () => T0 + 60_000 });
  assert.equal(report.ran, true);
  const state = (await store.states(MAINNET)).pools.get(addressOf("A"));
  assert.deepEqual([state.cursor.end, state.summary.depth.whole], [false, false], "the list started over, and the day is open");
  assert.ok(calls.every(([, reset]) => reset === 0), "no write lets a pool's rows go");
  const kept = await store.recent(MAINNET, addressOf("A"), { kind: "any", since: null, limit: 100, tries: 3 });
  assert.ok(kept.txs.some((tx) => tx.moment.blockTime === S0 - 20 * 60), "the row from before the pause stays");
  const lists = calls.slice(0, Math.ceil(report.listed / 4));
  assert.ok(report.listed > 4 && lists.every(([rows, reset]) => reset === 0 && rows <= 4), "no write of the lists holds more than its share");
  assert.equal(lists.reduce((sum, [rows]) => sum + rows, 0), report.listed, "and every listed row is written");
});

test("the lists are written within half the step's time: a pool whose rows did not go in keeps where it stood and is written next step", async () => {
  const { node, step, stateOf, store, move, clock } = stand(["A", "B"]);
  for (const name of ["A", "B"]) for (let at = 3; at >= 1; at -= 1) node.land(name, S0 - at * 60);
  /* The first two writes of the lists take fifteen seconds each of the step's forty-five. */
  const putTxs = store.putTxs;
  let writes = 0;
  const slow = { ...store, putTxs: async (...args) => (++writes <= 2 && move(15_000), putTxs(...args)) };
  const report = await indexerStep({ network: MAINNET, store: slow, source: node.source, pools: async () => ["A", "B"].map(rowOf), limits: { ...INDEXER_LIMITS, listBatch: 2 }, clock });
  assert.deepEqual([report.ran, report.unwritten], [true, 1]);
  assert.equal((await stateOf("A")).summary.stats.trades.count, 3, "the pool written is read and counted");
  const b = await stateOf("B");
  assert.deepEqual([b.cursor.head, b.checkedAt], [null, null], "the pool not written stands where it stood");
  assert.match(stepLine(MAINNET, report), / unwritten=1/);

  move(60_000);
  const next = await step();
  assert.deepEqual([next.ran, next.unwritten], [true, 0]);
  assert.equal((await stateOf("B")).summary.stats.trades.count, 3, "and is written, read and counted the next step");

  /* A pool counted before and put back keeps its day as it was — never a day of a part of its rows, new and whole. */
  move(5 * 60_000);
  for (const name of ["A", "B"]) for (let at = 3; at >= 1; at -= 1) node.land(name, Math.floor(clock() / 1000) - at * 10);
  const before = await stateOf("B");
  writes = 0;
  const again = await indexerStep({ network: MAINNET, store: slow, source: node.source, pools: async () => ["A", "B"].map(rowOf), limits: { ...INDEXER_LIMITS, listBatch: 2 }, clock });
  assert.deepEqual([again.ran, again.unwritten], [true, 1]);
  const after = await stateOf("B");
  assert.deepEqual([after.summary.at, after.summary.stats.trades.count, after.cursor.head], [before.summary.at, 3, before.cursor.head], "the day, its moment and the list's place are as they were");
  assert.equal((await stateOf("A")).summary.stats.trades.count, 6);
});

test("every step writes at least its first pool, however long the lists took: a slow node never stops the indexer moving on", async () => {
  const { node, stateOf, store, clock, move } = stand(["A"]);
  for (let at = 0; at < 9; at += 1) node.land("A", S0 - 60 + at);
  const list = node.source.list;
  const slowNode = { ...node.source, list: async (...args) => (move(25_000), list(...args)) };
  const report = await indexerStep({ network: MAINNET, store, source: slowNode, pools: async () => [rowOf("A")], limits: { ...INDEXER_LIMITS, listBatch: 2 }, clock });
  assert.deepEqual([report.listed, report.unwritten], [9, 0]);
  assert.notEqual((await stateOf("A")).cursor.head, null, "the pool's list moved on");
});

test("the pool written whatever the time is the first with rows: a quiet pool ahead of it with nothing listed does not count", async () => {
  const { node, step, stateOf, store, clock, move } = stand(["Q", "A"]);
  node.land("Q", S0 - 2 * HOUR);
  assert.equal((await step()).ran, true);
  move(60_000);
  for (let at = 0; at < 9; at += 1) node.land("A", Math.floor(clock() / 1000) - 60 + at);
  const list = node.source.list;
  const slowNode = { ...node.source, list: async (...args) => (move(25_000), list(...args)) };
  const report = await indexerStep({ network: MAINNET, store, source: slowNode, pools: async () => ["Q", "A"].map(rowOf), limits: { ...INDEXER_LIMITS, listBatch: 2 }, clock });
  assert.deepEqual([report.ran, report.unwritten], [true, 0]);
  assert.notEqual((await stateOf("A")).cursor.head, null);
});

test("a write the database refuses stops the writes: the pools written before it keep where their lists now stand", async () => {
  const { node, stateOf, store, clock } = stand(["A", "B"]);
  for (const name of ["A", "B"]) for (let at = 3; at >= 1; at -= 1) node.land(name, S0 - at * 60);
  const putTxs = store.putTxs;
  let writes = 0;
  const refusing = { ...store, putTxs: async (...args) => (++writes === 2 ? Promise.reject(new ProStoreUnavailable("pro_pool_txs_put: canceling statement due to statement timeout")) : putTxs(...args)) };
  const report = await indexerStep({ network: MAINNET, store: refusing, source: node.source, pools: async () => ["A", "B"].map(rowOf), limits: { ...INDEXER_LIMITS, listBatch: 3 }, clock });
  assert.deepEqual([report.unwritten, report.failed], [1, "pro_pool_txs_put:timeout"]);
  assert.notEqual((await stateOf("A")).cursor.head, null, "the pool written moved on");
  assert.equal((await stateOf("B"))?.cursor.head ?? null, null, "the pool not written stands where it stood");
});

test("a refusal in the log says the function and its kind, never the database's words", () => {
  const said = (text) => failedIn(new ProStoreUnavailable(text));
  assert.equal(said("pro_pool_txs_put: canceling statement due to statement timeout"), "pro_pool_txs_put:timeout");
  assert.equal(said("pro_pool_day: temporarily unavailable"), "pro_pool_day:wait");
  assert.equal(said("pro_pool_purge: Could not find the function public.pro_pool_purge in the schema cache"), "pro_pool_purge:missing");
  assert.equal(said('pro_pool_txs_put: new row violates check constraint "x"'), "pro_pool_txs_put:refused");
  assert.equal(said("pro_pool_states: something else"), "pro_pool_states:other");
  assert.equal(failedIn(new Error("boom")), "error");
});

test("a pool made within the day whose list started over after a pause is not whole on the row that made it: the gap is listed first", async () => {
  const { node, step, stateOf, move, clock } = stand(["A"], { page: 4, bridgePages: 2 });
  node.land("A", S0 - 2 * HOUR, [{ name: "evtInitializePool", data: { pool: addressOf("A") } }]);
  node.land("A", S0 - 2 * HOUR + 100);
  await step();
  assert.equal((await stateOf("A")).summary.depth.whole, true, "the pool's whole life is its day");

  move(11 * 60_000);
  const nowS = Math.floor(clock() / 1000);
  for (let at = 40; at >= 1; at -= 1) node.land("A", nowS - 3000 - at);
  for (let at = 20; at >= 1; at -= 1) node.land("A", nowS - at);
  await step();
  const open = await stateOf("A");
  assert.deepEqual([open.cursor.end, open.summary.depth.whole], [false, false], "a gap stands between the new run and the pool's first rows");
  for (let turn = 0; turn < 20 && !(await stateOf("A")).summary.depth.whole; turn += 1) {
    move(60_000);
    await step();
  }
  const settled = await stateOf("A");
  assert.deepEqual([settled.summary.depth.whole, settled.summary.stats.trades.count], [true, 61], "every trade of the pool's day, once its list is back to the start");
});

test("a broom the database cuts short is the next step's: the step still writes the days and runs", async () => {
  const { node, stateOf, store, clock } = stand(["A"]);
  node.land("A", S0 - 60);
  const refusing = { ...store, purge: async () => { throw new ProStoreUnavailable("pro_pool_purge: canceling statement due to statement timeout"); } };
  const report = await indexerStep({ network: MAINNET, store: refusing, source: node.source, pools: async () => [rowOf("A")], limits: INDEXER_LIMITS, clock });
  assert.deepEqual([report.ran, report.failed, report.purged], [true, "pro_pool_purge:timeout", 0]);
  assert.equal((await stateOf("A")).summary.stats.trades.count, 1);
});

test("one indexer at a time: a second step does nothing while the first runs, nor sooner than the gap after it began", async () => {
  const { node, step, move } = stand(["A"]);
  node.land("A", S0 - 30 * HOUR);
  node.land("A", S0 - HOUR);

  const [first, second] = await Promise.all([step(), step()]);
  assert.deepEqual([first.ran, second.ran, second.reason], [true, false, "lease"]);
  assert.equal(node.calls.events, 2, "the second read nothing");

  move(20_000);
  assert.deepEqual([(await step()).reason], ["lease"], "twenty seconds after a step began is too soon for the next");
  move(INDEXER_LIMITS.gapS * 1000);
  assert.equal((await step()).ran, true);
});

test("the day is read in steps of the share asked, and steps begin no closer than the gap", async () => {
  assert.equal(INDEXER_LIMITS.readsPerStep, TAPE_LIMITS.readsPerMinute * 2, "a step catches up at twice the minute's budget");
  assert.ok(INDEXER_LIMITS.gapS * 2 + (INDEXER_LIMITS.time - INDEXER_LIMITS.countTime) / 1000 > 60, "no minute holds the reads of three steps");
  const { node, step, stateOf, move } = stand(["A"], { readsPerStep: 150 });
  node.land("A", S0 - 30 * HOUR);
  for (let at = 400; at >= 1; at -= 1) node.land("A", S0 - at * 60);

  const asked = [];
  for (let turn = 0; turn < 3; turn += 1) {
    const before = node.calls.events;
    const report = await step();
    asked.push(node.calls.events - before);
    assert.equal(report.ran, true);
    move(60_000);
  }
  assert.deepEqual(asked, [150, 150, 100], "the day's four hundred transactions take three steps; the one before the day is neither kept nor read");
  const state = await stateOf("A");
  assert.deepEqual([state.summary.depth.whole, state.summary.stats.trades.count], [true, 400]);
});

test("a node that refuses a good part of a batch stops the step's reads: the next step goes on", async () => {
  const { node, step, move } = stand(["A"], { batch: 10, concurrency: 1 });
  node.land("A", S0 - 30 * HOUR);
  for (let at = 60; at >= 1; at -= 1) node.land("A", S0 - at * 60);
  node.faults.events = () => true;
  const busy = await step();
  assert.deepEqual([busy.ran, busy.read + busy.lost], [true, 10], "one batch, refused, and no more");
  node.faults.events = () => false;
  move(60_000);
  const back = await step();
  assert.equal(back.read, 60, "the node back, the day's sixty are read (past tapeMin=30 the one before the day is not kept)");
});

test("a transaction the node does not give is not the node being busy: the step reads on", async () => {
  const { node, step } = stand(["A"], { batch: 10, concurrency: 1 });
  for (let at = 30; at >= 1; at -= 1) node.land("A", S0 - at * 60);
  node.faults.lost = (_signature, label) => /^A([1-9]|1[0-9])$/.test(label ?? "");
  const report = await step();
  assert.equal(report.read + report.lost, 30, "every one asked, the ones not given among them");
});

for (const [label, storeOptions, expected] of [
  ["before v8, from its own list", { v1: true }, (misses) => assert.equal(misses, 2, "the misses it had, not one again")],
  ["from v8, from the store's own rows still to read", {}, (misses) => assert.ok(misses > 2, `the misses go on from what they were, never from one again: ${misses}`)],
])
  test(`a row caught up that the node refuses keeps the misses it had: a caught-up read never writes it as new (${label})`, async () => {
    const { node, step, store, move } = stand(["BUSY", "QUIET"], { pending: 30, readsPerStep: 40, freshShare: 0 }, storeOptions);
    node.land("QUIET", S0 - 30 * HOUR);
    for (let at = 600; at >= 300; at -= 10) node.land("QUIET", S0 - at * 60);
    for (let at = 200; at >= 1; at -= 1) node.land("BUSY", S0 - at * 30);
    node.faults.lost = (_signature, label) => label === "QUIET5";
    await step();
    move(60_000);
    const rowOfQuiet5 = async () => (await store.unread(MAINNET, 1000)).find((tx) => tx.pool === addressOf("QUIET") && node.labelOf(tx.signature) === "QUIET5");
    /* The store has it as refused twice already. */
    const before = await rowOfQuiet5();
    await store.take(MAINNET, "seed", 90, 0);
    await store.putTxs(MAINNET, "seed", [{ pool: before.pool, signature: before.signature, slot: before.slot, blockTime: before.blockTime, state: "lost", misses: 2, records: null }], []);
    await store.free(MAINNET, "seed");
    for (let turn = 0; turn < 3; turn += 1) {
      move(60_000);
      await step();
    }
    expected((await rowOfQuiet5()).misses);
  });

test("a small pool whose open day waits behind the others' backlog is caught up from its own list in a step", async () => {
  const { node, step, stateOf, move } = stand(["BUSY", "QUIET"], { pending: 30, readsPerStep: 40, freshShare: 0 });
  node.land("QUIET", S0 - 30 * HOUR);
  for (let at = 600; at >= 300; at -= 10) node.land("QUIET", S0 - at * 60);
  for (let at = 200; at >= 1; at -= 1) node.land("BUSY", S0 - at * 30);
  for (let turn = 0; turn < 3; turn += 1) {
    await step();
    move(60_000);
  }
  const quiet = await stateOf("QUIET");
  assert.deepEqual([quiet.summary.depth.whole, quiet.summary.stats.trades.count], [true, 31], "every trade of the quiet pool's day, while the busy one is still read");
  assert.equal((await stateOf("BUSY")).summary.depth.whole, false);
});

test("the newest of every pool is read before any pool's backlog, the deepest pool's backlog first, and the day before anything older", async () => {
  const { node, step } = stand(["DEEP", "NEXT"], { concurrency: 1, freshShare: 2, firstShare: 0 });
  node.land("DEEP", S0 - 40 * HOUR);
  node.land("DEEP", S0 - 30 * HOUR);
  for (let hour = 5; hour >= 1; hour -= 1) node.land("DEEP", S0 - hour * HOUR);
  node.land("NEXT", S0 - 30 * HOUR);
  for (let hour = 4; hour >= 1; hour -= 1) node.land("NEXT", S0 - hour * HOUR);

  await step();
  assert.deepEqual(node.calls.read, [
    /* the day: the newest two of each pool… */
    "DEEP7", "DEEP6", "NEXT5", "NEXT4",
    /* …then the deepest pool's backlog, then the next one's… */
    "DEEP5", "DEEP4", "DEEP3", "NEXT3", "NEXT2",
    /* …and only then what is older than the day, kept for the pools' pages. */
    "DEEP2", "DEEP1", "NEXT1",
  ]);

  const pending = (pool, slot, blockTime) => ({ pool, signature: `${pool}${slot}`, slot, blockTime, state: "unread", misses: 0, lostAt: null });
  const plan = planReads([pending("b", 9, 50), pending("a", 8, 50), pending("a", 7, 50), pending("b", 6, 5), pending("a", 5, 50)], ["a", "b"], 1, 4, 10);
  assert.deepEqual(plan.map((tx) => tx.signature), ["a8", "b9", "a7", "a5"], "at most as many as the step may read");
});

test("a node that fails is counted, never fatal: a transaction it does not give, a pool it does not list", async () => {
  const { node, step, stateOf, store, move } = stand(["A", "B"], { lostRetry: 60_000 });
  node.land("A", S0 - 30 * HOUR);
  for (let hour = 3; hour >= 1; hour -= 1) node.land("A", S0 - hour * HOUR);
  node.land("B", S0 - HOUR);
  node.faults.events = (_signature, label) => label === "A3";
  node.faults.list = (address) => address === addressOf("B");

  const first = await step();
  assert.deepEqual([first.ran, first.unlisted, first.read, first.lost], [true, 1, 3, 1]);
  let a = await stateOf("A");
  assert.deepEqual([usdOf(a), a.summary.depth.whole, a.summary.depth.stop], [200, false, "budget"], "the two it read are counted — a floor; the third is still to read");
  assert.deepEqual([(await stateOf("B")).fails, (await stateOf("B")).summary], [1, null]);
  const days = await import("./answers.server.ts").then(({ dayEntryOf }) => dayEntryOf);
  assert.equal(days(addressOf("B"), await stateOf("B")).state, "counting");

  for (let turn = 0; turn < 2; turn += 1) {
    move(60_000);
    await step();
  }
  a = await stateOf("A");
  assert.deepEqual([usdOf(a), a.summary.depth.whole, a.summary.depth.stop], [200, false, "node"], "refused three times: the node's gap, said so");
  const [lost] = await store.unread(MAINNET, 10);
  assert.deepEqual([lost.state, lost.misses], ["lost", 3]);
  const b = await stateOf("B");
  assert.deepEqual([b.fails, days(b.pool, b).state], [3, "unknown"], "a pool never counted that the node refused three times in a row is «unknown»");

  /* A refused transaction is asked again after a while, longer each time; the node back, it is read and the pool listed. */
  assert.equal(readable(lost, T0 + 120_000, { tries: 3, lostRetry: 60_000 }), false);
  node.faults.events = () => false;
  node.faults.list = () => false;
  move(60_000);
  await step();
  a = await stateOf("A");
  assert.deepEqual([usdOf(a), a.summary.depth.whole], [300, true]);
  /* A pool the node kept refusing is asked again every ten minutes, not every step. */
  assert.equal((await stateOf("B")).fails, 3);
  move(INDEXER_LIMITS.quietEvery);
  await step();
  assert.deepEqual([(await stateOf("B")).fails, usdOf(await stateOf("B"))], [0, 100]);
});

test("before v8: what is older than 26 hours is let go by the indexer itself; the last transactions of a pool stay for its page", async () => {
  const { node, step, stateOf, store, move } = stand(["A"], { tapeKeep: 2 }, { v1: true });
  for (let hour = 6; hour >= 1; hour -= 1) node.land("A", S0 - hour * HOUR);
  await step();
  const all = () => store.recent(MAINNET, addressOf("A"), { kind: "any", since: null, limit: 100, tries: 3 });
  assert.equal((await all()).txs.length, 6);

  move(18 * HOUR);
  assert.equal((await step()).purged, 0, "eighteen hours on, everything is kept: the oldest landed a day ago");
  assert.equal((await all()).txs.length, 6);

  move(2 * 86_400_000);
  const report = await step();
  assert.equal(report.purged, 4);
  assert.deepEqual((await all()).txs.map((tx) => node.labelOf(tx.moment.signature)), ["A6", "A5"], "the newest two stay whatever their age");
  const state = await stateOf("A");
  assert.deepEqual([state.summary.stats.trades.count, state.summary.depth.whole], [0, true], "and the day, three days on, is empty and whole");
});

test("a pool's raw rows are its page — the day is in its hours, and the hours go after 26 hours", async () => {
  const { node, step, stateOf, store, move } = stand(["A"], { tapeKeep: 2 });
  node.land("A", S0 - 30 * HOUR);
  for (let hour = 6; hour >= 1; hour -= 1) node.land("A", S0 - hour * HOUR);
  const first = await step();
  const all = () => store.recent(MAINNET, addressOf("A"), { kind: "any", since: null, limit: 100, tries: 3 });
  assert.equal(first.purged, 5, "counted in their hours, the five past the page go at once");
  assert.deepEqual((await all()).txs.map((tx) => node.labelOf(tx.moment.signature)), ["A7", "A6"], "the newest two stay for the page");
  const counted = await stateOf("A");
  assert.deepEqual([counted.summary.stats.trades.count, counted.summary.stats.volume.usd, counted.summary.depth.whole], [6, 600, true], "the day is every one of the six");

  move(10 * 60_000);
  assert.equal((await step()).purged, 0);
  assert.deepEqual([(await stateOf("A")).summary.stats.trades.count, (await stateOf("A")).summary.depth.whole], [6, true], "and stays so: nothing is read or counted again");
  assert.equal(node.calls.events, 7, "each transaction read once");

  move(2 * 86_400_000);
  await step();
  assert.deepEqual((await all()).txs.map((tx) => node.labelOf(tx.moment.signature)), ["A7", "A6"], "the page stays whatever its age");
  const state = await stateOf("A");
  assert.deepEqual([state.summary.stats.trades.count, state.summary.depth.whole], [0, true], "and the day, two days on, is empty and whole");
});

test("a pool's number never falls from one step to the next: not while its backlog is read, not when new trades wait, not when the node refuses the newest", async () => {
  const { node, step, stateOf, move } = stand(["A"], { readsPerStep: 3, concurrency: 1 });
  node.land("A", S0 - 30 * HOUR);
  for (let hour = 10; hour >= 1; hour -= 1) node.land("A", S0 - hour * HOUR);

  const seen = [];
  const run = async () => {
    await step();
    seen.push(usdOf(await stateOf("A")));
    move(60_000);
  };
  await run();
  assert.deepEqual(seen, [300], "three read of ten: a floor");
  assert.equal((await stateOf("A")).summary.depth.whole, false);

  /* New trades land while the backlog is still being read. */
  node.land("A", (T0 + 60_000) / 1000 - 5);
  node.land("A", (T0 + 60_000) / 1000 - 4);
  await run();
  /* The node refuses the newest trade of all. */
  const newest = node.land("A", (T0 + 120_000) / 1000 - 5);
  node.faults.lost = (signature) => signature === newest.signature;
  await run();
  await run();
  node.faults.lost = () => false;
  for (let turn = 0; turn < 4; turn += 1) await run();

  for (let at = 1; at < seen.length; at += 1) assert.ok(seen[at] >= seen[at - 1], `step ${at + 1} answered less than the step before: ${seen.join(", ")}`);
  assert.equal(seen.at(-1), 1300, "and it ends at the whole day: ten, two and one");
  assert.equal((await stateOf("A")).summary.depth.whole, true);
});

test("more landed than a step can join to what it knows: the pool starts over from now, and its number is counted again", async () => {
  const { node, step, stateOf, move } = stand(["A"], { page: 4, bridgePages: 2 });
  node.land("A", S0 - 30 * HOUR);
  node.land("A", S0 - 60);
  await step();
  assert.equal(usdOf(await stateOf("A")), 100);

  move(60_000);
  for (let at = 20; at >= 1; at -= 1) node.land("A", (T0 + 60_000) / 1000 - at);
  const report = await step();
  assert.equal(report.ran, true);
  const state = await stateOf("A");
  assert.deepEqual([state.cursor.end, state.summary.depth.whole], [false, false], "the day is open again until older pages are listed");
  for (let turn = 0; turn < 6; turn += 1) {
    move(60_000);
    await step();
  }
  const settled = await stateOf("A");
  assert.deepEqual([usdOf(settled), settled.summary.depth.whole], [2100, true], "every trade of the day is back");
});

test("the program's own transactions through the indexer give the day the instance's own reader counts", async () => {
  const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/tape-rehearsal.json.gz", import.meta.url))).toString());
  const bySignature = new Map(fixture.transactions.map((tx) => [tx.signature, tx]));
  const connection = new Connection("http://127.0.0.1:9");
  connection._rpcRequest = async (_method, params) => ({ result: bySignature.get(params[0])?.record ?? null });
  const venue = earnProVenue("mainnet", connection, { RYNTRA_EARN_PRO: "mainnet" });
  const keysOf = (record) => [...record.transaction.message.accountKeys, ...(record.meta.loadedAddresses?.writable ?? []), ...(record.meta.loadedAddresses?.readonly ?? [])];
  const source = {
    async list(address, { limit, before, until }) {
      let rows = fixture.transactions.filter((tx) => keysOf(tx.record).includes(address) && tx.record.blockTime <= asOf).sort((a, b) => b.record.slot - a.record.slot);
      if (before) rows = rows.slice(rows.findIndex((tx) => tx.signature === before) + 1);
      if (until) {
        const at = rows.findIndex((tx) => tx.signature === until);
        if (at >= 0) rows = rows.slice(0, at);
      }
      return rows.slice(0, limit).map((tx) => ({ signature: tx.signature, slot: tx.record.slot, blockTime: tx.record.blockTime, err: tx.record.meta.err }));
    },
    events: (signature) => venue.events.read(signature),
  };
  /* A minute after the rehearsal's first hour: the pool was created inside the day. */
  const asOf = fixture.transactions.find((tx) => tx.name === "removeCompounded").record.blockTime + 60;
  const now = asOf * 1000;
  const row = { address: fixture.pools.usdc.address, x: { ...fixture.pools.usdc.x, symbol: "RHRSL", name: null, icon: null, verified: null, usd: null }, y: { ...fixture.pools.usdc.y, symbol: "USDC", name: null, icon: null, verified: null, usd: 1 }, fee: { collectedIn: "tokenY" } };

  const store = createMemoryProStore(() => now);
  const report = await indexerStep({ network: MAINNET, store, source, pools: async () => [row], limits: INDEXER_LIMITS, clock: () => now });
  assert.equal(report.ran, true);
  const { summary } = (await store.states(MAINNET)).pools.get(row.address);

  const reader = createTapeReader(source, TAPE_LIMITS, () => now);
  const view = await reader.read(tape.tapePoolOf(row), now, "tape");
  const own = tape.statsOf(view, now);
  assert.equal(view.depth.whole, true);
  assert.deepEqual([summary.depth.whole, summary.depth.stop, summary.depth.transactions, summary.depth.from], [true, "start", view.depth.transactions, view.depth.from], "the pool's creation is read: its whole life");
  assert.deepEqual([own.trades.count, own.orders.filled + own.orders.partial], [5, 3],"trades and filled orders are in it");
  /* `from`/`to` name the moment of each count; every figure of the day is the same. */
  const figures = ({ from: _from, to: _to, ...rest }) => rest;
  assert.deepEqual(figures(summary.stats), figures(own));
});
