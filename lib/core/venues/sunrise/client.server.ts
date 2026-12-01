/**
 * Server-only Sunrise API v1 client (`docs.sunrise.xyz`).
 *
 * Rules enforced here:
 * - `SUNRISE_API_KEY` stays strictly server-side and is never included in errors, logs, or client bundles;
 * - Every `rfq-fill` signed transaction MUST be submitted only to `POST /v1/execute` (never broadcast to RPC directly);
 * - On `5xx`, `429`, or network timeout during `POST /v1/execute`, retries the EXACT same signed payload (honoring
 *   `Retry-After`) and never requests or signs a new quote — Sunrise executes each signed tx at most once;
 * - On `409` (`quote_expired`, `price_moved`, `market_closed`, etc.) or `422` (`insufficient_balance`, etc.), stops
 *   immediately and returns the structured Sunrise error code & user-safe message;
 * - On `410` (`execution_expired`), returns structured status telling callers to inspect `GET /v1/orders/{txHash}`;
 * - No header about the person's place is ever sent: Sunrise decides its own `geo_blocked`, Ryntra blocks nobody.
 *
 * Checked against `docs.sunrise.xyz` on 2026-12-01: Bearer auth, `POST /v1/quotes`, `POST /v1/execute`
 * (`signedTransaction`, `quoteId`, `routeName`, `providerRequestId`; `additionalProperties: false`), `GET /v1/tokens`,
 * `GET /v1/tokens/{address}`, `GET /v1/orders/{txHash}`, `GET /v1/orders?walletAddress=`, the error envelope
 * `{ success: false, error: { code, message, details? }, requestId?, timestamp? }` (a `401` for a missing key and a `429`
 * carry no `requestId`), `Retry-After` on `429`.
 */

import { validateQuoteRequest } from "./routing.ts";
import {
  SUNRISE_API_DEFAULT_BASE,
  type SunriseEnvelope,
  type SunriseErrorCode,
  type SunriseExecuteData,
  type SunriseExecuteRequest,
  type SunriseGetTokenData,
  type SunriseListOrdersData,
  type SunriseListTokensData,
  type SunriseOrderStatus,
  type SunriseOrdersByTxData,
  type SunriseQuoteRequest,
  type SunriseQuotesData,
  type SunriseToken,
} from "./types.ts";

export type SunriseClientResult<T> =
  | Readonly<{ ok: true; status: number; data: T; requestId: string | null }>
  | Readonly<{
      ok: false;
      status: number;
      code: SunriseErrorCode | "network_error" | "not_configured" | "bad_response";
      message: string;
      requestId: string | null;
      retryAfterSeconds?: number;
      fields?: readonly string[];
      txHash?: string;
    }>;

export type SunriseClientConfig = Readonly<{
  apiKey?: string | null;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}>;

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_POLL_MAX_ATTEMPTS = 60;
const BASE58_OR_NATIVE = /^(native|[1-9A-HJ-NP-Za-km-z]{32,44})$/;

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function resolveApiKey(explicit?: string | null): string | null {
  const raw = explicit !== undefined ? explicit : process.env.SUNRISE_API_KEY;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function resolveBaseUrl(explicit?: string): string {
  const raw = (explicit ?? process.env.SUNRISE_API_BASE ?? SUNRISE_API_DEFAULT_BASE).trim();
  return raw.replace(/\/+$/, "");
}

function parseRetryAfter(response: Response): number | undefined {
  const header = response.headers.get("Retry-After");
  if (!header) return undefined;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export class SunriseClient {
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: SunriseClientConfig = {}) {
    this.apiKey = resolveApiKey(config.apiKey);
    this.baseUrl = resolveBaseUrl(config.baseUrl);
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.sleep = config.sleep ?? defaultSleep;
  }

  get configured(): boolean {
    return this.apiKey !== null;
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<SunriseClientResult<T>> {
    if (!this.apiKey) {
      return {
        ok: false,
        status: 503,
        code: "not_configured",
        message: "Sunrise API key is not configured.",
        requestId: null,
      };
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      return {
        ok: false,
        status: 503,
        code: "network_error",
        message: "Sunrise API did not answer in time.",
        requestId: null,
      };
    }

    const headerRequestId = response.headers.get("X-Request-Id");
    const retryAfterSeconds = parseRetryAfter(response);

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return {
        ok: false,
        status: response.status,
        code: response.status >= 500 ? "service_unavailable" : "bad_response",
        message: `Sunrise API answered ${response.status} with non-JSON body.`,
        requestId: headerRequestId,
        retryAfterSeconds,
      };
    }

    if (typeof payload !== "object" || payload === null || typeof (payload as { success?: unknown }).success !== "boolean") {
      return {
        ok: false,
        status: response.status,
        code: "bad_response",
        message: "Unexpected Sunrise API response shape.",
        requestId: headerRequestId,
        retryAfterSeconds,
      };
    }

    const envelope = payload as SunriseEnvelope<T>;
    const requestId = envelope.requestId ?? headerRequestId ?? null;

    if (!response.ok || !envelope.success) {
      const err = !envelope.success ? envelope.error : undefined;
      return {
        ok: false,
        status: response.status,
        code: err?.code ?? (response.status === 429 ? "rate_limited" : response.status >= 500 ? "internal_error" : "bad_response"),
        message: err?.message ?? `Sunrise API answered ${response.status}.`,
        requestId,
        retryAfterSeconds,
        fields: err?.details?.fields,
        txHash: err?.details?.txHash,
      };
    }

    return { ok: true, status: response.status, data: envelope.data, requestId };
  }

  /** `GET /v1/tokens` — single page, optionally filtered by `issuer` (e.g. `backpack_securities`). */
  listTokensPage(opts: Readonly<{ issuer?: string; cursor?: string }> = {}): Promise<SunriseClientResult<SunriseListTokensData>> {
    const query = new URLSearchParams();
    if (opts.issuer) query.set("issuer", opts.issuer);
    if (opts.cursor) query.set("cursor", opts.cursor);
    const qs = query.toString();
    return this.request<SunriseListTokensData>("GET", qs ? `/v1/tokens?${qs}` : "/v1/tokens");
  }

  /** Walks cursor pagination up to `maxPages` to collect all tokens for an issuer. */
  async listAllTokens(opts: Readonly<{ issuer?: string; maxPages?: number }> = {}): Promise<SunriseClientResult<readonly SunriseToken[]>> {
    const maxPages = Math.max(1, opts.maxPages ?? 20);
    const tokens: SunriseToken[] = [];
    let cursor: string | undefined;
    let lastRequestId: string | null = null;

    for (let page = 0; page < maxPages; page += 1) {
      const res = await this.listTokensPage({ issuer: opts.issuer, cursor });
      if (!res.ok) return res;
      lastRequestId = res.requestId;
      tokens.push(...res.data.tokens);
      const next = res.data.pagination?.nextCursor;
      if (!next) return { ok: true, status: 200, data: tokens, requestId: lastRequestId };
      cursor = next;
    }
    return { ok: true, status: 200, data: tokens, requestId: lastRequestId };
  }

  /** `GET /v1/tokens/{address}` — includes `stock` fundamentals when Stock Data is enabled on the API key. */
  async getToken(address: string): Promise<SunriseClientResult<SunriseGetTokenData>> {
    if (!BASE58_OR_NATIVE.test(address)) {
      return { ok: false, status: 400, code: "invalid_token", message: "Invalid Solana token address.", requestId: null };
    }
    return this.request<SunriseGetTokenData>("GET", `/v1/tokens/${encodeURIComponent(address)}`);
  }

  /** `POST /v1/quotes` — validates parameters locally before calling Sunrise. */
  async getQuotes(req: SunriseQuoteRequest): Promise<SunriseClientResult<SunriseQuotesData>> {
    const check = validateQuoteRequest(req);
    if (!check.ok) {
      return {
        ok: false,
        status: 400,
        code: "invalid_request",
        message: check.message,
        requestId: null,
        fields: [check.field],
      };
    }
    const first = await this.request<SunriseQuotesData>("POST", "/v1/quotes", req);
    /* The recipes send `toAddress`; the OpenAPI does not list it and refuses unknown fields. A 400 naming it is asked once
       more without it — the person is `fromAddress`, and the output comes back to that same wallet. */
    if (!first.ok && first.code === "invalid_request" && req.toAddress !== undefined && first.fields?.includes("toAddress")) {
      const { toAddress: _dropped, ...rest } = req;
      void _dropped;
      return this.request<SunriseQuotesData>("POST", "/v1/quotes", rest);
    }
    return first;
  }

  /** Single call to `POST /v1/execute`. */
  executeQuote(req: SunriseExecuteRequest): Promise<SunriseClientResult<SunriseExecuteData>> {
    return this.request<SunriseExecuteData>("POST", "/v1/execute", req);
  }

  /**
   * Executes a signed quote and follows Sunrise's exact polling & idempotency contract (`recipes/rfq-orders.md`):
   * - Retries the EXACT same signed request on network error, `5xx` (including `503 execute_status_unknown`), or `429`
   *   (honoring `Retry-After`), never signing a second quote;
   * - For `rfq-fill`: repeats until `data.done === true`;
   * - For standard swap routes: repeats until `data.status === "CONFIRMED"` or `data.done === true`;
   * - Stops immediately on terminal `4xx` (`400`, `403`, `409`, `410`, `422`) and returns the exact error.
   */
  async pollExecute(
    req: SunriseExecuteRequest,
    opts: Readonly<{ maxAttempts?: number; intervalMs?: number }> = {},
  ): Promise<SunriseClientResult<SunriseExecuteData>> {
    const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_POLL_MAX_ATTEMPTS);
    const intervalMs = Math.max(100, opts.intervalMs ?? DEFAULT_POLL_INTERVAL_MS);
    const isRfq = req.routeName === "rfq-fill";

    let lastOk: Extract<SunriseClientResult<SunriseExecuteData>, { ok: true }> | null = null;
    let consecutiveBadGateway = 0;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const res = await this.executeQuote(req);
      if (!res.ok) {
        if (res.code === "bad_gateway") {
          consecutiveBadGateway += 1;
          if (consecutiveBadGateway >= 3) return res;
        } else {
          consecutiveBadGateway = 0;
        }
        const retryable = res.code === "network_error" || res.status === 429 || res.status >= 500;
        if (!retryable || attempt === maxAttempts - 1) return res;
        const waitMs = res.retryAfterSeconds ? res.retryAfterSeconds * 1000 : intervalMs;
        await this.sleep(waitMs);
        continue;
      }

      consecutiveBadGateway = 0;
      lastOk = res;
      /* `rfq-fill`: the docs' one rule — repeat until `data.done`; CONFIRMED there means the order is open, not filled.
         Other routes complete in one transaction: CONFIRMED is the end. */
      const done = isRfq ? res.data.done === true : res.data.done === true || res.data.status === "CONFIRMED";
      if (done) return res;

      if (attempt < maxAttempts - 1) await this.sleep(intervalMs);
    }

    if (lastOk) return lastOk;
    return {
      ok: false,
      status: 503,
      code: "execute_status_unknown",
      message: "The order has no final status yet. Send the same execute request again later.",
      requestId: null,
    };
  }

  /** `GET /v1/orders/{txHash}` — returns all orders opened, filled, or cancelled by one transaction. */
  getOrdersByTx(txHash: string): Promise<SunriseClientResult<SunriseOrdersByTxData>> {
    return this.request<SunriseOrdersByTxData>("GET", `/v1/orders/${encodeURIComponent(txHash)}`);
  }

  /** `GET /v1/orders?walletAddress=...` — lists a wallet's `rfq-fill` orders, newest first. */
  listOrders(
    walletAddress: string,
    opts: Readonly<{ status?: Exclude<SunriseOrderStatus, "FAILED">; cursor?: string }> = {},
  ): Promise<SunriseClientResult<SunriseListOrdersData>> {
    const query = new URLSearchParams({ walletAddress });
    if (opts.status) query.set("status", opts.status);
    if (opts.cursor) query.set("cursor", opts.cursor);
    return this.request<SunriseListOrdersData>("GET", `/v1/orders?${query.toString()}`);
  }
}

export function createSunriseClient(config: SunriseClientConfig = {}): SunriseClient {
  return new SunriseClient(config);
}
