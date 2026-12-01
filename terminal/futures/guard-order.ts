import { plainPrice } from '../../city/lib/exchange/format.ts';
import type { Draft } from '../../city/lib/exchange/ticket.ts';
import { tickPlaces } from './figures.ts';
import { guardPrice, inside, onTick, stopState, type Side } from './guard.ts';

/**
 * The market's position the order meets, as a fresh account read holds it: its side, the TP/SL Phoenix keeps for it,
 * and whether those two are the whole of its triggers (`whole`: no other leg of this market stands — Phoenix replaces a
 * position's TP/SL as one pair, so only a whole view may be sent back).
 */
export type Held = Readonly<{ side: Side; tp: number | null; sl: number | null; whole: boolean }> | null;

/**
 * What the Guard does for the order on the ticket:
 * - `set` — a market order goes with the Guard's stop at `price` in the same signature (no stop yet, or one the
 *   liquidation has come to — `move`);
 * - `own` — the person typed a stop of their own: theirs goes (`past` — it stands at or past the liquidation);
 * - `stands` — the position already has a stop that guards it: it is kept as it is;
 * - `limit` — a limit rests: the Guard is set on the position after it fills, from the position's row;
 * - `wait` — the figures or the account are being read: the order waits for them, never goes without its stop;
 * - `none` — off, no liquidation at this size (`free`), Phoenix gave no liquidation price or the account is not read
 *   (`unknown` — the row says so and asks for the person's own stop), a liquidation too near the mark for any stop
 *   between them (`near` — said in amber), a mark already at the trigger (`inside`), an order
 *   against the position (`against`), or a position whose triggers this view does not hold whole (`partial`).
 */
export type GuardPlan =
  | Readonly<{ kind: 'set'; price: number; move: boolean }>
  | Readonly<{ kind: 'own'; past: boolean }>
  | Readonly<{ kind: 'stands'; price: number }>
  | Readonly<{ kind: 'limit' }>
  | Readonly<{ kind: 'wait' }>
  | Readonly<{ kind: 'none'; why: 'off' | 'free' | 'unknown' | 'near' | 'inside' | 'against' | 'partial' }>;

export type GuardInput = Readonly<{
  on: boolean;
  draft: Pick<Draft, 'side' | 'type' | 'tpsl' | 'sl'>;
  /** The mark the order is counted at; the market's tick. */
  mark: number | null;
  tickUsd: number | null;
  /**
   * The SDK's liquidation for the account after this very order: a price, none at this size (`free`), or not read yet
   * — the figures answer another question, or have not come (`null`).
   */
  liquidation: Readonly<{ kind: 'price'; priceUsd: number }> | Readonly<{ kind: 'none' }> | Readonly<{ kind: 'unknown' }> | null;
  /** The position, from an account read that is fresh. `fresh`: the read is recent; `reading` — not yet or old (the order
   * waits a beat); `failed` — Phoenix does not answer (the Guard says so, the order is not held). */
  held: Held;
  fresh: boolean | 'failed';
}>;

export function guardPlan(input: GuardInput): GuardPlan {
  const { draft, held } = input;
  if (!input.on) return { kind: 'none', why: 'off' };
  if (!draft.side) return { kind: 'wait' };
  // An order against the position cuts or flips it: Phoenix lifts a flipped position's TP/SL, the Guard adds none.
  if (held && held.side !== draft.side) return { kind: 'none', why: 'against' };
  if (draft.type === 'limit') return { kind: 'limit' };
  const liq = input.liquidation?.kind === 'price' ? input.liquidation.priceUsd : null;
  if (draft.tpsl && draft.sl.trim()) {
    const typed = Number(draft.sl.replace(',', '.'));
    return { kind: 'own', past: Number.isFinite(typed) && stopState(draft.side, typed, liq) === 'past' };
  }
  // Never from an old view of the position or from figures of another question: the order waits a beat for them —
  // unless Phoenix does not answer, which is said as it is rather than holding the order for ever.
  if (input.fresh === 'failed') return { kind: 'none', why: 'unknown' };
  if (!input.fresh || input.liquidation === null) return { kind: 'wait' };
  if (held && !held.whole) return { kind: 'none', why: 'partial' };
  if (input.liquidation.kind === 'none') return { kind: 'none', why: 'free' };
  if (input.liquidation.kind !== 'price' || liq === null) return { kind: 'none', why: 'unknown' };
  const state = held ? stopState(draft.side, held.sl, liq) : 'none';
  if (held && held.sl !== null && state === 'ok') return { kind: 'stands', price: held.sl };
  const raw = guardPrice(draft.side, input.mark, liq);
  // A liquidation is there, too near the mark (or past it) for a stop between them: said as it is, never as «none».
  if (raw === null) return { kind: 'none', why: 'near' };
  const price = onTick(draft.side, raw, input.tickUsd);
  if (inside(draft.side, input.mark, price)) return { kind: 'none', why: 'inside' };
  return { kind: 'set', price, move: state === 'past' };
}

/** A price as the ticket's field takes it, written at the market's tick: no float noise moves it by a tick. */
export function tickText(value: number, tickUsd: number | null): string {
  const places = tickPlaces(tickUsd);
  return places === null ? plainPrice(value) : value.toFixed(places);
}

/**
 * The draft the Review is built from. Whenever it carries TP/SL, a leg the person left empty keeps what Phoenix already
 * holds for the position — the two are replaced as one pair, so nothing of theirs is lifted unasked; the Guard, when it
 * sets its stop, fills the stop. Without TP/SL and without the Guard the draft goes as it is (no leg is touched).
 */
export function ticketDraft<T extends Draft>(draft: T, plan: GuardPlan, held: Held, tickUsd: number | null): T {
  const keep = held && held.whole && held.side === draft.side ? held : null;
  if (plan.kind === 'set') {
    const tp = draft.tpsl && draft.tp.trim() ? draft.tp : keep?.tp != null ? tickText(keep.tp, tickUsd) : '';
    /* The Guard's stop guards the whole position, whatever share the person's own stop would have taken. */
    return { ...draft, tpsl: true, tp, sl: tickText(plan.price, tickUsd), slPercent: 100 };
  }
  if (!draft.tpsl || draft.type !== 'market' || !keep) return draft;
  return {
    ...draft,
    tp: draft.tp.trim() ? draft.tp : keep.tp != null ? tickText(keep.tp, tickUsd) : '',
    sl: draft.sl.trim() ? draft.sl : keep.sl != null ? tickText(keep.sl, tickUsd) : '',
  };
}

/**
 * The Guard for a position that is already open: `set` — it has no stop and the Guard can place one; `move` — its stop
 * stands at or past the liquidation (collateral out, funding, the cross account's other positions) and no longer guards;
 * `ok` — a stop guards it; `none` — nothing to place (no liquidation price, the mark already at the trigger, or triggers
 * this view does not hold whole).
 */
export type PositionGuard = Readonly<{ kind: 'set' | 'move'; price: number }> | Readonly<{ kind: 'ok' | 'none' }>;

export function positionGuard(side: Side, entry: number | null, mark: number | null, liquidation: number | null, sl: number | null, tickUsd: number | null, whole = true): PositionGuard {
  const state = stopState(side, sl, liquidation);
  if (state === 'ok') return { kind: 'ok' };
  if (!whole) return { kind: 'none' };
  const raw = guardPrice(side, entry, liquidation);
  if (raw === null) return { kind: 'none' };
  const price = onTick(side, raw, tickUsd);
  if (inside(side, mark, price)) return { kind: 'none' };
  return { kind: state === 'past' ? 'move' : 'set', price };
}
