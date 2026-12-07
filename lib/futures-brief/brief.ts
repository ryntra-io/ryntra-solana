/**
 * The futures brief: every Phoenix market measured, the candidates picked with their reasons by data, five
 * at most, a draft plan for each — or a verdict: today is a day to stand aside, or too little was read to say. The
 * engine counts and the model explains: no word for a person is written here and no chance of success is
 * stated. Pure: the network is `read.server.ts`'s.
 */

import { symbolKey, type FuturesMarket } from "../phoenix/market-data.ts";
import { assetClassOf, sessionOf } from "./classes.ts";
import { dayLevels, swingLevels } from "./levels.ts";
import {
  BARS_5M_HOUR,
  MS_1H,
  MS_5M,
  MS_DAY,
  averageTrueRange,
  depthFor,
  figure,
  fundingAgainstVenues,
  fundingAnnualPercent,
  move24hOf,
  moveOver,
  openInterestChange,
  volatilityDay,
  volumeAroundClock,
  volumeBySession,
} from "./metrics.ts";
import { planFor, type Setup } from "./plan.ts";
import type {
  AssetClass,
  Brief,
  BriefBars,
  BriefInput,
  Candidate,
  ClassSummary,
  Coverage,
  Figure,
  Level,
  MarketCatalogEntry,
  MarketDeepInput,
  MarketMetrics,
  Reason,
  ReasonCode,
  Risk,
  Skipped,
} from "./types.ts";

/* -------------------------------------------------------------- the rules */

export const MAX_CANDIDATES = 5;
/** The least score a candidate needs: two reasons at their thresholds, or one far past it. */
export const MIN_SCORE = 2;
/**
 * The least of the markets the brief reads deep (`deepListOf`) that must have come, candles and book, for a brief to be
 * made: four in five. Below it the answer is `NOT_ENOUGH_READ` — never «stand aside», which is a word about the market.
 */
export const MIN_DEEP_COVERAGE = 0.8;
/**
 * The oldest a market's newest 5m bar may be for its measures to be «now»: a read is kept fifteen minutes and its open
 * bar began up to five before it. Older — Phoenix sent old candles or none: the market is not suggested and not counted read.
 */
export const CANDLES_MAX_AGE_MS = 20 * 60_000;

/**
 * Each reason's threshold and weight; strength is the measure over its threshold, counted up to three. A volume spike
 * also needs the hour itself to have traded `minUsd`: twice a quiet hour on a few thousand dollars is no signal.
 */
export const THRESHOLDS = {
  MOVE_1H: { at: 2, weight: 1 },
  MOVE_24H: { at: 2, weight: 0.6 },
  VOLUME_SPIKE: { at: 2, minUsd: 50_000, weight: 1 },
  NEAR_LEVEL: { atr: 0.5, touches: 3, weight: 1.2 },
  DAY_BREAK: { atr: 0.1, fresh: 1.5, weight: 1 },
  FUNDING_EXTREME: { at: 30, weight: 0.5 },
  FUNDING_GAP: { at: 15, weight: 0.7 },
  OI_CHANGE: { at: 0.05, weight: 0.6 },
} as const;

const RISK_EARNINGS_MS = 2 * MS_DAY;
const RISK_SESSION_MS = 2 * MS_1H;
const RISK_THIN_ENTRY = 0.002;
/** Fees in and out and the entry's book cost over the plan's risk. */
const RISK_COSTS = 0.15;
/** A day of funding the plan's side pays, over the plan's risk. */
const RISK_FUNDING_OF_RISK = 0.05;

/* ------------------------------------------------------------- the measures */

const markBars = (deep: MarketDeepInput | undefined) => ({ m5: deep?.candles5m ?? [], h1: deep?.candles1h ?? [] });

/** One market's measures from the markets read and, where made, its deep reads. */
export function metricsOf(market: FuturesMarket, entry: MarketCatalogEntry | undefined, deep: MarketDeepInput | undefined, input: Pick<BriefInput, "marketsAt" | "crossVenue" | "sizeUsd" | "now" | "stats">): MarketMetrics {
  const { now, marketsAt } = input;
  const assetClass = assetClassOf(market, entry);
  const session = sessionOf(market, assetClass, entry, now);
  const price = market.markPrice;
  /* The stats' numbers carry the stats' own time where Phoenix states one; else the time of the read. */
  const stats = input.stats?.get(symbolKey(market.symbol));
  const statsAt = stats?.at ?? marketsAt;
  const { m5, h1 } = markBars(deep);
  /* The candles' measures are as of their own read: the 5m and 1h moves end at the open bar's price then. */
  const at5 = deep?.candlesAt ?? marketsAt;
  const barPrice = m5.length ? m5[m5.length - 1]!.c : null;
  const move = (window: number) => (barPrice === null ? null : moveOver(m5, MS_5M, window, barPrice, at5));
  const m5move = move(MS_5M);
  const m1h = move(MS_1H);
  const m24 = move24hOf(market);
  /* A market on a calendar is measured against the same hour of its earlier sessions; one that never shuts, against the day before. */
  const volume = market.calendar ? volumeBySession(deep?.volume1h ?? [], at5) : volumeAroundClock(deep?.volume5m ?? [], at5);
  const volumeSource = market.calendar ? "phoenix.candles.1h" : "phoenix.candles.5m";
  const sigma = volatilityDay(m5, at5);
  const atr = averageTrueRange(h1, at5);
  const oiUsd = market.openInterestUnits != null && price !== null ? market.openInterestUnits * price : null;
  const oi = openInterestChange(market.openInterestUnits, deep?.openInterestBefore, marketsAt);
  const annual = deep?.funding ? fundingAnnualPercent(deep.funding, market.fundingIntervalSeconds) : null;
  /* Against the other venues: the last settled rate where the funding was read, else the running hour's — stated for every market. */
  const ours = annual ?? stats?.fundingNowAnnualPercent ?? null;
  /* Levels by the candles' read; their role (support or resistance) by the price now. */
  const levels: Level[] = price === null ? [] : [...swingLevels(h1, price, atr, at5), ...dayLevels(m5, h1, price, atr, at5)];
  return {
    symbol: market.symbol,
    name: market.name ?? null,
    assetClass,
    session,
    deep: deep !== undefined,
    price: price === null ? null : figure(price, "phoenix.stats", statsAt),
    move5m: m5move === null ? null : figure(m5move, "phoenix.candles.5m", at5),
    move1h: m1h === null ? null : figure(m1h, "phoenix.candles.5m", at5),
    move24h: m24 === null ? null : figure(m24, "phoenix.stats", statsAt),
    volume24hUsd: market.dayVolumeUsd === null ? null : figure(market.dayVolumeUsd, "phoenix.stats", statsAt),
    volume1hUsd: volume.lastUsd === null ? null : figure(volume.lastUsd, volumeSource, at5),
    volumeUsualHourUsd: volume.usualUsd === null ? null : figure(volume.usualUsd, volumeSource, at5),
    volumeRatio1h: volume.ratio === null ? null : figure(volume.ratio, volumeSource, at5),
    volumeBaseline: market.calendar ? "same_hour_prior_sessions" : "prior_24h",
    volatilityDay: sigma === null ? null : figure(sigma, "phoenix.candles.5m", at5),
    atr1h: atr === null ? null : figure(atr, "phoenix.candles.1h", at5),
    openInterestUsd: oiUsd === null ? null : figure(oiUsd, "phoenix.markets", marketsAt),
    openInterestChange: oi === null ? null : figure(oi.change, "phoenix.snapshots", marketsAt),
    openInterestSpanMs: oi?.spanMs ?? null,
    fundingAnnualPercent: annual === null || !deep?.funding ? null : figure(annual, "phoenix.funding", deep.funding.at),
    fundingNowAnnualPercent: stats?.fundingNowAnnualPercent == null ? null : figure(stats.fundingNowAnnualPercent, "phoenix.stats", statsAt),
    fundingVsVenues: ours === null ? null : fundingAgainstVenues(market.symbol, ours, input.crossVenue),
    depth: depthFor(deep?.book, input.sizeUsd),
    lastCandleAt: m5.length ? m5[m5.length - 1]!.t : null,
    levels,
  };
}

/* -------------------------------------------------------------- the reasons */

const capped = (strength: number): number => Math.min(3, strength);

/** The level a price is near: three touches or more within half a range; the most touched, then the nearest. */
export function nearLevel(metrics: Pick<MarketMetrics, "price" | "atr1h" | "levels">): Level | null {
  const price = metrics.price?.value;
  const atr = metrics.atr1h?.value;
  if (price === undefined || atr === undefined || !(atr > 0)) return null;
  const near = metrics.levels.filter(
    (level) => (level.method === "swing_cluster" || level.method === "prev_day_high" || level.method === "prev_day_low") && level.touches >= THRESHOLDS.NEAR_LEVEL.touches && Math.abs(level.price.value - price) <= atr * THRESHOLDS.NEAR_LEVEL.atr,
  );
  near.sort((a, b) => b.touches - a.touches || Math.abs(a.price.value - price) - Math.abs(b.price.value - price));
  return near[0] ?? null;
}

/**
 * Yesterday's extreme the price is beyond by a tenth of a range and at most a range and a half: a fresh break. Further
 * past it, the break is old news and a plan would chase it.
 */
export function brokenDayLevel(metrics: Pick<MarketMetrics, "price" | "atr1h" | "levels">): Level | null {
  const price = metrics.price?.value;
  const atr = metrics.atr1h?.value;
  if (price === undefined || atr === undefined || !(atr > 0)) return null;
  const past = (level: Level) => (level.method === "prev_day_high" ? price - level.price.value : level.method === "prev_day_low" ? level.price.value - price : -Infinity) / atr;
  return metrics.levels.find((level) => past(level) >= THRESHOLDS.DAY_BREAK.atr && past(level) <= THRESHOLDS.DAY_BREAK.fresh) ?? null;
}

/** The reasons a market shows, each with its numbers. */
export function reasonsOf(metrics: MarketMetrics): Reason[] {
  const out: Reason[] = [];
  const push = (code: ReasonCode, strength: number, figures: Record<string, Figure>) => {
    if (strength >= 1) out.push({ code, strength: capped(strength), figures });
  };
  const sigma = metrics.volatilityDay;
  if (metrics.move1h && sigma && sigma.value > 0) {
    const hourly = sigma.value / Math.sqrt(24);
    const z = Math.abs(metrics.move1h.value) / hourly;
    push("MOVE_1H", z / THRESHOLDS.MOVE_1H.at, { move1h: metrics.move1h, z: figure(z, sigma.source, sigma.at), volatilityDay: sigma });
  }
  if (metrics.move24h && sigma && sigma.value > 0) {
    const z = Math.abs(metrics.move24h.value) / sigma.value;
    push("MOVE_24H", z / THRESHOLDS.MOVE_24H.at, { move24h: metrics.move24h, z: figure(z, sigma.source, sigma.at), volatilityDay: sigma });
  }
  if (metrics.volumeRatio1h && metrics.volume1hUsd && metrics.volume1hUsd.value >= THRESHOLDS.VOLUME_SPIKE.minUsd) {
    push("VOLUME_SPIKE", metrics.volumeRatio1h.value / THRESHOLDS.VOLUME_SPIKE.at, { volumeRatio1h: metrics.volumeRatio1h, volume1hUsd: metrics.volume1hUsd, ...(metrics.volumeUsualHourUsd ? { volumeUsualHourUsd: metrics.volumeUsualHourUsd } : {}) });
  }
  const near = nearLevel(metrics);
  if (near && metrics.price && metrics.atr1h) {
    const distance = Math.abs(near.price.value - metrics.price.value) / metrics.atr1h.value;
    /* Closer and more touched is stronger: three touches at the edge of the band is the threshold. */
    const strength = (near.touches / THRESHOLDS.NEAR_LEVEL.touches) * (1 + (THRESHOLDS.NEAR_LEVEL.atr - distance));
    push("NEAR_LEVEL", Math.max(1, strength), { level: near.price, touches: figure(near.touches, near.price.source, near.confirmedAt), distanceAtr: figure(distance, metrics.atr1h.source, metrics.atr1h.at) });
  }
  const broken = brokenDayLevel(metrics);
  if (broken && metrics.price && metrics.atr1h) {
    const past = Math.abs(metrics.price.value - broken.price.value) / metrics.atr1h.value;
    push("DAY_BREAK", 1 + past, { level: broken.price, price: metrics.price, pastAtr: figure(past, metrics.atr1h.source, metrics.atr1h.at) });
  }
  if (metrics.fundingAnnualPercent) push("FUNDING_EXTREME", Math.abs(metrics.fundingAnnualPercent.value) / THRESHOLDS.FUNDING_EXTREME.at, { fundingAnnualPercent: metrics.fundingAnnualPercent });
  if (metrics.fundingVsVenues) {
    const gap = metrics.fundingVsVenues;
    push("FUNDING_GAP", Math.abs(gap.deviationPoints.value) / THRESHOLDS.FUNDING_GAP.at, { deviationPoints: gap.deviationPoints, venuesMedian: gap.medianAnnualPercent, ...(metrics.fundingAnnualPercent ? { fundingAnnualPercent: metrics.fundingAnnualPercent } : {}) });
  }
  if (metrics.openInterestChange) push("OI_CHANGE", Math.abs(metrics.openInterestChange.value) / THRESHOLDS.OI_CHANGE.at, { openInterestChange: metrics.openInterestChange });
  return out;
}

export const scoreOf = (reasons: readonly Reason[]): number => reasons.reduce((sum, reason) => sum + reason.strength * THRESHOLDS[reason.code].weight, 0);

/** What the plan stands on: a level near, else a broken day extreme, else an hour's move on volume. */
export function setupOf(metrics: MarketMetrics, reasons: readonly Reason[]): Setup | null {
  const has = (code: ReasonCode) => reasons.some((reason) => reason.code === code);
  if (has("NEAR_LEVEL")) {
    const level = nearLevel(metrics);
    if (level) return { method: "level_bounce", side: level.role === "support" ? "long" : "short", level };
  }
  if (has("DAY_BREAK")) {
    const level = brokenDayLevel(metrics);
    if (level) return { method: "breakout", side: level.method === "prev_day_high" ? "long" : "short", level };
  }
  if (has("MOVE_1H") && has("VOLUME_SPIKE") && metrics.move1h) return { method: "momentum", side: metrics.move1h.value > 0 ? "long" : "short", level: null };
  return null;
}

/** The plan's risks, by data. */
function risksOf(metrics: MarketMetrics, candidate: Pick<Candidate, "plan">, now: number): Risk[] {
  const { plan } = candidate;
  const out: Risk[] = [];
  const at = metrics.price?.at ?? now;
  const funding = plan.basis.funding;
  if (plan.fundingPerDayUsd !== null && funding && plan.riskUsd > 0 && plan.fundingPerDayUsd / plan.riskUsd >= RISK_FUNDING_OF_RISK) {
    out.push({
      code: "FUNDING_AGAINST",
      figures: { fundingAnnualPercent: funding, costPerDayUsd: figure(plan.fundingPerDayUsd, funding.source, funding.at), costOfRiskPerDay: figure(plan.fundingPerDayUsd / plan.riskUsd, funding.source, funding.at) },
    });
  }
  const earnings = metrics.session.nextEarningsAt;
  if (earnings !== null && earnings - now <= RISK_EARNINGS_MS) out.push({ code: "EARNINGS_SOON", figures: { earningsAt: figure(earnings, "phoenix.markets", at) } });
  const change = metrics.session.nextTransitionAt;
  if (metrics.assetClass !== "crypto" && change !== null && change - now <= RISK_SESSION_MS) out.push({ code: "SESSION_CHANGE_SOON", figures: { transitionAt: figure(change, "phoenix.markets", at) } });
  if (plan.entrySlippage && plan.entrySlippage.value > RISK_THIN_ENTRY) out.push({ code: "THIN_BOOK", figures: { entrySlippage: plan.entrySlippage } });
  /* The size is the person's and is not cut: a book that cannot fill it is said, with what the book holds. */
  if (plan.book && !plan.book.fills) {
    out.push({ code: "BOOK_SHORT", figures: { notionalUsd: figure(plan.notionalUsd, plan.basis.price.source, plan.basis.price.at), entryDepthUsd: plan.book.entryDepthUsd, exitDepthUsd: plan.book.exitDepthUsd } });
  }
  const ratio = plan.basis.maintenanceRatio;
  if (plan.maxLeverage !== null && ratio && (plan.suggestedLeverage === null || plan.suggestedLeverage < Math.floor(plan.maxLeverage))) {
    out.push({
      code: "LIQUIDATION_NEAR_STOP",
      figures: {
        maxLeverage: figure(plan.maxLeverage, ratio.source, ratio.at),
        maintenanceRatio: ratio,
        stop: figure(plan.stop, plan.basis.atr1h.source, plan.basis.atr1h.at),
        ...(plan.liquidationAtMaxLeverage === null ? {} : { liquidationAtMaxLeverage: figure(plan.liquidationAtMaxLeverage, ratio.source, ratio.at) }),
        ...(plan.suggestedLeverage === null ? {} : { suggestedLeverage: figure(plan.suggestedLeverage, ratio.source, ratio.at) }),
      },
    });
  }
  const costs = (plan.feesUsd ?? 0) + (plan.entrySlippage ? plan.entrySlippage.value * plan.notionalUsd : 0);
  if (plan.riskUsd > 0 && costs / plan.riskUsd > RISK_COSTS) {
    out.push({ code: "COSTS_HIGH", figures: { costsUsd: figure(costs, "phoenix.markets", at), costsOfRisk: figure(costs / plan.riskUsd, "phoenix.markets", at) } });
  }
  /* The stop's distance from the zone's worst edge — the distance the size is counted from. */
  const worst = plan.side === "long" ? plan.entry.high : plan.entry.low;
  const sigma = metrics.volatilityDay;
  if (sigma && Math.abs(worst - plan.stop) / worst > sigma.value) {
    out.push({ code: "WIDE_STOP", figures: { stopDistance: figure(Math.abs(worst - plan.stop) / worst, sigma.source, sigma.at), volatilityDay: sigma } });
  }
  return out;
}

/* ---------------------------------------------------------------- the brief */

const CLASSES: readonly AssetClass[] = ["crypto", "equity", "commodity", "fx", "other"];

/**
 * Whether a market has no book to trade against: none read, or a side empty. A fact of the market, never of a size —
 * a size the book cannot fill is not refused: the plan carries it as `BOOK_SHORT` or `THIN_BOOK` with the numbers.
 */
const noBook = (metrics: MarketMetrics): boolean => !metrics.depth?.buy || !metrics.depth.sell;

/** A deep read that came and is fresh: both candle reads, the book, and a newest 5m bar no older than `CANDLES_MAX_AGE_MS`. */
const readDeep = (deep: MarketDeepInput | undefined, now: number): boolean => {
  const m5 = deep?.candles5m ?? [];
  return m5.length > 0 && (deep?.candles1h?.length ?? 0) > 0 && deep?.book != null && now - m5[m5.length - 1]!.t <= CANDLES_MAX_AGE_MS;
};

/** What was read of what a brief needs (see `Coverage`): a price for the markets, and the deep reads of `deepListOf`'s. */
export function coverageOf(input: Pick<BriefInput, "markets" | "catalog" | "deep" | "now">): Coverage {
  const priced = input.markets.filter((market) => market.markPrice !== null).length;
  const wanted = deepListOf(input.markets, input.catalog, input.now);
  const read = wanted.filter((symbol) => readDeep(input.deep.get(symbolKey(symbol)), input.now)).length;
  const share = wanted.length ? read / wanted.length : null;
  return { priced, wanted: wanted.length, read, share, enough: priced > 0 && (share === null || share >= MIN_DEEP_COVERAGE) };
}

/**
 * The brief: every market measured; those with reasons checked against the gates (the underlying open, Phoenix trading,
 * the deep reads made and fresh, a book with two sides, a plan with enough reward); the best by score kept, up to five.
 * None left — the verdict to stand aside. When too little was read (`coverageOf`) there are no candidates and the
 * verdict says so: what was not read is not a quiet market.
 */
export function briefFrom(input: BriefInput): Brief {
  const { now } = input;
  const coverage = coverageOf(input);
  const markets = input.markets.map((market) => ({ market, metrics: metricsOf(market, input.catalog.get(symbolKey(market.symbol)), input.deep.get(symbolKey(market.symbol)), input) }));
  const found: Candidate[] = [];
  const skipped: Skipped[] = [];
  let withSignals = 0;
  for (const { market, metrics } of markets) {
    const reasons = reasonsOf(metrics);
    if (reasons.length === 0) continue;
    withSignals += 1;
    const score = scoreOf(reasons);
    const skip = (code: Skipped["code"]) => skipped.push({ symbol: market.symbol, code, score });
    if (metrics.session.underlyingOpen === false) {
      skip("UNDERLYING_CLOSED");
      continue;
    }
    if (metrics.session.state !== "trading") {
      skip("NOT_TRADING");
      continue;
    }
    if (!metrics.deep || metrics.lastCandleAt === null) {
      skip("NO_DEEP_READ");
      continue;
    }
    if (now - metrics.lastCandleAt > CANDLES_MAX_AGE_MS) {
      skip("STALE_CANDLES");
      continue;
    }
    if (score < MIN_SCORE) {
      skip("BELOW_SCORE");
      continue;
    }
    if (noBook(metrics)) {
      skip("THIN_BOOK");
      continue;
    }
    const setup = setupOf(metrics, reasons);
    if (!setup) {
      skip("NO_PLAN");
      continue;
    }
    const planned = planFor(setup, metrics, market, input.deep.get(symbolKey(market.symbol))?.book, input.riskUsd, { marketsAt: input.marketsAt, fundingNow: metrics.fundingNowAnnualPercent, builderBps: input.builderBps });
    if (!planned.ok) {
      skip(planned.code);
      continue;
    }
    const deep = input.deep.get(symbolKey(market.symbol));
    const candidate = { symbol: market.symbol, assetClass: metrics.assetClass, score, reasons: [...reasons].sort((a, b) => b.strength * THRESHOLDS[b.code].weight - a.strength * THRESHOLDS[a.code].weight), plan: planned.plan, levels: planned.levels, bars: barsOf(deep, now) };
    found.push({ ...candidate, risks: risksOf(metrics, candidate, now) });
  }
  found.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  /* Too little read: what qualified is named among the skipped, and nothing is suggested. */
  const candidates = coverage.enough ? found.slice(0, MAX_CANDIDATES) : [];
  const left = coverage.enough ? found.slice(MAX_CANDIDATES).map((candidate) => ({ symbol: candidate.symbol, code: "BELOW_SCORE" as const, score: candidate.score })) : found.map((candidate) => ({ symbol: candidate.symbol, code: "NOT_ENOUGH_READ" as const, score: candidate.score }));
  const classes: ClassSummary[] = CLASSES.map((assetClass) => {
    const of = markets.filter(({ metrics }) => metrics.assetClass === assetClass);
    return {
      assetClass,
      markets: of.length,
      open: of.filter(({ metrics }) => metrics.session.underlyingOpen === true && metrics.session.state === "trading").length,
      deep: of.filter(({ metrics }) => metrics.deep).length,
      candidates: candidates.filter((candidate) => candidate.assetClass === assetClass).length,
    };
  }).filter((summary) => summary.markets > 0);
  const candleTimes = [...input.deep.values()].map((deep) => deep.candlesAt).filter((at): at is number => typeof at === "number");
  return {
    computedAt: now,
    inputsAt: { markets: input.marketsAt, candles: candleTimes.length ? Math.min(...candleTimes) : null, crossVenue: input.crossVenue?.observedAt ?? null },
    params: { sizeUsd: input.sizeUsd, riskUsd: input.riskUsd },
    candidates,
    verdict: candidates.length === 0 ? { code: coverage.enough ? "STAND_ASIDE" : "NOT_ENOUGH_READ", checked: markets.length, withSignals } : null,
    coverage,
    classes,
    skipped: [...skipped, ...left],
    markets: markets.map(({ metrics }) => metrics),
  };
}

/** The hours a candidate's picture spans: two days of the 1h bars the levels were read from. */
export const CANDIDATE_BARS = 48;

/** A candidate's recent mark bars, newest last, for its picture; null without 1h bars. */
export function barsOf(deep: MarketDeepInput | undefined, now: number): BriefBars | null {
  const h1 = deep?.candles1h ?? [];
  if (h1.length === 0) return null;
  const bars = h1.slice(-CANDIDATE_BARS).map((bar) => ({ t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c }));
  return { timeframe: "1h", source: "phoenix.candles.1h", at: deep?.candlesAt ?? now, bars };
}

/* ------------------------------------------------------- which to read deep */

/** The markets read deep at most each brief: candles, book and funding are four reads a market. */
export const DEEP_MAX = 30;
const DEEP_BY_MOVE = 10;

/**
 * Which markets get the deep reads: those trading with the underlying open, the busiest by the day's volume, and the
 * day's biggest movers among the rest that traded at all — up to `limit`. Pure, from the markets read alone.
 */
export function deepListOf(markets: readonly FuturesMarket[], catalog: ReadonlyMap<string, MarketCatalogEntry>, now: number, limit = DEEP_MAX): string[] {
  const open = markets.filter((market) => {
    const entry = catalog.get(symbolKey(market.symbol));
    const session = sessionOf(market, assetClassOf(market, entry), entry, now);
    return session.state === "trading" && session.underlyingOpen !== false && market.markPrice !== null;
  });
  const byVolume = [...open].sort((a, b) => (b.dayVolumeUsd ?? 0) - (a.dayVolumeUsd ?? 0));
  const busiest = byVolume.slice(0, Math.max(0, limit - DEEP_BY_MOVE));
  const rest = byVolume.slice(busiest.length).filter((market) => (market.dayVolumeUsd ?? 0) > 0);
  const movers = rest.sort((a, b) => Math.abs(move24hOf(b) ?? 0) - Math.abs(move24hOf(a) ?? 0)).slice(0, limit - busiest.length);
  return [...busiest, ...movers].map((market) => market.symbol);
}

/** Bars each deep read asks for: a day and an hour of 5m bars (the volume's usual hour), a week of 1h bars. */
export const BARS_5M = BARS_5M_HOUR * 25 + 1;
export const BARS_1H = 7 * 24 + 1;
