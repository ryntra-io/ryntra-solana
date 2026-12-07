// Run from repo root: node --test lib/futures-journal/review.test.mjs
//
// The day's review, counted by code: the trades the day closed, the share in profit, the result on risk, the largest plus
// and minus, the time in a trade — and the person's own rules broken: an entry with no stop in its first minute, a larger
// re-entry the same way right after a loss. Beside it, the one fact the ticket shows before an entry. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { FACT_SAMPLE, afterLosses, beforeFact, callGroups, dayReview, figuresKey, firstMinuteStop, listGroups, lossStreak, resultOnRisk, reviewDays, rightAfterLoss, riskOf } from "./review.ts";

const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const MIN = 60_000;

let n = 0;
/** A closed trade as `tripsFrom` builds it, with only what the review reads. */
function trip({ symbol = "SOL", side = "long", open = 0, close = 10, net = 0, gross = net, fees = 0, funding = 0, units = 1, entry = 100, stopPrice = null, stop = "set", sub = 0, partial = false } = {}) {
  n += 1;
  return {
    id: `t${n}`,
    symbol,
    subaccount: sub,
    side,
    openedAt: T0 + open * MIN,
    closedAt: close === null ? null : T0 + close * MIN,
    fills: [],
    peakUnits: units,
    entryPriceUsd: entry,
    exitPriceUsd: entry,
    entryNotionalUsd: units * entry,
    grossUsd: gross,
    feesUsd: fees,
    fundingUsd: funding,
    netUsd: net,
    returnPct: null,
    feesPartial: false,
    fundingPartial: partial,
    liquidated: false,
    stop,
    stopPriceUsd: stopPrice,
  };
}

const order = (symbol, placedMin, { stop = true, endedMin = null } = {}) => ({
  id: `o${placedMin}`,
  symbol,
  status: "cancelled",
  side: "ask",
  priceUsd: 95,
  sizeUnits: 1,
  filledUnits: 0,
  leftUnits: 1,
  reduceOnly: true,
  stop,
  placedAt: T0 + placedMin * MIN,
  endedAt: endedMin === null ? null : T0 + endedMin * MIN,
});

test("the risk is the size times the way to the stop; the result on it is the result over that", () => {
  assert.equal(riskOf({ side: "long", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: 95 }), 10);
  assert.equal(riskOf({ side: "short", peakUnits: 3, entryPriceUsd: 50, stopPriceUsd: 52 }), 6);
  assert.equal(resultOnRisk({ side: "long", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: 95, netUsd: 5 }), 0.5);
  assert.equal(resultOnRisk({ side: "long", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: 95, netUsd: -10 }), -1);
  /* A stop above a long's entry locks a gain; it bounds no loss, so no risk is read from it. */
  assert.equal(riskOf({ side: "long", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: 101 }), null);
  assert.equal(riskOf({ side: "short", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: 99 }), null);
  assert.equal(resultOnRisk({ side: "long", peakUnits: 2, entryPriceUsd: 100, stopPriceUsd: null, netUsd: 5 }), null);
});

test("a stop in the first minute: placed with the entry or by its first minute; later or none — no; unread — not known", () => {
  assert.equal(firstMinuteStop(trip({ stop: "none" }), []), "no");
  assert.equal(firstMinuteStop(trip({ stop: "unknown" }), []), "unknown");
  assert.equal(firstMinuteStop(trip({ stop: "set" }), [order("SOL", 0.5)]), "yes");
  assert.equal(firstMinuteStop(trip({ stop: "set" }), [order("SOL", 3)]), "no", "the first stop came three minutes in");
  assert.equal(firstMinuteStop(trip({ stop: "fired" }), [order("BTC", 3)]), "yes", "no stop order of its market read: the stop came with the order");
  assert.equal(firstMinuteStop(trip({ stop: "set" }), [order("SOL", 3, { stop: false })]), "yes", "a plain order is no stop");
  /* A stop that stood already, placed before the entry and still standing, counts. */
  assert.equal(firstMinuteStop(trip({ stop: "set", open: 10, close: 20 }), [order("SOL", 2)]), "yes");
});

test("a re-entry right after a loss: the same market, the same way, within the pause, larger — and nothing else", () => {
  const loss = trip({ symbol: "SOL", side: "long", open: 0, close: 10, net: -20, units: 1 });
  const bigger = trip({ symbol: "SOL", side: "long", open: 12, close: 20, net: 5, units: 2 });
  const smaller = trip({ symbol: "SOL", side: "long", open: 12, close: 20, net: 5, units: 0.5 });
  const flipped = trip({ symbol: "SOL", side: "short", open: 12, close: 20, net: 5, units: 2 });
  const later = trip({ symbol: "SOL", side: "long", open: 30, close: 40, net: 5, units: 2 });
  const elsewhere = trip({ symbol: "SOL", side: "long", open: 12, close: 20, net: 5, units: 2, sub: 1 });
  const other = trip({ symbol: "BTC", side: "long", open: 12, close: 20, net: 5, units: 2 });
  assert.deepEqual([...rightAfterLoss([loss, bigger]).keys()], [bigger.id]);
  assert.equal(rightAfterLoss([loss, bigger]).get(bigger.id).id, loss.id);
  for (const one of [smaller, flipped, later, elsewhere, other]) assert.equal(rightAfterLoss([loss, one]).size, 0, one.id);
  /* After a trade in plus, a larger entry is no re-entry after a loss. */
  const plus = trip({ symbol: "SOL", side: "long", open: 0, close: 10, net: 20, units: 1 });
  assert.equal(rightAfterLoss([plus, bigger]).size, 0);
});

test("the day: what closed in it on the person's clock, its share in profit, the result on risk, the largest plus and minus", () => {
  const trips = [
    trip({ symbol: "SOL", open: 0, close: 30, net: 12.5, gross: 13, fees: 0.5, units: 2, entry: 100, stopPrice: 95 }),
    trip({ symbol: "BTC", side: "short", open: 40, close: 50, net: -8, gross: -7.5, fees: 0.5, units: 0.01, entry: 60_000, stopPrice: 60_400, stop: "none" }),
    trip({ symbol: "ETH", open: 60, close: 70, net: 3, gross: 3.2, fees: 0.2, funding: 0, stop: "unknown" }),
    /* Another day: closed the evening before. */
    trip({ symbol: "SOL", open: -600, close: -590, net: -100 }),
  ];
  const review = dayReview({ trips, day: "2026-12-02", offset: 0, orders: [] });
  assert.equal(review.trades, 3);
  assert.equal(review.wins, 2);
  assert.equal(review.losses, 1);
  assert.equal(review.winRate, 2 / 3);
  assert.equal(review.netUsd, 7.5);
  assert.equal(review.feesUsd, 1.2);
  assert.equal(review.best.symbol, "SOL");
  assert.equal(review.worst.symbol, "BTC");
  assert.equal(review.rTrades, 2, "the ETH trade has no stop price, so no risk");
  assert.equal(Math.round(review.avgR * 1000), Math.round(((12.5 / 10 + -8 / 4) / 2) * 1000));
  assert.deepEqual(review.noStop.map((one) => one.symbol), ["BTC"]);
  assert.equal(review.stopUnknown, 1);
  assert.equal(Math.round(review.avgHeldMs), Math.round(((30 + 10 + 10) / 3) * MIN));
  assert.equal(review.list, null);
  assert.equal(review.off, null);
  assert.equal(review.partial, false);
  assert.equal(dayReview({ trips, day: "2026-12-05", offset: 0, orders: [] }), null, "a day with no closed trade has nothing to review");
  /* Three hours east, the trade closed at 23:00 UTC the evening before belongs to this morning. */
  const late = trip({ open: -605, close: -600, net: 1 });
  assert.equal(dayReview({ trips: [late], day: "2026-12-02", offset: 0, orders: [] }), null);
  assert.equal(dayReview({ trips: [late], day: "2026-12-02", offset: 180, orders: [] }).trades, 1);
});

test("a day whose funding is still being read is said to be not final", () => {
  const review = dayReview({ trips: [trip({ net: 1, partial: true })], day: "2026-12-02", offset: 0, orders: [] });
  assert.equal(review.partial, true);
});

test("the list for the day: the marks split the trades; a trade with no mark is in neither group", () => {
  const a = trip({ net: 10 });
  const b = trip({ net: -4 });
  const c = trip({ net: -6 });
  const d = trip({ net: 2 });
  const marks = { [a.id]: "list", [b.id]: "list", [c.id]: "off" };
  assert.deepEqual(listGroups([a, b, c, d], marks), { list: { trades: 2, wins: 1, netUsd: 6 }, off: { trades: 1, wins: 0, netUsd: -6 } });
  const review = dayReview({ trips: [a, b, c, d], day: "2026-12-02", offset: 0, orders: [], marks });
  assert.deepEqual(review.list, { trades: 2, wins: 1, netUsd: 6 });
  assert.deepEqual(review.off, { trades: 1, wins: 0, netUsd: -6 });
  assert.deepEqual(listGroups([d], {}), { list: null, off: null });
});

test("the trades from the agent's calls beside the person's own; no slice on a day with none from a call", () => {
  const a = trip({ net: 12 });
  const b = trip({ net: -5 });
  const c = trip({ net: 3 });
  const calls = { [a.id]: 42, [b.id]: 43 };
  assert.deepEqual(callGroups([a, b, c], calls), { fromCalls: { trades: 2, wins: 1, netUsd: 7 }, own: { trades: 1, wins: 1, netUsd: 3 } });
  assert.deepEqual(callGroups([a], { [a.id]: 42 }), { fromCalls: { trades: 1, wins: 1, netUsd: 12 }, own: null }, "every trade from a call: no own trades");
  assert.deepEqual(callGroups([c], {}), { fromCalls: null, own: null });
  const review = dayReview({ trips: [a, b, c], day: "2026-12-02", offset: 0, orders: [], calls });
  assert.deepEqual(review.fromCalls, { trades: 2, wins: 1, netUsd: 7 });
  assert.deepEqual(review.own, { trades: 1, wins: 1, netUsd: 3 });
  const plain = dayReview({ trips: [a, b, c], day: "2026-12-02", offset: 0, orders: [] });
  assert.equal(plain.fromCalls, null);
  assert.equal(plain.own, null);
});

test("the re-entry after a loss is the day's, even when the loss closed the day before", () => {
  const loss = trip({ open: -30, close: -5, net: -10, units: 1 });
  const again = trip({ open: 2, close: 9, net: -3, units: 3 });
  const review = dayReview({ trips: [loss, again], day: "2026-12-02", offset: 540, orders: [] });
  assert.deepEqual(review.rightAfter.map((one) => one.id), [again.id]);
});

test("the figures' key changes with what the day counts, and only with that", () => {
  const base = { day: "2026-12-02", trades: 3, wins: 2, netUsd: 7.5, feesUsd: 1.2, fundingUsd: -0.3 };
  assert.equal(figuresKey(base), figuresKey({ ...base }));
  assert.notEqual(figuresKey(base), figuresKey({ ...base, netUsd: 7.51 }));
  assert.notEqual(figuresKey(base), figuresKey({ ...base, trades: 4 }));
  assert.equal(figuresKey(base), "2026-12-02:3:2:750:120:-30");
});

test("the days with a closed trade, newest first", () => {
  const trips = [trip({ close: 10 }), trip({ open: -1010, close: -1000 }), trip({ close: null })];
  assert.deepEqual(reviewDays(trips, 0), ["2026-12-02", "2026-12-01"]);
});

/* ------------------------------------------------------------------------- the fact before an entry */

const NOW = T0 + 600 * MIN;

test("a loss streak: the losses the latest trades end on, the last within the hour", () => {
  const closed = [trip({ open: 500, close: 510, net: 4 }), trip({ open: 520, close: 530, net: -1 }), trip({ open: 560, close: 570, net: -2 })];
  assert.equal(lossStreak(closed, NOW), 2);
  assert.equal(lossStreak(closed, NOW + 120 * MIN), 0, "the last loss is more than an hour old");
});

test("after two losses in a row: how many entries within the hour, how many closed at a loss", () => {
  const closed = [
    trip({ open: 0, close: 5, net: -1 }),
    trip({ open: 6, close: 10, net: -1 }),
    trip({ open: 15, close: 20, net: -3 }),
    trip({ open: 25, close: 30, net: 2 }),
    trip({ open: 200, close: 205, net: -1 }),
    trip({ open: 206, close: 210, net: -1 }),
    trip({ open: 400, close: 410, net: 5 }),
  ];
  /* After the 1st and 2nd: the 3rd (lost). After the 2nd and 3rd: the 4th (plus). After the 5th and 6th: the 7th is three hours on. */
  assert.deepEqual(afterLosses(closed, 2), { count: 2, lost: 1 });
});

test("the fact before an entry: the streak first, then no stop, then this market this way, then this market; none below the sample", () => {
  const many = (count, fields) => Array.from({ length: count }, (_, i) => trip({ open: i * 10, close: i * 10 + 5, ...fields(i) }));
  /* Too few trades: nothing is said. */
  assert.equal(beforeFact({ closed: many(FACT_SAMPLE - 1, () => ({ net: 1 })), symbol: "SOL", side: "long", ownStop: true, now: NOW }), null);
  const sol = many(6, (i) => ({ symbol: "SOL", side: "long", net: i % 2 ? 3 : -1, stop: "set" }));
  assert.deepEqual(beforeFact({ closed: sol, symbol: "sol", side: "long", ownStop: true, now: NOW }), { kind: "marketSide", symbol: "SOL", side: "long", trades: 6, wins: 3, netUsd: 6 });
  assert.deepEqual(beforeFact({ closed: sol, symbol: "SOL", side: "short", ownStop: true, now: NOW }), { kind: "market", symbol: "SOL", trades: 6, wins: 3, netUsd: 6 });
  assert.equal(beforeFact({ closed: sol, symbol: "BTC", side: "long", ownStop: true, now: NOW }), null);
  const bare = many(5, () => ({ symbol: "ETH", net: -2, stop: "none" }));
  assert.deepEqual(beforeFact({ closed: [...sol, ...bare], symbol: "SOL", side: "long", ownStop: false, now: NOW }), { kind: "noStop", trades: 5, netUsd: -10 });
  assert.equal(beforeFact({ closed: [...sol, ...bare], symbol: "SOL", side: "long", ownStop: true, now: NOW }).kind, "marketSide", "a stop of the person's own: the stopless fact is not the one");
  /* Losses in a row at the end, five times before followed within the hour by another entry. */
  const streaky = [];
  for (let k = 0; k < 5; k += 1) {
    const base = k * 100;
    streaky.push(trip({ open: base, close: base + 5, net: -1 }), trip({ open: base + 6, close: base + 10, net: -1 }), trip({ open: base + 15, close: base + 20, net: k < 3 ? -2 : 2 }));
  }
  streaky.push(trip({ open: 580, close: 585, net: -1 }), trip({ open: 586, close: 590, net: -1 }));
  const fact = beforeFact({ closed: streaky, symbol: "SOL", side: "long", ownStop: true, now: NOW });
  assert.equal(fact.kind, "streak");
  assert.equal(fact.losses, 2);
  assert.ok(fact.count >= FACT_SAMPLE);
  assert.ok(fact.lost <= fact.count);
});
