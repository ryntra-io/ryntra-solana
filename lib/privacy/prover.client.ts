/**
 * The device prover: `@heliuslabs/spr-web-prover` from `public/privacy/` (`PRIVATE_PROVER_DIR`), loaded
 * once per page beside the SDK and only when the private balance is open (`sdk.client.ts`).
 *
 * - Proves in one worker on the CPU, `threads: 0`. A thread pool would need the page cross-origin isolated (COOP and COEP),
 *   which the terminal's wallets, sign-ins and coin logos do not allow. WebGPU is off: it was far slower (PROVER.md).
 * - Keys come from Ryntra's own address (`PRIVATE_PROVER_KEYS`) and are checked against the prover's pins. The prover
 *   keeps them in the browser's Cache API — first in download parts, then in the decoded form, so a later page loads
 *   a key in a fraction of a second. Nothing goes to localStorage.
 * - The two everyday keys (`EVERYDAY_KEYS`, ≈ 19 MB) are fetched ahead once the private balance is open, unless the
 *   browser asks to save data. Another everyday key is fetched the first time a proof needs it; that proof goes to
 *   the enclave (`prover-route.ts`).
 * Where the browser cannot run it, nothing loads, and every proof goes to the enclave as before.
 */

import { PRIVATE_PROVER_DIR, PRIVATE_PROVER_KEYS } from './network.ts';
import { useProverNow } from './prover-now.ts';
import { canProveHere, deviceKeys, DEVICE_PROVER_URL, EVERYDAY_KEYS, type DeviceProver, type DeviceState, type KeyShape, type ProverPath } from './prover-route.ts';

/* eslint-disable @typescript-eslint/no-explicit-any -- the prover's modules are loaded at run time and typed here by use. */
type WebProver = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

export type Device = Readonly<{ device: DeviceProver; keys: ReadonlySet<string>; state: DeviceState; onPath: (path: ProverPath) => void }>;

let loading: Promise<Device | null> | null = null;

/** Whether the browser asked sites to save data: then no key is fetched ahead. */
function savingData(): boolean {
  return (globalThis.navigator as { connection?: { saveData?: boolean } } | undefined)?.connection?.saveData === true;
}

/**
 * The device prover, or null where it cannot run or did not load: then the private balance proves through the enclave
 * as before. `relay` is the SDK's own `fetch` (through Ryntra's relay); the prover passes everything that is not a proof to it.
 */
export function loadDeviceProver(relay: typeof fetch): Promise<Device | null> {
  if (!canProveHere()) return Promise.resolve(null);
  loading ??= (async (): Promise<Device | null> => {
    const keysAt = `${window.location.origin}${PRIVATE_PROVER_KEYS}/`;
    const keyUrl = (input: RequestInfo | URL) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).startsWith(keysAt);
    const mod = await import(/* webpackIgnore: true */ `${PRIVATE_PROVER_DIR}/index.js`);
    const prover: WebProver = new mod.SprWebProver({
      proverUrl: DEVICE_PROVER_URL,
      threads: 0,
      keyBaseUrl: `${window.location.origin}${PRIVATE_PROVER_KEYS}`,
      // Keys go without the site's cookies: the rewrite passes the request on to the key host (`prover-keys.ts`).
      fetch: (input: RequestInfo | URL, init?: RequestInit) => (keyUrl(input) ? fetch(input, { ...init, credentials: 'omit' }) : relay(input, init)),
      workerFactory: () => new Worker(`${PRIVATE_PROVER_DIR}/ryntra-prover.worker.js`, { type: 'module', name: 'ryntra-prover' }),
    });
    const shapes = mod.TRANSFER_SHAPES as readonly KeyShape[];
    const byFile = new Map(shapes.map((s) => [s.keyFile, s]));
    const keys = deviceKeys(shapes);
    const state: DeviceState = { broken: false };
    const decoded = async (file: string): Promise<boolean> => {
      const kept = (await prover.provingKeys().catch(() => [])) as readonly { keyFile: string; decoded: boolean }[];
      return kept.some((k) => k.keyFile === file && k.decoded);
    };
    // The «i» says where the last proof was made; before the first one, where the next everyday one would be.
    let proven = false;
    const tell = async () => {
      if (proven) return;
      const any = !state.broken && (await Promise.all(EVERYDAY_KEYS.map(decoded))).some(Boolean);
      if (!proven) useProverNow.setState({ path: any ? 'device' : 'enclave' });
    };
    // A key that failed to warm is tried again by the next proof that needs it; twice failed — the device is off for the page.
    let warmFailures = 0;
    const warming = new Set<string>();
    const warm = (file: string) => {
      const shape = byFile.get(file);
      if (!shape || warming.has(file) || state.broken) return;
      warming.add(file);
      void prover
        .prefetch({ shapes: [shape] })
        .catch(() => {
          warmFailures += 1;
          if (warmFailures >= 2) state.broken = true;
        })
        .finally(() => {
          warming.delete(file);
          void tell();
        });
    };
    const device: DeviceProver = { proverFetch: prover.createFetch(), ready: decoded, warm };
    const onPath = (path: ProverPath) => {
      proven = true;
      useProverNow.setState({ path });
    };
    void tell();
    if (!savingData()) for (const file of EVERYDAY_KEYS) warm(file);
    return { device, keys, state, onPath };
  })().catch(() => null);
  return loading;
}
