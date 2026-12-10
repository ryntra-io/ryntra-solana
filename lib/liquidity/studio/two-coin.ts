/**
 * Any pool of Meteora's two pool programs, read for an add of its own two coins: DLMM and DAMM v2, a pair of
 * any two coins (USDC · JUP, JitoSOL · USDC, MET · SOL), not only SOL against another. What the form needs from the
 * venue's record — each coin's mint, ticker and decimals, the pool's price — and what the Harbor says to this wallet
 * (`city/lib/earn/pier-gate.ts`, open until `closed`; the stop holds new money only). A pool whose price stands far from
 * the market's while it holds liquidity is said (`far`); one that holds nothing at an old price is the door's to refuse
 * (`./damm-first.ts`, the DLMM doors).
 *
 * Pure: the record and the environment are arguments.
 */

import type { CatalogPool } from "../catalog/model.ts";
import type { LiquidityPoolKind } from "../model.ts";
import type { LiquidityVenueId } from "./contract.ts";
import { dammFirstDeposit } from "./damm-first.ts";

export type TwoCoinCoin = Readonly<{ mint: string; symbol: string; decimals: number }>;

export type TwoCoinPool = Readonly<{
  venue: LiquidityVenueId;
  pool: string;
  x: TwoCoinCoin;
  y: TwoCoinCoin;
  /** Y per one X in whole coins, at the pool's price as the venue states it; null where it does not. */
  price: number | null;
  /** DAMM v2: the pool's price stands beyond 1 % of the market's while it holds liquidity — one line before the signature. */
  far: boolean;
  /** Whether this wallet may put new money in now. */
  add: "on" | "off";
  /** New money is stopped by the Harbor's stop (taking out stays open). */
  stopped: boolean;
}>;

type Units = Readonly<{ decimals: number | null }>;
type Counted = Readonly<{ action: string; deposit?: Readonly<{ x: Readonly<{ decimals?: number }>; y: Readonly<{ decimals?: number }> }> }>;

/**
 * Whether a Review counted the coins in the units the form did: the decimals the pool's record gave the form (the typed
 * amounts became base units with them) against the decimals the engine read from each mint on the chain (the Review's
 * deposit). A record that states other decimals than the mint makes every amount tenfold off: such an add is refused in
 * one line, never signed. A record that states none counted nothing in them (the form is not drawn without them); a
 * Review that is not an add, or names no decimals, does not agree.
 */
export function unitsAgree(pool: Readonly<{ x: Units; y: Units }>, preview: Counted | null | undefined): boolean {
  if (!preview || preview.action !== "add" || !preview.deposit) return false;
  const same = (stated: number | null, read: number | undefined) => typeof read === "number" && (stated === null || stated === read);
  return same(pool.x.decimals, preview.deposit.x.decimals) && same(pool.y.decimals, preview.deposit.y.decimals);
}

/** The venue of a catalogue kind. */
export const venueOfKind = (kind: LiquidityPoolKind): LiquidityVenueId => (kind === "damm-v2" ? "meteora-damm2" : "meteora-dlmm");

/** The catalogue kind a `?venue=` names: the terminal's own words (`dlmm`, `damm`, `damm-v2`) or the engine's. */
export function kindOfVenue(value: string | null | undefined): LiquidityPoolKind | null {
  const name = value?.trim().toLowerCase();
  if (name === "dlmm" || name === "meteora-dlmm") return "dlmm";
  if (name === "damm" || name === "damm-v2" || name === "meteora-damm2") return "damm-v2";
  return null;
}

/**
 * The pool as the form reads it; null where it cannot be an add of two coins — no record, one coin twice, or a coin
 * whose decimals the venue did not state (nothing could be counted in its units).
 */
export function twoCoinPoolOf(record: CatalogPool | null, admission: Readonly<{ add: boolean; stopped: boolean }>): TwoCoinPool | null {
  if (!record || record.x.mint === record.y.mint) return null;
  if (record.x.decimals === null || record.y.decimals === null) return null;
  const venue = venueOfKind(record.kind);
  const far = venue === "meteora-damm2" && dammFirstDeposit(record).verdict === "warn";
  return {
    venue,
    pool: record.address,
    x: { mint: record.x.mint, symbol: record.x.symbol || `${record.x.mint.slice(0, 4)}…`, decimals: record.x.decimals },
    y: { mint: record.y.mint, symbol: record.y.symbol || `${record.y.mint.slice(0, 4)}…`, decimals: record.y.decimals },
    price: record.price !== null && Number.isFinite(record.price) && record.price > 0 ? record.price : null,
    far,
    add: admission.add ? "on" : "off",
    stopped: admission.stopped,
  };
}
