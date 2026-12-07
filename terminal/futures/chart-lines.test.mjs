// Run from repo root: node --test terminal/futures/chart-lines.test.mjs
//
// The person's futures on the chart: the position with its entry and liquidation, every resting order with
// its cancel, and the ticket's own limit, take profit and stop loss as dashed lines a drag moves.
import assert from "node:assert/strict";
import test from "node:test";

import { chartTrading, decimalAt, draftLines, feeRateOf, orderLine, placesOf, positionLines, ticketFieldOf, TICKET_LINES } from "./chart-lines.ts";

const BASIS = { kind: "last", measure: "price", in: "USD", adjustment: "none", outcome: null };
const INSTRUMENT = { id: "SOL", symbol: "SOL-PERP", kind: "perp", tick: "0.001", lot: "0.01", trading_basis: BASIS };

const position = (over = {}) => ({
  key: "0:SOL",
  symbol: "SOL",
  subaccount: 0,
  side: "long",
  size: 2,
  entry: 150,
  mark: 155,
  pnlUsd: 10,
  liquidationUsd: 80.1234,
  liquidation: "read",
  liquidationAwayPercent: 48,
  leverage: 3,
  tp: null,
  sl: null,
  manageable: true,
  ...over,
});

const order = (over = {}) => ({ key: "o1", symbol: "SOL", side: "buy", type: "limit", price: 140.5, size: 1.5, reduceOnly: false, leg: null, stop: false, cancel: { kind: "order", sequence: "7" }, ...over });

const draft = (over = {}) => ({
  side: "long",
  type: "limit",
  leverage: 3,
  size: { kind: "usd", text: "100" },
  price: "145",
  scaleFrom: "",
  scaleTo: "",
  scaleCount: 5,
  scaleShape: "flat",
  scaleReduceOnly: false,
  tpsl: false,
  tp: "",
  sl: "",
  tpPercent: 100,
  slPercent: 100,
  slippageBps: 50,
  tif: null,
  ...over,
});

const input = (over = {}) => ({ instrument: INSTRUMENT, view: BASIS, symbol: "SOL", positions: [], orders: [], draft: null, draftSize: null, mark: 155, cancelling: new Set(), feeBps: null, ...over });

test("prices are written at the market's step, never in float noise or an exponent", () => {
  assert.equal(placesOf("0.001"), 3);
  assert.equal(placesOf("1"), 0);
  assert.equal(placesOf("1e-7"), 7);
  assert.equal(decimalAt(80.1234, "0.001"), "80.123");
  assert.equal(decimalAt(0.1 + 0.2, "0.01"), "0.30");
  assert.equal(decimalAt(0, "0.01"), null);
  assert.equal(decimalAt(null, "0.01"), null);
  assert.equal(decimalAt(0.0001, "0.01"), null, "a price that rounds to nothing is no price");
});

test("the position: signed size, entry, Phoenix's liquidation, and the result on the mark", () => {
  const long = positionLines(position(), "0.001", "0.01");
  assert.equal(long.size, "2.00");
  assert.equal(long.entry, "150.000");
  assert.equal(long.liquidation, "80.123");
  assert.equal(long.leverage, 3);
  assert.equal(long.liquidation_kind, "mark");
  assert.equal(long.pnl_kind, "mark");
  // $10 on a margin of 150 × 2 / 3 = $100: 10 %.
  assert.equal(long.pnl.quote, "10.00");
  assert.equal(long.pnl.percent, "10.00");
  assert.equal(long.pnl.percent_of, "margin");
  assert.equal(long.pnl.estimate, true);
  assert.equal(positionLines(position({ side: "short" }), "0.001", "0.01").size, "-2.00");
  assert.equal(positionLines(position({ liquidationUsd: null }), "0.001", "0.01").liquidation, null);
  assert.equal(positionLines(position({ entry: null }), "0.001", "0.01"), null);
});

test("each resting order is a line of its own role; a cancel on its way says so", () => {
  const limit = orderLine(order(), "0.001", "0.01", false);
  assert.equal(limit.role, "limit");
  assert.equal(limit.state, "resting");
  assert.equal(limit.price, "140.500");
  assert.equal(limit.trigger, null);
  assert.equal(limit.size, "1.50");
  assert.equal(limit.intent_id, "o1", "the person's own order — no «placed elsewhere» label");
  assert.equal(orderLine(order({ leg: "tp", side: "sell", reduceOnly: true }), "0.001", "0.01", false).role, "take_profit");
  assert.equal(orderLine(order({ leg: "sl", side: "sell" }), "0.001", "0.01", false).role, "stop_loss");
  const stop = orderLine(order({ stop: true }), "0.001", "0.01", false);
  assert.equal(stop.role, "stop");
  assert.equal(stop.trigger, "140.500");
  assert.equal(orderLine(order(), "0.001", "0.01", true).state, "cancelling");
  assert.equal(orderLine(order({ price: null }), "0.001", "0.01", false), null);
});

test("the ticket's own lines: a limit's price, and the TP and SL it carries on the other side", () => {
  assert.deepEqual(draftLines(draft({ side: null }), "0.001", null), [], "no side chosen: nothing to draw");
  const [entry] = draftLines(draft(), "0.001", "0.66");
  assert.equal(entry.id, TICKET_LINES.entry);
  assert.equal(entry.state, "draft");
  assert.equal(entry.side, "buy");
  assert.equal(entry.price, "145.000");
  assert.equal(entry.size, "0.66");
  assert.equal(draftLines(draft({ type: "market" }), "0.001", null).length, 0, "a market order has no price to draw");
  const lines = draftLines(draft({ side: "short", tpsl: true, tp: "130", sl: "160,5" }), "0.001", null);
  assert.deepEqual(lines.map((line) => [line.id, line.role, line.side, line.price, line.reduce_only]), [
    [TICKET_LINES.entry, "limit", "sell", "145.000", false],
    [TICKET_LINES.tp, "take_profit", "buy", "130.000", true],
    [TICKET_LINES.sl, "stop_loss", "buy", "160.500", true],
  ]);
  assert.equal(draftLines(draft({ tpsl: true, tp: "abc", sl: "" }), "0.001", null).length, 1, "only prices become lines");
});

test("a drag of the ticket's line sets that field; any other line is not the ticket's", () => {
  assert.equal(ticketFieldOf(TICKET_LINES.entry), "price");
  assert.equal(ticketFieldOf(TICKET_LINES.tp), "tp");
  assert.equal(ticketFieldOf(TICKET_LINES.sl), "sl");
  assert.equal(ticketFieldOf(TICKET_LINES.scaleFrom), "scaleFrom");
  assert.equal(ticketFieldOf(TICKET_LINES.scaleTo), "scaleTo");
  assert.equal(ticketFieldOf("o1"), null);
});

test("scale ladder draft renders dashed preview lines for every rung and flips side when reduce-only", () => {
  const lines = draftLines(
    draft({ type: "scale", side: "long", scaleFrom: "148", scaleTo: "140", scaleCount: 5, scaleReduceOnly: false }),
    "0.001",
    null,
    [
      { priceUsd: 148, sizeUnits: "0.2" },
      { priceUsd: 146, sizeUnits: "0.2" },
      { priceUsd: 144, sizeUnits: "0.2" },
      { priceUsd: 142, sizeUnits: "0.2" },
      { priceUsd: 140, sizeUnits: "0.2" },
    ],
  );
  assert.equal(lines.length, 5);
  assert.equal(lines[0].id, TICKET_LINES.scaleFrom);
  assert.equal(lines[4].id, TICKET_LINES.scaleTo);
  assert.equal(lines[0].side, "buy");
  assert.equal(lines[0].reduce_only, false);

  const scaleOut = draftLines(draft({ type: "scale", side: "long", scaleFrom: "152", scaleTo: "160", scaleCount: 3, scaleReduceOnly: true }), "0.001", null);
  assert.equal(scaleOut.length, 3);
  assert.equal(scaleOut[0].side, "sell", "reducing a long places sell rungs");
  assert.equal(scaleOut[0].reduce_only, true);
  assert.equal(scaleOut[1].price, "156.000");
});

test("the layer: this market's position and orders with the ticket's lines; a resting line is never dragged", () => {
  const state = chartTrading(
    input({
      positions: [position({ key: "1:SOL", subaccount: 1, manageable: false, entry: 120 }), position(), position({ key: "0:BTC", symbol: "BTC" })],
      orders: [order(), order({ key: "o2", symbol: "BTC" })],
      draft: draft({ tpsl: true, tp: "170" }),
      draftSize: "0.66",
      cancelling: new Set(["o1"]),
    }),
  );
  assert.equal(state.instrument.id, "SOL");
  assert.notEqual(state.instrument.kind, "perp", "Phoenix moves an order only by a cancel and a new one: no drag of a resting line");
  assert.equal(state.view, BASIS);
  assert.equal(state.position.entry, "150.000", "the cross-margin position Ryntra manages is the one drawn");
  assert.deepEqual(state.lines.map((line) => [line.id, line.state]), [
    ["o1", "cancelling"],
    [TICKET_LINES.entry, "draft"],
    [TICKET_LINES.tp, "draft"],
  ]);
  assert.equal(state.tradable, true);
  assert.equal(state.armed, false);
  assert.equal(state.new_orders, null, "the chart places nothing: the ticket's button does");
  assert.deepEqual(state.prices, { mark: "155.000" });
});

test("the result on the lines is after Phoenix's taker fee and the builder's, in and out", () => {
  assert.equal(feeRateOf(5), "0.0005");
  assert.equal(feeRateOf(7.5), "0.00075");
  assert.equal(feeRateOf(0), "0");
  assert.equal(feeRateOf(null), null);
  assert.equal(feeRateOf(10_000), null);
  assert.equal(chartTrading(input({ feeBps: 7 })).fee_rate, "0.0007");
  assert.equal(chartTrading(input()).fee_rate, undefined, "unknown: before fees, and the chart says so");
});

test("the layer: nothing held, nothing resting — no lines and no position", () => {
  const state = chartTrading(input({ symbol: "sol-perp", mark: null }));
  assert.deepEqual(state.lines, []);
  assert.equal(state.position, null);
  assert.equal(state.prices, undefined);
});
