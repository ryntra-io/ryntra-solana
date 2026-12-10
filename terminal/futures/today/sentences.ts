import { dateText, digits } from '../../../city/lib/i18n/dict.ts';
import type { Lang } from '../../../city/lib/i18n/langs.ts';
import type { BriefSource, Candidate, Figure, PlanDraft, Reason, Risk } from '../../../lib/futures-brief/types.ts';
import { dollars, leverageText, percentText } from '../figures.ts';
import type { TODAY } from './words.ts';

/**
 * The day's analysis in the screen's own sentences: each reason, risk and part of a plan by its code, with the engine's
 * figures written for the eye. Nothing is counted here beyond writing a number in the language's way: a sentence the
 * figures do not support is not said. Pure.
 */

export type TodayWords = (typeof TODAY)['en'];

/** The decimals a plan's prices are written with: as many as its prices carry (they stand on the market's tick), 2 to 8. */
export function placesOf(values: readonly number[]): number {
  let most = 2;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    for (let places = 0; places <= 8; places += 1) {
      if (Math.abs(Number(value.toFixed(places)) - value) < 1e-10) {
        most = Math.max(most, places);
        break;
      }
      if (places === 8) most = 8;
    }
  }
  return Math.min(8, most);
}

/** The decimals of a candidate's prices. */
export const planPlaces = (plan: Pick<PlanDraft, 'entry' | 'stop' | 'target'>): number => placesOf([plan.entry.low, plan.entry.high, plan.stop, plan.target]);

/** A price at the plan's decimals: «$0.24869», «$1,744.80» — «$0,24869», «$1 744,80» in Ukrainian. */
export function priceAt(value: number | null | undefined, places: number, lang: Lang): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return '—';
  return digits(`$${value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`, lang);
}

/** A zone «$0.24777–$0.24869». */
export const zoneText = (plan: Pick<PlanDraft, 'entry'>, places: number, lang: Lang): string => `${priceAt(plan.entry.low, places, lang)}–${priceAt(plan.entry.high, places, lang)}`;

/** A fraction as a signed per cent: 0.0123 → «+1.23%». */
const moveText = (fraction: number, lang: Lang): string => percentText(fraction * 100, lang, 2, true);

/** A count of usual moves, a ratio: «2.4×». */
const timesText = (value: number, lang: Lang): string => digits(`${value >= 10 ? value.toFixed(0) : value.toFixed(1)}×`, lang);

/** Dollars short: «$52K», «$1.2M». */
function shortUsd(value: number, lang: Lang): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const text = abs >= 1e9 ? `$${(abs / 1e9).toFixed(2)}B` : abs >= 1e6 ? `$${(abs / 1e6).toFixed(1)}M` : abs >= 1e3 ? `$${(abs / 1e3).toFixed(1)}K` : `$${abs.toFixed(0)}`;
  return digits(text.replace(/\.0(?=[KMB])/, ''), lang);
}

/** A size in the market's asset: «45,248 JUP». */
export function sizeText(units: number, symbol: string, lang: Lang): string {
  if (!Number.isFinite(units)) return '—';
  return digits(`${units.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${symbol}`, lang);
}

/** A moment as the clock says it, with the day when it is not today. */
function momentText(at: number, now: number, lang: Lang): string {
  const same = new Date(at).toDateString() === new Date(now).toDateString();
  return dateText(at, same ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang);
}

const value = (figures: Readonly<Record<string, Figure>>, key: string): number | null => {
  const figure = figures[key];
  return figure && Number.isFinite(figure.value) ? figure.value : null;
};

/** A reason in a sentence, or null when its figures are not all there. */
export function reasonLine(reason: Reason, places: number, w: TodayWords, lang: Lang): string | null {
  const f = reason.figures;
  switch (reason.code) {
    case 'MOVE_1H': {
      const move = value(f, 'move1h');
      const z = value(f, 'z');
      return move === null || z === null ? null : w.reasonMove1h(moveText(move, lang), timesText(z, lang));
    }
    case 'MOVE_24H': {
      const move = value(f, 'move24h');
      const z = value(f, 'z');
      return move === null || z === null ? null : w.reasonMove24h(moveText(move, lang), timesText(z, lang));
    }
    case 'VOLUME_SPIKE': {
      const ratio = value(f, 'volumeRatio1h');
      const volume = value(f, 'volume1hUsd');
      return ratio === null || volume === null ? null : w.reasonVolume(timesText(ratio, lang), shortUsd(volume, lang));
    }
    case 'NEAR_LEVEL': {
      const level = value(f, 'level');
      const touches = value(f, 'touches');
      return level === null || touches === null ? null : w.reasonLevel(priceAt(level, places, lang), digits(String(Math.round(touches)), lang));
    }
    case 'DAY_BREAK': {
      const level = value(f, 'level');
      const price = value(f, 'price');
      if (level === null || price === null) return null;
      return price >= level ? w.reasonBreakUp(priceAt(level, places, lang)) : w.reasonBreakDown(priceAt(level, places, lang));
    }
    case 'FUNDING_EXTREME': {
      const rate = value(f, 'fundingAnnualPercent');
      return rate === null ? null : w.reasonFunding(percentText(rate, lang, 1, true));
    }
    case 'FUNDING_GAP': {
      const gap = value(f, 'deviationPoints');
      const median = value(f, 'venuesMedian');
      return gap === null || median === null ? null : w.reasonFundingGap(percentText(gap, lang, 1, true), percentText(median, lang, 1, true));
    }
    case 'OI_CHANGE': {
      const change = value(f, 'openInterestChange');
      return change === null ? null : w.reasonOpen(moveText(change, lang));
    }
  }
}

/** A risk in a sentence, or null when its figures are not all there. */
export function riskLine(risk: Risk, places: number, now: number, w: TodayWords, lang: Lang): string | null {
  const f = risk.figures;
  switch (risk.code) {
    case 'FUNDING_AGAINST': {
      const cost = value(f, 'costPerDayUsd');
      return cost === null ? null : w.riskFunding(dollars(Math.abs(cost), lang));
    }
    case 'EARNINGS_SOON': {
      const at = value(f, 'earningsAt');
      return at === null ? null : w.riskEarnings(momentText(at, now, lang));
    }
    case 'SESSION_CHANGE_SOON': {
      const at = value(f, 'transitionAt');
      return at === null ? null : w.riskSession(momentText(at, now, lang));
    }
    case 'THIN_BOOK': {
      const slip = value(f, 'entrySlippage');
      return slip === null ? null : w.riskThin(percentText(slip * 100, lang, 2));
    }
    case 'BOOK_SHORT': {
      const notional = value(f, 'notionalUsd');
      return notional === null ? null : w.riskBookShort(shortUsd(notional, lang));
    }
    case 'LIQUIDATION_NEAR_STOP': {
      const leverage = value(f, 'maxLeverage');
      const liquidation = value(f, 'liquidationAtMaxLeverage');
      return leverage === null || liquidation === null ? null : w.riskLiquidation(leverageText(leverage, lang), priceAt(liquidation, places, lang));
    }
    case 'COSTS_HIGH': {
      const usd = value(f, 'costsUsd');
      const share = value(f, 'costsOfRisk');
      return usd === null || share === null ? null : w.riskCosts(dollars(usd, lang), percentText(share * 100, lang, 0));
    }
    case 'WIDE_STOP': {
      const distance = value(f, 'stopDistance');
      return distance === null ? null : w.riskWideStop(percentText(distance * 100, lang, 1));
    }
  }
}

/** The card's one line of «why»: its strongest reason that can be said. */
export function whyLine(candidate: Pick<Candidate, 'reasons' | 'plan'>, w: TodayWords, lang: Lang): string {
  const places = planPlaces(candidate.plan);
  for (const reason of candidate.reasons) {
    const line = reasonLine(reason, places, w, lang);
    if (line) return line;
  }
  return methodLine(candidate.plan, w);
}

/** What idea the plan follows. */
export const methodLine = (plan: Pick<PlanDraft, 'method'>, w: TodayWords): string => (plan.method === 'level_bounce' ? w.ideaMethodBounce : plan.method === 'breakout' ? w.ideaMethodBreak : w.ideaMethodMomentum);

/** How the plan enters, by where the price stands against its zone. */
export function entryLine(plan: Pick<PlanDraft, 'entry' | 'priceVsZone' | 'entryPrice'>, places: number, w: TodayWords, lang: Lang): string {
  const zone = zoneText(plan, places, lang);
  if (plan.priceVsZone.where === 'in') return w.entryNow(zone);
  if (plan.priceVsZone.where === 'target_side') return w.entryRest(priceAt(plan.entryPrice, places, lang), zone);
  return w.entryWait(zone);
}

/** What idea the plan follows, in a few words. */
export const methodShort = (plan: Pick<PlanDraft, 'method'>, w: TodayWords): string => (plan.method === 'level_bounce' ? w.methodShortBounce : plan.method === 'breakout' ? w.methodShortBreak : w.methodShortMomentum);

/** Where the idea is wrong, in a sentence: the stop and what it stands past. */
export const stopLine = (plan: Pick<PlanDraft, 'stop' | 'stopRule'>, places: number, w: TodayWords, lang: Lang): string => {
  const stop = priceAt(plan.stop, places, lang);
  return plan.stopRule === 'level_cancel' ? w.stopLevel(stop) : w.stopAtr(stop);
};

/** Where the plan takes its result, in a sentence: the target, what it stands at, and the reward over the risk. */
export const targetLine = (plan: Pick<PlanDraft, 'target' | 'targetRule' | 'rewardRisk'>, places: number, w: TodayWords, lang: Lang): string => {
  const rr = digits(plan.rewardRisk.toFixed(1), lang);
  const target = priceAt(plan.target, places, lang);
  return plan.targetRule === 'level' ? w.targetLevel(target, rr) : plan.targetRule === 'prev_day_extreme' ? w.targetDay(target, rr) : w.targetR(target, rr);
};

/**
 * The plan in its three parts — why I enter, where I am wrong, what I risk — each its figure and one line under it: the
 * order and the idea; the stop and the target with its reward; about what is lost at the stop, and the fees as a figure
 * of their own. Everything else — the sentences, the size, the leverage, the funding — stands behind the card's one
 * disclosure.
 */
export type PlanLines = Readonly<{ why: readonly [string, string]; wrong: readonly [string, string]; risk: readonly [string, string] }>;

export function planLines(candidate: Pick<Candidate, 'symbol' | 'plan'>, w: TodayWords, lang: Lang): PlanLines {
  const plan = candidate.plan;
  const places = planPlaces(plan);
  const entry = plan.priceVsZone.where === 'in' ? w.entryShortNow(zoneText(plan, places, lang)) : plan.priceVsZone.where === 'target_side' ? w.entryShortRest(priceAt(plan.entryPrice, places, lang)) : w.entryShortWait;
  return {
    why: [entry, methodShort(plan, w)],
    wrong: [w.stopShort(priceAt(plan.stop, places, lang)), w.targetShort(priceAt(plan.target, places, lang), digits(plan.rewardRisk.toFixed(1), lang))],
    risk: [w.riskShort(dollars(plan.riskUsd, lang)), plan.feesUsd !== null ? w.feesShort(dollars(plan.feesUsd, lang)) : w.feesUnknown],
  };
}

/** Whose a number is, in words. */
export function sourceName(source: BriefSource, w: TodayWords): string {
  switch (source) {
    case 'phoenix.markets':
      return w.srcMarkets;
    case 'phoenix.stats':
      return w.srcStats;
    case 'phoenix.candles.5m':
      return w.srcBars5;
    case 'phoenix.candles.1h':
      return w.srcBars60;
    case 'phoenix.book':
      return w.srcBook;
    case 'phoenix.funding':
      return w.srcFunding;
    case 'phoenix.snapshots':
      return w.srcEarlier;
    case 'ryntra.builder':
      return w.srcBuilder;
    case 'cross.coingecko':
      return w.srcCoingecko;
    default:
      return w.srcVenues;
  }
}

/** A figure's «i»: whose it is and when it was read. */
export const sourceLine = (figure: Pick<Figure, 'source' | 'at'>, w: TodayWords, lang: Lang): string => w.sourceAt(sourceName(figure.source, w), dateText(figure.at, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }, lang));

/** The figures behind a set of reasons or risks, each source once with its newest time: what the «i» of a block says. */
export function sourcesOf(figures: readonly Pick<Figure, 'source' | 'at'>[]): readonly Pick<Figure, 'source' | 'at'>[] {
  const newest = new Map<BriefSource, number>();
  for (const figure of figures) newest.set(figure.source, Math.max(newest.get(figure.source) ?? 0, figure.at));
  return [...newest.entries()].map(([source, at]) => ({ source, at }));
}
