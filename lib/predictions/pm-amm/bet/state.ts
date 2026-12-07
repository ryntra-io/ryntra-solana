/**
 * Where a pari stands and what a wallet can do on it now — pure, from the vault, its market and the wallet's position
 * as the chain holds them.
 *
 * The states:
 * - `collecting` — stakes are taken until `commit_end_ts`;
 * - `ready` — the collection is over and the market can start: the authority or the resolver launches it;
 * - `stuck` — the collection is over and the market can never start (below the minimum, one side only, odds outside
 *   1–99 %, too late, or someone has already refunded): every stake comes back 1:1;
 * - `live` — the market trades until its end;
 * - `awaiting` — the market has ended and its resolver has not named the result; after the grace anyone voids it;
 * - `resolved` — the market has its result, and the vault has not collected its claim yet;
 * - `settled` — the vault has collected: the winners claim their share;
 * - `voided` — no result in time: everyone claims their stake's share of what the vault holds.
 */

import type { MarketState } from "../market.ts";
import { claimOf, launchBlock, refundOf, refundOpen, voidAtOf } from "./math.ts";
import type { BetPositionState, BetVaultState } from "./vault.ts";

export const PARI_STATES = ["collecting", "ready", "stuck", "live", "awaiting", "resolved", "settled", "voided"] as const;
export type PariState = (typeof PARI_STATES)[number];

/**
 * What a wallet asks the server to build. `resolve` is the resolver's own: «своя подія» has no Ryntra judge, so the
 * person who judges names the result from the page (and the vault collects in the same transaction).
 */
export const PARI_ACTIONS = ["commit", "launch", "resolve", "claim", "refund", "void"] as const;
export type PariAction = (typeof PARI_ACTIONS)[number];

type Market = Pick<MarketState, "resolved" | "winningSide" | "endTs"> | null;

export function pariState(vault: BetVaultState, market: Market, nowSeconds: number): PariState {
  if (vault.voided) return "voided";
  if (vault.settled) return "settled";
  if (!vault.launched) {
    if (vault.refunding) return "stuck";
    if (nowSeconds < vault.commitEndTs) return "collecting";
    return launchBlock(vault, nowSeconds) === null ? "ready" : "stuck";
  }
  if (market?.resolved) return "resolved";
  return nowSeconds < vault.marketEndTs ? "live" : "awaiting";
}

/** The side that won, once anyone knows it: the vault's own after a settlement, the market's before. */
export function winningOf(vault: BetVaultState, market: Market): "yes" | "no" | null {
  if (vault.voided) return null;
  const side = vault.winningSide || (market?.resolved ? market.winningSide : 0);
  return side === 1 ? "yes" : side === 2 ? "no" : null;
}

const stakeOf = (position: BetPositionState | null) => (position ? position.yesAmount + position.noAmount : 0n);

/**
 * What `wallet` can do now, as the program would allow it:
 * - `commit` — before the collection ends, while the vault takes stakes and the wallet is invited (or no one is listed);
 * - `launch` — the authority or the resolver, once the market can start;
 * - `resolve` — the resolver, once the market has ended without a result;
 * - `claim` — a wallet with a position, once the market has its result (the claim collects for the vault first when
 *   no one has) or the vault is settled or voided;
 * - `refund` — a wallet with a position, once the market can never start;
 * - `void` — a wallet with a position, once the resolver has been silent past the grace (the void is followed by the
 *   wallet's own claim in one transaction).
 */
export function pariCan(vault: BetVaultState, market: Market, position: BetPositionState | null, wallet: string, nowSeconds: number): PariAction[] {
  const out: PariAction[] = [];
  const invited = vault.allowlist.length === 0 || vault.allowlist.includes(wallet);
  if (!vault.launched && !vault.refunding && nowSeconds < vault.commitEndTs && invited) out.push("commit");
  if ((wallet === vault.authority || wallet === vault.resolver) && launchBlock(vault, nowSeconds) === null) out.push("launch");
  const open = vault.launched && !vault.settled && market !== null && !market.resolved;
  if (open && wallet === vault.resolver && nowSeconds >= market.endTs) out.push("resolve");
  if (position) {
    if (vault.settled || (vault.launched && market?.resolved)) out.push("claim");
    else if (refundOpen(vault, nowSeconds)) out.push("refund");
    else if (open && nowSeconds >= voidAtOf(vault)) out.push("void");
  }
  return out;
}

/**
 * What the wallet's position is worth now, raw units: the claim of a settled (or voided) vault, the stake of a pari
 * that will never start; null while the result is not known — then the chain decides at the claim.
 */
export function payoutOf(vault: BetVaultState, position: BetPositionState | null, nowSeconds: number): bigint | null {
  if (!position) return null;
  if (vault.settled) return claimOf(vault, position);
  if (refundOpen(vault, nowSeconds)) return refundOf(position);
  return null;
}

export { stakeOf };
