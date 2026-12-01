/**
 * The token's risk facts, one copy for every instance. What the quote and the order may rely on: one read
 * per token at a time, never a throw, a read nobody waits on kept running, the order's wait bounded in the reader's
 * own words, and the quote never waiting at all.
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  readRiskFactsForOrder,
  readRiskFactsShared,
  riskFactsWithin,
  settledNow,
  youngEnough,
  ORDER_FACTS_MAX_AGE_MS,
  RISK_FACTS_FRESH_S,
  RISK_FACTS_HELD_MS,
  RISK_SHARED_TIMEOUT_MS,
  RISK_UNDER_WAY_MS,
} from "./risk-facts-shared.server.ts";
import { riskFactsPending, RISK_READ_TIMEOUT_MS } from "./risk-facts.ts";
import { TRADE_RISK_LIMITS } from "./trade-risk.ts";

const NOW = Date.parse("2026-11-30T12:00:00.000Z");

const read = (mint, at = NOW - 5_000) => ({
  state: "READ",
  mint,
  facts: { mint, at },
  readAt: new Date(at).toISOString(),
});

function held() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

test("an instance reads one token once at a time: a second ask joins the first", async () => {
  const gate = held();
  let reads = 0;
  const deps = { read: async (mint) => (reads += 1, await gate.promise, read(mint)), keepAlive: () => {}, now: () => NOW };
  const first = readRiskFactsShared("MintJoin1111111111111111111111111111111111", deps);
  const second = readRiskFactsShared("MintJoin1111111111111111111111111111111111", deps);
  assert.equal(first, second, "the same read");
  gate.resolve();
  assert.equal((await first).state, "READ");
  assert.equal(reads, 1);
  /* Settled, it is let go: the next ask reads again (outside Next there is no shared copy to answer it). */
  await readRiskFactsShared("MintJoin1111111111111111111111111111111111", { ...deps, read: async (mint) => (reads += 1, read(mint)) });
  assert.equal(reads, 2);
});

test("a read nobody waits on is kept running past the answer", async () => {
  const kept = [];
  const work = readRiskFactsShared("MintKeep1111111111111111111111111111111111", { read: async (mint) => read(mint), keepAlive: (promise) => kept.push(promise), now: () => NOW });
  assert.equal(kept.length, 1);
  assert.equal(kept[0], work);
  await work;
});

test("never throws: a read that throws answers NOT_READ with a reason", async () => {
  const reading = await readRiskFactsShared("MintThrow111111111111111111111111111111111", {
    read: async () => {
      throw new Error("boom");
    },
    keepAlive: () => {},
    now: () => NOW,
  });
  assert.equal(reading.state, "NOT_READ");
  assert.match(reading.why, /could not be read/);
});

test("a reading the gateway did not give is answered as it came", async () => {
  const refused = { state: "NOT_READ", mint: "MintNo11111111111111111111111111111111111", why: "The market-data gateway did not serve the token's chain facts (HTTP 503).", readAt: new Date(NOW).toISOString() };
  const reading = await readRiskFactsShared(refused.mint, { read: async () => refused, keepAlive: () => {}, now: () => NOW });
  assert.deepEqual(reading, refused);
});

test("the copy is never served past the age a verdict reads as current", () => {
  assert.ok(RISK_FACTS_HELD_MS < TRADE_RISK_LIMITS.factsFreshSeconds * 1_000, "held < the verdict's own freshness");
  assert.ok(RISK_FACTS_FRESH_S * 1_000 < RISK_FACTS_HELD_MS, "fresh, then served while read behind, then no copy");
  assert.ok(RISK_SHARED_TIMEOUT_MS > RISK_READ_TIMEOUT_MS, "the read behind is given the time a cold read takes");
  assert.ok(ORDER_FACTS_MAX_AGE_MS <= 60_000, "a signed verdict meets facts no older than the gateway's own minute");
  assert.ok(RISK_UNDER_WAY_MS > RISK_SHARED_TIMEOUT_MS);
});

test("an order takes the facts only while they are at most a minute old; older, it asks the gateway now", async () => {
  const mint = "MintOrder111111111111111111111111111111111";
  const asked = [];
  const answers = [read(mint, NOW - 3 * 60_000), read(mint, NOW - 2_000)];
  const deps = { read: async (m) => (asked.push(m), answers.shift()), keepAlive: () => {}, now: () => NOW };
  const reading = await readRiskFactsForOrder(mint, deps);
  assert.equal(asked.length, 2, "the copy's facts were three minutes old: the gateway was asked again");
  assert.equal(reading.facts.at, NOW - 2_000);

  asked.length = 0;
  const young = await readRiskFactsForOrder(mint, { ...deps, read: async (m) => (asked.push(m), read(m, NOW - 30_000)) });
  assert.equal(asked.length, 1, "half a minute old: taken as it is");
  assert.equal(young.facts.at, NOW - 30_000);

  assert.equal(youngEnough(read(mint, NOW - ORDER_FACTS_MAX_AGE_MS), ORDER_FACTS_MAX_AGE_MS, NOW), true);
  assert.equal(youngEnough(read(mint, NOW - ORDER_FACTS_MAX_AGE_MS - 1), ORDER_FACTS_MAX_AGE_MS, NOW), false);
  assert.equal(youngEnough({ state: "NOT_READ", mint, why: "x", readAt: "" }, ORDER_FACTS_MAX_AGE_MS, NOW), false);
});

test("a reading the gateway did not give is the order's answer as it came — the gateway is not asked twice", async () => {
  const mint = "MintOrderNo1111111111111111111111111111111";
  let asked = 0;
  const refused = { state: "NOT_READ", mint, why: "The market-data gateway did not serve the token's chain facts (HTTP 503).", readAt: new Date(NOW).toISOString() };
  const reading = await readRiskFactsForOrder(mint, { read: async () => (asked += 1, refused), keepAlive: () => {}, now: () => NOW });
  assert.equal(asked, 1);
  assert.deepEqual(reading, refused);
});

test("a read that never settles is let go: the next ask on the instance reads anew", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const mint = "MintHung11111111111111111111111111111111111";
  let asked = 0;
  const deps = { read: () => (asked += 1, new Promise(() => {})), keepAlive: () => {}, now: () => NOW };
  const hung = readRiskFactsShared(mint, deps);
  assert.equal(readRiskFactsShared(mint, deps), hung, "joined while under way");
  t.mock.timers.tick(RISK_UNDER_WAY_MS);
  const reading = await hung;
  assert.equal(reading.state, "NOT_READ");
  assert.match(reading.why, /did not answer in time/);
  const again = readRiskFactsShared(mint, deps);
  assert.notEqual(again, hung);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asked, 2, "a new read, not the hung one");
  t.mock.timers.tick(RISK_UNDER_WAY_MS);
});

test("the order's wait: facts in hand are taken at once, a read under way at most `ms`, in the reader's own words", async () => {
  const mint = "MintWait1111111111111111111111111111111111";
  const inHand = await riskFactsWithin(Promise.resolve(read(mint)), 1_500, mint);
  assert.equal(inHand.state, "READ");

  const started = Date.now();
  const late = await riskFactsWithin(new Promise(() => {}), 60, mint, () => new Date(NOW));
  assert.ok(Date.now() - started < 1_000);
  assert.equal(late.state, "NOT_READ");
  assert.equal(late.why, "The market-data gateway did not answer in time, so the token's chain facts were not read.");
  assert.equal(late.readAt, new Date(NOW).toISOString());

  const slow = held();
  const racing = riskFactsWithin(slow.promise, 1_000, mint);
  setTimeout(() => slow.resolve(read(mint)), 20);
  assert.equal((await racing).state, "READ", "a read that lands inside the wait is the answer");
});

test("the quote's look: what has settled by now, or null — never a longer wait", async () => {
  assert.deepEqual(await settledNow(Promise.resolve(7)), 7);
  const started = Date.now();
  assert.equal(await settledNow(new Promise(() => {})), null);
  assert.ok(Date.now() - started < 200);
  const pending = riskFactsPending("MintPend1111111111111111111111111111111111", new Date(NOW).toISOString());
  assert.equal(pending.state, "NOT_READ");
  assert.match(pending.why, /still being read; the Review waits for them before anything can be signed/);
});
