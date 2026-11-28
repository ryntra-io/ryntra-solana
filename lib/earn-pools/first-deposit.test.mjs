// The first deposit of a pool whose price stands away from the market's: the bound, the verdict, the jump.
import assert from "node:assert/strict";
import test from "node:test";

const { DRIFT_FLOOR_PCT, DRIFT_STEPS, binsFirstDeposit, driftFloorPct, farFrom, firstDeposit, priceDrift, stepsOfPct, swapJumpPct } = await import("./first-deposit.ts");
const { FIRST_DEPOSIT_READ_MS, dlmmFirstDepositHold } = await import("./first-deposit.server.ts");

test("the bound: two of the pool's steps, or one per cent, whichever is wider", () => {
  assert.deepEqual([DRIFT_STEPS, DRIFT_FLOOR_PCT], [2, 1]);
  assert.equal(driftFloorPct(1), 1, "1-bp steps: the market's breathing is not a gap");
  assert.equal(driftFloorPct(10), 1, "10-bp steps: two steps are 0.2 %, under the floor");
  assert.ok(Math.abs(driftFloorPct(100) - 2.01) < 1e-9, "1 % steps: two steps compounded");
  assert.ok(Math.abs(driftFloorPct(250) - 5.0625) < 1e-9);
  assert.equal(driftFloorPct(0), 1);
  assert.equal(driftFloorPct(Number.NaN), 1);
});

test("the pool of the finding: SOL · USDC at 68.23 while the market says 71.5 — far, and held while nothing is at its price", () => {
  const stepBps = (Math.pow(1.0001, 10) - 1) * 10_000;
  const drift = priceDrift(68.23, 71.5, stepBps);
  assert.ok(drift && drift.far, JSON.stringify(drift));
  assert.ok(Math.abs(drift.gapPct - -4.5734) < 0.001, `${drift.gapPct}`);
  assert.ok(Math.abs(drift.steps - -46.8) < 0.1, `${drift.steps} steps`);
  assert.equal(drift.marketPrice, 71.5);
  assert.equal(firstDeposit(drift, true), "held", "nothing at its price: no deposit");
  assert.equal(firstDeposit(drift, false), "warn", "liquidity at its price: the line, the deposit stays open");
});

test("the bound is the same either side of the market: steps are counted, not per cents above", () => {
  /* A 1 % step: two steps over the market are +2.01 %, two steps under it −1.97 %. Both stand at the bound, not past it. */
  assert.ok(Math.abs(stepsOfPct(2.01, 100) - 2) < 1e-9 && Math.abs(stepsOfPct(-1.97039, 100) + 2) < 1e-3);
  assert.equal(farFrom(2.01, 100), false);
  assert.equal(farFrom(-1.97039, 100), false, "two steps under the market is no farther than two over it");
  /* −2 % is past two steps down (−2.03): a floor in per cents above the market (2.01 %) let it through. */
  assert.equal(farFrom(-2, 100), true);
  assert.equal(farFrom(-2.1, 100), true);
  assert.equal(farFrom(2.1, 100), true);
  assert.equal(farFrom(-0.9, 1), false, "under one per cent nothing is far, whatever the steps");
  assert.equal(farFrom(-1.1, 1), true);
  assert.equal(stepsOfPct(-100, 10), null);
  assert.equal(stepsOfPct(5, 0), null);
});

test("near the market nothing is said; a market not read says nothing either", () => {
  assert.equal(priceDrift(71.3, 71.5, 10).far, false);
  assert.equal(firstDeposit(priceDrift(71.3, 71.5, 10), true), "open");
  assert.equal(priceDrift(101, 100, 100).far, false, "one step off on a 1 % pool is its rounding");
  assert.equal(priceDrift(103, 100, 100).far, true);
  assert.equal(priceDrift(100, null, 10), null);
  assert.equal(priceDrift(100, 0, 10), null);
  assert.equal(priceDrift(0, 100, 10), null);
  assert.equal(priceDrift(100, 100, 0), null, "no step, no steps to count");
  assert.equal(firstDeposit(null, true), "open", "an unread market holds nothing back");
  assert.ok(priceDrift(110, 100, 100).gapPct > 0, "positive — the pool is dearer");
});

test("an opening's own swap: how far it moves the price", () => {
  assert.ok(Math.abs(swapJumpPct(0.0035964, 0.0046708) - 29.87) < 0.01, "the stand's pool with liquidity far away: 0.1 SOL moved it 30 %");
  assert.ok(Math.abs(swapJumpPct(68.16, 45.717) - -32.93) < 0.01, "signed: a move down is negative");
  assert.equal(swapJumpPct(150, 150), 0);
  assert.equal(swapJumpPct(0, 1), null);
  assert.equal(swapJumpPct(1, Number.POSITIVE_INFINITY), null);
});

test("by the bins' answer: the gap from the market's price, and whether the price's own step holds anything", () => {
  const bins = (x, y) => [
    { offset: -1, x: "0", y: "5" },
    { offset: 0, x, y },
    { offset: 1, x: "5", y: "0" },
  ];
  const held = binsFirstDeposit({ price: 68.23, stepBps: 10, market: { price: 71.5 }, bins: bins("0", "0") });
  assert.deepEqual([held.verdict, held.empty, held.drift.far], ["held", true, true]);
  assert.equal(binsFirstDeposit({ price: 68.23, stepBps: 10, market: { price: 71.5 }, bins: bins("1", "0") }).verdict, "warn");
  assert.equal(binsFirstDeposit({ price: 71.4, stepBps: 10, market: { price: 71.5 }, bins: bins("0", "0") }).verdict, "open");
  assert.equal(binsFirstDeposit({ price: 68.23, stepBps: 10, market: { price: null }, bins: bins("0", "0") }), null);
});

/* ------------------------------------------------------------------ the doors of new money into a DLMM pool */

const binsAt = (price, market, x = "0", y = "0") => ({ ok: true, value: { price, stepBps: 10, market: { price: market }, bins: [{ offset: -1, x: "0", y: "9" }, { offset: 0, x, y }, { offset: 1, x: "9", y: "0" }] } });

test("a door's check: nothing on the active bin and far — PIER_PRICE_STALE with the gap said; anything else says nothing", async () => {
  const held = await dlmmFirstDepositHold("Pool", { read: async () => binsAt(68.23, 71.5) });
  assert.equal(held.code, "PIER_PRICE_STALE");
  assert.match(held.message, /4\.57 % below the market's and nothing is on its active bin/u);
  assert.ok(held.gapPct < -4.5 && held.steps < -40);
  assert.match((await dlmmFirstDepositHold("Pool", { read: async () => binsAt(75, 71.5) })).message, /above the market's/u);
  assert.equal(await dlmmFirstDepositHold("Pool", { read: async () => binsAt(68.23, 71.5, "1", "0") }), null, "liquidity on the active bin: the ticket's line, not a hold");
  assert.equal(await dlmmFirstDepositHold("Pool", { read: async () => binsAt(71.4, 71.5) }), null);
  assert.equal(await dlmmFirstDepositHold("Pool", { read: async () => binsAt(68.23, null) }), null, "no market read: nothing held");
  assert.equal(await dlmmFirstDepositHold("Pool", { read: async () => ({ ok: false }) }), null);
  assert.equal(await dlmmFirstDepositHold("Pool", { read: async () => { throw new Error("down"); } }), null);
});

test("a door's check keeps the door's time: a read later than its deadline says nothing", async () => {
  assert.ok(FIRST_DEPOSIT_READ_MS <= 6_000, "beside a 4 s record read, inside a 30 s door");
  const started = Date.now();
  const late = await dlmmFirstDepositHold("Pool", { ms: 50, read: () => new Promise((resolve) => setTimeout(() => resolve(binsAt(68.23, 71.5)), 2_000)) });
  assert.equal(late, null);
  assert.ok(Date.now() - started < 1_000, `${Date.now() - started} ms`);
});

test("every door of new money into a DLMM pool asks the check before the engine's Review: the add, the Zap (the ticket and the autopilot), a stock's pool", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const doors = [
    ["app/api/city/earn/piers/review/route.ts", "reviewLiquidityAction(door.body)"],
    ["app/api/city/earn/piers/zap/route.ts", "reviewZapAction(door.body)"],
    ["app/api/city/earn/dlmm-stocks/review/route.ts", "reviewDlmmStockAction(door.body)"],
  ];
  for (const [file, review] of doors) {
    const source = read(file);
    const asked = source.indexOf("dlmmFirstDepositHold(input.request.pool)");
    const refused = source.search(/if \(held\) return liquidityFailure\(409, held\.code, held\.message/u);
    assert.ok(asked > 0 && refused > asked, `${file}: the check is asked and its hold refuses`);
    assert.ok(refused < source.indexOf(review), `${file}: before the engine's Review`);
  }
  /* The Zap asks only for new money: «Take the rest» is never held. */
  assert.match(read("app/api/city/earn/piers/zap/route.ts"), /input\.action === 'zap_in' \? dlmmFirstDepositHold/u);
  /* The ticket and the autopilot reach the pool through the Zap's door. */
  assert.match(read("city/lib/earn/pier-engine.ts"), /\/api\/city\/earn\/piers\/zap/u);
  assert.match(read("city/lib/pilot/sign.ts"), /\/api\/city\/earn\/piers\/zap/u);
});
