/**
 * «Put 1 SOL into SOL-USDC on DLMM Pro», «add 1 SOL to the SOL-USDC pool»: which of Earn's pools such a
 * sentence opens. With «Pro» — the pair's DLMM Pro pool that takes the deposit through its Zap, the deepest
 * if there are several; without — the pair's best pool the city adds to, the deepest of the classic ones, else of DLMM
 * Pro. A pool that takes nothing now (nothing at its price, far from the market's) is never opened.
 *
 * Pure: the screen and the tests read it as it is. Nothing here builds or signs: the ticket opens with the amount written
 * and the person presses its own button.
 */

/** A pool as Earn lists the ones it adds to (`rows.ts` `PoolRow`): only what this choice reads. */
export type Pooled = Readonly<{
  kind: 'pool' | 'pro';
  address: string;
  coins: readonly [Readonly<{ mint: string }>, Readonly<{ mint: string }>];
  depthUsd: number | null;
  takes: boolean;
  held: boolean;
}>;

/** Whether a pool is of this pair, in either order. */
export function ofPair(coins: Pooled['coins'], pair: readonly [Readonly<{ mint: string }>, Readonly<{ mint: string }>]): boolean {
  const [a, b] = [coins[0].mint, coins[1].mint];
  return (a === pair[0].mint && b === pair[1].mint) || (a === pair[1].mint && b === pair[0].mint);
}

const deepest = <T extends Pooled>(pools: readonly T[]): T | null =>
  pools.reduce<T | null>((best, pool) => (best === null || (pool.depthUsd ?? -1) > (best.depthUsd ?? -1) ? pool : best), null);

/** The pool the sentence opens, or null when the pair has none that takes a deposit here. */
export function poolForAsk<T extends Pooled>(pools: readonly T[], pair: readonly [Readonly<{ mint: string }>, Readonly<{ mint: string }>], pro: boolean): T | null {
  const open = pools.filter((pool) => pool.takes && !pool.held && ofPair(pool.coins, pair));
  if (pro) return deepest(open.filter((pool) => pool.kind === 'pro'));
  return deepest(open.filter((pool) => pool.kind === 'pool')) ?? deepest(open.filter((pool) => pool.kind === 'pro'));
}
