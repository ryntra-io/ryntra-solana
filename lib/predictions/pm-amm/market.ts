/**
 * A pm-AMM market as the chain holds it, read byte by byte, and the addresses that hang off it.
 *
 * The `Market` account is 443 bytes (Anchor discriminator + the fields below). Reserves, `L_0`, the per-share
 * accumulators and the LP shares are I80F48 fixed-point numbers (80 integer bits, 48 fractional), stored as 16 bytes
 * little-endian; amounts are raw units of the collateral (six decimals for USDC). Every address a transaction names
 * for a market — its mints, its vault — is derived here from the market's own address, never taken from an answer.
 */

import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

import { GROUP_ACCOUNT_SIZE, GROUP_DISCRIMINATOR, MARKET_ACCOUNT_SIZE, MARKET_DISCRIMINATOR, MAX_GROUP_LEGS, METAPLEX_PROGRAM_ID, PM_AMM_PROGRAM_ID, PROTOCOL_DAO } from "./constants.ts";
import { I80F48_ONE, i80f48ToNumber } from "./fixed.ts";

export type MarketState = Readonly<{
  address: string;
  authority: string;
  marketId: bigint;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  vault: string;
  startTs: number;
  endTs: number;
  /** I80F48 bits. */
  lZero: bigint;
  reserveYes: bigint;
  reserveNo: bigint;
  lastAccrualTs: number;
  /** I80F48 bits: YES and NO released per LP share so far. */
  cumYesPerShare: bigint;
  cumNoPerShare: bigint;
  totalLpShares: bigint;
  resolved: boolean;
  /** 0 — unresolved, 1 — Yes, 2 — No. */
  winningSide: 0 | 1 | 2;
  name: string;
  /** 0 = the legacy 50 %. */
  initialPriceBps: number;
  /** The group this market is a leg of; null for a standalone market. */
  group: string | null;
  /** Outcome tokens the accrual has released to LPs so far, raw (the program's own counters). */
  releasedYes: bigint;
  releasedNo: bigint;
  /** Outcome tokens LPs' deposits back that no LP has minted yet, raw. */
  unclaimedExcessYes: bigint;
  unclaimedExcessNo: bigint;
}>;

const ZERO_KEY = "11111111111111111111111111111111";

const readU64 = (view: DataView, at: number): bigint => view.getBigUint64(at, true);
const readI64 = (view: DataView, at: number): number => Number(view.getBigInt64(at, true));
const readU128 = (view: DataView, at: number): bigint => view.getBigUint64(at, true) | (view.getBigUint64(at + 8, true) << 64n);
const readKey = (bytes: Uint8Array, at: number): string => new PublicKey(bytes.subarray(at, at + 32)).toBase58();

/** Decodes a `Market` account; null when the bytes are not one in the current layout. */
export function decodeMarket(address: string, data: Uint8Array): MarketState | null {
  if (data.length !== MARKET_ACCOUNT_SIZE) return null;
  for (let i = 0; i < 8; i += 1) if (data[i] !== MARKET_DISCRIMINATOR[i]) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  const authority = readKey(data, at);
  at += 32;
  const marketId = readU64(view, at);
  at += 8;
  const collateralMint = readKey(data, at);
  at += 32;
  const yesMint = readKey(data, at);
  at += 32;
  const noMint = readKey(data, at);
  at += 32;
  const vault = readKey(data, at);
  at += 32;
  const startTs = readI64(view, at);
  const endTs = readI64(view, at + 8);
  at += 16;
  const lZero = readU128(view, at);
  const reserveYes = readU128(view, at + 16);
  const reserveNo = readU128(view, at + 32);
  at += 48;
  const lastAccrualTs = readI64(view, at);
  at += 8;
  const cumYesPerShare = readU128(view, at);
  const cumNoPerShare = readU128(view, at + 16);
  at += 32;
  const releasedYes = readU64(view, at);
  const releasedNo = readU64(view, at + 8);
  at += 16;
  const totalLpShares = readU128(view, at);
  at += 16;
  const resolved = data[at] === 1;
  const side = data[at + 1];
  at += 3; // resolved, winning_side, bump
  const nameBytes = data.subarray(at, at + 64);
  at += 64;
  const end = nameBytes.indexOf(0);
  const name = new TextDecoder("utf-8", { fatal: false }).decode(end === -1 ? nameBytes : nameBytes.subarray(0, end));
  const initialPriceBps = view.getUint16(at, true);
  at += 2;
  const group = readKey(data, at);
  at += 32;
  const unclaimedExcessYes = readU64(view, at);
  const unclaimedExcessNo = readU64(view, at + 8);
  return {
    address,
    authority,
    marketId,
    collateralMint,
    yesMint,
    noMint,
    vault,
    startTs,
    endTs,
    lZero,
    reserveYes,
    reserveNo,
    lastAccrualTs,
    cumYesPerShare,
    cumNoPerShare,
    totalLpShares,
    resolved,
    winningSide: side === 1 ? 1 : side === 2 ? 2 : 0,
    name,
    initialPriceBps,
    group: group === ZERO_KEY ? null : group,
    releasedYes,
    releasedNo,
    unclaimedExcessYes,
    unclaimedExcessNo,
  };
}

/** An I80F48 value as a number, without losing the integer part's precision first (`fixed.ts`). */
export { i80f48ToNumber };

/* ------------------------------------------------------------------ an LP's position */

export type LpPositionState = Readonly<{
  owner: string;
  market: string;
  /** I80F48 bits. */
  shares: bigint;
  /** Collateral the position has put in over its life, raw (the program's own counter; withdrawals do not lower it). */
  deposited: bigint;
  yesCheckpoint: bigint;
  noCheckpoint: bigint;
  excessYes: bigint;
  excessNo: bigint;
}>;

/** `sha256("account:LpPosition")[0..8]`; the account is 145 bytes. */
export const LP_POSITION_DISCRIMINATOR = [105, 241, 37, 200, 224, 2, 252, 90] as const;
export const LP_POSITION_SIZE = 145;

export function decodeLpPosition(data: Uint8Array): LpPositionState | null {
  if (data.length !== LP_POSITION_SIZE) return null;
  for (let i = 0; i < 8; i += 1) if (data[i] !== LP_POSITION_DISCRIMINATOR[i]) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    owner: readKey(data, 8),
    market: readKey(data, 40),
    shares: readU128(view, 72),
    deposited: view.getBigUint64(88, true),
    yesCheckpoint: readU128(view, 96),
    noCheckpoint: readU128(view, 112),
    excessYes: view.getBigUint64(129, true),
    excessNo: view.getBigUint64(137, true),
  };
}

/**
 * The outcome tokens an LP can mint now (`claim_lp_residuals`), raw: what the accrual released per share since their
 * checkpoint, times their shares, plus the entry-side surplus their deposit backs. Read on a resolved market, whose
 * accrual is final; on a live one it is a floor (the claim accrues to now first).
 */
export function pendingResiduals(market: MarketState, lp: LpPositionState): Readonly<{ yes: bigint; no: bigint }> {
  const owed = (cum: bigint, checkpoint: bigint) => {
    const delta = cum - checkpoint;
    if (delta <= 0n || lp.shares === 0n) return 0n;
    return ((delta * lp.shares) >> 48n) >> 48n;
  };
  return { yes: owed(market.cumYesPerShare, lp.yesCheckpoint) + lp.excessYes, no: owed(market.cumNoPerShare, lp.noCheckpoint) + lp.excessNo };
}

/**
 * What an LP position stands for now, raw outcome tokens: what the accrual has released to it and it has not minted,
 * the surplus its deposits back, and its part of both reserves. Time only moves tokens from the reserves' part to the
 * released part, so the sum reads the same from the stored account at any moment; trades move it. It is what a full
 * withdrawal mints before the result, and what the position mints and holds after it.
 */
export function lpHolding(market: MarketState, lp: LpPositionState): Readonly<{ yes: bigint; no: bigint; pending: Readonly<{ yes: bigint; no: bigint }>; shareBps: number }> {
  const pending = pendingResiduals(market, lp);
  if (lp.shares === 0n || market.totalLpShares === 0n) return { yes: pending.yes, no: pending.no, pending, shareBps: 0 };
  const part = (reserve: bigint) => (reserve * lp.shares) / market.totalLpShares / I80F48_ONE;
  return {
    yes: pending.yes + part(market.reserveYes),
    no: pending.no + part(market.reserveNo),
    pending,
    shareBps: Number((lp.shares * 1_000_000n) / market.totalLpShares) / 100,
  };
}

/* ------------------------------------------------------------------ a group: one event of several outcomes */

export type GroupState = Readonly<{
  address: string;
  authority: string;
  groupId: bigint;
  startTs: number;
  endTs: number;
  /** The markets that are the group's outcomes, in order; null where a leg is not attached yet. */
  legs: readonly (string | null)[];
  resolved: boolean;
  /** The winning leg's index; null while unresolved, and when the group was cancelled (every leg then resolves «No»). */
  winningLeg: number | null;
  cancelled: boolean;
  name: string;
}>;

/** Decodes a `GroupMarket` account; null when the bytes are not one. */
export function decodeGroup(address: string, data: Uint8Array): GroupState | null {
  if (data.length !== GROUP_ACCOUNT_SIZE) return null;
  for (let i = 0; i < 8; i += 1) if (data[i] !== GROUP_DISCRIMINATOR[i]) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = Math.min(data[64], MAX_GROUP_LEGS);
  const legs: (string | null)[] = [];
  for (let i = 0; i < count; i += 1) {
    const leg = readKey(data, 65 + 32 * i);
    legs.push(leg === ZERO_KEY ? null : leg);
  }
  const at = 65 + 32 * MAX_GROUP_LEGS;
  const resolved = data[at] === 1;
  const winning = data[at + 1];
  const nameBytes = data.subarray(at + 3, at + 3 + 64);
  const end = nameBytes.indexOf(0);
  return {
    address,
    authority: readKey(data, 8),
    groupId: readU64(view, 40),
    startTs: readI64(view, 48),
    endTs: readI64(view, 56),
    legs,
    resolved,
    winningLeg: resolved && winning < count ? winning : null,
    cancelled: resolved && winning >= count,
    name: new TextDecoder("utf-8", { fatal: false }).decode(end === -1 ? nameBytes : nameBytes.subarray(0, end)),
  };
}

/**
 * What an outcome of a resolved group still needs before anything is paid on it: the cascade that gives it its result
 * (`resolve_group_leg` with its index), and the side that cascade names — «Yes» for the group's winning outcome, «No»
 * for every other, and for all of them when the group was cancelled. Null when the market has its result already, is
 * not such an outcome, or cannot be cascaded yet.
 */
export function cascadeFor(market: MarketState, group: GroupState | null, nowSeconds: number): Readonly<{ group: string; leg: number; side: "yes" | "no" }> | null {
  if (market.resolved || !market.group || !group || group.address !== market.group || !group.resolved || nowSeconds < market.endTs) return null;
  const leg = group.legs.indexOf(market.address);
  if (leg < 0) return null;
  return { group: group.address, leg, side: group.winningLeg === leg ? "yes" : "no" };
}

/** A market's result as its holders are paid: its own, or the one its resolved group gives it. */
export function resultOf(market: MarketState, group: GroupState | null, nowSeconds: number): "yes" | "no" | null {
  return winner(market) ?? cascadeFor(market, group, nowSeconds)?.side ?? null;
}

/* ------------------------------------------------------------------ addresses */

const program = () => new PublicKey(PM_AMM_PROGRAM_ID);

function u64Le(value: bigint): Uint8Array {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
}

export function marketAddress(marketId: bigint): string {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("market"), u64Le(marketId)], program())[0].toBase58();
}

export type MarketKeys = Readonly<{ market: string; yesMint: string; noMint: string; vault: string }>;

export function marketKeys(market: string): MarketKeys {
  const key = new PublicKey(market).toBytes();
  const derive = (seed: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode(seed), key], program())[0].toBase58();
  return { market, yesMint: derive("yes_mint"), noMint: derive("no_mint"), vault: derive("vault") };
}

export function lpPositionAddress(market: string, owner: string): string {
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("lp"), new PublicKey(market).toBytes(), new PublicKey(owner).toBytes()], program())[0].toBase58();
}

export function metadataAddress(mint: string): string {
  const metaplex = new PublicKey(METAPLEX_PROGRAM_ID);
  return PublicKey.findProgramAddressSync([new TextEncoder().encode("metadata"), metaplex.toBytes(), new PublicKey(mint).toBytes()], metaplex)[0].toBase58();
}

/** The classic-token ATA of `owner` for `mint`; `offCurve` for an owner that is a program address (the protocol's wallet). */
export function ata(mint: string, owner: string, offCurve = false): string {
  return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), offCurve).toBase58();
}

export const daoFeeAccount = (collateralMint: string): string => ata(collateralMint, PROTOCOL_DAO, true);

/** Whether the market's mints and vault are the ones its own address derives — a market that says otherwise is not traded. */
export function marketKeysHold(state: MarketState): boolean {
  const keys = marketKeys(state.address);
  return keys.yesMint === state.yesMint && keys.noMint === state.noMint && keys.vault === state.vault;
}

/* ------------------------------------------------------------------ status */

export type MarketPhase = "open" | "closed" | "resolved" | "empty";

/** Open — trading; closed — past its end and waiting for its creator; resolved — paying out; empty — no liquidity yet. */
export function marketPhase(state: MarketState, nowSeconds: number): MarketPhase {
  if (state.resolved) return "resolved";
  if (nowSeconds >= state.endTs) return "closed";
  if (state.lZero === 0n || state.totalLpShares === 0n) return "empty";
  return "open";
}

export function winner(state: MarketState): "yes" | "no" | null {
  if (!state.resolved) return null;
  return state.winningSide === 1 ? "yes" : state.winningSide === 2 ? "no" : null;
}
