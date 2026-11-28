/**
 * Where a private step's proof is computed: on the person's own device, or by Helius's prover in its enclave.
 *
 * On the device the amount and the coin never leave the browser, not even encrypted to the enclave. The proof is
 * computed by `@heliuslabs/spr-web-prover` in a worker (`prover.client.ts`). The SDK asks for it as it would ask a
 * prover on this machine: a `/prove/<key>` call to a loopback address that never reaches the network
 * (`DEVICE_PROVER_URL`); `deviceFetch` answers that call in the page and passes everything else to Ryntra's relay.
 *
 * The proof goes to the enclave, quietly and with the same inputs, whenever the device cannot do it
 * well:
 * - the proof's shape is not an everyday one (`DEVICE_KEY_MAX_BYTES`);
 * - the shape's key is not ready in the browser yet. It is then fetched and kept in the Cache API for the next proof;
 * - the device prover failed once on this page;
 * - the proof did not finish within `DEVICE_PROOF_MS`.
 * Merges always go to the enclave: their keys are large.
 *
 * Nothing here reads a witness. A proof's inputs pass from the SDK to one prover or the other untouched.
 */

/** The loopback prover the SDK is told of: a proof for it is answered in the page, never sent (`deviceFetch`). */
export const DEVICE_PROVER_URL = 'http://127.0.0.1:3001/v1/spr';

/**
 * The largest key a device proof uses. The everyday shapes, a spend of one or two parts of a balance, have keys of
 * 7–17 MB. On the probe's machine they proved in 2–4 s on one thread (PROVER.md). Wider shapes take seconds more on
 * a phone and go to the enclave.
 */
export const DEVICE_KEY_MAX_BYTES = 17_000_000;

/** How long a device proof may take before the same proof goes to the enclave. */
export const DEVICE_PROOF_MS = 30_000;

/** The shapes fetched ahead once the private balance is open: a spend of one part and of two (PROVER.md). */
export const EVERYDAY_KEYS: readonly string[] = Object.freeze(['transfer_confidential_1_2.key', 'transfer_confidential_2_2.key']);

/** A proving key as the device prover lists it (`TRANSFER_SHAPES`). */
export type KeyShape = Readonly<{ keyFile: string; keyBytes: number }>;

/** The key files a device proof may use: confidential transfers whose key is at most `max` bytes. */
export function deviceKeys(shapes: readonly KeyShape[], max: number = DEVICE_KEY_MAX_BYTES): ReadonlySet<string> {
  return new Set(shapes.filter((s) => /^transfer_confidential_\d{1,2}_\d{1,2}\.key$/.test(s.keyFile) && s.keyBytes <= max).map((s) => s.keyFile));
}

/**
 * What a URL asks of the loopback prover: `null` — it is not the loopback prover's (it goes to the relay as it is);
 * `'other'` — another of its routes (the page answers 404, nothing leaves); else the proving key a `/prove/<key>` names.
 */
export function proveKeyOf(url: string, base: string = DEVICE_PROVER_URL): string | 'other' | null {
  let at: URL;
  let root: URL;
  try {
    at = new URL(url);
    root = new URL(base);
  } catch {
    return null;
  }
  if (at.origin !== root.origin) return null;
  const prove = `${root.pathname.replace(/\/+$/, '')}/prove/`;
  if (!at.pathname.startsWith(prove)) return 'other';
  const key = at.pathname.slice(prove.length);
  return /^[a-z0-9_]+_\d{1,3}_\d{1,3}$/.test(key) ? `${key}.key` : 'other';
}

/** How the page's proofs go now: `device` — the next everyday proof is computed here; `enclave` — by Helius. */
export type ProverPath = 'device' | 'enclave';

/** The device prover's state on this page, shared by `deviceFetch` and `routedProofs`. */
export type DeviceState = {
  /** Set once the device prover failed or ran out of time on this page: every proof goes to the enclave after. */
  broken: boolean;
};

export type DeviceProver = Readonly<{
  /** The prover's own `fetch` (`SprWebProver.createFetch()`): answers `/prove/<key>` from the worker. */
  proverFetch: typeof fetch;
  /** Whether the key is in the worker or kept decoded in the Cache API: a proof starts without a download. */
  ready: (keyFile: string) => Promise<boolean>;
  /** Fetches and decodes the key in the background, kept in the Cache API; at most once at a time per key. */
  warm: (keyFile: string) => void;
}>;

const refuse = (status: number) => new Response(null, { status });

function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

/**
 * The SDK's `fetch` on a page that proves on the device. The loopback prover's `/prove/<key>` is answered by the
 * device prover when the key is an everyday one and ready; otherwise 503, so the SDK's prover client fails at once and
 * `routedProofs` takes the proof to the enclave. A 503 for a cold key starts its download for the next proof. Another
 * loopback route — 404, nothing leaves the page. Every other call goes to `relay` as it is.
 */
export function deviceFetch(opts: Readonly<{ relay: typeof fetch; device: DeviceProver; keys: ReadonlySet<string>; state: DeviceState; base?: string }>): typeof fetch {
  const { relay, device, keys, state } = opts;
  return async (input, init) => {
    const key = proveKeyOf(urlOf(input), opts.base);
    if (key === null) return relay(input, init);
    if (key === 'other' || (init?.method ?? 'GET').toUpperCase() !== 'POST') return refuse(404);
    if (state.broken || !keys.has(key)) return refuse(503);
    if (!(await device.ready(key))) {
      device.warm(key);
      return refuse(503);
    }
    // A cancellation (out of time, or the step itself) rejects here; `routedProofs` decides what follows.
    const answer = await device.proverFetch(input, init);
    // The device prover's own failure (`WasmProverError`, a 500): it is not used again on this page.
    if (!answer.ok) state.broken = true;
    return answer;
  };
}

/** A proof service as the SDK's `LocalKeys` take it: the two proving methods and, for the enclave's own route, `proveIndexed`. */
export type ProofService = Readonly<{
  prove: (inputs: unknown, context?: ProofContext) => Promise<unknown>;
  proveMerge: (inputs: unknown, context?: ProofContext) => Promise<unknown>;
  proveIndexed?: (request: unknown, context?: ProofContext) => Promise<unknown>;
}>;

export type ProofContext = Readonly<{ signal?: AbortSignal; timeoutMs?: number }>;

/**
 * The proof service the person's keys forward to on a page that proves on the device: a transfer goes to `device`
 * (the SDK's prover client for the loopback prover) and, when that fails or takes longer than `timeoutMs`, to `enclave`
 * (the SDK's prover client for Helius's enclave, through the relay) with the same inputs. A step the person cancelled is
 * not retried. Merges and indexed proofs go to the enclave. `onPath` hears where each transfer was proven.
 */
export function routedProofs(opts: Readonly<{
  device: ProofService;
  enclave: ProofService;
  state: DeviceState;
  timeoutMs?: number;
  onPath?: (path: ProverPath) => void;
}>): ProofService {
  const { device, enclave, state } = opts;
  const timeoutMs = opts.timeoutMs ?? DEVICE_PROOF_MS;
  const toEnclave = (inputs: unknown, context?: ProofContext) => {
    opts.onPath?.('enclave');
    return enclave.prove(inputs, context);
  };
  const service: ProofService = {
    async prove(inputs, context) {
      if (state.broken) return toEnclave(inputs, context);
      const stop = new AbortController();
      const signals = context?.signal ? [context.signal, stop.signal] : [stop.signal];
      const timer = setTimeout(() => stop.abort(new Error('device proof out of time')), timeoutMs);
      try {
        const proof = await device.prove(inputs, { ...context, signal: AbortSignal.any(signals) });
        opts.onPath?.('device');
        return proof;
      } catch (error) {
        if (context?.signal?.aborted) throw error;
        if (stop.signal.aborted) state.broken = true;
        return toEnclave(inputs, context);
      } finally {
        clearTimeout(timer);
      }
    },
    proveMerge: (inputs, context) => {
      opts.onPath?.('enclave');
      return enclave.proveMerge(inputs, context);
    },
  };
  const indexed = enclave.proveIndexed;
  return indexed
    ? {
        ...service,
        proveIndexed: (request, context) => {
          opts.onPath?.('enclave');
          return indexed.call(enclave, request, context);
        },
      }
    : service;
}

/** The SDK's builders of a step that spends: tried with the device's client, built again with the enclave's when that fails. */
export const DEVICE_BUILDS: readonly string[] = Object.freeze(['buildTransferTransaction', 'buildWithdrawalTransaction', 'buildMultiTransferTransaction']);
export const ENCLAVE_BUILDS: readonly string[] = Object.freeze(['buildMergeTransaction']);

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK bundle is loaded at run time and typed here by use. */
type Builder = (input: any, ...rest: any[]) => Promise<unknown>;

/**
 * The SDK as the private balance's steps take it (`Ctx.sdk`) on a page that proves on the device. The device's client
 * gathers a proof's data from the indexer itself, before any proof — so a step that fails there (the indexer behind, a
 * refused read) never reaches `routedProofs`. A builder called with the device's client is therefore built once more
 * with the enclave's client when it fails, nothing having been signed yet; merges always go to the enclave's client.
 * A builder given another client, and a step the person cancelled, are left as they are.
 */
export function withEnclaveBuilds<T extends Record<string, any>>(sdk: T, device: unknown, enclave: unknown, onPath?: (path: ProverPath) => void): T {
  const out: Record<string, any> = { ...sdk };
  for (const name of ENCLAVE_BUILDS) {
    const build = sdk[name] as Builder | undefined;
    if (typeof build !== 'function') continue;
    out[name] = (input: any, ...rest: any[]) => {
      if (input?.client !== device) return build(input, ...rest);
      onPath?.('enclave');
      return build({ ...input, client: enclave }, ...rest);
    };
  }
  for (const name of DEVICE_BUILDS) {
    const build = sdk[name] as Builder | undefined;
    if (typeof build !== 'function') continue;
    out[name] = async (input: any, ...rest: any[]) => {
      try {
        return await build(input, ...rest);
      } catch (error) {
        const signal = rest.find((r) => r && typeof r === 'object' && r.signal instanceof AbortSignal)?.signal as AbortSignal | undefined;
        if (input?.client !== device || signal?.aborted) throw error;
        onPath?.('enclave');
        return build({ ...input, client: enclave }, ...rest);
      }
    };
  }
  return out as T;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/**
 * Whether this browser can run the device prover at all: a secure page with workers, WebAssembly, the Cache API and
 * `AbortSignal.any` (Safari before 17.4 has none: there every proof would go to the enclave while the line said «device»).
 */
export function canProveHere(scope: Readonly<Record<string, unknown>> = globalThis as unknown as Record<string, unknown>): boolean {
  const abort = scope.AbortSignal as { any?: unknown } | undefined;
  return scope.isSecureContext === true && typeof scope.Worker === 'function' && typeof scope.WebAssembly === 'object' && typeof scope.caches === 'object' && scope.caches !== null && typeof abort?.any === 'function';
}
