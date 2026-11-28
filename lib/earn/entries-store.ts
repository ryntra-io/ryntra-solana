/**
 * Where what went into each pool position is kept between reads: the database, so every instance of the
 * deployment and every device answer the same figure, and a position's history is read from the chain once.
 *
 * A row is one position (`kind`, `position`) from one `source`:
 *
 * - `chain` — the engine's own fold of the position's history (`./entries.ts`): for a DLMM Pro position the fold
 *   itself and where it was read to, so the next read only reads what landed since; for a DLMM position the entry.
 * - `device` — the entry the device that opened the position kept, written by its proven wallet only
 *   (`./entries.server.ts`, `acceptDeviceEntries`): what the chain cannot say. It never replaces the chain's row — the
 *   two are kept apart, and the answer takes the chain's first.
 *
 * The database is reached through two functions gated by the app secret
 * (`supabase/migrations/20261125120000_earn_position_entries_v1.sql`), the server's usual transport. A database that
 * is not there yet (the migration not applied), not configured or not answering leaves the store in the process's
 * memory — the same rules, lost on a restart, and the chain read again. Rows nobody asked about for a month go, once an
 * hour (`purge`, `20261125180000_earn_position_entries_purge_v2.sql`); a device's row asked about is marked so
 * (`touch`), once a day at most.
 *
 * Pure and client-safe: no clock unless given, no network but the transport handed in.
 */

import type { EntrySource, EntryStatus } from "./entries.ts";

export type EntryKind = "pro" | "dlmm";
export type EntryNetwork = "devnet" | "mainnet";

export type StoredEntry = Readonly<{
  kind: EntryKind;
  /** A DLMM Pro position's NFT, a DLMM position's account. */
  position: string;
  source: EntrySource;
  status: EntryStatus;
  /** `chain` + `pro`: `{ fold, complete }`; `chain` + `dlmm`: the entry or null; `device`: the device's entry. */
  payload: unknown;
  /** The proven wallet that wrote a `device` row; null for the chain's. */
  owner: string | null;
  /** When the row was written, ms. */
  checkedAt: number;
}>;

export type EntryStore = Readonly<{
  /** The rows of the positions asked for, both sources. Throws `EntryStoreUnavailable` where the database did not answer. */
  read(network: EntryNetwork, keys: readonly Readonly<{ kind: EntryKind; position: string }>[]): Promise<readonly StoredEntry[]>;
  /** Writes rows; a row of one source never touches the other's. */
  write(network: EntryNetwork, rows: readonly Omit<StoredEntry, "checkedAt">[]): Promise<void>;
  /**
   * Lets go of the rows not written for `days` (`ENTRIES_PURGE_RULE`); how many went, null where no database
   * answered. Absent — a store with nothing to tidy.
   */
  purge?(days: number): Promise<number | null>;
  /**
   * Marks the device's rows of these positions as asked about now, where they were last marked or written
   * `DEVICE_TOUCH_MS` ago or more: the broom keeps them. Never changes what a row says; the chain's rows are not touched —
   * their age is when the chain was last read. Absent — a store with nothing to tidy.
   */
  touch?(network: EntryNetwork, keys: readonly Readonly<{ kind: EntryKind; position: string }>[]): Promise<void>;
}>;

/*
 * ENTRIES_PURGE_RULE — the broom's rule, the database's own (`20261125180000_earn_position_entries_purge_v2.sql`) and
 * memory's alike: a row not written for `days` (never fewer than `PURGE_DAYS_LEAST`) goes — but a device's row stays
 * while its position is still looked at: the chain's row of it still written within them, or the device's row itself
 * asked about (`touch`, a DLMM position the index keeps no row of). What only the opening device could say is kept while
 * anyone still asks about the position.
 */
export const PURGE_DAYS_LEAST = 7;
/** The days a row nobody wrote again is kept: a month. */
export const ENTRIES_KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
/** A device's row is marked as asked about once a day at most. */
export const DEVICE_TOUCH_MS = DAY_MS;
const HOUR_MS = 3_600_000;
/** The broom's minute in each hour (the eighth), and how long it stands open: one pass of a cron that runs each minute. */
const PURGE_AT_MS = 7 * 60_000;
const PURGE_OPEN_MS = 60_000;

/** Whether a cron's pass at `now` (ms) is the hour's pass of the broom. */
export const entriesPurgeDue = (now: number): boolean => now % HOUR_MS >= PURGE_AT_MS && now % HOUR_MS < PURGE_AT_MS + PURGE_OPEN_MS;

export class EntryStoreUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EntryStoreUnavailable";
  }
}

/** The most rows one call reads or writes: two dozen positions of each kind, both sources. */
export const STORE_MOST = 96;

const keyOf = (network: string, kind: string, position: string, source: string) => `${network}:${kind}:${position}:${source}`;

/** The store in the process's memory, with the database's own rules; at most `most` rows, the oldest let go first. */
export function createMemoryEntryStore(clock: () => number = Date.now, most = 4_000): EntryStore {
  const rows = new Map<string, StoredEntry>();
  return {
    async read(network, keys) {
      const out: StoredEntry[] = [];
      for (const key of keys.slice(0, STORE_MOST)) {
        for (const source of ["chain", "device"] as const) {
          const row = rows.get(keyOf(network, key.kind, key.position, source));
          if (row) out.push(row);
        }
      }
      return out;
    },
    async write(network, list) {
      for (const row of list.slice(0, STORE_MOST)) {
        const key = keyOf(network, row.kind, row.position, row.source);
        rows.delete(key);
        rows.set(key, { ...row, checkedAt: clock() });
        if (rows.size > most) rows.delete(rows.keys().next().value!);
      }
    },
    async purge(days) {
      const before = clock() - Math.max(days, PURGE_DAYS_LEAST) * DAY_MS;
      let gone = 0;
      for (const [key, row] of rows) {
        if (row.checkedAt >= before) continue;
        const network = key.slice(0, key.indexOf(":"));
        const chain = rows.get(keyOf(network, row.kind, row.position, "chain"));
        if (row.source === "device" && chain && chain.checkedAt >= before) continue;
        rows.delete(key);
        gone += 1;
      }
      return gone;
    },
    async touch(network, keys) {
      for (const key of keys.slice(0, STORE_MOST)) {
        const at = keyOf(network, key.kind, key.position, "device");
        const row = rows.get(at);
        if (!row || clock() - row.checkedAt < DEVICE_TOUCH_MS) continue;
        rows.delete(at);
        rows.set(at, { ...row, checkedAt: clock() });
      }
    },
  };
}

export type EntryStoreRpc = (fn: string, args: Record<string, unknown>) => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const STATUS = new Set(["known", "changed", "unknown"]);

/** A row as `earn_entries_read` gives it, or null for anything that is not exactly one. */
export function storedOfRow(value: unknown, now: number): StoredEntry | null {
  if (!isRecord(value)) return null;
  const { kind, position, source, status, payload, owner, checkedAgo } = value;
  if ((kind !== "pro" && kind !== "dlmm") || typeof position !== "string" || (source !== "chain" && source !== "device") || typeof status !== "string" || !STATUS.has(status)) return null;
  if (owner !== null && typeof owner !== "string") return null;
  if (typeof checkedAgo !== "number" || !Number.isFinite(checkedAgo) || checkedAgo < 0) return null;
  return { kind, position, source, status: status as EntryStatus, payload: payload ?? null, owner: owner as string | null, checkedAt: now - checkedAgo };
}

/** The store in the database: one call to one `public.earn_entries_*` function per question. */
export function createSupabaseEntryStore(rpc: EntryStoreRpc, clock: () => number = Date.now): EntryStore {
  async function call(fn: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const answer = await rpc(fn, args);
    if (!answer.ok) throw new EntryStoreUnavailable(`${fn}: ${answer.error}`);
    if (!isRecord(answer.data) || answer.data.ok !== true) throw new EntryStoreUnavailable(`${fn}: ${isRecord(answer.data) ? String(answer.data.error ?? "refused") : "no answer"}`);
    return answer.data;
  }
  /* Till when the mark's function is taken to be absent here (`touch`). */
  let touchAbsentUntil = 0;
  return {
    async read(network, keys) {
      if (!keys.length) return [];
      const data = await call("earn_entries_read", { p_network: network, p_keys: keys.slice(0, STORE_MOST).map((key) => ({ kind: key.kind, position: key.position })) });
      if (!Array.isArray(data.rows)) throw new EntryStoreUnavailable("earn_entries_read: no rows");
      const now = clock();
      return data.rows.map((row) => storedOfRow(row, now)).filter((row): row is StoredEntry => row !== null);
    },
    async write(network, rows) {
      if (!rows.length) return;
      await call("earn_entries_write", {
        p_network: network,
        p_rows: rows.slice(0, STORE_MOST).map((row) => ({ kind: row.kind, position: row.position, source: row.source, status: row.status, payload: row.payload ?? null, owner: row.owner })),
      });
    },
    async purge(days) {
      const data = await call("earn_entries_purge", { p_days: Math.max(Math.trunc(days), PURGE_DAYS_LEAST) });
      return typeof data.rows === "number" && Number.isFinite(data.rows) ? data.rows : 0;
    },
    async touch(network, keys) {
      if (!keys.length || clock() < touchAbsentUntil) return;
      try {
        await call("earn_entries_touch", { p_network: network, p_keys: keys.slice(0, STORE_MOST).map((key) => ({ kind: key.kind, position: key.position })) });
      } catch (error) {
        /* A database without the function yet (its migration not applied): remembered, not asked on every answer. */
        if (error instanceof EntryStoreUnavailable && FUNCTION_ABSENT.test(error.message)) touchAbsentUntil = clock() + ABSENT_REST_MS;
        throw error;
      }
    },
  };
}

/** How PostgREST says a function is not there: its own code, or the database's words. */
const FUNCTION_ABSENT = /PGRST202|could not find the function|function .* does not exist/i;
/** A function found absent is asked again no sooner than this, in the process: an applied migration is picked up within it. */
export const ABSENT_REST_MS = 60 * 60_000;

/**
 * The database first and the process's memory behind it: a read or a write the database did not take goes to memory,
 * and the database is left alone for `restMs` — a database that is down costs a request no wait.
 */
export function createFallbackEntryStore(primary: EntryStore | null, memory: EntryStore, clock: () => number = Date.now, restMs = 30_000): EntryStore {
  let restUntil = 0;
  const live = () => primary !== null && clock() >= restUntil;
  return {
    async read(network, keys) {
      if (live()) {
        try {
          return await primary!.read(network, keys);
        } catch {
          restUntil = clock() + restMs;
        }
      }
      return memory.read(network, keys);
    },
    async write(network, rows) {
      await memory.write(network, rows);
      if (!live()) return;
      try {
        await primary!.write(network, rows);
      } catch {
        restUntil = clock() + restMs;
      }
    },
    /*
     * The database's rows are tidied where it answers; the process's memory lets go of its own besides. A broom that
     * did not go through (its function not there yet) is only that: the database's reads and writes are not rested for it.
     */
    async purge(days) {
      await memory.purge?.(days).catch(() => null);
      if (!live() || !primary!.purge) return null;
      return primary!.purge(days).catch(() => null);
    },
    /* The same for a mark: a database without its function yet is only that — not rested. */
    async touch(network, keys) {
      await memory.touch?.(network, keys).catch(() => undefined);
      if (live() && primary!.touch) await primary!.touch(network, keys).catch(() => undefined);
    },
  };
}
