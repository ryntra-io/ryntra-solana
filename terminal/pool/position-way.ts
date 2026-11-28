'use client';

import { useEffect, useMemo } from 'react';
import { EARN_OPEN } from '../../city/lib/earn/flag.ts';
import { LST_BY_MINT, SOL_MINT } from '../../city/lib/earn/lst.ts';
import { USDC_MINT, pierOf } from '../../city/lib/earn/pier.ts';
import { proOffered } from '../../city/lib/earn/pro.ts';
import { useProPier } from '../../city/lib/earn/pro-store.ts';
import { useEarnData } from '../../city/lib/earn/store.ts';
import { proOffer, type DeskPool } from './desk-pool.ts';

/*
 * Whether a position opens in a pool from here, read apart from the ticket: the page asks it for its column
 * («Be the first») while the ticket itself (`PoolSide.tsx`) comes in its own part of the code, after the page's first
 * frame. Moved from `PoolSide.tsx` as it was; nothing in it changed.
 */

/**
 * Whether a position opens in a pool from here: its form (`open`), not known yet (`waiting`), or none (`none`) — then
 * the ticket has no Position tab at all (the QA of 19.11: on ~75 of 80 pools the tab said «Positions here —
 * coming» over an empty column, and on MET/SOL it sent the person to a pool with $0 in it). A DLMM Pro pool where the
 * engine serves it and the terminal offers it (`proOffer` — the city's own pools; any pool once its switch is open), a
 * DLMM pool Earn adds to (SOL against USDC or a staked SOL). Read only: nothing here opens anything.
 */
export type PositionWay = 'open' | 'waiting' | 'none';

export function usePositionWay(pool: DeskPool): PositionWay {
  const proList = useProPier((st) => st.list);
  const harbor = useHarborPool(pool);
  const harborList = useEarnData((st) => st.piers);
  useEffect(() => {
    if (pool.venue === 'pro') void useProPier.getState().loadPiers();
  }, [pool.venue]);
  if (pool.venue === 'pro') {
    if (!pool.pro) return 'none';
    if (proList.status === 'idle' || proList.status === 'loading') return 'waiting';
    if (proList.status !== 'ready') return 'none';
    const served = proList.value.piers.find((pier) => pier.address === pool.address) ?? null;
    return proOffer(pool.pro, served !== null, served !== null && proOffered(served, proList.value.network)) === 'ticket' ? 'open' : 'none';
  }
  if (harbor) return 'open';
  // A DLMM pool of SOL against USDC or a staked SOL may be one Earn adds to: not known until Earn's pools are read.
  const harborLike = pool.venue === 'dlmm' && harborPair(pool);
  return harborLike && EARN_OPEN && (harborList.status === 'idle' || harborList.status === 'loading') ? 'waiting' : 'none';
}

/** SOL against USDC or a staked SOL — the pairs Earn's own pools are made of (`pierOf`). */
function harborPair(pool: Pick<DeskPool, 'x' | 'y'>): boolean {
  const xSol = pool.x.mint === SOL_MINT;
  if (xSol === (pool.y.mint === SOL_MINT)) return false;
  const other = xSol ? pool.y.mint : pool.x.mint;
  return other === USDC_MINT || LST_BY_MINT.has(other);
}

/** A DLMM pool of Earn's own (`/api/city/earn/piers`): SOL against USDC or a staked SOL — the pools Earn adds to. */
export function useHarborPool(pool: DeskPool) {
  const list = useEarnData((st) => st.piers);
  useEffect(() => {
    if (EARN_OPEN && pool.venue !== 'pro') void useEarnData.getState().loadPiers();
  }, [pool.venue]);
  return useMemo(() => {
    if (pool.venue === 'pro' || list.status !== 'ready') return null;
    const found = list.value.pools.find((entry) => entry.address === pool.address);
    return found && pierOf(found) ? found : null;
  }, [list, pool.venue, pool.address]);
}
