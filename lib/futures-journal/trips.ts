/**
 * The trader's journal on Phoenix — trades built from fills, «from flat to flat».
 *
 * A trade starts on the fill that takes a market's position off zero and ends on the fill that brings it back to zero;
 * every fill in between adds to it or takes from it. A fill that crosses zero (a long turned into a short in one order)
 * closes the first trade and opens the next: its result belongs to the trade it closes, its fee is split by size. Each
 * figure is Phoenix's own, summed: the result Phoenix wrote on each fill (`realizedPnl`, before fees), the fee it wrote,
 * and the funding settled while the position stood. Nothing is priced later or guessed.
 *
 * What the read did not reach is said, not filled in: a market whose oldest fill read already holds a position began
 * before the read — that trade is left out and counted in `cut`, never closed against an unknown entry; and a trade
 * older than the funding read says so (`fundingPartial`) rather than pass a result without its funding for the final one.
 *
 * Whose stop, whose liquidation: Phoenix writes the instruction that made a fill on both of its sides, so the word alone
 * says nothing of whose position it was. Checked live (01.12.2026) on one liquidation and one stop, each read from both
 * wallets of the same signature: the account that was liquidated holds the row `LiquidateViaMarketOrder · taker ·
 * liquidation`, its position 3.094 → 0; the maker it was sold to holds `LiquidateViaMarketOrder · maker · limit`, its
 * short −164.305 → −161.211, in profit. The stopped account holds `ExecuteStopLoss · taker · market`, −8.103 → 0; its
 * maker `ExecuteStopLoss · maker · limit`, a short that grew. So a trade is liquidated, or its stop fired, only on a
 * fill this wallet took and that took from its position.
 *
 * Pure: no network, no clock. The pages are `read.ts`'s.
 */

import type { FuturesFundingEvent, FuturesOrderRecord, FuturesTrade } from "../phoenix/history.ts";

/** Units below this are zero: Phoenix writes the position as a decimal string. */
const EPSILON = 1e-9;
const flat = (units: number): boolean => Math.abs(units) < EPSILON;

export type TripSide = "long" | "short";

/** What one fill did inside a trade. */
export type TripFillRole = "open" | "add" | "reduce" | "close";

export type TripFill = Readonly<{
  id: string;
  at: number;
  /** Signed units this fill moved the trade's position: above zero buys. */
  units: number;
  priceUsd: number;
  /** The part of the fill's fee that is this trade's (a fill across zero splits its fee by size). */
  feeUsd: number;
  realizedUsd: number;
  role: TripFillRole;
  /** Phoenix's instruction: a stop that fired, a liquidation, an order — the transaction's, on both sides of the fill. */
  instruction: string | null;
  /** The side of the fill this wallet stood on: only the taker's side is the instruction's own. */
  liquidity: "maker" | "taker";
  /** Phoenix's word for this side of the fill: `limit`, `market`, `liquidation`, `adl`. */
  kind: string;
  signature: string | null;
}>;

/** Whether a stop stood: fired on Phoenix, set, read and absent, or not known from what was read. */
export type StopState = "fired" | "set" | "none" | "unknown";

export type Trip = Readonly<{
  /** The first fill's id: one trade, one id, whatever page it is read on. */
  id: string;
  symbol: string;
  subaccount: number;
  side: TripSide;
  openedAt: number;
  /** Null while the position is still open. */
  closedAt: number | null;
  fills: readonly TripFill[];
  /** The most the position held, in the asset's units. */
  peakUnits: number;
  /** Average price of what was bought into the trade (a short: sold into it); null with no such fill. */
  entryPriceUsd: number | null;
  /** Average price of what was taken out; null until something was. */
  exitPriceUsd: number | null;
  /** What the entries were worth at their prices — the measure the trade's return is taken against. */
  entryNotionalUsd: number;
  /** Phoenix's realised result, summed — before fees and funding. */
  grossUsd: number;
  feesUsd: number;
  /** Funding settled while the position stood: positive received, negative paid. */
  fundingUsd: number;
  /** Gross − fees + funding. */
  netUsd: number;
  /** Net ÷ entry notional: the move the trade made, before leverage. Null without a notional. */
  returnPct: number | null;
  /** A fill of the trade had no fee written: the fee summed is what was written. */
  feesPartial: boolean;
  /** The funding read does not reach back to this trade's open: its funding, and so its result, is not final yet. */
  fundingPartial: boolean;
  liquidated: boolean;
  stop: StopState;
  /** A stop's own price, from the order history, when one is known. */
  stopPriceUsd: number | null;
}>;

export type Trips = Readonly<{
  /** Closed trades, oldest first. */
  closed: readonly Trip[];
  /** Positions still open, by market. */
  open: readonly Trip[];
  /** Trades that began before the oldest fill read — closed since or still open: left out, counted. */
  cut: number;
  /** Funding settled outside any trade read (before the oldest fill), summed. */
  fundingOutsideUsd: number;
}>;

/** The order history as read: the orders, and how far back it reaches (null — nothing read, nothing known). */
export type OrdersRead = Readonly<{ orders: readonly FuturesOrderRecord[]; from: number | null; complete: boolean }>;

type Open = {
  id: string;
  symbol: string;
  subaccount: number;
  side: TripSide;
  openedAt: number;
  position: number;
  peak: number;
  fills: TripFill[];
  feesPartial: boolean;
};

const LIQUIDATION = /liquidat/i;
const STOP_FIRED = /^ExecuteStopLoss$/i;
const STOP_PLACED = /Conditional/i;

/** The fill is this wallet's own instruction (it took), and it took from the trade's position. */
const ownExit = (fill: TripFill): boolean => fill.liquidity === "taker" && (fill.role === "reduce" || fill.role === "close");

/** Liquidated: a fill this wallet took, out of its position, that Phoenix made by a liquidation. */
export const liquidationFill = (fill: TripFill): boolean => ownExit(fill) && (fill.kind.toLowerCase() === "liquidation" || (fill.instruction !== null && LIQUIDATION.test(fill.instruction)));

/** The stop fired: a fill this wallet took, out of its position, that Phoenix made by executing its stop. */
export const stopFill = (fill: TripFill): boolean => ownExit(fill) && fill.instruction !== null && STOP_FIRED.test(fill.instruction);

/** The fills of a read, oldest first, keeping Phoenix's order inside one second. */
export function oldestFirst(trades: readonly FuturesTrade[]): FuturesTrade[] {
  /* Phoenix answers newest first, slot by slot; a stable sort on time keeps a second's fills in Phoenix's order, reversed. */
  const indexed = trades.map((trade, index) => ({ trade, index }));
  indexed.sort((a, b) => a.trade.at - b.trade.at || b.index - a.index);
  return indexed.map((entry) => entry.trade);
}

function close(open: Open, closedAt: number | null): Trip {
  let boughtUnits = 0;
  let boughtValue = 0;
  let soldUnits = 0;
  let soldValue = 0;
  let gross = 0;
  let fees = 0;
  let liquidated = false;
  let fired = false;
  for (const fill of open.fills) {
    const into = open.side === "long" ? fill.units > 0 : fill.units < 0;
    const size = Math.abs(fill.units);
    if (into) {
      boughtUnits += size;
      boughtValue += size * fill.priceUsd;
    } else {
      soldUnits += size;
      soldValue += size * fill.priceUsd;
    }
    gross += fill.realizedUsd;
    fees += fill.feeUsd;
    if (liquidationFill(fill)) liquidated = true;
    if (stopFill(fill)) fired = true;
  }
  return {
    id: open.id,
    symbol: open.symbol,
    subaccount: open.subaccount,
    side: open.side,
    openedAt: open.openedAt,
    closedAt,
    fills: open.fills,
    peakUnits: open.peak,
    entryPriceUsd: boughtUnits > 0 ? boughtValue / boughtUnits : null,
    exitPriceUsd: soldUnits > 0 ? soldValue / soldUnits : null,
    entryNotionalUsd: boughtValue,
    grossUsd: gross,
    feesUsd: fees,
    fundingUsd: 0,
    netUsd: gross - fees,
    returnPct: boughtValue > 0 ? ((gross - fees) / boughtValue) * 100 : null,
    feesPartial: open.feesPartial,
    fundingPartial: false,
    liquidated,
    stop: fired ? "fired" : "unknown",
    stopPriceUsd: null,
  };
}

/**
 * The trades of a wallet's fills (any order; the newest page first as Phoenix gives them is fine). Each market and
 * subaccount is its own position. Funding and the order history, when given, are laid on the trades they belong to.
 * `fundingFrom` is how far back the funding was read (the oldest moment it is whole from; −∞ when read to its start):
 * a trade that opened before it is marked `fundingPartial`.
 */
export function tripsFrom(trades: readonly FuturesTrade[], funding: readonly FuturesFundingEvent[] = [], orders: OrdersRead | null = null, fundingFrom: number = Number.NEGATIVE_INFINITY): Trips {
  const closed: Trip[] = [];
  const opens = new Map<string, Open>();
  /* The position each market stood at after its last fill read: a fill that does not start there breaks the chain. */
  const last = new Map<string, number>();
  /* Markets read mid-trade, skipped to their next flat: true when that trade is already counted in `cut`. */
  const skipping = new Map<string, boolean>();
  let cut = 0;

  for (const trade of oldestFirst(trades)) {
    const before = trade.positionBefore;
    const after = trade.positionAfter;
    const price = trade.priceUsd;
    if (before === null || before === undefined || after === null || after === undefined || price === null) continue;
    const delta = after - before;
    if (flat(delta)) continue;
    const key = `${trade.symbol.toUpperCase()}:${trade.subaccount ?? 0}`;
    const fee = trade.feeUsd ?? 0;
    const realized = trade.realizedPnlUsd ?? 0;

    const seen = last.get(key);
    let open = opens.get(key);
    /* A gap in the chain — a fill missing between two read — leaves the trade it cut through out of the journal. */
    if (seen !== undefined && Math.abs(seen - before) > EPSILON * Math.max(1, Math.abs(before))) {
      /* A trade already being skipped that a second gap runs through is still that one trade: counted once. */
      const counted = open !== undefined || skipping.get(key) === true;
      if (open) {
        opens.delete(key);
        open = undefined;
        cut += 1;
      }
      if (!flat(before)) skipping.set(key, counted);
      else if (skipping.has(key)) {
        /* The skipped trade went flat inside the gap: it ends there, and the fill read starts a trade of its own. */
        if (!skipping.get(key)) cut += 1;
        skipping.delete(key);
      }
    }
    /* The first fill read of a market that already holds a position: the trade began before the read. */
    if (seen === undefined && !flat(before)) skipping.set(key, false);
    last.set(key, after);

    if (skipping.has(key)) {
      /* Skip to the next flat; a fill across zero opens a trade of its own past it. */
      const crosses = !flat(before) && !flat(after) && Math.sign(before) !== Math.sign(after);
      if (flat(after) || crosses) {
        if (!skipping.get(key)) cut += 1;
        skipping.delete(key);
        if (crosses) {
          const share = Math.abs(after) / Math.abs(delta);
          opens.set(key, start(trade, key, after, price, fee * share, trade.feeUsd === null));
        }
      }
      continue;
    }

    if (!open) {
      if (!flat(before)) continue;
      opens.set(key, start(trade, key, after, price, fee, trade.feeUsd === null));
      continue;
    }

    const crosses = !flat(after) && Math.sign(after) !== Math.sign(open.position);
    if (flat(after) || crosses) {
      /* To zero: the trade closes on this fill — on its part of it, when the fill goes past zero. */
      const toZero = -open.position;
      const share = crosses ? Math.abs(toZero) / Math.abs(delta) : 1;
      open.fills.push(fill(trade, toZero, price, fee * share, realized, "close"));
      if (trade.feeUsd === null) open.feesPartial = true;
      closed.push(close(open, trade.at));
      opens.delete(key);
      if (crosses) opens.set(key, start(trade, key, after, price, fee * (1 - share), trade.feeUsd === null));
      continue;
    }
    const adds = Math.abs(after) > Math.abs(open.position);
    open.fills.push(fill(trade, delta, price, fee, realized, adds ? "add" : "reduce"));
    if (trade.feeUsd === null) open.feesPartial = true;
    open.position = after;
    open.peak = Math.max(open.peak, Math.abs(after));
  }

  /* A position that began before the read and is still open is neither a trade read nor closed: counted with the cut. */
  for (const counted of skipping.values()) if (!counted) cut += 1;

  const stillOpen = [...opens.values()].map((open) => close(open, null));
  const laid = layFunding([...closed, ...stillOpen], funding);
  const dated = laid.trips.map((trip) => (trip.openedAt < fundingFrom ? { ...trip, fundingPartial: true } : trip));
  const stopped = orders ? dated.map((trip) => withStop(trip, orders)) : dated;
  return {
    closed: stopped.filter((trip) => trip.closedAt !== null).sort((a, b) => (a.closedAt ?? 0) - (b.closedAt ?? 0)),
    open: stopped.filter((trip) => trip.closedAt === null),
    cut,
    fundingOutsideUsd: laid.outside,
  };
}

function start(trade: FuturesTrade, key: string, after: number, price: number, fee: number, feeMissing: boolean): Open {
  const [symbol] = key.split(":");
  return {
    id: trade.id,
    symbol: trade.symbol || symbol,
    subaccount: trade.subaccount ?? 0,
    side: after > 0 ? "long" : "short",
    openedAt: trade.at,
    position: after,
    peak: Math.abs(after),
    fills: [fill(trade, after, price, fee, 0, "open")],
    feesPartial: feeMissing,
  };
}

function fill(trade: FuturesTrade, units: number, price: number, fee: number, realized: number, role: TripFillRole): TripFill {
  return { id: trade.id, at: trade.at, units, priceUsd: price, feeUsd: fee, realizedUsd: realized, role, instruction: trade.instruction ?? null, liquidity: trade.liquidity, kind: trade.kind, signature: trade.signature };
}

/**
 * Each funding settlement on the trade of its market and subaccount that stood at that moment: after the trade opened,
 * up to and with its close. Phoenix settles on the hour; a settlement at the very second a trade closed was for the
 * position it held. A settlement names its subaccount (an isolated position is one of its own): it lands only on that
 * subaccount's trade, never on the same market's trade of another; a row without the field goes by the market alone.
 */
export function layFunding(trips: readonly Trip[], funding: readonly FuturesFundingEvent[]): Readonly<{ trips: Trip[]; outside: number }> {
  const sums = new Map<string, number>();
  let outside = 0;
  const bySymbol = new Map<string, Trip[]>();
  for (const trip of trips) {
    const key = trip.symbol.toUpperCase();
    const list = bySymbol.get(key) ?? [];
    list.push(trip);
    bySymbol.set(key, list);
  }
  for (const event of funding) {
    const market = bySymbol.get(event.symbol.toUpperCase()) ?? [];
    const list = event.subaccount === undefined ? market : market.filter((trip) => trip.subaccount === event.subaccount);
    const side = event.side ? event.side.toLowerCase() : null;
    const owner =
      list.find((trip) => event.at > trip.openedAt && (trip.closedAt === null || event.at <= trip.closedAt) && (side === null || side === trip.side)) ??
      list.find((trip) => event.at > trip.openedAt && (trip.closedAt === null || event.at <= trip.closedAt));
    if (owner) sums.set(owner.id, (sums.get(owner.id) ?? 0) + event.amountUsd);
    else outside += event.amountUsd;
  }
  return {
    trips: trips.map((trip) => {
      const funded = sums.get(trip.id) ?? 0;
      if (funded === 0) return trip;
      const net = trip.grossUsd - trip.feesUsd + funded;
      return { ...trip, fundingUsd: funded, netUsd: net, returnPct: trip.entryNotionalUsd > 0 ? (net / trip.entryNotionalUsd) * 100 : null };
    }),
    outside,
  };
}

/** How near a stop order has to stand to the trade to be its stop: placed before the trade closed, alive after it opened. */
const ORDER_SLACK_MS = 60_000;

/**
 * Whether a stop stood on the trade. Fired — a fill this wallet took out of the trade came from Phoenix's stop. Set — a stop order or an
 * order with conditional legs stood on the market while the trade was open. None — the order history reaches back past
 * the trade's open and shows the trade's own orders, and no stop among them. Otherwise not known: the order history
 * Phoenix keeps does not cover every trade, and a gap is never read as «no stop».
 */
export function withStop(trip: Trip, read: OrdersRead): Trip {
  if (trip.stop === "fired") return { ...trip, stopPriceUsd: stopPriceOf(trip, read) };
  /* An order placed with its conditional legs, or a leg executed: this wallet's own only on a fill it took. */
  const placedWithLegs = trip.fills.some((one) => one.liquidity === "taker" && one.instruction !== null && STOP_PLACED.test(one.instruction));
  const end = trip.closedAt ?? Number.POSITIVE_INFINITY;
  const during = read.orders.filter((order) => order.symbol.toUpperCase() === trip.symbol.toUpperCase() && (order.placedAt ?? 0) <= end + ORDER_SLACK_MS && (order.endedAt === null || order.endedAt >= trip.openedAt - ORDER_SLACK_MS));
  const stops = during.filter((order) => order.stop);
  if (stops.length > 0 || placedWithLegs) return { ...trip, stop: "set", stopPriceUsd: stopPriceOf(trip, read) };
  const covered = read.from !== null && read.from <= trip.openedAt && during.some((order) => order.placedAt !== null && order.placedAt >= trip.openedAt - ORDER_SLACK_MS);
  return { ...trip, stop: covered ? "none" : "unknown" };
}

function stopPriceOf(trip: Trip, read: OrdersRead): number | null {
  const end = trip.closedAt ?? Number.POSITIVE_INFINITY;
  const stop = read.orders.find((order) => order.stop && order.symbol.toUpperCase() === trip.symbol.toUpperCase() && (order.placedAt ?? 0) <= end + ORDER_SLACK_MS && (order.endedAt === null || order.endedAt >= trip.openedAt - ORDER_SLACK_MS));
  return stop?.priceUsd ?? null;
}
