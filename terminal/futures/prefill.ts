import { create } from 'zustand';
import type { Draft } from '../../city/lib/exchange/ticket.ts';
import { symbolKey } from '../../lib/phoenix/market-data.ts';
import type { PlanDraft } from '../../lib/futures-brief/types.ts';
import { tickText } from './guard-order.ts';

/**
 * A plan handed to the ticket. The plan is not an order and carries none: it carries what it was counted from — when it
 * was read, its entry zone, its stop, its target and the dollars it risks at the stop — and the ticket's order is
 * decided at the moment the market's desk takes it, from the price that stands then (`orderOf`):
 *
 * - a plan read more than `PLAN_FRESH_MS` ago fills nothing: the reading is old, the desk says so and offers a new one;
 * - the price in the zone — a market order;
 * - the price past the zone the plan's way — a limit at the zone's edge, never a market order at a price the plan was
 *   not sized for;
 * - the price past the zone toward the stop — nothing: the idea is being proved wrong, the desk says so;
 * - the size is counted again from the risk and the distance from the zone's worst edge to the stop, and written in
 *   dollars the ticket turns back into no more than that size at any fill inside the zone — for a long and for a short.
 *
 * A fill that cannot be applied at once — the desk is under a signature, another market stands, the desk never opened —
 * is dropped, never kept for a later visit. The ticket is only filled: the person reads it there, the Review checks
 * it, and the person signs or not. Nothing here builds, checks or signs an order.
 *
 * Pure but for the small store at the end.
 */

/** A plan is handed to the ticket for this long after its market was read; older, a new reading is asked for first. */
export const PLAN_FRESH_MS = 10 * 60_000;

/** A fill waits this long for its market's desk to open; later it is gone. */
export const FILL_WAIT_MS = 30_000;

export type TicketFill = Readonly<{
  symbol: string;
  side: 'long' | 'short';
  /** When the plan's market was read, on this device's clock. */
  readAt: number;
  /** The entry zone the plan is counted for. */
  zone: Readonly<{ low: number; high: number }>;
  stop: number;
  target: number;
  /** The dollars the plan loses at its stop from the zone's worst edge: never more than the person named. */
  riskUsd: number;
  /** The leverage the plan suggests; null — the ticket keeps its own. */
  leverage: number | null;
  /** The agent's call the plan came from, by its number; none — the day's own plan. */
  call?: number | null;
}>;

/** Dollars as the Size field takes them: digits and at most two decimals, rounded down so the plan's risk is never passed. */
export function usdField(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const cents = Math.floor(value * 100 + 1e-6);
  if (cents <= 0) return null;
  const whole = Math.floor(cents / 100);
  const rest = cents % 100;
  return rest === 0 ? String(whole) : `${whole}.${String(rest).padStart(2, '0').replace(/0$/, '')}`;
}

type PlanPart = Pick<PlanDraft, 'side' | 'entry' | 'riskUsd' | 'suggestedLeverage' | 'stop' | 'target' | 'priceVsZone'>;

/**
 * What a plan hands to the ticket, or null when it is not one to enter: the price had already gone through the zone
 * toward the stop when it was read (the plan waits), or its zone, stop or risk do not make a size.
 */
export function fillOf(symbol: string, plan: PlanPart, readAt: number): TicketFill | null {
  if (plan.priceVsZone.where === 'stop_side') return null;
  const { low, high } = plan.entry;
  const long = plan.side === 'long';
  if (!(low > 0) || !(high >= low) || !(plan.stop > 0) || !(plan.riskUsd > 0) || !Number.isFinite(readAt)) return null;
  if (long ? plan.stop >= low : plan.stop <= high) return null;
  const leverage = plan.suggestedLeverage !== null && Number.isFinite(plan.suggestedLeverage) && plan.suggestedLeverage >= 1 ? Math.floor(plan.suggestedLeverage) : null;
  return { symbol: symbol.toUpperCase(), side: plan.side, readAt, zone: { low, high }, stop: plan.stop, target: plan.target, riskUsd: plan.riskUsd, leverage };
}

/** Whether a plan read at `readAt` may still go to the ticket at `now`. */
export const planFresh = (readAt: number, now: number): boolean => now - readAt <= PLAN_FRESH_MS;

/** Whole minutes since a plan was read, at least one. */
export const planAgeMinutes = (readAt: number, now: number): number => Math.max(1, Math.floor((now - readAt) / 60_000));

/**
 * The zone's edge a fill loses the most from: a long's high, a short's low. The size is counted from it, so a fill
 * anywhere in the zone loses no more than the risk at the stop.
 */
const worstEdge = (fill: Pick<TicketFill, 'side' | 'zone'>): number => (fill.side === 'long' ? fill.zone.high : fill.zone.low);

/** The plan's size in the market's asset: its risk over the distance from the zone's worst edge to the stop. */
export const fillUnits = (fill: Pick<TicketFill, 'side' | 'zone' | 'stop' | 'riskUsd'>): number => fill.riskUsd / Math.abs(worstEdge(fill) - fill.stop);

export type FillOrder =
  | Readonly<{ kind: 'order'; type: 'market' | 'limit'; price: number | null; sizeUsd: string }>
  /** Read too long ago: nothing is filled. */
  | Readonly<{ kind: 'old'; minutes: number }>
  /** The price went through the zone toward the stop, or the market has no price: nothing is filled. */
  | Readonly<{ kind: 'moved' }>;

/**
 * The order a fill makes at the price that stands now. The ticket turns dollars into a size at the price it counts the
 * order at — a long's market order above the mark, a limit at its own price, a short never under the mark — so the
 * dollars are written at the lowest of those prices a fill inside the zone can meet: a long in the zone at the mark, a
 * long's limit at its price (the zone's high), a short always at the zone's low. `slack` — half the market's tick: a
 * mark that close to an edge is at it.
 */
export function orderOf(fill: TicketFill, mark: number | null, now: number, slack = 0): FillOrder {
  if (!planFresh(fill.readAt, now)) return { kind: 'old', minutes: planAgeMinutes(fill.readAt, now) };
  if (mark === null || !Number.isFinite(mark) || !(mark > 0)) return { kind: 'moved' };
  const long = fill.side === 'long';
  const { low, high } = fill.zone;
  if (long ? mark < low - slack : mark > high + slack) return { kind: 'moved' };
  const inZone = mark >= low - slack && mark <= high + slack;
  const units = fillUnits(fill);
  const countedAt = long ? (inZone ? Math.min(mark, high) : high) : low;
  const sizeUsd = usdField(units * countedAt);
  if (!sizeUsd) return { kind: 'moved' };
  return inZone ? { kind: 'order', type: 'market', price: null, sizeUsd } : { kind: 'order', type: 'limit', price: worstEdge(fill), sizeUsd };
}

/** The order as the ticket's draft: prices at the market's tick; the stop and the target as TP/SL on the whole position. */
export function draftOf(fill: TicketFill, order: Extract<FillOrder, { kind: 'order' }>, tickUsd: number | null): Partial<Draft> {
  return {
    side: fill.side,
    type: order.type,
    price: order.type === 'limit' && order.price !== null ? tickText(order.price, tickUsd) : '',
    ...(fill.leverage !== null ? { leverage: fill.leverage } : {}),
    size: { kind: 'usd', text: order.sizeUsd },
    tpsl: true,
    tp: tickText(fill.target, tickUsd),
    sl: tickText(fill.stop, tickUsd),
    tpPercent: 100,
    slPercent: 100,
  };
}

/** Why a plan did not reach the ticket. */
export type FillRefusal = Readonly<{ kind: 'old'; minutes: number }> | Readonly<{ kind: 'moved' }> | Readonly<{ kind: 'busy' }>;

/** The line the market's desk says about it, for `NOTE_SHOW_MS` after `at`. */
export type FillNote = FillRefusal & Readonly<{ symbol: string; at: number }>;

/** How long the desk's line about a plan not taken stays. */
export const NOTE_SHOW_MS = 60_000;

/**
 * The call a filled ticket came from, kept until its entry goes: the journal marks that entry «from call №N». Kept for
 * `ORIGIN_KEEP_MS`, for that market and that side only — an entry the other way, or on another market, is the person's own.
 */
export type FillOrigin = Readonly<{ symbol: string; side: 'long' | 'short'; call: number; at: number }>;

export const ORIGIN_KEEP_MS = 30 * 60_000;

/** The call an entry of `symbol` and `side` sent at `now` came from; null when it came from none. */
export function originCall(origin: FillOrigin | null, symbol: string, side: 'long' | 'short', now: number): number | null {
  if (!origin || symbolKey(origin.symbol) !== symbolKey(symbol) || origin.side !== side) return null;
  return now - origin.at >= 0 && now - origin.at <= ORIGIN_KEEP_MS ? origin.call : null;
}

type FillStore = { fill: (TicketFill & { leftAt: number }) | null; note: FillNote | null; origin: FillOrigin | null };

/** The fill waiting for its market's desk, the line the desk says when a plan was not taken, and the call a filled ticket came from. */
export const useTicketFill = create<FillStore>(() => ({ fill: null, note: null, origin: null }));

/** Leaves a fill for its market's desk; a newer one replaces any not taken, and an older line goes. */
export function leaveFill(fill: TicketFill, now: number = Date.now()): void {
  useTicketFill.setState({ fill: { ...fill, leftAt: now }, note: null });
}

/**
 * Takes the fill waiting for this market, once; null when none waits for it. One left longer ago than `FILL_WAIT_MS` is
 * gone: a fill is for the desk that opens now, never for a later visit.
 */
export function takeFill(symbol: string, now: number = Date.now()): TicketFill | null {
  const held = useTicketFill.getState().fill;
  if (!held) return null;
  if (now - held.leftAt > FILL_WAIT_MS) {
    useTicketFill.setState({ fill: null });
    return null;
  }
  if (symbolKey(held.symbol) !== symbolKey(symbol)) return null;
  useTicketFill.setState({ fill: null });
  return { symbol: held.symbol, side: held.side, readAt: held.readAt, zone: held.zone, stop: held.stop, target: held.target, riskUsd: held.riskUsd, leverage: held.leverage, ...(held.call ? { call: held.call } : {}) };
}

/** The ticket was filled from `fill`: a call's plan is remembered for its entry; any other fill lets an older one go. */
export function noteOrigin(fill: TicketFill, now: number = Date.now()): void {
  const call = fill.call ?? null;
  useTicketFill.setState({ origin: call !== null && Number.isInteger(call) && call > 0 ? { symbol: fill.symbol.toUpperCase(), side: fill.side, call, at: now } : null });
}

/** An entry went: the call it came from, if any — taken once; an origin past its time goes too. */
export function takeOrigin(symbol: string, side: 'long' | 'short', now: number = Date.now()): number | null {
  const origin = useTicketFill.getState().origin;
  const call = originCall(origin, symbol, side, now);
  if (call !== null || (origin && now - origin.at > ORIGIN_KEEP_MS)) useTicketFill.setState({ origin: null });
  return call;
}

/** The ticket was filled by other words (a sentence to the agent, a plan not taken): no older call rides its entry. */
export function forgetOrigin(): void {
  if (useTicketFill.getState().origin) useTicketFill.setState({ origin: null });
}

/** Lets a fill go that no desk will take now. */
export function dropFill(): void {
  if (useTicketFill.getState().fill) useTicketFill.setState({ fill: null });
}

/** A plan was not taken by its market's desk: any fill goes, an older call's mark with it, and the desk says why in one line. */
export function refuseFill(symbol: string, refusal: FillRefusal, now: number = Date.now()): void {
  useTicketFill.setState({ fill: null, origin: null, note: { ...refusal, symbol: symbol.toUpperCase(), at: now } });
}

/** The line the desk of `symbol` says now, or null: another market's line, or one said long enough ago, is not said. */
export function noteFor(note: FillNote | null, symbol: string | null, now: number): FillNote | null {
  if (!note || !symbol || symbolKey(note.symbol) !== symbolKey(symbol) || now - note.at > NOTE_SHOW_MS) return null;
  return note;
}

/** The desk's line is read and gone. */
export function clearFillNote(): void {
  if (useTicketFill.getState().note) useTicketFill.setState({ note: null });
}
