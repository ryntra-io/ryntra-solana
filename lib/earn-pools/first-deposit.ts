/**
 * The first deposit of a pool whose price stands away from the market's.
 *
 * A concentrated pool's price is where its last trade left it. A pool nobody trades in lags the market, and while it
 * holds nothing at its price no arbitrage pulls it back. A first deposit there is put in at the old price — and the
 * first arbitrage takes the difference out of it: a pool of SOL · USDC at 68.23 while the market says 71.5 sells the
 * depositor's SOL 4.6 % under the market.
 *
 * How far is too far — beyond both bounds, either side of the market alike:
 * - **more than two of the pool's price steps,** counted in steps (a pool two steps under the market stands exactly as
 *   far as one two steps over it). The price stands somewhere inside its step, and one step on either
 *   side is the pool's own rounding; beyond two steps the pool is no longer saying the market's price in its own units.
 * - **more than one per cent.** Under it the gap is about what a swap's fee and a second's move of the market are — a
 *   pool of 1-basis-point steps would otherwise be called stale for the market's breathing.
 *
 * A pool that holds nothing at its price and stands that far takes no deposit: the swap that would pull its price to the
 * market cannot be made there (DLMM Pro swaps an exact input whole and has no price limit; with no liquidity at the
 * price there is nothing to swap against — the stand's rehearsal, `scripts/launch-qa/dlmm-pro-stale-price-rehearsal.mjs`).
 * A pool that holds liquidity and stands that far takes it, with the line said before the signature.
 *
 * Pure and client-safe: the engine refuses from it, the screens say it from it, the tests read it alike.
 */

import { gapPctOf } from "./bins.ts";

/** Steps of the pool's price beyond which its price is not the market's. */
export const DRIFT_STEPS = 2;
/** Per cent of the market's price under which a gap is the market's breathing, whatever the pool's step. */
export const DRIFT_FLOOR_PCT = 1;

/** Per cent above the market from which a pool of this step stands away from it: two steps, or one per cent, whichever is wider. */
export function driftFloorPct(stepBps: number): number {
  const steps = Number.isFinite(stepBps) && stepBps > 0 ? (Math.pow(1 + stepBps / 10_000, DRIFT_STEPS) - 1) * 100 : 0;
  return Math.max(DRIFT_FLOOR_PCT, steps);
}

/** A ratio of prices — per cent, positive above — in the pool's own steps, signed; null where the step is not one. */
export function stepsOfPct(pct: number, stepBps: number): number | null {
  if (!(stepBps > 0) || !Number.isFinite(stepBps) || !Number.isFinite(pct) || !(1 + pct / 100 > 0)) return null;
  const steps = Math.log(1 + pct / 100) / Math.log(1 + stepBps / 10_000);
  return Number.isFinite(steps) ? steps : null;
}

/** Whether a move of `pct` per cent stands beyond both bounds: more than two of the pool's steps, and more than one per cent. */
export function farFrom(pct: number, stepBps: number): boolean {
  const steps = stepsOfPct(pct, stepBps);
  return steps !== null && Math.abs(steps) > DRIFT_STEPS && Math.abs(pct) > DRIFT_FLOOR_PCT;
}

export type PriceDrift = Readonly<{
  /** Y per one X in whole coins, as the market prices the pair. */
  marketPrice: number;
  /** How far the pool's price stands from the market's, per cent of the market's: positive — the pool is dearer. */
  gapPct: number;
  /** The same gap in the pool's own price steps, signed. */
  steps: number;
  /** Beyond both bounds: the pool's price is not the market's. */
  far: boolean;
}>;

/** How far a pool's price stands from the market's; null where the market's price, or the pool's step, is not known. */
export function priceDrift(poolPrice: number, marketPrice: number | null, stepBps: number): PriceDrift | null {
  const gapPct = gapPctOf(poolPrice, marketPrice);
  if (gapPct === null || marketPrice === null) return null;
  const steps = stepsOfPct(gapPct, stepBps);
  if (steps === null) return null;
  return { marketPrice, gapPct, steps, far: farFrom(gapPct, stepBps) };
}

/**
 * What a deposit into the pool may be: `open` — nothing to say; `warn` — open, with the line before the signature (the
 * pool holds liquidity, but its price stands far); `held` — no deposit: nothing at its price, and the price stands far.
 */
export type FirstDeposit = "open" | "warn" | "held";

export function firstDeposit(drift: Pick<PriceDrift, "far"> | null, empty: boolean): FirstDeposit {
  if (!drift?.far) return "open";
  return empty ? "held" : "warn";
}

/**
 * How far an opening's own swap moves a pool's price, per cent of the price before it, signed; null where either is not
 * a price. Where little or nothing stands at the price, the swap an opening from one coin makes walks over the empty
 * steps to the nearest liquidity — the stand moved a pool 33 % with 0.1 SOL — and the position would stand on that price.
 */
export function swapJumpPct(priceBefore: number, priceAfter: number): number | null {
  if (!(priceBefore > 0) || !(priceAfter > 0) || !Number.isFinite(priceBefore) || !Number.isFinite(priceAfter)) return null;
  return (priceAfter / priceBefore - 1) * 100;
}

/**
 * A pool's first deposit by its bins' answer (`GET /api/v1/earn/pools/bins`): the gap to the market's price, and
 * whether nothing lies on the step the price stands in. Null where the market's price was not read — nothing is said.
 */
export function binsFirstDeposit(answer: Readonly<{ price: number; stepBps: number; market: Readonly<{ price: number | null }>; bins: readonly Readonly<{ offset: number; x: string; y: string }>[] }>): Readonly<{ drift: PriceDrift; empty: boolean; verdict: FirstDeposit }> | null {
  const drift = priceDrift(answer.price, answer.market.price, answer.stepBps);
  if (!drift) return null;
  const here = answer.bins.find((bin) => bin.offset === 0);
  const empty = here ? BigInt(here.x) === 0n && BigInt(here.y) === 0n : false;
  return { drift, empty, verdict: firstDeposit(drift, empty) };
}
