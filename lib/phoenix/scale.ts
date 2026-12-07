/**
 * Scale (ladder) orders on Phoenix perpetuals: multiple limit orders distributed across a price range from `from` to
 * `to`, built with exact integer tick and base-lot arithmetic so the sum of rungs equals the person's total size to
 * the single lot — never rounded above what was typed, never dropping a rung below Phoenix's minimum notional.
 *
 * Pure and browser-safe: no Node module, shared by the terminal ticket, chart preview lines, client wire verifier,
 * server Review builder and unit tests.
 */

import {
  bestPriceOf,
  LIMIT_FAR_BPS,
  MIN_ORDER_NOTIONAL_USD,
  notionalMicroOf,
  ticksFromUsd,
  tifMakerOnly,
  unitsTextFromLots,
  unitsValid,
  usdFromTicks,
  type BookLevels,
  type PerpSide,
  type PerpUnits,
} from "./orders-model.ts";

/**
 * How size is distributed across rungs from `from` (index 0) to `to` (index count - 1):
 * - `flat`: equal size at every rung;
 * - `ascending`: heavier toward `to` (1× at `from` linearly up to 3× at `to`);
 * - `descending`: heavier toward `from` (3× at `from` linearly down to 1× at `to`).
 */
export type ScaleShape = "flat" | "ascending" | "descending";
export const SCALE_SHAPES: readonly ScaleShape[] = Object.freeze(["flat", "ascending", "descending"]);
export type ScaleTif = "gtc" | "post_only";

/** Minimum rungs in a scale ladder: two distinct limit prices. */
export const MIN_SCALE_RUNGS = 2;
/** Maximum transactions sealed in one scale order ticket (single multi-tx approval within blockhash lifetime). */
export const MAX_SCALE_TXS = 10;
/**
 * Maximum rungs that fit inside `MAX_SCALE_TXS` v1 transactions (10 rungs × 10 transactions = 100 rungs); the real
 * protocol/wire ceiling for a single multi-tx wallet approval.
 */
export const MAX_SCALE_RUNGS = MAX_SCALE_TXS * 10;
/** Quick-pick rung counts offered on the ticket; any whole count within protocol bounds may also be typed. */
export const SCALE_COUNT_CHOICES: readonly number[] = Object.freeze([3, 5, 8, 10]);

export const scaleShapeOk = (value: unknown): value is ScaleShape => typeof value === "string" && (SCALE_SHAPES as readonly string[]).includes(value);

export type ScaleRung = Readonly<{
  index: number;
  priceTicks: bigint;
  priceUsd: number;
  sizeLots: bigint;
  sizeUnits: string;
  notionalMicro: bigint;
  notionalUsd: number;
}>;

export type ScaleIssue =
  | "UNITS"
  | "SIDE"
  | "RANGE"
  | "RANGE_EQUAL"
  | "RANGE_TOO_NARROW"
  | "COUNT"
  | "SIZE_TOO_SMALL"
  | "RUNG_BELOW_MINIMUM"
  | "LIMIT_FAR"
  | "POST_ONLY_CROSS"
  | "NO_POSITION"
  | "OVER_POSITION";

export type ScalePlanOk = Readonly<{
  ok: true;
  side: PerpSide;
  tif: ScaleTif;
  shape: ScaleShape;
  reduceOnly: boolean;
  rungs: readonly ScaleRung[];
  totalLots: bigint;
  totalUnits: string;
  totalNotionalMicro: bigint;
  totalNotionalUsd: number;
  averageUsd: number;
  minPriceUsd: number;
  maxPriceUsd: number;
}>;

export type ScalePlanFail = Readonly<{
  ok: false;
  issue: ScaleIssue;
  /** Minimum total notional in USD needed so the smallest rung clears Phoenix's $1 floor (when `RUNG_BELOW_MINIMUM`). */
  minTotalUsd?: number;
}>;

export type ScalePlan = ScalePlanOk | ScalePlanFail;

const QUOTE = 1_000_000;
const MIN_NOTIONAL_MICRO = BigInt(MIN_ORDER_NOTIONAL_USD * QUOTE);

/** Exact integer weights for each rung (index 0 = `from`, index count - 1 = `to`). */
export function scaleWeights(count: number, shape: ScaleShape): readonly bigint[] {
  if (!Number.isInteger(count) || count < MIN_SCALE_RUNGS || count > MAX_SCALE_RUNGS) return [];
  if (shape === "flat") return Array.from({ length: count }, () => 1n);
  const span = BigInt(count - 1);
  return Array.from({ length: count }, (_, i) => {
    const idx = BigInt(i);
    return shape === "ascending" ? span + 2n * idx : 3n * span - 2n * idx;
  });
}

/**
 * Exact integer tick prices interpolated linearly from `fromTicks` (index 0) to `toTicks` (index count - 1).
 * Returns null if `fromTicks` and `toTicks` are too close to hold `count` strictly distinct ticks.
 */
export function scalePriceTicks(fromTicks: bigint, toTicks: bigint, count: number): readonly bigint[] | null {
  if (!Number.isInteger(count) || count < MIN_SCALE_RUNGS || count > MAX_SCALE_RUNGS || fromTicks <= 0n || toTicks <= 0n) return null;
  const delta = toTicks - fromTicks;
  const span = delta < 0n ? -delta : delta;
  const steps = BigInt(count - 1);
  if (span < steps) return null;
  const ticks: bigint[] = [];
  for (let i = 0; i < count; i += 1) {
    /* Bigint truncating division preserves exact endpoints: i=0 → fromTicks, i=count-1 → toTicks. */
    const price = fromTicks + (delta * BigInt(i)) / steps;
    if (price <= 0n) return null;
    ticks.push(price);
  }
  /* Guarantee strictly distinct ticks (strict monotonicity). */
  for (let i = 1; i < ticks.length; i += 1) {
    if (ticks[i] === ticks[i - 1]) return null;
  }
  return ticks;
}

/**
 * Exact largest-remainder allocation of `totalLots` across positive integer weights.
 * Invariant: sum of returned lots === `totalLots` whenever `totalLots >= 0n` and weights are positive.
 */
export function allocateLots(totalLots: bigint, weights: readonly bigint[]): readonly bigint[] {
  if (weights.length === 0 || totalLots <= 0n) return weights.map(() => 0n);
  let weightSum = 0n;
  for (const w of weights) {
    if (w <= 0n) return weights.map(() => 0n);
    weightSum += w;
  }
  const base: bigint[] = [];
  const remainders: { index: number; rem: bigint; weight: bigint }[] = [];
  let allocated = 0n;
  for (let i = 0; i < weights.length; i += 1) {
    const w = weights[i]!;
    const prod = totalLots * w;
    const share = prod / weightSum;
    base.push(share);
    allocated += share;
    remainders.push({ index: i, rem: prod % weightSum, weight: w });
  }
  const leftover = totalLots - allocated;
  if (leftover > 0n) {
    remainders.sort((a, b) => {
      if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
      if (b.weight !== a.weight) return b.weight > a.weight ? 1 : -1;
      return b.index - a.index;
    });
    for (let i = 0n; i < leftover; i += 1n) {
      const target = remainders[Number(i % BigInt(remainders.length))]!;
      base[target.index] = base[target.index]! + 1n;
    }
  }
  return base;
}

export type ScalePlanInput = Readonly<{
  side: PerpSide | null;
  tif: ScaleTif;
  shape: ScaleShape;
  reduceOnly?: boolean;
  fromTicks: bigint | null;
  toTicks: bigint | null;
  count: number;
  totalLots: bigint | null;
  units: PerpUnits | null;
  markUsd: number | null;
  book?: BookLevels | null;
  /** Signed position lots on this market (required when `reduceOnly` is true). */
  positionLots?: bigint | null;
}>;

/**
 * Plans and validates a full scale ladder from exact tick and lot inputs.
 * Checks protocol bounds only (distinct ticks, ≥ 1 lot per rung, ≥ $1 notional per rung, 5% far-cross guard,
 * post-only book-cross guard, and reduce-only position guard).
 */
export function planScale(input: ScalePlanInput): ScalePlan {
  if (!unitsValid(input.units)) return { ok: false, issue: "UNITS" };
  if (input.side !== "long" && input.side !== "short") return { ok: false, issue: "SIDE" };
  const reduceOnly = input.reduceOnly === true;
  if (reduceOnly) {
    const held = input.positionLots ?? 0n;
    const heldSide: PerpSide | null = held > 0n ? "long" : held < 0n ? "short" : null;
    if (heldSide === null || heldSide !== input.side) return { ok: false, issue: "NO_POSITION" };
    const heldAbs = held < 0n ? -held : held;
    if (input.totalLots !== null && input.totalLots > heldAbs) return { ok: false, issue: "OVER_POSITION" };
  }
  if (!Number.isInteger(input.count) || input.count < MIN_SCALE_RUNGS || input.count > MAX_SCALE_RUNGS) return { ok: false, issue: "COUNT" };
  if (input.fromTicks === null || input.toTicks === null || input.fromTicks <= 0n || input.toTicks <= 0n) return { ok: false, issue: "RANGE" };
  if (input.fromTicks === input.toTicks) return { ok: false, issue: "RANGE_EQUAL" };
  const ticks = scalePriceTicks(input.fromTicks, input.toTicks, input.count);
  if (!ticks) return { ok: false, issue: "RANGE_TOO_NARROW" };
  if (input.totalLots === null || input.totalLots < BigInt(input.count)) return { ok: false, issue: "SIZE_TOO_SMALL" };

  const weights = scaleWeights(input.count, input.shape);
  const lots = allocateLots(input.totalLots, weights);
  if (lots.some((entry) => entry <= 0n)) return { ok: false, issue: "SIZE_TOO_SMALL" };

  const units = input.units;
  /* Which book side the limit order actually places on: opening a long bids, reducing a long asks. */
  const buys = (input.side === "long") !== reduceOnly;
  const orderSide: PerpSide = buys ? "long" : "short";
  const markTicks = input.markUsd !== null && input.markUsd > 0 ? ticksFromUsd(input.markUsd.toFixed(12), units, "ceil") : null;
  const farTicks = markTicks !== null ? (markTicks * BigInt(LIMIT_FAR_BPS)) / 10_000n : null;
  const best = tifMakerOnly(input.tif) ? bestPriceOf(orderSide, input.book ?? null) : null;

  const rungs: ScaleRung[] = [];
  let totalNotionalMicro = 0n;
  let totalLotsCheck = 0n;
  let minPriceUsd = Infinity;
  let maxPriceUsd = 0;
  let minRungMicro: bigint | null = null;

  for (let i = 0; i < input.count; i += 1) {
    const priceTicks = ticks[i]!;
    const sizeLots = lots[i]!;
    const priceUsd = usdFromTicks(priceTicks, units);
    const notionalMicro = notionalMicroOf(sizeLots, priceTicks, units);
    const notionalUsd = Number(notionalMicro) / QUOTE;
    if (minRungMicro === null || notionalMicro < minRungMicro) minRungMicro = notionalMicro;
    if (markTicks !== null && farTicks !== null) {
      if (buys ? priceTicks > markTicks + farTicks : priceTicks < markTicks - farTicks) return { ok: false, issue: "LIMIT_FAR" };
    }
    if (best !== null && (buys ? priceUsd >= best : priceUsd <= best)) return { ok: false, issue: "POST_ONLY_CROSS" };
    if (priceUsd < minPriceUsd) minPriceUsd = priceUsd;
    if (priceUsd > maxPriceUsd) maxPriceUsd = priceUsd;
    totalNotionalMicro += notionalMicro;
    totalLotsCheck += sizeLots;
    rungs.push({
      index: i,
      priceTicks,
      priceUsd,
      sizeLots,
      sizeUnits: unitsTextFromLots(sizeLots, units.baseLotsDecimals),
      notionalMicro,
      notionalUsd,
    });
  }

  if (minRungMicro === null || minRungMicro < MIN_NOTIONAL_MICRO) {
    const weightSum = weights.reduce((acc, w) => acc + w, 0n);
    const minWeight = weights.reduce((min, w) => (w < min ? w : min), weights[0]!);
    /* Approximate minimum total notional so the lightest rung reaches $1. */
    const minTotalUsd = Math.ceil((MIN_ORDER_NOTIONAL_USD * Number(weightSum)) / Number(minWeight));
    return { ok: false, issue: "RUNG_BELOW_MINIMUM", minTotalUsd };
  }

  const totalUnits = unitsTextFromLots(totalLotsCheck, units.baseLotsDecimals);
  const totalUnitsNum = Number(totalUnits);
  const totalNotionalUsd = Number(totalNotionalMicro) / QUOTE;
  const averageUsd = totalUnitsNum > 0 ? totalNotionalUsd / totalUnitsNum : (minPriceUsd + maxPriceUsd) / 2;

  return {
    ok: true,
    side: input.side,
    tif: input.tif,
    shape: input.shape,
    reduceOnly,
    rungs,
    totalLots: totalLotsCheck,
    totalUnits,
    totalNotionalMicro,
    totalNotionalUsd,
    averageUsd,
    minPriceUsd,
    maxPriceUsd,
  };
}

/**
 * Total base lots that fit inside `totalNotionalMicro` across the weighted price range `fromTicks..toTicks`, rounded
 * down so the resulting scale notional never exceeds what the person typed.
 */
export function scaleTotalLotsForNotional(
  totalNotionalMicro: bigint,
  fromTicks: bigint,
  toTicks: bigint,
  count: number,
  shape: ScaleShape,
  units: PerpUnits,
): bigint | null {
  if (totalNotionalMicro <= 0n || !unitsValid(units) || !Number.isInteger(count) || count < MIN_SCALE_RUNGS || count > MAX_SCALE_RUNGS) return null;
  const ticks = scalePriceTicks(fromTicks, toTicks, count);
  if (!ticks) return null;
  const weights = scaleWeights(count, shape);
  let weightedTickSum = 0n;
  let weightSum = 0n;
  for (let i = 0; i < count; i += 1) {
    weightedTickSum += weights[i]! * ticks[i]!;
    weightSum += weights[i]!;
  }
  const tickSize = BigInt(units.tickSize);
  if (weightedTickSum <= 0n || tickSize <= 0n) return null;
  /* Approximate total lots = totalNotionalMicro * weightSum / (weightedTickSum * tickSize). */
  let lots = (totalNotionalMicro * weightSum) / (weightedTickSum * tickSize);
  if (lots <= 0n) return null;
  /* Verify exact sum of allocated rungs does not exceed `totalNotionalMicro` due to largest-remainder rounding. */
  const sumAt = (candidate: bigint) => {
    const alloc = allocateLots(candidate, weights);
    let total = 0n;
    for (let i = 0; i < count; i += 1) total += notionalMicroOf(alloc[i]!, ticks[i]!, units);
    return total;
  };
  while (lots > 0n && sumAt(lots) > totalNotionalMicro) lots -= 1n;
  return lots > 0n ? lots : null;
}

/** Default chunk sizes (rungs per Solana transaction) tuned for packet byte ceilings and compute headroom. */
export const SCALE_CHUNK_V1 = 10;
export const SCALE_CHUNK_LEGACY_FLIGHT = 8;
export const SCALE_CHUNK_LEGACY_DIRECT = 12;

/** Splits a sequence of items into contiguous chunks of at most `chunkSize` each. */
export function splitIntoChunks<T>(items: readonly T[], chunkSize: number): readonly (readonly T[])[] {
  const size = Math.max(1, Math.floor(chunkSize));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
