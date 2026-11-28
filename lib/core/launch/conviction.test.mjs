/**
 * «Conviction Pool»: the terms, the schedule and the ladder's ticks — pure, no network.
 */

import assert from "node:assert/strict";
import test from "node:test";

const { CONVICTION_TERMS, ConvictionRefusal, convictionLine, convictionPlan, convictionSchedule, convictionVestingRequest, convictionPriceWords, rawPriceOfTick } = await import("./conviction.ts");
const { vestingTermsOf, releasedBpsAt, vestingEndOf } = await import("../venues/meteora-dlmm-pro/vesting.ts");

const DAY = 86_400;

test("the terms settled on 27.11: X ×1.25 · ×2 · ×5 (×1.25), a lock of 3 · 6 · 12 months (6), the top ×4 of X, Bid-Ask, up to 45 ranges", () => {
  assert.deepEqual([...CONVICTION_TERMS.x], [1.25, 2, 5]);
  assert.equal(CONVICTION_TERMS.defaultX, 1.25);
  assert.deepEqual([...CONVICTION_TERMS.lockMonths], [3, 6, 12]);
  assert.equal(CONVICTION_TERMS.defaultLockMonths, 6);
  assert.equal(CONVICTION_TERMS.topMultiple, 4);
  assert.equal(CONVICTION_TERMS.strategy, "bidAsk");
  assert.equal(CONVICTION_TERMS.maxRanges, 45);
});

test("each lock: a cliff, then equal parts every 30 days, every share adding up to 10 000 and passing the program's checks", () => {
  const expected = { 3: [30, 2, 90], 6: [90, 3, 180], 12: [180, 6, 360] };
  for (const [months, [cliffDays, parts, totalDays]] of Object.entries(expected)) {
    const schedule = convictionSchedule(Number(months));
    assert.equal(schedule.cliffSeconds, cliffDays * DAY, `${months}: cliff`);
    assert.equal(schedule.periods, parts);
    assert.equal(schedule.periodSeconds, 30 * DAY);
    assert.equal(schedule.totalSeconds, totalDays * DAY);
    assert.equal(schedule.cliffUnlockBps + schedule.bpsPerPeriod * schedule.periods, 10_000);
    assert.ok(schedule.cliffUnlockBps < schedule.periods, "only the remainder at the cliff");
    const lockAt = 1_800_000_000;
    const terms = vestingTermsOf(convictionVestingRequest(schedule, lockAt), { unit: "timestamp", now: BigInt(lockAt) });
    const account = { cliffPoint: terms.cliffPoint, cliffUnlockBps: terms.cliffUnlockBps, bpsPerPeriod: terms.bpsPerPeriod, periodFrequency: terms.periodFrequency, numberOfPeriod: terms.numberOfPeriod };
    assert.equal(releasedBpsAt(account, BigInt(lockAt + schedule.cliffSeconds - 1)), 0, "nothing before the cliff");
    assert.equal(releasedBpsAt(account, BigInt(lockAt + schedule.totalSeconds)), 10_000, "everything at the end");
    assert.equal(Number(vestingEndOf(account)), lockAt + schedule.totalSeconds);
  }
  assert.throws(() => convictionSchedule(4), ConvictionRefusal);
});

test("the ladder: every range above ×X of the price, the top about ×4 of X, on the pool's spacing", () => {
  for (const x of [1.25, 2, 5]) {
    const plan = convictionPlan({ priceNow: 0.000075, x, lockMonths: 6, amountRaw: "50000000000000", decimals: 6, pairDecimals: 6, binStepBps: 128 });
    assert.ok(plan.minTickId % 128 === 0);
    assert.ok(plan.maxTickId % 128 === 0);
    assert.ok(plan.minTickId > plan.currentTickId);
    assert.ok(plan.floorPrice >= 0.000075 * x, `${x}: the floor ${plan.floorPrice} is at or above ×X`);
    assert.ok(plan.floorPrice < 0.000075 * x * 1.0129 * 1.0001, "and within one step of it");
    assert.ok(plan.topPrice >= 0.000075 * x * 4 * 0.99 && plan.topPrice <= 0.000075 * x * 4 * 1.03, `${x}: the top ${plan.topPrice} is about ×4 of X`);
    assert.equal(plan.maxRanges, 20);
    assert.equal(plan.strategy, "bidAsk");
  }
});

test("the plan refuses what the program or the person would not take", () => {
  const base = { priceNow: 0.0001, x: 1.25, lockMonths: 6, amountRaw: "1", decimals: 6, binStepBps: 100 };
  assert.throws(() => convictionPlan({ ...base, x: 3 }), /×1\.25, ×2 or ×5/);
  assert.throws(() => convictionPlan({ ...base, lockMonths: 1 }), /3, 6 or 12/);
  assert.throws(() => convictionPlan({ ...base, amountRaw: "0" }), (error) => error.code === "NO_COINS");
  assert.throws(() => convictionPlan({ ...base, priceNow: 0 }), (error) => error.code === "BAD_PRICE");
  assert.throws(() => convictionPlan({ ...base, ranges: 46 }), /1 to 45/);
  /* No cap on the amount: only the program's own u64. */
  assert.equal(convictionPlan({ ...base, amountRaw: "18000000000000000000" }).amountRaw, "18000000000000000000");
  assert.throws(() => convictionPlan({ ...base, amountRaw: (1n << 64n).toString() }), /more than the program takes/);
});

test("the one line before the signature: the floor, the lock's end, the rent back when closed and the network", () => {
  const line = convictionLine({ floorPrice: 0.00009412, dollar: true, endsAt: new Date(Date.UTC(2027, 5, 18)), rentLamports: 31_303_000, feeLamports: 15_000 });
  assert.equal(line, "Sells only above $0.00009412 · locked until 18 Jun 2027 · rent 0.0313 SOL (back when closed) + network 0.000015 SOL");
  assert.equal(convictionPriceWords(1.2346, true), "$1.235");
  assert.ok(Math.abs(rawPriceOfTick(10_000) - Math.E ** (10_000 * Math.log(1.0001))) < 1e-9);
});
