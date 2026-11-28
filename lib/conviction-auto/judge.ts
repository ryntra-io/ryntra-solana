/**
 * What the agent's key signs for a ladder it puts in by itself, read from the message's own bytes every time — whatever
 * the caller says the bytes do. The chain holds the coins' bounds again and is the authority (`./terms.ts`); this is the
 * second lock, and the one that holds what the policy's fixed byte places cannot: the floor against the price of the
 * moment, every range, the schedule exactly the person's, a new pool's first price.
 *
 * A message passes only when:
 * - the agent pays for it and signs it; besides it, at most one more signer — the fresh NFT of the one position the
 *   message opens; no lookup table; outside the execution, only the compute budget within the agent's ceiling;
 * - one execution through this ladder's policy, on this ladder's vault, signed by the agent alone, every inner call
 *   meeting the rule it names (`../mandate/judge.ts`, the program's own reading), and the calls one of: the pool; the
 *   opening; the deposit with its lock; the opening, the deposit and the lock — a deposit never goes without its lock;
 * - the pool is the ladder's, made by the vault for the person at the main pool's price within one step of the pool's
 *   spacing;
 * - every range of the opening lies on the pool's spacing, ascending, none over another, the lowest at or above the
 *   floor of the moment (the terms' floor, or ×X of the main pool's price now where that is higher) and above the pool's
 *   price now;
 * - the deposit goes into the position this message opens, or into one the vault holds open and empty above the floor;
 *   the lock is over the same position, on exactly the person's schedule from now.
 */

import { BorshInstructionCoder } from "@coral-xyz/anchor";
import { DlmmProIDL, derivePosition, findNftAccount } from "@meteora-ag/dlmm-pro-sdk";
import { ComputeBudgetProgram, PublicKey, TransactionMessage, VersionedMessage, type TransactionInstruction } from "@solana/web3.js";

import { readCarePolicyExecute } from "../care/ssa-care.ts";
import { convictionSchedule } from "../core/launch/conviction.ts";
import { MAX_POSITION_RANGES, MAX_TICK_ID } from "../core/venues/meteora-dlmm-pro/ticks.ts";
import { AGENT_COMPUTE_UNIT_LIMIT, AGENT_HEAP_BYTES, AGENT_UNIT_PRICE_MAX } from "../mandate/agent.ts";
import { instructionRefusal } from "../mandate/judge.ts";
import { SSA_PROGRAM_ID } from "../mandate/ssa.ts";
import { messageVersionRefusal } from "../solana/signed-version.ts";
import type { ConvictionAuto } from "./enable.ts";
import { CONVICTION_LAYOUT, DLMM_PRO_PROGRAM_ID, convictionPolicy, ladderRangesFor, convictionRuleOf, rawPriceOfSqrtX64, readLockSchedule, readOpenRanges, readStaticPoolPrice, type ConvictionRule } from "./terms.ts";

export type LadderPositionFact = Readonly<{ position: PublicKey; lowestTick: number; empty: boolean }>;

export type LadderJudgeFacts = Readonly<{
  /** The lowest tick the ladder may start at now: the terms' floor, or ×X of the main pool's price now where higher. */
  floorTick: number;
  /** The DLMM Pro pool's tick now; null — the pool is not there yet. */
  poolTick: number | null;
  /** The pool's clock now, seconds: the lock's cliff is counted from it. */
  nowPoint: bigint;
  /** The main pool's price now, Q64.64; null — not read (then no pool is made). */
  mainSqrtPrice: bigint | null;
  /** The DLMM Pro pool's price now, Q64.64; null — not there. Anyone may make it, at any price: the ladder goes in only while it prices the coin as the main pool does. */
  poolSqrtPrice: bigint | null;
  /** The positions the vault holds, as the chain shows them. */
  positions: readonly LadderPositionFact[];
}>;

/** How far a lock's cliff may stand from the person's own cliff counted from the moment the signer read the clock. */
export const CLIFF_SLACK_SECONDS = 600n;

const EMPTY = new Map<string, Readonly<{ owner: PublicKey; data: Uint8Array }>>();
const SEQUENCES = new Set(["makePool", "openInVault", "addCoinAbove,lockWhole", "openInVault,addCoinAbove,lockWhole"]);
const coder = new BorshInstructionCoder(DlmmProIDL as never);

/** Why a new pool's call is not the ladder's; null when it is. */
function poolRefusal(inner: Readonly<{ accounts: readonly PublicKey[]; data: Uint8Array }>, ladder: ConvictionAuto, facts: LadderJudgeFacts): string | null {
  const { pool, human } = ladder.terms;
  const layout = pool.kind === "static" ? CONVICTION_LAYOUT.staticPool : CONVICTION_LAYOUT.launchPool;
  if (!inner.accounts[layout.mintX]?.equals(pool.mintX) || !inner.accounts[layout.mintY]?.equals(pool.mintY)) return "a pool of other coins";
  if (!inner.accounts[layout.creator]?.equals(human)) return "a pool made for someone else than the person";
  if (facts.poolTick !== null) return "a pool that is already there";
  if (facts.mainSqrtPrice === null) return "a pool whose first price was not held to the main pool's";
  let sqrt: bigint | null = null;
  if (pool.kind === "static") {
    if (!inner.accounts[CONVICTION_LAYOUT.staticPool.config]?.equals(pool.config!)) return "a pool from another config";
    sqrt = readStaticPoolPrice(inner.data);
  } else {
    const decoded = coder.decode(Buffer.from(inner.data)) as { data?: { parameters?: Record<string, unknown> } } | null;
    const parameters = decoded?.data?.parameters as { initial_sqrt_price?: { toString(): string }; tick_spacing?: number } | undefined;
    if (!parameters?.initial_sqrt_price || parameters.tick_spacing !== pool.tickSpacing) return "a launch pool on other terms";
    sqrt = BigInt(parameters.initial_sqrt_price.toString());
  }
  if (sqrt === null || sqrt <= 0n) return "a pool whose first price does not read";
  const ratio = rawPriceOfSqrtX64(sqrt) / rawPriceOfSqrtX64(facts.mainSqrtPrice);
  const step = Math.pow(1.0001, pool.tickSpacing);
  if (!Number.isFinite(ratio) || ratio > step || ratio < 1 / step) return `a pool whose first price stands ${((ratio - 1) * 100).toFixed(2)} % from the main pool's`;
  return null;
}

/** How far above its main pool the DLMM Pro pool may price the coin, in the pool's own steps: arbitrage keeps two pools up to their fees apart. */
export const POOL_BAND_STEPS = 2;

/**
 * Why the pool's price is not one the ladder goes in at; null when it is. One-sided: a pool priced above the main pool —
 * anyone may make it so — would lift the ladder above what the person asked. One priced below it takes nothing more: every
 * range already starts at ×X of the main pool's price, above this pool's, and an empty pool nobody trades may sit there.
 */
export function bandRefusal(facts: Pick<LadderJudgeFacts, "mainSqrtPrice" | "poolSqrtPrice">, tickSpacing: number): string | null {
  if (facts.mainSqrtPrice === null || facts.poolSqrtPrice === null) return "the pools were not both read";
  const ratio = rawPriceOfSqrtX64(facts.poolSqrtPrice) / rawPriceOfSqrtX64(facts.mainSqrtPrice);
  const band = Math.pow(1.0001, tickSpacing * POOL_BAND_STEPS);
  if (!Number.isFinite(ratio) || ratio > band) return `the pool prices the coin ${((ratio - 1) * 100).toFixed(2)} % above its main pool`;
  return null;
}

/** Why an opening's ranges are not the ladder's; null when they are. */
function rangesRefusal(data: Uint8Array, ladder: ConvictionAuto, facts: LadderJudgeFacts): string | null {
  const ranges = readOpenRanges(data);
  if (!ranges) return "an opening whose ranges do not read";
  if (ranges.length < 1 || ranges.length > MAX_POSITION_RANGES || ranges.length !== ladderRangesFor(ladder.terms.floorTick)) return "an opening of another number of ranges than the ladder's";
  const spacing = ladder.terms.pool.tickSpacing;
  for (const [index, range] of ranges.entries()) {
    if (range.lower % spacing !== 0 || range.upper % spacing !== 0 || range.upper <= range.lower || range.upper > MAX_TICK_ID) return "a range off the pool's spacing";
    if (index > 0 && range.lower < ranges[index - 1]!.upper) return "ranges that are not ascending, or that lie over one another";
  }
  const lowest = ranges[0]!.lower;
  if (lowest < facts.floorTick) return `a range below the person's floor (tick ${lowest}, the floor at ${facts.floorTick})`;
  if (facts.poolTick === null) return "an opening before the pool is there";
  if (lowest <= facts.poolTick) return `a range at or below the pool's price (tick ${lowest}, the pool at ${facts.poolTick})`;
  return null;
}

/** Why a lock is not the person's schedule from now; null when it is. */
function lockRefusal(data: Uint8Array, ladder: ConvictionAuto, facts: LadderJudgeFacts): string | null {
  const read = readLockSchedule(data);
  if (!read) return "a lock without its cliff";
  const schedule = convictionSchedule(ladder.terms.lockMonths);
  if (read.bps !== 10_000) return "a lock of part of the ladder";
  if (read.cliffUnlockBps !== schedule.cliffUnlockBps || read.bpsPerPeriod !== schedule.bpsPerPeriod || read.periodFrequency !== BigInt(schedule.periodSeconds) || read.numberOfPeriod !== schedule.periods) return "a lock on another schedule than the person's";
  const cliff = facts.nowPoint + BigInt(schedule.cliffSeconds);
  if (read.cliff < cliff - CLIFF_SLACK_SECONDS || read.cliff > cliff + CLIFF_SLACK_SECONDS) return "a lock whose cliff is not the person's from now";
  return null;
}

/** Why the message is not an action this ladder's agent signs; null when it is. */
export function convictionAutoRefusal(message: Uint8Array, ladder: ConvictionAuto, facts: LadderJudgeFacts): string | null {
  let decoded: VersionedMessage;
  try {
    decoded = VersionedMessage.deserialize(message);
  } catch (error) {
    return `not a transaction message (${error instanceof Error ? error.message.split("\n")[0] : "unreadable"})`;
  }
  const version = messageVersionRefusal(decoded);
  if (version) return version;
  const { agent } = ladder.terms;
  if (!decoded.staticAccountKeys[0]?.equals(agent)) return "the agent does not pay this transaction";
  if (decoded.addressTableLookups.length > 0) return "the message reads a lookup table";
  const signerCount = decoded.header.numRequiredSignatures;
  if (signerCount < 1 || signerCount > 2) return "the transaction has signers other than the agent and one fresh position";
  const extraSigner = signerCount === 2 ? decoded.staticAccountKeys[1]! : null;
  let instructions: TransactionInstruction[];
  try {
    instructions = TransactionMessage.decompile(decoded).instructions;
  } catch {
    return "the message cannot be read";
  }
  const policy = convictionPolicy(ladder.terms, ladder.vault, ladder.vaultIndex);
  let executions = 0;
  let opened: Readonly<{ nftMint: PublicKey; position: PublicKey }> | null = null;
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
    if (!program.equals(SSA_PROGRAM_ID)) return "an instruction outside the ladder";
    executions += 1;
    if (executions > 1) return "more than one execution of the ladder";
    let view;
    try {
      view = readCarePolicyExecute({ programId: program, keys: instruction.keys.map((key) => key.pubkey), data: instruction.data });
    } catch (error) {
      return `the execution is not the ladder's (${error instanceof Error ? error.message : "unreadable"})`;
    }
    if (!view.policy.equals(ladder.policy)) return "the execution runs under a policy that is not this ladder's";
    if (view.accountIndex !== ladder.vaultIndex) return "the execution acts on another vault";
    if (view.signers.length !== 1 || !view.signers[0]!.equals(agent)) return "the execution is not signed by the agent alone";
    if (instruction.keys.slice(2 + view.signers.length).some((meta) => meta.pubkey.equals(agent))) return "the agent's key stands among the accounts the execution passes on";
    if (view.instructions.some((inner) => inner.accounts.some((account) => account.equals(agent)))) return "the agent's key stands among an inner call's accounts";
    if (view.constraintIndices.length !== view.instructions.length || !view.instructions.length) return "the execution does not name one rule per instruction";
    const rules: ConvictionRule[] = [];
    let deposited: PublicKey | null = null;
    for (const [k, inner] of view.instructions.entries()) {
      const constraint = policy.constraints[view.constraintIndices[k]!];
      if (!constraint) return "the execution names a rule the policy does not hold";
      const refusal = instructionRefusal(inner, constraint, EMPTY);
      if (refusal) return `an instruction breaks the ladder's rule: ${refusal}`;
      const claimed = convictionRuleOf(inner.programId, inner.data);
      if (!claimed || claimed.index !== view.constraintIndices[k]) return "an instruction under a rule that is not its own";
      rules.push(claimed.rule);
      if (claimed.rule === "makePool") {
        const why = poolRefusal(inner, ladder, facts);
        if (why) return why;
      } else if (claimed.rule === "openInVault") {
        const why = rangesRefusal(inner.data, ladder, facts);
        if (why) return why;
        const band = bandRefusal(facts, ladder.terms.pool.tickSpacing);
        if (band) return band;
        const nftMint = inner.accounts[CONVICTION_LAYOUT.open.nftMint];
        if (!nftMint?.equals(ladder.terms.nftMint)) return "an opening of another position than the ladder's own";
        const position = inner.accounts[CONVICTION_LAYOUT.open.position];
        if (!nftMint || !position || !position.equals(derivePosition(nftMint, DLMM_PRO_PROGRAM_ID))) return "an opening whose position is not its NFT's";
        if (!inner.accounts[CONVICTION_LAYOUT.open.nftAccount]?.equals(findNftAccount(nftMint, ladder.vault))) return "an opening whose NFT is not the vault's";
        opened = { nftMint, position };
      } else if (claimed.rule === "addCoinAbove") {
        const position = inner.accounts[CONVICTION_LAYOUT.add.position];
        if (!position?.equals(derivePosition(ladder.terms.nftMint, DLMM_PRO_PROGRAM_ID))) return "a deposit into another position than the ladder's own";
        const band = bandRefusal(facts, ladder.terms.pool.tickSpacing);
        if (band) return band;
        if (!inner.accounts[CONVICTION_LAYOUT.add.tokenXMint]?.equals(ladder.terms.pool.mintX) || !inner.accounts[CONVICTION_LAYOUT.add.tokenYMint]?.equals(ladder.terms.pool.mintY)) return "a deposit of other coins";
        if (opened) {
          if (!position.equals(opened.position)) return "a deposit into another position than the one opened";
        } else {
          const held = facts.positions.find((entry) => entry.position.equals(position));
          if (!held || !held.empty) return "a deposit into a position the vault does not hold open and empty";
          /* The floor of the moment, as for a new opening: ×X of the main pool's price now — an empty pool below it says nothing of the market. */
          if (held.lowestTick < facts.floorTick || facts.poolTick === null || held.lowestTick <= facts.poolTick) return "a deposit into a position that does not stand above the floor and the price";
        }
        deposited = position;
      } else {
        if (!deposited || !inner.accounts[CONVICTION_LAYOUT.lock.position]?.equals(deposited)) return "a lock over another position than the one filled";
        const why = lockRefusal(inner.data, ladder, facts);
        if (why) return why;
      }
    }
    if (!SEQUENCES.has(rules.join(","))) return `calls in an order the ladder does not go in (${rules.join(", ")})`;
  }
  if (executions !== 1) return "not one execution of the ladder";
  if (extraSigner && !(opened && opened.nftMint.equals(extraSigner))) return "a second signer that is not the position being opened";
  if (opened && !extraSigner) return "an opening whose NFT does not sign";
  return null;
}
