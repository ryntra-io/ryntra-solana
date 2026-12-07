'use client';

import { create } from 'zustand';
import type { FloorPlan } from './floor-store';
import type { BetLeg, PerpLeg } from './model';

/**
 * The two legs each of the ticket's floors was drawn from: the Review draws the same picture before the signature —
 * for the very floor it was armed with, even after the ticket has counted a newer one, and never a picture of another.
 */
export type KeptPayoff = Readonly<{ perp: PerpLeg; bet: BetLeg; tickUsd: number | null }>;

const kept = new WeakMap<FloorPlan, KeptPayoff>();

export const usePayoff = create<Readonly<{ version: number; keep: (plan: FloorPlan, legs: KeptPayoff) => void }>>((set) => ({
  version: 0,
  keep: (plan, legs) => {
    const was = kept.get(plan);
    if (was && was.perp === legs.perp && was.bet === legs.bet && was.tickUsd === legs.tickUsd) return;
    kept.set(plan, legs);
    set((st) => ({ version: st.version + 1 }));
  },
}));

/** The legs a floor was drawn from on the ticket; null — none drawn for it. Re-read on every keep. */
export function usePayoffOf(plan: FloorPlan | null): KeptPayoff | null {
  usePayoff((st) => st.version);
  return plan ? (kept.get(plan) ?? null) : null;
}
