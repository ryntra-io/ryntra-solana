/**
 * Single-position Zap Out to SOL for Meteora DLMM Pro positions:
 * withdraws all unlocked liquidity + collects fees & rewards, then converts the withdrawn non-SOL coin to SOL in
 * one Wallet Standard multi-tx approval.
 *
 * Security invariants:
 * - Exit path: never blocked by `RYNTRA_EARN_PRO_STOP`.
 * - On mainnet, prefers Meteora Zap `zapOutThroughJupiter` (reading `preUserTokenBalance` on chain so pre-existing
 *   wallet balances are never touched, applying Ryntra fee policy v2 on `/build`, verifying every instruction with
 *   `zapCallsOnly`, and holding the swap floor to `againstReference`).
 * - Falls back cleanly to an in-pool DLMM Pro swap (`venue.swap.instructionOf` with Ryntra referral) on devnet or
 *   when Jupiter has no route — sized strictly to `minOther` (guaranteed delivered by removal + fees).
 * - Sealed with HMAC ticket (`extra-ticket.ts`); partial landing leaves coins safely in the owner's wallet.
 */

import { Zap, getJupiterQuote, getJupiterSwapInstruction } from "@meteora-ag/zap-sdk-v2";
import {
  NATIVE_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
  type AddressLookupTableAccount,
  type Connection,
} from "@solana/web3.js";
import BN from "bn.js";

import { FEE_POLICY_V2, WRAPPED_SOL_MINT } from "../core/fee-policy.ts";
import { buildFeeFor, feePolicyInForce, flowOfSwap } from "../core/solana-swap/fee-route.server.ts";
import { decodeWire, MAX_TICKET_LOOKUPS } from "../liquidity/studio/ticket.ts";
import { ZAP_SWAP_SLIPPAGE_BPS } from "../liquidity/studio/zap.ts";
import { againstReference, zapCallsOnly, ZAP_IX, ZAP_PROGRAM } from "../liquidity/studio/zap-check.ts";
import { resolveJupiterSwapEndpoint } from "../solana/quotes.ts";
import { createSolanaRpcHandle } from "../solana/rpc.ts";
import { LEAVE_BAND_BPS, type EarnProDeps, type EarnProFailure, type EarnProFailureCode } from "./actions.server.ts";
import { SOL_MINT } from "./coins.ts";
import { digestOfExtra, issueEarnProExtraTicket, readEarnProExtraTicket } from "./extra-ticket.ts";
import { earnProGate, type EarnProNetwork } from "./gate.ts";
import { readPier, type ProPier } from "./piers.server.ts";
import { wrapPoolSwapTx } from "./reposition.server.ts";
import { MAX_TICKET_MESSAGES, ticketKeyHere } from "./ticket.ts";
import { DlmmProRefusal, earnProConnection, earnProVenue, type DlmmProBuild, type DlmmProRefusalCode } from "./venue.server.ts";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const isAddress = (value: unknown): value is string => typeof value === "string" && ADDRESS.test(value);
const fail = (status: number, code: EarnProFailureCode, reason: string): EarnProFailure => ({ ok: false, status, code, reason });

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

export type EarnProZapOutInput = Readonly<{
  owner: string;
  pool: string;
  nftMint: string;
}>;

export function parseEarnProZapOut(body: unknown): EarnProZapOutInput | null {
  if (!body || typeof body !== "object") return null;
  const { owner, pool, nftMint } = body as Record<string, unknown>;
  if (!isAddress(owner) || !isAddress(pool) || !isAddress(nftMint)) return null;
  return { owner, pool, nftMint };
}

export type EarnProZapOutSummary = Readonly<{
  action: "zap_out";
  /** Estimated total SOL arriving in the owner's wallet (direct SOL withdrawn + swap output). */
  expectedSolLamports: string;
  /** Conservative minimum SOL arriving across the removal & swap slippage bands. */
  minSolLamports: string;
  swap: Readonly<{
    route: "jupiter" | "pool" | "none";
    inMint: string;
    inSymbol: string;
    inRaw: string;
    expectedOutLamports: string;
    minOutLamports: string;
    feeBps: number;
  }>;
  bandBps: number;
  networkLamports: number;
  rewards: readonly Readonly<{ mint: string; symbol: string | null; leastRaw: string }>[];
}>;

export type EarnProZapOutReview = Readonly<{
  network: EarnProNetwork;
  action: "zap_out";
  ticket: string;
  transactions: readonly string[];
  expiresAt: number;
  summary: EarnProZapOutSummary;
}>;

export type JupiterZapOutBuilder = (args: Readonly<{
  connection: Connection;
  owner: string;
  pier: ProPier;
  otherMint: string;
  otherDecimals: number;
  expectedOther: bigint;
  capOther: bigint;
  blockhash: string;
}>) => Promise<Readonly<{
  wireBase64: string;
  feeLamports: number;
  expectedOutLamports: bigint;
  minOutLamports: bigint;
  feeBps: number;
  lookupTables: readonly AddressLookupTableAccount[];
}> | null>;

export type EarnProZapOutDeps = EarnProDeps & Readonly<{ jupiterZapOut?: JupiterZapOutBuilder }>;

const SDK_MS = 8_000;
const PACKET_BYTES = 1_232;
const ZAP_OUT_UNITS = 500_000;
const ZAP_OUT_UNIT_PRICE = 10_000;
const ZAP_OUT_MAX_ACCOUNTS = 40;

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), Math.max(1, ms));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

async function zapOutFeeFor(inMint: string): Promise<Readonly<{ bps: number; account: string }> | null> {
  if (feePolicyInForce() !== "v2") return null;
  const flow = await flowOfSwap(inMint, WRAPPED_SOL_MINT).catch(() => null);
  if (!flow || FEE_POLICY_V2[flow].lane !== "BUILD" || FEE_POLICY_V2[flow].bps <= 0) return null;
  const read = await buildFeeFor(flow, inMint, WRAPPED_SOL_MINT, createSolanaRpcHandle({ network: "mainnet" })).catch(() => null);
  if (!read?.ok || !read.fee) return null;
  return { bps: read.fee.bps, account: read.fee.account };
}

/**
 * Mainnet Jupiter Zap Out leg: swaps 100% of the newly withdrawn non-SOL delta (`balance_after - preUserTokenBalance`)
 * into SOL, checked against pool reference price (`againstReference`) and instruction-verified (`zapCallsOnly`).
 */
const defaultJupiterZapOut: JupiterZapOutBuilder = async ({ connection, owner, pier, otherMint, otherDecimals, expectedOther, capOther, blockhash }) => {
  const endpoint = resolveJupiterSwapEndpoint({ access: "production" });
  const apiKey = endpoint.ok ? endpoint.authorizationHeaders()["x-api-key"] : null;
  if (!apiKey) return null;
  const config = { jupiterApiUrl: "https://api.jup.ag", jupiterApiKey: apiKey };
  const mintInfo = await within(connection.getAccountInfo(new PublicKey(otherMint), "confirmed"), SDK_MS).catch(() => null);
  if (!mintInfo) return null;
  const otherProgram = mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID) ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID;
  const user = new PublicKey(owner);
  const otherAta = getAssociatedTokenAddressSync(new PublicKey(otherMint), user, true, otherProgram);
  const preInfo = await within(connection.getAccountInfo(otherAta, "confirmed"), SDK_MS).catch(() => undefined);
  if (preInfo === undefined) return null;
  const pre = preInfo && preInfo.data.length >= 72 ? Buffer.from(preInfo.data.subarray(64, 72)).readBigUInt64LE(0) : 0n;

  const fee = await zapOutFeeFor(otherMint);
  const queryParams: Record<string, string | number | boolean> = {
    slippageBps: ZAP_SWAP_SLIPPAGE_BPS,
    maxAccounts: ZAP_OUT_MAX_ACCOUNTS,
  };
  if (fee) Object.assign(queryParams, { platformFeeBps: fee.bps, feeAccount: fee.account });

  const quote = await within(
    getJupiterQuote({ inputMint: new PublicKey(otherMint), outputMint: NATIVE_MINT, amount: new BN(expectedOther.toString()), user, queryParams }, config),
    SDK_MS,
  ).catch(() => null);
  if (!quote || !/^\d+$/.test(quote.outAmount) || !/^\d+$/.test(quote.otherAmountThreshold)) return null;

  const outAmount = BigInt(quote.outAmount);
  const fromSlippage = (outAmount * BigInt(10_000 - quote.slippageBps)) / 10_000n;
  const stated = BigInt(quote.otherAmountThreshold);
  const floor = stated < fromSlippage ? stated : fromSlippage;
  if (floor <= 0n) return null;

  /* Reference price check using the pool's own SOL/other rate (1 SOL = 1 unit, other = otherInSol). */
  const otherInSol = pier.solIsX ? (pier.price > 0 ? 1 / pier.price : null) : pier.price > 0 ? pier.price : null;
  const priced = againstReference({
    inAmount: expectedOther,
    inDecimals: otherDecimals,
    inUsd: otherInSol,
    floor,
    outDecimals: 9,
    outUsd: 1,
    feeBps: fee?.bps ?? 0,
    slippageBps: ZAP_SWAP_SLIPPAGE_BPS,
  });
  if (!priced.ok) return null;

  const route = await within(getJupiterSwapInstruction(user, quote, config), SDK_MS).catch(() => null);
  if (!route) return null;

  const zap = new Zap(connection, config);
  const built = await within(
    zap.zapOutThroughJupiter({
      user,
      inputMint: new PublicKey(otherMint),
      outputMint: NATIVE_MINT,
      inputTokenProgram: otherProgram,
      outputTokenProgram: TOKEN_PROGRAM_ID,
      jupiterSwapResponse: route,
      maxSwapAmount: new BN(capOther.toString()),
      percentageToZapOut: 100,
    }),
    SDK_MS,
  ).catch(() => null);
  if (!built) return null;

  /* Verify `preUserTokenBalance` written by the SDK matches the exact balance we read before withdrawal. */
  const zapIx = built.instructions.find((ix) => ix.programId.toBase58() === ZAP_PROGRAM && Buffer.from(ix.data).subarray(0, 8).equals(ZAP_IX.zapOut));
  if (!zapIx || zapIx.data.length < 27) return null;
  const writtenPre = Buffer.from(zapIx.data).readBigUInt64LE(11);
  if (writtenPre !== pre) return null;

  const budget = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: ZAP_OUT_UNITS }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: ZAP_OUT_UNIT_PRICE }),
  ];
  const instructions = [...budget, ...built.instructions];
  const checked = zapCallsOnly(instructions, owner, {
    owner,
    pool: pier.address,
    mintX: otherMint,
    mintY: SOL_MINT,
    programX: otherProgram.toBase58(),
    programY: TOKEN_PROGRAM_ID.toBase58(),
    action: "zap_rest",
    position: null,
    fee,
    swap: { maxIn: capOther, floor },
  });
  if (!checked.ok || checked.swaps !== 1) return null;

  const message = new TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions }).compileToV0Message([
    ...built.addressLookupTableAccounts,
  ]);
  const bytes = new VersionedTransaction(message).serialize();
  if (bytes.length > PACKET_BYTES) return null;
  const wireBase64 = Buffer.from(bytes).toString("base64");
  const used = new Set(message.addressTableLookups.map((lookup) => lookup.accountKey.toBase58()));
  const lookupTables = built.addressLookupTableAccounts.filter((table) => used.has(table.key.toBase58()));
  if (lookupTables.length > MAX_TICKET_LOOKUPS) return null;
  if (!decodeWire(wireBase64, lookupTables)) return null;

  return {
    wireBase64,
    feeLamports: 5_000 + Math.ceil((ZAP_OUT_UNITS * ZAP_OUT_UNIT_PRICE) / 1_000_000),
    expectedOutLamports: outAmount,
    minOutLamports: floor,
    feeBps: fee?.bps ?? 0,
    lookupTables,
  };
};

const nothing = async <T>(work: () => Promise<T>): Promise<T | null> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof DlmmProRefusal && error.code === "NOTHING_TO_DO") return null;
    throw error;
  }
};

/** Builds and seals a DLMM Pro single-position Zap Out to SOL review. */
export async function reviewEarnProZapOut(
  input: EarnProZapOutInput,
  deps: EarnProZapOutDeps = {},
): Promise<Readonly<{ ok: true; value: EarnProZapOutReview }> | EarnProFailure> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const gate = earnProGate(env);
  if (!gate.open) return fail(404, "EARN_PRO_CLOSED", "Earning on DLMM Pro is not served here.");
  /* Exit is never blocked by emergency stop. */
  if (!ticketKeyHere(env)) return fail(503, "UNAVAILABLE", "This server cannot seal a Review; nothing was built.");

  const connection = deps.connection ?? earnProConnection(gate.network);
  const venue = deps.venue ?? earnProVenue(gate.network, connection, env);

  try {
    const read = await readPier(gate.network, input.pool, {
      env,
      connection,
      venue,
      now,
      priced: false,
      ...(deps.stocks ? { stocks: deps.stocks } : {}),
    });
    if (!read) return fail(404, "NOT_A_PIER", "No DLMM Pro pier lives at this address.");
    const { pier } = read;
    const blockhash = await connection.getLatestBlockhash("confirmed");
    const shared = { blockhash };
    const at = { pool: input.pool, nftMint: input.nftMint, owner: input.owner };

    const removal = await nothing(() => venue.positions.remove({ ...at, bps: 10_000, slippageBps: LEAVE_BAND_BPS }, shared));
    const fees = await nothing(() => venue.positions.collect(at, shared));
    const rewards: { build: DlmmProBuild; mint: string; symbol: string | null; leastRaw: string }[] = [];
    for (const reward of pier.rewards) {
      const build = await nothing(() => venue.rewards.collect({ ...at, index: reward.index }, shared));
      if (build) rewards.push({ build, mint: build.rewardMint, symbol: reward.symbol, leastRaw: build.accruedRaw });
    }
    const baseSteps: { wireBase64: string; feeLamports: number }[] = [
      ...(removal ? [{ wireBase64: removal.wireBase64, feeLamports: removal.feeLamports }] : []),
      ...(fees ? [{ wireBase64: fees.wireBase64, feeLamports: fees.feeLamports }] : []),
      ...rewards.map((item) => ({ wireBase64: item.build.wireBase64, feeLamports: item.build.feeLamports })),
    ];
    if (baseSteps.length === 0) return fail(409, "NOTHING_TO_DO", "The position holds nothing to take out.");

    const other = pier.solIsX ? pier.y : pier.x;
    const expectedSolDirect =
      BigInt(pier.solIsX ? (removal?.expected.xRaw ?? "0") : (removal?.expected.yRaw ?? "0")) +
      BigInt(pier.solIsX ? (fees?.expected.xRaw ?? "0") : (fees?.expected.yRaw ?? "0"));
    const minSolDirect =
      BigInt(pier.solIsX ? (removal?.minimum.xRaw ?? "0") : (removal?.minimum.yRaw ?? "0")) +
      BigInt(pier.solIsX ? (fees?.expected.xRaw ?? "0") : (fees?.expected.yRaw ?? "0"));
    const expectedOther =
      BigInt(pier.solIsX ? (removal?.expected.yRaw ?? "0") : (removal?.expected.xRaw ?? "0")) +
      BigInt(pier.solIsX ? (fees?.expected.yRaw ?? "0") : (fees?.expected.xRaw ?? "0"));
    const minOther =
      BigInt(pier.solIsX ? (removal?.minimum.yRaw ?? "0") : (removal?.minimum.xRaw ?? "0")) +
      BigInt(pier.solIsX ? (fees?.expected.yRaw ?? "0") : (fees?.expected.xRaw ?? "0"));

    let swapStep: { wireBase64: string; feeLamports: number } | null = null;
    let lookupTables: readonly AddressLookupTableAccount[] = [];
    let swapSummary: EarnProZapOutSummary["swap"] = {
      route: "none",
      inMint: other.mint,
      inSymbol: other.symbol,
      inRaw: "0",
      expectedOutLamports: "0",
      minOutLamports: "0",
      feeBps: 0,
    };

    if (expectedOther > 0n) {
      const capOther = (expectedOther * 102n) / 100n + 1n;
      const jupiterBuilder = deps.jupiterZapOut ?? (gate.network === "mainnet" ? defaultJupiterZapOut : null);
      const jup = jupiterBuilder
        ? await jupiterBuilder({
            connection,
            owner: input.owner,
            pier,
            otherMint: other.mint,
            otherDecimals: other.decimals,
            expectedOther,
            capOther,
            blockhash: blockhash.blockhash,
          })
        : null;

      if (jup) {
        swapStep = { wireBase64: jup.wireBase64, feeLamports: jup.feeLamports };
        lookupTables = jup.lookupTables;
        swapSummary = {
          route: "jupiter",
          inMint: other.mint,
          inSymbol: other.symbol,
          inRaw: expectedOther.toString(),
          expectedOutLamports: jup.expectedOutLamports.toString(),
          minOutLamports: jup.minOutLamports.toString(),
          feeBps: jup.feeBps,
        };
      } else if (minOther > 0n) {
        /* Fallback: in-pool swap of the guaranteed minimum withdrawn non-SOL amount (devnet or unrouted pairs). */
        const builtSwap = await venue.swap.instructionOf({
          pool: input.pool,
          inputMint: other.mint,
          amountInRaw: minOther.toString(),
          slippageBps: LEAVE_BAND_BPS,
          wallet: input.owner,
        });
        const wrapped = await wrapPoolSwapTx({
          connection,
          owner: new PublicKey(input.owner),
          inputMint: new PublicKey(other.mint),
          outputMint: NATIVE_MINT,
          amountInRaw: minOther,
          instruction: builtSwap.instruction,
          units: builtSwap.units,
          blockhash: blockhash.blockhash,
        });
        swapStep = wrapped;
        swapSummary = {
          route: "pool",
          inMint: other.mint,
          inSymbol: other.symbol,
          inRaw: minOther.toString(),
          expectedOutLamports: builtSwap.quote.amountOutRaw,
          minOutLamports: builtSwap.quote.minimumOutRaw,
          feeBps: builtSwap.quote.fee.bps,
        };
      }
    }

    const allSteps = swapStep ? [...baseSteps, swapStep] : baseSteps;
    if (allSteps.length > MAX_TICKET_MESSAGES) {
      return fail(422, "REFUSED", "Exiting to SOL needs more transactions than one approval takes.");
    }
    const messages = allSteps.map((step, index) => digestOfExtra(step.wireBase64, swapStep && index === allSteps.length - 1 ? lookupTables : []));
    if (messages.some((digest) => digest === null)) {
      return fail(503, "UNAVAILABLE", "A built transaction could not be read back; nothing is offered.");
    }

    const issuedAt = now();
    const lookups = lookupTables.length ? { lookups: lookupTables.map((table) => table.key.toBase58()) } : {};
    const ticket = issueEarnProExtraTicket(
      {
        network: gate.network,
        owner: input.owner,
        action: "zap_out",
        pool: input.pool,
        nftMint: input.nftMint,
        newNftMint: null,
        messages: messages as string[],
        cosign: null,
        ...lookups,
      },
      env,
      issuedAt,
    );
    if (!ticket) return fail(503, "UNAVAILABLE", "This server cannot seal a Review; nothing was built.");
    const readTicket = readEarnProExtraTicket(ticket, env, issuedAt);

    const summary: EarnProZapOutSummary = {
      action: "zap_out",
      expectedSolLamports: (expectedSolDirect + BigInt(swapSummary.expectedOutLamports)).toString(),
      minSolLamports: (minSolDirect + BigInt(swapSummary.minOutLamports)).toString(),
      swap: swapSummary,
      bandBps: LEAVE_BAND_BPS,
      networkLamports: allSteps.reduce((sum, step) => sum + step.feeLamports, 0),
      rewards: rewards.map(({ mint, symbol, leastRaw }) => ({ mint, symbol, leastRaw })),
    };

    return {
      ok: true,
      value: {
        network: gate.network,
        action: "zap_out",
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
