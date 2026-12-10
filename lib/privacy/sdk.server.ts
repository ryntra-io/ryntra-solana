/**
 * The ring's SDK on the server: the very bundle the page loads (`PRIVATE_SDK_URL`, its sha256 pinned in
 * `network.ts`), read from this deployment's own files and talking to Helius straight with the network's key — the
 * relay's key, `relay-key.server.ts`. Used only to build a transaction someone else signs (the Solana Pay request of a
 * private invoice): no key of any person is ever here, and nothing is signed or sent.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Ctx, Spr } from './flows.ts';
import { PRIVATE_SDK_SHA256, PRIVATE_SDK_URL, type PrivateNetwork } from './network.ts';
import { SUBSCRIPTION_URLS, upstreamUrl } from './relay.ts';

let sdkReady: Promise<Spr> | null = null;
const clients = new Map<string, Promise<Ctx>>();

/** The bundle, held to its pinned sha256 before it is loaded. */
async function loadSdk(root: string): Promise<Spr> {
  const file = join(root, 'public', PRIVATE_SDK_URL.replace(/^\//, ''));
  const digest = createHash('sha256').update(await readFile(file)).digest('hex');
  if (digest !== PRIVATE_SDK_SHA256) throw new Error('the ring SDK bundle is not the pinned one');
  // The SDK reads the browser's secure-context flag; the server is one.
  (globalThis as { isSecureContext?: boolean }).isSecureContext ??= true;
  const sdk = (await import(/* webpackIgnore: true */ pathToFileURL(file).href)) as Spr;
  await sdk.initializePoseidon({});
  return sdk;
}

/** The SDK and a client for a network, with that network's Helius key; one per key per process. */
export function serverPrivate(network: PrivateNetwork, apiKey: string, root: string = process.cwd()): Promise<Ctx> {
  const id = `${network}:${createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
  let ready = clients.get(id);
  if (!ready) {
    ready = (async () => {
      sdkReady ??= loadSdk(root);
      const sdk = await sdkReady;
      const rpc = upstreamUrl('rpc', [], '', apiKey, network);
      if (!rpc) throw new Error('no Helius address for this network');
      const host = rpc.host;
      // Every call to Helius carries the key as the relay adds it (`?api-key=`, the only form the prover accepts); the
      // SDK is given the bare addresses, so the paths it appends stay whole.
      const keyed = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        if (url.host === host) url.searchParams.set('api-key', apiKey);
        return fetch(input instanceof Request ? new Request(url, input) : url, init);
      };
      const client = await sdk.createSprClient({
        solanaRpcUrl: `https://${host}/`,
        solanaRpcSubscriptionsUrl: SUBSCRIPTION_URLS[network],
        indexerUrl: `https://${host}/v1/spr`,
        proverUrl: `https://${host}/v1/spr`,
        proverTee: sdk.SignedTeePolicy.forNetwork(network),
        fetch: keyed,
      });
      return { sdk, client } as Ctx;
    })();
    ready.catch(() => clients.delete(id));
    clients.set(id, ready);
  }
  return ready;
}

/** A built transaction as the wire's bytes in base64, its signatures empty: what a wallet signs. */
export function wireBase64(ctx: Ctx, tx: unknown): string {
  return Buffer.from(new Uint8Array(ctx.sdk.getTransactionEncoder().encode(tx))).toString('base64');
}
