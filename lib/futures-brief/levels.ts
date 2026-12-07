/**
 * Price levels from Phoenix's candles: levels touched more than once, today's high and low, yesterday's.
 * Each level states the rule that made it and the rule that cancels it. Only closed bars make a level, and a turning
 * point counts only once `PIVOT_BARS` closed bars after it confirm it — a level is never drawn back in time and never
 * moves once fixed. Days are UTC days.
 */

import type { FuturesCandle } from "../phoenix/market-data.ts";
import { MS_1H, MS_DAY, closedBars, figure } from "./metrics.ts";
import type { Level } from "./types.ts";

/** Bars each side of a turning point: a high is the highest of seven closed 1h bars around it. */
export const PIVOT_BARS = 3;
/** A week of 1h bars. */
export const LEVEL_LOOKBACK_BARS = 168;
/** The fewest touches a level of turning points needs to be listed. */
export const MIN_TOUCHES = 2;
/** The levels kept each side of the price, nearest first. */
const PER_SIDE = 3;

/** The band a level is a band of: a quarter of the hour's range, at least 0.15 % of the price. */
export const toleranceOf = (price: number, atr: number | null): number => Math.max((atr ?? 0) * 0.25, price * 0.0015);

type Pivot = { price: number; confirmedAt: number };

/** Turning points of closed bars: a bar whose high (low) is the extreme of `PIVOT_BARS` bars each side. */
export function pivotsOf(closed: readonly FuturesCandle[], spanMs: number): Pivot[] {
  const out: Pivot[] = [];
  for (let index = PIVOT_BARS; index < closed.length - PIVOT_BARS; index += 1) {
    const bar = closed[index]!;
    const before = closed.slice(index - PIVOT_BARS, index);
    const after = closed.slice(index + 1, index + PIVOT_BARS + 1);
    const confirmedAt = closed[index + PIVOT_BARS]!.t + spanMs;
    /* Strictly beyond the bars before it, at least level with those after: a flat stretch is no turning point. */
    if (before.every((other) => other.h < bar.h) && after.every((other) => other.h <= bar.h)) out.push({ price: bar.h, confirmedAt });
    if (before.every((other) => other.l > bar.l) && after.every((other) => other.l >= bar.l)) out.push({ price: bar.l, confirmedAt });
  }
  return out;
}

/**
 * Touches of a band. A run of bars in a row that reach the band is one visit; a visit is a touch only when the price
 * left the band on the side it came from — it closed above the band's middle before the visit and above it after, or
 * below and below. A visit that came from one side and left on the other went through the level and is not counted.
 * The side before the first bar is that bar's open; a visit still on at the last bar is judged by that bar's close.
 */
export function touchesOf(bars: readonly FuturesCandle[], low: number, high: number): { count: number; lastAt: number | null } {
  const middle = (low + high) / 2;
  const sideOf = (price: number): 1 | -1 => (price >= middle ? 1 : -1);
  let count = 0;
  let lastAt: number | null = null;
  /* The side the running visit came from and its last bar's start; null outside a visit. */
  let from: 1 | -1 | null = null;
  let visitAt = 0;
  for (let index = 0; index < bars.length; index += 1) {
    const bar = bars[index]!;
    const touching = bar.l <= high && bar.h >= low;
    if (touching) {
      if (from === null) from = sideOf(index > 0 ? bars[index - 1]!.c : bar.o);
      visitAt = bar.t;
    }
    const ends = from !== null && (!touching || index === bars.length - 1);
    if (ends) {
      if (sideOf(bar.c) === from) {
        count += 1;
        lastAt = visitAt;
      }
      from = null;
    }
  }
  return { count, lastAt };
}

/** Whether a closed bar after `from` closed beyond the cancel price. */
const cancelledSince = (bars: readonly FuturesCandle[], from: number, spanMs: number, cancel: Level["cancel"]): boolean =>
  bars.some((bar) => bar.t + spanMs > from && (cancel.close === "below" ? bar.c < cancel.price : bar.c > cancel.price));

const cancelFor = (role: Level["role"], price: number, tolerance: number, timeframe: Level["cancel"]["timeframe"]): Level["cancel"] =>
  role === "support" ? { close: "below", price: price - tolerance, timeframe } : { close: "above", price: price + tolerance, timeframe };

/**
 * Levels of turning points on closed 1h bars over the last week: turning points within the band are one level at their
 * mean; it is listed with two touches or more (`touchesOf`: visits that turned back, passes through not counted) and
 * while no closed bar since its confirmation closed beyond its cancel price. Support below the price, resistance above, the nearest three each side.
 */
export function swingLevels(bars1h: readonly FuturesCandle[], price: number, atr: number | null, now: number): Level[] {
  const closed = closedBars(bars1h, MS_1H, now).slice(-LEVEL_LOOKBACK_BARS);
  if (closed.length < PIVOT_BARS * 2 + 1) return [];
  const tolerance = toleranceOf(price, atr);
  const pivots = pivotsOf(closed, MS_1H).sort((a, b) => a.price - b.price);
  const clusters: Pivot[][] = [];
  for (const pivot of pivots) {
    const last = clusters[clusters.length - 1];
    const mean = last ? last.reduce((sum, item) => sum + item.price, 0) / last.length : NaN;
    if (last && Math.abs(pivot.price - mean) <= tolerance) last.push(pivot);
    else clusters.push([pivot]);
  }
  const levels: Level[] = [];
  for (const cluster of clusters) {
    const at = cluster.reduce((sum, item) => sum + item.price, 0) / cluster.length;
    const confirmedAt = Math.max(...cluster.map((item) => item.confirmedAt));
    const { count, lastAt } = touchesOf(closed, at - tolerance, at + tolerance);
    if (count < MIN_TOUCHES) continue;
    const role: Level["role"] = at < price ? "support" : "resistance";
    const cancel = cancelFor(role, at, tolerance, "1h");
    if (cancelledSince(closed, confirmedAt, MS_1H, cancel)) continue;
    levels.push({
      method: "swing_cluster",
      role,
      price: figure(at, "phoenix.candles.1h", confirmedAt),
      touches: count,
      tolerance,
      confirmedAt,
      lastTouchAt: lastAt,
      rule: { timeframe: "1h", lookbackBars: closed.length, pivotBars: PIVOT_BARS },
      cancel,
      validUntil: null,
    });
  }
  const side = (role: Level["role"]) =>
    levels
      .filter((level) => level.role === role)
      .sort((a, b) => Math.abs(a.price.value - price) - Math.abs(b.price.value - price))
      .slice(0, PER_SIDE);
  return [...side("support"), ...side("resistance")];
}

/**
 * Today's high and low so far (5m bars of the UTC day, the open one included — a price that traded is a fact) once the
 * day has an hour of bars, and yesterday's high and low (its 24 closed 1h bars). Today's high is cancelled by a 5m close
 * above it (a new high takes its place); every day level lapses at the day's end.
 */
export function dayLevels(bars5m: readonly FuturesCandle[], bars1h: readonly FuturesCandle[], price: number, atr: number | null, now: number): Level[] {
  const dayStart = Math.floor(now / MS_DAY) * MS_DAY;
  const dayEnd = dayStart + MS_DAY;
  const tolerance = toleranceOf(price, atr);
  const out: Level[] = [];
  const today = bars5m.filter((bar) => bar.t >= dayStart);
  if (today.length >= 12) {
    const high = Math.max(...today.map((bar) => bar.h));
    const low = Math.min(...today.map((bar) => bar.l));
    const at = today[today.length - 1]!.t;
    const make = (method: "day_high" | "day_low", value: number): Level => {
      const role: Level["role"] = method === "day_high" ? "resistance" : "support";
      const touches = touchesOf(today, value - tolerance, value + tolerance);
      return {
        method,
        role,
        price: figure(value, "phoenix.candles.5m", at),
        touches: touches.count,
        tolerance,
        confirmedAt: at,
        lastTouchAt: touches.lastAt,
        rule: { timeframe: "5m", lookbackBars: today.length, pivotBars: null },
        cancel: role === "resistance" ? { close: "above", price: value, timeframe: "5m" } : { close: "below", price: value, timeframe: "5m" },
        validUntil: dayEnd,
      };
    };
    out.push(make("day_high", high), make("day_low", low));
  }
  const yesterday = closedBars(bars1h, MS_1H, now).filter((bar) => bar.t >= dayStart - MS_DAY && bar.t < dayStart);
  if (yesterday.length >= 24) {
    const make = (method: "prev_day_high" | "prev_day_low", value: number): Level => {
      const role: Level["role"] = value < price ? "support" : "resistance";
      const touches = touchesOf(yesterday, value - tolerance, value + tolerance);
      return {
        method,
        role,
        price: figure(value, "phoenix.candles.1h", dayStart),
        touches: touches.count,
        tolerance,
        confirmedAt: dayStart,
        lastTouchAt: touches.lastAt,
        rule: { timeframe: "1h", lookbackBars: yesterday.length, pivotBars: null },
        cancel: cancelFor(role, value, tolerance, "1h"),
        validUntil: dayEnd,
      };
    };
    out.push(make("prev_day_high", Math.max(...yesterday.map((bar) => bar.h))), make("prev_day_low", Math.min(...yesterday.map((bar) => bar.l))));
  }
  return out;
}
