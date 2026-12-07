/**
 * The bytes of a pm-AMM action: a version-0 message the signer pays for, with its compute budget first, the signer's
 * missing token accounts opened (idempotently) before the program's instruction, and Ryntra's mark (`RYNTRA_MARK`)
 * last — a creation that carries its rule is marked by that memo instead. Pure: the caller brings the blockhash, the
 * market as read and which of the signer's accounts already exist.
 */

import { PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";

import { MAX_UNITS, PRIORITY_FEE_CEILING_LAMPORTS, PRIORITY_MICRO_LAMPORTS } from "./constants.ts";
import {
  claimLpResidualsIx,
  claimWinningsIx,
  createAtaIdempotentIx,
  depositLiquidityIx,
  initializeMarketIx,
  markIx,
  memoIx,
  redeemPairIx,
  resolveGroupLegIx,
  resolveMarketIx,
  swapIx,
  unitLimitIx,
  unitPriceIx,
  withdrawLiquidityIx,
} from "./ix.ts";
import { ata, daoFeeAccount, lpPositionAddress, marketAddress, marketKeys, metadataAddress, type MarketState } from "./market.ts";

/** The network's limit on a transaction's wire size. */
export const MAX_TX_BYTES = 1_232;

export type Budget = Readonly<{ units: number; microLamports: number }>;

/** A unit price that keeps the whole limit's priority fee within its ceiling. */
export function budgetFor(units: number, microLamports: number = PRIORITY_MICRO_LAMPORTS): Budget {
  const limit = Math.max(1, Math.min(MAX_UNITS, Math.ceil(units)));
  const ceiling = Math.floor((PRIORITY_FEE_CEILING_LAMPORTS * 1_000_000) / limit);
  return { units: limit, microLamports: Math.max(0, Math.min(microLamports, ceiling)) };
}

/** The limit a measured run asks for: what it used and a fifth again, never above the network's ceiling. */
export function unitsFromSimulation(used: number | null, fallback: number): number {
  if (used === null || !(used > 0)) return fallback;
  return Math.min(MAX_UNITS, Math.ceil(used * 1.2) + 5_000);
}

export function seal(payer: string, blockhash: string, budget: Budget, instructions: readonly TransactionInstruction[]): Uint8Array {
  const message = new TransactionMessage({
    payerKey: new PublicKey(payer),
    recentBlockhash: blockhash,
    instructions: [unitLimitIx(budget.units), ...(budget.microLamports > 0 ? [unitPriceIx(budget.microLamports)] : []), ...instructions],
  }).compileToV0Message();
  const bytes = new VersionedTransaction(message).serialize();
  if (bytes.length > MAX_TX_BYTES) throw new RangeError(`transaction is ${bytes.length} bytes, over the network's ${MAX_TX_BYTES}`);
  return bytes;
}

/** The signer's token accounts an action needs, and which are already there. */
export type OwnAccounts = Readonly<{ collateral: boolean; yes: boolean; no: boolean }>;

function openings(owner: string, market: MarketState, exist: OwnAccounts): TransactionInstruction[] {
  const keys = marketKeys(market.address);
  const out: TransactionInstruction[] = [];
  if (!exist.collateral) out.push(createAtaIdempotentIx(owner, ata(market.collateralMint, owner), owner, market.collateralMint));
  if (!exist.yes) out.push(createAtaIdempotentIx(owner, ata(keys.yesMint, owner), owner, keys.yesMint));
  if (!exist.no) out.push(createAtaIdempotentIx(owner, ata(keys.noMint, owner), owner, keys.noMint));
  return out;
}

export type TradeBuild = Readonly<{
  owner: string;
  market: MarketState;
  kind: "buy" | "sell";
  side: "yes" | "no";
  amountIn: bigint;
  minOutput: bigint;
  exist: OwnAccounts;
  blockhash: string;
  budget: Budget;
}>;

export function tradeBytes(b: TradeBuild): Uint8Array {
  const keys = marketKeys(b.market.address);
  const direction = b.kind === "buy" ? (b.side === "yes" ? "UsdcToYes" : "UsdcToNo") : b.side === "yes" ? "YesToUsdc" : "NoToUsdc";
  const swap = swapIx(
    {
      signer: b.owner,
      market: b.market.address,
      collateralMint: b.market.collateralMint,
      yesMint: keys.yesMint,
      noMint: keys.noMint,
      vault: keys.vault,
      userCollateral: ata(b.market.collateralMint, b.owner),
      userYes: ata(keys.yesMint, b.owner),
      userNo: ata(keys.noMint, b.owner),
      daoCollateral: daoFeeAccount(b.market.collateralMint),
      creatorCollateral: b.owner === b.market.authority ? null : ata(b.market.collateralMint, b.market.authority, true),
    },
    direction,
    b.amountIn,
    b.minOutput,
  );
  return seal(b.owner, b.blockhash, b.budget, [...openings(b.owner, b.market, b.exist), swap, markIx()]);
}

/** The cascade an outcome of a resolved group needs before anything is paid on it: its index in the group. */
export type Cascade = Readonly<{ group: string; leg: number }> | null;

const cascadeOf = (market: MarketState, cascade: Cascade): TransactionInstruction[] => (cascade ? [resolveGroupLegIx(cascade.group, market.address, cascade.leg)] : []);

export function claimBytes(owner: string, market: MarketState, exist: OwnAccounts, blockhash: string, budget: Budget, cascade: Cascade = null): Uint8Array {
  const keys = marketKeys(market.address);
  const claim = claimWinningsIx({
    signer: owner,
    market: market.address,
    collateralMint: market.collateralMint,
    yesMint: keys.yesMint,
    noMint: keys.noMint,
    vault: keys.vault,
    userYes: ata(keys.yesMint, owner),
    userNo: ata(keys.noMint, owner),
    userCollateral: ata(market.collateralMint, owner),
  });
  return seal(owner, blockhash, budget, [...openings(owner, market, exist), ...cascadeOf(market, cascade), claim, markIx()]);
}

/* ------------------------------------------------------------------ the creator */

export type CreateBuild = Readonly<{
  creator: string;
  marketId: bigint;
  endTs: number;
  name: string;
  initialPriceBps: number;
  liquidity: bigint;
  collateralMint: string;
  /** The rule and the source the creation carries on chain; null — the creation carries none. */
  memo: string | null;
  blockhash: string;
  budget: Budget;
}>;

export function createBytes(b: CreateBuild): Uint8Array {
  const market = marketAddress(b.marketId);
  const keys = marketKeys(market);
  const init = initializeMarketIx(
    {
      authority: b.creator,
      market,
      collateralMint: b.collateralMint,
      yesMint: keys.yesMint,
      noMint: keys.noMint,
      vault: keys.vault,
      yesMetadata: metadataAddress(keys.yesMint),
      noMetadata: metadataAddress(keys.noMint),
    },
    b.marketId,
    b.endTs,
    b.name,
    b.initialPriceBps,
  );
  const deposit = depositLiquidityIx(
    { signer: b.creator, market, collateralMint: b.collateralMint, vault: keys.vault, userCollateral: ata(b.collateralMint, b.creator), lpPosition: lpPositionAddress(market, b.creator) },
    b.liquidity,
  );
  /* A creation that carries its rule is marked by it; one with none carries Ryntra's mark. */
  return seal(b.creator, b.blockhash, b.budget, [init, deposit, b.memo === null ? markIx() : memoIx(b.memo)]);
}

export function resolveBytes(creator: string, market: MarketState, side: "yes" | "no", blockhash: string, budget: Budget): Uint8Array {
  return seal(creator, blockhash, budget, [resolveMarketIx(creator, market.address, side), markIx()]);
}

/**
 * After the result: the creator's LP residuals minted to them (when any are pending — the program refuses an empty
 * claim), then their winning side paid out — Ryntra's liquidity back.
 */
export function collectBytes(creator: string, market: MarketState, exist: OwnAccounts, blockhash: string, budget: Budget, residuals = true, cascade: Cascade = null): Uint8Array {
  const keys = marketKeys(market.address);
  const residualsIx = claimLpResidualsIx({
    signer: creator,
    market: market.address,
    yesMint: keys.yesMint,
    noMint: keys.noMint,
    lpPosition: lpPositionAddress(market.address, creator),
    userYes: ata(keys.yesMint, creator),
    userNo: ata(keys.noMint, creator),
  });
  const claim = claimWinningsIx({
    signer: creator,
    market: market.address,
    collateralMint: market.collateralMint,
    yesMint: keys.yesMint,
    noMint: keys.noMint,
    vault: keys.vault,
    userYes: ata(keys.yesMint, creator),
    userNo: ata(keys.noMint, creator),
    userCollateral: ata(market.collateralMint, creator),
  });
  return seal(creator, blockhash, budget, [...openings(creator, market, exist), ...cascadeOf(market, cascade), ...(residuals ? [residualsIx] : []), claim, markIx()]);
}

/* ------------------------------------------------------------------ liquidity, and a pair redeemed */

function redeemOf(owner: string, market: MarketState, amount: bigint): TransactionInstruction {
  const keys = marketKeys(market.address);
  return redeemPairIx(
    {
      signer: owner,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: keys.yesMint,
      noMint: keys.noMint,
      vault: keys.vault,
      userYes: ata(keys.yesMint, owner),
      userNo: ata(keys.noMint, owner),
      userCollateral: ata(market.collateralMint, owner),
    },
    amount,
  );
}

/** Liquidity added to a market that trades: the signer's collateral into the vault, LP shares to the signer's position. */
export function addBytes(owner: string, market: MarketState, amount: bigint, blockhash: string, budget: Budget): Uint8Array {
  const keys = marketKeys(market.address);
  const deposit = depositLiquidityIx(
    { signer: owner, market: market.address, collateralMint: market.collateralMint, vault: keys.vault, userCollateral: ata(market.collateralMint, owner), lpPosition: lpPositionAddress(market.address, owner) },
    amount,
  );
  return seal(owner, blockhash, budget, [deposit, markIx()]);
}

/**
 * Liquidity withdrawn before the result: `shares` of the signer's position burned, its part of both reserves minted to
 * the signer as «Yes» and «No»; then `pairs` of them (0 — none) redeemed for collateral, one for one.
 */
export function withdrawBytes(owner: string, market: MarketState, shares: bigint, pairs: bigint, exist: OwnAccounts, blockhash: string, budget: Budget): Uint8Array {
  const keys = marketKeys(market.address);
  const withdraw = withdrawLiquidityIx(
    {
      signer: owner,
      market: market.address,
      collateralMint: market.collateralMint,
      yesMint: keys.yesMint,
      noMint: keys.noMint,
      lpPosition: lpPositionAddress(market.address, owner),
      userYes: ata(keys.yesMint, owner),
      userNo: ata(keys.noMint, owner),
    },
    shares,
  );
  return seal(owner, blockhash, budget, [...openings(owner, market, pairs > 0n ? exist : { ...exist, collateral: true }), withdraw, ...(pairs > 0n ? [redeemOf(owner, market, pairs)] : []), markIx()]);
}

/** What the accrual has released to the signer's LP position, minted to the signer; then `pairs` of it redeemed (0 — none). */
export function residualsBytes(owner: string, market: MarketState, pairs: bigint, exist: OwnAccounts, blockhash: string, budget: Budget): Uint8Array {
  const keys = marketKeys(market.address);
  const residuals = claimLpResidualsIx({
    signer: owner,
    market: market.address,
    yesMint: keys.yesMint,
    noMint: keys.noMint,
    lpPosition: lpPositionAddress(market.address, owner),
    userYes: ata(keys.yesMint, owner),
    userNo: ata(keys.noMint, owner),
  });
  return seal(owner, blockhash, budget, [...openings(owner, market, pairs > 0n ? exist : { ...exist, collateral: true }), residuals, ...(pairs > 0n ? [redeemOf(owner, market, pairs)] : []), markIx()]);
}

/** A pair redeemed: `amount` of «Yes» and of «No» burned, `amount` of collateral paid — at any time, with no price impact and no fee. */
export function redeemBytes(owner: string, market: MarketState, amount: bigint, exist: OwnAccounts, blockhash: string, budget: Budget): Uint8Array {
  return seal(owner, blockhash, budget, [...openings(owner, market, { collateral: exist.collateral, yes: true, no: true }), redeemOf(owner, market, amount), markIx()]);
}
