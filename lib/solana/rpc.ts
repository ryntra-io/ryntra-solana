/**
 * The one place Solana RPC is reached from.
 *
 * ## Two endpoints, not one
 *
 * A public endpoint is rate-limited and is not production application
 * infrastructure, so a mainnet product needs a primary **and an independent
 * fallback read path**. Evidence wants the same thing for a different
 * reason — a provider's answer is not proof on its own, and a second
 * operator is what makes a disagreement visible instead of invisible.
 *
 * So a handle holds an ordered pair rather than a URL. Every request tries the
 * primary; a transport failure moves to the fallback; a JSON-RPC *answer* —
 * including "account not found" — is returned as it came, because retrying an
 * answer does not change facts.
 *
 * **The defaults are public and are stated as public.** They exist so the
 * evidence core works from a clean clone with no account anywhere. The
 * production pair is a named founder input and enters through the environment,
 * never through code, never through a log, never through a commit.
 *
 * The default order is evidence rather than taste, and it was measured:
 * `solana-rpc.publicnode.com` answers `getEpochInfo`, `getBalance` and
 * `getAccountInfo` and refuses `getTokenAccountsByOwner` outright with HTTP 403
 * `Request blocked`, which is exactly the call a person's own balances depend
 * on; `api.mainnet-beta.solana.com` serves it and rate-limits a burst. Neither
 * one is sufficient alone, which is the argument for the pair rendered in a
 * single default. (Until 2026-11-28 the second half was
 * `public.rpc.solanavibestation.com`; it stopped accepting connections.)
 *
 * ## The account-scan reads
 *
 * Six methods walk an account index rather than read one account —
 * {@link ACCOUNT_SCAN_METHODS}. Anza deprecated them in Agave 4.5
 * (anza-xyz/agave#17045, 2026-11-24) and means to remove them from the
 * validator in 5.0, after which only providers with an index of their own
 * serve them. Public nodes refuse most of them already. So a refusal of one of
 * them is the endpoint's, not the chain's: such a read goes on past the pair to
 * one more endpoint that serves it ({@link resolveScanEndpoint}), and a node
 * that answers "method not found" is passed by like one that answered HTTP 403.
 *
 * ## Why the transport is written here
 *
 * `createSolanaRpc(url)` builds its own transport and gives no way in, so
 * failover, a byte ceiling and a record of which endpoint actually answered
 * are all unreachable from the outside. This module builds the transport
 * instead — `parseJsonWithBigInts` and `stringifyJsonWithBigInts` are the same
 * codecs `@solana/kit` installs, and they are not optional: a lamport balance
 * passes `Number.MAX_SAFE_INTEGER` on ordinary wallets and `JSON.parse` would
 * quietly round it.
 *
 * Every read that leaves this module carries a timeout, a response ceiling and
 * a bounded retry, because a public RPC that hangs is a normal Tuesday and an
 * unbounded read would make the caller's freshness stamp a lie.
 */

import { createSolanaRpcFromTransport, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { parseJsonWithBigInts, stringifyJsonWithBigInts } from "@solana/rpc-spec-types";
import type { EvidenceSource } from "./evidence.ts";

export const SOLANA_NETWORKS = ["mainnet", "devnet"] as const;
export type SolanaNetwork = (typeof SOLANA_NETWORKS)[number];

/**
 * The networks this product may put a **signed** transaction on.
 *
 * Reading, building and simulating are open everywhere — none of them reaches
 * the network with an intent. Submitting is the act that spends, so it has a
 * network-wide list of its own, and mainnet is not on it. M1B adds the
 * narrower action-scoped exception below for one exact ATA-create canary;
 * the general Send owner canary remains its own registered gate.
 *
 * One list, imported by both sides, because the alternative is what this
 * workspace already shipped once — a server that refused mainnet and a console
 * that offered the button anyway, so the boundary was discovered by pressing
 * it. A surface reads this to decide whether the control exists at all; a
 * greyed button is a promise with the switch off.
 */
export const SOLANA_SUBMITTABLE_NETWORKS: readonly SolanaNetwork[] = ["devnet"];

/** Whether a signed transaction may be submitted on this network at all. */
export function canSubmitOn(network: SolanaNetwork): boolean {
  return SOLANA_SUBMITTABLE_NETWORKS.includes(network);
}

/* The write gate moved to `send-safety.ts`.
 *
 * It used to be an action-kind allowlist: on mainnet, exactly
 * `TOKEN_ATA_CREATE` and nothing else, because that was M1B's one canary. An
 * allowlist of shapes cannot express "this transfer was proven safe" — it says
 * only "this transfer looks like the one we once did" — so the gate is now
 * derived from the server's own safety verdict over the exact reviewed
 * transaction. `canSubmitOn` above still answers the narrower question of
 * whether a network is submittable at all. */

/** Ordered: `primary` is asked first, `fallback` only after it fails. */
export const SOLANA_RPC_ROLES = ["primary", "fallback"] as const;
export type SolanaRpcRole = (typeof SOLANA_RPC_ROLES)[number];

type EndpointPair = Readonly<Record<SolanaRpcRole, string | null>>;

const PUBLIC_ENDPOINTS: Record<SolanaNetwork, EndpointPair> = {
  mainnet: {
    /* Not the Labs endpoint: `api.mainnet-beta.solana.com` is aggressively
       rate-limited for anything beyond experiments, and on the machine this
       module was first proven on it sits behind TLS interception — a
       self-signed certificate — while other hosts do not. */
    primary: "https://solana-rpc.publicnode.com",
    /* A different operator, not a second address of the same one. A fallback
       that shares infrastructure with the primary is a spare tyre bolted to
       the same axle. The Solana Foundation's endpoint is rate-limited, which a
       fallback can live with; it is the one keyless operator that still serves
       a wallet's token accounts (measured 2026-11-28, Agave 4.4.2), where
       `public.rpc.solanavibestation.com` — the fallback until then — refused
       every connection. */
    fallback: "https://api.mainnet-beta.solana.com",
  },
  devnet: {
    primary: "https://api.devnet.solana.com",
    /* Absent, and absent is the honest value. Devnet is an internal regression
       fixture rather than a release target, and no keyless public
       devnet second operator answered when this pair was probed. The env slot
       below exists for anyone who has one. */
    fallback: null,
  },
};

/* Exported so the workspace's Developers and Settings surfaces render these
   names from the module that honors them, instead of keeping a second list
   that drifts. */
export const ENV_OVERRIDES: Record<SolanaNetwork, Readonly<Record<SolanaRpcRole, string>>> = {
  mainnet: {
    primary: "RYNTRA_SOLANA_RPC_MAINNET",
    fallback: "RYNTRA_SOLANA_RPC_MAINNET_FALLBACK",
  },
  devnet: {
    primary: "RYNTRA_SOLANA_RPC_DEVNET",
    fallback: "RYNTRA_SOLANA_RPC_DEVNET_FALLBACK",
  },
};

/**
 * The reads that walk an account index: deprecated in Agave 4.5 and to leave
 * the validator in 5.0 (anza-xyz/agave#17045). The wire names — web3.js's
 * `getParsedTokenAccountsByOwner` and `getParsedProgramAccounts` send these.
 */
export const ACCOUNT_SCAN_METHODS: ReadonlySet<string> = new Set([
  "getProgramAccounts",
  "getLargestAccounts",
  "getSupply",
  "getTokenLargestAccounts",
  "getTokenAccountsByOwner",
  "getTokenAccountsByDelegate",
]);

/**
 * JSON-RPC errors that are an endpoint declining a method, not the chain
 * answering one: `-32601` method not found (an Agave 5.0 node asked for a scan,
 * a node that predates a method) and `-32010` an account key excluded from the
 * node's secondary index. Re-asking another host can change these, so they move
 * to the next endpoint like a 403; every other error is an answer.
 */
export const ENDPOINT_DECLINED_CODES: ReadonlySet<number> = new Set([-32601, -32010]);

/**
 * The one endpoint a scan read tries after the pair has declined it, per
 * network. Public and keyless by the same rule as the pair; a founder points
 * it at an indexing provider through {@link SCAN_ENV_OVERRIDES} once Agave 5.0
 * takes these methods off public validators.
 */
const PUBLIC_SCAN_ENDPOINTS: Record<SolanaNetwork, string | null> = {
  mainnet: "https://api.mainnet-beta.solana.com",
  devnet: null,
};

export const SCAN_ENV_OVERRIDES: Record<SolanaNetwork, string> = {
  mainnet: "RYNTRA_SOLANA_RPC_MAINNET_SCAN",
  devnet: "RYNTRA_SOLANA_RPC_DEVNET_SCAN",
};

/** What served a read: a half of the pair, or the scan endpoint after it. */
export type SolanaEndpointRole = SolanaRpcRole | "scan";

/** One resolved endpoint, with where it came from. */
export type SolanaEndpoint = Readonly<{
  role: SolanaEndpointRole;
  url: string;
  /** The host alone. A provider URL can carry a key in its path or query. */
  host: string;
  /** Whether the founder supplied it, or it is the committed public default. */
  fromEnv: boolean;
}>;

/**
 * A half of the pair. Evidence that names its provider — a send's review proof, a bridge plan's
 * `rpc` — names one of these: the scan endpoint serves only {@link ACCOUNT_SCAN_METHODS}, never a
 * simulation or a status read, and the proofs' formats know only `primary` and `fallback`.
 */
export type SolanaPairEndpoint = SolanaEndpoint & Readonly<{ role: SolanaRpcRole }>;

const isPairEndpoint = (endpoint: SolanaEndpoint): endpoint is SolanaPairEndpoint => endpoint.role !== "scan";

/** One attempt against one endpoint, in the order they happened. */
export type SolanaRpcAttempt = Readonly<{
  role: SolanaEndpointRole;
  host: string;
  method: string;
  ok: boolean;
  /** Why it failed, host-only and never the URL. `null` when it answered. */
  reason: string | null;
  durationMs: number;
}>;

export type SolanaRpcConfig = Readonly<{
  network: SolanaNetwork;
  /** Explicit endpoint wins over env; env wins over the public default. */
  endpoint?: string;
  /** Explicit fallback. `null` asks for no fallback at all — and so no scan endpoint either. */
  fallbackEndpoint?: string | null;
  /** Explicit scan endpoint ({@link resolveScanEndpoint}). `null` asks for none. */
  scanEndpoint?: string | null;
  /** Per-endpoint, not per-request: the pair is tried inside one call. */
  timeoutMs?: number;
  /** Additional attempts after the first failure of the whole pair. */
  retries?: number;
  /** Ceiling on one decoded response body. */
  maxResponseBytes?: number;
}>;

export type SolanaRpcHandle = Readonly<{
  network: SolanaNetwork;
  /** The primary URL. Kept for callers that name the configured endpoint. */
  endpoint: string;
  endpoints: readonly SolanaPairEndpoint[];
  /** Asked only for {@link ACCOUNT_SCAN_METHODS}, only after the whole pair declined; never part of the pair. */
  scanEndpoint: SolanaEndpoint | null;
  rpc: Rpc<SolanaRpcApi>;
  timeoutMs: number;
  retries: number;
  maxResponseBytes: number;
  /** Every attempt this handle has made, oldest first. */
  attempts: () => readonly SolanaRpcAttempt[];
  /** The endpoint that answered most recently, or `null` before any read. */
  answered: () => SolanaEndpoint | null;
  /**
   * The half of the pair that answered most recently, or `null` before any read of the pair — a scan
   * endpoint's answer does not count. For evidence that names its provider (`SolanaPairEndpoint`).
   */
  answeredPair: () => SolanaPairEndpoint | null;
  /** The host to stamp on evidence: whoever answered, else the primary. */
  host: () => string;
  source: (path: string) => EvidenceSource;
}>;

/** 8 MiB. Large enough for a busy wallet's token accounts, small enough that a
    runaway response is a named failure rather than a heap. */
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid-endpoint";
  }
}

function fromEnv(name: string): string | null {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : null;
}

/** The primary endpoint for a network — explicit, then env, then public. */
export function resolveEndpoint(network: SolanaNetwork, explicit?: string): string {
  if (explicit) return explicit;
  return fromEnv(ENV_OVERRIDES[network].primary) ?? (PUBLIC_ENDPOINTS[network].primary as string);
}

/**
 * The ordered pair for a network.
 *
 * A fallback equal to the primary is dropped rather than tried twice: asking
 * the same host again after it refused is a retry wearing a fallback's name,
 * and it would report `DEGRADED` health for a pair that never existed.
 */
export function resolveEndpoints(network: SolanaNetwork, config?: SolanaRpcConfig): readonly SolanaPairEndpoint[] {
  const primaryEnv = fromEnv(ENV_OVERRIDES[network].primary);
  const primaryUrl = config?.endpoint ?? primaryEnv ?? (PUBLIC_ENDPOINTS[network].primary as string);
  const resolved: SolanaPairEndpoint[] = [
    {
      role: "primary",
      url: primaryUrl,
      host: hostOf(primaryUrl),
      fromEnv: config?.endpoint === undefined && primaryEnv !== null,
    },
  ];

  const fallbackEnv = fromEnv(ENV_OVERRIDES[network].fallback);
  const fallbackUrl =
    config?.fallbackEndpoint !== undefined
      ? config.fallbackEndpoint
      : (fallbackEnv ?? PUBLIC_ENDPOINTS[network].fallback);
  if (fallbackUrl && fallbackUrl !== primaryUrl) {
    resolved.push({
      role: "fallback",
      url: fallbackUrl,
      host: hostOf(fallbackUrl),
      fromEnv: config?.fallbackEndpoint === undefined && fallbackEnv !== null,
    });
  }
  return resolved;
}

/**
 * The endpoint an account-scan read tries after the pair — explicit, then env,
 * then the public default. None when the handle asked for no fallback (an
 * independent read stays on its one host), and none when it is a host the pair
 * already has: asking it again would be a retry, not another read path.
 */
export function resolveScanEndpoint(
  network: SolanaNetwork,
  config: SolanaRpcConfig | undefined,
  pair: readonly SolanaEndpoint[],
): SolanaEndpoint | null {
  if (config?.fallbackEndpoint === null || config?.scanEndpoint === null) return null;
  const env = fromEnv(SCAN_ENV_OVERRIDES[network]);
  const url = config?.scanEndpoint ?? env ?? PUBLIC_SCAN_ENDPOINTS[network];
  if (!url) return null;
  const host = hostOf(url);
  if (pair.some((endpoint) => endpoint.host === host)) return null;
  return { role: "scan", url, host, fromEnv: config?.scanEndpoint === undefined && env !== null };
}

/** The JSON-RPC error code in a parsed reply, when it carries one. */
function declinedCodeOf(parsed: unknown): number | null {
  if (typeof parsed !== "object" || parsed === null) return null;
  const error = (parsed as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return null;
  const code = Number((error as { code?: unknown }).code);
  return ENDPOINT_DECLINED_CODES.has(code) ? code : null;
}

function methodOf(payload: unknown): string {
  return typeof payload === "object" && payload !== null && typeof (payload as { method?: unknown }).method === "string"
    ? (payload as { method: string }).method
    : "unknown";
}

/**
 * Read a response body with a hard ceiling on decoded bytes.
 *
 * Streamed rather than buffered so the ceiling is reached at the ceiling
 * instead of after the whole body has already been held in memory — which is
 * the difference between a limit and a note about one.
 */
export async function readBoundedRpcResponse(response: Response, maxBytes: number, host: string): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) {
    throw new Error(`${host} announced ${declared} bytes, over the ${maxBytes}-byte ceiling`);
  }
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (text.length > maxBytes) throw new Error(`${host} returned over the ${maxBytes}-byte ceiling`);
    return text;
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let seen = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.byteLength;
    if (seen > maxBytes) {
      await reader.cancel();
      throw new Error(`${host} exceeded the ${maxBytes}-byte response ceiling`);
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The transport: the pair, in order, with the ceiling and the record.
 *
 * A non-2xx status is a transport failure and moves to the next endpoint —
 * that is what a refusal looks like on the wire, and `Request blocked` arrives
 * as HTTP 403. A 2xx carrying a JSON-RPC `error` is an **answer** and is
 * returned; `@solana/kit` turns it into a typed error at the call site, where
 * the caller can tell "no such account" from "the endpoint would not talk".
 * The one exception is an error in {@link ENDPOINT_DECLINED_CODES} — the
 * endpoint declining the method rather than answering it — which moves on like
 * a 403 and is returned as it came only when no endpoint after it answers.
 * An account-scan read walks the pair and then the scan endpoint.
 */
/**
 * A failure reason, with the endpoint reduced to its host.
 *
 * A provider URL can carry an API key in its path or query, and a transport
 * error is the one string in this module that quotes the URL back — Node's
 * DNS and TLS failures do it by habit. This is the difference between an
 * attempt log a surface can render and a credential in a log line.
 */
function redact(failure: unknown, endpoint: SolanaEndpoint): string {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.split(endpoint.url).join(endpoint.host);
}

function createPairTransport(args: {
  endpoints: readonly SolanaEndpoint[];
  scanEndpoint: SolanaEndpoint | null;
  timeoutMs: number;
  maxResponseBytes: number;
  record: (attempt: SolanaRpcAttempt) => void;
  onAnswer: (endpoint: SolanaEndpoint) => void;
}) {
  return async function transport<TResponse>(config: {
    payload: unknown;
    signal?: AbortSignal;
  }): Promise<TResponse> {
    const method = methodOf(config.payload);
    let lastFailure: unknown;
    /* The last reply that declined the method — returned as it came when nobody after it answers. */
    let declined: { parsed: TResponse; endpoint: SolanaEndpoint } | null = null;
    const walk =
      args.scanEndpoint && ACCOUNT_SCAN_METHODS.has(method) ? [...args.endpoints, args.scanEndpoint] : args.endpoints;

    for (const endpoint of walk) {
      config.signal?.throwIfAborted();
      const startedAt = Date.now();
      const timeout = AbortSignal.timeout(args.timeoutMs);
      const signal = config.signal ? AbortSignal.any([config.signal, timeout]) : timeout;
      try {
        const response = await fetch(endpoint.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            /* The same courtesy header `@solana/kit` sends, so an operator
               reading their own logs sees a client rather than a stranger. */
            "solana-client": "ryntra/@solana/kit",
          },
          body: stringifyJsonWithBigInts(config.payload),
          signal,
        });
        if (!response.ok) {
          throw new Error(`${endpoint.host} answered HTTP ${response.status}`);
        }
        const raw = await readBoundedRpcResponse(response, args.maxResponseBytes, endpoint.host);
        const parsed = parseJsonWithBigInts(raw) as TResponse;
        const declinedCode = declinedCodeOf(parsed);
        if (declinedCode !== null) {
          declined = { parsed, endpoint };
          throw new Error(`${endpoint.host} declined ${method} (JSON-RPC ${declinedCode})`);
        }
        args.record({
          role: endpoint.role,
          host: endpoint.host,
          method,
          ok: true,
          reason: null,
          durationMs: Date.now() - startedAt,
        });
        args.onAnswer(endpoint);
        return parsed;
      } catch (failure) {
        lastFailure = failure;
        args.record({
          role: endpoint.role,
          host: endpoint.host,
          method,
          ok: false,
          reason: redact(failure, endpoint),
          durationMs: Date.now() - startedAt,
        });
      }
    }

    if (declined) {
      args.onAnswer(declined.endpoint);
      return declined.parsed;
    }
    const hosts = walk.map((endpoint) => endpoint.host).join(", ");
    throw new Error(
      `No Solana RPC endpoint answered ${method} (${hosts}): ${
        lastFailure instanceof Error ? lastFailure.message : String(lastFailure)
      }`,
    );
  };
}

export function createSolanaRpcHandle(config: SolanaRpcConfig): SolanaRpcHandle {
  const endpoints = resolveEndpoints(config.network, config);
  const scanEndpoint = resolveScanEndpoint(config.network, config, endpoints);
  const timeoutMs = config.timeoutMs ?? 10_000;
  const maxResponseBytes = config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const attempts: SolanaRpcAttempt[] = [];
  let answered: SolanaEndpoint | null = null;
  let answeredPair: SolanaPairEndpoint | null = null;

  const rpc = createSolanaRpcFromTransport(
    createPairTransport({
      endpoints,
      scanEndpoint,
      timeoutMs,
      maxResponseBytes,
      record: (attempt) => {
        attempts.push(attempt);
      },
      onAnswer: (endpoint) => {
        answered = endpoint;
        if (isPairEndpoint(endpoint)) answeredPair = endpoint;
      },
    }),
  );

  const host = () => (answered as SolanaEndpoint | null)?.host ?? endpoints[0].host;

  return {
    network: config.network,
    endpoint: endpoints[0].url,
    endpoints,
    scanEndpoint,
    rpc,
    timeoutMs,
    retries: config.retries ?? 1,
    maxResponseBytes,
    attempts: () => attempts,
    answered: () => answered,
    answeredPair: () => answeredPair,
    host,
    source: (path: string) => ({
      ref: `solana:${config.network}:rpc:${path}`,
      /* The label names the host, never the full URL: a provider URL can carry
         an API key in its path, and a source label is exactly the string that
         ends up on receipts and in fixtures. It names whoever answered, so a
         read served by the fallback says so on the evidence rather than
         inheriting the primary's name. */
      label: `Solana ${config.network} JSON-RPC (${host()})`,
    }),
  };
}

/**
 * Build a read handle whose provider host differs from the one-shot submit
 * endpoint. Returns null rather than reusing the submit provider as "proof".
 */
export function createIndependentReadHandle(
  submissionHandle: SolanaRpcHandle,
): SolanaRpcHandle | null {
  const submitEndpoint = submissionHandle.endpoints[0];
  const independent = submissionHandle.endpoints.find(
    (endpoint) => endpoint.host !== submitEndpoint.host,
  );
  if (!independent) return null;
  return createSolanaRpcHandle({
    network: submissionHandle.network,
    endpoint: independent.url,
    fallbackEndpoint: null,
    timeoutMs: submissionHandle.timeoutMs,
    retries: 0,
    maxResponseBytes: submissionHandle.maxResponseBytes,
  });
}

/**
 * Run one RPC send with the handle's discipline, retrying transient failures.
 *
 * The endpoint pair is walked inside the transport, so one call here is
 * already "primary, then fallback". The retry above it is for the case where
 * both were transiently unavailable — a rate limit that clears, a dropped
 * connection — and it is bounded.
 *
 * Retries are for the transport, never for the answer: a response that parses
 * is returned as-is even when it is "account not found", because "not found"
 * is a fact and re-asking does not change facts.
 */
export async function withRpcDiscipline<T>(
  handle: SolanaRpcHandle,
  run: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  let lastFailure: unknown;
  /* The outer budget covers the whole pair, or it would abort the fallback
     before it was ever asked. */
  const budgetMs = handle.timeoutMs * handle.endpoints.length + 1_000;
  for (let attempt = 0; attempt <= handle.retries; attempt += 1) {
    const signal = AbortSignal.timeout(budgetMs);
    try {
      return await run(signal);
    } catch (failure) {
      lastFailure = failure;
    }
  }
  throw lastFailure instanceof Error
    ? lastFailure
    : new Error(`Solana RPC failed after ${handle.retries + 1} attempts: ${String(lastFailure)}`);
}
