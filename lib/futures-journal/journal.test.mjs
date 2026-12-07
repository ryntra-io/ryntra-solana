// Run from repo root: node --test lib/futures-journal/journal.test.mjs
//
// The trader's journal on Phoenix: trades built from fills «from flat to flat», the result after fees and funding, the
// days, the curve, the cuts, MFE and MAE, whether a stop stood, the table to keep, and the page-by-page read. Pure:
// nothing here reads the network.
import assert from "node:assert/strict";
import test from "node:test";

import { fundingHistoryFrom, orderHistoryFrom, tradesFrom } from "../phoenix/history.ts";
import { csvCell, tripsCsv } from "./csv.ts";
import { barFor, excursionOf } from "./excursion.ts";
import { EMPTY_HISTORY, covers, readJournal } from "./read.ts";
import { byHour, byMarket, byStop, curveOf, dayKey, daysOf, drawdownOf, monthOf, monthStep, summaryOf, tradesByDay } from "./stats.ts";
import { layFunding, oldestFirst, tripsFrom } from "./trips.ts";

const T0 = Date.UTC(2026, 10, 30, 9, 0, 0);
const MIN = 60_000;

/* A fill as Phoenix's `trades-history` writes it: the position before and after in the asset's own units. */
let n = 0;
function row(symbol, minute, before, after, price, { fees = "0", realized = "0", instruction = "PlaceMarketOrder", sub = 0, liquidity = "taker", kind = "market" } = {}) {
  n += 1;
  return {
    marketSymbol: symbol,
    subaccountIndex: sub,
    fillId: `f${n}`,
    signature: `s${n}`,
    timestamp: new Date(T0 + minute * MIN).toISOString(),
    instructionType: instruction,
    baseLotsBefore: String(before),
    baseLotsAfter: String(after),
    baseLotsDelta: String(after - before),
    price: String(price),
    fees,
    realizedPnl: realized,
    liquidity,
    tradeType: kind,
  };
}

/* Phoenix answers newest first. */
const fillsOf = (rows) => tradesFrom({ data: [...rows].reverse() }, "W", null, 0).trades;

test("a trade runs from flat to flat: entry and exit averaged, the result Phoenix wrote, fees taken off", () => {
  const trades = fillsOf([
    row("SOL", 0, 0, 2, 100, { fees: "0.07" }),
    row("SOL", 5, 2, 3, 103, { fees: "0.036" }),
    row("SOL", 20, 3, 1, 110, { fees: "0.077", realized: "18" }),
    row("SOL", 30, 1, 0, 108, { fees: "0.038", realized: "6" }),
  ]);
  const { closed, open, cut } = tripsFrom(trades);
  assert.equal(closed.length, 1);
  assert.equal(open.length, 0);
  assert.equal(cut, 0);
  const trip = closed[0];
  assert.equal(trip.side, "long");
  assert.equal(trip.peakUnits, 3);
  assert.equal(trip.fills.map((one) => one.role).join(","), "open,add,reduce,close");
  assert.equal(Math.round(trip.entryPriceUsd * 1000), 101_000, "(2 × 100 + 1 × 103) ÷ 3");
  assert.equal(Math.round(trip.exitPriceUsd * 1000), 109_333);
  assert.equal(trip.grossUsd, 24);
  assert.equal(Math.round(trip.feesUsd * 1000), 221);
  assert.equal(Math.round(trip.netUsd * 1000), 23_779);
  assert.equal(trip.openedAt, T0);
  assert.equal(trip.closedAt, T0 + 30 * MIN);
  assert.equal(Math.round(trip.returnPct * 100), Math.round((23.779 / 303) * 10_000));
});

test("a fill across zero closes one trade and opens the next; its fee splits by size", () => {
  const trades = fillsOf([row("BTC", 0, 0, 1, 50_000, { fees: "10" }), row("BTC", 10, 1, -3, 49_000, { fees: "40", realized: "-1000" }), row("BTC", 20, -3, 0, 48_000, { fees: "30", realized: "3000" })]);
  const { closed } = tripsFrom(trades);
  assert.equal(closed.length, 2);
  const [long, short] = closed;
  assert.equal(long.side, "long");
  assert.equal(short.side, "short");
  assert.equal(long.feesUsd, 20, "10 on the open, a quarter of 40 on the close");
  assert.equal(short.feesUsd, 60, "three quarters of 40 on the open, 30 on the close");
  assert.equal(long.netUsd, -1020);
  assert.equal(short.netUsd, 2940);
  assert.equal(short.entryPriceUsd, 49_000);
  assert.equal(short.peakUnits, 3);
});

test("history that starts mid-position is cut, not closed against an unknown entry; open positions stay open", () => {
  const trades = fillsOf([
    row("ETH", 0, 5, 2, 3000, { realized: "40" }),
    row("ETH", 10, 2, 0, 3010, { realized: "30" }),
    row("ETH", 20, 0, -1, 3020),
    row("SOL", 25, 0, 4, 100),
  ]);
  const result = tripsFrom(trades);
  assert.equal(result.cut, 1);
  assert.equal(result.closed.length, 0);
  assert.deepEqual(result.open.map((trip) => `${trip.symbol}:${trip.side}`).sort(), ["ETH:short", "SOL:long"]);
});

test("each market and each subaccount is its own position; a gap in the chain cuts the trade it runs through", () => {
  const trades = fillsOf([
    row("SOL", 0, 0, 1, 100),
    row("SOL", 1, 0, 2, 100, { sub: 1 }),
    row("SOL", 2, 1, 0, 101, { realized: "1" }),
    row("SOL", 3, 2, 0, 99, { sub: 1, realized: "-2" }),
    row("GOLD", 4, 0, 1, 2600),
    row("GOLD", 6, 3, 0, 2610, { realized: "30" }),
  ]);
  const result = tripsFrom(trades);
  assert.equal(result.closed.length, 2);
  assert.deepEqual(result.closed.map((trip) => `${trip.symbol}/${trip.subaccount}`), ["SOL/0", "SOL/1"]);
  assert.equal(result.cut, 1, "GOLD went from 1 to 3 between two fills read: its trade is left out");
});

test("funding lands on the trade that held the position; settlements outside every trade are counted apart", () => {
  const trades = fillsOf([row("SOL", 0, 0, -10, 100), row("SOL", 180, -10, 0, 98, { realized: "20" })]);
  const funding = fundingHistoryFrom(
    {
      events: [
        { timestamp: new Date(T0 + 60 * MIN).toISOString(), symbol: "SOL", fundingPayment: "0.5", positionSide: "Short" },
        { timestamp: new Date(T0 + 120 * MIN).toISOString(), symbol: "SOL", fundingPayment: "-0.2", positionSide: "Short" },
        { timestamp: new Date(T0 - 60 * MIN).toISOString(), symbol: "SOL", fundingPayment: "-1", positionSide: "Long" },
      ],
    },
    "W",
    null,
    0,
  ).events;
  const { closed, fundingOutsideUsd } = tripsFrom(trades, funding);
  assert.equal(Math.round(closed[0].fundingUsd * 10), 3);
  assert.equal(Math.round(closed[0].netUsd * 10), 203);
  assert.equal(fundingOutsideUsd, -1);
});

test("whether a stop stood: fired on Phoenix, set on the market, read and absent, or not known", () => {
  const trades = fillsOf([
    row("SOL", 0, 0, 1, 100),
    row("SOL", 10, 1, 0, 95, { realized: "-5", instruction: "ExecuteStopLoss" }),
    row("BTC", 20, 0, 1, 50_000),
    row("BTC", 30, 1, 0, 50_100, { realized: "100" }),
    row("ETH", 40, 0, 1, 3000),
    row("ETH", 50, 1, 0, 3100, { realized: "100" }),
    row("JUP", 60, 0, 1, 1),
    row("JUP", 70, 1, 0, 1.1, { realized: "0.1" }),
  ]);
  const at = (minute) => new Date(T0 + minute * MIN).toISOString();
  const orders = orderHistoryFrom(
    {
      data: [
        { orderSequenceNumber: "1", marketSymbol: "BTC", status: "cancelled", side: "ask", isStopLoss: true, price: "49000", placedAt: at(20), completedAt: at(30) },
        { orderSequenceNumber: "2", marketSymbol: "BTC", status: "filled", side: "bid", isStopLoss: false, price: "50000", placedAt: at(20), completedAt: at(20) },
        { orderSequenceNumber: "3", marketSymbol: "ETH", status: "filled", side: "bid", isStopLoss: false, price: "3000", placedAt: at(40), completedAt: at(40) },
        { orderSequenceNumber: "4", marketSymbol: "SOL", status: "cancelled", side: "ask", isStopLoss: true, price: "95", placedAt: at(0), completedAt: at(10) },
      ],
    },
    "W",
    null,
    0,
  ).orders;
  const { closed } = tripsFrom(trades, [], { orders, from: T0 - 60 * MIN, complete: true });
  const stop = Object.fromEntries(closed.map((trip) => [trip.symbol, trip.stop]));
  assert.deepEqual(stop, { SOL: "fired", BTC: "set", ETH: "none", JUP: "unknown" });
  assert.equal(closed.find((trip) => trip.symbol === "BTC").stopPriceUsd, 49_000);
  assert.equal(closed.find((trip) => trip.symbol === "SOL").stopPriceUsd, 95);
  /* An order history that does not reach the trade never reads as «no stop». */
  const late = tripsFrom(trades, [], { orders, from: T0 + 45 * MIN, complete: false });
  assert.equal(late.closed.find((trip) => trip.symbol === "ETH").stop, "unknown");
  const slices = byStop(closed);
  assert.equal(slices.fired.trades, 1);
  assert.equal(slices.none.netUsd, 100);
});

test("liquidation is marked on its trade", () => {
  const { closed } = tripsFrom(fillsOf([row("SOL", 0, 0, 10, 100), row("SOL", 5, 10, 0, 80, { realized: "-200", instruction: "LiquidateViaMarketOrder", kind: "liquidation" })]));
  assert.equal(closed[0].liquidated, true);
});

test("someone else's liquidation or stop that hit this wallet as the maker is not this wallet's", () => {
  /*
   * As read live on 01.12.2026 from one wallet's fills: a short cut by a liquidation it was the maker of, in profit
   * (−164.305 → −161.211 @ 1538.5, +807.62), and a short that a stop on the other side made bigger (−21.472 → −29.575).
   * The instruction is the transaction's: both sides of the fill carry it.
   */
  const maker = { liquidity: "maker", kind: "limit" };
  const trades = fillsOf([
    row("ETH", 0, 0, -164.305, 1600, maker),
    row("ETH", 10, -164.305, -161.211, 1538.5, { ...maker, realized: "807.6248", instruction: "LiquidateViaMarketOrder" }),
    row("ETH", 20, -161.211, 0, 1540, { realized: "9000" }),
    row("BTC", 30, 0, -21.472, 67_000, maker),
    row("BTC", 40, -21.472, -29.575, 66_924, { ...maker, instruction: "ExecuteStopLoss" }),
    row("BTC", 50, -29.575, -20, 66_000, { ...maker, realized: "100", instruction: "ExecuteStopLoss" }),
    row("BTC", 60, -20, 0, 66_000, { realized: "100" }),
    row("SOL", 70, 0, -10, 80, maker),
    row("SOL", 80, -10, -4, 78, { ...maker, realized: "12", instruction: "ExecuteConditionalOrders" }),
  ]);
  const { closed, open } = tripsFrom(trades, [], { orders: [], from: Number.NEGATIVE_INFINITY, complete: true });
  const [eth, btc] = closed;
  assert.equal(eth.liquidated, false, "a maker in profit was not liquidated");
  assert.equal(btc.liquidated, false);
  assert.notEqual(btc.stop, "fired", "the stop that fired was the taker's");
  assert.equal(byStop(closed).fired.trades, 0);
  /* An open position is labelled by the same rule: nothing fired, nothing was liquidated, no stop is read into it. */
  assert.deepEqual([open[0].liquidated, open[0].stop], [false, "unknown"]);
});

test("a liquidation or a stop counts only where this wallet took the fill and it took from its position", () => {
  /* The other wallet of the same two signatures, as read live: `taker · liquidation` 3.094 → 0, `taker · market` −8.103 → 0. */
  const own = tripsFrom(
    fillsOf([
      row("ETH", 0, 0, 3.094, 1580),
      row("ETH", 10, 3.094, 0, 1538.5, { realized: "-121.1148", fees: "1.499438", instruction: "LiquidateViaMarketOrder", kind: "liquidation" }),
      row("ETH", 20, 0, -8.103, 1790, { sub: 1 }),
      row("ETH", 30, -8.103, 0, 1821, { sub: 1, realized: "-281.2041", fees: "12.025784", instruction: "ExecuteStopLoss" }),
    ]),
  ).closed;
  assert.deepEqual(own.map((trip) => [trip.liquidated, trip.stop]), [[true, "unknown"], [false, "fired"]]);
  /* A taker's fill that adds to the position is no exit, whatever the instruction says. */
  const adds = tripsFrom(fillsOf([row("SOL", 0, 0, 1, 100), row("SOL", 5, 1, 2, 99, { instruction: "ExecuteStopLoss" }), row("SOL", 9, 2, 0, 101, { realized: "3" })])).closed[0];
  assert.equal(adds.stop, "unknown");
  /* A fill across zero: the stop closed the long — the short it opened past zero carries no stop of its own. */
  const across = tripsFrom(fillsOf([row("SOL", 0, 0, 1, 100), row("SOL", 5, 1, -1, 95, { realized: "-5", instruction: "ExecuteStopLoss" }), row("SOL", 9, -1, 0, 94, { realized: "1" })])).closed;
  assert.deepEqual(across.map((trip) => trip.stop), ["fired", "unknown"]);
});

test("a position that began before the read is counted with the cut whether it closed since or still stands; two gaps cut one trade once", () => {
  /* ETH is read from the middle of a short that never goes flat in the read: neither a trade nor an open position read. */
  const standing = tripsFrom(fillsOf([row("ETH", 0, -5, -4, 3000, { realized: "10" }), row("ETH", 10, -4, -6, 3010)]));
  assert.deepEqual([standing.closed.length, standing.open.length, standing.cut], [0, 0, 1]);
  /* SOL: a trade read, then a gap (1 → 5), then another (4 → 9), then flat: one trade is left out, not two. */
  const twice = tripsFrom(fillsOf([row("SOL", 0, 0, 1, 100), row("SOL", 5, 5, 4, 101, { realized: "1" }), row("SOL", 9, 9, 0, 102, { realized: "9" }), row("SOL", 12, 0, 2, 100)]));
  assert.deepEqual([twice.closed.length, twice.cut, twice.open.length], [0, 1, 1]);
  /* A skipped trade that went flat inside a gap ends there: the fill after it, from flat, starts a trade of its own. */
  const flatInGap = tripsFrom(fillsOf([row("JUP", 0, 7, 6, 1, { realized: "0.1" }), row("JUP", 5, 0, 3, 1), row("JUP", 9, 3, 0, 1.1, { realized: "0.3" })]));
  assert.deepEqual([flatInGap.cut, flatInGap.closed.length], [1, 1]);
});

test("funding lands on its own subaccount's trade, never on the same market's trade of another", () => {
  const trades = fillsOf([row("ETH", 0, 0, -10, 1800), row("ETH", 1, 0, 2, 1800, { sub: 1 }), row("ETH", 180, -10, 0, 1790, { realized: "100" }), row("ETH", 181, 2, 0, 1790, { sub: 1, realized: "-20" })]);
  const at = new Date(T0 + 60 * MIN).toISOString();
  const funding = fundingHistoryFrom(
    {
      events: [
        { timestamp: at, symbol: "ETH", subaccountIndex: 0, fundingPayment: "0.5", positionSide: "Short" },
        { timestamp: at, symbol: "ETH", subaccountIndex: 1, fundingPayment: "-0.1", positionSide: "Long" },
        /* The same amount at the same moment on two subaccounts is two settlements. */
        { timestamp: new Date(T0 + 120 * MIN).toISOString(), symbol: "ETH", subaccountIndex: 0, fundingPayment: "0.25", positionSide: "Short" },
        { timestamp: new Date(T0 + 120 * MIN).toISOString(), symbol: "ETH", subaccountIndex: 1, fundingPayment: "0.25", positionSide: "Short" },
        { timestamp: at, symbol: "ETH", subaccountIndex: 2, fundingPayment: "-9", positionSide: "Long" },
      ],
    },
    "W",
    null,
    0,
  ).events;
  const { closed, fundingOutsideUsd } = tripsFrom(trades, funding);
  const by = Object.fromEntries(closed.map((trip) => [trip.subaccount, trip.fundingUsd]));
  assert.deepEqual(by, { 0: 0.75, 1: 0.15 });
  assert.equal(fundingOutsideUsd, -9, "a subaccount with no trade read takes no other's place");
  /* A row without the field goes by its market alone, as before. */
  assert.equal(layFunding(tripsFrom(trades).closed, [{ at: T0 + 30 * MIN, symbol: "ETH", amountUsd: 1, ratePercent: null, positionUnits: null, side: null }]).trips.reduce((sum, trip) => sum + trip.fundingUsd, 0), 1);
});

test("a trade older than the funding read is marked: its result is not the final one", () => {
  const trades = fillsOf([row("SOL", 0, 0, -10, 100), row("SOL", 60, -10, 0, 98, { realized: "20" }), row("SOL", 600, 0, -10, 100), row("SOL", 660, -10, 0, 99, { realized: "10" })]);
  const funding = [{ at: T0 + 630 * MIN, symbol: "SOL", amountUsd: -0.4, ratePercent: null, positionUnits: -10, side: "Short", subaccount: 0 }];
  /* The funding is read back to minute 600 only: the first trade's settlements are not read. */
  const partial = tripsFrom(trades, funding, null, T0 + 600 * MIN).closed;
  assert.deepEqual(partial.map((trip) => trip.fundingPartial), [true, false]);
  assert.equal(partial[1].netUsd, 9.6);
  assert.deepEqual(tripsFrom(trades, funding).closed.map((trip) => trip.fundingPartial), [false, false], "read to its start, every trade's funding is whole");
  const head = { opened: "Opened", closed: "Closed", market: "Market", side: "Side", size: "Size", entry: "Entry", exit: "Exit", gross: "Before fees", fees: "Fees", funding: "Funding", net: "Result", returnPct: "Return %", stop: "Stop", note: "Note", labels: "Labels" };
  const lines = tripsCsv(partial, head, { long: "Long", short: "Short", stop: { fired: "Fired", set: "Set", none: "None", unknown: "—" } }, () => ({ note: "", labels: [] })).trim().split("\r\n");
  assert.match(lines[1], /,SOL,Short,10,100,98,20,0,,,,—,,$/, "no funding, no result, no return kept for a trade that waits for its funding");
  assert.match(lines[2], /,SOL,Short,10,100,99,10,0,-0\.4,9\.6,0\.96,—,,$/);
});

/* Five closed trades: +30, −10, +5, −40, +20 — closing on two days. */
function five() {
  const rows = [];
  const plan = [
    [0, 30],
    [60, -10],
    [120, 5],
    [26 * 60, -40],
    [27 * 60, 20],
  ];
  for (const [minute, result] of plan) {
    rows.push(row("SOL", minute, 0, 1, 100));
    rows.push(row("SOL", minute + 30, 1, 0, 100 + result, { realized: String(result), fees: "1" }));
  }
  return tripsFrom(fillsOf(rows)).closed;
}

test("the five figures: result, winners, expectancy, the deepest fall, fees", () => {
  const trips = five();
  const summary = summaryOf(trips);
  assert.equal(summary.trades, 5);
  assert.equal(summary.wins, 3);
  assert.equal(summary.losses, 2);
  assert.equal(summary.winRate, 0.6);
  assert.equal(summary.netUsd, 0, "30 − 10 + 5 − 40 + 20, less five fees of one");
  assert.equal(summary.grossUsd, 5);
  assert.equal(summary.feesUsd, 5);
  assert.equal(summary.expectancyUsd, 0);
  assert.equal(summary.avgWinUsd, (29 + 4 + 19) / 3);
  assert.equal(summary.avgLossUsd, (-11 - 41) / 2);
  assert.equal(Math.round(summary.profitFactor * 1000), Math.round((52 / 52) * 1000));
  /* Running: 29, 18, 22, −19, 0 — the high of 29 to −19. */
  assert.equal(summary.maxDrawdownUsd, 48);
  assert.equal(summary.bestUsd, 29);
  assert.equal(summary.worstUsd, -41);
  assert.deepEqual(summaryOf([]).winRate, null);
  assert.equal(summaryOf([]).maxDrawdownUsd, 0);
});

test("the curve starts at zero and steps on each close; a fall from zero counts as drawdown", () => {
  const curve = curveOf(five());
  assert.deepEqual(
    curve.map((point) => point.valueUsd),
    [0, 29, 18, 22, -19, 0],
  );
  assert.equal(drawdownOf([{ at: 1, valueUsd: 0 }, { at: 2, valueUsd: -5 }, { at: 3, valueUsd: 3 }]), 5);
});

test("the days are the person's own: a trade that closes after midnight there lands on the next day", () => {
  const trips = five();
  const utc = daysOf(trips, 0);
  assert.deepEqual(
    utc.map((day) => [day.day, day.trades, day.netUsd]),
    [
      ["2026-11-30", 3, 22],
      ["2026-12-01", 2, -22],
    ],
  );
  /* Fifteen hours east, 09:30 UTC is 00:30 next day. */
  assert.equal(dayKey(T0 + 30 * MIN, 15 * 60), "2026-12-01");
  assert.equal(dayKey(T0 + 30 * MIN, -10 * 60), "2026-11-29");
  /*
   * The clock's own offset at each moment: where the clocks went back on 25 October 2026 (three hours east before, two
   * after), 21:30 UTC on the 24th is already the 25th there, and 21:30 UTC on the 25th is still the 25th.
   */
  const change = Date.UTC(2026, 9, 25, 1, 0, 0);
  const clock = (at) => (at < change ? 180 : 120);
  assert.equal(dayKey(Date.UTC(2026, 9, 24, 21, 30), clock), "2026-10-25");
  assert.equal(dayKey(Date.UTC(2026, 9, 25, 21, 30), clock), "2026-10-25");
  assert.equal(dayKey(Date.UTC(2026, 9, 24, 21, 30), 120), "2026-10-24", "today's offset alone puts the summer's trade on the wrong day");
  const grouped = tradesByDay(trips, 0);
  assert.deepEqual(
    grouped.map((day) => day.day),
    ["2026-12-01", "2026-11-30"],
  );
  assert.equal(grouped[0].trips[0].netUsd, 19, "newest trade first inside a day");
});

test("a month's calendar: whole weeks from Monday, each day with its result or empty", () => {
  const month = monthOf(daysOf(five(), 0), "2026-11");
  assert.equal(month.weeks.every((week) => week.length === 7), true);
  /* 1 November 2026 is a Sunday: the first row starts on Monday 26 October. */
  assert.equal(month.weeks[0][0].day, "2026-10-26");
  assert.equal(month.weeks[0][6].day, "2026-11-01");
  assert.equal(month.weeks.at(-1)[6].day, "2026-12-06");
  const cell = month.weeks.flat().find((one) => one.day === "2026-11-30");
  assert.deepEqual([cell.inMonth, cell.netUsd, cell.trades], [true, 22, 3]);
  assert.equal(month.weeks.flat().find((one) => one.day === "2026-12-01").netUsd, null, "another month's day is not drawn as this one's");
  assert.deepEqual([month.netUsd, month.plus, month.minus], [22, 1, 0]);
  assert.equal(monthStep("2026-01", -1), "2025-12");
  assert.equal(monthStep("2026-12", 1), "2027-01");
});

test("by market, the worst first; by hour, all twenty-four", () => {
  const trades = fillsOf([row("SOL", 0, 0, 1, 100), row("SOL", 5, 1, 0, 110, { realized: "10" }), row("BTC", 60, 0, 1, 100), row("BTC", 65, 1, 0, 90, { realized: "-10" })]);
  const { closed } = tripsFrom(trades);
  assert.deepEqual(
    byMarket(closed).map((slice) => [slice.key, slice.netUsd]),
    [
      ["BTC", -10],
      ["SOL", 10],
    ],
  );
  const hours = byHour(closed, 0);
  assert.equal(hours.length, 24);
  assert.equal(hours[9].netUsd, 10);
  assert.equal(hours[10].netUsd, -10);
  assert.equal(hours[3].trades, 0);
  assert.equal(byHour(closed, 120)[11].trades, 1, "two hours east, 09:00 UTC is 11:00");
});

test("MFE and MAE from the bars the position stood through; the bars of the entry and the exit count by the fills alone", () => {
  const { closed } = tripsFrom(fillsOf([row("SOL", 0, 0, 2, 100), row("SOL", 30, 2, 0, 104, { realized: "8" })]));
  const trip = closed[0];
  const bars = [
    { t: T0 - 15 * MIN, h: 150, l: 50 },
    /* The bar of the entry: its low of 97 may be from before the entry — it widens nothing. */
    { t: T0, h: 103, l: 97 },
    { t: T0 + 15 * MIN, h: 108, l: 99 },
    /* The bar of the exit: its high of 200 may be from after it. */
    { t: T0 + 30 * MIN, h: 200, l: 10 },
    { t: T0 + 45 * MIN, h: 300, l: 5 },
  ];
  const result = excursionOf(trip, bars, 15 * MIN);
  assert.equal(result.bars, 3, "only the bars over the trade");
  assert.equal(result.mfeUsd, 16, "108 against an entry of 100, on 2");
  assert.equal(result.maeUsd, -2, "99 against 100, on 2");
  assert.equal(result.mfePct, 8);
  assert.equal(result.maePct, -1);
  /* A short the same way round: the high is against it. */
  const short = tripsFrom(fillsOf([row("SOL", 0, 0, -2, 100), row("SOL", 30, -2, 0, 104, { realized: "-8" })])).closed[0];
  const flipped = excursionOf(short, bars, 15 * MIN);
  assert.equal(flipped.mfeUsd, 2);
  assert.equal(flipped.maeUsd, -16);
  assert.equal(excursionOf(trip, [], 15 * MIN), null);
  /* A trade inside one bar is known by its fills alone: it stood at +8 when it closed, and nowhere the bar proves. */
  const inOne = excursionOf(trip, [{ t: T0, h: 500, l: 1 }], 60 * MIN);
  assert.deepEqual([inOne.mfeUsd, inOne.maeUsd], [8, 0]);
  assert.deepEqual(barFor({ openedAt: 0, closedAt: 30 * MIN }, 0, [["1m", MIN], ["1h", 60 * MIN]]), ["1m", MIN]);
  assert.deepEqual(barFor({ openedAt: 0, closedAt: 30 * 24 * 60 * MIN }, 0, [["1m", MIN], ["1h", 60 * MIN], ["1d", 1440 * MIN]]), ["1d", 1440 * MIN]);
});

test("MFE and MAE of a scaled trade follow the position as it stood, not the most it held against the average of all entries", () => {
  /* 1 @ 100 (the market dips to 99), then 9 more @ 110 (it dips to 108), closed @ 112. */
  const trip = tripsFrom(fillsOf([row("SOL", 0, 0, 1, 100), row("SOL", 20, 1, 10, 110), row("SOL", 40, 10, 0, 112, { realized: "30" })])).closed[0];
  assert.equal(trip.peakUnits, 10);
  assert.equal(trip.entryPriceUsd, 109);
  const bars = [
    { t: T0, h: 101, l: 100 },
    { t: T0 + 10 * MIN, h: 105, l: 99 },
    { t: T0 + 20 * MIN, h: 110, l: 104 },
    { t: T0 + 30 * MIN, h: 113, l: 108 },
    { t: T0 + 40 * MIN, h: 112, l: 111 },
  ];
  const result = excursionOf(trip, bars, 10 * MIN);
  /* The worst it stood: one coin a dollar under its entry (−1), then ten a dollar under their average of 109 (−10). */
  assert.equal(result.maeUsd, -10, "not (99 − 109) × 10 = −100");
  /* The best: ten coins at 113 against 109. */
  assert.equal(result.mfeUsd, 40);
  assert.equal(Math.round(result.maePct * 1000), -1000, "99 against the entry of 100 that stood then: −1%, not −9.2%");
});

test("a bar that holds prices from before the entry does not widen the trade", () => {
  /* Entered at 100 inside an hour's bar whose low of 90 came before the entry; closed two bars later at 101. */
  const trip = tripsFrom(fillsOf([row("SOL", 45, 0, 1, 100), row("SOL", 150, 1, 0, 101, { realized: "1" })])).closed[0];
  const bars = [
    { t: T0, h: 100.5, l: 90 },
    { t: T0 + 60 * MIN, h: 102, l: 99.5 },
    { t: T0 + 120 * MIN, h: 130, l: 100 },
  ];
  const result = excursionOf(trip, bars, 60 * MIN);
  assert.equal(result.maeUsd, -0.5, "the hour it stood through, not the −10 of the entry's bar");
  assert.equal(result.maePct, -0.5);
  assert.equal(result.mfeUsd, 2, "nor the 130 of the bar it left in");
  /* A cut inside a bar: the bar counts as far as both positions in it would have felt it; what was taken stays taken. */
  const cut = tripsFrom(fillsOf([row("BTC", 0, 0, 10, 100), row("BTC", 70, 10, 1, 110, { realized: "90" }), row("BTC", 200, 1, 0, 50, { realized: "-50" })])).closed[0];
  const cutBars = [
    { t: T0, h: 101, l: 100 },
    { t: T0 + 60 * MIN, h: 111, l: 95 },
    { t: T0 + 120 * MIN, h: 100, l: 60 },
    { t: T0 + 180 * MIN, h: 60, l: 40 },
  ];
  const stood = excursionOf(cut, cutBars, 60 * MIN);
  assert.equal(stood.mfeUsd, 101, "at the bar's 111 it stood at +110 before the cut or +101 after it: +101 is what both prove, never +110");
  assert.equal(stood.maeUsd, 0, "ninety taken, one coin left: at 60 the trade still stood at +50, and it closed at +40");
});

test("the table to keep: plain numbers, the person's note quoted, no formula started", () => {
  assert.equal(csvCell(1.23456789123), "1.23456789");
  assert.equal(csvCell(-5), "-5");
  assert.equal(csvCell('a "b", c'), '"a ""b"", c"');
  assert.equal(csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.equal(csvCell(null), "");
  const head = { opened: "Opened", closed: "Closed", market: "Market", side: "Side", size: "Size", entry: "Entry", exit: "Exit", gross: "Result before fees", fees: "Fees", funding: "Funding", net: "Result", returnPct: "Return %", stop: "Stop", note: "Note", labels: "Labels" };
  const text = tripsCsv(five(), head, { long: "Long", short: "Short", stop: { fired: "Fired", set: "Set", none: "None", unknown: "—" } }, (trip) => ({ note: trip.netUsd > 20 ? "plan, kept" : "", labels: ["#a", "#b"] }));
  const lines = text.trim().split("\r\n");
  assert.equal(lines.length, 6);
  assert.equal(lines[0].startsWith("Opened,Closed,Market"), true);
  assert.match(lines[1], /^2026-11-30T09:00:00.000Z,2026-11-30T09:30:00.000Z,SOL,Long,1,100,130,30,1,0,29,29,—,"plan, kept",#a #b$/);
});

test("the read goes page by page: fills first, then funding and orders back past the oldest fill; older goes on from the cursor", async () => {
  const fills = Array.from({ length: 5 }, (_, i) => ({ id: `t${i}`, at: 1000 - i * 100 }));
  const funding = Array.from({ length: 6 }, (_, i) => ({ at: 1000 - i * 100, symbol: "SOL", amountUsd: i }));
  const asked = [];
  const pageOf = (rows, cursor, size) => {
    const start = cursor ? Number(cursor) : 0;
    const next = start + size < rows.length ? String(start + size) : null;
    return { ok: true, rows: rows.slice(start, start + size), next };
  };
  const read = async (kind, cursor) => {
    asked.push(`${kind}:${cursor ?? "-"}`);
    if (kind === "trades") return pageOf(fills, cursor, 2);
    if (kind === "funding") return pageOf(funding, cursor, 2);
    return { ok: true, rows: [], next: null };
  };
  const first = await readJournal(read, EMPTY_HISTORY, 2);
  assert.equal(first.ok, true);
  assert.deepEqual(
    first.history.trades.map((one) => one.id),
    ["t0", "t1", "t2", "t3"],
  );
  assert.equal(first.history.more, true);
  assert.equal(first.history.cursors.trades, "4");
  /* The funding stops once it reached past the oldest fill read (700): 1000…500. */
  assert.equal(first.history.funding.length, 6);
  assert.equal(first.history.ordersFrom, Number.NEGATIVE_INFINITY, "the order history read to its start reaches every trade");
  const more = await readJournal(read, first.history, 2);
  assert.equal(more.ok, true);
  assert.deepEqual(
    more.history.trades.map((one) => one.id),
    ["t0", "t1", "t2", "t3", "t4"],
  );
  assert.equal(more.history.more, false);
  assert.deepEqual(asked.slice(0, 2), ["trades:-", "trades:2"]);
  const failed = await readJournal(async () => ({ ok: false, limited: true }));
  assert.deepEqual([failed.ok, failed.limited], [false, true]);
  /* What is whole: nothing before the oldest fill read while older fills remain; everything once they are read. */
  assert.deepEqual([first.history.oldestAt, first.history.from, first.history.fundingFrom], [700, 700, Number.NEGATIVE_INFINITY]);
  assert.equal(covers(first.history, 700), true);
  assert.equal(covers(first.history, 600), false, "a period that starts before the oldest fill read is not covered");
  assert.equal(covers(first.history, null), false, "«all» is covered only by the whole history");
  assert.deepEqual([more.history.from, covers(more.history, null)], [Number.NEGATIVE_INFINITY, true]);
});

/* A history of `count` rows a hundred apart, newest first from 100 000 down, served `size` a page. */
function served(count, size, make) {
  const rows = Array.from({ length: count }, (_, i) => make(100_000 - i * 100, i));
  return (cursor) => {
    const start = cursor ? Number(cursor) : 0;
    return { ok: true, rows: rows.slice(start, start + size), next: start + size < rows.length ? String(start + size) : null };
  };
}

test("the read goes on until the period is covered, and no further; the person leaving stops it", async () => {
  const fills = served(40, 5, (at, i) => ({ id: `t${i}`, at }));
  const asked = [];
  const read = async (kind, cursor) => {
    asked.push(`${kind}:${cursor ?? "-"}`);
    return kind === "trades" ? fills(cursor) : { ok: true, rows: [], next: null };
  };
  /* The period starts at 98 950: the third page (rows down to 98 600) reaches it — the fourth is never asked for. */
  const go = await readJournal(read, EMPTY_HISTORY, 10, { until: 98_950 });
  assert.equal(go.history.trades.length, 15);
  assert.deepEqual(asked.filter((one) => one.startsWith("trades")), ["trades:-", "trades:5", "trades:10"]);
  assert.deepEqual([go.history.more, go.history.from, covers(go.history, 98_950)], [true, 98_600, true]);
  /* Covered already: a go toward the same period asks for no fill. */
  asked.length = 0;
  const again = await readJournal(read, go.history, 10, { until: 98_950 });
  assert.deepEqual(asked, []);
  assert.equal(again.history.trades.length, 15);
  /* A longer period, bounded by the pages of one go: it stops short and says from when it is whole. */
  const longer = await readJournal(read, go.history, 2, { until: 90_000 });
  assert.equal(longer.history.trades.length, 25);
  assert.deepEqual([longer.history.from, covers(longer.history, 90_000)], [97_600, false]);
  /* The person left: nothing more is asked, and what was read stands. */
  asked.length = 0;
  let pagesLeft = 1;
  const left = await readJournal(read, longer.history, 10, { until: null, alive: () => pagesLeft-- > 0 });
  assert.equal(left.ok, false);
  assert.equal(left.history, longer.history);
  assert.equal(asked.length, 1);
});

test("funding that stops at its ceiling of pages keeps «more» true: the trades behind it are marked, and the next go reads on", async () => {
  /* The fills fit one page (two trades, 99 900 → 60 000); the funding needs twenty-five pages to reach back to them. */
  const fills = [
    { id: "b2", at: 99_900, symbol: "SOL", side: "buy", sizeUnits: 1, priceUsd: 99, feeUsd: 0, realizedPnlUsd: 1, liquidity: "taker", kind: "market", signature: null, positionBefore: -1, positionAfter: 0 },
    { id: "b1", at: 99_000, symbol: "SOL", side: "sell", sizeUnits: 1, priceUsd: 100, feeUsd: 0, realizedPnlUsd: 0, liquidity: "taker", kind: "market", signature: null, positionBefore: 0, positionAfter: -1 },
    { id: "a2", at: 80_000, symbol: "SOL", side: "buy", sizeUnits: 1, priceUsd: 99, feeUsd: 0, realizedPnlUsd: 1, liquidity: "taker", kind: "market", signature: null, positionBefore: -1, positionAfter: 0 },
    { id: "a1", at: 60_000, symbol: "SOL", side: "sell", sizeUnits: 1, priceUsd: 100, feeUsd: 0, realizedPnlUsd: 0, liquidity: "taker", kind: "market", signature: null, positionBefore: 0, positionAfter: -1 },
  ];
  /* A settlement every 100 from 100 000 down to 60 100: −1 each, sixteen a page. */
  const funding = served(400, 16, (at) => ({ at, symbol: "SOL", amountUsd: -1, ratePercent: null, positionUnits: -1, side: "Short", subaccount: 0 }));
  let fundingPages = 0;
  const read = async (kind, cursor) => {
    if (kind === "trades") return { ok: true, rows: fills, next: null };
    if (kind === "orders") return { ok: true, rows: [], next: null };
    fundingPages += 1;
    return funding(cursor);
  };
  const first = await readJournal(read);
  assert.equal(fundingPages, 20, "the ceiling of one go");
  assert.equal(first.history.cursors.trades, null, "every fill is read");
  assert.equal(first.history.more, true, "and still there is more: the funding has not reached the oldest fill");
  /* 320 settlements read: 100 000 … 68 100. */
  assert.deepEqual([first.history.fundingFrom, first.history.from], [68_100, 68_100]);
  assert.equal(covers(first.history, 70_000), true);
  assert.equal(covers(first.history, 60_000), false);
  const trips = tripsFrom(first.history.trades, first.history.funding, null, first.history.fundingFrom).closed;
  /* The old trade (60 000 → 80 000) shows −120 of the −200 it paid: it says so. The new one is whole. */
  assert.deepEqual(trips.map((trip) => [trip.id, trip.fundingUsd, trip.fundingPartial]), [["a1", -120, true], ["b1", -9, false]]);
  const next = await readJournal(read, first.history);
  assert.equal(fundingPages, 25, "the next go carries the funding on from its cursor");
  assert.deepEqual([next.history.more, next.history.from, next.history.fundingFrom], [false, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY]);
  const whole = tripsFrom(next.history.trades, next.history.funding, null, next.history.fundingFrom).closed;
  assert.deepEqual(whole.map((trip) => [trip.fundingUsd, trip.fundingPartial]), [[-200, false], [-9, false]]);
});

test("a history of two hundred thousand rows is read without a spread of them", async () => {
  const fills = served(200_000, 50_000, (at, i) => ({ id: `t${i}`, at: at - i }));
  const outcome = await readJournal(async (kind, cursor) => (kind === "trades" ? fills(cursor) : { ok: true, rows: [], next: null }), EMPTY_HISTORY, 4);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.history.trades.length, 200_000);
  assert.equal(outcome.history.oldestAt, 100_000 - 199_999 * 100 - 199_999);
});

test("Phoenix's own row shape, as read live on 01.12.2026, builds its trade", () => {
  /* Two fills of one wallet on BTC (trimmed to the fields read): 0.01 BTC long opened and closed fifteen dollars up. */
  const live = {
    data: [
      { marketSymbol: "BTC", subaccountIndex: 0, fillId: "b", signature: "S2", timestamp: "2026-09-24T02:10:00Z", instructionType: "PlaceMarketOrder", baseLotsBefore: "0.01", baseLotsAfter: "0", baseLotsDelta: "-0.01", price: "83876", realizedPnl: "0.15", fees: "0.293566", liquidity: "taker", tradeType: "market" },
      { marketSymbol: "BTC", subaccountIndex: 0, fillId: "a", signature: "S1", timestamp: "2026-09-24T02:08:54Z", instructionType: "PlaceMarketOrder", baseLotsBefore: "0", baseLotsAfter: "0.01", baseLotsDelta: "0.01", price: "83861", realizedPnl: "0", fees: "0.293514", liquidity: "taker", tradeType: "market" },
    ],
    hasMore: false,
  };
  const trades = tradesFrom(live, "W", null, 0).trades;
  assert.deepEqual(
    oldestFirst(trades).map((one) => one.id),
    ["a", "b"],
  );
  const { closed } = tripsFrom(trades);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].peakUnits, 0.01);
  assert.equal(closed[0].grossUsd, 0.15);
  assert.equal(Math.round(closed[0].netUsd * 1e6), Math.round((0.15 - 0.293514 - 0.293566) * 1e6));
});
