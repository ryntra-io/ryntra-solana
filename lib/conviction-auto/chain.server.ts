/**
 * A ladder as the chain holds it, read in a few calls: what the watch, the screen's line and the stop stand on — never
 * the book's memory of it. The book can be behind (a send not yet answered) or lost; the chain is not.
 *
 * - the smart account's settings, and the ladder's policy — counted only when its bytes carry this ladder's own rules:
 *   the vault's index, the agent as its one signer, the constraints. A policy of a care, a grid or the budget can sit at
 *   the very address a ladder once named (the seeds are the smart account's one counter) and is never taken for it;
 * - the vault's SOL and its two token accounts;
 * - the positions the vault holds: the DLMM Pro position NFTs of its Token-2022 accounts, each with its position still
 *   there — its lowest range, whether it holds anything, whether a schedule is over it;
 * - the coin's DLMM Pro pool: whether it stands, its tick, its clock.
 */

import { derivePosition } from "@meteora-ag/dlmm-pro-sdk";
import { PublicKey, type AccountInfo, type Connection } from "@solana/web3.js";

import type { DlmmProVenue } from "../core/venues/meteora-dlmm-pro/venue.server.ts";
import { SSA_PROGRAM_ID, readPolicyHead } from "../mandate/ssa.ts";
import { policyStateHead } from "../grid-auto/chain.server.ts";
import type { ConvictionAuto } from "./enable.ts";
import { ownAccount } from "./enable.ts";
import { DLMM_PRO_PROGRAM_ID, TOKEN_2022_PROGRAM, convictionPolicy, vaultAccountOf } from "./terms.ts";

export type CoinOnChain = Readonly<{ exists: boolean; amount: bigint }>;
export type PositionOnChain = Readonly<{ nftMint: PublicKey; position: PublicKey; lowestTick: number; ranges: number; empty: boolean; vested: boolean; coinRaw: string }>;

export type LadderOnChain = Readonly<{
  settings: boolean;
  policy: boolean;
  /** An account at the policy's address that is not this ladder's. */
  foreign: boolean;
  lamports: bigint;
  coin: CoinOnChain;
  pair: CoinOnChain;
  positions: readonly PositionOnChain[];
  ownCoin: boolean;
  /** The coin's DLMM Pro pool: null — not there yet. */
  pool: Readonly<{ tick: number; spacing: number; sqrtPriceX64: bigint; price: number; unit: "slot" | "timestamp"; point: bigint; coinIsX: boolean }> | null;
}>;

type Reader = Pick<Connection, "getMultipleAccountsInfo" | "getTokenAccountsByOwner">;

/* The bytes of a `Policy` account before its state: discriminator, settings, seed, bump, two transaction indices. */
const POLICY_HEAD = 8 + 32 + 8 + 1 + 8 + 8;

/** Whether a policy account on the chain is this ladder's: the program's, its settings, its one agent, its rules. */
export function ladderPolicyCarries(info: Pick<AccountInfo<Buffer>, "owner" | "data"> | null, ladder: ConvictionAuto): boolean {
  if (!info || !info.owner.equals(SSA_PROGRAM_ID)) return false;
  const data = Buffer.from(info.data);
  let head;
  try {
    head = readPolicyHead(data);
  } catch {
    return false;
  }
  if (!head.settings.equals(ladder.settings) || head.threshold !== 1 || head.signers.length !== 1 || !head.signers[0]!.key.equals(ladder.terms.agent)) return false;
  const policy = convictionPolicy(ladder.terms, ladder.vault, ladder.vaultIndex);
  const expected = policyStateHead(policy);
  const at = POLICY_HEAD + 4 + head.signers.length * 33 + 2 + 4;
  if (data.length < at + expected.length + 4 || !data.subarray(at, at + expected.length).equals(expected)) return false;
  return data.readUInt32LE(at + expected.length) === 0;
}

const coinOf = (info: AccountInfo<Buffer> | null): CoinOnChain => (!info || info.data.length < 72 ? { exists: false, amount: 0n } : { exists: true, amount: Buffer.from(info.data).readBigUInt64LE(64) });

/** The ladder as the chain holds it now. Throws where the chain did not answer — never a guess. */
export async function readLadderOnChain(connection: Reader, venue: Pick<DlmmProVenue, "pools" | "positions">, ladder: ConvictionAuto): Promise<LadderOnChain> {
  const p = ladder.terms.pool;
  const keys = [ladder.settings, ladder.policy, ladder.vault, vaultAccountOf(ladder.vault, p.mintX, p.programX), vaultAccountOf(ladder.vault, p.mintY, p.programY), ownAccount(ladder.terms.human, p.mintX, p.programX), p.address];
  const infos = await connection.getMultipleAccountsInfo(keys, "confirmed");
  if (!Array.isArray(infos) || infos.length !== keys.length) throw new Error("The chain did not answer.");
  const [settings, policy, vault, coin, pair, own, poolInfo] = infos;
  let pool: LadderOnChain["pool"] = null;
  if (poolInfo && poolInfo.owner.equals(DLMM_PRO_PROGRAM_ID)) {
    const read = await venue.pools.read(p.address.toBase58());
    if (!read) throw new Error("The pool did not read.");
    pool = { tick: read.tickId, spacing: read.tickSpacing, sqrtPriceX64: BigInt(read.sqrtPriceX64), price: read.price, unit: read.unit, point: BigInt(read.at.point), coinIsX: read.tokenX.mint === p.mintX.toBase58() };
  }
  const held = await connection.getTokenAccountsByOwner(ladder.vault, { programId: TOKEN_2022_PROGRAM }, "confirmed");
  const nfts: PublicKey[] = [];
  for (const { account } of held.value) {
    const data = Buffer.from(account.data);
    if (data.length < 72 || data.readBigUInt64LE(64) !== 1n) continue;
    /* The ladder's own position only: an NFT anybody else opened and gave the vault is not the ladder's. */
    const mint = new PublicKey(data.subarray(0, 32));
    if (mint.equals(ladder.terms.nftMint)) nfts.push(mint);
  }
  const positionKeys = nfts.map((nft) => derivePosition(nft, DLMM_PRO_PROGRAM_ID));
  const positionInfos = positionKeys.length ? await connection.getMultipleAccountsInfo(positionKeys, "confirmed") : [];
  const positions: PositionOnChain[] = [];
  for (const [index, nftMint] of nfts.entries()) {
    const info = positionInfos[index];
    if (!info || !info.owner.equals(DLMM_PRO_PROGRAM_ID)) continue;
    /* A position of another pool, or one that does not decode as a position, is not the ladder's. */
    const view = await venue.positions.read({ pool: p.address.toBase58(), nftMint: nftMint.toBase58() }).catch(() => null);
    if (!view) continue;
    const liquidity = view.slots.reduce((sum, slot) => sum + BigInt(slot.liquidity), 0n);
    positions.push({
      nftMint,
      position: positionKeys[index]!,
      lowestTick: view.slots.length ? Math.min(...view.slots.map((slot) => slot.tickLowerId)) : Number.MAX_SAFE_INTEGER,
      ranges: view.slots.length,
      empty: liquidity === 0n,
      vested: view.vesting !== null,
      coinRaw: view.xRaw,
    });
  }
  const carries = ladderPolicyCarries(policy ?? null, ladder);
  return {
    settings: Boolean(settings),
    policy: carries,
    foreign: Boolean(policy) && !carries,
    lamports: BigInt(vault?.lamports ?? 0),
    coin: coinOf(coin ?? null),
    pair: coinOf(pair ?? null),
    positions,
    ownCoin: Boolean(own),
    pool,
  };
}

/** Whether the approval landed at least in part: something of this ladder's own stands — the vault's SOL or accounts, the policy. */
export const ladderLanded = (chain: LadderOnChain): boolean => chain.policy || chain.lamports > 0n || chain.coin.exists || chain.pair.exists;

/** Whether anything of the ladder is still in the vault to take back. */
export const ladderLeft = (chain: LadderOnChain): boolean => chain.policy || chain.lamports > 0n || chain.coin.exists || chain.pair.exists || chain.positions.length > 0;

/** The ladder that stands: a position of the vault with coins in it under its schedule. */
export const ladderStanding = (chain: LadderOnChain): PositionOnChain | null => chain.positions.find((entry) => !entry.empty && entry.vested) ?? null;
