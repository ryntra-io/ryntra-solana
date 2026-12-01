/**
 * Loads the Privacy Rings SDK bundle once per page (`public/privacy/`, built by `scripts/privacy/vendor-sdk.mjs`) and
 * makes one client that reaches Helius on the private balance's network only through Ryntra's relay. Nothing loads
 * until a screen with the private balance open asks for it.
 *
 * Every relay call carries the page's relay session token (`relay-keeper.ts`): asked of the relay once, again a minute
 * before it runs out, and once more when the relay refuses the one held — never again for a session the relay would not
 * give, until the page proves a wallet. Mainnet's relay answers nothing without it and gives it only to a
 * wallet the browser proved to Ryntra (`proveForRelay`, one signed message before a step the person starts); devnet does
 * not ask, so a token the relay did not give leaves the call as it was.
 *
 * A page that opens a private link names the link's seed (`openLinkSession`), so the link can prove itself to
 * the relay where no wallet has and its page can read what it holds; and every relay answer's own refusal — a rule
 * before money, the network's ceiling — is noted for the page's next line (`relay-refusal.ts`).
 *
 * Where the browser runs the device prover (`prover.client.ts`), the page's client proves on the device and
 * the enclave's client stays beside it for every proof the device does not make (`prover-route.ts`).
 */

import { proveWallet } from '../../city/lib/trade/proof.ts';
import { PRIVATE_NET, PRIVATE_RELAY, PRIVATE_SDK_URL, privateNetwork } from './network.ts';
import { loadDeviceProver } from './prover.client.ts';
import { deviceFetch, DEVICE_PROVER_URL, routedProofs, withEnclaveBuilds } from './prover-route.ts';
import { relayKeeper, type RelayKeeper } from './relay-keeper.ts';
import { currentRelayIntent } from './relay-intent.ts';
import { noteRelayRefusal } from './relay-refusal.ts';
import { POLICY_URLS, RELAY_INTENT_HEADER, RELAY_REFUSAL_HEADER, RELAY_SESSION_HEADER, SUBSCRIPTION_URLS, strictRelay } from './relay.ts';
import type { Ctx, Spr } from './flows.ts';

let ready: Promise<Ctx> | null = null;
let keeper: RelayKeeper | null = null;

function keeperOf(origin: string): RelayKeeper {
  keeper ??= relayKeeper({ fetch: (input, init) => fetch(input, init), now: () => Date.now(), sessionUrl: `${origin}${PRIVATE_RELAY.session}` });
  return keeper;
}

/** The page proved a wallet: the next relay call asks for a session afresh, with that proof. */
export function forgetRelaySession(): void {
  keeper?.forget();
}

/**
 * The page opened a private link: where the relay serves no one without a session and this browser has proved
 * no wallet, the link's own key signs the relay's challenge and the page reads what the link holds — that read and
 * nothing else. The seed is copied and kept only for as long as the page holds the link; `closeLinkSession` wipes it.
 * Nothing is asked here: the relay is asked when the first call needs a session.
 */
let linkSeed: Uint8Array | null = null;

export function openLinkSession(seed: Uint8Array): void {
  if (typeof window === 'undefined') return;
  linkSeed?.fill(0);
  const mine = Uint8Array.from(seed);
  linkSeed = mine;
  keeperOf(window.location.origin).withLink(async () => {
    if (linkSeed !== mine) return null;
    // The key is made from a copy taken now: a link closed while the bundle loads (its seed wiped) proves nothing.
    const seedNow = Uint8Array.from(mine);
    const sdk: Spr = await import(/* webpackIgnore: true */ PRIVATE_SDK_URL);
    if (linkSeed !== mine) {
      seedNow.fill(0);
      return null;
    }
    const signer = await sdk.createKeyPairSignerFromPrivateKeyBytes(seedNow);
    return { address: String(signer.address), sign: async (message: Uint8Array) => new Uint8Array(await sdk.signBytes(signer.keyPair.privateKey, message)) };
  });
}

/** The page let the link go: its seed is wiped and no link proves itself any more. */
export function closeLinkSession(): void {
  linkSeed?.fill(0);
  linkSeed = null;
  keeper?.withLink(null);
}

/**
 * Before a step the person starts: where the relay serves a proven wallet only, the wallet proves itself to Ryntra once —
 * one signed message, never a transaction, nothing asked when the proof is already here — and the relay is asked for a
 * session afresh. Where it does not (devnet), nothing is asked.
 */
export async function proveForRelay(connection: Readonly<{ wallet: string; address: string }> | null): Promise<'ok' | 'declined' | 'failed'> {
  if (!strictRelay(PRIVATE_NET)) return 'ok';
  if (!connection) return 'failed';
  const proof = await proveWallet(connection).catch(() => null);
  if (!proof) return 'failed';
  if (!proof.ok) return proof.state === 'declined' ? 'declined' : 'failed';
  forgetRelaySession();
  return 'ok';
}

/** A body that can be sent twice: none, text or bytes — not a stream. */
function resendable(body: BodyInit | null | undefined): boolean {
  return body == null || typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer;
}

export function loadPrivate(): Promise<Ctx> {
  if (!privateNetwork()) return Promise.reject(new Error('private balance is shut'));
  ready ??= (async () => {
    const sdk: Spr = await import(/* webpackIgnore: true */ PRIVATE_SDK_URL);
    await sdk.initializePoseidon();
    const origin = window.location.origin;
    const policy = POLICY_URLS[PRIVATE_NET];
    const relayRoot = `${origin}/api/v1/privacy/`;
    const session = keeperOf(origin);
    // Every call stays on this site: the prover's signed policy too comes through the relay, with the page's session.
    const relayFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const to = url === policy ? `${origin}${PRIVATE_RELAY.policy}` : url;
      if (input instanceof Request || !to.startsWith(relayRoot)) return fetch(url === policy ? to : input, init);
      const intent = currentRelayIntent();
      const answer = await session.call((token) => {
        const headers = new Headers(init?.headers);
        if (token) headers.set(RELAY_SESSION_HEADER, token);
        if (intent) headers.set(RELAY_INTENT_HEADER, intent);
        return fetch(to, { ...init, headers });
      }, resendable(init?.body));
      // The relay's own refusal — a rule before money, the network's ceiling — for the page's next line.
      noteRelayRefusal(answer.headers.get(RELAY_REFUSAL_HEADER));
      return answer;
    };
    const ends = {
      solanaRpcUrl: `${origin}${PRIVATE_RELAY.rpc}`,
      // Subscriptions are not used: the SDK confirms by polling the relay.
      solanaRpcSubscriptionsUrl: SUBSCRIPTION_URLS[PRIVATE_NET],
      indexerUrl: `${origin}${PRIVATE_RELAY.spr}`,
    };
    const deviceReady = loadDeviceProver(relayFetch);
    const enclave = await sdk.createSprClient({ ...ends, proverUrl: `${origin}${PRIVATE_RELAY.spr}`, proverTee: sdk.SignedTeePolicy.forNetwork(PRIVATE_NET), fetch: relayFetch });
    const device = await deviceReady;
    if (!device) return { sdk, client: enclave };
    // The proof on the device. The client gathers the proof's data from the indexer itself and hands the whole
    // proof to the loopback prover the page answers (`prover-route.ts`); the person's keys forward to `routedProofs`,
    // which takes a proof the device does not make to the enclave with the same inputs.
    const client = await sdk.createSprClient({
      ...ends,
      proverUrl: DEVICE_PROVER_URL,
      proofDataSource: 'client',
      fetch: deviceFetch({ relay: relayFetch, device: device.device, keys: device.keys, state: device.state }),
    });
    client.proofService = routedProofs({ device: client.proofService, enclave: enclave.proofService, state: device.state, onPath: device.onPath });
    // A step that fails before its proof (the indexer behind) is built again with the enclave's client; merges always are.
    return { sdk: withEnclaveBuilds(sdk, client, enclave, device.onPath), client };
  })();
  ready.catch(() => {
    ready = null;
  });
  return ready;
}
