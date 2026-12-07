import assert from "node:assert/strict";
import test from "node:test";

import { CALLS } from "../predict/calls/words.ts";
import { callFill, callPlanOf, markBarsOf, perpOffered, viewOf } from "./call-plan.ts";
import { draftOf, forgetOrigin, leaveFill, noteOrigin, orderOf, originCall, ORIGIN_KEEP_MS, refuseFill, takeFill, takeOrigin } from "./prefill.ts";

const HOUR = 3_600_000;
const START = Date.parse("2026-11-20T00:00:00Z");

/**
 * Hourly bars of a saw between `low` and `high`: up for half the period, down for the other half, each bar a straight
 * step with a tenth over and under it. The default saw closes its last bar at 100, on the way up.
 */
function saw({ low = 96, high = 104, period = 8, bars = 170 } = {}) {
  const half = period / 2;
  const step = (high - low) / half;
  const at = (i) => {
    const phase = i % period;
    return phase <= half ? low + phase * step : high - (phase - half) * step;
  };
  return Array.from({ length: bars }, (_, i) => {
    const o = at(i);
    const c = at(i + 1);
    return { t: START + i * HOUR, o, h: Math.max(o, c) + 0.1, l: Math.min(o, c) - 0.1, c, v: 1, final: true };
  });
}

const call = (extra = {}) => ({ n: 42, asset: "SOL", kind: "price_above", threshold: "103", chanceBps: 6_200, ...extra });

test("the agent's view: above the line a long, below it a short", () => {
  assert.equal(viewOf(call()), "above", "«Yes» on above");
  assert.equal(viewOf(call({ chanceBps: 3_000 })), "below", "«No» on above");
  assert.equal(viewOf(call({ kind: "price_below", chanceBps: 7_000 })), "below", "«Yes» on below");
  assert.equal(viewOf(call({ kind: "price_below", chanceBps: 2_000 })), "above", "«No» on below");
});

test("a long with the line ahead: its stop past the level under the price, its target the line", () => {
  const hours = saw();
  const now = hours.at(-1).t + HOUR;
  const plan = callPlanOf(call({ threshold: "106" }), hours, [], now);
  assert.equal(plan.side, "long");
  assert.ok(plan.zone.high > 100 && plan.zone.high < 100.5, `a tenth of a range over the price: ${plan.zone.high}`);
  assert.ok(plan.zone.low < 100 && plan.zone.low > 99, "a quarter of a range under it, the way it was asked");
  assert.equal(plan.stopBy, "level");
  assert.ok(plan.stop < 95.9 && plan.stop > 94.5, `past the saw's floor: ${plan.stop}`);
  assert.equal(plan.targetBy, "line");
  assert.equal(plan.target, 106);
});

test("a line or a level nearer than one risk is no target: the plan looks past it, to two risks", () => {
  const hours = saw();
  const now = hours.at(-1).t + HOUR;
  // The line at 103 is 3 away and the saw's top at 104 is 4, the stop under 95.2 is more than 4.8 away.
  const plan = callPlanOf(call(), hours, [], now);
  const risk = plan.zone.high - plan.stop;
  assert.ok(risk > 4.8, `the risk: ${risk}`);
  assert.equal(plan.targetBy, "risk");
  assert.ok(Math.abs(plan.target - (plan.zone.high + 2 * risk)) < 1e-9);
});

test("a short with the line above: its stop past the level over the line, its target the next level down", () => {
  const hours = saw({ bars: 171 });
  const now = hours.at(-1).t + HOUR;
  const plan = callPlanOf(call({ chanceBps: 3_000 }), hours, [], now);
  assert.equal(plan.side, "short");
  assert.ok(plan.zone.low < 102 && plan.zone.low > 101.5, `a tenth of a range under the price on its way up: ${plan.zone.low}`);
  assert.ok(plan.zone.high > 102.4, "a quarter of a range over it, the way it was asked");
  assert.equal(plan.stopBy, "level");
  assert.ok(plan.stop > 104.1 && plan.stop < 105.5, `past the saw's ceiling: ${plan.stop}`);
  assert.equal(plan.targetBy, "level", "the line behind the price is no target; the next level is");
  assert.ok(plan.target < 96.5 && plan.target > 95, `the saw's floor: ${plan.target}`);
});

test("without a level near enough: the stop a range past the line, the target the line or two risks", () => {
  const hours = saw({ low: 99, high: 101, period: 40, bars: 181 });
  const now = hours.at(-1).t + HOUR;
  const plan = callPlanOf(call({ threshold: "97", chanceBps: 6_000 }), hours, [], now);
  assert.equal(plan.side, "long");
  assert.equal(plan.stopBy, "range");
  assert.ok(plan.stop < 97, "a long's stop is under the line it says the price stays above");
  assert.ok(plan.target > plan.zone.high);
});

test("no plan from too few bars, or from a line that is not a price", () => {
  const hours = saw();
  const now = hours.at(-1).t + HOUR;
  assert.equal(callPlanOf(call(), hours.slice(-5), [], now), null);
  assert.equal(callPlanOf(call({ threshold: "soon" }), hours, [], now), null);
  assert.equal(callPlanOf(call(), [], [], now), null);
});

test("the plan goes to the perp ticket sized from the risk, carrying its call", () => {
  const hours = saw();
  const now = hours.at(-1).t + HOUR;
  const plan = callPlanOf(call({ threshold: "106" }), hours, [], now);
  const fill = callFill("sol", 42, plan, 25, now);
  assert.equal(fill.symbol, "SOL");
  assert.equal(fill.call, 42);
  assert.equal(fill.leverage, null, "the ticket keeps its own leverage");
  const order = orderOf(fill, 100, now);
  assert.equal(order.kind, "order");
  assert.equal(order.type, "market", "the price in the zone: a market order");
  // The size is the risk over the distance from the zone's worst edge to the stop.
  const units = 25 / (plan.zone.high - plan.stop);
  assert.ok(Math.abs(Number(order.sizeUsd) - units * 100) < 0.02);
  const draft = draftOf(fill, order, 0.01);
  assert.equal(draft.side, "long");
  assert.equal(draft.tpsl, true);
  assert.equal(draft.tp, "106.00");
  assert.equal(orderOf(fill, 100, now + 11 * 60_000).kind, "old", "a plan older than ten minutes fills nothing");
  assert.equal(orderOf(fill, plan.zone.high - 0.01, now).type, "market", "a price a hair against the plan is still a market order");
  const past = orderOf(fill, plan.zone.high + 1, now);
  assert.equal(past.type, "limit", "past the zone: a limit at its worst edge");
  assert.equal(past.price, plan.zone.high);
});

test("the call an entry came from: that market and side only, for a while", () => {
  const origin = { symbol: "SOL", side: "long", call: 42, at: 1_000 };
  assert.equal(originCall(origin, "sol", "long", 2_000), 42);
  assert.equal(originCall(origin, "SOL", "short", 2_000), null, "the other way is the person's own");
  assert.equal(originCall(origin, "BTC", "long", 2_000), null);
  assert.equal(originCall(origin, "SOL", "long", 1_000 + ORIGIN_KEEP_MS + 1), null);
  assert.equal(originCall(null, "SOL", "long", 2_000), null);
});

test("the call rides the fill to the ticket, and its entry takes it once", () => {
  const hours = saw();
  const now = hours.at(-1).t + HOUR;
  const fill = callFill("SOL", 42, callPlanOf(call(), hours, [], now), 25, now);
  leaveFill(fill, now);
  const taken = takeFill("SOL", now + 1_000);
  assert.equal(taken.call, 42);
  noteOrigin(taken, now + 2_000);
  assert.equal(takeOrigin("SOL", "short", now + 3_000), null, "an entry the other way is the person's own");
  assert.equal(takeOrigin("SOL", "long", now + 3_000), 42);
  assert.equal(takeOrigin("SOL", "long", now + 4_000), null, "taken once");
  noteOrigin({ ...taken, call: undefined }, now);
  assert.equal(takeOrigin("SOL", "long", now + 1_000), null, "a plan of the day's own carries no call");
  noteOrigin(taken, now);
  forgetOrigin();
  assert.equal(takeOrigin("SOL", "long", now + 1_000), null, "a sentence to the agent fills the ticket anew: the call goes");
  noteOrigin(taken, now);
  refuseFill("SOL", { kind: "moved" }, now);
  assert.equal(takeOrigin("SOL", "long", now + 1_000), null, "a plan not taken lets the older call go");
});

test("a perp is offered until the call's minute, never once it is decided", () => {
  const open = { at: 2_000, state: "live", outcome: null };
  assert.equal(perpOffered(open, 1_999), true);
  assert.equal(perpOffered(open, 2_000), false);
  assert.equal(perpOffered({ ...open, outcome: "yes" }, 1_000), false);
  assert.equal(perpOffered({ ...open, state: "voided" }, 1_000), false);
});

test("the mark's bars of a candles read: whole rows only, oldest first", () => {
  const read = { last: [{ t: 1, o: 1, h: 1, l: 1, c: 1 }], mark: [{ t: 3, o: 2, h: 3, l: 1, c: 2 }, { t: 2, o: 2, h: 3, l: 1, c: 2 }, { t: 4, o: 2, h: "x", l: 1, c: 2 }] };
  assert.deepEqual(markBarsOf(read).map((bar) => bar.t), [2, 3]);
  assert.deepEqual(markBarsOf({ last: [{ t: 1, o: 1, h: 1, l: 1, c: 1 }], mark: [] }).map((bar) => bar.t), [1], "no mark bars: the traded price's");
  assert.equal(markBarsOf(null), null);
});

test("the action's words: both languages, the same keys, no promise", () => {
  assert.deepEqual(Object.keys(CALLS.uk), Object.keys(CALLS.en));
  assert.equal(CALLS.uk.perpPlan, "Відкрити перп із планом");
  for (const text of [CALLS.en.perpInfo, CALLS.uk.perpInfo]) assert.doesNotMatch(text, /guarantee|гарант|без ризику|no risk/i);
});
