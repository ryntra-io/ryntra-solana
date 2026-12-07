/**
 * The person's futures on the core chart: the open position with its entry and liquidation, the resting
 * orders with a cancel on each line, and the ticket's own limit, take profit and stop loss as dashed lines a drag moves.
 * Pure: the rows the account already reads and the ticket's draft go in, the chart's `TradingLayerState` comes out.
 */
import type { Instrument, OrderLine, PositionLines, PriceBasis, TradingLayerState } from '@ryntra/core/adapters';
import type { OrderRow, PositionRow } from '../../city/lib/exchange/account.ts';
import type { Draft } from '../../city/lib/exchange/ticket.ts';

/** The ticket's own lines: a drag on one of them sets that field of the ticket. */
export const TICKET_LINES = {
  entry: 'ticket-entry',
  tp: 'ticket-tp',
  sl: 'ticket-sl',
  scaleFrom: 'ticket-scale-from',
  scaleTo: 'ticket-scale-to',
} as const;
export type TicketField = 'price' | 'tp' | 'sl' | 'scaleFrom' | 'scaleTo';

/** The ticket field a dragged line sets; null for a line that is not the ticket's. */
export function ticketFieldOf(line: string): TicketField | null {
  if (line === TICKET_LINES.entry) return 'price';
  if (line === TICKET_LINES.tp) return 'tp';
  if (line === TICKET_LINES.sl) return 'sl';
  if (line === TICKET_LINES.scaleFrom) return 'scaleFrom';
  if (line === TICKET_LINES.scaleTo) return 'scaleTo';
  return null;
}

/** The decimals a step is written with: "0.001" → 3, "1" → 0, "1e-7" → 7. */
export function placesOf(step: string): number {
  const exp = /e-(\d+)$/i.exec(step);
  if (exp) return Number(exp[1]);
  const dot = step.indexOf('.');
  return dot < 0 ? 0 : step.length - dot - 1;
}

/** A positive number as a plain decimal at the step's places; null for anything else. */
export function decimalAt(value: number | null | undefined, step: string): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const text = value.toFixed(Math.min(placesOf(step), 12));
  return Number(text) > 0 ? text : null;
}

/** A price the person typed, as the chart reads it; null when it is no positive price. */
function typed(text: string, step: string): string | null {
  const value = Number(text.trim().replace(',', '.'));
  return text.trim() ? decimalAt(value, step) : null;
}

const symbolKey = (symbol: string): string => symbol.trim().toUpperCase().replace(/-PERP$/, '');

type LineBase = Pick<OrderLine, 'trigger_kind' | 'tif' | 'leg' | 'refusal'>;
const BASE: LineBase = { trigger_kind: null, tif: null, leg: 0, refusal: null };

/** A resting order as a line: its role from Phoenix's own words, its cancel by the row's key. */
export function orderLine(row: OrderRow, step: string, lot: string, cancelling: boolean): OrderLine | null {
  const price = decimalAt(row.price, step);
  if (!price) return null;
  const role: OrderLine['role'] = row.leg === 'tp' ? 'take_profit' : row.leg === 'sl' ? 'stop_loss' : row.stop ? 'stop' : 'limit';
  const size = decimalAt(row.size, lot) ?? '0';
  return {
    ...BASE,
    id: row.key,
    role,
    state: cancelling ? 'cancelling' : 'resting',
    side: row.side,
    price,
    trigger: role === 'limit' ? null : price,
    size,
    remaining: size,
    reduce_only: row.reduceOnly,
    // Every order in this account is the person's own: the key names it, so no «placed elsewhere» label.
    intent_id: row.key,
  };
}

/** The open position: signed size, entry, Phoenix's liquidation price and the result at the mark. */
export function positionLines(row: PositionRow, step: string, lot: string): PositionLines | null {
  const entry = decimalAt(row.entry, step);
  const held = decimalAt(row.size, lot);
  if (!entry || !held || row.entry === null || row.size === null) return null;
  const margin = row.leverage && row.leverage > 0 ? (row.entry * row.size) / row.leverage : null;
  const pnl = row.pnlUsd ?? 0;
  return {
    size: row.side === 'long' ? held : `-${held}`,
    entry,
    liquidation: decimalAt(row.liquidationUsd, step),
    break_even: null,
    leverage: row.leverage,
    pnl: {
      quote: pnl.toFixed(2),
      percent: margin ? ((pnl / margin) * 100).toFixed(2) : '0',
      percent_of: margin ? 'margin' : 'notional',
      pips: '0',
      after_fees: false,
      estimate: true,
    },
    // Phoenix liquidates and counts the result on its mark: the chart counts it on the line as the mark moves.
    liquidation_kind: 'mark',
    pnl_kind: 'mark',
  };
}

export type ScaleLinePreview = Readonly<{ priceUsd: number; sizeUnits: string }>;

/** The ticket's own lines: a limit's price, scale ladder rungs, and the take profit and stop loss it carries. */
export function draftLines(draft: Draft, step: string, size: string | null, scaleRungs?: readonly ScaleLinePreview[] | null): OrderLine[] {
  if (!draft.side) return [];
  const opens: OrderLine['side'] = draft.side === 'long' ? 'buy' : 'sell';
  const closes: OrderLine['side'] = opens === 'buy' ? 'sell' : 'buy';
  const amount = size ?? '0';
  const out: OrderLine[] = [];
  const draftOf = (id: string, role: OrderLine['role'], side: OrderLine['side'], price: string, reduce: boolean, qty: string = amount): OrderLine => ({
    ...BASE,
    id,
    role,
    state: 'draft',
    side,
    price,
    trigger: role === 'limit' ? null : price,
    size: qty,
    remaining: qty,
    reduce_only: reduce,
    intent_id: null,
  });
  if (draft.type === 'scale') {
    const scaleSide: OrderLine['side'] = draft.scaleReduceOnly ? closes : opens;
    if (scaleRungs && scaleRungs.length >= 2) {
      scaleRungs.forEach((rung, idx) => {
        const p = decimalAt(rung.priceUsd, step);
        if (!p) return;
        const id = idx === 0 ? TICKET_LINES.scaleFrom : idx === scaleRungs.length - 1 ? TICKET_LINES.scaleTo : `ticket-scale-${idx}`;
        out.push(draftOf(id, 'limit', scaleSide, p, draft.scaleReduceOnly, rung.sizeUnits));
      });
      return out;
    }
    const fromVal = Number(draft.scaleFrom.trim().replace(',', '.'));
    const toVal = Number(draft.scaleTo.trim().replace(',', '.'));
    const fromPrice = typed(draft.scaleFrom, step);
    const toPrice = typed(draft.scaleTo, step);
    if (fromPrice && toPrice && Number.isFinite(fromVal) && Number.isFinite(toVal) && fromVal !== toVal) {
      const count = Math.min(20, Math.max(2, Math.floor(draft.scaleCount || 2)));
      for (let i = 0; i < count; i += 1) {
        const val = fromVal + ((toVal - fromVal) * i) / (count - 1);
        const p = decimalAt(val, step);
        if (!p) continue;
        const id = i === 0 ? TICKET_LINES.scaleFrom : i === count - 1 ? TICKET_LINES.scaleTo : `ticket-scale-${i}`;
        out.push(draftOf(id, 'limit', scaleSide, p, draft.scaleReduceOnly, '0'));
      }
      return out;
    }
    if (fromPrice) out.push(draftOf(TICKET_LINES.scaleFrom, 'limit', scaleSide, fromPrice, draft.scaleReduceOnly, '0'));
    if (toPrice) out.push(draftOf(TICKET_LINES.scaleTo, 'limit', scaleSide, toPrice, draft.scaleReduceOnly, '0'));
    return out;
  }
  const entry = draft.type === 'limit' ? typed(draft.price, step) : null;
  if (entry) out.push(draftOf(TICKET_LINES.entry, 'limit', opens, entry, false));
  if (draft.tpsl) {
    const tp = typed(draft.tp, step);
    const sl = typed(draft.sl, step);
    if (tp) out.push(draftOf(TICKET_LINES.tp, 'take_profit', closes, tp, true));
    if (sl) out.push(draftOf(TICKET_LINES.sl, 'stop_loss', closes, sl, true));
  }
  return out;
}

export type ChartTradingInput = Readonly<{
  instrument: Instrument;
  view: PriceBasis;
  symbol: string;
  positions: readonly PositionRow[];
  orders: readonly OrderRow[];
  draft: Draft | null;
  /** The ticket's size in the base asset, at the lot's places; null while none is entered. */
  draftSize: string | null;
  /** Planned scale rungs when `draft.type === 'scale'`. */
  scaleRungs?: readonly ScaleLinePreview[] | null;
  /** Phoenix's mark now, for the result on the entry line and the liquidation distance. */
  mark: number | null;
  /** The keys of the orders whose cancel is on its way. */
  cancelling: ReadonlySet<string>;
  /** One side's fee in bps — Phoenix's taker fee and the builder's — as the ticket counts it; null while unknown. */
  feeBps: number | null;
}>;

/** A fee in bps as the chart's fraction of the notional; none outside 0 … 100 %. */
export function feeRateOf(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps) || bps < 0 || bps >= 10_000) return null;
  return (bps / 10_000).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * The trading layer for one market. Phoenix moves a resting order only by a cancel and a new order, so the layer reads
 * the market as a non-perpetual's rules: a resting line stays where Phoenix holds it and its × cancels it; the ticket's
 * own dashed lines move with a drag and set the ticket. The chart sends nothing: the ticket's button places the order.
 */
export function chartTrading(input: ChartTradingInput): TradingLayerState {
  const { instrument } = input;
  const key = symbolKey(input.symbol);
  const step = instrument.tick;
  const lot = instrument.lot;
  const own = (symbol: string) => symbolKey(symbol) === key;
  // The cross-margin position first: the one Ryntra manages (Phoenix may hold an isolated one beside it).
  const held = input.positions.filter((row) => own(row.symbol)).sort((a, b) => Number(b.manageable) - Number(a.manageable))[0] ?? null;
  const resting = input.orders.filter((row) => own(row.symbol)).flatMap((row) => orderLine(row, step, lot, input.cancelling.has(row.key)) ?? []);
  const drafts = input.draft ? draftLines(input.draft, step, input.draftSize, input.scaleRungs) : [];
  const mark = decimalAt(input.mark, step);
  // The result on each line is counted after the fee in and out, as the ticket's own figures are.
  const fee = feeRateOf(input.feeBps);
  return {
    instrument: { ...instrument, kind: 'spot' },
    view: input.view,
    lines: [...resting, ...drafts],
    position: held ? positionLines(held, step, lot) : null,
    tradable: true,
    not_tradable_reason: null,
    armed: false,
    ...(mark ? { prices: { mark } } : {}),
    ...(fee ? { fee_rate: fee } : {}),
    new_orders: null,
  };
}
