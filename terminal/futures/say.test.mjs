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

test("scale ladder sentences in Ukrainian and English prefill the Scale tab", () => {
  const uk = readPerp("сходинки лонг SOL від 140 до 148 на 500 5 ордерів");
  assert.ok(uk && uk.scale);
  assert.equal(uk.side, "long");
  assert.equal(uk.symbol, "SOL");
  assert.equal(uk.usd, "500");
  assert.equal(uk.scale.from, "140");
  assert.equal(uk.scale.to, "148");
  assert.equal(uk.scale.count, 5);
  assert.equal(uk.scale.reduceOnly, false);

  const en = readPerp("scale short BTC 92000 to 96000 for $1000 8 orders");
  assert.ok(en && en.scale);
  assert.equal(en.side, "short");
  assert.equal(en.symbol, "BTC");
  assert.equal(en.usd, "1000");
  assert.equal(en.scale.from, "92000");
  assert.equal(en.scale.to, "96000");
  assert.equal(en.scale.count, 8);

  /* Regression tests: range numbers must never eat following counts/amounts, and «scale out» must set reduceOnly on SOL. */
  const dash = readPerp("scale long SOL 140-148 5 orders for $500");
  assert.ok(dash && dash.scale);
  assert.equal(dash.scale.from, "140");
  assert.equal(dash.scale.to, "148");
  assert.equal(dash.scale.count, 5);
  assert.equal(dash.usd, "500");

  const ukSpace = readPerp("сходинки лонг SOL від 140 до 148 5 ордерів на 500");
  assert.ok(ukSpace && ukSpace.scale);
  assert.equal(ukSpace.scale.from, "140");
  assert.equal(ukSpace.scale.to, "148");
  assert.equal(ukSpace.scale.count, 5);
  assert.equal(ukSpace.usd, "500");

  const scaleOut = readPerp("scale out long SOL 152 to 160 for $500 5 orders");
  assert.ok(scaleOut && scaleOut.scale);
  assert.equal(scaleOut.symbol, "SOL");
  assert.equal(scaleOut.scale.reduceOnly, true);
  assert.equal(scaleOut.scale.from, "152");
  assert.equal(scaleOut.scale.to, "160");

  const between = readPerp("scale long SOL between 140 and 148");
  assert.ok(between && between.scale);
  assert.equal(between.scale.from, "140");
  assert.equal(between.scale.to, "148");

  /* Round 2 regressions: Ukrainian genitive plural «сходинок», conjunction «на 500 і 5 ордерів», counts up to 100. */
  const ukGenitive = readPerp("лонг SOL 5 сходинок від 140 до 148 на 500");
  assert.ok(ukGenitive && ukGenitive.scale);
  assert.equal(ukGenitive.symbol, "SOL");
  assert.equal(ukGenitive.scale.count, 5);
  assert.equal(ukGenitive.scale.from, "140");
  assert.equal(ukGenitive.scale.to, "148");
  assert.equal(ukGenitive.usd, "500");

  const ukConj = readPerp("сходинки лонг SOL від 140 до 148 на 500 і 5 ордерів");
  assert.ok(ukConj && ukConj.scale);
  assert.equal(ukConj.scale.from, "140");
  assert.equal(ukConj.scale.to, "148");
  assert.equal(ukConj.scale.count, 5);
  assert.equal(ukConj.usd, "500");

  const highCount = readPerp("scale long SOL 140 to 148 80 orders for $800");
  assert.ok(highCount && highCount.scale);
  assert.equal(highCount.scale.count, 80);
  assert.equal(highCount.usd, "800");
});

test("a floor said: «з підлогою», «with a floor», and its line when one is named", () => {
  assert.deepEqual(readPerp("Лонг SOL з підлогою"), { side: "long", symbol: "SOL", leverage: null, usd: null, floor: { line: null } });
  assert.deepEqual(readPerp("Long SOL with a floor"), { side: "long", symbol: "SOL", leverage: null, usd: null, floor: { line: null } });
  assert.deepEqual(readPerp("лонг SOL 5x на 50 з підлогою"), { side: "long", symbol: "SOL", leverage: 5, usd: "50", floor: { line: null } });
  assert.deepEqual(readPerp("long SOL 5x with $50 with a floor"), { side: "long", symbol: "SOL", leverage: 5, usd: "50", floor: { line: null } });
  assert.deepEqual(readPerp("шорт JUP із підлогою на 20"), { side: "short", symbol: "JUP", leverage: null, usd: "20", floor: { line: null } });
  assert.deepEqual(readPerp("лонг SOL 3x на 100 підлога 58"), { side: "long", symbol: "SOL", leverage: 3, usd: "100", floor: { line: 58 } });
  assert.deepEqual(readPerp("лонг SOL з підлогою $130,5 на 100"), { side: "long", symbol: "SOL", leverage: null, usd: "100", floor: { line: 130.5 } });
  assert.deepEqual(readPerp("long SOL floor at 58 for $50 3x"), { side: "long", symbol: "SOL", leverage: 3, usd: "50", floor: { line: 58 } });
  assert.deepEqual(readPerp("short MET with a floor of $0.42"), { side: "short", symbol: "MET", leverage: null, usd: null, floor: { line: 0.42 } });
  // A number turned into a leverage is never the floor's line.
  assert.deepEqual(readPerp("long SOL with a floor 5x"), { side: "long", symbol: "SOL", leverage: 5, usd: null, floor: { line: null } });
  // The floor's word alone is no market's name; no side — no perp.
  assert.equal(readPerp("з підлогою"), null);
  assert.equal(readPerp("floor at 58"), null);
  assert.equal(readPerp("лонг з підлогою 58"), null);
});

test("a floor's line in thousands: commas and spaces between groups, «k», «к», «тис»; a point stays a point", () => {
  const line = (said) => readPerp(said)?.floor?.line;
  assert.equal(line("long BTC floor $1,000"), 1_000);
  assert.equal(line("long BTC with a floor at 43,000"), 43_000);
  assert.equal(line("long BTC floor at 43k"), 43_000);
  assert.equal(line("long BTC with a floor at $43,000.50 for 100"), 43_000.5);
  assert.equal(line("long ETH with a floor of 2.5k"), 2_500);
  assert.equal(line("лонг BTC з підлогою 43 000"), 43_000);
  assert.equal(line("лонг BTC підлога 90 000"), 90_000);
  assert.equal(line("лонг BTC підлога 43 тис"), 43_000);
  assert.equal(line("лонг BTC з підлогою 43к"), 43_000);
  assert.equal(line("long MET floor at 0.16"), 0.16);
  assert.equal(line("лонг MET підлога 0,16"), 0.16);
  assert.equal(line("лонг SOL з підлогою $130,5 на 100"), 130.5);
  // The money after the line stays the money.
  assert.deepEqual(readPerp("long BTC with a floor at 43,000 for 100 3x"), { side: "long", symbol: "BTC", leverage: 3, usd: "100", floor: { line: 43_000 } });
  assert.deepEqual(readPerp("лонг BTC підлога 43 000 на 100"), { side: "long", symbol: "BTC", leverage: null, usd: "100", floor: { line: 43_000 } });
});

test("only the floor's own words ask for one: «on the floor», «dance floor 50» ask for none", () => {
  assert.deepEqual(readPerp("long SOL on the floor"), { side: "long", symbol: "SOL", leverage: null, usd: null });
  assert.deepEqual(readPerp("long SOL dance floor 50"), { side: "long", symbol: "SOL", leverage: null, usd: null });
  assert.equal(readPerp("long SOL floor 50")?.floor, undefined);
  assert.equal(readPerp("лонг SOL підлога")?.floor, undefined);
  assert.deepEqual(readPerp("long SOL with floor")?.floor, { line: null });
  assert.deepEqual(readPerp("long SOL floor $58")?.floor, { line: 58 });
  assert.deepEqual(readPerp("long SOL a floor of $58")?.floor, { line: 58 });
  assert.deepEqual(readPerp("лонг SOL зі підлогою")?.floor, { line: null });
  assert.deepEqual(readPerp("лонг SOL підлогу 120")?.floor, { line: 120 });
});
