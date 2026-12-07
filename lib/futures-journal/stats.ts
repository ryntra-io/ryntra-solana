/**
 * The journal's figures, from closed trades only: the result after fees and funding, the share of winners, what one
 * trade brings on average, the deepest fall of the running result, the days, the curve, and the cuts by market, by hour
 * and by whether a stop stood. An open position has no result yet and counts in none of them.
 *
 * Pure. A day is the person's own day: `offset` is minutes east of UTC — one figure, or the offset of each moment
 * (`(at) => -new Date(at).getTimezoneOffset()`), so a day on the other side of a clock change is still that day there.
 */

import type { StopState, Trip } from "./trips.ts";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type Summary = Readonly<{
  trades: number;
  wins: number;
  losses: number;
  /** Winners ÷ trades, 0–1; null with no trade. */
  winRate: number | null;
  netUsd: number;
  grossUsd: number;
  feesUsd: number;
  fundingUsd: number;
  /** Net ÷ trades: what one trade brought on average; null with no trade. */
  expectancyUsd: number | null;
  avgWinUsd: number | null;
  avgLossUsd: number | null;
  /** Won ÷ lost, both in dollars; null when nothing was lost or nothing was won. */
  profitFactor: number | null;
  /** The deepest fall of the running result from its high, dollars, zero or above. */
  maxDrawdownUsd: number;
  bestUsd: number | null;
  worstUsd: number | null;
}>;

export function summaryOf(trips: readonly Trip[]): Summary {
  let wins = 0;
  let losses = 0;
  let net = 0;
  let gross = 0;
  let fees = 0;
  let funding = 0;
  let won = 0;
  let lost = 0;
  let best: number | null = null;
  let worst: number | null = null;
  for (const trip of trips) {
    net += trip.netUsd;
    gross += trip.grossUsd;
    fees += trip.feesUsd;
    funding += trip.fundingUsd;
    if (trip.netUsd > 0) {
      wins += 1;
      won += trip.netUsd;
    } else if (trip.netUsd < 0) {
      losses += 1;
      lost += -trip.netUsd;
    }
    best = best === null ? trip.netUsd : Math.max(best, trip.netUsd);
    worst = worst === null ? trip.netUsd : Math.min(worst, trip.netUsd);
  }
  const count = trips.length;
  return {
    trades: count,
    wins,
    losses,
    winRate: count ? wins / count : null,
    netUsd: net,
    grossUsd: gross,
    feesUsd: fees,
    fundingUsd: funding,
    expectancyUsd: count ? net / count : null,
    avgWinUsd: wins ? won / wins : null,
    avgLossUsd: losses ? -lost / losses : null,
    profitFactor: won > 0 && lost > 0 ? won / lost : null,
    maxDrawdownUsd: drawdownOf(curveOf(trips)),
    bestUsd: best,
    worstUsd: worst,
  };
}

export type CurvePoint = Readonly<{ at: number; valueUsd: number }>;

/** The running result trade by trade, from zero before the first: one point per closed trade, by when it closed. */
export function curveOf(trips: readonly Trip[]): CurvePoint[] {
  const sorted = [...trips].filter((trip) => trip.closedAt !== null).sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
  const points: CurvePoint[] = [];
  let running = 0;
  if (sorted.length) points.push({ at: sorted[0].openedAt, valueUsd: 0 });
  for (const trip of sorted) {
    running += trip.netUsd;
    points.push({ at: trip.closedAt as number, valueUsd: running });
  }
  return points;
}

/** The deepest fall from a high of the curve — the high may be the zero it starts from. */
export function drawdownOf(curve: readonly CurvePoint[]): number {
  let peak = 0;
  let deepest = 0;
  for (const point of curve) {
    peak = Math.max(peak, point.valueUsd);
    deepest = Math.max(deepest, peak - point.valueUsd);
  }
  return deepest;
}

/** Minutes east of UTC: the same all year, or what the person's clock showed at each moment. */
export type Offset = number | ((at: number) => number);

const minutesAt = (offset: Offset, at: number): number => (typeof offset === "number" ? offset : offset(at));

/** The person's day of a moment, `YYYY-MM-DD`. */
export function dayKey(at: number, offset: Offset): string {
  return new Date(at + minutesAt(offset, at) * 60_000).toISOString().slice(0, 10);
}

export type Day = Readonly<{ day: string; netUsd: number; trades: number; wins: number }>;

/** The days with closed trades, oldest first: each day's result, by the day the trade closed. */
export function daysOf(trips: readonly Trip[], offsetMin: Offset): Day[] {
  const days = new Map<string, { netUsd: number; trades: number; wins: number }>();
  for (const trip of trips) {
    if (trip.closedAt === null) continue;
    const key = dayKey(trip.closedAt, offsetMin);
    const day = days.get(key) ?? { netUsd: 0, trades: 0, wins: 0 };
    day.netUsd += trip.netUsd;
    day.trades += 1;
    if (trip.netUsd > 0) day.wins += 1;
    days.set(key, day);
  }
  return [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, value]) => ({ day, ...value }));
}

export type MonthCell = Readonly<{ day: string; date: number; inMonth: boolean; netUsd: number | null; trades: number }>;

export type Month = Readonly<{ month: string; weeks: readonly (readonly MonthCell[])[]; netUsd: number; plus: number; minus: number }>;

/**
 * One month's calendar, Monday first: whole weeks, each cell a day with its result (null — no closed trade that day).
 * `month` is `YYYY-MM`.
 */
export function monthOf(days: readonly Day[], month: string): Month {
  const [year, number] = month.split("-").map(Number);
  const first = Date.UTC(year, number - 1, 1);
  const lead = (new Date(first).getUTCDay() + 6) % 7;
  const start = first - lead * DAY_MS;
  const byDay = new Map(days.map((day) => [day.day, day]));
  const weeks: MonthCell[][] = [];
  let net = 0;
  let plus = 0;
  let minus = 0;
  for (let at = start; ; at += 7 * DAY_MS) {
    const week: MonthCell[] = [];
    for (let i = 0; i < 7; i += 1) {
      const moment = at + i * DAY_MS;
      const key = new Date(moment).toISOString().slice(0, 10);
      const inMonth = key.slice(0, 7) === month;
      const found = inMonth ? byDay.get(key) : undefined;
      if (found) {
        net += found.netUsd;
        if (found.netUsd > 0) plus += 1;
        else if (found.netUsd < 0) minus += 1;
      }
      week.push({ day: key, date: new Date(moment).getUTCDate(), inMonth, netUsd: found ? found.netUsd : null, trades: found?.trades ?? 0 });
    }
    weeks.push(week);
    const next = new Date(at + 7 * DAY_MS).toISOString().slice(0, 7);
    if (next > month) break;
  }
  return { month, weeks, netUsd: net, plus, minus };
}

/** The month a day is in, and the month before or after it: `YYYY-MM`. */
export function monthStep(month: string, step: number): string {
  const [year, number] = month.split("-").map(Number);
  const moved = new Date(Date.UTC(year, number - 1 + step, 1));
  return moved.toISOString().slice(0, 7);
}

export type Slice = Readonly<{ key: string; trades: number; wins: number; winRate: number | null; netUsd: number }>;

function sliceOf(key: string, trips: readonly Trip[]): Slice {
  const wins = trips.filter((trip) => trip.netUsd > 0).length;
  return { key, trades: trips.length, wins, winRate: trips.length ? wins / trips.length : null, netUsd: trips.reduce((sum, trip) => sum + trip.netUsd, 0) };
}

function group(trips: readonly Trip[], keyOf: (trip: Trip) => string): Map<string, Trip[]> {
  const groups = new Map<string, Trip[]>();
  for (const trip of trips) {
    const key = keyOf(trip);
    const list = groups.get(key) ?? [];
    list.push(trip);
    groups.set(key, list);
  }
  return groups;
}

/** By market, where the money went first: the worst result on top. */
export function byMarket(trips: readonly Trip[]): Slice[] {
  return [...group(trips, (trip) => trip.symbol.toUpperCase()).entries()].map(([key, list]) => sliceOf(key, list)).sort((a, b) => a.netUsd - b.netUsd || a.key.localeCompare(b.key));
}

/** By the person's hour the trade opened, 0–23: all twenty-four, an hour without a trade empty. */
export function byHour(trips: readonly Trip[], offsetMin: Offset): Slice[] {
  const groups = group(trips, (trip) => String(Math.floor((((trip.openedAt + minutesAt(offsetMin, trip.openedAt) * 60_000) % DAY_MS) + DAY_MS) % DAY_MS / HOUR_MS)));
  return Array.from({ length: 24 }, (_, hour) => sliceOf(String(hour), groups.get(String(hour)) ?? []));
}

/** By whether a stop stood: fired, set, none, not known — each with its trades and result. */
export function byStop(trips: readonly Trip[]): Readonly<Record<StopState, Slice>> {
  const groups = group(trips, (trip) => trip.stop);
  const of = (state: StopState) => sliceOf(state, groups.get(state) ?? []);
  return { fired: of("fired"), set: of("set"), none: of("none"), unknown: of("unknown") };
}

/** The trades of one of the person's days, newest first. */
export function tradesOfDay(trips: readonly Trip[], day: string, offsetMin: Offset): Trip[] {
  return trips.filter((trip) => trip.closedAt !== null && dayKey(trip.closedAt, offsetMin) === day).sort((a, b) => (b.closedAt as number) - (a.closedAt as number));
}

/** The closed trades grouped by the person's day, newest day first, newest trade first inside it. */
export function tradesByDay(trips: readonly Trip[], offsetMin: Offset): readonly Readonly<{ day: string; netUsd: number; trips: readonly Trip[] }>[] {
  const groups = group(
    trips.filter((trip) => trip.closedAt !== null),
    (trip) => dayKey(trip.closedAt as number, offsetMin),
  );
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, list]) => ({ day, netUsd: list.reduce((sum, trip) => sum + trip.netUsd, 0), trips: [...list].sort((a, b) => (b.closedAt as number) - (a.closedAt as number)) }));
}
