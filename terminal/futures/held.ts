import { orderRows, positionRows } from '../../city/lib/exchange/account.ts';
import type { FuturesAccount, FuturesMarket } from '../../lib/phoenix/market-data.ts';
import { symbolKey } from '../../lib/phoenix/market-data.ts';
import type { Held } from './guard-order.ts';

/**
 * The cross position of a market as the Guard reads it from the account: its side, the TP and the stop Phoenix keeps for
 * it, and whether those are all its triggers. A pair Ryntra places stands as the position's own triggers with no row in
 * the book (the stop fires a market order); a TP or stop placed elsewhere may rest in the book as a row. `whole` is false
 * when the book holds more legs or stops of this market than the pair the position names — Phoenix replaces a
 * position's TP/SL as one pair, and a view that holds less must never send it back. Pure.
 */
export function heldOf(account: FuturesAccount | null, markets: readonly FuturesMarket[], symbol: string | null): Held {
  if (!account || !symbol) return null;
  const key = symbolKey(symbol);
  const row = positionRows(account, markets).find((one) => one.manageable && symbolKey(one.symbol) === key);
  if (!row) return null;
  const legs = orderRows(account).filter((order) => symbolKey(order.symbol) === key && (order.leg !== null || order.stop));
  const named = (row.tp !== null ? 1 : 0) + (row.sl !== null ? 1 : 0);
  const whole = legs.length <= named && legs.every((order) => order.leg !== null);
  return { side: row.side, tp: row.tp, sl: row.sl, whole };
}
