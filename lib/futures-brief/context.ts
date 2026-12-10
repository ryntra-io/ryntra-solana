/**
 * The market around a plan, by CoinGecko: for each market of the day's analysis, the same asset's funding and open
 * interest on the other venues, whether the coin is among the day's biggest movers, the last day's news that names it,
 * and CoinGecko's latest insight on it. The engine's plan stands without any of it — this is what the card shows beside
 * the plan, each figure as CoinGecko gave it, with the time it was read. Pure: the reads are `context.server.ts`'s.
 *
 * Nothing here is counted into the plan and no model writes a figure: a row the source did not give is absent, never a
 * zero.
 */

import { FUNDING_VENUES, FUNDING_VENUE_IDS, assetKey, perpetualsOn, type DerivativeTicker, type FundingVenue } from "../coingecko/derivatives.ts";
import type { TopMovers } from "../coingecko/movers.ts";
import type { Insight, NewsItem } from "../coingecko/news.ts";
import type { VenueBoard } from "../coingecko/readers.server.ts";

/** A venue's row older than this is not shown as now: funding moves by the hour. */
export const CONTEXT_VENUE_MAX_AGE_MS = 30 * 60_000;
/** The venues shown beside a plan: the busiest few. */
export const CONTEXT_VENUES_SHOWN = 6;
/** The news counted beside a plan: the last day's. */
export const CONTEXT_NEWS_WINDOW_MS = 86_400_000;
/** The newest headlines named. */
export const CONTEXT_NEWS_SHOWN = 2;
/** An insight older than this does not say why the market moves now. */
export const CONTEXT_INSIGHT_MAX_AGE_MS = 2 * 86_400_000;
/** The markets one ask may name: the day's candidates and a little room. */
export const CONTEXT_SYMBOLS_MAX = 8;

/** One other venue's perpetual on the same asset, as CoinGecko gave it. */
export type ContextVenue = Readonly<{
  venue: string;
  /** Funding a year, per cent, positive — longs pay; approximate where the venue's period is its default. */
  fundingAnnualPercent: number | null;
  approximate: boolean;
  openInterestUsd: number | null;
  /** The venue's last price, dollars. */
  priceUsd: number | null;
  /** When CoinGecko's answer for this venue was read, ms. */
  at: number;
}>;

/** The coin among the day's biggest movers: its place on the list and its move. */
export type ContextMove = Readonly<{ side: "gainer" | "loser"; rank: number; changePercent: number; window: "24h"; at: number }>;

export type ContextHeadline = Readonly<{ title: string; url: string; source: string | null; at: number | null }>;

/** The last day's news that names the coin: how many, and the newest few; `readAt` — when the news were read. */
export type ContextNews = Readonly<{ count: number; latest: readonly ContextHeadline[]; readAt: number }>;

/** CoinGecko's insight: its headline, the description under it when there is one, when it was posted and read. */
export type ContextInsight = Readonly<{ text: string; detail: string | null; at: number | null; readAt: number }>;

export type MarketContext = Readonly<{
  /** Phoenix's symbol, as the plan names it. */
  symbol: string;
  /** CoinGecko's own key of the asset (`coin:solana`, `rwa:apple`); null when CoinGecko does not know Phoenix's market. */
  asset: string | null;
  /** The busiest other venues first; empty when none was read fresh. */
  venues: readonly ContextVenue[];
  move: ContextMove | null;
  /** Null when the news were not read; `count: 0` — read, nothing names the coin. */
  news: ContextNews | null;
  insight: ContextInsight | null;
}>;

export type BriefContext = Readonly<{ source: "coingecko"; computedAt: number; markets: readonly MarketContext[] }>;

/** A read as the context takes it: the value and when it was read. */
export type Timed<T> = Readonly<{ value: T; readAt: number }>;

export type ContextReads = Readonly<{
  board: VenueBoard | null;
  movers: Timed<TopMovers> | null;
  /** The market-wide news, when read; a piece counts for a coin only where it names it. */
  news: Timed<readonly NewsItem[]> | null;
  insights: Timed<readonly Insight[]> | null;
  /** Each coin's own news, read by its CoinGecko id — every piece is the coin's. */
  newsByCoin?: Readonly<Record<string, Timed<readonly NewsItem[]>>>;
  /** Each coin's own insights, read by its CoinGecko id. */
  insightsByCoin?: Readonly<Record<string, Timed<readonly Insight[]>>>;
}>;

/** Phoenix's symbols from an ask: upper case, each a ticker's letters, no repeats, the first `CONTEXT_SYMBOLS_MAX`; null when one is not a ticker. */
export function symbolsOf(raw: string | null): readonly string[] | null {
  if (!raw) return null;
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const symbol = part.trim().toUpperCase();
    if (!symbol) continue;
    if (!/^[A-Z0-9][A-Z0-9._-]{0,23}$/.test(symbol)) return null;
    if (!out.includes(symbol)) out.push(symbol);
  }
  return out.length ? out.slice(0, CONTEXT_SYMBOLS_MAX) : null;
}

/** Phoenix's market as CoinGecko lists it: its own symbol first, else its base. */
export function phoenixTicker(board: VenueBoard | null, symbol: string): DerivativeTicker | null {
  const ours = board?.venues.phoenix ?? null;
  if (!ours) return null;
  const key = symbol.toUpperCase();
  const perps = ours.filter((ticker) => ticker.contract === "perpetual");
  return perps.find((ticker) => ticker.symbol.toUpperCase() === key) ?? perps.find((ticker) => ticker.base?.toUpperCase() === key) ?? null;
}

/** The other venues' perpetuals on the asset, read fresh, the busiest first. */
export function venuesOf(board: VenueBoard, key: string, now: number): readonly ContextVenue[] {
  const rows: ContextVenue[] = [];
  const all: DerivativeTicker[] = [];
  for (const venue of FUNDING_VENUE_IDS) all.push(...(board.venues[venue] ?? []));
  for (const [venue, ticker] of perpetualsOn(key, all)) {
    if (venue === "phoenix") continue;
    const at = board.times[venue as FundingVenue];
    if (at === null || at === undefined || now - at > CONTEXT_VENUE_MAX_AGE_MS || at > now + 60_000) continue;
    if (ticker.fundingAnnualPercent === null && ticker.openInterestUsd === null) continue;
    rows.push({
      venue: FUNDING_VENUES[venue as FundingVenue]?.label ?? venue,
      fundingAnnualPercent: ticker.fundingAnnualPercent,
      approximate: !ticker.periodCertain,
      openInterestUsd: ticker.openInterestUsd,
      priceUsd: ticker.last !== null && ticker.last > 0 ? ticker.last : null,
      at,
    });
  }
  rows.sort((a, b) => (b.openInterestUsd ?? -1) - (a.openInterestUsd ?? -1) || a.venue.localeCompare(b.venue, "en"));
  return rows.slice(0, CONTEXT_VENUES_SHOWN);
}

/** The coin's place among the day's biggest movers; null when it is not on either list. */
export function moveOf(movers: Timed<TopMovers> | null, coinId: string | null): ContextMove | null {
  if (!movers || !coinId) return null;
  for (const side of ["gainers", "losers"] as const) {
    const index = movers.value[side].findIndex((move) => move.id === coinId);
    const move = index >= 0 ? movers.value[side][index] : null;
    if (move && move.changePercent !== null && Number.isFinite(move.changePercent)) {
      return { side: side === "gainers" ? "gainer" : "loser", rank: index + 1, changePercent: move.changePercent, window: "24h", at: movers.readAt };
    }
  }
  return null;
}

const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a piece names the coin: the coin among its own, or its ticker or CoinGecko's id as a word of the headline. A
 * ticker of two letters is too common a word to be taken from a headline: only the piece's own coins name it.
 */
export function mentions(item: Pick<NewsItem, "title" | "coins">, symbol: string, coinId: string | null): boolean {
  if (coinId && item.coins.some((coin) => coin.toLowerCase() === coinId.toLowerCase())) return true;
  const words = [...(symbol.length >= 3 ? [symbol] : []), ...(coinId && !coinId.includes("-") ? [coinId] : [])];
  if (!words.length) return false;
  return new RegExp(`(^|[^A-Za-z0-9])(${words.map(escape).join("|")})([^A-Za-z0-9]|$)`, "i").test(item.title);
}

/** The last day's news of the coin; `own` — the coin's own read, where every piece is the coin's. */
export function newsOf(news: Timed<readonly NewsItem[]> | null, symbol: string, coinId: string | null, now: number, own = false): ContextNews | null {
  if (!news) return null;
  const recent = news.value.filter((item) => item.publishedAt !== null && now - item.publishedAt <= CONTEXT_NEWS_WINDOW_MS && item.publishedAt <= now + 60_000 && (own || mentions(item, symbol, coinId)));
  const latest = [...recent]
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, CONTEXT_NEWS_SHOWN)
    .map((item) => ({ title: item.title, url: item.url, source: item.source, at: item.publishedAt }));
  return { count: recent.length, latest, readAt: news.readAt };
}

/**
 * CoinGecko's newest insight on the coin, when it is recent; `own` — the coin's own read (an insight read for `solana`
 * may name `wrapped-solana` as its coin).
 */
export function insightOf(insights: Timed<readonly Insight[]> | null, coinId: string | null, now: number, own = false): ContextInsight | null {
  if (!insights || !coinId) return null;
  const its = insights.value
    .filter((one) => (own || one.coinId === coinId || (one.coins ?? []).includes(coinId)) && (one.at === null || (now - one.at <= CONTEXT_INSIGHT_MAX_AGE_MS && one.at <= now + 60_000)))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const first = its[0];
  return first ? { text: first.text, detail: first.detail, at: first.at, readAt: insights.readAt } : null;
}

/** The context of each market asked, in the order asked. */
export function contextOf(symbols: readonly string[], reads: ContextReads, now: number): BriefContext {
  const markets = symbols.map((symbol): MarketContext => {
    const ticker = phoenixTicker(reads.board, symbol);
    const key = ticker ? assetKey(ticker) : null;
    const asset = key && !key.startsWith("base:") ? key : null;
    const coinId = ticker?.coinId ?? null;
    return {
      symbol,
      asset,
      venues: reads.board && asset ? venuesOf(reads.board, asset, now) : [],
      move: moveOf(reads.movers, coinId),
      news: coinId && reads.newsByCoin?.[coinId] ? newsOf(reads.newsByCoin[coinId], symbol, coinId, now, true) : newsOf(reads.news, symbol, coinId, now),
      insight: coinId && reads.insightsByCoin?.[coinId] ? insightOf(reads.insightsByCoin[coinId], coinId, now, true) : insightOf(reads.insights, coinId, now),
    };
  });
  return { source: "coingecko", computedAt: now, markets };
}

/** CoinGecko's ids of the coins behind the markets asked, each once, in the order asked. */
export function coinIdsOf(board: VenueBoard | null, symbols: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const symbol of symbols) {
    const id = phoenixTicker(board, symbol)?.coinId ?? null;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/**
 * Whether an answer is too thin to be shared at the edge: no other venue for any market, or a coin's news not read —
 * the reads did not come within the wait, and the next ask should read again rather than get this one.
 */
export function contextThin(context: BriefContext): boolean {
  if (context.markets.every((market) => market.venues.length === 0)) return true;
  return context.markets.some((market) => market.asset?.startsWith("coin:") === true && (market.venues.length === 0 || market.news === null));
}

/** Whether a market's context holds anything CoinGecko gave — the card's credit stands only then. */
export function contextShown(context: MarketContext | null | undefined): boolean {
  if (!context) return false;
  return context.venues.length > 0 || context.move !== null || (context.news !== null && context.news.count > 0) || context.insight !== null;
}
