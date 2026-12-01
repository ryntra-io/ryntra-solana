/**
 * Stock Wheel («Дохід поверх акції» Covered Call & «Заробляй на знижці» Cash-Secured Put) planner on Meteora DLMM Pro.
 *
 * Composes directly on top of Ryntra's existing primitives:
 * - **Meteora DLMM Pro Limit-Order Ladders** (`lib/core/venues/meteora-dlmm-pro/ladder.ts`): up to 25 single-sided
 *   exact-tick rungs earning the maker fee share (50 % of pool fee; 40 % net to owner after Ryntra's 20 % order
 *   referral, D-M3) with zero slippage and zero options liquidation risk;
 * - **Sunrise Earnings & Dividend Shield** (`lib/core/venues/sunrise/guards.ts`): checks scheduled earnings releases,
 *   announced Sunrise dividends, and on-chain Token-2022 `ScaledUiAmount` steps before placing a ladder;
 * - **Helius Privacy Rings Cashflow Projection** (`lib/privacy/stocks/ring-admits.ts`): computes USDC/SOL proceeds and
 *   maker bonus eligible for shielding into a Helius Private Balance upon fill/cancel, while honestly stating that the
 *   tokenized stock itself remains transparent on-wallet.
 *
 * Pure: no I/O, no clock, no SDK. Produces an exact `LadderIntent` + `LadderPlan` ready for `lib/pro-limits`.
 */

import type { StockStep } from "../../city/lib/earn/stock-pier-hours.ts";
import {
  ladderPlanOf,
  makerShareOf,
  type LadderIntent,
  type LadderPlan,
  type LadderPool,
} from "../core/venues/meteora-dlmm-pro/ladder.ts";
import { stockShieldOf, type StockShieldVerdict } from "../core/venues/sunrise/guards.ts";
import type { SunriseDividend, SunriseEarning } from "../core/venues/sunrise/types.ts";
import { ringAdmits, type ExtensionName } from "../privacy/stocks/ring-admits.ts";

export type WheelStrategy = "covered-call" | "cash-secured-put";

export type WheelPoolContext = Readonly<{
  pool: LadderPool;
  /** Which side of the DLMM Pro pool the tokenized stock is on (`x` or `y`). */
  stockSide: "x" | "y";
  /** Spot price of one share in USD (or quote currency) for clear user-facing estimates. */
  spotPriceUsd: number;
  /** Pool total trading fee right now, in basis points (e.g. `80` for 0.80 % on ANT/SOL). */
  poolFeeBps: number;
  /** Quote coin symbol (e.g. `"USDC"` or `"SOL"`). */
  quoteSymbol: string;
  /** Quote coin Token-2022 extensions (empty for native SOL / classic SPL USDC) to verify Privacy Ring admission. */
  quoteExtensions?: readonly ExtensionName[];
  /** Whether Ryntra's 20 % order-bonus referral (D-M3) applies. Defaults to true. */
  referral?: boolean;
}>;

export type WheelShieldInput = Readonly<{
  earnings?: readonly SunriseEarning[] | null;
  dividends?: readonly SunriseDividend[] | null;
  step?: StockStep | null;
  nowMs: number;
}>;

export type CoveredCallInput = Readonly<{
  /** Number of shares (scaled UI units) the person allocates to the upside sell ladder. */
  shares: number;
  /** Nearest upside sell rung above spot, basis points (e.g. `300` = +3 %). */
  nearBps: number;
  /** Farthest upside sell rung above spot, basis points (e.g. `1200` = +12 %). */
  farBps: number;
  /** Number of price rungs (1..25). */
  rungs?: number;
  /** Distribution across rungs: `"even"` or `"further"` (more shares sold at higher prices). */
  spread?: "even" | "further";
  corridorBps?: number | null;
  market: WheelPoolContext;
  shield?: WheelShieldInput;
}>;

export type CashSecuredPutInput = Readonly<{
  /** USD value of quote coin (USDC or SOL) allocated to the downside buy-the-dip ladder. */
  quoteUsd: number;
  /** Nearest downside buy rung below spot, basis points (e.g. `300` = −3 %). */
  nearBps: number;
  /** Farthest downside buy rung below spot, basis points (e.g. `1200` = −12 %). */
  farBps: number;
  /** Number of price rungs (1..25). */
  rungs?: number;
  /** Distribution across rungs: `"even"` or `"further"` (more capital deployed at deeper discounts). */
  spread?: "even" | "further";
  corridorBps?: number | null;
  market: WheelPoolContext;
  shield?: WheelShieldInput;
}>;

export type WheelRungEstimate = Readonly<{
  tickId: number;
  awayBps: number;
  weight: number;
  shareOfTotal: number;
  targetPriceUsd: number;
  /** Shares sold at this rung (covered-call) or acquired at this rung (cash-secured-put). */
  shares: number;
  /** Quote proceeds (covered-call) or quote deployed (cash-secured-put), in USD. */
  quoteUsd: number;
  /** Estimated net maker bonus to the user if this rung fills completely, in USD. */
  ownerBonusUsd: number;
}>;

export type PrivateCashflowSummary = Readonly<{
  /** Whether the quote coin (proceeds + maker bonus) can be shielded in Helius Privacy Rings today. */
  quoteShieldable: boolean;
  /** Always true today: tokenized stocks carry `defaultAccountState` + `pausable` and stay transparent on-wallet. */
  stockTokensPublic: true;
  /** Maximum quote USD (principal + maker bonus on covered-call; maker bonus on cash-secured-put) eligible to sweep into Private Balance on full fill. */
  shieldableUsdOnFullFill: number;
  /** Net maker bonus USD earned on full fill (eligible for Private Balance when `quoteShieldable` is true). */
  makerBonusUsdOnFullFill: number;
}>;

export type WheelPlan = Readonly<{
  strategy: WheelStrategy;
  /** Exact intent ready to pass into `lib/pro-limits` / `ladderPlanOf`. */
  intent: LadderIntent;
  /** Exact tick-aligned Meteora DLMM Pro ladder plan. */
  ladder: LadderPlan;
  rungs: readonly WheelRungEstimate[];
  /** Weighted average execution price across all rungs if fully filled, USD per share. */
  averagePriceUsd: number;
  /** Total shares covered (sell) or acquired on full fill (buy). */
  totalShares: number;
  /** Total quote value received on full fill (sell) or deployed (buy), USD. */
  totalQuoteUsd: number;
  /** Effective bonus rate kept by the user, basis points of filled volume (e.g. 32 bps on 80 bps pool). */
  ownerBonusBps: number;
  /** Ryntra referral share of the maker bonus, basis points of filled volume (20 % of 50 % = 10 % of pool fee). */
  referralBps: number;
  /** Net maker bonus USD earned by the user if the full ladder fills. */
  ownerBonusUsd: number;
  /** Ryntra referral USD if the full ladder fills. */
  referralUsd: number;
  /** Combined Earnings + Dividend shield status (null if no shield input was supplied). */
  shield: StockShieldVerdict | null;
  /** Honest Helius Privacy Rings cashflow projection. */
  privateCashflow: PrivateCashflowSummary;
}>;

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number.`);
  }
}

function roundUsd(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function buildPrivateCashflow(
  strategy: WheelStrategy,
  market: WheelPoolContext,
  totalQuoteUsd: number,
  ownerBonusUsd: number,
): PrivateCashflowSummary {
  const quoteShieldable = ringAdmits(market.quoteExtensions ?? [], "live").admitted;
  const shieldableUsdOnFullFill = quoteShieldable
    ? roundUsd(strategy === "covered-call" ? totalQuoteUsd + ownerBonusUsd : ownerBonusUsd)
    : 0;
  return {
    quoteShieldable,
    stockTokensPublic: true,
    shieldableUsdOnFullFill,
    makerBonusUsdOnFullFill: roundUsd(ownerBonusUsd),
  };
}

/**
 * Plans a **Covered Call («Дохід поверх акції»)** single-sided sell ladder above spot on Meteora DLMM Pro.
 *
 * When price rallies into the ladder, shares sell at progressively higher target prices AND earn the Meteora DLMM Pro
 * maker fee bonus (40 % of pool fee to user) with zero slippage. Realized USDC/SOL proceeds and maker bonus can then
 * be swept straight into a Helius Private Balance.
 */
export function planCoveredCall(input: CoveredCallInput): WheelPlan {
  assertPositive(input.shares, "shares");
  assertPositive(input.market.spotPriceUsd, "spotPriceUsd");
  if (!Number.isFinite(input.market.poolFeeBps) || input.market.poolFeeBps < 0) {
    throw new RangeError("poolFeeBps must be a non-negative finite number.");
  }

  const intent: LadderIntent = {
    action: "sell",
    coin: input.market.stockSide,
    nearBps: input.nearBps,
    farBps: input.farBps,
    rungs: input.rungs,
    spread: input.spread ?? "even",
    corridorBps: input.corridorBps,
  };
  const ladder = ladderPlanOf(intent, input.market.pool);
  const feeShare = makerShareOf(input.market.poolFeeBps, input.market.referral ?? true);
  const totalWeight = ladder.rungs.reduce((sum, r) => sum + r.weight, 0);

  let totalQuoteUsd = 0;
  let totalOwnerBonusUsd = 0;
  let totalReferralUsd = 0;

  const rungs: WheelRungEstimate[] = ladder.rungs.map((rung) => {
    const shareOfTotal = rung.weight / totalWeight;
    const rungShares = input.shares * shareOfTotal;
    const targetPriceUsd = input.market.spotPriceUsd * (1 + rung.awayBps / 10_000);
    const quoteUsd = rungShares * targetPriceUsd;
    const ownerBonusUsd = (quoteUsd * feeShare.ownerBps) / 10_000;
    const referralUsd = (quoteUsd * feeShare.referralBps) / 10_000;
    totalQuoteUsd += quoteUsd;
    totalOwnerBonusUsd += ownerBonusUsd;
    totalReferralUsd += referralUsd;
    return {
      tickId: rung.tickId,
      awayBps: rung.awayBps,
      weight: rung.weight,
      shareOfTotal,
      targetPriceUsd: roundUsd(targetPriceUsd),
      shares: rungShares,
      quoteUsd: roundUsd(quoteUsd),
      ownerBonusUsd: roundUsd(ownerBonusUsd),
    };
  });

  const shield = input.shield ? stockShieldOf(input.shield) : null;
  return {
    strategy: "covered-call",
    intent,
    ladder,
    rungs,
    averagePriceUsd: roundUsd(totalQuoteUsd / input.shares),
    totalShares: input.shares,
    totalQuoteUsd: roundUsd(totalQuoteUsd),
    ownerBonusBps: feeShare.ownerBps,
    referralBps: feeShare.referralBps,
    ownerBonusUsd: roundUsd(totalOwnerBonusUsd),
    referralUsd: roundUsd(totalReferralUsd),
    shield,
    privateCashflow: buildPrivateCashflow("covered-call", input.market, totalQuoteUsd, totalOwnerBonusUsd),
  };
}

/**
 * Plans a **Cash-Secured Put («Заробляй, поки чекаєш знижку»)** single-sided buy ladder below spot on Meteora DLMM Pro.
 *
 * Instead of leaving USDC/SOL idle waiting for a dip, the ladder rests below spot: if the stock pulls back, it buys
 * at a discount AND earns the Meteora DLMM Pro maker fee bonus on every filled rung.
 */
export function planCashSecuredPut(input: CashSecuredPutInput): WheelPlan {
  assertPositive(input.quoteUsd, "quoteUsd");
  assertPositive(input.market.spotPriceUsd, "spotPriceUsd");
  if (!Number.isFinite(input.market.poolFeeBps) || input.market.poolFeeBps < 0) {
    throw new RangeError("poolFeeBps must be a non-negative finite number.");
  }

  const intent: LadderIntent = {
    action: "buy",
    coin: input.market.stockSide,
    nearBps: input.nearBps,
    farBps: input.farBps,
    rungs: input.rungs,
    spread: input.spread ?? "further",
    corridorBps: input.corridorBps,
  };
  const ladder = ladderPlanOf(intent, input.market.pool);
  const feeShare = makerShareOf(input.market.poolFeeBps, input.market.referral ?? true);
  const totalWeight = ladder.rungs.reduce((sum, r) => sum + r.weight, 0);

  let totalShares = 0;
  let totalOwnerBonusUsd = 0;
  let totalReferralUsd = 0;

  const rungs: WheelRungEstimate[] = ladder.rungs.map((rung) => {
    const shareOfTotal = rung.weight / totalWeight;
    const quoteUsd = input.quoteUsd * shareOfTotal;
    const targetPriceUsd = input.market.spotPriceUsd * (1 - rung.awayBps / 10_000);
    const rungShares = quoteUsd / targetPriceUsd;
    const ownerBonusUsd = (quoteUsd * feeShare.ownerBps) / 10_000;
    const referralUsd = (quoteUsd * feeShare.referralBps) / 10_000;
    totalShares += rungShares;
    totalOwnerBonusUsd += ownerBonusUsd;
    totalReferralUsd += referralUsd;
    return {
      tickId: rung.tickId,
      awayBps: rung.awayBps,
      weight: rung.weight,
      shareOfTotal,
      targetPriceUsd: roundUsd(targetPriceUsd),
      shares: rungShares,
      quoteUsd: roundUsd(quoteUsd),
      ownerBonusUsd: roundUsd(ownerBonusUsd),
    };
  });

  const shield = input.shield ? stockShieldOf(input.shield) : null;
  return {
    strategy: "cash-secured-put",
    intent,
    ladder,
    rungs,
    averagePriceUsd: roundUsd(input.quoteUsd / totalShares),
    totalShares,
    totalQuoteUsd: roundUsd(input.quoteUsd),
    ownerBonusBps: feeShare.ownerBps,
    referralBps: feeShare.referralBps,
    ownerBonusUsd: roundUsd(totalOwnerBonusUsd),
    referralUsd: roundUsd(totalReferralUsd),
    shield,
    privateCashflow: buildPrivateCashflow("cash-secured-put", input.market, input.quoteUsd, totalOwnerBonusUsd),
  };
}
