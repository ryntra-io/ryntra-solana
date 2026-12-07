/**
 * Agent key watchdog — verifies every recent confirmed transaction signed by the deployment's mandate agent key
 * against the durable signing journal (`agentSignatures`) and the agent's book (`agentMandates`).
 *
 * Why: one agent key signs across mandates, copies, pool keepers, grids, ladders, autopays, and pro-limit collectors,
 * while exit policies allow selling an entire position. If the key were ever used outside Ryntra's recorded signers,
 * detection must happen automatically without delaying stop-loss execution:
 * 1. Read recent confirmed signatures touching `gate.agent` since the persisted cursor (`w:<cluster>:cursor`),
 *    persisting a catch-up pointer (`w:<cluster>:catchup`) across passes whenever a burst exceeds one pass's page limit.
 * 2. Ignore any transaction already known in `agentSignatures` (by base58 signature or SHA-256 of the serialized
 *    message across every signer prefix) or in `agentMandates` (`trades` / `sales`).
 * 3. For any remaining signature, fetch the confirmed transaction and check whether `gate.agent` actually signed it
 *    (human SOL funding transfers and airdrops where `gate.agent` is only a recipient are ignored). Unreadable
 *    transactions (such as unsupported transaction versions or persistently missing RPC rows) record an incident and
 *    advance past the row instead of stalling the cursor indefinitely.
 * 4. If `gate.agent` signed an unrecorded transaction (or a transaction could not be read):
 *    - persist an idempotent incident record (`w:<cluster>:alert:<signature>`) with `status: "pending_operator"`,
 *    - emit a structured operator alert (log + optional operator Telegram chat),
 *    - hold owner "Stop and withdraw" notifications until explicit operator confirmation (`confirmWatchdogAlert`),
 *      rate-limited to one alert per owner per cooldown window and marked notified only after delivery completes.
 * 5. Persist a heartbeat (`w:<cluster>:heartbeat`) on every pass so silent stoppage is observable.
 *
 * Read-only on chain: holds no private key, builds no transactions, runs independently of whether the signing key is
 * configured or reachable.
 */

import { createHash } from "node:crypto";
import type { ConfirmedSignatureInfo, Connection, PublicKey, VersionedTransactionResponse } from "@solana/web3.js";

import { DRIVE_TRIGGER } from "../agent-drive/events.ts";
import { watchdogNote } from "../agent-drive/note.ts";
import { driveSettingsOf } from "../agent-drive/settings.ts";
import { DRIVE_HOLD_MS, tellNote } from "../agent-drive/tell.ts";
import type { GuardStore } from "../guard/store.ts";
import { outboxKey, outboxOf } from "../monitoring/store.ts";
import { AGENT_BOOK, readBook, type BookEntry, type OpenGate } from "./book.server.ts";
import { readSales } from "./sale.server.ts";
import type { MandateNetwork } from "./service.server.ts";

/** Maximum confirmed signatures fetched per RPC page. */
export const WATCHDOG_PAGE_LIMIT = 40;
/** Maximum backward RPC pages fetched per tick before persisting a catch-up pointer. */
export const WATCHDOG_MAX_PAGES = 5;
/** On first run with no cursor yet, inspect signatures from the last 24 hours only. */
export const WATCHDOG_BOOTSTRAP_LOOKBACK_MS = 24 * 60 * 60_000;
/** Hard wall-clock budget for one watchdog pass so it never starves the cron route. */
export const WATCHDOG_BUDGET_MS = 8_000;
/** Consecutive transient RPC misses on one signature before recording an unreadable incident and advancing. */
export const WATCHDOG_MISS_RETRY_LIMIT = 3;
/** Per-owner cooldown window: at most one confirmed watchdog notification per owner within this window. */
export const WATCHDOG_OWNER_COOLDOWN_MS = 60 * 60_000;
/** Maximum expected interval between healthy watchdog heartbeats before monitoring considers it stale. */
export const WATCHDOG_HEARTBEAT_STALE_MS = 20 * 60_000;

export const watchdogCursorKey = (cluster: MandateNetwork) => `w:${cluster}:cursor`;
export const watchdogCatchupKey = (cluster: MandateNetwork) => `w:${cluster}:catchup`;
export const watchdogMissKey = (cluster: MandateNetwork, signature: string) => `w:${cluster}:miss:${signature}`;
export const watchdogAlertKey = (cluster: MandateNetwork, signature: string) => `w:${cluster}:alert:${signature}`;
export const watchdogOwnerWindowKey = (cluster: MandateNetwork, owner: string) => `w:${cluster}:owner-window:${owner}`;
export const watchdogHeartbeatKey = (cluster: MandateNetwork) => `w:${cluster}:heartbeat`;

export type WatchdogCursor = Readonly<{
  v: 1;
  kind: "watchdog-cursor";
  cluster: MandateNetwork;
  agent: string;
  lastSignature: string;
  updatedAt: number;
}>;

export type WatchdogCatchup = Readonly<{
  v: 1;
  kind: "watchdog-catchup";
  cluster: MandateNetwork;
  agent: string;
  /** Cursor signature we are walking backwards towards, or null on initial 24h bootstrap. */
  untilSignature: string | null;
  /** Newest signature already inspected at the top of this burst; becomes `lastSignature` once `untilSignature` is reached. */
  highWaterSignature: string;
  /** Oldest signature inspected so far; the next pass queries with `before: resumeBeforeSignature`. */
  resumeBeforeSignature: string;
  updatedAt: number;
}>;

export type WatchdogMiss = Readonly<{
  v: 1;
  kind: "watchdog-miss";
  cluster: MandateNetwork;
  signature: string;
  attempts: number;
  firstSeenAt: number;
  lastSeenAt: number;
}>;

export type WatchdogOwnerWindow = Readonly<{
  v: 1;
  kind: "watchdog-owner-window";
  cluster: MandateNetwork;
  owner: string;
  lastNotifiedAt: number;
  signature: string;
}>;

export type WatchdogAlertReason = "unknown_signature" | "unreadable_transaction";
export type WatchdogAlertStatus = "pending_operator" | "notified";

export type WatchdogAlert = Readonly<{
  v: 1;
  kind: "watchdog-alert";
  cluster: MandateNetwork;
  agent: string;
  signature: string;
  messageSha256: string;
  blockTime: number | null;
  detectedAt: number;
  reason: WatchdogAlertReason;
  detail: string | null;
  status: WatchdogAlertStatus;
  activeOwnerCount: number;
  operatorNotifiedAt: number | null;
  confirmedAt: number | null;
  confirmedBy: string | null;
  notifiedAt: number | null;
  ownersNotified: readonly string[];
}>;

export type WatchdogHeartbeat = Readonly<{
  v: 1;
  kind: "watchdog-heartbeat";
  cluster: MandateNetwork;
  agent: string;
  ranAt: number;
  ok: boolean;
  checked: number;
  ignored: number;
  unknownCount: number;
  unreadableCount: number;
  deferred: boolean;
  error: string | null;
}>;

export type WatchdogReport = Readonly<{
  checked: number;
  ignored: number;
  unknown: readonly string[];
  unreadable: readonly string[];
  ownersNotified: number;
  deferred: boolean;
}>;

export type WatchdogConfirmResult =
  | Readonly<{ ok: false; code: "NOT_FOUND" | "DELIVERY_FAILED"; reason: string }>
  | Readonly<{ ok: true; alreadyNotified: boolean; ownersNotified: readonly string[]; skippedCooldown: readonly string[] }>;

type WatchdogRecord = WatchdogCursor | WatchdogCatchup | WatchdogMiss | WatchdogOwnerWindow | WatchdogAlert | WatchdogHeartbeat;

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

function errorMessageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  try {
    return JSON.stringify(cause);
  } catch {
    return "unknown error";
  }
}

/** Whether a `getTransaction` failure indicates a permanently unreadable transaction (such as Solana v1). */
export function isPermanentUnreadableTxError(cause: unknown): boolean {
  const message = errorMessageOf(cause);
  return /unsupported.*version|transaction version|version.*not.*support|maxSupportedTransactionVersion|failed to deserialize|invalid transaction|versioned/i.test(
    message,
  );
}

/** Optional operator notification via Telegram when `RYNTRA_OPERATOR_TELEGRAM_CHAT` and `TELEGRAM_BOT_TOKEN` are set. */
async function notifyOperatorTelegram(
  text: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<boolean> {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.RYNTRA_OPERATOR_TELEGRAM_CHAT?.trim();
  if (!token || !chatId) return false;
  try {
    const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function operatorAlertText(alert: WatchdogAlert): string {
  const headline =
    alert.reason === "unreadable_transaction"
      ? `[RYNTRA WATCHDOG] Unreadable ${alert.cluster} transaction touching agent key`
      : `[RYNTRA WATCHDOG] Unrecognized ${alert.cluster} transaction signed by agent key`;
  return [
    headline,
    `Agent: ${alert.agent}`,
    `Signature: ${alert.signature}`,
    ...(alert.detail ? [`Detail: ${alert.detail}`] : []),
    `Active owners: ${alert.activeOwnerCount} (held pending operator confirmation)`,
  ].join("\n");
}

/** Reads the most recent persisted watchdog heartbeat for a cluster, or null when none exists yet. */
export async function readWatchdogHeartbeat(store: GuardStore, cluster: MandateNetwork): Promise<WatchdogHeartbeat | null> {
  const row = (await store.collection<WatchdogRecord>(AGENT_BOOK).get(watchdogHeartbeatKey(cluster))) as WatchdogHeartbeat | undefined;
  return row && row.kind === "watchdog-heartbeat" ? row : null;
}

/** Whether the watchdog heartbeat is absent, unhealthy, or older than `maxAgeMs`. */
export function isWatchdogHeartbeatStale(
  heartbeat: WatchdogHeartbeat | null,
  nowMs: number = Date.now(),
  maxAgeMs: number = WATCHDOG_HEARTBEAT_STALE_MS,
): boolean {
  if (!heartbeat || !heartbeat.ok) return true;
  return nowMs - heartbeat.ranAt > maxAgeMs;
}

/** Lists all persisted watchdog alerts for a cluster, newest first. */
export async function listWatchdogAlerts(store: GuardStore, cluster: MandateNetwork): Promise<readonly WatchdogAlert[]> {
  const rows = await store.collection<WatchdogRecord>(AGENT_BOOK).valuesWithPrefix(`w:${cluster}:alert:`);
  return rows
    .filter((row): row is WatchdogAlert => Boolean(row && typeof row === "object" && row.kind === "watchdog-alert"))
    .sort((a, b) => b.detectedAt - a.detectedAt);
}

/** Persists a failed watchdog heartbeat and alerts the operator so key/RPC outages never go silent. */
export async function recordWatchdogFailure(args: Readonly<{
  gate: OpenGate;
  store: GuardStore;
  error: unknown;
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
}>): Promise<WatchdogHeartbeat> {
  const { gate, store } = args;
  const ranAt = (args.now ?? Date.now)();
  const detail = errorMessageOf(args.error).slice(0, 300);
  const heartbeat: WatchdogHeartbeat = {
    v: 1,
    kind: "watchdog-heartbeat",
    cluster: gate.network,
    agent: gate.agent.toBase58(),
    ranAt,
    ok: false,
    checked: 0,
    ignored: 0,
    unknownCount: 0,
    unreadableCount: 0,
    deferred: true,
    error: detail,
  };
  await store.collection<WatchdogRecord>(AGENT_BOOK).set(watchdogHeartbeatKey(gate.network), heartbeat).catch(() => undefined);
  try {
    console.error(JSON.stringify({ event: "agent.watchdog.pass_failed", ...heartbeat }));
  } catch {
    /* Logging failure must never escape. */
  }
  await notifyOperatorTelegram(
    [`[RYNTRA WATCHDOG] Pass failed on ${gate.network}`, `Agent: ${heartbeat.agent}`, `Error: ${detail}`].join("\n"),
    args.env ?? process.env,
    args.fetch ?? fetch,
  );
  return heartbeat;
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
  missRetryLimit?: number;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: typeof fetch;
  onAlert?: (alert: WatchdogAlert) => Promise<void> | void;
}>;

function activeOwnersOf(entries: readonly BookEntry[]): Map<string, string> {
  /* Pick one active policy per owner (`working` preferred over `paused`) for the Stop & withdraw link. */
  const activeOwners = new Map<string, string>();
  for (const entry of entries) {
    if (entry.status !== "working" && entry.status !== "paused") continue;
    const prev = activeOwners.get(entry.record.owner);
    if (!prev || entry.status === "working") activeOwners.set(entry.record.owner, entry.record.policy);
  }
  return activeOwners;
}

/**
 * Inspects recent confirmed transactions for `gate.agent`, persists operator-first incidents for any out-of-book
 * agent-signed transaction or permanently unreadable transaction, maintains a catch-up pointer across ticks on large
 * signature bursts, and writes a heartbeat on every pass.
 */
export async function runAgentWatchdog(deps: WatchdogDeps): Promise<WatchdogReport> {
  const { gate, store, connection } = deps;
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const budgetMs = deps.budgetMs ?? WATCHDOG_BUDGET_MS;
  const limit = deps.limit ?? WATCHDOG_PAGE_LIMIT;
  const maxPages = deps.maxPages ?? WATCHDOG_MAX_PAGES;
  const missRetryLimit = Math.max(1, deps.missRetryLimit ?? WATCHDOG_MISS_RETRY_LIMIT);
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetch ?? fetch;
  const agentAddress = gate.agent.toBase58();
  const collection = store.collection<WatchdogRecord>(AGENT_BOOK);

  const [cursorRow, catchupRow] = await Promise.all([
    collection.get(watchdogCursorKey(gate.network)) as Promise<WatchdogCursor | undefined>,
    collection.get(watchdogCatchupKey(gate.network)) as Promise<WatchdogCatchup | undefined>,
  ]);
  const cursor = cursorRow && cursorRow.kind === "watchdog-cursor" && cursorRow.agent === agentAddress ? cursorRow.lastSignature : null;
  let activeCatchup: WatchdogCatchup | null =
    catchupRow && catchupRow.kind === "watchdog-catchup" && catchupRow.agent === agentAddress && catchupRow.untilSignature === cursor
      ? catchupRow
      : null;
  if (catchupRow && !activeCatchup) {
    await collection.delete(watchdogCatchupKey(gate.network)).catch(() => undefined);
  }
  const bootstrapCutoffSec = cursor === null ? Math.floor((startedAt - WATCHDOG_BOOTSTRAP_LOOKBACK_MS) / 1000) : null;

  const writeHeartbeat = async (report: WatchdogReport): Promise<void> => {
    const heartbeat: WatchdogHeartbeat = {
      v: 1,
      kind: "watchdog-heartbeat",
      cluster: gate.network,
      agent: agentAddress,
      ranAt: now(),
      ok: true,
      checked: report.checked,
      ignored: report.ignored,
      unknownCount: report.unknown.length,
      unreadableCount: report.unreadable.length,
      deferred: report.deferred,
      error: null,
    };
    await collection.set(watchdogHeartbeatKey(gate.network), heartbeat).catch(() => undefined);
  };

  /* Paginate backwards newest-first from either the head or the persisted catch-up pointer toward `cursor`. */
  const collected: ConfirmedSignatureInfo[] = [];
  const seenSigs = new Set<string>();
  let before: string | undefined = activeCatchup?.resumeBeforeSignature;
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

  if (collected.length === 0) {
    if (activeCatchup && reachedCursor) {
      await collection.set(watchdogCursorKey(gate.network), {
        v: 1,
        kind: "watchdog-cursor",
        cluster: gate.network,
        agent: agentAddress,
        lastSignature: activeCatchup.highWaterSignature,
        updatedAt: now(),
      });
      await collection.delete(watchdogCatchupKey(gate.network)).catch(() => undefined);
      activeCatchup = null;
    }
    const emptyReport: WatchdogReport = {
      checked: 0,
      ignored: 0,
      unknown: [],
      unreadable: [],
      ownersNotified: 0,
      deferred: activeCatchup !== null,
    };
    await writeHeartbeat(emptyReport);
    return emptyReport;
  }

  const known = await readKnownAgentEvidence(store, gate.network);
  const activeOwners = activeOwnersOf(known.entries);

  /*
   * Normal single-pass mode walks oldest -> newest so the cursor advances monotonically from `cursor`.
   * Burst / catch-up mode walks newest -> oldest so a partial pass always inspects a contiguous suffix from
   * `highWaterSignature` down to `resumeBeforeSignature` and never re-reads already-inspected pages on the next tick.
   */
  const catchupMode = activeCatchup !== null || !reachedCursor;
  const ordered = catchupMode ? collected : [...collected].reverse();
  let checked = 0;
  let ignored = 0;
  let stoppedEarly = false;
  let firstInspected: string | null = null;
  let latestInspected: string | null = null;
  const unknown: string[] = [];
  const unreadable: string[] = [];

  const markInspected = (signature: string) => {
    if (firstInspected === null) firstInspected = signature;
    latestInspected = signature;
  };

  const recordIncident = async (
    info: ConfirmedSignatureInfo,
    reason: WatchdogAlertReason,
    messageSha256: string,
    detail: string | null,
  ): Promise<void> => {
    const detectedAt = now();
    const alertKey = watchdogAlertKey(gate.network, info.signature);
    const alert: WatchdogAlert = {
      v: 1,
      kind: "watchdog-alert",
      cluster: gate.network,
      agent: agentAddress,
      signature: info.signature,
      messageSha256,
      blockTime: info.blockTime ?? null,
      detectedAt,
      reason,
      detail,
      status: "pending_operator",
      activeOwnerCount: activeOwners.size,
      operatorNotifiedAt: null,
      confirmedAt: null,
      confirmedBy: null,
      notifiedAt: null,
      ownersNotified: [],
    };
    const claimed = await collection.insertIfAbsent(alertKey, alert);
    if (!claimed) return;
    try {
      console.error(
        JSON.stringify({
          event: reason === "unreadable_transaction" ? "agent.watchdog.unreadable_transaction" : "agent.watchdog.unknown_signature",
          ...alert,
        }),
      );
    } catch {
      /* Structured log failure never stops operator alerts. */
    }
    if (deps.onAlert) await Promise.resolve(deps.onAlert(alert)).catch(() => undefined);
    const operatorSent = await notifyOperatorTelegram(operatorAlertText(alert), env, fetchImpl);
    if (operatorSent) {
      const current = (await collection.get(alertKey).catch(() => undefined)) as WatchdogAlert | undefined;
      const base = current && current.kind === "watchdog-alert" ? current : alert;
      await collection.set(alertKey, { ...base, operatorNotifiedAt: now() }).catch(() => undefined);
    }
  };

  for (const info of ordered) {
    if (now() - startedAt > budgetMs) {
      stoppedEarly = true;
      break;
    }
    if (bootstrapCutoffSec !== null && typeof info.blockTime === "number" && info.blockTime < bootstrapCutoffSec) {
      ignored += 1;
      markInspected(info.signature);
      continue;
    }
    if (known.signatures.has(info.signature)) {
      checked += 1;
      markInspected(info.signature);
      continue;
    }

    let tx: VersionedTransactionResponse | null = null;
    let txError: unknown = null;
    try {
      tx = await connection.getTransaction(info.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    } catch (cause) {
      txError = cause;
    }

    if (!tx) {
      const missKey = watchdogMissKey(gate.network, info.signature);
      const permanent = txError !== null && isPermanentUnreadableTxError(txError);
      if (permanent) {
        await collection.delete(missKey).catch(() => undefined);
        checked += 1;
        unreadable.push(info.signature);
        await recordIncident(info, "unreadable_transaction", "", errorMessageOf(txError).slice(0, 240));
        markInspected(info.signature);
        continue;
      }
      const prevMiss = (await collection.get(missKey)) as WatchdogMiss | undefined;
      const attempts = (prevMiss && prevMiss.kind === "watchdog-miss" ? prevMiss.attempts : 0) + 1;
      if (attempts < missRetryLimit) {
        const missRecord: WatchdogMiss = {
          v: 1,
          kind: "watchdog-miss",
          cluster: gate.network,
          signature: info.signature,
          attempts,
          firstSeenAt: prevMiss && prevMiss.kind === "watchdog-miss" ? prevMiss.firstSeenAt : now(),
          lastSeenAt: now(),
        };
        await collection.set(missKey, missRecord).catch(() => undefined);
        stoppedEarly = true;
        break;
      }
      await collection.delete(missKey).catch(() => undefined);
      checked += 1;
      unreadable.push(info.signature);
      const detail = txError !== null ? errorMessageOf(txError).slice(0, 240) : `Transaction remained unreadable after ${attempts} attempts`;
      await recordIncident(info, "unreadable_transaction", "", detail);
      markInspected(info.signature);
      continue;
    }

    if (!txSignedByAgent(tx, gate.agent)) {
      ignored += 1;
      markInspected(info.signature);
      continue;
    }
    const messageSha256 = txMessageSha256(tx);
    if (known.messageHashes.has(messageSha256) || (await knownByHashKey(store, gate.network, messageSha256))) {
      checked += 1;
      markInspected(info.signature);
      continue;
    }

    /* Unrecognized on-chain transaction signed by the agent key: record incident & alert operator first. */
    checked += 1;
    unknown.push(info.signature);
    await recordIncident(info, "unknown_signature", messageSha256, null);
    markInspected(info.signature);
  }

  let deferred = !reachedCursor || stoppedEarly;
  if (!catchupMode) {
    if (reachedCursor && latestInspected) {
      const nextCursor: WatchdogCursor = {
        v: 1,
        kind: "watchdog-cursor",
        cluster: gate.network,
        agent: agentAddress,
        lastSignature: latestInspected,
        updatedAt: now(),
      };
      await collection.set(watchdogCursorKey(gate.network), nextCursor).catch(() => undefined);
    }
  } else {
    const highWater = activeCatchup ? activeCatchup.highWaterSignature : firstInspected;
    if (reachedCursor && !stoppedEarly && highWater) {
      const nextCursor: WatchdogCursor = {
        v: 1,
        kind: "watchdog-cursor",
        cluster: gate.network,
        agent: agentAddress,
        lastSignature: highWater,
        updatedAt: now(),
      };
      const savedCursor = await collection.set(watchdogCursorKey(gate.network), nextCursor).then(
        () => true,
        () => false,
      );
      if (savedCursor) {
        await collection.delete(watchdogCatchupKey(gate.network)).catch(() => undefined);
        deferred = false;
      } else {
        deferred = true;
      }
    } else if (highWater && latestInspected) {
      const nextCatchup: WatchdogCatchup = {
        v: 1,
        kind: "watchdog-catchup",
        cluster: gate.network,
        agent: agentAddress,
        untilSignature: cursor,
        highWaterSignature: highWater,
        resumeBeforeSignature: latestInspected,
        updatedAt: now(),
      };
      await collection.set(watchdogCatchupKey(gate.network), nextCatchup).catch(() => undefined);
      deferred = true;
    } else {
      deferred = true;
    }
  }

  const report: WatchdogReport = { checked, ignored, unknown, unreadable, ownersNotified: 0, deferred };
  await writeHeartbeat(report);
  return report;
}

export type ConfirmWatchdogAlertDeps = Readonly<{
  gate: OpenGate;
  store: GuardStore;
  signature: string;
  confirmedBy: string;
  now?: () => number;
  cooldownMs?: number;
  deliver?: (rows: ReadonlySet<string>, atMs: number) => Promise<void>;
}>;

/**
 * Verifies every outbox row queued for a confirmed watchdog alert reached a terminal state
 * (`sent`, `skipped_no_destination`, or `skipped_no_provider`). `deliverOutbox` catches transport errors and
 * records `pending`/`failed` rows without throwing, so checking row states prevents marking undelivered alerts
 * as `notified` or locking owners in a cooldown window.
 */
export async function assertWatchdogOutboxDelivered(store: GuardStore, rows: ReadonlySet<string>): Promise<void> {
  const undelivered: string[] = [];
  for (const id of rows) {
    const row = await outboxOf(store).get(id);
    if (!row || row.state === "pending" || row.state === "failed") {
      undelivered.push(`${id}:${row?.state ?? "missing"}${row?.lastError ? `(${row.lastError})` : ""}`);
    }
  }
  if (undelivered.length > 0) {
    throw new Error(`Watchdog alert delivery incomplete (${undelivered.length}/${rows.size}): ${undelivered.slice(0, 3).join(", ")}`);
  }
}

/**
 * Operator confirmation for a recorded watchdog incident: notifies active owners with "Stop and withdraw",
 * capped to one notification per owner per cooldown window, and persists the notified state and owner list
 * ONLY after delivery succeeds.
 */
export async function confirmWatchdogAlert(deps: ConfirmWatchdogAlertDeps): Promise<WatchdogConfirmResult> {
  const { gate, store, signature, confirmedBy } = deps;
  const now = deps.now ?? Date.now;
  const confirmedAt = now();
  const cooldownMs = Math.max(0, deps.cooldownMs ?? WATCHDOG_OWNER_COOLDOWN_MS);
  const collection = store.collection<WatchdogRecord>(AGENT_BOOK);
  const alertKey = watchdogAlertKey(gate.network, signature);
  const existing = (await collection.get(alertKey)) as WatchdogAlert | undefined;
  if (!existing || existing.kind !== "watchdog-alert" || existing.agent !== gate.agent.toBase58()) {
    return { ok: false, code: "NOT_FOUND", reason: "No watchdog alert matches this signature for the active agent." };
  }
  if (existing.status === "notified") {
    return { ok: true, alreadyNotified: true, ownersNotified: existing.ownersNotified, skippedCooldown: [] };
  }

  const entries = await readBook(store, gate.network);
  const activeOwners = activeOwnersOf(entries);
  const skippedCooldown: string[] = [];
  const queuedOwners: string[] = [];
  const deliverRows = new Set<string>();

  for (const [owner, policy] of activeOwners.entries()) {
    const windowRow = (await collection.get(watchdogOwnerWindowKey(gate.network, owner))) as WatchdogOwnerWindow | undefined;
    if (
      cooldownMs > 0 &&
      windowRow &&
      windowRow.kind === "watchdog-owner-window" &&
      confirmedAt - windowRow.lastNotifiedAt < cooldownMs
    ) {
      skippedCooldown.push(owner);
      continue;
    }
    const settings = await driveSettingsOf(store, owner).catch(() => ({ locale: "en" as const, telegram: true, push: true }));
    const identity = `${DRIVE_TRIGGER}watchdog:${gate.network}:${signature}:${owner}`;
    const note = watchdogNote(owner, policy, identity, settings.locale, confirmedAt);
    const rows = await tellNote(store, note, { telegram: true, push: true }, confirmedAt).catch(() => null);
    if (rows !== null) {
      queuedOwners.push(owner);
      for (const id of rows) deliverRows.add(id);
    } else {
      /* Retry after a prior failed delivery: recover already-queued outbox rows and reset nextAttemptAt so
         deliverOutbox attempts them immediately instead of skipping rows still inside transport backoff. */
      const existingRows = await Promise.all([
        outboxOf(store).get(outboxKey(owner, identity, "telegram")),
        outboxOf(store).get(outboxKey(owner, identity, "push")),
      ]);
      const retryAt = new Date(confirmedAt).toISOString();
      let recovered = false;
      for (const row of existingRows) {
        if (!row) continue;
        recovered = true;
        if (row.state === "pending" || row.state === "failed") {
          await outboxOf(store).set(row.id, {
            ...row,
            state: "pending",
            attempts: row.state === "failed" ? 0 : row.attempts,
            nextAttemptAt: retryAt,
            updatedAt: retryAt,
          });
          deliverRows.add(row.id);
        }
      }
      if (recovered) queuedOwners.push(owner);
    }
  }

  if (deliverRows.size > 0) {
    const deliver =
      deps.deliver ??
      (async (rows: ReadonlySet<string>, atMs: number) => {
        const [{ deliverOutbox }, { onlyRows }] = await Promise.all([
          import("../monitoring/service.server.ts"),
          import("../assistant/watch/runtime.server.ts"),
        ]);
        await deliverOutbox(onlyRows(store, rows), atMs);
        await assertWatchdogOutboxDelivered(store, rows);
      });
    try {
      await deliver(deliverRows, confirmedAt + DRIVE_HOLD_MS);
    } catch (cause) {
      return { ok: false, code: "DELIVERY_FAILED", reason: errorMessageOf(cause).slice(0, 240) };
    }
  }

  /* Record per-owner cooldown windows and mark the incident notified ONLY after delivery succeeds. */
  const notifiedAt = now();
  for (const owner of queuedOwners) {
    const win: WatchdogOwnerWindow = {
      v: 1,
      kind: "watchdog-owner-window",
      cluster: gate.network,
      owner,
      lastNotifiedAt: notifiedAt,
      signature,
    };
    await collection.set(watchdogOwnerWindowKey(gate.network, owner), win).catch(() => undefined);
  }
  const updated: WatchdogAlert = {
    ...existing,
    status: "notified",
    activeOwnerCount: activeOwners.size,
    confirmedAt,
    confirmedBy,
    notifiedAt,
    ownersNotified: queuedOwners,
  };
  await collection.set(alertKey, updated);

  return { ok: true, alreadyNotified: false, ownersNotified: queuedOwners, skippedCooldown };
}
