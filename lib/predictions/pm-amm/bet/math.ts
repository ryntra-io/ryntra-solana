/**
 * The money of a pari, as the program counts it — pure functions over the vault's own figures.
 *
 * The program (`state.rs` at `d5b407b6`): the stake odds are `yes_total × 10000 / total`, floored; a vault launches only
 * with both sides staked and odds within 1–99 %; the part of the bank that becomes liquidity is
 * `min(lp_bps, the favourite's share)`, so a winner never gets less than their stake; a claim pays
 * `pool × stake / winning_total`, floored, and the claim that completes the winning side sweeps what is left; a vault
 * that can never launch refunds each stake 1:1; a voided vault refunds everyone pro-rata to their whole stake.
 *
 * The figures are raw units of the collateral as `bigint` — the chain's own — and basis points as integers.
 */

import { capitalPhi, estimateBuy, phi, phiInverse, type Pool } from "../math.ts";
import { LAUNCH_ROOM_SECONDS, MAX_ODDS_BPS, MIN_ODDS_BPS } from "./constants.ts";
import type { BetPositionState, BetVaultState } from "./vault.ts";

/** «Yes»'s share of the stakes, basis points, floored; 0 with no stakes. */
export function rawPriceBps(yesTotal: bigint, noTotal: bigint): number {
  const total = yesTotal + noTotal;
  if (total === 0n) return 0;
  return Number((yesTotal * 10_000n) / total);
}

/** Whether the stakes make a market: both sides staked, odds within 1–99 % (the program does not clamp: the odds are the bet). */
export function hasValidOdds(yesTotal: bigint, noTotal: bigint): boolean {
  const p = rawPriceBps(yesTotal, noTotal);
  return yesTotal > 0n && noTotal > 0n && p >= MIN_ODDS_BPS && p <= MAX_ODDS_BPS;
}

/** `min(lp_bps, the favourite's share)`: the part of the bank the launch puts in the pool, basis points. */
export function effectiveLpBps(lpBps: number, yesTotal: bigint, noTotal: bigint): number {
  const p = rawPriceBps(yesTotal, noTotal);
  return Math.min(lpBps, Math.max(p, 10_000 - p));
}

export type LaunchSplit = Readonly<{ priceBps: number; effectiveLpBps: number; liquidity: bigint; kept: bigint }>;

/** What a launch does with the bank: the odds it opens at, the liquidity it deposits, and what stays in the vault. */
export function launchSplit(yesTotal: bigint, noTotal: bigint, lpBps: number): LaunchSplit {
  const total = yesTotal + noTotal;
  const effective = effectiveLpBps(lpBps, yesTotal, noTotal);
  const liquidity = (total * BigInt(effective)) / 10_000n;
  return { priceBps: rawPriceBps(yesTotal, noTotal), effectiveLpBps: effective, liquidity, kept: total - liquidity };
}

/**
 * One claim's payout, as `bet_payout`: the pool's share for `stake` of `basis`, floored; the claim that completes the
 * basis takes whatever is left of the pool. Zero for no stake.
 */
export function betPayout(pool: bigint, stake: bigint, basis: bigint, claimedStake: bigint, paidOut: bigint): bigint {
  if (basis === 0n || stake === 0n) return 0n;
  if (claimedStake + stake >= basis) return pool > paidOut ? pool - paidOut : 0n;
  return (pool * stake) / basis;
}

type VaultFigures = Pick<BetVaultState, "yesTotal" | "noTotal" | "winningSide" | "voided">;
type PositionFigures = Pick<BetPositionState, "yesAmount" | "noAmount">;

/** The stake that shares the pool, and this position's part of it: the winning side, or everyone's whole stake once voided. */
export function payoutBasis(vault: VaultFigures, position: PositionFigures): Readonly<{ stake: bigint; basis: bigint }> {
  if (vault.voided) return { stake: position.yesAmount + position.noAmount, basis: vault.yesTotal + vault.noTotal };
  if (vault.winningSide === 1) return { stake: position.yesAmount, basis: vault.yesTotal };
  if (vault.winningSide === 2) return { stake: position.noAmount, basis: vault.noTotal };
  return { stake: 0n, basis: 0n };
}

/** What a claim pays this position now; null until the vault is settled (or voided). */
export function claimOf(vault: VaultFigures & Pick<BetVaultState, "settled" | "payoutPool" | "claimedStake" | "paidOut">, position: PositionFigures): bigint | null {
  if (!vault.settled) return null;
  const { stake, basis } = payoutBasis(vault, position);
  return betPayout(vault.payoutPool, stake, basis, vault.claimedStake, vault.paidOut);
}

/** A refund: the whole stake, 1:1. */
export const refundOf = (position: PositionFigures): bigint => position.yesAmount + position.noAmount;

/** The moment a silent resolver lets anyone void the vault: the market's end plus the grace. */
export const voidAtOf = (vault: Pick<BetVaultState, "marketEndTs" | "voidGraceSecs">): number => vault.marketEndTs + vault.voidGraceSecs;

export type LaunchBlock = "COMMITTING" | "LAUNCHED" | "REFUNDING" | "BELOW_MIN" | "ODDS" | "LATE";

/**
 * Why the vault cannot launch now, as the program would refuse it; null when it can. `LATE` — the market would have
 * five minutes or less left. Every reason but `COMMITTING` and `LAUNCHED` is for good: refunds are open.
 */
export function launchBlock(vault: Pick<BetVaultState, "launched" | "refunding" | "commitEndTs" | "marketEndTs" | "yesTotal" | "noTotal" | "minTotal">, nowSeconds: number): LaunchBlock | null {
  if (vault.launched) return "LAUNCHED";
  if (vault.refunding) return "REFUNDING";
  if (nowSeconds < vault.commitEndTs) return "COMMITTING";
  if (vault.yesTotal + vault.noTotal < vault.minTotal) return "BELOW_MIN";
  if (!hasValidOdds(vault.yesTotal, vault.noTotal)) return "ODDS";
  if (!(vault.marketEndTs > nowSeconds + LAUNCH_ROOM_SECONDS)) return "LATE";
  return null;
}

/** Whether `refund_bet` is open: unlaunched, the commit phase over, and a launch no longer possible. */
export function refundOpen(vault: Parameters<typeof launchBlock>[0], nowSeconds: number): boolean {
  const block = launchBlock(vault, nowSeconds);
  return block === "REFUNDING" || block === "BELOW_MIN" || block === "ODDS" || block === "LATE";
}

/* ------------------------------------------------------------------ what the bank comes to */

/**
 * The payout pool of a settled vault that is its market's only LP: what stayed in the vault at launch, the creator's
 * half of every trade's fee, and the vault's whole claim on the market's winning side — which is everything the market
 * holds less the winning tokens outside traders keep (the market's collateral backs every token of either side, the
 * pool's own included).
 */
export function settledPool(parts: Readonly<{ kept: bigint; creatorFees: bigint; marketCollateral: bigint; outsideWinning: bigint }>): bigint {
  return parts.kept + parts.creatorFees + parts.marketCollateral - parts.outsideWinning;
}

/**
 * The pool a launch makes, as the curve holds it at the launch's moment: liquidity `L` set so that the larger reserve is
 * the deposit, at the stake odds. Floating point — an estimate for a screen and a test, never for the bytes.
 */
export function launchPool(liquidity: bigint, priceBps: number): Pool & Readonly<{ excessYes: number; excessNo: number }> {
  const yes = priceBps / 10_000;
  const u = phiInverse(yes);
  const cy = u * capitalPhi(u) + phi(u);
  const cx = cy - u;
  const deposit = Number(liquidity);
  const l = deposit / Math.max(cx, cy);
  const x = l * cx;
  const y = l * cy;
  return { x, y, l, yes, excessYes: deposit - x, excessNo: deposit - y };
}

/**
 * The authors' example, end to end, in raw units: stakes on both sides, an optional buy by an outsider at the launch's
 * moment, the side that wins. What each side's bettors get in total, and the outsider's tokens. An estimate (the buy
 * through the floating curve); the exact figures are the chain's.
 */
export function exampleOutcome(input: Readonly<{ yes: bigint; no: bigint; lpBps: number; buy: Readonly<{ side: "yes" | "no"; amount: bigint }> | null; winner: "yes" | "no" }>): Readonly<{
  split: LaunchSplit;
  pool: bigint;
  outsideTokens: bigint;
  outsideWins: boolean;
  creatorFee: bigint;
}> {
  const split = launchSplit(input.yes, input.no, input.lpBps);
  const curve = launchPool(split.liquidity, split.priceBps);
  const trade = input.buy ? estimateBuy(curve, input.buy.side, input.buy.amount) : null;
  const fee = trade?.fee ?? 0n;
  const creatorFee = fee - fee / 2n;
  const net = input.buy ? input.buy.amount - fee : 0n;
  const outsideTokens = trade?.amountOut ?? 0n;
  const outsideWins = input.buy !== null && input.buy.side === input.winner;
  const pool = settledPool({ kept: split.kept, creatorFees: creatorFee, marketCollateral: split.liquidity + net, outsideWinning: outsideWins ? outsideTokens : 0n });
  return { split, pool, outsideTokens, outsideWins, creatorFee };
}
