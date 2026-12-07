/**
 * Pure on-chain Meteora DBC graduation proof and verdict logic.
 *
 * A `graduated_by` pari resolves to «Yes» if and only if the coin's Meteora DBC bonding curve
 * (`VirtualPool`) migrates to its graduated Meteora pool (DAMM v2 or DAMM v1) in a finalized
 * on-chain transaction with `blockTime <= rule.at`. Otherwise (still unmigrated at a finalized
 * chain time >= `rule.at`, or migrated strictly after `rule.at`), it resolves to «No».
 *
 * Pure: no RPC, no SDK imports — every edge case is directly unit-tested.
 */

import type { GraduatedRule } from "../rule/rule.ts";
import { NO_BAR_AFTER_SECONDS, type GradResultVerdict, type Verdict } from "./read.ts";

/** Meteora Dynamic Bonding Curve program on Solana mainnet. */
export const DBC_PROGRAM_ID = "dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN";

/** Anchor instruction discriminators on `DBC_PROGRAM_ID` (verified against DBC IDL). */
export const MIGRATION_DAMM_V2_DISC = Uint8Array.from([156, 169, 230, 103, 53, 228, 80, 64]);
export const MIGRATE_METEORA_DAMM_DISC = Uint8Array.from([27, 1, 48, 22, 180, 63, 118, 217]);

/** Anchor discriminators for creating a DBC virtual pool (`accounts[3] = baseMint`, `accounts[5] = pool`). */
export const INIT_VIRTUAL_POOL_DISCS: readonly Uint8Array[] = [
  Uint8Array.from([140, 85, 215, 176, 102, 54, 104, 79]), // initializeVirtualPoolWithSplToken
  Uint8Array.from([169, 118, 51, 78, 145, 110, 220, 155]), // initializeVirtualPoolWithToken2022
  Uint8Array.from([182, 13, 233, 177, 42, 145, 135, 2]), // initializeVirtualPoolWithToken2022TransferHook
];

export type TxInstruction = Readonly<{
  programId: string;
  accounts: readonly string[];
  data: Uint8Array;
}>;

export type TxSummary = Readonly<{
  signature: string;
  blockTime: number | null;
  err: unknown;
  /** Top-level and inner (CPI) instructions flattened in execution order. */
  instructions: readonly TxInstruction[];
}>;

export type GraduationProof = Readonly<{
  /** The migration transaction's unix `blockTime`, seconds. */
  at: number;
  signature: string;
  /** The graduated Meteora pool created by the migration. */
  pool: string;
}>;

/**
 * Independent chain fact for a `graduated_by` rule, shared between the judge and the signer's bounds:
 * - `graduated`: curve is migrated and its confirmed/finalized migration tx landed at `at` with `signature`;
 * - `not_graduated`: curve is still unmigrated (`isMigrated === 0`) at a finalized chain timestamp `checkedAt`;
 * - `migrated_no_tx`: curve shows `isMigrated === 1` on chain, but the migration tx has not been located yet;
 * - `invalid_curve`: curve account is missing, not owned by DBC, or belongs to another base mint.
 */
export type GraduationChainFact =
  | Readonly<{ state: "graduated"; at: number; signature: string }>
  | Readonly<{ state: "not_graduated"; checkedAt: number }>
  | Readonly<{ state: "migrated_no_tx" }>
  | Readonly<{ state: "invalid_curve" }>;

const startsWith = (data: Uint8Array, prefix: Uint8Array): boolean =>
  data.length >= prefix.length && prefix.every((byte, i) => data[i] === byte);

/**
 * Extracts the DBC virtual pool (`curve`) address created for `mint` from a pool-creation transaction;
 * null when the transaction did not initialize a DBC pool for `mint`.
 */
export function initCurveIn(tx: TxSummary, mint: string): string | null {
  if (tx.err !== null && tx.err !== undefined) return null;
  for (const ix of tx.instructions) {
    if (ix.programId !== DBC_PROGRAM_ID) continue;
    if (!INIT_VIRTUAL_POOL_DISCS.some((disc) => startsWith(ix.data, disc))) continue;
    const baseMint = ix.accounts[3];
    const pool = ix.accounts[5];
    if (baseMint === mint && typeof pool === "string" && pool.length >= 32 && pool !== mint) return pool;
  }
  return null;
}

/**
 * Extracts a verified Meteora DBC migration proof from a confirmed/finalized transaction;
 * null when the transaction is failed, lacks a valid `blockTime`, or contains no matching migration instruction.
 *
 * Matches both `migrationDammV2` (`0:virtualPool`, `4:pool`, `13:baseMint`) and
 * `migrateMeteoraDamm` (`0:virtualPool`, `4:pool`, `7:tokenAMint`, `8:tokenBMint`).
 */
export function migrationProofIn(
  tx: TxSummary,
  target: Readonly<{ curve: string; mint: string; dammPool?: string | null }>,
): GraduationProof | null {
  if (tx.err !== null && tx.err !== undefined) return null;
  if (typeof tx.blockTime !== "number" || !Number.isSafeInteger(tx.blockTime) || tx.blockTime <= 0) return null;
  if (!tx.signature) return null;
  for (const ix of tx.instructions) {
    if (ix.programId !== DBC_PROGRAM_ID) continue;
    if (startsWith(ix.data, MIGRATION_DAMM_V2_DISC)) {
      const virtualPool = ix.accounts[0];
      const pool = ix.accounts[4];
      const baseMint = ix.accounts[13];
      if (virtualPool !== target.curve || baseMint !== target.mint || !pool) continue;
      if (target.dammPool && pool !== target.dammPool) continue;
      return { at: tx.blockTime, signature: tx.signature, pool };
    }
    if (startsWith(ix.data, MIGRATE_METEORA_DAMM_DISC)) {
      const virtualPool = ix.accounts[0];
      const pool = ix.accounts[4];
      const mintA = ix.accounts[7];
      const mintB = ix.accounts[8];
      if (virtualPool !== target.curve || (mintA !== target.mint && mintB !== target.mint) || !pool) continue;
      if (target.dammPool && pool !== target.dammPool) continue;
      return { at: tx.blockTime, signature: tx.signature, pool };
    }
  }
  return null;
}

export type SignatureRow = Readonly<{
  signature: string;
  err: unknown;
  blockTime?: number | null;
}>;

/**
 * Selects and orders candidate migration signatures from a newest-first `getSignaturesForAddress` listing:
 * drops failed transactions, drops pre-graduation transactions (`blockTime < finishTs - 60`, defeating
 * pre-graduation readonly poisoning on deterministic PDAs), and reverses to ascending order (oldest-first
 * from `finishTs - 60`) so post-migration spam or high-volume swaps at the newest end never crowd out the
 * migration transaction.
 */
export function selectMigrationCandidates(rows: readonly SignatureRow[], finishTs: number): string[] {
  const minTs = Number.isSafeInteger(finishTs) && finishTs > 0 ? finishTs - 60 : 0;
  const kept: string[] = [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.err !== null && row.err !== undefined) continue;
    if (minTs > 0 && typeof row.blockTime === "number" && Number.isSafeInteger(row.blockTime) && row.blockTime < minTs) continue;
    kept.push(row.signature);
  }
  return kept;
}

/**
 * Pure verdict on a `graduated_by` rule from its on-chain fact.
 * Never names «no result» on a chain outage (`down: true` or `fact: null`) — waits instead.
 */
export function gradVerdictOf(
  rule: GraduatedRule,
  read: Readonly<{ fact: GraduationChainFact | null; now: number; down?: boolean }>,
): Exclude<Verdict, Readonly<{ kind: "result"; price: string }>> {
  if (read.now < rule.at + 60) return { kind: "wait", reason: "TOO_EARLY" };
  if (read.down || read.fact === null) return { kind: "wait", reason: "CHAIN_DOWN" };
  switch (read.fact.state) {
    case "graduated": {
      const verdict: GradResultVerdict =
        read.fact.at <= rule.at
          ? { kind: "result", side: "yes", grad: true, at: read.fact.at, tx: read.fact.signature }
          : { kind: "result", side: "no", grad: false, by: rule.at, at: read.fact.at, tx: read.fact.signature };
      return verdict;
    }
    case "not_graduated":
      if (read.fact.checkedAt < rule.at) return { kind: "wait", reason: "NOT_FINAL" };
      return { kind: "result", side: "no", grad: false, by: rule.at, at: null, tx: null };
    case "migrated_no_tx":
      return read.now >= rule.at + NO_BAR_AFTER_SECONDS
        ? { kind: "none", reason: "NO_TX", price: null, check: null }
        : { kind: "wait", reason: "NO_TX_YET" };
    case "invalid_curve":
      return { kind: "none", reason: "NO_CURVE", price: null, check: null };
  }
}
