/**
 * The one check every door that brings new money into a Meteora DLMM pool asks before the engine's Review:
 * the pool's active bin and its price against the market's (`./bins.server.ts`, the bins' own read, Jupiter beside it).
 * Nothing on the active bin and the price far from the market's — the deposit would go in at the old price and
 * arbitrage would take the difference: the door refuses with `PIER_PRICE_STALE`, before anything is built.
 *
 * The doors: the Harbor's add (`app/api/city/earn/piers/review`), its Zap (`app/api/city/earn/piers/zap` — the ticket's
 * own way in, and the agent's autopilot), and a stock's DLMM pool (`app/api/city/earn/dlmm-stocks/review`). The read is
 * held to its own deadline, started beside the door's other reads, so a door stays within its time.
 *
 * A pool empty at its price takes no deposit while the market's price is not there to be read — the market did
 * not answer now (`PIER_MARKET_UNREAD`: try again in a moment), or answered without a price for one coin of the pair
 * (`PIER_MARKET_UNPRICED`: a deposit would set the price alone). A read of the pool that did not come back in time, or
 * that the chain did not answer, is no proof of anything: the Zap's door lets it pass (`unread: "pass"`, the default — the
 * Zap holds its own swap to a reference price and a floor, and a deep pool is not refused for a slow read), while a door
 * of two coins, which has no other check of the price, holds (`unread: "hold"` → `PIER_MARKET_UNREAD`, «try again in a
 * moment»). An address that is no DLMM pool is not held here: the engine's own Review refuses it in its own words.
 */

import type { EarnBinsAnswer } from "./bins.ts";
import { binsFirstDeposit } from "./first-deposit.ts";

/** How long a door waits for the bins and the market's price beside its other reads. */
export const FIRST_DEPOSIT_READ_MS = 6_000;

export type FirstDepositHold =
  | Readonly<{ code: "PIER_PRICE_STALE"; message: string; gapPct: number; steps: number }>
  | Readonly<{ code: "PIER_MARKET_UNREAD" | "PIER_MARKET_UNPRICED"; message: string }>;

type BinsReader = (pool: string) => Promise<Readonly<{ ok: true; value: EarnBinsAnswer }> | Readonly<{ ok: false; code?: string }>>;

/** The market did not answer, or the pool was not read in time: the person tries again in a moment. */
export const MARKET_UNREAD_MESSAGE = "The market's price was not read right now and the pool holds nothing at its own: try again in a moment. Nothing was built.";
/** The market prices one coin of the pair and not the other: nobody can say the empty pool's price is the market's. */
export const MARKET_UNPRICED_MESSAGE = "The market has no price for one coin of this pair now, and the pool holds nothing at its price: a deposit would set the price alone. Pick a pool with liquidity at its price. Nothing was built.";

/** The pool itself was not read in time, or the chain did not answer: its price cannot be set against the market's now. */
export const POOL_UNREAD_MESSAGE = "The pool's price could not be read against the market's right now: try again in a moment. Nothing was built.";

const unread = (): FirstDepositHold => ({ code: "PIER_MARKET_UNREAD", message: MARKET_UNREAD_MESSAGE });

/**
 * Whether a new deposit into the DLMM pool at `pool` is held back; null — nothing to hold. `unread` — what a read that did
 * not come back says: `pass` (the Zap's door, the default) or `hold` (a door of two coins).
 */
export async function dlmmFirstDepositHold(pool: string, deps: Readonly<{ read?: BinsReader; ms?: number; unread?: "hold" | "pass" }> = {}): Promise<FirstDepositHold | null> {
  /* The bins' own read, loaded when a door asks: a test hands its own and never loads the chain's reader. */
  const read = deps.read ?? (async (address: string) => (await import("./bins.server.ts")).readDlmmBins(address, 1));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.ms ?? FIRST_DEPOSIT_READ_MS);
  });
  try {
    const answer = await Promise.race([read(pool).catch(() => null), late]);
    /*
     * Not read in time, or the chain did not answer: nothing is known of the pool — not even that it is empty. The Zap's
     * door passes (its own reference price and floor stand; a deep pool is not refused for a slow read); a door of two
     * coins holds — nothing else of it checks the price. An address that is no pool is the engine's to refuse.
     */
    if (!answer || !answer.ok) return deps.unread === "hold" && !(answer && answer.code === "NOT_A_POOL") ? { code: "PIER_MARKET_UNREAD", message: POOL_UNREAD_MESSAGE } : null;
    const first = binsFirstDeposit(answer.value);
    if (!first) return null;
    if (first.verdict === "unread") return unread();
    if (first.verdict === "unpriced") return { code: "PIER_MARKET_UNPRICED", message: MARKET_UNPRICED_MESSAGE };
    if (first.verdict !== "held" || !first.drift) return null;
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
