/**
 * Pure Sunrise routing, quote safety, mid-price comparison, and Solana v1 transaction verification.
 *
 * Implements every safety rule documented in `docs.sunrise.xyz`:
 * - `integratorFeeBps > 0` and `feePayerAddress` restrict quotes strictly to `rfq-fill` (other routes are skipped
 *   with `integrator_fee_not_supported` / `fee_payer_not_supported`), so weekend fallback must detect that cleanly;
 * - on `rfq-fill` buys, the stock amount rounds down to solver step size (`quote.fromAmount <= requestedFromAmount`);
 * - `rfq-fill` quotes expire quickly (~10 s) and return Solana v1 wire transactions;
 * - before any gas-sponsor server partial-sign, the first signer (fee payer) MUST match our sponsor wallet
 *   (`recipes/sponsored-gas.md`).
 *
 * Pure: no I/O, no clock, no secrets.
 */

import { readTransaction, type ReadTransaction } from "../../../privacy/relay-tx.ts";
import { deviationPct, perShareExecutable, scaledAmountString } from "../../../stocks/units.ts";
import {
  SUNRISE_MAX_INTEGRATOR_FEE_BPS,
  SUNRISE_RFQ_ROUTE,
  SUNRISE_USDC_MINT,
  type SunriseOrderStatus,
  type SunriseQuote,
  type SunriseQuoteRequest,
  type SunriseQuotesData,
  type SunriseUnavailableRoute,
} from "./types.ts";

const POSITIVE_INT_TEXT = /^[1-9]\d*$/;
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const USDC_DECIMALS = 6;
/** Leave a small buffer before `expiresAt` so an already-expiring quote is never presented to sign. */
export const DEFAULT_QUOTE_EXPIRY_MARGIN_MS = 1_500;

export type ValidationResult = Readonly<{ ok: true }> | Readonly<{ ok: false; field: string; message: string }>;

/** Validates a `POST /v1/quotes` request body before sending it to Sunrise. */
export function validateQuoteRequest(req: SunriseQuoteRequest): ValidationResult {
  if (!req.fromToken || (req.fromToken !== "native" && !BASE58_ADDRESS.test(req.fromToken))) {
    return { ok: false, field: "fromToken", message: "Input token must be a valid Solana mint or 'native'." };
  }
  if (!req.toToken || (req.toToken !== "native" && !BASE58_ADDRESS.test(req.toToken))) {
    return { ok: false, field: "toToken", message: "Output token must be a valid Solana mint or 'native'." };
  }
  if (req.fromToken === req.toToken) {
    return { ok: false, field: "toToken", message: "Input and output tokens must differ." };
  }
  if (!POSITIVE_INT_TEXT.test(req.fromAmount) || req.fromAmount.length > 78) {
    return { ok: false, field: "fromAmount", message: "fromAmount must be a positive integer string in base units." };
  }
  if (req.fromAddress !== undefined && !BASE58_ADDRESS.test(req.fromAddress)) {
    return { ok: false, field: "fromAddress", message: "fromAddress must be a valid Solana wallet address." };
  }
  if (req.toAddress !== undefined && !BASE58_ADDRESS.test(req.toAddress)) {
    return { ok: false, field: "toAddress", message: "toAddress must be a valid Solana wallet address." };
  }
  if (req.feePayerAddress !== undefined) {
    if (!BASE58_ADDRESS.test(req.feePayerAddress)) {
      return { ok: false, field: "feePayerAddress", message: "feePayerAddress must be a valid Solana wallet address." };
    }
    if (!req.fromAddress) {
      return { ok: false, field: "feePayerAddress", message: "feePayerAddress requires fromAddress." };
    }
  }
  if (req.integratorFeeRecipientAddress !== undefined) {
    if (!BASE58_ADDRESS.test(req.integratorFeeRecipientAddress)) {
      return { ok: false, field: "integratorFeeRecipientAddress", message: "Fee recipient must be a valid Solana address." };
    }
    if (req.integratorFeeBps === undefined) {
      return { ok: false, field: "integratorFeeBps", message: "integratorFeeRecipientAddress requires integratorFeeBps." };
    }
  }
  if (req.integratorFeeBps !== undefined) {
    if (!Number.isInteger(req.integratorFeeBps) || req.integratorFeeBps < 0 || req.integratorFeeBps > SUNRISE_MAX_INTEGRATOR_FEE_BPS) {
      return { ok: false, field: "integratorFeeBps", message: `integratorFeeBps must be an integer from 0 to ${SUNRISE_MAX_INTEGRATOR_FEE_BPS}.` };
    }
    if (req.integratorFeeBps > 0 && !req.integratorFeeRecipientAddress) {
      return { ok: false, field: "integratorFeeRecipientAddress", message: "Positive integratorFeeBps requires integratorFeeRecipientAddress." };
    }
  }
  return { ok: true };
}

export type QuoteSelection =
  | Readonly<{ kind: "quote"; quote: SunriseQuote; isRfq: boolean }>
  | Readonly<{
      kind: "empty";
      /** True when `rfq-fill` is closed/unavailable and other routes were excluded solely by fee or sponsor flags. */
      retryWithoutRfqOnlyFlags: boolean;
      marketClosed: boolean;
      reasonCode: string;
      message: string;
      unavailableRoutes: readonly SunriseUnavailableRoute[];
    }>;

/**
 * Selects the best executable quote from a Sunrise `/v1/quotes` response.
 *
 * When `preferRfq` is true and an `rfq-fill` quote is present, prefers `rfq-fill`; otherwise takes `quotes[0]`
 * (which Sunrise already orders by highest output token amount). When no quote returned, detects whether stripping
 * `integratorFeeBps` / `feePayerAddress` would allow weekend fallback routes (pools/PMMs) to quote.
 */
export function selectSunriseQuote(
  data: SunriseQuotesData,
  opts: Readonly<{ preferRfq?: boolean; hadIntegratorFee?: boolean; hadFeePayer?: boolean }> = {},
): QuoteSelection {
  if (data.quotes.length > 0) {
    const rfq = opts.preferRfq ? data.quotes.find((q) => q.routeName === SUNRISE_RFQ_ROUTE) : undefined;
    const chosen = rfq ?? data.quotes[0]!;
    return { kind: "quote", quote: chosen, isRfq: chosen.routeName === SUNRISE_RFQ_ROUTE };
  }

  const rfqUnavailable = data.unavailableRoutes.find((r) => r.routeName === SUNRISE_RFQ_ROUTE);
  const marketClosed = rfqUnavailable?.code === "market_closed" || data.unavailableRoutes.some((r) => r.code === "market_closed");
  const blockedByRfqFlags = data.unavailableRoutes.some(
    (r) =>
      (opts.hadIntegratorFee && r.code === "integrator_fee_not_supported") ||
      (opts.hadFeePayer && r.code === "fee_payer_not_supported"),
  );
  const primary = rfqUnavailable ?? data.unavailableRoutes[0];
  return {
    kind: "empty",
    retryWithoutRfqOnlyFlags: blockedByRfqFlags,
    marketClosed,
    reasonCode: primary?.code ?? "no_quote",
    message: primary?.message ?? "No quote is available right now.",
    unavailableRoutes: data.unavailableRoutes,
  };
}

export type QuoteBoundsVerdict =
  | Readonly<{ ok: true; roundedDown: boolean; remainingMs: number | null }>
  | Readonly<{ ok: false; code: "EXPIRED" | "AMOUNT_EXCEEDS_REQUEST" | "ZERO_OUTPUT" | "BAD_AMOUNT"; message: string }>;

/**
 * Verifies a Sunrise quote before showing/signing:
 * - positive raw amounts;
 * - quoted `fromAmount` never exceeds what the user asked to spend (buys may round down to solver step size);
 * - not expired (with safety margin).
 */
export function verifySunriseQuoteBounds(
  requestedFromAmount: string,
  quote: Pick<SunriseQuote, "fromAmount" | "toAmount" | "expiresAt">,
  nowMs: number,
  expiryMarginMs: number = DEFAULT_QUOTE_EXPIRY_MARGIN_MS,
): QuoteBoundsVerdict {
  if (!POSITIVE_INT_TEXT.test(requestedFromAmount) || !POSITIVE_INT_TEXT.test(quote.fromAmount)) {
    return { ok: false, code: "BAD_AMOUNT", message: "Invalid input amount." };
  }
  if (!POSITIVE_INT_TEXT.test(quote.toAmount)) {
    return { ok: false, code: "ZERO_OUTPUT", message: "Quote returns zero output." };
  }
  const asked = BigInt(requestedFromAmount);
  const quoted = BigInt(quote.fromAmount);
  if (quoted > asked) {
    return { ok: false, code: "AMOUNT_EXCEEDS_REQUEST", message: "Quoted spend exceeds requested amount." };
  }
  let remainingMs: number | null = null;
  if (quote.expiresAt) {
    const expires = Date.parse(quote.expiresAt);
    if (!Number.isFinite(expires) || expires - nowMs <= expiryMarginMs) {
      return { ok: false, code: "EXPIRED", message: "Quote has expired. Request a fresh quote." };
    }
    remainingMs = expires - nowMs;
  }
  return { ok: true, roundedDown: quoted < asked, remainingMs };
}

export type SunriseMidPriceComparison = Readonly<{
  side: "buy" | "sell";
  executablePerShareUsd: number;
  referenceMidPerShareUsd: number;
  referenceAt: string | null;
  /** Positive means paying more than mid on buy, or receiving more than mid on sell. */
  deviationPct: number;
}>;

/**
 * Compares the executable per-share USD price of a Sunrise USDC↔Stock `rfq-fill` quote against Sunrise's own live
 * midpoint reference (`toTokenMidPriceUSD` on buy, `fromTokenMidPriceUSD` on sell).
 *
 * Uses `scaledAmountString` so Token-2022 `ScaledUiAmount` multipliers are applied once and never double-scaled.
 * Returns null if the quote is not against USDC or carries no live midpoint reference (e.g. outside 04:00–20:00 ET).
 */
export function sunriseMidPriceComparison(
  quote: Pick<SunriseQuote, "fromToken" | "toToken" | "fromAmount" | "toAmount" | "fromTokenMidPriceUSD" | "fromTokenMidPriceAt" | "toTokenMidPriceUSD" | "toTokenMidPriceAt">,
  stockDecimals: number,
  stockMultiplier = 1,
): SunriseMidPriceComparison | null {
  if (!POSITIVE_INT_TEXT.test(quote.fromAmount) || !POSITIVE_INT_TEXT.test(quote.toAmount)) return null;
  const isBuy = quote.fromToken === SUNRISE_USDC_MINT && quote.toToken !== SUNRISE_USDC_MINT;
  const isSell = quote.toToken === SUNRISE_USDC_MINT && quote.fromToken !== SUNRISE_USDC_MINT;
  if (!isBuy && !isSell) return null;

  const midText = isBuy ? quote.toTokenMidPriceUSD : quote.fromTokenMidPriceUSD;
  if (!midText) return null;
  const referenceMid = Number(midText);
  if (!Number.isFinite(referenceMid) || referenceMid <= 0) return null;

  const usdcRaw = BigInt(isBuy ? quote.fromAmount : quote.toAmount);
  const stockRaw = BigInt(isBuy ? quote.toAmount : quote.fromAmount);
  const usdcUsd = Number(scaledAmountString(usdcRaw, USDC_DECIMALS, 1, 6));
  const scaledShares = scaledAmountString(stockRaw, stockDecimals, stockMultiplier, 8);
  const executablePerShare = perShareExecutable(usdcUsd, scaledShares);
  const diff = deviationPct(executablePerShare, referenceMid);
  if (executablePerShare === null || diff === null) return null;

  return {
    side: isBuy ? "buy" : "sell",
    executablePerShareUsd: executablePerShare,
    referenceMidPerShareUsd: referenceMid,
    referenceAt: (isBuy ? quote.toTokenMidPriceAt : quote.fromTokenMidPriceAt) ?? null,
    deviationPct: diff,
  };
}

/* ------------------------------------------------------------------ Solana v1 wire & sponsor checks */

export type WireInspection = Readonly<{
  version: "v1" | "legacy-or-v0";
  tx: ReadTransaction;
}>;

/**
 * Decodes a base64 wire transaction returned by Sunrise `/v1/quotes` using Ryntra's pure wire reader (`relay-tx.ts`).
 * Returns null if the base64 is invalid or the bytes are malformed.
 */
export function inspectSunriseWireTransaction(wireBase64: string): WireInspection | null {
  if (!wireBase64 || typeof wireBase64 !== "string") return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(wireBase64, "base64"));
  } catch {
    return null;
  }
  if (bytes.length === 0) return null;
  const tx = readTransaction(bytes);
  if (!tx) return null;
  const isV1 = (bytes[0]! & 0x80) !== 0 && (bytes[0]! & 0x7f) === 1;
  return { version: isV1 ? "v1" : "legacy-or-v0", tx };
}

export type SponsorCheckVerdict =
  | Readonly<{ ok: true; version: "v1"; tx: ReadTransaction }>
  | Readonly<{ ok: false; code: "BAD_WIRE" | "NOT_V1" | "WRONG_FEE_PAYER" | "USER_NOT_SIGNER"; message: string }>;

/**
 * Mandatory server-side check before partially signing any gas-sponsored Sunrise `rfq-fill` quote (`sponsored-gas.md`):
 * 1. Must decode cleanly as a Solana v1 wire transaction;
 * 2. The first account / fee payer MUST equal `sponsorAddress`;
 * 3. The user's `userAddress` MUST be among the transaction's required signers (never let a sponsor sign an arbitrary
 *    single-signer drain transaction).
 */
export function verifySponsoredRfqTransaction(
  wireBase64: string,
  sponsorAddress: string,
  userAddress: string,
): SponsorCheckVerdict {
  const parsed = inspectSunriseWireTransaction(wireBase64);
  if (!parsed) return { ok: false, code: "BAD_WIRE", message: "Could not decode transaction bytes." };
  if (parsed.version !== "v1") {
    return { ok: false, code: "NOT_V1", message: "Sunrise rfq-fill transactions must use Solana v1 format." };
  }
  if (parsed.tx.payer !== sponsorAddress) {
    return { ok: false, code: "WRONG_FEE_PAYER", message: "Transaction fee payer does not match sponsor wallet." };
  }
  const requiredSigners = parsed.tx.accounts.slice(0, parsed.tx.signers);
  if (!requiredSigners.includes(userAddress)) {
    return { ok: false, code: "USER_NOT_SIGNER", message: "User wallet is not a required signer of this sponsored order." };
  }
  return { ok: true, version: "v1", tx: parsed.tx };
}

const TERMINAL_ORDER_STATUSES = new Set<SunriseOrderStatus>(["FILLED", "PARTIALLY_FILLED", "CANCELLED", "REFUNDED", "FAILED"]);
const REFUNDED_OR_NO_TRADE_STATUSES = new Set<SunriseOrderStatus>(["CANCELLED", "REFUNDED", "FAILED"]);

/** Whether a Sunrise order status represents a final settled or refunded state (excluding FILLED without amounts). */
export function isFinalOrderStatus(status: SunriseOrderStatus): boolean {
  return TERMINAL_ORDER_STATUSES.has(status);
}

/** Whether a Sunrise order ended with no trade and input returned to the user's wallet. */
export function isNoTradeOrderStatus(status: SunriseOrderStatus): boolean {
  return REFUNDED_OR_NO_TRADE_STATUSES.has(status);
}
