/**
 * What a grid's «Stop» brings back to her wallet, by coin, as read just before she
 * signs it: the vault's own balances outside its orders and each order's rest, proceeds and maker's bonus. Wrapped SOL
 * comes back as SOL (the stop closes those accounts to her), so it counts as SOL. Pure: the reads are the screen's.
 *
 * It is a lower bound, never more: an order not read counts as nothing, the rents that come back too, and the stop's
 * own network fees are kept out of the SOL (`GRID_FEE_ROOM`). The deposits signed beside the stop are of these amounts,
 * and each is sent only once the chain shows that much arrived (`../earn/presigned.ts`) — a price that filled between
 * the read and the stop moves a coin into the other, and the rest goes in with «Back to private balance».
 */

import { DUST_LAMPORTS, EDGE_FEE_LAMPORTS, WSOL } from '../earn/plan.ts';

/** An order of the vault as the order lane reads it (`lib/pro-limits/service.ts` `ProOrder`): only the fields read here. */
export type GridOrderBack = Readonly<{
  restsIn: string | null;
  restsRaw: string;
  paysIn: string | null;
  proceedsRaw: string;
  bonus: Readonly<{ mint: string | null; ownerRaw: string }>;
}>;

/** The vault's balances outside its orders, as the grid's status says them. */
export type GridVault = Readonly<{ coinRaw: string; quoteRaw: string; lamports: string }>;

/** The stop's own network fees, paid from her wallet, kept out of the SOL that goes in: room for several transactions. */
export const GRID_FEE_ROOM = EDGE_FEE_LAMPORTS;

const RAW = /^\d{1,30}$/;
const raw = (text: string | null | undefined): bigint => (typeof text === 'string' && RAW.test(text) ? BigInt(text) : 0n);

export type GridBack = Readonly<{ sol: bigint; tokens: Readonly<Record<string, bigint>> }>;

/**
 * The coins a stop brings back. `quote` — the pool's other coin, null when not known: then the vault's balance of it is
 * left out (an order names its own coins).
 */
export function gridBackOf(input: Readonly<{ coin: string; quote: string | null; vault: GridVault; orders: readonly GridOrderBack[] }>): GridBack {
  let sol = raw(input.vault.lamports);
  const tokens: Record<string, bigint> = {};
  const add = (mint: string | null, amount: bigint) => {
    if (!mint || amount <= 0n) return;
    if (mint === WSOL) sol += amount;
    else tokens[mint] = (tokens[mint] ?? 0n) + amount;
  };
  add(input.coin, raw(input.vault.coinRaw));
  add(input.quote, raw(input.vault.quoteRaw));
  for (const order of input.orders) {
    add(order.restsIn, raw(order.restsRaw));
    add(order.paysIn, raw(order.proceedsRaw));
    add(order.bonus.mint, raw(order.bonus.ownerRaw));
  }
  return { sol, tokens };
}

/** The SOL a deposit beside the stop puts in: what comes back less the stop's fees; none when that is dust. */
export function gridSolIn(back: GridBack): bigint {
  const left = back.sol > GRID_FEE_ROOM ? back.sol - GRID_FEE_ROOM : 0n;
  return left >= DUST_LAMPORTS ? left : 0n;
}
