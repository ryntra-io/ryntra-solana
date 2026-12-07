/**
 * Two-leg Solana funding carry bot orchestration service:
 * - Entry Review & Submit: Phoenix FOK short (+ optional USDC margin deposit) + Spot Buy
 *   (DFlow Equities RFQ or DFlow Spot first, Jupiter fallback via `fee-route.server.ts`) +
 *   pre-signed conditional Phoenix `ReduceOnly` unwind transaction under ONE wallet approval.
 *   If Leg 2 fails after Leg 1 lands, Leg 3 closes Leg 1 immediately with zero extra signing.
 * - Strict 2x entry profitability gate verified against live Phoenix + swap quotes.
 * - Exit / Unwind Review & Submit: always open regardless of `RYNTRA_FUNDING_BOT=closed`.
 * - Shadow mode («Тінь»): runs the exact same rules on live mainnet prices with zero money.
 * - Monitoring tick: accrues shadow funding, auto-closes triggered shadow positions, flags
 *   triggered live positions (`exit_due`), and emits deduplicated inbox/Telegram/push alerts.
 */

import { randomUUID } from "node:crypto";

import { createPhoenixClient, Side, type PhoenixClient } from "@ellipsis-labs/rise";
import { ComputeBudgetProgram, Connection, PublicKey, Transaction } from "@solana/web3.js";

import { getGuardRuntime } from "../../guard/runtime.ts";
import type { GuardStore } from "../../guard/store.ts";
import { signatureStates } from "../../liquidity/studio/actions.ts";
import { claimTrigger, inboxOf, newInboxId, readPreferences, type InboxRecord } from "../../monitoring/store.ts";
import { enqueue, inboxKeyOf } from "../../monitoring/apply.ts";
import { readRefereeDiscountBps } from "../../core/referee-discount.ts";
import { chooseExecutableOrder } from "../../core/solana-swap/fee-route.server.ts";
import { takerOutputOf } from "../../core/solana-swap/guard.ts";
import { equitiesExecute, equitiesOrder } from "../../core/venues/dflow-equities/lane.server.ts";
import { USDC_MINT, WRAPPED_SOL_MINT } from "../../core/fee-policy.ts";
import { loadedDataLimit, PRIORITY_MICRO_LAMPORTS } from "../../phoenix/collateral-actions.ts";
import { admitCollateral, web3Instruction, type KitInstruction } from "../../phoenix/collateral.ts";
import { PHOENIX_API_URL, type FuturesAccount } from "../../phoenix/market-data.ts";
import { parseExchangeSnapshot } from "../../phoenix/snapshot.ts";
import {
  admitOrders,
  builderOf,
  marketPacket,
  orderCallsOnly,
  ticksFromUsd,
  worstPriceUsd,
  type PlanStep,
} from "../../phoenix/orders.ts";
import { lotsFromUnits, unitsTextFromLots } from "../../phoenix/orders-model.ts";
import { getJson, readFuturesAccount, readFuturesMarkets } from "../../phoenix/read.server.ts";
import { marketFactsFrom, traderFactsFrom } from "../../phoenix/orders-facts.ts";
import { sendSigned } from "../../phoenix/send.ts";
import { proveBuildFee } from "../../solana/build-fee-proof.ts";
import { resolveSolanaLaneState } from "../../solana/lane-state.ts";
import { executeJupiterOrder, resolveJupiterSwapEndpoint } from "../../solana/quotes.ts";
import { readRentParameters, simulatedAccountStates } from "../../solana/rent.ts";
import { createSolanaRpcHandle, resolveEndpoints, withRpcDiscipline } from "../../solana/rpc.ts";
import { verifyPresignedCoSigners } from "../../solana/signature.ts";
import { assessSwapSimulationEffects } from "../../solana/swap-effect-firewall.ts";
import { inspectJupiterSwapTransaction } from "../../solana/swap-transaction-check.ts";
import { simulationStateAddressesOf } from "../../solana/swap-wire.ts";
import { setLoadedAccountsDataSizeLimit } from "../../solana/v1-tx.ts";
import { readSpotMarket } from "../../spot/markets.server.ts";
import { resolveServiceFeeConfig } from "../../swap/service-fee.server.ts";
import {
  computeFundingAccrualUsd,
  computeFundingEconomics,
  computePositionValuation,
  evaluateExitRules,
  FUNDING_BOT_ENV,
  fundingBotOpen,
  usdToMicroRaw,
  validateFundingTerms,
  type FundingEconomics,
  type FundingExitTrigger,
  type FundingOpportunity,
  type FundingPositionRecord,
  type FundingPositionValuation,
  type FundingRules,
  type FundingSpotRoute,
  type LiveLegSnapshot,
} from "./model.ts";
import { FUNDING_BOT_TRIGGER_PREFIX, fundingAlertText, fundingBotExitHref, type FundingAlertReason } from "./notes.ts";
import { findFundingOpportunity, scanFundingOpportunities } from "./opportunities.server.ts";
import {
  claimFundingTicketOnce,
  fundingTicketKeyConfigured,
  issueFundingTicket,
  newFundingTicketId,
  phoenixSemanticDigest,
  readFundingTicket,
  readReviewedSpotWire,
  saveReviewedSpotWire,
  verifySignedPhoenixWire,
  verifySignedSpotWire,
  verifySignedWire,
  wireMessageDigest,
  type FundingEntryTicketPayload,
  type FundingExitTicketPayload,
  type FundingSpotSubmitMode,
} from "./ticket.server.ts";
import { verifyFundingEntryBytes, verifyFundingExitBytes } from "./verify-client.ts";

/* ---------------------------------------------------------------- constants */

export const FUNDING_BOT_COLLECTION = "fundingBots";
const WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CALL_MS = 10_000;
const LEG_RELAY_BUDGET_MS = 15_000;
const RELAY_DEADLINE_MS = 45_000;
const POLL_FAST_MS = 500;
const POLL_SLOW_MS = 1_500;
const REVIEW_TTL_STANDARD_MS = 35_000;
const REVIEW_TTL_EQUITIES_RFQ_MS = 22_000;
const UNWIND_COMPUTE_UNITS = 400_000;
const UNWIND_LOADED_LIMIT = 8_000_000;
const UNWIND_MIN_SLIPPAGE_BPS = 250;
const UNWIND_MAX_SLIPPAGE_BPS = 2_500;
const ALERT_COOLDOWN_MS = 30 * 60_000;
const NATIVE_SOL_EXIT_RESERVE_LAMPORTS = 10_000_000n;
const LEG1_RECONCILE_GRACE_MS = 120_000;
const SOLANA_PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
const rpcConnections = new Map<string, Connection>();

function fundingConnections(): readonly Connection[] {
  const urls = [...new Set([...resolveEndpoints("mainnet").map((endpoint) => endpoint.url), SOLANA_PUBLIC_RPC])];
  return urls.map((url) => {
    const known = rpcConnections.get(url) ?? new Connection(url, { commitment: "confirmed", disableRetryOnRateLimit: true });
    rpcConnections.set(url, known);
    return known;
  });
}

async function readSafeExchangeSnapshot() {
  const response = await fetch(`${PHOENIX_API_URL}/v1/exchange/snapshot`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(CALL_MS),
  });
  if (!response.ok) throw new Error(`Phoenix snapshot HTTP ${response.status}.`);
  const raw: unknown = await response.json();
  /* What the SDK's schema cannot read in one entry is set aside, as for every other Phoenix build (`phoenix/snapshot.ts`). */
  return parseExchangeSnapshot(raw).snapshot;
}

function createFundingPhoenixClient(builder: string | null): PhoenixClient {
  return createPhoenixClient({
    apiUrl: PHOENIX_API_URL,
    ws: false,
    ...(builder ? { flight: { builderAuthority: builder as never } } : {}),
    exchangeMetadata: {
      api: {
        api: {
          getSnapshot: readSafeExchangeSnapshot,
        },
      },
    } as never,
  });
}

type Env = Readonly<Record<string, string | undefined>>;

export type FundingFailure = Readonly<{ ok: false; status: number; code: string; reason: string; economics?: FundingEconomics }>;
const fail = (status: number, code: string, reason: string, extra?: Readonly<{ economics?: FundingEconomics }>): FundingFailure => ({
  ok: false,
  status,
  code,
  reason,
  ...(extra ?? {}),
});

/* ------------------------------------------------------------ Guard store */

const positionKey = (owner: string, id: string): string => `p:${owner}:${id}`;
const ownerPrefix = (owner: string): string => `p:${owner}:`;

export async function listOwnerPositions(store: GuardStore, owner: string): Promise<readonly FundingPositionRecord[]> {
  const rows = await store.collection<FundingPositionRecord>(FUNDING_BOT_COLLECTION).valuesWithPrefix(ownerPrefix(owner));
  return rows
    .filter((row): row is FundingPositionRecord => Boolean(row && typeof row.id === "string" && row.owner === owner))
    .sort((a, b) => {
      const aOpen = a.status !== "closed" ? 1 : 0;
      const bOpen = b.status !== "closed" ? 1 : 0;
      if (aOpen !== bOpen) return bOpen - aOpen;
      return b.openedAt - a.openedAt;
    });
}

export async function readOwnerPosition(store: GuardStore, owner: string, id: string): Promise<FundingPositionRecord | null> {
  const row = await store.collection<FundingPositionRecord>(FUNDING_BOT_COLLECTION).get(positionKey(owner, id));
  return row && row.owner === owner ? row : null;
}

export async function savePosition(store: GuardStore, record: FundingPositionRecord): Promise<void> {
  await store.collection<FundingPositionRecord>(FUNDING_BOT_COLLECTION).set(positionKey(record.owner, record.id), record);
}

/* ------------------------------------------------------------ RPC helpers */

async function readTokenRawBalance(connection: Connection, owner: string, mint: string): Promise<bigint | null> {
  try {
    const ownerKey = new PublicKey(owner);
    const mintKey = new PublicKey(mint);
    if (mint === WRAPPED_SOL_MINT) {
      const [nativeLamports, accounts] = await Promise.all([
        connection.getBalance(ownerKey, "confirmed"),
        connection.getParsedTokenAccountsByOwner(ownerKey, { mint: mintKey }, "confirmed"),
      ]);
      let wsolTotal = 0n;
      for (const entry of accounts.value) {
        const amount = entry.account.data.parsed?.info?.tokenAmount?.amount;
        if (typeof amount === "string" && /^\d{1,30}$/.test(amount)) {
          wsolTotal += BigInt(amount);
        }
      }
      const native = BigInt(Math.max(0, Math.floor(nativeLamports)));
      const spendableNative = native > NATIVE_SOL_EXIT_RESERVE_LAMPORTS ? native - NATIVE_SOL_EXIT_RESERVE_LAMPORTS : 0n;
      return spendableNative + wsolTotal;
    }
    const accounts = await connection.getParsedTokenAccountsByOwner(ownerKey, { mint: mintKey }, "confirmed");
    let total = 0n;
    for (const entry of accounts.value) {
      const amount = entry.account.data.parsed?.info?.tokenAmount?.amount;
      if (typeof amount === "string" && /^\d{1,30}$/.test(amount)) {
        total += BigInt(amount);
      }
    }
    return total;
  } catch {
    return null;
  }
}

async function waitForLanding(
  connection: Connection,
  signature: string,
  deadlineMs: number,
  pollMs?: number,
): Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>> {
  const start = Date.now();
  while (Date.now() < deadlineMs) {
    const [status] = await signatureStates(connection, [signature], Math.min(CALL_MS, Math.max(1_000, deadlineMs - Date.now()))).catch(() => [undefined]);
    if (status && status.state !== "UNKNOWN") return status;
    const step = pollMs ?? (Date.now() - start < 6_000 ? POLL_FAST_MS : POLL_SLOW_MS);
    await new Promise((resolve) => setTimeout(resolve, step));
  }
  return { state: "UNKNOWN", reason: null };
}

/**
 * Builds the pre-signed conditional unwind transaction (Phoenix ReduceOnly IOC market buy
 * for the exact opened `sizeLots`) sharing a fresh blockhash, verified byte-for-byte via
 * `orderCallsOnly` so it can NEVER open a naked long or touch any other market.
 */
async function buildConditionalUnwindWire(args: Readonly<{
  owner: string;
  symbol: string;
  sizeLots: bigint;
  markUsd: number;
  slippageBps: number;
  env: Env;
  connection: Connection;
}>): Promise<
  | Readonly<{ ok: true; wireBase64: string; orderbook: string; spline: string; builder: string | null }>
  | Readonly<{ ok: false; reason: string }>
> {
  const [configRead, statsRead, latest] = await Promise.all([
    getJson("/v1/view/exchange/markets"),
    getJson("/v1/markets/stats/latest"),
    args.connection.getLatestBlockhash("confirmed"),
  ]);
  if (!configRead.ok) return { ok: false, reason: "Phoenix market config unavailable for unwind build." };
  const facts = marketFactsFrom(configRead.value, statsRead.ok ? statsRead.value : null, args.symbol);
  if (!facts) return { ok: false, reason: "Phoenix market not found for unwind build." };

  const closeSlippage = Math.min(UNWIND_MAX_SLIPPAGE_BPS, Math.max(UNWIND_MIN_SLIPPAGE_BPS, args.slippageBps * 3));
  const worstUsd = worstPriceUsd("long", args.markUsd, closeSlippage);
  const worstTicks = ticksFromUsd(worstUsd.toFixed(12), facts.units, "ceil");
  if (!worstTicks || worstTicks <= 0n) return { ok: false, reason: "Could not compute unwind price ticks." };

  const packet = marketPacket(Side.Bid, args.sizeLots, worstTicks, true, true);
  const step: PlanStep = { ix: "market", packet };
  const builder = builderOf(args.env);
  const client = createFundingPhoenixClient(builder);
  try {
    const ix = (await client.ixs.buildPlaceMarketOrder({
      authority: args.owner as never,
      symbol: facts.symbol as never,
      orderPacket: packet,
    })) as unknown as KitInstruction;

    const tx = new Transaction({
      feePayer: new PublicKey(args.owner),
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: UNWIND_COMPUTE_UNITS }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }),
      setLoadedAccountsDataSizeLimit(loadedDataLimit(UNWIND_LOADED_LIMIT)),
      web3Instruction(ix),
    );

    const callsOk = orderCallsOnly(tx, {
      owner: args.owner,
      steps: [step],
      orderbook: facts.orderbook,
      spline: facts.spline,
      builder,
      signer: null,
      flightRoot: null,
    });
    if (!callsOk.ok) return { ok: false, reason: callsOk.reason };

    const wireBase64 = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    return { ok: true, wireBase64, orderbook: facts.orderbook, spline: facts.spline, builder };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "Failed to build unwind transaction." };
  } finally {
    client.dispose?.();
  }
}

/* ---------------------------------------------------------- spot leg builder */

type BuiltSpotLeg = Readonly<{
  wireBase64: string;
  route: FundingSpotRoute;
  submitMode: FundingSpotSubmitMode;
  allowMakerCoSigner: boolean;
  requestId: string | null;
  lastValidBlockHeight: string | null;
  inAmountRaw: string;
  outAmountRaw: string;
  minOutRaw: string;
  feeBps: number;
  priceImpactPct: number;
}>;

/**
 * Builds the spot leg (USDC -> asset on entry, asset -> USDC on exit):
 * - For equities during DFlow RFQ hours, attempts DFlow Equities (`rfq-sync` synchronous fill only,
 *   because a two-leg FOK hedge cannot wait on an async escrow).
 * - Otherwise (crypto or equities outside RFQ hours / async-only), routes through Ryntra's swap engine
 *   (`chooseExecutableOrder` with `dflowMode: "primary"`, so DFlow Spot is first and Jupiter is fallback),
 *   and passes the pre-sign transaction firewall (`inspectJupiterSwapTransaction`).
 */
async function buildSpotLeg(args: Readonly<{
  owner: string;
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
  preferEquitiesRfq: boolean;
  env: Env;
  store: GuardStore;
}>): Promise<Readonly<{ ok: true; value: BuiltSpotLeg }> | FundingFailure> {
  // 1. Try DFlow Equities RFQ sync when eligible.
  if (args.preferEquitiesRfq) {
    const eq = await equitiesOrder(
      { inputMint: args.inputMint, outputMint: args.outputMint, amountRaw: args.amountRaw, person: args.owner },
      { env: args.env, store: args.store },
    ).catch(() => null);
    if (eq?.ok && eq.filledInTransaction && eq.transactionBase64) {
      return {
        ok: true,
        value: {
          wireBase64: eq.transactionBase64,
          route: "dflow-equities",
          submitMode: "dflow-equities",
          allowMakerCoSigner: true,
          requestId: eq.key,
          lastValidBlockHeight: null,
          inAmountRaw: eq.youPayRaw,
          outAmountRaw: eq.youGetRaw,
          minOutRaw: eq.youGetRaw,
          feeBps: eq.feeBps,
          priceImpactPct: 0.05,
        },
      };
    }
  }

  // 2. Standard swap engine: DFlow primary, Jupiter fallback (`lib/core/solana-swap/fee-route.server.ts`).
  const endpoint = resolveJupiterSwapEndpoint({ access: "production", apiKey: args.env.RYNTRA_JUPITER_API_KEY ?? null });
  if (!endpoint.ok) {
    return fail(503, "SWAP_UNAVAILABLE", "Spot swap router is not configured on this deployment.");
  }
  const handle = createSolanaRpcHandle({ network: "mainnet" });
  const config = resolveServiceFeeConfig();
  const discountBps = await readRefereeDiscountBps(args.store, args.owner, { env: args.env }).catch(() => 0);

  const chosen = await chooseExecutableOrder(
    {
      inputMint: args.inputMint,
      outputMint: args.outputMint,
      amountRaw: args.amountRaw,
      taker: args.owner,
      slippageBps: args.slippageBps,
      endpoint,
      handle,
      config,
      feeDiscountBps: discountBps,
      txFormat: "v0",
    },
    { dflowMode: "primary" },
  );

  if (!chosen.ok) {
    return fail(422, `SPOT_${chosen.failure.code}`, chosen.failure.reason);
  }
  const order = chosen.order;
  if (!order.transactionBase64) {
    return fail(422, "SPOT_NO_TX", "Spot swap router returned no executable transaction.");
  }

  const check = await inspectJupiterSwapTransaction({
    wireBase64: order.transactionBase64,
    expectedTaker: args.owner,
    allowV1: false,
  });
  if (!check.ok) {
    return fail(409, `SPOT_${check.code}`, check.reason);
  }
  if (check.providerPresignedCount > 0) {
    const coSignerCheck = verifyPresignedCoSigners({
      signedWireBase64: order.transactionBase64,
      expectedTaker: args.owner,
      expectedPresignedCount: check.providerPresignedCount,
    });
    if (!coSignerCheck.ok) {
      return fail(409, `SPOT_${coSignerCheck.code}`, coSignerCheck.reason);
    }
  }

  // Run full simulation + semantic owner-effect firewall (exact parity with /api/solana/swap/order).
  const stateAddresses: readonly string[] = simulationStateAddressesOf(
    order.transactionBase64,
    check.staticAccounts,
    check.programs,
  );
  try {
    const [simResp, rent] = await Promise.all([
      withRpcDiscipline(handle, (abortSignal) =>
        handle.rpc
          .simulateTransaction(order.transactionBase64 as never, {
            encoding: "base64",
            sigVerify: false,
            replaceRecentBlockhash: false,
            innerInstructions: true,
            commitment: "confirmed",
            accounts: { encoding: "base64", addresses: stateAddresses as readonly never[] },
          })
          .send({ abortSignal }),
      ),
      readRentParameters(handle).catch(() => null),
    ]);
    if (simResp.value.err !== null && simResp.value.err !== undefined) {
      return fail(409, "SPOT_SIMULATION_FAILED", "Simulation of spot swap bytes failed.");
    }
    const effects = assessSwapSimulationEffects({
      order,
      staticAccountCount: check.staticAccountCount,
      staticAccounts: check.staticAccounts,
      topLevelPrograms: check.programs,
      nativeWrapRoundTrip: check.nativeWrapRoundTrip,
      nativeWrapCandidate: check.nativeWrapCandidate,
      tokenProgramIndices: check.tokenProgramIndices,
      simulation: simResp.value,
      accountStates: simulatedAccountStates(stateAddresses, simResp.value.accounts),
      rent,
    });
    if (!effects.ok) {
      return fail(409, `SPOT_EFFECT_${effects.code}`, effects.reason);
    }
    if (order.path === "BUILD_SUBMIT" && order.ryntraFeeAccount) {
      const feeProof = proveBuildFee({
        staticAccounts: check.staticAccounts,
        feeAccount: order.ryntraFeeAccount.account,
        expectedRaw: order.ryntraFee.amountRaw,
        innerInstructions: simResp.value.innerInstructions,
        bps: order.ryntraFee.basisPoints,
        takerOutputRaw: takerOutputOf(effects.proof, order.outputMint),
      });
      if (!feeProof.ok) {
        return fail(409, `SPOT_EFFECT_${feeProof.code}`, feeProof.reason);
      }
    }
  } catch (cause) {
    return fail(
      503,
      "SPOT_SIMULATION_UNAVAILABLE",
      `Could not simulate spot swap bytes: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }

  const route: FundingSpotRoute = order.provider === "dflow" ? "dflow" : "jupiter";
  const submitMode: FundingSpotSubmitMode = order.path === "BUILD_SUBMIT" ? "rpc" : "jupiter-execute";
  const impact = Number(order.priceImpactPct);

  return {
    ok: true,
    value: {
      wireBase64: order.transactionBase64,
      route,
      submitMode,
      allowMakerCoSigner: check.providerPresignedCount > 0,
      requestId: order.requestId ?? null,
      lastValidBlockHeight: order.lastValidBlockHeight !== null && order.lastValidBlockHeight !== undefined ? String(order.lastValidBlockHeight) : null,
      inAmountRaw: order.inAmountRaw,
      outAmountRaw: order.outAmountRaw,
      minOutRaw: order.minReceivedRaw,
      feeBps: order.ryntraFee.basisPoints,
      priceImpactPct: Number.isFinite(impact) ? Math.abs(impact) : 0.1,
    },
  };
}

/* ------------------------------------------------------------ entry review */

export type ReviewEntryInput = Readonly<{
  owner: string;
  symbol: string;
  notionalUsd: number;
  leverage: number;
  termDays: number;
  rules: FundingRules;
}>;

export type FundingEntryReviewResult = Readonly<{
  ok: true;
  symbol: string;
  name: string;
  assetClass: FundingOpportunity["assetClass"];
  spotMint: string;
  spotSymbol: string;
  spotDecimals: number;
  spotUiMultiplier: number;
  spotIssuer: string | null;
  spotRoute: FundingSpotRoute;
  orderbook: string;
  spline: string;
  builder: string | null;
  sizeLots: string;
  sizeUnits: number;
  spotAmountRaw: string;
  spotExpectedOutUnits: number;
  depositUsd: number;
  depositMicro: string;
  freeCollateralUsd: number;
  economics: FundingEconomics;
  allowDeposit: boolean;
  allowMakerCoSigner: boolean;
  /** Optional Phoenix account registration tx (null when already registered). */
  registerWire: string | null;
  /** Leg 1: Phoenix FOK short (+ optional USDC margin deposit). */
  perpShortWire: string;
  /** Leg 2: Spot buy via DFlow / DFlow Equities / Jupiter. */
  spotBuyWire: string;
  /** Leg 3: Conditional unwind — Phoenix reduce-only close if Leg 2 fails. */
  perpUnwindWire: string;
  ticket: string;
  expiresAt: number;
}>;

export async function reviewFundingEntry(
  input: ReviewEntryInput,
  deps: Readonly<{ env?: Env; store?: GuardStore; now?: () => number }> = {},
): Promise<FundingEntryReviewResult | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  if (!fundingBotOpen(env[FUNDING_BOT_ENV])) {
    return fail(503, "FUNDING_BOT_CLOSED", "New funding positions are paused. Closing existing positions remains open.");
  }
  if (!admitOrders(input.owner, env).ok) {
    return fail(503, "ORDERS_CLOSED", "New Phoenix orders are paused. Closing remains open.");
  }
  if (resolveSolanaLaneState("SWAP", env) !== "OPEN") {
    return fail(503, "SWAP_PAUSED", "Swapping is paused right now.");
  }
  if (!fundingTicketKeyConfigured(env)) {
    return fail(503, "UNAVAILABLE", "Review ticket signing is not configured on this deployment.");
  }
  if (!WALLET_RE.test(input.owner)) {
    return fail(400, "BAD_WALLET", "Not a valid Solana wallet address.");
  }

  const opportunity = await findFundingOpportunity(input.symbol, {
    notionalUsd: input.notionalUsd,
    leverage: input.leverage,
    termDays: input.termDays,
    env,
    now,
  });
  if (!opportunity) {
    return fail(404, "NO_MARKET", "No paired Phoenix + Solana spot funding market found for this symbol.");
  }
  if (!opportunity.tradableNow) {
    return fail(422, opportunity.unavailableReason ?? "MARKET_UNAVAILABLE", "This market is not tradable right now.");
  }

  const termsRefusal = validateFundingTerms(
    {
      symbol: opportunity.symbol,
      notionalUsd: input.notionalUsd,
      leverage: input.leverage,
      termDays: input.termDays,
      rules: input.rules,
    },
    opportunity.maxLeverage,
  );
  if (termsRefusal) {
    return fail(422, termsRefusal, `Invalid funding bot parameters: ${termsRefusal}.`);
  }

  // Preliminary 2x cost gate check before spending provider quote budgets.
  if (!opportunity.economics.worthTaking) {
    return fail(
      422,
      "NOTHING_WORTH_TAKING",
      "Expected funding does not cover round-trip entry and exit costs at least 2x.",
      { economics: opportunity.economics },
    );
  }

  const [connection] = fundingConnections();
  if (!connection) return fail(503, "RPC_UNAVAILABLE", "No Solana RPC endpoint configured.");

  // Compute exact Phoenix short size in whole base lots matching notionalUsd.
  const rawUnits = input.notionalUsd / opportunity.perpMarkUsd;
  const sizeLots = lotsFromUnits(rawUnits.toFixed(Math.max(0, opportunity.baseLotsDecimals) + 4), opportunity.baseLotsDecimals);
  if (!sizeLots || sizeLots <= 0n) {
    return fail(422, "AMOUNT_LOW", "Notional is below one base lot on Phoenix.");
  }
  const exactPerpUnits = Number(unitsTextFromLots(sizeLots, opportunity.baseLotsDecimals));
  const exactNotionalUsd = exactPerpUnits * opportunity.perpMarkUsd;
  const spotUsdcRaw = usdToMicroRaw(exactNotionalUsd);
  const requiredMarginMicro = BigInt(Math.ceil((exactNotionalUsd / input.leverage) * 1_000_000));

  // Read live Phoenix trader account + wallet USDC balance in parallel.
  const [accountRead, walletUsdcRaw] = await Promise.all([
    readFuturesAccount(input.owner, now).catch(() => null),
    readTokenRawBalance(connection, input.owner, USDC_MINT),
  ]);
  if (!accountRead || !accountRead.ok) {
    return fail(503, "PHOENIX_UNAVAILABLE", "Could not read your Phoenix account right now. Try again.");
  }
  const account = accountRead.value;
  const needsRegister = account.state === "none" || account.state === "uninitialized";
  if (needsRegister) {
    return fail(
      409,
      "PHOENIX_ACCOUNT_NEEDED",
      "Open a Phoenix trader account first (one-time setup), then enter both legs.",
    );
  }
  const margin = account.margin ?? null;
  const freeCollateralMicro =
    margin?.withdrawableMicro && /^\d{1,20}$/.test(margin.withdrawableMicro)
      ? BigInt(margin.withdrawableMicro)
      : margin?.portfolioUsd !== null && margin?.portfolioUsd !== undefined && margin?.initialMarginUsd !== null && margin?.initialMarginUsd !== undefined
        ? BigInt(Math.max(0, Math.floor((margin.portfolioUsd - margin.initialMarginUsd) * 1_000_000)))
        : account.collateralUsd !== null && account.collateralUsd !== undefined
          ? BigInt(Math.max(0, Math.floor(account.collateralUsd * 1_000_000)))
          : 0n;
  const freeCollateralUsd = Number(freeCollateralMicro) / 1_000_000;
  const depositMicro = requiredMarginMicro > freeCollateralMicro ? requiredMarginMicro - freeCollateralMicro : 0n;
  // Phoenix minimum deposit is $1 (1_000_000 micro) whenever a deposit is included.
  const finalDepositMicro = depositMicro > 0n && depositMicro < 1_000_000n ? 1_000_000n : depositMicro;

  if (finalDepositMicro > 0n && !admitCollateral(input.owner, env, "deposit").ok) {
    return fail(503, "DEPOSITS_CLOSED", "Phoenix collateral deposits are paused right now.");
  }

  const totalNeededUsdcRaw = BigInt(spotUsdcRaw) + finalDepositMicro;
  if (walletUsdcRaw !== null && walletUsdcRaw < totalNeededUsdcRaw) {
    return fail(
      409,
      "INSUFFICIENT_USDC",
      `Wallet needs ${(Number(totalNeededUsdcRaw) / 1_000_000).toFixed(2)} USDC for spot leg and Phoenix margin.`,
    );
  }

  const registerWire: string | null = null;

  // Build Leg 1 (Phoenix FOK short) and Leg 2 (Spot buy via DFlow/DFlow Equities/Jupiter) in parallel.
  const { reviewOrder } = await import("../../phoenix/orders.server.ts");
  const [perpReview, spotBuilt] = await Promise.all([
    reviewOrder({
      kind: "open",
      owner: input.owner,
      symbol: opportunity.symbol,
      side: "short",
      type: "market",
      tif: "fok",
      size: sizeLots.toString(),
      slippageBps: input.rules.slippageBps,
      ...(finalDepositMicro > 0n ? { deposit: finalDepositMicro.toString() } : {}),
    }),
    buildSpotLeg({
      owner: input.owner,
      inputMint: USDC_MINT,
      outputMint: opportunity.spotMint,
      amountRaw: spotUsdcRaw,
      slippageBps: input.rules.slippageBps,
      preferEquitiesRfq: opportunity.assetClass === "equity" && opportunity.equitiesRfqOpen === true,
      env,
      store,
    }),
  ]);

  if (!perpReview.ok) {
    return fail(perpReview.status, `PERP_${perpReview.code}`, perpReview.reason);
  }
  if (!spotBuilt.ok) {
    return spotBuilt;
  }

  // Re-verify strict 2x round-trip cost gate using ACTUAL live Phoenix + DFlow/Jupiter quote costs!
  const perpImpactBps = perpReview.value.impact ? Math.max(0, perpReview.value.impact.percent * 100) : opportunity.perpImpactBps;
  const spotOutUnits = (Number(spotBuilt.value.outAmountRaw) / 10 ** opportunity.spotDecimals) * opportunity.spotUiMultiplier;
  const impliedSpotUsd = spotOutUnits > 0 ? exactNotionalUsd / spotOutUnits : opportunity.spotPriceUsd;
  const liveEconomics = computeFundingEconomics({
    notionalUsd: exactNotionalUsd,
    leverage: input.leverage,
    termDays: input.termDays,
    fundingAnnualPct: opportunity.fundingAnnualPct,
    perpMarkUsd: perpReview.value.markUsd ?? opportunity.perpMarkUsd,
    spotPriceUsd: impliedSpotUsd,
    spotPerPerpUnit: opportunity.spotPerPerpUnit,
    perpTakerRate: perpReview.value.fees.takerRate ?? opportunity.takerRate,
    builderBps: perpReview.value.fees.builderBps,
    perpImpactBps,
    spotFeeBps: spotBuilt.value.feeBps,
    spotImpactBps: Math.max(0, spotBuilt.value.priceImpactPct * 100),
    maintenanceRatio: opportunity.maintenanceRatio,
  });

  if (!liveEconomics.worthTaking) {
    return fail(
      422,
      "NOTHING_WORTH_TAKING",
      "At live quotes, expected funding does not cover round-trip costs at least 2x.",
      { economics: liveEconomics },
    );
  }

  // Build Leg 3: Pre-signed conditional unwind (Phoenix ReduceOnly IOC buy for exact sizeLots).
  const unwindBuilt = await buildConditionalUnwindWire({
    owner: input.owner,
    symbol: opportunity.symbol,
    sizeLots,
    markUsd: perpReview.value.markUsd ?? opportunity.perpMarkUsd,
    slippageBps: input.rules.slippageBps,
    env,
    connection,
  });
  if (!unwindBuilt.ok) {
    return fail(503, "UNWIND_BUILD_FAILED", unwindBuilt.reason);
  }

  const perpShortWire = perpReview.value.transaction.wireBase64;
  const spotBuyWire = spotBuilt.value.wireBase64;
  const perpUnwindWire = unwindBuilt.wireBase64;

  // Verify ALL wire bytes locally with our exact client-side verifier before issuing the ticket.
  const byteCheck = verifyFundingEntryBytes({
    owner: input.owner,
    sizeLots: sizeLots.toString(),
    orderbook: unwindBuilt.orderbook,
    spline: unwindBuilt.spline,
    builder: unwindBuilt.builder,
    allowDeposit: finalDepositMicro > 0n,
    ...(finalDepositMicro > 0n ? { depositMicro: finalDepositMicro.toString() } : {}),
    allowMakerCoSigner: spotBuilt.value.allowMakerCoSigner,
    registerWire,
    perpShortWire,
    spotBuyWire,
    perpUnwindWire,
  });
  if (!byteCheck.ok) {
    return fail(500, "BYTE_CHECK_FAILED", byteCheck.reason);
  }

  const registerDigest = registerWire ? wireMessageDigest(registerWire) : null;
  const d1 = phoenixSemanticDigest(perpShortWire);
  const d2 = wireMessageDigest(spotBuyWire);
  const d3 = phoenixSemanticDigest(perpUnwindWire);
  if ((registerWire && !registerDigest) || !d1 || !d2 || !d3) {
    return fail(500, "DIGEST_FAILED", "Could not fingerprint reviewed transaction bytes.");
  }

  const issuedAt = now();
  const maxTtl = spotBuilt.value.route === "dflow-equities" ? REVIEW_TTL_EQUITIES_RFQ_MS : REVIEW_TTL_STANDARD_MS;
  const perpSignableMs =
    typeof perpReview.value.signableMs === "number" && Number.isFinite(perpReview.value.signableMs) && perpReview.value.signableMs >= 5_000
      ? perpReview.value.signableMs
      : maxTtl;
  const ttlMs = Math.min(maxTtl, perpSignableMs);
  const expiresAt = issuedAt + ttlMs;
  const ticketId = newFundingTicketId();

  const entryCostUsd = liveEconomics.roundTripCostUsd / 2;
  const estExitCostUsd = liveEconomics.roundTripCostUsd / 2;
  const ticketPayload: Omit<FundingEntryTicketPayload, "v" | "id" | "issuedAt" | "expiresAt"> = {
    action: "entry",
    owner: input.owner,
    symbol: opportunity.symbol,
    name: opportunity.name,
    assetClass: opportunity.assetClass,
    spotMint: opportunity.spotMint,
    spotSymbol: opportunity.spotSymbol,
    spotDecimals: opportunity.spotDecimals,
    spotUiMultiplier: opportunity.spotUiMultiplier,
    spotIssuer: opportunity.spotIssuer,
    spotPerPerpUnit: opportunity.spotPerPerpUnit,
    spotRoute: spotBuilt.value.route,
    spotSubmitMode: spotBuilt.value.submitMode,
    spotAllowMakerCoSigner: spotBuilt.value.allowMakerCoSigner,
    spotRequestId: spotBuilt.value.requestId,
    spotLastValidBlockHeight: spotBuilt.value.lastValidBlockHeight,
    notionalUsd: exactNotionalUsd,
    leverage: input.leverage,
    requiredMarginUsd: liveEconomics.requiredMarginUsd,
    depositMicro: finalDepositMicro.toString(),
    termDays: input.termDays,
    sizeLots: sizeLots.toString(),
    sizeUnits: exactPerpUnits,
    spotAmountRaw: spotBuilt.value.outAmountRaw,
    spotExpectedOutRaw: spotBuilt.value.outAmountRaw,
    spotMinOutRaw: spotBuilt.value.minOutRaw,
    entryPerpUsd: perpReview.value.markUsd ?? opportunity.perpMarkUsd,
    entrySpotUsd: impliedSpotUsd,
    entryBasisBps: liveEconomics.basisBps,
    entryFundingAnnualPct: opportunity.fundingAnnualPct ?? 0,
    entryCostUsd,
    estExitCostUsd,
    rules: input.rules,
    registerDigest,
    messages: [d1, d2, d3],
  };

  const ticket = issueFundingTicket(ticketPayload, env, issuedAt, ttlMs, ticketId);
  if (!ticket) return fail(503, "UNAVAILABLE", "Could not seal review ticket.");
  if (!spotBuilt.value.allowMakerCoSigner) {
    await saveReviewedSpotWire(store, ticketId, spotBuyWire, expiresAt).catch(() => null);
  }

  return {
    ok: true,
    symbol: opportunity.symbol,
    name: opportunity.name,
    assetClass: opportunity.assetClass,
    spotMint: opportunity.spotMint,
    spotSymbol: opportunity.spotSymbol,
    spotDecimals: opportunity.spotDecimals,
    spotUiMultiplier: opportunity.spotUiMultiplier,
    spotIssuer: opportunity.spotIssuer,
    spotRoute: spotBuilt.value.route,
    orderbook: unwindBuilt.orderbook,
    spline: unwindBuilt.spline,
    builder: unwindBuilt.builder,
    sizeLots: sizeLots.toString(),
    sizeUnits: exactPerpUnits,
    spotAmountRaw: spotBuilt.value.outAmountRaw,
    spotExpectedOutUnits: spotOutUnits,
    depositUsd: Number(finalDepositMicro) / 1_000_000,
    depositMicro: finalDepositMicro.toString(),
    freeCollateralUsd,
    economics: liveEconomics,
    allowDeposit: finalDepositMicro > 0n,
    allowMakerCoSigner: spotBuilt.value.allowMakerCoSigner,
    registerWire,
    perpShortWire,
    spotBuyWire,
    perpUnwindWire,
    ticket,
    expiresAt,
  };
}

/* ----------------------------------------------------------- spot relay helper */

async function relaySpotSignedTx(args: Readonly<{
  signedBase64: string;
  signature: string;
  mode: FundingSpotSubmitMode;
  requestId: string | null;
  connections: readonly Connection[];
  deadlineMs: number;
  env: Env;
  store: GuardStore;
}>): Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; signature: string; reason: string | null }>> {
  const [connection] = args.connections;
  if (!connection) return { state: "FAILED", signature: args.signature, reason: "RPC_UNAVAILABLE" };

  if (args.mode === "dflow-equities") {
    if (!args.requestId) return { state: "FAILED", signature: args.signature, reason: "MISSING_EQUITIES_KEY" };
    const sent = await equitiesExecute({ key: args.requestId, signedBase64: args.signedBase64 }, { env: args.env, store: args.store });
    if (!sent.ok) {
      return { state: "FAILED", signature: args.signature, reason: sent.code };
    }
    const sig = sent.txHash ?? args.signature;
    if (sent.status === "CONFIRMED") return { state: "LANDED", signature: sig, reason: null };
    if (sent.status === "UNKNOWN" && !sent.txHash) {
      const quick = await waitForLanding(connection, sig, Math.min(args.deadlineMs, Date.now() + 3_000));
      return { ...quick, signature: sig };
    }
    const landed = await waitForLanding(connection, sig, args.deadlineMs);
    return { ...landed, signature: sig };
  }

  if (args.mode === "jupiter-execute") {
    if (!args.requestId) return { state: "FAILED", signature: args.signature, reason: "MISSING_REQUEST_ID" };
    const selection = resolveJupiterSwapEndpoint({ access: "production", apiKey: args.env.RYNTRA_JUPITER_API_KEY ?? null });
    const exec = await executeJupiterOrder(
      { signedTransactionBase64: args.signedBase64, requestId: args.requestId },
      selection,
      { timeoutMs: Math.max(2_000, Math.min(LEG_RELAY_BUDGET_MS, args.deadlineMs - Date.now())) },
    );
    if (!exec.ok) {
      if (!exec.possiblySubmitted) {
        return { state: "FAILED", signature: args.signature, reason: exec.code };
      }
      const landed = await waitForLanding(connection, args.signature, args.deadlineMs);
      return { ...landed, signature: args.signature };
    }
    const execSig = exec.report.signature || args.signature;
    if (exec.report.status === "Success") return { state: "LANDED", signature: execSig, reason: null };
    if (exec.report.status === "Failed") {
      if (!exec.report.signature) {
        return { state: "FAILED", signature: args.signature, reason: exec.report.providerError ?? "JUPITER_FAILED" };
      }
      const quickCheck = await waitForLanding(connection, execSig, Math.min(args.deadlineMs, Date.now() + 3_000));
      if (quickCheck.state === "LANDED") return { ...quickCheck, signature: execSig };
      return { state: "FAILED", signature: execSig, reason: exec.report.providerError ?? quickCheck.reason ?? "JUPITER_FAILED" };
    }
    const landed = await waitForLanding(connection, execSig, args.deadlineMs);
    return { ...landed, signature: execSig };
  }

  // Direct RPC relay (DFlow Spot or Jupiter /build).
  const sent = await sendSigned(Buffer.from(args.signedBase64, "base64"), {
    connections: args.connections,
    signature: args.signature,
    deadline: args.deadlineMs,
    callMs: CALL_MS,
  });
  if (sent.kind === "refused") return { state: "FAILED", signature: args.signature, reason: sent.code };
  if (sent.kind === "busy") return { state: "FAILED", signature: args.signature, reason: "RATE_LIMITED" };
  const landed = await waitForLanding(sent.connection, args.signature, args.deadlineMs);
  return { ...landed, signature: args.signature };
}

/* ------------------------------------------------------------ entry submit */

export type SubmitEntryInput = Readonly<{
  owner: string;
  ticket: string;
  registerSigned: string | null;
  perpShortSigned: string;
  spotBuySigned: string;
  perpUnwindSigned: string;
}>;

export type FundingEntrySubmitResult = Readonly<{
  ok: true;
  status: "OPENED" | "UNWOUND" | "UNWIND_FAILED" | "AMBIGUOUS_LEG_1" | "AMBIGUOUS_LEG_2";
  leg1Sig: string;
  leg2Sig: string | null;
  unwindSig: string | null;
  position: FundingPositionRecord | null;
  reason: string | null;
}>;

export async function submitFundingEntry(
  input: SubmitEntryInput,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    connections?: readonly Connection[];
    relayLeg1?: (wire: string, sig: string, deadline: number) => Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>>;
    relayLeg2?: (wire: string, sig: string, ticket: FundingEntryTicketPayload, deadline: number) => Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; signature: string; reason: string | null }>>;
    relayLeg3?: (wire: string, sig: string, deadline: number) => Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>>;
    relayRegister?: (wire: string) => Promise<Readonly<{ ok: boolean; reason?: string }>>;
  }> = {},
): Promise<FundingEntrySubmitResult | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  if (!fundingBotOpen(env[FUNDING_BOT_ENV])) {
    return fail(503, "FUNDING_BOT_CLOSED", "New funding positions are paused. Closing remains open.");
  }
  if (!admitOrders(input.owner, env).ok) {
    return fail(503, "ORDERS_CLOSED", "New Phoenix orders are paused.");
  }
  if (resolveSolanaLaneState("SWAP", env) !== "OPEN") {
    return fail(503, "SWAP_PAUSED", "Swapping is paused right now.");
  }

  const read = readFundingTicket(input.ticket, env, now());
  if (!read.ok) {
    return fail(read.code === "TICKET_EXPIRED" ? 410 : 400, read.code, "Review expired or invalid; please review again.");
  }
  if (read.ticket.action !== "entry" || read.ticket.owner !== input.owner) {
    return fail(403, "TICKET_MISMATCH", "Review ticket does not match this wallet or action.");
  }
  const ticket = read.ticket;
  if (/^\d{1,20}$/.test(ticket.depositMicro ?? "0") && BigInt(ticket.depositMicro || "0") > 0n && !admitCollateral(input.owner, env, "deposit").ok) {
    return fail(503, "DEPOSITS_CLOSED", "Phoenix collateral deposits are paused right now.");
  }

  // Verify every Ed25519 signature against the exact sealed digests (tolerating wallet-standard guards on single-signer txs).
  if (ticket.registerDigest !== null) {
    const regOk = verifySignedWire(input.registerSigned, ticket.owner, ticket.registerDigest);
    if (!regOk.ok) return fail(422, regOk.code, "Phoenix registration signature is missing or altered.");
  }
  const leg1 = verifySignedPhoenixWire(input.perpShortSigned, ticket.owner, ticket.messages[0]);
  if (!leg1.ok) return fail(422, leg1.code, "Phoenix short signature is missing or altered.");
  const reviewedSpotWire = ticket.spotAllowMakerCoSigner ? null : await readReviewedSpotWire(store, ticket.id).catch(() => null);
  const leg2 = verifySignedSpotWire({
    signedWireBase64: input.spotBuySigned,
    expectedOwner: ticket.owner,
    expectedDigestHex: ticket.messages[1],
    allowMakerCoSigner: ticket.spotAllowMakerCoSigner,
    reviewedWireBase64: reviewedSpotWire,
  });
  if (!leg2.ok) return fail(422, leg2.code, "Spot buy signature is missing or altered.");
  const leg3 = verifySignedPhoenixWire(input.perpUnwindSigned, ticket.owner, ticket.messages[2]);
  if (!leg3.ok) return fail(422, leg3.code, "Conditional unwind signature is missing or altered.");

  // One-shot atomic claim prevents double submission on retries.
  const claimed = await claimFundingTicketOnce(store, ticket.id, ticket.owner, now());
  if (!claimed) {
    return fail(409, "ALREADY_SUBMITTED", "This funding entry batch was already submitted.");
  }

  const connections = deps.connections ?? fundingConnections();
  if (!deps.relayLeg1 && connections.length === 0) {
    return fail(503, "RPC_UNAVAILABLE", "No Solana RPC endpoint configured.");
  }

  const deadline = Date.now() + RELAY_DEADLINE_MS;

  // Step 0: Optional Phoenix registration (reserved for custom test injection only; live flow registers via /api/solana/futures/register).
  if (ticket.registerDigest !== null && input.registerSigned && deps.relayRegister) {
    const regRes = await deps.relayRegister(input.registerSigned);
    if (!regRes.ok) {
      return fail(422, "REGISTER_FAILED", regRes.reason ?? "Phoenix account registration failed. Nothing else was sent.");
    }
  }

  // Step 1: Relay Leg 1 (Phoenix FOK short) within bounded leg budget so Leg 2 & Leg 3 fit cleanly inside maxDuration.
  const sendRpcLeg = async (wireBase64: string, sig: string, dl: number): Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>> => {
    const sent = await sendSigned(Buffer.from(wireBase64, "base64"), { connections, signature: sig, deadline: dl, callMs: CALL_MS });
    if (sent.kind === "refused") return { state: "FAILED", reason: sent.code };
    if (sent.kind === "busy") return { state: "FAILED", reason: "RATE_LIMITED" };
    return waitForLanding(sent.connection, sig, dl);
  };

  const leg1Deadline = Math.min(deadline, Date.now() + LEG_RELAY_BUDGET_MS);
  const leg1Res = deps.relayLeg1
    ? await deps.relayLeg1(leg1.value.wireBase64, leg1.value.signature, leg1Deadline)
    : await sendRpcLeg(leg1.value.wireBase64, leg1.value.signature, leg1Deadline);

  if (leg1Res.state === "FAILED") {
    return fail(422, "LEG1_FAILED", "Phoenix FOK short did not fill. Spot leg was not sent; nothing moved.");
  }

  const uiMult = ticket.spotUiMultiplier && ticket.spotUiMultiplier > 0 ? ticket.spotUiMultiplier : 1;
  const buildRecord = (ts: number, spotSig: string | null): FundingPositionRecord => ({
    id: randomUUID(),
    owner: ticket.owner,
    mode: "live",
    status: "active",
    symbol: ticket.symbol,
    name: ticket.name,
    assetClass: ticket.assetClass,
    spotMint: ticket.spotMint,
    spotSymbol: ticket.spotSymbol,
    spotDecimals: ticket.spotDecimals,
    spotUiMultiplier: uiMult,
    spotIssuer: ticket.spotIssuer,
    spotPerPerpUnit: ticket.spotPerPerpUnit,
    spotRoute: ticket.spotRoute,
    notionalUsd: ticket.notionalUsd,
    leverage: ticket.leverage,
    requiredMarginUsd: ticket.requiredMarginUsd,
    sizeLots: ticket.sizeLots,
    sizeUnits: ticket.sizeUnits,
    spotAmountRaw: ticket.spotAmountRaw,
    spotUnits: (Number(ticket.spotAmountRaw) / 10 ** ticket.spotDecimals) * uiMult,
    entryPerpUsd: ticket.entryPerpUsd,
    entrySpotUsd: ticket.entrySpotUsd,
    entryBasisBps: ticket.entryBasisBps,
    entryFundingAnnualPct: ticket.entryFundingAnnualPct,
    entryCostUsd: ticket.entryCostUsd,
    estExitCostUsd: ticket.estExitCostUsd,
    rules: ticket.rules,
    openedAt: ts,
    expiresAt: ts + ticket.termDays * 86_400_000,
    closedAt: null,
    closeReason: null,
    entryPerpSig: leg1.value.signature,
    entrySpotSig: spotSig,
    unwindSig: null,
    exitPerpSig: null,
    exitSpotSig: null,
    accruedFundingUsd: 0,
    lastAccruedAt: ts,
    triggeredReasons: [],
    lastCheckedAt: ts,
    lastAlertAt: null,
    lastAlertKey: null,
    closedPnlUsd: null,
    closedPerpUsd: null,
    closedSpotUsd: null,
  });

  if (leg1Res.state === "UNKNOWN") {
    // Persist reconciling record so a late-landing Leg 1 is NEVER orphaned and shows up for immediate 1-click unwind!
    const ts = now();
    const pendingLeg1: FundingPositionRecord = {
      ...buildRecord(ts, null),
      status: "unwind_needed",
      pendingLeg1Reconcile: true,
    };
    await savePosition(store, pendingLeg1);
    return {
      ok: true,
      status: "AMBIGUOUS_LEG_1",
      leg1Sig: leg1.value.signature,
      leg2Sig: null,
      unwindSig: null,
      position: pendingLeg1,
      reason: "LEG1_CONFIRMATION_TIMEOUT",
    };
  }

  // Step 2: Leg 1 LANDED — immediately relay Leg 2 (Spot buy).
  const leg2Deadline = Math.min(deadline, Date.now() + LEG_RELAY_BUDGET_MS);
  const leg2Mode: FundingSpotSubmitMode =
    leg2.value.adopted && ticket.spotSubmitMode === "jupiter-execute" ? "rpc" : ticket.spotSubmitMode;
  const leg2Res = deps.relayLeg2
    ? await deps.relayLeg2(leg2.value.wireBase64, leg2.value.signature, ticket, leg2Deadline)
    : await relaySpotSignedTx({
        signedBase64: leg2.value.wireBase64,
        signature: leg2.value.signature,
        mode: leg2Mode,
        requestId: ticket.spotRequestId,
        connections,
        deadlineMs: leg2Deadline,
        env,
        store,
      });

  const ts = now();
  const basePosition = buildRecord(ts, leg2Res.signature);

  if (leg2Res.state === "LANDED") {
    // Both legs landed — discard Leg 3 (never broadcast!) and persist active position.
    await savePosition(store, basePosition);
    return {
      ok: true,
      status: "OPENED",
      leg1Sig: leg1.value.signature,
      leg2Sig: leg2Res.signature,
      unwindSig: null,
      position: basePosition,
      reason: null,
    };
  }

  if (leg2Res.state === "UNKNOWN") {
    // Never blindly unwind while Leg 2 could still confirm on-chain; reconcile explicitly on list/monitor ticks.
    const pendingPos: FundingPositionRecord = { ...basePosition, pendingLeg2Reconcile: true };
    await savePosition(store, pendingPos);
    return {
      ok: true,
      status: "AMBIGUOUS_LEG_2",
      leg1Sig: leg1.value.signature,
      leg2Sig: leg2Res.signature,
      unwindSig: null,
      position: pendingPos,
      reason: "LEG2_CONFIRMATION_TIMEOUT",
    };
  }

  // Step 3: Leg 2 definitively FAILED — immediately broadcast pre-signed Leg 3 (Phoenix ReduceOnly unwind)!
  const unwindDeadline = Math.min(deadline + 5_000, Date.now() + LEG_RELAY_BUDGET_MS);
  const leg3Res = deps.relayLeg3
    ? await deps.relayLeg3(leg3.value.wireBase64, leg3.value.signature, unwindDeadline)
    : await sendRpcLeg(leg3.value.wireBase64, leg3.value.signature, unwindDeadline);

  if (leg3Res.state === "LANDED") {
    const unwoundRecord: FundingPositionRecord = {
      ...basePosition,
      status: "closed",
      closedAt: now(),
      closeReason: "UNWOUND",
      unwindSig: leg3.value.signature,
      closedPnlUsd: -ticket.entryCostUsd,
    };
    await savePosition(store, unwoundRecord);
    return {
      ok: true,
      status: "UNWOUND",
      leg1Sig: leg1.value.signature,
      leg2Sig: leg2Res.signature,
      unwindSig: leg3.value.signature,
      position: unwoundRecord,
      reason: leg2Res.reason ?? "SPOT_LEG_FAILED",
    };
  }

  // Unwind did not confirm in window — mark explicitly so user gets immediate 1-click recovery!
  const exposedPos: FundingPositionRecord = {
    ...basePosition,
    status: "unwind_needed",
    unwindSig: leg3.value.signature,
    lastAlertKey: "unwind_needed",
  };
  await savePosition(store, exposedPos);
  return {
    ok: true,
    status: "UNWIND_FAILED",
    leg1Sig: leg1.value.signature,
    leg2Sig: leg2Res.signature,
    unwindSig: leg3.value.signature,
    position: exposedPos,
    reason: leg3Res.reason ?? "UNWIND_NOT_CONFIRMED",
  };
}

/* ----------------------------------------------------- exit / unwind review */

export type ReviewExitInput = Readonly<{
  owner: string;
  positionId: string;
  action: "exit" | "unwind";
  slippageBps?: number;
}>;

export type FundingExitReviewResult = Readonly<{
  ok: true;
  positionId: string;
  action: "exit" | "unwind";
  symbol: string;
  spotSymbol: string;
  orderbook: string;
  spline: string;
  builder: string | null;
  sizeLots: string;
  spotSellRaw: string | null;
  maxSolWrapLamports: string;
  spotUnavailable: boolean;
  allowMakerCoSigner: boolean;
  perpCloseWire: string | null;
  spotSellWire: string | null;
  ticket: string;
  expiresAt: number;
}>;

/**
 * Builds the one-approval exit (close Phoenix short + sell spot back to USDC) or
 * unwind (close exposed Phoenix short only). NEVER gated by `RYNTRA_FUNDING_BOT=closed`
 * or `RYNTRA_PHOENIX_ORDERS=closed` so a user can always exit their own funds.
 */
export async function reviewFundingExit(
  input: ReviewExitInput,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    checkSignatures?: (sigs: readonly string[]) => Promise<ReadonlyMap<string, SigState>>;
  }> = {},
): Promise<FundingExitReviewResult | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  if (!fundingTicketKeyConfigured(env)) return fail(503, "UNAVAILABLE", "Review ticket signing is not configured.");
  if (!WALLET_RE.test(input.owner)) return fail(400, "BAD_WALLET", "Not a valid Solana wallet address.");

  const pos = await readOwnerPosition(store, input.owner, input.positionId);
  if (!pos) return fail(404, "NOT_FOUND", "Funding position not found.");
  if (pos.mode !== "live") return fail(400, "SHADOW_POSITION", "Shadow positions close directly without signing.");
  if (pos.status === "closed") return fail(409, "ALREADY_CLOSED", "This funding position is already closed.");

  const [connection] = fundingConnections();
  if (!connection && !deps.checkSignatures) return fail(503, "RPC_UNAVAILABLE", "No Solana RPC endpoint configured.");

  // Reconcile any in-flight ambiguous exit spot sell BEFORE building another spot sell (prevents duplicate sell of user's own SOL/tokens!).
  let activePos = pos;
  if (input.action === "exit" && pos.pendingExitSpotReconcile === true && pos.exitSpotSig) {
    const st: SigState | null = deps.checkSignatures
      ? await deps.checkSignatures([pos.exitSpotSig]).then((m) => m.get(pos.exitSpotSig!) ?? null).catch(() => null)
      : await signatureStates(connection!, [pos.exitSpotSig], 5_000).then((rows) => rows[0]?.state ?? null).catch(() => null);
    if (st === null) {
      return fail(503, "RPC_UNAVAILABLE", "Could not verify previous exit spot sell on-chain. Try again.");
    }
    if (st === "LANDED") {
      const ts = now();
      await savePosition(store, {
        ...pos,
        status: "closed",
        closedAt: ts,
        closeReason: pos.triggeredReasons[0] ?? "MANUAL",
        pendingExitSpotReconcile: false,
        exitSpotSubmittedAt: null,
        lastCheckedAt: ts,
      });
      return fail(409, "ALREADY_FLAT", "Previous exit spot sell already confirmed on-chain; position marked closed.");
    }
    const submittedAt = pos.exitSpotSubmittedAt ?? pos.lastCheckedAt;
    if (st !== "FAILED" && now() - submittedAt < LEG1_RECONCILE_GRACE_MS) {
      return fail(409, "EXIT_SPOT_PENDING", "Previous spot sell is still confirming on-chain — wait a few seconds before retrying.");
    }
    // Previous spot sell confirmed FAILED or expired past grace window -> clear pending flag before issuing retry ticket.
    const ts = now();
    activePos = { ...pos, pendingExitSpotReconcile: false, exitSpotSubmittedAt: null, lastCheckedAt: ts };
    await savePosition(store, activePos);
  }
  if (!connection) return fail(503, "RPC_UNAVAILABLE", "No Solana RPC endpoint configured.");

  const slippageBps =
    typeof input.slippageBps === "number" && Number.isInteger(input.slippageBps) && input.slippageBps >= 1 && input.slippageBps <= 9_900
      ? input.slippageBps
      : pos.rules.slippageBps;

  const [accountRead, rawTraderState, configRead, statsRead, spotBalanceRaw, opp] = await Promise.all([
    readFuturesAccount(input.owner, now).catch(() => null),
    getJson(`/v1/trader/state/${encodeURIComponent(input.owner)}?traderPdaIndex=0`).catch(() => null),
    getJson("/v1/view/exchange/markets"),
    getJson("/v1/markets/stats/latest"),
    input.action === "exit" ? readTokenRawBalance(connection, input.owner, pos.spotMint) : Promise.resolve(0n),
    findFundingOpportunity(pos.symbol, { env, now }).catch(() => null),
  ]);
  if (!configRead.ok) return fail(503, "PHOENIX_UNAVAILABLE", "Phoenix market config unavailable.");
  if (!accountRead || !accountRead.ok) {
    return fail(503, "PHOENIX_UNAVAILABLE", "Could not read your Phoenix account right now. Try again.");
  }
  if (input.action === "exit" && spotBalanceRaw === null) {
    return fail(503, "RPC_UNAVAILABLE", "Could not read your wallet spot balance right now. Try again.");
  }

  const facts = marketFactsFrom(configRead.value, statsRead.ok ? statsRead.value : null, pos.symbol);
  if (!facts) return fail(404, "NO_MARKET", "Phoenix market not found.");

  // Prefer exact integer basePositionLots from raw Phoenix trader state; fall back to fixed-decimal conversion (never scientific notation!).
  const traderFacts = rawTraderState?.ok ? traderFactsFrom(rawTraderState.value, pos.symbol) : null;
  const exactShortLots =
    traderFacts?.found && traderFacts.position && traderFacts.position.lots < 0n ? -traderFacts.position.lots : null;
  const livePos = accountRead.value.positions.find(
    (p) => p.symbol.toUpperCase() === pos.symbol.toUpperCase() && p.side === "short" && p.subaccount === 0,
  );
  const liveShortLots =
    exactShortLots ??
    (livePos && livePos.size !== null && Number.isFinite(livePos.size) && livePos.size > 0
      ? lotsFromUnits(livePos.size.toFixed(Math.max(0, facts.units.baseLotsDecimals) + 4), facts.units.baseLotsDecimals)
      : null);
  const targetLots = BigInt(pos.sizeLots);
  const closeLots = liveShortLots && liveShortLots > 0n ? (liveShortLots < targetLots ? liveShortLots : targetLots) : 0n;

  let perpCloseWire: string | null = null;
  let perpSignableMs: number | null = null;
  if (closeLots > 0n) {
    const { reviewOrder } = await import("../../phoenix/orders.server.ts");
    const rev = await reviewOrder({
      kind: "reduce",
      owner: input.owner,
      symbol: facts.symbol,
      size: closeLots.toString(),
      close: false,
      slippageBps,
    });
    if (!rev.ok) return fail(rev.status, `PERP_EXIT_${rev.code}`, rev.reason);
    perpCloseWire = rev.value.transaction.wireBase64;
    perpSignableMs = rev.value.signableMs;
  }

  // Spot sell leg (only for full exit when user holds spot tokens).
  // If spot quote fails while a leveraged Phoenix short still needs closing, allow closing the short immediately instead of trapping exposure!
  let spotLeg: BuiltSpotLeg | null = null;
  let spotUnavailable = false;
  const targetSpotRaw = BigInt(pos.spotAmountRaw);
  const sellSpotRaw =
    input.action === "exit" && spotBalanceRaw !== null && spotBalanceRaw > 0n
      ? spotBalanceRaw < targetSpotRaw
        ? spotBalanceRaw
        : targetSpotRaw
      : 0n;

  if (input.action === "exit" && sellSpotRaw > 0n) {
    const built = await buildSpotLeg({
      owner: input.owner,
      inputMint: pos.spotMint,
      outputMint: USDC_MINT,
      amountRaw: sellSpotRaw.toString(),
      slippageBps,
      preferEquitiesRfq: pos.assetClass === "equity" && opp?.equitiesRfqOpen === true,
      env,
      store,
    });
    if (!built.ok) {
      if (!perpCloseWire) return built;
      spotUnavailable = true;
    } else {
      spotLeg = built.value;
    }
  } else if (
    input.action === "exit" &&
    sellSpotRaw === 0n &&
    perpCloseWire !== null &&
    pos.pendingLeg2Reconcile === true &&
    now() - pos.openedAt < LEG1_RECONCILE_GRACE_MS
  ) {
    // Spot entry tx is still in-flight: allow immediate short safety close, but keep exit_due unless Leg 2 is confirmed FAILED!
    const leg2St: SigState | null = pos.entrySpotSig
      ? deps.checkSignatures
        ? await deps.checkSignatures([pos.entrySpotSig]).then((m) => m.get(pos.entrySpotSig!) ?? null).catch(() => null)
        : await signatureStates(connection, [pos.entrySpotSig], 5_000).then((rows) => rows[0]?.state ?? null).catch(() => null)
      : null;
    if (leg2St !== "FAILED") {
      spotUnavailable = true;
    }
  }

  if (!perpCloseWire && !spotLeg) {
    // Do NOT prematurely close an AMBIGUOUS_LEG_1 record inside the grace window before confirming it never landed!
    if (activePos.pendingLeg1Reconcile === true || (activePos.pendingLeg1Reconcile === undefined && activePos.lastAlertKey === "leg1_unknown")) {
      const leg1St: SigState | null = activePos.entryPerpSig
        ? deps.checkSignatures
          ? await deps.checkSignatures([activePos.entryPerpSig]).then((m) => m.get(activePos.entryPerpSig!) ?? null).catch(() => null)
          : await signatureStates(connection, [activePos.entryPerpSig], 5_000).then((rows) => rows[0]?.state ?? null).catch(() => null)
        : "UNKNOWN";
      if (leg1St === null) {
        return fail(503, "RPC_UNAVAILABLE", "Could not verify opening short on-chain. Try again.");
      }
      if (leg1St !== "FAILED" && now() - activePos.openedAt < LEG1_RECONCILE_GRACE_MS) {
        return fail(409, "LEG1_PENDING", "Opening short is still confirming on-chain — wait a few seconds and retry.");
      }
      if (leg1St !== "LANDED") {
        const ts = now();
        await savePosition(store, {
          ...activePos,
          status: "closed",
          closedAt: ts,
          closeReason: "UNWOUND",
          closedPnlUsd: 0,
          pendingLeg1Reconcile: false,
          pendingLeg2Reconcile: false,
          pendingExitSpotReconcile: false,
          exitSpotSubmittedAt: null,
          lastCheckedAt: ts,
        });
        return fail(409, "ALREADY_FLAT", "Opening short did not fill; position marked closed.");
      }
      // If leg1St === "LANDED" past grace window and Phoenix is now flat, fall through to normal MANUAL close below.
    }

    // Do NOT prematurely close an AMBIGUOUS_LEG_2 record inside the grace window before confirming its spot buy never landed!
    if (
      input.action === "exit" &&
      (activePos.pendingLeg2Reconcile === true || (activePos.pendingLeg2Reconcile === undefined && activePos.lastAlertKey === "leg2_unknown"))
    ) {
      const leg2St: SigState | null = activePos.entrySpotSig
        ? deps.checkSignatures
          ? await deps.checkSignatures([activePos.entrySpotSig]).then((m) => m.get(activePos.entrySpotSig!) ?? null).catch(() => null)
          : await signatureStates(connection, [activePos.entrySpotSig], 5_000).then((rows) => rows[0]?.state ?? null).catch(() => null)
        : "UNKNOWN";
      if (leg2St === null) {
        return fail(503, "RPC_UNAVAILABLE", "Could not verify opening spot buy on-chain. Try again.");
      }
      if (leg2St !== "FAILED" && now() - activePos.openedAt < LEG1_RECONCILE_GRACE_MS) {
        return fail(409, "LEG2_PENDING", "Opening spot buy is still confirming on-chain — wait a few seconds before retrying.");
      }
    }

    // Both reads succeeded and confirmed zero on-chain — close the tracking record cleanly so the user is never stuck!
    const ts = now();
    const currentPerpUsd = facts.markUsd ?? opp?.perpMarkUsd ?? activePos.entryPerpUsd;
    const currentSpotUsd = opp?.spotPriceUsd ?? activePos.entrySpotUsd;
    const closed: FundingPositionRecord = {
      ...activePos,
      status: "closed",
      closedAt: ts,
      closeReason: "MANUAL",
      pendingLeg1Reconcile: false,
      pendingLeg2Reconcile: false,
      pendingExitSpotReconcile: false,
      exitSpotSubmittedAt: null,
      closedPerpUsd: currentPerpUsd,
      closedSpotUsd: currentSpotUsd,
      lastCheckedAt: ts,
    };
    await savePosition(store, closed);
    return fail(409, "ALREADY_FLAT", "Both legs are already flat on-chain; position marked closed.");
  }

  const builder = builderOf(env);
  const maxSolWrapLamports = spotLeg && pos.spotMint === WRAPPED_SOL_MINT && sellSpotRaw > 0n ? sellSpotRaw.toString() : "0";
  const check = verifyFundingExitBytes({
    owner: input.owner,
    sizeLots: closeLots.toString(),
    orderbook: facts.orderbook,
    spline: facts.spline,
    builder,
    allowMakerCoSigner: spotLeg?.allowMakerCoSigner ?? false,
    maxSolWrapLamports,
    perpCloseWire,
    spotSellWire: spotLeg?.wireBase64 ?? null,
  });
  if (!check.ok) return fail(500, "BYTE_CHECK_FAILED", check.reason);

  const perpCloseDigest = perpCloseWire ? phoenixSemanticDigest(perpCloseWire) : null;
  const spotSellDigest = spotLeg ? wireMessageDigest(spotLeg.wireBase64) : null;
  if ((perpCloseWire && !perpCloseDigest) || (spotLeg && !spotSellDigest)) {
    return fail(500, "DIGEST_FAILED", "Could not fingerprint exit transaction bytes.");
  }

  const issuedAt = now();
  const maxTtl = spotLeg?.route === "dflow-equities" ? REVIEW_TTL_EQUITIES_RFQ_MS : REVIEW_TTL_STANDARD_MS;
  const ttlMs =
    perpSignableMs !== null && Number.isFinite(perpSignableMs) && perpSignableMs >= 5_000
      ? Math.min(maxTtl, perpSignableMs)
      : maxTtl;
  const expiresAt = issuedAt + ttlMs;
  const ticketId = newFundingTicketId();

  const payload: Omit<FundingExitTicketPayload, "v" | "id" | "issuedAt" | "expiresAt"> = {
    action: input.action,
    owner: input.owner,
    positionId: pos.id,
    symbol: pos.symbol,
    spotMint: pos.spotMint,
    spotRoute: spotLeg?.route ?? pos.spotRoute,
    spotSubmitMode: spotLeg?.submitMode ?? null,
    spotAllowMakerCoSigner: spotLeg?.allowMakerCoSigner ?? false,
    spotUnavailable,
    spotRequestId: spotLeg?.requestId ?? null,
    spotLastValidBlockHeight: spotLeg?.lastValidBlockHeight ?? null,
    perpCloseDigest,
    spotSellDigest,
    currentPerpUsd: facts.markUsd ?? opp?.perpMarkUsd ?? pos.entryPerpUsd,
    currentSpotUsd: opp?.spotPriceUsd ?? pos.entrySpotUsd,
  };
  const ticket = issueFundingTicket(payload, env, issuedAt, ttlMs, ticketId);
  if (!ticket) return fail(503, "UNAVAILABLE", "Could not seal exit ticket.");
  if (spotLeg && !spotLeg.allowMakerCoSigner) {
    await saveReviewedSpotWire(store, ticketId, spotLeg.wireBase64, expiresAt).catch(() => null);
  }

  return {
    ok: true,
    positionId: pos.id,
    action: input.action,
    symbol: pos.symbol,
    spotSymbol: pos.spotSymbol,
    orderbook: facts.orderbook,
    spline: facts.spline,
    builder,
    sizeLots: closeLots.toString(),
    spotSellRaw: spotLeg && sellSpotRaw > 0n ? sellSpotRaw.toString() : null,
    maxSolWrapLamports,
    spotUnavailable,
    allowMakerCoSigner: spotLeg?.allowMakerCoSigner ?? false,
    perpCloseWire,
    spotSellWire: spotLeg?.wireBase64 ?? null,
    ticket,
    expiresAt,
  };
}

export type SubmitExitInput = Readonly<{
  owner: string;
  ticket: string;
  perpCloseSigned: string | null;
  spotSellSigned: string | null;
}>;

export type FundingExitSubmitResult = Readonly<{
  ok: true;
  status: "CLOSED" | "PARTIAL_SPOT_REMAINING" | "FAILED";
  perpCloseSig: string | null;
  spotSellSig: string | null;
  position: FundingPositionRecord;
  reason: string | null;
}>;

export async function submitFundingExit(
  input: SubmitExitInput,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    connections?: readonly Connection[];
    relayPerpClose?: (wire: string, sig: string, deadline: number) => Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; reason: string | null }>>;
    relaySpotSell?: (wire: string, sig: string, ticket: FundingExitTicketPayload, deadline: number) => Promise<Readonly<{ state: "LANDED" | "FAILED" | "UNKNOWN"; signature: string; reason: string | null }>>;
  }> = {},
): Promise<FundingExitSubmitResult | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  const read = readFundingTicket(input.ticket, env, now());
  if (!read.ok) return fail(read.code === "TICKET_EXPIRED" ? 410 : 400, read.code, "Exit review expired or invalid.");
  if ((read.ticket.action !== "exit" && read.ticket.action !== "unwind") || read.ticket.owner !== input.owner) {
    return fail(403, "TICKET_MISMATCH", "Exit ticket does not match this wallet.");
  }
  const ticket = read.ticket;
  const pos = await readOwnerPosition(store, ticket.owner, ticket.positionId);
  if (!pos) return fail(404, "NOT_FOUND", "Position not found.");
  if (pos.status === "closed") return fail(409, "ALREADY_CLOSED", "This funding position is already closed.");
  if ((ticket.spotSellDigest !== null || pos.exitPerpSig !== null) && pos.pendingExitSpotReconcile === true) {
    return fail(409, "EXIT_SPOT_PENDING", "Previous spot sell is still confirming on-chain — wait a few seconds before retrying.");
  }

  const perpTx = ticket.perpCloseDigest ? verifySignedPhoenixWire(input.perpCloseSigned, ticket.owner, ticket.perpCloseDigest) : null;
  if (perpTx && !perpTx.ok) return fail(422, perpTx.code, "Perp close signature is missing or altered.");
  const reviewedSpotWire =
    ticket.spotSellDigest && !ticket.spotAllowMakerCoSigner ? await readReviewedSpotWire(store, ticket.id).catch(() => null) : null;
  const spotTx = ticket.spotSellDigest
    ? verifySignedSpotWire({
        signedWireBase64: input.spotSellSigned,
        expectedOwner: ticket.owner,
        expectedDigestHex: ticket.spotSellDigest,
        allowMakerCoSigner: ticket.spotAllowMakerCoSigner,
        reviewedWireBase64: reviewedSpotWire,
      })
    : null;
  if (spotTx && !spotTx.ok) return fail(422, spotTx.code, "Spot sell signature is missing or altered.");
  if (spotTx && spotTx.ok && !ticket.spotSubmitMode && !deps.relaySpotSell) {
    return fail(400, "TICKET_INVALID", "Exit ticket is missing spot relay mode.");
  }

  const claimed = await claimFundingTicketOnce(store, ticket.id, ticket.owner, now());
  if (!claimed) return fail(409, "ALREADY_SUBMITTED", "This exit batch was already submitted.");

  const connections = deps.connections ?? fundingConnections();
  if (!deps.relayPerpClose && !deps.relaySpotSell && connections.length === 0) {
    return fail(503, "RPC_UNAVAILABLE", "No Solana RPC endpoint configured.");
  }
  const deadline = Date.now() + RELAY_DEADLINE_MS;

  let perpSig: string | null = null;
  if (perpTx && perpTx.ok) {
    const perpDeadline = Math.min(deadline, Date.now() + LEG_RELAY_BUDGET_MS);
    const landed = deps.relayPerpClose
      ? await deps.relayPerpClose(perpTx.value.wireBase64, perpTx.value.signature, perpDeadline)
      : await (async () => {
          const sent = await sendSigned(Buffer.from(perpTx.value.wireBase64, "base64"), {
            connections,
            signature: perpTx.value.signature,
            deadline: perpDeadline,
            callMs: CALL_MS,
          });
          if (sent.kind === "refused" || sent.kind === "busy") return { state: "FAILED" as const, reason: sent.kind === "refused" ? sent.code : "RATE_LIMITED" };
          return waitForLanding(sent.connection, perpTx.value.signature, perpDeadline);
        })();
    perpSig = perpTx.value.signature;
    if (landed.state !== "LANDED") {
      return fail(422, "PERP_CLOSE_FAILED", "Phoenix short close did not confirm. Try again.");
    }
  }

  let spotSig: string | null = null;
  let spotState: "LANDED" | "FAILED" | "UNKNOWN" = "LANDED";
  let spotReason: string | null = null;
  if (spotTx && spotTx.ok) {
    const spotDeadline = Math.min(deadline, Date.now() + LEG_RELAY_BUDGET_MS);
    const spotMode: FundingSpotSubmitMode =
      spotTx.value.adopted && ticket.spotSubmitMode === "jupiter-execute" ? "rpc" : ticket.spotSubmitMode!;
    const res = deps.relaySpotSell
      ? await deps.relaySpotSell(spotTx.value.wireBase64, spotTx.value.signature, ticket, spotDeadline)
      : await relaySpotSignedTx({
          signedBase64: spotTx.value.wireBase64,
          signature: spotTx.value.signature,
          mode: spotMode,
          requestId: ticket.spotRequestId,
          connections,
          deadlineMs: spotDeadline,
          env,
          store,
        });
    spotSig = res.signature;
    spotState = res.state;
    spotReason = res.reason;
  }

  // Only keep spot open when spot quote was unavailable on a short-only safety exit OR when spotTx did not land.
  const spotStillPending = ticket.action === "exit" && !spotTx && ticket.spotUnavailable === true;
  const spotOk = spotState === "LANDED";
  const fullyClosed = spotOk && !spotStillPending;

  const ts = now();
  const valuation = computePositionValuation(
    pos,
    { perpMarkUsd: ticket.currentPerpUsd, spotPriceUsd: ticket.currentSpotUsd, fundingAnnualPct: pos.entryFundingAnnualPct },
    ts,
  );

  const updated: FundingPositionRecord = {
    ...pos,
    status: fullyClosed ? "closed" : "exit_due",
    closedAt: fullyClosed ? ts : null,
    closeReason: fullyClosed ? (ticket.action === "unwind" ? "UNWOUND" : pos.triggeredReasons[0] ?? "MANUAL") : pos.closeReason,
    exitPerpSig: perpSig ?? pos.exitPerpSig,
    exitSpotSig: spotState === "FAILED" ? pos.exitSpotSig : (spotSig ?? pos.exitSpotSig),
    pendingExitSpotReconcile: fullyClosed ? false : spotTx ? spotState === "UNKNOWN" : Boolean(pos.pendingExitSpotReconcile),
    exitSpotSubmittedAt: fullyClosed ? null : spotTx ? (spotState === "UNKNOWN" ? ts : null) : (pos.exitSpotSubmittedAt ?? null),
    closedPnlUsd: fullyClosed ? valuation.netPnlUsd : null,
    closedPerpUsd: fullyClosed ? ticket.currentPerpUsd : null,
    closedSpotUsd: fullyClosed ? ticket.currentSpotUsd : null,
    lastCheckedAt: ts,
  };
  await savePosition(store, updated);

  return {
    ok: true,
    status: fullyClosed ? "CLOSED" : "PARTIAL_SPOT_REMAINING",
    perpCloseSig: perpSig,
    spotSellSig: spotSig,
    position: updated,
    reason: fullyClosed
      ? null
      : spotReason ?? (spotState === "UNKNOWN" ? "EXIT_SPOT_PENDING" : spotStillPending ? "SPOT_SELL_REMAINING" : "SPOT_SELL_FAILED"),
  };
}

/* ----------------------------------------------------------- shadow mode */

export type CreateShadowInput = Readonly<{
  owner: string;
  symbol: string;
  notionalUsd: number;
  leverage: number;
  termDays: number;
  rules: FundingRules;
}>;

/**
 * Starts a «Тінь» (Shadow) funding carry position on live mainnet prices without real money,
 * enforcing the exact same 2x cost coverage gate and user exit rules as live execution.
 */
export async function createShadowPosition(
  input: CreateShadowInput,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    findOpp?: (symbol: string) => Promise<FundingOpportunity | null>;
  }> = {},
): Promise<Readonly<{ ok: true; position: FundingPositionRecord; economics: FundingEconomics }> | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  if (!WALLET_RE.test(input.owner)) return fail(400, "BAD_WALLET", "Not a valid Solana wallet address.");

  const opp = deps.findOpp
    ? await deps.findOpp(input.symbol)
    : await findFundingOpportunity(input.symbol, {
        notionalUsd: input.notionalUsd,
        leverage: input.leverage,
        termDays: input.termDays,
        env,
        now,
      });
  if (!opp) return fail(404, "NO_MARKET", "No paired Phoenix + Solana spot funding market found for this symbol.");
  if (!opp.tradableNow) return fail(422, opp.unavailableReason ?? "MARKET_UNAVAILABLE", "This market is not tradable right now.");

  const refusal = validateFundingTerms(
    { symbol: opp.symbol, notionalUsd: input.notionalUsd, leverage: input.leverage, termDays: input.termDays, rules: input.rules },
    opp.maxLeverage,
  );
  if (refusal) return fail(422, refusal, `Invalid funding bot parameters: ${refusal}.`);

  if (!opp.economics.worthTaking) {
    return fail(
      422,
      "NOTHING_WORTH_TAKING",
      "Expected funding does not cover round-trip entry and exit costs at least 2x.",
      { economics: opp.economics },
    );
  }

  const rawUnits = input.notionalUsd / opp.perpMarkUsd;
  const sizeLots = lotsFromUnits(rawUnits.toFixed(Math.max(0, opp.baseLotsDecimals) + 4), opp.baseLotsDecimals);
  if (!sizeLots || sizeLots <= 0n) return fail(422, "AMOUNT_LOW", "Notional is below one base lot on Phoenix.");

  const exactPerpUnits = Number(unitsTextFromLots(sizeLots, opp.baseLotsDecimals));
  const exactNotionalUsd = exactPerpUnits * opp.perpMarkUsd;
  const shadowEconomics = computeFundingEconomics({
    notionalUsd: exactNotionalUsd,
    leverage: input.leverage,
    termDays: input.termDays,
    fundingAnnualPct: opp.fundingAnnualPct,
    perpMarkUsd: opp.perpMarkUsd,
    spotPriceUsd: opp.spotPriceUsd,
    spotPerPerpUnit: opp.spotPerPerpUnit,
    perpTakerRate: opp.takerRate,
    builderBps: opp.builderBps,
    perpImpactBps: opp.perpImpactBps,
    spotFeeBps: opp.spotFeeBps,
    spotImpactBps: opp.spotImpactBps,
    maintenanceRatio: opp.maintenanceRatio,
  });
  if (!shadowEconomics.worthTaking) {
    return fail(
      422,
      "NOTHING_WORTH_TAKING",
      "Expected funding does not cover round-trip entry and exit costs at least 2x.",
      { economics: shadowEconomics },
    );
  }
  const uiMult = opp.spotUiMultiplier > 0 ? opp.spotUiMultiplier : 1;
  const spotUnits = exactNotionalUsd / opp.spotPriceUsd;
  const spotRaw = BigInt(Math.max(1, Math.floor((spotUnits / uiMult) * 10 ** opp.spotDecimals))).toString();

  const ts = now();
  const record: FundingPositionRecord = {
    id: randomUUID(),
    owner: input.owner,
    mode: "shadow",
    status: "active",
    symbol: opp.symbol,
    name: opp.name,
    assetClass: opp.assetClass,
    spotMint: opp.spotMint,
    spotSymbol: opp.spotSymbol,
    spotDecimals: opp.spotDecimals,
    spotUiMultiplier: uiMult,
    spotIssuer: opp.spotIssuer,
    spotPerPerpUnit: opp.spotPerPerpUnit,
    spotRoute: opp.spotRoute,
    notionalUsd: exactNotionalUsd,
    leverage: input.leverage,
    requiredMarginUsd: shadowEconomics.requiredMarginUsd,
    sizeLots: sizeLots.toString(),
    sizeUnits: exactPerpUnits,
    spotAmountRaw: spotRaw,
    spotUnits,
    entryPerpUsd: opp.perpMarkUsd,
    entrySpotUsd: opp.spotPriceUsd,
    entryBasisBps: shadowEconomics.basisBps,
    entryFundingAnnualPct: opp.fundingAnnualPct ?? 0,
    entryCostUsd: shadowEconomics.roundTripCostUsd / 2,
    estExitCostUsd: shadowEconomics.roundTripCostUsd / 2,
    rules: input.rules,
    openedAt: ts,
    expiresAt: ts + input.termDays * 86_400_000,
    closedAt: null,
    closeReason: null,
    entryPerpSig: null,
    entrySpotSig: null,
    unwindSig: null,
    exitPerpSig: null,
    exitSpotSig: null,
    accruedFundingUsd: 0,
    lastAccruedAt: ts,
    triggeredReasons: [],
    lastCheckedAt: ts,
    lastAlertAt: null,
    lastAlertKey: null,
    closedPnlUsd: null,
    closedPerpUsd: null,
    closedSpotUsd: null,
  };

  await savePosition(store, record);
  return { ok: true, position: record, economics: shadowEconomics };
}

export async function closeShadowPosition(
  owner: string,
  positionId: string,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    findOpp?: (symbol: string) => Promise<FundingOpportunity | null>;
  }> = {},
): Promise<Readonly<{ ok: true; position: FundingPositionRecord }> | FundingFailure> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;

  const pos = await readOwnerPosition(store, owner, positionId);
  if (!pos) return fail(404, "NOT_FOUND", "Position not found.");
  if (pos.mode !== "shadow") return fail(400, "LIVE_POSITION", "Live positions close through the wallet exit flow.");
  if (pos.status === "closed") return { ok: true, position: pos };

  const opp = deps.findOpp
    ? await deps.findOpp(pos.symbol).catch(() => null)
    : await findFundingOpportunity(pos.symbol, { env, now }).catch(() => null);
  const ts = now();
  const live: LiveLegSnapshot = {
    perpMarkUsd: opp?.perpMarkUsd ?? pos.entryPerpUsd,
    spotPriceUsd: opp?.spotPriceUsd ?? pos.entrySpotUsd,
    fundingAnnualPct: opp?.fundingAnnualPct ?? pos.entryFundingAnnualPct,
  };
  const val = computePositionValuation(pos, live, ts, opp?.maintenanceRatio ?? null);
  const closed: FundingPositionRecord = {
    ...pos,
    status: "closed",
    closedAt: ts,
    closeReason: "MANUAL",
    accruedFundingUsd: val.accruedFundingUsd,
    lastAccruedAt: ts,
    closedPnlUsd: val.netPnlUsd,
    closedPerpUsd: live.perpMarkUsd,
    closedSpotUsd: live.spotPriceUsd,
    lastCheckedAt: ts,
  };
  await savePosition(store, closed);
  return { ok: true, position: closed };
}

/* ------------------------------------------- live read & background monitor */

export type EnrichedFundingPosition = Readonly<{
  position: FundingPositionRecord;
  valuation: FundingPositionValuation | null;
}>;

/**
 * Extracts live short-leg margin buffer & liquidation price from Phoenix trader margin view,
 * falling back to exact mark-to-market portfolio maintenance headroom (`1 + m / L`) when
 * per-position `liquidationPriceUsd` is absent.
 */
function liveMarginFromAccount(
  pos: FundingPositionRecord,
  liveAccount: FuturesAccount | null,
  perpMarkUsd: number,
  maintenanceRatio: number | null,
): Readonly<{ liveMarginBufferPct: number | null; liveLiquidationUsd: number | null; livePerpShortUnits: number | null }> {
  if (pos.mode !== "live" || !liveAccount) {
    return { liveMarginBufferPct: null, liveLiquidationUsd: null, livePerpShortUnits: null };
  }
  const openShort = liveAccount.positions.find(
    (p) => p.symbol.toUpperCase() === pos.symbol.toUpperCase() && p.side === "short" && p.subaccount === 0,
  );
  const livePerpShortUnits = openShort ? openShort.size : 0;
  const margin = liveAccount.margin ?? null;
  if (!margin) return { liveMarginBufferPct: null, liveLiquidationUsd: null, livePerpShortUnits };

  const mPos = margin.positions?.find((p) => p.symbol.toUpperCase() === pos.symbol.toUpperCase());
  if (mPos?.liquidationPriceUsd && mPos.liquidationPriceUsd > 0 && perpMarkUsd > 0) {
    return {
      liveLiquidationUsd: mPos.liquidationPriceUsd,
      liveMarginBufferPct: Math.max(0, ((mPos.liquidationPriceUsd - perpMarkUsd) / perpMarkUsd) * 100),
      livePerpShortUnits,
    };
  }
  // Exact mark-to-market portfolio maintenance headroom: equity - maint = P_0 * Q * delta * (1 + m / L).
  if (
    margin.portfolioUsd !== null &&
    margin.portfolioUsd !== undefined &&
    margin.maintenanceMarginUsd !== null &&
    margin.maintenanceMarginUsd !== undefined &&
    pos.sizeUnits > 0 &&
    perpMarkUsd > 0
  ) {
    const positionNotional = pos.sizeUnits * perpMarkUsd;
    const m =
      maintenanceRatio !== null && Number.isFinite(maintenanceRatio) && maintenanceRatio > 0 && maintenanceRatio < 1
        ? maintenanceRatio
        : 0.5;
    const denom = positionNotional * (1 + m / Math.max(1, pos.leverage));
    const bufferUsd = Math.max(0, margin.portfolioUsd - margin.maintenanceMarginUsd);
    const pct = denom > 0 ? (bufferUsd / denom) * 100 : null;
    if (pct !== null && Number.isFinite(pct)) {
      return {
        liveLiquidationUsd: perpMarkUsd * (1 + pct / 100),
        liveMarginBufferPct: pct,
        livePerpShortUnits,
      };
    }
  }
  return { liveMarginBufferPct: null, liveLiquidationUsd: null, livePerpShortUnits };
}

/**
 * Fallback live pricing for an open position whose pair was filtered out of the entry scanner
 * (for example during a >10% depeg or thin spot liquidity — exactly when BASIS_DIVERGED / MARGIN_LOW matter most!).
 * Fails closed (`null`) unless BOTH live Phoenix mark AND live spot price were freshly obtained so
 * stale entry prices never fabricate bogus basis divergence or mask a triggered exit.
 */
async function resolveFallbackLiveLeg(
  pos: FundingPositionRecord,
  rawMarkets: ReadonlyMap<string, Readonly<{ markPrice: number | null; maintenanceRatio: number | null }>>,
  spotCache: Map<string, number | null>,
): Promise<Readonly<{ perpMarkUsd: number; spotPriceUsd: number; fundingAnnualPct: number | null; maintenanceRatio: number | null }> | null> {
  const m = rawMarkets.get(pos.symbol.toUpperCase()) ?? null;
  if (!m || m.markPrice === null || !Number.isFinite(m.markPrice) || m.markPrice <= 0) return null;
  let spotPriceUsd = spotCache.get(pos.spotMint);
  if (spotPriceUsd === undefined) {
    const read = await readSpotMarket(pos.spotMint).catch(() => null);
    spotPriceUsd = read?.ok && read.market && read.market.price !== null && read.market.price > 0 ? read.market.price : null;
    spotCache.set(pos.spotMint, spotPriceUsd);
  }
  if (spotPriceUsd === null || !Number.isFinite(spotPriceUsd) || spotPriceUsd <= 0) return null;
  return {
    perpMarkUsd: m.markPrice,
    spotPriceUsd,
    fundingAnnualPct: null,
    maintenanceRatio: m.maintenanceRatio ?? null,
  };
}

type SigState = "LANDED" | "FAILED" | "UNKNOWN";

/** Batched signature status lookup for live positions awaiting Leg 1 or Leg 2 reconciliation. */
async function readPendingSignatureStates(
  rows: readonly FundingPositionRecord[],
  checkSignatures?: (sigs: readonly string[]) => Promise<ReadonlyMap<string, SigState>>,
): Promise<ReadonlyMap<string, SigState>> {
  const sigs = new Set<string>();
  for (const pos of rows) {
    if (pos.mode !== "live" || pos.status === "closed") continue;
    if ((pos.pendingLeg1Reconcile === true || (pos.pendingLeg1Reconcile === undefined && pos.lastAlertKey === "leg1_unknown")) && pos.entryPerpSig) {
      sigs.add(pos.entryPerpSig);
    }
    if ((pos.pendingLeg2Reconcile === true || (pos.pendingLeg2Reconcile === undefined && pos.lastAlertKey === "leg2_unknown")) && pos.entrySpotSig) {
      sigs.add(pos.entrySpotSig);
    }
    if (pos.pendingExitSpotReconcile === true && pos.exitSpotSig) {
      sigs.add(pos.exitSpotSig);
    }
  }
  if (sigs.size === 0) return new Map();
  const list = [...sigs];
  if (checkSignatures) {
    return checkSignatures(list).catch(() => new Map());
  }
  const [conn] = fundingConnections();
  if (!conn) return new Map();
  const statuses = await signatureStates(conn, list, 5_000).catch(() => null);
  const map = new Map<string, SigState>();
  if (statuses) {
    for (let i = 0; i < list.length; i += 1) {
      const st = statuses[i];
      if (st) map.set(list[i]!, st.state);
    }
  }
  return map;
}

/**
 * Reconciles uncertain `AMBIGUOUS_LEG_1` and `AMBIGUOUS_LEG_2` records against on-chain signature
 * states and Phoenix account positions. Returns `{ pos, closed }` when updated, or `{ pos, closed: false }`.
 */
async function reconcilePendingLegs(
  store: GuardStore,
  pos: FundingPositionRecord,
  liveAccount: FuturesAccount | null,
  sigStates: ReadonlyMap<string, SigState>,
  nowMs: number,
): Promise<Readonly<{ pos: FundingPositionRecord; closed: boolean }>> {
  if (pos.mode !== "live" || pos.status === "closed") return { pos, closed: false };

  // 1. Reconcile uncertain Leg 1 (Phoenix FOK short).
  if (pos.pendingLeg1Reconcile === true || (pos.pendingLeg1Reconcile === undefined && pos.lastAlertKey === "leg1_unknown")) {
    const leg1SigState = pos.entryPerpSig ? sigStates.get(pos.entryPerpSig) : undefined;
    if (leg1SigState === "FAILED") {
      const closedRec: FundingPositionRecord = {
        ...pos,
        status: "closed",
        closedAt: nowMs,
        closeReason: "UNWOUND",
        closedPnlUsd: 0,
        pendingLeg1Reconcile: false,
        lastCheckedAt: nowMs,
      };
      await savePosition(store, closedRec);
      return { pos: closedRec, closed: true };
    }
    if (leg1SigState === "LANDED") {
      const confirmedExposed: FundingPositionRecord = {
        ...pos,
        status: "unwind_needed",
        pendingLeg1Reconcile: false,
        lastCheckedAt: nowMs,
      };
      await savePosition(store, confirmedExposed);
      return { pos: confirmedExposed, closed: false };
    }
    if (liveAccount && nowMs - pos.openedAt >= LEG1_RECONCILE_GRACE_MS) {
      // Fail-closed: treat an unparsed null size as an active short so we never falsely close an exposed short!
      const hasLiveShort = liveAccount.positions.some(
        (p) =>
          p.symbol.toUpperCase() === pos.symbol.toUpperCase() &&
          p.side === "short" &&
          p.subaccount === 0 &&
          (p.size === null || p.size > 0),
      );
      if (!hasLiveShort) {
        const closedRec: FundingPositionRecord = {
          ...pos,
          status: "closed",
          closedAt: nowMs,
          closeReason: "UNWOUND",
          closedPnlUsd: 0,
          pendingLeg1Reconcile: false,
          lastCheckedAt: nowMs,
        };
        await savePosition(store, closedRec);
        return { pos: closedRec, closed: true };
      }
      const confirmedExposed: FundingPositionRecord = {
        ...pos,
        status: "unwind_needed",
        pendingLeg1Reconcile: false,
        lastCheckedAt: nowMs,
      };
      await savePosition(store, confirmedExposed);
      return { pos: confirmedExposed, closed: false };
    }
  }

  // 2. Reconcile uncertain Leg 2 (Spot buy after Leg 1 short landed).
  if (pos.pendingLeg2Reconcile === true || (pos.pendingLeg2Reconcile === undefined && pos.lastAlertKey === "leg2_unknown")) {
    const leg2SigState = pos.entrySpotSig ? sigStates.get(pos.entrySpotSig) : undefined;
    if (leg2SigState === "LANDED") {
      const hedged: FundingPositionRecord = {
        ...pos,
        pendingLeg2Reconcile: false,
        ...(pos.lastAlertKey === "leg2_unknown" ? { lastAlertKey: null } : {}),
        lastCheckedAt: nowMs,
      };
      await savePosition(store, hedged);
      return { pos: hedged, closed: false };
    }
    if (leg2SigState === "FAILED" || (leg2SigState === "UNKNOWN" && nowMs - pos.openedAt >= LEG1_RECONCILE_GRACE_MS)) {
      // If Phoenix short was already closed (`exitPerpSig !== null`), NEVER transition to `unwind_needed`:
      // confirmed failed Leg 2 means both legs are flat (close cleanly); expired unknown keeps `exit_due`.
      if (pos.exitPerpSig !== null) {
        if (leg2SigState === "FAILED") {
          const closedRec: FundingPositionRecord = {
            ...pos,
            status: "closed",
            closedAt: nowMs,
            closeReason: pos.triggeredReasons[0] ?? "UNWOUND",
            pendingLeg2Reconcile: false,
            ...(pos.lastAlertKey === "leg2_unknown" ? { lastAlertKey: null } : {}),
            lastCheckedAt: nowMs,
          };
          await savePosition(store, closedRec);
          return { pos: closedRec, closed: true };
        }
        const clearedDue: FundingPositionRecord = {
          ...pos,
          status: "exit_due",
          pendingLeg2Reconcile: false,
          ...(pos.lastAlertKey === "leg2_unknown" ? { lastAlertKey: null } : {}),
          lastCheckedAt: nowMs,
        };
        await savePosition(store, clearedDue);
        return { pos: clearedDue, closed: false };
      }
      const exposed: FundingPositionRecord = {
        ...pos,
        status: "unwind_needed",
        pendingLeg2Reconcile: false,
        ...(pos.lastAlertKey === "leg2_unknown" ? { lastAlertKey: null } : {}),
        lastCheckedAt: nowMs,
      };
      await savePosition(store, exposed);
      return { pos: exposed, closed: false };
    }
  }

  // 3. Reconcile uncertain exit spot sell so a late-confirming spot sale closes cleanly and never triggers duplicate sells.
  if (pos.pendingExitSpotReconcile === true && pos.exitSpotSig) {
    const exitSpotState = sigStates.get(pos.exitSpotSig);
    if (exitSpotState === "LANDED") {
      const closedRec: FundingPositionRecord = {
        ...pos,
        status: "closed",
        closedAt: nowMs,
        closeReason: pos.triggeredReasons[0] ?? "MANUAL",
        pendingExitSpotReconcile: false,
        exitSpotSubmittedAt: null,
        lastCheckedAt: nowMs,
      };
      await savePosition(store, closedRec);
      return { pos: closedRec, closed: true };
    }
    const submittedAt = pos.exitSpotSubmittedAt ?? pos.lastCheckedAt;
    if (exitSpotState === "FAILED" || (exitSpotState === "UNKNOWN" && nowMs - submittedAt >= LEG1_RECONCILE_GRACE_MS)) {
      const cleared: FundingPositionRecord = {
        ...pos,
        pendingExitSpotReconcile: false,
        exitSpotSubmittedAt: null,
        lastCheckedAt: nowMs,
      };
      await savePosition(store, cleared);
      return { pos: cleared, closed: false };
    }
  }

  return { pos, closed: false };
}

/**
 * Lists all funding positions (live & shadow) for one owner with live mark-to-market
 * valuations, accruing shadow funding, reconciling ambiguous legs, and auto-closing
 * shadow positions whose exit rules fired.
 */
export async function listFundingPositionsWithValuation(
  owner: string,
  deps: Readonly<{
    env?: Env;
    store?: GuardStore;
    now?: () => number;
    checkSignatures?: (sigs: readonly string[]) => Promise<ReadonlyMap<string, SigState>>;
    readAccount?: (owner: string) => Promise<Awaited<ReturnType<typeof readFuturesAccount>> | null>;
    scan?: () => Promise<Readonly<{ opportunities: readonly FundingOpportunity[] }> | null>;
  }> = {},
): Promise<readonly EnrichedFundingPosition[]> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? getGuardRuntime().store;
  const now = deps.now ?? Date.now;
  const ts = now();

  const rows = await listOwnerPositions(store, owner);
  if (rows.length === 0) return [];

  const hasOpen = rows.some((r) => r.status !== "closed");
  const hasLiveOpen = rows.some((r) => r.mode === "live" && r.status !== "closed");

  const [snapshot, accountRead, sigStates] = await Promise.all([
    hasOpen
      ? deps.scan
        ? deps.scan().catch(() => null)
        : scanFundingOpportunities({ env, now }).catch(() => null)
      : Promise.resolve(null),
    hasLiveOpen
      ? deps.readAccount
        ? deps.readAccount(owner).catch(() => null)
        : readFuturesAccount(owner, now).catch(() => null)
      : Promise.resolve(null),
    hasLiveOpen ? readPendingSignatureStates(rows, deps.checkSignatures) : Promise.resolve(new Map<string, SigState>()),
  ]);
  const oppBySymbol = new Map((snapshot?.opportunities ?? []).map((o) => [o.symbol.toUpperCase(), o]));
  const liveAccount = accountRead?.ok ? accountRead.value : null;

  // Lazy fallback Phoenix market marks only when at least one open position is absent from oppBySymbol.
  const needsFallback = !deps.scan && rows.some((r) => r.status !== "closed" && !oppBySymbol.has(r.symbol.toUpperCase()));
  const rawMarkets = new Map<string, Readonly<{ markPrice: number | null; maintenanceRatio: number | null }>>();
  if (needsFallback) {
    const mRead = await readFuturesMarkets(now).catch(() => null);
    if (mRead?.ok) {
      for (const m of mRead.value.markets) {
        rawMarkets.set(m.symbol.toUpperCase(), { markPrice: m.markPrice, maintenanceRatio: m.maintenanceRatio ?? null });
      }
    }
  }
  const spotCache = new Map<string, number | null>();

  const out: EnrichedFundingPosition[] = [];
  for (const rawPos of rows) {
    if (rawPos.status === "closed") {
      out.push({ position: rawPos, valuation: null });
      continue;
    }

    const rec = await reconcilePendingLegs(store, rawPos, liveAccount, sigStates, ts);
    const pos = rec.pos;
    if (rec.closed) {
      out.push({ position: pos, valuation: null });
      continue;
    }

    const opp = oppBySymbol.get(pos.symbol.toUpperCase()) ?? null;
    const marketLeg = opp
      ? {
          perpMarkUsd: opp.perpMarkUsd,
          spotPriceUsd: opp.spotPriceUsd,
          fundingAnnualPct: opp.fundingAnnualPct,
          maintenanceRatio: opp.maintenanceRatio,
        }
      : deps.scan
        ? null
        : await resolveFallbackLiveLeg(pos, rawMarkets, spotCache);
    if (!marketLeg) {
      out.push({ position: pos, valuation: null });
      continue;
    }

    const marginFacts = liveMarginFromAccount(pos, liveAccount, marketLeg.perpMarkUsd, marketLeg.maintenanceRatio);
    const live: LiveLegSnapshot = {
      perpMarkUsd: marketLeg.perpMarkUsd,
      spotPriceUsd: marketLeg.spotPriceUsd,
      fundingAnnualPct: marketLeg.fundingAnnualPct,
      liveMarginBufferPct: marginFacts.liveMarginBufferPct,
      liveLiquidationUsd: marginFacts.liveLiquidationUsd,
      livePerpShortUnits: marginFacts.livePerpShortUnits,
    };
    const valuation = computePositionValuation(pos, live, ts, marketLeg.maintenanceRatio);

    // Shadow positions auto-close on triggered exit rules & persist accrued funding.
    let current = pos;
    if (pos.mode === "shadow") {
      if (valuation.triggeredReasons.length > 0) {
        current = {
          ...pos,
          status: "closed",
          closedAt: ts,
          closeReason: valuation.triggeredReasons[0]!,
          accruedFundingUsd: valuation.accruedFundingUsd,
          lastAccruedAt: ts,
          triggeredReasons: valuation.triggeredReasons,
          closedPnlUsd: valuation.netPnlUsd,
          closedPerpUsd: marketLeg.perpMarkUsd,
          closedSpotUsd: marketLeg.spotPriceUsd,
          lastCheckedAt: ts,
        };
        await savePosition(store, current);
      } else if (ts - pos.lastAccruedAt >= 60_000) {
        current = {
          ...pos,
          accruedFundingUsd: valuation.accruedFundingUsd,
          lastAccruedAt: ts,
          lastCheckedAt: ts,
        };
        await savePosition(store, current);
      }
    } else if (pos.status === "active" && valuation.triggeredReasons.length > 0) {
      current = {
        ...pos,
        status: "exit_due",
        triggeredReasons: valuation.triggeredReasons,
        lastCheckedAt: ts,
      };
      await savePosition(store, current);
    } else if (
      pos.status === "exit_due" &&
      pos.exitPerpSig === null &&
      pos.pendingLeg2Reconcile !== true &&
      pos.pendingExitSpotReconcile !== true &&
      marketLeg.fundingAnnualPct !== null &&
      valuation.triggeredReasons.length === 0
    ) {
      current = {
        ...pos,
        status: "active",
        triggeredReasons: [],
        lastCheckedAt: ts,
      };
      await savePosition(store, current);
    }

    out.push({ position: current, valuation });
  }
  return out;
}

/**
 * Background monitoring cron tick (called from `tickMonitoring`):
 * - Accrues hourly funding and auto-closes triggered shadow positions.
 * - Reconciles ambiguous Leg 1 / Leg 2 live entries against on-chain signature & Phoenix state.
 * - Evaluates all live positions against live Phoenix funding/basis/margin/term (with fail-closed
 *   fallback pricing if the scanner filtered out a depegged pair), updates status to `exit_due`,
 *   and emits deduplicated inbox + preference-gated Telegram/push alerts (including `unwind_needed`
 *   and partial-spot exits even during market-data outages).
 */
export async function tickFundingMonitor(
  store: GuardStore,
  nowMs: number,
  locale: "en" | "uk" = "en",
  deps: Readonly<{
    env?: Env;
    scan?: () => Promise<Readonly<{ opportunities: readonly FundingOpportunity[] }> | null>;
    readAccount?: (owner: string) => Promise<Awaited<ReturnType<typeof readFuturesAccount>> | null>;
    checkSignatures?: (sigs: readonly string[]) => Promise<ReadonlyMap<string, SigState>>;
  }> = {},
): Promise<Readonly<{ checked: number; shadowClosed: number; liveAlerts: number }>> {
  const all = await store.collection<FundingPositionRecord>(FUNDING_BOT_COLLECTION).valuesWithPrefix("p:");
  const open = all.filter((row): row is FundingPositionRecord => Boolean(row && row.status !== "closed"));
  if (open.length === 0) return { checked: 0, shadowClosed: 0, liveAlerts: 0 };

  const env = deps.env ?? process.env;
  const [snapshot, sigStates] = await Promise.all([
    deps.scan
      ? deps.scan().catch(() => null)
      : scanFundingOpportunities({ env, now: () => nowMs }).catch(() => null),
    readPendingSignatureStates(open, deps.checkSignatures),
  ]);
  const oppBySymbol = new Map((snapshot?.opportunities ?? []).map((o) => [o.symbol.toUpperCase(), o]));

  // Deduplicate Phoenix account reads per live owner.
  const liveOwners = [...new Set(open.filter((p) => p.mode === "live").map((p) => p.owner))];
  const accounts = new Map<string, Awaited<ReturnType<typeof readFuturesAccount>>>();
  await Promise.all(
    liveOwners.map(async (owner) => {
      const acc = deps.readAccount
        ? await deps.readAccount(owner).catch(() => null)
        : await readFuturesAccount(owner, () => nowMs).catch(() => null);
      if (acc) accounts.set(owner, acc);
    }),
  );

  // Fallback raw Phoenix marks only when an open position is missing from the entry scanner (e.g. >10% depeg!).
  const needsFallback = !deps.scan && open.some((p) => !oppBySymbol.has(p.symbol.toUpperCase()));
  const rawMarkets = new Map<string, Readonly<{ markPrice: number | null; maintenanceRatio: number | null }>>();
  if (needsFallback) {
    const mRead = await readFuturesMarkets(() => nowMs).catch(() => null);
    if (mRead?.ok) {
      for (const m of mRead.value.markets) {
        rawMarkets.set(m.symbol.toUpperCase(), { markPrice: m.markPrice, maintenanceRatio: m.maintenanceRatio ?? null });
      }
    }
  }
  const spotCache = new Map<string, number | null>();

  let shadowClosed = 0;
  let liveAlerts = 0;

  for (const rawPos of open) {
    const opp = oppBySymbol.get(rawPos.symbol.toUpperCase()) ?? null;
    const accRead = rawPos.mode === "live" ? accounts.get(rawPos.owner) : null;
    const liveAccount = accRead?.ok ? accRead.value : null;

    const rec = await reconcilePendingLegs(store, rawPos, liveAccount, sigStates, nowMs);
    const pos = rec.pos;
    if (rec.closed) continue;

    const marketLeg = opp
      ? {
          perpMarkUsd: opp.perpMarkUsd,
          spotPriceUsd: opp.spotPriceUsd,
          fundingAnnualPct: opp.fundingAnnualPct,
          maintenanceRatio: opp.maintenanceRatio,
        }
      : deps.scan
        ? null
        : await resolveFallbackLiveLeg(pos, rawMarkets, spotCache);

    if (pos.mode === "shadow") {
      if (!marketLeg) continue;
      const live: LiveLegSnapshot = {
        perpMarkUsd: marketLeg.perpMarkUsd,
        spotPriceUsd: marketLeg.spotPriceUsd,
        fundingAnnualPct: marketLeg.fundingAnnualPct,
      };
      const triggers = evaluateExitRules(pos, live, nowMs, marketLeg.maintenanceRatio);
      const accrual = computeFundingAccrualUsd(pos.notionalUsd, marketLeg.fundingAnnualPct, pos.lastAccruedAt, nowMs);
      const val = computePositionValuation(pos, live, nowMs, marketLeg.maintenanceRatio);
      if (triggers.length > 0) {
        await savePosition(store, {
          ...pos,
          status: "closed",
          closedAt: nowMs,
          closeReason: triggers[0]!,
          accruedFundingUsd: pos.accruedFundingUsd + accrual,
          lastAccruedAt: nowMs,
          triggeredReasons: triggers,
          closedPnlUsd: val.netPnlUsd,
          closedPerpUsd: marketLeg.perpMarkUsd,
          closedSpotUsd: marketLeg.spotPriceUsd,
          lastCheckedAt: nowMs,
        });
        shadowClosed += 1;
      } else {
        await savePosition(store, {
          ...pos,
          accruedFundingUsd: pos.accruedFundingUsd + accrual,
          lastAccruedAt: nowMs,
          lastCheckedAt: nowMs,
        });
      }
      continue;
    }

    // Live position evaluation (urgent unwind_needed and partial-spot exit_due STILL alert even when marketLeg is null!).
    let triggers: readonly FundingExitTrigger[] = [];
    if (marketLeg) {
      const marginFacts = liveMarginFromAccount(pos, liveAccount, marketLeg.perpMarkUsd, marketLeg.maintenanceRatio);
      const live: LiveLegSnapshot = {
        perpMarkUsd: marketLeg.perpMarkUsd,
        spotPriceUsd: marketLeg.spotPriceUsd,
        fundingAnnualPct: marketLeg.fundingAnnualPct,
        liveMarginBufferPct: marginFacts.liveMarginBufferPct,
        liveLiquidationUsd: marginFacts.liveLiquidationUsd,
        livePerpShortUnits: marginFacts.livePerpShortUnits,
      };
      triggers = evaluateExitRules(pos, live, nowMs, marketLeg.maintenanceRatio);
    }

    // Suppress alerts and `lastCheckedAt` writes while an exit spot sell OR post-short-close Leg 2 spot buy is still confirming.
    const exitSpotInFlight =
      (pos.status !== "unwind_needed" && pos.pendingExitSpotReconcile === true) ||
      (pos.status === "exit_due" && pos.exitPerpSig !== null && pos.pendingLeg2Reconcile === true);
    const partialSpotPending =
      pos.status === "exit_due" &&
      pos.exitPerpSig !== null &&
      pos.pendingExitSpotReconcile !== true &&
      pos.pendingLeg2Reconcile !== true;
    const alertReasons: readonly FundingAlertReason[] = exitSpotInFlight
      ? []
      : pos.status === "unwind_needed"
        ? ["UNWIND_NEEDED", ...triggers]
        : partialSpotPending
          ? ["SPOT_REMAINING", ...triggers]
          : triggers;

    if (alertReasons.length > 0) {
      const alertKey =
        pos.status === "unwind_needed"
          ? `unwind_needed:${triggers.join(",")}`
          : partialSpotPending
            ? `partial_spot:${triggers.join(",")}`
            : triggers.join(",");
      const shouldAlert = pos.lastAlertKey !== alertKey || pos.lastAlertAt === null || nowMs - pos.lastAlertAt >= ALERT_COOLDOWN_MS;
      const nextStatus = pos.status === "unwind_needed" ? "unwind_needed" : "exit_due";

      let alerted = false;
      if (shouldAlert) {
        const copy = fundingAlertText(pos, alertReasons);
        const triggerId = `${FUNDING_BOT_TRIGGER_PREFIX}${pos.id}:${alertKey}:${Math.floor(nowMs / ALERT_COOLDOWN_MS)}`;
        const atIso = new Date(nowMs).toISOString();
        const claimed = await claimTrigger(store, `${pos.owner}:${triggerId}`, atIso);
        if (claimed) {
          const prefs = await readPreferences(store, pos.owner);
          const inboxId = newInboxId();
          const href = fundingBotExitHref(pos.id);
          const inbox: InboxRecord = {
            id: inboxId,
            owner: pos.owner,
            monitorId: `funding:${pos.id}`,
            triggerId,
            title: copy[locale].title,
            reason: copy[locale].reason,
            context: pos.symbol,
            href,
            cta: copy[locale].cta,
            paper: false,
            unread: true,
            createdAt: atIso,
            locale,
            text: {
              en: { title: copy.en.title, reason: copy.en.reason },
              uk: { title: copy.uk.title, reason: copy.uk.reason },
            },
          };
          await inboxOf(store).set(inboxKeyOf(pos.owner, inboxId), inbox);
          if (prefs.telegram) await enqueue(store, pos.owner, triggerId, inboxId, "telegram", atIso);
          if (prefs.push) await enqueue(store, pos.owner, triggerId, inboxId, "push", atIso);
          liveAlerts += 1;
          alerted = true;
        }
      }

      // Persist lastAlertAt/lastAlertKey ONLY when alert was actually claimed and dispatched!
      const updated: FundingPositionRecord = {
        ...pos,
        status: nextStatus,
        triggeredReasons: triggers.length > 0 ? triggers : pos.triggeredReasons,
        lastCheckedAt: nowMs,
        ...(alerted ? { lastAlertAt: nowMs, lastAlertKey: alertKey } : {}),
      };
      await savePosition(store, updated);
    } else if (
      pos.status === "exit_due" &&
      pos.exitPerpSig === null &&
      pos.pendingLeg2Reconcile !== true &&
      pos.pendingExitSpotReconcile !== true &&
      marketLeg !== null &&
      marketLeg.fundingAnnualPct !== null
    ) {
      // Conditions recovered (e.g. funding turned positive again & basis converged before manual exit).
      await savePosition(store, {
        ...pos,
        status: "active",
        triggeredReasons: [],
        lastCheckedAt: nowMs,
      });
    }
  }

  return { checked: open.length, shadowClosed, liveAlerts };
}

/** Quick check for Phoenix markets count & readiness without exposing secrets. */
export async function fundingBotReadiness(env: Env = process.env): Promise<Readonly<{ open: boolean; ordersOpen: boolean; swapOpen: boolean; equitiesEnabled: boolean }>> {
  const marketsOk = await readFuturesMarkets().then((r) => r.ok).catch(() => false);
  const snap = marketsOk ? await scanFundingOpportunities({ env }).catch(() => null) : null;
  return {
    open: fundingBotOpen(env[FUNDING_BOT_ENV]),
    ordersOpen: admitOrders(null, env).ok,
    swapOpen: resolveSolanaLaneState("SWAP", env) === "OPEN",
    equitiesEnabled: snap?.equitiesEnabled ?? false,
  };
}
