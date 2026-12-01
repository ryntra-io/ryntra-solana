/**
 * Human-signed one-ticket «Reposition» («Перекласти») for Meteora DLMM Pro positions:
 * withdraws the old range (+ collects pending fees), rebalances via an in-pool swap when out of range or skewed,
 * and opens a new range around the current pool price — all under one Wallet Standard multi-tx approval.
 *
 * Security invariants:
 * - Enforces stale-price guard (`firstDeposit`) and coin-door checks (`pier.hold`, `takesDeposits`).
 * - Refuses fully locked positions before building.
 * - Uses guaranteed minimum withdrawal amounts (`removal.minimum`) + pending fees to size the rebalance & reopen so
 *   later steps never run short when price moves inside `LEAVE_BAND_BPS`.
 * - Relays transactions once each in order and stops at the first failure: partial landing leaves withdrawn coins
 *   safely in the owner's wallet and reports exact per-tx states with zero silent retries.
 */

import {
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";

import { stepBpsOfSpacing } from "../earn-pools/bins.ts";
import { coinHoldReason } from "../earn-pools/coin-door.ts";
import { farFrom, firstDeposit, swapJumpPct } from "../earn-pools/first-deposit.ts";
import { MARKET_UNPRICED_MESSAGE, MARKET_UNREAD_MESSAGE } from "../earn-pools/first-deposit.server.ts";
import type { LiquidityRelay, RelayState } from "../liquidity/studio/actions.ts";
import { LEAVE_BAND_BPS, OPEN_BAND_BPS, type EarnProDeps, type EarnProFailure, type EarnProFailureCode } from "./actions.server.ts";
import {
  checkEarnProExtraSigned,
  digestOfExtra,
  issueEarnProExtraTicket,
  openCosigners,
  readEarnProExtraTicket,
  sealCosigners,
  type Cosigner,
  type EarnProExtraAction,
} from "./extra-ticket.ts";
import { earnProGate, earnProShapeOpen, earnProStopped, earnProWaveOpen, type EarnProNetwork } from "./gate.ts";
import { lamportsOf, priceOfTick, readPier, type ProPier } from "./piers.server.ts";
import { MAX_TICKET_MESSAGES, ticketKeyHere } from "./ticket.ts";
import {
  CUSTOM_GOAL,
  CUSTOM_MAX_RANGES,
  DlmmProRefusal,
  GOAL_BAND_SHARE,
  GOAL_BAND_SHARE_AT_LANDING,
  earnProConnection,
  earnProVenue,
  goalBandBps,
  isEarnStyle,
  isOpenGoal,
  isShapeColumns,
  openPlanOf,
  sizedAtLanding,
  type DlmmProRefusalCode,
  type DlmmProTx,
  type EarnStyle,
  type OpenGoal,
} from "./venue.server.ts";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isAddress = (value: unknown): value is string => typeof value === "string" && ADDRESS.test(value);
const fail = (status: number, code: EarnProFailureCode, reason: string): EarnProFailure => ({ ok: false, status, code, reason });
const pctWord = (pct: number): string => String(Number(Math.abs(pct).toFixed(Math.abs(pct) >= 10 ? 1 : 2)));

const REFUSALS: Readonly<Partial<Record<DlmmProRefusalCode, Readonly<{ status: number; code: EarnProFailureCode }>>>> = {
  BAD_INPUT: { status: 422, code: "REFUSED" },
  AMOUNT_ZERO: { status: 422, code: "AMOUNT_LOW" },
  NO_POOL: { status: 404, code: "NOT_A_PIER" },
  NOT_OPEN: { status: 409, code: "PIER_NOT_OPEN" },
  PAUSED: { status: 409, code: "PIER_NOT_OPEN" },
  NO_LIQUIDITY: { status: 422, code: "REFUSED" },
  PARTIAL_FILL: { status: 422, code: "REFUSED" },
  BALANCE_LOW: { status: 422, code: "BALANCE_LOW" },
  NOTHING_TO_DO: { status: 409, code: "NOTHING_TO_DO" },
  TX_TOO_LARGE: { status: 422, code: "REFUSED" },
  FOREIGN_SIGNER: { status: 422, code: "REFUSED" },
};

function failureOf(error: unknown): EarnProFailure {
  if (error instanceof DlmmProRefusal) {
    const known = REFUSALS[error.code];
    if (known) return fail(known.status, known.code, error.message);
  }
  return fail(503, "UNAVAILABLE", "The network could not be read now; nothing was built. Try again.");
}

export type EarnProRepositionInput = Readonly<{
  owner: string;
  pool: string;
  nftMint: string;
  goal: OpenGoal;
  style: EarnStyle;
  columns?: readonly number[];
}>;

export function parseEarnProReposition(body: unknown): EarnProRepositionInput | null {
  if (!body || typeof body !== "object") return null;
  const { owner, pool, nftMint, goal, style, columns } = body as Record<string, unknown>;
  if (!isAddress(owner) || !isAddress(pool) || !isAddress(nftMint)) return null;
  if (!isOpenGoal(goal) || !isEarnStyle(style)) return null;
  if (goal === CUSTOM_GOAL) {
    return isShapeColumns(columns) ? { owner, pool, nftMint, goal, style, columns: [...columns] } : null;
  }
  if (columns !== undefined) return null;
  return { owner, pool, nftMint, goal, style };
}

export type RepositionSwapDecision =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "swap"; swapForY: boolean; amountInRaw: bigint }>;

/**
 * Pure planner deciding whether withdrawn `(availX, availY)` already balance a new range around the active price,
 * or how much of the heavy side to swap in-pool to reach a 50/50 value split around `sqrtPriceX64`.
 */
export function planProRepositionSwap(args: Readonly<{ availX: bigint; availY: bigint; sqrtPriceX64: bigint }>): RepositionSwapDecision {
  const { availX, availY, sqrtPriceX64 } = args;
  if (availX <= 0n && availY <= 0n) return { kind: "none" };
  const square = sqrtPriceX64 * sqrtPriceX64;
  if (square <= 0n) return { kind: "none" };
  /* Value of Y expressed in X base units: price_raw = sqrtPrice^2 / 2^128, so yInX = (availY * 2^128) / sqrtPrice^2. */
  const yInX = (availY << 128n) / square;
  const totalInX = availX + yInX;
  if (totalInX <= 0n) return { kind: "none" };
  /* Both sides already between 35% and 65% of total value: reopen directly with zero swap cost. */
  if (availX > 0n && availY > 0n && availX * 100n >= totalInX * 35n && availX * 100n <= totalInX * 65n) {
    return { kind: "none" };
  }
  const halfInX = totalInX / 2n;
  if (availX > halfInX) {
    const swapIn = availX - halfInX;
    return swapIn > 0n ? { kind: "swap", swapForY: true, amountInRaw: swapIn } : { kind: "none" };
  }
  const excessInX = yInX - halfInX;
  const swapInY = (excessInX * square) >> 128n;
  const bounded = swapInY > availY ? availY / 2n : swapInY;
  return bounded > 0n ? { kind: "swap", swapForY: false, amountInRaw: bounded } : { kind: "none" };
}

type Amounts = Readonly<{ xRaw: string; yRaw: string; lamports: string }>;

export type EarnProRepositionSummary = Readonly<{
  action: "reposition";
  withdrawn: Amounts;
  goesIn: Amounts;
  bandBps: number;
  lowerPrice: number;
  upperPrice: number;
  ranges: number;
  swap: Readonly<{ inputMint: string; amountInRaw: string; feeBps: number; referral: boolean }> | null;
  networkLamports: number;
  depositLamports: number;
  position: string;
  nftMint: string;
  oldNftMint: string;
}>;

export type EarnProRepositionReview = Readonly<{
  network: EarnProNetwork;
  action: "reposition";
  ticket: string;
  transactions: readonly string[];
  expiresAt: number;
  summary: EarnProRepositionSummary;
}>;

const SWAP_UNIT_PRICE = 10_000;
const BASE_SIG_FEE = 5_000;

/** Resolves a mint's token program (classic SPL or Token-2022) from chain. */
async function tokenProgramFor(connection: Connection, mint: PublicKey): Promise<PublicKey> {
  if (mint.equals(NATIVE_MINT)) return TOKEN_PROGRAM_ID;
  const info = await connection.getAccountInfo(mint, "confirmed");
  return info?.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
}

/**
 * Wraps a venue swap instruction into a signed-by-owner version-0 transaction with owner ATAs and wSOL wrap/unwrap
 * (so it can safely follow `remove` in a multi-tx approval without requiring pre-existing balance).
 */
export async function wrapPoolSwapTx(args: Readonly<{
  connection: Connection;
  owner: PublicKey;
  inputMint: PublicKey;
  outputMint: PublicKey;
  amountInRaw: bigint;
  instruction: TransactionInstruction;
  units: number;
  blockhash: string;
}>): Promise<Readonly<{ wireBase64: string; feeLamports: number }>> {
  const { connection, owner, inputMint, outputMint, amountInRaw, instruction, blockhash } = args;
  const [inProg, outProg] = await Promise.all([tokenProgramFor(connection, inputMint), tokenProgramFor(connection, outputMint)]);
  const inAta = getAssociatedTokenAddressSync(inputMint, owner, true, inProg);
  const outAta = getAssociatedTokenAddressSync(outputMint, owner, true, outProg);
  const units = Math.min(1_400_000, Math.max(200_000, args.units + 60_000));
  const instructions: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: SWAP_UNIT_PRICE }),
    createAssociatedTokenAccountIdempotentInstruction(owner, inAta, owner, inputMint, inProg),
    createAssociatedTokenAccountIdempotentInstruction(owner, outAta, owner, outputMint, outProg),
  ];
  if (inputMint.equals(NATIVE_MINT)) {
    instructions.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: inAta, lamports: amountInRaw }), createSyncNativeInstruction(inAta));
  }
  instructions.push(instruction);
  if (inputMint.equals(NATIVE_MINT)) {
    instructions.push(createCloseAccountInstruction(inAta, owner, owner));
  }
  if (outputMint.equals(NATIVE_MINT)) {
    instructions.push(createCloseAccountInstruction(outAta, owner, owner));
  }
  const message = new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  const priorityFee = Math.ceil((units * SWAP_UNIT_PRICE) / 1_000_000);
  return { wireBase64: Buffer.from(tx.serialize()).toString("base64"), feeLamports: BASE_SIG_FEE + priorityFee };
}

const nothing = async <T>(work: () => Promise<T>): Promise<T | null> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DlmmProRefusal && error.code === "NOTHING_TO_DO") return null;
    throw error;
  }
};

const amountsOf = (pier: ProPier, xRaw: string, yRaw: string): Amounts => ({
  xRaw,
  yRaw,
  lamports: (lamportsOf(pier, BigInt(xRaw), BigInt(yRaw)) ?? 0n).toString(),
});

/** Builds and seals a human-signed one-ticket DLMM Pro reposition review. */
export async function reviewEarnProReposition(
  input: EarnProRepositionInput,
  deps: EarnProDeps = {},
): Promise<Readonly<{ ok: true; value: EarnProRepositionReview }> | EarnProFailure> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const gate = earnProGate(env);
  if (!gate.open) return fail(404, "EARN_PRO_CLOSED", "Earning on DLMM Pro is not served here.");
  if (earnProStopped(env)) return fail(403, "EARN_PRO_STOPPED", "New money is stopped for now. Taking out stays open.");
  if (input.goal === CUSTOM_GOAL && !earnProShapeOpen(env)) return fail(404, "EARN_PRO_CLOSED", "A shape of one's own is not served here.");
  if (input.goal === "wave" && !earnProWaveOpen(env)) return fail(404, "EARN_PRO_CLOSED", "Meteora's Wave is not served here yet.");
  if (!ticketKeyHere(env)) return fail(503, "UNAVAILABLE", "This server cannot seal a Review; nothing was built.");

  const connection = deps.connection ?? earnProConnection(gate.network);
  const venue = deps.venue ?? earnProVenue(gate.network, connection, env);

  try {
    const read = await readPier(gate.network, input.pool, {
      env,
      connection,
      venue,
      now,
      priced: true,
      ...(deps.stocks ? { stocks: deps.stocks } : {}),
      ...(deps.market ? { market: deps.market } : {}),
    });
    if (!read || !read.served) return fail(404, "NOT_A_PIER", "No DLMM Pro pier lives at this address.");
    const { pier } = read;
    if (pier.hold) return fail(409, "PIER_NOT_OPEN", coinHoldReason(pier.hold.code, pier.hold.until));
    if (!pier.takesDeposits) return fail(409, "PIER_NOT_OPEN", "The pier takes no deposit now.");

    /* Stale-price guard: never reopen into an empty stale price where arbitrage would drain the deposit. */
    const first = firstDeposit(pier.market, pier.empty, read.market);
    if (first === "held") {
      return fail(
        409,
        "PIER_NOT_OPEN",
        `The pool's price stands ${pctWord(pier.market!.gapPct)} % ${pier.market!.gapPct > 0 ? "above" : "below"} the market's and nothing is in it at that price. Nothing was built.`,
      );
    }
    if (first === "unread") return fail(503, "UNAVAILABLE", MARKET_UNREAD_MESSAGE);
    if (first === "unpriced") return fail(409, "PIER_NOT_OPEN", MARKET_UNPRICED_MESSAGE);

    const [position, poolState] = await Promise.all([
      venue.positions.read({ pool: input.pool, nftMint: input.nftMint }),
      venue.pools.read(input.pool),
    ]);
    if (!poolState) return fail(404, "NOT_A_PIER", "No DLMM Pro pool lives at this address.");
    if (position.lockedBps >= 10_000) return fail(422, "REFUSED", "Locked liquidity cannot be repositioned.");

    const blockhash = await connection.getLatestBlockhash("confirmed");
    const shared = { blockhash };
    const at = { pool: input.pool, nftMint: input.nftMint, owner: input.owner };

    /* Step 1: withdraw all unlocked liquidity + collect pending fees so coins return to the owner's wallet. */
    const removal = await venue.positions.remove({ ...at, bps: 10_000, slippageBps: LEAVE_BAND_BPS }, shared);
    const fees = await nothing(() => venue.positions.collect(at, shared));

    const expectedX = BigInt(removal.expected.xRaw) + BigInt(fees?.expected.xRaw ?? "0");
    const expectedY = BigInt(removal.expected.yRaw) + BigInt(fees?.expected.yRaw ?? "0");
    /* Guaranteed floor delivered by Step 1 across the removal band — never overspends what actually lands. */
    const availX = BigInt(removal.minimum.xRaw) + BigInt(fees?.expected.xRaw ?? "0");
    const availY = BigInt(removal.minimum.yRaw) + BigInt(fees?.expected.yRaw ?? "0");
    if (availX <= 0n && availY <= 0n) return fail(409, "NOTHING_TO_DO", "The position holds no unlocked liquidity to reposition.");

    const step1Txs: { wireBase64: string; feeLamports: number; cosigners: readonly string[] }[] = [
      { wireBase64: removal.wireBase64, feeLamports: removal.feeLamports, cosigners: removal.cosigners },
      ...(fees ? [{ wireBase64: fees.wireBase64, feeLamports: fees.feeLamports, cosigners: fees.cosigners }] : []),
    ];
    let priorLamports = step1Txs.reduce((sum, step) => sum + step.feeLamports, 0);

    /* Step 2 (optional): if out-of-range or skewed, rebalance surplus in-pool so both sides fund the new range. */
    const decision = planProRepositionSwap({ availX, availY, sqrtPriceX64: BigInt(poolState.sqrtPriceX64) });
    let nextSqrtPriceX64 = poolState.sqrtPriceX64;
    let nextTickId = poolState.tickId;
    let openX = availX;
    let openY = availY;
    let spendsX = 0n;
    let spendsY = 0n;
    let bringsX = availX;
    let bringsY = availY;
    let swapSummary: EarnProRepositionSummary["swap"] = null;
    const swapTxs: { wireBase64: string; feeLamports: number; cosigners: readonly string[] }[] = [];

    if (decision.kind === "swap") {
      const inputMint = decision.swapForY ? pier.x.mint : pier.y.mint;
      const outputMint = decision.swapForY ? pier.y.mint : pier.x.mint;
      const builtSwap = await venue.swap.instructionOf({
        pool: input.pool,
        inputMint,
        amountInRaw: decision.amountInRaw.toString(),
        slippageBps: OPEN_BAND_BPS,
        wallet: input.owner,
      });
      const jump = swapJumpPct(builtSwap.quote.priceBefore, builtSwap.quote.priceAfter);
      if (jump !== null && farFrom(jump, stepBpsOfSpacing(pier.tickSpacing))) {
        return fail(409, "PIER_NOT_OPEN", `Too little liquidity at the pool's price: rebalancing would move it ${pctWord(jump)} %. Nothing was built.`);
      }
      const wrapped = await wrapPoolSwapTx({
        connection,
        owner: new PublicKey(input.owner),
        inputMint: new PublicKey(inputMint),
        outputMint: new PublicKey(outputMint),
        amountInRaw: decision.amountInRaw,
        instruction: builtSwap.instruction,
        units: builtSwap.units,
        blockhash: blockhash.blockhash,
      });
      swapTxs.push({ wireBase64: wrapped.wireBase64, feeLamports: wrapped.feeLamports, cosigners: [] });
      priorLamports += wrapped.feeLamports;
      nextSqrtPriceX64 = builtSwap.quote.sqrtPriceAfterX64;
      nextTickId = builtSwap.quote.tickAfter;
      const minOut = BigInt(builtSwap.quote.minimumOutRaw);
      if (decision.swapForY) {
        spendsX = decision.amountInRaw;
        openX = availX - decision.amountInRaw;
        openY = availY + minOut;
        bringsY = availY + minOut;
      } else {
        spendsY = decision.amountInRaw;
        openY = availY - decision.amountInRaw;
        openX = availX + minOut;
        bringsX = availX + minOut;
      }
      swapSummary = { inputMint, amountInRaw: decision.amountInRaw.toString(), feeBps: builtSwap.quote.fee.bps, referral: builtSwap.quote.referral };
    }

    /* Step 3: open new range around the active (or post-swap) price using the withdrawn + rebalanced funds. */
    const custom = input.goal === CUSTOM_GOAL;
    const plan = openPlanOf(input.goal, input.style, { tickSpacing: pier.tickSpacing, tickCurrentId: nextTickId }, custom ? input.columns! : null);
    if (!plan) return fail(422, "REFUSED", "The pool's price is too close to the program's bounds for a range around it.");
    if (custom && (plan.ranges ?? Infinity) > CUSTOM_MAX_RANGES) {
      return fail(422, "REFUSED", `This shape needs ${plan.ranges} ranges; at most ${CUSTOM_MAX_RANGES} fit one position.`);
    }
    const sizing = sizedAtLanding(plan) ? "landing" : "band";
    const bandShare = sizing === "landing" ? GOAL_BAND_SHARE_AT_LANDING : GOAL_BAND_SHARE;
    const bandBps = goalBandBps(plan, OPEN_BAND_BPS, bandShare);

    const fresh = (deps.freshKey ?? Keypair.generate)();
    const newNftMint = fresh.publicKey.toBase58();
    const opened = await venue.positions.open(
      {
        pool: input.pool,
        wallet: input.owner,
        nftMint: newNftMint,
        shape: plan.shape,
        amountXRaw: openX.toString(),
        amountYRaw: openY.toString(),
        slippageBps: bandBps,
        maxRanges: plan.maxRanges,
        sizing,
        ahead: {
          sqrtPriceX64: nextSqrtPriceX64,
          tickId: nextTickId,
          spendsXRaw: spendsX.toString(),
          spendsYRaw: spendsY.toString(),
          bringsXRaw: bringsX.toString(),
          bringsYRaw: bringsY.toString(),
          lamports: priorLamports,
        },
      },
      shared,
    );

    const allSteps: readonly Pick<DlmmProTx, "wireBase64" | "feeLamports" | "cosigners">[] = [
      ...step1Txs,
      ...swapTxs,
      ...opened.packed,
    ];
    if (allSteps.length > MAX_TICKET_MESSAGES) {
      return fail(422, "REFUSED", "Repositioning needs more transactions than one approval takes.");
    }

    const messages = allSteps.map((step) => digestOfExtra(step.wireBase64));
    if (messages.some((digest) => digest === null)) {
      return fail(503, "UNAVAILABLE", "A built transaction could not be read back; nothing is offered.");
    }

    const cosigners: Cosigner[] = allSteps.flatMap((step, index) => (step.cosigners.includes(newNftMint) ? [{ index, key: fresh }] : []));
    const issuedAt = now();
    const ticket = issueEarnProExtraTicket(
      {
        network: gate.network,
        owner: input.owner,
        action: "reposition",
        pool: input.pool,
        nftMint: input.nftMint,
        newNftMint,
        messages: messages as string[],
        cosign: sealCosigners(cosigners, env),
      },
      env,
      issuedAt,
    );
    if (!ticket) return fail(503, "UNAVAILABLE", "This server cannot seal a Review; nothing was built.");
    const readTicket = readEarnProExtraTicket(ticket, env, issuedAt);

    const summary: EarnProRepositionSummary = {
      action: "reposition",
      withdrawn: amountsOf(pier, expectedX.toString(), expectedY.toString()),
      goesIn: amountsOf(pier, opened.deposit.xRaw, opened.deposit.yRaw),
      bandBps,
      lowerPrice: priceOfTick(plan.tickLowerId, pier.x.decimals, pier.y.decimals),
      upperPrice: priceOfTick(plan.tickUpperId, pier.x.decimals, pier.y.decimals),
      ranges: opened.shape.ranges.length,
      swap: swapSummary,
      networkLamports: allSteps.reduce((sum, step) => sum + step.feeLamports, 0),
      depositLamports: opened.rentLamports - opened.rentReturnedLamports,
      position: opened.position,
      nftMint: newNftMint,
      oldNftMint: input.nftMint,
    };

    return {
      ok: true,
      value: {
        network: gate.network,
        action: "reposition",
        ticket,
        transactions: allSteps.map((step) => step.wireBase64),
        expiresAt: readTicket.ok ? readTicket.ticket.expiresAt : issuedAt,
        summary,
      },
    };
  } catch (error) {
    return failureOf(error);
  }
}

/* ── shared relay for DLMM Pro extra actions (`reposition` and `zap_out`) ────────────────────────────────────── */

const RELAY_MS = 45_000;
const CALL_MS = 8_000;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The endpoint did not answer in time.")), Math.max(1, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function landed(
  connection: Connection,
  signature: string,
  deadline: number,
  pollMs: number,
): Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>> {
  while (Date.now() < deadline) {
    const status = await within(connection.getSignatureStatuses([signature]), Math.min(CALL_MS, Math.max(1, deadline - Date.now()))).then(
      (answer) => answer.value[0],
      () => undefined,
    );
    if (status?.err) return { state: "FAILED", reason: JSON.stringify(status.err).slice(0, 200) };
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return { state: "LANDED", reason: null };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { state: "UNKNOWN", reason: null };
}

export type EarnProExtraRelayDeps = EarnProDeps &
  Readonly<{
    lookupTables?: (connection: Connection, addresses: readonly string[]) => Promise<readonly AddressLookupTableAccount[] | null>;
  }>;

async function readLookupTables(connection: Connection, addresses: readonly string[]): Promise<readonly AddressLookupTableAccount[] | null> {
  if (addresses.length === 0) return [];
  const tables = await Promise.all(
    addresses.map((address) => within(connection.getAddressLookupTable(new PublicKey(address)), CALL_MS).then((answer) => answer.value, () => null)),
  );
  return tables.every((table) => table !== null) ? (tables as AddressLookupTableAccount[]) : null;
}

/**
 * Relays wallet-signed bytes for DLMM Pro `reposition` or `zap_out` once each, in order, stopping on the first failure.
 * Never holds back `zap_out` when `RYNTRA_EARN_PRO_STOP` is set.
 */
export async function submitEarnProExtra(
  body: unknown,
  deps: EarnProExtraRelayDeps = {},
): Promise<Readonly<{ ok: true; value: LiquidityRelay & Readonly<{ action: EarnProExtraAction; nftMint: string; newNftMint: string | null }> }> | EarnProFailure> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  if (!body || typeof body !== "object") return fail(400, "BAD_REQUEST", "A relay takes a ticket and the signed transactions.");
  const { ticket: sealed, signed } = body as Record<string, unknown>;
  if (!Array.isArray(signed)) return fail(400, "BAD_REQUEST", "A relay takes a ticket and the signed transactions.");
  const read = readEarnProExtraTicket(sealed, env, now());
  if (!read.ok) {
    return read.code === "TICKET_EXPIRED"
      ? fail(410, "TICKET_EXPIRED", "The Review is older than its transactions; review again.")
      : fail(400, "TICKET_INVALID", "The Review's ticket is not one this server sealed.");
  }
  const { ticket } = read;
  const gate = earnProGate(env);
  if (!gate.open || gate.network !== ticket.network) return fail(404, "EARN_PRO_CLOSED", "Earning on DLMM Pro is not served here.");
  /* Emergency stop holds reposition (opens a new range) but NEVER holds zap_out (exit). */
  if (ticket.action === "reposition" && earnProStopped(env)) return fail(403, "EARN_PRO_STOPPED", "New money is stopped for now. Nothing was sent.");

  const cosigners = openCosigners(ticket.cosign, env);
  if (!cosigners) return fail(400, "TICKET_INVALID", "The Review's ticket is not one this server sealed.");
  const connection = deps.connection ?? earnProConnection(gate.network);
  const tables = ticket.lookups?.length ? await (deps.lookupTables ?? readLookupTables)(connection, ticket.lookups) : [];
  if (!tables) return fail(503, "UNAVAILABLE", "Address lookup tables could not be read; nothing was sent.");

  const checked = checkEarnProExtraSigned(ticket, signed, cosigners, tables);
  if (!checked.ok) {
    return fail(422, checked.code, checked.code === "NOT_SIGNED" ? "A signature is missing or does not match." : "The signed bytes are not the ones Review showed.");
  }

  const deadline = Date.now() + (deps.relayMs ?? RELAY_MS);
  const results: { signature: string; state: RelayState; reason: string | null }[] = checked.signatures.map((signature) => ({
    signature,
    state: "NOT_SENT",
    reason: null,
  }));
  for (const [index, wire] of checked.wires.entries()) {
    const result = results[index]!;
    if (Date.now() >= deadline) break;
    try {
      await within(
        connection.sendRawTransaction(Buffer.from(wire, "base64"), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 3 }),
        Math.min(CALL_MS, Math.max(1, deadline - Date.now())),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : "refused";
      if (/simulation failed|preflight|blockhash not found/i.test(message) && !/already been processed|AlreadyProcessed/i.test(message)) {
        result.state = "FAILED";
        result.reason = message;
        if (index === 0) {
          return fail(422, /blockhash not found/i.test(message) ? "TICKET_EXPIRED" : "SIMULATION_FAILED", "The network refused the transaction before it was sent. Nothing moved.");
        }
        break;
      }
    }
    const answer = await landed(connection, result.signature, deadline, deps.pollMs ?? 1_500);
    result.state = answer.state;
    result.reason = answer.reason;
    if (answer.state !== "LANDED") break;
  }
  const settled = results.every((result) => result.state === "LANDED");
  return { ok: true, value: { results, settled, action: ticket.action, nftMint: ticket.nftMint, newNftMint: ticket.newNftMint } };
}
