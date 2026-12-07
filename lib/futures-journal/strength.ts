/**
 * The trader's strong side and leaks on Phoenix — slices of closed trades by side, hold duration, day of the week,
 * market, stop state, origin/note labels, and market × side (and market × side × hold) pairs.
 *
 * Every slice is counted from the same closed trades as `summaryOf` (`stats.ts`). A partition (side, hold, weekday,
 * market × side) puts every closed trade into one bucket, so its trade counts, winners and net dollars add up to the
 * journal's summary. A slice is shown as a finding only when it holds at least `STRENGTH_MIN_TRADES` trades; fewer
 * trades say «too few trades yet», never a conclusion, and nothing here tells the person what to trade next — it is a
 * mirror of their own fills.
 *
 * Pure: no network, no clock, no screen imports.
 */

import { resultOnRisk, type Calls, type Marks } from "./review.ts";
import type { Offset } from "./stats.ts";
import type { StopState, Trip, TripSide } from "./trips.ts";

const DAY_MS = 86_400_000;
const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Minimum closed trades in a slice before it may be shown or ranked. */
export const STRENGTH_MIN_TRADES = 5;

export type HoldBucket = "under5m" | "5mTo30m" | "30mTo4h" | "over4h";
export const HOLD_BUCKETS: readonly HoldBucket[] = ["under5m", "5mTo30m", "30mTo4h", "over4h"];

/** Monday is 0, Sunday is 6 — the same week order as `monthOf` in `stats.ts`. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** Origin marks from the ticket/calls plus the person's own note tags kept on the device. */
export type NoteTagCode = "plan" | "rules" | "fomo" | "early" | "late" | "size";
export const NOTE_TAG_CODES: readonly NoteTagCode[] = ["plan", "rules", "fomo", "early", "late", "size"];

export type LabelSliceKey = "fromCall" | "list" | "off" | `tag:${NoteTagCode}`;

export type SliceTarget =
  | Readonly<{ kind: "side"; side: TripSide }>
  | Readonly<{ kind: "hold"; hold: HoldBucket }>
  | Readonly<{ kind: "weekday"; weekday: Weekday }>
  | Readonly<{ kind: "market"; symbol: string }>
  | Readonly<{ kind: "stop"; stop: StopState }>
  | Readonly<{ kind: "label"; label: LabelSliceKey }>
  | Readonly<{ kind: "marketSide"; symbol: string; side: TripSide }>
  | Readonly<{ kind: "marketSideHold"; symbol: string; side: TripSide; hold: HoldBucket }>;

export type StrengthSlice = Readonly<{
  id: string;
  target: SliceTarget;
  trades: number;
  wins: number;
  losses: number;
  /** Winners ÷ trades, 0–1; null with no trade. */
  winRate: number | null;
  netUsd: number;
  /** Net ÷ trades; null with no trade. */
  expectancyUsd: number | null;
  /** Mean return on notional across trades with a notional, per cent; null with none. */
  avgReturnPct: number | null;
  /** Mean result on risk across trades with a known risk, shown only when `rTrades >= STRENGTH_MIN_TRADES`. */
  avgR: number | null;
  rTrades: number;
  /** Won ÷ lost in dollars; null when either side is zero. */
  profitFactor: number | null;
  /** At least `STRENGTH_MIN_TRADES` closed trades stand in this slice. */
  eligible: boolean;
  /** Closed trade ids belonging to this slice, in chronological close order. */
  tripIds: readonly string[];
}>;

export type NoteLabelsLike = Readonly<Record<string, Readonly<{ labels?: readonly string[] }>>>;
export type PlannedRisks = Readonly<Record<string, number>>;

export type StrengthInput = Readonly<{
  offset: Offset;
  marks?: Marks;
  calls?: Calls;
  notes?: NoteLabelsLike;
  /** Optional planned dollar risk per trade id when Phoenix's order history has no stop price on the trade. */
  risks?: PlannedRisks;
}>;

export type StrengthReport = Readonly<{
  totalTrades: number;
  /** At least `STRENGTH_MIN_TRADES` closed trades in the period. */
  enough: boolean;
  /** Strongest eligible slice with a positive average; null when none qualifies. */
  best: StrengthSlice | null;
  /** Deepest eligible slice with a negative average; null when none qualifies. */
  worst: StrengthSlice | null;
  sides: readonly StrengthSlice[];
  holds: readonly StrengthSlice[];
  weekdays: readonly StrengthSlice[];
  labels: readonly StrengthSlice[];
  markets: readonly StrengthSlice[];
  stops: readonly StrengthSlice[];
  marketSides: readonly StrengthSlice[];
  all: readonly StrengthSlice[];
}>;

const minutesAt = (offset: Offset, at: number): number => (typeof offset === "number" ? offset : offset(at));

/** Only closed trades carry a settled result, matching `summaryOf` in `stats.ts`. */
export function closedTrips(trips: readonly Trip[]): Trip[] {
  return trips.filter((trip) => trip.closedAt !== null).sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
}

/** Which hold-duration bucket a closed trade belongs to: ≤ 5m, 5–30m, 30m–4h, > 4h. */
export function holdBucketOf(trip: Pick<Trip, "openedAt" | "closedAt">): HoldBucket {
  const heldMs = Math.max(0, (trip.closedAt ?? trip.openedAt) - trip.openedAt);
  if (heldMs <= 5 * MIN_MS) return "under5m";
  if (heldMs <= 30 * MIN_MS) return "5mTo30m";
  if (heldMs <= 4 * HOUR_MS) return "30mTo4h";
  return "over4h";
}

/** Monday-first weekday (0 = Mon … 6 = Sun) in the person's own time zone at `at`. */
export function weekdayOf(at: number, offset: Offset): Weekday {
  const shifted = at + minutesAt(offset, at) * MIN_MS;
  return (((new Date(shifted).getUTCDay() + 6) % 7) + 7) % 7 as Weekday;
}

/** Result on risk for one trade: Phoenix's stop risk first, else a positive planned risk kept on the device. */
export function tradeR(trip: Trip, risks?: PlannedRisks): number | null {
  const fromStop = resultOnRisk(trip);
  if (fromStop !== null) return fromStop;
  const planned = risks?.[trip.id];
  if (typeof planned === "number" && Number.isFinite(planned) && planned > 0) return trip.netUsd / planned;
  return null;
}

function buildSlice(id: string, target: SliceTarget, list: readonly Trip[], risks?: PlannedRisks): StrengthSlice {
  let wins = 0;
  let losses = 0;
  let net = 0;
  let won = 0;
  let lost = 0;
  let returnSum = 0;
  let returnCount = 0;
  let rSum = 0;
  let rTrades = 0;
  for (const trip of list) {
    net += trip.netUsd;
    if (trip.netUsd > 0) {
      wins += 1;
      won += trip.netUsd;
    } else if (trip.netUsd < 0) {
      losses += 1;
      lost += -trip.netUsd;
    }
    if (trip.returnPct !== null && Number.isFinite(trip.returnPct)) {
      returnSum += trip.returnPct;
      returnCount += 1;
    }
    const r = tradeR(trip, risks);
    if (r !== null && Number.isFinite(r)) {
      rSum += r;
      rTrades += 1;
    }
  }
  const trades = list.length;
  return {
    id,
    target,
    trades,
    wins,
    losses,
    winRate: trades > 0 ? wins / trades : null,
    netUsd: net,
    expectancyUsd: trades > 0 ? net / trades : null,
    avgReturnPct: returnCount > 0 ? returnSum / returnCount : null,
    avgR: rTrades >= STRENGTH_MIN_TRADES ? rSum / rTrades : null,
    rTrades,
    profitFactor: won > 0 && lost > 0 ? won / lost : null,
    eligible: trades >= STRENGTH_MIN_TRADES,
    tripIds: list.map((trip) => trip.id),
  };
}

function groupBy<K extends string | number>(trips: readonly Trip[], keyOf: (trip: Trip) => K): Map<K, Trip[]> {
  const map = new Map<K, Trip[]>();
  for (const trip of trips) {
    const key = keyOf(trip);
    const bucket = map.get(key);
    if (bucket) bucket.push(trip);
    else map.set(key, [trip]);
  }
  return map;
}

/** Long vs Short across closed trades. Partition: long + short === summary. */
export function bySide(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => trip.side);
  const sides: readonly TripSide[] = ["long", "short"];
  return sides.map((side) => buildSlice(`side:${side}`, { kind: "side", side }, grouped.get(side) ?? [], risks));
}

/** Hold duration buckets across closed trades. Partition: 4 buckets === summary. */
export function byHold(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, holdBucketOf);
  return HOLD_BUCKETS.map((hold) => buildSlice(`hold:${hold}`, { kind: "hold", hold }, grouped.get(hold) ?? [], risks));
}

/** Weekday (Monday 0 … Sunday 6, by close day in the person's zone, matching Calendar). Partition: 7 days === summary. */
export function byWeekday(trips: readonly Trip[], offset: Offset, risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => weekdayOf(trip.closedAt as number, offset));
  return WEEKDAYS.map((weekday) => buildSlice(`weekday:${weekday}`, { kind: "weekday", weekday }, grouped.get(weekday) ?? [], risks));
}

/** Markets across closed trades, strongest net result first. Partition: all markets === summary. */
export function byMarketStrength(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => trip.symbol.toUpperCase());
  return [...grouped.entries()]
    .map(([symbol, list]) => buildSlice(`market:${symbol}`, { kind: "market", symbol }, list, risks))
    .sort((a, b) => b.netUsd - a.netUsd || a.id.localeCompare(b.id));
}

/** Stop states across closed trades. Partition: 4 stop states === summary. */
export function byStopStrength(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => trip.stop);
  const states: readonly StopState[] = ["set", "fired", "none", "unknown"];
  return states.map((stop) => buildSlice(`stop:${stop}`, { kind: "stop", stop }, grouped.get(stop) ?? [], risks));
}

/** Market × Side pairs across closed trades. Partition: all pairs === summary. */
export function byMarketSide(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => `${trip.symbol.toUpperCase()}:${trip.side}`);
  return [...grouped.entries()]
    .map(([key, list]) => {
      const [symbol, sideRaw] = key.split(":");
      const side: TripSide = sideRaw === "short" ? "short" : "long";
      return buildSlice(`marketSide:${symbol}:${side}`, { kind: "marketSide", symbol, side }, list, risks);
    })
    .sort((a, b) => b.netUsd - a.netUsd || a.id.localeCompare(b.id));
}

/** Market × Side × Hold triples across closed trades, used to spot sharp compound edges (e.g. «SOL short ≤ 30m»). */
export function byMarketSideHold(trips: readonly Trip[], risks?: PlannedRisks): StrengthSlice[] {
  const closed = closedTrips(trips);
  const grouped = groupBy(closed, (trip) => `${trip.symbol.toUpperCase()}:${trip.side}:${holdBucketOf(trip)}`);
  return [...grouped.entries()]
    .map(([key, list]) => {
      const [symbol, sideRaw, holdRaw] = key.split(":");
      const side: TripSide = sideRaw === "short" ? "short" : "long";
      const hold = holdRaw as HoldBucket;
      return buildSlice(`marketSideHold:${symbol}:${side}:${hold}`, { kind: "marketSideHold", symbol, side, hold }, list, risks);
    })
    .sort((a, b) => b.netUsd - a.netUsd || a.id.localeCompare(b.id));
}

/** Origin marks («from call», «from day list», «off day list») and the person's note tags. */
export function byLabel(
  trips: readonly Trip[],
  ask: Readonly<{ marks?: Marks; calls?: Calls; notes?: NoteLabelsLike; risks?: PlannedRisks }> = {},
): StrengthSlice[] {
  const closed = closedTrips(trips);
  const marks = ask.marks ?? {};
  const calls = ask.calls ?? {};
  const notes = ask.notes ?? {};
  const out: StrengthSlice[] = [];

  const fromCalls = closed.filter((trip) => calls[trip.id] !== undefined);
  if (fromCalls.length > 0) out.push(buildSlice("label:fromCall", { kind: "label", label: "fromCall" }, fromCalls, ask.risks));

  const onList = closed.filter((trip) => marks[trip.id] === "list");
  if (onList.length > 0) out.push(buildSlice("label:list", { kind: "label", label: "list" }, onList, ask.risks));

  const offList = closed.filter((trip) => marks[trip.id] === "off");
  if (offList.length > 0) out.push(buildSlice("label:off", { kind: "label", label: "off" }, offList, ask.risks));

  for (const tag of NOTE_TAG_CODES) {
    const tagged = closed.filter((trip) => {
      const labels = notes[trip.id]?.labels;
      return Array.isArray(labels) && labels.includes(tag);
    });
    if (tagged.length > 0) out.push(buildSlice(`label:tag:${tag}`, { kind: "label", label: `tag:${tag}` }, tagged, ask.risks));
  }

  return out.sort((a, b) => b.netUsd - a.netUsd || a.id.localeCompare(b.id));
}

/** Simpler slice descriptions win when two slices cover the exact same set of trades. */
function specificityOf(target: SliceTarget): number {
  switch (target.kind) {
    case "side":
    case "hold":
    case "weekday":
    case "stop":
    case "label":
    case "market":
      return 1;
    case "marketSide":
      return 2;
    case "marketSideHold":
      return 3;
  }
}

function dedupeIdenticalSets(candidates: readonly StrengthSlice[]): StrengthSlice[] {
  const bySignature = new Map<string, StrengthSlice>();
  for (const slice of candidates) {
    const sig = slice.tripIds.join(",");
    const prev = bySignature.get(sig);
    if (!prev || specificityOf(slice.target) < specificityOf(prev.target)) {
      bySignature.set(sig, slice);
    }
  }
  return [...bySignature.values()];
}

function pickBestAndWorst(candidates: readonly StrengthSlice[], totalTrades: number): Readonly<{ best: StrengthSlice | null; worst: StrengthSlice | null }> {
  /* A slice that holds every single trade of the period is just the summary itself, not a distinguishing slice — unless
     the trader only traded one way/market and has ≥ 5 trades, in which case a single-dimension slice still mirrors it
     when no narrower slice qualifies. */
  const eligible = dedupeIdenticalSets(candidates.filter((slice) => slice.eligible && !(slice.target.kind === "stop" && slice.target.stop === "unknown")));
  const subSlices = eligible.filter((slice) => slice.trades < totalTrades);
  const poolFor = (sign: 1 | -1): StrengthSlice[] => {
    const narrowed = subSlices.filter((slice) => (sign > 0 ? slice.netUsd > 0 && (slice.expectancyUsd ?? 0) > 0 && (slice.avgR === null || slice.avgR > 0) : slice.netUsd < 0 && (slice.expectancyUsd ?? 0) < 0 && (slice.avgR === null || slice.avgR < 0)));
    if (narrowed.length > 0) return narrowed;
    return eligible.filter((slice) => (sign > 0 ? slice.netUsd > 0 && (slice.expectancyUsd ?? 0) > 0 && (slice.avgR === null || slice.avgR > 0) : slice.netUsd < 0 && (slice.expectancyUsd ?? 0) < 0 && (slice.avgR === null || slice.avgR < 0)));
  };

  const positives = poolFor(1);
  const negatives = poolFor(-1);

  const hasR = (list: readonly StrengthSlice[]) => list.some((slice) => slice.avgR !== null);

  let best: StrengthSlice | null = null;
  if (positives.length > 0) {
    const useR = hasR(positives);
    const pool = useR ? positives.filter((s) => s.avgR !== null) : positives;
    best = [...pool].sort((a, b) => {
      if (useR) return (b.avgR as number) - (a.avgR as number) || b.netUsd - a.netUsd || b.trades - a.trades || a.id.localeCompare(b.id);
      return (b.expectancyUsd ?? 0) - (a.expectancyUsd ?? 0) || b.netUsd - a.netUsd || b.trades - a.trades || a.id.localeCompare(b.id);
    })[0] ?? null;
  }

  let worst: StrengthSlice | null = null;
  if (negatives.length > 0) {
    const rest = best ? negatives.filter((s) => s.id !== best.id) : negatives;
    if (rest.length > 0) {
      const useR = hasR(rest);
      const pool = useR ? rest.filter((s) => s.avgR !== null) : rest;
      worst = [...pool].sort((a, b) => {
        if (useR) return (a.avgR as number) - (b.avgR as number) || a.netUsd - b.netUsd || b.trades - a.trades || a.id.localeCompare(b.id);
        return (a.expectancyUsd ?? 0) - (b.expectancyUsd ?? 0) || a.netUsd - b.netUsd || b.trades - a.trades || a.id.localeCompare(b.id);
      })[0] ?? null;
    }
  }

  return { best, worst };
}

/** Full strength & leak breakdown of a wallet's closed trades over a period. */
export function strengthOf(trips: readonly Trip[], input: StrengthInput): StrengthReport {
  const closed = closedTrips(trips);
  const sides = bySide(closed, input.risks);
  const holds = byHold(closed, input.risks);
  const weekdays = byWeekday(closed, input.offset, input.risks);
  const labels = byLabel(closed, { marks: input.marks, calls: input.calls, notes: input.notes, risks: input.risks });
  const markets = byMarketStrength(closed, input.risks);
  const stops = byStopStrength(closed, input.risks);
  const marketSides = byMarketSide(closed, input.risks);
  const marketSideHolds = byMarketSideHold(closed, input.risks);

  const all: readonly StrengthSlice[] = [
    ...sides,
    ...holds,
    ...weekdays,
    ...stops,
    ...labels,
    ...markets,
    ...marketSides,
    ...marketSideHolds,
  ];
  const enough = closed.length >= STRENGTH_MIN_TRADES;
  const { best, worst } = enough ? pickBestAndWorst(all, closed.length) : { best: null, worst: null };

  return {
    totalTrades: closed.length,
    enough,
    best,
    worst,
    sides,
    holds,
    weekdays,
    labels,
    markets,
    stops,
    marketSides,
    all,
  };
}

/**
 * Verifies that every exhaustive partition (`sides`, `holds`, `weekdays`, `markets`, `stops`, `marketSides`) adds up to
 * the exact trade count, winner count and net dollars of `summaryOf(closed)`. Used in tests and live wallet checks.
 */
export function partitionReconciles(slices: readonly StrengthSlice[], expected: Readonly<{ trades: number; wins: number; netUsd: number }>): boolean {
  const trades = slices.reduce((sum, slice) => sum + slice.trades, 0);
  const wins = slices.reduce((sum, slice) => sum + slice.wins, 0);
  const netUsd = slices.reduce((sum, slice) => sum + slice.netUsd, 0);
  const tolerance = 1e-7 * Math.max(1, Math.abs(expected.netUsd));
  return trades === expected.trades && wins === expected.wins && Math.abs(netUsd - expected.netUsd) <= tolerance;
}

export { DAY_MS as STRENGTH_DAY_MS };
