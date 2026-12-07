/**
 * The agent's calls as Ryntra keeps them (Guard store `pariCalls`; a value in the same column, no DDL):
 * - `call:<cluster>:<n, eight digits>` — one row a call: its number, its pari, the rule, the chance, the fund's
 *   stakes, the figures the engine read, the words written over them, its opening's signature, the judge's verdict on
 *   its rule and the result's signature;
 * - `next:<cluster>` — the next number and the UTC day of the last call, versioned: one call a day, numbered once, even
 *   when two instances ask at the same moment.
 *
 * The chain is the truth of the pari (`../pm-amm/bet/**`); this row holds what the chain does not — the words and the
 * inputs — and the verdict for a call whose pari never started, so the score counts every call.
 */

import { randomBytes } from "node:crypto";

import { withBoundedCasRetry, type GuardStore } from "../../guard/store.ts";
import type { Verdict } from "../judge/read.ts";
import { ruleHash } from "../rule/hash.ts";
import type { PriceRule } from "../rule/rule.ts";
import { betVaultAddress } from "../pm-amm/bet/vault.ts";
import type { CallInputs, CallPlan } from "./engine.ts";
import type { CallWords } from "./words.ts";

export const PARI_CALLS = "pariCalls";
export const CALLS_CLUSTER = "mainnet";

export type CallRecord = Readonly<{
  v: 1;
  n: number;
  cluster: string;
  /** The UTC day it was opened: `YYYY-MM-DD`. */
  day: string;
  vault: string;
  vaultId: string;
  markets: string;
  judge: string;
  rule: PriceRule;
  ruleHash: string;
  chanceBps: number;
  stakes: Readonly<{ yes: string; no: string }>;
  minTotal: string;
  commitSeconds: number;
  marketSeconds: number;
  lpBps: number;
  voidGraceSeconds: number;
  inputs: CallInputs;
  words: CallWords;
  createdAt: string;
  opened: Readonly<{ signature: string; at: string }> | null;
  /** The judge's reading of the rule — for a call whose pari started and for one that never did. */
  verdict: Verdict | null;
  result: Readonly<{ signature: string; at: string }> | null;
}>;

type NextRow = Readonly<{ version: number; next: number; day: string | null }>;

const pad = (n: number) => String(n).padStart(8, "0");
export const callKey = (cluster: string, n: number) => `call:${cluster}:${pad(n)}`;
export const utcDayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);

/** The day's number, once: null when the day has its call already. */
export async function takeNumber(store: GuardStore, cluster: string, day: string): Promise<number | null> {
  const rows = store.versioned<NextRow>(PARI_CALLS);
  return withBoundedCasRetry(async () => {
    const held = await rows.get(`next:${cluster}`);
    if (held?.day === day) return null;
    const n = held?.next ?? 1;
    const ok = await rows.compareAndSet(`next:${cluster}`, held?.version ?? null, { version: (held?.version ?? 0) + 1, next: n + 1, day });
    return ok ? n : false;
  });
}

/** A fresh pari id for a call: random, so no one can make its address first by guessing it. */
export const freshVaultId = (): bigint => randomBytes(8).readBigUInt64LE(0);

export function callRecord(input: Readonly<{ n: number; cluster: string; now: number; plan: CallPlan; words: CallWords; markets: string; judge: string; vaultId?: bigint }>): CallRecord {
  const vaultId = input.vaultId ?? freshVaultId();
  const { plan } = input;
  return {
    v: 1,
    n: input.n,
    cluster: input.cluster,
    day: utcDayOf(input.now),
    vault: betVaultAddress(vaultId),
    vaultId: vaultId.toString(),
    markets: input.markets,
    judge: input.judge,
    rule: plan.rule,
    ruleHash: ruleHash(plan.rule),
    chanceBps: plan.chanceBps,
    stakes: { yes: plan.stakes.yes.toString(), no: plan.stakes.no.toString() },
    minTotal: plan.minTotal.toString(),
    commitSeconds: plan.commitSeconds,
    marketSeconds: plan.marketSeconds,
    lpBps: plan.lpBps,
    voidGraceSeconds: plan.voidGraceSeconds,
    inputs: plan.inputs,
    words: input.words,
    createdAt: new Date(input.now * 1000).toISOString(),
    opened: null,
    verdict: null,
    result: null,
  };
}

export async function writeCall(store: GuardStore, record: CallRecord): Promise<boolean> {
  return store.collection<CallRecord>(PARI_CALLS).insertIfAbsent(callKey(record.cluster, record.n), record);
}

export async function updateCall(store: GuardStore, record: CallRecord): Promise<void> {
  await store.collection<CallRecord>(PARI_CALLS).set(callKey(record.cluster, record.n), record);
}

export async function readCall(store: GuardStore, cluster: string, n: number): Promise<CallRecord | null> {
  return (await store.collection<CallRecord>(PARI_CALLS).get(callKey(cluster, n))) ?? null;
}

/** Every call on a network, the newest first. */
export async function readCalls(store: GuardStore, cluster: string): Promise<readonly CallRecord[]> {
  const rows = await store.collection<CallRecord>(PARI_CALLS).valuesWithPrefix(`call:${cluster}:`);
  return [...rows].filter((row) => row && row.v === 1).sort((a, b) => b.n - a.n);
}
