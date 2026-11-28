/**
 * «Monthly» for private payouts: the same list paid again every month. The months are the autopay's own
 * windows (`lib/autopay/schedule.ts`): window `k` is `[start + k·month, start + (k+1)·month)`, a month
 * is thirty days as the autopay counts it, each window holds one payout at most, and a window that passed unpaid is
 * missed — the next one never carries two.
 *
 * Why the person's wallet signs each month, not an executor: an autopay pays through a policy of the person's smart
 * account that allows one open transfer to a named address (`lib/autopay/policy.ts`); a private transfer is a proof only
 * the private balance's own keys make, and those never leave the person's browser. So the person turns «Monthly» on
 * once; each month the list stands ready on «Payouts» and is paid with one press — the wallet asks as for any payout.
 *
 * What a month is paid with is read from the person's own record (`../ledger/ledger.ts`): a payout carries the month it
 * pays (`RepeatMark`). A month whose payout is under way, stopped halfway or not known is taken — it is never offered
 * again whole, so nobody is paid twice; what did not go is the payout's own «Pay the rest».
 *
 * Pure: plain JSON in and out, no clock it is not given. Kept sealed beside the payout record (`../ledger/store.client.ts`).
 */

import { COUNT_MAX, dueAt, windowAt } from '../../autopay/schedule.ts';
import { lineOf } from './list.ts';
import type { PayoutRecord } from '../ledger/ledger.ts';

export type Repeat = Readonly<{
  v: 1;
  id: string;
  network: string;
  coin: string;
  /** The list paid each month, as lines (`lineOf`): names, addresses, amounts, coins and what for. */
  text: string;
  /** How many people and how much, for the line on screen — decimal text in the coin. */
  people: number;
  total: string;
  /** Month 0: the payout it was made from, ms. */
  startAt: number;
  /** The payout it was made from — month 0 is paid by it. */
  from: string;
  /** When the person stopped it, ms; null while it stands. */
  stopped: number | null;
}>;

/** The month a payout pays. */
export type RepeatMark = Readonly<{ id: string; window: number }>;

/** Where a monthly payout stands now. */
export type RepeatNow =
  | Readonly<{ kind: 'stopped' }>
  /** This month's payout is due: from `at`. `missed` — months that passed unpaid before it. */
  | Readonly<{ kind: 'due'; window: number; at: number; missed: number }>
  /** This month is paid (or under way): the next one opens at `next`. */
  | Readonly<{ kind: 'paid'; window: number; next: number }>
  /** Every month of the autopay's longest term is behind. */
  | Readonly<{ kind: 'ended' }>;

/** How many monthly payouts are kept; the oldest stopped ones leave first. */
export const REPEAT_KEEP = 20;

const toSeconds = (ms: number): bigint => BigInt(Math.floor(ms / 1000));
const toMs = (seconds: bigint): number => Number(seconds) * 1000;

/** The autopay's schedule for a monthly payout: from month 0, as long as the autopay's longest count. */
export function scheduleOf(repeat: Pick<Repeat, 'startAt'>) {
  return { every: 'month' as const, startAt: toSeconds(repeat.startAt), count: COUNT_MAX };
}

export function isRepeat(value: unknown): value is Repeat {
  const r = value as Repeat | null;
  return (
    !!r &&
    r.v === 1 &&
    typeof r.id === 'string' &&
    typeof r.network === 'string' &&
    typeof r.coin === 'string' &&
    typeof r.text === 'string' &&
    r.text.trim() !== '' &&
    Number.isSafeInteger(r.people) &&
    typeof r.total === 'string' &&
    Number.isSafeInteger(r.startAt) &&
    typeof r.from === 'string' &&
    (r.stopped === null || Number.isSafeInteger(r.stopped))
  );
}

export function isMark(value: unknown): value is RepeatMark {
  const m = value as RepeatMark | null;
  return !!m && typeof m.id === 'string' && Number.isSafeInteger(m.window) && m.window >= 0;
}

/**
 * «Monthly» from a payout that went: the lines that were paid, month 0 is this payout. Null when nothing of it was paid
 * (there is no list to repeat) or it already pays a month of another monthly payout.
 */
export function repeatFrom(record: PayoutRecord, id: string): Repeat | null {
  const lines = record.lines.filter((l) => l.state === 'paid');
  if (!lines.length || record.repeat) return null;
  const total = lines.reduce((sum, l) => addDecimal(sum, l.amount), '0');
  return {
    v: 1,
    id,
    network: record.network,
    coin: record.coin,
    text: lines.map((l) => lineOf({ name: l.name, to: l.to, amount: l.amount, coin: l.coin, note: l.note })).join('\n'),
    people: lines.length,
    total,
    startAt: record.at,
    from: record.id,
    stopped: null,
  };
}

/**
 * The months already taken: month 0 by the payout it was made from, and every month a payout of the record names —
 * unless every line of that payout surely did not go (then the month is still due).
 */
export function takenWindows(repeat: Repeat, records: readonly PayoutRecord[]): Set<number> {
  const out = new Set<number>([0]);
  for (const record of records) {
    if (record.repeat?.id !== repeat.id) continue;
    if (record.lines.some((l) => l.state !== 'failed')) out.add(record.repeat.window);
  }
  return out;
}

/** Where a monthly payout stands at `now` (ms). */
export function repeatNow(repeat: Repeat, records: readonly PayoutRecord[], now: number): RepeatNow {
  if (repeat.stopped !== null) return { kind: 'stopped' };
  const schedule = scheduleOf(repeat);
  const k = windowAt(schedule, toSeconds(now));
  if (k === null) return toSeconds(now) < schedule.startAt ? { kind: 'paid', window: 0, next: toMs(dueAt(schedule, 1)) } : { kind: 'ended' };
  const taken = takenWindows(repeat, records);
  if (taken.has(k)) return k + 1 >= schedule.count ? { kind: 'ended' } : { kind: 'paid', window: k, next: toMs(dueAt(schedule, k + 1)) };
  let missed = 0;
  for (let j = 1; j < k; j += 1) if (!taken.has(j)) missed += 1;
  return { kind: 'due', window: k, at: toMs(dueAt(schedule, k)), missed };
}

/**
 * Monthly payouts that stand, the one made first first — one for each payout it was made from: a second «Monthly» of
 * the same payout (two presses, two tabs) would pay the same people twice a month, so only the first counts.
 */
export function standing(repeats: readonly Repeat[]): Repeat[] {
  const from = new Set<string>();
  return repeats
    .filter((r) => r.stopped === null)
    .sort((a, b) => a.startAt - b.startAt || (a.id < b.id ? -1 : 1))
    .filter((r) => !from.has(r.from) && Boolean(from.add(r.from)));
}

/** The monthly payout whose month is due now, the oldest first; null when none is. */
export function dueNow(repeats: readonly Repeat[], records: readonly PayoutRecord[], now: number): Readonly<{ repeat: Repeat; window: number }> | null {
  for (const repeat of standing(repeats)) {
    const at = repeatNow(repeat, records, now);
    if (at.kind === 'due') return { repeat, window: at.window };
  }
  return null;
}

/** Stops a monthly payout at `at` — and any twin made of the same payout; the payouts they made stay in the record. */
export function stopRepeat(repeats: readonly Repeat[], id: string, at: number): Repeat[] {
  const from = repeats.find((r) => r.id === id)?.from;
  return repeats.map((r) => ((r.id === id || (from !== undefined && r.from === from)) && r.stopped === null ? { ...r, stopped: at } : r));
}

/** Two decimal texts added exactly. */
function addDecimal(a: string, b: string): string {
  const scale = Math.max(fraction(a), fraction(b));
  const units = (text: string) => {
    const [whole, frac = ''] = text.split('.');
    return BigInt(whole || '0') * 10n ** BigInt(scale) + BigInt((frac.padEnd(scale, '0') || '0'));
  };
  const sum = units(a) + units(b);
  const base = 10n ** BigInt(scale);
  const frac = scale ? (sum % base).toString().padStart(scale, '0').replace(/0+$/, '') : '';
  return `${sum / base}${frac ? `.${frac}` : ''}`;
}

function fraction(text: string): number {
  return text.includes('.') ? text.split('.')[1].length : 0;
}
