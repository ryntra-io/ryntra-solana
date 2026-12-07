/**
 * The shelf's one quiet figure of the exchange price's hours: whether stocks trade at the exchange's price from market
 * makers now — Sunday evening to Friday evening, New York time, less the market's holidays
 * (`lib/core/venues/dflow-equities/hours.ts`) — and when that next turns, in the person's own time. Outside them the line
 * says pools trade: it tells, it stops nothing — every stock on the shelf still trades. Pure.
 */

import { rfqWindowAt } from '../../../lib/core/venues/dflow-equities/hours.ts';

export type MarketFigure = Readonly<{ open: boolean; changesAt: number | null }>;

export function marketAt(nowMs: number): MarketFigure {
  const window = rfqWindowAt(nowMs);
  return { open: window.open, changesAt: window.changesAt };
}

/** The turn's weekday and hour as the person's own clock reads them: «Fri 20:00», «нд 03:00». */
export function turnText(changesAt: number, lang: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(lang, { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) }).format(new Date(changesAt));
}

type Words = Readonly<{ marketOpen: string; marketClosed: string; marketOpenUntil: (time: string) => string; marketClosedUntil: (time: string) => string }>;

/** The figure's one line: the state, and the turn where it is known. */
export function marketLine(w: Words, figure: MarketFigure, lang: string, timeZone?: string): string {
  if (figure.changesAt === null) return figure.open ? w.marketOpen : w.marketClosed;
  const time = turnText(figure.changesAt, lang, timeZone);
  return figure.open ? w.marketOpenUntil(time) : w.marketClosedUntil(time);
}

/** How often the open shelf reads its clock again for the figure, ms. */
export const MARKET_AGAIN_MS = 60_000;
