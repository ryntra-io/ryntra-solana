/**
 * One minute pass of the futures day-list watch engine — evaluates ONLY markets pinned to each user's active day list
 * (`near_level`, `volume_spike`, `funding_flip`, `near_liquidation`), attaches an optional one-sentence `watch_explain`
 * context, writes idempotent inbox notes linking straight to `/futures/<SYMBOL>`, and queues Telegram & push delivery
 * through the existing monitoring outbox pipeline.
 *
 * Purely read-only monitoring: never signs, trades, or moves funds.
 */

import type { MarketMetrics } from "../../futures-brief/types.ts";
import type { GuardStore } from "../../guard/store.ts";
import { inboxKeyOf } from "../../monitoring/apply.ts";
import { inQuietHours } from "../../monitoring/quiet-hours.ts";
import { inboxOf, outboxKey, outboxOf, readPreferences, type OutboxRecord } from "../../monitoring/store.ts";
import { evaluateDayListSymbol, type DayListSignal, type OpenPositionRisk } from "./day-list-evaluate.ts";
import type { DayListExplainer } from "./day-list-explain.ts";
import {
  isDayListFresh,
  listDayListWatches,
  readDayListWatch,
  writeDayListWatch,
  type DayListWatchRecord,
  type DaySymbolState,
} from "./day-list-store.ts";
import { buildDayListInboxNote, dayListInboxId, dayListSignalWords } from "./day-list-words.ts";
import { DELIVERIES_PER_HOUR } from "./rules.ts";
import { DELIVERY_HOLD_MS } from "./run.ts";
import { claimDelivery } from "./store.ts";

const PASS_BUDGET_MS = 18_000;
const DELIVER_BUDGET_MS = 10_000;
const POSITION_CONCURRENCY = 4;

export type DayListPassDeps = Readonly<{
  store: GuardStore;
  clock: () => number;
  /** Shared Phoenix market metrics keyed by uppercase symbol (e.g. `SOL`, `JUP`), read once per pass. */
  readMarkets: () => Promise<ReadonlyMap<string, MarketMetrics> | null>;
  /** Open Phoenix positions for a single wallet, keyed by uppercase symbol; optional (null = skip liquidation check). */
  readPositions?: (owner: string) => Promise<ReadonlyMap<string, OpenPositionRisk> | null>;
  /** Optional `watch_explain` one-sentence explainer. */
  explain?: DayListExplainer | null;
  /** Immediate delivery callback for newly queued outbox rows (same pattern as `runWatchPass`). */
  deliver?: (rows: ReadonlySet<string>, atMs: number) => Promise<void>;
}>;

export type DayListPassReport = Readonly<{
  watchers: number;
  symbolsChecked: number;
  fired: number;
  delivered: number;
  capped: number;
  quiet: number;
  explained: number;
}>;

async function queueOutbox(
  store: GuardStore,
  owner: string,
  identity: string,
  inboxId: string,
  channel: "telegram" | "push",
  nowMs: number,
): Promise<string | null> {
  const at = new Date(nowMs).toISOString();
  const id = outboxKey(owner, identity, channel);
  const row: OutboxRecord = {
    id,
    owner,
    triggerId: identity,
    inboxId,
    channel,
    state: "pending",
    attempts: 0,
    nextAttemptAt: new Date(nowMs + DELIVERY_HOLD_MS).toISOString(),
    lastError: null,
    createdAt: at,
    updatedAt: at,
  };
  return (await outboxOf(store).insertIfAbsent(id, row)) ? id : null;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      while (idx < items.length) {
        const at = idx++;
        out[at] = await work(items[at]!);
      }
    }),
  );
  return out;
}

async function saveStateCas(
  store: GuardStore,
  record: DayListWatchRecord,
  updatedSymbols: Readonly<Record<string, DaySymbolState>>,
  nowMs: number,
): Promise<void> {
  let current: DayListWatchRecord | null = record;
  for (let attempt = 0; attempt < 3 && current; attempt += 1) {
    if (!current.enabled || current.day !== record.day) return;
    const mergedState: Record<string, DaySymbolState> = { ...current.state };
    for (const symbol of current.symbols) {
      if (updatedSymbols[symbol]) mergedState[symbol] = updatedSymbols[symbol]!;
    }
    const next: DayListWatchRecord = {
      ...current,
      version: current.version + 1,
      state: mergedState,
      updatedAt: new Date(nowMs).toISOString(),
    };
    if (await writeDayListWatch(store, next, current.version)) return;
    current = await readDayListWatch(store, record.owner);
  }
}

export async function runDayListWatchPass(deps: DayListPassDeps): Promise<DayListPassReport> {
  const started = deps.clock();
  const all = await listDayListWatches(deps.store);
  const active = all.filter((rec) => rec.enabled && rec.symbols.length > 0 && isDayListFresh(rec, started));
  if (active.length === 0) {
    return { watchers: 0, symbolsChecked: 0, fired: 0, delivered: 0, capped: 0, quiet: 0, explained: 0 };
  }

  const markets = await deps.readMarkets().catch(() => null);
  const nowMs = deps.clock();

  /* Read open Phoenix positions once per active owner (bounded concurrency, fail-safe so market signals still run). */
  const positionsByOwner = new Map<string, ReadonlyMap<string, OpenPositionRisk>>();
  if (deps.readPositions) {
    await mapLimited(active, POSITION_CONCURRENCY, async (rec) => {
      if (deps.clock() - started > PASS_BUDGET_MS) return;
      const map = await deps.readPositions!(rec.owner).catch(() => null);
      if (map) positionsByOwner.set(rec.owner, map);
    });
  }

  let symbolsChecked = 0;
  let fired = 0;
  let delivered = 0;
  let capped = 0;
  let quiet = 0;
  let explained = 0;
  const queued = new Set<string>();

  for (const listed of active) {
    if (deps.clock() - started > PASS_BUDGET_MS) break;
    const record = await readDayListWatch(deps.store, listed.owner);
    if (!record || !record.enabled || record.symbols.length === 0 || !isDayListFresh(record, nowMs)) continue;

    const ownerPositions = positionsByOwner.get(record.owner) ?? null;
    const triggered: DayListSignal[] = [];
    const nextStates: Record<string, DaySymbolState> = {};
    let stateChanged = false;

    for (const symbol of record.symbols) {
      const sym = symbol.trim().toUpperCase();
      symbolsChecked += 1;
      const market = markets?.get(sym) ?? null;
      /* `undefined` = positions unread (preserve hysteresis); `null` = positions read cleanly, none open (reset). */
      const position = ownerPositions === null ? undefined : (ownerPositions.get(sym) ?? null);
      if (!market && !position) {
        /* Still allow clean closure reset when positions were read cleanly and prior tiers were armed. */
        if (position === null && (record.state[symbol]?.liquidationTiersFired.length ?? 0) > 0) {
          const evalRes = evaluateDayListSymbol({
            owner: record.owner,
            day: record.day,
            symbol: sym,
            market: null,
            position: null,
            prevState: record.state[symbol],
            nowMs,
          });
          nextStates[symbol] = evalRes.nextState;
          if (evalRes.changed) stateChanged = true;
        }
        continue;
      }
      const evalRes = evaluateDayListSymbol({
        owner: record.owner,
        day: record.day,
        symbol: sym,
        market,
        position,
        prevState: record.state[symbol],
        nowMs,
      });
      nextStates[symbol] = evalRes.nextState;
      if (evalRes.changed) stateChanged = true;
      for (const sig of evalRes.signals) triggered.push(sig);
    }

    if (triggered.length > 0) {
      const prefs = await readPreferences(deps.store, record.owner);
      const telegram = prefs.telegram && record.channels.telegram;
      const push = prefs.push && record.channels.push;
      const inQuiet = inQuietHours(nowMs, prefs.quietHours);

      for (const signal of triggered) {
        const expectedInboxId = dayListInboxId(signal.identity);
        const already = await inboxOf(deps.store).get(inboxKeyOf(record.owner, expectedInboxId));
        let explainEn: string | null = null;
        let explainUk: string | null = null;
        if (!already && deps.explain && deps.clock() - started <= PASS_BUDGET_MS) {
          const baseEn = dayListSignalWords(signal, "en").reason;
          const baseUk = dayListSignalWords(signal, "uk").reason;
          const [en, uk] = await Promise.all([
            record.locale === "en" ? deps.explain({ locale: "en", signal, said: baseEn }).catch(() => null) : Promise.resolve(null),
            record.locale === "uk" ? deps.explain({ locale: "uk", signal, said: baseUk }).catch(() => null) : Promise.resolve(null),
          ]);
          explainEn = en;
          explainUk = uk;
          if (explainEn || explainUk) explained += 1;
        }

        const note =
          already ??
          buildDayListInboxNote({
            owner: record.owner,
            signal,
            locale: record.locale,
            nowMs,
            explanation: { en: explainEn, uk: explainUk },
          });
        if (!already && (await inboxOf(deps.store).insertIfAbsent(inboxKeyOf(record.owner, note.id), note))) {
          fired += 1;
        }

        const decision = await claimDelivery(deps.store, record.owner, signal.identity, nowMs, {
          channels: telegram || push,
          /* Urgent liquidation alerts (<= 5% distance) bypass quiet hours. */
          quiet: !signal.urgent && inQuiet,
          limit: DELIVERIES_PER_HOUR,
        });
        if (decision === "capped") {
          capped += 1;
          continue;
        }
        if (decision === "quiet") {
          quiet += 1;
          continue;
        }
        if (decision !== "send") continue;

        const wrote = [
          telegram ? await queueOutbox(deps.store, record.owner, signal.identity, note.id, "telegram", nowMs) : null,
          push ? await queueOutbox(deps.store, record.owner, signal.identity, note.id, "push", nowMs) : null,
        ].filter((id): id is string => id !== null);
        if (wrote.length > 0) delivered += 1;
        for (const id of wrote) queued.add(id);
      }
    }

    if (stateChanged) {
      await saveStateCas(deps.store, record, nextStates, nowMs);
    }
  }

  if (deps.deliver && queued.size > 0) {
    const left = Math.max(0, DELIVER_BUDGET_MS - Math.max(0, deps.clock() - started - PASS_BUDGET_MS));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      deps.deliver(queued, nowMs + DELIVERY_HOLD_MS).catch(() => undefined),
      new Promise((settle) => {
        timer = setTimeout(settle, Math.max(2_000, left));
      }),
    ]);
    if (timer) clearTimeout(timer);
  }

  return { watchers: active.length, symbolsChecked, fired, delivered, capped, quiet, explained };
}
