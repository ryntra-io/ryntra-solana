/**
 * The futures agent's next move, from what the chain and Phoenix say now — the whole of its judgement, pure.
 *
 * One position, carried from open to close, then the money home:
 * - **Open.** No position yet: her side, or the day's (the mark above yesterday's is a long, under it a short); the
 *   position is the margin in Phoenix times her leverage, a little under it so fees and the price's move still fit; her
 *   stop (and take) stand on the position at once — Phoenix holds them whether the agent is there or not.
 * - **Carry.** The stop or the take missing → put them back. The price past her stop while the position still stands →
 *   close it now, reduce-only (the agent leaves by itself; Phoenix's own stop may be a moment late).
 * - **Close and bring home.** The term over, the position closed by its stop or take, or her stop: close what stands,
 *   withdraw what is free, send every USDC of the vault to her, hand the delegate back to the vault. Done.
 *
 * The agent acts only while the trader's delegate is its own key. Her stop hands it back to the vault: from then on the
 * only thing left to it is bringing the money home through the return policy.
 */

import { ticksFromUsd, worstPriceUsd, DEFAULT_PERP_SLIPPAGE_BPS, type PerpUnits } from "../phoenix/orders-model.ts";
import { FUTURES_MARGIN_MIN_MICRO, OPEN_ROOM_BPS, type FuturesTerms } from "./terms.ts";
export { OPEN_ROOM_BPS } from "./terms.ts";

export type Side = "long" | "short";

/** Where a futures agent stands in its own life. */
export type FuturesStatus = "working" | "stopping" | "returning" | "done";
export const FUTURES_STATUSES: readonly FuturesStatus[] = ["working", "stopping", "returning", "done"];

/** What the agent opened, as its record keeps it once the chain confirmed it. */
export type Opened = Readonly<{ side: Side; lots: bigint; entryUsd: number; stopUsd: number; takeUsd: number | null; at: number }>;

/** Live TWAP execution state tracked alongside the agent record. */
export type TwapProgress = Readonly<{
  side: Side | null;
  totalSlices: number;
  doneSlices: number;
  lastSliceAt: number | null;
  targetNotionalMicro: bigint;
  pendingSignature: string | null;
  pendingAt?: number | null;
  pendingSliceIndex?: number | null;
}>;

/** The market as Phoenix reads it now. */
export type MarketNow = Readonly<{ markUsd: number; prevDayMarkUsd: number | null; units: PerpUnits; maxLeverage: number | null }>;

/** Whose key trades the vault's account now: the agent's, the vault itself (her stop, or the agent stepped aside), or another. */
export type DelegateNow = "agent" | "vault" | "other";

export type Facts = Readonly<{
  nowSeconds: bigint;
  /** Epoch ms for TWAP interval gating; defaults to `Number(nowSeconds) * 1000` when omitted. */
  nowMs?: number;
  status: FuturesStatus;
  opened: Opened | null;
  /** TWAP progress state when `terms.twap` is active; null or omitted for single-entry agents. */
  twap?: TwapProgress | null;
  /** Signed base lots on the market: above zero a long, under it a short; 0 — none. Null — not read. */
  positionLots: bigint | null;
  /** The position's average entry, when Phoenix says. */
  entryUsd: number | null;
  /** How many TP/SL stand on the trader's account. */
  conditionals: number;
  /** What the trader account may withdraw now, micro-dollars; null — not read. */
  freeMicro: bigint | null;
  /** Total Phoenix collateral on the trader account, micro-dollars (may be negative); used for live TWAP equity checks. */
  collateralMicro?: bigint | null;
  /** USDC waiting in the vault's own account on its way to her. */
  vaultUsdcMicro: bigint;
  delegate: DelegateNow | null;
  market: MarketNow | null;
}>;

export type Move =
  | Readonly<{ kind: "open"; side: Side; lots: bigint; worstTicks: bigint; stopTicks: bigint; takeTicks: bigint | null; entryUsd: number; stopUsd: number; takeUsd: number | null; sliceIndex?: number; totalSlices?: number }>
  | Readonly<{ kind: "slice"; side: Side; lots: bigint; worstTicks: bigint; stopTicks: bigint; takeTicks: bigint | null; entryUsd: number; stopUsd: number; takeUsd: number | null; sliceIndex: number; totalSlices: number }>
  | Readonly<{ kind: "protect"; side: Side; stopTicks: bigint; takeTicks: bigint | null }>
  | Readonly<{ kind: "close"; side: Side; lots: bigint; worstTicks: bigint; reason: "stop" | "take" | "term" | "stopping" }>
  /** Out of Phoenix into the vault, and on to her in the same execution: what is free and what already waits. */
  | Readonly<{ kind: "withdraw"; freeMicro: bigint; homeMicro: bigint }>
  | Readonly<{ kind: "send"; homeMicro: bigint }>
  | Readonly<{ kind: "handBack" }>
  | Readonly<{ kind: "done"; reason: "home" }>
  | Readonly<{ kind: "hold"; reason?: "priceLimit" | "interval" | "pendingSlice" }>
  | Readonly<{ kind: "wait"; reason: "unread" | "notOurs" | "herClose" }>;

/** The slippage the agent's market orders allow: the engine's own default. */
export const AGENT_SLIPPAGE_BPS = DEFAULT_PERP_SLIPPAGE_BPS;

const PRICE_DECIMALS = 12;
const PRICE_MICRO_DIV = 1_000_000n;

const priceText = (usd: number) => (usd > 0 && Number.isFinite(usd) ? usd.toFixed(PRICE_DECIMALS).replace(/\.?0+$/, "") : null);
/** A price in the market's ticks, rounded the way asked; null for a price that is not one. */
export const ticksAt = (usd: number, units: PerpUnits, rounding: "floor" | "ceil"): bigint | null => {
  const text = priceText(usd);
  return text ? ticksFromUsd(text, units, rounding) : null;
};

/** Exact 12-decimal scaled integer representation of a positive USD price without float multiplication overflow. */
function scaledPrice12(priceUsd: number): bigint {
  if (!(priceUsd > 0) || !Number.isFinite(priceUsd)) return 0n;
  const fixed = priceUsd.toFixed(PRICE_DECIMALS);
  const dot = fixed.indexOf(".");
  const whole = dot === -1 ? fixed : fixed.slice(0, dot);
  const frac = dot === -1 ? "0".repeat(PRICE_DECIMALS) : fixed.slice(dot + 1).padEnd(PRICE_DECIMALS, "0").slice(0, PRICE_DECIMALS);
  return BigInt(whole) * 10n ** BigInt(PRICE_DECIMALS) + BigInt(frac);
}

/** The side the agent takes: hers, or the day's. */
export function sideFor(terms: Pick<FuturesTerms, "side">, market: Pick<MarketNow, "markUsd" | "prevDayMarkUsd">): Side {
  if (terms.side !== "auto") return terms.side;
  return market.prevDayMarkUsd !== null && market.markUsd < market.prevDayMarkUsd ? "short" : "long";
}

/** Her stop and take as prices from the entry: a long's stop under it, its take above; a short's the other way. */
export function legsFrom(side: Side, entryUsd: number, terms: Pick<FuturesTerms, "stopPercent" | "takePercent">): Readonly<{ stopUsd: number; takeUsd: number | null }> {
  const sign = side === "long" ? 1 : -1;
  const stopUsd = entryUsd * (1 - (sign * terms.stopPercent) / 100);
  const takeUsd = terms.takePercent === null ? null : entryUsd * (1 + (sign * terms.takePercent) / 100);
  return { stopUsd, takeUsd };
}

/** Whole base lots for an exact notional in micro-dollars at `priceUsd`, rounded down. */
export function lotsForNotional(notionalMicro: bigint, priceUsd: number, units: PerpUnits): bigint {
  if (!(priceUsd > 0) || notionalMicro <= 0n) return 0n;
  const priceScaled = scaledPrice12(priceUsd);
  if (priceScaled <= 0n) return 0n;
  const scale = units.baseLotsDecimals >= 0 ? 10n ** BigInt(units.baseLotsDecimals) : 1n;
  const down = units.baseLotsDecimals < 0 ? 10n ** BigInt(-units.baseLotsDecimals) : 1n;
  return (notionalMicro * PRICE_MICRO_DIV * scale) / (priceScaled * down);
}

/** Notional in micro-dollars of `absLots` at `priceUsd`. */
export function notionalMicroOfLots(absLots: bigint, priceUsd: number, units: PerpUnits): bigint {
  if (absLots <= 0n || !(priceUsd > 0)) return 0n;
  const priceScaled = scaledPrice12(priceUsd);
  if (priceScaled <= 0n) return 0n;
  const scale = units.baseLotsDecimals >= 0 ? 10n ** BigInt(units.baseLotsDecimals) : 1n;
  const down = units.baseLotsDecimals < 0 ? 10n ** BigInt(-units.baseLotsDecimals) : 1n;
  return (absLots * priceScaled * down) / (scale * PRICE_MICRO_DIV);
}

/** The position's size: the margin times the leverage, less the room, at the mark — whole base lots, rounded down. */
export function lotsFor(marginMicro: bigint, leverage: number, markUsd: number, units: PerpUnits): bigint {
  if (!(markUsd > 0) || marginMicro <= 0n || leverage < 1) return 0n;
  const notionalMicro = (marginMicro * BigInt(leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n;
  return lotsForNotional(notionalMicro, markUsd, units);
}

/** Whether the mark is past the price: a long's stop is crossed at or under it, a short's at or over it. */
const pastStop = (side: Side, markUsd: number, stopUsd: number) => (side === "long" ? markUsd <= stopUsd : markUsd >= stopUsd);
const pastTake = (side: Side, markUsd: number, takeUsd: number | null) => takeUsd !== null && (side === "long" ? markUsd >= takeUsd : markUsd <= takeUsd);

/** The worst price a close of `held` takes: a long's close sells, under the mark; a short's buys back, above it. */
export function worstCloseTicks(held: Side, market: Pick<MarketNow, "markUsd" | "units">): bigint | null {
  const closeSide: Side = held === "long" ? "short" : "long";
  return ticksAt(worstPriceUsd(closeSide, market.markUsd, AGENT_SLIPPAGE_BPS), market.units, closeSide === "long" ? "ceil" : "floor");
}

function closeMove(side: Side, lots: bigint, market: MarketNow, reason: "stop" | "take" | "term" | "stopping"): Move {
  const worstTicks = worstCloseTicks(side, market);
  if (worstTicks === null) return { kind: "wait", reason: "unread" };
  return { kind: "close", side, lots, worstTicks, reason };
}

/** The money home, step by step: what is free out of Phoenix and on to her, then what waits, then the key handed back. */
function homeward(facts: Facts): Move {
  if (facts.freeMicro === null) return { kind: "wait", reason: "unread" };
  if (facts.freeMicro > 0n) return { kind: "withdraw", freeMicro: facts.freeMicro, homeMicro: facts.freeMicro + facts.vaultUsdcMicro };
  if (facts.vaultUsdcMicro > 0n) return { kind: "send", homeMicro: facts.vaultUsdcMicro };
  if (facts.delegate === "agent") return { kind: "handBack" };
  return { kind: "done", reason: "home" };
}

function nextTwapMove(terms: FuturesTerms, facts: Facts, market: MarketNow, held: Side | null, size: bigint): Move {
  const rule = terms.twap!;
  const progress: TwapProgress = facts.twap ?? {
    side: held ?? (terms.side === "auto" ? null : terms.side),
    totalSlices: rule.slices,
    doneSlices: 0,
    lastSliceAt: null,
    targetNotionalMicro: (terms.marginMicro * BigInt(terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n,
    pendingSignature: null,
  };
  if (progress.pendingSignature !== null) return { kind: "hold", reason: "pendingSlice" };
  if (progress.doneSlices >= progress.totalSlices) return { kind: "hold" };

  const heldEntry = facts.entryUsd ?? facts.opened?.entryUsd ?? market.markUsd;
  const heldCostMicro = held !== null ? notionalMicroOfLots(size, heldEntry, market.units) : 0n;
  /* Anti-overshoot: if on-chain filled notional already reached 98%+ of target, stop adding slices. */
  if (held !== null && heldCostMicro >= (progress.targetNotionalMicro * 98n) / 100n) return { kind: "hold" };

  const nowMs = facts.nowMs ?? Number(facts.nowSeconds) * 1000;
  if (progress.lastSliceAt !== null && nowMs - progress.lastSliceAt < rule.intervalSeconds * 1000) {
    return { kind: "hold", reason: "interval" };
  }

  const side: Side = held ?? progress.side ?? sideFor(terms, market);
  if (rule.priceLimitUsd !== null) {
    const blocked = side === "long" ? market.markUsd > rule.priceLimitUsd : market.markUsd < rule.priceLimitUsd;
    if (blocked) return { kind: "hold", reason: "priceLimit" };
  }

  const remainingSlices = BigInt(progress.totalSlices - progress.doneSlices);
  const remainingNotionalMicro = progress.targetNotionalMicro > heldCostMicro ? progress.targetNotionalMicro - heldCostMicro : 0n;
  let sliceNotionalMicro = remainingNotionalMicro / remainingSlices;
  /* Compute live affordability from total Phoenix collateral + unrealized PnL (freeMicro is 0n while any position is open). */
  if (facts.collateralMicro !== undefined && facts.collateralMicro !== null) {
    let unrealizedPnlMicro = 0n;
    if (held !== null) {
      const markNotionalMicro = notionalMicroOfLots(size, market.markUsd, market.units);
      unrealizedPnlMicro = held === "long" ? markNotionalMicro - heldCostMicro : heldCostMicro - markNotionalMicro;
    }
    const equityMicro = facts.collateralMicro + unrealizedPnlMicro;
    const maxTotalNotionalMicro = equityMicro > 0n ? (equityMicro * BigInt(terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n : 0n;
    const affordableDeltaMicro = maxTotalNotionalMicro > heldCostMicro ? maxTotalNotionalMicro - heldCostMicro : 0n;
    if (affordableDeltaMicro < sliceNotionalMicro) sliceNotionalMicro = affordableDeltaMicro;
  } else if (facts.freeMicro !== null && (held === null || facts.freeMicro > 0n)) {
    const affordableMicro = (facts.freeMicro * BigInt(terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n;
    if (affordableMicro < sliceNotionalMicro) sliceNotionalMicro = affordableMicro;
  }
  const sliceLots = lotsForNotional(sliceNotionalMicro, market.markUsd, market.units);
  const actualSliceMicro = notionalMicroOfLots(sliceLots, market.markUsd, market.units);
  if (sliceLots <= 0n || actualSliceMicro < FUTURES_MARGIN_MIN_MICRO) {
    return held === null ? homeward(facts) : { kind: "hold" };
  }

  const rawWorstUsd = worstPriceUsd(side, market.markUsd, rule.slippageBps);
  const worstUsd =
    rule.priceLimitUsd !== null
      ? side === "long"
        ? Math.min(rawWorstUsd, rule.priceLimitUsd)
        : Math.max(rawWorstUsd, rule.priceLimitUsd)
      : rawWorstUsd;
  const worstTicks = ticksAt(worstUsd, market.units, side === "long" ? "floor" : "ceil");
  const nextTotalLots = size + sliceLots;
  const blendedEntryUsd =
    held === null ? market.markUsd : (Number(size) * heldEntry + Number(sliceLots) * market.markUsd) / Number(nextTotalLots);
  const legs = legsFrom(side, blendedEntryUsd, terms);
  /* Ensure refreshed SL/TP remain strictly on the valid side of live mark price. */
  if (pastStop(side, market.markUsd, legs.stopUsd)) {
    return held !== null ? closeMove(held, size, market, "stop") : { kind: "hold" };
  }
  if (pastTake(side, market.markUsd, legs.takeUsd)) {
    return held !== null ? closeMove(held, size, market, "take") : { kind: "hold" };
  }
  const stopTicks = ticksAt(legs.stopUsd, market.units, side === "long" ? "ceil" : "floor");
  const takeTicks = legs.takeUsd === null ? null : ticksAt(legs.takeUsd, market.units, side === "long" ? "floor" : "ceil");
  if (worstTicks === null || stopTicks === null || (legs.takeUsd !== null && takeTicks === null)) return { kind: "wait", reason: "unread" };

  const sliceIndex = progress.doneSlices + 1;
  if (held === null) {
    return {
      kind: "open",
      side,
      lots: sliceLots,
      worstTicks,
      stopTicks,
      takeTicks,
      entryUsd: blendedEntryUsd,
      stopUsd: legs.stopUsd,
      takeUsd: legs.takeUsd,
      sliceIndex,
      totalSlices: progress.totalSlices,
    };
  }
  return {
    kind: "slice",
    side,
    lots: sliceLots,
    worstTicks,
    stopTicks,
    takeTicks,
    entryUsd: blendedEntryUsd,
    stopUsd: legs.stopUsd,
    takeUsd: legs.takeUsd,
    sliceIndex,
    totalSlices: progress.totalSlices,
  };
}

export function nextMove(terms: FuturesTerms, facts: Facts): Move {
  if (facts.status === "done") return { kind: "done", reason: "home" };
  if (facts.positionLots === null || facts.delegate === null) return { kind: "wait", reason: "unread" };
  /* Another delegate than ours and not the vault: the vault's owner named it — only she can — so it is hers to run. */
  if (facts.delegate === "other") return { kind: "wait", reason: "notOurs" };
  const lots = facts.positionLots;
  const held: Side | null = lots > 0n ? "long" : lots < 0n ? "short" : null;
  const size = lots < 0n ? -lots : lots;

  const termOver = facts.nowSeconds >= terms.expiresAt;
  const closedByLeg = facts.opened !== null && held === null;
  const ending = facts.status === "stopping" || facts.status === "returning" || termOver || closedByLeg || (facts.delegate === "vault" && facts.opened === null);
  if (ending) {
    if (held !== null) {
      /* Her stop hands the key back first: the position is then hers to close (her stop does it in the same signature). */
      if (facts.delegate !== "agent") return { kind: "wait", reason: "herClose" };
      if (!facts.market) return { kind: "wait", reason: "unread" };
      return closeMove(held, size, facts.market, facts.status === "stopping" ? "stopping" : "term");
    }
    return homeward(facts);
  }
  /* If the owner took the delegate back to the vault while holding a position, wait cleanly instead of failing every pass. */
  if (facts.delegate !== "agent") return { kind: "wait", reason: "herClose" };

  if (!facts.market) return { kind: "wait", reason: "unread" };
  const market = facts.market;

  /* Safety checks on any open position ALWAYS preempt further TWAP slicing. */
  if (held !== null) {
    const entry = facts.opened?.entryUsd ?? facts.entryUsd ?? market.markUsd;
    const legs = facts.opened && facts.opened.side === held ? { stopUsd: facts.opened.stopUsd, takeUsd: facts.opened.takeUsd } : legsFrom(held, entry, terms);
    if (pastStop(held, market.markUsd, legs.stopUsd)) return closeMove(held, size, market, "stop");
    if (pastTake(held, market.markUsd, legs.takeUsd)) return closeMove(held, size, market, "take");
    if (facts.conditionals === 0) {
      const stopTicks = ticksAt(legs.stopUsd, market.units, held === "long" ? "ceil" : "floor");
      const takeTicks = legs.takeUsd === null ? null : ticksAt(legs.takeUsd, market.units, held === "long" ? "floor" : "ceil");
      if (stopTicks === null) return { kind: "wait", reason: "unread" };
      return { kind: "protect", side: held, stopTicks, takeTicks };
    }
    if (terms.twap) return nextTwapMove(terms, facts, market, held, size);
    return { kind: "hold" };
  }

  if (terms.twap) return nextTwapMove(terms, facts, market, null, 0n);

  const side = sideFor(terms, market);
  const margin = facts.freeMicro ?? terms.marginMicro;
  const openLots = lotsFor(margin, terms.leverage, market.markUsd, market.units);
  /* Too little for one lot of this market: nothing will ever open, so the money goes home the way it came. */
  if (openLots <= 0n) return homeward(facts);
  const worstTicks = ticksAt(worstPriceUsd(side, market.markUsd, AGENT_SLIPPAGE_BPS), market.units, side === "long" ? "ceil" : "floor");
  const legs = legsFrom(side, market.markUsd, terms);
  /* A long's stop sells: rounded up, never under her price; a short's buys back: rounded down. The take, the other way. */
  const stopTicks = ticksAt(legs.stopUsd, market.units, side === "long" ? "ceil" : "floor");
  const takeTicks = legs.takeUsd === null ? null : ticksAt(legs.takeUsd, market.units, side === "long" ? "floor" : "ceil");
  if (worstTicks === null || stopTicks === null || (legs.takeUsd !== null && takeTicks === null)) return { kind: "wait", reason: "unread" };
  return { kind: "open", side, lots: openLots, worstTicks, stopTicks, takeTicks, entryUsd: market.markUsd, stopUsd: legs.stopUsd, takeUsd: legs.takeUsd };
}

/** What the position is worth to her now against what she put in: its profit or loss in micro-dollars, at the mark. */
export function pnlMicro(input: Readonly<{ marginMicro: bigint; collateralMicro: bigint | null; positionLots: bigint; entryUsd: number | null; markUsd: number | null; units: PerpUnits | null }>): bigint | null {
  if (input.collateralMicro === null) return null;
  let open = 0n;
  if (input.positionLots !== 0n) {
    if (input.entryUsd === null || input.markUsd === null || !input.units) return null;
    const base = Number(input.positionLots) / 10 ** input.units.baseLotsDecimals;
    open = BigInt(Math.round(base * (input.markUsd - input.entryUsd) * 1_000_000));
  }
  return input.collateralMicro + open - input.marginMicro;
}
