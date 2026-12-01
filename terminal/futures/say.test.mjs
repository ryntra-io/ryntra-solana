import assert from "node:assert/strict";
import test from "node:test";

import { legsFor, readPerp, sizeFor } from "./say.ts";

/* A perpetual said to the agent's line: the side, the market, the leverage and the money put in, in both
   languages; anything else is no perpetual's. */

test("the registry's own sentences", () => {
  assert.deepEqual(readPerp("лонг SOL 5x на 50"), { side: "long", symbol: "SOL", leverage: 5, usd: "50" });
  assert.deepEqual(readPerp("шорт BTC на 100 з плечем 3"), { side: "short", symbol: "BTC", leverage: 3, usd: "100" });
});

test("English and Ukrainian, the words people use", () => {
  assert.deepEqual(readPerp("long SOL 10x with $25"), { side: "long", symbol: "SOL", leverage: 10, usd: "25" });
  assert.deepEqual(readPerp("short eth x3 for 100 usdc"), { side: "short", symbol: "ETH", leverage: 3, usd: "100" });
  assert.deepEqual(readPerp("Open a long on BTC, leverage 20, $50"), { side: "long", symbol: "BTC", leverage: 20, usd: "50" });
  assert.deepEqual(readPerp("відкрий лонг по солу на 200 доларів"), { side: "long", symbol: "SOL", leverage: null, usd: "200" });
  assert.deepEqual(readPerp("шорт біток 5х на 40 баксів"), { side: "short", symbol: "BTC", leverage: 5, usd: "40" });
  assert.deepEqual(readPerp("лонгани ефір з плечем 2"), { side: "long", symbol: "ETH", leverage: 2, usd: null });
  assert.deepEqual(readPerp("лонг SOL"), { side: "long", symbol: "SOL", leverage: null, usd: null });
  assert.deepEqual(readPerp("short JUP ×4 на 12,5"), { side: "short", symbol: "JUP", leverage: 4, usd: "12.5" });
  assert.deepEqual(readPerp("$75 short on SOL at 3x"), { side: "short", symbol: "SOL", leverage: 3, usd: "75" });
});

test("a market the line does not know is a trade only with a number", () => {
  assert.deepEqual(readPerp("short FARTCOIN 3x"), { side: "short", symbol: "FARTCOIN", leverage: 3, usd: null });
  assert.equal(readPerp("short story"), null);
  assert.equal(readPerp("long time no see"), null);
});

test("no perpetual: questions, «how long», no side, no market", () => {
  assert.equal(readPerp("how long SOL takes to settle"), null);
  assert.equal(readPerp("лонг чи шорт SOL?"), null);
  assert.equal(readPerp("buy SOL for 50"), null);
  assert.equal(readPerp("лонг 5x на 50"), null);
  assert.equal(readPerp(""), null);
});

test("the position's dollars: the money put in times the leverage the ticket stands at", () => {
  assert.equal(sizeFor({ usd: "50" }, 5), "250");
  assert.equal(sizeFor({ usd: "12.5" }, 3), "37.5");
  assert.equal(sizeFor({ usd: "10.01" }, 3), "30.03");
  assert.equal(sizeFor({ usd: "100" }, 1), "100");
  assert.equal(sizeFor({ usd: null }, 5), null);
});

test("a stop and a take said as a move from the price fill the ticket's TP/SL — the person signs", () => {
  assert.deepEqual(readPerp("лонг SOL на 100 USDC з плечем 3, стоп −5 %"), { side: "long", symbol: "SOL", leverage: 3, usd: "100", stopPercent: 5 });
  assert.deepEqual(readPerp("long SOL 3x with $100, stop -5%, tp 10%"), { side: "long", symbol: "SOL", leverage: 3, usd: "100", stopPercent: 5, takePercent: 10 });
  assert.deepEqual(readPerp("шорт біток на 50 плече 2 стоп-лос 3,5% тейк +8 %"), { side: "short", symbol: "BTC", leverage: 2, usd: "50", stopPercent: 3.5, takePercent: 8 });
  assert.deepEqual(readPerp("лонг ефір 5x на 20 стоп 4 відсотки"), { side: "long", symbol: "ETH", leverage: 5, usd: "20", stopPercent: 4 });
  // The stop's per cent is never the money: «на 100», not «5».
  assert.equal(readPerp("лонг SOL стоп 5% на 100").usd, "100");
  // A long's stop under the mark and its take above; a short's the other way.
  assert.deepEqual(legsFor({ side: "long", stopPercent: 5, takePercent: 10 }, 200), { sl: 190, tp: 220.00000000000003 });
  assert.deepEqual(legsFor({ side: "short", stopPercent: 5 }, 200), { sl: 210, tp: null });
  assert.deepEqual(legsFor({ side: "long", stopPercent: 5 }, null), { sl: null, tp: null }, "no mark, no price");
});
