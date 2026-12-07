/**
 * The coin's numbers behind a price market's explanation, each from where the terminal already reads it:
 * the futures brief's figures of Phoenix's market — the mark price, the usual daily move, the day's move, funding and
 * the other venues' funding by CoinGecko (`lib/futures-brief/read.server.ts`, the same round the agent's calls read);
 * the price when the market opened, from Phoenix's bars; and the last day's news that names the coin, by CoinGecko.
 * Each read on its own: one that does not come leaves its figure null, and the rest still answer.
 */

import { readNews } from "../../coingecko/readers.server.ts";
import type { NewsItem } from "../../coingecko/news.ts";
import { readFuturesBrief } from "../../futures-brief/read.server.ts";
import type { MarketMetrics } from "../../futures-brief/types.ts";
import { symbolKey } from "../../phoenix/market-data.ts";
import { readFuturesCandles } from "../../phoenix/read.server.ts";
import type { AssetFacts, NewsLine } from "./facts.ts";

const DAY_MS = 86_400_000;
const BAR_MS = 5 * 60_000;
/** The news named beside a market: the newest few. */
const NEWS_SHOWN = 2;

export type AssetReads = Readonly<{
  brief: () => Promise<readonly MarketMetrics[] | null>;
  opening: (symbol: string, at: number) => Promise<number | null>;
  news: () => Promise<readonly NewsItem[] | null>;
}>;

/** Phoenix's markets as the futures brief measured them; null when the brief could not be read now. */
async function briefMarkets(): Promise<readonly MarketMetrics[] | null> {
  const read = await readFuturesBrief({ sizeUsd: 1_000, riskUsd: 20 }).catch(() => null);
  return read?.ok ? read.value.markets : null;
}

/** The mark price at the start of the 5-minute bar that holds `at`; null when the bar was not read. */
async function openingPrice(symbol: string, at: number): Promise<number | null> {
  const read = await readFuturesCandles(symbol, "5m", () => at + 2 * BAR_MS).catch(() => null);
  if (!read?.ok) return null;
  const bars = read.value.mark.length > 0 ? read.value.mark : read.value.last;
  const bar = bars.find((b) => b.t <= at && at < b.t + BAR_MS);
  return bar && bar.o > 0 ? bar.o : null;
}

async function latestNews(): Promise<readonly NewsItem[] | null> {
  const read = await readNews({ priority: "read" }).catch(() => null);
  return read && read.ok ? read.value : null;
}

export const ASSET_READS: AssetReads = { brief: briefMarkets, opening: openingPrice, news: latestNews };

/** Whether a piece of news names the coin: its ticker or its name as a word in the headline, or the coin among its own. */
export function namesCoin(item: Pick<NewsItem, "title" | "coins">, symbol: string, name: string | null): boolean {
  const words = [symbol, ...(name ? [name] : [])].map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (new RegExp(`(^|[^A-Za-z0-9])(${words.join("|")})([^A-Za-z0-9]|$)`, "i").test(item.title)) return true;
  return name !== null && item.coins.some((coin) => coin.toLowerCase() === name.toLowerCase());
}

/** The last day's news of the coin: how many pieces, and the newest few. */
export function newsOf(items: readonly NewsItem[], symbol: string, name: string | null, now: number): Readonly<{ count: number; latest: readonly NewsLine[] }> {
  const recent = items.filter((item) => item.publishedAt !== null && now - item.publishedAt <= DAY_MS && item.publishedAt <= now + 60_000 && namesCoin(item, symbol, name));
  const latest = [...recent].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).slice(0, NEWS_SHOWN).map((item) => ({ title: item.title, url: item.url, source: item.source, at: item.publishedAt }));
  return { count: recent.length, latest };
}

/**
 * The coin's facts: `asset` by its ticker; `from` — when the market opened (ms), for a question about a move from that
 * price; `now` — the clock the news' day is counted by.
 */
export async function readAssetFacts(asset: string, from: number | null, now: number = Date.now(), reads: AssetReads = ASSET_READS): Promise<AssetFacts> {
  const [markets, items] = await Promise.all([reads.brief(), reads.news()]);
  const row = markets?.find((market) => symbolKey(market.symbol) === symbolKey(asset)) ?? null;
  const symbol = row?.symbol ?? null;
  const opening = symbol && from !== null && from < now ? await reads.opening(symbol, from) : null;
  const funding = row?.fundingNowAnnualPercent ?? row?.fundingAnnualPercent ?? null;
  const venues = row?.fundingVsVenues ?? null;
  return {
    asset,
    market: symbol,
    price: row?.price?.value ?? null,
    priceAt: row?.price?.at ?? null,
    volatilityDay: row?.volatilityDay?.value ?? null,
    move24h: row?.move24h?.value ?? null,
    fundingAnnualPercent: funding?.value ?? null,
    fundingElsewhere: venues ? { annualPercent: venues.medianAnnualPercent.value, venues: venues.venues } : null,
    opening: opening !== null && from !== null ? { price: opening, at: from } : null,
    news: items ? newsOf(items, asset, row?.name ?? null, now) : null,
    readAt: now,
  };
}
