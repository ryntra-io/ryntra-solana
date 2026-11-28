/**
 * The switch of the grid that runs by itself. Closed by default: without `RYNTRA_GRID_AUTO` nothing of
 * `lib/grid-auto/` loads, the cron pass of ladders answers as it did, and the Grid screen draws no «By itself».
 *
 * - `RYNTRA_GRID_AUTO=devnet` — open on devnet, with the agent `RYNTRA_GRID_AUTO_AGENT` names;
 * - `RYNTRA_GRID_AUTO=mainnet` — open on mainnet only with the registry's one agent (`AGENT_SIGNER`, its key in KMS)
 *   and DLMM Pro's limit orders open there (`DLMM_PRO_LIMITS_MAINNET`, read, never changed here);
 * - anything else — closed.
 * `NEXT_PUBLIC_RYNTRA_GRID_AUTO` draws the screen's switch for the same network; it opens nothing by itself.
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

/** Open only where the switch names a network and the agent's address is known — on mainnet, the registry's only. */
export function gridAutoGate(env: Env = process.env, mainnetLimits: boolean = DLMM_PRO_LIMITS_MAINNET): GridAutoGate {
  const network = env[GRID_AUTO_ENV]?.trim().toLowerCase();
  if (network !== "devnet" && network !== "mainnet") return { open: false };
  const named = addressOf(env[GRID_AUTO_AGENT_ENV]);
  if (network === "mainnet") {
    if (!mainnetLimits) return { open: false };
    const registry = registryAgent();
    if (!registry || (named && !named.equals(registry))) return { open: false };
    return { open: true, network, agent: registry };
  }
  return named ? { open: true, network, agent: named } : { open: false };
}

/** Whether the screen draws «By itself»: the public switch names the network the page trades on. */
export const gridAutoDrawn = (network: string | null | undefined, publicSwitch: string | undefined): boolean => {
  const named = publicSwitch?.trim().toLowerCase();
  return (named === "devnet" || named === "mainnet") && named === network;
};
