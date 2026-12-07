/**
 * Pure domain model and deterministic math for the two-leg Solana funding carry bot:
 * short perpetual on Phoenix (FOK) paired with spot buy of the same asset through
 * Ryntra's swap engine (DFlow first, Jupiter fallback; DFlow Equities for stocks).
 *
 * Browser-safe and side-effect-free: no Node built-ins, no network, no environment reads.
 * Every rule bound — notional, leverage, term, funding floor, basis cap, margin floor,
 * slippage — is chosen solely by the user with zero artificial caps.
 */

import type { FuturesMarketState } from "../../phoenix/market-data.ts";
import { DEFAULT_PERP_SLIPPAGE_BPS, MAX_PERP_SLIPPAGE_BPS, MIN_ORDER_NOTIONAL_USD, MIN_PERP_SLIPPAGE_BPS } from "../../phoenix/orders-model.ts";

/* ---------------------------------------------------------------- constants */

/** Entry requires expected funding over the chosen term to cover round-trip costs at least 2x. */
export const FUNDING_MIN_COVERAGE = 2;

/** Hours in a standard year used for annualised funding conversion (365 * 24). */
export const HOURS_PER_YEAR = 8_760;

/** Default user-editable presets (suggestions only; never hard caps). */
export const FUNDING_DEFAULTS = Object.freeze({
  notionalUsd: 250,
  leverage: 2,
  termDays: 7,
  fundingFloorAnnualPct: 0,
  maxBasisBps: 150,
  minMarginBufferPct: 15,
  slippageBps: DEFAULT_PERP_SLIPPAGE_BPS,
});

/** Estimated round-trip Solana network + priority fee in USD (entry + exit legs). */
export const EST_ROUND_TRIP_NETWORK_USD = 0.04;

/** Fallback Phoenix taker rate when the catalog omits one (3.5 bps). */
export const FALLBACK_PERP_TAKER_RATE = 0.00035;

/** Default maintenance margin ratio if a market omits riskFactors.maintenance (50% of initial). */
export const FALLBACK_MAINTENANCE_RATIO = 0.5;

/** Emergency switch environment variable name; unset or any value other than closed/off is open. */
export const FUNDING_BOT_ENV = "RYNTRA_FUNDING_BOT";
export const FUNDING_BOT_PUBLIC_ENV = "NEXT_PUBLIC_RYNTRA_FUNDING_BOT";

export function fundingBotOpen(value: string | undefined): boolean {
  const clean = value?.trim().toLowerCase() ?? "";
  return clean !== "closed" && clean !== "off" && clean !== "0" && clean !== "false";
}

/* -------------------------------------------------------------------- types */

export type FundingMode = "live" | "shadow";
export type FundingAssetClass = "crypto" | "equity";
export type FundingSpotRoute = "dflow" | "dflow-equities" | "jupiter";
export type FundingExitTrigger = "FUNDING_FLIPPED" | "BASIS_DIVERGED" | "MARGIN_LOW" | "TERM_EXPIRED";
export type FundingPositionStatus = "active" | "exit_due" | "unwind_needed" | "closed";

export type FundingRules = Readonly<{
  /** Exit when annualised funding drops to or below this percent (0 = flips negative/zero). */
  fundingFloorAnnualPct: number;
  /** Exit when |perpMark - spotAdjusted| / spotAdjusted exceeds this basis spread in bps. */
  maxBasisBps: number;
  /** Exit when short-leg margin buffer (distance to liquidation %) falls to or below this floor. */
  minMarginBufferPct: number;
  /** Slippage tolerance for FOK/market execution in bps. */
  slippageBps: number;
}>;

export type FundingTermsInput = Readonly<{
  symbol: string;
  notionalUsd: number;
  leverage: number;
  termDays: number;
  rules: FundingRules;
}>;

export type FundingEconomicsInput = Readonly<{
  notionalUsd: number;
  leverage: number;
  termDays: number;
  /** Annualised funding rate in percent; positive means longs pay shorts. */
  fundingAnnualPct: number | null;
  perpMarkUsd: number;
  spotPriceUsd: number;
  /** Spot token units per 1 Phoenix perp base unit (1 normally; 1000 for k-prefixed perps like kBONK). */
  spotPerPerpUnit: number;
  /** Phoenix taker fee as a fraction (e.g. 0.00035 = 3.5 bps). */
  perpTakerRate: number | null;
  /** Ryntra Phoenix Flight builder fee in bps (e.g. 2). */
  builderBps: number;
  /** Estimated perp orderbook price impact one-way in bps (>= 0). */
  perpImpactBps: number;
  /** Ryntra spot swap fee in bps (e.g. 2 for SOL/USDC, 10 for standard/stocks, 0 for JUP). */
  spotFeeBps: number;
  /** Estimated spot swap price impact one-way in bps (>= 0). */
  spotImpactBps: number;
  /** Maintenance margin share of initial margin (e.g. 0.5). */
  maintenanceRatio: number | null;
  /** Estimated round-trip Solana network fees in USD. */
  networkFeeUsd?: number;
}>;

export type FundingEconomics = Readonly<{
  notionalUsd: number;
  leverage: number;
  termDays: number;
  requiredMarginUsd: number;
  totalCapitalUsd: number;
  /** Basis in bps: (perpMark - spotAdjusted) / spotAdjusted * 10_000. Positive = perp trades rich (favourable for short-perp/long-spot entry). */
  basisBps: number;
  /** Expected funding earned by the short leg over termDays in USD (negative if shorts pay). */
  expectedFundingUsd: number;
  /** Expected funding earned per day in USD. */
  expectedFundingPerDayUsd: number;
  /** Phoenix entry + exit fees (taker + builder + book impact) in USD. */
  perpRoundTripUsd: number;
  /** Spot buy + sell fees (swap fee + route impact) in USD. */
  spotRoundTripUsd: number;
  /** Adverse entry basis cost in USD when perp trades below spot (0 when perp >= spot). */
  adverseBasisUsd: number;
  /** Estimated round-trip Solana network fees in USD. */
  networkFeeUsd: number;
  /** Total round-trip entry + exit cost in USD. */
  roundTripCostUsd: number;
  /** Coverage multiple: expectedFundingUsd / roundTripCostUsd (0 when funding <= 0 or cost <= 0). */
  coverageRatio: number;
  /** True strictly when positive funding covers round-trip cost by at least FUNDING_MIN_COVERAGE (2x). */
  worthTaking: boolean;
  /** Expected funding minus total round-trip cost over the term. */
  netExpectedUsd: number;
  /** Estimated days required for funding alone to break even on round-trip cost (null if funding <= 0). */
  breakEvenDays: number | null;
  /** Estimated short-leg liquidation price in USD at the chosen leverage. */
  estLiquidationUsd: number | null;
  /** Estimated short-leg distance to liquidation in percent at entry. */
  estMarginBufferPct: number | null;
}>;

export type FundingOpportunity = Readonly<{
  symbol: string;
  name: string;
  assetClass: FundingAssetClass;
  spotMint: string;
  spotSymbol: string;
  spotDecimals: number;
  /** On-chain Token-2022 Scaled UI Amount multiplier (1 for standard assets/crypto). */
  spotUiMultiplier: number;
  spotIcon: string | null;
  spotIssuer: string | null;
  spotPerPerpUnit: number;
  spotRoute: FundingSpotRoute;
  equitiesRfqOpen: boolean | null;
  perpMarkUsd: number;
  perpOracleUsd: number | null;
  spotPriceUsd: number;
  basisBps: number;
  fundingAnnualPct: number | null;
  fundingPeriodPct: number | null;
  fundingIntervalSeconds: number;
  fundingSource: "phoenix.funding" | "phoenix.stats" | "none";
  fundingAt: number | null;
  maxLeverage: number;
  maintenanceRatio: number;
  takerRate: number;
  builderBps: number;
  spotFeeBps: number;
  spotImpactBps: number;
  perpImpactBps: number;
  tickSize: number;
  baseLotsDecimals: number;
  sessionState: FuturesMarketState;
  underlyingOpen: boolean | null;
  nextEarningsAt: number | null;
  tradableNow: boolean;
  unavailableReason: string | null;
  economics: FundingEconomics;
}>;

export type FundingOpportunitiesSnapshot = Readonly<{
  opportunities: readonly FundingOpportunity[];
  worthTakingCount: number;
  nothingWorthTaking: boolean;
  bestCoverageRatio: number;
  bestSymbol: string | null;
  equitiesEnabled: boolean;
  termDays: number;
  notionalUsd: number;
  leverage: number;
  observedAt: number;
}>;

export type FundingPositionRecord = Readonly<{
  id: string;
  owner: string;
  mode: FundingMode;
  status: FundingPositionStatus;
  symbol: string;
  name: string;
  assetClass: FundingAssetClass;
  spotMint: string;
  spotSymbol: string;
  spotDecimals: number;
  /** On-chain Token-2022 Scaled UI Amount multiplier (1 for standard assets/crypto). */
  spotUiMultiplier?: number;
  spotIssuer: string | null;
  spotPerPerpUnit: number;
  spotRoute: FundingSpotRoute;
  notionalUsd: number;
  leverage: number;
  requiredMarginUsd: number;
  sizeLots: string;
  sizeUnits: number;
  spotAmountRaw: string;
  spotUnits: number;
  entryPerpUsd: number;
  entrySpotUsd: number;
  entryBasisBps: number;
  entryFundingAnnualPct: number;
  entryCostUsd: number;
  estExitCostUsd: number;
  rules: FundingRules;
  openedAt: number;
  expiresAt: number;
  closedAt: number | null;
  closeReason: FundingExitTrigger | "MANUAL" | "UNWOUND" | null;
  entryPerpSig: string | null;
  entrySpotSig: string | null;
  unwindSig: string | null;
  exitPerpSig: string | null;
  exitSpotSig: string | null;
  /** Shadow mode or server-tracked cumulative funding accrued in USD. */
  accruedFundingUsd: number;
  lastAccruedAt: number;
  triggeredReasons: readonly FundingExitTrigger[];
  lastCheckedAt: number;
  lastAlertAt: number | null;
  lastAlertKey: string | null;
  /** True while an uncertain Leg 1 submission is awaiting on-chain / Phoenix reconciliation. */
  pendingLeg1Reconcile?: boolean;
  /** True while an uncertain Leg 2 submission is awaiting on-chain signature reconciliation. */
  pendingLeg2Reconcile?: boolean;
  /** True while an uncertain exit spot-sell submission is awaiting on-chain signature reconciliation. */
  pendingExitSpotReconcile?: boolean;
  /** Immutable epoch ms when an uncertain exit spot sell was submitted (used for reconciliation grace window). */
  exitSpotSubmittedAt?: number | null;
  closedPnlUsd: number | null;
  closedPerpUsd: number | null;
  closedSpotUsd: number | null;
}>;

export type LiveLegSnapshot = Readonly<{
  perpMarkUsd: number;
  spotPriceUsd: number;
  fundingAnnualPct: number | null;
  /** Live short-leg margin buffer (% distance to liquidation) from Phoenix when available; null falls back to entry-based estimate. */
  liveMarginBufferPct?: number | null;
  /** Live liquidation price from Phoenix margin view when available. */
  liveLiquidationUsd?: number | null;
  /** Live remaining short base units on Phoenix (used to detect external closes). */
  livePerpShortUnits?: number | null;
}>;

export type FundingPositionValuation = Readonly<{
  currentPerpUsd: number;
  currentSpotUsd: number;
  currentBasisBps: number;
  currentFundingAnnualPct: number | null;
  perpPnlUsd: number;
  spotPnlUsd: number;
  accruedFundingUsd: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  marginBufferPct: number | null;
  liquidationUsd: number | null;
  msRemaining: number;
  triggeredReasons: readonly FundingExitTrigger[];
}>;

/* -------------------------------------------------------------------- math */

const clampNonNeg = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Signed perp-vs-spot basis in basis points:
 * positive means perp trades above spot (rich perp → favourable short-perp / long-spot entry).
 */
export function computeBasisBps(perpMarkUsd: number, spotPriceUsd: number, spotPerPerpUnit = 1): number {
  const spotAdj = spotPriceUsd * spotPerPerpUnit;
  if (!Number.isFinite(perpMarkUsd) || !Number.isFinite(spotAdj) || perpMarkUsd <= 0 || spotAdj <= 0) return 0;
  return ((perpMarkUsd - spotAdj) / spotAdj) * 10_000;
}

/**
 * Short-leg liquidation price and distance-to-liquidation buffer % for an isolated-equivalent
 * short carry leg with margin = notional / leverage and maintenance share `maintenanceRatio`.
 * At leverage L and maintenance share m (e.g. 0.5), mark-to-market maintenance margin scales
 * with the current notional (Q * P_liq * m / L):
 *   M - Q * (P_liq - P_0) = (m / L) * Q * P_liq
 *   P_liq = P_0 * (L + 1) / (L + m)
 */
export function estimateShortMarginBuffer(
  entryPerpUsd: number,
  currentPerpUsd: number,
  leverage: number,
  maintenanceRatio: number | null,
): Readonly<{ liquidationUsd: number | null; marginBufferPct: number | null }> {
  if (!Number.isFinite(entryPerpUsd) || entryPerpUsd <= 0 || !Number.isFinite(currentPerpUsd) || currentPerpUsd <= 0) {
    return { liquidationUsd: null, marginBufferPct: null };
  }
  if (!Number.isFinite(leverage) || leverage < 1) return { liquidationUsd: null, marginBufferPct: null };
  const m =
    maintenanceRatio !== null && Number.isFinite(maintenanceRatio) && maintenanceRatio > 0 && maintenanceRatio < 0.95
      ? maintenanceRatio
      : FALLBACK_MAINTENANCE_RATIO;
  const liquidationUsd = (entryPerpUsd * (leverage + 1)) / (leverage + m);
  if (!Number.isFinite(liquidationUsd) || liquidationUsd <= 0) return { liquidationUsd: null, marginBufferPct: null };
  const marginBufferPct = ((liquidationUsd - currentPerpUsd) / currentPerpUsd) * 100;
  return {
    liquidationUsd,
    marginBufferPct: Number.isFinite(marginBufferPct) ? Math.max(0, marginBufferPct) : null,
  };
}

/**
 * Deterministic economics and strict 2x round-trip cost gate for a funding carry entry.
 * Never overstates funding or understates round-trip fees:
 * - perpRoundTripUsd = notional * 2 * (takerRate + builderBps/10_000 + perpImpactBps/10_000)
 * - spotRoundTripUsd = notional * 2 * (spotFeeBps/10_000 + spotImpactBps/10_000)
 * - adverseBasisUsd  = basisBps < 0 ? notional * (-basisBps / 10_000) : 0
 *   (when perp trades below spot at entry, shorting perp + buying spot starts underwater by |basis|;
 *    when perp trades above spot, we do NOT credit positive basis as a negative cost so the 2x gate
 *    cannot be gamed by transient basis noise).
 */
export function computeFundingEconomics(input: FundingEconomicsInput): FundingEconomics {
  const notionalUsd = clampNonNeg(input.notionalUsd);
  const leverage = Number.isFinite(input.leverage) && input.leverage >= 1 ? input.leverage : 1;
  const termDays = Number.isFinite(input.termDays) && input.termDays > 0 ? input.termDays : 1;
  const requiredMarginUsd = notionalUsd / leverage;
  const totalCapitalUsd = notionalUsd + requiredMarginUsd;

  const basisBps = computeBasisBps(input.perpMarkUsd, input.spotPriceUsd, input.spotPerPerpUnit);
  const fundingAnnualPct = input.fundingAnnualPct !== null && Number.isFinite(input.fundingAnnualPct) ? input.fundingAnnualPct : null;
  const expectedFundingPerDayUsd = fundingAnnualPct === null ? 0 : (notionalUsd * (fundingAnnualPct / 100)) / 365;
  const expectedFundingUsd = expectedFundingPerDayUsd * termDays;

  const perpTaker = input.perpTakerRate !== null && Number.isFinite(input.perpTakerRate) && input.perpTakerRate >= 0 ? input.perpTakerRate : FALLBACK_PERP_TAKER_RATE;
  const builderFrac = clampNonNeg(input.builderBps) / 10_000;
  const perpImpactFrac = clampNonNeg(input.perpImpactBps) / 10_000;
  const perpRoundTripUsd = notionalUsd * 2 * (perpTaker + builderFrac + perpImpactFrac);

  const spotFeeFrac = clampNonNeg(input.spotFeeBps) / 10_000;
  const spotImpactFrac = clampNonNeg(input.spotImpactBps) / 10_000;
  const spotRoundTripUsd = notionalUsd * 2 * (spotFeeFrac + spotImpactFrac);

  const adverseBasisUsd = basisBps < 0 ? notionalUsd * (-basisBps / 10_000) : 0;
  const networkFeeUsd = input.networkFeeUsd !== undefined && Number.isFinite(input.networkFeeUsd) && input.networkFeeUsd >= 0 ? input.networkFeeUsd : EST_ROUND_TRIP_NETWORK_USD;
  const roundTripCostUsd = perpRoundTripUsd + spotRoundTripUsd + adverseBasisUsd + networkFeeUsd;

  const coverageRatio =
    fundingAnnualPct !== null && expectedFundingUsd > 0 && roundTripCostUsd > 0
      ? expectedFundingUsd / roundTripCostUsd
      : 0;
  const worthTaking =
    notionalUsd >= MIN_ORDER_NOTIONAL_USD &&
    fundingAnnualPct !== null &&
    fundingAnnualPct > 0 &&
    roundTripCostUsd > 0 &&
    expectedFundingUsd >= FUNDING_MIN_COVERAGE * roundTripCostUsd;

  const netExpectedUsd = expectedFundingUsd - roundTripCostUsd;
  const breakEvenDays = expectedFundingPerDayUsd > 0 && roundTripCostUsd > 0 ? roundTripCostUsd / expectedFundingPerDayUsd : null;
  const margin = estimateShortMarginBuffer(input.perpMarkUsd, input.perpMarkUsd, leverage, input.maintenanceRatio);

  return {
    notionalUsd,
    leverage,
    termDays,
    requiredMarginUsd,
    totalCapitalUsd,
    basisBps,
    expectedFundingUsd,
    expectedFundingPerDayUsd,
    perpRoundTripUsd,
    spotRoundTripUsd,
    adverseBasisUsd,
    networkFeeUsd,
    roundTripCostUsd,
    coverageRatio,
    worthTaking,
    netExpectedUsd,
    breakEvenDays,
    estLiquidationUsd: margin.liquidationUsd,
    estMarginBufferPct: margin.marginBufferPct,
  };
}

/**
 * Computes incremental funding accrued between `fromMs` and `toMs` for a short position.
 * Uses the live annualised funding rate (positive = short receives, negative = short pays).
 */
export function computeFundingAccrualUsd(
  notionalUsd: number,
  fundingAnnualPct: number | null,
  fromMs: number,
  toMs: number,
): number {
  if (fundingAnnualPct === null || !Number.isFinite(fundingAnnualPct) || !Number.isFinite(notionalUsd) || notionalUsd <= 0) return 0;
  const elapsedMs = Math.max(0, toMs - fromMs);
  if (elapsedMs === 0) return 0;
  const elapsedHours = elapsedMs / 3_600_000;
  return notionalUsd * (fundingAnnualPct / 100) * (elapsedHours / HOURS_PER_YEAR);
}

/**
 * Evaluates all four user-defined exit triggers deterministically:
 * 1. FUNDING_FLIPPED: live annualised funding fell to or below the user's floor (default 0%).
 * 2. BASIS_DIVERGED:  |perpMark - spotAdjusted| / spotAdjusted exceeded user's maxBasisBps.
 * 3. MARGIN_LOW:      short-leg margin buffer fell to or below user's minMarginBufferPct.
 * 4. TERM_EXPIRED:    current time reached or passed the user's expiresAt timestamp.
 */
export function evaluateExitRules(
  position: Pick<
    FundingPositionRecord,
    "entryPerpUsd" | "leverage" | "spotPerPerpUnit" | "expiresAt" | "rules"
  >,
  live: LiveLegSnapshot,
  nowMs: number,
  maintenanceRatio: number | null = null,
): readonly FundingExitTrigger[] {
  const triggers: FundingExitTrigger[] = [];

  if (live.fundingAnnualPct !== null && Number.isFinite(live.fundingAnnualPct) && live.fundingAnnualPct <= position.rules.fundingFloorAnnualPct) {
    triggers.push("FUNDING_FLIPPED");
  }

  const currentBasisBps = computeBasisBps(live.perpMarkUsd, live.spotPriceUsd, position.spotPerPerpUnit);
  if (Math.abs(currentBasisBps) > position.rules.maxBasisBps) {
    triggers.push("BASIS_DIVERGED");
  }

  const marginBufferPct =
    live.liveMarginBufferPct !== undefined && live.liveMarginBufferPct !== null && Number.isFinite(live.liveMarginBufferPct)
      ? live.liveMarginBufferPct
      : estimateShortMarginBuffer(position.entryPerpUsd, live.perpMarkUsd, position.leverage, maintenanceRatio).marginBufferPct;

  if (marginBufferPct !== null && marginBufferPct <= position.rules.minMarginBufferPct) {
    triggers.push("MARGIN_LOW");
  }

  if (nowMs >= position.expiresAt) {
    triggers.push("TERM_EXPIRED");
  }

  return triggers;
}

/**
 * Full mark-to-market valuation of an active or shadow funding carry position.
 */
export function computePositionValuation(
  position: FundingPositionRecord,
  live: LiveLegSnapshot,
  nowMs: number,
  maintenanceRatio: number | null = null,
): FundingPositionValuation {
  const currentBasisBps = computeBasisBps(live.perpMarkUsd, live.spotPriceUsd, position.spotPerPerpUnit);
  const perpPnlUsd = (position.entryPerpUsd - live.perpMarkUsd) * position.sizeUnits;
  const spotPnlUsd = (live.spotPriceUsd - position.entrySpotUsd) * position.spotUnits;
  const deltaAccrual =
    position.mode === "shadow" && position.status !== "closed"
      ? computeFundingAccrualUsd(position.notionalUsd, live.fundingAnnualPct, position.lastAccruedAt, nowMs)
      : 0;
  const accruedFundingUsd = position.accruedFundingUsd + deltaAccrual;
  const grossPnlUsd = perpPnlUsd + spotPnlUsd + accruedFundingUsd;
  const netPnlUsd = grossPnlUsd - position.entryCostUsd - position.estExitCostUsd;

  const estMargin = estimateShortMarginBuffer(position.entryPerpUsd, live.perpMarkUsd, position.leverage, maintenanceRatio);
  const marginBufferPct =
    live.liveMarginBufferPct !== undefined && live.liveMarginBufferPct !== null && Number.isFinite(live.liveMarginBufferPct)
      ? live.liveMarginBufferPct
      : estMargin.marginBufferPct;
  const liquidationUsd =
    live.liveLiquidationUsd !== undefined && live.liveLiquidationUsd !== null && Number.isFinite(live.liveLiquidationUsd)
      ? live.liveLiquidationUsd
      : estMargin.liquidationUsd;

  const triggeredReasons =
    position.status === "closed"
      ? position.triggeredReasons
      : evaluateExitRules(position, live, nowMs, maintenanceRatio);

  return {
    currentPerpUsd: live.perpMarkUsd,
    currentSpotUsd: live.spotPriceUsd,
    currentBasisBps,
    currentFundingAnnualPct: live.fundingAnnualPct,
    perpPnlUsd,
    spotPnlUsd,
    accruedFundingUsd,
    grossPnlUsd,
    netPnlUsd,
    marginBufferPct,
    liquidationUsd,
    msRemaining: Math.max(0, position.expiresAt - nowMs),
    triggeredReasons,
  };
}

/* --------------------------------------------------------------- validation */

export type TermsRefusal =
  | "BAD_SYMBOL"
  | "AMOUNT_LOW"
  | "LEVERAGE_BAD"
  | "TERM_BAD"
  | "BASIS_BAD"
  | "MARGIN_FLOOR_BAD"
  | "FUNDING_FLOOR_BAD"
  | "SLIPPAGE_BAD";

/**
 * Validates user-chosen terms with ZERO artificial upper caps on amount, term, or rules.
 * Only enforces mathematical sanity and the protocol's own minimum notional / market max leverage.
 */
export function validateFundingTerms(
  terms: FundingTermsInput,
  maxLeverage: number | null,
): TermsRefusal | null {
  if (!/^[A-Za-z0-9]{1,20}$/.test(terms.symbol)) return "BAD_SYMBOL";
  if (!Number.isFinite(terms.notionalUsd) || terms.notionalUsd < MIN_ORDER_NOTIONAL_USD) return "AMOUNT_LOW";
  const capLeverage = maxLeverage !== null && Number.isFinite(maxLeverage) && maxLeverage >= 1 ? maxLeverage : 20;
  if (!Number.isFinite(terms.leverage) || terms.leverage < 1 || terms.leverage > capLeverage) return "LEVERAGE_BAD";
  if (!Number.isInteger(terms.termDays) || terms.termDays < 1) return "TERM_BAD";
  const termMs = terms.termDays * 86_400_000;
  if (!Number.isSafeInteger(termMs) || termMs > 4_000_000_000_000_000) return "TERM_BAD";
  if (!Number.isFinite(terms.rules.fundingFloorAnnualPct) || Math.abs(terms.rules.fundingFloorAnnualPct) > 5_000) {
    return "FUNDING_FLOOR_BAD";
  }
  if (!Number.isFinite(terms.rules.maxBasisBps) || terms.rules.maxBasisBps <= 0 || terms.rules.maxBasisBps > 50_000) {
    return "BASIS_BAD";
  }
  if (!Number.isFinite(terms.rules.minMarginBufferPct) || terms.rules.minMarginBufferPct <= 0 || terms.rules.minMarginBufferPct >= 100) {
    return "MARGIN_FLOOR_BAD";
  }
  if (
    !Number.isInteger(terms.rules.slippageBps) ||
    terms.rules.slippageBps < MIN_PERP_SLIPPAGE_BPS ||
    terms.rules.slippageBps > MAX_PERP_SLIPPAGE_BPS
  ) {
    return "SLIPPAGE_BAD";
  }
  return null;
}

/**
 * Canonical k-multiplier for Phoenix markets quoted per 1,000 units of the underlying spot token.
 * E.g. `kBONK` -> { baseTicker: "BONK", spotPerPerpUnit: 1000 }.
 */
export function perpUnderlyingOf(symbol: string): Readonly<{ baseTicker: string; spotPerPerpUnit: number }> {
  if (/^k[A-Z0-9]{2,15}$/.test(symbol)) {
    return { baseTicker: symbol.slice(1).toUpperCase(), spotPerPerpUnit: 1_000 };
  }
  return { baseTicker: symbol.toUpperCase(), spotPerPerpUnit: 1 };
}

/**
 * Rounds a raw positive USDC notional in dollars into whole micro-USDC digits (6 decimals).
 */
export function usdToMicroRaw(usd: number): string {
  const micro = Math.floor(clampNonNeg(usd) * 1_000_000);
  return micro > 0 ? String(micro) : "0";
}
