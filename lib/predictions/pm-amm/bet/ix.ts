/**
 * The eight instructions of a pari, byte for byte, and their reading back.
 *
 * Each builder writes the account list in the program's own order (IDL at `d5b407b6`, `../fixtures/bet-vault-idl.json`)
 * from addresses the caller has derived (`vault.ts`). The readers decode the same bytes again: the check before a
 * wallet (`check.ts`) reads what is actually in the transaction, never what the builder meant to put there.
 */

import { PublicKey, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

import { ASSOCIATED_TOKEN_PROGRAM_ID, METAPLEX_PROGRAM_ID, PM_AMM_PROGRAM_ID, SIDE, SYSTEM_PROGRAM_ID, SYSVAR_RENT_ID, TOKEN_PROGRAM_ID } from "../constants.ts";
import { BET_IX, MAX_ALLOWLIST, MAX_BET_NAME_BYTES } from "./constants.ts";

const key = (address: string) => new PublicKey(address);
const w = (address: string, isSigner = false): AccountMeta => ({ pubkey: key(address), isSigner, isWritable: true });
const r = (address: string, isSigner = false): AccountMeta => ({ pubkey: key(address), isSigner, isWritable: false });

const U64_MAX = (1n << 64n) - 1n;
const I64_MIN = -(1n << 63n);
const I64_MAX = (1n << 63n) - 1n;

function u64(value: bigint, what: string): Uint8Array {
  if (value < 0n || value > U64_MAX) throw new RangeError(`${what} is out of range`);
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}
function i64(value: number | bigint, what: string): Uint8Array {
  const big = BigInt(value);
  if (big < I64_MIN || big > I64_MAX) throw new RangeError(`${what} is out of range`);
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, big, true);
  return out;
}
function u16(value: number, what: string): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new RangeError(`${what} is out of range`);
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}
function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}
const concat = (...parts: readonly (readonly number[] | Uint8Array)[]) => Buffer.concat(parts.map((part) => Buffer.from(part)));
const ix = (keys: AccountMeta[], data: Buffer) => new TransactionInstruction({ programId: key(PM_AMM_PROGRAM_ID), keys, data });

export type BetSide = "yes" | "no";
const sideByte = (side: BetSide) => (side === "yes" ? SIDE.Yes : SIDE.No);

/* ------------------------------------------------------------------ initialize_bet_vault */

export type InitializeBetVaultArgs = Readonly<{
  vaultId: bigint;
  /** The market's question as it goes on chain: 1…64 bytes. */
  name: string;
  commitSeconds: number;
  marketSeconds: number;
  minTotal: bigint;
  lpBps: number;
  /** The wallet that names the result; the default key (all zeros) — the authority itself. */
  resolver: string;
  /** Up to eight invited wallets; empty — anyone may stake. */
  allowlist: readonly string[];
  /** 0 — the program's seven days. */
  voidGraceSeconds: number;
}>;

export type InitializeBetVaultAccounts = Readonly<{ authority: string; betVault: string; collateralMint: string; vaultCollateral: string }>;

export function initializeBetVaultIx(accounts: InitializeBetVaultAccounts, args: InitializeBetVaultArgs): TransactionInstruction {
  const name = new TextEncoder().encode(args.name);
  if (name.length === 0 || name.length > MAX_BET_NAME_BYTES) throw new RangeError("name must be 1…64 bytes");
  if (args.allowlist.length > MAX_ALLOWLIST) throw new RangeError("the allowlist takes up to eight wallets");
  return ix(
    [
      w(accounts.authority, true),
      w(accounts.betVault),
      r(accounts.collateralMint),
      w(accounts.vaultCollateral),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
    ],
    concat(
      BET_IX.initializeBetVault,
      u64(args.vaultId, "vault id"),
      u32(name.length),
      name,
      i64(args.commitSeconds, "commit duration"),
      i64(args.marketSeconds, "market duration"),
      u64(args.minTotal, "minimum total"),
      u16(args.lpBps, "lp bps"),
      key(args.resolver).toBytes(),
      u32(args.allowlist.length),
      ...args.allowlist.map((wallet) => key(wallet).toBytes()),
      i64(args.voidGraceSeconds, "void grace"),
    ),
  );
}

/* ------------------------------------------------------------------ bet_commit, claim_bet, refund_bet */

/** The accounts of a stake, a claim and a refund: the signer's own collateral account and position. */
export type PositionAccounts = Readonly<{ signer: string; betVault: string; vaultCollateral: string; userCollateral: string; position: string }>;

export function betCommitIx(accounts: PositionAccounts, side: BetSide, amount: bigint): TransactionInstruction {
  return ix(
    [w(accounts.signer, true), w(accounts.betVault), w(accounts.vaultCollateral), w(accounts.userCollateral), w(accounts.position), r(SYSTEM_PROGRAM_ID), r(TOKEN_PROGRAM_ID)],
    concat(BET_IX.betCommit, [sideByte(side)], u64(amount, "amount")),
  );
}

const positionKeys = (a: PositionAccounts) => [w(a.signer, true), w(a.betVault), w(a.vaultCollateral), w(a.userCollateral), w(a.position), r(TOKEN_PROGRAM_ID)];

/** The winner's share of the payout pool — or, on a voided vault, everyone's pro-rata refund; the position closes. */
export const claimBetIx = (accounts: PositionAccounts): TransactionInstruction => ix(positionKeys(accounts), concat(BET_IX.claimBet));
/** The stake back 1:1 on a vault that can never launch; the position closes. */
export const refundBetIx = (accounts: PositionAccounts): TransactionInstruction => ix(positionKeys(accounts), concat(BET_IX.refundBet));

/* ------------------------------------------------------------------ launch_bet_vault */

export type LaunchBetVaultAccounts = Readonly<{
  payer: string;
  betVault: string;
  market: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  marketVault: string;
  vaultCollateral: string;
  vaultLpPosition: string;
  yesMetadata: string;
  noMetadata: string;
}>;

export function launchBetVaultIx(accounts: LaunchBetVaultAccounts, marketId: bigint): TransactionInstruction {
  return ix(
    [
      w(accounts.payer, true),
      w(accounts.betVault),
      w(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.marketVault),
      w(accounts.vaultCollateral),
      w(accounts.vaultLpPosition),
      w(accounts.yesMetadata),
      w(accounts.noMetadata),
      r(METAPLEX_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      r(SYSVAR_RENT_ID),
    ],
    concat(BET_IX.launchBetVault, u64(marketId, "market id")),
  );
}

/* ------------------------------------------------------------------ resolve, settle, void */

export function resolveBetVaultIx(resolver: string, betVault: string, market: string, side: BetSide): TransactionInstruction {
  return ix([r(resolver, true), r(betVault), w(market)], concat(BET_IX.resolveBetVault, [sideByte(side)]));
}

/** The accounts of a settlement and of a void: the vault's market, its vault and the vault's LP position on it. */
export type VaultMarketAccounts = Readonly<{ signer: string; betVault: string; market: string; marketVault: string; vaultCollateral: string; vaultLpPosition: string }>;

const vaultMarketKeys = (a: VaultMarketAccounts) => [r(a.signer, true), w(a.betVault), w(a.market), w(a.marketVault), w(a.vaultCollateral), w(a.vaultLpPosition), r(TOKEN_PROGRAM_ID)];

/** The vault collects its winning claim from the market and freezes its payout pool. Anyone may send it. */
export const settleBetVaultIx = (accounts: VaultMarketAccounts): TransactionInstruction => ix(vaultMarketKeys(accounts), concat(BET_IX.settleBetVault));
/** After the grace with no result: the vault turns its liquidity back into collateral. Anyone may send it. */
export const voidBetVaultIx = (accounts: VaultMarketAccounts): TransactionInstruction => ix(vaultMarketKeys(accounts), concat(BET_IX.voidBetVault));

/* ------------------------------------------------------------------ reading back */

const same = (data: Uint8Array, discriminator: readonly number[]) => data.length >= 8 && discriminator.every((b, i) => data[i] === b);
const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);
const sideOf = (byte: number | undefined): BetSide | null => (byte === SIDE.Yes ? "yes" : byte === SIDE.No ? "no" : null);

export type ReadInitializeBetVault = Readonly<{
  vaultId: bigint;
  name: string;
  /** The name's bytes as they are; a name that is not well-formed UTF-8 reads as null. */
  nameText: string | null;
  commitSeconds: number;
  marketSeconds: number;
  minTotal: bigint;
  lpBps: number;
  resolver: string;
  allowlist: readonly string[];
  voidGraceSeconds: number;
}>;

/** An `initialize_bet_vault`'s arguments; null when the bytes are not exactly one. */
export function readInitializeBetVault(data: Uint8Array): ReadInitializeBetVault | null {
  if (!same(data, BET_IX.initializeBetVault) || data.length < 8 + 8 + 4) return null;
  const v = view(data);
  let at = 8;
  const vaultId = v.getBigUint64(at, true);
  at += 8;
  const length = v.getUint32(at, true);
  at += 4;
  if (length === 0 || length > MAX_BET_NAME_BYTES || data.length < at + length + 8 + 8 + 8 + 2 + 32 + 4) return null;
  const nameBytes = data.subarray(at, at + length);
  at += length;
  let nameText: string | null;
  try {
    nameText = new TextDecoder("utf-8", { fatal: true }).decode(nameBytes);
  } catch {
    nameText = null;
  }
  const commitSeconds = Number(v.getBigInt64(at, true));
  const marketSeconds = Number(v.getBigInt64(at + 8, true));
  const minTotal = v.getBigUint64(at + 16, true);
  const lpBps = v.getUint16(at + 24, true);
  at += 26;
  const resolver = new PublicKey(data.subarray(at, at + 32)).toBase58();
  at += 32;
  const count = v.getUint32(at, true);
  at += 4;
  if (count > MAX_ALLOWLIST || data.length !== at + 32 * count + 8) return null;
  const allowlist: string[] = [];
  for (let i = 0; i < count; i += 1) allowlist.push(new PublicKey(data.subarray(at + 32 * i, at + 32 * (i + 1))).toBase58());
  at += 32 * count;
  const voidGraceSeconds = Number(v.getBigInt64(at, true));
  return { vaultId, name: nameText ?? "", nameText, commitSeconds, marketSeconds, minTotal, lpBps, resolver, allowlist, voidGraceSeconds };
}

/** A stake's side and amount; null when the bytes are not exactly a `bet_commit`. */
export function readBetCommit(data: Uint8Array): Readonly<{ side: BetSide; amount: bigint }> | null {
  if (data.length !== 17 || !same(data, BET_IX.betCommit)) return null;
  const side = sideOf(data[8]);
  return side ? { side, amount: view(data).getBigUint64(9, true) } : null;
}

/** A launch's market id; null when the bytes are not exactly a `launch_bet_vault`. */
export function readLaunchBetVault(data: Uint8Array): bigint | null {
  if (data.length !== 16 || !same(data, BET_IX.launchBetVault)) return null;
  return view(data).getBigUint64(8, true);
}

/** The side a resolution names; null when the bytes are not exactly a `resolve_bet_vault`. */
export function readResolveBetVault(data: Uint8Array): BetSide | null {
  if (data.length !== 9 || !same(data, BET_IX.resolveBetVault)) return null;
  return sideOf(data[8]);
}

export const isSettleBetVault = (data: Uint8Array) => data.length === 8 && same(data, BET_IX.settleBetVault);
export const isVoidBetVault = (data: Uint8Array) => data.length === 8 && same(data, BET_IX.voidBetVault);
export const isClaimBet = (data: Uint8Array) => data.length === 8 && same(data, BET_IX.claimBet);
export const isRefundBet = (data: Uint8Array) => data.length === 8 && same(data, BET_IX.refundBet);

/** Which of the eight a pm-AMM instruction is, by its first eight bytes; null for any other. */
export function betActionOf(data: Uint8Array): keyof typeof BET_IX | null {
  for (const [name, discriminator] of Object.entries(BET_IX) as [keyof typeof BET_IX, readonly number[]][]) if (same(data, discriminator)) return name;
  return null;
}
