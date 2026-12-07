/**
 * Server pass for per-wallet Dozor monitoring:
 * - Batches unique watched mints ONCE per pass across all wallets;
 * - Isolates per-wallet errors so one bad wallet never aborts urgent deliveries for others;
 * - Uses durable `claimDelivery` so crash recovery between inbox insert and outbox insert never drops alerts;
 * - Respects `DOZOR_PASS_BUDGET_MS` before delivering queued outbox rows.
 */

import type { MarketMetrics } from "../../futures-brief/types.ts";
import type { GuardStore } from "../../guard/store.ts";
import { inboxKeyOf } from "../../monitoring/apply.ts";
import { inQuietHours } from "../../monitoring/quiet-hours.ts";
import { inboxOf, outboxKey, outboxOf, readPreferences, type InboxRecord, type OutboxRecord } from "../../monitoring/store.ts";
import type { PariView } from "../../predictions/pm-amm/bet/view.ts";
import { evaluateDozor, type DozorCoinSnapshot } from "./dozor-evaluate.ts";
import type { DozorPerpPosition } from "./dozor-phoenix.ts";
import { listAllDozorRecords, readDozorRecord, writeDozorRecord, type DozorRecord } from "./dozor-store.ts";
import { dozorInboxId, dozorMonitorId } from "./dozor-words.ts";
import { claimDelivery } from "./store.ts";

export const DOZOR_DELIVERY_HOLD_MS = 30_000;
export const DOZOR_CONCURRENCY = 4;
export const DOZOR_HOURLY_CAP = 20;
export const DOZOR_PASS_BUDGET_MS = 35_000;

export type DozorPassDeps = Readonly<{
  store: GuardStore;
  clock?: () => number;
  readMarkets: () => Promise<ReadonlyMap<string, MarketMetrics> | null>;
  readPositions: (owner: string) => Promise<ReadonlyMap<string, DozorPerpPosition> | null>;
  readPariMine: (owner: string) => Promise<readonly PariView[] | null>;
  /** Batched reader for all unique watched mints in this pass (or null on upstream failure). */
  readCoins: (mints: readonly string[]) => Promise<ReadonlyMap<string, DozorCoinSnapshot> | null>;
  deliver?: (rows: ReadonlySet<string>, atMs: number) => Promise<void>;
  concurrency?: number;
  budgetMs?: number;
}>;

export type DozorPassReport = Readonly<{
  watchers: number;
  fired: number;
  delivered: number;
  quiet: number;
  capped: number;
}>;

async function queueOutbox(
  store: GuardStore,
  owner: string,
  triggerId: string,
  inboxId: string,
  channel: "telegram" | "push",
  nowMs: number,
  queued: Set<string>,
): Promise<boolean> {
  const at = new Date(nowMs).toISOString();
  const id = outboxKey(owner, triggerId, channel);
  const row: OutboxRecord = {
    id,
    owner,
    triggerId,
    inboxId,
    channel,
    state: "pending",
    attempts: 0,
    nextAttemptAt: new Date(nowMs + DOZOR_DELIVERY_HOLD_MS).toISOString(),
    lastError: null,
    createdAt: at,
    updatedAt: at,
  };
  const inserted = await outboxOf(store).insertIfAbsent(id, row);
  if (inserted) queued.add(id);
  return inserted;
}

async function saveStateCas(store: GuardStore, initial: DozorRecord, nextState: DozorRecord["state"], nowIso: string): Promise<void> {
  if (JSON.stringify(initial.state) === JSON.stringify(nextState)) return;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const current = attempt === 0 ? initial : await readDozorRecord(store, initial.owner);
    if (!current) return;
    const next: DozorRecord = {
      ...current,
      version: current.version + 1,
      state: nextState,
      updatedAt: nowIso,
    };
    if (await writeDozorRecord(store, next, current.version)) return;
  }
}

export async function runDozorPass(deps: DozorPassDeps): Promise<DozorPassReport> {
  const clock = deps.clock ?? Date.now;
  const startedMs = Date.now();
  const budgetMs = deps.budgetMs ?? DOZOR_PASS_BUDGET_MS;
  const nowMs = clock();
  const nowIso = new Date(nowMs).toISOString();

  const records = (await listAllDozorRecords(deps.store)).filter((r) => r.enabled);
  if (records.length === 0) {
    return { watchers: 0, fired: 0, delivered: 0, quiet: 0, capped: 0 };
  }

  const anyPerps = records.some((r) => r.perps.enabled);
  const uniqueMints = [...new Set(records.filter((r) => r.coins.enabled).flatMap((r) => r.coins.watchedMints))];

  const [marketsBySymbol, coinMap] = await Promise.all([
    anyPerps ? deps.readMarkets().catch(() => null) : Promise.resolve(null),
    uniqueMints.length > 0 ? deps.readCoins(uniqueMints).catch(() => null) : Promise.resolve(new Map<string, DozorCoinSnapshot>()),
  ]);

  const tally = { watchers: records.length, fired: 0, delivered: 0, quiet: 0, capped: 0 };
  const queued = new Set<string>();
  const limit = Math.max(1, deps.concurrency ?? DOZOR_CONCURRENCY);
  let cursor = 0;

  const worker = async () => {
    while (cursor < records.length) {
      if (Date.now() - startedMs > budgetMs) break;
      const record = records[cursor++]!;
      try {
        const [positions, pariMine] = await Promise.all([
          record.perps.enabled ? deps.readPositions(record.owner).catch(() => null) : Promise.resolve(null),
          record.predictions.enabled ? deps.readPariMine(record.owner).catch(() => null) : Promise.resolve(null),
        ]);

        const walletCoins: DozorCoinSnapshot[] | null =
          !record.coins.enabled || record.coins.watchedMints.length === 0
            ? null
            : coinMap === null
              ? null
              : record.coins.watchedMints
                  .map((mint) => coinMap.get(mint))
                  .filter((c): c is DozorCoinSnapshot => c !== undefined);

        const { events, nextState } = evaluateDozor({
          config: record,
          nowMs,
          positions,
          marketsBySymbol,
          pariMine,
          coins: walletCoins,
        });

        if (events.length > 0) {
          const prefs = await readPreferences(deps.store, record.owner);
          const quietNow = inQuietHours(nowMs, prefs.quietHours);
          for (const ev of events) {
            const inboxId = dozorInboxId(record.owner, ev.triggerId);
            const localized = ev.text[record.locale];
            const note: InboxRecord = {
              id: inboxId,
              owner: record.owner,
              monitorId: dozorMonitorId(record.owner, ev.scope),
              triggerId: ev.triggerId,
              title: localized.title,
              reason: localized.reason,
              context: ev.context,
              href: ev.href,
              cta: ev.cta[record.locale],
              paper: false,
              unread: true,
              createdAt: nowIso,
              locale: record.locale,
              text: ev.text,
            };
            const inserted = await inboxOf(deps.store).insertIfAbsent(inboxKeyOf(record.owner, inboxId), note);
            if (inserted) tally.fired += 1;

            const wantsTg = prefs.telegram && record.channels.telegram;
            const wantsPush = prefs.push && record.channels.push;
            const decision = await claimDelivery(deps.store, record.owner, ev.triggerId, nowMs, {
              channels: wantsTg || wantsPush,
              quiet: quietNow && !ev.urgent,
              limit: ev.urgent ? Number.MAX_SAFE_INTEGER : DOZOR_HOURLY_CAP,
            }).catch(() => "none" as const);

            if (decision === "quiet") {
              if (inserted) tally.quiet += 1;
              continue;
            }
            if (decision === "capped") {
              if (inserted) tally.capped += 1;
              continue;
            }
            if (decision !== "send") continue;

            let sentAny = false;
            if (wantsTg && (await queueOutbox(deps.store, record.owner, ev.triggerId, inboxId, "telegram", nowMs, queued))) {
              sentAny = true;
            }
            if (wantsPush && (await queueOutbox(deps.store, record.owner, ev.triggerId, inboxId, "push", nowMs, queued))) {
              sentAny = true;
            }
            if (sentAny) tally.delivered += 1;
          }
        }

        await saveStateCas(deps.store, record, nextState, nowIso).catch(() => undefined);
      } catch {
        /* Isolate per-wallet failures so other wallets' urgent alerts still deliver. */
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, records.length) }, worker));

  if (deps.deliver && queued.size > 0) {
    await deps.deliver(queued, nowMs + DOZOR_DELIVERY_HOLD_MS).catch(() => undefined);
  }

  return tally;
}
