import type { BriefContext, MarketContext } from '../../../lib/futures-brief/context.ts';

/**
 * The market around a plan on the card: what CoinGecko gave, in the screen's few words. Pure — the screen and the tests
 * read it as it is. Every figure is CoinGecko's own; a line whose figure did not come is not written.
 */

/** The context's address for a round's markets. */
export const contextHref = (symbols: readonly string[]): string => `/api/solana/futures/brief/context?symbols=${encodeURIComponent(symbols.join(','))}`;

/** Whether an answer is a context at all: what came from the network is checked before it is drawn. */
export function isContext(value: unknown): value is BriefContext {
  if (!value || typeof value !== 'object') return false;
  const context = value as Partial<BriefContext>;
  return context.source === 'coingecko' && typeof context.computedAt === 'number' && Array.isArray(context.markets);
}

/** The median of the other venues' funding a year, per cent, and how many stated one; null with none. */
export function fundingElsewhere(context: MarketContext): Readonly<{ median: number; venues: number; approximate: boolean }> | null {
  const rows = context.venues.filter((row) => row.fundingAnnualPercent !== null && Number.isFinite(row.fundingAnnualPercent));
  if (!rows.length) return null;
  const sorted = rows.map((row) => row.fundingAnnualPercent as number).sort((a, b) => a - b);
  const middle = sorted.length % 2 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
  return { median: middle, venues: rows.length, approximate: rows.some((row) => row.approximate) };
}

/** The other venues' open interest together, dollars; null with none stated. */
export function openElsewhere(context: MarketContext): number | null {
  const rows = context.venues.filter((row) => row.openInterestUsd !== null && Number.isFinite(row.openInterestUsd));
  return rows.length ? rows.reduce((sum, row) => sum + (row.openInterestUsd as number), 0) : null;
}

/** The newest time any line of the context was read, ms; null with nothing read. */
export function contextReadAt(context: MarketContext): number | null {
  const times = [...context.venues.map((row) => row.at), ...(context.move ? [context.move.at] : []), ...(context.news && context.news.count > 0 ? [context.news.readAt] : []), ...(context.insight ? [context.insight.readAt] : [])];
  return times.length ? Math.min(...times) : null;
}
