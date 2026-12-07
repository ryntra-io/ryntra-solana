import { dayLevels, swingLevels, toleranceOf } from '../../lib/futures-brief/levels.ts';
import { averageTrueRange } from '../../lib/futures-brief/metrics.ts';
import type { Level } from '../../lib/futures-brief/types.ts';
import type { FuturesCandle } from '../../lib/phoenix/market-data.ts';
import { agentSide, type CallView } from '../predict/calls/model.ts';
import type { TicketFill } from './prefill.ts';

/**
 * «Open a perp with a plan» from a call — pure: the agent's view as a position, where the call is wrong as its stop, and
 * the call's line or the next level of the day as its target, counted from the mark price's bars the moment the person
 * asks. The plan goes to the futures ticket as a fill (`prefill.ts`): the ticket sizes it from the
 * person's risk and the distance to the stop, and the person reads, checks and signs it there. Nothing here sends.
 */

/** Where the agent looks: the price above the call's line at its minute, or below it. */
export type View = 'above' | 'below';

export const viewOf = (call: Pick<CallView, 'kind' | 'chanceBps'>): View => ((call.kind === 'price_above') === (agentSide(call) === 'yes') ? 'above' : 'below');

/** The entry zone's width: a quarter of an hour's range, from the price the way it was asked. */
export const ZONE_ATR = 0.25;
/**
 * And a tenth of a range the other way: a price that ticked against the plan between the read and the ticket is still a
 * market order, never a limit left resting behind the market. The size is counted from that worst edge, so the risk
 * stays the person's.
 */
export const CHASE_ATR = 0.1;
/** A level guards the call when it stands at least half and at most three hour's ranges from the price. */
export const GUARD_NEAR_ATR = 0.5;
export const GUARD_FAR_ATR = 3;
/** The stop stands a tenth of a range past the level's cancel price, as the day's plans place it. */
export const PAST_ATR = 0.1;
/** No level to stand behind: the stop is one range past the line, or past the price where that is farther. */
export const BARE_STOP_ATR = 1;
/** A target nearer than this many risks does not pay for the stop: the plan looks past it. */
export const MIN_R = 1;
/** No line and no level ahead far enough: the target is this many risks away. */
export const R_TARGET = 2;

export type CallPlan = Readonly<{
  side: 'long' | 'short';
  zone: Readonly<{ low: number; high: number }>;
  stop: number;
  /** Where the stop was found: past a level guarding the line, or a range past it. */
  stopBy: 'level' | 'range';
  target: number;
  /** The call's own line, the next level of the day, or two risks away — never nearer than one risk. */
  targetBy: 'line' | 'level' | 'risk';
}>;

/** A bar as the futures candles read it; a row that is not one is dropped. */
function barOf(value: unknown): FuturesCandle | null {
  const row = value as Record<string, unknown> | null;
  if (!row || typeof row !== 'object') return null;
  const [t, o, h, l, c] = [row.t, row.o, row.h, row.l, row.c];
  if (typeof t !== 'number' || ![o, h, l, c].every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)) return null;
  return { t, o: o as number, h: h as number, l: l as number, c: c as number, v: typeof row.v === 'number' ? row.v : null, final: row.final === true };
}

/** The mark price's bars of a candles read, oldest first — the price the call's rule reads; the traded price's without them. */
export function markBarsOf(body: unknown): FuturesCandle[] | null {
  const mark = (body as { mark?: unknown } | null)?.mark;
  const last = (body as { last?: unknown } | null)?.last;
  const rows = Array.isArray(mark) && mark.length > 0 ? mark : Array.isArray(last) ? last : null;
  if (!rows) return null;
  return rows
    .map(barOf)
    .filter((bar): bar is FuturesCandle => bar !== null)
    .sort((a, b) => a.t - b.t);
}

const latest = (bars: readonly FuturesCandle[]): FuturesCandle | null => bars.reduce<FuturesCandle | null>((was, bar) => (!was || bar.t >= was.t ? bar : was), null);

/**
 * The plan for a call, or null when the bars make none (too few for an hour's range, a line that is not a price).
 *
 * - The side: the agent's view — above the line, a long; below it, a short.
 * - The zone: from the price a quarter range the way it was asked and a tenth the other way; a fill inside it is a
 *   market order.
 * - The stop, where the call is wrong: past the line and past the level of the day or of the week that holds beyond
 *   it — a long's support under the lower of the price and the line, a short's resistance over the higher — a tenth of
 *   a range past its cancel price; without such a level, a range past the line (or the price, where that is farther).
 * - The target, at least one risk away: the line, when it stands that far ahead of the price the plan's way; else the
 *   nearest level ahead that far; else two risks.
 */
export function callPlanOf(call: Pick<CallView, 'kind' | 'chanceBps' | 'threshold'>, bars1h: readonly FuturesCandle[], bars5m: readonly FuturesCandle[], now: number): CallPlan | null {
  const line = Number(call.threshold);
  const last = latest(bars5m) ?? latest(bars1h);
  if (!(line > 0) || !last) return null;
  const price = last.c;
  const atr = averageTrueRange(bars1h, now);
  if (atr === null || !(atr > 0)) return null;
  const long = viewOf(call) === 'above';
  const sign = long ? 1 : -1;
  const levels: Level[] = [...swingLevels(bars1h, price, atr, now), ...dayLevels(bars5m, bars1h, price, atr, now)];
  const zone = long ? { low: price - ZONE_ATR * atr, high: price + CHASE_ATR * atr } : { low: price - CHASE_ATR * atr, high: price + ZONE_ATR * atr };
  const worst = long ? zone.high : zone.low;

  const base = long ? Math.min(price, line) : Math.max(price, line);
  const guard = levels
    .filter((level) => (long ? level.role === 'support' && level.cancel.price < base : level.role === 'resistance' && level.cancel.price > base))
    .filter((level) => {
      const away = Math.abs(price - level.cancel.price);
      return away >= GUARD_NEAR_ATR * atr && away <= GUARD_FAR_ATR * atr;
    })
    .sort((a, b) => Math.abs(a.cancel.price - base) - Math.abs(b.cancel.price - base))[0];
  const bare = base - sign * BARE_STOP_ATR * atr;
  const stop = guard ? guard.cancel.price - sign * PAST_ATR * atr : bare;
  if (long ? !(stop > 0 && stop < zone.low) : !(stop > zone.high)) return null;
  const risk = Math.abs(worst - stop);

  const tolerance = toleranceOf(price, atr);
  const ahead = (at: number) => sign * (at - worst) > tolerance;
  const candidates: (readonly [number, 'line' | 'level'])[] = [
    ...(ahead(line) ? [[line, 'line'] as const] : []),
    ...levels
      .map((level) => level.price.value)
      .filter(ahead)
      .sort((a, b) => Math.abs(a - worst) - Math.abs(b - worst))
      .map((at) => [at, 'level'] as const),
  ];
  const [target, targetBy] = candidates.find(([at]) => sign * (at - worst) >= MIN_R * risk) ?? ([worst + sign * R_TARGET * risk, 'risk'] as const);
  if (long ? !(target > zone.high) : !(target < zone.low && target > 0)) return null;
  return { side: long ? 'long' : 'short', zone, stop, stopBy: guard ? 'level' : 'range', target, targetBy };
}

/** The plan as the futures ticket takes it: sized there from the person's risk, and carrying the call it came from. */
export function callFill(asset: string, n: number, plan: CallPlan, riskUsd: number, readAt: number): TicketFill {
  return { symbol: asset.toUpperCase(), side: plan.side, readAt, zone: plan.zone, stop: plan.stop, target: plan.target, riskUsd, leverage: null, call: n };
}

/** Whether a call still offers a perp: until its minute, and never once it is decided or void. */
export function perpOffered(call: Pick<CallView, 'at' | 'state' | 'outcome'>, nowSeconds: number): boolean {
  if (call.outcome === 'yes' || call.outcome === 'no' || call.outcome === 'void' || call.state === 'voided') return false;
  return nowSeconds < call.at;
}
