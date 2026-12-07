/**
 * The history of funding and open interest by venue: the hourly collector that writes it and the readers
 * that answer from it. The format and its ceilings are `snapshot.ts`.
 *
 * **Where it lives.** In the Guard store — the store every instance shares — under the collection `fundingHours`: a
 * ring of 168 rows, one an hour, keyed by the hour's place in the week (`slotKey`). A value in the store's one table:
 * no table of its own, no migration, and never more than the ring (at most 64 KB an hour, ≈ 10.5 MB in all).
 *
 * **Writing.** Every hour the collector reads the venue board once — at the collector's priority, so it never takes
 * a chart's call — cuts it to the hour's table and puts it in the hour's place. Only what was read this hour is kept:
 * a venue whose answer is a held one from more than an hour ago has no rows, and an hour with none is not written, so
 * the history never shows an old number as a new one. A store that refuses the write fails the job, loudly.
 *
 * **Reading.** `readFundingHistory` and `readFundingHistoryAll` read the whole ring once and keep it in this instance
 * for five minutes (the ring changes once an hour). A store that does not answer gives the ring held before, else null.
 * Reads only; nothing here signs, trades or moves money.
 */

import { storeSurvivesColdStart, type GuardStore } from "../guard/store.ts";
import { FUNDING_VENUE_IDS, type DerivativeTicker, type FundingVenue } from "./derivatives.ts";
import { readVenueBoard } from "./readers.server.ts";
import { fitHour, fundingSeries, HOUR_KEY_PREFIX, HOUR_MS, hourIndex, hourOf, parseHour, slotKey, snapshotHour, type FundingHour, type FundingSeries } from "./snapshot.ts";

export const FUNDING_HOURS_COLLECTION = "fundingHours" as const;

type Deps = Readonly<{
  /** The store of the ring; null — none. Defaults to the Guard runtime's. */
  store?: GuardStore | null;
  now?: number;
}>;

async function ringStore(given: GuardStore | null | undefined): Promise<GuardStore | null> {
  if (given !== undefined) return given;
  const { getGuardRuntime } = await import("../guard/runtime.ts");
  return getGuardRuntime().store;
}

/* ------------------------------------------------------------------ the hourly collector */

export type CollectAnswer = Readonly<{
  hour: string;
  rows: number;
  /** Rows by venue; 0 — the venue was not read this hour. */
  venues: Readonly<Record<FundingVenue, number>>;
  /** True when any part of the board was a held value. */
  stale: boolean;
  /** True when the hour was put in the ring. */
  stored: boolean;
  /** True when the ring's store outlives this instance; false — a local store (memory), or nothing stored. */
  durable: boolean;
  /** Bytes of the hour's table. */
  bytes: number;
  /** Assets left out to keep the hour inside its ceiling. */
  dropped: number;
}>;

export async function collectSnapshot(options: Deps & Readonly<{ env?: Record<string, string | undefined>; fetcher?: typeof fetch }> = {}): Promise<CollectAnswer> {
  const now = options.now ?? Date.now();
  const board = await readVenueBoard({ priority: "collect", env: options.env, fetcher: options.fetcher });
  /* Only this hour's reads: a held answer from before it is not this hour's number. */
  const fresh = {} as Record<FundingVenue, readonly DerivativeTicker[] | null>;
  for (const venue of FUNDING_VENUE_IDS) {
    const readAt = board.times[venue];
    fresh[venue] = readAt !== null && now - readAt <= HOUR_MS ? board.venues[venue] : null;
  }
  const cut = fitHour(snapshotHour(fresh, now));
  const rows = cut.hour.rows;
  const venues = Object.fromEntries(FUNDING_VENUE_IDS.map((venue, index) => [venue, rows.filter((row) => row[0] === index).length])) as Record<FundingVenue, number>;
  const base = { hour: hourOf(now), rows: rows.length, venues, stale: board.stale, bytes: cut.bytes, dropped: cut.dropped };
  if (rows.length === 0) return { ...base, stored: false, durable: false };
  const store = await ringStore(options.store);
  if (!store) return { ...base, stored: false, durable: false };
  await store.collection<FundingHour>(FUNDING_HOURS_COLLECTION).set(slotKey(cut.hour.hour), cut.hour);
  held = null;
  return { ...base, stored: true, durable: storeSurvivesColdStart(store) };
}

/* ------------------------------------------------------------------ the readers */

const RING_TTL_MS = 5 * 60_000;

/* The ring as this instance last read it, and the read of it now running. */
let held: { at: number; store: GuardStore; hours: readonly FundingHour[] } | null = null;
let loading: Promise<readonly FundingHour[] | null> | null = null;

async function readRing(deps: Deps): Promise<readonly FundingHour[] | null> {
  const now = deps.now ?? Date.now();
  let store: GuardStore | null;
  try {
    store = await ringStore(deps.store);
  } catch {
    return held?.hours ?? null;
  }
  if (!store) return null;
  if (held && held.store === store && Math.abs(now - held.at) < RING_TTL_MS) return held.hours;
  if (!loading) {
    const from = store;
    loading = (async () => {
      try {
        const values = await from.collection<unknown>(FUNDING_HOURS_COLLECTION).valuesWithPrefix(HOUR_KEY_PREFIX);
        const hours = values.map(parseHour).filter((hour): hour is FundingHour => hour !== null);
        held = { at: now, store: from, hours };
        return hours;
      } catch {
        /* The store did not answer: the ring held before, however old, else nothing. */
        return held && held.store === from ? held.hours : null;
      } finally {
        loading = null;
      }
    })();
  }
  return loading;
}

export type FundingHistory = Readonly<{
  /** The asset (`assetKey`: `coin:bitcoin`, `rwa:apple`). */
  asset: string;
  /** One series per venue and symbol; empty when the ring holds nothing of the asset yet. */
  series: readonly FundingSeries[];
  /** The first and the last hour the asset has a point for, ms; null when it has none. */
  from: number | null;
  to: number | null;
  /** For the attribution line («Data by CoinGecko API»). */
  source: "coingecko";
}>;

function historyOf(asset: string, series: readonly FundingSeries[]): FundingHistory {
  let from: number | null = null;
  let to: number | null = null;
  for (const one of series) {
    for (const point of one.points) {
      if (from === null || point.at < from) from = point.at;
      if (to === null || point.at > to) to = point.at;
    }
  }
  return { asset, series, from, to, source: "coingecko" };
}

/**
 * The last week of funding and open interest of one asset on every compared venue, an hour a point — `asset` as
 * `assetKey` makes it (`coin:bitcoin`, `rwa:apple`). Null when the history cannot be read; never throws.
 */
export async function readFundingHistory(asset: string, deps: Deps = {}): Promise<FundingHistory | null> {
  const hours = await readRing(deps);
  if (!hours) return null;
  return historyOf(asset, fundingSeries(hours, hourIndex(deps.now ?? Date.now())).get(asset) ?? []);
}

/** The same for every asset Phoenix lists, by asset — a screener's one read. Null when the history cannot be read. */
export async function readFundingHistoryAll(deps: Deps = {}): Promise<ReadonlyMap<string, FundingHistory> | null> {
  const hours = await readRing(deps);
  if (!hours) return null;
  const out = new Map<string, FundingHistory>();
  for (const [asset, series] of fundingSeries(hours, hourIndex(deps.now ?? Date.now()))) out.set(asset, historyOf(asset, series));
  return out;
}

/** Test seam. */
export function resetFundingHistory(): void {
  held = null;
  loading = null;
}
