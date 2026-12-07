'use client';

import { factsHref, factsOf, type AssetFacts } from '../../../lib/predictions/explain/facts.ts';
import type { PoolView } from '../../../lib/predictions/shelf/types.ts';
import { SHELF_API } from '../model.ts';
import { useRead, type Read } from '../useShelf.ts';

/**
 * The agent's reads for its explanation: a market's pool as everyone reads it — no wallet, one answer at the
 * edge for every reader — and the coin's numbers behind a price question. Each read again while the page is in view.
 */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A market's pool from the chain: its reserves, liquidity, price and end. */
export function usePublicPool(market: string | null): Read<PoolView> {
  return useRead(market ? `${SHELF_API}/pool?${new URLSearchParams({ market })}` : null, (body) => (isObject(body) && isObject(body.can) && typeof body.market === 'string' ? (body as PoolView) : null), 15_000);
}

/** The coin's numbers: its price, usual daily move, funding, news, and — for a move — the price when the market opened. */
export function useAssetFacts(asset: string | null, openedAt: number | null): Read<AssetFacts> {
  return useRead(asset ? factsHref(asset, openedAt) : null, factsOf, 60_000);
}
