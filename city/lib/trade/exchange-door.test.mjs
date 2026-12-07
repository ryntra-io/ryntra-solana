// Run from repo root: node --test city/lib/trade/exchange-door.test.mjs
//
// The card's one exchange door over its two venues: the market makers' lane first, Sunrise's beside it.
import assert from "node:assert/strict";
import test from "node:test";

import { DOOR_OFF_MS, EQUITIES_DOOR, bestCandidate, createEquitiesDoor, createExchangeDoor } from "./exchange-door.ts";
import { ORDER_IN_FLIGHT, prepareSunrise } from "./sunrise.ts";

const TRADE = { inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", outputMint: "AAPLEDt8RpzPgXyhvFzkMBofvFSQw9gpeMCoUdPdLnB8", amountRaw: "1000000000" };
const ENGINE = { inRaw: "1000000000", outRaw: "2800000" };
const PERSON = "FWeKFYwdsVeGpzDjKADHNU8Zyrgqpqht7KviA3Gvodny";
const candidate = (venue, outRaw, wins = true, more = {}) => ({ candidate: { venue, inRaw: "1000000000", outRaw }, wins, edgeBps: wins ? 12 : null, feeBps: 10, midPriceUsd: null, midPriceAt: null, expiresAt: null, estimatedDurationMs: null, ...more });
const ok = (value, status = 200) => ({ ok: true, value, status });
const failed = (code) => ({ ok: false, failure: { code, message: code, ownerLock: null } });

function door(script) {
  const calls = [];
  const act = (action) => async (input) => {
    calls.push({ action, input });
    const answer = script[action];
    return typeof answer === "function" ? answer(input, calls.filter((call) => call.action === action).length) : answer;
  };
  return { calls, door: { quote: act("quote"), order: act("order"), execute: act("execute"), status: act("status") } };
}
const order = (key) => ok({ ok: true, key, transactionBase64: "AA==", youPayRaw: "1000000000", youGetRaw: "2834218", feeBps: 10, expiresAt: null, estimatedDurationMs: null, filledInTransaction: false, programs: [] });

test("of the doors' prices, the one that pays the person most is shown; a tie keeps the market makers'; a loser is never shown as a winner", () => {
  const equities = candidate("equities", "2834218");
  const sunrise = candidate("sunrise", "2840000");
  assert.equal(bestCandidate([equities, sunrise]), sunrise);
  assert.equal(bestCandidate([equities, candidate("sunrise", "2834218")]), equities);
  assert.equal(bestCandidate([equities, null]), equities);
  assert.equal(bestCandidate([null, sunrise]), sunrise);
  assert.equal(bestCandidate([candidate("equities", "2790000", false), sunrise]), sunrise);
  const losing = candidate("equities", "2790000", false);
  assert.equal(bestCandidate([losing, null]), losing);
  assert.equal(bestCandidate([null, null]), null);
});

test("both doors are asked at once — the market makers' with the wallet — and the order goes to the door whose price was shown", async () => {
  const equities = door({ quote: ok({ candidate: candidate("equities", "2834218", true, { settles: "later" }) }), order: order("e".repeat(64)), status: ok({ ok: true, key: "e".repeat(64), status: "CONFIRMED", done: false, txHash: null, orders: [], shortRaw: null }, 202) });
  const sunrise = door({ quote: ok({ candidate: candidate("sunrise", "2820000") }), order: order("5".repeat(64)) });
  const both = createExchangeDoor({ equities: equities.door, sunrise: sunrise.door });
  const priced = await both.quote({ ...TRADE, engine: ENGINE, person: PERSON });
  assert.equal(priced.value.candidate.candidate.venue, "equities");
  assert.equal(priced.value.candidate.settles, "later");
  assert.equal(equities.calls[0].input.person, PERSON);
  const built = await both.order({ ...TRADE, person: PERSON });
  assert.equal(built.value.key, "e".repeat(64));
  assert.equal(sunrise.calls.filter((call) => call.action === "order").length, 0);
  await both.status({ key: "e".repeat(64) });
  assert.deepEqual(equities.calls.at(-1), { action: "status", input: { key: "e".repeat(64) } });
  assert.equal(sunrise.calls.filter((call) => call.action === "status").length, 0);

  /* Where Sunrise pays more, its door builds the order. */
  const better = door({ quote: ok({ candidate: candidate("sunrise", "2850000") }), order: order("5".repeat(64)) });
  const second = createExchangeDoor({ equities: door({ quote: ok({ candidate: candidate("equities", "2834218") }) }).door, sunrise: better.door });
  assert.equal((await second.quote({ ...TRADE, engine: ENGINE, person: PERSON })).value.candidate.candidate.venue, "sunrise");
  assert.equal((await second.order({ ...TRADE, person: PERSON })).value.key, "5".repeat(64));
});

test("a door that is not there never fails the other, and is left alone for a while", async () => {
  let clock = 1_000;
  const gone = door({ quote: failed("NOT_FOUND") });
  const sunrise = door({ quote: ok({ candidate: candidate("sunrise", "2850000") }) });
  const both = createExchangeDoor({ equities: gone.door, sunrise: sunrise.door }, { now: () => clock });
  assert.equal((await both.quote({ ...TRADE, engine: ENGINE })).value.candidate.candidate.venue, "sunrise");
  await both.quote({ ...TRADE, engine: ENGINE });
  assert.equal(gone.calls.length, 1, "not asked again at once");
  clock += DOOR_OFF_MS + 1;
  await both.quote({ ...TRADE, engine: ENGINE });
  assert.equal(gone.calls.length, 2);

  /* Every door gone: «not here» — the card then leaves the lane alone. No door with a price: no candidate, not an error. */
  const none = createExchangeDoor({ equities: door({ quote: failed("NOT_FOUND") }).door, sunrise: door({ quote: failed("HTTP_404") }).door });
  assert.equal((await none.quote({ ...TRADE, engine: ENGINE })).failure.code, "NOT_FOUND");
  const quiet = createExchangeDoor({ equities: door({ quote: ok({ candidate: null }) }).door, sunrise: door({ quote: failed("TIMEOUT") }).door });
  assert.deepEqual((await quiet.quote({ ...TRADE, engine: ENGINE })).value, { candidate: null });
  const silent = createExchangeDoor({ equities: door({ quote: failed("TIMEOUT") }).door, sunrise: door({ quote: failed("NOT_FOUND") }).door });
  assert.equal((await silent.quote({ ...TRADE, engine: ENGINE })).failure.code, "TIMEOUT");
});

test("after a reload the door that built an order is found by asking each: one that never built it has taken nothing", async () => {
  const sent = ok({ ok: true, key: "5".repeat(64), status: "CONFIRMED", done: true, txHash: "t", orders: [], shortRaw: null });
  const equities = door({ status: failed("EQUITIES_UNKNOWN"), execute: failed("EQUITIES_UNKNOWN") });
  const sunrise = door({ status: sent, execute: sent });
  const both = createExchangeDoor({ equities: equities.door, sunrise: sunrise.door });
  assert.equal((await both.status({ key: "5".repeat(64) })).ok, true);
  await both.status({ key: "5".repeat(64) });
  assert.equal(equities.calls.length, 1, "once found, the other door is not asked again");

  const nobody = createExchangeDoor({ equities: door({ status: failed("EQUITIES_UNKNOWN") }).door, sunrise: door({ status: failed("NOT_FOUND") }).door });
  assert.equal((await nobody.status({ key: "9".repeat(64) })).failure.code, "EQUITIES_UNKNOWN");
  const sunriseOnly = createExchangeDoor({ equities: door({ status: failed("NOT_FOUND") }).door, sunrise: door({ status: failed("SUNRISE_UNKNOWN") }).door });
  assert.equal((await sunriseOnly.status({ key: "9".repeat(64) })).failure.code, "SUNRISE_UNKNOWN");
  /* A real refusal of the first door is that order's own answer: the other door is not asked. */
  const refused = door({ status: failed("EQUITIES_TRANSACTION_FAILED") });
  const other = door({ status: sent });
  assert.equal((await createExchangeDoor({ equities: refused.door, sunrise: other.door }).status({ key: "7".repeat(64) })).failure.code, "EQUITIES_TRANSACTION_FAILED");
  assert.equal(other.calls.length, 0);
});

test("the market makers' door speaks the same four actions; an earlier order still landing steps aside, so the engine's route serves", async () => {
  const posts = [];
  const fetchStub = async (url, init) => {
    posts.push({ url, body: JSON.parse(init.body) });
    return { ok: false, status: 409, json: async () => ({ error: { code: ORDER_IN_FLIGHT, message: "An earlier order of this pair is still on its way." } }) };
  };
  const equities = createEquitiesDoor(fetchStub, { timers: { set: () => 0, clear: () => {} } });
  await equities.quote({ ...TRADE, engine: ENGINE });
  assert.equal(posts[0].url, EQUITIES_DOOR);
  assert.deepEqual(posts[0].body, { action: "quote", ...TRADE, engine: ENGINE, person: null });
  const prepared = await prepareSunrise({ side: "buy", ...TRADE, taker: PERSON }, { door: equities, sign: async () => ({ ok: false, reason: "" }), records: { read: () => null, write: () => {}, clear: () => {} }, now: () => 0, sleep: async () => {} });
  assert.deepEqual(prepared, { kind: "aside", code: ORDER_IN_FLIGHT });
  assert.deepEqual(posts.at(-1).body, { action: "order", ...TRADE, person: PERSON });
});

/* ------------------------------------------------------------------ the flow reads the second door's codes as the first's */

const { followSunrise } = await import("./sunrise.ts");
const RECORD = { schema: "ryntra.sunrise.order", v: 1, key: "e".repeat(64), taker: PERSON, signature: "sig", signedBase64: "AA==", ...TRADE, youPayRaw: "1000000000", youGetRaw: "2834218", estimatedDurationMs: 60_000, at: 0 };
const follow = (script, first) => {
  let clock = 0;
  const stand = door(script);
  const phases = [];
  const run = followSunrise(RECORD, { door: stand.door, sign: async () => ({ ok: false, reason: "" }), records: { read: () => RECORD, write: () => {}, clear: () => {} }, now: () => clock, sleep: async (ms) => void (clock += ms), onPhase: (phase) => phases.push(phase) }, first);
  return { run, stand, phases };
};
const sentBody = (more) => ({ ok: true, key: RECORD.key, status: "CONFIRMED", done: false, txHash: "sig", orders: [], shortRaw: null, ...more });

test("an order placed and filled later is followed to its end: open, then what arrived and what came back", async () => {
  const open = sentBody({ orders: [{ orderId: "o", type: "escrow", status: "OPEN", details: { openTxHash: "sig" } }] });
  const closed = sentBody({ done: true, orders: [{ orderId: "o", type: "escrow", status: "PARTIALLY_FILLED", details: { openTxHash: "sig", fillTxHash: "fill", deliveredAmountRaw: "2550000", returnedAmountRaw: "100000000" } }] });
  const { run, phases } = follow({ status: (input, nth) => ok(nth < 3 ? open : closed, nth < 3 ? 202 : 200) }, ok(sentBody({ status: "SUBMITTED" }), 202));
  const outcome = await run;
  assert.equal(outcome.kind, "filled");
  assert.deepEqual(outcome.fill, { ...{ inputMint: TRADE.inputMint, outputMint: TRADE.outputMint }, link: "fill", inputRaw: "900000000", outputRaw: "2550000", returnedRaw: "100000000", partial: true });
  assert.deepEqual(phases, ["open"]);

  const refunded = sentBody({ done: true, orders: [{ orderId: "o", type: "escrow", status: "REFUNDED", details: { openTxHash: "sig", refundTxHash: "back", returnedAmountRaw: "1000000000" } }] });
  const back = await follow({ status: ok(refunded) }, ok(sentBody({ status: "SUBMITTED" }), 202)).run;
  assert.deepEqual([back.kind, back.fill.returnedRaw, back.fill.link], ["returned", "1000000000", "back"]);
});

test("the market makers' door's endings mean what Sunrise's do: failed, nothing traded, and never «nothing traded» on an unknown", async () => {
  assert.equal((await follow({}, failed("EQUITIES_TRANSACTION_FAILED")).run).kind, "failed");
  assert.equal((await follow({}, failed("EQUITIES_ORDER_NOT_PLACED")).run).kind, "nothing");
  assert.equal((await follow({}, failed("EQUITIES_QUOTE_EXPIRED")).run).kind, "nothing");
  assert.equal((await follow({}, failed("EQUITIES_INVALID_TRANSACTION")).run).kind, "nothing");
  assert.equal((await follow({ status: failed("EQUITIES_TRANSACTION_EXPIRED") }, ok(sentBody({ status: "UNKNOWN" }), 202)).run).kind, "nothing");
  assert.equal((await follow({}, failed("EQUITIES_SIGNED")).run).kind, "refused");
  /* The door does not answer: asked again until the time runs out, then «not known yet» — kept, never sent anew. */
  const silent = follow({ status: failed("TIMEOUT") }, failed("TIMEOUT"));
  const unknown = await silent.run;
  assert.deepEqual([unknown.kind, unknown.open], ["unknown", false]);
  assert.equal(silent.stand.calls.filter((call) => call.action === "execute").length, 0);
  /* The door holds the order but never got its signed bytes: the very same bytes, handed in again. */
  const lost = follow({ status: (input, nth) => (nth === 1 ? failed("EQUITIES_UNKNOWN") : ok(sentBody({ done: true, orders: [{ orderId: "o", type: "fill", status: "FILLED", details: { fillTxHash: "sig" } }] }))), execute: ok(sentBody({ status: "SUBMITTED" }), 202) }, failed("TIMEOUT"));
  assert.equal((await lost.run).kind, "filled");
  assert.deepEqual(lost.stand.calls.find((call) => call.action === "execute").input, { key: RECORD.key, signedBase64: "AA==" });
});
