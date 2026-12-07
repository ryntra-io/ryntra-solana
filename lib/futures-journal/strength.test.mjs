// Run from repo root: node --test lib/futures-journal/strength.test.mjs
//
// The journal's strong side and leaks: slices by side, hold duration, weekday, market, stop, origin/note labels, and
// market × side pairs; minimum five closed trades per slice; exact reconciliation with `summaryOf`. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { fundingHistoryFrom, orderHistoryFrom, tradesFrom } from "../phoenix/history.ts";
import { summaryOf } from "./stats.ts";
import {
  STRENGTH_MIN_TRADES,
  byHold,
  byLabel,
  byMarketSide,
  bySide,
  byWeekday,
  holdBucketOf,
  partitionReconciles,
  strengthOf,
  weekdayOf,
} from "./strength.ts";
import { tripsFrom } from "./trips.ts";

const T0 = Date.UTC(2026, 11, 1, 9, 0, 0); // Tuesday 2026-12-01 09:00 UTC
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

let seq = 0;
function makeFill(symbol, atMs, before, after, price, { fees = "0.2", realized = "0", sub = 0, instruction = "PlaceMarketOrder" } = {}) {
  seq += 1;
  return {
    marketSymbol: symbol,
    subaccountIndex: sub,
    fillId: `fill_${seq}`,
    signature: `sig_${seq}`,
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

function makeRoundTrip(symbol, side, openAt, heldMs, units, entry, exit, fees = 0.4) {
  const way = side === "long" ? 1 : -1;
  const gross = way * (exit - entry) * units;
  return [
    makeFill(symbol, openAt, 0, way * units, entry, { fees: String(fees / 2), realized: "0" }),
    makeFill(symbol, openAt + heldMs, way * units, 0, exit, { fees: String(fees / 2), realized: String(gross) }),
  ];
}

const parseTrades = (rows) => tradesFrom({ data: [...rows].reverse() }, "W", null, 0).trades;

test("fewer than five trades give no finding and mark slices below threshold as ineligible", () => {
  const rows = [
    ...makeRoundTrip("SOL", "long", T0, 4 * MIN, 2, 100, 105),
    ...makeRoundTrip("SOL", "long", T0 + HOUR, 10 * MIN, 2, 100, 104),
    ...makeRoundTrip("BTC", "short", T0 + 2 * HOUR, 45 * MIN, 1, 90_000, 90_200),
    ...makeRoundTrip("ETH", "long", T0 + 3 * HOUR, 5 * HOUR, 1, 3_000, 3_020),
  ];
  const { closed } = tripsFrom(parseTrades(rows));
  assert.equal(closed.length, 4);
  const report = strengthOf(closed, { offset: 120 });
  assert.equal(report.enough, false);
  assert.equal(report.best, null);
  assert.equal(report.worst, null);
  assert.equal(report.sides.every((s) => !s.eligible), true);
  assert.equal(STRENGTH_MIN_TRADES, 5);
});

test("hold buckets and Monday-first weekdays map boundaries in the trader's own time zone", () => {
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 5 * MIN }), "under5m");
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 5 * MIN + 1 }), "5mTo30m");
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 30 * MIN }), "5mTo30m");
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 30 * MIN + 1 }), "30mTo4h");
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 4 * HOUR }), "30mTo4h");
  assert.equal(holdBucketOf({ openedAt: 0, closedAt: 4 * HOUR + 1 }), "over4h");

  // Sunday 2026-11-29 22:30 UTC is Monday 2026-11-30 00:30 in UTC+2 (+120 min).
  const sunUtc = Date.UTC(2026, 10, 29, 22, 30, 0);
  assert.equal(weekdayOf(sunUtc, 0), 6, "Sunday in UTC");
  assert.equal(weekdayOf(sunUtc, 120), 0, "Monday in Kyiv");
});

test("every partition reconciles to the exact trade count, winners and net dollars of summaryOf", () => {
  const rows = [];
  // 6 SOL shorts in 5–30m that win
  for (let i = 0; i < 6; i += 1) {
    rows.push(...makeRoundTrip("SOL", "short", T0 + i * DAY, 15 * MIN, 5, 140, 137, 0.5));
  }
  // 5 SOL longs over 4h that lose
  for (let i = 0; i < 5; i += 1) {
    rows.push(...makeRoundTrip("SOL", "long", T0 + i * DAY + 2 * HOUR, 5 * HOUR, 4, 140, 136, 0.6));
  }
  // 5 BTC longs under 5m mixed
  for (let i = 0; i < 5; i += 1) {
    const exit = i < 3 ? 90_120 : 89_850;
    rows.push(...makeRoundTrip("BTC", "long", T0 + i * DAY + 8 * HOUR, 3 * MIN, 0.5, 90_000, exit, 0.8));
  }
  // Open trade must be ignored by both summaryOf and strengthOf
  rows.push(makeFill("ETH", T0 + 6 * DAY, 0, 2, 3100, { fees: "0.3" }));

  const funding = fundingHistoryFrom(
    {
      events: [
        { timestamp: new Date(T0 + 3 * HOUR).toISOString(), symbol: "SOL", fundingPayment: "-1.25", positionSide: "Long" },
        { timestamp: new Date(T0 + DAY + 10 * MIN).toISOString(), symbol: "SOL", fundingPayment: "0.75", positionSide: "Short" },
      ],
    },
    "W",
    null,
    0,
  ).events;

  const trips = tripsFrom(parseTrades(rows), funding);
  assert.equal(trips.open.length, 1);
  const summary = summaryOf(trips.closed);
  const report = strengthOf([...trips.closed, ...trips.open], { offset: 120 });

  assert.equal(report.totalTrades, summary.trades);
  assert.equal(partitionReconciles(report.sides, summary), true);
  assert.equal(partitionReconciles(report.holds, summary), true);
  assert.equal(partitionReconciles(report.weekdays, summary), true);
  assert.equal(partitionReconciles(report.markets, summary), true);
  assert.equal(partitionReconciles(report.stops, summary), true);
  assert.equal(partitionReconciles(report.marketSides, summary), true);

  assert.equal(bySide(trips.closed).length, 2);
  assert.equal(byHold(trips.closed).length, 4);
  assert.equal(byWeekday(trips.closed, 120).length, 7);
  assert.equal(byMarketSide(trips.closed).length, 3);

  assert.ok(report.best, "strongest positive slice is found");
  assert.ok(report.best.eligible && report.best.netUsd > 0);
  assert.ok(report.worst, "deepest leak slice is found");
  assert.ok(report.worst.eligible && report.worst.netUsd < 0);
  assert.notEqual(report.best.id, report.worst.id);
});

test("avgR requires at least five risk-measured trades in the slice, and ranks sharp R edges", () => {
  const rows = [];
  const orderRows = [];
  // 6 SOL shorts, 5–30m, each risking $10 (entry 100, stop 102, size 5) and making ~$14.6 (+1.46R)
  for (let i = 0; i < 6; i += 1) {
    const openAt = T0 + i * HOUR;
    const closeAt = openAt + 20 * MIN;
    rows.push(...makeRoundTrip("SOL", "short", openAt, 20 * MIN, 5, 100, 97, 0.4));
    orderRows.push({
      orderSequenceNumber: String(100 + i),
      marketSymbol: "SOL",
      status: "cancelled",
      side: "bid",
      isStopLoss: true,
      price: "102",
      placedAt: new Date(openAt + 5_000).toISOString(),
      completedAt: new Date(closeAt).toISOString(),
    });
  }
  // 5 ETH longs where only 2 had stops, losing money
  for (let i = 0; i < 5; i += 1) {
    const openAt = T0 + DAY + i * HOUR;
    const closeAt = openAt + 50 * MIN;
    rows.push(...makeRoundTrip("ETH", "long", openAt, 50 * MIN, 1, 3_000, 2_970, 0.5));
    if (i < 2) {
      orderRows.push({
        orderSequenceNumber: String(200 + i),
        marketSymbol: "ETH",
        status: "cancelled",
        side: "ask",
        isStopLoss: true,
        price: "2950",
        placedAt: new Date(openAt + 5_000).toISOString(),
        completedAt: new Date(closeAt).toISOString(),
      });
    }
  }

  const orders = orderHistoryFrom({ data: orderRows }, "W", null, 0).orders;
  const { closed } = tripsFrom(parseTrades(rows), [], { orders, from: T0 - HOUR, complete: true });
  const report = strengthOf(closed, { offset: 0 });

  const solShort = report.marketSides.find((s) => s.id === "marketSide:SOL:short");
  assert.ok(solShort);
  assert.equal(solShort.rTrades, 6);
  assert.ok(solShort.avgR !== null && solShort.avgR > 1.4);

  const ethLong = report.marketSides.find((s) => s.id === "marketSide:ETH:long");
  assert.ok(ethLong);
  assert.equal(ethLong.rTrades, 2);
  assert.equal(ethLong.avgR, null, "fewer than 5 risk-measured trades do not report avgR");

  assert.ok(report.best && report.best.avgR !== null && report.best.avgR > 1.4);
  assert.ok(report.worst && report.worst.netUsd < 0);
});

test("labels count call entries, day-list marks and device note tags cleanly", () => {
  const rows = [];
  for (let i = 0; i < 6; i += 1) {
    rows.push(...makeRoundTrip("SOL", "long", T0 + i * HOUR, 12 * MIN, 2, 100, i < 5 ? 104 : 98, 0.2));
  }
  const { closed } = tripsFrom(parseTrades(rows));
  const calls = Object.fromEntries(closed.slice(0, 5).map((t, idx) => [t.id, idx + 1]));
  const marks = Object.fromEntries(closed.map((t, idx) => [t.id, idx < 5 ? "list" : "off"]));
  const notes = Object.fromEntries(closed.map((t, idx) => [t.id, { labels: idx < 5 ? ["plan", "rules"] : ["fomo"] }]));

  const labels = byLabel(closed, { calls, marks, notes });
  const fromCall = labels.find((s) => s.id === "label:fromCall");
  const onList = labels.find((s) => s.id === "label:list");
  const offList = labels.find((s) => s.id === "label:off");
  const planTag = labels.find((s) => s.id === "label:tag:plan");
  const fomoTag = labels.find((s) => s.id === "label:tag:fomo");

  assert.equal(fromCall?.trades, 5);
  assert.equal(fromCall?.eligible, true);
  assert.equal(onList?.trades, 5);
  assert.equal(offList?.trades, 1);
  assert.equal(offList?.eligible, false);
  assert.equal(planTag?.trades, 5);
  assert.equal(fomoTag?.trades, 1);
});
