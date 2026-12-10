/**
 * The reads behind the market around a plan (`context.ts`): the venue board the brief already reads, the day's biggest
 * movers, and each coin's own news and CoinGecko's insights on it — each one question read once for everyone through
 * the CoinGecko layer (`lib/coingecko/readers.server.ts`), so a card asked by a thousand people costs the same calls as
 * one. The board and the movers are read side by side; the coins' news and insights once the board names the coins,
 * each within `CONTEXT_WAIT_MS` of its own. One that does not come is absent, and the rest still answer. Never throws.
 *
 * The calls a day these add, at most: movers every 5 minutes — 288;
 * a coin's news and its insights every 30 minutes each — 96 a coin asked all day long, 768 for the eight coins one ask
 * may name. A coin nobody asks about costs nothing. Under 1 100 of the deployment's ~8 000.
 */

import { readCoinNews, readInsights, readTopMovers, readVenueBoard, type VenueBoard } from "../coingecko/readers.server.ts";
import type { CoingeckoFailure, CoingeckoRead } from "../coingecko/client.server.ts";
import type { TopMovers } from "../coingecko/movers.ts";
import type { Insight, NewsItem } from "../coingecko/news.ts";
import { coinIdsOf, contextOf, type BriefContext, type ContextReads, type Timed } from "./context.ts";

/** A card does not wait for one CoinGecko read longer than this; a slower read serves the next ask. */
export const CONTEXT_WAIT_MS = 2_500;

function within<T>(read: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    read.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

const timed = <T>(read: CoingeckoRead<T> | CoingeckoFailure | null): Timed<T> | null => (read && read.ok ? { value: read.value, readAt: read.readAt } : null);

export type ContextSources = Readonly<{
  board: () => Promise<VenueBoard>;
  movers: () => Promise<CoingeckoRead<TopMovers> | CoingeckoFailure>;
  news: (coinId: string) => Promise<CoingeckoRead<readonly NewsItem[]> | CoingeckoFailure>;
  insights: (coinId: string) => Promise<CoingeckoRead<readonly Insight[]> | CoingeckoFailure>;
}>;

export const CONTEXT_SOURCES: ContextSources = {
  board: () => readVenueBoard({ priority: "read" }),
  movers: () => readTopMovers("24h", { priority: "read" }),
  news: (coinId) => readCoinNews(coinId, { priority: "read" }),
  insights: (coinId) => readInsights(coinId, { priority: "read" }),
};

async function byCoin<T>(coinIds: readonly string[], read: (coinId: string) => Promise<CoingeckoRead<T> | CoingeckoFailure>, waitMs: number): Promise<Record<string, Timed<T>>> {
  const reads = await Promise.all(coinIds.map((coinId) => within(read(coinId), waitMs)));
  const out: Record<string, Timed<T>> = {};
  coinIds.forEach((coinId, index) => {
    const one = timed(reads[index] ?? null);
    if (one) out[coinId] = one;
  });
  return out;
}

/** The reads of a context now, each within the wait: the board and the movers, then the news and insights of the coins the board names. */
export async function readContextReads(symbols: readonly string[], sources: ContextSources = CONTEXT_SOURCES, waitMs: number = CONTEXT_WAIT_MS): Promise<ContextReads> {
  const [board, movers] = await Promise.all([within(sources.board(), waitMs), within(sources.movers(), waitMs)]);
  const anyBoard = board && board.readAt !== null ? board : null;
  const coins = coinIdsOf(anyBoard, symbols);
  const [newsByCoin, insightsByCoin] = await Promise.all([byCoin(coins, sources.news, waitMs), byCoin(coins, sources.insights, waitMs)]);
  return { board: anyBoard, movers: timed(movers), news: null, insights: null, newsByCoin, insightsByCoin };
}

/** The market around each plan named. */
export async function readBriefContext(symbols: readonly string[], now: () => number = Date.now, sources?: ContextSources): Promise<BriefContext> {
  const reads = await readContextReads(symbols, sources);
  return contextOf(symbols, reads, now());
}
