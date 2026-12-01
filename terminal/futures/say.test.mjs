import assert from "node:assert/strict";
import test from "node:test";

import { readPerp, sizeFor } from "./say.ts";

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
