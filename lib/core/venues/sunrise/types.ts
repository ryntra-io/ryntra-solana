/**
 * Sunrise API v1 types — the contract of `docs.sunrise.xyz` (the OpenAPI the API reference embeds, `api.sunrise.xyz/openapi`,
 * and the recipes), checked field by field on 2026-12-01.
 *
 * Sunrise is Solana's day-one asset gateway (Wormhole Labs) routing tokenized equities issued by Backpack Securities
 * (24/5 RFQ fills against USDC up to $250k, plus 24/7 pool/PMM fallback routes) and company stock fundamentals.
 *
 * Additive schema rule (Sunrise Changelog): unknown fields in responses are ignored rather than rejected so new
 * upstream fields never break Ryntra.
 */

export const SUNRISE_API_DEFAULT_BASE = "https://api.sunrise.xyz";
export const SUNRISE_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SUNRISE_BACKPACK_ISSUER = "backpack_securities";
export const SUNRISE_RFQ_ROUTE = "rfq-fill";
export const SUNRISE_MAX_INTEGRATOR_FEE_BPS = 100;

/** All documented Sunrise API error and route-unavailability codes (`docs.sunrise.xyz/api-reference/errors`). */
export type SunriseErrorCode =
  /* Request errors (4xx) */
  | "invalid_request"
  | "integrator_fee_unavailable"
  | "invalid_token"
  | "token_not_supported"
  | "invalid_transaction"
  | "unauthorized"
  | "forbidden"
  | "geo_blocked"
  | "address_blocked"
  | "trading_halted"
  | "not_found"
  | "method_not_allowed"
  | "payload_too_large"
  | "rate_limited"
  | "verification_rate_limited"
  /* Order / execution errors (409, 410, 422) */
  | "quote_expired"
  | "price_moved"
  | "order_not_placed"
  | "market_closed"
  | "trading_paused"
  | "no_liquidity"
  | "execution_expired"
  | "insufficient_sol"
  | "insufficient_balance"
  | "simulation_failed"
  | "transaction_expired"
  | "transaction_failed"
  /* Unavailable route codes */
  | "amount_too_small"
  | "amount_too_large"
  | "amount_not_on_step"
  | "pair_not_supported"
  | "integrator_fee_not_supported"
  | "fee_payer_not_supported"
  | "no_quote"
  /* Server errors (5xx) */
  | "internal_error"
  | "bad_gateway"
  | "service_unavailable"
  | "execute_status_unknown"
  /* Forward-compatibility for new additive codes */
  | (string & {});

export type SunriseErrorBody = Readonly<{
  code: SunriseErrorCode;
  message: string;
  details?: Readonly<{
    txHash?: string;
    fields?: readonly string[];
  }>;
}>;

export type SunriseSuccessEnvelope<T> = Readonly<{
  success: true;
  data: T;
  requestId?: string;
  timestamp?: string;
}>;

export type SunriseErrorEnvelope = Readonly<{
  success: false;
  error: SunriseErrorBody;
  requestId?: string;
  timestamp?: string;
}>;

export type SunriseEnvelope<T> = SunriseSuccessEnvelope<T> | SunriseErrorEnvelope;

/* ------------------------------------------------------------------ tokens & stock data */

export type SunriseReportSession = "pre-market" | "post-market" | "during-market" | "unknown";

export type SunriseEarning = Readonly<{
  fiscalPeriodEndDate: string;
  reportDate: string;
  reportSession: SunriseReportSession;
  eps: Readonly<{
    reported: number | null;
    estimated: number | null;
    surpriseAmount: number | null;
    surprisePercent: number | null;
  }>;
}>;

/**
 * One dividend from Sunrise Stock Data (`stock.dividends`, OpenAPI `GET /v1/tokens/{address}`): ex-dividend date in the
 * last 12 months, announced ones included, newest first. Field names exactly as the OpenAPI names them.
 */
export type SunriseDividend = Readonly<{
  exDividendDate: string;
  declarationDate: string | null;
  recordDate: string | null;
  paymentDate: string | null;
  amountPerShare: number;
}>;

export type SunriseShares = Readonly<{
  outstanding: Readonly<{
    date: string | null;
    basic: number | null;
    diluted: number | null;
  }> | null;
}>;

export type SunriseExchange = Readonly<{
  marketIdentifierCode: string;
  name: string;
}>;

/** Stock fundamentals attached to `GET /v1/tokens/{address}` when stock data access is enabled on the API key. */
export type SunriseStockData = Readonly<{
  ticker: string;
  currency: string | null;
  exchange: SunriseExchange | null;
  marketCap?: number | null;
  earnings?: readonly SunriseEarning[];
  dividends?: readonly SunriseDividend[];
  shares?: SunriseShares | null;
}>;

export type SunriseToken = Readonly<{
  chain: string;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  platform: string;
  assetClass: string;
  issuer: string | null;
  icon: string | null;
  tokenProgram: string | null;
  stock?: SunriseStockData | null;
}>;

export type SunrisePagination = Readonly<{
  nextCursor: string | null;
}>;

export type SunriseListTokensData = Readonly<{
  count: number;
  tokens: readonly SunriseToken[];
  pagination: SunrisePagination;
}>;

export type SunriseGetTokenData = Readonly<{
  token: SunriseToken;
}>;

/* ------------------------------------------------------------------ quotes */

export type SunriseQuoteRequest = Readonly<{
  /** Input token mint address, or `"native"` for SOL. */
  fromToken: string;
  /** Output token mint address, or `"native"` for SOL. */
  toToken: string;
  /** Input amount in raw integer base units (`^[1-9]\d*$`). */
  fromAmount: string;
  /** User wallet sending the input token. Required to receive `unsignedTransaction` or use `feePayerAddress`. */
  fromAddress?: string;
  /**
   * Recipient wallet receiving the output token. The recipes send it beside `fromAddress`; the OpenAPI schema of
   * `POST /v1/quotes` does not list it and says `additionalProperties: false`. The client sends it and, on a 400 that
   * names this field, asks once more without it (`client.server.ts`).
   */
  toAddress?: string;
  /**
   * Integrator fee in basis points (0..100). Positive values require `integratorFeeRecipientAddress` and restrict quotes
   * to `rfq-fill`. Which coin it is paid in, the docs say two ways: the recipe — in the input token (USDC on a buy, the
   * stock on a sell); the OpenAPI — «always paid in USDC». Either way it comes out of `fromAmount`, and `toAmount` is
   * what the person gets after it.
   */
  integratorFeeBps?: number;
  /** Pre-approved fee wallet receiving the integrator fee (or selecting memo override when `integratorFeeBps: 0`). */
  integratorFeeRecipientAddress?: string;
  /** Optional gas-sponsor Solana wallet paying tx fee & refundable order rent (`rfq-fill` only). */
  feePayerAddress?: string;
}>;

export type SunriseIntegratorFee = Readonly<{
  recipient?: string;
  bps: number;
}>;

export type SunriseQuote = Readonly<{
  quoteId: string;
  routeName: string;
  providerRequestId?: string;
  unsignedTransaction?: string;
  fromToken: string;
  toToken: string;
  fromAmount: string;
  fromAmountUSD?: number;
  toAmount: string;
  toAmountUSD?: number;
  slippageBps?: number;
  estimatedDurationMs?: number;
  expiresAt?: string;
  integratorFee?: SunriseIntegratorFee;
  /** US venues midpoint reference price per share when `fromToken` is a stock on `rfq-fill` (04:00–20:00 ET weekdays). */
  fromTokenMidPriceUSD?: string;
  fromTokenMidPriceAt?: string;
  /** US venues midpoint reference price per share when `toToken` is a stock on `rfq-fill` (04:00–20:00 ET weekdays). */
  toTokenMidPriceUSD?: string;
  toTokenMidPriceAt?: string;
}>;

export type SunriseUnavailableRoute = Readonly<{
  routeName?: string;
  code: SunriseErrorCode;
  message: string;
  details?: Readonly<{
    maxFromAmount?: string;
    retryAfterSeconds?: number;
  }>;
}>;

export type SunriseQuotesData = Readonly<{
  quotes: readonly SunriseQuote[];
  unavailableRoutes: readonly SunriseUnavailableRoute[];
}>;

/* ------------------------------------------------------------------ execute & orders */

export type SunriseOrderStatus = "PENDING" | "OPEN" | "FILLED" | "PARTIALLY_FILLED" | "CANCELLED" | "REFUNDED" | "FAILED";

export type SunriseOrderDetails = Readonly<{
  openTxHash?: string;
  fillTxHash?: string;
  cancelTxHash?: string;
  refundTxHash?: string;
  deliveredAmountRaw?: string;
  returnedAmountRaw?: string;
}>;

export type SunriseOrder = Readonly<{
  orderId: string;
  type: string;
  status: SunriseOrderStatus;
  details: SunriseOrderDetails;
}>;

export type SunriseExecuteRequest = Readonly<{
  quoteId: string;
  routeName: string;
  providerRequestId?: string;
  signedTransaction: string;
}>;

export type SunriseExecuteData = Readonly<{
  status: "SUBMITTED" | "CONFIRMED" | (string & {});
  done?: boolean;
  txHash?: string;
  orders?: readonly SunriseOrder[];
}>;

export type SunriseOrdersByTxData = Readonly<{
  txHash: string;
  orders: readonly SunriseOrder[];
}>;

export type SunriseListOrdersData = Readonly<{
  count: number;
  orders: readonly SunriseOrder[];
  pagination: SunrisePagination;
}>;

/* ------------------------------------------------------------------ what the coin page draws of a stock */

/** A stock's company data as the coin's page draws it (`lane.server.ts`, `stockFactsOf`). */
export type SunriseStockFacts = Readonly<{
  ticker: string;
  exchange: string | null;
  marketCapUsd: number | null;
  /** The next scheduled report, when one is known: its date and session. */
  nextEarnings: Readonly<{ reportDate: string; reportSession: string }> | null;
  /** The last reported quarter: its EPS and the surprise against the estimate, percent. */
  lastEarnings: Readonly<{ reportDate: string; eps: number; surprisePercent: number | null }> | null;
  /** The newest dividend in the last twelve months: its ex-date, payment date and amount per share. */
  dividend: Readonly<{ exDividendDate: string; paymentDate: string | null; amountPerShare: number }> | null;
}>;
