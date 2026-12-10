/**
 * «Create a pool»: a new DAMM v2 pool (Meteora `cpamdpZC…sGG`) of any two coins the program takes, a coin
 * launched anywhere included, with the person's own first position in it.
 *
 * The pool is Meteora's customizable pool — one for a pair, its address from the two mints — on one curve over every
 * price, starting at the price the person's two amounts make (so many of the first coin for so many of the second); its
 * fee is the person's, any the program takes (0.01 % … 99 %). The first position is an NFT in the person's wallet, never
 * locked: it comes out like any other. Nothing of Ryntra's is in the pool or the transaction.
 *
 * The program's own rules are the only rules here: two different mints, Token or Token-2022, no native SOL under
 * Token-2022, no transfer hook without the program's badge — each refused in the program's words, before a wallet is
 * asked. A pair that already has its customizable pool is pointed at it (`POOL_EXISTS`, the address in the detail): a
 * position is then added there.
 *
 * Pure of the server: the connection and the fresh key are given. The actions seal the bytes (`./actions.ts`).
 */

import {
  ActivationType,
  BaseFeeMode,
  CollectFeeMode,
  CP_AMM_PROGRAM_ID,
  CpAmm,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  Rounding,
  calculateTransferFeeIncludedAmount,
  deriveCustomizablePoolAddress,
  derivePositionAddress,
  getAmountAFromLiquidityDelta,
  getAmountBFromLiquidityDelta,
  getBaseFeeParams,
  getPriceFromSqrtPrice,
  unwrapSOLInstruction,
} from "@meteora-ag/cp-amm-sdk";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getTransferFeeConfig, getTransferHook, unpackMint, type Mint } from "@solana/spl-token";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, type Connection } from "@solana/web3.js";
import BN from "bn.js";

import type { Amount } from "@ryntra/core/adapters";

import { LiquidityRefusal, type LiquidityNotice, type LiquidityToken, type RentCost, type UnsignedLiquidityTx } from "./contract.ts";
import { feeFits } from "./create-fee.ts";
import { POSITION_ACCOUNT_SIZES } from "./damm-v2.ts";
import { amountOf, parseUnits } from "./math.ts";

export const DAMM_CREATE_PROGRAM = CP_AMM_PROGRAM_ID.toBase58();
export const CREATE_PREVIEW_TTL_MS = 30_000;
/** The accounts a new pool opens and keeps — the pool (1112 bytes, the program's `pool`) and its two vaults (165 each, a Token-2022 vault a little more). */
/** The compute a new pool's one transaction asks for: the launch's own DAMM v2 pools take 400 000. */
export const CREATE_COMPUTE_UNITS = 400_000;
export const POOL_ACCOUNT_SIZES = Object.freeze({ pool: 1112, vault: 165 });

export type CreatePoolRequest = Readonly<{
  owner: string;
  /** The first coin and its amount, base units; the pool's price is so many of the second for one of the first. */
  mintA: string;
  amountA: string;
  mintB: string;
  amountB: string;
  feeBps: number;
}>;

export type CreatePoolPreview = Readonly<{
  action: "create";
  venue: "meteora-damm2";
  pool: string;
  request: CreatePoolRequest;
  /** What goes in: the program's own sums for the liquidity, rounded up, with a coin's own transfer fee — never more than typed. */
  deposit: Readonly<{ x: Amount; y: Amount }>;
  /** The start price: units of B for one A, decimal string. */
  price: string;
  feeBps: number;
  rent: readonly RentCost[];
  notices: readonly LiquidityNotice[];
  transactions: 1;
  at: number;
  expiresAt: number;
}>;

export type BuiltCreate = Readonly<{
  preview: CreatePoolPreview;
  transactions: readonly UnsignedLiquidityTx[];
  feePayer: string;
  validUntil: string;
  position: string;
}>;

export type CreateVenue = Readonly<{
  program: string;
  previewCreate(request: CreatePoolRequest): Promise<CreatePoolPreview>;
  buildCreate(preview: CreatePoolPreview): Promise<BuiltCreate>;
}>;

export type CreateVenueDeps = Readonly<{ connection: Connection; newKeypair?: () => Keypair; now?: () => number }>;

function key(value: string, field: string): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new LiquidityRefusal("BAD_REQUEST", `${field} is not a Solana address.`);
  }
}

/** One base fee for the pool's whole life, the person's: a time scheduler with no periods is a flat fee. */
export function flatPoolFees(feeBps: number) {
  if (!feeFits(feeBps)) throw new LiquidityRefusal("BAD_REQUEST", "The fee is not one the program takes.");
  return {
    baseFee: getBaseFeeParams({ baseFeeMode: BaseFeeMode.FeeTimeSchedulerLinear, feeTimeSchedulerParam: { startingFeeBps: feeBps, endingFeeBps: feeBps, numberOfPeriod: 0, totalDuration: 0 } }),
    compoundingFeeBps: 0,
    padding: 0,
    dynamicFee: null,
  };
}

type MintFacts = Readonly<{ token: LiquidityToken; key: PublicKey; programKey: PublicKey; mint: Mint }>;

export function createDammPoolVenue(deps: CreateVenueDeps): CreateVenue {
  const { connection } = deps;
  const now = deps.now ?? Date.now;
  const newKeypair = deps.newKeypair ?? (() => Keypair.generate());
  const cpAmm = new CpAmm(connection);

  /** Both mints, read in one call: their program, decimals and extensions — a mint that is not one is refused. */
  const mintsOf = async (a: PublicKey, b: PublicKey): Promise<readonly [MintFacts, MintFacts]> => {
    const infos = await connection.getMultipleAccountsInfo([a, b], "confirmed");
    const one = (address: PublicKey, info: (typeof infos)[number]): MintFacts => {
      if (!info) throw new LiquidityRefusal("POOL_NOT_FOUND", "A coin of the pair is not on the chain.");
      const programKey = info.owner;
      if (!programKey.equals(TOKEN_PROGRAM_ID) && !programKey.equals(TOKEN_2022_PROGRAM_ID)) throw new LiquidityRefusal("BAD_REQUEST", "A coin of the pair is not a token mint.");
      let mint: Mint;
      try {
        mint = unpackMint(address, info, programKey);
      } catch {
        throw new LiquidityRefusal("BAD_REQUEST", "A coin of the pair is not a token mint.");
      }
      return { key: address, programKey, mint, token: { mint: address.toBase58(), decimals: mint.decimals, program: programKey.toBase58() } };
    };
    return [one(a, infos[0] ?? null), one(b, infos[1] ?? null)];
  };

  const rentOf = async (size: number): Promise<bigint> => BigInt(await connection.getMinimumBalanceForRentExemption(size, "confirmed"));

  const plan = async (request: CreatePoolRequest) => {
    const owner = key(request.owner, "owner");
    const a = key(request.mintA, "mintA");
    const b = key(request.mintB, "mintB");
    if (a.equals(b)) throw new LiquidityRefusal("BAD_REQUEST", "A pool is made of two different coins.");
    if (!feeFits(request.feeBps)) throw new LiquidityRefusal("BAD_REQUEST", "The fee is not one the program takes.");
    const amountA = parseUnits(request.amountA, "amountA");
    const amountB = parseUnits(request.amountB, "amountB");
    if (amountA === 0n || amountB === 0n) throw new LiquidityRefusal("AMOUNT_ZERO", "A new pool starts with both coins: their ratio is its price.");
    const [x, y] = await mintsOf(a, b);
    for (const side of [x, y]) {
      if (side.key.equals(NATIVE_MINT) && side.programKey.equals(TOKEN_2022_PROGRAM_ID)) throw new LiquidityRefusal("BAD_REQUEST", "The program takes SOL under the Token program only.");
      /* A transfer hook runs a program of its issuer's on every transfer: the pool's program takes such a coin only with its badge. */
      const hook = side.programKey.equals(TOKEN_2022_PROGRAM_ID) ? getTransferHook(side.mint) : null;
      if (hook && !hook.programId.equals(PublicKey.default)) throw new LiquidityRefusal("COIN_HOOK", "A coin of the pair runs its issuer's program on every transfer; the pool's program does not take it here.");
    }
    const pool = deriveCustomizablePoolAddress(a, b);
    const existing = await connection.getAccountInfo(pool, "confirmed");
    if (existing) throw new LiquidityRefusal("POOL_EXISTS", pool.toBase58());
    /*
     * A coin of Token-2022 that takes its own fee on every transfer: the program pulls the vault's sum *and* that fee
     * from the wallet, so the liquidity is counted from what reaches the vault — the typed amount less the coin's fee —
     * as the engine's own DAMM v2 add counts it (`damm-v2.ts`). Counted from the typed amount, «Max» would ask the
     * wallet for more than it holds.
     */
    const feeOf = (side: MintFacts) => side.programKey.equals(TOKEN_2022_PROGRAM_ID) && getTransferFeeConfig(side.mint) !== null;
    const epoch = feeOf(x) || feeOf(y) ? (await connection.getEpochInfo("confirmed")).epoch : null;
    const infoA = epoch !== null && feeOf(x) ? { mint: x.mint, currentEpoch: epoch } : undefined;
    const infoB = epoch !== null && feeOf(y) ? { mint: y.mint, currentEpoch: epoch } : undefined;
    const prepared = cpAmm.preparePoolCreationParams({
      tokenAAmount: new BN(amountA.toString()),
      tokenBAmount: new BN(amountB.toString()),
      minSqrtPrice: MIN_SQRT_PRICE,
      maxSqrtPrice: MAX_SQRT_PRICE,
      collectFeeMode: CollectFeeMode.BothToken,
      ...(infoA ? { tokenAInfo: infoA } : {}),
      ...(infoB ? { tokenBInfo: infoB } : {}),
    });
    if (prepared.liquidityDelta.isZero()) throw new LiquidityRefusal("AMOUNT_ZERO", "The amounts make no liquidity.");
    const needA = BigInt(getAmountAFromLiquidityDelta(prepared.initSqrtPrice, MAX_SQRT_PRICE, prepared.liquidityDelta, Rounding.Up, CollectFeeMode.BothToken).toString());
    const needB = BigInt(getAmountBFromLiquidityDelta(MIN_SQRT_PRICE, prepared.initSqrtPrice, prepared.liquidityDelta, Rounding.Up, CollectFeeMode.BothToken).toString());
    /* What leaves the wallet: the vault's sum, and the coin's own fee on top of it where it takes one. */
    const outOf = (need: bigint, info: typeof infoA): bigint => (info ? BigInt(calculateTransferFeeIncludedAmount(new BN(need.toString()), info.mint, info.currentEpoch).amount.toString()) : need);
    const outA = outOf(needA, infoA);
    const outB = outOf(needB, infoB);
    const deposit = { x: outA < amountA ? outA : amountA, y: outB < amountB ? outB : amountB };
    const notices: LiquidityNotice[] = [];
    if (infoA || infoB) notices.push("transfer_fee");
    const [positionRent, poolRent, vaultRent] = await Promise.all([
      Promise.all([POSITION_ACCOUNT_SIZES.position, POSITION_ACCOUNT_SIZES.nftMint, POSITION_ACCOUNT_SIZES.nftAccount].map(rentOf)).then((parts) => parts.reduce((sum, part) => sum + part, 0n)),
      rentOf(POOL_ACCOUNT_SIZES.pool),
      rentOf(POOL_ACCOUNT_SIZES.vault),
    ]);
    const rent: RentCost[] = [
      { what: "position", direction: "pay", lamports: positionRent.toString(), refundable: true },
      { what: "pool", direction: "pay", lamports: (poolRent + 2n * vaultRent).toString(), refundable: false },
    ];
    const at = now();
    const preview: CreatePoolPreview = {
      action: "create",
      venue: "meteora-damm2",
      pool: pool.toBase58(),
      request,
      deposit: { x: amountOf(x.token, deposit.x), y: amountOf(y.token, deposit.y) },
      price: getPriceFromSqrtPrice(prepared.initSqrtPrice, x.token.decimals, y.token.decimals).toSignificantDigits(10).toFixed(),
      feeBps: request.feeBps,
      rent,
      notices,
      transactions: 1,
      at,
      expiresAt: at + CREATE_PREVIEW_TTL_MS,
    };
    return { preview, owner, x, y, prepared, amountA, amountB };
  };

  return {
    program: DAMM_CREATE_PROGRAM,

    async previewCreate(request) {
      return (await plan(request)).preview;
    },

    async buildCreate(given) {
      if (now() > given.expiresAt) throw new LiquidityRefusal("PREVIEW_EXPIRED", "The preview is older than its window; preview again.");
      const fresh = await plan(given.request);
      const { owner, x, y, prepared, amountA, amountB } = fresh;
      const nft = newKeypair();
      const built = await cpAmm.createCustomPool({
        payer: owner,
        creator: owner,
        positionNft: nft.publicKey,
        tokenAMint: x.key,
        tokenBMint: y.key,
        tokenAAmount: new BN(amountA.toString()),
        tokenBAmount: new BN(amountB.toString()),
        sqrtMinPrice: MIN_SQRT_PRICE,
        sqrtMaxPrice: MAX_SQRT_PRICE,
        liquidityDelta: prepared.liquidityDelta,
        initSqrtPrice: prepared.initSqrtPrice,
        poolFees: flatPoolFees(given.request.feeBps),
        hasAlphaVault: false,
        activationType: ActivationType.Timestamp,
        collectFeeMode: CollectFeeMode.BothToken,
        activationPoint: null,
        tokenAProgram: x.programKey,
        tokenBProgram: y.programKey,
        isLockLiquidity: false,
      });
      /* A new pool opens its vaults and the position's NFT in one call: room for it, as the launch's own pools take (no priority fee). */
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: CREATE_COMPUTE_UNITS }), ...built.tx.instructions);
      /* What SOL was wrapped and not taken comes back: the wallet's own wrapped-SOL account is closed to the wallet. */
      if (x.key.equals(NATIVE_MINT) || y.key.equals(NATIVE_MINT)) {
        const close = await unwrapSOLInstruction(owner);
        if (close) tx.add(close);
      }
      const latest = await connection.getLatestBlockhash("confirmed");
      tx.feePayer = owner;
      tx.recentBlockhash = latest.blockhash;
      tx.lastValidBlockHeight = latest.lastValidBlockHeight;
      tx.partialSign(nft);
      return {
        preview: fresh.preview,
        transactions: [{ wireBase64: Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64"), presigned: [nft.publicKey.toBase58()] }],
        feePayer: owner.toBase58(),
        validUntil: String(latest.lastValidBlockHeight),
        position: derivePositionAddress(nft.publicKey).toBase58(),
      };
    },
  };
}
