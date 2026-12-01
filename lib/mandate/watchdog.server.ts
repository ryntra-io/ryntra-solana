/**
 * Agent key watchdog — verifies every recent confirmed transaction signed by the deployment's mandate agent key
 * against the durable signing journal (`agentSignatures`) and the agent's book (`agentMandates`).
 *
 * Why: one agent key signs across mandates, copies, pool keepers, grids, ladders, autopays, and pro-limit collectors,
 * while exit policies allow selling an entire position. If the key were ever used outside Ryntra's recorded signers,
 * detection must happen automatically without delaying stop-loss execution:
 * 1. Read recent confirmed signatures touching `gate.agent` since the persisted cursor (`w:<cluster>:cursor`).
 * 2. Ignore any transaction already known in `agentSignatures` (by base58 signature or SHA-256 of the serialized
 *    message across every signer prefix) or in `agentMandates` (`trades` / `sales`).
 * 3. For any remaining signature, fetch the confirmed transaction and check whether `gate.agent` actually signed it
 *    (human SOL funding transfers and airdrops where `gate.agent` is only a recipient are ignored).
 * 4. If `gate.agent` signed an unrecorded transaction:
 *    - persist an idempotent incident record (`w:<cluster>:alert:<signature>`),
 *    - emit a structured operator alert (log + optional operator Telegram chat),
 *    - notify every owner with an active (`working` or `paused`) budget on that cluster with a direct
 *      "Stop and withdraw" action (`/agent/pulse?p=<policy>&do=home`).
 *
 * Read-only on chain: holds no private key, builds no transactions, never throws into the caller's pass.
 */

import { createHash } from "node:crypto";
import type { ConfirmedSignatureInfo, Connection, PublicKey, VersionedTransactionResponse } from "@solana/web3.js";

import { DRIVE_TRIGGER } from "../agent-drive/events.ts";
import { watchdogNote } from "../agent-drive/note.ts";
import { driveSettingsOf } from "../agent-drive/settings.ts";
import { DRIVE_HOLD_MS, tellNote } from "../agent-drive/tell.ts";
import type { GuardStore } from "../guard/store.ts";
import { AGENT_BOOK, readBook, type BookEntry, type OpenGate } from "./book.server.ts";
import { readSales } from "./sale.server.ts";
import type { MandateNetwork } from "./service.server.ts";

/** Maximum confirmed signatures fetched per RPC page. */
export const WATCHDOG_PAGE_LIMIT = 40;
/** Maximum backward RPC pages fetched per tick to establish continuity back to the cursor. */
export const WATCHDOG_MAX_PAGES = 5;
/** On first run with no cursor yet, inspect signatures from the last 24 hours only. */
export const WATCHDOG_BOOTSTRAP_LOOKBACK_MS = 24 * 60 * 60_000;
/** Hard wall-clock budget for one watchdog pass so it never starves the cron route. */
export const WATCHDOG_BUDGET_MS = 8_000;

export const watchdogCursorKey = (cluster: MandateNetwork) => `w:${cluster}:cursor`;
export const watchdogAlertKey = (cluster: MandateNetwork, signature: string) => `w:${cluster}:alert:${signature}`;

export type WatchdogCursor = Readonly<{
  v: 1;
  kind: "watchdog-cursor";
  cluster: MandateNetwork;
  agent: string;
  lastSignature: string;
  updatedAt: number;
}>;

export type WatchdogAlert = Readonly<{
  v: 1;
  kind: "watchdog-alert";
  cluster: MandateNetwork;
  agent: string;
  signature: string;
  messageSha256: string;
  blockTime: number | null;
  detectedAt: number;
  ownersNotified: readonly string[];
}>;

export type WatchdogReport = Readonly<{
  checked: number;
  ignored: number;
  unknown: readonly string[];
  ownersNotified: number;
  deferred: boolean;
}>;

type JournalRow = Readonly<{
  signature?: unknown;
  messageSha256?: unknown;
  outcome?: unknown;
  cluster?: unknown;
}>;

/** Hash-keyed agent signer journal prefixes checked via O(1) point lookup on demand (`<prefix><sha256>:SIGNED`). */
const HASH_JOURNAL_PREFIXES = (cluster: MandateNetwork): readonly string[] => [
  `care:${cluster}:`,
  `grid:${cluster}:`,
  `ladder:${cluster}:`,
  `pro:${cluster}:`,
];

/**
 * Recorded evidence for the agent key: timestamp-keyed `solana:<cluster>:` journal entries plus the agent's book
 * (`trades` & `sales`). Hash-keyed signers (`care`, `grid`, `ladder`, `pro`) are looked up O(1) by message digest on
 * demand so prefix scans stay bounded even as history grows.
 */
export async function readKnownAgentEvidence(
  store: GuardStore,
  cluster: MandateNetwork,
): Promise<Readonly<{ signatures: ReadonlySet<string>; messageHashes: ReadonlySet<string>; entries: readonly BookEntry[] }>> {
  const signatures = new Set<string>();
  const messageHashes = new Set<string>();
  const journal = store.collection<JournalRow>("agentSignatures");
  const [solanaRows, entries, sales] = await Promise.all([
    journal.valuesWithPrefix(`solana:${cluster}:`),
    readBook(store, cluster),
    readSales(store, undefined, cluster),
  ]);
  for (const row of solanaRows) {
    if (!row || typeof row !== "object") continue;
    if (row.outcome !== undefined && row.outcome !== "SIGNED") continue;
    if (typeof row.signature === "string" && row.signature.length > 0) signatures.add(row.signature);
    if (typeof row.messageSha256 === "string" && row.messageSha256.length > 0) messageHashes.add(row.messageSha256.toLowerCase());
  }
  for (const entry of entries) {
    for (const trade of entry.trades) {
      if (trade.signature) signatures.add(trade.signature);
    }
    for (const sale of entry.sales ?? []) {
      if (sale.signature) signatures.add(sale.signature);
    }
  }
  for (const sale of sales) {
    if (sale.trade?.signature) signatures.add(sale.trade.signature);
  }
  return { signatures, messageHashes, entries };
}

/** O(1) point lookup for hash-keyed agent signers (`care`, `grid`, `ladder`, `pro`) by transaction message SHA-256. */
async function knownByHashKey(store: GuardStore, cluster: MandateNetwork, messageSha256: string): Promise<boolean> {
  const journal = store.collection<JournalRow>("agentSignatures");
  const rows = await Promise.all(
    HASH_JOURNAL_PREFIXES(cluster).map((prefix) => journal.get(`${prefix}${messageSha256}:SIGNED`)),
  );
  return rows.some((row) => Boolean(row && typeof row === "object" && (row.outcome === undefined || row.outcome === "SIGNED")));
}

/** Whether `agent` is one of the required signers of the confirmed transaction. */
export function txSignedByAgent(tx: Pick<VersionedTransactionResponse, "transaction">, agent: PublicKey): boolean {
  const message = tx.transaction.message;
  const required = message.header.numRequiredSignatures;
  const keys = message.staticAccountKeys;
  for (let i = 0; i < required && i < keys.length; i += 1) {
    if (keys[i]?.equals(agent)) return true;
  }
  return false;
}

/** Hex SHA-256 of the serialized transaction message — matches `AgentSignatureRow.messageSha256`. */
export function txMessageSha256(tx: Pick<VersionedTransactionResponse, "transaction">): string {
  return createHash("sha256").update(tx.transaction.message.serialize()).digest("hex");
}

/** Optional operator notification via Telegram when `RYNTRA_OPERATOR_TELEGRAM_CHAT` and `TELEGRAM_BOT_TOKEN` are set. */
async function notifyOperatorTelegram(alert: WatchdogAlert, env: Readonly<Record<string, string | undefined>>, fetchImpl: typeof fetch): Promise<void> {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.RYNTRA_OPERATOR_TELEGRAM_CHAT?.trim();
  if (!token || !chatId) return;
  const text = [
    `[RYNTRA WATCHDOG] Unrecognized ${alert.cluster} transaction signed by agent key`,
    `Agent: ${alert.agent}`,
    `Signature: ${alert.signature}`,
    `Active owners notified: ${alert.ownersNotified.length}`,
  ].join("\n");
  await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(3_000),
  }).catch(() => undefined);
}

export type WatchdogConnection = Pick<Connection, "getSignaturesForAddress" | "getTransaction">;

export type WatchdogDeps = Readonly<{
  gate: OpenGate;
  store: GuardStore;
  connection: WatchdogConnection;
  now?: () => number;
  limit?: number;
  maxPages?: number;
  budgetMs?: number;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  onAlert?: (alert: WatchdogAlert) => Promise<void> | void;
  deliver?: (rows: ReadonlySet<string>, atMs: number) => Promise<void>;
}>;

/**
 * Inspects recent confirmed transactions for `gate.agent`, alerts the operator and active mandate owners on any
 * out-of-book transaction signed by the agent key, and advances the cursor only when continuity back to the prior
 * cursor is proven (never skipping over a burst or attacker-induced gap).
 */
export async function runAgentWatchdog(deps: WatchdogDeps): Promise<WatchdogReport> {
  const { gate, store, connection } = deps;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const budgetMs = deps.budgetMs ?? WATCHDOG_BUDGET_MS;
  const limit = deps.limit ?? WATCHDOG_PAGE_LIMIT;
  const maxPages = deps.maxPages ?? WATCHDOG_MAX_PAGES;
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const collection = store.collection<WatchdogCursor | WatchdogAlert>(AGENT_BOOK);
  const cursorRow = (await collection.get(watchdogCursorKey(gate.network))) as WatchdogCursor | undefined;
  const cursor = cursorRow && cursorRow.kind === "watchdog-cursor" && cursorRow.agent === gate.agent.toBase58() ? cursorRow.lastSignature : null;
  const bootstrapCutoffSec = cursor === null ? Math.floor((startedAt - WATCHDOG_BOOTSTRAP_LOOKBACK_MS) / 1000) : null;

  /* Paginate backwards newest-first until continuity back to `cursor` (or bootstrap cutoff) is established. */
  const collected: ConfirmedSignatureInfo[] = [];
  const seenSigs = new Set<string>();
  let before: string | undefined;
  let reachedCursor = false;
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    if (pageIndex > 0 && now() - startedAt > budgetMs) break;
    const page: readonly ConfirmedSignatureInfo[] = await connection.getSignaturesForAddress(
      gate.agent,
      { limit, ...(before ? { before } : {}), ...(cursor ? { until: cursor } : {}) },
      "confirmed",
    );
    for (const item of page) {
      if (!seenSigs.has(item.signature)) {
        seenSigs.add(item.signature);
        collected.push(item);
      }
    }
    if (page.length < limit) {
      reachedCursor = true;
      break;
    }
    const oldest = page[page.length - 1];
    if (bootstrapCutoffSec !== null && typeof oldest?.blockTime === "number" && oldest.blockTime < bootstrapCutoffSec) {
      reachedCursor = true;
      break;
    }
    if (!oldest || oldest.signature === before) break;
    before = oldest.signature;
  }
  if (collected.length === 0) return { checked: 0, ignored: 0, unknown: [], ownersNotified: 0, deferred: false };

  const known = await readKnownAgentEvidence(store, gate.network);
  /* Pick one active policy per owner (`working` preferred over `paused`) for the Stop & withdraw link. */
  const activeOwners = new Map<string, string>();
  for (const entry of known.entries) {
    if (entry.status !== "working" && entry.status !== "paused") continue;
    const prev = activeOwners.get(entry.record.owner);
    if (!prev || entry.status === "working") activeOwners.set(entry.record.owner, entry.record.policy);
  }

  /* Process oldest to newest so the cursor advances monotonically and never skips an unread gap. */
  const ordered = [...collected].reverse();
  let checked = 0;
  let ignored = 0;
  let ownersNotified = 0;
  let deferred = !reachedCursor;
  let latestClean: string | null = null;
  const unknown: string[] = [];

  for (const info of ordered) {
    if (now() - startedAt > budgetMs) {
      deferred = true;
      break;
    }
    if (bootstrapCutoffSec !== null && typeof info.blockTime === "number" && info.blockTime < bootstrapCutoffSec) {
      ignored += 1;
      latestClean = info.signature;
      continue;
    }
    if (known.signatures.has(info.signature)) {
      checked += 1;
      latestClean = info.signature;
      continue;
    }
    const tx = await connection.getTransaction(info.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (!tx) {
      /* RPC could not return this transaction yet: stop advancing cursor so the next pass inspects it. */
      deferred = true;
      break;
    }
    if (!txSignedByAgent(tx, gate.agent)) {
      ignored += 1;
      latestClean = info.signature;
      continue;
    }
    const messageSha256 = txMessageSha256(tx);
    if (known.messageHashes.has(messageSha256) || (await knownByHashKey(store, gate.network, messageSha256))) {
      checked += 1;
      latestClean = info.signature;
      continue;
    }

    /* Unrecognized on-chain transaction signed by the agent key. */
    checked += 1;
    unknown.push(info.signature);
    const detectedAt = now();
    const notifiedList: string[] = [];
    const alertKey = watchdogAlertKey(gate.network, info.signature);
    const alert: WatchdogAlert = {
      v: 1,
      kind: "watchdog-alert",
      cluster: gate.network,
      agent: gate.agent.toBase58(),
      signature: info.signature,
      messageSha256,
      blockTime: info.blockTime ?? null,
      detectedAt,
      ownersNotified: [...activeOwners.keys()],
    };
    const claimed = await collection.insertIfAbsent(alertKey, alert);
    if (claimed) {
      try {
        console.error(JSON.stringify({ event: "agent.watchdog.unknown_signature", ...alert }));
      } catch {
        /* Structured log failure never stops owner notifications. */
      }
      if (deps.onAlert) await Promise.resolve(deps.onAlert(alert)).catch(() => undefined);
      await notifyOperatorTelegram(alert, env, fetchImpl);

      const deliverRows = new Set<string>();
      for (const [owner, policy] of activeOwners.entries()) {
        const settings = await driveSettingsOf(store, owner).catch(() => ({ locale: "en" as const, telegram: true, push: true }));
        const identity = `${DRIVE_TRIGGER}watchdog:${gate.network}:${info.signature}:${owner}`;
        const note = watchdogNote(owner, policy, identity, settings.locale, detectedAt);
        /* Security alert: bypass topic mutes; deliver to every enabled channel immediately. */
        const rows = await tellNote(store, note, { telegram: true, push: true }, detectedAt).catch(() => null);
        if (rows !== null) {
          notifiedList.push(owner);
          for (const id of rows) deliverRows.add(id);
        }
      }
      ownersNotified += notifiedList.length;
      if (deliverRows.size > 0) {
        const deliver =
          deps.deliver ??
          (async (rows: ReadonlySet<string>, atMs: number) => {
            const [{ deliverOutbox }, { onlyRows }] = await Promise.all([
              import("../monitoring/service.server.ts"),
              import("../assistant/watch/runtime.server.ts"),
            ]);
            await deliverOutbox(onlyRows(store, rows), atMs);
          });
        await deliver(deliverRows, detectedAt + DRIVE_HOLD_MS).catch(() => undefined);
      }
    }
    latestClean = info.signature;
  }

  /* Advance cursor ONLY when continuity back to the prior cursor was proven; never skip over an uninspected gap. */
  if (reachedCursor && latestClean) {
    const nextCursor: WatchdogCursor = {
      v: 1,
      kind: "watchdog-cursor",
      cluster: gate.network,
      agent: gate.agent.toBase58(),
      lastSignature: latestClean,
      updatedAt: now(),
    };
    await collection.set(watchdogCursorKey(gate.network), nextCursor).catch(() => undefined);
  }

  return { checked, ignored, unknown, ownersNotified, deferred };
}
