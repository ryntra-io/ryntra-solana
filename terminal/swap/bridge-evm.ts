'use client';

import { create } from 'zustand';
import { defineChain, walletActions, type Chain, type Transport } from 'viem';
import {
  abstract,
  apeChain,
  arbitrum,
  arbitrumNova,
  avalanche,
  b3,
  base,
  berachain,
  blast,
  bob,
  boba,
  bsc,
  celo,
  cronos,
  cyber,
  degen,
  fantom,
  flowMainnet,
  fraxtal,
  gensyn,
  gnosis,
  hyperEvm,
  ink,
  katana,
  linea,
  mainnet,
  manta,
  mantle,
  megaeth,
  metis,
  mode,
  monad,
  morph,
  optimism,
  plasma,
  plumeMainnet,
  polygon,
  polygonZkEvm,
  robinhood,
  ronin,
  scroll,
  sei,
  shape,
  somnia,
  soneium,
  sonic,
  stable,
  taiko,
  tempo,
  unichain,
  worldchain,
  xLayer,
  zircuit,
  zkSync,
  zora,
} from 'viem/chains';
import { createConfig, createStorage, http, injected, noopStorage, type Config } from 'wagmi';
import { connect, disconnect, getConnection, getConnectorClient, getConnectors, reconnect, watchConnection, watchConnectors } from 'wagmi/actions';

/**
 * The EVM wallet of the Bridge page: connects every browser wallet discovered via EIP-6963 (MetaMask, Rabby, Phantom,
 * Coinbase Wallet, OKX…), remembers the chosen one across visits, and configures every Relay-supported EVM chain so
 * signing and switching networks work across Ethereum, Base, Arbitrum, Optimism, Polygon, BSC, and the full Relay
 * chain catalog (`lib/relay/bridge-chains.ts`) rather than only Ethereum mainnet.
 *
 * Nothing here reads an external RPC directly: every wallet call goes through the browser wallet's own provider, and
 * Relay contract verification remains enforced server-side (`lib/relay/bridge-quote.ts`).
 */

/** Relay EVM chains whose EIP-155 ids are active in Relay's index before viem publishes named definitions. */
const mythos = defineChain({
  id: 42_018,
  name: 'Mythos',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

const doma = defineChain({
  id: 97_477,
  name: 'Doma',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

const elysium = defineChain({
  id: 99_901,
  name: 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: [] } },
});

/**
 * Every Relay-supported EVM chain configured for wagmi/viem wallet signing, Ethereum and the major L2/EVM networks
 * first, plus the full active Relay EVM index. Any newer EVM chain Relay adds dynamically is still handled via
 * Relay SDK's `configureDynamicChains()` (`bridge-run.ts`) and `assertChainId: false`.
 */
export const BRIDGE_EVM_CHAINS: readonly [Chain, ...Chain[]] = [
  mainnet,
  base,
  arbitrum,
  optimism,
  polygon,
  bsc,
  avalanche,
  linea,
  scroll,
  zkSync,
  blast,
  mantle,
  berachain,
  unichain,
  sonic,
  ink,
  soneium,
  abstract,
  mode,
  zora,
  worldchain,
  gnosis,
  celo,
  cronos,
  monad,
  manta,
  xLayer,
  boba,
  shape,
  flowMainnet,
  stable,
  hyperEvm,
  metis,
  ronin,
  morph,
  tempo,
  megaeth,
  robinhood,
  somnia,
  plasma,
  apeChain,
  zircuit,
  bob,
  plumeMainnet,
  gensyn,
  katana,
  fantom,
  polygonZkEvm,
  sei,
  taiko,
  fraxtal,
  arbitrumNova,
  b3,
  cyber,
  degen,
  mythos,
  doma,
  elysium,
];

const CHAIN_BY_ID = new Map<number, Chain>(BRIDGE_EVM_CHAINS.map((chain) => [chain.id, chain]));

/** Configured viem Chain definition for a Relay EVM chain id, or null if not pre-registered. */
export function bridgeEvmChain(chainId: number): Chain | null {
  return CHAIN_BY_ID.get(chainId) ?? null;
}

/** Builds a wagmi transport entry for every configured Relay EVM chain without hardcoding external RPC hosts. */
export function bridgeEvmTransports(chains: readonly Chain[] = BRIDGE_EVM_CHAINS): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const chain of chains) transports[chain.id] = http();
  return transports;
}

/** `generic`: the wallet that owns `window.ethereum` without naming itself — named on screen in the page's language. */
export type EvmWallet = Readonly<{ id: string; name: string; icon: string | null; generic: boolean }>;

type EvmState = Readonly<{
  started: boolean;
  wallets: readonly EvmWallet[];
  address: string | null;
  chainId: number | null;
  walletName: string | null;
  connecting: string | null;
  error: string | null;
}>;

export const useEvm = create<EvmState>(() => ({ started: false, wallets: [], address: null, chainId: null, walletName: null, connecting: null, error: null }));

let config: Config | null = null;

/** A data-URI icon only: the site's policy loads no image from a wallet's host. */
const iconOf = (icon: unknown) => (typeof icon === 'string' && icon.startsWith('data:image/') ? icon : null);

function walletsOf(cfg: Config): EvmWallet[] {
  const seen = new Set<string>();
  const list: EvmWallet[] = [];
  for (const connector of getConnectors(cfg)) {
    // The bare «injected» connector stands for whichever wallet owns `window.ethereum`; the announced ones name themselves.
    if (connector.id === 'injected' && getConnectors(cfg).some((other) => other.type === 'injected' && other.id !== 'injected')) continue;
    if (seen.has(connector.name)) continue;
    seen.add(connector.name);
    list.push({ id: connector.uid, name: connector.name, icon: iconOf(connector.icon), generic: connector.id === 'injected' });
  }
  return list;
}

/** Starts once, in the browser: finds the wallets, follows the connection, takes back the last one quietly. */
export function startEvm(): void {
  if (config || typeof window === 'undefined') return;
  // A browser that keeps nothing (blocked site data, a private window) still connects; it just asks again next visit.
  let storage: Storage | typeof noopStorage = noopStorage;
  try {
    window.localStorage.getItem('ryntra.bridge.evm.probe');
    storage = window.localStorage;
  } catch {
    storage = noopStorage;
  }
  config = createConfig({
    chains: BRIDGE_EVM_CHAINS,
    connectors: [injected({ shimDisconnect: true })],
    multiInjectedProviderDiscovery: true,
    storage: createStorage({ storage, key: 'ryntra.bridge.evm' }),
    transports: bridgeEvmTransports(BRIDGE_EVM_CHAINS),
    // Made in the browser only, without wagmi's React provider: the wallets already announced are taken at once.
    ssr: false,
  });
  const cfg = config;
  const follow = () => {
    const connection = getConnection(cfg);
    useEvm.setState({ address: connection.address ?? null, chainId: connection.chainId ?? null, walletName: connection.connector?.name ?? null });
  };
  watchConnectors(cfg, { onChange: () => useEvm.setState({ wallets: walletsOf(cfg) }) });
  watchConnection(cfg, { onChange: follow });
  useEvm.setState({ started: true, wallets: walletsOf(cfg) });
  void reconnect(cfg).then(follow, () => undefined);
}

export async function connectEvm(walletId: string): Promise<boolean> {
  startEvm();
  const cfg = config;
  if (!cfg) return false;
  const connector = getConnectors(cfg).find((entry) => entry.uid === walletId);
  if (!connector) return false;
  useEvm.setState({ connecting: walletId, error: null });
  try {
    // A wallet that never answers does not hold the list shut.
    const result = await Promise.race([connect(cfg, { connector }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 90_000))]);
    useEvm.setState({ address: result.accounts[0] ?? null, chainId: result.chainId ?? null, walletName: connector.name, connecting: null });
    return true;
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // An already-open connection is still a connection.
    if (/already connected/i.test(text)) {
      useEvm.setState({ connecting: null });
      return true;
    }
    useEvm.setState({ connecting: null, error: /reject|denied|cancel/i.test(text) ? 'rejected' : 'failed' });
    return false;
  }
}

export async function disconnectEvm(): Promise<void> {
  if (!config) return;
  await disconnect(config).catch(() => undefined);
  useEvm.setState({ address: null, chainId: null, walletName: null });
}

/**
 * The connected wallet as a viem wallet client — what the Relay SDK signs with. When `chainId` is known in
 * `BRIDGE_EVM_CHAINS`, the client is bound to that chain; otherwise whatever network the wallet stands on is
 * taken as it is and Relay SDK switches or adds the sending network before signing.
 */
export async function evmClient(chainId?: number) {
  if (!config) throw new Error('No EVM wallet is connected.');
  const configured = typeof chainId === 'number' && bridgeEvmChain(chainId) ? chainId : undefined;
  const client = await getConnectorClient(config, { ...(configured !== undefined ? { chainId: configured } : {}), assertChainId: false });
  return client.extend(walletActions);
}
