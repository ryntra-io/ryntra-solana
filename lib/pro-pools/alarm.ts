/**
 * The pools' store size alarm (`[pro-pools:db-size]`): one message when the store crosses its budget, one when it is
 * back under — never one each check (07.12 it wrote every minute, 113 times a day).
 *
 * - **Raised** past the budget (`TABLE_ALERT_BYTES` for every table of the pools' store, `DB_ALERT_BYTES` for the whole
 *   database); **fallen** only under nine tenths of both, so a store that stands at its budget does not flap. Between
 *   the two the state stays as it was, and nothing is stored.
 * - The state is kept where every instance sees it (`ProStore.alarm`, `public.pro_pool_alarm` of v8): whichever
 *   instance checks, the change is told once. Where the store cannot keep it yet (before v8, or it did not answer) the
 *   instance keeps it in its own memory — the first check that finds the store over its budget tells it. So before v8
 *   the message is once per instance, not once: every instance that starts cold while the store is over its budget
 *   tells it again (at most once each — no store-wide state exists to stop it without v8's table; `lib/monitor.ts`
 *   throttles per instance too). v8 makes it once.
 *
 * Pure: the caller sends the message, off its own path (the indexer never waits on Telegram).
 */

import type { ProPoolNetwork } from "./model.ts";
import type { ProStore, StoreHealth } from "./store.ts";

/** The pools' store — the raw rows, the hours, the keys counted, the orders' sides — at most. */
export const TABLE_ALERT_BYTES = 450 * 1024 * 1024;
export const DB_ALERT_BYTES = 1_200 * 1024 * 1024;
/** Fallen only under this share of both budgets. */
export const ALARM_CLEAR_SHARE = 0.9;

export const SIZE_ALARM = "db-size";

export type SizeAlarm = Readonly<{ on: boolean; message: string }>;

const mb = (bytes: number): number => Math.round(bytes / 1_048_576);

/** Past the budget (true), back under nine tenths of it (false), or in between (null: the state stays). */
export function sizeLevel(health: Pick<StoreHealth, "tableBytes" | "dbBytes">): boolean | null {
  if (health.tableBytes > TABLE_ALERT_BYTES || health.dbBytes > DB_ALERT_BYTES) return true;
  if (health.tableBytes < TABLE_ALERT_BYTES * ALARM_CLEAR_SHARE && health.dbBytes < DB_ALERT_BYTES * ALARM_CLEAR_SHARE) return false;
  return null;
}

export function sizeMessage(on: boolean, health: Pick<StoreHealth, "tableBytes" | "dbBytes">): string {
  const sizes = `store=${mb(health.tableBytes)}MB/${mb(TABLE_ALERT_BYTES)}MB db=${mb(health.dbBytes)}MB/${mb(DB_ALERT_BYTES)}MB`;
  return on ? `pro-pools store over its budget: ${sizes}` : `pro-pools store back under its budget: ${sizes}`;
}

/**
 * A size alarm with the instance's own memory for when the store keeps no state. `check` answers the message to send,
 * or null — nothing changed. Never throws.
 */
export function createSizeAlarm(): Readonly<{ check(store: Pick<ProStore, "alarm"> | null, network: ProPoolNetwork, health: StoreHealth): Promise<SizeAlarm | null> }> {
  const memory = new Map<string, boolean>();
  return {
    async check(store, network, health) {
      const on = sizeLevel(health);
      if (on === null) return null;
      const shared = store?.alarm ? await store.alarm(network, SIZE_ALARM, on).catch(() => null) : null;
      const was = memory.get(network);
      memory.set(network, on);
      const changed = shared ? shared.changed : was === undefined ? on : was !== on;
      return changed ? { on, message: sizeMessage(on, health) } : null;
    },
  };
}
