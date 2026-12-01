/**
 * A stock's company data as its coin's page draws it: up to four tiles, each a label and one figure with a
 * short line under it. Only what Sunrise gave: a missing figure is no tile, never a zero. Pure.
 */

import type { SunriseStockFacts } from '../../../lib/core/venues/sunrise/types.ts';

export type CompanyTile = Readonly<{
  key: 'cap' | 'lastReport' | 'nextReport' | 'dividend';
  /** The figure: a sum or a date, already in the person's language. */
  value: string;
  /** The short line under it; null — none. */
  note: string | null;
}>;

type Lang = 'en' | 'uk';
type Words = Readonly<{
  eps: (eps: string, surprise: string | null) => string;
  preMarket: string;
  postMarket: string;
  duringMarket: string;
  exDate: (date: string) => string;
}>;

const NARROW_SPACE = ' ';
const MINUS = '−';

/** A date of the exchange's calendar (`YYYY-MM-DD`) as a short day and month: «27 Oct», «27 жовт.». */
export function dayText(date: string, lang: Lang): string {
  const at = Date.parse(`${date}T12:00:00Z`);
  if (!Number.isFinite(at)) return date;
  return new Intl.DateTimeFormat(lang === 'uk' ? 'uk-UA' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(at);
}

/** A number in the person's language: a comma in Ukrainian, a true minus sign. */
function numberText(value: number, places: number, lang: Lang): string {
  const text = value.toFixed(places).replace('-', MINUS);
  return lang === 'uk' ? text.replace('.', ',') : text;
}

/** A sum in dollars, short: «$85.02B» — «$85,02B» in Ukrainian. */
export function capText(usd: number, lang: Lang): string {
  const [n, unit] = usd >= 1e12 ? [usd / 1e12, 'T'] : usd >= 1e9 ? [usd / 1e9, 'B'] : usd >= 1e6 ? [usd / 1e6, 'M'] : [usd / 1e3, 'K'];
  return `$${numberText(n, 2, lang)}${unit}`;
}

/** The tiles, in the order the page draws them. */
export function companyTiles(facts: SunriseStockFacts | null, w: Words, lang: Lang): readonly CompanyTile[] {
  if (!facts) return [];
  const tiles: CompanyTile[] = [];
  if (facts.marketCapUsd !== null) tiles.push({ key: 'cap', value: capText(facts.marketCapUsd, lang), note: facts.exchange });
  if (facts.lastEarnings) {
    const surprise = facts.lastEarnings.surprisePercent;
    const surpriseText = surprise === null ? null : `${surprise > 0 ? '+' : ''}${numberText(surprise, 1, lang)}${NARROW_SPACE}%`;
    tiles.push({ key: 'lastReport', value: dayText(facts.lastEarnings.reportDate, lang), note: w.eps(numberText(facts.lastEarnings.eps, 2, lang), surpriseText) });
  }
  if (facts.nextEarnings) {
    const session = facts.nextEarnings.reportSession;
    const note = session === 'pre-market' ? w.preMarket : session === 'post-market' ? w.postMarket : session === 'during-market' ? w.duringMarket : null;
    tiles.push({ key: 'nextReport', value: dayText(facts.nextEarnings.reportDate, lang), note });
  }
  if (facts.dividend) tiles.push({ key: 'dividend', value: `$${numberText(facts.dividend.amountPerShare, 2, lang)}`, note: w.exDate(dayText(facts.dividend.exDividendDate, lang)) });
  return tiles;
}
