/**
 * A position from a goal, paid in one of the pool's coins alone, in **one** transaction: Meteora's Zap
 * program (release 0.3.0, `zap_in_dlmm_pro`; `@meteora-ag/zap-sdk` 2.1.0).
 *
 * `./earn.server.ts` · `open` does the same in two transactions — the swap in this pool, then «open and deposit» — and
 * between them the swap may land while the opening does not: the person is left holding the other coin. Here both are
 * one transaction, so either everything lands or nothing does:
 *
 * 1. the wallet's SOL is wrapped (or its coin's account opened), the accounts of both coins opened idempotently;
 * 2. **the swap is this venue's own** (`swap.instructionOf`) — the pool's own fee, Ryntra's referral where its account
 *    exists, out of the protocol's share, as in every swap of the venue. The SDK's helpers would build it without the
 *    referral and ask Jupiter first; neither is used;
 * 3. the Zap program's ledger takes what the wallet keeps of the paid coin and what the swap paid of the other —
 *    read as the account's balance after the swap less its balance before, never more than a cap a little over the
 *    quote: a coin the wallet already held stays the wallet's;
 * 4. `zap_in_dlmm_pro` opens the position and deposits into every range at the price the transaction lands at: the
 *    program sizes the liquidity itself (each range `multiplier × weight`), refuses a pool tick further than
 *    `maxTickSlippage` from the one the build expects, and a multiplier under `minMultiplier`. What the ranges leave
 *    stays in the wallet; the wrapped SOL is unwrapped at the end.
 *
 * Not every opening fits: a coin with a Token-2022 transfer fee, ranges the program opens in more than one call (new
 * ticks over its per-call limit), a pool whose bitmap extension the ranges need and which has none yet, or a
 * transaction over the network's size. For those `open` answers null, and the caller builds the two-transaction
 * opening as before. The goal's plan and the split of the paid coin are the same numbers `earn.open` uses; the band of
 * the price is wider (three quarters of the way to the range's edge), so the Zap lands anywhere in it and what
 * does not go in stays in the wallet — the Review says `leastIn` and `staysUpToLamports`, and only a client that asks
 * the Zap gets it.
 *
 * Nothing here signs, sends or holds a key; the fresh NFT key's address is a cosigner, as in every opening.
 */

import { createHash } from "node:crypto";

import { amountsFromShape, derivePosition, deriveTickArrayBitmapExtension, isSupportExtension, PoolExtension, tickIdFromSqrtPrice, type LiquidityRange } from "@meteora-ag/dlmm-pro-sdk";
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { TransactionInstruction } from "@solana/web3.js";
import { Zap, getDlmmProZapInMultiplier, getDlmmProZapInTickArrays, unwrapSOLInstruction, wrapSOLInstruction } from "@meteora-ag/zap-sdk-v2";
import BN from "bn.js";

import { CUSTOM_GOAL, CUSTOM_MAX_RANGES, goalBandBps, isEarnStyle, isOpenGoal, isShapeColumns, openPlanOf } from "./goals.ts";
import { MAX_EARN_BAND_BPS, otherShareOf, type EarnOpenBuild, type EarnOpenRequest } from "./earn.server.ts";
import { DLMM_PRO_ACCOUNT_BYTES, assertAffords, bitmapExtensionFor, isPayableTokenAccount, missingTickArrays, poolWhole, tokenProgramOf, transferFeeMintOf, type DlmmProContext } from "./pools.server.ts";
import { DlmmProRefusal, refusing } from "./sdk.server.ts";
import { shapeOf, shapeViewOf } from "./shapes.server.ts";
import { ZAP_QUOTE_TICK_ARRAYS, type DlmmProSwap } from "./swap.server.ts";
import { isqrt, splitRangesForGrowth, tickArrayIndexOf } from "./ticks.ts";
import { DEFAULT_UNITS_PER_INSTRUCTION, DLMM_PRO_UNITS, MAX_TX_UNITS, bpsOf, keyOf, rawOf, seal, unitsOf, type SealOptions } from "./tx.server.ts";

/** The Zap's band of the price, as a share of the way to the range's nearer edge: three quarters (see `open`). */
export const ZAP_BAND_SHARE = 4 / 3;
/**
 * The narrowest band a Zap is built with, basis points either way. Narrower, the wallet's preview fails before the
 * person reads it: on mainnet SOL moved 0.06 % in five seconds and 0.3 % in fifteen, so a
 * band under 0.3 % is crossed between the Review and the signature. A goal whose range leaves less («Even» on the
 * narrow width: 15 bps) is the two-transaction opening.
 */
export const ZAP_MIN_BAND_BPS = 30;

/** The Zap program's own calls around the deposit — the ledger made, set, read after the swap, closed — and its own work in `zap_in_dlmm_pro`. */
export const ZAP_UNITS = Object.freeze({ ledger: 60_000, zapIn: 60_000 });
/** How far over the swap's quote the ledger takes what the swap paid, parts of a hundred: the rest of a better fill stays in the wallet. */
export const ZAP_TAKE_OVER_QUOTE_PCT = 2;
/** The ledger's «balance after the swap» call, by Anchor's discriminator: its first argument, at byte 8, is the balance before the swap. */
const UPDATE_LEDGER_AFTER_SWAP = createHash("sha256").update("global:update_ledger_balance_after_swap").digest().subarray(0, 8);

const big = (value: { toString(): string }) => BigInt(value.toString());
const bn = (value: bigint) => new BN(value.toString());

/** Ticks either way for a band of the price, basis points: tick `i` is the price 1.0001^i. */
export function ticksOfBand(bandBps: number): number {
  return Math.max(1, Math.floor(Math.log1p(bandBps / 10_000) / Math.log1p(1 / 10_000)));
}

/** What a range pays at a price for a multiplier: its coins, summed over the ranges. */
export function zapPaysAt(ranges: readonly LiquidityRange[], sqrtPrice: BN, multiplier: BN): Readonly<{ x: bigint; y: bigint }> {
  return amountsFromShape({ ranges: [...ranges], currentTickId: tickIdFromSqrtPrice(sqrtPrice), currentSqrtPrice: sqrtPrice, multiplier }).reduce((sum, item) => ({ x: sum.x + big(item.amountX), y: sum.y + big(item.amountY) }), { x: 0n, y: 0n });
}

/** Coins counted at a price, in token Y atoms: X at the square of the square-root price over 2^128, and Y as it is. */
export const worthAt = (sqrtPrice: BN, pays: Readonly<{ x: bigint; y: bigint }>): bigint => (pays.x * big(sqrtPrice) * big(sqrtPrice)) / (1n << 128n) + pays.y;

/**
 * The Zap's «at least»: the coins whose worth at the Review's price is least among those the deposit may take
 * — the band's two edges around the price the build expects, that price, and the Review's own price held inside the
 * band — each at `multiplier`, the least the program lands with. Only the worth is a bound: the program sizes the coins
 * where it lands, so either coin alone may come under its figure.
 */
export function zapFloorOf(args: Readonly<{ ranges: readonly LiquidityRange[]; sqrtAfter: BN; reviewSqrt: BN; bandBps: number; multiplier: BN }>): Readonly<{ x: bigint; y: bigint }> {
  const square = big(args.sqrtAfter) * big(args.sqrtAfter);
  const edge = (bps: number) => new BN(isqrt((square * BigInt(10_000 + bps)) / 10_000n).toString());
  const low = edge(-args.bandBps);
  const high = edge(args.bandBps);
  const held = args.reviewSqrt.lt(low) ? low : args.reviewSqrt.gt(high) ? high : args.reviewSqrt;
  return [low, high, args.sqrtAfter, held].map((at) => zapPaysAt(args.ranges, at, args.multiplier)).reduce((least, pays) => (worthAt(args.reviewSqrt, pays) < worthAt(args.reviewSqrt, least) ? pays : least));
}

export function createDlmmProZap(context: DlmmProContext, venue: Readonly<{ swap: DlmmProSwap }>) {
  const { connection } = context;

  /** A position from a goal paid in one coin, in one transaction; null when this opening does not fit one (see the head). */
  async function open(request: EarnOpenRequest, options: SealOptions = {}): Promise<EarnOpenBuild | null> {
    return refusing(async () => {
      if (!isOpenGoal(request.goal) || !isEarnStyle(request.style)) throw new DlmmProRefusal("BAD_INPUT", "The goal is Even, Near price, Catch moves, Wave or a shape of one's own; the width Calm, Balanced or Dense.");
      const custom = request.goal === CUSTOM_GOAL;
      if (custom ? !isShapeColumns(request.columns) : request.columns !== undefined) throw new DlmmProRefusal("BAD_INPUT", "A shape of one's own is 32 columns of 0 to 8 cells, painted on both sides of the price; a goal takes none.");
      if (!("mint" in request.pay)) throw new DlmmProRefusal("BAD_INPUT", "A Zap opening is paid in one coin.");
      const planAt = (at: Readonly<{ tickSpacing: number; tickCurrentId: number }>) => {
        const plan = openPlanOf(request.goal, request.style, at, custom ? request.columns! : null);
        if (plan && custom && (plan.ranges ?? Infinity) > CUSTOM_MAX_RANGES) throw new DlmmProRefusal("BAD_INPUT", `This shape needs ${plan.ranges} ranges; a shape of one's own takes at most ${CUSTOM_MAX_RANGES}.`);
        return plan;
      };
      const poolKey = keyOf(request.pool, "The pool");
      const wallet = keyOf(request.wallet, "The wallet");
      const nftMint = keyOf(request.nftMint, "The position's NFT mint");
      const asked = bpsOf(request.slippageBps, "The band of the price", 0, MAX_EARN_BAND_BPS);
      const { pool } = await poolWhole(context, poolKey);
      const payMint = keyOf(request.pay.mint, "The coin paid in");
      const payingX = payMint.equals(pool.tokenXMint);
      if (!payingX && !payMint.equals(pool.tokenYMint)) throw new DlmmProRefusal("BAD_INPUT", "The coin paid in is not one of the pool's two.");
      const amount = rawOf(request.pay.amountRaw, "The amount");
      if (amount === 0n) throw new DlmmProRefusal("AMOUNT_ZERO", "The amount is zero.");

      /* A transfer fee changes what reaches the pool on both legs: such an opening is the two-transaction one. */
      const [mintX, mintY] = await Promise.all([transferFeeMintOf(connection, pool.tokenXMint), transferFeeMintOf(connection, pool.tokenYMint)]);
      if (mintX || mintY) return null;

      const first = planAt(pool);
      if (!first) throw new DlmmProRefusal("BAD_INPUT", "The pool's price stands too close to the program's last tick for a range around it.");
      const share = otherShareOf(shapeOf(first.shape, pool, first.maxRanges, "ranges").ranges, pool, payingX);
      const swapIn = (amount * share) / 1_000_000n;
      if (swapIn === 0n || swapIn >= amount) throw new DlmmProRefusal("AMOUNT_ZERO", "The amount is too small to stand on both sides of the price.");
      /*
       * The Zap's own band, wider than the two-transaction opening's: the program sizes the deposit where it lands, so the
       * band only has to keep the price inside the range — three quarters of the way to its nearer edge. The two-transaction
       * opening's eighth (a quarter for «Even») was crossed in seconds on mainnet — the wallet's preview then failed and nothing could land.
       */
      /* A band under the least a Zap is built with is the two-transaction opening — said before the swap is even quoted. */
      if (goalBandBps(first, asked, ZAP_BAND_SHARE) < ZAP_MIN_BAND_BPS) return null;
      const swap = await venue.swap.instructionOf({ pool: request.pool, inputMint: payMint.toBase58(), amountInRaw: swapIn.toString(), slippageBps: goalBandBps(first, asked, ZAP_BAND_SHARE), wallet: request.wallet }, ZAP_QUOTE_TICK_ARRAYS);
      const sqrtAfter = new BN(swap.quote.sqrtPriceAfterX64);
      const after = { tickSpacing: pool.tickSpacing, tickCurrentId: tickIdFromSqrtPrice(sqrtAfter) };
      const plan = planAt(after);
      if (!plan) throw new DlmmProRefusal("BAD_INPUT", "The pool's price stands too close to the program's last tick for a range around it.");
      const bandBps = goalBandBps(plan, asked, ZAP_BAND_SHARE);
      if (bandBps < ZAP_MIN_BAND_BPS) return null;
      const shape = shapeOf(plan.shape, after, plan.maxRanges, "ranges");
      const ranges: LiquidityRange[] = shape.ranges;

      /* One call opens every range: ranges whose new ticks the program takes in more than one call are the two-transaction opening. */
      const withRewards = isSupportExtension(pool.extensions, PoolExtension.LiquidityMining);
      if (splitRangesForGrowth(ranges, pool.tickSpacing, withRewards).length !== 1) return null;
      const tickIds = ranges.flatMap((range) => [range.tickLowerId, range.tickUpperId]);
      const extension = await bitmapExtensionFor(context.client, poolKey, pool, tickIds, wallet);
      if (extension.make.length > 0) return null;

      const left = amount - swapIn;
      const expectedOut = BigInt(swap.quote.amountOutRaw);
      const leastOut = BigInt(swap.quote.minimumOutRaw);
      const budgets = (other: bigint) => (payingX ? { amountX: bn(left), amountY: bn(other) } : { amountX: bn(other), amountY: bn(left) });
      const multiplierAt = (sqrtPrice: BN, other: bigint) => getDlmmProZapInMultiplier({ ranges, tickCurrentId: tickIdFromSqrtPrice(sqrtPrice), sqrtPrice, ...budgets(other) });
      const expected = multiplierAt(sqrtAfter, expectedOut);
      /*
       * The least the deposit may buy anywhere in the band: what the least the swap pays buys, at either end of the band —
       * each coin's need moves one way with the price, so the least of the two budgets is least at an end. The program
       * refuses anything under it; what is shown is told by it.
       */
      const square = big(sqrtAfter) * big(sqrtAfter);
      const edge = (bps: number) => new BN(isqrt((square * BigInt(10_000 + bps)) / 10_000n).toString());
      const minMultiplier = BN.min(BN.min(multiplierAt(edge(-bandBps), leastOut), multiplierAt(edge(bandBps), leastOut)), multiplierAt(sqrtAfter, leastOut));
      if (expected.isZero() || minMultiplier.isZero()) throw new DlmmProRefusal("AMOUNT_ZERO", "The amounts are too small to buy any liquidity in this shape.");
      const zapInParameters = { ranges: ranges.map((range) => ({ tickLowerId: range.tickLowerId, tickUpperId: range.tickUpperId, weight: range.weight })), currentTickId: after.tickCurrentId, maxTickSlippage: ticksOfBand(bandBps), minMultiplier, leftover: null };

      const programX = tokenProgramOf(pool.tokenXFlag);
      const programY = tokenProgramOf(pool.tokenYFlag);
      const payProgram = payingX ? programX : programY;
      const otherMint = payingX ? pool.tokenYMint : pool.tokenXMint;
      const otherAccount = getAssociatedTokenAddressSync(otherMint, wallet, true, payingX ? programY : programX);
      const preInstructions: TransactionInstruction[] = [];
      const cleanUpInstructions: TransactionInstruction[] = [];
      if (payMint.equals(NATIVE_MINT)) {
        const wrapped = getAssociatedTokenAddressSync(NATIVE_MINT, wallet, true, payProgram);
        preInstructions.push(createAssociatedTokenAccountIdempotentInstruction(wallet, wrapped, wallet, NATIVE_MINT, payProgram), ...wrapSOLInstruction(wallet, wrapped, BigInt(amount.toString()), payProgram));
      }
      if (payMint.equals(NATIVE_MINT) || otherMint.equals(NATIVE_MINT)) {
        const unwrap = unwrapSOLInstruction(wallet, wallet);
        if (unwrap) cleanUpInstructions.push(unwrap);
      }
      /* What the wallet already holds of the other coin: the ledger counts only what the swap adds to it. */
      const before = await connection.getAccountInfo(otherAccount, "confirmed");
      const heldBefore = before && before.data.length >= 72 ? Buffer.from(before.data).readBigUInt64LE(64) : 0n;
      const maxTransferAmount = bn(expectedOut + (expectedOut * BigInt(ZAP_TAKE_OVER_QUOTE_PCT)) / 100n);

      const zap = new Zap(connection);
      const built = await zap.buildZapInDlmmProTransaction({
        user: wallet,
        pool: poolKey,
        nftMint,
        tokenXMint: pool.tokenXMint,
        tokenYMint: pool.tokenYMint,
        tokenXProgram: programX,
        tokenYProgram: programY,
        zapInParameters,
        preInstructions,
        swapInstructions: [swap.instruction],
        addressLookupTableAccounts: [],
        cleanUpInstructions,
        tickArrays: getDlmmProZapInTickArrays(poolKey, pool.tickSpacing, zapInParameters),
        tickArrayBitmapExtension: pool.isBitmapExtensionInitialized === 1 ? deriveTickArrayBitmapExtension(poolKey) : null,
        isDirectRoute: true,
        isTokenX: payingX,
        amount: bn(left),
        maxTransferAmount,
      });
      /* The SDK reads the balance before the swap itself and takes nothing for an answer it did not get: it must be the one read here. */
      const update = built.instructions.find((ix) => ix.data.length >= 16 && Buffer.from(ix.data.subarray(0, 8)).equals(UPDATE_LEDGER_AFTER_SWAP));
      if (!update || Buffer.from(update.data).readBigUInt64LE(8) !== heldBefore) throw new DlmmProRefusal("FAILED", "The ledger would not count the other coin from what the wallet holds now; nothing was built.");

      const ticks = new Set(tickIds);
      const arrays = new Set([...ticks].map((tick) => tickArrayIndexOf(tick, pool.tickSpacing)));
      const units = unitsOf(
        DLMM_PRO_UNITS.openPosition.base + DLMM_PRO_UNITS.addLiquidityAtLanding.base + ZAP_UNITS.ledger + ZAP_UNITS.zapIn + swap.units,
        DLMM_PRO_UNITS.openPosition.perTick,
        ticks.size,
        DLMM_PRO_UNITS.openPosition.perArray * arrays.size + DLMM_PRO_UNITS.addLiquidity.perRange * ranges.length + 3 * DLMM_PRO_UNITS.tokenAccount,
      );
      /*
       * An account opened «if absent» that is there already, a token account of its coin that can be paid, needs no call:
       * a message that fits only without it is still one transaction. Lamports alone at the address («dust») are no
       * token account — the call stays, and the associated-token program makes the account there.
       */
      const opens = built.instructions.filter((ix) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.data.length === 1 && ix.data[0] === 1);
      const there = opens.length ? await connection.getMultipleAccountsInfo(opens.map((ix) => ix.keys[1]!.pubkey), "confirmed") : [];
      const standing = (ix: TransactionInstruction) => {
        const info = there[opens.indexOf(ix)] ?? null;
        return isPayableTokenAccount(info, ix.keys[3]!.pubkey, ix.keys[5]!.pubkey);
      };
      const instructions = built.instructions.filter((ix) => !opens.includes(ix) || !standing(ix));
      /*
       * Sealed with its compute limit where it fits; where it fits only without the limit's call, without it — the network
       * then gives each instruction 200 000 units, which must cover the ceiling worked out above.
       */
      const sealWith = (computeLimit: boolean) => seal({ connection, wallet, instructions, units, fresh: [nftMint], options, computeLimit });
      const tooLarge = (error: unknown) => error instanceof DlmmProRefusal && error.code === "TX_TOO_LARGE";
      let sealed;
      try {
        sealed = await sealWith(true);
      } catch (error) {
        if (!tooLarge(error)) throw error;
        if (options.priorityMicroLamports !== undefined || units > Math.min(MAX_TX_UNITS, DEFAULT_UNITS_PER_INSTRUCTION * instructions.length)) return null;
        try {
          sealed = await sealWith(false);
        } catch (again) {
          if (tooLarge(again)) return null;
          throw again;
        }
      }

      const sizes = DLMM_PRO_ACCOUNT_BYTES;
      const missing = await missingTickArrays(context, poolKey, tickIds, pool.tickSpacing);
      const cost = await assertAffords(connection, wallet, [{ mint: payMint, program: payProgram, amount }], {
        fee: BigInt(sealed.feeLamports),
        instructions,
        accounts: [sizes.nftMint, sizes.nftAccount, sizes.positionHead, ...Array.from({ length: missing }, () => sizes.tickArrayHead)],
        bytes: ranges.length * (withRewards ? sizes.positionSlotWithRewards + 2 * sizes.tickWithRewards : sizes.positionSlot + 2 * sizes.tick),
        receives: [otherAccount],
      });

      /* What the deposit takes at a price — by the quote's multiplier, or by the band's floor. */
      const takesBy = (multiplier: BN, sqrtPrice: BN = sqrtAfter) => amountsFromShape({ ranges, currentTickId: tickIdFromSqrtPrice(sqrtPrice), currentSqrtPrice: sqrtPrice, multiplier }).reduce((sum, item) => ({ x: sum.x + big(item.amountX), y: sum.y + big(item.amountY) }), { x: 0n, y: 0n });
      /* The main figure: what lands with the price where the Review built it. */
      const takes = takesBy(expected);
      /*
       * «At least» is ONE worth, never a coin each (the review of 25.11): the program takes any multiplier from
       * `minMultiplier` up and sizes the coins at the price it lands at, so either coin may come far under its figure at the
       * band's edge while the other comes over. What holds is the worth at the Review's own price: a range's coins at any
       * price, counted at the Review's price, are worth no less than the same liquidity's coins at that price itself — so
       * the least is taken over the band's edges, its middle and the Review's price, with the floor's multiplier.
       */
      const floor = zapFloorOf({ ranges, sqrtAfter, reviewSqrt: pool.sqrtPrice, bandBps, multiplier: minMultiplier });
      const caps = payingX ? { x: left, y: big(maxTransferAmount) } : { x: big(maxTransferAmount), y: left };
      return {
        steps: [{ network: sealed.network, wireBase64: sealed.wireBase64, validUntil: sealed.validUntil, cosigners: sealed.cosigners, units: sealed.units, bytes: sealed.bytes, feeLamports: sealed.feeLamports, roles: ["ZAP"] as const }],
        plan,
        bandBps,
        swap: {
          inputMint: swap.quote.inputMint,
          outputMint: swap.quote.outputMint,
          amountInRaw: swap.quote.amountInRaw,
          expectedOutRaw: swap.quote.amountOutRaw,
          minimumOutRaw: swap.quote.minimumOutRaw,
          feeMint: swap.quote.fee.mint,
          feeRaw: swap.quote.fee.totalRaw,
          feeBps: swap.quote.fee.bps,
          referral: swap.quote.referral,
          priceBefore: swap.quote.priceBefore,
          priceAfter: swap.quote.priceAfter,
        },
        position: derivePosition(nftMint).toBase58(),
        nftMint: nftMint.toBase58(),
        shape: shapeViewOf(plan.shape.strategy, shape),
        deposit: { xRaw: takes.x.toString(), yRaw: takes.y.toString(), paidXRaw: takes.x.toString(), paidYRaw: takes.y.toString(), maximumXRaw: caps.x.toString(), maximumYRaw: caps.y.toString(), multiplier: expected.toString() },
        least: { xRaw: floor.x.toString(), yRaw: floor.y.toString(), multiplier: minMultiplier.toString() },
        feeLamports: sealed.feeLamports,
        ...cost,
      };
    });
  }

  return { open };
}

export type DlmmProZap = ReturnType<typeof createDlmmProZap>;
