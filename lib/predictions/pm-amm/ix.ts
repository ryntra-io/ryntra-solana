/**
 * The instructions Ryntra builds for pm-AMM, byte for byte, and their reading back.
 *
 * Each builder takes addresses it has already derived (`market.ts`) and writes the account list in the program's own
 * order (IDL of the deployed build). `readSwap` and the other readers decode the same bytes again: the check before a
 * wallet (`check.ts`) reads what is actually in the transaction, never what the builder meant to put there.
 */

import { PublicKey, TransactionInstruction, type AccountMeta } from "@solana/web3.js";

import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  COMPUTE_BUDGET_PROGRAM_ID,
  IX,
  MAX_NAME_BYTES,
  MEMO_PROGRAM_ID,
  METAPLEX_PROGRAM_ID,
  PM_AMM_PROGRAM_ID,
  RYNTRA_MARK,
  SIDE,
  SWAP_DIRECTION,
  SYSTEM_PROGRAM_ID,
  SYSVAR_RENT_ID,
  TOKEN_PROGRAM_ID,
} from "./constants.ts";

export type SwapDirectionName = keyof typeof SWAP_DIRECTION;

/**
 * Whether a line of free text — a market's question, a rule, a source — may go on chain and on a screen as written.
 * Refused: control characters (NUL, tabs and line breaks among them), the Unicode marks that reorder or hide text
 * (U+202A–U+202E, U+2066–U+2069), and text that is not well-formed Unicode. Null when the text is plain.
 */
export function textProblem(text: string): "CONTROL" | "DIRECTION" | "MALFORMED" | null {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return "CONTROL";
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return "DIRECTION";
    if (code >= 0xd800 && code <= 0xdfff) return "MALFORMED";
  }
  return null;
}

/** Text from the chain as a screen may show it: the same marks taken out rather than refused. */
export function shownText(text: string): string {
  let out = "";
  for (const char of text) if (textProblem(char) === null) out += char;
  return out;
}

const key = (address: string) => new PublicKey(address);
const w = (address: string, isSigner = false): AccountMeta => ({ pubkey: key(address), isSigner, isWritable: true });
const r = (address: string, isSigner = false): AccountMeta => ({ pubkey: key(address), isSigner, isWritable: false });

function bytes(...parts: readonly (readonly number[] | Uint8Array)[]): Buffer {
  return Buffer.concat(parts.map((part) => Buffer.from(part)));
}
function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}
function i64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigInt64(0, value, true);
  return out;
}
function u16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value, true);
  return out;
}
function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}

const U64_MAX = (1n << 64n) - 1n;
function checkU64(value: bigint, what: string): bigint {
  if (value < 0n || value > U64_MAX) throw new RangeError(`${what} is out of range`);
  return value;
}

/* ------------------------------------------------------------------ pm-AMM */

export type SwapAccounts = Readonly<{
  signer: string;
  market: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  userCollateral: string;
  userYes: string;
  userNo: string;
  daoCollateral: string;
  /** The creator's collateral account; null only when the signer is the creator (the program then keeps the creator's half with them). */
  creatorCollateral: string | null;
}>;

export function swapIx(accounts: SwapAccounts, direction: SwapDirectionName, amountIn: bigint, minOutput: bigint): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.signer, true),
      w(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.vault),
      w(accounts.userCollateral),
      w(accounts.userYes),
      w(accounts.userNo),
      w(accounts.daoCollateral),
      /* An absent optional account is the program's own id, read-only (Anchor's convention). */
      accounts.creatorCollateral ? w(accounts.creatorCollateral) : r(PM_AMM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
    ],
    data: bytes(IX.swap, [SWAP_DIRECTION[direction]], u64(checkU64(amountIn, "amount")), u64(checkU64(minOutput, "minimum"))),
  });
}

export type ClaimAccounts = Readonly<{
  signer: string;
  market: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  userYes: string;
  userNo: string;
  userCollateral: string;
}>;

/** Pays the whole winning balance (the program ignores the amount; the SDK sends 1). */
export function claimWinningsIx(accounts: ClaimAccounts): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.signer, true),
      r(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.vault),
      w(accounts.userYes),
      w(accounts.userNo),
      w(accounts.userCollateral),
      r(TOKEN_PROGRAM_ID),
    ],
    data: bytes(IX.claimWinnings, u64(1n)),
  });
}

export type InitializeAccounts = Readonly<{
  authority: string;
  market: string;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  yesMetadata: string;
  noMetadata: string;
}>;

export function initializeMarketIx(accounts: InitializeAccounts, marketId: bigint, endTs: number, name: string, initialPriceBps: number): TransactionInstruction {
  const nameBytes = new TextEncoder().encode(name);
  if (nameBytes.length === 0 || nameBytes.length > MAX_NAME_BYTES) throw new RangeError("name must be 1…64 bytes");
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.authority, true),
      w(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.vault),
      w(accounts.yesMetadata),
      w(accounts.noMetadata),
      r(METAPLEX_PROGRAM_ID),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
      r(SYSVAR_RENT_ID),
    ],
    data: bytes(IX.initializeMarket, u64(checkU64(marketId, "market id")), i64(BigInt(endTs)), u32(nameBytes.length), nameBytes, u16(initialPriceBps)),
  });
}

export type DepositAccounts = Readonly<{ signer: string; market: string; collateralMint: string; vault: string; userCollateral: string; lpPosition: string }>;

export function depositLiquidityIx(accounts: DepositAccounts, amount: bigint): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.signer, true),
      w(accounts.market),
      r(accounts.collateralMint),
      w(accounts.vault),
      w(accounts.userCollateral),
      w(accounts.lpPosition),
      r(SYSTEM_PROGRAM_ID),
      r(TOKEN_PROGRAM_ID),
    ],
    data: bytes(IX.depositLiquidity, u64(checkU64(amount, "amount"))),
  });
}

export function resolveMarketIx(signer: string, market: string, side: "yes" | "no"): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [r(signer, true), w(market)],
    data: bytes(IX.resolveMarket, [side === "yes" ? SIDE.Yes : SIDE.No]),
  });
}

export type ResidualAccounts = Readonly<{ signer: string; market: string; yesMint: string; noMint: string; lpPosition: string; userYes: string; userNo: string }>;

export function claimLpResidualsIx(accounts: ResidualAccounts): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [r(accounts.signer, true), w(accounts.market), w(accounts.yesMint), w(accounts.noMint), w(accounts.lpPosition), w(accounts.userYes), w(accounts.userNo), r(TOKEN_PROGRAM_ID)],
    data: bytes(IX.claimLpResiduals),
  });
}

export type WithdrawAccounts = Readonly<{ signer: string; market: string; collateralMint: string; yesMint: string; noMint: string; lpPosition: string; userYes: string; userNo: string }>;

/**
 * Burns `shares` of the signer's LP position (I80F48 bits, as the position holds them) and mints the signer the
 * position's part of both reserves, with whatever the accrual had released to it. The program pays outcome tokens, not
 * collateral: a pair of them is one unit of collateral through `redeemPairIx`.
 */
export function withdrawLiquidityIx(accounts: WithdrawAccounts, shares: bigint): TransactionInstruction {
  if (shares <= 0n || shares >= 1n << 127n) throw new RangeError("shares are out of range");
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.signer, true),
      w(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.lpPosition),
      w(accounts.userYes),
      w(accounts.userNo),
      r(TOKEN_PROGRAM_ID),
    ],
    data: bytes(IX.withdrawLiquidity, u64(shares & U64_MAX), u64(shares >> 64n)),
  });
}

export type RedeemAccounts = Readonly<{ signer: string; market: string; collateralMint: string; yesMint: string; noMint: string; vault: string; userYes: string; userNo: string; userCollateral: string }>;

/** Burns `amount` of «Yes» and `amount` of «No» of the signer's and pays the signer `amount` of collateral: no curve, no fee. */
export function redeemPairIx(accounts: RedeemAccounts, amount: bigint): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(PM_AMM_PROGRAM_ID),
    keys: [
      w(accounts.signer, true),
      r(accounts.market),
      r(accounts.collateralMint),
      w(accounts.yesMint),
      w(accounts.noMint),
      w(accounts.vault),
      w(accounts.userYes),
      w(accounts.userNo),
      w(accounts.userCollateral),
      r(TOKEN_PROGRAM_ID),
    ],
    data: bytes(IX.redeemPair, u64(checkU64(amount, "amount"))),
  });
}

/**
 * Gives one outcome of a resolved group its result: «Yes» to the group's winning outcome, «No» to every other. Anyone
 * may send it once the group is resolved and the outcome's market has ended — it needs no signer of its own — so the
 * holder who collects sends it first when no one has.
 */
export function resolveGroupLegIx(group: string, market: string, leg: number): TransactionInstruction {
  if (!Number.isInteger(leg) || leg < 0 || leg > 255) throw new RangeError("leg is out of range");
  return new TransactionInstruction({ programId: key(PM_AMM_PROGRAM_ID), keys: [r(group), w(market)], data: bytes(IX.resolveGroupLeg, [leg]) });
}

/* ------------------------------------------------------------------ around it */

/** Opens `owner`'s token account for `mint` if it is not there; a no-op when it is. */
export function createAtaIdempotentIx(payer: string, account: string, owner: string, mint: string): TransactionInstruction {
  return new TransactionInstruction({
    programId: key(ASSOCIATED_TOKEN_PROGRAM_ID),
    keys: [w(payer, true), w(account), r(owner), r(mint), r(SYSTEM_PROGRAM_ID), r(TOKEN_PROGRAM_ID)],
    data: bytes([1]),
  });
}

export function unitLimitIx(units: number): TransactionInstruction {
  return new TransactionInstruction({ programId: key(COMPUTE_BUDGET_PROGRAM_ID), keys: [], data: bytes([2], u32(units)) });
}

export function unitPriceIx(microLamports: number): TransactionInstruction {
  return new TransactionInstruction({ programId: key(COMPUTE_BUDGET_PROGRAM_ID), keys: [], data: bytes([3], u64(BigInt(microLamports))) });
}

/** A line of text the creation carries on chain for good: the market's rule and source, readable by anyone in the transaction. */
export function memoIx(text: string): TransactionInstruction {
  return new TransactionInstruction({ programId: key(MEMO_PROGRAM_ID), keys: [], data: Buffer.from(new TextEncoder().encode(text)) });
}

/** Ryntra's mark (`RYNTRA_MARK`): a memo of no accounts that says the transaction came through Ryntra. */
export const markIx = (): TransactionInstruction => memoIx(RYNTRA_MARK);

/* ------------------------------------------------------------------ reading back */

const same = (data: Uint8Array, discriminator: readonly number[]) => data.length >= 8 && discriminator.every((b, i) => data[i] === b);

export type ReadSwap = Readonly<{ direction: SwapDirectionName; amountIn: bigint; minOutput: bigint }>;

export function readSwap(data: Uint8Array): ReadSwap | null {
  if (data.length !== 25 || !same(data, IX.swap)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const direction = (Object.keys(SWAP_DIRECTION) as SwapDirectionName[]).find((name) => SWAP_DIRECTION[name] === data[8]);
  if (!direction) return null;
  return { direction, amountIn: view.getBigUint64(9, true), minOutput: view.getBigUint64(17, true) };
}

export const isClaimWinnings = (data: Uint8Array) => data.length === 16 && same(data, IX.claimWinnings);
export const isClaimLpResiduals = (data: Uint8Array) => data.length === 8 && same(data, IX.claimLpResiduals);

export function readResolve(data: Uint8Array): "yes" | "no" | null {
  if (data.length !== 9 || !same(data, IX.resolveMarket)) return null;
  return data[8] === SIDE.Yes ? "yes" : data[8] === SIDE.No ? "no" : null;
}

export function readDeposit(data: Uint8Array): bigint | null {
  if (data.length !== 16 || !same(data, IX.depositLiquidity)) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(8, true);
}

/** The index of the outcome a cascade resolves. */
export function readResolveGroupLeg(data: Uint8Array): number | null {
  if (data.length !== 9 || !same(data, IX.resolveGroupLeg)) return null;
  return data[8];
}

/** The LP shares a withdrawal burns, I80F48 bits. */
export function readWithdraw(data: Uint8Array): bigint | null {
  if (data.length !== 24 || !same(data, IX.withdrawLiquidity)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(8, true) | (view.getBigUint64(16, true) << 64n);
}

/** The pairs a redemption burns, raw. */
export function readRedeem(data: Uint8Array): bigint | null {
  if (data.length !== 16 || !same(data, IX.redeemPair)) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(8, true);
}

export type ReadInitialize = Readonly<{ marketId: bigint; endTs: number; name: string; initialPriceBps: number }>;

export function readInitialize(data: Uint8Array): ReadInitialize | null {
  if (data.length < 8 + 8 + 8 + 4 + 1 + 2 || !same(data, IX.initializeMarket)) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const length = view.getUint32(24, true);
  if (length === 0 || length > MAX_NAME_BYTES || data.length !== 28 + length + 2) return null;
  return {
    marketId: view.getBigUint64(8, true),
    endTs: Number(view.getBigInt64(16, true)),
    name: new TextDecoder("utf-8", { fatal: false }).decode(data.subarray(28, 28 + length)),
    initialPriceBps: view.getUint16(28 + length, true),
  };
}

/**
 * What a creation's memo says, read from the creation's own message: the memo of a transaction that creates exactly
 * `market` with this program. Null when the message is not that market's creation or carries no memo. The words are
 * the creator's own; nobody checks them.
 */
export function creationMemoIn(keys: readonly string[], instructions: readonly Readonly<{ programIdIndex: number; accountKeyIndexes: readonly number[]; data: Uint8Array }>[], market: string): string | null {
  const creates = instructions.some((ix) => keys[ix.programIdIndex] === PM_AMM_PROGRAM_ID && readInitialize(ix.data) !== null && keys[ix.accountKeyIndexes[1] ?? -1] === market);
  if (!creates) return null;
  /* Ryntra's mark is no creator's words: a creation with no rule carries only the mark. */
  const memo = instructions.find((ix) => keys[ix.programIdIndex] === MEMO_PROGRAM_ID && !isMark(ix.data));
  if (!memo || memo.data.length === 0) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(memo.data);
    /* Words that would not pass at a creation here are not shown as a creator's rule either. */
    return textProblem(text) === null ? text : null;
  } catch {
    return null;
  }
}

const MARK_BYTES = new TextEncoder().encode(RYNTRA_MARK);
/** Whether a memo's bytes are Ryntra's mark, exactly. */
export const isMark = (data: Uint8Array): boolean => data.length === MARK_BYTES.length && MARK_BYTES.every((b, i) => data[i] === b);

/** A compute-budget instruction read back: the unit limit, or the unit price; null for any other kind. */
export function readComputeBudget(data: Uint8Array): Readonly<{ kind: "limit"; units: number } | { kind: "price"; microLamports: bigint }> | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length === 5 && data[0] === 2) return { kind: "limit", units: view.getUint32(1, true) };
  if (data.length === 9 && data[0] === 3) return { kind: "price", microLamports: view.getBigUint64(1, true) };
  return null;
}
