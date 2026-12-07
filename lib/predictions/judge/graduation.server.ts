/**
 * Server-side Solana reader for Meteora DBC bonding curve verification and graduation proof.
 *
 * Strictly read-only: verifies a coin's DBC virtual pool (`virtualPool` or `transferHookPool`) at pari creation
 * (open to ANY Meteora DBC coin, no allowlist) and independently verifies on-chain graduation (atomic finalized
 * curve snapshot + finalized migration tx) for both the judge (`read.server.ts`) and the signer's bounds
 * (`../signer/chain.server.ts`).
 */

import {
  DAMM_V1_MIGRATION_FEE_ADDRESS,
  DAMM_V2_MIGRATION_FEE_ADDRESS,
  deriveDammV1MigrationMetadataAddress,
  deriveDammV1PoolAddress,
  deriveDammV2MigrationMetadataAddress,
  deriveDammV2PoolAddress,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import { Connection, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";

import { dbcClientOf } from "../../core/venues/meteora-clients.server.ts";
import { getTransactionAnyVersion } from "../../solana/v1-tx.ts";
import { fromBase58 } from "../pm-amm/base58.ts";
import { pmAmmConnection } from "../pm-amm/chain.server.ts";
import type { GraduatedRule } from "../rule/rule.ts";
import {
  DBC_PROGRAM_ID,
  initCurveIn,
  migrationProofIn,
  selectMigrationCandidates,
  type GraduationChainFact,
  type GraduationProof,
  type SignatureRow,
  type TxInstruction,
  type TxSummary,
} from "./graduation.ts";

export type ChainRead<T> = Readonly<{ ok: true; value: T | null }> | Readonly<{ ok: false }>;
const DOWN = { ok: false } as const;

export type DbcCurveCheck = Readonly<{
  curve: string;
  baseMint: string;
  migrated: boolean;
  finished: boolean;
}>;

export type ReadGraduationOptions = Readonly<{
  /** Wall-clock ms deadline; when exceeded, aborts cleanly with `{ ok: false }` (wait, never false void). */
  untilMs?: number;
}>;

const SCAN_ENV = "RYNTRA_SOLANA_RPC_MAINNET_SCAN";
const PUBLIC_SCAN = "https://api.mainnet-beta.solana.com";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const MAX_MINT_PAGES = 5;
const MAX_METADATA_PAGES = 5;
const MAX_CURVE_PAGES = 10;
const MAX_DAMM_PAGES = 10;
const MAX_TX_INSPECT = 25;

let scanCached: { url: string; connection: Connection } | null = null;
function scanConnection(): Connection {
  const url = process.env[SCAN_ENV]?.trim() || PUBLIC_SCAN;
  if (!scanCached || scanCached.url !== url) {
    scanCached = { url, connection: new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true }) };
  }
  return scanCached.connection;
}

const timedOut = (untilMs: number | undefined): boolean => typeof untilMs === "number" && Date.now() >= untilMs;

/** Converts a web3.js `VersionedTransactionResponse` into our pure `TxSummary` (top-level + CPI inner instructions). */
export function txSummaryOf(signature: string, tx: VersionedTransactionResponse): TxSummary {
  const accountKeys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const keys: string[] = [];
  for (let i = 0; i < accountKeys.length; i += 1) keys.push(accountKeys.get(i)?.toBase58() ?? "");
  const instructions: TxInstruction[] = [];
  for (const ix of tx.transaction.message.compiledInstructions) {
    instructions.push({
      programId: keys[ix.programIdIndex] ?? "",
      accounts: ix.accountKeyIndexes.map((idx) => keys[idx] ?? ""),
      data: ix.data,
    });
  }
  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const inner of group.instructions) {
      if (typeof inner.data !== "string" || inner.data.length === 0) continue;
      let data: Uint8Array | null;
      try {
        data = fromBase58(inner.data);
      } catch {
        continue;
      }
      if (!data) continue;
      instructions.push({
        programId: keys[inner.programIdIndex] ?? "",
        accounts: inner.accounts.map((idx) => keys[idx] ?? ""),
        data,
      });
    }
  }
  return { signature, blockTime: tx.blockTime ?? null, err: tx.meta?.err ?? null, instructions };
}

/** Fetches one transaction of any Solana version (legacy, v0, or v1) as a `TxSummary`. */
async function fetchTxSummary(signature: string, commitment: "confirmed" | "finalized", connection: Connection): Promise<TxSummary | null> {
  const tx = await getTransactionAnyVersion(connection, signature, { commitment });
  return tx ? txSummaryOf(signature, tx) : null;
}

type DecodedVirtualPool = Readonly<{
  baseMint: PublicKey;
  config: PublicKey;
  isMigrated: number;
  finishCurveTimestamp?: { toString(): string } | number;
  migrationProgress?: number;
}>;

function unwrapPool(raw: unknown): DecodedVirtualPool | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = ((raw as { poolState?: unknown }).poolState ?? raw) as Partial<DecodedVirtualPool>;
  if (!candidate.baseMint || !candidate.config) return null;
  return candidate as DecodedVirtualPool;
}

/** Decodes either a standard `virtualPool` or a Token-2022 `transferHookPool` account owned by DBC. */
function decodeVirtualPool(connection: Connection, data: Buffer | Uint8Array): DecodedVirtualPool | null {
  const coder = dbcClientOf(connection).state.program.coder.accounts;
  const buf = Buffer.from(data);
  try {
    return unwrapPool(coder.decode("virtualPool", buf));
  } catch {
    try {
      return unwrapPool(coder.decode("transferHookPool", buf));
    } catch {
      return null;
    }
  }
}

function curveCheckFrom(curve: string, pool: DecodedVirtualPool): DbcCurveCheck {
  const finishTs = Number(pool.finishCurveTimestamp?.toString?.() ?? 0);
  const progress = Number(pool.migrationProgress ?? 0);
  const migrated = Number(pool.isMigrated ?? 0) === 1;
  return {
    curve,
    baseMint: pool.baseMint.toBase58(),
    migrated,
    finished: migrated || finishTs > 0 || progress > 0,
  };
}

/** Verifies a specific candidate curve account against `mint`. Throws on RPC failure. */
async function inspectCurve(curve: string, mint: string, connection: Connection): Promise<DbcCurveCheck | null> {
  if (!ADDRESS.test(curve) || !ADDRESS.test(mint) || curve === mint) return null;
  const info = await connection.getAccountInfo(new PublicKey(curve), "confirmed");
  if (!info || info.owner.toBase58() !== DBC_PROGRAM_ID) return null;
  const pool = decodeVirtualPool(connection, info.data);
  if (!pool || pool.baseMint.toBase58() !== mint) return null;
  return curveCheckFrom(curve, pool);
}

/**
 * Finds the DBC curve created for `mint` by inspecting `mint`'s earliest transactions (`initializeVirtualPool*`).
 * Works on every RPC without `getProgramAccounts`; O(1) for newly launched coins.
 */
async function curveFromMintHistory(mint: string, connection: Connection): Promise<string | null> {
  const key = new PublicKey(mint);
  let before: string | undefined;
  let oldestPage: { signature: string; err: unknown }[] = [];
  for (let page = 0; page < MAX_MINT_PAGES; page += 1) {
    const rows = await connection.getSignaturesForAddress(key, { limit: 1_000, before }, "confirmed");
    if (rows.length === 0) break;
    oldestPage = rows;
    if (rows.length < 1_000) break;
    before = rows[rows.length - 1]!.signature;
  }
  const ok = oldestPage.filter((row) => row.err === null);
  const candidates = ok.slice(-5).reverse();
  for (const row of candidates) {
    const tx = await fetchTxSummary(row.signature, "confirmed", connection);
    if (!tx || tx.err) continue;
    const curve = initCurveIn(tx, mint);
    if (curve) return curve;
  }
  return null;
}

/**
 * Resolves and verifies a Meteora DBC bonding curve for any `mint` on mainnet.
 * - `{ ok: true, value: DbcCurveCheck }`: verified DBC curve for `mint`.
 * - `{ ok: true, value: null }`: cleanly confirmed not a DBC coin (or `hint` does not match `mint`).
 * - `{ ok: false }`: RPC error or fresh launch tx still propagating — callers treat as unavailable (503), never invalid.
 */
export async function readDbcCurve(
  mint: string,
  hint?: string | null,
  connection: Connection = pmAmmConnection(),
  launchTx?: string | null,
): Promise<ChainRead<DbcCurveCheck>> {
  if (!ADDRESS.test(mint)) return { ok: true, value: null };
  try {
    if (hint) {
      const checked = await inspectCurve(hint, mint, connection);
      return { ok: true, value: checked };
    }
    if (launchTx && SIGNATURE.test(launchTx)) {
      const tx = await fetchTxSummary(launchTx, "confirmed", connection);
      if (!tx) return DOWN;
      const curve = initCurveIn(tx, mint);
      if (curve) {
        const info = await connection.getAccountInfo(new PublicKey(curve), "confirmed");
        if (!info) return DOWN;
        if (info.owner.toBase58() !== DBC_PROGRAM_ID) return { ok: true, value: null };
        const pool = decodeVirtualPool(connection, info.data);
        if (!pool || pool.baseMint.toBase58() !== mint) return { ok: true, value: null };
        return { ok: true, value: curveCheckFrom(curve, pool) };
      }
    }
    const fromHistory = await curveFromMintHistory(mint, connection);
    if (fromHistory) {
      const checked = await inspectCurve(fromHistory, mint, connection);
      if (checked) return { ok: true, value: checked };
    }
    const baseMintKey = new PublicKey(mint);
    let found: { publicKey: PublicKey; account: unknown } | null = null;
    try {
      found = (await dbcClientOf(connection).state.getPoolByBaseMint(baseMintKey)) as { publicKey: PublicKey; account: unknown } | null;
    } catch {
      found = (await dbcClientOf(scanConnection()).state.getPoolByBaseMint(baseMintKey)) as { publicKey: PublicKey; account: unknown } | null;
    }
    const pool = found ? unwrapPool(found.account) : null;
    if (!found || !pool) return { ok: true, value: null };
    const curve = found.publicKey.toBase58();
    if (pool.baseMint.toBase58() !== mint) return { ok: true, value: null };
    return { ok: true, value: curveCheckFrom(curve, pool) };
  } catch {
    return DOWN;
  }
}

/** Reads the finalized block time at or immediately before `slot`; null if RPC cannot provide one. */
async function finalizedBlockTime(connection: Connection, slot: number): Promise<number | null> {
  for (let offset = 0; offset < 6; offset += 1) {
    const candidate = slot - offset;
    if (candidate < 0) break;
    const bt = await connection.getBlockTime(candidate).catch(() => null);
    if (typeof bt === "number" && Number.isSafeInteger(bt) && bt > 0) return bt;
  }
  return null;
}

type MigrationAnchors = Readonly<{
  dammPool: string | null;
  metadata: string | null;
}>;

/** Derives the graduated DAMM pool and dedicated DBC migration metadata PDA for a curve; nulls if unknown. */
async function migrationAnchors(curve: string, pool: DecodedVirtualPool, connection: Connection): Promise<MigrationAnchors> {
  const cfg = await dbcClientOf(connection).state.getPoolConfig(pool.config);
  if (!cfg) return { dammPool: null, metadata: null };
  const curveKey = new PublicKey(curve);
  const option = Number(cfg.migrationOption);
  const feeIdx = Number(cfg.migrationFeeOption);
  if (option === 1) {
    const dammCfg = DAMM_V2_MIGRATION_FEE_ADDRESS[feeIdx];
    const dammPool = dammCfg ? deriveDammV2PoolAddress(dammCfg, pool.baseMint, cfg.quoteMint).toBase58() : null;
    const metadata = deriveDammV2MigrationMetadataAddress(curveKey).toBase58();
    return { dammPool, metadata };
  }
  if (option === 0) {
    const dammCfg = DAMM_V1_MIGRATION_FEE_ADDRESS[feeIdx];
    const dammPool = dammCfg ? deriveDammV1PoolAddress(dammCfg, pool.baseMint, cfg.quoteMint).toBase58() : null;
    const metadata = deriveDammV1MigrationMetadataAddress(curveKey).toBase58();
    return { dammPool, metadata };
  }
  return { dammPool: null, metadata: null };
}

/**
 * Pages finalized signatures for `address` down to `finishTs - 600` (cheap metadata-only RPCs, no `getTransaction`)
 * and returns candidate signatures ordered ascending from `finishTs - 60`.
 */
async function collectAnchorCandidates(
  address: string,
  finishTs: number,
  maxPages: number,
  connection: Connection,
  untilMs: number | undefined,
): Promise<Readonly<{ ok: true; signatures: string[] }> | Readonly<{ ok: false }>> {
  const key = new PublicKey(address);
  const collected: SignatureRow[] = [];
  let before: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    if (timedOut(untilMs)) return DOWN;
    const rows = await connection.getSignaturesForAddress(key, { limit: 1_000, before }, "finalized");
    if (rows.length === 0) break;
    for (const row of rows) {
      if (row.err !== null) continue;
      if (finishTs > 0 && typeof row.blockTime === "number" && row.blockTime < finishTs - 60) continue;
      collected.push({ signature: row.signature, err: row.err, blockTime: row.blockTime ?? null });
    }
    const last = rows[rows.length - 1]!;
    if (rows.length < 1_000) break;
    if (finishTs > 0 && typeof last.blockTime === "number" && last.blockTime < finishTs - 600) break;
    before = last.signature;
  }
  return { ok: true, signatures: selectMigrationCandidates(collected, finishTs) };
}

/** Inspects candidate finalized signatures (oldest-first from `finishTs`) for a verified migration proof. */
async function findProofInSignatures(
  signatures: readonly string[],
  target: Readonly<{ curve: string; mint: string; dammPool: string | null }>,
  connection: Connection,
  untilMs: number | undefined,
  seen: Set<string>,
): Promise<Readonly<{ ok: true; proof: GraduationProof | null }> | Readonly<{ ok: false }>> {
  let inspected = 0;
  for (const sig of signatures) {
    if (seen.has(sig)) continue;
    if (inspected >= MAX_TX_INSPECT) break;
    if (timedOut(untilMs)) return DOWN;
    seen.add(sig);
    inspected += 1;
    const tx = await fetchTxSummary(sig, "finalized", connection);
    if (!tx || tx.err) continue;
    const proof = migrationProofIn(tx, target);
    if (proof) return { ok: true, proof };
  }
  return { ok: true, proof: null };
}

/**
 * Independently reads the finalized on-chain graduation state of a `graduated_by` rule.
 *
 * Security invariants:
 * 1. Reads the finalized `VirtualPool` / `TransferHookPool` and its exact `context.slot` in ONE atomic
 *    `getAccountInfoAndContext(..., "finalized")` call, then reads `checkedAt` at or before `context.slot`.
 *    This eliminates multi-node RPC replica lag races: seeing `isMigrated === 0` at `checkedAt >= rule.at`
 *    strictly proves no graduation landed at or before `rule.at`.
 * 2. When `isMigrated === 1`, searches dedicated migration metadata PDA -> `rule.curve` -> `dammPool`
 *    using ascending (oldest-first) windows anchored at `finishCurveTimestamp - 60`, defeating both
 *    pre-graduation readonly PDA poisoning and post-migration spam / high-volume DAMM swap overflow.
 * 3. Respects `options.untilMs`, returning `{ ok: false }` (`DOWN`) on timeout instead of false `migrated_no_tx`.
 */
export async function readGraduation(
  rule: GraduatedRule,
  connection: Connection = pmAmmConnection(),
  options: ReadGraduationOptions = {},
): Promise<ChainRead<GraduationChainFact>> {
  const untilMs = options.untilMs;
  try {
    if (timedOut(untilMs)) return DOWN;
    const res = await connection.getAccountInfoAndContext(new PublicKey(rule.curve), "finalized");
    if (timedOut(untilMs)) return DOWN;
    const checkedAt = await finalizedBlockTime(connection, res.context.slot);
    if (checkedAt === null) return DOWN;

    const info = res.value;
    if (!info || info.owner.toBase58() !== DBC_PROGRAM_ID) return { ok: true, value: { state: "invalid_curve" } };
    const pool = decodeVirtualPool(connection, info.data);
    if (!pool || pool.baseMint.toBase58() !== rule.mint) return { ok: true, value: { state: "invalid_curve" } };

    if (Number(pool.isMigrated ?? 0) !== 1) {
      return { ok: true, value: { state: "not_graduated", checkedAt } };
    }

    if (timedOut(untilMs)) return DOWN;
    const anchors = await migrationAnchors(rule.curve, pool, connection).catch(() => ({ dammPool: null, metadata: null }));
    const target = { curve: rule.curve, mint: rule.mint, dammPool: anchors.dammPool };
    const finishTs = Number(pool.finishCurveTimestamp?.toString?.() ?? 0);
    const seen = new Set<string>();

    const sources: readonly Readonly<{ address: string; maxPages: number }>[] = [
      ...(anchors.metadata ? [{ address: anchors.metadata, maxPages: MAX_METADATA_PAGES }] : []),
      { address: rule.curve, maxPages: MAX_CURVE_PAGES },
      ...(anchors.dammPool ? [{ address: anchors.dammPool, maxPages: MAX_DAMM_PAGES }] : []),
    ];

    for (const source of sources) {
      const list = await collectAnchorCandidates(source.address, finishTs, source.maxPages, connection, untilMs);
      if (!list.ok) return DOWN;
      const found = await findProofInSignatures(list.signatures, target, connection, untilMs, seen);
      if (!found.ok) return DOWN;
      if (found.proof) return { ok: true, value: { state: "graduated", at: found.proof.at, signature: found.proof.signature } };
    }

    return { ok: true, value: { state: "migrated_no_tx" } };
  } catch {
    return DOWN;
  }
}
