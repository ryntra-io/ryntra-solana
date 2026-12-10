'use client';

import { useEffect, useMemo } from 'react';
import { EARN_OPEN } from '../../city/lib/earn/flag.ts';
import { pierOf } from '../../city/lib/earn/pier.ts';
import { proOffered, type ProPier } from '../../city/lib/earn/pro.ts';
import { useProPier } from '../../city/lib/earn/pro-store.ts';
import { useEarnData } from '../../city/lib/earn/store.ts';
import { proOffer, type DeskPool } from './desk-pool.ts';
import { solPair, useOnePier, type OneCoin } from './one-pier.ts';
import { useOnePro } from './one-pro.ts';

/*
 * Whether a position opens in a pool from here, read apart from the ticket: the page asks it for its column
 * («Be the first») while the ticket itself (`PoolSide.tsx`) comes in its own part of the code, after the page's first
 * frame. Moved from `PoolSide.tsx` as it was; nothing in it changed.
 */

/**
 * Whether a position opens in a pool from here: its form (`open`), not known yet (`waiting`), or none (`none`) — then
 * the ticket has no Position tab at all (the QA of 19.11: on ~75 of 80 pools the tab said «Positions here —
 * coming» over an empty column, and on MET/SOL it sent the person to a pool with $0 in it). A DLMM Pro pool where the
 * engine serves it and the terminal offers it (`proOffer` — any pool of SOL unless its emergency switch is closed), a
 * DLMM pool of SOL against any other coin (Earn's own list, or the pool read one by one for its page). Read
 * only: nothing here opens anything.
 */
export type PositionWay = 'open' | 'waiting' | 'none';

export function usePositionWay(pool: DeskPool): PositionWay {
  const proList = useProPier((st) => st.list);
  const harbor = useHarborPool(pool);
  const harborList = useEarnData((st) => st.piers);
  const one = useOnePier((st) => st.byAddress[pool.address] ?? null);
  const pro = useServedPro(pool);
  useEffect(() => {
    if (pool.venue === 'pro') void useProPier.getState().loadPiers();
  }, [pool.venue]);
  if (pool.venue === 'pro') {
    if (!pool.pro) return 'none';
    if (pro === 'waiting') return 'waiting';
    if (proList.status !== 'ready') return 'none';
    return proOffer(pool.pro, pro !== null, pro !== null && proOffered(pro, proList.value.network)) === 'ticket' ? 'open' : 'none';
  }
  if (harbor) return 'open';
  if (!EARN_OPEN) return 'none';
  // A DLMM pool of SOL against any other coin opens Earn's own form from SOL: not known until Earn's pools — or the pool
  // itself, read one by one — are read.
  const solLike = pool.venue === 'dlmm' && solPair(pool);
  if (solLike && (harborList.status === 'idle' || harborList.status === 'loading' || !one || one.status === 'loading')) return 'waiting';
  // Every other DLMM and DAMM v2 pool — a pair without SOL included — takes its own two coins (`./two-coin/`).
  return 'open';
}

/**
 * A DLMM pool a position opens in from its page: one of Earn's own list (`/api/city/earn/piers` — SOL against USDC or a
 * staked SOL), else, for SOL against any other coin, the pool read one by one (`./one-pier.ts`).
 */
export function useHarborPool(pool: DeskPool) {
  const list = useEarnData((st) => st.piers);
  const one = useOnePier((st) => st.byAddress[pool.address] ?? null);
  useEffect(() => {
    if (EARN_OPEN && pool.venue !== 'pro') void useEarnData.getState().loadPiers();
  }, [pool.venue]);
  const listed = list.status === 'ready' && list.value.pools.some((entry) => entry.address === pool.address);
  const listRead = list.status === 'ready' || list.status === 'error';
  const solLike = pool.venue === 'dlmm' && solPair(pool);
  useEffect(() => {
    if (EARN_OPEN && solLike && listRead && !listed) void useOnePier.getState().load(pool.address);
  }, [solLike, listRead, listed, pool.address]);
  return useMemo(() => {
    if (pool.venue === 'pro') return null;
    const found = list.status === 'ready' ? list.value.pools.find((entry) => entry.address === pool.address) : undefined;
    if (found) return pierOf(found) ? found : null;
    return one?.status === 'ready' && pierOf(one.pool) ? one.pool : null;
  }, [list, one, pool.venue, pool.address]);
}

/** What the one-by-one read says of a DLMM pool's coin: the token program that keeps it (a stock of Token-2022 keeps its two-coin ticket). */
export function useOneZap(address: string): 'token' | 'token-2022' | null {
  return useOnePier((st) => {
    const read = st.byAddress[address];
    return read?.status === 'ready' ? read.zap : null;
  });
}

/** The coin's own word from the one-by-one read — its fee on a transfer and what holds new money back now; null — not read, or none. */
export function useOneCoin(address: string): OneCoin | null {
  return useOnePier((st) => {
    const read = st.byAddress[address];
    return read?.status === 'ready' ? read.coin : null;
  });
}

/**
 * The DLMM Pro pier of a pool's page: the list's (the deepest 200), else the pier read one by one — any pool of SOL takes a position, not only the deepest. `waiting` until it is known; null — none.
 */
export function useServedPro(pool: Pick<DeskPool, 'venue' | 'address' | 'pro'>): ProPier | null | 'waiting' {
  const list = useProPier((st) => st.list);
  const one = useOnePro((st) => st.byAddress[pool.address] ?? null);
  const listed = list.status === 'ready' ? (list.value.piers.find((pier) => pier.address === pool.address) ?? null) : null;
  const ask = pool.venue === 'pro' && pool.pro !== null && list.status === 'ready' && listed === null;
  useEffect(() => {
    if (ask) void useOnePro.getState().load(pool.address);
  }, [ask, pool.address]);
  if (pool.venue !== 'pro') return null;
  if (list.status === 'idle' || list.status === 'loading') return 'waiting';
  if (list.status !== 'ready') return null;
  if (listed) return listed;
  if (!one || one.status === 'loading') return 'waiting';
  return one.status === 'ready' ? one.pier : null;
}
