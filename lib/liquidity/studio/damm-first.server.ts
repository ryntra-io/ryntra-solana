/**
 * The DAMM v2 door's price check, read where it is true right now: the pool's account on the chain (its price
 * and reserves, through the engine's own DAMM v2 venue on the endpoints its actions use) and each coin's dollars from the
 * market (Jupiter's Price API, `lib/earn-pools/market-price.ts`) — never the indexed record, which is seconds behind
 * (`meteora-truth`, trap 6). The verdict is `./damm-first.ts`'s (`dammChainFirst`): a pool far from the market that holds
 * no more than the deposit brings is held, as an empty one is; a pool the chain did not show in time is not verified, and
 * held — «try again in a moment». The read is held to its own deadline, started beside the door's other reads.
 */

import { jupiterUsd } from "../../earn-pools/market-price.ts";
import { DAMM_POOL_UNREAD, dammChainFirst, dammChainHold, type DammChainPool, type DammHold } from "./damm-first.ts";

/** How long the door waits for the pool and the market's price beside its other reads. */
export const DAMM_FIRST_READ_MS = 6_000;

/** The pool's two mints and its state as the chain holds it. */
export type DammPoolRead = Readonly<{ x: string; y: string; pool: DammChainPool }>;

type PoolReader = (pool: string) => Promise<DammPoolRead | null>;
type MarketReader = (mints: readonly string[]) => Promise<Readonly<Record<string, number>>>;

async function readOnChain(address: string): Promise<DammPoolRead | null> {
  /* The engine's own reader, loaded when the door asks: a test hands its own and never loads the chain's. */
  const { readDammPool } = await import("./actions.server.ts");
  const pool = await readDammPool(address);
  if (!pool) return null;
  return { x: pool.tokenX.mint, y: pool.tokenY.mint, pool: { price: Number(pool.price), reserveX: BigInt(pool.reserves.x.units), reserveY: BigInt(pool.reserves.y.units) } };
}

/** Whether an add of `deposit` (base units of the pool's X and Y) into the DAMM v2 pool at `address` is held back; null — nothing to hold. */
export async function dammFirstDepositHold(address: string, deposit: Readonly<{ x: bigint; y: bigint }>, deps: Readonly<{ read?: PoolReader; market?: MarketReader; ms?: number }> = {}): Promise<DammHold | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), deps.ms ?? DAMM_FIRST_READ_MS);
  });
  const work = (async (): Promise<DammHold | null> => {
    const read = await (deps.read ?? readOnChain)(address).catch(() => null);
    if (!read) return DAMM_POOL_UNREAD;
    const usd: Readonly<Record<string, number>> = await (deps.market ?? jupiterUsd)([read.x, read.y]).catch(() => ({}));
    return dammChainHold(dammChainFirst(read.pool, { xUsd: usd[read.x] ?? null, yUsd: usd[read.y] ?? null }, deposit));
  })();
  try {
    const answer = await Promise.race([work, late]);
    return answer === undefined ? DAMM_POOL_UNREAD : answer;
  } finally {
    clearTimeout(timer);
  }
}
