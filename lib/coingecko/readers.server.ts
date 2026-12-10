/**
 * The CoinGecko readers: each one question, read once for everyone through `coingeckoRead` — kept by its
 * own freshness, answered stale when a fresh read cannot be had, `NEEDS_KEY` where only the paid plan serves it.
 *
 * Freshness is chosen against this deployment's budget (≈8 000 calls a day, half the plan): futures every two minutes at most, movement
 * and pools every two, news every ten, RWA every five — on the keyless way five times rarer.
 *
 * A funding figure brought to a year is approximate where the venue's period is its default, not the market's own
 * (Binance, Bybit, OKX at 8 hours): every ticker says so (`periodCertain`), and so does every series of the history
 * (`snapshot.server.ts`) — a screen marks such a figure («≈»).
 */

import { coingeckoRead, type CallPriority, type CoingeckoFailure, type CoingeckoRead } from "./client.server.ts";
import {
  FUNDING_VENUE_IDS,
  mergeFunding,
  parseDerivativesTickers,
  parseDerivativesUnderlyings,
  parseDerivativesVenue,
  perpetualsOn,
  type DerivativeTicker,
  type DerivativeUnderlying,
  type DerivativesVenue,
  type FundingVenue,
} from "./derivatives.ts";
import { megafilterPath, parseOnchainPools, parseTopMovers, type MegafilterQuery, type MoverWindow, type OnchainPool, type TopMovers } from "./movers.ts";
import { parseInsights, parseNews, type Insight, type NewsItem } from "./news.ts";
import { parseSimplePrice, simplePricePath, type CoinPrice } from "./price.ts";
import { parseRwa, parseRwaMarkets, type RwaMarket } from "./rwa.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

type Answer<T> = Promise<CoingeckoRead<T> | CoingeckoFailure>;
type Options = Readonly<{ priority?: CallPriority; env?: Record<string, string | undefined>; fetcher?: typeof fetch }>;

/* ------------------------------------------------------------------ futures by venue */

/** Every venue's tickers, funding at full precision (`/derivatives`). The paid answer is large: up to 24 MB is read. */
export function readDerivativesTickers(options: Options = {}): Answer<readonly DerivativeTicker[]> {
  return coingeckoRead("/derivatives", { ttlMs: 2 * MINUTE, publicTtlMs: 10 * MINUTE, heldMs: 6 * HOUR, parse: parseDerivativesTickers, ceilingBytes: 24 * 1024 * 1024, ...options });
}

/** One venue's unexpired markets (`/derivatives/exchanges/{id}?include_tickers=unexpired`); `NOT_FOUND` when CoinGecko has none. */
export function readDerivativesVenue(venue: string, options: Options = {}): Answer<DerivativesVenue> {
  const path = `/derivatives/exchanges/${encodeURIComponent(venue)}?include_tickers=unexpired`;
  return coingeckoRead(path, { ttlMs: 2 * MINUTE, publicTtlMs: 10 * MINUTE, heldMs: 6 * HOUR, parse: (body) => parseDerivativesVenue(body, venue), ceilingBytes: 8 * 1024 * 1024, ...options });
}

/** The underlyings the venues trade, summed (`/derivatives/underlyings`, paid plan only). */
export function readDerivativesUnderlyings(options: Options = {}): Answer<readonly DerivativeUnderlying[]> {
  return coingeckoRead("/derivatives/underlyings", { ttlMs: 10 * MINUTE, heldMs: 12 * HOUR, needsKey: true, parse: parseDerivativesUnderlyings, ...options });
}

export type VenueBoard = Readonly<{
  /** Each compared venue's tickers, funding at full precision where `/derivatives` has the market; null — not read. */
  venues: Readonly<Record<FundingVenue, readonly DerivativeTicker[] | null>>;
  /**
   * When each venue's tickers were read, ms — the older of the venue's own answer and of `/derivatives`, whose
   * funding is merged into it; null — the venue was not read. A held answer keeps the time it was read at.
   */
  times: Readonly<Record<FundingVenue, number | null>>;
  /** The oldest read the board stands on, ms; null when nothing was read. */
  readAt: number | null;
  /** True when any part is a held value. */
  stale: boolean;
}>;

/**
 * Phoenix and the venues it is compared with each from its own
 * answer, funding from `/derivatives` where it holds the market. A venue CoinGecko does not answer for (Drift's venue
 * answer is «market not found») keeps what `/derivatives` has of it, or null. Never throws.
 */
export async function readVenueBoard(options: Options = {}): Promise<VenueBoard> {
  const [precise, ...each] = await Promise.all([readDerivativesTickers(options), ...FUNDING_VENUE_IDS.map((venue) => readDerivativesVenue(venue, options))]);
  const fine = precise.ok ? precise.value : [];
  const times: number[] = [];
  let stale = false;
  if (precise.ok) {
    times.push(precise.readAt);
    stale ||= precise.stale;
  }
  const venues = {} as Record<FundingVenue, readonly DerivativeTicker[] | null>;
  const readAtOf = {} as Record<FundingVenue, number | null>;
  FUNDING_VENUE_IDS.forEach((venue, index) => {
    const answer = each[index]!;
    if (answer.ok) {
      times.push(answer.readAt);
      stale ||= answer.stale;
      venues[venue] = mergeFunding(answer.value.tickers, fine);
      readAtOf[venue] = precise.ok ? Math.min(answer.readAt, precise.readAt) : answer.readAt;
      return;
    }
    const own = fine.filter((ticker) => ticker.venue === venue);
    venues[venue] = own.length ? own : null;
    readAtOf[venue] = own.length && precise.ok ? precise.readAt : null;
  });
  return { venues, times: readAtOf, readAt: times.length ? Math.min(...times) : null, stale };
}

/** The perpetual on one asset on every compared venue: `key` as `assetKey` makes it (`coin:bitcoin`, `rwa:apple`). */
export function fundingAcross(board: VenueBoard, key: string): ReadonlyMap<FundingVenue, DerivativeTicker> {
  const all: DerivativeTicker[] = [];
  for (const venue of FUNDING_VENUE_IDS) all.push(...(board.venues[venue] ?? []));
  return perpetualsOn(key, all) as ReadonlyMap<FundingVenue, DerivativeTicker>;
}

/* ------------------------------------------------------------------ movement */

/** The coins that rose and fell most over `window` (paid plan only). */
export function readTopMovers(window: MoverWindow = "24h", options: Options = {}): Answer<TopMovers> {
  return coingeckoRead(`/coins/top_gainers_losers?vs_currency=usd&duration=${window}`, { ttlMs: 5 * MINUTE, heldMs: 2 * HOUR, needsKey: true, parse: (body) => parseTopMovers(body, window), ...options });
}

/** Solana's trending pools. */
export function readTrendingPools(options: Options = {}): Answer<readonly OnchainPool[]> {
  return coingeckoRead("/onchain/networks/solana/trending_pools", { ttlMs: 2 * MINUTE, publicTtlMs: 10 * MINUTE, heldMs: 2 * HOUR, parse: parseOnchainPools, ...options });
}

/** Solana's newest pools. */
export function readNewPools(options: Options = {}): Answer<readonly OnchainPool[]> {
  return coingeckoRead("/onchain/networks/solana/new_pools", { ttlMs: 2 * MINUTE, publicTtlMs: 10 * MINUTE, heldMs: HOUR, parse: parseOnchainPools, ...options });
}

/** Solana pools by filters (paid plan only). */
export function readMegafilter(query: MegafilterQuery = {}, options: Options = {}): Answer<readonly OnchainPool[]> {
  return coingeckoRead(megafilterPath(query), { ttlMs: 2 * MINUTE, heldMs: HOUR, needsKey: true, parse: parseOnchainPools, ...options });
}

/* ------------------------------------------------------------------ news */

/** The latest crypto news (paid plan only). */
export function readNews(options: Options = {}): Answer<readonly NewsItem[]> {
  return coingeckoRead("/news", { ttlMs: 10 * MINUTE, heldMs: 6 * HOUR, needsKey: true, parse: parseNews, ...options });
}

/**
 * One coin's news, the twenty newest (paid plan only): the market-wide ten seldom name a coin of the day's plans. Kept
 * half an hour for everyone asking about the coin.
 */
export function readCoinNews(coinId: string, options: Options = {}): Answer<readonly NewsItem[]> {
  return coingeckoRead(`/news?coin_id=${encodeURIComponent(coinId)}&per_page=20`, { ttlMs: 30 * MINUTE, heldMs: 6 * HOUR, needsKey: true, parse: parseNews, ...options });
}

/** CoinGecko's insights, the twenty newest of one coin when `coinId` is named (paid plan only); a coin's kept half an hour. */
export function readInsights(coinId: string | null = null, options: Options = {}): Answer<readonly Insight[]> {
  const path = coinId ? `/insights?coin_id=${encodeURIComponent(coinId)}&per_page=20` : "/insights";
  return coingeckoRead(path, { ttlMs: (coinId ? 30 : 10) * MINUTE, heldMs: 6 * HOUR, needsKey: true, parse: parseInsights, ...options });
}

/* ------------------------------------------------------------------ price */

/**
 * One coin's price in dollars and the time CoinGecko last updated it (`/simple/price`): asked only before an agent's
 * entry, kept a minute for every agent on the same coin.
 */
export function readCoinPrice(id: string, options: Options = {}): Answer<CoinPrice> {
  return coingeckoRead(simplePricePath(id), { ttlMs: MINUTE, publicTtlMs: 2 * MINUTE, heldMs: 10 * MINUTE, parse: (body) => parseSimplePrice(body, id), ...options });
}

/* ------------------------------------------------------------------ RWA */

/** Real-world assets with their tokenized market. */
export function readRwaMarkets(options: Options = {}): Answer<readonly RwaMarket[]> {
  return coingeckoRead("/rwas/markets", { ttlMs: 5 * MINUTE, publicTtlMs: 20 * MINUTE, heldMs: 6 * HOUR, parse: parseRwaMarkets, ...options });
}

/** One real-world asset (`apple`, `gold`). */
export function readRwa(id: string, options: Options = {}): Answer<RwaMarket> {
  return coingeckoRead(`/rwas/${encodeURIComponent(id)}`, { ttlMs: 10 * MINUTE, publicTtlMs: 30 * MINUTE, heldMs: 12 * HOUR, parse: parseRwa, ...options });
}
