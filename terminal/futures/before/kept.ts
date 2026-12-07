import { readEntries, withEntry, type EntryRecord } from '../../../lib/futures-journal/review-marks.ts';

/**
 * What the line before an entry keeps on this device, per wallet, and never sends anywhere: the record of every entry
 * the ticket sent (when, which market, which way, the list for the day as it stood, the person's «why» and risk) — for
 * the journal to tell the trades from the list apart — and the rule for tomorrow the person took from the day's review.
 * A storage that is closed or full keeps nothing and breaks nothing.
 *
 * Pure: the storage is given.
 */

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export const entriesKey = (wallet: string): string => `ryntra.futures.entries.v1:${wallet}`;
export const ruleKey = (wallet: string): string => `ryntra.futures.rule.v1:${wallet}`;

/** The entries kept for a wallet. */
export function readEntriesOf(storage: Storage | null, wallet: string): EntryRecord[] {
  if (!storage) return [];
  try {
    return readEntries(storage.getItem(entriesKey(wallet)));
  } catch {
    return [];
  }
}

/** Keeps one more entry; the newest, for a while (`withEntry`). */
export function keepEntry(storage: Storage | null, wallet: string, entry: EntryRecord, now: number): EntryRecord[] {
  const next = withEntry(readEntriesOf(storage, wallet), entry, now);
  try {
    storage?.setItem(entriesKey(wallet), JSON.stringify(next));
  } catch {
    /* Full or closed: this entry carries no mark. */
  }
  return next;
}

/* ------------------------------------------------------------------------------------------ the rule for tomorrow */

export const RULE_MAX = 240;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export type DayRule = Readonly<{ forDay: string; text: string }>;

/** The day after a `YYYY-MM-DD` day. */
export function nextDay(day: string): string {
  const at = Date.parse(`${day}T12:00:00Z`);
  return new Date(at + 86_400_000).toISOString().slice(0, 10);
}

/** The rule kept for `today`; null — none, or one for another day. */
export function readRule(storage: Storage | null, wallet: string, today: string): DayRule | null {
  if (!storage) return null;
  try {
    const kept = JSON.parse(storage.getItem(ruleKey(wallet)) ?? 'null') as { forDay?: unknown; text?: unknown } | null;
    if (!kept || typeof kept.forDay !== 'string' || !DAY.test(kept.forDay) || typeof kept.text !== 'string' || !kept.text.trim()) return null;
    return kept.forDay === today ? { forDay: kept.forDay, text: kept.text.slice(0, RULE_MAX) } : null;
  } catch {
    return null;
  }
}

/** Keeps the rule for its day; false when the storage kept nothing. */
export function keepRule(storage: Storage | null, wallet: string, rule: DayRule): boolean {
  if (!storage || !DAY.test(rule.forDay) || !rule.text.trim()) return false;
  try {
    storage.setItem(ruleKey(wallet), JSON.stringify({ forDay: rule.forDay, text: rule.text.slice(0, RULE_MAX) }));
    return true;
  } catch {
    return false;
  }
}

/** Whether the rule kept for `forDay` is this text: the review's action then says it is in the plan already. */
export function ruleKept(storage: Storage | null, wallet: string, rule: DayRule): boolean {
  return readRule(storage, wallet, rule.forDay)?.text === rule.text;
}
