/**
 * A position closes at the market
 * on Phoenix's own trigger well before Phoenix would liquidate it, so what is left of the margin stays the person's.
 *
 * On Phoenix the stop is the position's own conditional order — the SL leg the engine already builds (`legsOf`): it
 * stands on the chain and fires on the mark price whether or not this page is open. Nothing here is a new figure of the
 * engine's: the trigger is counted from the liquidation price Phoenix itself gives — the SDK's estimate for an order, the
 * margin view for a position. Pure.
 */

export type Side = 'long' | 'short';

/**
 * Where the stop stands: `way` of the road from the entry to the liquidation (80 %), never nearer the liquidation than
 * `minRoom` of its price (0.5 %). `clear`: a trigger the mark already sits within this share of is not
 * offered — it would fire the moment it lands.
 */
export const GUARD = Object.freeze({ way: 0.8, minRoom: 0.005, clear: 0.002 });

/**
 * The Guard's trigger for a position or an order: its side, the price it is entered at (the mark for a market order,
 * the entry for a position) and Phoenix's liquidation price. Null when there is nothing to guard — no liquidation price,
 * one on the wrong side, or a road too short for a trigger between the entry and the liquidation.
 */
export function guardPrice(side: Side, entry: number | null | undefined, liquidation: number | null | undefined, rules = GUARD): number | null {
  if (entry === null || entry === undefined || liquidation === null || liquidation === undefined) return null;
  if (!(entry > 0) || !(liquidation > 0) || !Number.isFinite(entry) || !Number.isFinite(liquidation)) return null;
  const road = side === 'long' ? entry - liquidation : liquidation - entry;
  if (!(road > 0)) return null;
  const room = Math.max((1 - rules.way) * road, rules.minRoom * liquidation);
  if (room >= road) return null;
  return side === 'long' ? liquidation + room : liquidation - room;
}

/** The trigger as a price of the market's tick, rounded away from the liquidation: the stop never moves nearer to it. */
export function onTick(side: Side, price: number, tickUsd: number | null | undefined): number {
  if (!tickUsd || !(tickUsd > 0)) return price;
  const ticks = side === 'long' ? Math.ceil(price / tickUsd - 1e-9) : Math.floor(price / tickUsd + 1e-9);
  return Number((ticks * tickUsd).toFixed(10));
}

/** Whether the mark already stands within `clear` of the trigger, or past it: a stop there would fire at once. */
export function inside(side: Side, mark: number | null | undefined, trigger: number, rules = GUARD): boolean {
  if (mark === null || mark === undefined || !(mark > 0)) return false;
  return side === 'long' ? mark <= trigger * (1 + rules.clear) : mark >= trigger * (1 - rules.clear);
}

/**
 * What a position's stop is to the Guard: `none` — no stop, the Guard can be set; `ok` — a stop stands between the mark
 * and the liquidation; `past` — the liquidation has come to or past the stop (collateral out, funding, other positions
 * of the cross account): the stop no longer guards, it should move.
 */
export function stopState(side: Side, stop: number | null | undefined, liquidation: number | null | undefined): 'none' | 'ok' | 'past' {
  if (stop === null || stop === undefined || !(stop > 0)) return 'none';
  if (liquidation === null || liquidation === undefined || !(liquidation > 0)) return 'ok';
  return (side === 'long' ? stop <= liquidation : stop >= liquidation) ? 'past' : 'ok';
}

/**
 * Whether the liquidation an order leaves already stands at or past the price: Phoenix would liquidate the position as
 * the order fills. `leaves` is the side of the position after the order — a cut leaves the side it cuts, a flip the
 * other one, a whole close none (nothing then to liquidate). Unknown figures never stop the order.
 */
export function liquidationPast(leaves: Side | null | undefined, liquidation: number | null | undefined, mark: number | null | undefined): boolean {
  if (!leaves || liquidation === null || liquidation === undefined || mark === null || mark === undefined) return false;
  if (!(liquidation > 0) || !(mark > 0)) return false;
  return leaves === 'long' ? liquidation >= mark : liquidation <= mark;
}
