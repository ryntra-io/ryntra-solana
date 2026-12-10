/**
 * Open by default: every build that holds the mainnet relay's Helius key runs the private balance
 * on Solana mainnet, with no switch to set. `NEXT_PUBLIC_RYNTRA_PRIVATE`, read at build time, is only the emergency stop
 * and the stand's rehearsal:
 * - `closed` shuts the private balance, the wallet check and the claim page, and the Portfolio shows its «Soon» block;
 * - `devnet` runs them on Solana devnet — for a stand or a rehearsal only, never a step before a release;
 * - no value, `mainnet` and anything else run them on mainnet — when the build also saw the mainnet relay's Helius key
 *   (`RYNTRA_PRIVATE_MAINNET_KEY_SEEN`, set by `next.config.ts` from the key's presence, never its value). Without the key
 *   there is no relay to talk to, and the private balance stays shut, as a build without a database has no book.
 *
 * The browser never talks to Helius itself. The SDK's every HTTP call goes to Ryntra's relay under
 * `/api/v1/privacy/<network>/**`, which adds the network's Helius key server-side (`?api-key=`, the only form the prover
 * accepts) and forwards the bytes. The prover's requests are encrypted to the attested enclave, so the relay sees
 * ciphertext. The person's keys never reach Ryntra's server: the viewing key stays in their browser; the nullifier secret
 * leaves it only inside a proof request, encrypted to Helius's attested enclave, as the ring's proofs require.
 */

export type PrivateNetwork = 'devnet' | 'mainnet';

export const PRIVATE_NETWORKS: readonly PrivateNetwork[] = Object.freeze(['devnet', 'mainnet']);

/** Whether the build saw the mainnet relay's key — its presence only (`next.config.ts`); on the server the relay reads the key itself. */
const MAINNET_KEY_SEEN = process.env.RYNTRA_PRIVATE_MAINNET_KEY_SEEN === '1';

/** The value of `NEXT_PUBLIC_RYNTRA_PRIVATE` that stops the private balance — the only one. */
export const PRIVATE_CLOSED = 'closed';

/**
 * The network the private balance runs on, or null while it is shut: `closed` shuts it, `devnet` rehearses on devnet,
 * anything else — the switch unset included — runs on mainnet when the build saw its key. On the server the relay
 * (`relay-key.server.ts`) checks the key again at the moment of each call.
 */
export function privateNetwork(value: string | undefined = process.env.NEXT_PUBLIC_RYNTRA_PRIVATE, mainnetKey: boolean = MAINNET_KEY_SEEN): PrivateNetwork | null {
  const switched = value?.trim().toLowerCase() ?? '';
  if (switched === PRIVATE_CLOSED) return null;
  if (switched === 'devnet') return 'devnet';
  return mainnetKey ? 'mainnet' : null;
}

/**
 * The network every private store, signature and relay call of this build is named for. While the private balance is
 * shut nothing runs; the name stays `devnet`, so a store's name never changes under a person.
 */
export const PRIVATE_NET: PrivateNetwork = privateNetwork() ?? 'devnet';

/** Whether the private balance runs on the test network — the «Test network» mark and «test money» lines show only then. */
export const PRIVATE_TEST = PRIVATE_NET === 'devnet';

const CHAINS: Readonly<Record<PrivateNetwork, string>> = Object.freeze({ devnet: 'solana:devnet', mainnet: 'solana:mainnet' });

/** The wallet chain a network's private transactions are signed for. */
export function chainOf(network: PrivateNetwork): string {
  return CHAINS[network];
}

/** The wallet chain every private transaction of this build is signed for. */
export const PRIVATE_CHAIN = chainOf(PRIVATE_NET);

/** The SDK bundle (`scripts/privacy/vendor-sdk.mjs`); fetched only by a page where the private balance is open. */
export const PRIVATE_SDK_URL = '/privacy/spr-0.9.0-alpha.mjs';

/** The bundle's sha256, file as committed; the line's test recomputes it, `vendor-sdk.mjs` prints it when it builds. */
export const PRIVATE_SDK_SHA256 = 'a8ae92454d78931d327e29716abc9f3626b16a5c8ac38469b9f970e7323eb1d2';

/**
 * The device prover (`scripts/privacy/vendor-prover.mjs`): `@heliuslabs/spr-web-prover` as browser modules
 * in one folder, fetched only by a page where the private balance is open (`prover.client.ts`).
 */
export const PRIVATE_PROVER_DIR = '/privacy/spr-web-prover-0.7.0-alpha';

/** The folder's digest — sha256 over every file's path and sha256, sorted; the line's test recomputes it, the script prints it. */
export const PRIVATE_PROVER_SHA256 = '467a4c3791fe0807c36a740f0f54e75ae44a2d2844f38b5a775ca126aba1c1fb';

/**
 * The device prover's proving keys, from Ryntra's own address: `next.config.ts` passes `/privacy/keys/<set>/<file>` to
 * the host of the key set the prover pins (`KEY_SET` in its `key-digests.js`). The prover checks each key's size and
 * sha256 against its own pins before it uses it.
 */
export const PRIVATE_PROVER_KEY_SET = '78751f5d1c591777';
export const PRIVATE_PROVER_KEYS = `/privacy/keys/${PRIVATE_PROVER_KEY_SET}`;

/** Ryntra's relay to a network's Helius: Solana RPC, the ring's indexer and prover, and the page's relay session. */
export function relayOf(network: PrivateNetwork): Readonly<{ rpc: string; spr: string; policy: string; session: string }> {
  return Object.freeze({
    rpc: `/api/v1/privacy/${network}/rpc`,
    spr: `/api/v1/privacy/${network}/spr`,
    policy: `/api/v1/privacy/${network}/policy`,
    session: `/api/v1/privacy/${network}/session`,
  });
}

/** This build's relay. */
export const PRIVATE_RELAY = relayOf(PRIVATE_NET);

/** Where an explorer shows a signature or address of the private balance's network. */
export function explorerUrl(kind: 'tx' | 'address', value: string, network: PrivateNetwork = PRIVATE_NET): string {
  return `https://explorer.solana.com/${kind}/${value}${network === 'devnet' ? '?cluster=devnet' : ''}`;
}

/**
 * - the starting cap of a person's private balance — null in code; the gate reads `RYNTRA_PRIVATE_CAP_USD`
 *   (`gate/settings.ts`); unset — no cap on any network;
 * - Ryntra's fee on a private payout — not in code: a server setting, `RYNTRA_PRIVATE_PAYOUT_FEE_BPS` with its address
 *   (`payouts/fee.ts`, read by the «Money» page on the server); unset — no fee output is added;
 * - which wallets are named to a person as ones that give the private balance's keys — empty until the owner's wallet
 *   check (`/private/check`) shows a wallet returns the same signature twice, byte for byte. Keys come from the wallet
 *   only: every wallet is checked again when it turns the balance on (`usePrivate.ts`), listed or not.
 */
export const PRIVATE_BALANCE_CAP_USD: number | null = null;
export const DERIVE_FROM_WALLET: readonly string[] = [];

/**
 * The wallets Helius named as giving the private balance's keys to a website today — only to tell a person whose wallet cannot which
 * wallet can. It is not the owner's check: every wallet is still checked when it turns the balance on.
 */
export const KEYS_WALLETS_HELIUS: readonly string[] = ['Backpack'];

/**
 * SOL a link carries for its own network fees, so whoever opens it needs no SOL: rent of its record (≈ 0.00159 SOL),
 * an SPL / Token-2022 token account if taken to a wallet without one (≈ 0.00204–0.0022 SOL), and a few fees, while
 * keeping the link's own account above rent-exempt minimum (≈ 0.00089 SOL).
 */
export const LINK_FEE_LAMPORTS = 5_000_000n;

/**
 * The least SOL a SOL link may carry: taken to a fresh wallet, the amount itself must cover that wallet's rent-exempt
 * minimum (≈ 0.00089 SOL), or the withdrawal fails.
 */
export const LINK_MIN_LAMPORTS = 1_000_000n;

/** The least smallest units a non-SOL coin link may carry: any positive amount (the link's SOL pays recipient ATA rent). */
export const LINK_MIN_UNITS = 1n;

export const LAMPORTS_PER_SOL = 1_000_000_000n;

/** How the ring names SOL in a balance: the system program's address (the SDK's `SOL_MINT`), not wrapped SOL. */
export const RING_SOL = '11111111111111111111111111111111';
