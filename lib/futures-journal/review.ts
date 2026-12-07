/**
 * The day's review of a wallet's trades on Phoenix, counted by code: the trades the day closed, the share in profit, the
 * average result on the risk taken, the largest plus and minus, the fees and the funding, the time in a trade — and the
 * person's own rules broken: an entry with no stop in its first minute, and a re-entry the same way on the same market
 * right after a loss, at a larger size. The words about it are a model's (`review-text.ts`); every figure they may use is
 * one counted here.
 *
 * Beside it, the one fact from the person's own history the ticket shows before an entry (`beforeFact`): a fact, never
 * advice, and never a reason to hold a trade back.
 *
 * What the reads do not settle is not guessed: a stop the order history does not cover is «not known», never «none»; a
 * trade with no stop price has no risk, so no result on it.
 *
 * Pure: no network, no clock but the `now` given.
 */

import type { FuturesOrderRecord } from "../phoenix/history.ts";
import { dayKey, type Offset } from "./stats.ts";
import type { Trip, TripSide } from "./trips.ts";

/** A stop placed later than this after the entry is an entry without a stop in its first minute. */
export const FIRST_MINUTE_MS = 60_000;
/** A new entry this soon after a loss on the same market is «right after» it. */
export const RIGHT_AFTER_MS = 15 * 60_000;
/** The losses in a row a fact looks back from, and how soon after the last one the next entry came. */
export const STREAK_WINDOW_MS = 60 * 60_000;
/** A fact from the history is said only when it stands on at least this many trades. */
export const FACT_SAMPLE = 5;
/** How near a stop order has to stand to the trade to be its own (the journal's own slack). */
const ORDER_SLACK_MS = 60_000;

export type TripLine = Readonly<{ id: string; symbol: string; side: TripSide; netUsd: number }>;

/** A group of trades: how many, how many closed in plus, their result after fees and funding. */
export type Group = Readonly<{ trades: number; wins: number; netUsd: number }>;

/** Whether a trade came from the person's list for the day: on it, off it, or not known (no list that day, not entered here). */
export type ListMark = "list" | "off";
export type Marks = Readonly<Record<string, ListMark>>;
/** The trades whose entry came from one of the agent's calls: the trade's id, the call's number. */
export type Calls = Readonly<Record<string, number>>;

export type DayReview = Readonly<{
  /** The person's day, `YYYY-MM-DD`. */
  day: string;
  trades: number;
  wins: number;
  losses: number;
  /** In profit ÷ trades, 0–1; null with none. */
  winRate: number | null;
  netUsd: number;
  grossUsd: number;
  feesUsd: number;
  /** Positive received, negative paid. */
  fundingUsd: number;
  /** The average result over the dollars risked at the stop, of the trades whose stop price is known; null with none. */
  avgR: number | null;
  /** The trades the average result on risk stands on. */
  rTrades: number;
  /** The largest trade in plus, and the largest in minus; null when there was none. */
  best: TripLine | null;
  worst: TripLine | null;
  /** The average time from entry to the close, ms; null with no trade. */
  avgHeldMs: number | null;
  /** Entries with no stop in their first minute. */
  noStop: readonly TripLine[];
  /** Entries whose stop the reads do not settle: counted neither way. */
  stopUnknown: number;
  /** Re-entries the same way on the same market within `RIGHT_AFTER_MS` of a loss, at a larger size. */
  rightAfter: readonly TripLine[];
  /** The day's trades from the list and off it; null when no trade of the day carries a mark. */
  list: Group | null;
  off: Group | null;
  /** The day's trades from the agent's calls and the person's own; both null when none of the day came from a call. */
  fromCalls: Group | null;
  own: Group | null;
  /** A trade of the day still waits for its funding to be read: its figures are not final. */
  partial: boolean;
}>;

/** The dollars the trade put at risk at its stop: the most it held, times the distance from its entry to the stop. */
export function riskOf(trip: Pick<Trip, "side" | "peakUnits" | "entryPriceUsd" | "stopPriceUsd">): number | null {
  const entry = trip.entryPriceUsd;
  const stop = trip.stopPriceUsd;
  if (entry === null || stop === null || !(entry > 0) || !(stop > 0) || !(trip.peakUnits > 0)) return null;
  /* A stop on the wrong side of the entry is a stop that locks a gain, not one that bounds a loss: no risk is read from it. */
  if (trip.side === "long" ? stop >= entry : stop <= entry) return null;
  return trip.peakUnits * Math.abs(entry - stop);
}

/** The trade's result over its risk: +1 — it made what it risked, −1 — it lost it. Null without a risk. */
export function resultOnRisk(trip: Pick<Trip, "side" | "peakUnits" | "entryPriceUsd" | "stopPriceUsd" | "netUsd">): number | null {
  const risk = riskOf(trip);
  return risk === null || !(risk > 0) ? null : trip.netUsd / risk;
}

/**
 * Whether a stop stood within the trade's first minute: yes — one was placed with the entry or by its first minute (or
 * stood already); no — none stood, or the first came later; unknown — the reads do not reach the trade.
 */
export function firstMinuteStop(trip: Trip, orders: readonly FuturesOrderRecord[] | null): "yes" | "no" | "unknown" {
  if (trip.stop === "none") return "no";
  if (trip.stop === "unknown") return "unknown";
  const end = trip.closedAt ?? Number.POSITIVE_INFINITY;
  const stops = (orders ?? []).filter(
    (order) => order.stop && order.symbol.toUpperCase() === trip.symbol.toUpperCase() && order.placedAt !== null && order.placedAt <= end + ORDER_SLACK_MS && (order.endedAt === null || order.endedAt >= trip.openedAt - ORDER_SLACK_MS),
  );
  /* The stop came with the order (its conditional legs) or fired with nothing read of when it was placed: it stood. */
  if (stops.length === 0) return "yes";
  const first = Math.min(...stops.map((order) => order.placedAt as number));
  return first <= trip.openedAt + FIRST_MINUTE_MS ? "yes" : "no";
}

/** The size a trade went to, in dollars at its entry. */
const sizeOf = (trip: Trip): number => trip.peakUnits * (trip.entryPriceUsd ?? 0);

/**
 * The re-entries right after a loss: a trade opened the same way on the same market within `RIGHT_AFTER_MS` of the close
 * of a trade there that lost, and larger than it. Keyed by the re-entry's id, the loss before it as the value.
 */
export function rightAfterLoss(trips: readonly Trip[]): ReadonlyMap<string, Trip> {
  const found = new Map<string, Trip>();
  const closed = trips.filter((trip) => trip.closedAt !== null).sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
  for (const trip of trips) {
    const market = trip.symbol.toUpperCase();
    let before: Trip | null = null;
    for (const one of closed) {
      if (one.id === trip.id || one.symbol.toUpperCase() !== market || one.subaccount !== trip.subaccount) continue;
      if ((one.closedAt as number) > trip.openedAt) break;
      before = one;
    }
    if (!before || before.netUsd >= 0 || before.side !== trip.side) continue;
    if (trip.openedAt - (before.closedAt as number) > RIGHT_AFTER_MS) continue;
    if (sizeOf(trip) > sizeOf(before) * (1 + 1e-9)) found.set(trip.id, before);
  }
  return found;
}

const line = (trip: Trip): TripLine => ({ id: trip.id, symbol: trip.symbol, side: trip.side, netUsd: trip.netUsd });

/** The result of a set of trades as a group; null when it holds none. */
export function groupOf(trips: readonly Trip[]): Group | null {
  if (!trips.length) return null;
  return { trades: trips.length, wins: trips.filter((trip) => trip.netUsd > 0).length, netUsd: trips.reduce((sum, trip) => sum + trip.netUsd, 0) };
}

/** The trades from the list and off it, by the marks kept for them; a trade with no mark is in neither. */
export function listGroups(trips: readonly Trip[], marks: Marks): Readonly<{ list: Group | null; off: Group | null }> {
  return { list: groupOf(trips.filter((trip) => marks[trip.id] === "list")), off: groupOf(trips.filter((trip) => marks[trip.id] === "off")) };
}

/**
 * The trades from the agent's calls and the person's own — every trade not from a call, with a record or without. Both
 * null when none came from a call: there is no slice to show.
 */
export function callGroups(trips: readonly Trip[], calls: Calls): Readonly<{ fromCalls: Group | null; own: Group | null }> {
  const fromCalls = groupOf(trips.filter((trip) => calls[trip.id] !== undefined));
  return fromCalls ? { fromCalls, own: groupOf(trips.filter((trip) => calls[trip.id] === undefined)) } : { fromCalls: null, own: null };
}

export type ReviewInput = Readonly<{
  /** Every trade read — closed ones of other days too: a loss just before the day's first entry counts for it. */
  trips: readonly Trip[];
  day: string;
  offset: Offset;
  /** The order history as read, for when each stop was placed; null — not read. */
  orders: readonly FuturesOrderRecord[] | null;
  marks?: Marks;
  calls?: Calls;
}>;

/** The trades the person's day closed, oldest first. */
export function tripsOfDay(trips: readonly Trip[], day: string, offset: Offset): Trip[] {
  return trips.filter((trip) => trip.closedAt !== null && dayKey(trip.closedAt, offset) === day).sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
}

/** The day's review; null when the day closed no trade — there is nothing to review. */
export function dayReview(input: ReviewInput): DayReview | null {
  const today = tripsOfDay(input.trips, input.day, input.offset);
  if (!today.length) return null;
  let net = 0;
  let gross = 0;
  let fees = 0;
  let funding = 0;
  let wins = 0;
  let losses = 0;
  let held = 0;
  let rSum = 0;
  let rTrades = 0;
  let best: Trip | null = null;
  let worst: Trip | null = null;
  const noStop: TripLine[] = [];
  let stopUnknown = 0;
  for (const trip of today) {
    net += trip.netUsd;
    gross += trip.grossUsd;
    fees += trip.feesUsd;
    funding += trip.fundingUsd;
    if (trip.netUsd > 0) {
      wins += 1;
      if (!best || trip.netUsd > best.netUsd) best = trip;
    } else if (trip.netUsd < 0) {
      losses += 1;
      if (!worst || trip.netUsd < worst.netUsd) worst = trip;
    }
    held += (trip.closedAt as number) - trip.openedAt;
    const r = resultOnRisk(trip);
    if (r !== null) {
      rSum += r;
      rTrades += 1;
    }
    const stop = firstMinuteStop(trip, input.orders);
    if (stop === "no") noStop.push(line(trip));
    else if (stop === "unknown") stopUnknown += 1;
  }
  const after = rightAfterLoss(input.trips);
  const groups = listGroups(today, input.marks ?? {});
  const fromCall = callGroups(today, input.calls ?? {});
  return {
    day: input.day,
    trades: today.length,
    wins,
    losses,
    winRate: wins / today.length,
    netUsd: net,
    grossUsd: gross,
    feesUsd: fees,
    fundingUsd: funding,
    avgR: rTrades ? rSum / rTrades : null,
    rTrades,
    best: best ? line(best) : null,
    worst: worst ? line(worst) : null,
    avgHeldMs: held / today.length,
    noStop,
    stopUnknown,
    rightAfter: today.filter((trip) => after.has(trip.id)).map(line),
    list: groups.list,
    off: groups.off,
    fromCalls: fromCall.fromCalls,
    own: fromCall.own,
    partial: today.some((trip) => trip.fundingPartial),
  };
}

/** The person's days with a closed trade, newest first. */
export function reviewDays(trips: readonly Trip[], offset: Offset): string[] {
  const days = new Set<string>();
  for (const trip of trips) if (trip.closedAt !== null) days.add(dayKey(trip.closedAt, offset));
  return [...days].sort((a, b) => (a < b ? 1 : -1));
}

/**
 * The figures a review's words were written for, as one key: when the journal on screen counts the same day to a
 * different key — a trade closed since, funding read further — the words are no longer this day's.
 */
export function figuresKey(review: Pick<DayReview, "day" | "trades" | "wins" | "netUsd" | "feesUsd" | "fundingUsd">): string {
  const cents = (value: number) => String(Math.round(value * 100));
  return [review.day, review.trades, review.wins, cents(review.netUsd), cents(review.feesUsd), cents(review.fundingUsd)].join(":");
}

/* ------------------------------------------------------------------------------------- one fact before an entry */

/**
 * The one fact the ticket shows before an entry, from the person's own closed trades — the first that holds:
 * - `streak` — the last trades closed in a row at a loss, the last within the hour: of the entries made in the same
 *   spot before (that many losses in a row, the next entry within the hour), how many closed at a loss;
 * - `noStop` — the order on the ticket has no stop of the person's own: the trades read without a stop, and their result;
 * - `marketSide` — this market this way: how many, how many in profit, their result;
 * - `market` — this market either way.
 * Each only from `FACT_SAMPLE` trades up; else none.
 */
export type BeforeFact =
  | Readonly<{ kind: "streak"; losses: number; count: number; lost: number }>
  | Readonly<{ kind: "noStop"; trades: number; netUsd: number }>
  | Readonly<{ kind: "marketSide"; symbol: string; side: TripSide; trades: number; wins: number; netUsd: number }>
  | Readonly<{ kind: "market"; symbol: string; trades: number; wins: number; netUsd: number }>;

export type BeforeAsk = Readonly<{
  /** The person's closed trades, any order. */
  closed: readonly Trip[];
  symbol: string;
  side: TripSide | null;
  /** The order on the ticket carries a stop of the person's own. */
  ownStop: boolean;
  now: number;
}>;

/** The losses in a row the latest closed trades end on, the last one closed within `STREAK_WINDOW_MS` of `now`. */
export function lossStreak(closed: readonly Trip[], now: number): number {
  const sorted = [...closed].filter((trip) => trip.closedAt !== null).sort((a, b) => (b.closedAt as number) - (a.closedAt as number));
  if (!sorted.length || now - (sorted[0].closedAt as number) > STREAK_WINDOW_MS) return 0;
  let losses = 0;
  for (const trip of sorted) {
    if (trip.netUsd >= 0) break;
    losses += 1;
  }
  return losses;
}

/**
 * Of the entries made after `losses` losses in a row, within `STREAK_WINDOW_MS` of the last of them: how many there were
 * and how many of them closed at a loss.
 */
export function afterLosses(closed: readonly Trip[], losses: number): Readonly<{ count: number; lost: number }> {
  const sorted = [...closed].filter((trip) => trip.closedAt !== null).sort((a, b) => a.openedAt - b.openedAt);
  let count = 0;
  let lost = 0;
  for (const trip of sorted) {
    const before = sorted.filter((one) => one.id !== trip.id && (one.closedAt as number) <= trip.openedAt).sort((a, b) => (b.closedAt as number) - (a.closedAt as number));
    if (before.length < losses) continue;
    const run = before.slice(0, losses);
    if (!run.every((one) => one.netUsd < 0)) continue;
    if (trip.openedAt - (run[0].closedAt as number) > STREAK_WINDOW_MS) continue;
    count += 1;
    if (trip.netUsd < 0) lost += 1;
  }
  return { count, lost };
}

export function beforeFact(ask: BeforeAsk): BeforeFact | null {
  const closed = ask.closed.filter((trip) => trip.closedAt !== null);
  if (closed.length < FACT_SAMPLE) return null;
  const streak = Math.min(3, lossStreak(closed, ask.now));
  if (streak >= 2) {
    const seen = afterLosses(closed, streak);
    if (seen.count >= FACT_SAMPLE) return { kind: "streak", losses: streak, count: seen.count, lost: seen.lost };
  }
  if (!ask.ownStop) {
    const bare = groupOf(closed.filter((trip) => trip.stop === "none"));
    if (bare && bare.trades >= FACT_SAMPLE) return { kind: "noStop", trades: bare.trades, netUsd: bare.netUsd };
  }
  const market = ask.symbol.toUpperCase();
  const here = closed.filter((trip) => trip.symbol.toUpperCase() === market);
  if (ask.side) {
    const way = groupOf(here.filter((trip) => trip.side === ask.side));
    if (way && way.trades >= FACT_SAMPLE) return { kind: "marketSide", symbol: market, side: ask.side, ...way };
  }
  const all = groupOf(here);
  if (all && all.trades >= FACT_SAMPLE) return { kind: "market", symbol: market, ...all };
  return null;
}
