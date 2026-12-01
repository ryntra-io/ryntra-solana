/**
 * The switch of the grid that runs by itself. **open on mainnet unless the deployment says `closed`**.
 *
 * - unset, or `RYNTRA_GRID_AUTO=mainnet` — open on mainnet, only with the registry's one agent (`AGENT_SIGNER`, its key in
 *   KMS) and DLMM Pro's limit orders open there (`DLMM_PRO_LIMITS_MAINNET`, read, never changed here);
 * - `RYNTRA_GRID_AUTO=devnet` — open on devnet, with the agent `RYNTRA_GRID_AUTO_AGENT` names;
 * - `RYNTRA_GRID_AUTO=closed` (or `off`) — closed: nothing of `lib/grid-auto/` runs, the cron pass of ladders answers as it
 *   did, and the Grid screen draws no «By itself». Her way back — «Stop», «Take it back» — never asks the switch.
 * - any other word — closed: a word the switch does not know opens nothing.
 * `NEXT_PUBLIC_RYNTRA_GRID_AUTO` draws the screen's switch by the same reading; it opens nothing by itself.
 */

import { PublicKey } from "@solana/web3.js";

import { DLMM_PRO_LIMITS_MAINNET } from "../core/venues/meteora-dlmm-pro/gate.ts";
import { registryAgent } from "../mandate/service.server.ts";

export const GRID_AUTO_ENV = "RYNTRA_GRID_AUTO";
export const GRID_AUTO_AGENT_ENV = "RYNTRA_GRID_AUTO_AGENT";
export const GRID_AUTO_PUBLIC_ENV = "NEXT_PUBLIC_RYNTRA_GRID_AUTO";

type Env = Readonly<Record<string, string | undefined>>;
export type GridAutoNetwork = "devnet" | "mainnet";
export type GridAutoGate = Readonly<{ open: true; network: GridAutoNetwork; agent: PublicKey }> | Readonly<{ open: false }>;

const addressOf = (text: string | undefined | null): PublicKey | null => {
  const value = text?.trim();
  if (!value) return null;
  try {
    const key = new PublicKey(value);
    return key.toBase58() === value ? key : null;
  } catch {
    return null;
  }
};

/** The network the switch names: mainnet when it says nothing; null — closed (`closed`, `off`, or a word it does not know). */
export function gridAutoNetworkOf(value: string | undefined): GridAutoNetwork | null {
  const named = value?.trim().toLowerCase();
  if (!named || named === "mainnet") return "mainnet";
  return named === "devnet" ? "devnet" : null;
}

/** Open unless the switch closes it, where the agent's address is known — on mainnet, the registry's only. */
export function gridAutoGate(env: Env = process.env, mainnetLimits: boolean = DLMM_PRO_LIMITS_MAINNET): GridAutoGate {
  const network = gridAutoNetworkOf(env[GRID_AUTO_ENV]);
  if (network === null) return { open: false };
  const named = addressOf(env[GRID_AUTO_AGENT_ENV]);
  if (network === "mainnet") {
    if (!mainnetLimits) return { open: false };
    const registry = registryAgent();
    if (!registry || (named && !named.equals(registry))) return { open: false };
    return { open: true, network, agent: registry };
  }
  return named ? { open: true, network, agent: named } : { open: false };
}

/** Whether the screen draws «By itself»: the public switch — mainnet when it says nothing — is the network the page trades on. */
export const gridAutoDrawn = (network: string | null | undefined, publicSwitch: string | undefined): boolean => {
  const named = gridAutoNetworkOf(publicSwitch);
  return named !== null && named === network;
};
