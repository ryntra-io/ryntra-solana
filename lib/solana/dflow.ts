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
 *
 * The last section is DFlow's tokenized equities on the same API: its own
 * switch, and the one call in this file that hands a transaction on — the
 * person's signed bytes to DFlow's submit endpoint, once a call.
 */

import { randomUUID } from "node:crypto";

import { BLOCKHASH_LIFE_BLOCKS } from "./blockhash-life.ts";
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
 * - `auto` (default whenever `RYNTRA_DFLOW_API_KEY` is set): runs beside Jupiter `/build`
 *   and picks the better net price for the user, switching straight to DFlow when Jupiter's
 *   shared rate window is low and falling back cleanly to Jupiter if DFlow refuses or fails checks.
 * - `primary`: asks DFlow first (0% DFlow protocol fee) without racing Jupiter on every quote,
 *   still falling back cleanly to Jupiter on refusal or failed verification.
 * - `closed` / `off`: emergency kill switch — disables DFlow instantly without a release.
 */
export type DFlowSpotMode = "auto" | "primary" | "closed";

export function dflowSpotModeInForce(env: Record<string, string | undefined> = process.env): DFlowSpotMode {
  const raw = env[DFLOW_SPOT_MODE_ENV]?.trim().toLowerCase();
  if (raw === "closed" || raw === "off" || raw === "0" || raw === "false") return "closed";
  if (raw === "primary") return "primary";
  return "auto";
}

/** Bounds an untrusted provider's `lastValidBlockHeight` to at most `chainBlockHeight + 150` blocks. */
export function clampDFlowLastValidBlockHeight(
  rawLastValidBlockHeight: bigint,
  chainBlockHeight: bigint | null | undefined,
): bigint {
  if (chainBlockHeight === null || chainBlockHeight === undefined || chainBlockHeight <= 0n) {
    return rawLastValidBlockHeight;
  }
  const ceiling = chainBlockHeight + BigInt(BLOCKHASH_LIFE_BLOCKS);
  return rawLastValidBlockHeight > ceiling ? ceiling : rawLastValidBlockHeight;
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

type DFlowOrderDeps = Readonly<{
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  reviewWindowMs?: number;
  /** Verified confirmed chain block height used to cap DFlow's `lastValidBlockHeight` at `height + 150`. */
  chainBlockHeight?: bigint | number | string | null;
}>;

async function fetchDFlowSpotOrderOnce(
  request: JupiterBuildRequest & Readonly<{ taker: string }>,
  endpoint: DFlowSpotEndpoint,
  dependencies: DFlowOrderDeps = {},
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
    const rawLastValid = BigInt(asInteger(raw.lastValidBlockHeight, "lastValidBlockHeight"));
    if (rawLastValid <= 0n) {
      throw new Error("DFlow lastValidBlockHeight must be positive.");
    }
    const chainHeight =
      dependencies.chainBlockHeight === undefined || dependencies.chainBlockHeight === null
        ? null
        : typeof dependencies.chainBlockHeight === "bigint"
          ? dependencies.chainBlockHeight
          : BigInt(asInteger(dependencies.chainBlockHeight, "chainBlockHeight"));
    const lastValidBlockHeight = clampDFlowLastValidBlockHeight(rawLastValid, chainHeight).toString();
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
  dependencies: DFlowOrderDeps = {},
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

/* ------------------------------------------------------------------ tokenized equities */

/**
 * DFlow's tokenized equities (stocks and ETFs) on the same Trading API — the HTTP of that lane, nothing else: the list
 * of equities, an order, the submit endpoint and an order's status. What is asked and how each answer is read follows
 * DFlow's own pages, named beside each rule («Tokenized Equities», «Equity Order Reference», «Equity Fees»,
 * «Get Equities», «Get Order», «Get Order Status», «Submit Transaction», «Error Codes»), and the answers of DFlow's
 * developer host recorded on 2026-12-02 (`lib/core/venues/dflow-equities/fixtures/`).
 *
 * Nothing here signs, decides a route or judges bytes: the lane (`lib/core/venues/dflow-equities/lane.server.ts`) and
 * its gate do. The key stays inside the endpoint's closure.
 */

/** The emergency switch of the equities lane: `closed` removes the lane and nothing else; any other value, or none, is open. */
export const DFLOW_EQUITIES_SWITCH_ENV = "RYNTRA_DFLOW_EQUITIES";
/** «Endpoints»: the production Equities Submit API. */
export const DFLOW_EQUITIES_SUBMIT_URL = "https://submit.equities-api.dflow.net/submit-transaction";
/** «Submit Transaction»: a v1 transaction is at most 4096 bytes — 5464 characters of base64. */
const SIGNED_WIRE_MAX_CHARS = 5_600;
const BASE58_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const EQUITY_TICKER = /^[A-Za-z0-9.\-]{1,16}$/;
const EQUITY_PROVIDER = /^[a-z0-9][a-z0-9_\-]{0,31}$/;

export function dflowEquitiesOpen(env: Record<string, string | undefined> = process.env): boolean {
  const raw = env[DFLOW_EQUITIES_SWITCH_ENV]?.trim().toLowerCase();
  return !(raw === "closed" || raw === "off" || raw === "0" || raw === "false");
}

export type DFlowEquitiesEndpoint = Readonly<{
  baseUrl: typeof DFLOW_SPOT_BASE_URL;
  submitUrl: typeof DFLOW_EQUITIES_SUBMIT_URL;
  authorizationHeaders(): Readonly<Record<string, string>>;
}>;

/** The keyed production endpoints of the equities lane; null — the switch is closed or the deployment has no key. */
export function resolveDFlowEquitiesEndpoint(env: Record<string, string | undefined> = process.env): DFlowEquitiesEndpoint | null {
  if (!dflowEquitiesOpen(env)) return null;
  const apiKey = env[DFLOW_API_KEY_ENV]?.trim();
  if (!apiKey) return null;
  return { baseUrl: DFLOW_SPOT_BASE_URL, submitUrl: DFLOW_EQUITIES_SUBMIT_URL, authorizationHeaders: () => ({ "x-api-key": apiKey }) };
}

export type DFlowEquitiesDeps = Readonly<{ fetchImpl?: typeof fetch; timeoutMs?: number }>;

/**
 * Why DFlow gave nothing: `NOT_ENABLED` — the key is not enabled for equities («Get Equities»: 404) or for the submit
 * endpoint (403); `RATE_LIMITED`; `NO_ROUTE` — `route_not_found`; `REFUSED` — any other 4xx, with DFlow's own code;
 * `UNREACHABLE` — no answer or a 5xx; `MALFORMED` — an answer this code cannot vouch for.
 */
export type DFlowEquitiesFailure = Readonly<{
  ok: false;
  code: "NOT_ENABLED" | "RATE_LIMITED" | "NO_ROUTE" | "REFUSED" | "UNREACHABLE" | "MALFORMED";
  status: number | null;
  /** DFlow's own error code, lower case (`unsupported_equity_pair`, `route_not_found`, …); null when it gave none. */
  providerCode: string | null;
  retryAfterMs: number | null;
}>;

const equitiesFailure = (code: DFlowEquitiesFailure["code"], status: number | null = null, providerCode: string | null = null, retryAfterMs: number | null = null): DFlowEquitiesFailure => ({
  ok: false,
  code,
  status,
  providerCode,
  retryAfterMs,
});

async function equitiesGet(url: URL, endpoint: DFlowEquitiesEndpoint, deps: DFlowEquitiesDeps): Promise<Readonly<{ ok: true; body: unknown }> | DFlowEquitiesFailure> {
  if (endpoint.baseUrl !== DFLOW_SPOT_BASE_URL || url.origin !== DFLOW_SPOT_BASE_URL) return equitiesFailure("MALFORMED");
  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(url, { method: "GET", headers: endpoint.authorizationHeaders(), signal: AbortSignal.timeout(deps.timeoutMs ?? 6_000) });
  } catch {
    return equitiesFailure("UNREACHABLE");
  }
  let body: unknown = null;
  try {
    body = await readBoundedJson(response);
  } catch {
    if (response.ok) return equitiesFailure("MALFORMED", response.status);
  }
  if (response.ok) return { ok: true, body };
  const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const providerCode = typeof raw.code === "string" && /^[A-Za-z0-9_:-]{1,96}$/.test(raw.code) ? raw.code.toLowerCase() : null;
  if (response.status === 429) return equitiesFailure("RATE_LIMITED", 429, providerCode, retryWaitMsOf(response.headers) ?? null);
  if (response.status >= 500) return equitiesFailure("UNREACHABLE", response.status, providerCode);
  if (providerCode === "route_not_found") return equitiesFailure("NO_ROUTE", response.status, providerCode);
  return equitiesFailure("REFUSED", response.status, providerCode);
}

/** One row of «Get Equities»: a ticker, the mint of one issuer's token for it, and that issuer. */
export type DFlowEquity = Readonly<{ ticker: string; mint: string; provider: string }>;

/**
 * «Get Equities»: every tokenized equity DFlow supports. A ticker may stand once per issuer, each with its own mint —
 * the whole list is returned, never one row a ticker. A row that does not read is left out and the rest stand.
 * `NOT_ENABLED` on 404: «enabled per API client».
 */
export async function fetchDFlowEquities(endpoint: DFlowEquitiesEndpoint, deps: DFlowEquitiesDeps = {}): Promise<Readonly<{ ok: true; equities: readonly DFlowEquity[] }> | DFlowEquitiesFailure> {
  const answer = await equitiesGet(new URL(`${DFLOW_SPOT_BASE_URL}/equities`), endpoint, deps);
  if (!answer.ok) return answer.status === 404 ? equitiesFailure("NOT_ENABLED", 404, answer.providerCode) : answer;
  if (!Array.isArray(answer.body) || answer.body.length > 5_000) return equitiesFailure("MALFORMED", 200);
  const equities: DFlowEquity[] = [];
  const seen = new Set<string>();
  for (const entry of answer.body) {
    const row = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : null;
    if (!row || typeof row.ticker !== "string" || typeof row.mint !== "string" || typeof row.provider !== "string") continue;
    if (!EQUITY_TICKER.test(row.ticker) || !BASE58_ADDRESS.test(row.mint) || !EQUITY_PROVIDER.test(row.provider)) continue;
    if (seen.has(row.mint)) continue;
    seen.add(row.mint);
    equities.push({ ticker: row.ticker.toUpperCase(), mint: row.mint, provider: row.provider });
  }
  return { ok: true, equities };
}

export type DFlowEquityOrderRequest = Readonly<{
  inputMint: string;
  outputMint: string;
  /** Raw units of the input mint («Send Equity Orders»: a sell's amount is the raw token amount, before the scaled multiplier). */
  amountRaw: string;
  /** The person's wallet. Without it the answer is a price of the pools only: a market maker quotes a taker. */
  taker: string | null;
  /** Ryntra's fee; null — none. Always in USDC: the input of a buy, the output of a sell («Equity Fees»). */
  fee: Readonly<{ bps: number; account: string; mode: "inputMint" | "outputMint" }> | null;
}>;

/** How DFlow answered an order with an equity mint. */
export type DFlowEquityOrder = Readonly<{
  /**
   * `rfq-sync` — a market maker fills it in the transaction the person signs; `rfq-async` — that transaction opens an
   * escrow the maker fills later; `pools` — no market maker took it and the answer is a route through pools
   * («Tokenized Equities»: outside the service's hours «orders route to AMMs»), which is the spot lane's business.
   */
  kind: "rfq-sync" | "rfq-async" | "pools";
  inputMint: string;
  outputMint: string;
  inAmountRaw: string;
  outAmountRaw: string;
  minOutRaw: string;
  /** DFlow's own echo of the fee: its rate, its side and its amount (exact on the input, expected on the output); null — none. */
  platformFee: Readonly<{ bps: number; mode: "inputMint" | "outputMint"; amountRaw: string }> | null;
  /** «Equity Order Reference»: true — the signed transaction goes to the submit endpoint; else through the app's own RPC. */
  submitEndpointRequired: boolean;
  underlyingTicker: string | null;
  /** The amounts as shares of the underlying, where the mint scales its balance; null where it does not. */
  inAmountScaledUi: string | null;
  outAmountScaledUi: string | null;
  /** The mint an order that does not fill gives back (`async` only). */
  revertMint: string | null;
  transactionBase64: string | null;
  /** Not on every answer: the developer host left it out of market-maker fills on 2026-12-02. */
  lastValidBlockHeight: string | null;
}>;

const optionalDecimal = (value: unknown): string | null => (typeof value === "string" && /^\d{1,40}(?:\.\d{1,40})?$/.test(value) ? value : null);

/**
 * «Get Order» for a pair with an equity mint. Asked with `enableRfq=true` («Default is false… Without it, the request
 * cannot return or interact with RFQ orders») and `transactionVersion=v1`; the fee as `platformFeeBps`, `feeAccount`
 * and `platformFeeMode`. Both execution modes are allowed — the answer says which it is. The answer is held to what was
 * asked: the mints, the amount, the fee's rate and side.
 */
export async function fetchDFlowEquityOrder(request: DFlowEquityOrderRequest, endpoint: DFlowEquitiesEndpoint, deps: DFlowEquitiesDeps = {}): Promise<Readonly<{ ok: true; order: DFlowEquityOrder }> | DFlowEquitiesFailure> {
  if (!BASE58_ADDRESS.test(request.inputMint) || !BASE58_ADDRESS.test(request.outputMint) || !RAW_POSITIVE.test(request.amountRaw)) return equitiesFailure("MALFORMED");
  if (request.taker !== null && !BASE58_ADDRESS.test(request.taker)) return equitiesFailure("MALFORMED");
  const fee = request.fee && request.fee.bps > 0 ? request.fee : null;
  if (fee && (!Number.isInteger(fee.bps) || fee.bps >= 10_000 || !BASE58_ADDRESS.test(fee.account))) return equitiesFailure("MALFORMED");
  const url = new URL(`${DFLOW_SPOT_BASE_URL}/order`);
  url.searchParams.set("inputMint", request.inputMint);
  url.searchParams.set("outputMint", request.outputMint);
  url.searchParams.set("amount", request.amountRaw);
  url.searchParams.set("enableRfq", "true");
  url.searchParams.set("transactionVersion", "v1");
  if (request.taker) url.searchParams.set("userPublicKey", request.taker);
  if (fee) {
    url.searchParams.set("platformFeeBps", String(fee.bps));
    url.searchParams.set("platformFeeMode", fee.mode);
    url.searchParams.set("feeAccount", fee.account);
  }
  const answer = await equitiesGet(url, endpoint, deps);
  if (!answer.ok) return answer;
  try {
    const raw = asObject(answer.body, "equityOrder");
    const inputMint = asAddress(raw.inputMint, "inputMint");
    const outputMint = asAddress(raw.outputMint, "outputMint");
    const inAmountRaw = asPositiveAmount(raw.inAmount, "inAmount");
    if (inputMint !== request.inputMint || outputMint !== request.outputMint) throw new Error("The answer is for other mints.");
    /* «Maximum input amount»: an answer may spend less than was typed, never more. */
    if (BigInt(inAmountRaw) > BigInt(request.amountRaw)) throw new Error("The answer spends more than was asked.");
    const outAmountRaw = asPositiveAmount(raw.outAmount, "outAmount");
    const minOutRaw = asPositiveAmount(raw.minOutAmount ?? raw.otherAmountThreshold, "minOutAmount");
    if (BigInt(minOutRaw) > BigInt(outAmountRaw)) throw new Error("minOutAmount exceeds outAmount.");
    const mode = asText(raw.executionMode, "executionMode", 16);
    if (mode !== "sync" && mode !== "async") throw new Error("An execution mode this code does not know.");
    const submitEndpointRequired = raw.submitEndpointRequired === true;
    const underlyingTicker = typeof raw.underlyingTicker === "string" && EQUITY_TICKER.test(raw.underlyingTicker) ? raw.underlyingTicker.toUpperCase() : null;
    /* «underlyingTicker: Specified only for a tokenized equity direct fill or escrow fill» — the mark of a market maker's answer. */
    const kind: DFlowEquityOrder["kind"] = underlyingTicker === null ? "pools" : mode === "async" ? "rfq-async" : "rfq-sync";
    if (kind === "pools" && mode === "async") throw new Error("An escrow order without its ticker.");

    let platformFee: DFlowEquityOrder["platformFee"] = null;
    if (raw.platformFee !== null && raw.platformFee !== undefined) {
      const echoed = asObject(raw.platformFee, "platformFee");
      const feeMode = asText(echoed.mode, "platformFee.mode", 16);
      if (feeMode !== "inputMint" && feeMode !== "outputMint") throw new Error("A fee side this code does not know.");
      platformFee = { bps: asInteger(echoed.feeBps, "platformFee.feeBps", 10_000), mode: feeMode, amountRaw: asNonNegativeAmount(echoed.amount, "platformFee.amount") };
    }
    if (!fee) {
      if (platformFee && (platformFee.bps !== 0 || platformFee.amountRaw !== "0")) throw new Error("A fee nobody asked for.");
    } else if (platformFee) {
      if (platformFee.bps !== fee.bps) throw new Error("The fee's rate is not the one asked.");
      const paid = BigInt(platformFee.amountRaw);
      if (kind === "rfq-async") {
        /* «Async Execution Fees»: paid in USDC whatever the mode says — a buy's input here; the echo is held to the rate alone. */
        if (paid * 10_000n > BigInt(fee.bps) * BigInt(inAmountRaw) + 10_000n) throw new Error("The fee is above the rate asked.");
      } else if (platformFee.mode !== fee.mode) throw new Error("The fee's side is not the one asked.");
      else if (fee.mode === "inputMint") {
        if (paid !== (BigInt(inAmountRaw) * BigInt(fee.bps)) / 10_000n) throw new Error("The input fee is not the rate of the input.");
      } else if (paid * 10_000n > BigInt(fee.bps) * (paid + BigInt(outAmountRaw)) + 10_000n) throw new Error("The output fee is above the rate asked.");
    } else if (kind !== "rfq-async") throw new Error("The fee asked is not in the answer.");

    let transactionBase64: string | null = null;
    if (raw.transaction !== undefined && raw.transaction !== null) {
      if (!request.taker) throw new Error("Transaction bytes for a wallet nobody named.");
      if (asText(raw.transactionVersion, "transactionVersion", 8) !== "v1") throw new Error("Not the version-1 transaction that was asked.");
      transactionBase64 = asText(raw.transaction, "transaction", SIGNED_WIRE_MAX_CHARS);
      const wire = decodeCanonicalWireBase64(transactionBase64);
      if (!wire || wire.byteLength === 0 || wire.byteLength > V1_MAX_WIRE_BYTES) throw new Error("The transaction is not canonical base64 within a v1 message's size.");
    } else if (request.taker) throw new Error("No transaction for the wallet that was named.");
    const lastValid = raw.lastValidBlockHeight;
    const lastValidBlockHeight = lastValid === undefined || lastValid === null ? null : String(asInteger(lastValid, "lastValidBlockHeight"));
    const revertMint = raw.revertMint === undefined || raw.revertMint === null ? null : asAddress(raw.revertMint, "revertMint");
    if (kind === "rfq-async" && revertMint !== null && revertMint !== inputMint) throw new Error("An order that would give back another coin than was paid.");
    return {
      ok: true,
      order: {
        kind,
        inputMint,
        outputMint,
        inAmountRaw,
        outAmountRaw,
        minOutRaw,
        platformFee,
        submitEndpointRequired,
        underlyingTicker,
        inAmountScaledUi: optionalDecimal(raw.inAmountScaledUi),
        outAmountScaledUi: optionalDecimal(raw.outAmountScaledUi),
        revertMint,
        transactionBase64,
        lastValidBlockHeight,
      },
    };
  } catch {
    return equitiesFailure("MALFORMED", 200);
  }
}

/**
 * What the submit endpoint said of a signed transaction («Submit Transaction», «Error Codes»):
 * - `ok` — it returned the transaction's signature, «not yet confirmed; track it onchain»;
 * - `REJECTED` (`-32002`) — the market maker's last look said no, or the blockhash is gone: nothing was submitted; with
 *   DFlow's `reason` (`quote_expired`, `declined`, …) or `blockhash_not_found`;
 * - `INVALID` (`-32602`, `-32003`) — the bytes are not a transaction it takes, or a signature on it is wrong or missing;
 * - `UNKNOWN` (`-32000`, HTTP 504, no answer, 5xx) — «the outcome is unknown. The transaction can still land until its
 *   blockhash expires»;
 * - `BUSY` (429, 503) — not taken now, with the wait DFlow names; the same bytes may be handed in again;
 * - `NOT_ENABLED` (403) — the key is not enabled for this endpoint.
 */
export type DFlowSubmitResult =
  | Readonly<{ ok: true; signature: string }>
  | Readonly<{ ok: false; code: "REJECTED" | "INVALID" | "UNKNOWN" | "BUSY" | "NOT_ENABLED"; reason: string | null; retryAfterMs: number | null }>;

const SUBMIT_REASONS = new Set(["quote_expired", "quote_unknown", "quote_already_used", "terms_mismatch", "transaction_not_allowed", "simulation_failed", "declined"]);

/**
 * The person's signed transaction to DFlow's submit endpoint, as JSON-RPC `sendTransaction` in base64 — «the endpoint
 * accepts only the transaction `/order` returned, plus the user's signature»; the market maker co-signs and submits it.
 * Sent once a call; never built, changed or signed here.
 */
export async function submitDFlowEquityTransaction(signedBase64: string, endpoint: DFlowEquitiesEndpoint, deps: DFlowEquitiesDeps = {}): Promise<DFlowSubmitResult> {
  const refuse = (code: Exclude<DFlowSubmitResult, { ok: true }>["code"], reason: string | null = null, retryAfterMs: number | null = null) => ({ ok: false as const, code, reason, retryAfterMs });
  if (endpoint.submitUrl !== DFLOW_EQUITIES_SUBMIT_URL) return refuse("INVALID");
  if (typeof signedBase64 !== "string" || signedBase64.length > SIGNED_WIRE_MAX_CHARS || decodeCanonicalWireBase64(signedBase64) === null) return refuse("INVALID");
  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(endpoint.submitUrl, {
      method: "POST",
      headers: { ...endpoint.authorizationHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [signedBase64, { encoding: "base64" }] }),
      /* «The maker co-signs and submits, and answers within 8 seconds.» */
      signal: AbortSignal.timeout(deps.timeoutMs ?? 12_000),
    });
  } catch {
    return refuse("UNKNOWN");
  }
  if (response.status === 403 || response.status === 401) return refuse("NOT_ENABLED");
  if (response.status === 429 || response.status === 503) return refuse("BUSY", null, retryWaitMsOf(response.headers) ?? null);
  if (!response.ok) return refuse("UNKNOWN");
  let body: Record<string, unknown>;
  try {
    body = asObject(await readBoundedJson(response), "submit");
  } catch {
    return refuse("UNKNOWN");
  }
  if (typeof body.result === "string" && BASE58_SIGNATURE.test(body.result)) return { ok: true, signature: body.result };
  const error = typeof body.error === "object" && body.error !== null ? (body.error as Record<string, unknown>) : null;
  if (!error) return refuse("UNKNOWN");
  const data = typeof error.data === "object" && error.data !== null ? (error.data as Record<string, unknown>) : null;
  const reason = data && typeof data.reason === "string" && SUBMIT_REASONS.has(data.reason) ? data.reason : null;
  if (error.code === -32002) return refuse("REJECTED", reason ?? (typeof error.message === "string" && /blockhash not found/i.test(error.message) ? "blockhash_not_found" : "declined"));
  if (error.code === -32602 || error.code === -32003) return refuse("INVALID");
  return refuse("UNKNOWN");
}

/** «Get Order Status»: where an order stands, with the transactions that filled it and those that gave input back. */
export type DFlowOrderStatus = Readonly<{
  status: "pending" | "expired" | "failed" | "open" | "pendingClose" | "closed";
  inAmountRaw: string;
  outAmountRaw: string;
  fills: readonly Readonly<{ signature: string; inputMint: string; inAmountRaw: string; outputMint: string; outAmountRaw: string }>[];
  reverts: readonly Readonly<{ signature: string; mint: string; amountRaw: string }>[];
}>;

const ORDER_STATUSES = new Set(["pending", "expired", "failed", "open", "pendingClose", "closed"]);

/**
 * «Get Order Status» by the signature of the transaction that opened the order, with its `lastValidBlockHeight` when
 * the order's answer gave one (`pending` and `expired` are «returned only when the request includes» it). `NO_ROUTE`
 * stands for 404 `not_found`: DFlow does not know the order (yet).
 */
export async function fetchDFlowOrderStatus(
  request: Readonly<{ signature: string; lastValidBlockHeight: string | null }>,
  endpoint: DFlowEquitiesEndpoint,
  deps: DFlowEquitiesDeps = {},
): Promise<Readonly<{ ok: true; status: DFlowOrderStatus }> | DFlowEquitiesFailure> {
  if (!BASE58_SIGNATURE.test(request.signature)) return equitiesFailure("MALFORMED");
  const url = new URL(`${DFLOW_SPOT_BASE_URL}/order-status`);
  url.searchParams.set("signature", request.signature);
  if (request.lastValidBlockHeight !== null && /^\d{1,20}$/.test(request.lastValidBlockHeight)) url.searchParams.set("lastValidBlockHeight", request.lastValidBlockHeight);
  const answer = await equitiesGet(url, endpoint, deps);
  if (!answer.ok) return answer.status === 404 ? equitiesFailure("NO_ROUTE", 404, answer.providerCode ?? "not_found") : answer;
  try {
    const raw = asObject(answer.body, "orderStatus");
    const status = asText(raw.status, "status", 16);
    if (!ORDER_STATUSES.has(status)) throw new Error("A status this code does not know.");
    const list = (value: unknown, field: string): Record<string, unknown>[] => {
      if (value === undefined || value === null) return [];
      if (!Array.isArray(value) || value.length > 64) throw new Error(`${field} is not a short list.`);
      return value.map((entry, index) => asObject(entry, `${field}[${index}]`));
    };
    const signatureOf = (value: unknown, field: string): string => {
      const text = asText(value, field, 88);
      if (!BASE58_SIGNATURE.test(text)) throw new Error(`${field} is not a signature.`);
      return text;
    };
    return {
      ok: true,
      status: {
        status: status as DFlowOrderStatus["status"],
        inAmountRaw: asNonNegativeAmount(raw.inAmount, "inAmount"),
        outAmountRaw: asNonNegativeAmount(raw.outAmount, "outAmount"),
        fills: list(raw.fills, "fills").map((fill, index) => ({
          signature: signatureOf(fill.signature, `fills[${index}].signature`),
          inputMint: asAddress(fill.inputMint, `fills[${index}].inputMint`),
          inAmountRaw: asNonNegativeAmount(fill.inAmount, `fills[${index}].inAmount`),
          outputMint: asAddress(fill.outputMint, `fills[${index}].outputMint`),
          outAmountRaw: asNonNegativeAmount(fill.outAmount, `fills[${index}].outAmount`),
        })),
        reverts: list(raw.reverts, "reverts").map((revert, index) => ({
          signature: signatureOf(revert.signature, `reverts[${index}].signature`),
          mint: asAddress(revert.mint, `reverts[${index}].mint`),
          amountRaw: asNonNegativeAmount(revert.amount, `reverts[${index}].amount`),
        })),
      },
    };
  } catch {
    return equitiesFailure("MALFORMED", 200);
  }
}
