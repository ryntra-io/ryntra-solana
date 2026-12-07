import type { Trip } from '../../../lib/futures-journal/trips.ts';
import type { LabelCode } from './notes.ts';

/**
 * What the journal screen shows of the trades: the period, a trade's length, the bars its chart reads, and where it
 * leads. Pure.
 */

export type Period = '7' | '30' | '90' | 'all';
export const PERIODS: readonly Period[] = ['7', '30', '90', 'all'];

const DAY_MS = 86_400_000;

/** The trades closed in the period up to `now`. */
export function inPeriod(trips: readonly Trip[], period: Period, now: number): Trip[] {
  const from = periodStart(period, now);
  if (from === null) return [...trips];
  return trips.filter((trip) => trip.closedAt !== null && trip.closedAt >= from);
}

/** The person's offset from UTC at a moment, minutes east: the clock's own, so a day across a clock change stays that day. */
export const offsetAt = (at: number): number => -new Date(at).getTimezoneOffset();

/** The person's time zone by its name («Europe/Kyiv»), or null where the browser does not say. */
export function zoneName(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/** Where a period starts, counted back from `now`; null — the whole history. */
export function periodStart(period: Period, now: number): number | null {
  return period === 'all' ? null : now - Number(period) * DAY_MS;
}

export type Held = Readonly<{ unit: 'minutes' | 'hours' | 'days'; value: string }>;

/** A trade's length in its largest whole unit: minutes under two hours, hours under two days, else days. */
export function heldOf(trip: Pick<Trip, 'openedAt' | 'closedAt'>, now: number): Held {
  const ms = Math.max(0, (trip.closedAt ?? now) - trip.openedAt);
  if (ms < 2 * 3_600_000) return { unit: 'minutes', value: String(Math.max(1, Math.round(ms / 60_000))) };
  if (ms < 2 * DAY_MS) return { unit: 'hours', value: String(Math.round(ms / 3_600_000)) };
  return { unit: 'days', value: String(Math.round(ms / DAY_MS)) };
}

/** The bars Phoenix keeps, shortest first, with their length. */
export const BAR_LENGTHS: readonly Readonly<[string, number]>[] = [
  ['1m', 60_000],
  ['5m', 300_000],
  ['15m', 900_000],
  ['1h', 3_600_000],
  ['4h', 14_400_000],
  ['1d', DAY_MS],
];

/** A wallet address shortened for a line: four and four. */
export const shortAddress = (address: string): string => `${address.slice(0, 4)}…${address.slice(-4)}`;

/** The journal's own address, of a wallet looked at when it is not the person's. */
export function journalHref(owner: string | null): string {
  return owner ? `/futures/journal?owner=${encodeURIComponent(owner)}` : '/futures/journal';
}

/** A trade's closing fill names it on its card for X. */
export function shareKeyOf(trip: Trip): string | null {
  const last = trip.fills[trip.fills.length - 1];
  return trip.closedAt !== null && last && /^[0-9A-Za-z_-]{1,120}$/.test(last.id) ? `PERP:${last.id}` : null;
}

/** The share of a result for a bar: 0–1 of the largest result in the list. */
export function barShare(value: number, all: readonly number[]): number {
  const most = Math.max(...all.map((one) => Math.abs(one)), 0);
  return most > 0 ? Math.min(1, Math.abs(value) / most) : 0;
}

/** The word of a label's code in the journal's words. */
export function labelKey(code: LabelCode): 'labelPlan' | 'labelGood' | 'labelFomo' | 'labelEarly' | 'labelLate' | 'labelSize' {
  return code === 'plan' ? 'labelPlan' : code === 'rules' ? 'labelGood' : code === 'fomo' ? 'labelFomo' : code === 'early' ? 'labelEarly' : code === 'late' ? 'labelLate' : 'labelSize';
}

/** The word of a trade's stop state in the journal's words. */
export function stopKey(state: Trip['stop']): 'stopFired' | 'stopSet' | 'stopNone' | 'stopUnknown' {
  return state === 'fired' ? 'stopFired' : state === 'set' ? 'stopSet' : state === 'none' ? 'stopNone' : 'stopUnknown';
}
