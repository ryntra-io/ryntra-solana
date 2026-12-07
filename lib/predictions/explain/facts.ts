/**
 * What the agent reads of a coin to explain a price market — the contract of `GET /api/predictions/explain`.
 * Every figure carries where it came from and when; a figure that was not read is null, never a guess. Pure: the screen
 * and the tests read it as it is.
 */

/** One piece of news about the coin: its headline, link, outlet and time. */
export type NewsLine = Readonly<{ title: string; url: string; source: string | null; at: number | null }>;

export type AssetFacts = Readonly<{
  /** The coin by its ticker, as asked. */
  asset: string;
  /** Phoenix's market of it, when Phoenix lists one: `SOL`. */
  market: string | null;
  /** The mark price now, dollars; its time (ms). */
  price: number | null;
  priceAt: number | null;
  /** The standard deviation of a day's log returns, a fraction (Phoenix's 5-minute bars over the last day). */
  volatilityDay: number | null;
  /** The last day's move, a signed fraction. */
  move24h: number | null;
  /** Phoenix's funding a year, per cent: positive — longs pay shorts. */
  fundingAnnualPercent: number | null;
  /** The median funding a year of the other venues for the same coin (CoinGecko), and how many venues. */
  fundingElsewhere: Readonly<{ annualPercent: number; venues: number }> | null;
  /** The price when the market opened (`from`), dollars; its bar's time (ms). Null when not asked or not read. */
  opening: Readonly<{ price: number; at: number }> | null;
  /** The last day's news that names the coin (CoinGecko); null when the news could not be read. */
  news: Readonly<{ count: number; latest: readonly NewsLine[] }> | null;
  readAt: number;
}>;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const numberOr = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** An answer read strictly: null when it is not facts of a coin. */
export function factsOf(value: unknown): AssetFacts | null {
  if (!isObject(value) || typeof value.asset !== "string" || typeof value.readAt !== "number") return null;
  const elsewhere = isObject(value.fundingElsewhere) && numberOr(value.fundingElsewhere.annualPercent) !== null && numberOr(value.fundingElsewhere.venues) !== null ? { annualPercent: value.fundingElsewhere.annualPercent as number, venues: value.fundingElsewhere.venues as number } : null;
  const opening = isObject(value.opening) && numberOr(value.opening.price) !== null && numberOr(value.opening.at) !== null ? { price: value.opening.price as number, at: value.opening.at as number } : null;
  const news = isObject(value.news) && numberOr(value.news.count) !== null && Array.isArray(value.news.latest)
    ? {
        count: value.news.count as number,
        latest: (value.news.latest as unknown[]).flatMap((item) => (isObject(item) && typeof item.title === "string" && typeof item.url === "string" && /^https?:\/\//.test(item.url) ? [{ title: item.title, url: item.url, source: typeof item.source === "string" ? item.source : null, at: numberOr(item.at) }] : [])),
      }
    : null;
  return {
    asset: value.asset,
    market: typeof value.market === "string" ? value.market : null,
    price: numberOr(value.price),
    priceAt: numberOr(value.priceAt),
    volatilityDay: numberOr(value.volatilityDay),
    move24h: numberOr(value.move24h),
    fundingAnnualPercent: numberOr(value.fundingAnnualPercent),
    fundingElsewhere: elsewhere,
    opening,
    news,
    readAt: value.readAt,
  };
}

/** The address the screen asks: the coin, and — for a move from the opening — when the market opened (ms). */
export function factsHref(asset: string, openedAt: number | null): string {
  const params = new URLSearchParams({ asset });
  // The opening is asked to the minute: every reader of the same market shares one answer at the edge.
  if (openedAt !== null && Number.isFinite(openedAt)) params.set("from", String(Math.floor(openedAt / 60_000) * 60_000));
  return `/api/predictions/explain?${params}`;
}
