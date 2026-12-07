/**
 * Phoenix's raw answers into the brief's input: the same parsers «Ф'ючерси» reads with (`market-data.ts`),
 * plus the catalog's class words. Pure — `read.server.ts` fetches the answers, the tests read them from fixtures.
 */

import { FUNDING_MAX_AGE_MS, bookFrom, candlesFrom, fundingFrom, marketsFrom, symbolKey } from "../phoenix/market-data.ts";
import { catalogFrom, statsFrom } from "./classes.ts";
import type { BriefInput, CrossVenue, MarketDeepInput, OpenInterestSnapshot } from "./types.ts";

/**
 * One market's deep answers as Phoenix sent them; `at` — when they were read, ms, when not with the markets;
 * `fundingAt` — when the funding rates were, when read apart from the candles and the book (they change once an hour
 * and are read less often).
 */
export type RawDeep = Readonly<{ at?: number; fundingAt?: number; candles5m?: unknown; candles1h?: unknown; book?: unknown; funding?: unknown }>;

/**
 * A read of Phoenix: `GET /v1/view/exchange/markets`, `GET /v1/markets/stats/latest` and, by symbol, the deep answers
 * (`/v1/candles_v2/{s}` 5m and 1h, `/v1/view/orderbook/{s}`, `/v1/funding/{s}/rates`). `at` — when the read began, ms.
 */
export type RawSnapshot = Readonly<{ at: number; config: unknown; stats: unknown; deep: Readonly<Record<string, RawDeep>> }>;

export type BriefParams = Readonly<{
  sizeUsd: number;
  riskUsd: number;
  crossVenue?: CrossVenue | null;
  /** Ryntra's builder fee on Phoenix and when it was read (`BriefInput.builderBps`). */
  builderBps?: BriefInput["builderBps"];
  /** Earlier reads of open interest, by `symbolKey`. */
  openInterestBefore?: ReadonlyMap<string, OpenInterestSnapshot>;
}>;

/** The brief's input from a raw read; `now` is the read's time, so every move is measured to the moment it was read. */
export function inputFrom(raw: RawSnapshot, params: BriefParams): BriefInput {
  const now = raw.at;
  const { markets } = marketsFrom(raw.config, raw.stats, now);
  const deep = new Map<string, MarketDeepInput>();
  for (const [symbol, answers] of Object.entries(raw.deep)) {
    const at = answers.at ?? now;
    const five = answers.candles5m === undefined ? null : candlesFrom(answers.candles5m, symbol, "5m", at);
    const hour = answers.candles1h === undefined ? null : candlesFrom(answers.candles1h, symbol, "1h", at);
    /* The rates as of their own read; one whose newest point is history by the time of the deep read is left out. */
    const rates = answers.funding === undefined ? null : fundingFrom(answers.funding, symbol, answers.fundingAt ?? at);
    const funding = rates && at - rates.at <= FUNDING_MAX_AGE_MS ? rates : null;
    deep.set(symbolKey(symbol), {
      candles5m: five?.mark ?? [],
      volume5m: five?.last ?? [],
      volume1h: hour?.last ?? [],
      candles1h: hour?.mark ?? [],
      candlesAt: five || hour ? at : undefined,
      book: answers.book === undefined ? null : bookFrom(answers.book, symbol, at),
      funding,
      openInterestBefore: params.openInterestBefore?.get(symbolKey(symbol)) ?? null,
    });
  }
  return {
    markets,
    marketsAt: now,
    catalog: catalogFrom(raw.config),
    stats: statsFrom(raw.stats),
    deep,
    crossVenue: params.crossVenue ?? null,
    builderBps: params.builderBps ?? null,
    sizeUsd: params.sizeUsd,
    riskUsd: params.riskUsd,
    now,
  };
}

/** The candles query of a deep read: `bars` buckets, the newest the open one (as `candlesQuery`, with its own count). */
export function briefCandlesQuery(timeframe: "5m" | "1h", bars: number, now: number): string {
  const span = timeframe === "5m" ? 300_000 : 3_600_000;
  const to = Math.floor(now / span) * span + span;
  return new URLSearchParams({ timeframe, from: String(to - span * bars), to: String(to), limit: String(bars), includePartial: "true" }).toString();
}
