import { digits } from '../../../city/lib/i18n/dict.ts';
import type { Lang } from '../../../city/lib/i18n/langs.ts';
import type { MarketMetrics } from '../../../lib/futures-brief/types.ts';
import { changeText, changeTone, priceText, usdText } from '../../ui/figures.ts';
import { depthCost, fundingOf, moveOf, type ColumnId, type MoveWindow } from './view.ts';

/**
 * A screener cell as the eye reads it: the engine's figure in the language's own way, or «—» where the engine read
 * none — never a zero. Pure: the screen draws it, the tests read it.
 */

export const DASH = '—';

export type CellText = Readonly<{ text: string; tone?: 'up' | 'down'; short?: boolean }>;

const none: CellText = { text: DASH };

/** A fraction as a per cent: 0.034 → «3.4%». */
export const percentText = (fraction: number, lang: Lang, places = 1): string => digits(`${(fraction * 100).toFixed(places)}%`, lang);

/** A per cent already, signed: 12.3 → «+12.3%», −4 → «−4.0%». */
export function signedPercent(percent: number, lang: Lang, places = 1): string {
  const size = Math.abs(percent).toFixed(places);
  /* A rate that rounds to nothing carries no sign: «0.0%», never «+0.0%». */
  if (Number(size) === 0) return digits(`${size}%`, lang);
  return digits(`${percent >= 0 ? '+' : '−'}${size}%`, lang);
}

/** A volume against its usual hour: «×2.4»; a tenfold and more without its tenth, a tenth and less to a hundredth. */
export const ratioText = (ratio: number, lang: Lang): string => digits(`×${ratio >= 10 ? ratio.toFixed(0) : ratio >= 0.1 ? ratio.toFixed(1) : ratio.toFixed(2)}`, lang);

/** A move, a fraction, as a signed per cent in its tone. */
export function moveCell(fraction: number | null, lang: Lang): CellText {
  if (fraction === null || !Number.isFinite(fraction)) return none;
  return { text: changeText(fraction * 100, lang), tone: changeTone(fraction * 100) };
}

export function priceCell(market: Pick<MarketMetrics, 'price'>, lang: Lang): CellText {
  return market.price ? { text: priceText(market.price.value, lang) } : none;
}

export function changeCell(market: Pick<MarketMetrics, 'move5m' | 'move1h' | 'move24h'>, window: MoveWindow, lang: Lang): CellText {
  return moveCell(moveOf(market, window), lang);
}

export function volumeCell(market: Pick<MarketMetrics, 'volume24hUsd'>, lang: Lang): CellText {
  return market.volume24hUsd ? { text: usdText(market.volume24hUsd.value, lang) } : none;
}

export function burstCell(market: Pick<MarketMetrics, 'volumeRatio1h'>, lang: Lang): CellText {
  return market.volumeRatio1h ? { text: ratioText(market.volumeRatio1h.value, lang) } : none;
}

export function volatilityCell(market: Pick<MarketMetrics, 'volatilityDay'>, lang: Lang): CellText {
  return market.volatilityDay ? { text: percentText(market.volatilityDay.value, lang) } : none;
}

export function openInterestCell(market: Pick<MarketMetrics, 'openInterestUsd'>, lang: Lang): CellText {
  return market.openInterestUsd ? { text: usdText(market.openInterestUsd.value, lang) } : none;
}

export function openInterestChangeCell(market: Pick<MarketMetrics, 'openInterestChange'>, lang: Lang): CellText | null {
  return market.openInterestChange ? moveCell(market.openInterestChange.value, lang) : null;
}

export function fundingCell(market: Pick<MarketMetrics, 'fundingNowAnnualPercent' | 'fundingAnnualPercent'>, lang: Lang): CellText {
  const ours = fundingOf(market);
  return ours === null ? none : { text: signedPercent(ours, lang) };
}

/** What a market order of the book's size costs; `short` — the visible book cannot fill it. */
export function depthCell(market: Pick<MarketMetrics, 'depth'>, lang: Lang): CellText {
  const depth = depthCost(market);
  if (!depth) return none;
  return depth.complete ? { text: percentText(depth.cost, lang, 2) } : { text: '', short: true };
}

/** A column's figure for a market, as the table's cell reads it; the market's own column answers with its price. */
export function columnCell(market: MarketMetrics, column: ColumnId, lang: Lang): CellText {
  switch (column) {
    case 'market':
    case 'price':
      return priceCell(market, lang);
    case 'change5m':
      return changeCell(market, '5m', lang);
    case 'change1h':
      return changeCell(market, '1h', lang);
    case 'change24h':
      return changeCell(market, '24h', lang);
    case 'volume':
      return volumeCell(market, lang);
    case 'burst':
      return burstCell(market, lang);
    case 'volatility':
      return volatilityCell(market, lang);
    case 'oi':
      return openInterestCell(market, lang);
    case 'funding':
      return fundingCell(market, lang);
    case 'depth':
      return depthCell(market, lang);
  }
}

/** A span of time, short: under an hour and a half in minutes to the nearest five, from there in whole hours. */
export function spanOf(ms: number | null): { unit: 'min' | 'h'; count: number } | null {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return null;
  const minutes = ms / 60_000;
  if (minutes < 90) return { unit: 'min', count: Math.max(5, Math.round(minutes / 5) * 5) };
  return { unit: 'h', count: Math.round(minutes / 60) };
}

/** The span most of the markets' open-interest changes are over, ms; null when none carries one. */
export function usualSpan(markets: readonly Pick<MarketMetrics, 'openInterestChange' | 'openInterestSpanMs'>[]): number | null {
  const counts = new Map<string, { ms: number; count: number }>();
  for (const market of markets) {
    const span = market.openInterestChange ? spanOf(market.openInterestSpanMs) : null;
    if (!span || market.openInterestSpanMs === null) continue;
    const key = `${span.count}${span.unit}`;
    const kept = counts.get(key);
    counts.set(key, { ms: kept?.ms ?? market.openInterestSpanMs, count: (kept?.count ?? 0) + 1 });
  }
  let best: { ms: number; count: number } | null = null;
  for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
  return best?.ms ?? null;
}
