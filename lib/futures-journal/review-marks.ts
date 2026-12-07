/**
 * Which trades came from the person's list for the day. The ticket keeps a record of every entry it sent — when, which
 * market, which way, and the list for the day as it stood at that moment — on the person's own device; a trade of the
 * journal is matched to the record of its entry by market, side and time. A trade with no record (entered elsewhere),
 * or entered on a day with an empty list, carries no mark: it is in neither group, never guessed into one.
 *
 * Beside the list, the record keeps the person's own «why» and the risk they named, for the journal to show with the
 * trade later — and the agent's call the entry's plan came from, when it came from one.
 *
 * Pure.
 */

import type { Calls, ListMark, Marks } from "./review.ts";
import type { Trip, TripSide } from "./trips.ts";

export type EntryRecord = Readonly<{
  /** When the ticket's order was answered as sent, on the device's clock. */
  at: number;
  symbol: string;
  side: TripSide;
  /** The list for the day as it stood when the order went: empty — there was none. */
  list: readonly string[];
  /** The person's own reason, as typed before the entry; empty when none. */
  why: string;
  /** Where the person said the idea is wrong; null when none was named. */
  stopUsd: number | null;
  /** The dollars at risk at that stop; null without one. */
  riskUsd: number | null;
  /** The agent's call the entry's plan came from, by its number; null — the person's own entry. */
  call: number | null;
}>;

/** A trade's first fill may stand a little before the answer reached the device, and a little after (a clock's drift). */
export const MATCH_BEFORE_MS = 3 * 60_000;
export const MATCH_AFTER_MS = 60_000;
/** The records the device keeps: the newest, for this long. */
export const ENTRIES_MOST = 400;
export const ENTRIES_KEEP_MS = 120 * 86_400_000;
export const WHY_MAX = 120;

const SYMBOL = /^[A-Za-z0-9]{1,20}$/;

const cleanEntry = (value: unknown): EntryRecord | null => {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.at !== "number" || !Number.isFinite(raw.at)) return null;
  if (typeof raw.symbol !== "string" || !SYMBOL.test(raw.symbol)) return null;
  if (raw.side !== "long" && raw.side !== "short") return null;
  const list = Array.isArray(raw.list) ? raw.list.filter((one): one is string => typeof one === "string" && SYMBOL.test(one)).map((one) => one.toUpperCase()) : [];
  const number = (field: unknown): number | null => (typeof field === "number" && Number.isFinite(field) && field > 0 ? field : null);
  return {
    at: raw.at,
    symbol: raw.symbol.toUpperCase(),
    side: raw.side,
    list: [...new Set(list)].slice(0, 10),
    why: typeof raw.why === "string" ? raw.why.slice(0, WHY_MAX) : "",
    stopUsd: number(raw.stopUsd),
    riskUsd: number(raw.riskUsd),
    call: typeof raw.call === "number" && Number.isInteger(raw.call) && raw.call > 0 && raw.call < 1e9 ? raw.call : null,
  };
};

/** The records as kept: anything else is dropped, never trusted. */
export function readEntries(raw: string | null): EntryRecord[] {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.map(cleanEntry).filter((one): one is EntryRecord => one !== null) : [];
  } catch {
    return [];
  }
}

/** The records with one more: the newest `ENTRIES_MOST`, none older than `ENTRIES_KEEP_MS`. */
export function withEntry(entries: readonly EntryRecord[], entry: EntryRecord, now: number): EntryRecord[] {
  const clean = cleanEntry(entry);
  const all = clean ? [...entries, clean] : [...entries];
  return all
    .filter((one) => now - one.at <= ENTRIES_KEEP_MS)
    .sort((a, b) => a.at - b.at)
    .slice(-ENTRIES_MOST);
}

/** The record of a trade's entry: the nearest one of its market and side around its first fill. */
export function entryOf(trip: Pick<Trip, "symbol" | "side" | "openedAt">, entries: readonly EntryRecord[]): EntryRecord | null {
  const market = trip.symbol.toUpperCase();
  let found: EntryRecord | null = null;
  for (const entry of entries) {
    if (entry.symbol !== market || entry.side !== trip.side) continue;
    if (entry.at < trip.openedAt - MATCH_AFTER_MS || entry.at > trip.openedAt + MATCH_BEFORE_MS) continue;
    if (!found || Math.abs(entry.at - trip.openedAt) < Math.abs(found.at - trip.openedAt)) found = entry;
  }
  return found;
}

/** A trade's mark: from the list, off it, or none (no record, or no list that day). */
export function markOf(trip: Pick<Trip, "symbol" | "side" | "openedAt">, entries: readonly EntryRecord[]): ListMark | null {
  const entry = entryOf(trip, entries);
  if (!entry || entry.list.length === 0) return null;
  return entry.list.includes(trip.symbol.toUpperCase()) ? "list" : "off";
}

/** The marks of every trade that has one. */
export function marksOf(trips: readonly Pick<Trip, "id" | "symbol" | "side" | "openedAt">[], entries: readonly EntryRecord[]): Marks {
  const marks: Record<string, ListMark> = {};
  for (const trip of trips) {
    const mark = markOf(trip, entries);
    if (mark) marks[trip.id] = mark;
  }
  return marks;
}

/** The call a trade's entry came from, by its number; null — the person's own, or no record of it. */
export function callOf(trip: Pick<Trip, "symbol" | "side" | "openedAt">, entries: readonly EntryRecord[]): number | null {
  return entryOf(trip, entries)?.call ?? null;
}

/** The calls of every trade that came from one: the trade's id, the call's number. */
export function callsOf(trips: readonly Pick<Trip, "id" | "symbol" | "side" | "openedAt">[], entries: readonly EntryRecord[]): Calls {
  const calls: Record<string, number> = {};
  for (const trip of trips) {
    const call = callOf(trip, entries);
    if (call !== null) calls[trip.id] = call;
  }
  return calls;
}
