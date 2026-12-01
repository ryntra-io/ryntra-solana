/**
 * DFlow Spot Swap API (`quote-api.dflow.net/order`) — second independent Solana
 * swap lane alongside Jupiter `/build`.
 *
 * DFlow takes 0% protocol fee on spot swaps, so Ryntra's `platformFeeBps` lands
 * whole in Ryntra's canonical token account (`feeAccount`) inside the same
 * atomic Solana `v0` transaction (`executionMode: "sync"`), submitted once
 * through Ryntra's own RPC (`path: "BUILD_SUBMIT"`). Every order's wire bytes
 * are decoded and verified here (v0, single signer = taker, feeAccount static,
 * ComputeBudget priority fee <= 300 000 lamports) and then pass Ryntra's full
 * byte inspector, simulation effect firewall, on-chain fee proof, and swap
 * policy before reaching a wallet.
 *
 * Nothing here signs, sends or retries. Keyless access is never used on this
 * lane; the API key stays inside a closure and is never serialized or logged.
 */

import { randomUUID } from "node:crypto";

import {
  buildServiceFee,
  COMPUTE_UNIT_LIMIT_MAX,
  PRIORITY_FEE_CEILING_LAMPORTS,
  type JupiterBuildRequest,
} from "./jupiter-build.ts";
import {
  JUPITER_ORDER_REVIEW_WINDOW_MS,
  JUPITER_ORDER_SLIPPAGE_MAX_BPS,
  MAX_ROUTE_HOPS,
  asAmount,
  asInteger,
  asObject,
  asText,
  readBoundedJson,
  type JupiterExecutableOrder,
  type JupiterExecutableOrderFailure,
  type JupiterOrderQuote,
  type JupiterRouteHop,
} from "./quotes.ts";
import {
  decodeCanonicalWireBase64,
  decodeSwapWire,
  SWAP_MAX_LOADED_ACCOUNTS_DATA,
  V0_MAX_WIRE_BYTES,
  V1_MAX_WIRE_BYTES,
} from "./swap-wire.ts";

export const DFLOW_SPOT_BASE_URL = "https://quote-api.dflow.net";
export const DFLOW_API_KEY_ENV = "RYNTRA_DFLOW_API_KEY";
export const DFLOW_SPOT_MODE_ENV = "RYNTRA_DFLOW_SPOT";
export const DFLOW_ROUTER_PROGRAM = "DF1ow4tspfHX9JwWJsAb9epbkA8hmpSEAtxXy1V27QBH";

const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";
/** Lamports per signature, Solana's base fee. */
const SIGNATURE_FEE_LAMPORTS = 5_000;
/** Default Solana compute-unit allocation per non-ComputeBudget instruction when SetComputeUnitLimit is absent. */
const DEFAULT_CU_PER_INSTRUCTION = 200_000;
const MICRO_LAMPORTS_PER_LAMPORT = 1_000_000n;
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW_POSITIVE = /^[1-9][0-9]{0,39}$/;
const RAW_NON_NEGATIVE = /^(?:0|[1-9][0-9]{0,39})$/;
const DECIMAL_TEXT = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

/**
 * Operator switch for the DFlow Spot lane:
 * - `primary` (default whenever `RYNTRA_DFLOW_API_KEY` is set): asks DFlow first
 *   (0% DFlow protocol fee — 100% of Ryntra's platformFeeBps lands in our fee wallet,
 *   no 50 bps floor, native Solana v1 support) and falls back cleanly to Jupiter if
 *   DFlow refuses or cannot route.
 * - `auto`: runs beside Jupiter `/build` for the better net price, and takes over
 *   immediately when Jupiter's shared rate window is low.
 * - `closed` / `off`: emergency kill switch — disables DFlow instantly without a release.
 */
export type DFlowSpotMode = "auto" | "primary" | "closed";

export function dflowSpotModeInForce(env: Record<string, string | undefined> = process.env): DFlowSpotMode {
  const raw = env[DFLOW_SPOT_MODE_ENV]?.trim().toLowerCase();
  if (raw === "closed" || raw === "off" || raw === "0" || raw === "false") return "closed";
  if (raw === "auto" || raw === "both") return "auto";
  return "primary";
}

export type DFlowSpotEndpoint = Readonly<{
  ok: true;
  baseUrl: typeof DFLOW_SPOT_BASE_URL;
  orderUrl: `${typeof DFLOW_SPOT_BASE_URL}/order`;
  label: string;
  /** The key lives only in this closure, never in serializable state. */
  authorizationHeaders(): Readonly<Record<string, string>>;
}>;

export function resolveDFlowSpotEndpoint(
  env: Record<string, string | undefined> = process.env,
): DFlowSpotEndpoint | null {
  if (dflowSpotModeInForce(env) === "closed") return null;
  const apiKey = env[DFLOW_API_KEY_ENV]?.trim();
  if (!apiKey) return null;
  return {
    ok: true,
    baseUrl: DFLOW_SPOT_BASE_URL,
    orderUrl: `${DFLOW_SPOT_BASE_URL}/order`,
    label: `DFlow Spot API, keyed production (${new URL(DFLOW_SPOT_BASE_URL).host})`,
    authorizationHeaders: () => ({ "x-api-key": apiKey }),
  };
}

export type DFlowQuoteResult = Readonly<{ ok: true; quote: JupiterOrderQuote }> | JupiterExecutableOrderFailure;
export type DFlowOrderResult = Readonly<{ ok: true; order: JupiterExecutableOrder }> | JupiterExecutableOrderFailure;

const failure = (
  code: JupiterExecutableOrderFailure["code"],
  reason: string,
  extra: Partial<Pick<JupiterExecutableOrderFailure, "status" | "errorCode" | "access" | "router" | "retryWaitMs">> = {},
): JupiterExecutableOrderFailure => ({
  ok: false,
  code,
  reason,
  errorCode: null,
  status: null,
  access: "production",
  router: "dflow",
  ...extra,
});

function retryWaitMsOf(headers: Headers): number | undefined {
  const raw = Number(headers.get("retry-after") ?? "");
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.min(10_000, Math.round(raw * 1_000));
}

function dflowSaysNoRoute(rawBody: Record<string, unknown>): boolean {
  const code = typeof rawBody.code === "string" ? rawBody.code.toLowerCase() : "";
  const msg = typeof rawBody.msg === "string" ? rawBody.msg : typeof rawBody.error === "string" ? rawBody.error : "";
  return code === "route_not_found" || /route not found|no route/i.test(msg);
}

function asAddress(value: unknown, field: string): string {
  const text = asText(value, field, 44);
  if (!BASE58_ADDRESS.test(text)) throw new Error(`${field} is not a valid Solana base58 address.`);
  return text;
}

function asPositiveAmount(value: unknown, field: string): string {
  const text = asAmount(value, field);
  if (!RAW_POSITIVE.test(text)) throw new Error(`${field} must be a canonical positive whole number.`);
  return text;
}

function asNonNegativeAmount(value: unknown, field: string): string {
  const text = asAmount(value, field);
  if (!RAW_NON_NEGATIVE.test(text)) throw new Error(`${field} must be a canonical non-negative whole number.`);
  return text;
}

function routeOf(routePlan: unknown): readonly JupiterRouteHop[] {
  if (!Array.isArray(routePlan) || routePlan.length === 0 || routePlan.length > MAX_ROUTE_HOPS) {
    throw new Error(`routePlan must be a non-empty array with at most ${MAX_ROUTE_HOPS} hops.`);
  }
  return routePlan.map((candidate, index) => {
    const hop = asObject(candidate, `routePlan[${index}]`);
    return {
      ammKey: asAddress(hop.marketKey, `routePlan[${index}].marketKey`),
      label: asText(hop.venue, `routePlan[${index}].venue`, 96),
      inputMint: asAddress(hop.inputMint, `routePlan[${index}].inputMint`),
      outputMint: asAddress(hop.outputMint, `routePlan[${index}].outputMint`),
      inAmountRaw: asNonNegativeAmount(hop.inAmount, `routePlan[${index}].inAmount`),
      outAmountRaw: asNonNegativeAmount(hop.outAmount, `routePlan[${index}].outAmount`),
      basisPoints: 10_000,
    };
  });
}

/** Formats numeric or string priceImpactPct as a plain decimal string (never scientific notation) bounded to 64 chars. */
function priceImpactOf(value: unknown): string {
  let text: string;
  if (typeof value === "number" && Number.isFinite(value)) {
    const raw = String(value);
    text = /[eE]/.test(raw) ? value.toFixed(12).replace(/\.?0+$/, "") : raw;
    if (text === "-0") text = "0";
  } else {
    text = asText(value, "priceImpactPct", 64);
    if (/[eE]/.test(text)) {
      const parsed = Number(text);
      if (Number.isFinite(parsed)) {
        text = parsed.toFixed(12).replace(/\.?0+$/, "");
        if (text === "-0") text = "0";
      }
    }
  }
  if (!DECIMAL_TEXT.test(text) || text.length > 64) {
    throw new Error("priceImpactPct is not a bounded decimal figure.");
  }
  return text;
}

function verifyPlatformFee(
  rawFee: unknown,
  request: JupiterBuildRequest,
  outAmountRaw: string,
): void {
  const fee = request.fee && request.fee.bps > 0 ? request.fee : null;
  if (!fee) {
    if (rawFee === null || rawFee === undefined) return;
    const obj = asObject(rawFee, "platformFee");
    const bps = asInteger(obj.feeBps, "platformFee.feeBps", 10_000);
    if (bps !== 0) throw new Error("DFlow applied an unrequested platformFee.");
    if (obj.amount !== undefined && obj.amount !== null) {
      const amount = asNonNegativeAmount(obj.amount, "platformFee.amount");
      if (amount !== "0") throw new Error("DFlow reported non-zero platformFee.amount when no fee was requested.");
    }
    return;
  }
  const obj = asObject(rawFee, "platformFee");
  const bps = asInteger(obj.feeBps, "platformFee.feeBps", 10_000);
  if (bps !== fee.bps) throw new Error(`DFlow answered platformFee.feeBps=${bps}, expected ${fee.bps}.`);
  const expectedMode = fee.side === "INPUT" ? "inputMint" : "outputMint";
  const mode = asText(obj.mode, "platformFee.mode", 32);
  if (mode !== expectedMode) throw new Error(`DFlow answered platformFee.mode=${mode}, expected ${expectedMode}.`);
  const amountRaw = asNonNegativeAmount(obj.amount, "platformFee.amount");
  const actual = BigInt(amountRaw);
  if (fee.side === "INPUT") {
    const expected = (BigInt(request.amountRaw) * BigInt(fee.bps)) / 10_000n;
    if (actual !== expected) {
      throw new Error(`DFlow input platformFee.amount=${amountRaw} does not equal expected ${expected}.`);
    }
  } else {
    const outAmount = BigInt(outAmountRaw);
    if (outAmount > 0n && actual <= 0n) {
      throw new Error("DFlow output platformFee.amount must be positive.");
    }
    if (actual * 10_000n > BigInt(fee.bps) * (actual + outAmount) + 10_000n) {
      throw new Error(`DFlow output platformFee.amount=${amountRaw} exceeds ${fee.bps} bps of the route output.`);
    }
  }
}

/**
 * Decodes DFlow's wire transaction before accepting it as an executable order:
 * proves v0 or v1 (matching allowed versions), single taker signer, static
 * feeAccount when a fee is requested, and exact ComputeBudget / v1Config
 * priority fee <= PRIORITY_FEE_CEILING_LAMPORTS.
 */
function inspectDFlowWireOrder(
  wire: Uint8Array,
  expectedTaker: string,
  expectedFeeAccount: string | null,
  expectedVersion: 0 | 1,
): Readonly<{ priorityFeeLamports: bigint }> {
  const decoded = decodeSwapWire(wire);
  if (!decoded.ok) {
    throw new Error(`DFlow wire message could not be decoded: ${decoded.reason}`);
  }
  const message = decoded.wire;
  if (message.version !== expectedVersion) {
    throw new Error(`DFlow wire message is version ${message.version}; expected v${expectedVersion}.`);
  }
  if (message.header.numSignerAccounts !== 1) {
    throw new Error(`DFlow wire message requires ${message.header.numSignerAccounts} signers; expected 1 (taker only).`);
  }
  if ((message.staticAccounts[0] ?? "") !== expectedTaker) {
    throw new Error("DFlow wire message fee payer does not match the taker wallet.");
  }
  if (expectedFeeAccount !== null && !message.staticAccounts.includes(expectedFeeAccount)) {
    throw new Error("DFlow wire message does not include Ryntra's feeAccount in staticAccounts.");
  }
  if (message.instructions.length === 0) {
    throw new Error("DFlow wire message carries no instructions.");
  }

  if (message.version === 1) {
    const hasComputeBudget = message.instructions.some(
      (ix) => message.staticAccounts[ix.programAddressIndex] === COMPUTE_BUDGET_PROGRAM,
    );
    if (hasComputeBudget) {
      throw new Error("DFlow v1 wire message must carry limits in message config, not ComputeBudget instructions.");
    }
    const config = message.v1Config;
    if (
      !config ||
      config.heapSize !== null ||
      (config.computeUnitLimit !== null && (config.computeUnitLimit <= 0 || config.computeUnitLimit > COMPUTE_UNIT_LIMIT_MAX)) ||
      (config.loadedAccountsDataSizeLimit !== null &&
        (config.loadedAccountsDataSizeLimit <= 0 || config.loadedAccountsDataSizeLimit > SWAP_MAX_LOADED_ACCOUNTS_DATA))
    ) {
      throw new Error("DFlow v1 wire message config is out of bounds.");
    }
    const priorityFeeLamports = config.priorityFeeLamports ?? 0n;
    if (priorityFeeLamports > PRIORITY_FEE_CEILING_LAMPORTS) {
      throw new Error(`DFlow v1 wire priority fee ${priorityFeeLamports} exceeds ceiling ${PRIORITY_FEE_CEILING_LAMPORTS}.`);
    }
    return { priorityFeeLamports };
  }

  let unitLimit: number | null = null;
  let unitPrice: bigint | null = null;
  let loadedLimit: number | null = null;
  let nonComputeBudgetCount = 0;
  for (const ix of message.instructions) {
    const program = message.staticAccounts[ix.programAddressIndex];
    if (program !== COMPUTE_BUDGET_PROGRAM) {
      nonComputeBudgetCount += 1;
      continue;
    }
    const data = ix.data;
    if (!data || data.length === 0) throw new Error("DFlow wire message carries an empty ComputeBudget instruction.");
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data[0] === 2 && data.length === 5 && unitLimit === null) {
      unitLimit = view.getUint32(1, true);
      if (unitLimit <= 0 || unitLimit > COMPUTE_UNIT_LIMIT_MAX) {
        throw new Error(`DFlow SetComputeUnitLimit=${unitLimit} is out of bounds.`);
      }
      continue;
    }
    if (data[0] === 3 && data.length === 9 && unitPrice === null) {
      unitPrice = view.getBigUint64(1, true);
      continue;
    }
    if (data[0] === 4 && data.length === 5 && loadedLimit === null) {
      loadedLimit = view.getUint32(1, true);
      if (loadedLimit <= 0 || loadedLimit > SWAP_MAX_LOADED_ACCOUNTS_DATA) {
        throw new Error(`DFlow SetLoadedAccountsDataSizeLimit=${loadedLimit} is out of bounds.`);
      }
      continue;
    }
    throw new Error("DFlow wire message carries a duplicate or unsupported ComputeBudget instruction.");
  }

  const effectiveLimit = unitLimit ?? Math.min(COMPUTE_UNIT_LIMIT_MAX, Math.max(1, nonComputeBudgetCount) * DEFAULT_CU_PER_INSTRUCTION);
  const perUnit = unitPrice ?? 0n;
  const priorityFeeLamports = (BigInt(effectiveLimit) * perUnit + MICRO_LAMPORTS_PER_LAMPORT - 1n) / MICRO_LAMPORTS_PER_LAMPORT;
  if (priorityFeeLamports > PRIORITY_FEE_CEILING_LAMPORTS) {
    throw new Error(`DFlow wire priority fee ${priorityFeeLamports} exceeds ceiling ${PRIORITY_FEE_CEILING_LAMPORTS}.`);
  }
  return { priorityFeeLamports };
}

async function askDFlowOrderRaw(
  request: JupiterBuildRequest,
  endpoint: DFlowSpotEndpoint,
  dependencies: Readonly<{ fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number; reviewWindowMs?: number }> = {},
): Promise<Readonly<{ ok: true; quote: JupiterOrderQuote; raw: Record<string, unknown> }> | JupiterExecutableOrderFailure> {
  const pinnedOrderUrl = `${DFLOW_SPOT_BASE_URL}/order` as const;
  if (endpoint.baseUrl !== DFLOW_SPOT_BASE_URL || endpoint.orderUrl !== pinnedOrderUrl) {
    return failure("MALFORMED", "DFlow Spot runs on the pinned production endpoint only.");
  }
  const slippageBps = request.slippageBps;
  if (slippageBps !== undefined && (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > JUPITER_ORDER_SLIPPAGE_MAX_BPS)) {
    return failure("MALFORMED", `The slippage bound must be a whole number of basis points between 1 and ${JUPITER_ORDER_SLIPPAGE_MAX_BPS}.`);
  }
  const fee = request.fee && request.fee.bps > 0 ? request.fee : null;
  if (fee && (!Number.isInteger(fee.bps) || fee.bps >= 10_000)) {
    return failure("MALFORMED", "The fee rate is not a whole number of basis points.");
  }

  const url = new URL(pinnedOrderUrl);
  url.searchParams.set("inputMint", request.inputMint);
  url.searchParams.set("outputMint", request.outputMint);
  url.searchParams.set("amount", request.amountRaw);
  url.searchParams.set("slippageBps", slippageBps !== undefined ? String(slippageBps) : "auto");
  url.searchParams.set("allowAsyncExec", "false");
  const routeAffectingOptions = [
    slippageBps !== undefined ? `slippageBps=${slippageBps}` : "slippageBps=auto",
    "allowAsyncExec=false",
  ];

  if (request.taker) {
    url.searchParams.set("userPublicKey", request.taker);
    url.searchParams.set("prioritizationFeeLamports", "auto");
    url.searchParams.set("maxAutoPriorityFeeLamports", PRIORITY_FEE_CEILING_LAMPORTS.toString());
    routeAffectingOptions.push(`maxAutoPriorityFeeLamports=${PRIORITY_FEE_CEILING_LAMPORTS}`);
    if (request.txFormat === "v1") {
      url.searchParams.set("transactionVersion", "v1");
      routeAffectingOptions.push("transactionVersion=v1");
    }
  }
  if (fee) {
    const mode = fee.side === "INPUT" ? "inputMint" : "outputMint";
    url.searchParams.set("platformFeeBps", String(fee.bps));
    url.searchParams.set("platformFeeMode", mode);
    url.searchParams.set("feeAccount", fee.account);
    routeAffectingOptions.push(`platformFeeBps=${fee.bps}`, `platformFeeMode=${mode}`, "feeAccount=set");
  }

  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const started = Date.now();
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: endpoint.authorizationHeaders(),
      signal: AbortSignal.timeout(dependencies.timeoutMs ?? 8_000),
    });
  } catch {
    return failure("UNREACHABLE", "DFlow did not answer within the request deadline.");
  }

  let body: unknown;
  try {
    body = await readBoundedJson(response);
  } catch {
    return failure("MALFORMED", "DFlow returned an unreadable, oversized, or malformed JSON response.", {
      status: response.status,
    });
  }
  const rawBody = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  /* Never echo upstream response text on 401/403 to eliminate any risk of reflecting auth details. */
  const stated =
    response.status === 401 || response.status === 403
      ? null
      : typeof rawBody.msg === "string" && rawBody.msg.length > 0 && rawBody.msg.length <= 300
        ? rawBody.msg
        : typeof rawBody.error === "string" && rawBody.error.length > 0 && rawBody.error.length <= 300
          ? rawBody.error
          : null;

  if (!response.ok) {
    if (response.status === 429) {
      return failure("RATE_LIMITED", `${endpoint.label} was rate-limited.`, {
        status: 429,
        retryWaitMs: retryWaitMsOf(response.headers),
      });
    }
    const errorCode =
      typeof rawBody.code === "string" && /^[A-Za-z0-9_:-]{1,96}$/.test(rawBody.code)
        ? rawBody.code.toUpperCase()
        : null;
    if (dflowSaysNoRoute(rawBody)) {
      return failure("NO_ROUTE", "DFlow found no route for this pair at this amount.", {
        status: response.status,
        errorCode,
      });
    }
    return failure(
      response.status >= 500 ? "HTTP_ERROR" : "REFUSED",
      stated ? `DFlow refused the order with HTTP ${response.status}: ${stated}` : `DFlow refused the order with HTTP ${response.status}.`,
      { status: response.status, errorCode },
    );
  }

  const observedAt = (dependencies.now ?? (() => new Date()))().toISOString();
  try {
    const raw = asObject(body, "dflowOrder");
    const inputMint = asAddress(raw.inputMint, "inputMint");
    const outputMint = asAddress(raw.outputMint, "outputMint");
    const inAmountRaw = asPositiveAmount(raw.inAmount, "inAmount");
    if (inputMint !== request.inputMint || outputMint !== request.outputMint) {
      throw new Error("DFlow order mints do not match the requested mints.");
    }
    if (inAmountRaw !== request.amountRaw) {
      throw new Error("DFlow order input amount does not match the requested amount.");
    }
    const executionMode = asText(raw.executionMode, "executionMode", 32);
    if (executionMode !== "sync") {
      throw new Error(`DFlow answered executionMode=${executionMode}; only atomic sync swaps are accepted.`);
    }
    const outAmountRaw = asPositiveAmount(raw.outAmount, "outAmount");
    const minReceivedRaw = asPositiveAmount(raw.minOutAmount ?? raw.otherAmountThreshold, "minOutAmount");
    if (BigInt(minReceivedRaw) > BigInt(outAmountRaw)) {
      throw new Error("DFlow minOutAmount exceeds outAmount.");
    }
    verifyPlatformFee(raw.platformFee, request, outAmountRaw);

    const quotedSlippage = asInteger(raw.slippageBps, "slippageBps", 10_000);
    const route = routeOf(raw.routePlan);
    const reviewWindowMs = dependencies.reviewWindowMs ?? JUPITER_ORDER_REVIEW_WINDOW_MS;
    const ryntraFee = buildServiceFee(request);

    const quote: JupiterOrderQuote = {
      schema: "ryntra.solana.jupiter-order-quote",
      schemaVersion: "1.0.0",
      provider: "dflow",
      path: "BUILD_SUBMIT",
      access: "production",
      tier: "pro",
      execution: "NOT_EXECUTED",
      swapType: "dflow-order",
      swapMode: "ExactIn",
      router: "dflow",
      mode: "sync",
      inputMint,
      outputMint,
      inAmountRaw,
      outAmountRaw,
      minReceivedRaw,
      slippageBps: quotedSlippage,
      priceImpactPct: priceImpactOf(raw.priceImpactPct),
      inUsdValue: null,
      outUsdValue: null,
      swapUsdValue: null,
      totalFeeBasisPoints: ryntraFee.basisPoints,
      totalFeeMint: fee?.mint ?? inputMint,
      platformFee: { basisPoints: 0, mint: fee?.mint ?? inputMint, amountRaw: "0" },
      providerFee: { basisPoints: null, mint: null, amountRaw: null },
      ryntraFee,
      providerReferralAccount: null,
      ...(fee ? { ryntraFeeAccount: { owner: fee.owner, account: fee.account } } : {}),
      signatureFeeLamports: String(SIGNATURE_FEE_LAMPORTS),
      signatureFeePayer: request.taker,
      priorityFeeLamports: "0",
      priorityFeePayer: request.taker,
      rentFeeLamports: "0",
      rentFeePayer: null,
      gasless: false,
      guaranteedPrice: false,
      jitOptimized: false,
      route,
      routeAffectingOptions,
      requestId: `build:dflow:${randomUUID()}`,
      taker: null,
      transactionBase64: null,
      providerExpiresAt: null,
      reviewExpiresAt: new Date(Date.parse(observedAt) + reviewWindowMs).toISOString(),
      latencyMs: Date.now() - started,
      observedAt,
      source: {
        ref: `dflow:mainnet:spot-v1:order:${inputMint}->${outputMint}`,
        label: endpoint.label,
      },
    };
    return { ok: true, quote, raw };
  } catch (cause) {
    return failure(
      "MALFORMED",
      `DFlow answered 200 with a shape this version cannot vouch for: ${cause instanceof Error ? cause.message : "unknown shape"}`,
      { status: response.status },
    );
  }
}

/** Read-only Spot quote from DFlow (never requests or accepts transaction bytes). */
export async function fetchDFlowSpotQuote(
  request: Omit<JupiterBuildRequest, "taker">,
  endpoint: DFlowSpotEndpoint,
  dependencies: Readonly<{ fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number; reviewWindowMs?: number }> = {},
): Promise<DFlowQuoteResult> {
  const result = await askDFlowOrderRaw({ ...request, taker: null }, endpoint, dependencies);
  if (!result.ok) return result;
  if (typeof result.raw.transaction === "string" && result.raw.transaction.length > 0) {
    return failure("MALFORMED", "DFlow returned transaction bytes for a wallet-free quote.");
  }
  return { ok: true, quote: result.quote };
}

async function fetchDFlowSpotOrderOnce(
  request: JupiterBuildRequest & Readonly<{ taker: string }>,
  endpoint: DFlowSpotEndpoint,
  dependencies: Readonly<{ fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number; reviewWindowMs?: number }> = {},
): Promise<DFlowOrderResult> {
  const result = await askDFlowOrderRaw(request, endpoint, dependencies);
  if (!result.ok) return result;
  try {
    const raw = result.raw;
    const txVersion = asText(raw.transactionVersion, "transactionVersion", 16);
    const allowV1 = request.txFormat === "v1";
    if (txVersion !== "v0" && !(allowV1 && txVersion === "v1")) {
      throw new Error(
        allowV1
          ? `DFlow returned transactionVersion=${txVersion}; only v0 and v1 transactions are reviewed.`
          : `DFlow returned transactionVersion=${txVersion}; only v0 transactions are reviewed.`,
      );
    }
    const expectedVersion: 0 | 1 = txVersion === "v1" ? 1 : 0;
    const maxBytes = expectedVersion === 1 ? V1_MAX_WIRE_BYTES : V0_MAX_WIRE_BYTES;
    const transactionBase64 = asText(raw.transaction, "transaction", 6_000);
    const wire = decodeCanonicalWireBase64(transactionBase64);
    if (wire === null || wire.byteLength === 0 || wire.byteLength > maxBytes) {
      throw new Error(`DFlow transaction is not canonical base64 within ${maxBytes} bytes.`);
    }
    const lastValidBlockHeight = String(asInteger(raw.lastValidBlockHeight, "lastValidBlockHeight"));
    if (BigInt(lastValidBlockHeight) <= 0n) {
      throw new Error("DFlow lastValidBlockHeight must be positive.");
    }
    const fee = request.fee && request.fee.bps > 0 ? request.fee : null;
    const { priorityFeeLamports } = inspectDFlowWireOrder(wire, request.taker, fee?.account ?? null, expectedVersion);

    return {
      ok: true,
      order: {
        ...result.quote,
        schema: "ryntra.solana.jupiter-executable-order",
        execution: "EXECUTABLE_NOT_SUBMITTED",
        taker: request.taker,
        transactionBase64,
        lastValidBlockHeight,
        priorityFeeLamports: priorityFeeLamports.toString(),
        priorityFeePayer: request.taker,
        /* Exact rent is proved by effectFirewall from simulation and patched onto the Review when durable accounts open. */
        rentFeeLamports: "0",
        rentFeePayer: null,
      },
    };
  } catch (cause) {
    return failure(
      "MALFORMED",
      `DFlow order bytes could not be vouched for: ${cause instanceof Error ? cause.message : "unknown shape"}`,
    );
  }
}

/**
 * Executable Spot order from DFlow: decodes and validates v0 or v1 wire bytes,
 * signers, static feeAccount, and ComputeBudget / v1Config fee cap. When v1 is
 * requested and DFlow cannot fit the route without ALTs (NO_ROUTE / REFUSED),
 * transparently retries once on v0 so the swap stays on DFlow's 0%-cut lane.
 */
export async function fetchDFlowSpotOrder(
  request: JupiterBuildRequest & Readonly<{ taker: string }>,
  endpoint: DFlowSpotEndpoint,
  dependencies: Readonly<{ fetchImpl?: typeof fetch; now?: () => Date; timeoutMs?: number; reviewWindowMs?: number }> = {},
): Promise<DFlowOrderResult> {
  if (!request.taker) {
    return failure("MALFORMED", "An executable DFlow order requires a taker wallet.");
  }
  const first = await fetchDFlowSpotOrderOnce(request, endpoint, dependencies);
  if (first.ok || request.txFormat !== "v1") return first;
  if (first.code === "NO_ROUTE" || first.code === "REFUSED") {
    return fetchDFlowSpotOrderOnce({ ...request, txFormat: "v0" }, endpoint, dependencies);
  }
  return first;
}
