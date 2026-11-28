/**
 * What the agent's key signs for a grid that runs by itself, read from the message's own bytes every time
 * (the rule: whatever the caller says the bytes do). The chain holds the money's bounds again and is the
 * authority (`./terms.ts`); this is the second lock — and the one that keeps the grid on its levels, which a policy's
 * fixed byte offsets cannot read in an order of any length.
 *
 * A message passes only when:
 * - the agent pays for it and signs it; besides it, at most one more signer — the fresh mint of the one order the
 *   message places; no lookup table;
 * - outside the executions, only the compute budget within the agent's ceiling;
 * - one or two executions, each through one of this grid's two policies, on this grid's vault, signed by the agent
 *   alone, every inner call meeting the rule it names (`../mandate/judge.ts`, the program's own reading);
 * - every order it places is absolute, rests only on the grid's levels, on its own side of the price now (an ask above
 *   the pool's tick, a bid below it), asks the vault for no more than its prices rest plus the coin's fee, has its rent
 *   paid by the vault and names Ryntra's referral or none — the two the policy leaves out to fit one transaction.
 */

import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedMessage, type TransactionInstruction } from "@solana/web3.js";

import { readCarePolicyExecute } from "../care/ssa-care.ts";
import { AGENT_COMPUTE_UNIT_LIMIT, AGENT_HEAP_BYTES, AGENT_UNIT_PRICE_MAX } from "../mandate/agent.ts";
import { instructionRefusal } from "../mandate/judge.ts";
import { SSA_PROGRAM_ID } from "../mandate/ssa.ts";
import { messageVersionRefusal } from "../solana/signed-version.ts";
import type { GridAuto } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, GRID_DISC, GRID_LAYOUT, gridPolicies, readOpen } from "./terms.ts";

export type GridJudgeFacts = Readonly<{
  /** The pool's tick as the signer read it just now: an ask rests above it, a bid below. */
  tickCurrent: number;
  /** The most a coin's transfer fee adds to an order, in basis points of what it rests; 0 for a coin without one. */
  transferFeeBps?: Readonly<{ x: number; y: number }>;
}>;

const head = (data: Uint8Array, disc: Uint8Array) => disc.length <= data.length && disc.every((byte, index) => data[index] === byte);
const EMPTY = new Map<string, Readonly<{ owner: PublicKey; data: Uint8Array }>>();

/** Why the message is not an action this grid's agent signs; null when it is. */
export function gridAutoRefusal(message: Uint8Array, grid: GridAuto, facts: GridJudgeFacts): string | null {
  let decoded: VersionedMessage;
  try {
    decoded = VersionedMessage.deserialize(message);
  } catch (error) {
    return `not a transaction message (${error instanceof Error ? error.message.split("\n")[0] : "unreadable"})`;
  }
  const version = messageVersionRefusal(decoded);
  if (version) return version;
  const { agent } = grid.terms;
  if (!decoded.staticAccountKeys[0]?.equals(agent)) return "the agent does not pay this transaction";
  if (decoded.addressTableLookups.length > 0) return "the message reads a lookup table";
  const signerCount = decoded.header.numRequiredSignatures;
  if (signerCount < 1 || signerCount > 2) return "the transaction has signers other than the agent and one fresh order";
  const extraSigner = signerCount === 2 ? decoded.staticAccountKeys[1]! : null;
  let instructions: TransactionInstruction[];
  try {
    instructions = TransactionMessage.decompile(decoded).instructions;
  } catch {
    return "the message cannot be read";
  }
  const policies = gridPolicies(grid.terms, grid.vault, grid.vaultIndex);
  const levels = new Set(grid.terms.levels);
  let executions = 0;
  const opened: PublicKey[] = [];
  for (const instruction of instructions) {
    const program = instruction.programId;
    if (program.equals(ComputeBudgetProgram.programId)) {
      const kind = instruction.data[0];
      const value = (size: number) => {
        let out = 0n;
        for (let i = size; i >= 1; i -= 1) out = (out << 8n) | BigInt(instruction.data[i] ?? 0);
        return out;
      };
      if (kind === 2 && instruction.data.length === 5 && value(4) <= BigInt(AGENT_COMPUTE_UNIT_LIMIT)) continue;
      if (kind === 1 && instruction.data.length === 5 && value(4) <= BigInt(AGENT_HEAP_BYTES)) continue;
      if (kind === 3 && instruction.data.length === 9 && value(8) <= AGENT_UNIT_PRICE_MAX) continue;
      return "the compute budget is outside the agent's ceiling";
    }
    if (!program.equals(SSA_PROGRAM_ID)) return "an instruction outside the grid";
    executions += 1;
    let view;
    try {
      view = readCarePolicyExecute({ programId: program, keys: instruction.keys.map((key) => key.pubkey), data: instruction.data });
    } catch (error) {
      return `the execution is not the grid's (${error instanceof Error ? error.message : "unreadable"})`;
    }
    const which = view.policy.equals(grid.placePolicy) ? "place" : view.policy.equals(grid.tendPolicy) ? "tend" : null;
    if (!which) return "the execution runs under a policy that is not this grid's";
    if (view.accountIndex !== grid.vaultIndex) return "the execution acts on another vault";
    if (view.signers.length !== 1 || !view.signers[0]!.equals(agent)) return "the execution is not signed by the agent alone";
    /* The agent's key stands in the execution as its signer and nowhere else: not among the accounts it passes on — a
       coin's transfer hook, say — where a program could take its signature for its own. */
    if (instruction.keys.slice(2 + view.signers.length).some((meta) => meta.pubkey.equals(agent))) return "the agent's key stands among the accounts the execution passes on";
    if (view.instructions.some((inner) => inner.accounts.some((account) => account.equals(agent)))) return "the agent's key stands among an inner call's accounts";
    if (view.constraintIndices.length !== view.instructions.length || !view.instructions.length) return "the execution does not name one rule per instruction";
    const constraints = policies[which].constraints;
    for (const [k, inner] of view.instructions.entries()) {
      const constraint = constraints[view.constraintIndices[k]!];
      if (!constraint) return "the execution names a rule the policy does not hold";
      const refusal = instructionRefusal(inner, constraint, EMPTY);
      if (refusal) return `an instruction breaks the ${which} rule: ${refusal}`;
      if (which === "tend") {
        if (!head(inner.data, GRID_DISC.cancel) && !head(inner.data, GRID_DISC.close)) return "a tend that neither collects nor closes";
        continue;
      }
      if (!head(inner.data, GRID_DISC.open)) return "a place that is not an order";
      const order = readOpen(inner.data);
      if (!order) return "an order whose bytes do not read";
      if (order.relative) return "an order relative to a price anyone can move";
      if (!order.ticks.length) return "an order with no price";
      for (const tick of order.ticks) {
        if (!levels.has(tick.id)) return `a price off the grid's levels (tick ${tick.id})`;
        if (order.isAsk ? tick.id <= facts.tickCurrent : tick.id >= facts.tickCurrent) return `a ${order.isAsk ? "sell" : "buy"} on the wrong side of the price (tick ${tick.id}, the pool at ${facts.tickCurrent})`;
        if (tick.amount <= 0n) return "a price of an order rests nothing";
      }
      if (order.ticks.some((tick, index) => index > 0 && tick.id <= order.ticks[index - 1]!.id)) return "an order's prices are not distinct and ascending";
      const sum = order.ticks.reduce((total, tick) => total + tick.amount, 0n);
      const feeBps = BigInt((order.isAsk ? facts.transferFeeBps?.x : facts.transferFeeBps?.y) ?? 0);
      if (order.maxAmount < sum || order.maxAmount > sum + (sum * feeBps + 9_999n) / 10_000n + 1n) return "an order asks the vault for more than its prices rest";
      /* What the policy leaves to the signer: the vault pays the rent, the order names Ryntra's referral or none. */
      if (!inner.accounts[GRID_LAYOUT.open.payer]?.equals(grid.vault)) return "an order whose rent the vault does not pay";
      const referral = inner.accounts[GRID_LAYOUT.open.referral];
      if (!referral || !(referral.equals(DLMM_PRO_PROGRAM_ID) || (grid.terms.referral && referral.equals(grid.terms.referral.owner)))) return "an order that names a referral other than Ryntra's";
      const nftMint = inner.accounts[GRID_LAYOUT.open.nftMint];
      if (!nftMint) return "an order with no mint of its own";
      opened.push(nftMint);
    }
  }
  if (executions < 1 || executions > 2) return "not one or two executions of the grid";
  if (opened.length > 1) return "more than one order in one transaction";
  if (extraSigner && !(opened[0] && opened[0].equals(extraSigner))) return "a second signer that is not the order being placed";
  if (opened[0] && !extraSigner) return "an order whose mint does not sign";
  return null;
}
