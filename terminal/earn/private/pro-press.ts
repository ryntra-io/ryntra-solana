/**
 * «Earn» from the private balance in a pool of DLMM Pro: which target the Pro store must hold before its
 * Review and its signature, which Review is of that target, and which coins a position may pay. Pure decisions; the run
 * is `usePrivateEarn.ts` (`runProPool`), the order of steps `lib/privacy/earn/flow.ts` — the same as Earn's pools.
 * Type imports only, so the tests read it as it is.
 */

import type { ProBoat, ProPier } from '../../../city/lib/earn/pro.ts';
import type { ProTarget } from '../../../city/lib/earn/pro-store.ts';

/** Wrapped SOL, as a pool names SOL. */
const WSOL = 'So11111111111111111111111111111111111111112';

/** What the person pressed on a pool of DLMM Pro: an opening of the pier on screen, or one action on a position. */
export type ProPress = Readonly<{ kind: 'open' }> | Readonly<{ kind: 'collect' | 'leave' | 'close'; nftMint: string }>;

/** The Pro store's target for a press: an opening asks one transaction (`zap`), as the terminal's ticket does. */
export const proTargetOf = (press: ProPress): ProTarget => (press.kind === 'open' ? { kind: 'open', zap: true } : press);

/** Whether the Pro store holds exactly the target pressed: the same pier for an opening, the same position for the rest. */
export function holdsProTarget(pro: Readonly<{ pier: Readonly<{ address: string }> | null; boat: Readonly<{ nftMint: string }> | null; target: ProTarget | null }>, press: ProPress, pool: string | null): boolean {
  if (press.kind === 'open') return pro.target?.kind === 'open' && pro.boat === null && pool !== null && pro.pier?.address === pool;
  return pro.boat?.nftMint === press.nftMint && (pro.target === null || (pro.target.kind === press.kind && 'nftMint' in pro.target && pro.target.nftMint === press.nftMint));
}

/** Whether a Pro Review's key is of the target pressed: an opening in one transaction of this pier, or this position's action. */
export function proReviewKeyOf(key: string | null, owner: string, press: ProPress, pool: string | null): boolean {
  if (!key) return false;
  if (press.kind === 'open') return pool !== null && key.startsWith(`pro:open:${owner}:${pool}:`) && key.endsWith(':zap');
  return key === `pro:${press.kind}:${owner}:${press.nftMint}`;
}

/** The coins a Pro position may pay: the pier's two, and each reward's own. */
export function proMints(pier: Readonly<{ x: Pick<ProPier['x'], 'mint'>; y: Pick<ProPier['y'], 'mint'> }>, boat: Pick<ProBoat, 'rewards'> | null): readonly string[] {
  const rewards = (boat?.rewards ?? []).map((reward) => reward.mint).filter((mint): mint is string => typeof mint === 'string' && mint.length > 0);
  // Wrapped SOL always: a build that unwraps what she held before must not count it as arrived (`plan.ts` `arrivedOf`).
  return [...new Set([pier.x.mint, pier.y.mint, ...rewards, WSOL])];
}
