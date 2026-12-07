/**
 * How far a trade went for and against the person while it stood (MFE and MAE), from the market's bars over the trade.
 *
 * The trade is walked fill by fill: at every moment it holds a size and an average entry of its own, and a result
 * already taken by what was sold out of it. A bar counts against the position that stood through it — its high and its
 * low at that size, from that average entry, on top of what was already taken — never against the most the trade ever
 * held, nor the average of all its entries.
 *
 * A bar cannot be split. In a bar where the position changed (the bar of the open, of an add, a cut, the close) nobody
 * knows on which side of the fill its high and its low stood, so the bar counts only as far as every position inside it
 * would have felt it — before the open and after the close that is nothing — and each fill counts at its own price, a
 * moment the trade is known to have stood at. So a bar's prices from before the entry or after the exit never widen the
 * figures; on bars long for the trade they read narrower than it was, never wider — the chart picks bars short enough.
 *
 * Pure.
 */

import type { Trip } from "./trips.ts";

export type Bar = Readonly<{ t: number; h: number; l: number }>;

export type Excursion = Readonly<{
  /** The most the trade stood in profit, dollars, zero or above. */
  mfeUsd: number;
  /** The most it stood in loss, dollars, zero or below. */
  maeUsd: number;
  /** The furthest the price stood from the average entry of that moment, for and against, per cent. */
  mfePct: number;
  maePct: number;
  /** How many bars were read over the trade. */
  bars: number;
}>;

/** The trade at one moment: what it holds, at what average entry, and what it has already taken. */
type Standing = Readonly<{ units: number; entry: number; takenUsd: number }>;

const FLAT: Standing = { units: 0, entry: 0, takenUsd: 0 };

/** MFE and MAE of a trade from bars of `barMs` each; null without an entry or a bar over the trade. */
export function excursionOf(trip: Trip, bars: readonly Bar[], barMs: number, now: number = Date.now()): Excursion | null {
  const entry = trip.entryPriceUsd;
  if (entry === null || entry <= 0 || trip.peakUnits <= 0) return null;
  const end = trip.closedAt ?? now;
  const over = bars.filter((bar) => bar.t + barMs > trip.openedAt && bar.t <= end && Number.isFinite(bar.h) && Number.isFinite(bar.l) && bar.h > 0 && bar.l > 0).sort((a, b) => a.t - b.t);
  if (!over.length) return null;
  const way = trip.side === "long" ? 1 : -1;
  /* The trade's result at a price, standing as it stands; and the price's move from the average entry, per cent. */
  const resultAt = (standing: Standing, price: number): number => standing.takenUsd + way * (price - standing.entry) * standing.units;
  const moveAt = (standing: Standing, price: number): number => (standing.units > 0 && standing.entry > 0 ? ((way * (price - standing.entry)) / standing.entry) * 100 : 0);
  const best = (standing: Standing, bar: Bar): number => resultAt(standing, way > 0 ? bar.h : bar.l);
  const worst = (standing: Standing, bar: Bar): number => resultAt(standing, way > 0 ? bar.l : bar.h);

  const fills = [...trip.fills].sort((a, b) => a.at - b.at);
  let standing: Standing = FLAT;
  let next = 0;
  let mfe = 0;
  let mae = 0;
  let mfePct = 0;
  let maePct = 0;
  /* One fill: the moment before it is a known price of the trade; then the position is what the fill left. */
  const take = (): void => {
    const fill = fills[next];
    next += 1;
    const size = Math.abs(fill.units);
    if (standing.units > 0) {
      const result = resultAt(standing, fill.priceUsd);
      const move = moveAt(standing, fill.priceUsd);
      mfe = Math.max(mfe, result);
      mae = Math.min(mae, result);
      mfePct = Math.max(mfePct, move);
      maePct = Math.min(maePct, move);
    }
    const into = way > 0 ? fill.units > 0 : fill.units < 0;
    if (into) {
      const units = standing.units + size;
      standing = { units, entry: units > 0 ? (standing.entry * standing.units + fill.priceUsd * size) / units : 0, takenUsd: standing.takenUsd };
    } else {
      const out = Math.min(size, standing.units);
      standing = { units: standing.units - out, entry: standing.entry, takenUsd: standing.takenUsd + way * (fill.priceUsd - standing.entry) * out };
    }
  };

  for (const bar of over) {
    /* Fills before this bar (bars may have gaps between them) only move the position on. */
    while (next < fills.length && fills[next].at < bar.t) take();
    const through: Standing[] = [standing];
    while (next < fills.length && fills[next].at < bar.t + barMs) {
      take();
      through.push(standing);
    }
    if (through.length === 1) {
      /* The position stood through the whole bar: its high and its low are the trade's. */
      if (standing.units <= 0) continue;
      mfe = Math.max(mfe, best(standing, bar));
      mae = Math.min(mae, worst(standing, bar));
      mfePct = Math.max(mfePct, moveAt(standing, way > 0 ? bar.h : bar.l));
      maePct = Math.min(maePct, moveAt(standing, way > 0 ? bar.l : bar.h));
      continue;
    }
    /* The position changed inside the bar: only what every position in it would have felt. */
    mfe = Math.max(mfe, Math.min(...through.map((one) => best(one, bar))));
    mae = Math.min(mae, Math.max(...through.map((one) => worst(one, bar))));
  }
  while (next < fills.length) take();
  return { mfeUsd: Math.max(0, mfe), maeUsd: Math.min(0, mae), mfePct: Math.max(0, mfePct), maePct: Math.min(0, maePct), bars: over.length };
}

/** The bar length that shows a trade whole on one read of bars, with room around it: the shortest that fits. */
export function barFor(trip: Pick<Trip, "openedAt" | "closedAt">, now: number, lengths: readonly Readonly<[string, number]>[], most = 300): Readonly<[string, number]> {
  const span = Math.max(1, (trip.closedAt ?? now) - trip.openedAt);
  for (const length of lengths) if ((span * 2) / length[1] <= most) return length;
  return lengths[lengths.length - 1];
}
