import { PublicKey } from '@solana/web3.js';
import { citySigner } from '@/city/lib/app-bridge/route';
import { GRID_AUTO_MODE, useGridAuto, type GridAutoRow } from '@/city/lib/bots/grid-auto';
import { ssaAddress } from '@/lib/mandate/ssa';
import { WSOL } from '@/lib/privacy/earn/plan';
import { ALONG_DEADLINE_MS, within, type SignMany } from '@/lib/privacy/income/along';
import { gridBackOf, gridSolIn, type GridOrderBack } from '@/lib/privacy/income/grid-back';
import { runBeside } from '@/terminal/earn/private/beside';
import { poolEndOfStop } from '@/terminal/earn/private/step-end';
import { GRID_NET, ordersKey, useGrid } from './grid-store';

/**
 * A grid's «Stop» with what comes back put into her private balance in the same
 * wallet approval (`terminal/earn/private/beside.ts`). What goes in, read the moment she signs — the stop is built and
 * the agent waits on it, so the vault holds still: the vault's balances and its orders (`lib/privacy/income/grid-back.ts`),
 * each coin the private balance takes, SOL less the stop's fees. Sent only once that much arrived; the rest by the
 * private balance's own «Hide». A «Stop» is never held up: when the private part cannot start, the stop runs alone.
 */

/** How long the stop waits for its deposits — the grid read again and the deposits built — before it goes alone, ms. */
export const GRID_ALONG_MS = 2 * ALONG_DEADLINE_MS;

/** The pool's other coin, from the grid's own market read: null when it is not the grid's pool or does not answer. */
async function quoteOf(row: Pick<GridAutoRow, 'coin' | 'pool'>): Promise<string | null> {
  const known = useGrid.getState().markets[row.coin]?.value ?? (await useGrid.getState().loadMarket(row.coin).catch(() => null));
  return known && known.pool === row.pool ? known.quote.mint : null;
}

/** The vault's orders of the grid's coin, as the order lane reads them; none where the lane runs on another network. */
async function ordersOf(row: Pick<GridAutoRow, 'coin' | 'settings' | 'vaultIndex'>): Promise<readonly GridOrderBack[]> {
  if (GRID_NET === null || GRID_NET !== GRID_AUTO_MODE) return [];
  try {
    const vault = ssaAddress.vault(new PublicKey(row.settings), row.vaultIndex).toBase58();
    await useGrid.getState().readOrders(vault, row.coin);
    const read = useGrid.getState().orders[ordersKey(vault, row.coin)];
    return read?.status === 'ready' && read.value ? read.value : [];
  } catch {
    return [];
  }
}

/**
 * «Stop and take it back» on a grid by itself. `keep` — the revoke alone: nothing comes back, the stop is the plain one.
 * Resolves once the stop and anything private after it ended.
 */
export async function stopGridPrivately(connection: Readonly<{ wallet: string; address: string }>, row: GridAutoRow, keep: boolean, privateMode: boolean): Promise<void> {
  const plain = () => useGridAuto.getState().stop(connection, row.key, keep).then(() => undefined);
  if (keep || GRID_AUTO_MODE === 'closed') return plain();
  let quote: string | null = null;
  const ran = await runBeside({
    connection,
    network: GRID_AUTO_MODE,
    privateMode,
    key: row.key,
    mints: async () => {
      quote = await within(quoteOf(row), ALONG_DEADLINE_MS);
      return [...new Set([row.coin, quote].filter((mint): mint is string => typeof mint === 'string' && mint !== WSOL))];
    },
    deadlineMs: GRID_ALONG_MS,
    sign: citySigner.signTransactions as unknown as SignMany,
    parts: async () => {
      const [orders] = await Promise.all([ordersOf(row), useGridAuto.getState().load(connection.address)]);
      const now = useGridAuto.getState().grids?.find((one) => one.key === row.key) ?? row;
      const back = gridBackOf({ coin: row.coin, quote, vault: now.vault, orders });
      return [...Object.entries(back.tokens).map(([mint, amount]) => ({ mint, amount })), { mint: 'SOL', amount: gridSolIn(back) }];
    },
    step: async (sign) => poolEndOfStop(await useGridAuto.getState().stop(connection, row.key, false, { sign })),
  });
  if (ran === 'plain') await plain();
}
