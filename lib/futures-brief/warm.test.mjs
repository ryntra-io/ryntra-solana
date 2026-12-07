// Run from repo root: node --test lib/futures-brief/warm.test.mjs
//
// The warm-up of the brief's deep reads: a market's read survives the compact form the store keeps; a step reads the
// unread first and the stalest after, one read after another under Phoenix's limit; Phoenix's 429 ends a step and its
// Retry-After is the rest; two steps at once are one. Phoenix is the recorded fixture behind a limit counted as it was
// measured; the clock is the test's; nothing leaves.
import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";

import { createMemoryGuardStore } from "../guard/store.ts";
import { bookFrom, candlesFrom, fundingFrom } from "../phoenix/market-data.ts";
import { retryAfterOf } from "../phoenix/read.server.ts";
import { inputFrom } from "./assemble.ts";
import { briefFrom } from "./brief.ts";
import { MARKETS, SNAPSHOT, STATS, fakeClock, fakePhoenix, watchedStore } from "./fixtures/fake-phoenix.mjs";
import { STEP_BUDGET_MS, WARM_COLLECTION, resetWarm, warmFuturesBrief, warmStep } from "./warm.server.ts";
import {
  CORE_PER_STEP,
  DEEP_MAX_AGE_MS,
  DEEP_TTL_MS,
  FUNDING_TTL_MS,
  PHOENIX_BURST,
  PHOENIX_READS_PER_MINUTE,
  READ_GAP_MS,
  REST_FALLBACK_MS,
  REST_MAX_MS,
  REST_MIN_MS,
  ROW_MAX_CHARS,
  STEP_PERIOD_MS,
  STEP_READS,
  STEP_TURN_MS,
  packDeep,
  restAfter,
  rowFrom,
  stateFrom,
  stepQueue,
  unpackDeep,
} from "./warm.ts";

const SYMBOLS = Object.keys(SNAPSHOT.deep);
const LIMIT = { burst: PHOENIX_BURST, perSecond: PHOENIX_READS_PER_MINUTE / 60 };
const zipped = (raw) => gzipSync(JSON.stringify(packDeep(raw))).toString("base64");
const unzipped = (z, at, fundingAt) => unpackDeep(JSON.parse(gunzipSync(Buffer.from(z, "base64")).toString("utf8")), at, fundingAt);
const deepPaths = (asked) => asked.filter((one) => one.path !== MARKETS && one.path !== STATS);

test("the pace stands under Phoenix's measured limit, and a step inside its turn and its route's time", () => {
  assert.equal(PHOENIX_BURST, 20);
  assert.equal(PHOENIX_READS_PER_MINUTE, 60);
  /* A step: at most two fifths of a minute's refill, and slower than the refill while it runs. */
  assert.equal(STEP_READS, 24);
  assert.ok(STEP_READS / PHOENIX_READS_PER_MINUTE <= 0.4);
  assert.ok(READ_GAP_MS > 60_000 / PHOENIX_READS_PER_MINUTE);
  assert.equal(CORE_PER_STEP, 7);
  /* Its reads at the pace fit the time in which they may start; the last ends inside the turn, the turn inside the
     schedule's minute and the route's 60 s. */
  assert.ok((STEP_READS - 1) * READ_GAP_MS < STEP_BUDGET_MS);
  assert.ok(STEP_BUDGET_MS + 8_000 <= STEP_TURN_MS && STEP_TURN_MS < STEP_PERIOD_MS);
  /* Thirty markets every five minutes with their funding every twenty, and the markets' two reads a step. */
  const steady = (30 * 3) / 5 + 30 / 20 + 2;
  assert.ok(steady < STEP_READS && steady / PHOENIX_READS_PER_MINUTE < 0.4, String(steady));
});

test("a market's read survives the store's compact form: every candle, level and rate the parsers read", () => {
  const at = SNAPSHOT.at;
  let chars = 0;
  let largest = 0;
  const deep = {};
  for (const symbol of SYMBOLS) {
    const raw = SNAPSHOT.deep[symbol];
    const z = zipped(raw);
    chars += z.length;
    largest = Math.max(largest, z.length);
    const back = unzipped(z, at, raw.funding ? at : 0);
    deep[symbol] = back;
    for (const [frame, key] of [["5m", "candles5m"], ["1h", "candles1h"]]) assert.deepEqual(candlesFrom(back[key], symbol, frame, at), candlesFrom(raw[key], symbol, frame, at), `${symbol} ${frame}`);
    assert.deepEqual(bookFrom(back.book, symbol, at), bookFrom(raw.book, symbol, at), `${symbol} book`);
    assert.deepEqual(back.funding === undefined ? null : fundingFrom(back.funding, symbol, at), raw.funding === undefined ? null : fundingFrom(raw.funding, symbol, at), `${symbol} funding`);
    assert.equal(back.at, at);
  }
  /* Some ten kilobytes a market, a ninth of what Phoenix sent, and far under the row's ceiling. */
  const sent = SYMBOLS.reduce((sum, symbol) => sum + JSON.stringify(SNAPSHOT.deep[symbol]).length, 0);
  assert.ok(chars / SYMBOLS.length < 16_000, `${Math.round(chars / SYMBOLS.length)} chars a market`);
  assert.ok(chars < sent / 6, `${chars} of ${sent}`);
  assert.ok(largest < ROW_MAX_CHARS / 2, `${largest}`);
  /* And the brief made from the stored form is the brief made from Phoenix's answers. */
  const params = { sizeUsd: 10_000, riskUsd: 100 };
  const direct = briefFrom(inputFrom({ at, config: SNAPSHOT.config, stats: SNAPSHOT.stats, deep: Object.fromEntries(SYMBOLS.map((symbol) => [symbol, { ...SNAPSHOT.deep[symbol], at, ...(SNAPSHOT.deep[symbol].funding ? { fundingAt: at } : {}) }])) }, params));
  const stored = briefFrom(inputFrom({ at, config: SNAPSHOT.config, stats: SNAPSHOT.stats, deep }, params));
  assert.deepEqual(stored, direct);
  assert.ok(direct.candidates.length >= 1);
});

test("the compact form reads anything defensively", () => {
  assert.deepEqual(packDeep({}), {});
  assert.deepEqual(packDeep({ candles5m: "x", book: [], funding: { rates: "y" } }), {});
  assert.deepEqual(unpackDeep(null, 5, 0), { at: 5 });
  assert.deepEqual(unpackDeep({ m5: [[1]], h1: "z", book: { bids: 1 }, funding: [[1, "0.1"]] }, 5, 0), { at: 5 });
  /* The rates count only with the time they were read. */
  assert.deepEqual(unpackDeep({ funding: [[1, "0.1"], "x"] }, 5, 4), { at: 5, fundingAt: 4, funding: { rates: [{ timestamp: 1, fundingRatePercentage: "0.1" }] } });
  assert.equal(rowFrom({ v: 1, symbol: "BTC", at: 0, z: "" }), null);
  assert.equal(rowFrom({ v: 2, symbol: "BTC", at: 5, z: "" }), null);
  assert.deepEqual(rowFrom({ v: 1, symbol: "BTC", at: 5, z: "a", extra: 1 }), { v: 1, symbol: "BTC", at: 5, fundingAt: 0, z: "a" });
  assert.equal(stateFrom({ leaseUntil: 5 }), null);
  assert.deepEqual(stateFrom({ version: 3, leaseUntil: "x", times: { btc: [5, 0], eth: "y" } }), { version: 3, leaseUntil: 0, restUntil: 0, steppedAt: 0, scheduledAt: 0, times: { btc: [5, 0, 0] } });
});

test("which markets a step reads: the unread in the list's order, then the stalest; the fresh wait", () => {
  const now = 10_000_000;
  const min = 60_000;
  const symbols = ["BTC", "SOL", "ETH", "JUP", "MET", "HYPE"];
  const times = {
    /* Read six and nine minutes ago: stale, the older first. */
    btc: [now - 6 * min, now - 6 * min, now - 6 * min],
    eth: [now - 9 * min, now - 30 * min, now - 9 * min],
    /* Read two minutes ago: fresh. */
    jup: [now - 2 * min, now - 2 * min, now - 2 * min],
    /* Too old to use: as good as unread. */
    met: [now - 16 * min, 0, now - 16 * min],
    /* Never read, but tried a minute ago and failed: it waits its turn. */
    hype: [0, 0, now - min],
  };
  /* Enough is usable: the funding is read where it is twenty minutes old or was never read. */
  assert.deepEqual(stepQueue(symbols, times, now, 3), [
    { symbol: "SOL", funding: true },
    { symbol: "MET", funding: true },
    { symbol: "ETH", funding: true },
    { symbol: "BTC", funding: false },
  ]);
  /* Too few usable for a brief: every read goes to candles and books. */
  assert.deepEqual(stepQueue(symbols, times, now, 5).map((task) => task.funding), [false, false, false, false]);
  assert.deepEqual(stepQueue(symbols, {}, now, 5).map((task) => task.symbol), symbols);
  assert.deepEqual(stepQueue([], times, now, 0), []);
  assert.ok(DEEP_TTL_MS === 5 * min && DEEP_MAX_AGE_MS === 15 * min && FUNDING_TTL_MS === 20 * min);
});

test("Phoenix's Retry-After is the rest, within its bounds", () => {
  assert.equal(retryAfterOf("2"), 2);
  assert.equal(retryAfterOf(" 1.5 "), 1.5);
  for (const header of [null, "", "soon", "Wed, 21 Oct 2026 07:28:00 GMT", "-3"]) assert.equal(retryAfterOf(header), null, String(header));
  assert.equal(restAfter(7), 7_000);
  assert.equal(restAfter(0), REST_MIN_MS);
  assert.equal(restAfter(3_600), REST_MAX_MS);
  assert.equal(restAfter(null), REST_FALLBACK_MS);
  assert.equal(restAfter(undefined), REST_FALLBACK_MS);
});

test("the limit the tests count by is the one measured: twenty at once, then one a second", async (t) => {
  const { clock } = fakeClock();
  const phoenix = fakePhoenix(t, clock, { bucket: LIMIT, tookMs: 200 });
  const statuses = [];
  for (let i = 0; i < 30; i += 1) statuses.push((await fetch(`https://phoenix.test${STATS}`)).status);
  /* Some twenty-five in five seconds, as live (24 and 25 on two tries); the next is refused with the header. */
  const refused = statuses.indexOf(429);
  assert.ok(refused === 24 || refused === 25, String(refused));
  assert.equal(phoenix.bucket.refused, 30 - refused);
  assert.equal((await fetch(`https://phoenix.test${STATS}`)).headers.get("retry-after"), "2");
});

test("a step reads one after another under the limit: seven markets a minute from cold, never the burst", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const phoenix = fakePhoenix(t, clock, { bucket: LIMIT, tookMs: 180 });
  const store = createMemoryGuardStore();
  const step = await warmFuturesBrief(now, { store, sleep });
  assert.equal(step.ran, true);
  assert.equal(step.rateLimited, false);
  assert.equal(step.outOfTime, false);
  /* The markets and their stats, then seven markets' candles and book: no funding until a brief can be made. */
  assert.equal(step.reads, 2 + 7 * 3);
  assert.deepEqual({ asked: step.asked, read: step.read, stored: step.stored, funding: step.funding, usable: step.usable }, { asked: 30, read: 7, stored: 7, funding: 0, usable: 7 });
  assert.deepEqual(phoenix.paths().slice(0, 2), [MARKETS, STATS]);
  /* The busiest first, each market's three reads together. */
  const first = deepPaths(phoenix.asked).map((one) => one.path);
  assert.deepEqual(first.slice(0, 3), ["/v1/candles_v2/BTC", "/v1/candles_v2/BTC", "/v1/view/orderbook/BTC"]);
  assert.deepEqual([...new Set(first.map((path) => path.split("/").pop()))], SYMBOLS.slice(0, 7));
  /* Never two reads closer than the gap, and Phoenix's twenty at once are left where they were. */
  for (let i = 1; i < phoenix.asked.length; i += 1) assert.ok(phoenix.asked[i].at - phoenix.asked[i - 1].at >= READ_GAP_MS, `read ${i}`);
  assert.equal(phoenix.bucket.refused, 0);
  assert.ok(phoenix.bucket.lowest >= PHOENIX_BURST - 1, String(phoenix.bucket.lowest));
  assert.ok(clock.now - SNAPSHOT.at < STEP_BUDGET_MS);
});

test("a step a minute: enough for a brief in four steps, all thirty in five, and then every market stays fresh", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const phoenix = fakePhoenix(t, clock, { bucket: LIMIT, tookMs: 180 });
  const store = createMemoryGuardStore();
  const usable = [];
  const minutes = 45;
  for (let minute = 0; minute < minutes; minute += 1) {
    clock.now = SNAPSHOT.at + minute * STEP_PERIOD_MS;
    const before = phoenix.asked.length;
    const step = await warmFuturesBrief(now, { store, sleep });
    assert.equal(step.ran, true, `minute ${minute}`);
    assert.ok(phoenix.asked.length - before <= STEP_READS, `minute ${minute}: ${phoenix.asked.length - before} reads`);
    usable.push(step.usable);
  }
  assert.deepEqual(usable.slice(0, 5), [7, 14, 21, 28, 30]);
  assert.ok(usable.slice(4).every((count) => count === 30), usable.join(","));
  /* Phoenix never asked to slow down and its burst was never drawn on. */
  assert.equal(phoenix.bucket.refused, 0);
  assert.ok(phoenix.bucket.lowest >= PHOENIX_BURST - 1);
  /* Once warm: about 21 reads a minute — a little over a third of the limit. */
  const from = SNAPSHOT.at + 15 * STEP_PERIOD_MS;
  const steady = phoenix.asked.filter((one) => one.at >= from).length / (minutes - 15);
  assert.ok(steady > 18 && steady < 23, String(steady));
  /* No market's read is ever older than a brief may use; each market's funding has been read. */
  const state = stateFrom(await store.collection(WARM_COLLECTION).get("state"));
  for (const symbol of SYMBOLS) {
    const [core, funding] = state.times[symbol.toLowerCase()];
    assert.ok(clock.now - core < DEEP_TTL_MS + 2 * STEP_PERIOD_MS, `${symbol} ${clock.now - core}`);
    assert.ok(funding > 0 && clock.now - funding < FUNDING_TTL_MS + 6 * STEP_PERIOD_MS, `${symbol} funding`);
    const row = rowFrom(await store.collection(WARM_COLLECTION).get(`deep:${symbol.toLowerCase()}`));
    assert.equal(row.at, core);
    assert.ok(row.z.length < ROW_MAX_CHARS);
    if (SNAPSHOT.deep[symbol].funding) assert.ok(row.fundingAt > 0, `${symbol} keeps its rates`);
  }
});

test("Phoenix's 429 ends the step at once; its Retry-After is the rest; a market half read is not kept", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  /* Phoenix answers the markets and four markets, then the book of the fifth is refused: wait seven seconds. */
  const limit = { on: true };
  const phoenix = fakePhoenix(t, clock, { tookMs: 150, retryAfter: "7", limited: (path, asked) => limit.on && asked.length > 2 + 4 * 3 + 2 });
  const store = createMemoryGuardStore();
  const step = await warmFuturesBrief(now, { store, sleep });
  assert.equal(step.rateLimited, true);
  assert.equal(step.retryAfterSeconds, 7);
  assert.equal(step.reads, 2 + 4 * 3 + 3, "nothing is read after the 429");
  assert.equal(phoenix.asked.length, step.reads);
  assert.deepEqual({ read: step.read, stored: step.stored, usable: step.usable }, { read: 4, stored: 4, usable: 4 });
  assert.equal(step.restUntil, clock.now + 7_000);
  const fifth = SYMBOLS[4].toLowerCase();
  assert.equal(await store.collection(WARM_COLLECTION).get(`deep:${fifth}`), undefined);
  assert.equal(stateFrom(await store.collection(WARM_COLLECTION).get("state")).times[fifth], undefined);
  /* Until the rest is over no step reads, whoever asks. */
  const reads = phoenix.asked.length;
  clock.now += 6_999;
  const during = await warmStep({ now, budgetMs: 10_000, maxReads: 22, scheduled: false, markets: { config: SNAPSHOT.config, stats: SNAPSHOT.stats } }, { store, sleep });
  assert.deepEqual({ ran: during.ran, skipped: during.skipped, reads: during.reads, rateLimited: during.rateLimited }, { ran: false, skipped: "rest", reads: 0, rateLimited: true });
  assert.equal(phoenix.asked.length, reads);
  /* The next minute's step goes on from the market the 429 cut. */
  limit.on = false;
  clock.now = SNAPSHOT.at + STEP_PERIOD_MS;
  const next = await warmFuturesBrief(now, { store, sleep });
  assert.equal(next.ran, true);
  assert.equal(deepPaths(phoenix.asked.slice(reads))[0].path, `/v1/candles_v2/${SYMBOLS[4]}`);
});

test("a 429 without the header rests the fallback; one on the markets themselves reads nothing more", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const phoenix = fakePhoenix(t, clock, { retryAfter: null, limited: (path) => path === MARKETS });
  const store = createMemoryGuardStore();
  const step = await warmFuturesBrief(now, { store, sleep });
  assert.deepEqual({ reads: step.reads, rateLimited: step.rateLimited, retryAfterSeconds: step.retryAfterSeconds, read: step.read }, { reads: 1, rateLimited: true, retryAfterSeconds: null, read: 0 });
  assert.equal(step.restUntil, clock.now + REST_FALLBACK_MS);
  assert.equal(phoenix.asked.length, 1);
});

test("two steps at once are one: the second finds the turn taken and reads nothing", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const phoenix = fakePhoenix(t, clock, { tookMs: 100 });
  const store = createMemoryGuardStore();
  const [one, two] = await Promise.all([warmFuturesBrief(now, { store, sleep }), warmFuturesBrief(now, { store, sleep })]);
  const ran = [one, two].filter((step) => step.ran);
  const skipped = [one, two].filter((step) => !step.ran);
  assert.equal(ran.length, 1);
  assert.deepEqual({ skipped: skipped[0].skipped, reads: skipped[0].reads }, { skipped: "turn", reads: 0 });
  assert.equal(phoenix.asked.length, ran[0].reads);
  assert.equal(ran[0].reads, 23);
  /* The turn lasts as long as the reads are worth at the pace: no step before it ends, the next minute's after. */
  assert.equal(ran[0].leaseUntil, SNAPSHOT.at + Math.ceil((23 * STEP_TURN_MS) / STEP_READS));
  clock.now = ran[0].leaseUntil - 1;
  const early = await warmFuturesBrief(now, { store, sleep });
  assert.deepEqual({ ran: early.ran, skipped: early.skipped, reads: early.reads }, { ran: false, skipped: "turn", reads: 0 });
  assert.equal(phoenix.asked.length, 23);
  clock.now = SNAPSHOT.at + STEP_PERIOD_MS;
  assert.equal((await warmFuturesBrief(now, { store, sleep })).ran, true);
});

test("a slow Phoenix: no read starts past the step's time, and a market the time cut is not kept", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  /* Every answer takes four seconds. */
  const phoenix = fakePhoenix(t, clock, { tookMs: 4_000 });
  const store = createMemoryGuardStore();
  const step = await warmFuturesBrief(now, { store, sleep });
  assert.equal(step.outOfTime, true);
  assert.ok(clock.now - SNAPSHOT.at <= STEP_BUDGET_MS + 4_000, String(clock.now - SNAPSHOT.at));
  assert.ok(phoenix.asked.every((one) => one.at - SNAPSHOT.at < STEP_BUDGET_MS));
  /* Nine reads in the time: the markets' two, two markets whole, and one read of a third that is not kept. */
  assert.deepEqual({ reads: step.reads, read: step.read, stored: step.stored, usable: step.usable }, { reads: 9, read: 2, stored: 2, usable: 2 });
  assert.deepEqual(Object.keys(stateFrom(await store.collection(WARM_COLLECTION).get("state")).times), SYMBOLS.slice(0, 2).map((symbol) => symbol.toLowerCase()));
});

test("a store that fails stops the schedule's step before Phoenix is read — the step throws for its route to report", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const phoenix = fakePhoenix(t, clock);
  const watched = watchedStore(createMemoryGuardStore());
  watched.broken.on = true;
  await assert.rejects(warmFuturesBrief(now, { store: watched.store, sleep }), /the store is down/);
  assert.equal(phoenix.asked.length, 0);
});

test("a market Phoenix has nothing of is tried once in its turn, not every step", async (t) => {
  resetWarm();
  const { clock, now, sleep } = fakeClock();
  const gone = `/${SYMBOLS[0]}`;
  const phoenix = fakePhoenix(t, clock, { tookMs: 100 });
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url) => (new URL(String(url)).pathname.endsWith(gone) ? (phoenix.asked.push({ path: new URL(String(url)).pathname, at: clock.now }), new Response("{}", { status: 503 })) : real(url)));
  const store = createMemoryGuardStore();
  const first = await warmFuturesBrief(now, { store, sleep });
  assert.equal(first.read, 6, "the market that failed took a turn's three reads");
  clock.now = SNAPSHOT.at + STEP_PERIOD_MS;
  const before = phoenix.asked.length;
  await warmFuturesBrief(now, { store, sleep });
  assert.ok(!phoenix.asked.slice(before).some((one) => one.path.endsWith(gone)), "not again a minute later");
  clock.now = SNAPSHOT.at + DEEP_TTL_MS + STEP_PERIOD_MS;
  const later = phoenix.asked.length;
  await warmFuturesBrief(now, { store, sleep });
  assert.equal(deepPaths(phoenix.asked.slice(later))[0].path, `/v1/candles_v2${gone}`, "first again once its turn is back");
});
