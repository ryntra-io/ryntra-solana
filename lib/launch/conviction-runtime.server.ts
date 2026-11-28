/**
 * What the routes of «Conviction Pool» need, from the same configuration as every Launch route:
 *
 * - `convictionWriteDeps` — a build and a send: the Launch lane open, this deployment writing launches on its network,
 *   and on mainnet a store every instance shares. No key of Ryntra's: the wallet pays and signs everything;
 * - `convictionReadDeps` — a quote and a read: no key, no write.
 *
 * Whether the format itself is open — the devnet stand always, mainnet unless `RYNTRA_CONVICTION=closed` — is the engine's
 * own check, asked by every quote, build and send.
 */

import { getGuardRuntime } from "../guard/runtime.ts";
import { storeSupportsConcurrentInstances } from "../guard/store.ts";
import { launchArchiveConnection, launchConnection, launchNetwork, launchOpen, launchWritesHere } from "./config.server.ts";
import type { ConvictionDeps } from "./conviction.server.ts";

export function convictionWriteDeps(): ConvictionDeps | null {
  const network = launchNetwork();
  if (!network || !launchOpen() || !launchWritesHere(network)) return null;
  const store = getGuardRuntime().store;
  if (network.cluster === "mainnet" && !storeSupportsConcurrentInstances(store)) return null;
  return { network, connection: launchConnection(network), store, now: () => new Date(), env: process.env, second: launchArchiveConnection(network) };
}

export function convictionReadDeps(): ConvictionDeps | null {
  const network = launchNetwork();
  if (!network) return null;
  return { network, connection: launchConnection(network), store: getGuardRuntime().store, now: () => new Date(), env: process.env, second: launchArchiveConnection(network) };
}
