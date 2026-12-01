/**
 * A SOL pier from one coin in one approval: Meteora's Zap program (`zapvX9M3…Miz`, `@meteora-ag/zap-sdk`
 * 2.0.0) swaps the part of the SOL the pier's other coin needs and opens the DLMM position with both, in the order the
 * SDK writes — the wallet's token accounts and wrapped SOL, the swap, the Zap's ledger, the deposit, the ledger closed
 * and the SOL unwrapped. It is several transactions when it does not fit one; the wallet signs them together.
 *
 * The swap leg is the SDK's choice of the better of two: Jupiter's router (`GET /swap/v2/build`, multi-hop since
 * zap-sdk#33) or the pier's own pool. On Jupiter, Ryntra's fee rides the swap instruction itself — `platformFeeBps` paid
 * into the fee wallet's account (`lib/core/fee-policy.ts`, the `/build` lane), the same way every Ryntra swap carries it;
 * a swap inside the pool carries none. Nothing else of Ryntra's is added to the deposit.
 *
 * What the SDK does not check, this file and `zap-check.ts` do: the bytes are the wallet's own from the first
 * instruction to the last, the swap's floor stands against a reference price, and Zap Out never counts or spends an
 * account that is not the wallet's.
 *
 * «Take the rest» (`zap_rest`): a Zap whose later transaction did not land leaves the swap's coin and the wrapped SOL in
 * the wallet, and maybe the ledger. One more approval takes it back as SOL: the ledger closed back to the wallet, the
 * other coin the Zap brought — what the wallet holds above what it held before — swapped to SOL in the pier's own pool
 * through Zap Out, and the wrapped SOL unwrapped. Nothing the wallet held before the Zap is swapped.
 *
 * The pier's other coin may be of Token-2022 (a new pump.fun coin, a tokenised stock): the program and the
 * SDK take it, and so does this file. Its token program is the one its mint names, everywhere it is written — the
 * wallet's own account, the deposit, the swap, Zap Out; the wallet's account of it is counted at the size its mint asks,
 * not at 165 bytes. A coin that takes a fee on every transfer of it (`./coin.ts`) is counted exactly: what goes into the
 * position is what the swap brings less that fee, and the preview says so (`coinFee`, the `transfer_fee` notice). New
 * money asks the coin's own door first (`lib/earn-pools/coin-door.ts`): a program of the issuer's on every transfer, the
 * issuer's pause, the window of a step of its units — each refuses in the door's own words, before anything is built.
 * «Take the rest» never asks it: a way out is not held by what holds a way in. And where the coin itself cannot be
 * swapped back now — its issuer paused it, the pool gives nothing for it, the accounts its issuer's program asks for
 * would reach the wallet, or the swap does not stand at the Review — the rest is still taken: the ledger closed and the
 * wrapped SOL unwrapped, the coin left in the wallet where it is (`coinKept`), said in one line.
 *
 * The SDK and DLMM come in through `deps` (Next bundles one build, Node's tests load the CommonJS one); the server holds
 * no key that moves money — the only key a build signs with is the fresh position key, which holds nothing.
 */

import type { FeeRow } from "@ryntra/core/adapters";
import type DLMMClass from "@meteora-ag/dlmm";
import type { TokenReserve } from "@meteora-ag/dlmm";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  NATIVE_MINT,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import BN from "bn.js";

import { LIQUIDITY_SHAPES, LiquidityRefusal, SHAPE_TO_STRATEGY, type LiquidityNotice, type LiquidityShape, type LiquidityToken, type PositionRange, type RentCost, type UnsignedLiquidityTx } from "./contract.ts";
import { DLMM_PROGRAM, type DlmmSdk } from "./dlmm.ts";
import { coinFactsOfMint, coinHold } from "../../earn-pools/coin-door.ts";
import { afterFee, coinFeeOf, feeAtMost, isTokenProgram, ownAccountSpace, TOKEN_PROGRAM, type CoinFee } from "./coin.ts";
import { amountOf, assertBps, parseUnits, wholeUnits } from "./math.ts";
import { JUPITER_PROGRAM, ledgerOf, ownAccountOf, ZAP_PROGRAM, type ZapCheckContext } from "./zap-check.ts";

export { ZAP_PROGRAM };

/** The swap leg's own bound against its quote (Jupiter's route, or the pool's `min_amount_out`), basis points. */
export const ZAP_SWAP_SLIPPAGE_BPS = 50;
/** The most bins on each side a Zap opens: the widest one DLMM position holds (69 bins — the city's «Calm»). */
export const ZAP_MAX_HALF = 34;
/** The least SOL a Zap takes, lamports: below it the swap leg is dust. */
export const ZAP_MIN_LAMPORTS = 10_000_000n;
/** At most this many transactions for one approval. */
export const ZAP_MAX_TRANSACTIONS = 3;
/** Jupiter's routes are asked to stay within this many accounts, so the leg fits a transaction beside the wallet's plumbing. */
export const ZAP_MAX_ACCOUNTS = 40;
/** A preview's life before the relay refuses it; the bytes' own blockhash is the real bound. */
export const ZAP_PREVIEW_TTL_MS = 30_000;
/** The priority price each transaction sets, micro-lamports per unit: at most 0.014 SOL at the 1.4 M ceiling. */
export const ZAP_UNIT_PRICE = 10_000;

const PACKET_BYTES = 1_232;
const UNIT_CEILING = 1_400_000;
/*
 * The Memo program the pool's `swap2` names among its accounts — SPL Memo v2, the address DLMM's own SDK holds as
 * `MEMO_PROGRAM_ID`.
 */
const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const SOL = NATIVE_MINT.toBase58();

/** Ryntra's fee on a Jupiter leg: the rate and the fee wallet's account for the input mint (wrapped SOL). */
export type ZapFee = Readonly<{ bps: number; account: string; mint: string }>;

export type ZapInRequest = Readonly<{
  pool: string;
  owner: string;
  /** Lamports of SOL the wallet puts in. */
  amountIn: string;
  /** Bins each side of the active bin. */
  half: number;
  /** How the money spreads over those bins; even (`spot`) when not said. */
  shape?: LiquidityShape;
  /** How far the price may move before the deposit is refused, basis points. */
  slippageBps: number;
}>;

export type ZapRestRequest = Readonly<{
  pool: string;
  owner: string;
  /** The wallet's balance of the pier's other coin before the Zap, base units — the Zap's preview says it. */
  otherBefore: string;
}>;

/** Single-position Zap Out to SOL: withdraw + claim & close, then swap the newly withdrawn non-SOL coin to SOL. */
export type ZapOutRequest = Readonly<{
  pool: string;
  position: string;
  owner: string;
  /** How far the swap leg may slip, basis points. */
  slippageBps: number;
}>;

/** One-ticket range move: withdraw + close old position, rebalance in-pool if skewed, open a new position around price. */
export type RepositionRequest = Readonly<{
  pool: string;
  position: string;
  owner: string;
  /** Bins each side of the active bin for the new range. */
  half: number;
  /** Shape of the new range; even (`spot`) when not said. */
  shape?: LiquidityShape;
  /** How far the price may move before the open/swap is refused, basis points. */
  slippageBps: number;
}>;

/** The swap a Zap makes: the route, what goes in, what it should and at least will bring, and Ryntra's share of it. */
export type ZapLeg = Readonly<{
  route: "jupiter" | "pool" | "none";
  inMint: string;
  outMint: string;
  inAmount: string;
  expectedOut: string;
  /** The least the swap's own instruction accepts. */
  floor: string;
  /** Jupiter's route only: Ryntra's fee, taken from the input by the swap instruction. */
  fee: Readonly<{ bps: number; amount: string; mint: string; account: string }> | null;
  /** The route's venues as Jupiter labels them; the pool's own swap says «Meteora DLMM». */
  labels: readonly string[];
}>;

export type ZapPreview = Readonly<{
  action: "zap_in" | "zap_rest" | "zap_out" | "reposition";
  venue: "meteora-dlmm";
  pool: string;
  owner: string;
  tokenX: LiquidityToken;
  tokenY: LiquidityToken;
  /** zap_in: lamports of SOL taken from the wallet; zap_rest / zap_out / reposition: zero. */
  amountIn: string;
  swap: ZapLeg;
  /**
   * zap_in / reposition: what goes into the position after any swap — of a coin that takes a fee on transfer,
   * what is left after it.
   */
  deposit: Readonly<{ x: ReturnType<typeof amountOf>; y: ReturnType<typeof amountOf> }> | null;
  /** zap_out / reposition: expected principal + claimed fees withdrawn from the old position (after transfer fee). */
  withdrawn?: Readonly<{ x: ReturnType<typeof amountOf>; y: ReturnType<typeof amountOf> }> | null;
  /** zap_out: estimated total SOL lamports arriving (direct SOL withdrawn + swap expected out). */
  expectedSolOut?: string | null;
  /** zap_out: conservative minimum SOL lamports arriving (direct SOL withdrawn + swap floor). */
  minSolOut?: string | null;
  /**
   * The pier's other coin takes its own fee on every transfer (Token-2022): the rate in force, basis points,
   * the most one transfer pays (`maximum`, base units of the coin), and what it withholds from what this action moves
   * into the pool — the deposit as the swap's quote counts it (zap_in), or the coin swapped back (zap_rest). Null — the
   * coin takes none.
   */
  coinFee: Readonly<{ mint: string; bps: number; maximum: string; next: Readonly<{ bps: number; maximum: string }> | null; withheld: string }> | null;
  range: PositionRange | null;
  /** The wallet's balance of the other coin before this Zap: what «Take the rest» never touches. */
  otherBefore: string;
  /** zap_rest: wrapped SOL (lamports, its account's deposit included) that comes back as SOL. */
  unwrapLamports: string;
  /**
   * zap_rest: what of the coin the Zap brought stays in the wallet as it is, base units — the swap back was
   * not built (the coin is paused, the pool gives nothing for it now, or the swap did not stand at the Review); the SOL
   * and the ledger's deposit come back all the same. "0" — everything the Zap brought is swapped.
   */
  coinKept: string;
  /** Ryntra's row is there only when the Jupiter leg carries the fee. */
  fees: readonly FeeRow[];
  rent: readonly RentCost[];
  transactions: number;
  notices: readonly LiquidityNotice[];
  /** Y per one X at the pool's price the preview was made at. */
  price: string;
  at: number;
  expiresAt: number;
}>;

export type BuiltZap = Readonly<{
  preview: ZapPreview;
  transactions: readonly UnsignedLiquidityTx[];
  feePayer: string;
  validUntil: string;
  /** The new position (zap_in) or the pool (zap_rest). */
  position: string;
  lookupTables: readonly AddressLookupTableAccount[];
  /** What the Review holds every instruction to (`zap-check.ts`). */
  check: ZapCheckContext;
}>;

/** The pieces of `@meteora-ag/zap-sdk` 2.0.0 this venue uses. */
export type ZapSdk = Readonly<{
  Zap: typeof import("@meteora-ag/zap-sdk-v2").Zap;
  estimateDlmmDirectSwap: typeof import("@meteora-ag/zap-sdk-v2").estimateDlmmDirectSwap;
  createDlmmSwapPayload: typeof import("@meteora-ag/zap-sdk-v2").createDlmmSwapPayload;
  /** The accounts a Token-2022 coin's transfer hook asks for on a transfer of it; none for a coin without one. */
  getExtraAccountMetasForTransferHook: typeof import("@meteora-ag/zap-sdk-v2").getExtraAccountMetasForTransferHook;
  AMOUNT_IN_DLMM_OFFSET: number;
}>;

/** The pieces of `@meteora-ag/dlmm` beyond the venue's own (`DlmmSdk`). */
export type ZapDlmmSdk = DlmmSdk &
  Readonly<{
    getBinArraysRequiredByPositionRange: typeof import("@meteora-ag/dlmm").getBinArraysRequiredByPositionRange;
    deriveOracle: typeof import("@meteora-ag/dlmm").deriveOracle;
    deriveEventAuthority: typeof import("@meteora-ag/dlmm").deriveEventAuthority;
    deriveBinArrayBitmapExtension: typeof import("@meteora-ag/dlmm").deriveBinArrayBitmapExtension;
  }>;

export type ZapVenueDeps = Readonly<{
  connection: Connection;
  sdk: ZapSdk;
  dlmm: ZapDlmmSdk;
  /** Jupiter's keyed production endpoint; without it no Zap is built (the SDK would ask Jupiter without a key). */
  jupiter: Readonly<{ apiUrl: string; apiKey: string }> | null;
  newKeypair?: () => Keypair;
  now?: () => number;
}>;

export type ZapVenue = Readonly<{
  program: string;
  /** Build a Zap into a new position of the pier: `fee` is Ryntra's on a Jupiter leg, or null for none. */
  buildIn: (request: ZapInRequest, fee: ZapFee | null) => Promise<BuiltZap>;
  /**
   * Build «Take the rest» after a Zap that landed only in part. `keepCoin` — without the swap back: the ledger and the
   * wrapped SOL only, the coin left in the wallet (the Review asks for it when the swap does not stand).
   */
  buildRest: (request: ZapRestRequest, options?: Readonly<{ keepCoin?: boolean }>) => Promise<BuiltZap>;
  /** Build a single-position Zap Out to SOL: withdraw + claim & close, then swap the newly withdrawn non-SOL coin to SOL. */
  buildOut: (request: ZapOutRequest) => Promise<BuiltZap>;
  /** Build a one-ticket range move: withdraw + close old position, rebalance in-pool if skewed, open a new position around price. */
  buildReposition: (request: RepositionRequest) => Promise<BuiltZap>;
}>;

type Dlmm = InstanceType<typeof DLMMClass>;

const COMPUTE_BUDGET_ID = ComputeBudgetProgram.programId.toBase58();

function key(value: string, field: string): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new LiquidityRefusal("BAD_REQUEST", `${field} is not a Solana address.`);
  }
}

/** A token account's amount from its raw data (offset 64), or zero for an account not opened. */
function heldUnits(data: Uint8Array | null | undefined): bigint {
  return data && data.length >= 72 ? Buffer.from(data.subarray(64, 72)).readBigUInt64LE(0) : 0n;
}

/** Strip compute-budget instructions emitted by SDK helpers before applying our own transaction budget. */
function stripBudget(instructions: readonly TransactionInstruction[]): TransactionInstruction[] {
  return instructions.filter((ix) => ix.programId.toBase58() !== COMPUTE_BUDGET_ID);
}

/** Compute units an instruction is given: the Zap's deposit is about 460 k (the SDK's own measure), a route up to 400 k. */
function unitsOf(instruction: TransactionInstruction): number {
  const program = instruction.programId.toBase58();
  if (program === ZAP_PROGRAM) return instruction.keys.length > 12 ? 600_000 : 30_000;
  if (program === JUPITER_PROGRAM) return 400_000;
  if (program === DLMM_PROGRAM) return 200_000;
  return 30_000;
}

const budgetFor = (instructions: readonly TransactionInstruction[]): TransactionInstruction[] => [
  ComputeBudgetProgram.setComputeUnitLimit({ units: Math.min(UNIT_CEILING, Math.max(200_000, instructions.reduce((sum, ix) => sum + unitsOf(ix), 0))) }),
  ComputeBudgetProgram.setComputeUnitPrice({ microLamports: ZAP_UNIT_PRICE }),
];

function compileGroup(group: readonly TransactionInstruction[], payer: PublicKey, blockhash: string, tables: readonly AddressLookupTableAccount[]): VersionedTransaction {
  const message = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: [...budgetFor(group), ...group] });
  return new VersionedTransaction(tables.length > 0 ? message.compileToV0Message([...tables]) : message.compileToLegacyMessage());
}

/**
 * The instructions, in their order, packed into as few transactions as fit Solana's packet: each with its
 * own compute budget, reading lookup tables when present (v0) or compiled as legacy when none are needed.
 */
export function packZap(
  instructions: readonly TransactionInstruction[],
  payer: PublicKey,
  blockhash: string,
  tables: readonly AddressLookupTableAccount[],
): TransactionInstruction[][] {
  const compile = (group: readonly TransactionInstruction[]) => compileGroup(group, payer, blockhash, tables);
  const fits = (group: readonly TransactionInstruction[]): boolean => {
    try {
      return compile(group).serialize().length <= PACKET_BYTES;
    } catch {
      return false;
    }
  };
  const groups: TransactionInstruction[][] = [];
  let current: TransactionInstruction[] = [];
  for (const instruction of instructions) {
    if (fits([...current, instruction])) {
      current.push(instruction);
      continue;
    }
    if (current.length === 0) throw new LiquidityRefusal("ZAP_NO_ROUTE", "One step of the Zap does not fit a transaction.");
    groups.push(current);
    current = [instruction];
    if (!fits(current)) throw new LiquidityRefusal("ZAP_NO_ROUTE", "One step of the Zap does not fit a transaction.");
  }
  if (current.length) groups.push(current);
  if (groups.length > ZAP_MAX_TRANSACTIONS) throw new LiquidityRefusal("ZAP_NO_ROUTE", "The Zap needs more transactions than one approval takes.");
  return groups;
}

export function createZapVenue(deps: ZapVenueDeps): ZapVenue {
  const { connection, sdk } = deps;
  const now = deps.now ?? Date.now;
  const newKeypair = deps.newKeypair ?? (() => Keypair.generate());
  const program = deps.dlmm.createProgram(connection, { cluster: "mainnet-beta" });

  const zapFor = () => {
    if (!deps.jupiter) throw new LiquidityRefusal("ZAP_NO_ROUTE", "Jupiter's keyed endpoint is not configured; no Zap is built.");
    return new sdk.Zap(connection, { jupiterApiUrl: deps.jupiter.apiUrl, jupiterApiKey: deps.jupiter.apiKey });
  };

  const open = async (pool: PublicKey): Promise<Dlmm> => {
    try {
      return await deps.dlmm.DLMM.create(connection, pool, { cluster: "mainnet-beta" });
    } catch (error) {
      const info = await connection.getAccountInfo(pool, "confirmed");
      if (!info || info.owner.toBase58() !== DLMM_PROGRAM) throw new LiquidityRefusal("POOL_NOT_FOUND", "No DLMM pool at the address.");
      throw error;
    }
  };

  const priceOf = (dlmm: Dlmm, x: LiquidityToken, y: LiquidityToken): string =>
    deps.dlmm.getPriceOfBinByBinId(dlmm.lbPair.activeId, dlmm.lbPair.binStep).mul(10 ** (x.decimals - y.decimals)).toSignificantDigits(10).toFixed();

  /** Any DLMM pool's two sides, with their token programs and active Token-2022 transfer fees. */
  const pairOf = (dlmm: Dlmm) => {
    const x: LiquidityToken = { mint: dlmm.tokenX.publicKey.toBase58(), decimals: dlmm.tokenX.mint.decimals, program: dlmm.tokenX.owner.toBase58() };
    const y: LiquidityToken = { mint: dlmm.tokenY.publicKey.toBase58(), decimals: dlmm.tokenY.mint.decimals, program: dlmm.tokenY.owner.toBase58() };
    if (!isTokenProgram(x.program) || !isTokenProgram(y.program)) throw new LiquidityRefusal("WRONG_POOL", "A coin of the pool is kept by a program that is not a token program.");
    const epoch = dlmm.clock.epoch.toNumber();
    const feeX: CoinFee | null = coinFeeOf(dlmm.tokenX.mint, dlmm.tokenX.owner, epoch);
    const feeY: CoinFee | null = coinFeeOf(dlmm.tokenY.mint, dlmm.tokenY.owner, epoch);
    const solSide: "x" | "y" | null = x.mint === SOL && y.mint !== SOL ? "x" : y.mint === SOL && x.mint !== SOL ? "y" : null;
    return { x, y, solSide, feeX, feeY, price: priceOf(dlmm, x, y) };
  };

  /**
   * The pier's sides: one of them SOL (wrapped, of the classic program), the other its coin — of the classic program or
   * of Token-2022, whichever its mint names. `reserve` is the other coin as the SDK read it, its mint
   * unpacked; `fee` — what that coin takes from a transfer of it in the epoch the chain is in, or null.
   */
  const pierOf = (dlmm: Dlmm) => {
    const pair = pairOf(dlmm);
    if (!pair.solSide) throw new LiquidityRefusal("WRONG_POOL", "A Zap from SOL needs a pool of SOL and one other coin.");
    const other = pair.solSide === "x" ? pair.y : pair.x;
    const reserve: TokenReserve = pair.solSide === "x" ? dlmm.tokenY : dlmm.tokenX;
    const fee = pair.solSide === "x" ? pair.feeY : pair.feeX;
    return { x: pair.x, y: pair.y, solSide: pair.solSide, other, reserve, fee, price: pair.price };
  };

  /** New money only: the pool takes liquidity, and each Token-2022 coin's own door lets it in. */
  const admitPairNew = (dlmm: Dlmm, pair: ReturnType<typeof pairOf>): void => {
    if (dlmm.lbPair.status !== 0) throw new LiquidityRefusal("POOL_DISABLED", "The pool does not take liquidity now.");
    const mints = [
      ...(pair.x.program !== TOKEN_PROGRAM ? [coinFactsOfMint(dlmm.tokenX.mint)] : []),
      ...(pair.y.program !== TOKEN_PROGRAM ? [coinFactsOfMint(dlmm.tokenY.mint)] : []),
    ];
    if (mints.length === 0) return;
    const held = coinHold(mints, now());
    if (held) throw new LiquidityRefusal(held.code, held.message);
  };

  /** New money only: the pool takes liquidity, and the coin's own door lets it in — its issuer's hook, pause or step refuse in the door's words. */
  const admitNew = (dlmm: Dlmm, pier: ReturnType<typeof pierOf>): void => {
    if (dlmm.lbPair.status !== 0) throw new LiquidityRefusal("POOL_DISABLED", "The pool does not take liquidity now.");
    if (pier.other.program === TOKEN_PROGRAM) return;
    const held = coinHold([coinFactsOfMint(pier.reserve.mint)], now());
    if (held) throw new LiquidityRefusal(held.code, held.message);
  };

  /** Verify ownership, pool membership, unlocked state, and owner-only fee destination on an existing DLMM position. */
  const ownedPosition = async (positionAddress: string, poolAddress: string, ownerAddress: string) => {
    const positionKey = key(positionAddress, "position");
    const poolKey = key(poolAddress, "pool");
    const owner = key(ownerAddress, "owner");
    const [info, clockInfo] = await connection.getMultipleAccountsInfo([positionKey, SYSVAR_CLOCK_PUBKEY], "confirmed");
    if (!info || info.owner.toBase58() !== DLMM_PROGRAM) throw new LiquidityRefusal("POSITION_NOT_FOUND", "No DLMM position at the address.");
    const wrapped = deps.dlmm.wrapPosition(program, positionKey, info);
    if (!wrapped.owner().equals(owner)) throw new LiquidityRefusal("NOT_OWNER", "The wallet does not own this position.");
    if (!wrapped.lbPair().equals(poolKey)) throw new LiquidityRefusal("WRONG_POOL", "The position belongs to another pool.");
    const dlmm = await open(poolKey);
    const lbPosition = await dlmm.getPosition(positionKey);
    let locked = true;
    if (clockInfo) {
      const clock = deps.dlmm.ClockLayout.decode(clockInfo.data) as { slot: BN; unixTimestamp: BN };
      const point = dlmm.lbPair.activationType === 0 ? clock.slot : clock.unixTimestamp;
      locked = wrapped.lockReleasePoint().gt(point);
    }
    if (locked) throw new LiquidityRefusal("POSITION_LOCKED", "The position is locked until its release point.");
    const feeOwner = wrapped.feeOwner();
    if (!feeOwner.equals(PublicKey.default) && !feeOwner.equals(owner)) {
      throw new LiquidityRefusal("FEES_GO_ELSEWHERE", "Closing claims the fees, and this position pays them to another wallet.");
    }
    const data = lbPosition.positionData;
    const totalX = wholeUnits(data.totalXAmount);
    const totalY = wholeUnits(data.totalYAmount);
    const feeX = wholeUnits(data.feeX);
    const feeY = wholeUnits(data.feeY);
    const noShares = wrapped.liquidityShares().every((share) => share.isZero());
    return { positionKey, poolKey, owner, dlmm, lbPosition, data, totalX, totalY, feeX, feeY, noShares, rentLamports: info.lamports };
  };

  /** The deposit of the wallet's own account of a coin, lamports: by the size the coin's mint asks of an account. */
  const accountRent = async (reserve: TokenReserve): Promise<string> => String(await connection.getMinimumBalanceForRentExemption(ownAccountSpace(reserve.mint, reserve.owner), "confirmed"));

  const rentOf = async (account: "positionV2" | "binArray", count = 1): Promise<string> =>
    (BigInt(await connection.getMinimumBalanceForRentExemption(program.account[account].size, "confirmed")) * BigInt(count)).toString();

  const expiry = () => {
    const at = now();
    return { at, expiresAt: at + ZAP_PREVIEW_TTL_MS };
  };

  /** Seal pre-grouped instruction batches, compiling as legacy when no lookup table is actually read. */
  const sealGroups = async (
    groups: readonly (readonly TransactionInstruction[])[],
    owner: PublicKey,
    tables: readonly AddressLookupTableAccount[],
    fresh: Keypair | null,
    maxGroups = ZAP_MAX_TRANSACTIONS,
  ) => {
    if (groups.length === 0 || groups.length > maxGroups) throw new LiquidityRefusal("ZAP_NO_ROUTE", "The Zap needs more transactions than one approval takes.");
    const latest = await connection.getLatestBlockhash("confirmed");
    const encode = (activeTables: readonly AddressLookupTableAccount[]) =>
      groups.map((group): UnsignedLiquidityTx => {
        const tx = compileGroup(group, owner, latest.blockhash, activeTables);
        const bytes = tx.serialize();
        if (bytes.length > PACKET_BYTES) throw new LiquidityRefusal("ZAP_NO_ROUTE", "One step of the Zap does not fit a transaction.");
        const mine = fresh && group.some((ix) => ix.keys.some((meta) => meta.isSigner && meta.pubkey.equals(fresh.publicKey))) ? fresh : null;
        if (mine) tx.sign([mine]);
        return { wireBase64: Buffer.from(tx.serialize()).toString("base64"), presigned: mine ? [mine.publicKey.toBase58()] : [] };
      });
    let transactions = encode(tables);
    /* Only the tables a transaction actually reads are named in the ticket; if none are read, seal as legacy. */
    const used = new Set<string>();
    for (const tx of transactions) {
      const msg = VersionedTransaction.deserialize(Buffer.from(tx.wireBase64, "base64")).message;
      for (const lookup of msg.addressTableLookups) used.add(lookup.accountKey.toBase58());
    }
    if (tables.length > 0 && used.size === 0) transactions = encode([]);
    return { transactions, validUntil: String(latest.lastValidBlockHeight), lookupTables: tables.filter((table) => used.has(table.key.toBase58())) };
  };

  /** Pack, sign with the fresh key where it is named, and hand back the wallet's bytes with their blockhash's life. */
  const seal = async (instructions: readonly TransactionInstruction[], owner: PublicKey, tables: readonly AddressLookupTableAccount[], fresh: Keypair | null) => {
    const latest = await connection.getLatestBlockhash("confirmed");
    const groups = packZap(instructions, owner, latest.blockhash, tables);
    return sealGroups(groups, owner, tables, fresh);
  };

  /**
   * Quote and build an in-pool DLMM `swap2` wrapped in Zap Out (`percentage` of balance delta above `preBalance`,
   * capped at `maxSwapAmount`). Returns `null` when the pool cannot quote the swap or a transfer hook reaches the wallet.
   */
  const buildPoolZapOut = async (args: Readonly<{
    zap: InstanceType<ZapSdk["Zap"]>;
    dlmm: Dlmm;
    poolKey: PublicKey;
    owner: PublicKey;
    pair: ReturnType<typeof pairOf>;
    inSide: "x" | "y";
    amountIn: bigint;
    preBalance: bigint;
    percentage: number;
    maxSwapAmount: bigint;
    slippageBps: number;
  }>): Promise<Readonly<{ ix: TransactionInstruction; expectedOut: bigint; floor: bigint }> | null> => {
    const { zap, dlmm, poolKey, owner, pair, inSide, amountIn, preBalance, percentage, maxSwapAmount, slippageBps } = args;
    const swapForY = inSide === "x";
    const inToken = swapForY ? pair.x : pair.y;
    const outToken = swapForY ? pair.y : pair.x;
    const inReserve = swapForY ? dlmm.tokenX : dlmm.tokenY;
    const outReserve = swapForY ? dlmm.tokenY : dlmm.tokenX;
    if (inToken.program !== TOKEN_PROGRAM && coinFactsOfMint(inReserve.mint).paused) return null;
    if (outToken.program !== TOKEN_PROGRAM && coinFactsOfMint(outReserve.mint).paused) return null;
    const binArrays = await dlmm.getBinArrayForSwap(swapForY, 4);
    let quote: ReturnType<Dlmm["swapQuote"]> | null = null;
    try {
      quote = dlmm.swapQuote(new BN(amountIn.toString()), swapForY, new BN(slippageBps), binArrays);
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY") throw error;
    }
    const minOut = quote ? BigInt(quote.minOutAmount.toString()) : 0n;
    if (!quote || minOut <= 0n) return null;

    const ownerStr = owner.toBase58();
    const inAccount = new PublicKey(ownAccountOf(ownerStr, inToken.mint, inToken.program));
    const outAccount = new PublicKey(ownAccountOf(ownerStr, outToken.mint, outToken.program));
    const own = new Set([ownerStr, inAccount.toBase58(), outAccount.toBase58()]);
    const meta = (pubkey: PublicKey, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });

    const readHook = async (reserve: TokenReserve, tok: LiquidityToken): Promise<ReturnType<typeof meta>[] | null> => {
      if (tok.program === TOKEN_PROGRAM) return [];
      try {
        return await sdk.getExtraAccountMetasForTransferHook(connection, reserve.publicKey);
      } catch (error) {
        if (!(error instanceof Error) || !(/^Token/u.test(error.name) || /Missing required account/u.test(error.message))) throw error;
        return null;
      }
    };
    const hookX = await readHook(dlmm.tokenX, pair.x);
    const hookY = await readHook(dlmm.tokenY, pair.y);
    if (hookX === null || hookY === null) return null;
    const hooks = [...hookX, ...hookY];
    if (hooks.some((entry) => entry.isSigner || own.has(entry.pubkey.toBase58()))) return null;

    const slices = [
      ...(hookX.length ? [{ accountsType: { transferHookX: {} }, length: hookX.length }] : []),
      ...(hookY.length ? [{ accountsType: { transferHookY: {} }, length: hookY.length }] : []),
    ];
    const [bitmap] = deps.dlmm.deriveBinArrayBitmapExtension(poolKey, new PublicKey(DLMM_PROGRAM));
    const [bitmapInfo] = await connection.getMultipleAccountsInfo([bitmap], "confirmed");
    const [oracle] = deps.dlmm.deriveOracle(poolKey, new PublicKey(DLMM_PROGRAM));
    const [eventAuthority] = deps.dlmm.deriveEventAuthority(new PublicKey(DLMM_PROGRAM));
    const dlmmProgram = new PublicKey(DLMM_PROGRAM);
    const remaining = [
      meta(poolKey, true),
      meta(bitmapInfo ? bitmap : dlmmProgram, Boolean(bitmapInfo)),
      meta(dlmm.lbPair.reserveX, true),
      meta(dlmm.lbPair.reserveY, true),
      meta(inAccount, true),
      meta(outAccount, true),
      meta(dlmm.lbPair.tokenXMint, false),
      meta(dlmm.lbPair.tokenYMint, false),
      meta(oracle, true),
      meta(dlmmProgram, false),
      meta(owner, false, true),
      meta(dlmm.tokenX.owner, false),
      meta(dlmm.tokenY.owner, false),
      meta(new PublicKey(MEMO_PROGRAM), false),
      meta(eventAuthority, false),
      meta(dlmmProgram, false),
      ...hooks,
      ...binArrays.map((entry) => meta(entry.publicKey, true)),
    ];
    const payload = sdk.createDlmmSwapPayload(new BN(amountIn.toString()), new BN(minOut.toString()), { slices });
    const ix = await zap.zapProgram.methods
      .zapOut({
        percentage,
        offsetAmountIn: sdk.AMOUNT_IN_DLMM_OFFSET,
        preUserTokenBalance: new BN(preBalance.toString()),
        maxSwapAmount: new BN(maxSwapAmount.toString()),
        payloadData: payload,
      })
      .accountsPartial({ userTokenInAccount: inAccount, ammProgram: dlmmProgram })
      .remainingAccounts(remaining)
      .instruction();
    return { ix, expectedOut: BigInt(quote.outAmount.toString()), floor: minOut };
  };

  return {
    program: ZAP_PROGRAM,

    async buildIn(request, fee) {
      const owner = key(request.owner, "owner");
      const poolKey = key(request.pool, "pool");
      const amountIn = parseUnits(request.amountIn, "amountIn");
      if (amountIn < ZAP_MIN_LAMPORTS) throw new LiquidityRefusal("AMOUNT_ZERO", "Too little SOL for a Zap.");
      if (!Number.isInteger(request.half) || request.half < 0 || request.half > ZAP_MAX_HALF) throw new LiquidityRefusal("RANGE_TOO_WIDE", "A Zap opens at most 69 bins.");
      assertBps(request.slippageBps, "slippageBps", 1, 1_000);
      const shape = request.shape ?? "spot";
      if (!LIQUIDITY_SHAPES.includes(shape)) throw new LiquidityRefusal("BAD_REQUEST", "The shape is not one the engine builds.");
      const strategy = SHAPE_TO_STRATEGY[shape];
      if (fee && (!Number.isInteger(fee.bps) || fee.bps < 1 || fee.bps > 100 || fee.mint !== SOL)) throw new LiquidityRefusal("BAD_REQUEST", "Ryntra's fee on a Zap is a rate of the table, in SOL.");
      const zap = zapFor();
      const dlmm = await open(poolKey);
      const pier = pierOf(dlmm);
      admitNew(dlmm, pier);
      const activeId = dlmm.lbPair.activeId;
      const binStep = dlmm.lbPair.binStep;
      const lower = activeId - request.half;
      const upper = activeId + request.half;

      const queryOptions: Record<string, string | number | boolean> = { maxAccounts: ZAP_MAX_ACCOUNTS };
      if (fee) Object.assign(queryOptions, { platformFeeBps: fee.bps, feeAccount: fee.account });
      const estimate = await sdk
        .estimateDlmmDirectSwap({
          user: owner,
          amountIn: new BN(amountIn.toString()),
          inputTokenMint: NATIVE_MINT,
          lbPair: poolKey,
          connection,
          swapSlippageBps: ZAP_SWAP_SLIPPAGE_BPS,
          minDeltaId: -request.half,
          maxDeltaId: request.half,
          strategy,
          jupiterQuoteOptions: queryOptions,
          config: { jupiterApiUrl: deps.jupiter!.apiUrl, jupiterApiKey: deps.jupiter!.apiKey },
        })
        .catch((error: unknown) => {
          throw new LiquidityRefusal("ZAP_NO_ROUTE", `No swap for the Zap: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
        });
      const result = estimate.result;
      const quote = result.quote;
      const swapType = result.swapType;
      const route: ZapLeg["route"] = swapType === 2 || !quote ? "none" : quote.route === 0 ? "jupiter" : "pool";
      const inAmount = route === "none" ? 0n : BigInt(result.swapAmount.toString());
      const expectedOut = route === "none" ? 0n : BigInt(result.expectedOutput.toString());
      let floor = expectedOut;
      let labels: string[] = route === "pool" ? ["Meteora DLMM"] : [];
      if (route === "jupiter" && quote && quote.route === 0) {
        const jq = quote.originalQuote as { outAmount: string; otherAmountThreshold: string; slippageBps: number; routePlan?: { swapInfo?: { label?: unknown } }[] };
        const fromSlippage = (BigInt(jq.outAmount) * BigInt(10_000 - jq.slippageBps)) / 10_000n;
        const stated = BigInt(jq.otherAmountThreshold);
        floor = stated < fromSlippage ? stated : fromSlippage;
        labels = (jq.routePlan ?? []).map((step) => (typeof step.swapInfo?.label === "string" ? step.swapInfo.label.slice(0, 48) : "?")).slice(0, 4);
      }
      /* A coin whose own fee takes all the swap would bring: nothing would reach the position — said as that, before anything is built. */
      if (pier.fee && route !== "none" && expectedOut <= 0n) throw new LiquidityRefusal("COIN_FEE", "The coin's own fee on a transfer leaves nothing to put into the position. Nothing was built.");
      /* The SOL side buys the other coin: SOL → other is the only direction a Zap from SOL swaps. */
      if (route !== "none" && (swapType === 0) !== (pier.solSide === "x")) throw new LiquidityRefusal("ZAP_NO_ROUTE", "The swap does not buy the pier's other coin.");
      const charged = route === "jupiter" && fee ? fee : null;

      const params = await zap
        .getZapInDlmmDirectParams({
          user: owner,
          lbPair: poolKey,
          inputTokenMint: NATIVE_MINT,
          amountIn: new BN(amountIn.toString()),
          maxActiveBinSlippage: Math.max(1, Math.ceil(request.slippageBps / binStep)),
          minDeltaId: -request.half,
          maxDeltaId: request.half,
          strategy,
          favorXInActiveId: false,
          swapSlippageBps: ZAP_SWAP_SLIPPAGE_BPS,
          maxTransferAmountExtendPercentage: 2,
          directSwapEstimate: result,
        })
        .catch((error: unknown) => {
          throw new LiquidityRefusal("ZAP_NO_ROUTE", `The Zap could not be built: ${error instanceof Error ? error.message.slice(0, 120) : "unknown"}`);
        });
      if (params.activeId !== activeId) throw new LiquidityRefusal("PREVIEW_EXPIRED", "The price moved while the Zap was built.");
      const fresh = newKeypair();
      const built = await zap.buildZapInDlmmTransaction({ ...params, position: fresh.publicKey });

      /* The bins the position covers need their arrays on chain; the ones missing are opened on the wallet's rent. */
      const required = deps.dlmm.getBinArraysRequiredByPositionRange(poolKey, new BN(lower), new BN(upper), new PublicKey(DLMM_PROGRAM));
      const infos = await connection.getMultipleAccountsInfo(required.map((entry) => entry.key), "confirmed");
      const missing = required.filter((_, index) => !infos[index]);
      const initBins = missing.length ? await dlmm.initializeBinArrays(missing.map((entry) => entry.index), owner) : [];
      const otherAccount = ownAccountOf(request.owner, pier.other.mint, pier.other.program);
      const [otherInfo] = await connection.getMultipleAccountsInfo([new PublicKey(otherAccount)], "confirmed");

      const rent: RentCost[] = [{ what: "position", direction: "pay", lamports: await rentOf("positionV2"), refundable: true }];
      if (missing.length) rent.push({ what: "bin_arrays", direction: "pay", lamports: await rentOf("binArray", missing.length), refundable: false });
      /* The wallet's account of the other coin, opened on its rent when it has none: a Token-2022 coin's is larger than 165 bytes. */
      if (!otherInfo) rent.push({ what: "token_account", direction: "pay", lamports: await accountRent(pier.reserve), refundable: true });

      const sealed = await seal([...initBins, ...built.instructions], owner, built.addressLookupTableAccounts, fresh);
      /*
       * What the swap leaves in the wallet goes into the pool; of a coin that takes a fee on transfer, the pool is credited
       * what is left after it — the coin's own count, by its mint (`./coin.ts`). A fee that leaves nothing is refused here.
       */
      const sentX = BigInt(result.postSwapX.toString());
      const sentY = BigInt(result.postSwapY.toString());
      const sentOther = pier.solSide === "x" ? sentY : sentX;
      const withheld = feeAtMost(sentOther, pier.fee);
      if (pier.fee && sentOther > 0n && afterFee(sentOther, pier.fee) === 0n) throw new LiquidityRefusal("COIN_FEE", "The coin's own fee on a transfer leaves nothing to put into the position. Nothing was built.");
      const postX = pier.solSide === "x" ? sentX : sentX - withheld;
      const postY = pier.solSide === "x" ? sentY - withheld : sentY;
      const preview: ZapPreview = {
        action: "zap_in",
        venue: "meteora-dlmm",
        pool: request.pool,
        owner: request.owner,
        tokenX: pier.x,
        tokenY: pier.y,
        amountIn: amountIn.toString(),
        swap: {
          route,
          inMint: SOL,
          outMint: pier.other.mint,
          inAmount: inAmount.toString(),
          expectedOut: expectedOut.toString(),
          floor: floor.toString(),
          fee: charged ? { bps: charged.bps, amount: ((inAmount * BigInt(charged.bps)) / 10_000n).toString(), mint: SOL, account: charged.account } : null,
          labels,
        },
        deposit: { x: amountOf(pier.x, postX), y: amountOf(pier.y, postY) },
        coinFee: pier.fee ? { ...pier.fee, withheld: withheld.toString() } : null,
        range: {
          kind: "bins",
          lowerBin: lower,
          upperBin: upper,
          lowerPrice: deps.dlmm.getPriceOfBinByBinId(lower, binStep).mul(10 ** (pier.x.decimals - pier.y.decimals)).toSignificantDigits(10).toFixed(),
          upperPrice: deps.dlmm.getPriceOfBinByBinId(upper, binStep).mul(10 ** (pier.x.decimals - pier.y.decimals)).toSignificantDigits(10).toFixed(),
        },
        otherBefore: heldUnits(otherInfo?.data).toString(),
        unwrapLamports: "0",
        coinKept: "0",
        fees: charged ? [{ who: "ryntra", applies_to: "swap", bps: charged.bps }] : [],
        rent,
        transactions: sealed.transactions.length,
        notices: pier.fee ? ["transfer_fee"] : [],
        price: pier.price,
        ...expiry(),
      };
      return {
        preview,
        transactions: sealed.transactions,
        feePayer: request.owner,
        validUntil: sealed.validUntil,
        position: fresh.publicKey.toBase58(),
        lookupTables: sealed.lookupTables,
        check: {
          owner: request.owner,
          pool: request.pool,
          mintX: pier.x.mint,
          mintY: pier.y.mint,
          programX: pier.x.program,
          programY: pier.y.program,
          action: "zap_in",
          position: fresh.publicKey.toBase58(),
          fee: charged ? { bps: charged.bps, account: charged.account } : null,
          swap: route === "none" ? null : { maxIn: inAmount, floor },
        },
      };
    },

    async buildRest(request, options = {}) {
      const owner = key(request.owner, "owner");
      const poolKey = key(request.pool, "pool");
      const before = parseUnits(request.otherBefore, "otherBefore");
      const zap = new sdk.Zap(connection);
      const dlmm = await open(poolKey);
      const pier = pierOf(dlmm);
      const otherAccount = new PublicKey(ownAccountOf(request.owner, pier.other.mint, pier.other.program));
      const wsolAccount = new PublicKey(ownAccountOf(request.owner, SOL, TOKEN_PROGRAM));
      const ledger = new PublicKey(ledgerOf(request.owner));
      const [otherInfo, wsolRead, ledgerInfo] = await connection.getMultipleAccountsInfo([otherAccount, wsolAccount, ledger], "confirmed");
      /* The wallet's wrapped SOL only where it is a token account: lamports somebody sent to that address are not one to close. */
      const wsolInfo = wsolRead && wsolRead.owner.toBase58() === TOKEN_PROGRAM ? wsolRead : null;
      const held = heldUnits(otherInfo?.data);
      const extra = held > before ? held - before : 0n;

      const instructions: TransactionInstruction[] = [];
      const rent: RentCost[] = [];
      if (ledgerInfo && ledgerInfo.owner.toBase58() === ZAP_PROGRAM) {
        instructions.push(await zap.zapProgram.methods.closeLedgerAccount().accountsPartial({ ledger, owner, rentReceiver: owner }).instruction());
        rent.push({ what: "ledger", direction: "return", lamports: String(ledgerInfo.lamports), refundable: true });
      }
      let swap: ZapLeg = { route: "none", inMint: pier.other.mint, outMint: SOL, inAmount: "0", expectedOut: "0", floor: "0", fee: null, labels: [] };
      /*
       * The swap back, where it can be made: not asked to be left out, the coin not paused by its issuer (every transfer
       * of it would fail), the pool quoting something for it, and the accounts its issuer's program asks for on a
       * transfer never the wallet's own nor a signer. Where it cannot, the coin stays in the wallet and the rest —
       * the ledger, the wrapped SOL — is taken all the same: nothing of the SOL waits on the coin.
       */
      const swapForY = pier.solSide === "y";
      const meta = (pubkey: PublicKey, isWritable: boolean, isSigner = false) => ({ pubkey, isSigner, isWritable });
      let leg: Readonly<{ minOut: bigint; expectedOut: bigint; binArrays: Awaited<ReturnType<Dlmm["getBinArrayForSwap"]>>; hookAccounts: ReturnType<typeof meta>[] }> | null = null;
      if (extra > 0n && !options.keepCoin && !(pier.other.program !== TOKEN_PROGRAM && coinFactsOfMint(pier.reserve.mint).paused)) {
        /* The bins the swap walks are a read of the chain: a node that did not answer is a failure, not «the coin stays». */
        const binArrays = await dlmm.getBinArrayForSwap(swapForY, 4);
        let quote: ReturnType<Dlmm["swapQuote"]> | null = null;
        try {
          quote = dlmm.swapQuote(new BN(extra.toString()), swapForY, new BN(ZAP_SWAP_SLIPPAGE_BPS), binArrays);
        } catch (error) {
          /* The pool cannot quote the coin back — nothing on its bins that way, or a fee that takes all of it (the SDK's own name for it): the coin stays. */
          if (!(error instanceof Error) || error.name !== "SWAP_QUOTE_INSUFFICIENT_LIQUIDITY") throw error;
        }
        const minOut = quote ? BigInt(quote.minOutAmount.toString()) : 0n;
        if (quote && minOut > 0n) {
          /* Where its issuer's program runs on a transfer of it, the accounts that program asks for ride along — the SDK's own read of them. */
          let hookAccounts: ReturnType<typeof meta>[] | null = [];
          if (pier.other.program !== TOKEN_PROGRAM) {
            try {
              hookAccounts = await sdk.getExtraAccountMetasForTransferHook(connection, pier.reserve.publicKey);
            } catch (error) {
              /* A list of accounts that cannot be resolved for this transfer (the token library's own errors) is the coin's, not the node's: the coin stays. */
              if (!(error instanceof Error) || !(/^Token/u.test(error.name) || /Missing required account/u.test(error.message))) throw error;
              hookAccounts = null;
            }
          }
          const own = new Set([request.owner, otherAccount.toBase58(), wsolAccount.toBase58()]);
          const reaches = hookAccounts === null || hookAccounts.some((entry) => entry.isSigner || own.has(entry.pubkey.toBase58()));
          if (!reaches && hookAccounts) leg = { minOut, expectedOut: BigInt(quote.outAmount.toString()), binArrays, hookAccounts };
        }
      }
      if (leg) {
        /* The other coin back to SOL in the pier's own pool, through Zap Out: it swaps what the account holds above `before`, at most `extra`. */
        const { minOut, binArrays, hookAccounts } = leg;
        const [bitmap] = deps.dlmm.deriveBinArrayBitmapExtension(poolKey, new PublicKey(DLMM_PROGRAM));
        const [bitmapInfo] = await connection.getMultipleAccountsInfo([bitmap], "confirmed");
        const [oracle] = deps.dlmm.deriveOracle(poolKey, new PublicKey(DLMM_PROGRAM));
        const [eventAuthority] = deps.dlmm.deriveEventAuthority(new PublicKey(DLMM_PROGRAM));
        const dlmmProgram = new PublicKey(DLMM_PROGRAM);
        /* The hook's accounts are named to the pool as the hook's of the coin's side. */
        const slices = hookAccounts.length ? [{ accountsType: pier.solSide === "x" ? { transferHookY: {} } : { transferHookX: {} }, length: hookAccounts.length }] : [];
        /* swap2's own accounts, in its order — built here: the SDK's helper reads the bin arrays for X → Y only. Each coin under its own token program. */
        const remaining = [
          meta(poolKey, true),
          meta(bitmapInfo ? bitmap : dlmmProgram, Boolean(bitmapInfo)),
          meta(dlmm.lbPair.reserveX, true),
          meta(dlmm.lbPair.reserveY, true),
          meta(otherAccount, true),
          meta(wsolAccount, true),
          meta(dlmm.lbPair.tokenXMint, false),
          meta(dlmm.lbPair.tokenYMint, false),
          meta(oracle, true),
          meta(dlmmProgram, false),
          meta(owner, false, true),
          meta(dlmm.tokenX.owner, false),
          meta(dlmm.tokenY.owner, false),
          meta(new PublicKey(MEMO_PROGRAM), false),
          meta(eventAuthority, false),
          meta(dlmmProgram, false),
          ...hookAccounts,
          ...binArrays.map((entry) => meta(entry.publicKey, true)),
        ];
        const payload = sdk.createDlmmSwapPayload(new BN(extra.toString()), new BN(minOut.toString()), { slices });
        instructions.push(createAssociatedTokenAccountIdempotentInstruction(owner, wsolAccount, owner, NATIVE_MINT));
        instructions.push(
          await zap.zapProgram.methods
            .zapOut({ percentage: 100, offsetAmountIn: sdk.AMOUNT_IN_DLMM_OFFSET, preUserTokenBalance: new BN(before.toString()), maxSwapAmount: new BN(extra.toString()), payloadData: payload })
            .accountsPartial({ userTokenInAccount: otherAccount, ammProgram: dlmmProgram })
            .remainingAccounts(remaining)
            .instruction(),
        );
        swap = { route: "pool", inMint: pier.other.mint, outMint: SOL, inAmount: extra.toString(), expectedOut: leg.expectedOut.toString(), floor: minOut.toString(), fee: null, labels: ["Meteora DLMM"] };
      }
      const swapped = leg ? extra : 0n;
      const kept = extra - swapped;
      if (wsolInfo || leg) instructions.push(createCloseAccountInstruction(wsolAccount, owner, owner));
      /* Only the coin is left, and it cannot be swapped back now: there is nothing else to take. */
      if (instructions.length === 0) throw kept > 0n ? new LiquidityRefusal("ZAP_NO_ROUTE", "The pool gives nothing back for the rest now.") : new LiquidityRefusal("NOTHING_TO_WITHDRAW", "Nothing of the Zap is left in the wallet.");

      const sealed = await seal(instructions, owner, [], null);
      const preview: ZapPreview = {
        action: "zap_rest",
        venue: "meteora-dlmm",
        pool: request.pool,
        owner: request.owner,
        tokenX: pier.x,
        tokenY: pier.y,
        amountIn: "0",
        swap,
        deposit: null,
        /* The coin's fee on its way back into the pool: the pool's own quote above already counts it. */
        coinFee: pier.fee && swapped > 0n ? { ...pier.fee, withheld: feeAtMost(swapped, pier.fee).toString() } : null,
        range: null,
        otherBefore: before.toString(),
        unwrapLamports: String(wsolInfo?.lamports ?? 0),
        coinKept: kept.toString(),
        fees: [],
        rent,
        transactions: sealed.transactions.length,
        notices: pier.fee && swapped > 0n ? ["transfer_fee"] : [],
        price: pier.price,
        ...expiry(),
      };
      return {
        preview,
        transactions: sealed.transactions,
        feePayer: request.owner,
        validUntil: sealed.validUntil,
        position: request.pool,
        lookupTables: sealed.lookupTables,
        check: {
          owner: request.owner,
          pool: request.pool,
          mintX: pier.x.mint,
          mintY: pier.y.mint,
          programX: pier.x.program,
          programY: pier.y.program,
          action: "zap_rest",
          position: null,
          fee: null,
          swap: swapped > 0n ? { maxIn: swapped, floor: BigInt(swap.floor) } : null,
        },
      };
    },

    async buildOut(request) {
      assertBps(request.slippageBps, "slippageBps", 1, 1_000);
      const held = await ownedPosition(request.position, request.pool, request.owner);
      const { dlmm, owner, poolKey, positionKey, data } = held;
      const pair = pairOf(dlmm);
      const pier = pierOf(dlmm);
      if (held.totalX === 0n && held.totalY === 0n && held.feeX === 0n && held.feeY === 0n) {
        throw new LiquidityRefusal("NOTHING_TO_WITHDRAW", "The position holds nothing to withdraw.");
      }

      const rawX = held.totalX + held.feeX;
      const rawY = held.totalY + held.feeY;
      const arrivedX = afterFee(rawX, pair.feeX);
      const arrivedY = afterFee(rawY, pair.feeY);
      const solArrived = pier.solSide === "x" ? arrivedX : arrivedY;
      const otherArrived = pier.solSide === "x" ? arrivedY : arrivedX;

      const exitTxs = held.noShares
        ? [
            ...(held.feeX > 0n || held.feeY > 0n ? await dlmm.claimSwapFee({ owner, position: held.lbPosition }) : []),
            await dlmm.closePositionIfEmpty({ owner, position: held.lbPosition }),
          ]
        : await dlmm.removeLiquidity({
            user: owner,
            position: positionKey,
            fromBinId: data.lowerBinId,
            toBinId: data.upperBinId,
            bps: new BN(10_000),
            shouldClaimAndClose: true,
          });
      if (exitTxs.length === 0) throw new LiquidityRefusal("NOTHING_TO_WITHDRAW", "No bin of the position holds liquidity.");

      const groups: TransactionInstruction[][] = exitTxs.map((tx) => stripBudget(tx.instructions)).filter((group) => group.length > 0);
      const otherAccount = new PublicKey(ownAccountOf(request.owner, pier.other.mint, pier.other.program));
      const wsolAccount = new PublicKey(ownAccountOf(request.owner, SOL, TOKEN_PROGRAM));
      const [otherInfo] = await connection.getMultipleAccountsInfo([otherAccount], "confirmed");
      const otherBefore = heldUnits(otherInfo?.data);

      let swap: ZapLeg = { route: "none", inMint: pier.other.mint, outMint: SOL, inAmount: "0", expectedOut: "0", floor: "0", fee: null, labels: [] };
      if (otherArrived > 0n) {
        const zap = new sdk.Zap(connection);
        const leg = await buildPoolZapOut({
          zap,
          dlmm,
          poolKey,
          owner,
          pair,
          inSide: pier.solSide === "x" ? "y" : "x",
          amountIn: otherArrived,
          preBalance: otherBefore,
          percentage: 100,
          maxSwapAmount: otherArrived,
          slippageBps: Math.max(ZAP_SWAP_SLIPPAGE_BPS, request.slippageBps),
        });
        if (!leg) throw new LiquidityRefusal("ZAP_NO_ROUTE", "The pool cannot swap this coin to SOL now; withdraw both coins instead.");
        groups.push([
          createAssociatedTokenAccountIdempotentInstruction(owner, wsolAccount, owner, NATIVE_MINT),
          leg.ix,
          createCloseAccountInstruction(wsolAccount, owner, owner),
        ]);
        swap = {
          route: "pool",
          inMint: pier.other.mint,
          outMint: SOL,
          inAmount: otherArrived.toString(),
          expectedOut: leg.expectedOut.toString(),
          floor: leg.floor.toString(),
          fee: null,
          labels: ["Meteora DLMM"],
        };
      }

      const sealed = await sealGroups(groups, owner, [], null, 8);
      const expectedSolOut = solArrived + BigInt(swap.expectedOut);
      const minSolOut = solArrived + BigInt(swap.floor);
      const notices: LiquidityNotice[] = [];
      if (pair.feeX || pair.feeY) notices.push("transfer_fee");
      const preview: ZapPreview = {
        action: "zap_out",
        venue: "meteora-dlmm",
        pool: request.pool,
        owner: request.owner,
        tokenX: pier.x,
        tokenY: pier.y,
        amountIn: "0",
        swap,
        deposit: null,
        withdrawn: { x: amountOf(pier.x, arrivedX), y: amountOf(pier.y, arrivedY) },
        expectedSolOut: expectedSolOut.toString(),
        minSolOut: minSolOut.toString(),
        coinFee: pier.fee && otherArrived > 0n ? { ...pier.fee, withheld: feeAtMost(otherArrived, pier.fee).toString() } : null,
        range: null,
        otherBefore: otherBefore.toString(),
        unwrapLamports: "0",
        coinKept: "0",
        fees: [],
        rent: [{ what: "position", direction: "return", lamports: String(held.rentLamports), refundable: true }],
        transactions: sealed.transactions.length,
        notices,
        price: pier.price,
        ...expiry(),
      };
      return {
        preview,
        transactions: sealed.transactions,
        feePayer: request.owner,
        validUntil: sealed.validUntil,
        position: request.position,
        lookupTables: sealed.lookupTables,
        check: {
          owner: request.owner,
          pool: request.pool,
          mintX: pier.x.mint,
          mintY: pier.y.mint,
          programX: pier.x.program,
          programY: pier.y.program,
          action: "zap_out",
          position: null,
          oldPosition: request.position,
          fee: null,
          swap: swap.route !== "none" ? { maxIn: otherArrived, floor: BigInt(swap.floor) } : null,
        },
      };
    },

    async buildReposition(request) {
      if (!Number.isInteger(request.half) || request.half < 0 || request.half > ZAP_MAX_HALF) {
        throw new LiquidityRefusal("RANGE_TOO_WIDE", "A range move opens at most 69 bins.");
      }
      assertBps(request.slippageBps, "slippageBps", 1, 1_000);
      const shape = request.shape ?? "spot";
      if (!LIQUIDITY_SHAPES.includes(shape)) throw new LiquidityRefusal("BAD_REQUEST", "The shape is not one the engine builds.");
      const held = await ownedPosition(request.position, request.pool, request.owner);
      const { dlmm, owner, poolKey, positionKey, data } = held;
      const pair = pairOf(dlmm);
      admitPairNew(dlmm, pair);
      if (held.totalX === 0n && held.totalY === 0n) {
        throw new LiquidityRefusal("NOTHING_TO_WITHDRAW", "The position holds nothing to move.");
      }

      const activeId = dlmm.lbPair.activeId;
      const binStep = dlmm.lbPair.binStep;
      const lower = activeId - request.half;
      const upper = activeId + request.half;
      const availX = afterFee(held.totalX + held.feeX, pair.feeX);
      const availY = afterFee(held.totalY + held.feeY, pair.feeY);
      if (availX === 0n && availY === 0n) throw new LiquidityRefusal("NOTHING_TO_WITHDRAW", "The position holds nothing after transfer fees.");

      const exitTxs = await dlmm.removeLiquidity({
        user: owner,
        position: positionKey,
        fromBinId: data.lowerBinId,
        toBinId: data.upperBinId,
        bps: new BN(10_000),
        shouldClaimAndClose: true,
      });
      if (exitTxs.length === 0) throw new LiquidityRefusal("NOTHING_TO_WITHDRAW", "No bin of the position holds liquidity.");
      const groups: TransactionInstruction[][] = exitTxs.map((tx) => stripBudget(tx.instructions)).filter((group) => group.length > 0);

      /* Check value balance around the active bin; if skewed > 65/35 (e.g. out-of-range), rebalance in-pool via Zap Out. */
      const priceNum = Number(pair.price);
      const valX = Number.isFinite(priceNum) && priceNum > 0 ? (Number(availX) / 10 ** pair.x.decimals) * priceNum : 0;
      const valY = Number(availY) / 10 ** pair.y.decimals;
      const totalVal = valX + valY;
      let swapSide: "x" | "y" | null = null;
      let swapAmount = 0n;
      if (request.half > 0 && totalVal > 0 && Number.isFinite(totalVal)) {
        const shareX = valX / totalVal;
        if (shareX > 0.65 && availX > 1n) {
          const excess = Math.floor(Number(availX) * ((shareX - 0.5) / shareX));
          if (excess > 0) {
            swapSide = "x";
            swapAmount = BigInt(excess);
          }
        } else if (shareX < 0.35 && availY > 1n) {
          const shareY = 1 - shareX;
          const excess = Math.floor(Number(availY) * ((shareY - 0.5) / shareY));
          if (excess > 0) {
            swapSide = "y";
            swapAmount = BigInt(excess);
          }
        }
      }

      let openX = availX;
      let openY = availY;
      let swap: ZapLeg = { route: "none", inMint: pair.x.mint, outMint: pair.y.mint, inAmount: "0", expectedOut: "0", floor: "0", fee: null, labels: [] };
      let swapCoinFee: ZapPreview["coinFee"] = null;
      if (swapSide && swapAmount > 0n) {
        const inToken = swapSide === "x" ? pair.x : pair.y;
        const outToken = swapSide === "x" ? pair.y : pair.x;
        const inAccount = new PublicKey(ownAccountOf(request.owner, inToken.mint, inToken.program));
        const outAccount = new PublicKey(ownAccountOf(request.owner, outToken.mint, outToken.program));
        const [inInfo] = await connection.getMultipleAccountsInfo([inAccount], "confirmed");
        const inBefore = heldUnits(inInfo?.data);
        const isInSol = inToken.mint === SOL;
        const isOutSol = outToken.mint === SOL;
        const availHeavy = swapSide === "x" ? availX : availY;
        const percentage = isInSol ? 100 : Math.max(1, Math.min(100, Math.round((Number(swapAmount) / Number(availHeavy)) * 100)));
        const zap = new sdk.Zap(connection);
        const leg = await buildPoolZapOut({
          zap,
          dlmm,
          poolKey,
          owner,
          pair,
          inSide: swapSide,
          amountIn: swapAmount,
          preBalance: inBefore,
          percentage,
          maxSwapAmount: swapAmount,
          slippageBps: Math.max(ZAP_SWAP_SLIPPAGE_BPS, request.slippageBps),
        });
        if (leg) {
          const swapGroup: TransactionInstruction[] = [];
          if (isInSol) {
            swapGroup.push(
              createAssociatedTokenAccountIdempotentInstruction(owner, inAccount, owner, NATIVE_MINT),
              SystemProgram.transfer({ fromPubkey: owner, toPubkey: inAccount, lamports: swapAmount }),
              createSyncNativeInstruction(inAccount),
            );
          }
          swapGroup.push(
            createAssociatedTokenAccountIdempotentInstruction(owner, outAccount, owner, new PublicKey(outToken.mint), new PublicKey(outToken.program)),
            leg.ix,
          );
          if (isInSol) swapGroup.push(createCloseAccountInstruction(inAccount, owner, owner));
          if (isOutSol) swapGroup.push(createCloseAccountInstruction(outAccount, owner, owner));
          groups.push(swapGroup);
          swap = {
            route: "pool",
            inMint: inToken.mint,
            outMint: outToken.mint,
            inAmount: swapAmount.toString(),
            expectedOut: leg.expectedOut.toString(),
            floor: leg.floor.toString(),
            fee: null,
            labels: ["Meteora DLMM"],
          };
          const inFee = swapSide === "x" ? pair.feeX : pair.feeY;
          if (inFee) swapCoinFee = { ...inFee, withheld: feeAtMost(swapAmount, inFee).toString() };
          if (swapSide === "x") {
            openX = availX - swapAmount;
            openY = availY + afterFee(leg.floor, pair.feeY);
          } else {
            openX = availX + afterFee(leg.floor, pair.feeX);
            openY = availY - swapAmount;
          }
        }
      }

      const required = deps.dlmm.getBinArraysRequiredByPositionRange(poolKey, new BN(lower), new BN(upper), new PublicKey(DLMM_PROGRAM));
      const infos = await connection.getMultipleAccountsInfo(required.map((entry) => entry.key), "confirmed");
      const missing = required.filter((_, index) => !infos[index]);
      const initBins = missing.length ? await dlmm.initializeBinArrays(missing.map((entry) => entry.index), owner) : [];

      const fresh = newKeypair();
      const slippage = Math.max(request.slippageBps, 1) / 100;
      const openTx = await dlmm.initializePositionAndAddLiquidityByStrategy({
        positionPubKey: fresh.publicKey,
        totalXAmount: new BN(openX.toString()),
        totalYAmount: new BN(openY.toString()),
        strategy: { minBinId: lower, maxBinId: upper, strategyType: SHAPE_TO_STRATEGY[shape] },
        user: owner,
        slippage,
      });
      const openIxs = stripBudget(openTx.instructions);
      const probeBlockhash = PublicKey.default.toBase58();
      if (initBins.length > 0) {
        const combined = [...initBins, ...openIxs];
        let fitsTogether = false;
        try {
          fitsTogether = compileGroup(combined, owner, probeBlockhash, []).serialize().length <= PACKET_BYTES;
        } catch {
          fitsTogether = false;
        }
        if (fitsTogether) groups.push(combined);
        else groups.push(initBins, openIxs);
      } else {
        groups.push(openIxs);
      }

      const sealed = await sealGroups(groups, owner, [], fresh, 8);
      const rent: RentCost[] = [
        { what: "position", direction: "return", lamports: String(held.rentLamports), refundable: true },
        { what: "position", direction: "pay", lamports: await rentOf("positionV2"), refundable: true },
      ];
      if (missing.length) rent.push({ what: "bin_arrays", direction: "pay", lamports: await rentOf("binArray", missing.length), refundable: false });

      const notices: LiquidityNotice[] = [];
      if (pair.feeX || pair.feeY) notices.push("transfer_fee");
      const preview: ZapPreview = {
        action: "reposition",
        venue: "meteora-dlmm",
        pool: request.pool,
        owner: request.owner,
        tokenX: pair.x,
        tokenY: pair.y,
        amountIn: "0",
        swap,
        deposit: { x: amountOf(pair.x, afterFee(openX, pair.feeX)), y: amountOf(pair.y, afterFee(openY, pair.feeY)) },
        withdrawn: { x: amountOf(pair.x, availX), y: amountOf(pair.y, availY) },
        coinFee: swapCoinFee,
        range: {
          kind: "bins",
          lowerBin: lower,
          upperBin: upper,
          lowerPrice: deps.dlmm.getPriceOfBinByBinId(lower, binStep).mul(10 ** (pair.x.decimals - pair.y.decimals)).toSignificantDigits(10).toFixed(),
          upperPrice: deps.dlmm.getPriceOfBinByBinId(upper, binStep).mul(10 ** (pair.x.decimals - pair.y.decimals)).toSignificantDigits(10).toFixed(),
        },
        otherBefore: "0",
        unwrapLamports: "0",
        coinKept: "0",
        fees: [],
        rent,
        transactions: sealed.transactions.length,
        notices,
        price: pair.price,
        ...expiry(),
      };
      return {
        preview,
        transactions: sealed.transactions,
        feePayer: request.owner,
        validUntil: sealed.validUntil,
        position: fresh.publicKey.toBase58(),
        lookupTables: sealed.lookupTables,
        check: {
          owner: request.owner,
          pool: request.pool,
          mintX: pair.x.mint,
          mintY: pair.y.mint,
          programX: pair.x.program,
          programY: pair.y.program,
          action: "reposition",
          position: fresh.publicKey.toBase58(),
          oldPosition: request.position,
          fee: null,
          swap: swap.route !== "none" ? { maxIn: BigInt(swap.inAmount), floor: BigInt(swap.floor) } : null,
        },
      };
    },
  };
}
