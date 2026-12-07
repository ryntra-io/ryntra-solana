/**
 * Durable server-side mirror of a trader's futures day list (up to 3 Phoenix markets) and per-symbol alert hysteresis.
 * Stored inside the existing `assistantWatches` GuardStore collection under `daylist:solana:mainnet:<wallet>` (no DDL).
 * Purely read-only alerts: never signs, builds, or sends any trade.
 */

import { z } from "zod";
import { isoDateTime } from "../../zod/iso-datetime.ts";

import type { GuardStore } from "../../guard/store.ts";
import { WATCHES_COLLECTION } from "./store.ts";

export const DAY_LIST_MAX = 3;
/** A day list stays watchable for up to 36 hours across timezone turns, then stops ringing until the user pins a new day. */
export const DAY_LIST_TTL_MS = 36 * 3_600_000;

const Wallet = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Iso = isoDateTime({ offset: true });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MarketSymbol = z.string().regex(/^[A-Z0-9]{1,20}$/);

export const DaySymbolStateSchema = z
  .object({
    lastFundingSign: z.union([z.literal(-1), z.literal(0), z.literal(1)]).nullable(),
    lastLevelFired: z.record(z.string().min(1).max(48), Iso),
    lastVolumeFiredAt: Iso.nullable(),
    volumeArmed: z.boolean(),
    lastFundingFlipFiredAt: Iso.nullable(),
    liquidationTiersFired: z.array(z.number().int().positive()).max(5),
  })
  .strict();
export type DaySymbolState = z.infer<typeof DaySymbolStateSchema>;

export const DayListWatchSchema = z
  .object({
    schema: z.literal("ryntra.assistant.futures-day-list"),
    version: z.number().int().min(1),
    owner: Wallet,
    day: Day,
    symbols: z.array(MarketSymbol).max(DAY_LIST_MAX),
    enabled: z.boolean(),
    channels: z.object({ telegram: z.boolean(), push: z.boolean() }).strict(),
    locale: z.enum(["en", "uk"]),
    state: z.record(MarketSymbol, DaySymbolStateSchema),
    createdAt: Iso,
    updatedAt: Iso,
  })
  .strict();
export type DayListWatchRecord = z.infer<typeof DayListWatchSchema>;

export function emptySymbolState(): DaySymbolState {
  return {
    lastFundingSign: null,
    lastLevelFired: {},
    lastVolumeFiredAt: null,
    volumeArmed: true,
    lastFundingFlipFiredAt: null,
    liquidationTiersFired: [],
  };
}

export function normalizeDaySymbols(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,20}$/.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= DAY_LIST_MAX) break;
  }
  return out;
}

/** Maximum ahead-of-UTC offset allowed for a user's local calendar day (UTC+14). */
const DAY_LIST_AHEAD_MS = 14 * 3_600_000;

/**
 * Whether a day-list record is still fresh for watching: anchored strictly to its calendar `day` so
 * internal hysteresis state updates (which bump `updatedAt`) never extend a stale day list indefinitely.
 */
export function isDayListFresh(record: Pick<DayListWatchRecord, "day">, nowMs: number): boolean {
  const dayStartMs = Date.parse(`${record.day}T00:00:00.000Z`);
  if (!Number.isFinite(dayStartMs)) return false;
  if (new Date(dayStartMs).toISOString().slice(0, 10) !== record.day) return false;
  return dayStartMs <= nowMs + DAY_LIST_AHEAD_MS && nowMs - dayStartMs <= DAY_LIST_TTL_MS;
}

const PREFIX = "daylist:solana:mainnet:";
export const dayListKey = (owner: string): string => `${PREFIX}${owner}`;

type Versioned = { version: number };
const rows = (store: GuardStore) => store.versioned<Versioned & Record<string, unknown>>(WATCHES_COLLECTION);

function parseDayList(raw: unknown): DayListWatchRecord | null {
  const parsed = DayListWatchSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function readDayListWatch(store: GuardStore, owner: string): Promise<DayListWatchRecord | null> {
  const found = parseDayList(await rows(store).get(dayListKey(owner)));
  return found && found.owner === owner ? found : null;
}

/** Every valid day-list watch across all wallets. Corrupt or unrelated rows are skipped. */
export async function listDayListWatches(store: GuardStore): Promise<DayListWatchRecord[]> {
  const found = (await rows(store).valuesWithPrefix(PREFIX)).flatMap((row) => {
    const parsed = parseDayList(row);
    return parsed ? [parsed] : [];
  });
  return found.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.owner < b.owner ? -1 : 1));
}

export async function writeDayListWatch(store: GuardStore, next: DayListWatchRecord, expected: number | null): Promise<boolean> {
  return rows(store).compareAndSet(dayListKey(next.owner), expected, DayListWatchSchema.parse(next) as Versioned & Record<string, unknown>);
}

/** Preserves existing per-symbol hysteresis state for kept symbols and drops state for removed symbols. */
export function keepSymbolState(
  previous: Readonly<Record<string, DaySymbolState>> | undefined,
  symbols: readonly string[],
): Record<string, DaySymbolState> {
  const out: Record<string, DaySymbolState> = {};
  for (const symbol of symbols) {
    out[symbol] = previous?.[symbol] ?? emptySymbolState();
  }
  return out;
}
