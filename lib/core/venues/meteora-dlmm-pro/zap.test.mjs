// The Zap opening's own arithmetic: a band of the price in ticks.
import assert from "node:assert/strict";
import test from "node:test";

const { ZAP_BAND_SHARE, ZAP_MIN_BAND_BPS, ticksOfBand, worthAt, zapFloorOf, zapPaysAt } = await import("./zap.server.ts");
const { getSqrtPriceFromTickId } = await import("@meteora-ag/dlmm-pro-sdk");
const BN = (await import("bn.js")).default;
const { goalBandBps } = await import("./goals.ts");

test("a band of the price in ticks either way — tick i is the price 1.0001^i, never less than one", () => {
  assert.equal(ticksOfBand(0), 1);
  assert.ok([99, 100].includes(ticksOfBand(100)), String(ticksOfBand(100)));
  assert.ok(ticksOfBand(500) >= 487 && ticksOfBand(500) <= 500, String(ticksOfBand(500)));
  for (const bps of [1, 20, 100, 250, 500]) assert.ok(1.0001 ** ticksOfBand(bps) <= 1 + bps / 10_000 + 1e-12 || ticksOfBand(bps) === 1, String(bps));
});

test("a Zap's band is three quarters of the way to the range's nearer edge, never past the band asked — and under 30 bps no Zap is built", () => {
  assert.equal(ZAP_MIN_BAND_BPS, 30);
  /* «Even» on the narrow width on mainnet: the range ±0.2 %, the band 15 bps — the two-transaction opening. */
  assert.ok(goalBandBps({ downBps: 20, upBps: 20 }, 100, ZAP_BAND_SHARE) < ZAP_MIN_BAND_BPS);
  /* «Even» on the medium width: ±0.65 %, the band 48 bps. */
  assert.equal(goalBandBps({ downBps: 65, upBps: 66 }, 100, ZAP_BAND_SHARE), 48);
  /* A wide range: the band asked (100) is the bound. */
  assert.equal(goalBandBps({ downBps: 400, upBps: 400 }, 100, ZAP_BAND_SHARE), 100);
});

test("the Zap's «at least» is one worth at the Review's price — anywhere in the band no landing is worth less; a coin alone may be (the review of 25.11)", () => {
  /* «Even» ±65 ticks around the price, a band of 48 bps (about 47 ticks either way), the least multiplier the program lands with. */
  const price = -26_000;
  const ranges = [{ tickLowerId: price - 65, tickUpperId: price + 65, weight: 8 }];
  const sqrtAfter = getSqrtPriceFromTickId(price);
  const multiplier = new BN("40000000000000");
  const floor = zapFloorOf({ ranges, sqrtAfter, reviewSqrt: sqrtAfter, bandBps: 48, multiplier });
  const floorWorth = worthAt(sqrtAfter, floor);
  let underX = false;
  let underY = false;
  for (let tick = price - 47; tick <= price + 47; tick += 1) {
    const lands = zapPaysAt(ranges, getSqrtPriceFromTickId(tick), multiplier);
    assert.ok(worthAt(sqrtAfter, lands) >= floorWorth, `at tick ${tick}: worth ${worthAt(sqrtAfter, lands)} under the floor ${floorWorth}`);
    if (lands.x < floor.x) underX = true;
    if (lands.y < floor.y) underY = true;
  }
  /* Told as two coins the floor would not hold: at the band's edges one coin lands far under its figure. */
  assert.ok(underX && underY, "a coin alone comes under its figure somewhere in the band");
  const top = zapPaysAt(ranges, getSqrtPriceFromTickId(price + 47), multiplier);
  const bottom = zapPaysAt(ranges, getSqrtPriceFromTickId(price - 47), multiplier);
  assert.ok(top.x * 2n < floor.x && bottom.y * 2n < floor.y, JSON.stringify({ top: [String(top.x), String(top.y)], bottom: [String(bottom.x), String(bottom.y)], floor: [String(floor.x), String(floor.y)] }));
});
