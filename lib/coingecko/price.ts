/**
 * CoinGecko's price of a coin (`/simple/price`) — types and parsing, no network. The price CoinGecko aggregates across
 * the markets it tracks, with the time it last updated it: what the futures agent checks its own price against before
 * an entry (`lib/futures-agent/plan-mode.ts`).
 */

import { numberOf, timeOf } from "./derivatives.ts";

export type CoinPrice = Readonly<{ id: string; priceUsd: number; /** When CoinGecko last updated the price, ms; null — it did not say. */ updatedAt: number | null }>;

/** The path of one coin's price in dollars, with its time. */
export const simplePricePath = (id: string): string => `/simple/price?ids=${encodeURIComponent(id)}&vs_currencies=usd&include_last_updated_at=true`;

/** `/simple/price` for one coin; null when the body holds no dollar price of it. */
export function parseSimplePrice(body: unknown, id: string): CoinPrice | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const row = (body as Record<string, unknown>)[id];
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const price = numberOf((row as Record<string, unknown>).usd);
  if (price === null || !(price > 0)) return null;
  return { id, priceUsd: price, updatedAt: timeOf((row as Record<string, unknown>).last_updated_at) };
}
