/**
 * The one check every door that brings new money into a Meteora DLMM pool asks before the engine's Review:
 * the pool's active bin and its price against the market's (`./bins.server.ts`, the bins' own read, Jupiter beside it).
 * Nothing on the active bin and the price far from the market's — the deposit would go in at the old price and
 * arbitrage would take the difference: the door refuses with `PIER_PRICE_STALE`, before anything is built.
 *
 * The doors: the Harbor's add (`app/api/city/earn/piers/review`), its Zap (`app/api/city/earn/piers/zap` — the ticket's
 * own way in, and the agent's autopilot), and a stock's DLMM pool (`app/api/city/earn/dlmm-stocks/review`). The read is
 * held to its own deadline, started beside the door's other reads, so a door stays within its time; a read that did not
 * come back in it says nothing, as the ticket's line says nothing.
 */

import type { EarnBinsAnswer } from "./bins.ts";
import { binsFirstDeposit } from "./first-deposit.ts";

/** How long a door waits for the bins and the market's price beside its other reads. */
export const FIRST_DEPOSIT_READ_MS = 6_000;

export type FirstDepositHold = Readonly<{ code: "PIER_PRICE_STALE"; message: string; gapPct: number; steps: number }>;

type BinsReader = (pool: string) => Promise<Readonly<{ ok: true; value: EarnBinsAnswer }> | Readonly<{ ok: false }>>;

/** Whether a new deposit into the DLMM pool at `pool` is held back; null — nothing to hold, or nothing read in time. */
export async function dlmmFirstDepositHold(pool: string, deps: Readonly<{ read?: BinsReader; ms?: number }> = {}): Promise<FirstDepositHold | null> {
  /* The bins' own read, loaded when a door asks: a test hands its own and never loads the chain's reader. */
  const read = deps.read ?? (async (address: string) => (await import("./bins.server.ts")).readDlmmBins(address, 1));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.ms ?? FIRST_DEPOSIT_READ_MS);
  });
  try {
    const answer = await Promise.race([read(pool).catch(() => null), late]);
    if (!answer || !answer.ok) return null;
    const first = binsFirstDeposit(answer.value);
    if (first?.verdict !== "held") return null;
    const gap = Math.abs(first.drift.gapPct).toFixed(2);
    const side = first.drift.gapPct > 0 ? "above" : "below";
    return {
      code: "PIER_PRICE_STALE",
      message: `The pool's price stands ${gap} % ${side} the market's and nothing is on its active bin: a deposit would go in at the old price and arbitrage would take the difference. Nothing was built.`,
      gapPct: first.drift.gapPct,
      steps: first.drift.steps,
    };
  } finally {
    clearTimeout(timer);
  }
}
