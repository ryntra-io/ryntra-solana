/**
 * Who may act on a pool. Reading is open to everyone; adding, withdrawing and claiming read one switch,
 * `RYNTRA_LIQUIDITY_ACTIONS`, «open, until `CLOSED`»:
 *
 * - unset, `OPEN`, or any other value: everyone, to any amount — no sum of Ryntra's on an add;
 * - `CLOSED` (exactly, any case): the emergency switch — no screen offers an action and no route builds one.
 *
 * The one-wallet `CANARY` of before is retired: «only the operator's wallet» is no state a function is left in, and a
 * deployment that still says `CANARY` is open. The mode stays in the type for the callers that name it.
 *
 * Pure: the environment is passed in.
 */

import type { CapabilityState } from "@ryntra/core/adapters";

import { ACTIONS_UNTIL, type LiquidityAction } from "./contract.ts";

export const LIQUIDITY_ACTIONS_ENV = "RYNTRA_LIQUIDITY_ACTIONS";
export const LIQUIDITY_CANARY_WALLET_ENV = "RYNTRA_LIQUIDITY_CANARY_WALLET";

export const LIQUIDITY_GATE_MODES = ["CLOSED", "CANARY", "OPEN"] as const;
export type LiquidityGateMode = (typeof LIQUIDITY_GATE_MODES)[number];

export type Env = Readonly<Record<string, string | undefined>>;

export function liquidityGateMode(env: Env): LiquidityGateMode {
  return env[LIQUIDITY_ACTIONS_ENV]?.trim().toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN";
}

/** The actions that change a position — the ones the gate decides. */
export type GatedAction = Exclude<LiquidityAction, "pools" | "positions">;
export const GATED_ACTIONS: readonly GatedAction[] = ["add", "remove", "claim"];

export type GateAdmission =
  | Readonly<{ ok: true; mode: Exclude<LiquidityGateMode, "CLOSED">; maxDepositUsd: number | null }>
  | Readonly<{ ok: false; code: "ACTIONS_CLOSED" }>;

/** Whether this wallet may act now: everyone, until the emergency switch says `CLOSED`. */
export function admitLiquidityAction(_owner: string | null, env: Env): GateAdmission {
  const mode = liquidityGateMode(env);
  return mode === "CLOSED" ? { ok: false, code: "ACTIONS_CLOSED" } : { ok: true, mode, maxDepositUsd: null };
}

/** The three gated actions as the core's capability states, for one wallet (or none). */
export function liquidityActionStates(owner: string | null, env: Env): Readonly<Record<GatedAction, CapabilityState>> & Readonly<{ maxDepositUsd: number | null }> {
  const admitted = admitLiquidityAction(owner, env);
  const state: CapabilityState = admitted.ok ? { status: "on" } : { status: "later", until: ACTIONS_UNTIL };
  return { add: state, remove: state, claim: state, maxDepositUsd: admitted.ok ? admitted.maxDepositUsd : null };
}

/**
 * The dollars an add puts in, from the venue's token prices; null when a side that goes in has no price — a canary
 * add without a price is refused rather than guessed.
 */
export function depositUsd(
  deposit: Readonly<{ x: Readonly<{ units: string; decimals: number }>; y: Readonly<{ units: string; decimals: number }> }>,
  prices: Readonly<{ x: number | null; y: number | null }>,
): number | null {
  let total = 0;
  for (const side of ["x", "y"] as const) {
    const amount = deposit[side];
    if (amount.units === "0") continue;
    const price = prices[side];
    /* A price of zero is a price nobody stated: it would let any amount under the ceiling. */
    if (price === null || !Number.isFinite(price) || price <= 0) return null;
    total += (Number(amount.units) / 10 ** amount.decimals) * price;
  }
  return total;
}
