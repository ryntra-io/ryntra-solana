/**
 * The pm-AMM curve in floating point: the price a market shows, and what a buy or a sell of a given size comes to.
 *
 * The program (paper: Moallemi & Robinson, «pm-AMM», Paradigm 2024) keeps two virtual reserves, `x` (YES) and `y` (NO),
 * on the curve `x = L·(u·Φ(u) + φ(u) − u)`, `y = L·(u·Φ(u) + φ(u))`, where `u = (y − x) / L` and the price of «Yes» is
 * `Φ(u)`. Its liquidity decays with time, `L = L₀·√(T − t)`: before every trade the program releases reserves to the
 * market's LPs at the price it stands at (the `dC_t` accrual), so a quote first moves the stored reserves to *now*.
 *
 * This is the estimate the screen shows while the person types. The amount the bytes promise — the least the person
 * receives — is taken from a simulation of the exact transaction on mainnet (`ticket.server.ts`), never from here
 * alone: the program's own fixed-point tables differ from these doubles in the last units.
 */

import { SWAP_FEE_BPS } from "./constants.ts";
import { i80f48ToNumber } from "./fixed.ts";
import type { MarketState } from "./market.ts";

const SQRT_2PI = Math.sqrt(2 * Math.PI);
/** `Φ⁻¹(0.0001)`: the program clamps the price it carries through an accrual to [0.0001, 0.9999]. */
const ACCRUAL_Z_LIMIT = 3.719016485455709;
/** The program clamps a sell's new `u` to ±5.9. */
const SELL_Z_LIMIT = 5.9;

export function phi(z: number): number {
  return Math.exp((-z * z) / 2) / SQRT_2PI;
}

/** `Φ(z)` through `erfc` (W. J. Cody's rational form via Numerical Recipes' `erfcc`), good to ~1e-7. */
export function capitalPhi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * x);
  const erfc =
    t *
    Math.exp(
      -x * x -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return z >= 0 ? 1 - erfc / 2 : erfc / 2;
}

/** The two reserves on the curve at `u` for liquidity `l`. */
export function reservesAt(u: number, l: number): Readonly<{ x: number; y: number }> {
  const base = u * capitalPhi(u) + phi(u);
  return { x: l * (base - u), y: l * base };
}

/** The `u` at which the NO reserve is `y` (y grows with u). */
function uForY(y: number, l: number): number {
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (reservesAt(mid, l).y < y) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The `u` at which the YES reserve is `x` (x falls as u grows). */
function uForX(x: number, l: number): number {
  let lo = -8;
  let hi = 8;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (reservesAt(mid, l).x > x) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export type Pool = Readonly<{
  /** Reserves in raw collateral units, as the next trade finds them. */
  x: number;
  y: number;
  /** Liquidity now, `L₀·√(T − t)`. */
  l: number;
  /** The price of «Yes», 0–1. */
  yes: number;
}>;

/**
 * The pool a trade at `nowSeconds` meets: the stored reserves moved through the accrual to now. Null when nothing can
 * trade — no liquidity yet, past the end, or resolved.
 */
export function poolNow(state: MarketState, nowSeconds: number): Pool | null {
  if (state.resolved || state.lZero === 0n || state.totalLpShares === 0n) return null;
  const left = state.endTs - nowSeconds;
  if (left <= 0) return null;
  const l0 = i80f48ToNumber(state.lZero);
  const xStored = i80f48ToNumber(state.reserveYes);
  const yStored = i80f48ToNumber(state.reserveNo);
  const l = l0 * Math.sqrt(left);
  if (nowSeconds <= state.lastAccrualTs) return { x: xStored, y: yStored, l, yes: capitalPhi((yStored - xStored) / l) };
  const lOld = l0 * Math.sqrt(state.endTs - state.lastAccrualTs);
  const z = Math.min(ACCRUAL_Z_LIMIT, Math.max(-ACCRUAL_Z_LIMIT, (yStored - xStored) / lOld));
  const { x, y } = reservesAt(z, l);
  return { x, y, l, yes: capitalPhi(z) };
}

/** The price of «Yes» the market shows: now when it trades, as it last stood otherwise; null with no liquidity. */
export function yesPrice(state: MarketState, nowSeconds: number): number | null {
  const pool = poolNow(state, nowSeconds);
  if (pool) return pool.yes;
  if (state.resolved) return state.winningSide === 1 ? 1 : 0;
  if (state.lZero === 0n) return null;
  const lOld = i80f48ToNumber(state.lZero) * Math.sqrt(Math.max(1, state.endTs - state.lastAccrualTs));
  return capitalPhi((i80f48ToNumber(state.reserveNo) - i80f48ToNumber(state.reserveYes)) / lOld);
}

export const feeOf = (raw: bigint): bigint => (raw * BigInt(SWAP_FEE_BPS)) / 10_000n;

export type TradeEstimate = Readonly<{
  /** What the person puts in, raw: collateral on a buy, outcome tokens on a sell. */
  amountIn: bigint;
  /** What the person receives, raw: outcome tokens on a buy, collateral (after the fee) on a sell. */
  amountOut: bigint;
  /** The program's fee on the collateral leg, raw; half to the protocol, half to the creator. */
  fee: bigint;
  /** The price of «Yes» after the trade. */
  yesAfter: number;
}>;

/** What a buy of `side` with `amountIn` raw collateral comes to, at the pool `pool`. */
export function estimateBuy(pool: Pool, side: "yes" | "no", amountIn: bigint): TradeEstimate | null {
  if (amountIn <= 0n) return null;
  const fee = feeOf(amountIn);
  const net = Number(amountIn - fee);
  if (net <= 0) return null;
  let out: number;
  let xn: number;
  let yn: number;
  if (side === "yes") {
    yn = pool.y + net;
    xn = reservesAt(uForY(yn, pool.l), pool.l).x;
    out = net + (pool.x - xn);
  } else {
    xn = pool.x + net;
    yn = reservesAt(uForX(xn, pool.l), pool.l).y;
    out = net + (pool.y - yn);
  }
  if (!(out > 0)) return null;
  return { amountIn, amountOut: BigInt(Math.floor(out)), fee, yesAfter: capitalPhi((yn - xn) / pool.l) };
}

/** What a sell of `amountIn` raw `side` tokens comes to, at the pool `pool`. */
export function estimateSell(pool: Pool, side: "yes" | "no", amountIn: bigint): TradeEstimate | null {
  if (amountIn <= 0n) return null;
  const delta = Number(amountIn);
  const z = (pool.y - pool.x + (side === "yes" ? -delta : delta)) / pool.l;
  const u = Math.min(SELL_Z_LIMIT, Math.max(-SELL_Z_LIMIT, z));
  const { x: xn, y: yn } = reservesAt(u, pool.l);
  const gross = side === "yes" ? pool.y - yn : pool.x - xn;
  if (!(gross > 0)) return null;
  const grossRaw = BigInt(Math.floor(gross));
  const fee = feeOf(grossRaw);
  return { amountIn, amountOut: grossRaw - fee, fee, yesAfter: capitalPhi(u) };
}

/** The least the bytes accept: `amount` less the person's own slippage, rounded down. */
export function leastOf(amount: bigint, slippageBps: number): bigint {
  const bps = BigInt(Math.max(0, Math.min(10_000, Math.round(slippageBps))));
  return (amount * (10_000n - bps)) / 10_000n;
}

/** The fee's split: the protocol takes half (rounded down), the creator the rest — as the program pays it. */
export function feeSplit(fee: bigint): Readonly<{ protocol: bigint; creator: bigint }> {
  const protocol = fee / 2n;
  return { protocol, creator: fee - protocol };
}

/* ------------------------------------------------------------------ liquidity */

/** `Φ⁻¹(p)` by bisection on `capitalPhi`, within the program's own clamp of a price to [0.0001, 0.9999]. */
export function phiInverse(p: number): number {
  if (!(p > 0.0001)) return -ACCRUAL_Z_LIMIT;
  if (!(p < 0.9999)) return ACCRUAL_Z_LIMIT;
  let lo = -ACCRUAL_Z_LIMIT;
  let hi = ACCRUAL_Z_LIMIT;
  for (let i = 0; i < 80; i += 1) {
    const mid = (lo + hi) / 2;
    if (capitalPhi(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** What the pool's reserves are worth at its own price, raw collateral: `x·P + y·(1 − P)`, which is `L·φ(u)`. */
export function poolValue(pool: Pool): number {
  return pool.x * pool.yes + pool.y * (1 - pool.yes);
}

/**
 * The paper's expected loss of a pool to better-informed traders over the next day, raw collateral: `V / (2·(T − t))`
 * a second (Moallemi & Robinson, section 8). It is the rate at which the pool's value is expected to fall; the same paper
 * gives the expected value at the end as half of what was put in.
 */
export function expectedLossPerDay(pool: Pool, secondsLeft: number): number {
  if (!(secondsLeft > 0)) return 0;
  return (poolValue(pool) * Math.min(86_400, secondsLeft)) / (2 * secondsLeft);
}

/**
 * The chance of «Yes» a deposit made now is priced at: the pool's own, or — on a market with no liquidity yet — the
 * creator's opening one. Null when the market takes no deposit.
 */
export function depositPrice(state: MarketState, nowSeconds: number): number | null {
  if (state.resolved || state.endTs - nowSeconds <= 0) return null;
  return poolNow(state, nowSeconds)?.yes ?? (state.initialPriceBps === 0 ? 5_000 : state.initialPriceBps) / 10_000;
}

export type DepositEstimate = Readonly<{
  /** LP shares the deposit mints (the program's own unit: one a raw unit on the first deposit). */
  shares: number;
  /** The depositor's part of the pool after it, 0–1, counting only this deposit. */
  part: number;
  /** Outcome tokens the deposit backs that the pool does not hold: credited to the position, minted with its residuals. */
  excessYes: bigint;
  excessNo: bigint;
  /** The pool's liquidity now, after the deposit. */
  liquidityAfter: number;
  /** The price of «Yes» the deposit is made at (a deposit does not move it). */
  yes: number;
  /** What the liquidity the deposit adds is worth at that price, raw collateral: the part of the deposit the pool's curve holds. */
  value: number;
}>;

/**
 * What a deposit of `amount` raw collateral comes to, as the program computes it: liquidity is added at the pool's own
 * price so that the larger reserve grows by exactly the deposit — the vault then covers whichever side wins — and
 * shares are minted in proportion to the liquidity added. On an empty market the price is the creator's opening one.
 */
export function estimateDeposit(state: MarketState, nowSeconds: number, amount: bigint): DepositEstimate | null {
  if (amount <= 0n || state.resolved) return null;
  const left = state.endTs - nowSeconds;
  if (left <= 0) return null;
  const budget = Number(amount);
  const pool = poolNow(state, nowSeconds);
  const yes = pool ? pool.yes : (state.initialPriceBps === 0 ? 5_000 : state.initialPriceBps) / 10_000;
  const u = pool ? Math.min(ACCRUAL_Z_LIMIT, Math.max(-ACCRUAL_Z_LIMIT, (pool.y - pool.x) / pool.l)) : phiInverse(yes);
  const cy = u * capitalPhi(u) + phi(u);
  const cx = cy - u;
  const added = budget / Math.max(cx, cy);
  const excess = (reserve: number) => BigInt(Math.max(0, Math.floor(budget - reserve)));
  const before = pool?.l ?? 0;
  const total = i80f48ToNumber(state.totalLpShares);
  const shares = pool && total > 0 ? (total * added) / before : budget;
  return {
    shares,
    part: pool && total > 0 ? shares / (total + shares) : 1,
    excessYes: excess(added * cx),
    excessNo: excess(added * cy),
    liquidityAfter: before + added,
    yes,
    value: added * phi(u),
  };
}
