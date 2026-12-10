/**
 * One futures agent as the book keeps it: her terms, the public addresses it lives at, where it stands, and what it did —
 * each action with its signature, so the key's watchdog and her screen read the same history. Public data only.
 *
 * Kept in the agent's book (`agentMandates`) under a prefix of its own, `f:<cluster>:<owner>:<policy>`, apart from the
 * spot mandates' `m:` rows; no new collection, no migration.
 */

import { PublicKey } from "@solana/web3.js";

import { futuresAccountsOf, futuresVaultIndexOk } from "./accounts.ts";
import { FUTURES_STATUSES, OPEN_ROOM_BPS, type FuturesStatus, type Opened, type Side, type TwapProgress } from "./decide.ts";
import type { FuturesAgent } from "./enable.ts";
import type { Decision, PlanMode } from "./plan-mode.ts";
import { termsFromJson, termsJson, type FuturesTermsJson } from "./terms.ts";

export const FUTURES_BOOK_PREFIX = "f:";
export const recordKey = (cluster: string, owner: string, policy: string) => `${FUTURES_BOOK_PREFIX}${cluster}:${owner}:${policy}`;
export const ownerPrefix = (cluster: string, owner: string) => `${FUTURES_BOOK_PREFIX}${cluster}:${owner}:`;
export const clusterPrefix = (cluster: string) => `${FUTURES_BOOK_PREFIX}${cluster}:`;

/** The most actions a record keeps: the newest. */
export const ACTIONS_KEPT = 60;

export type ActionKind = "enable" | "open" | "slice" | "protect" | "close" | "withdraw" | "send" | "handBack" | "stop";
export type FuturesAction = Readonly<{ at: number; kind: ActionKind; signature: string; note?: string }>;

export type OpenedJson = Readonly<{ side: Side; lots: string; entryUsd: number; stopUsd: number; takeUsd: number | null; at: number }>;

export type TwapProgressJson = Readonly<{
  side: Side | null;
  totalSlices: number;
  doneSlices: number;
  lastSliceAt: number | null;
  targetNotionalMicro: string;
  pendingSignature: string | null;
  pendingAt?: number | null;
  pendingSliceIndex?: number | null;
}>;

export type FuturesRecord = Readonly<{
  v: 1;
  cluster: "mainnet";
  owner: string;
  settings: string;
  vaultIndex: number;
  policySeed: string;
  terms: FuturesTermsJson;
  status: FuturesStatus;
  createdAt: number;
  opened: OpenedJson | null;
  /** TWAP execution progress when `terms.twap` is set; absent or null for single-entry agents. */
  twap?: TwapProgressJson | null;
  /** Why the position closed, once it did. */
  closed: Readonly<{ at: number; reason: "stop" | "take" | "term" | "stopping" | "leg" }> | null;
  /** USDC sent home to her so far, micro-dollars. */
  homeMicro: string;
  actions: readonly FuturesAction[];
  /** The last pass's word, for her screen: what the agent waits for, or why it stands still. */
  note: string | null;
  /** «Trade from the day's plan» and the price check's gap, as she set them; absent — off, the default gap. */
  plan?: PlanMode | null;
  /** The agent's journal of entries: each «took» or «skipped», with its reason and the numbers it stood on. */
  decisions?: readonly Decision[];
}>;

export const openedJson = (opened: Opened): OpenedJson => ({ ...opened, lots: opened.lots.toString() });
export const openedOf = (json: OpenedJson | null): Opened | null => (json ? { ...json, lots: BigInt(json.lots) } : null);

export const twapProgressJson = (progress: TwapProgress): TwapProgressJson => ({
  side: progress.side,
  totalSlices: progress.totalSlices,
  doneSlices: progress.doneSlices,
  lastSliceAt: progress.lastSliceAt,
  targetNotionalMicro: progress.targetNotionalMicro.toString(),
  pendingSignature: progress.pendingSignature,
  ...(progress.pendingAt !== undefined ? { pendingAt: progress.pendingAt } : {}),
  ...(progress.pendingSliceIndex !== undefined ? { pendingSliceIndex: progress.pendingSliceIndex } : {}),
});

export const twapProgressOf = (json: TwapProgressJson | null | undefined): TwapProgress | null =>
  json
    ? {
        side: json.side,
        totalSlices: json.totalSlices,
        doneSlices: json.doneSlices,
        lastSliceAt: json.lastSliceAt,
        targetNotionalMicro: BigInt(json.targetNotionalMicro),
        pendingSignature: json.pendingSignature,
        pendingAt: json.pendingAt ?? null,
        pendingSliceIndex: json.pendingSliceIndex ?? null,
      }
    : null;

/**
 * A new agent's record. `plan` — «Trade from the day's plan» as she set it on the form before her signature: kept only
 * when on and the agent enters in one go (a TWAP keeps its own schedule), so the first pass already reads it. Off-chain:
 * nothing of it is in her terms or in a byte she signs.
 */
export function newRecord(agent: FuturesAgent, now: number, plan: PlanMode | null = null): FuturesRecord {
  const twap = agent.terms.twap
    ? {
        side: agent.terms.side === "auto" ? null : agent.terms.side,
        totalSlices: agent.terms.twap.slices,
        doneSlices: 0,
        lastSliceAt: null,
        targetNotionalMicro: ((agent.terms.marginMicro * BigInt(agent.terms.leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n).toString(),
        pendingSignature: null,
      }
    : undefined;
  return {
    v: 1,
    cluster: "mainnet",
    owner: agent.terms.human.toBase58(),
    settings: agent.settings.toBase58(),
    vaultIndex: agent.vaultIndex,
    policySeed: agent.policySeed.toString(),
    terms: termsJson(agent.terms),
    status: "working",
    createdAt: now,
    opened: null,
    ...(twap ? { twap } : {}),
    closed: null,
    homeMicro: "0",
    actions: [],
    note: null,
    ...(plan?.on && !twap ? { plan } : {}),
  };
}

/** The agent's addresses and terms from its record; null for a record that is not exactly one. */
export function agentOf(record: FuturesRecord): FuturesAgent | null {
  const terms = termsFromJson(record.terms);
  if (!terms || !futuresVaultIndexOk(record.vaultIndex) || !/^\d{1,20}$/.test(record.policySeed)) return null;
  try {
    return { terms, ...futuresAccountsOf(new PublicKey(record.settings), terms.human, BigInt(record.policySeed), record.vaultIndex) };
  } catch {
    return null;
  }
}

function twapJsonValid(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value !== "object") return false;
  const raw = value as Record<string, unknown>;
  if (raw.side !== null && raw.side !== "long" && raw.side !== "short") return false;
  if (typeof raw.totalSlices !== "number" || !Number.isSafeInteger(raw.totalSlices) || raw.totalSlices < 2) return false;
  if (typeof raw.doneSlices !== "number" || !Number.isSafeInteger(raw.doneSlices) || raw.doneSlices < 0 || raw.doneSlices > raw.totalSlices) return false;
  if (raw.lastSliceAt !== null && (typeof raw.lastSliceAt !== "number" || !Number.isFinite(raw.lastSliceAt))) return false;
  if (typeof raw.targetNotionalMicro !== "string" || !/^\d{1,24}$/.test(raw.targetNotionalMicro)) return false;
  if (raw.pendingSignature !== null && typeof raw.pendingSignature !== "string") return false;
  if (raw.pendingAt !== undefined && raw.pendingAt !== null && (typeof raw.pendingAt !== "number" || !Number.isFinite(raw.pendingAt))) return false;
  if (
    raw.pendingSliceIndex !== undefined &&
    raw.pendingSliceIndex !== null &&
    (typeof raw.pendingSliceIndex !== "number" || !Number.isSafeInteger(raw.pendingSliceIndex) || raw.pendingSliceIndex < 1 || raw.pendingSliceIndex > raw.totalSlices)
  ) {
    return false;
  }
  return true;
}

/** A record read from the store, checked field by field; null for anything else. */
export function readRecord(value: unknown): FuturesRecord | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<FuturesRecord>;
  if (raw.v !== 1 || raw.cluster !== "mainnet" || typeof raw.owner !== "string" || typeof raw.settings !== "string") return null;
  if (typeof raw.vaultIndex !== "number" || typeof raw.policySeed !== "string" || !raw.terms || !FUTURES_STATUSES.includes(raw.status as FuturesStatus)) return null;
  if (typeof raw.createdAt !== "number" || typeof raw.homeMicro !== "string" || !/^\d{1,24}$/.test(raw.homeMicro) || !Array.isArray(raw.actions)) return null;
  if (!twapJsonValid(raw.twap)) return null;
  const record = raw as FuturesRecord;
  const agent = agentOf(record);
  if (!agent || agent.terms.human.toBase58() !== record.owner) return null;
  return record;
}

/** The record with one more action, the oldest dropped past `ACTIONS_KEPT`. */
export const withAction = (record: FuturesRecord, action: FuturesAction): FuturesRecord => ({ ...record, actions: [...record.actions, action].slice(-ACTIONS_KEPT) });

/** Every signature the agent's key gave for this record — what its watchdog counts as known. */
export const signaturesOf = (record: FuturesRecord): readonly string[] => record.actions.filter((action) => action.kind !== "enable" && action.kind !== "stop").map((action) => action.signature);
