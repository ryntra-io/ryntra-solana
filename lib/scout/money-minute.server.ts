/**
 * The Scout with money at work: the cron's minute (`app/api/cron/scout-money`). One pass of the engine
 * (`./money.server.ts` `runScoutMoneyPass`) over her budgets on mainnet.
 *
 * In this order, and the first «no» stops it:
 * 1. **the switch** — open unless switched off, the agent's mandate open on mainnet (`./money-door.server.ts`
 *    `scoutMoneyGate`); closed — the minute reads nothing and sends nothing;
 * 2. **the agent's key** — as every agent of Ryntra's (`../mandate/agent-service.server.ts` `agentKeyFor`): on mainnet only
 *    Google's KMS, and only once Google says its address is the registry's agent;
 * 3. **a store that survives a cold start** and **a chain that is mainnet** (its genesis).
 *
 * The orders themselves — her freeze, her policy, one order a minute, written down before it is sent — are the engine's.
 */

import type { Connection } from "@solana/web3.js";

import type { GuardStore } from "../guard/store.ts";
import { storeSurvivesColdStart } from "../guard/store.ts";
import type { Fetch } from "../launch/signer/gcp-kms.server.ts";
import type { KeySigner } from "../launch/signer/signer.server.ts";
import type { agentTrade } from "../mandate/run.server.ts";
import type { CopyVenue } from "../wallet-watch/copy-money.server.ts";
import type { ScoutDesk } from "./desk.ts";
import { scoutMoneyGate } from "./money-door.server.ts";
import type { ScoutPassLine } from "./money.server.ts";

type Env = Readonly<Record<string, string | undefined>>;

export type ScoutMinuteAnswer =
  | Readonly<{ ran: false; why: "closed" | "no-key" | "key-unread" | "wrong-key" | "store" | "not-mainnet" | "busy" }>
  | Readonly<{ ran: true; lines: readonly ScoutPassLine[] }>;

export type ScoutMinuteDeps = Readonly<{
  store?: GuardStore;
  connection?: Connection;
  now?: () => number;
  fetch?: Fetch;
  /** The tests' own: the agent's key, the desk, the venue and the one trade. */
  key?: KeySigner;
  desk?: () => Promise<ScoutDesk>;
  venue?: CopyVenue;
  trade?: typeof agentTrade;
}>;

/** One minute of her budgets with money on mainnet — or, closed or not ready, nothing at all, and why. */
export async function scoutMoneyMinute(env: Env, deps: ScoutMinuteDeps = {}): Promise<ScoutMinuteAnswer> {
  const gate = scoutMoneyGate(env);
  if (!gate.open) return { ran: false, why: "closed" };
  const service = await import("../mandate/agent-service.server.ts");
  const options = deps.fetch ? { fetch: deps.fetch } : {};
  const key = deps.key ?? service.agentKeyFor(env, gate, options);
  if (!key) return { ran: false, why: "no-key" };
  const access = !deps.key && key.mode === "kms" ? service.agentKmsAccess(env, options) : null;
  if (access) {
    const { kmsPublicAddress } = await import("../launch/signer/gcp-kms.server.ts");
    const address = await kmsPublicAddress(access).catch(() => null);
    if (address === null) return { ran: false, why: "key-unread" };
    if (address !== gate.agent.toBase58()) return { ran: false, why: "wrong-key" };
  }
  const store = deps.store ?? (await import("../guard/runtime.ts")).getGuardRuntime().store;
  if (!storeSurvivesColdStart(store)) return { ran: false, why: "store" };
  const { mandateConnection, onNetwork } = await import("../mandate/service.server.ts");
  const connection = deps.connection ?? mandateConnection(gate.network);
  if (!(await onNetwork(connection, gate.network))) return { ran: false, why: "not-mainnet" };
  const [{ agentJournal }, engine, copy, desks] = await Promise.all([
    import("../mandate/tick.server.ts"),
    import("./money.server.ts"),
    import("../wallet-watch/copy-money.server.ts"),
    import("./store.server.ts"),
  ]);
  const venue = deps.venue ?? (await copy.jupiterCopyVenue(connection));
  const lines = await engine.runScoutMoneyPass({
    store,
    cluster: gate.network,
    connection,
    key,
    agent: gate.agent,
    journal: agentJournal(() => store),
    venue,
    desk: deps.desk ?? (() => desks.loadDesk(store, "mainnet")),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.trade ? { trade: deps.trade } : {}),
  });
  if (lines === null) return { ran: false, why: "busy" };
  return { ran: true, lines };
}
