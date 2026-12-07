// Run from repo root: node --test lib/phoenix/history.test.mjs
//
// A wallet's own history on Phoenix (spec §11.1–§11.2): the fills, the orders and the funding settlements, each
// parsed from Phoenix's own public answer. Pure: nothing here reads the network.
import assert from "node:assert/strict";
import test from "node:test";

import { fundingHistoryFrom, isHistoryKind, orderHistoryFrom, tradesFrom } from "./history.ts";

test("the kinds one route serves", () => {
  for (const kind of ["trades", "orders", "funding"]) assert.equal(isHistoryKind(kind), true);
  for (const bad of ["fills", "", null, 1, "TRADES"]) assert.equal(isHistoryKind(bad), false);
});

test("the fills: the size as Phoenix sends it — the asset's own units — newest first, one market when asked, and the result and the fees summed", () => {
  const raw = {
    data: [
      { signature: "A", marketSymbol: "SOL", timestamp: 1_700_000_000, baseLotsDelta: "0.6", price: "150.02", fees: "0.0032", realizedPnl: "1.5", liquidity: "taker", tradeType: "market", fillId: "f1" },
      { signature: "B", marketSymbol: "SOL", timestamp: 1_700_000_900, baseLotsDelta: "-0.4", price: "151.00", fees: "0.0010", realizedPnl: "-0.5", liquidity: "maker", tradeType: "limit", fillId: "f2" },
      { signature: "C", marketSymbol: "GOLD", timestamp: 1_700_000_500, baseLotsDelta: "1", price: "2600", fees: "0.1", realizedPnl: "0", liquidity: "taker", tradeType: "market", fillId: "f3" },
      { signature: "D", marketSymbol: "SOL", timestamp: 1_700_000_100, baseLotsDelta: "0", price: "150", fees: "0", realizedPnl: "0", liquidity: "taker", tradeType: "market" },
    ],
  };
  const all = tradesFrom(raw, "W", null, 9);
  assert.deepEqual(
    all.trades.map((row) => row.sizeUnits),
    [0.4, 1, 0.6],
  );
  assert.deepEqual(all.trades.map((row) => row.id), ["f2", "f3", "f1"], "newest first; a fill that moved nothing is no fill");
  assert.deepEqual(all.trades.map((row) => row.side), ["sell", "buy", "buy"]);
  assert.equal(all.trades[0].liquidity, "maker");
  assert.equal(Math.round(all.realizedPnlUsd * 100), 100);
  assert.equal(Math.round(all.feesUsd * 1e4), 1_042, "every market read, each fee as Phoenix wrote it");
  assert.equal(all.observedAt, 9);
  const one = tradesFrom(raw, "W", "sol", 9);
  assert.deepEqual(one.trades.map((row) => row.id), ["f2", "f1"], "the market, however it is spelled");
  /* A row without a time or a price is a fact not known: left out, never a zero. */
  assert.deepEqual(tradesFrom({ data: [{ marketSymbol: "SOL", baseLotsDelta: "1", price: "0" }] }, "W", null, 1).trades, []);
  assert.deepEqual(tradesFrom(null, "W", null, 1), { wallet: "W", symbol: null, trades: [], realizedPnlUsd: null, feesUsd: null, observedAt: 1 });
  /* A fee Phoenix did not send leaves the sum unknown rather than smaller than it is. */
  assert.equal(tradesFrom({ data: [{ marketSymbol: "SOL", timestamp: 1, baseLotsDelta: "1", price: "1" }] }, "W", null, 1).feesUsd, null);
});

test("a fill's size is the asset's amount as sent, pinned to a live row: size × price is the quote the row moved", () => {
  /*
   * One fill of a wallet on ETH, as Phoenix's `trades-history` answered it live on 01.12.2026 (trimmed to the fields
   * read). ETH's lot is a thousandth (`baseLotsDecimals` 3): were `baseLotsDelta` a count of lots, 10.21 of them would
   * be 0.01021 ETH — about $16.74 — while the same row moved $16,744.359 of quote.
   */
  const live = {
    marketSymbol: "ETH",
    subaccountIndex: 0,
    fillId: "20898d9c-1fd2-3478-aa8e-4c9bda123c1f",
    signature: "S",
    timestamp: "2026-11-30T16:02:29Z",
    instructionType: "PlaceMarketOrder",
    baseLotsBefore: "-194.278",
    baseLotsAfter: "-204.488",
    baseLotsDelta: "-10.21",
    virtualQuoteLotsDelta: "16744.359",
    price: "1639.995984329089",
    realizedPnl: "0",
    fees: "0",
    liquidity: "maker",
    tradeType: "limit",
  };
  const [fill] = tradesFrom({ data: [live] }, "W", null, 0).trades;
  assert.equal(fill.sizeUnits, 10.21);
  assert.equal(fill.side, "sell");
  assert.equal(Math.round(fill.sizeUnits * fill.priceUsd * 1000), Math.round(Number(live.virtualQuoteLotsDelta) * 1000), "10.21 ETH × $1,639.995984 = $16,744.359");
  assert.equal(Math.abs(fill.deltaUnits), fill.sizeUnits, "the size and the position's move are one figure");
});

test("a fee keeps Phoenix's sign: a rebate is a fee below zero, never no fee", () => {
  const raw = {
    data: [
      { marketSymbol: "SOL", timestamp: 1_700_000_100, baseLotsDelta: "1", price: "100", fees: "-0.02", realizedPnl: "0", liquidity: "maker", fillId: "m" },
      { marketSymbol: "SOL", timestamp: 1_700_000_000, baseLotsDelta: "-1", price: "100", fees: "0.05", realizedPnl: "0", liquidity: "taker", fillId: "t" },
    ],
  };
  const read = tradesFrom(raw, "W", null, 0);
  assert.deepEqual(read.trades.map((row) => row.feeUsd), [-0.02, 0.05]);
  assert.equal(Math.round(read.feesUsd * 100), 3, "five cents paid less two received");
});

test("the orders: what became of each, newest ending first", () => {
  const raw = {
    data: [
      { orderSequenceNumber: "77", marketSymbol: "SOL", status: "filled", side: "bid", price: "150", baseQty: "1", filledBaseQty: "1", remainingBaseQty: "0", placedAt: 1_700_000_000, completedAt: 1_700_000_100 },
      { orderSequenceNumber: "78", marketSymbol: "SOL", status: "cancelled", side: "ask", price: "160", baseQty: "2", filledBaseQty: "0.5", remainingBaseQty: "1.5", isReduceOnly: true, isStopLoss: true, placedAt: 1_700_000_050, completedAt: 1_700_000_900 },
      { orderSequenceNumber: "79", marketSymbol: "GOLD", status: "active", side: "bid", price: "2600", baseQty: "1", filledBaseQty: "0", remainingBaseQty: "1", placedAt: 1_700_000_200 },
    ],
  };
  const read = orderHistoryFrom(raw, "W", null, 2);
  assert.deepEqual(read.orders.map((row) => row.id), ["SOL:78", "GOLD:79", "SOL:77"]);
  assert.deepEqual(read.orders[0], {
    id: "SOL:78",
    symbol: "SOL",
    status: "cancelled",
    side: "sell",
    priceUsd: 160,
    sizeUnits: 2,
    filledUnits: 0.5,
    leftUnits: 1.5,
    reduceOnly: true,
    stop: true,
    placedAt: 1_700_000_050_000,
    endedAt: 1_700_000_900_000,
  });
  assert.deepEqual(orderHistoryFrom(raw, "W", "GOLD", 2).orders.map((row) => row.id), ["GOLD:79"]);
  assert.deepEqual(orderHistoryFrom({}, "W", null, 2).orders, []);
});

test("the funding settlements: paid and received each on its own, by Phoenix's own sign", () => {
  const raw = {
    events: [
      { timestamp: "2026-10-25T10:00:00Z", symbol: "SOL", fundingPayment: "-0.42", fundingRatePercentage: "0.0031", positionSize: "10", positionSide: "long" },
      { timestamp: "2026-10-26T10:00:00Z", symbol: "SOL", fundingPayment: "0.17", fundingRatePercentage: "-0.0012", positionSize: "10", positionSide: "long" },
      { timestamp: "2026-10-26T11:00:00Z", symbol: "GOLD", fundingPayment: "0", fundingRatePercentage: "0", positionSize: "1", positionSide: "short" },
      { timestamp: "2026-10-26T12:00:00Z", symbol: "SOL", fundingPayment: "0.01", fundingRatePercentage: "9", positionSize: "10", positionSide: "long" },
    ],
  };
  const read = fundingHistoryFrom(raw, "W", null, 3);
  assert.equal(read.events.length, 3, "a settlement of nothing is not a settlement");
  assert.equal(read.events[0].symbol, "SOL", "newest first");
  assert.equal(read.events[0].ratePercent, null, "nine per cent a period is a unit misread, not a rate");
  assert.equal(Math.round(read.paidUsd * 100), 42);
  assert.equal(Math.round(read.receivedUsd * 100), 18);
  assert.deepEqual(fundingHistoryFrom(raw, "W", "GOLD", 3).events, []);
  /* A settlement names the subaccount it settled, as Phoenix sends it; a row without the field carries none. */
  assert.equal(read.events[0].subaccount, undefined);
  assert.equal(fundingHistoryFrom({ events: [{ timestamp: "2026-12-01T19:00:00Z", symbol: "ETH", subaccountIndex: 2, fundingPayment: "3.859983", fundingRatePercentage: "0.001125", positionSize: "-203.157", positionSide: "Short" }] }, "W", null, 3).events[0].subaccount, 2);
  assert.deepEqual(fundingHistoryFrom({ events: [] }, "W", null, 3), { wallet: "W", symbol: null, events: [], paidUsd: null, receivedUsd: null, observedAt: 3 });
});
