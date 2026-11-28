import type { CollateralStates } from '../../city/lib/exchange/engine.ts';
import { useExchange, type Connection } from '../../city/lib/exchange/store.ts';

/**
 * Where the Futures screen's collateral comes from and goes to — the one place.
 *
 * Today the source is the person's wallet: USDC goes from it into their Phoenix account (PDA 0, the cross subaccount)
 * and comes back to it, each move on the engine's Review (`/api/solana/futures/collateral/*`), signed by the wallet.
 *
 * The private layer comes in here and nowhere else: its source puts USDC from the private balance into a trading account
 * of its own, not tied to the wallet, and brings what comes out back to the private balance. The ticket, the positions
 * and the Review stay as they are; only what these functions call changes.
 */
export type MoneySource = 'wallet';
export const MONEY_SOURCE: MoneySource = 'wallet';

/** Open the form for a move of USDC — in or out — or close it with null. */
export function openMoney(action: 'deposit' | 'withdraw' | null): void {
  useExchange.getState().openCollateral(action);
}

/** Build the engine's Review of the move the form holds; the ticket's one action signs it. */
export function reviewMoney(connection: Connection): Promise<void> {
  return useExchange.getState().reviewCollateral(connection);
}

/** How much the move may be, in dollars: the wallet's USDC for a deposit, what Phoenix lets go for a withdrawal. */
export function collateralRoom(action: 'deposit' | 'withdraw', states: CollateralStates | null, withdrawableMicro: bigint | null): number | null {
  if (action === 'withdraw') return withdrawableMicro === null ? null : Number(withdrawableMicro) / 1e6;
  const wallet = states?.walletUsdc;
  return typeof wallet === 'string' && /^\d+$/.test(wallet) ? Number(wallet) / 1e6 : null;
}
