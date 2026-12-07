import { priceQuestionOf, type PriceQuestion } from '../../../lib/predictions/explain/question.ts';
import { symbolKey } from '../../../lib/phoenix/market-data.ts';
import type { ShelfSummary } from '../../../lib/predictions/shelf/types.ts';
import { futuresHref } from '../market.ts';
import { FLOOR_LEAD_MS, floorMarket, floorPick } from './floor.ts';

/**
 * A perp with a floor by address — pure. `/futures/SOL?side=long&floor=1` opens the market's ticket on a market order with
 * «With a floor» on, the floor the ticket finds itself; `&floor=<market>` names the pm-AMM market to take, while it is
 * still open and its line stands on the position's losing side — else the ticket finds one as with `floor=1`. The screen
 * reads the parts once and takes them out of the address.
 */

export type FloorSide = 'long' | 'short';

export type FloorAsk = Readonly<{
  /** The side asked; null — the ticket's own. */
  side: FloorSide | null;
  /** The market named; null — any that fits. */
  market: string | null;
}>;

/** The address parts the floor reads. */
export const FLOOR_PARTS = ['side', 'floor'] as const;

/** A Solana address as a market is named: base58, 32 to 44 characters. */
const MARKET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The ticket of `symbol`'s perp on `side` with a floor — on `market` when one is named and well formed. */
export function floorHref(symbol: string, side: FloorSide, market: string | null = null): string {
  const named = market !== null && MARKET.test(market) ? market : '1';
  return `${futuresHref(symbol)}?side=${side}&floor=${encodeURIComponent(named)}`;
}

/** What an address's query asks for the floor, or null when it asks none (no `floor`, or one that is no `1` and no market). */
export function floorAsked(search: string): FloorAsk | null {
  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const floor = query.get('floor')?.trim() ?? null;
  if (!floor) return null;
  const market = floor === '1' ? null : MARKET.test(floor) ? floor : undefined;
  if (market === undefined) return null;
  const side = query.get('side')?.trim().toLowerCase() ?? null;
  return { side: side === 'long' || side === 'short' ? side : null, market };
}

/** The address with the floor's parts taken out once read, a `floor` there at all; its other parts and fragment stay. */
export function withoutFloor(href: string): string {
  const url = new URL(href);
  if (!url.searchParams.has('floor')) return href;
  for (const part of FLOOR_PARTS) url.searchParams.delete(part);
  return url.href;
}

/**
 * Whether a floor stands for `symbol`'s perp on `side` now: an open pm-AMM market the ticket would take. Without a mark
 * yet, any open market on the coin decided by the price at its end, «above» or «below», ending past the floor's lead.
 */
export function floorOpen(rows: readonly ShelfSummary[], symbol: string, side: FloorSide, mark: number | null, nowMs: number): boolean {
  if (mark !== null && mark > 0) return floorPick(rows, symbol, side, mark, nowMs, null) !== null;
  const key = symbolKey(symbol);
  return rows.some((row) => {
    const summary = row.summary;
    if (!floorMarket(row)) return false;
    const endMs = summary.endDate ? Date.parse(summary.endDate) : Number.NaN;
    if (!Number.isFinite(endMs) || endMs - nowMs <= FLOOR_LEAD_MS) return false;
    const question = priceQuestionOf(summary.leadingQuestion ?? null) ?? priceQuestionOf(summary.title);
    return Boolean(question && symbolKey(question.asset) === key && !question.touch && (question.kind === 'above' || question.kind === 'below') && 'usd' in question.threshold);
  });
}

/**
 * The «With a floor» switch and who turned it on. A request (a sentence or an address) that asks for a floor turns it on
 * and marks it as the request's; the next request without a floor turns off exactly that, so a ticket for another trade
 * never carries a bet nobody asked for. A floor the person turned on by hand stays theirs whatever is said next.
 */
export type FloorSwitch = Readonly<{
  on: boolean;
  /** The market a request asked a floor for; null — none now. */
  asked: Readonly<{ symbol: string }> | null;
  /** The switch is on because a request turned it on, not the person's own tap. */
  byAsk: boolean;
}>;

/** A request: with a floor for `symbol`, or (null) without one. */
export function askSwitch(st: FloorSwitch, symbol: string | null): FloorSwitch {
  if (symbol) return { on: true, asked: { symbol }, byAsk: st.on ? st.byAsk : true };
  return st.byAsk ? { on: false, asked: null, byAsk: false } : { on: st.on, asked: null, byAsk: false };
}

/** The person's own tap: the switch is theirs from now on. */
export function tapSwitch(st: FloorSwitch, on: boolean): FloorSwitch {
  return { on, asked: st.asked, byAsk: false };
}

/**
 * Whether a market's page may offer «Perp with this floor»: only where the ticket will take this very market — an open
 * pm-AMM market of Ryntra's own (`ours`, see `floorMarket`), decided by the price at its end, «above» or «below» a line in
 * dollars, never a line touched on the way. Any other market would promise this floor and open a ticket with none.
 */
export function floorFromMarketFits(input: Readonly<{ provider: string; ours: boolean; open: boolean; market: string | null; question: PriceQuestion | null }>): boolean {
  const { provider, ours, open, market, question } = input;
  return provider === 'pm-amm' && ours && open && market !== null && question !== null && !question.touch && (question.kind === 'above' || question.kind === 'below') && 'usd' in question.threshold;
}

/** The perp a price market's line is a floor for: a long when the line stands under the price, a short when over it. */
export function floorSideOf(line: number, mark: number | null): FloorSide | null {
  if (!(line > 0) || mark === null || !(mark > 0) || line === mark) return null;
  return line < mark ? 'long' : 'short';
}
