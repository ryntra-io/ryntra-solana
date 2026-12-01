import { create } from 'zustand';
import type { HarborPool } from '../../city/lib/districts/harbor/pools.ts';
import { SOL_MINT } from '../../city/lib/earn/lst.ts';

/*
 * A DLMM pool of SOL against any other coin, read one by one for its own page (`/api/city/earn/piers?pool=`):
 * Earn's list carries the city's own pools (SOL against USDC or a staked SOL), and a person who opened another pool's
 * page may put money in it too: the action is opened, not the showcase. `zap` — the token program that keeps
 * its other coin; a deposit from SOL alone is built for a coin of either. `coin` — what that coin's own mint
 * says before a deposit: the fee it takes from every transfer of it, and what holds new money back now.
 */

/** What holds new money back by the coin itself — the coin door's codes (`lib/earn-pools/coin-door.ts`). */
export type CoinHoldCode = 'COIN_HOOK' | 'COIN_PAUSED' | 'COIN_STEP_HOLD';
/**
 * The other coin's own word: its fee on a transfer, basis points (null — none), its hold now (null — none), and whether
 * its issuer keeps a right over it (to freeze, pause or move it, to change its fee or set a program on its transfers).
 */
export type OneCoin = Readonly<{ feeBps: number | null; hold: Readonly<{ code: CoinHoldCode; until: string | null }> | null; issuer: boolean }>;

/** A hold of the coin's is asked again this often while the page stands: a pause lifted or a step passed opens the form by itself. */
export const HOLD_REREAD_MS = 60_000;

/** The hold in force at `nowMs`: a step's window that has passed holds nothing more. */
export function holdNow(coin: OneCoin | null, nowMs: number): CoinHoldCode | null {
  const hold = coin?.hold ?? null;
  if (!hold) return null;
  if (hold.code === 'COIN_STEP_HOLD' && hold.until !== null && Date.parse(hold.until) <= nowMs) return null;
  return hold.code;
}

const HOLDS: readonly string[] = ['COIN_HOOK', 'COIN_PAUSED', 'COIN_STEP_HOLD'];

/** The answer's `coin`, field by field; null where it carries none. */
export function oneCoinOf(value: unknown): OneCoin | null {
  if (!value || typeof value !== 'object') return null;
  const { feeBps, hold, issuer } = value as { feeBps?: unknown; hold?: unknown; issuer?: unknown };
  const held = hold && typeof hold === 'object' ? (hold as { code?: unknown; until?: unknown }) : null;
  return {
    feeBps: typeof feeBps === 'number' && Number.isInteger(feeBps) && feeBps > 0 && feeBps <= 10_000 ? feeBps : null,
    hold: held && typeof held.code === 'string' && HOLDS.includes(held.code) ? { code: held.code as CoinHoldCode, until: typeof held.until === 'string' ? held.until : null } : null,
    issuer: issuer === true,
  };
}

export type OnePier =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; pool: HarborPool; zap: 'token' | 'token-2022' | null; coin: OneCoin | null }>
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'error' }>;

type Store = {
  byAddress: Readonly<Record<string, OnePier>>;
  /** Reads the pool once; a read that failed is asked again the next time. */
  load: (address: string) => Promise<void>;
  /** Reads a pool already read once more, quietly — the read on screen stands until the new one answers. */
  reread: (address: string) => Promise<void>;
};

const READ_MS = 15_000;

/** The answer of the one-pool read, or null where it is not one. */
export function onePierOf(address: string, status: number, json: unknown): OnePier {
  const body = json && typeof json === 'object' ? (json as { pools?: unknown; zap?: unknown; coin?: unknown }) : null;
  const pool = body && Array.isArray(body.pools) ? (body.pools[0] as HarborPool | undefined) : undefined;
  if (status >= 200 && status < 300 && pool && pool.address === address && pool.kind === 'dlmm' && pool.x && pool.y) {
    return { status: 'ready', pool, zap: body?.zap === 'token-2022' ? 'token-2022' : body?.zap === 'token' ? 'token' : null, coin: oneCoinOf(body?.coin) };
  }
  return status === 404 ? { status: 'none' } : { status: 'error' };
}

export const useOnePier = create<Store>((set, get) => ({
  byAddress: {},
  load: async (address) => {
    const known = get().byAddress[address];
    if (known && known.status !== 'error') return;
    set({ byAddress: { ...get().byAddress, [address]: { status: 'loading' } } });
    let next: OnePier;
    try {
      const response = await fetch(`/api/city/earn/piers?pool=${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(READ_MS) });
      next = onePierOf(address, response.status, await response.json().catch(() => null));
    } catch {
      next = { status: 'error' };
    }
    set({ byAddress: { ...get().byAddress, [address]: next } });
  },
  reread: async (address) => {
    if (get().byAddress[address]?.status !== 'ready') return;
    try {
      const response = await fetch(`/api/city/earn/piers?pool=${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(READ_MS) });
      const next = onePierOf(address, response.status, await response.json().catch(() => null));
      if (next.status === 'ready') set({ byAddress: { ...get().byAddress, [address]: next } });
    } catch {
      /* The read on screen stands. */
    }
  },
}));

/** A pool read one by one, once it is there. */
export function onePool(address: string): HarborPool | null {
  const read = useOnePier.getState().byAddress[address];
  return read?.status === 'ready' ? read.pool : null;
}

/** SOL against any other coin — the pairs a pier's add from SOL builds on. */
export function solPair(pool: Readonly<{ x: Readonly<{ mint: string }>; y: Readonly<{ mint: string }> }>): boolean {
  const xSol = pool.x.mint === SOL_MINT;
  return xSol !== (pool.y.mint === SOL_MINT);
}
