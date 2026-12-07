// Run from repo root: node --test lib/futures-journal/replay.test.mjs
//
// Deterministic trade replay model: candles before, during and after a trade, multi-fill standing size and average
// entry, seek safety in any order, sub-bar scalps, and exact settlement at `trip.netUsd` and `trip.returnPct`. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { fundingHistoryFrom, orderHistoryFrom, tradesFrom } from "../phoenix/history.ts";
import { buildReplay, replayFrameAt } from "./replay.ts";
import { tripsFrom } from "./trips.ts";

const T0 = Date.UTC(2026, 11, 2, 14, 0, 0);
const MIN = 60_000;

let seq = 0;
function fillRow(symbol, atMs, before, after, price, { fees = "0.1", realized = "0", instruction = "PlaceMarketOrder" } = {}) {
  seq += 1;
  return {
    marketSymbol: symbol,
    subaccountIndex: 0,
    fillId: `rf_${seq}`,
    signature: `rs_${seq}`,
    timestamp: new Date(atMs).toISOString(),
    instructionType: instruction,
    baseLotsBefore: String(before),
    baseLotsAfter: String(after),
    baseLotsDelta: String(after - before),
    price: String(price),
    fees,
    realizedPnl: realized,
    liquidity: "taker",
    tradeType: "market",
  };
}

const parseTrades = (rows) => tradesFrom({ data: [...rows].reverse() }, "W", null, 0).trades;

test("replay is seek-safe, walks pre-entry → open → closed, and settles to exact netUsd, returnPct and R", () => {
  const openAt = T0 + 5 * MIN;
  const addAt = T0 + 8 * MIN;
  const cutAt = T0 + 14 * MIN;
  const closeAt = T0 + 18 * MIN;

  const trades = parseTrades([
    fillRow("SOL", openAt, 0, 2, 100, { fees: "0.2" }),
    fillRow("SOL", addAt, 2, 4, 102, { fees: "0.2" }),
    fillRow("SOL", cutAt, 4, 2, 108, { fees: "0.2", realized: "14" }),
    fillRow("SOL", closeAt, 2, 0, 110, { fees: "0.2", realized: "18" }),
  ]);
  const funding = fundingHistoryFrom(
    { events: [{ timestamp: new Date(T0 + 12 * MIN).toISOString(), symbol: "SOL", fundingPayment: "-0.3", positionSide: "Long" }] },
    "W",
    null,
    0,
  ).events;
  const orders = orderHistoryFrom(
    {
      data: [
        {
          orderSequenceNumber: "1",
          marketSymbol: "SOL",
          status: "cancelled",
          side: "ask",
          isStopLoss: true,
          price: "96",
          placedAt: new Date(openAt + 2_000).toISOString(),
          completedAt: new Date(closeAt).toISOString(),
        },
      ],
    },
    "W",
    null,
    0,
  ).orders;

  const { closed } = tripsFrom(trades, funding, { orders, from: T0, complete: true });
  const trip = closed[0];
  assert.ok(trip);

  const bars = Array.from({ length: 24 }, (_, i) => {
    const t = T0 + i * MIN;
    const base = 99 + i * 0.5;
    return { t, o: base, h: base + 1.4, l: base - 0.8, c: base + 0.5 };
  });

  const model = buildReplay(trip, bars, MIN);
  assert.ok(model.openU > 0 && model.openU < 0.3);
  assert.ok(model.closeU > 0.7 && model.closeU <= 1);
  assert.equal(model.stopPriceUsd, 96);
  assert.ok(model.riskUsd !== null && model.riskUsd > 0);
  assert.ok(model.finalR !== null && model.finalR > 1);

  const start = replayFrameAt(model, 0);
  assert.equal(start.phase, "before");
  assert.equal(start.standingUnits, 0);
  assert.equal(start.runningUsd, 0);
  assert.equal(start.fills.every((f) => !f.reached), true);

  const mid = replayFrameAt(model, 0.5);
  assert.equal(mid.phase, "open");
  assert.ok(mid.standingUnits > 0);
  assert.ok(mid.candles.length > start.candles.length);

  const end = replayFrameAt(model, 1);
  assert.equal(end.phase, "closed");
  assert.equal(end.standingUnits, 0);
  assert.equal(end.runningUsd, trip.netUsd);
  assert.equal(end.runningPct, trip.returnPct);
  assert.equal(end.runningR, model.finalR);
  assert.equal(end.fills.every((f) => f.reached), true);

  // Seek safety: querying mid again after end returns byte-identical numbers.
  const midAgain = replayFrameAt(model, 0.5);
  assert.deepEqual(midAgain, mid);
});

test("fast sub-bar scalp and empty market bars still replay smoothly from entry to exit", () => {
  const openAt = T0 + 12_000;
  const closeAt = T0 + 34_000;
  const trades = parseTrades([
    fillRow("JUP", openAt, 0, -100, 1.25, { fees: "0.05" }),
    fillRow("JUP", closeAt, -100, 0, 1.2, { fees: "0.05", realized: "5" }),
  ]);
  const { closed } = tripsFrom(trades);
  const trip = closed[0];

  const model = buildReplay(trip, [], MIN, { stopPriceUsd: 1.28, plannedRiskUsd: 3 });
  assert.ok(model.bars.length >= 10, "synthetic fill-step bars built cleanly when candles are missing");
  assert.equal(model.stopPriceUsd, 1.28);
  assert.ok(model.riskUsd !== null && Math.abs(model.riskUsd - 3) < 1e-9);

  const withoutStopPrice = buildReplay(trip, [], MIN, { plannedRiskUsd: 2.5 });
  assert.equal(withoutStopPrice.riskUsd, 2.5);

  const mid = replayFrameAt(model, 0.5);
  assert.equal(mid.phase, "open");
  assert.equal(mid.standingUnits, 100);

  const end = replayFrameAt(model, 1);
  assert.equal(end.phase, "closed");
  assert.equal(Math.round(end.runningUsd * 100), Math.round(trip.netUsd * 100));
  assert.ok(end.runningR !== null && end.runningR > 1.5);
});

test("close fill on the final bar boundary settles to closed and exact netUsd/returnPct/R", () => {
  const openAt = T0 + MIN;
  const closeAt = T0 + 2 * MIN;
  const trades = parseTrades([
    fillRow("SOL", openAt, 0, 2, 100, { fees: "0.5" }),
    fillRow("SOL", closeAt, 2, 0, 105, { fees: "0.5", realized: "10" }),
  ]);
  const trip = tripsFrom(trades).closed[0];
  const bars = [
    { t: T0, o: 99.5, h: 100.2, l: 99.2, c: 100 },
    { t: T0 + MIN, o: 100, h: 105.4, l: 99.8, c: 105 },
  ];
  const model = buildReplay(trip, bars, MIN, { stopPriceUsd: 98 });
  const end = replayFrameAt(model, 1);
  assert.equal(end.phase, "closed");
  assert.equal(end.standingUnits, 0);
  assert.equal(end.runningUsd, trip.netUsd);
  assert.equal(end.runningPct, trip.returnPct);
  assert.equal(end.runningR, model.finalR);
});

test("gapped candle history aligns fill markers to the exact candle slot", () => {
  const openAt = T0 + MIN + 10_000;
  const closeAt = T0 + 12 * MIN + 20_000;
  const trades = parseTrades([
    fillRow("SOL", openAt, 0, 1, 140, { fees: "0.1" }),
    fillRow("SOL", closeAt, 1, 0, 146, { fees: "0.1", realized: "6" }),
  ]);
  const trip = tripsFrom(trades).closed[0];
  // Missing 10 empty minutes between bar 1 (T0 + MIN) and bar 2 (T0 + 12 * MIN)
  const bars = [
    { t: T0, o: 139.5, h: 140.2, l: 139.0, c: 140 },
    { t: T0 + MIN, o: 140, h: 141.5, l: 139.8, c: 141 },
    { t: T0 + 12 * MIN, o: 145, h: 146.5, l: 144.8, c: 146 },
  ];
  const model = buildReplay(trip, bars, MIN);
  const end = replayFrameAt(model, 1);
  assert.equal(end.candles.length, 3);
  assert.ok(Math.abs(end.fills[0].x - end.candles[1].x) < 1e-9, "entry fill sits on candle 1 despite gap");
  assert.ok(Math.abs(end.fills[1].x - end.candles[2].x) < 1e-9, "exit fill sits on candle 2 despite 10m gap");
});
