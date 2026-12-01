import type { PositionRow } from '../../city/lib/exchange/account.ts';
import type { OrderBody } from '../../city/lib/exchange/engine.ts';
import type { FuturesMarket } from '../../lib/phoenix/market-data.ts';
import { DEFAULT_PERP_SLIPPAGE_BPS } from '../../lib/phoenix/orders-model.ts';

/**
 * A position cut by half: the engine's own reduce (`kind: 'reduce'`, not a close) at half its lots, rounded down; null
 * under one lot. A lot is 10^−d of the asset (d — the market's `baseLotsDecimals`, below zero for a lot of many coins),
 * so the position's lots are its size × 10^d, counted whole first — two lots are never read as 1.999… The engine reads
 * the position again at the Review and refuses a cut larger than it holds. Pure.
 */
export function halfBody(owner: string, market: Pick<FuturesMarket, 'baseLotsDecimals'> | null, row: Pick<PositionRow, 'symbol' | 'size'>, v1: boolean, slippageBps = DEFAULT_PERP_SLIPPAGE_BPS): OrderBody | null {
  if (!market || market.baseLotsDecimals === null || row.size === null || !Number.isFinite(row.size)) return null;
  const whole = Math.round(Math.abs(row.size) * 10 ** market.baseLotsDecimals);
  const lots = Math.floor(whole / 2);
  if (!Number.isFinite(lots) || lots < 1) return null;
  return { kind: 'reduce', owner, symbol: row.symbol, size: String(lots), close: false, slippageBps, ...(v1 ? { format: 'v1' as const } : {}) };
}
