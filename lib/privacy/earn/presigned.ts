/**
 * The private balance's «Hide», with the deposits she signed beside a step (`../income/along.ts`
 * `alongsideMany`) used first. The order of steps stays `flow.ts`'s: what arrived on her wallet is read from the chain,
 * each coin the private balance takes goes back, SOL last. Here only: a coin's «Hide» sends the deposit already signed
 * for it — no new signature — when that deposit is for no more than arrived; otherwise the private balance's own «Hide»
 * runs as it always does. What arrived beyond a deposit — the rents a step gives back, a price that filled in between —
 * goes in right after it with the private balance's own «Hide»; if that does not land, it stays on the wallet and is
 * said (`Deps['pocket'].moved`).
 *
 * A deposit whose answer was lost is never followed by another of the same coin here: the flow reads the chain first.
 * Builds nothing, holds no key, keeps nothing.
 */

import type { Presigned } from '../income/along.ts';
import type { Deps } from './flow.ts';
import { DUST_LAMPORTS, EDGE_FEE_LAMPORTS, movedNothing } from './plan.ts';

/** SOL as `Coin` names it in the flow (`flow.ts` `SOL`). */
const SOL = 'SOL';

/** Why a deposit signed beforehand did not say it landed: it may have — the chain is read before anything goes in again. */
export const ALONG_UNSURE = 'ALONG_UNSURE';

export function presignedPocket(pocket: Deps['pocket'], deposits: () => readonly Presigned[], send: (deposit: Presigned) => Promise<string>): Deps['pocket'] {
  const used = new Set<Presigned>();
  let moved: bigint | null = null;
  let failed: string | null = null;
  return {
    ...pocket,
    hide: async (amount, mint) => {
      moved = null;
      failed = null;
      const coin = mint ?? SOL;
      const ready = deposits().find((deposit) => deposit.mint === coin && !used.has(deposit));
      // Only what came back: a deposit for more than arrived is never sent — the private balance's own «Hide» takes it.
      if (!ready || ready.amount <= 0n || ready.amount > amount) return pocket.hide(amount, mint);
      used.add(ready);
      let signature: string;
      try {
        signature = await send(ready);
      } catch (error) {
        // Refused before anything was sent (the wallet changed the bytes): the private balance's own «Hide» takes it.
        const code = (error as { code?: unknown } | null)?.code;
        if (typeof code === 'string' && movedNothing(code)) return pocket.hide(amount, mint);
        failed = ALONG_UNSURE;
        return null;
      }
      moved = ready.amount;
      // The rest of what arrived: SOL keeps the wallet's room for this «Hide»'s own fee, and dust is not worth one.
      const rest = coin === SOL ? amount - ready.amount - EDGE_FEE_LAMPORTS : amount - ready.amount;
      if (rest >= (coin === SOL ? DUST_LAMPORTS : 1n)) {
        const more = await pocket.hide(rest, mint);
        if (more) {
          moved = ready.amount + rest;
          return more;
        }
        // The rest's answer was lost: it may land. Nothing is said moved here — the flow reads the chain first.
        if (!movedNothing(pocket.failure())) {
          moved = null;
          failed = pocket.failure() ?? ALONG_UNSURE;
          return null;
        }
      }
      return signature;
    },
    failure: () => failed ?? pocket.failure(),
    moved: () => moved,
  };
}
