/**
 * The vault's trader account as the chain holds it, read from its own bytes with Phoenix's decoder: whose key trades it,
 * whether the swap lock stands, the collateral, the position on the agent's market with its average entry, and how many
 * TP/SL stand on it. The agent decides from this, never from a cache: a position Phoenix's stop closed a block ago is
 * closed. Pure.
 */

import { decodeTrader } from "@ellipsis-labs/rise";

import type { PerpUnits } from "../phoenix/orders-model.ts";
import type { DelegateNow } from "./decide.ts";

export type TraderNow = Readonly<{
  delegate: DelegateNow;
  swapLocked: boolean;
  /** Phoenix dollars the account holds as collateral, micro-dollars (a quote lot is a micro-dollar); may be negative. */
  collateralMicro: bigint;
  /** Signed base lots on the market: above zero a long, under it a short. */
  positionLots: bigint;
  /** The average entry in dollars per one base unit; null without a position. */
  entryUsd: number | null;
  conditionals: number;
  /** The TP/SL's indexes in the trader's own TP/SL account (1 … 191): what a close lifts with the position. */
  conditionalIndexes: readonly number[];
  /** What may come out now: all the collateral when no position stands, nothing while one does. */
  freeMicro: bigint;
}>;

type Decoded = {
  authority: unknown;
  positionAuthority: unknown;
  disablePositionAuthoritySwap?: unknown;
  state?: { quoteLotCollateral?: unknown };
  positions?: { entries?: readonly { key: unknown; value: { baseLotPosition?: unknown; virtualQuoteLotPosition?: unknown } }[] };
  occupiedConditionalOrderIndices?: readonly unknown[];
};

const big = (value: unknown): bigint | null => {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isInteger(value)) return BigInt(value);
  return null;
};

/** Null when the bytes are not the vault's trader account. */
export function traderNowOf(data: Uint8Array, vault: string, agent: string, assetId: number, units: PerpUnits): TraderNow | null {
  let trader: Decoded;
  try {
    trader = decodeTrader(data) as unknown as Decoded;
  } catch {
    return null;
  }
  if (String(trader.authority) !== vault) return null;
  const authority = String(trader.positionAuthority);
  const delegate: DelegateNow = authority === agent ? "agent" : authority === vault ? "vault" : "other";
  const collateral = big(trader.state?.quoteLotCollateral);
  if (collateral === null) return null;
  let positionLots = 0n;
  let quote = 0n;
  for (const entry of trader.positions?.entries ?? []) {
    if (Number(big(entry.key) ?? -1n) !== assetId) continue;
    positionLots = big(entry.value.baseLotPosition) ?? 0n;
    quote = big(entry.value.virtualQuoteLotPosition) ?? 0n;
  }
  const base = positionLots < 0n ? -positionLots : positionLots;
  const paid = quote < 0n ? -quote : quote;
  /* Dollars per base unit: the quote paid (micro-dollars) over the size in units (lots ÷ 10^d). */
  const entryUsd = base > 0n && paid > 0n ? Number(paid) / 1_000_000 / (Number(base) / 10 ** units.baseLotsDecimals) : null;
  const conditionalIndexes = (Array.isArray(trader.occupiedConditionalOrderIndices) ? trader.occupiedConditionalOrderIndices : [])
    .map((index) => Number(big(index) ?? -1n))
    .filter((index) => Number.isInteger(index) && index >= 1 && index <= 191);
  return {
    delegate,
    swapLocked: trader.disablePositionAuthoritySwap === true,
    collateralMicro: collateral,
    positionLots,
    entryUsd,
    conditionals: conditionalIndexes.length,
    conditionalIndexes,
    freeMicro: positionLots === 0n && collateral > 0n ? collateral : 0n,
  };
}
