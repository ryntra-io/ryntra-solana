import { decimalText, type Draft } from '../../../city/lib/exchange/ticket.ts';
import { WHY_MAX, type EntryRecord } from '../../../lib/futures-journal/review-marks.ts';

/**
 * The line before an entry, counted: where the entry stands (the mark for a market order, the price typed for a
 * limit), where the person said the idea is wrong (the ticket's own stop), the dollars at risk between them for the size
 * typed — and the other way round, the size that risks the dollars the person named. Nothing here holds an order back:
 * a figure that cannot be counted is simply not shown.
 *
 * Pure.
 */

type DraftPart = Pick<Draft, 'side' | 'type' | 'price' | 'size' | 'tpsl' | 'sl'>;

const number = (text: string): number | null => {
  const plain = decimalText(text);
  const value = plain === null ? NaN : Number(plain);
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** Where the entry stands: the price typed for a limit, the mark for a market order; null when neither is known. */
export function entryOf(draft: Pick<Draft, 'type' | 'price'>, markUsd: number | null): number | null {
  if (draft.type === 'limit') return number(draft.price);
  return markUsd !== null && Number.isFinite(markUsd) && markUsd > 0 ? markUsd : null;
}

/** The ticket's own stop, as typed with its TP/SL on; null without one. */
export const stopOf = (draft: Pick<Draft, 'tpsl' | 'sl'>): number | null => (draft.tpsl ? number(draft.sl) : null);

/** The size typed in dollars; null for a share of the free margin or nothing typed. */
export const sizeUsdOf = (draft: Pick<Draft, 'size'>): number | null => (draft.size.kind === 'usd' ? number(draft.size.text) : null);

/** A stop on the side that bounds a loss: under a long's entry, over a short's. */
export function stopSides(side: Draft['side'], entry: number, stop: number): boolean {
  if (side === null) return false;
  return side === 'long' ? stop < entry : stop > entry;
}

/** The dollars a size risks between its entry and its stop. */
export function riskFor(sizeUsd: number, entry: number, stop: number): number {
  return (sizeUsd * Math.abs(entry - stop)) / entry;
}

/** The size, in dollars at the entry, that risks `riskUsd` between the entry and the stop. */
export function sizeForRisk(riskUsd: number, entry: number, stop: number): number | null {
  const way = Math.abs(entry - stop);
  if (!(riskUsd > 0) || !(way > 0) || !(entry > 0)) return null;
  return (riskUsd * entry) / way;
}

export type BeforeLine = Readonly<{
  entry: number | null;
  stop: number | null;
  /** The stop stands on the wrong side of the entry: the ticket says why already; no risk is counted from it. */
  stopWrong: boolean;
  /** The dollars at risk for the size typed; null when the size, the entry or the stop is not there. */
  riskUsd: number | null;
}>;

/** The line's figures for the draft as it stands. */
export function beforeLine(draft: DraftPart, markUsd: number | null): BeforeLine {
  const entry = entryOf(draft, markUsd);
  const stop = stopOf(draft);
  const stopWrong = entry !== null && stop !== null && !stopSides(draft.side, entry, stop);
  const size = sizeUsdOf(draft);
  const riskUsd = entry !== null && stop !== null && !stopWrong && size !== null ? riskFor(size, entry, stop) : null;
  return { entry, stop, stopWrong, riskUsd };
}

/* ------------------------------------------------------------------------------------------ the record of an entry */

/** What an order's Review says of the entry it sent: the parts a record needs. */
export type ReviewPart = Readonly<{
  symbol: string;
  side: 'long' | 'short';
  type: 'market' | 'limit';
  priceUsd: number | null;
  markUsd: number | null;
  notionalUsd: number | null;
  slUsd: number | null;
}>;

const positive = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);

/**
 * The record of an entry the ticket sent, from its own Review: when, which market and way, the list for the day as it
 * stood, the person's reason, the stop the order carries and the dollars at risk at it. The risk is counted only from a
 * stop on the side that bounds a loss.
 */
export function entryFrom(review: ReviewPart, at: number, list: readonly string[], why: string, call: number | null = null): EntryRecord {
  const entry = review.type === 'limit' ? (positive(review.priceUsd) ?? positive(review.markUsd)) : (positive(review.markUsd) ?? positive(review.priceUsd));
  const stop = positive(review.slUsd);
  const size = positive(review.notionalUsd);
  const riskUsd = entry !== null && stop !== null && size !== null && stopSides(review.side, entry, stop) ? riskFor(size, entry, stop) : null;
  return { at, symbol: review.symbol.toUpperCase(), side: review.side, list: [...list], why: why.trim().slice(0, WHY_MAX), stopUsd: stop, riskUsd, call };
}
