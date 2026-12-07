import { test } from "node:test";
import assert from "node:assert/strict";

import { GUARD, guardPrice, inside, liquidationPast, onTick, stopState } from "./guard.ts";

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test("the Guard stands 80% of the way from the entry to the liquidation, on the liquidation's safe side", () => {
  // Long at 100, liquidation at 80: the road is 20, the Guard 4 above the liquidation.
  near(guardPrice("long", 100, 80), 84);
  // Short at 100, liquidation at 125: the road is 25, the Guard 5 below the liquidation.
  near(guardPrice("short", 100, 125), 120);
});

test("never nearer the liquidation than half a per cent of its price", () => {
  // Long at 100, liquidation at 99.5: 20% of the road is 0.1, half a per cent of 99.5 is 0.4975.
  near(guardPrice("long", 100, 99.5), 99.5 + 0.4975);
  // A road shorter than the least room: nothing to guard between them.
  assert.equal(guardPrice("long", 100, 99.8), null);
});

test("nothing to guard: no liquidation, one on the wrong side, figures that are not prices", () => {
  assert.equal(guardPrice("long", 100, null), null);
  assert.equal(guardPrice("long", 100, 120), null, "a long's liquidation is below its entry");
  assert.equal(guardPrice("short", 100, 80), null, "a short's liquidation is above its entry");
  assert.equal(guardPrice("long", 0, 80), null);
  assert.equal(guardPrice("long", Number.NaN, 80), null);
});

test("the trigger on the market's tick moves away from the liquidation, never towards it", () => {
  near(onTick("long", 84.123, 0.01), 84.13);
  near(onTick("short", 120.129, 0.01), 120.12);
  near(onTick("long", 59262.4, 1), 59263);
  near(onTick("long", 84.12, 0.01), 84.12, 1e-9);
  near(onTick("long", 84.123, null), 84.123);
});

test("a mark at or within the clear of the trigger would fire it at once", () => {
  assert.equal(inside("long", 84 * (1 + GUARD.clear) - 0.0001, 84), true);
  assert.equal(inside("long", 90, 84), false);
  assert.equal(inside("short", 120 * (1 - GUARD.clear) + 0.0001, 120), true);
  assert.equal(inside("short", 110, 120), false);
  assert.equal(inside("long", null, 84), false);
});

test("a position's stop: none, guarding, or passed by the liquidation", () => {
  assert.equal(stopState("long", null, 80), "none");
  assert.equal(stopState("long", 85, 80), "ok");
  assert.equal(stopState("long", 79, 80), "past");
  assert.equal(stopState("short", 118, 125), "ok");
  assert.equal(stopState("short", 126, 125), "past");
  assert.equal(stopState("long", 85, null), "ok");
});


import { guardPlan, positionGuard, ticketDraft, tickText } from "./guard-order.ts";
import { heldOf } from "./held.ts";

const draft = (changes = {}) => ({ side: "long", type: "market", leverage: 5, size: { kind: "usd", text: "50" }, price: "", tpsl: false, tp: "", sl: "", slippageBps: 50, ...changes });
const liq = (priceUsd) => ({ kind: "price", priceUsd });
const base = { on: true, draft: draft(), mark: 100, tickUsd: 0.01, liquidation: liq(80), held: null, fresh: true };
const held = (changes = {}) => ({ side: "long", tp: null, sl: null, whole: true, ...changes });

test("a market order with no stop of the person's goes with the Guard's stop, on the tick", () => {
  assert.deepEqual(guardPlan(base), { kind: "set", price: 84, move: false });
  assert.deepEqual(guardPlan({ ...base, draft: draft({ side: "short" }), liquidation: liq(125) }), { kind: "set", price: 120, move: false });
});

test("never without its stop in silence: no figures for this very order, or an old account read — the order waits", () => {
  assert.deepEqual(guardPlan({ ...base, liquidation: null }), { kind: "wait" });
  assert.deepEqual(guardPlan({ ...base, fresh: false }), { kind: "wait" });
});

test("the Guard steps aside: off, a limit, an order against the position, no liquidation, a mark at the trigger", () => {
  assert.deepEqual(guardPlan({ ...base, on: false }), { kind: "none", why: "off" });
  assert.deepEqual(guardPlan({ ...base, draft: draft({ type: "limit" }) }), { kind: "limit" });
  assert.deepEqual(guardPlan({ ...base, held: held({ side: "short" }) }), { kind: "none", why: "against" });
  assert.deepEqual(guardPlan({ ...base, liquidation: { kind: "none" } }), { kind: "none", why: "free" });
  assert.deepEqual(guardPlan({ ...base, mark: 80.3 }), { kind: "none", why: "near" }, "a liquidation too near the mark is said, never as none");
  assert.deepEqual(guardPlan({ ...base, liquidation: liq(101) }), { kind: "none", why: "near" }, "a liquidation past the mark too");
  assert.deepEqual(guardPlan({ ...base, mark: 80.45 }), { kind: "none", why: "inside" });
});

test("the person's own stop comes first, and says when it stands past the liquidation", () => {
  assert.deepEqual(guardPlan({ ...base, draft: draft({ tpsl: true, sl: "90" }), held: held({ sl: 91 }) }), { kind: "own", past: false });
  assert.deepEqual(guardPlan({ ...base, draft: draft({ tpsl: true, sl: "79" }) }), { kind: "own", past: true });
});

test("a stop that guards the position stays; one the liquidation reached is moved in the same signature", () => {
  assert.deepEqual(guardPlan({ ...base, held: held({ sl: 91 }) }), { kind: "stands", price: 91 });
  assert.deepEqual(guardPlan({ ...base, held: held({ sl: 79 }) }), { kind: "set", price: 84, move: true });
});

test("a position whose triggers this view does not hold whole is never rewritten from the ticket", () => {
  assert.deepEqual(guardPlan({ ...base, held: held({ tp: 130, whole: false }) }), { kind: "none", why: "partial" });
  assert.deepEqual(positionGuard("long", 100, 98, 80, null, 0.01, false), { kind: "none" });
});

test("the draft the Review is built from: the Guard's stop, and what Phoenix holds for any leg left empty", () => {
  // The Guard sets its stop; the position's TP stays.
  const set = guardPlan({ ...base, held: held({ tp: 140.5 }) });
  const next = ticketDraft(draft(), set, held({ tp: 140.5 }), 0.01);
  assert.deepEqual([next.tpsl, next.tp, next.sl], [true, "140.50", "84.00"]);
  // A TP typed with TP/SL on keeps the stop Phoenix holds: the pair is never sent half.
  const stands = guardPlan({ ...base, draft: draft({ tpsl: true, tp: "130" }), held: held({ sl: 91 }) });
  assert.deepEqual(stands, { kind: "stands", price: 91 });
  const kept = ticketDraft(draft({ tpsl: true, tp: "130" }), stands, held({ sl: 91 }), 0.01);
  assert.deepEqual([kept.tp, kept.sl], ["130", "91.00"]);
  // Nothing of TP/SL on and no Guard: the draft goes as it is, no leg touched.
  assert.equal(ticketDraft(draft(), { kind: "none", why: "off" }, held({ tp: 140, sl: 91 }), 0.01).tpsl, false);
  // A view that is not whole lends nothing.
  assert.deepEqual(ticketDraft(draft({ tpsl: true, tp: "130" }), { kind: "own", past: false }, held({ sl: 91, whole: false }), 0.01).sl, "");
});

test("a price written at the tick: no float noise moves a person's TP by a tick", () => {
  assert.equal(tickText(95000.7, 0.1), "95000.7");
  assert.equal(tickText(1.30942, 0.00001), "1.30942");
  assert.equal(tickText(84, 1), "84");
});

test("an open position: place the Guard, move a stop the liquidation passed, leave a stop that guards", () => {
  assert.deepEqual(positionGuard("long", 100, 98, 80, null, 0.01), { kind: "set", price: 84 });
  assert.deepEqual(positionGuard("long", 100, 98, 80, 79, 0.01), { kind: "move", price: 84 });
  assert.deepEqual(positionGuard("long", 100, 98, 80, 90, 0.01), { kind: "ok" });
  assert.deepEqual(positionGuard("long", 100, 84.1, 80, null, 0.01), { kind: "none" }, "the mark already at the trigger");
  assert.deepEqual(positionGuard("short", 100, 101, 125, null, 0.01), { kind: "set", price: 120 });
});

test("the position as the Guard reads it: whole only when its standing legs are exactly its TP and stop", async () => {
  const { account, margin, SOL } = await import("../../city/lib/exchange/test-fixtures.mjs");
  const withPair = account({
    positions: [{ symbol: "SOL", subaccount: 0, side: "long", size: 4, entryPrice: 147.2, tpPrice: 165, slPrice: 140 }],
    orders: [
      { id: "0:SOL:1", symbol: "SOL", subaccount: 0, side: "sell", type: "limit", price: 165, size: 4, reduceOnly: true, stop: true, status: "open", sequence: "1", conditional: 3, conditionalLeg: "tp" },
      { id: "0:SOL:2", symbol: "SOL", subaccount: 0, side: "sell", type: "market", price: 140, size: 4, reduceOnly: true, stop: true, status: "open", sequence: "2", conditional: 3, conditionalLeg: "sl" },
    ],
    margin: margin(),
  });
  const read = heldOf(withPair, [SOL], "SOL");
  assert.equal(read.side, "long");
  assert.equal(read.whole, true);
  // A third trigger the position row does not name: not whole.
  const extra = account({
    positions: [{ symbol: "SOL", subaccount: 0, side: "long", size: 4, entryPrice: 147.2, tpPrice: 165, slPrice: null }],
    orders: [
      { id: "0:SOL:1", symbol: "SOL", subaccount: 0, side: "sell", type: "limit", price: 165, size: 2, reduceOnly: true, stop: true, status: "open", sequence: "1", conditional: 3, conditionalLeg: "tp" },
      { id: "0:SOL:2", symbol: "SOL", subaccount: 0, side: "sell", type: "limit", price: 170, size: 2, reduceOnly: true, stop: true, status: "open", sequence: "2", conditional: 4, conditionalLeg: "tp" },
    ],
    margin: margin(),
  });
  assert.equal(heldOf(extra, [SOL], "SOL").whole, false);
  assert.equal(heldOf(null, [SOL], "SOL"), null);
  assert.equal(heldOf(withPair, [SOL], "BTC"), null);
});

test("Phoenix without a liquidation price, or not answering: the row says so, the order is never held for ever", () => {
  assert.deepEqual(guardPlan({ ...base, liquidation: { kind: "unknown" } }), { kind: "none", why: "unknown" });
  assert.deepEqual(guardPlan({ ...base, fresh: "failed" }), { kind: "none", why: "unknown" });
  assert.deepEqual(guardPlan({ ...base, liquidation: { kind: "none" } }), { kind: "none", why: "free" }, "none at this size is said as none");
});

test("the pair Ryntra places stands as the position's own triggers, with no row in the book: it is whole", async () => {
  const { account, margin, SOL } = await import("../../city/lib/exchange/test-fixtures.mjs");
  // As the engine reads Ryntra's own pair (lib/phoenix/orders.test.mjs): the position names TP and SL, the book holds none.
  const pair = account({ positions: [{ symbol: "SOL", subaccount: 0, side: "long", size: 4, entryPrice: 147.2, tpPrice: 165, slPrice: 140 }], orders: [], margin: margin() });
  const read = heldOf(pair, [SOL], "SOL");
  assert.deepEqual([read.tp, read.sl, read.whole], [165, 140, true]);
  // The Guard then keeps both legs when a TP is typed alone.
  const plan = guardPlan({ ...base, mark: 150, liquidation: liq(118), draft: draft({ tpsl: true, tp: "170" }), held: read });
  assert.deepEqual(plan, { kind: "stands", price: 140 });
  assert.deepEqual([ticketDraft(draft({ tpsl: true, tp: "170" }), plan, read, 0.01).tp, ticketDraft(draft({ tpsl: true, tp: "170" }), plan, read, 0.01).sl], ["170", "140.00"]);
  // A stop resting in the book with no leg Phoenix names: not whole.
  const stray = account({ positions: [{ symbol: "SOL", subaccount: 0, side: "long", size: 4, entryPrice: 147.2, tpPrice: null, slPrice: null }], orders: [{ id: "0:SOL:9", symbol: "SOL", subaccount: 0, side: "sell", type: "market", price: 120, size: 4, reduceOnly: true, stop: true, status: "open", sequence: "9" }], margin: margin() });
  assert.equal(heldOf(stray, [SOL], "SOL").whole, false);
});

test("the liquidation past the price stops an order by the side of the position it leaves, not the ticket's side", () => {
  // A long whose liquidation stands over the mark is liquidated as it fills; a short's, under the mark.
  assert.equal(liquidationPast("long", 156, 69.48), true);
  assert.equal(liquidationPast("long", 50.61, 69.48), false);
  assert.equal(liquidationPast("short", 60, 69.48), true);
  assert.equal(liquidationPast("short", 90, 69.48), false);
  // Short 5 SOL against a long of 14.85: the order leaves a long, its liquidation under the mark — the cut goes through.
  assert.equal(liquidationPast("long", 50.61, 69.48), false);
  // A whole close leaves nothing to liquidate; unknown figures never stop the order.
  assert.equal(liquidationPast(null, 50.61, 69.48), false);
  assert.equal(liquidationPast("long", null, 69.48), false);
  assert.equal(liquidationPast("long", 156, null), false);
  assert.equal(liquidationPast("long", 0, 69.48), false);
});
