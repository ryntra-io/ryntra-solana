import { PRO_STOPS, type ProBoat, type ProPier, type ProStop } from '../../city/lib/earn/pro.ts';

/**
 * Pure helpers for the DLMM Pro «Your agent looks after it» toggle on the ticket.
 *
 * Unlike classic DLMM (which delegates through a Squads smart account and rebalances), DLMM Pro care approves a
 * position delegate strictly with `claimFee`, `claimReward`, and `removeLiquidity` — every payout goes directly to
 * the owner's wallet and the delegate never rebalances or adds liquidity.
 */

export const PRO_CARE_STOP_IDS = ['0', '10', '25'] as const;
export type ProCareStopId = (typeof PRO_CARE_STOP_IDS)[number];

/** Converts the segmented control id into the engine's stop percentage (0, 10, or 25). */
export function proCareStopOf(id: ProCareStopId): ProStop {
  const n = Number(id) as ProStop;
  return PRO_STOPS.includes(n) ? n : 0;
}

/**
 * Whether DLMM Pro agent care is offered on this pool: the server's care gate open — for any coin the protocol takes, a stock's pool apart: its price stands still while its market is closed, and the server refuses its care.
 */
export function proCareEligible(pier: ProPier, _network: 'devnet' | 'mainnet', careOpen: boolean): boolean {
  return careOpen && !pier.stock;
}

/** Active cared DLMM Pro positions belonging to this pool, shown at the top of the pool's ticket. */
export function proCaredHere(boats: readonly ProBoat[] | null | undefined, pool: string): ProBoat[] {
  if (!boats || boats.length === 0) return [];
  return boats.filter((boat) => boat.pool === pool && !boat.empty && boat.cared);
}
