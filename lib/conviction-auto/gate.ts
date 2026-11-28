/**
 * Whether the agent puts a Conviction Pool's ladder in from a person's smart account: the very switch of the Conviction
 * Pool, not one of its own (`RYNTRA_CONVICTION`, `../launch/conviction.server.ts` — `convictionOpenFor`):
 *
 * - mainnet: open as the Conviction Pool is — unless the deployment says `RYNTRA_CONVICTION=closed`, the rollback switch —
 *   and only with the registry's one agent (`AGENT_SIGNER`, its key in KMS);
 * - the devnet stand (`RYNTRA_LAUNCH_STAND=devnet`, as the launch's own): open, as the Conviction Pool is there, with the
 *   agent whose key the stand holds (`RYNTRA_AGENT_MANDATE_KEY`, as the agent's budget on devnet);
 * - no agent known — closed.
 * Closed, no ladder starts and the agent runs none; the way back — the status and the stop — answers whatever it says.
 */

import { PublicKey } from "@solana/web3.js";

import { envKey } from "../launch/signer/env.server.ts";
import { registryAgent } from "../mandate/service.server.ts";

type Env = Readonly<Record<string, string | undefined>>;
export type ConvictionAutoNetwork = "devnet" | "mainnet";
export type ConvictionAutoGate = Readonly<{ open: true; network: ConvictionAutoNetwork; agent: PublicKey }> | Readonly<{ open: false }>;

export const CONVICTION_SWITCH = "RYNTRA_CONVICTION";
/** The agent's key on the devnet stand — the agent budget's own variable (`AGENT_KEY_ENV` of `../mandate/agent-service.server.ts`; the test holds the two the same). */
export const AGENT_KEY_ENV = "RYNTRA_AGENT_MANDATE_KEY";

/** The network the deployment launches on — the launch's own rule: the devnet stand only off production. */
export function launchClusterOf(env: Env): ConvictionAutoNetwork {
  return env.RYNTRA_LAUNCH_STAND === "devnet" && env.VERCEL_ENV !== "production" ? "devnet" : "mainnet";
}

export function convictionAutoGate(env: Env = process.env, registry: () => PublicKey | null = registryAgent): ConvictionAutoGate {
  const network = launchClusterOf(env);
  if (network === "mainnet") {
    if (env[CONVICTION_SWITCH] === "closed") return { open: false };
    const agent = registry();
    return agent ? { open: true, network, agent } : { open: false };
  }
  const key = envKey(env[AGENT_KEY_ENV]);
  if (!key) return { open: false };
  try {
    return { open: true, network, agent: new PublicKey(key.address) };
  } catch {
    return { open: false };
  }
}
