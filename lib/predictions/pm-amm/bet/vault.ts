/**
 * A pari's accounts as the chain holds them, read byte by byte, and the addresses that hang off a vault.
 *
 * `BetVault` is 607 bytes (Borsh, no padding; the first eight are the type's discriminator), `BetPosition` 105. Every
 * address a transaction names for a vault — its collateral account, a person's position, the market it launched and the
 * vault's LP position there — is derived here from the vault's own address, never taken from an answer.
 */

import { PublicKey } from "@solana/web3.js";

import { PM_AMM_PROGRAM_ID } from "../constants.ts";
import { ata, lpPositionAddress, marketAddress } from "../market.ts";
import { BET_POSITION_DISCRIMINATOR, BET_POSITION_SEED, BET_POSITION_SIZE, BET_VAULT_DISCRIMINATOR, BET_VAULT_SEED, BET_VAULT_SIZE, MAX_ALLOWLIST } from "./constants.ts";

/** The default key: the program stores it where a field names no one. */
export const NO_KEY = "11111111111111111111111111111111";

export type BetVaultState = Readonly<{
  address: string;
  authority: string;
  resolver: string;
  vaultId: bigint;
  collateralMint: string;
  /** The question as stored: the name's bytes up to the first zero, read as UTF-8 (malformed bytes are replaced). */
  name: string;
  commitEndTs: number;
  marketEndTs: number;
  yesTotal: bigint;
  noTotal: bigint;
  commitCount: number;
  minTotal: bigint;
  lpBps: number;
  effectiveLpBps: number;
  allowlist: readonly string[];
  launched: boolean;
  priceBps: number;
  /** The launched market; null before the launch. */
  market: string | null;
  /** 0 — none yet, 1 — «Yes», 2 — «No». */
  winningSide: 0 | 1 | 2;
  settled: boolean;
  payoutPool: bigint;
  claimedStake: bigint;
  paidOut: bigint;
  refunding: boolean;
  voidGraceSecs: number;
  voided: boolean;
  bump: number;
}>;

export type BetPositionState = Readonly<{ address: string; vault: string; owner: string; yesAmount: bigint; noAmount: bigint }>;

const readKey = (data: Uint8Array, at: number) => new PublicKey(data.subarray(at, at + 32)).toBase58();
const sameBytes = (data: Uint8Array, discriminator: readonly number[]) => discriminator.every((b, i) => data[i] === b);

/** Decodes a `BetVault`; null when the bytes are not one. Offsets: the program's `state.rs` at `d5b407b6`. */
export function decodeBetVault(address: string, data: Uint8Array): BetVaultState | null {
  if (data.length !== BET_VAULT_SIZE || !sameBytes(data, BET_VAULT_DISCRIMINATOR)) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const nameBytes = data.subarray(112, 176);
  const end = nameBytes.indexOf(0);
  const count = Math.min(data[224] ?? 0, MAX_ALLOWLIST);
  const allowlist: string[] = [];
  for (let i = 0; i < count; i += 1) allowlist.push(readKey(data, 225 + 32 * i));
  const market = readKey(data, 484);
  const side = data[516];
  return {
    address,
    authority: readKey(data, 8),
    resolver: readKey(data, 40),
    vaultId: v.getBigUint64(72, true),
    collateralMint: readKey(data, 80),
    name: new TextDecoder("utf-8", { fatal: false }).decode(end === -1 ? nameBytes : nameBytes.subarray(0, end)),
    commitEndTs: Number(v.getBigInt64(176, true)),
    marketEndTs: Number(v.getBigInt64(184, true)),
    yesTotal: v.getBigUint64(192, true),
    noTotal: v.getBigUint64(200, true),
    commitCount: v.getUint32(208, true),
    minTotal: v.getBigUint64(212, true),
    lpBps: v.getUint16(220, true),
    effectiveLpBps: v.getUint16(222, true),
    allowlist,
    launched: data[481] === 1,
    priceBps: v.getUint16(482, true),
    market: market === NO_KEY ? null : market,
    winningSide: side === 1 ? 1 : side === 2 ? 2 : 0,
    settled: data[517] === 1,
    payoutPool: v.getBigUint64(518, true),
    claimedStake: v.getBigUint64(526, true),
    paidOut: v.getBigUint64(534, true),
    refunding: data[542] === 1,
    voidGraceSecs: Number(v.getBigInt64(543, true)),
    voided: data[551] === 1,
    bump: data[552] ?? 0,
  };
}

/** Decodes a `BetPosition`; null when the bytes are not one. */
export function decodeBetPosition(address: string, data: Uint8Array): BetPositionState | null {
  if (data.length !== BET_POSITION_SIZE || !sameBytes(data, BET_POSITION_DISCRIMINATOR)) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { address, vault: readKey(data, 8), owner: readKey(data, 40), yesAmount: v.getBigUint64(72, true), noAmount: v.getBigUint64(80, true) };
}

/* ------------------------------------------------------------------ addresses */

const program = () => new PublicKey(PM_AMM_PROGRAM_ID);

function u64Le(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
}

export function betVaultAddress(vaultId: bigint): string {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode(BET_VAULT_SEED), u64Le(vaultId)], program())[0].toBase58();
}

/** The vault's bank: the classic-token ATA of the vault's PDA (off the curve) for its collateral. */
export const vaultCollateralAddress = (betVault: string, collateralMint: string): string => ata(collateralMint, betVault, true);

export function betPositionAddress(betVault: string, owner: string): string {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode(BET_POSITION_SEED), new PublicKey(betVault).toBytes(), new PublicKey(owner).toBytes()], program())[0].toBase58();
}

/** The vault's LP position on the market it launched. */
export const vaultLpPositionAddress = (market: string, betVault: string): string => lpPositionAddress(market, betVault);

export { marketAddress };

/** Whether the vault's own id derives its address — a vault that says otherwise is not read. */
export const vaultAddressHolds = (state: BetVaultState): boolean => betVaultAddress(state.vaultId) === state.address;
