/**
 * Real-world assets from CoinGecko — types and parsing, no network: `/rwas/markets` (stocks, metals and
 * funds with their tokenized market) and `/rwas/{id}` (one asset). Both answer keyless. For a stock perpetual (Phoenix
 * AAPL carries `rwa_id: "apple"`) this is the base price a token's premium is measured against.
 */

import { numberOf, timeOf } from "./derivatives.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : null;
}

function nonNegative(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n >= 0 ? n : null;
}

function positive(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n > 0 ? n : null;
}

function imageOf(value: unknown): string | null {
  if (typeof value === "string") return text(value, 500);
  if (isObject(value)) return text(value.small ?? value.thumb ?? value.large, 500);
  return null;
}

export type RwaMarket = Readonly<{
  id: string;
  symbol: string | null;
  name: string | null;
  /** `stock`, `commodity`, `etf`, … as CoinGecko names it. */
  assetType: string | null;
  image: string | null;
  /** The tokenized market of the asset. */
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  high24hUsd: number | null;
  low24hUsd: number | null;
  change24hPercent: number | null;
  updatedAt: number | null;
}>;

function rwaOf(raw: unknown): RwaMarket | null {
  if (!isObject(raw)) return null;
  const id = text(raw.id, 120);
  if (!id) return null;
  const m = isObject(raw.tokenized_market_data) ? raw.tokenized_market_data : {};
  return {
    id,
    symbol: text(raw.symbol, 40),
    name: text(raw.name),
    assetType: text(raw.asset_type, 40),
    image: imageOf(raw.image),
    priceUsd: positive(m.current_price),
    marketCapUsd: nonNegative(m.market_cap),
    volume24hUsd: nonNegative(m.total_volume),
    high24hUsd: positive(m.high_24h),
    low24hUsd: positive(m.low_24h),
    change24hPercent: numberOf(m.price_change_percentage_24h),
    updatedAt: timeOf(m.last_updated ?? raw.last_updated),
  };
}

/** `/rwas/markets`; null when the body is not a list. */
export function parseRwaMarkets(body: unknown): readonly RwaMarket[] | null {
  if (!Array.isArray(body)) return null;
  return body.map(rwaOf).filter((item): item is RwaMarket => item !== null);
}

/** `/rwas/{id}`; null when the body is not an asset. */
export function parseRwa(body: unknown): RwaMarket | null {
  return rwaOf(body);
}
