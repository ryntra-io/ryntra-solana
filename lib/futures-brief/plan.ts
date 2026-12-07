/**
 * A draft plan for a candidate: the side, the zone to enter in, where the idea is wrong (the stop), the
 * target and the size. The size is counted from the zone's worst edge, so a fill anywhere in the zone loses no more
 * than the named risk at the stop. No ceiling of Ryntra's on the size: the risk is the person's, the
 * size follows from it, and what the book or the margin make of that size is said as a fact, never by cutting it. A
 * draft is numbers for a person to read — never an order.
 */

import { lotUnits, tickUsd, type FuturesBook, type FuturesMarket } from "../phoenix/market-data.ts";
import { depthFor, figure, sideDepthUsd } from "./metrics.ts";
import type { BriefInput, Figure, Level, MarketMetrics, PlanDraft, PlanMethod } from "./types.ts";

/** The least reward over risk a draft is kept at, counted from the zone's worst edge. */
export const MIN_REWARD_RISK = 1.5;
/** A target the levels do not give is this many risks away from the zone's worst edge. */
export const R_MULTIPLE_TARGET = 2;
/** The momentum stop when no level stands between one and two and a half hour's ranges away. */
const MOMENTUM_STOP_ATR = 1.5;
/** The estimated liquidation lies past the stop by at least this share of the stop's distance, at the suggested leverage. */
export const LIQUIDATION_BUFFER = 0.5;

/** What a plan stands on: the method, the side and, for a level or a break, that level. */
export type Setup = Readonly<{ method: PlanMethod; side: "long" | "short"; level: Level | null }>;

export type PlanResult = Readonly<{ ok: true; plan: PlanDraft; levels: readonly Level[] }> | Readonly<{ ok: false; code: "NO_PLAN" | "LOW_REWARD_RISK" }>;

/** The market's facts a plan is counted with; the last three may be missing — the numbers they feed are then null. */
export type PlanMarket = Pick<FuturesMarket, "baseLotsDecimals" | "leverageTiers" | "maxLeverage" | "takerRate"> & Partial<Pick<FuturesMarket, "tickSize" | "makerRate" | "maintenanceRatio">>;

/** What a plan is told beyond the market: when the markets were read, the running funding, Ryntra's builder fee. */
export type PlanFacts = Readonly<{ marketsAt?: number; fundingNow?: Figure | null; builderBps?: BriefInput["builderBps"] }>;

/** The leverage of the tier a size falls in (tiers smallest first; the last has no ceiling). */
export function leverageFor(market: Pick<FuturesMarket, "leverageTiers" | "maxLeverage">, units: number): number | null {
  const tiers = market.leverageTiers ?? [];
  for (const tier of tiers) if (tier.maxSizeUnits === null || units <= tier.maxSizeUnits) return tier.maxLeverage;
  return tiers.length ? tiers[tiers.length - 1]!.maxLeverage : (market.maxLeverage ?? null);
}

/**
 * The estimated liquidation price of one position held alone on its own margin. Phoenix's rule, as its SDK's margin
 * calculator counts it (`lib/phoenix/margin.ts` runs that calculator for the ticket; `market-data.ts` reads
 * `maintenanceRatio`): the initial margin of a position is its value at the mark over the tier's leverage, the
 * maintenance margin is `maintenanceRatio` of that, and the account is liquidated when its collateral with the
 * position's result falls to the maintenance margin. With the margin posted for a leverage `L` — the entry's value
 * over `L` — that is, for a long, entry × (1 − 1/L) ÷ (1 − ratio ÷ tier leverage), and for a short
 * entry × (1 + 1/L) ÷ (1 + ratio ÷ tier leverage). Fees and funding are left out; other positions and collateral of the
 * account move it — the Review's figure before a signature is Phoenix's own. Null when a long has none (L = 1).
 */
export function liquidationEstimate(side: "long" | "short", entry: number, leverage: number, tierLeverage: number, maintenanceRatio: number): number | null {
  if (!(entry > 0) || !(leverage >= 1) || !(tierLeverage >= 1) || !(maintenanceRatio > 0) || maintenanceRatio > 1) return null;
  const keep = maintenanceRatio / tierLeverage;
  const price = side === "long" ? (entry * (1 - 1 / leverage)) / (1 - keep) : (entry * (1 + 1 / leverage)) / (1 + keep);
  return price > 0 && Number.isFinite(price) ? price : null;
}

/**
 * The highest whole leverage, up to the tier's, at which the estimated liquidation lies past the stop by
 * `LIQUIDATION_BUFFER` of the stop's distance; null when none does.
 */
export function leverageBeyondStop(side: "long" | "short", entry: number, stop: number, tierLeverage: number, maintenanceRatio: number): number | null {
  const room = Math.abs(entry - stop) * LIQUIDATION_BUFFER;
  for (let leverage = Math.floor(tierLeverage); leverage >= 1; leverage -= 1) {
    const liquidation = liquidationEstimate(side, entry, leverage, tierLeverage, maintenanceRatio);
    if (side === "long" ? liquidation === null || liquidation <= stop - room : liquidation !== null && liquidation >= stop + room) return leverage;
  }
  return null;
}

/** The nearest level beyond `from` the way the plan goes. */
function targetLevel(levels: readonly Level[], side: "long" | "short", from: number): Level | null {
  const ahead = levels.filter((level) => (side === "long" ? level.price.value > from : level.price.value < from));
  ahead.sort((a, b) => Math.abs(a.price.value - from) - Math.abs(b.price.value - from));
  return ahead[0] ?? null;
}

/** The nearest level behind the entry whose cancel price is one to two and a half ranges away: a momentum plan's stop. */
function stopLevel(levels: readonly Level[], side: "long" | "short", mid: number, atr: number): Level | null {
  const behind = levels.filter((level) => {
    const distance = side === "long" ? mid - level.cancel.price : level.cancel.price - mid;
    return (side === "long" ? level.role === "support" : level.role === "resistance") && distance >= atr && distance <= atr * 2.5;
  });
  behind.sort((a, b) => Math.abs(a.price.value - mid) - Math.abs(b.price.value - mid));
  return behind[0] ?? null;
}

/**
 * The draft for a setup. A bounce enters within a quarter range of the level and is wrong a tenth of a range past its
 * cancel price; a break enters within half a range past yesterday's extreme and is wrong past its cancel; momentum enters
 * within half a range of the price and is wrong at a level behind it or one and a half ranges away. The target is the
 * nearest level ahead, else two risks away. Every price is put on the market's tick. Risk, reward and size are counted
 * from the zone's worst edge — a long's high, a short's low; a draft below `MIN_REWARD_RISK` there is not kept. A price
 * already at the stop or past it is no plan: the idea is wrong before it starts.
 *
 * The entry is a fill now only with the price in the zone; otherwise it is an order resting at the zone, and no
 * slippage is stated for it. The book is walked for the plan's own notional; a book that cannot fill it gives no
 * slippage figure. The size is never cut.
 */
export function planFor(setup: Setup, metrics: Pick<MarketMetrics, "price" | "atr1h" | "levels" | "fundingAnnualPercent">, market: PlanMarket, book: FuturesBook | null | undefined, riskUsd: number, facts: PlanFacts = {}): PlanResult {
  if (!metrics.price || !metrics.atr1h || !(metrics.atr1h.value > 0) || !(riskUsd > 0)) return { ok: false, code: "NO_PLAN" };
  const price = metrics.price.value;
  const atr = metrics.atr1h.value;
  const long = setup.side === "long";
  const sign = long ? 1 : -1;
  const tick = market.tickSize == null ? null : tickUsd({ tickSize: market.tickSize, baseLotsDecimals: market.baseLotsDecimals });
  const snap = (value: number): number => (tick === null ? value : Number((Math.round(value / tick) * tick).toPrecision(12)));
  let low: number;
  let high: number;
  let stop: number;
  let stopRule: PlanDraft["stopRule"] = "level_cancel";
  const used: Level[] = [];
  if (setup.method === "momentum") {
    low = long ? price - atr * 0.5 : price;
    high = long ? price : price + atr * 0.5;
    const middle = (low + high) / 2;
    const behind = stopLevel(metrics.levels, setup.side, middle, atr);
    if (behind) {
      stop = behind.cancel.price - sign * atr * 0.1;
      used.push(behind);
    } else {
      stop = middle - sign * atr * MOMENTUM_STOP_ATR;
      stopRule = "atr_multiple";
    }
  } else {
    const level = setup.level;
    if (!level) return { ok: false, code: "NO_PLAN" };
    const width = setup.method === "breakout" ? atr * 0.5 : atr * 0.25;
    const at = level.price.value;
    low = long ? at : at - width;
    high = long ? at + width : at;
    stop = level.cancel.price - sign * atr * 0.1;
    used.push(level);
  }
  low = snap(low);
  high = snap(high);
  stop = snap(stop);
  const mid = (low + high) / 2;
  /* The zone's edge farthest from the stop: where a fill loses the most. */
  const worst = long ? high : low;
  const perUnit = Math.abs(worst - stop);
  if (!(perUnit > 0) || low > high || (long ? stop >= low || price <= stop : stop <= high || price >= stop)) return { ok: false, code: "NO_PLAN" };
  const ahead = targetLevel(
    metrics.levels.filter((level) => !used.includes(level)),
    setup.side,
    worst,
  );
  const target = snap(ahead ? ahead.price.value : worst + sign * perUnit * R_MULTIPLE_TARGET);
  const targetRule: PlanDraft["targetRule"] = !ahead ? "r_multiple" : ahead.method === "prev_day_high" || ahead.method === "prev_day_low" ? "prev_day_extreme" : "level";
  const rewardRisk = Math.abs(target - worst) / perUnit;
  /* A tick's rounding of the target is not a reason to drop a plan that stands exactly at the least. */
  if (rewardRisk < MIN_REWARD_RISK - 1e-9) return { ok: false, code: "LOW_REWARD_RISK" };
  if (ahead) used.push(ahead);
  /* Down to the market's lot: whole lots over the lots in a unit, so the size is the lot's own decimal, not a float's tail. */
  const lot = lotUnits(market);
  const raw = riskUsd / perUnit;
  const lots = lot ? Math.floor(raw / lot + 1e-9) : null;
  const sizeUnits = !lot || lots === null ? raw : lot >= 1 ? lots * lot : lots / Math.round(1 / lot);
  if (!(sizeUnits > 0)) return { ok: false, code: "NO_PLAN" };

  /* Where the price stands against the zone, and so how the entry is assumed. */
  /* A price within half a tick of an edge is at that edge: the zone's edges are on the tick, the mark need not be. */
  const slack = tick === null ? 0 : tick / 2;
  const where: PlanDraft["priceVsZone"]["where"] = price >= low - slack && price <= high + slack ? "in" : (long ? price > high : price < low) ? "target_side" : "stop_side";
  const entryOrder: PlanDraft["entryOrder"] = where === "in" ? "market" : "resting";
  const entryPrice = where === "in" ? price : where === "target_side" ? worst : long ? low : high;
  const notionalUsd = sizeUnits * entryPrice;

  /* Leverage: the tier's as a fact, and the highest that keeps the estimated liquidation past the stop. */
  const at = facts.marketsAt ?? metrics.price.at;
  const maxLeverage = leverageFor(market, sizeUnits);
  const ratio = market.maintenanceRatio ?? null;
  const suggestedLeverage = maxLeverage !== null && ratio !== null ? leverageBeyondStop(setup.side, worst, stop, maxLeverage, ratio) : null;

  /* The book for the plan's own notional: the side the entry takes and the side its stop sells into. */
  const depth = depthFor(book, notionalUsd);
  const entrySide = long ? depth?.buy : depth?.sell;
  const bookFacts: PlanDraft["book"] =
    book && depth
      ? (() => {
          const entryDepth = sideDepthUsd(long ? book.asks : book.bids);
          const exitDepth = sideDepthUsd(long ? book.bids : book.asks);
          return { entryDepthUsd: figure(entryDepth, "phoenix.book", book.observedAt), exitDepthUsd: figure(exitDepth, "phoenix.book", book.observedAt), fills: entryDepth >= notionalUsd && exitDepth >= notionalUsd };
        })()
      : null;
  const entrySlippage: Figure | null = entryOrder === "market" && entrySide?.complete ? entrySide.slippage : null;

  /* Fees: Phoenix's on the entry by how it is assumed, its taker fee on the exit at the stop, and Ryntra's builder fee
     on an entry that takes liquidity — a resting entry pays the builder nothing, and the plan's stop and target are
     TP/SL legs, which never do (`lib/phoenix/orders.ts`, `orders-actions.ts`). */
  const entryLiquidity = entryOrder === "market" ? ("taker" as const) : ("maker" as const);
  const entryRate = entryOrder === "market" ? (market.takerRate ?? null) : (market.makerRate ?? null);
  const entryUsd = entryRate === null ? null : notionalUsd * entryRate;
  const exitUsd = market.takerRate == null ? null : sizeUnits * stop * market.takerRate;
  const builder = facts.builderBps ?? null;
  const builderUsd = builder === null ? null : entryOrder === "market" ? (notionalUsd * builder.bps) / 10_000 : 0;
  const feesUsd = entryUsd === null || exitUsd === null ? null : entryUsd + exitUsd + (builderUsd ?? 0);

  const funding = facts.fundingNow ?? metrics.fundingAnnualPercent ?? null;
  return {
    ok: true,
    levels: used,
    plan: {
      side: setup.side,
      method: setup.method,
      entry: { low, high, mid },
      priceVsZone: { where, price: metrics.price, distanceUsd: where === "in" ? 0 : Math.min(Math.abs(price - low), Math.abs(price - high)) },
      entryOrder,
      entryPrice,
      stop,
      stopRule,
      target,
      targetRule,
      rewardRisk,
      riskUsd: sizeUnits * perUnit,
      sizeUnits,
      notionalUsd,
      maxLeverage,
      marginAtMaxLeverageUsd: maxLeverage ? notionalUsd / maxLeverage : null,
      suggestedLeverage,
      marginAtSuggestedLeverageUsd: suggestedLeverage ? notionalUsd / suggestedLeverage : null,
      liquidationAtSuggestedLeverage: suggestedLeverage !== null && maxLeverage !== null && ratio !== null ? liquidationEstimate(setup.side, worst, suggestedLeverage, maxLeverage, ratio) : null,
      liquidationAtMaxLeverage: maxLeverage !== null && ratio !== null ? liquidationEstimate(setup.side, worst, maxLeverage, maxLeverage, ratio) : null,
      fees: { entryUsd, entryLiquidity, exitUsd, builderUsd },
      feesUsd,
      entrySlippage,
      book: bookFacts,
      fundingPerDayUsd: funding === null ? null : ((notionalUsd * funding.value) / 100 / 365) * sign,
      basis: {
        price: metrics.price,
        atr1h: metrics.atr1h,
        funding,
        maintenanceRatio: ratio === null ? null : figure(ratio, "phoenix.markets", at),
        builderBps: builder === null ? null : figure(builder.bps, "ryntra.builder", builder.at),
      },
    },
  };
}
