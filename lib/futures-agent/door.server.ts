/**
 * The futures agent's routes and its cron, wired: the real ports (`./ports.server.ts`), the agent's book (the guard's
 * store), the agent's key (`agentKeyFor`, KMS on mainnet) and its journal — the one the key's watchdog reads.
 */

import "server-only";

import { getGuardRuntime } from "../guard/runtime.ts";
import { storeSurvivesColdStart } from "../guard/store.ts";
import { agentKeyFor } from "../mandate/agent-service.server.ts";
import { mandateGate } from "../mandate/service.server.ts";
import { agentJournal } from "../mandate/tick.server.ts";
import { readFuturesBrief } from "../futures-brief/read.server.ts";
import { chainPort, phoenixPort } from "./ports.server.ts";
import type { PlanRound } from "./plan-mode.ts";
import { readReferencePrice } from "./reference.server.ts";
import { futuresMinute, runOne, type PassDeps } from "./run.server.ts";
import type { FlowDeps } from "./service.server.ts";
import type { FuturesRecord } from "./record.ts";

type Env = Readonly<Record<string, string | undefined>>;

export function flowDeps(env: Env = process.env): FlowDeps {
  return { env, now: () => Date.now(), chain: chainPort(), phoenix: phoenixPort(env), store: getGuardRuntime().store };
}

/** The pass's deps: the flows' and the agent's key with its journal. No key where the gate is not mainnet's. */
export function passDeps(env: Env = process.env): PassDeps {
  const flows = flowDeps(env);
  const gate = mandateGate(env);
  const key = gate.open && gate.network === "mainnet" ? agentKeyFor(env, gate) : null;
  return { ...flows, key, journal: agentJournal(() => flows.store), plans: readPlans, reference: (symbol) => readReferencePrice(symbol) };
}

/** The day's analysis as the agent trades from it: the same shared round «Today» and the scheduled brief read. */
async function readPlans(): Promise<PlanRound | null> {
  const read = await readFuturesBrief({ sizeUsd: 10_000, riskUsd: 100 }).catch(() => null);
  return read && read.ok && read.value.coverage.enough ? { computedAt: read.value.computedAt, candidates: read.value.candidates } : null;
}

/** The minute's pass; a store that forgets on a cold start keeps the agent still — its book would be lost. */
export async function futuresCron(env: Env = process.env) {
  const deps = passDeps(env);
  if (!storeSurvivesColdStart(deps.store)) return { ok: false, reason: "store", lines: [] };
  return futuresMinute(deps);
}

/** After her stop lands: the agent brings the money home at once, when its key is here; otherwise the next minute does. */
export async function homeNow(record: FuturesRecord, env: Env = process.env): Promise<void> {
  const deps = passDeps(env);
  if (!deps.key) return;
  await runOne(record, deps).catch(() => undefined);
}
