import type { LaunchStockPairOffer, LaunchStockPairResponse } from '../../lib/api/v1/contract.ts';
import type { Answer } from '../../city/lib/launch/engine.ts';

/**
 * «Paired with a stock» on the Launch form: which stocks a coin may be paired with now, which one stands
 * chosen, and the one line of risk said before the signature — all read from the engine's own answer
 * (`GET /api/v1/launch/stock-pair`). Every figure is the engine's: the curve's size in the stock's units, its
 * dollars at the price read, what the issuer can do as the mint states it. Nothing here counts a fee, builds or signs.
 *
 * Pure: the screen and the tests read it as it is.
 */

export type StockOffer = LaunchStockPairOffer;
export type StockPreset = LaunchStockPairResponse['preset'];

/**
 * Whether the way shows here: `reading` while the engine is asked, `closed` where it does not serve the way (its
 * emergency stop, a network without it) or no stock can be paired now, `open` with at least one stock to pick.
 */
export type StockDoor = 'reading' | 'closed' | 'open';

export type StockRead = Readonly<{ door: StockDoor; offers: readonly StockOffer[]; preset: StockPreset | null }>;

export const STOCK_UNREAD: StockRead = Object.freeze({ door: 'reading', offers: [], preset: null });

/** The stocks a coin may be paired with now: the engine's open ones, by symbol — a closed one is never offered. */
export function stocksOffered(offers: readonly StockOffer[]): readonly StockOffer[] {
  return offers.filter((offer) => offer.state === 'OPEN' && offer.threshold !== null && offer.honesty !== null).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** The engine's answer as the form reads it: the open stocks and the preset's terms, or a door that is shut. */
export function stockReadOf(answer: Answer<LaunchStockPairResponse> | null): StockRead {
  if (answer === null) return STOCK_UNREAD;
  if (!answer.ok) return { door: 'closed', offers: [], preset: null };
  const offers = stocksOffered(answer.data.stocks);
  return { door: offers.length ? 'open' : 'closed', offers, preset: answer.data.preset };
}

/** The stock the form stands on: the one picked while it is still offered, else the first offered; null — none. */
export function stockChosen(offers: readonly StockOffer[], mint: string | null): StockOffer | null {
  return offers.find((offer) => offer.mint === mint) ?? offers[0] ?? null;
}

/**
 * The one line of risk before the signature: the gravest thing the stock's issuer can do, or the exchange's hours —
 * in this order: the issuer has paused it now; can take it out of the pool; can pause it; can freeze an account; can
 * assign a hook that stops the pool; the exchange is closed; its hours are unknown. Null — nothing to say.
 */
export type StockRisk = 'paused' | 'take' | 'pause' | 'freeze' | 'hook' | 'closed' | 'unknown';

const RISK_ORDER: readonly (readonly [string, StockRisk])[] = [
  ['ISSUER_CAN_TAKE', 'take'],
  ['ISSUER_CAN_PAUSE', 'pause'],
  ['ISSUER_CAN_FREEZE', 'freeze'],
  ['ISSUER_CAN_SET_HOOK', 'hook'],
  ['EXCHANGE_CLOSED', 'closed'],
  ['EXCHANGE_UNKNOWN', 'unknown'],
];

export function stockRiskOf(offer: Pick<StockOffer, 'honesty'> | null): StockRisk | null {
  const honesty = offer?.honesty ?? null;
  if (!honesty) return null;
  if (honesty.paused) return 'paused';
  const risks = new Set<string>(honesty.risks);
  return RISK_ORDER.find(([code]) => risks.has(code))?.[1] ?? null;
}

/** How many more of the line's facts stand behind «i» beside the one said. */
export function stockRisksMore(offer: Pick<StockOffer, 'honesty'> | null): number {
  const count = (offer?.honesty?.risks.length ?? 0) + (offer?.honesty?.paused ? 1 : 0);
  return Math.max(0, count - 1);
}

/** The curve's size, as a launchpad says it: «160 ANT» — in the stock's own units, the dollars beside them at the price read. */
export function stockThreshold(offer: Pick<StockOffer, 'threshold' | 'symbol'> | null): Readonly<{ units: string; usd: number }> | null {
  if (!offer?.threshold) return null;
  return { units: `${offer.threshold.units} ${offer.symbol}`, usd: offer.threshold.usd };
}
