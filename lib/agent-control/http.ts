import { verifySession, type TokenSubject } from "../beta/token.ts";
import { FixedWindowLimiter, clientIp, type RateLimitDecision } from "../http-control.ts";

export const AGENT_CONTROL_MAX_BODY_BYTES = 96 * 1_024;
export const AGENT_CONTROL_MAX_CONCURRENT_UPSTREAM_READS = 4;
export const AGENT_CONTROL_UPSTREAM_RETRY_AFTER_SECONDS = 1;

export const AGENT_CONTROL_WALLET_LIMIT = 60;
export const AGENT_CONTROL_IP_LIMIT = 60;
export const AGENT_CONTROL_PROVEN_IP_LIMIT = 300;
export const AGENT_CONTROL_WINDOW_MS = 60_000;

export const SOLANA_READ_WALLET_LIMIT = 360;
export const SOLANA_READ_IP_LIMIT = 360;
export const SOLANA_READ_PROVEN_IP_LIMIT = 1_200;
export const SOLANA_READ_WINDOW_MS = 60_000;

export type SessionTokenVerifier = (token: string) => { subject: TokenSubject; admin: boolean } | null;

export type ConsumeRateLimitOptions = Readonly<{
  /** A wallet already proven by the caller (e.g. via SIWS or verified session); never pass an unverified address. */
  wallet?: string | null;
  /** Override token verification in isolated tests; defaults to HMAC verification via `verifySession`. */
  verify?: SessionTokenVerifier;
}>;

const PROVEN_COOKIES = ["rw", "rt"] as const;

function readCookieValue(header: string, name: string): string | null {
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    const raw = part.slice(eq + 1).trim();
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

function subjectKey(subject: TokenSubject): string {
  switch (subject.kind) {
    case "session":
      return `s:${subject.sessionId}`;
    case "wallet":
      return `w:${subject.wallet}`;
    case "telegram":
      return `t:${subject.telegramId}`;
  }
}

/**
 * Cryptographically verified caller identity from request headers (never unverified client claims).
 *
 * A `Bearer` header is authoritative when present: a forged or expired bearer returns `null` rather than
 * falling through to cookies. Otherwise the signed `rw` (proven wallet) and `rt` (customer session) cookies
 * are verified via HMAC-SHA256 without any database roundtrip.
 */
export function provenPrincipalOf(headers: Headers, options?: ConsumeRateLimitOptions): string | null {
  const explicitWallet = options?.wallet?.trim();
  if (explicitWallet) return `w:${explicitWallet.slice(0, 64)}`;

  const verify = options?.verify ?? verifySession;
  const auth = headers.get("authorization");
  if (auth) {
    const match = auth.match(/^Bearer\s+(\S+)$/i);
    if (!match) return null;
    const parsed = verify(match[1]);
    return parsed ? subjectKey(parsed.subject) : null;
  }

  const cookie = headers.get("cookie");
  if (!cookie) return null;
  for (const name of PROVEN_COOKIES) {
    const token = readCookieValue(cookie, name);
    if (!token) continue;
    const parsed = verify(token);
    if (parsed) return subjectKey(parsed.subject);
  }
  return null;
}

export type FairRateLimiterOptions = Readonly<{
  namespace: string;
  principalLimit: number;
  ipLimit: number;
  provenIpCeiling: number;
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
}>;

/**
 * Fair warm-instance rate limiter that separates proven wallets/sessions from anonymous IP traffic:
 *
 * - Proven callers get their own per-principal window so users sharing a NAT or mobile carrier IP do not
 *   exhaust each other's budget, while a higher shared proven-IP ceiling still bounds automated cookie/session farms.
 * - A proven caller that hits its own per-principal cap is denied before touching the shared proven-IP ceiling,
 *   so one noisy account cannot starve honest wallets on the same IP.
 * - Unauthenticated callers (such as wallet-signing swap flows without a session cookie) get a fair per-IP window
 *   isolated from the proven-IP ceiling.
 */
export function createFairRateLimiter(config: FairRateLimiterOptions) {
  const maxKeys = config.maxKeys ?? 5_000;
  const principalLimiter = new FixedWindowLimiter({
    limit: config.principalLimit,
    windowMs: config.windowMs,
    maxKeys,
    now: config.now,
  });
  const ipLimiter = new FixedWindowLimiter({
    limit: config.ipLimit,
    windowMs: config.windowMs,
    maxKeys,
    now: config.now,
  });
  const provenIpLimiter = new FixedWindowLimiter({
    limit: config.provenIpCeiling,
    windowMs: config.windowMs,
    maxKeys,
    now: config.now,
  });

  return function consume(headers: Headers, options?: ConsumeRateLimitOptions): RateLimitDecision {
    const ip = clientIp(headers);
    const principal = provenPrincipalOf(headers, options);
    if (principal) {
      const own = principalLimiter.consume(`${config.namespace}:p:${principal}`);
      if (!own.allowed) return own;
      const ceiling = provenIpLimiter.consume(`${config.namespace}:pip:${ip}`);
      if (!ceiling.allowed) return ceiling;
      return own;
    }
    return ipLimiter.consume(`${config.namespace}:ip:${ip}`);
  };
}

/*
 * Fair action budget: 60/60s per proven wallet/session (with a 300/60s shared-IP anti-abuse ceiling) and
 * 60/60s per IP for unauthenticated callers. Replacing the old 12/60s per-IP cap stops normal multi-swap
 * sessions and shared NAT/mobile IPs from hitting 429 while still bounding automated loops and abuse.
 */
const AGENT_CONTROL_FAIR_LIMITER = createFairRateLimiter({
  namespace: "agent-control",
  principalLimit: AGENT_CONTROL_WALLET_LIMIT,
  ipLimit: AGENT_CONTROL_IP_LIMIT,
  provenIpCeiling: AGENT_CONTROL_PROVEN_IP_LIMIT,
  windowMs: AGENT_CONTROL_WINDOW_MS,
});

export function consumeAgentControlRequest(headers: Headers, options?: ConsumeRateLimitOptions) {
  return AGENT_CONTROL_FAIR_LIMITER(headers, options);
}

/*
 * Reading is not acting, and they must not share a budget.
 *
 * Opening a coin page and browsing across tabs fires holdings, token metadata, candles, holders,
 * trades, pulse, and quote refreshes concurrently — a second tab or shared NAT/mobile IP doubles it.
 * Every read is cached server-side for seconds to minutes, so 360/60s per proven wallet or IP
 * (with a 1,200/60s shared proven-IP ceiling) keeps normal browsing free of 429s while still bounding
 * automated scraping and provider quota amplification.
 */
const SOLANA_READ_FAIR_LIMITER = createFairRateLimiter({
  namespace: "solana-read",
  principalLimit: SOLANA_READ_WALLET_LIMIT,
  ipLimit: SOLANA_READ_IP_LIMIT,
  provenIpCeiling: SOLANA_READ_PROVEN_IP_LIMIT,
  windowMs: SOLANA_READ_WINDOW_MS,
});

export function consumeSolanaReadRequest(headers: Headers, options?: ConsumeRateLimitOptions) {
  return SOLANA_READ_FAIR_LIMITER(headers, options);
}

/*
 * An evidence read may cost money, so it does not share the reads' window.
 *
 * `/api/v1/research/evidence` is public — the asset page is — and behind it
 * a miss is a paid call to the evidence provider, bounded by the credit
 * governor. The governor is the ceiling on spend; this window is the ceiling
 * on one address's share of it: twenty a minute is more than a person opening
 * assets by hand and less than a loop.
 * Cached reads land on the same budget on purpose, so a scripted refresh of
 * one asset cannot starve the governor of its cache window either.
 */
const EVIDENCE_READ_LIMITER = new FixedWindowLimiter({
  limit: 20,
  windowMs: 60_000,
  maxKeys: 5_000,
});

export function consumeEvidenceReadRequest(headers: Headers) {
  return EVIDENCE_READ_LIMITER.consume(`evidence-read:${clientIp(headers)}`);
}

/*
 * `.skr` name reads, one window per direction so a page full of names never spends the read «Надіслати» makes
 * right before a signature: a name to its address (a typing person, Review and the signature — far inside 30), an
 * address to its name (the header, the Portfolio, the chips, a page of receipts), and a wallet's own list of names —
 * a `getProgramAccounts` scan — kept to a few a minute.
 */
const SKR_FORWARD_LIMITER = new FixedWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 5_000 });
const SKR_REVERSE_LIMITER = new FixedWindowLimiter({ limit: 120, windowMs: 60_000, maxKeys: 5_000 });
const SKR_OWNED_LIMITER = new FixedWindowLimiter({ limit: 5, windowMs: 60_000, maxKeys: 5_000 });

export function consumeSkrNameRequest(headers: Headers, direction: "name" | "address" | "owned") {
  const limiter = direction === "name" ? SKR_FORWARD_LIMITER : direction === "address" ? SKR_REVERSE_LIMITER : SKR_OWNED_LIMITER;
  return limiter.consume(`skr-${direction}:${clientIp(headers)}`);
}

/*
 * Pictures are not reads, and they must not share the reads' budget either.
 *
 * A market list of 150 rows asks for up to 150 icons, and the image optimiser
 * in front of the icon route forwards the client's own headers, so each of
 * those landed on the person's read budget above. Measured on production on
 * 2026-09-12: about a hundred icon requests on one page load, then the market
 * detail — the price a person was about to trade at — refused with 429. The
 * icon route is cached at the edge for a day and bounded per upstream host;
 * its own window is wide enough for a long list scrolled twice and still a
 * ceiling.
 */
const SPOT_ICON_LIMITER = new FixedWindowLimiter({
  limit: 600,
  windowMs: 60_000,
  maxKeys: 5_000,
});

export function consumeSpotIconRequest(headers: Headers) {
  return SPOT_ICON_LIMITER.consume(`spot-icon:${clientIp(headers)}`);
}

export type AgentControlUpstreamSlot =
  | Readonly<{ allowed: false; retryAfterSeconds: number }>
  | Readonly<{ allowed: true; release: () => void }>;

type WarmInstanceConcurrencyGateOptions = Readonly<{
  limit: number;
  retryAfterSeconds: number;
}>;

function positiveSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
  return value;
}

/**
 * Non-queuing warm-instance concurrency gate for fixed upstream reads.
 * Project-global controls remain a separate production layer.
 */
export class WarmInstanceConcurrencyGate {
  readonly limit: number;
  readonly retryAfterSeconds: number;
  private active = 0;

  constructor(options: WarmInstanceConcurrencyGateOptions) {
    this.limit = positiveSafeInteger(options.limit, "limit");
    this.retryAfterSeconds = positiveSafeInteger(
      options.retryAfterSeconds,
      "retryAfterSeconds",
    );
  }

  get inFlight(): number {
    return this.active;
  }

  acquire(): AgentControlUpstreamSlot {
    if (this.active >= this.limit) {
      return { allowed: false, retryAfterSeconds: this.retryAfterSeconds };
    }

    this.active += 1;
    let released = false;
    return {
      allowed: true,
      release: () => {
        if (released) return;
        released = true;
        this.active -= 1;
      },
    };
  }
}

const AGENT_CONTROL_UPSTREAM_GATE = new WarmInstanceConcurrencyGate({
  limit: AGENT_CONTROL_MAX_CONCURRENT_UPSTREAM_READS,
  retryAfterSeconds: AGENT_CONTROL_UPSTREAM_RETRY_AFTER_SECONDS,
});

export function acquireAgentControlUpstreamReadSlot(): AgentControlUpstreamSlot {
  return AGENT_CONTROL_UPSTREAM_GATE.acquire();
}

export type BoundedJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 | 415; code: string };

export async function readAgentControlJson(
  request: Request,
  maxBytes = AGENT_CONTROL_MAX_BODY_BYTES,
  signal?: AbortSignal,
): Promise<BoundedJsonResult> {
  const contentType = (request.headers.get("content-type") ?? "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return { ok: false, status: 415, code: "JSON_REQUIRED" };
  }

  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const bytes = Number(declared);
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
      return { ok: false, status: 400, code: "INVALID_CONTENT_LENGTH" };
    }
    if (bytes > maxBytes) return { ok: false, status: 413, code: "BODY_TOO_LARGE" };
  }

  if (!request.body) return { ok: false, status: 400, code: "BODY_REQUIRED" };
  const reader = request.body.getReader();
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    signal?.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel("request body exceeded the bounded limit");
        } catch {
          // The 413 remains authoritative if cancellation races with the stream.
        }
        return { ok: false, status: 413, code: "BODY_TOO_LARGE" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, code: "INVALID_BODY_STREAM" };
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }
}
