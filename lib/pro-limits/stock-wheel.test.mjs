import assert from "node:assert/strict";
import test from "node:test";

import { STOCK_EXTENSIONS } from "../privacy/stocks/ring-admits.ts";
import { planCashSecuredPut, planCoveredCall } from "./stock-wheel.ts";

const ANT_PRO_POOL = {
  pool: { tickSpacing: 64, tickId: 1_856 },
  stockSide: "x",
  spotPriceUsd: 86,
  poolFeeBps: 80, // 0.80% pool fee -> 40 bps maker -> 32 bps owner, 8 bps Ryntra referral
  quoteSymbol: "SOL",
  quoteExtensions: [],
  referral: true,
};

test("planCoveredCall builds single-sided sell ladder above spot with Meteora DLMM Pro maker bonus", () => {
  const plan = planCoveredCall({
    shares: 10,
    nearBps: 300, // +3%
    farBps: 1200, // +12%
    rungs: 5,
    spread: "even",
    market: ANT_PRO_POOL,
  });

  assert.equal(plan.strategy, "covered-call");
  assert.equal(plan.ladder.side, "ask");
  assert.equal(plan.ladder.restsIn, "x");
  assert.equal(plan.ladder.paysIn, "y");
  assert.equal(plan.rungs.length, 5);
  assert.equal(plan.ownerBonusBps, 32);
  assert.equal(plan.referralBps, 8);
  assert.ok(plan.averagePriceUsd > 86, "average sell price must be above spot");
  assert.ok(plan.totalQuoteUsd > 860);
  assert.ok(plan.ownerBonusUsd > 0);
  assert.equal(plan.privateCashflow.quoteShieldable, true);
  assert.equal(plan.privateCashflow.stockTokensPublic, true);
  assert.ok(plan.privateCashflow.shieldableUsdOnFullFill > plan.totalQuoteUsd);
});

test("planCashSecuredPut builds single-sided buy ladder below spot with further-weighted dip sizing", () => {
  const plan = planCashSecuredPut({
    quoteUsd: 1000,
    nearBps: 300, // -3%
    farBps: 1200, // -12%
    rungs: 4,
    spread: "further",
    market: ANT_PRO_POOL,
  });

  assert.equal(plan.strategy, "cash-secured-put");
  assert.equal(plan.ladder.side, "bid");
  assert.equal(plan.ladder.restsIn, "y");
  assert.equal(plan.rungs.length, 4);
  assert.ok(plan.averagePriceUsd < 86, "average discounted entry must be below spot");
  assert.ok(plan.totalShares > 1000 / 86);
  // Deeper discount rung receives higher weight under "further"
  assert.ok(plan.rungs[3].weight > plan.rungs[0].weight);
  // On cash-secured-put, filled shares stay public on-wallet; only quote maker bonus is shieldable on fill
  assert.equal(plan.privateCashflow.stockTokensPublic, true);
  assert.equal(plan.privateCashflow.shieldableUsdOnFullFill, plan.privateCashflow.makerBonusUsdOnFullFill);
});

test("wheel planner flags Earnings + Dividend Shield holds and rejects unshieldable quote extensions honestly", () => {
  const withHold = planCoveredCall({
    shares: 5,
    nearBps: 400,
    farBps: 1000,
    rungs: 3,
    market: { ...ANT_PRO_POOL, quoteExtensions: STOCK_EXTENSIONS },
    shield: {
      earnings: [
        {
          fiscalPeriodEndDate: "2026-12-31",
          reportDate: "2027-02-09",
          reportSession: "post-market",
          eps: { reported: null, estimated: 0.7, surpriseAmount: null, surprisePercent: null },
        },
      ],
      nowMs: Date.parse("2027-02-09T20:45:00.000Z"), // 15:45 ET during hold
    },
  });

  assert.ok(withHold.shield);
  assert.equal(withHold.shield.kind, "hold");
  assert.deepEqual(withHold.shield.reasons, ["earnings"]);
  assert.equal(withHold.privateCashflow.quoteShieldable, false);
  assert.equal(withHold.privateCashflow.shieldableUsdOnFullFill, 0);
});
