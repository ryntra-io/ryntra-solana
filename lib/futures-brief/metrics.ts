/**
 * The brief's measures of one market: moves over 5 minutes, an hour and a day, the volume against its usual
 * hour (the day before for a market that never shuts, the same hour of earlier sessions for one that does), volatility, the open interest's change, funding a year and against other venues, and what the book costs for a
 * named size. Pure arithmetic on Phoenix's reads: no network, no model, no clock but the `now` it is given.
 */

import { dayChange, type FuturesBook, type FuturesCandle, type FuturesFunding, type FuturesMarket } from "../phoenix/market-data.ts";
import type { CrossVenue, Depth, Figure, FundingVsVenues, OpenInterestSnapshot, Slippage, VenueFunding } from "./types.ts";

export const MS_5M = 300_000;
export const MS_1H = 3_600_000;
export const MS_DAY = 86_400_000;
const SECONDS_A_YEAR = 365 * 86_400;

/** Bars of 5m in a day and in an hour. */
export const BARS_5M_DAY = 288;
export const BARS_5M_HOUR = 12;
/** The 1h bars the average true range is taken over. */
export const ATR_BARS = 14;

export const figure = (value: number, source: Figure["source"], at: number): Figure => ({ value, source, at });

/** Closed bars only, oldest first: the open bar may still change and is never part of a rule. */
export const closedBars = (bars: readonly FuturesCandle[], spanMs: number, now: number): FuturesCandle[] => bars.filter((bar) => bar.t + spanMs <= now);

/** The close of the last bar that had closed by `at`; null when no bar had. */
export function closeAt(bars: readonly FuturesCandle[], spanMs: number, at: number): number | null {
  for (let index = bars.length - 1; index >= 0; index -= 1) {
    const bar = bars[index]!;
    if (bar.t + spanMs <= at) return bar.c;
  }
  return null;
}

/** The move from the close `windowMs` ago to `price` now (fraction); null when the bars do not reach that far. */
export function moveOver(bars: readonly FuturesCandle[], spanMs: number, windowMs: number, price: number, now: number): number | null {
  const first = bars[0];
  if (!first || first.t + spanMs > now - windowMs) return null;
  const before = closeAt(bars, spanMs, now - windowMs);
  return before !== null && before > 0 ? price / before - 1 : null;
}

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The usual hour a ratio is taken against is at least this, dollars: a market at rest is nothing to measure against. */
export const VOLUME_BASELINE_MIN_USD = 1_000;
/** The fewest earlier sessions a session market's usual hour is the median of. */
export const VOLUME_MIN_SESSIONS = 3;

/**
 * An hour's volume against its usual hour, dollars (a bar's units at its close). `ratio` is null without a fair
 * measure: too little history, or a usual hour under `VOLUME_BASELINE_MIN_USD`. `samples` — the hours behind the usual one.
 */
export type VolumeMeasure = Readonly<{ lastUsd: number | null; usualUsd: number | null; ratio: number | null; samples: number }>;

const NO_VOLUME: VolumeMeasure = { lastUsd: null, usualUsd: null, ratio: null, samples: 0 };

const measure = (lastUsd: number, samples: readonly number[], least: number, floorUsd: number): VolumeMeasure => {
  const usualUsd = samples.length >= least ? median(samples) : null;
  return { lastUsd, usualUsd, ratio: usualUsd !== null && usualUsd > 0 && usualUsd >= floorUsd ? lastUsd / usualUsd : null, samples: samples.length };
};

/**
 * A market that trades around the clock: the last sixty closed minutes over the median hour of the 24 before them, from
 * 5m bars counted by time (a 5m bar with no trade is no volume). All null when the bars do not reach 25 hours back or
 * one lacks its volume.
 */
export function volumeAroundClock(bars5m: readonly FuturesCandle[], now: number, floorUsd = VOLUME_BASELINE_MIN_USD): VolumeMeasure {
  const end = Math.floor(now / MS_5M) * MS_5M;
  const start = end - 25 * MS_1H;
  const first = bars5m[0];
  if (!first || first.t > start) return NO_VOLUME;
  const hours = new Array<number>(25).fill(0);
  for (const bar of bars5m) {
    if (bar.t < start || bar.t + MS_5M > end) continue;
    if (bar.v === null) return NO_VOLUME;
    hours[Math.floor((bar.t - start) / MS_1H)]! += bar.v * bar.c;
  }
  const last = hours.pop()!;
  return measure(last, hours, 24, floorUsd);
}

/**
 * A market that follows its underlying's calendar (stocks, commodities, currency pairs): the last closed clock hour
 * over the median of the same clock hour on earlier weekdays, from a week of 1h bars. The hours of the day before are
 * mostly a shut session there, and an open hour measured against them is no spike. Saturdays and Sundays (UTC) are
 * left out — no such market holds a full session then; a holiday among the rest is what the median is for. An hour the
 * bars cover without a bar traded nothing. Null `ratio` with fewer than `VOLUME_MIN_SESSIONS` such hours; all null when
 * the bars do not cover the last closed hour or one lacks its volume.
 */
export function volumeBySession(bars1h: readonly FuturesCandle[], now: number, floorUsd = VOLUME_BASELINE_MIN_USD): VolumeMeasure {
  const first = bars1h[0];
  const hour = Math.floor(now / MS_1H) * MS_1H - MS_1H;
  if (!first || first.t > hour) return NO_VOLUME;
  const byTime = new Map(bars1h.map((bar) => [bar.t, bar]));
  const usdAt = (t: number): number | null => {
    const bar = byTime.get(t);
    if (!bar) return 0;
    return bar.v === null ? null : bar.v * bar.c;
  };
  const last = usdAt(hour);
  if (last === null) return NO_VOLUME;
  const samples: number[] = [];
  for (let t = hour - MS_DAY; t >= first.t; t -= MS_DAY) {
    const weekday = new Date(t).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const usd = usdAt(t);
    if (usd === null) return NO_VOLUME;
    samples.push(usd);
  }
  return measure(last, samples, VOLUME_MIN_SESSIONS, floorUsd);
}

/** The standard deviation of the last day's 5m log returns, scaled to a day (√288). Null without a day of closed bars. */
export function volatilityDay(bars5m: readonly FuturesCandle[], now: number): number | null {
  const closed = closedBars(bars5m, MS_5M, now).slice(-(BARS_5M_DAY + 1));
  if (closed.length < BARS_5M_DAY + 1) return null;
  const returns: number[] = [];
  for (let index = 1; index < closed.length; index += 1) returns.push(Math.log(closed[index]!.c / closed[index - 1]!.c));
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(BARS_5M_DAY);
}

/** The average true range of the last `ATR_BARS` closed 1h bars, dollars. */
export function averageTrueRange(bars1h: readonly FuturesCandle[], now: number): number | null {
  const closed = closedBars(bars1h, MS_1H, now).slice(-(ATR_BARS + 1));
  if (closed.length < ATR_BARS + 1) return null;
  let sum = 0;
  for (let index = 1; index < closed.length; index += 1) {
    const bar = closed[index]!;
    const previous = closed[index - 1]!.c;
    sum += Math.max(bar.h - bar.l, Math.abs(bar.h - previous), Math.abs(bar.l - previous));
  }
  return sum / ATR_BARS;
}

/**
 * Phoenix's funding a year, per cent: the period's rate times the periods in a year. The period is the market's own
 * funding interval (`fundingIntervalSeconds`); only without one, the spacing of the rate's points — a skipped point
 * doubles that spacing and would halve the year.
 */
export function fundingAnnualPercent(funding: Pick<FuturesFunding, "ratePercent" | "periodSeconds">, intervalSeconds: number | null | undefined): number | null {
  const period = intervalSeconds ?? funding.periodSeconds ?? null;
  if (period === null || !(period > 0)) return null;
  return funding.ratePercent * (SECONDS_A_YEAR / period);
}

/** Phoenix's funding against the other venues' median for the same asset; null without a venue that states one. */
export function fundingAgainstVenues(symbol: string, phoenixAnnual: number, crossVenue: CrossVenue | null | undefined): FundingVsVenues | null {
  if (!crossVenue) return null;
  const key = symbol.toLowerCase();
  const rows = crossVenue.quotes.filter((quote) => quote.symbol.toLowerCase() === key && quote.fundingAnnualPercent !== null && Number.isFinite(quote.fundingAnnualPercent) && !/phoenix/i.test(quote.venue));
  const middle = median(rows.map((quote) => quote.fundingAnnualPercent as number));
  if (middle === null) return null;
  const at = Math.min(...rows.map((quote) => quote.at));
  const source = `cross.${crossVenue.source}` as const;
  const seen = new Set<string>();
  const each: VenueFunding[] = [];
  for (const quote of rows) {
    const venue = quote.venue.trim();
    if (!venue || seen.has(venue.toLowerCase())) continue;
    seen.add(venue.toLowerCase());
    each.push({ venue, annualPercent: { value: quote.fundingAnnualPercent as number, source, at: quote.at }, approximate: quote.approximate === true });
  }
  each.sort((a, b) => a.venue.localeCompare(b.venue, "en"));
  return { medianAnnualPercent: { value: middle, source, at }, deviationPoints: { value: phoenixAnnual - middle, source, at }, venues: rows.length, each };
}

/** The open interest's change since an earlier read (fraction) and the span between; null without one. */
export function openInterestChange(nowUnits: number | null | undefined, before: OpenInterestSnapshot | null | undefined, now: number): { change: number; spanMs: number } | null {
  if (nowUnits == null || !before || !(before.units > 0) || before.at >= now) return null;
  return { change: nowUnits / before.units - 1, spanMs: now - before.at };
}

/** Walking one side of the book for `sizeUsd` of notional: the average fill and its cost against the mid. */
function walk(levels: FuturesBook["asks"], sizeUsd: number, mid: number, side: "buy" | "sell", source: Figure["source"], at: number): Slippage | null {
  if (levels.length === 0) return null;
  let filledUsd = 0;
  let units = 0;
  for (const level of levels) {
    const left = sizeUsd - filledUsd;
    if (left <= 0) break;
    const take = Math.min(left, level.price * level.size);
    filledUsd += take;
    units += take / level.price;
  }
  if (units <= 0) return null;
  const averagePrice = filledUsd / units;
  const cost = side === "buy" ? averagePrice / mid - 1 : 1 - averagePrice / mid;
  return { averagePrice, slippage: figure(Math.max(0, cost), source, at), filledUsd, complete: filledUsd >= sizeUsd * (1 - 1e-9) };
}

/** What the book costs for `sizeUsd` each way, against its mid. Null without both sides. */
export function depthFor(book: FuturesBook | null | undefined, sizeUsd: number): Depth | null {
  if (!book || !book.bids[0] || !book.asks[0] || !(sizeUsd > 0)) return null;
  const mid = (book.bids[0].price + book.asks[0].price) / 2;
  return {
    sizeUsd,
    mid,
    buy: walk(book.asks, sizeUsd, mid, "buy", "phoenix.book", book.observedAt),
    sell: walk(book.bids, sizeUsd, mid, "sell", "phoenix.book", book.observedAt),
    at: book.observedAt,
  };
}

/** Everything visible on one side of the book, dollars. */
export const sideDepthUsd = (levels: FuturesBook["asks"]): number => levels.reduce((sum, level) => sum + level.price * level.size, 0);

/** The day's move from Phoenix's own stats: the mark against the mark a day ago. */
export const move24hOf = (market: Pick<FuturesMarket, "markPrice" | "prevDayMarkPrice">): number | null => dayChange(market);
