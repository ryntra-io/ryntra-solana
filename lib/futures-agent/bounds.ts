/**
 * The bounds over the agent's key on futures: read from the transaction's own bytes before the key is asked, every time.
 * The chain holds the same rules again (Phoenix's delegate, the smart account's policy) and is the authority; these keep
 * the key from signing — or paying for — what the chain would refuse, or what a bug of ours built.
 *
 * Two kinds, nothing else:
 * - **an order** on the vault's own trader account: exactly the plan's steps, the agent paying and the one signer, the
 *   routed ones through Ryntra's builder — the Phoenix engine's own check (`orderCallsOnly`), the vault in the wallet's
 *   place and the agent as its delegate;
 * - **the way home**: executions of the return policy only, by the agent alone, each instruction the one its rule names —
 *   the approval, the withdrawal and Ember's together for one amount between the vault's own accounts (the collateral's
 *   own check, the vault as owner), USDC only to her own account and never more than is going home, the delegate only
 *   back to the vault.
 * A priority fee the relay would never pay, a heap, a second signer — refused.
 */

import { PublicKey } from "@solana/web3.js";

import { AGENT_PRIORITY_FEE_CEILING_LAMPORTS } from "../mandate/agent.ts";
import { SSA_PROGRAM_ID, readPolicyExecute } from "../mandate/ssa.ts";
import { PHOENIX_GLOBAL_VAULT, collateralCallsOnly } from "../phoenix/collateral.ts";
import { orderCallsOnly, type PlanStep } from "../phoenix/orders.ts";
import { computeBudgetRefusal } from "../phoenix/scale-check.ts";
import type { TxView } from "../solana/v1-tx.ts";
import { PHOENIX, USDC } from "./accounts.ts";
import type { FuturesAgent } from "./enable.ts";
import { EMBER, EMBER_STATE_KEY, RETURN, TAG, TOKEN_APPROVE, TOKEN_TRANSFER_CHECKED, USDC_DECIMALS } from "./policy.ts";

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

export type OrderBounds = Readonly<{ kind: "order"; steps: readonly PlanStep[]; orderbook: string; spline: string; builder: string | null; flightRoot: string | null }>;
/** `homeMicro` — the most USDC this transaction may send her: what the agent's facts said goes home. */
export type ReturnBounds = Readonly<{ kind: "return"; homeMicro: bigint; handBack: boolean }>;
export type Bounds = OrderBounds | ReturnBounds;

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index]);
const startsWith = (data: Uint8Array, prefix: Uint8Array) => data.length >= prefix.length && prefix.every((byte, index) => data[index] === byte);
const u64At = (data: Uint8Array, at: number) => Buffer.from(data.subarray(at, at + 8)).readBigUInt64LE(0);

/** The v1 config the agent's transactions carry: units and data within the runtime, the fee under the agent's ceiling, no heap. */
function configRefusal(view: TxView): string | null {
  const config = view.config;
  if (!config) return null;
  if (config.heapSize !== null) return "a heap is asked";
  if (config.priorityFeeLamports !== null && config.priorityFeeLamports > AGENT_PRIORITY_FEE_CEILING_LAMPORTS) return "the priority fee is over the agent's ceiling";
  return null;
}

/** Why the agent's key must not sign this transaction, or null. */
export function futuresRefusal(view: TxView, agent: FuturesAgent, bounds: Bounds): string | null {
  const key = agent.terms.agent.toBase58();
  if (view.payer !== key) return "the agent does not pay";
  for (const instruction of view.instructions) {
    if (instruction.keys.some((entry) => entry.isSigner && entry.pubkey !== key)) return "someone other than the agent signs";
  }
  const config = configRefusal(view);
  if (config) return config;
  const budget = computeBudgetRefusal(view, AGENT_PRIORITY_FEE_CEILING_LAMPORTS);
  if (budget) return budget;
  if (bounds.kind === "order") {
    const check = orderCallsOnly(view, { owner: agent.vault.toBase58(), steps: bounds.steps, orderbook: bounds.orderbook, spline: bounds.spline, builder: bounds.builder, signer: key, flightRoot: bounds.flightRoot });
    return check.ok ? null : check.reason;
  }
  return returnRefusal(view, agent, bounds);
}

function returnRefusal(view: TxView, agent: FuturesAgent, bounds: ReturnBounds): string | null {
  let sent = 0n;
  let handedBack = false;
  let executions = 0;
  for (const instruction of view.instructions) {
    if (instruction.programId === COMPUTE_BUDGET) {
      if (view.format === "v1") return "a compute-budget instruction stands in a v1 transaction";
      continue;
    }
    if (instruction.programId !== SSA_PROGRAM_ID.toBase58()) return `an instruction of ${instruction.programId} outside the way home`;
    let execution;
    try {
      execution = readPolicyExecute({ programId: SSA_PROGRAM_ID, keys: instruction.keys.map((entry) => new PublicKey(entry.pubkey)), data: instruction.data }, agent.vaultIndex);
    } catch (error) {
      return error instanceof Error ? error.message : "not an execution of the policy";
    }
    executions += 1;
    if (!execution.policy.equals(agent.policy)) return "not the return policy";
    if (execution.signers.length !== 1 || !execution.signers[0]!.equals(agent.terms.agent)) return "the execution is not the agent's alone";
    const indices = execution.constraintIndices;
    if (!indices || indices.length !== execution.instructions.length) return "an inner instruction names no rule";
    const collateral: { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: Buffer }[] = [];
    for (let i = 0; i < execution.instructions.length; i += 1) {
      const inner = execution.instructions[i]!;
      const at = (index: number) => inner.accounts[index];
      const is = (index: number, expected: PublicKey) => at(index)?.equals(expected) === true;
      switch (indices[i]) {
        case RETURN.approve:
          if (inner.programId.toBase58() !== TOKEN || inner.data.length !== 9 || inner.data[0] !== TOKEN_APPROVE || !is(0, agent.vaultPhoenixUsd) || !is(1, EMBER_STATE_KEY) || !is(2, agent.vault)) return "the approval is not Ember's from the vault";
          collateral.push(viewOf(inner));
          break;
        case RETURN.withdraw:
          if (!inner.programId.equals(PHOENIX) || inner.data.length !== 16 || !startsWith(inner.data, TAG.withdrawFunds) || !is(3, agent.vault) || !is(4, agent.trader) || at(6)?.toBase58() !== PHOENIX_GLOBAL_VAULT || !is(7, agent.vaultPhoenixUsd)) return "the withdrawal is not the vault's into its own account";
          collateral.push(viewOf(inner));
          break;
        case RETURN.unwrap:
          if (!inner.programId.equals(EMBER) || inner.data.length !== 17 || !startsWith(inner.data, Uint8Array.from([...TAG.emberWithdraw, 1])) || !is(0, agent.vault) || !is(4, agent.vaultUsdc) || !is(5, agent.vaultPhoenixUsd)) return "Ember's withdrawal is not between the vault's own accounts";
          collateral.push(viewOf(inner));
          break;
        case RETURN.toHer:
          if (inner.programId.toBase58() !== TOKEN || inner.data.length !== 10 || inner.data[0] !== TOKEN_TRANSFER_CHECKED || inner.data[9] !== USDC_DECIMALS || !is(0, agent.vaultUsdc) || !is(1, USDC) || !is(2, agent.humanUsdc) || !is(3, agent.vault)) return "USDC goes somewhere other than her own account";
          sent += u64At(inner.data, 1);
          break;
        case RETURN.handBack:
          if (!inner.programId.equals(PHOENIX) || !same(inner.data, TAG.delegateTrader) || !is(3, agent.vault) || !is(4, agent.trader) || !is(5, agent.vault)) return "the delegate goes somewhere other than the vault";
          if (!bounds.handBack) return "the delegate is handed back where it was not planned";
          handedBack = true;
          break;
        default:
          return "an inner instruction names a rule the policy does not have";
      }
    }
    if (collateral.length > 0) {
      const amount = withdrawAmountOf(collateral);
      if (amount === null) return "the withdrawal's amount is not one amount";
      const check = collateralCallsOnly({ format: "legacy", payer: agent.vault.toBase58(), lifetime: "", config: null, instructions: collateral }, { action: "withdraw", owner: agent.vault.toBase58(), amountMicro: amount });
      if (!check.ok) return check.reason;
    }
  }
  if (executions === 0) return "nothing on the way home";
  if (sent > bounds.homeMicro) return "more USDC goes to her than is going home — not a sum this pass read";
  if (bounds.handBack && !handedBack) return "the delegate is not handed back";
  return null;
}

type Inner = Readonly<{ programId: PublicKey; accounts: readonly PublicKey[]; data: Uint8Array }>;
const viewOf = (inner: Inner) => ({ programId: inner.programId.toBase58(), keys: inner.accounts.map((key) => ({ pubkey: key.toBase58(), isSigner: false, isWritable: false })), data: Buffer.from(inner.data) });

/** The amount Phoenix's withdrawal in an execution names (its u64 after the tag); null when there is none or two. */
function withdrawAmountOf(collateral: readonly Readonly<{ programId: string; data: Buffer }>[]): bigint | null {
  const phoenix = collateral.filter((entry) => entry.programId === PHOENIX.toBase58());
  if (phoenix.length !== 1 || phoenix[0]!.data.length !== 16) return null;
  return phoenix[0]!.data.readBigUInt64LE(8);
}
