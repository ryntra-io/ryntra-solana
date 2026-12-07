// Run from repo root: node --test lib/futures-brief/read.server.test.mjs
//
// The brief's reads: an ask reads Phoenix's markets and their stats — one round shared by everyone within the minute,
// a person's own risk and size only re-running the arithmetic — and takes the deep reads from the warm store, so a
// cold instance answers a full brief having read nothing of them. Too little warm yet, Phoenix resting or the stats
// failing is «not enough was read» with the seconds to wait — never a quiet market; a deep read past its age is never
// used; a store that fails never fails a brief. Phoenix is the recorded fixture; the clock is the test's.
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { MARKETS, SNAPSHOT, STATS, fakeClock, fakePhoenix, watchedStore } from "./fixtures/fake-phoenix.mjs";
import { REST_MS, ROUND_BUDGET_MS, ROUND_WORST_MS, SCHEDULE_ABSENT_MS, readFuturesBrief, resetFuturesBriefCaches } from "./read.server.ts";
import { DEEP_MAX_AGE_MS, PHOENIX_BURST, PHOENIX_READS_PER_MINUTE, READ_GAP_MS, STEP_PERIOD_MS } from "./warm.ts";

const ASK = { riskUsd: 100, sizeUsd: 10_000 };
const LIMIT = { burst: PHOENIX_BURST, perSecond: PHOENIX_READS_PER_MINUTE / 60 };
const MINUTE = STEP_PERIOD_MS;

/* The schedule's step runs on an instance of its own: a second copy of the module, with its own memory. What it
   reads reaches the asking instance only through the store. */
const { warmFuturesBrief } = await import("./warm.server.ts?instance=schedule");

/** The schedule's steps, one a minute from the clock's now; the clock is left where the last step ended. */
async function warm(steps, { clock, now, sleep }, store) {
  const from = clock.now;
  const answers = [];
  for (let step = 0; step < steps; step += 1) {
    clock.now = Math.max(clock.now, from + step * MINUTE);
    answers.push(await warmFuturesBrief(now, { store, sleep }));
  }
  return answers;
}

test("a cold instance answers a full brief from the warm store: it reads the markets and nothing deep", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const watched = watchedStore(createMemoryGuardStore());
  await warm(5, time, watched.store);
  /* The asking instance: nothing in memory, only the store. */
  const reads = phoenix.asked.length;
  const calls = watched.calls.length;
  const began = time.clock.now;
  const first = await readFuturesBrief(ASK, time.now, { store: watched.store, sleep: time.sleep });
  assert.deepEqual(phoenix.paths().slice(reads).sort(), [MARKETS, STATS].sort(), "the markets and their stats, once");
  assert.equal(first.ok, true);
  assert.deepEqual(first.value.coverage, { priced: 115, wanted: 30, read: 30, share: 1, enough: true });
  assert.deepEqual(first.value.round, { asked: 30, fresh: 0, kept: 30, rateLimited: false, outOfTime: false, steppedAt: SNAPSHOT.at + 4 * MINUTE });
  assert.equal(first.value.verdict, null);
  assert.equal(first.value.retryAfterSeconds, null);
  assert.ok(first.value.candidates.length >= 1 && first.value.candidates.length <= 5);
  /* The store: the state, then a row a market — and the ask took no step of its own. */
  const asked = watched.calls.slice(calls);
  assert.equal(asked.length, 1 + 30);
  assert.ok(asked.every((call) => call.method === "get"));
  /* No wait between reads was taken: the ask is as long as its two reads. */
  assert.ok(time.clock.now - began <= 2 * 150);
  /* Every figure of a market carries the time its own candles were read — minutes before the ask, never the ask's. */
  const btc = first.value.markets.find((market) => market.symbol === "BTC");
  assert.ok(btc.move1h.at >= SNAPSHOT.at && btc.move1h.at < SNAPSHOT.at + MINUTE);
  assert.ok(first.value.inputsAt.candles >= SNAPSHOT.at && first.value.inputsAt.candles < began);
  assert.equal(first.value.inputsAt.markets, began);
  /* Anyone else within the minute, whatever their risk and size: the same round, nothing read anywhere. */
  const second = await readFuturesBrief({ riskUsd: 400, sizeUsd: 50_000 }, time.now, { store: watched.store, sleep: time.sleep });
  assert.equal(phoenix.asked.length, reads + 2);
  assert.equal(watched.calls.length, calls + 31);
  assert.deepEqual(
    first.value.candidates.map((candidate) => candidate.symbol),
    second.value.candidates.map((candidate) => candidate.symbol),
  );
  assert.equal(second.value.params.riskUsd, 400);
  assert.ok(second.value.candidates[0].plan.riskUsd > first.value.candidates[0].plan.riskUsd * 3.9);
});

test("a minute on: the markets again, and of the store only the rows read since", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const watched = watchedStore(createMemoryGuardStore());
  await warm(5, time, watched.store);
  resetFuturesBriefCaches();
  const deps = { store: watched.store, sleep: time.sleep };
  await readFuturesBrief(ASK, time.now, deps);
  /* The schedule steps again: the stalest markets — the first step's, six minutes old — are read anew, now with their
     funding, five to a step. */
  time.clock.now = SNAPSHOT.at + 6 * MINUTE;
  const [step] = await warm(1, time, watched.store);
  assert.deepEqual({ read: step.read, funding: step.funding, reads: step.reads }, { read: 5, funding: 5, reads: 2 + 5 * 4 });
  time.clock.now = SNAPSHOT.at + 7 * MINUTE;
  const reads = phoenix.asked.length;
  const calls = watched.calls.length;
  /* The asking instance holds the reads of before: of the store it takes the state and the five rows since. */
  const later = await readFuturesBrief(ASK, time.now, deps);
  assert.deepEqual(phoenix.paths().slice(reads).sort(), [MARKETS, STATS].sort());
  assert.deepEqual(
    watched.calls.slice(calls).map((call) => call.method),
    Array.from({ length: 1 + step.read }, () => "get"),
    "the state and the rows that changed",
  );
  assert.equal(later.value.round.kept, 30);
  assert.equal(later.value.coverage.enough, true);
});

test("the first minutes of a new store: not enough was read — said so with the wait, never «stand aside»", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const store = createMemoryGuardStore();
  const deps = { store, sleep: time.sleep };
  await warm(1, time, store);
  resetFuturesBriefCaches();
  const reads = phoenix.asked.length;
  const read = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(read.ok, true);
  assert.equal(phoenix.asked.length - reads, 2, "the ask reads nothing deep: the schedule does");
  assert.deepEqual(read.value.coverage, { priced: 115, wanted: 30, read: 7, share: 7 / 30, enough: false });
  assert.deepEqual(read.value.round, { asked: 30, fresh: 0, kept: 7, rateLimited: false, outOfTime: false, steppedAt: SNAPSHOT.at });
  assert.deepEqual(read.value.candidates, []);
  assert.equal(read.value.verdict.code, "NOT_ENOUGH_READ");
  /* Twenty-four of thirty are enough: seventeen more, seven a step, a step a minute — three minutes. */
  assert.equal(read.value.retryAfterSeconds, 180);
  /* Everyone pressing the button within the rest gets the same answer with the seconds left; nothing is read. */
  const at = time.clock.now;
  for (const [after, left] of [[1_500, 179], [19_999, 161]]) {
    time.clock.now = at + after;
    const during = await readFuturesBrief({ riskUsd: 250, sizeUsd: 50_000 }, time.now, deps);
    assert.equal(during.value.verdict.code, "NOT_ENOUGH_READ");
    assert.equal(during.value.retryAfterSeconds, left, `${after} ms into the rest`);
    assert.equal(during.value.params.riskUsd, 250);
  }
  assert.equal(phoenix.asked.length - reads, 2);
  /* After the rest the next ask looks again; the schedule has stepped twice more — two steps to go. */
  time.clock.now = SNAPSHOT.at;
  await warm(3, time, store);
  const before = phoenix.asked.length;
  const again = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(phoenix.asked.length - before, 2);
  assert.equal(again.value.coverage.read, 21);
  assert.equal(again.value.retryAfterSeconds, 60);
  /* And once enough is warm: the brief, with nothing to wait for. */
  time.clock.now = SNAPSHOT.at + 3 * MINUTE;
  await warm(1, time, store);
  const full = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(full.value.coverage.read, 28);
  assert.equal(full.value.coverage.enough, true);
  assert.equal(full.value.retryAfterSeconds, null);
  assert.ok(full.value.candidates.length >= 1);
});

test("a deep read older than fifteen minutes is not used: the schedule stopped, Phoenix refusing, the brief says not enough", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const refuse = { deep: false };
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150, retryAfter: "30", limited: (path) => refuse.deep && path !== MARKETS && path !== STATS });
  const store = createMemoryGuardStore();
  const deps = { store, sleep: time.sleep };
  const steps = await warm(5, time, store);
  assert.equal(steps[4].usable, 30);
  /* The schedule stops and Phoenix refuses every deep read. Nine minutes after the first step every read is under
     fifteen minutes old: still a brief. The ask tries one step of its own — the first read is refused, and it rests. */
  refuse.deep = true;
  resetFuturesBriefCaches();
  time.clock.now = SNAPSHOT.at + 9 * MINUTE;
  let reads = phoenix.asked.length;
  const held = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(phoenix.asked.length - reads, 3, "the markets' two reads and the one refused");
  assert.deepEqual(held.value.round, { asked: 30, fresh: 0, kept: 30, rateLimited: true, outOfTime: false, steppedAt: SNAPSHOT.at + 9 * MINUTE });
  assert.equal(held.value.coverage.enough, true);
  assert.equal(held.value.retryAfterSeconds, null);
  /* Fifteen minutes after the first step ended: its seven markets are too old, the other twenty-three are not. */
  resetFuturesBriefCaches();
  time.clock.now = SNAPSHOT.at + DEEP_MAX_AGE_MS + 30_000;
  const part = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(part.value.round.kept, 23);
  assert.equal(part.value.coverage.enough, false);
  assert.equal(part.value.verdict.code, "NOT_ENOUGH_READ");
  assert.deepEqual(part.value.candidates, []);
  assert.ok(part.value.markets.filter((market) => market.deep).length === 23);
  /* Phoenix asked for thirty seconds: the wait is no shorter. */
  assert.equal(part.value.round.rateLimited, true);
  assert.equal(part.value.retryAfterSeconds, 30);
  /* Twenty minutes on, nothing warm is young enough — whichever instance answers. */
  resetFuturesBriefCaches();
  time.clock.now = SNAPSHOT.at + 20 * MINUTE;
  reads = phoenix.asked.length;
  const none = await readFuturesBrief(ASK, time.now, deps);
  assert.deepEqual({ kept: none.value.round.kept, read: none.value.coverage.read, enough: none.value.coverage.enough }, { kept: 0, read: 0, enough: false });
  assert.equal(none.value.verdict.code, "NOT_ENOUGH_READ");
  assert.equal(none.value.markets.filter((market) => market.deep).length, 0);
});

test("without the schedule an ask takes one short step itself, at the pace, and a few asks make a brief", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150, bucket: LIMIT });
  const store = createMemoryGuardStore();
  const deps = { store, sleep: time.sleep };
  const first = await readFuturesBrief(ASK, time.now, deps);
  /* The markets' two reads, then three markets inside the round's twelve seconds. */
  assert.equal(phoenix.asked.length, 2 + 3 * 3);
  assert.deepEqual(first.value.round, { asked: 30, fresh: 3, kept: 3, rateLimited: false, outOfTime: true, steppedAt: SNAPSHOT.at });
  assert.equal(first.value.verdict.code, "NOT_ENOUGH_READ");
  assert.ok(time.clock.now - SNAPSHOT.at <= ROUND_BUDGET_MS);
  /* The next ask is the next step: after the rest, by when the turn is over. */
  assert.equal(first.value.retryAfterSeconds, REST_MS / 1000);
  const deep = phoenix.asked.slice(2);
  for (let i = 1; i < deep.length; i += 1) assert.ok(deep[i].at - deep[i - 1].at >= READ_GAP_MS, `read ${i}`);
  /* Asked sooner: the same answer, nothing read. */
  time.clock.now += 5_000;
  await readFuturesBrief(ASK, time.now, deps);
  assert.equal(phoenix.asked.length, 11);
  /* Asking again each time the answer says to: a brief within a few minutes, and Phoenix never refuses. */
  let read = first;
  let asks = 1;
  while (!read.value.coverage.enough && asks < 20) {
    time.clock.now += read.value.retryAfterSeconds * 1000;
    read = await readFuturesBrief(ASK, time.now, deps);
    asks += 1;
  }
  assert.equal(read.value.coverage.enough, true);
  assert.equal(read.value.coverage.read, 24);
  assert.equal(asks, 8);
  assert.ok(time.clock.now - SNAPSHOT.at < 4 * MINUTE, String(time.clock.now - SNAPSHOT.at));
  assert.equal(phoenix.bucket.refused, 0);
  assert.ok(phoenix.bucket.lowest >= PHOENIX_BURST - 3, String(phoenix.bucket.lowest));
  assert.ok(read.value.candidates.length >= 1);
  assert.equal(SCHEDULE_ABSENT_MS, 150_000);
});

test("where the schedule runs an ask never steps: not when the warm reads are stale, not within the schedule's absence span", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const store = createMemoryGuardStore();
  const deps = { store, sleep: time.sleep };
  await warm(2, time, store);
  resetFuturesBriefCaches();
  /* Two minutes after the schedule's last step: still its to do. */
  time.clock.now = SNAPSHOT.at + MINUTE + SCHEDULE_ABSENT_MS;
  const reads = phoenix.asked.length;
  const read = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(phoenix.asked.length - reads, 2);
  assert.equal(read.value.round.fresh, 0);
  /* A moment past it the ask steps. */
  resetFuturesBriefCaches();
  time.clock.now = SNAPSHOT.at + MINUTE + SCHEDULE_ABSENT_MS + 1;
  const stepped = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(stepped.value.round.fresh, 3);
});

test("a store that fails never fails a brief: the instance answers with what it holds, and reads no more of Phoenix for it", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const watched = watchedStore(createMemoryGuardStore());
  const deps = { store: watched.store, sleep: time.sleep };
  await warm(5, time, watched.store);
  resetFuturesBriefCaches();
  const full = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(full.value.coverage.enough, true);
  /* The store goes down. A minute on, the same instance still answers a brief from its memory. */
  watched.broken.on = true;
  time.clock.now += MINUTE + 1;
  let reads = phoenix.asked.length;
  const held = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(held.ok, true);
  assert.equal(held.value.coverage.enough, true);
  assert.deepEqual(held.value.round, { asked: 30, fresh: 0, kept: 30, rateLimited: false, outOfTime: false, steppedAt: null });
  assert.equal(phoenix.asked.length - reads, 2);
  /* A cold instance with the store down has nothing: it says so and what to wait — and does not read Phoenix deep. */
  resetFuturesBriefCaches();
  reads = phoenix.asked.length;
  const cold = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(cold.ok, true);
  assert.equal(cold.value.verdict.code, "NOT_ENOUGH_READ");
  assert.deepEqual({ kept: cold.value.round.kept, fresh: cold.value.round.fresh, steppedAt: cold.value.round.steppedAt }, { kept: 0, fresh: 0, steppedAt: null });
  assert.equal(cold.value.retryAfterSeconds, REST_MS / 1000);
  assert.equal(phoenix.asked.length - reads, 2);
  /* The store is left alone for a while, then asked again — and, back, serves the brief. */
  const calls = watched.calls.length;
  time.clock.now += REST_MS;
  await readFuturesBrief(ASK, time.now, deps);
  assert.equal(watched.calls.length, calls, "not asked again within its rest");
  watched.broken.on = false;
  time.clock.now += 2 * REST_MS;
  const back = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(back.value.round.kept, 30);
});

test("with no store to share an instance keeps its own: the same turn and pace, in memory", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 150 });
  const deps = { store: null, sleep: time.sleep };
  const first = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(first.value.round.fresh, 3);
  assert.equal(phoenix.asked.length, 11);
  time.clock.now += REST_MS;
  const second = await readFuturesBrief(ASK, time.now, deps);
  assert.deepEqual({ fresh: second.value.round.fresh, kept: second.value.round.kept }, { fresh: 3, kept: 6 });
});

test("the stats failing is not a quiet market: no price was read, and the answer says so", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const { pathname } = new URL(String(url));
    asked.push(pathname);
    if (pathname === MARKETS) return new Response(JSON.stringify(SNAPSHOT.config), { status: 200 });
    return new Response("{}", { status: 503 });
  });
  const deps = { store: createMemoryGuardStore(), sleep: time.sleep };
  const read = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(read.ok, true);
  assert.equal(read.value.coverage.priced, 0);
  assert.equal(read.value.coverage.enough, false);
  assert.equal(read.value.verdict.code, "NOT_ENOUGH_READ");
  /* No market has a price to rank by: nothing deep is asked for. The rest — nothing read within it, read anew once it is over. */
  assert.equal(asked.length, 2);
  assert.equal(read.value.round.rateLimited, false);
  assert.equal(REST_MS, 20_000);
  assert.equal(read.value.retryAfterSeconds, 20);
  time.clock.now = SNAPSHOT.at + REST_MS - 1;
  const during = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(asked.length, 2);
  assert.equal(during.value.retryAfterSeconds, 1);
  time.clock.now = SNAPSHOT.at + REST_MS;
  const after = await readFuturesBrief(ASK, time.now, deps);
  assert.equal(asked.length, 4, "the first ask after the rest reads anew");
  /* Still failing: a rest of its own, counted from that round. */
  assert.equal(after.value.retryAfterSeconds, 20);
});

test("a round stays under the route's time, with or without a step of its own", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  /* Every answer of Phoenix takes three seconds of the clock, and there is no schedule. */
  const phoenix = fakePhoenix(t, time.clock, { tookMs: 3_000 });
  const read = await readFuturesBrief(ASK, time.now, { store: createMemoryGuardStore(), sleep: time.sleep });
  assert.ok(ROUND_BUDGET_MS === 12_000 && ROUND_WORST_MS === 20_000 && ROUND_WORST_MS < 30_000, "the route's maxDuration of 30 s stands above the worst round");
  /* The markets' two reads at once (six seconds of this clock), then reads while under twelve: one or two, not a step's. */
  assert.ok(phoenix.asked.length <= 2 + 2, `${phoenix.asked.length} reads`);
  assert.ok(phoenix.asked.every((one) => one.at - SNAPSHOT.at < ROUND_BUDGET_MS));
  assert.equal(read.value.round.outOfTime, true);
  assert.equal(read.value.round.fresh, 0, "a market half read is not kept");
  assert.equal(read.value.verdict.code, "NOT_ENOUGH_READ");
  assert.equal(read.value.retryAfterSeconds, REST_MS / 1000);
});

test("Ryntra's builder fee, when its reader is given, is carried into the plans as its own figure", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  fakePhoenix(t, time.clock);
  const store = createMemoryGuardStore();
  const deps = { store, sleep: time.sleep };
  await warm(5, time, store);
  const now = time.now;
  const without = await readFuturesBrief(ASK, now, deps);
  const withFee = await readFuturesBrief({ ...ASK, builderBps: async () => 2 }, now, deps);
  const unread = await readFuturesBrief({ ...ASK, builderBps: async () => null }, now, deps);
  const failed = await readFuturesBrief({ ...ASK, builderBps: async () => Promise.reject(new Error("rpc")) }, now, deps);
  for (const read of [without, unread, failed]) {
    assert.equal(read.value.candidates[0].plan.basis.builderBps, null);
    assert.equal(read.value.candidates[0].plan.fees.builderUsd, null, "not read: not stated");
  }
  const plan = withFee.value.candidates[0].plan;
  assert.deepEqual(plan.basis.builderBps, { value: 2, source: "ryntra.builder", at: time.clock.now });
  /* This read's candidates rest at their zones: an order that takes no liquidity pays the builder nothing. */
  assert.equal(plan.entryOrder, "resting");
  assert.equal(plan.fees.builderUsd, 0);
});

test("the markets read failing is the brief failing — never a brief made up", async (t) => {
  resetFuturesBriefCaches();
  const time = fakeClock();
  fakePhoenix(t, time.clock, { retryAfter: null, limited: (path) => path === MARKETS });
  const read = await readFuturesBrief(ASK, time.now, { store: createMemoryGuardStore(), sleep: time.sleep });
  assert.deepEqual(read, { ok: false, code: "RATE_LIMITED", status: 429 });
});
