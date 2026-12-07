/**
 * The futures brief's shapes: what the engine reads in and what it gives out. The engine counts; it writes no
 * word for a person and states no chance of success. Every number out carries where it came from and when (`Figure`).
 */

import type { FuturesBook, FuturesCandle, FuturesFunding, FuturesMarket, FuturesMarketState } from "../phoenix/market-data.ts";

/* ------------------------------------------------------------------ sources */

/**
 * Where a number came from. `phoenix.*` are Phoenix's public reads; `phoenix.snapshots` is the engine's own earlier read
 * of the same Phoenix figure (open interest has no history on Phoenix); `cross.<venue>` is the optional cross-venue input, named by its venue; `ryntra.builder` is Ryntra's builder fee on Phoenix as the chain holds it.
 */
export type BriefSource =
  | "phoenix.markets"
  | "phoenix.stats"
  | "phoenix.candles.5m"
  | "phoenix.candles.1h"
  | "phoenix.book"
  | "phoenix.funding"
  | "phoenix.snapshots"
  | "ryntra.builder"
  | `cross.${string}`;

/**
 * One number with its source and its time, ms: the time the source itself stated where it states one (the stats'
 * `timestamp_ms`, a funding point's time, a level's confirming bar), else the time of Ryntra's read of it.
 */
export type Figure = Readonly<{ value: number; source: BriefSource; at: number }>;

/* -------------------------------------------------------------------- input */

/**
 * The same asset on other venues. Units are fixed here so the source
 * converts once: funding as a per cent a year, positive — longs pay; open interest in dollars.
 */
export type CrossVenueQuote = Readonly<{
  /** Phoenix's symbol of the same asset (SOL, BTC, GOLD) — the join key, matched case-blind. */
  symbol: string;
  /** The venue as the source names it (Binance, Bybit, Drift…); Phoenix's own row is left out by the source. */
  venue: string;
  fundingAnnualPercent: number | null;
  openInterestUsd: number | null;
  /** When the source stated the row, ms. */
  at: number;
  /**
   * The venue's funding period is its default rather than the market's own, so the yearly figure may be off by the
   * ratio of the two periods; absent — the period is the market's own.
   */
  approximate?: boolean;
}>;

export type CrossVenue = Readonly<{
  /** The data source behind the rows, e.g. `coingecko`. */
  source: string;
  observedAt: number;
  quotes: readonly CrossVenueQuote[];
}>;

/** What the catalog says of a market beyond `FuturesMarket`: its asset class, its calendar's next change, its earnings. */
export type MarketCatalogEntry = Readonly<{
  /** Phoenix's `metadata.assetClass` word as sent (`crypto`, `equities`, `commodities`), null when none. */
  assetClassWord: string | null;
  /** `metadata.calendar.nextMarketTransitionUtc`: when the underlying market opens or closes next, ms. */
  nextTransitionAt: number | null;
  /** `metadata.earningsDates`, ms, ascending. */
  earningsAt: readonly number[];
}>;

/** What the stats say of a market beyond `FuturesMarket` (`GET /v1/markets/stats/latest`). */
export type MarketStatsEntry = Readonly<{
  /** The stats' own time of the row (`timestamp_ms`), ms; null when not sent. */
  at: number | null;
  /** The running hour's funding a year, per cent (`annualized_funding_rate`): the rate the next settlement is heading to. */
  fundingNowAnnualPercent: number | null;
}>;

/** An earlier read of a market's open interest, in the asset (`phoenix.snapshots`). */
export type OpenInterestSnapshot = Readonly<{ units: number; at: number }>;

/** The deep reads of one market; any may be missing — the metrics it feeds are then null. */
export type MarketDeepInput = Readonly<{
  candles5m?: readonly FuturesCandle[];
  candles1h?: readonly FuturesCandle[];
  /** The traded price's bars of 5m, for volume (mark bars carry none). */
  volume5m?: readonly FuturesCandle[];
  /** The traded price's bars of 1h, a week of them: a session market's volume against the same hour of earlier sessions. */
  volume1h?: readonly FuturesCandle[];
  /** When the candles were read, ms. */
  candlesAt?: number;
  book?: FuturesBook | null;
  funding?: FuturesFunding | null;
  openInterestBefore?: OpenInterestSnapshot | null;
}>;

export type BriefInput = Readonly<{
  markets: readonly FuturesMarket[];
  marketsAt: number;
  catalog: ReadonlyMap<string, MarketCatalogEntry>;
  /** By `symbolKey`; absent — the stats' own times and the running funding are not known. */
  stats?: ReadonlyMap<string, MarketStatsEntry>;
  /** By Phoenix's symbol, case-blind (`symbolKey`). */
  deep: ReadonlyMap<string, MarketDeepInput>;
  crossVenue?: CrossVenue | null;
  /**
   * Ryntra's builder fee on Phoenix, basis points on the part of an order that takes liquidity, and when it was read;
   * 0 — orders carry none; null or absent — not read, and a plan's fees say so.
   */
  builderBps?: Readonly<{ bps: number; at: number }> | null;
  /** The size the book is walked for in each market's `depth`, dollars of notional. It gates nothing. */
  sizeUsd: number;
  /** The risk a plan is sized from, dollars lost if the stop is hit. */
  riskUsd: number;
  now: number;
}>;

/* ------------------------------------------------------------------- output */

export type AssetClass = "crypto" | "equity" | "commodity" | "fx" | "other";

export type MarketSession = Readonly<{
  /** Phoenix's state of the market (`FuturesMarketState`). */
  state: FuturesMarketState;
  /** Whether the underlying market is open now: true for crypto (always), false when Phoenix prices it itself, null unknown. */
  underlyingOpen: boolean | null;
  nextTransitionAt: number | null;
  /** The next earnings date ahead, ms; null for none or not an equity. */
  nextEarningsAt: number | null;
}>;

export type Slippage = Readonly<{
  /** The average fill price of walking the book for the size. */
  averagePrice: number;
  /** The cost against the mid, a fraction (0.001 = 0.1 %), always ≥ 0. */
  slippage: Figure;
  /** How much of the size the book can fill, dollars; below the size — the book ran out. */
  filledUsd: number;
  complete: boolean;
}>;

export type Depth = Readonly<{ sizeUsd: number; mid: number; buy: Slippage | null; sell: Slippage | null; at: number }>;

export type LevelMethod = "swing_cluster" | "day_high" | "day_low" | "prev_day_high" | "prev_day_low";

/**
 * A price level and the rule it stands by. `swing_cluster`: turning points of closed 1h bars (a bar's high or low is the
 * extreme of `pivotBars` bars each side), grouped within `tolerance`; a touch is a visit of closed bars to the band that
 * left it on the side it came from — a pass straight through the band is not a touch.
 * The level is fixed once confirmed (`confirmedAt`, `pivotBars` closed bars after its newest turning point) and never
 * moves later. It is cancelled by a closed bar of `cancel.timeframe` beyond `cancel.price`, or after `validUntil`.
 */
export type Level = Readonly<{
  method: LevelMethod;
  role: "support" | "resistance";
  price: Figure;
  /** Visits to the band that turned back (see above); passes through it are not counted. */
  touches: number;
  tolerance: number;
  /** When the rule fixed the level: the confirming bar's close, ms. */
  confirmedAt: number;
  lastTouchAt: number | null;
  rule: Readonly<{ timeframe: "1h" | "5m"; lookbackBars: number; pivotBars: number | null }>;
  cancel: Readonly<{ close: "below" | "above"; price: number; timeframe: "1h" | "5m" }>;
  validUntil: number | null;
}>;

/** One other venue's funding a year for the same asset; `approximate` as its `CrossVenueQuote` says. */
export type VenueFunding = Readonly<{ venue: string; annualPercent: Figure; approximate: boolean }>;

export type FundingVsVenues = Readonly<{
  /** The median of the other venues' annualised funding. */
  medianAnnualPercent: Figure;
  /**
   * Phoenix's annualised funding minus that median, percentage points a year: the last settled rate where the market's
   * funding was read, else the running hour's — so every market with a rate stands against the venues.
   */
  deviationPoints: Figure;
  venues: number;
  /** Each venue behind the median, by its name; one row a venue (the first the source gave). */
  each: readonly VenueFunding[];
}>;

export type MarketMetrics = Readonly<{
  symbol: string;
  name: string | null;
  assetClass: AssetClass;
  session: MarketSession;
  /** Whether the deep reads (candles, book, funding) were made for this market. */
  deep: boolean;
  price: Figure | null;
  move5m: Figure | null;
  move1h: Figure | null;
  move24h: Figure | null;
  volume24hUsd: Figure | null;
  /** The last closed hour's traded volume, dollars (`volumeBaseline` says which hour). */
  volume1hUsd: Figure | null;
  /** The usual hour it is measured against, dollars. */
  volumeUsualHourUsd: Figure | null;
  /**
   * The last closed hour over the usual one. Null without a fair measure: too little history, or a usual hour under
   * `VOLUME_BASELINE_MIN_USD` — a market at rest is nothing to measure against.
   */
  volumeRatio1h: Figure | null;
  /**
   * Which usual hour: `prior_24h` — a market that trades around the clock: the last sixty closed minutes over the median
   * hour of the 24 before; `same_hour_prior_sessions` — a market that follows a calendar: the last closed clock hour
   * over the median of the same clock hour on earlier weekdays (three at least).
   */
  volumeBaseline: "prior_24h" | "same_hour_prior_sessions";
  /** The standard deviation of 5m log returns over the last day, scaled to a day (fraction). */
  volatilityDay: Figure | null;
  /** The average true range of the last 14 closed 1h bars, dollars. */
  atr1h: Figure | null;
  openInterestUsd: Figure | null;
  /** The open interest's change since the earlier read (fraction); `openInterestSpanMs` says over how long. */
  openInterestChange: Figure | null;
  openInterestSpanMs: number | null;
  /** The last settled period's funding a year, per cent; its time is the settlement's. */
  fundingAnnualPercent: Figure | null;
  /** The running period's funding a year, per cent, by Phoenix's stats; its time is the stats'. */
  fundingNowAnnualPercent: Figure | null;
  fundingVsVenues: FundingVsVenues | null;
  depth: Depth | null;
  /** The newest 5m bar's start, ms; null without candles. Older than `CANDLES_MAX_AGE_MS` — the market is not suggested. */
  lastCandleAt: number | null;
  levels: readonly Level[];
}>;

/**
 * Why a market is a candidate, by data: a code and the numbers behind it. Never a sentence for a person.
 *
 * - `MOVE_1H` — the last hour's move is at least two of its usual hourly deviations (`z` ≥ 2).
 * - `MOVE_24H` — the day's move is at least two daily deviations.
 * - `VOLUME_SPIKE` — the last closed hour traded at least twice its usual hour and at least $50,000.
 * - `NEAR_LEVEL` — the price is within half an hour's range of a level touched three times or more.
 * - `DAY_BREAK` — the price is beyond yesterday's high or low by a tenth to one and a half of the hour's range: a fresh break.
 * - `FUNDING_EXTREME` — Phoenix's funding is 30 % a year or more either way.
 * - `FUNDING_GAP` — Phoenix's funding is 15 points a year or more off the other venues' median.
 * - `OI_CHANGE` — the open interest moved 5 % or more since the earlier read.
 */
export type ReasonCode = "MOVE_1H" | "MOVE_24H" | "VOLUME_SPIKE" | "NEAR_LEVEL" | "DAY_BREAK" | "FUNDING_EXTREME" | "FUNDING_GAP" | "OI_CHANGE";

export type Reason = Readonly<{ code: ReasonCode; figures: Readonly<Record<string, Figure>>; strength: number }>;

/**
 * A risk of the plan, by data:
 * - `FUNDING_AGAINST` — the plan's side pays funding, and a day of it takes 5 % of the plan's risk or more;
 * - `EARNINGS_SOON` — the company reports within two days;
 * - `SESSION_CHANGE_SOON` — the underlying market opens or closes within two hours;
 * - `THIN_BOOK` — a fill now of the plan's size costs more than 0.2 % against the book's mid;
 * - `BOOK_SHORT` — the visible book holds less than the plan's notional on the side it enters or the side its stop
 *   sells into (`notionalUsd`, `entryDepthUsd`, `exitDepthUsd`): no slippage is stated, the size is not cut;
 * - `LIQUIDATION_NEAR_STOP` — at the market's highest leverage the estimated liquidation comes before the stop or
 *   too near past it (`maxLeverage`, `liquidationAtMaxLeverage`, `stop` and, when one keeps it away, `suggestedLeverage`);
 * - `COSTS_HIGH` — the fees in and out and the entry's book cost take more than 15 % of the risk;
 * - `WIDE_STOP` — the stop is more than a day's deviation away.
 */
export type RiskCode = "FUNDING_AGAINST" | "EARNINGS_SOON" | "SESSION_CHANGE_SOON" | "THIN_BOOK" | "BOOK_SHORT" | "LIQUIDATION_NEAR_STOP" | "COSTS_HIGH" | "WIDE_STOP";

export type Risk = Readonly<{ code: RiskCode; figures: Readonly<Record<string, Figure>> }>;

export type PlanMethod = "level_bounce" | "breakout" | "momentum";

/**
 * A draft plan: a side, a zone to enter in, the price at which the idea is wrong (the stop), a target and a size. The
 * size is counted from the zone's worst edge (a long's high, a short's low): a fill anywhere in the zone loses no more
 * than the named risk at the stop, before fees. Prices are on the market's tick. A draft for a person to read and sign
 * or not — never an order.
 */
export type PlanDraft = Readonly<{
  side: "long" | "short";
  method: PlanMethod;
  entry: Readonly<{ low: number; high: number; mid: number }>;
  /**
   * Where the price stood against the zone when the plan was counted: `in`; `target_side` — it has left the zone the
   * way the plan goes, and the plan waits for it to come back; `stop_side` — it went through the zone toward the stop.
   * `distanceUsd` — to the zone's nearest edge, 0 inside.
   */
  priceVsZone: Readonly<{ where: "in" | "target_side" | "stop_side"; price: Figure; distanceUsd: number }>;
  /**
   * How the entry is assumed: `market` — a fill now, only with the price in the zone; `resting` — an order waiting at
   * the zone's edge the price reaches first. A resting entry takes no liquidity: no slippage is stated for it
   * (`entrySlippage` null), its fee is the maker's and it pays no builder fee.
   */
  entryOrder: "market" | "resting";
  /** The price the notional, the margin and the fees are counted at: the price now for `market`, that edge for `resting`. */
  entryPrice: number;
  stop: number;
  /** Which rule set the stop: a level's cancel price, or a multiple of the hour's range. */
  stopRule: "level_cancel" | "atr_multiple";
  target: number;
  targetRule: "level" | "prev_day_extreme" | "r_multiple";
  /** Reward over risk from the zone's worst edge, before costs: the least a fill in the zone gives. */
  rewardRisk: number;
  /** The most the plan loses at the stop for a fill anywhere in the zone, before fees: at most the named risk. */
  riskUsd: number;
  /** In the asset, rounded down to the market's lot. */
  sizeUnits: number;
  /** The size at `entryPrice`, dollars. */
  notionalUsd: number;
  /** The highest leverage Phoenix gives a position of this size (its tier), and the margin at it. A fact, not a suggestion. */
  maxLeverage: number | null;
  marginAtMaxLeverageUsd: number | null;
  /**
   * The highest whole leverage, up to the market's, at which the estimated liquidation lies past the stop by at least
   * half the stop's distance again; null when the market's margin rules were not read or none does. The estimate is
   * for an account that holds this position's margin and nothing else, entered at the zone's worst edge, before fees
   * and funding — Phoenix's own figure before a signature is the Review's.
   */
  suggestedLeverage: number | null;
  marginAtSuggestedLeverageUsd: number | null;
  /** The estimated liquidation price at the suggested leverage; null with `suggestedLeverage` set — none at that leverage. */
  liquidationAtSuggestedLeverage: number | null;
  /** The same estimate at `maxLeverage`. */
  liquidationAtMaxLeverage: number | null;
  /**
   * The plan's fees, dollars: Phoenix's on the entry (the taker's for `market`, the maker's for `resting`), Phoenix's
   * taker fee on the exit at the stop, and Ryntra's builder fee on an entry that takes liquidity (0 for `resting`;
   * null — its rate was not read). A part is null when its rate is not known.
   */
  fees: Readonly<{ entryUsd: number | null; entryLiquidity: "taker" | "maker"; exitUsd: number | null; builderUsd: number | null }>;
  /** The sum of the fees known; null without Phoenix's own two. */
  feesUsd: number | null;
  /** The book's cost of a `market` entry of the plan's notional against its mid; null for `resting`, without a book, or when the visible book cannot fill it. */
  entrySlippage: Figure | null;
  /** The visible book against the plan's notional: dollars on the side the entry takes and on the side the stop sells into; null without a book. */
  book: Readonly<{ entryDepthUsd: Figure; exitDepthUsd: Figure; fills: boolean }> | null;
  /** Funding at the plan's size for a day, signed: positive — the plan pays. From `basis.funding`. */
  fundingPerDayUsd: number | null;
  /**
   * The numbers the plan is counted from, with their sources; the levels it uses are the candidate's `levels`.
   * `funding` — the running period's rate when the stats state it, else the last settled one.
   */
  basis: Readonly<{ price: Figure; atr1h: Figure; funding: Figure | null; maintenanceRatio: Figure | null; builderBps: Figure | null }>;
}>;

/** One bar of a candidate's recent picture: the mark price's open, high, low and close of an hour starting at `t`, ms. */
export type BriefBar = Readonly<{ t: number; o: number; h: number; l: number; c: number }>;

/**
 * The market's last hours as the brief read them, for a picture of the plan on its price: the mark price's 1h bars, the
 * newest last (the newest may still be forming). `at` — when the bars were read; `source` — whose they are.
 */
export type BriefBars = Readonly<{ timeframe: "1h"; source: "phoenix.candles.1h"; at: number; bars: readonly BriefBar[] }>;

export type Candidate = Readonly<{
  symbol: string;
  assetClass: AssetClass;
  score: number;
  reasons: readonly Reason[];
  risks: readonly Risk[];
  plan: PlanDraft;
  /** The levels the plan stands on (entry, stop, target), from the market's own list. */
  levels: readonly Level[];
  /** The market's last hours, the same read the levels came from; null when the read had none. */
  bars: BriefBars | null;
}>;

/**
 * Why a market with a signal is not a candidate. `THIN_BOOK` — its book has no two sides (never a size's fault: a size
 * the book cannot fill is the plan's `BOOK_SHORT` risk); `STALE_CANDLES` — its newest candle is too old to measure
 * now; `NOT_ENOUGH_READ` — it qualified, but too little of the market was read for a brief (see `Coverage`).
 */
export type SkipCode = "UNDERLYING_CLOSED" | "NOT_TRADING" | "NO_DEEP_READ" | "STALE_CANDLES" | "THIN_BOOK" | "NO_PLAN" | "LOW_REWARD_RISK" | "BELOW_SCORE" | "NOT_ENOUGH_READ";

export type Skipped = Readonly<{ symbol: string; code: SkipCode; score: number }>;

export type ClassSummary = Readonly<{ assetClass: AssetClass; markets: number; open: number; deep: number; candidates: number }>;

/**
 * What was read of what a brief needs: `priced` — markets with a price (the stats came); `wanted` — markets the brief
 * reads deep (`deepListOf`); `read` — of them, those whose candles and book came and are fresh; `share` — read over
 * wanted, null with none wanted. `enough` — a price came and the share is `MIN_DEEP_COVERAGE` or more.
 */
export type Coverage = Readonly<{ priced: number; wanted: number; read: number; share: number | null; enough: boolean }>;

/**
 * Why there is no candidate. `STAND_ASIDE` — the market was read and nothing meets the rules: the honest answer is not
 * to trade. `NOT_ENOUGH_READ` — too little was read to say anything (`coverage.enough` false): not a day's verdict,
 * ask again.
 */
export type Verdict = Readonly<{ code: "STAND_ASIDE" | "NOT_ENOUGH_READ"; checked: number; withSignals: number }>;

export type Brief = Readonly<{
  computedAt: number;
  /** When each input was read, ms; `crossVenue` absent when that input was not given. */
  inputsAt: Readonly<{ markets: number; candles: number | null; crossVenue: number | null }>;
  params: Readonly<{ sizeUsd: number; riskUsd: number }>;
  /** Empty when `coverage.enough` is false: a brief is not made of a sliver of the market. */
  candidates: readonly Candidate[];
  /** Null when there are candidates. */
  verdict: Verdict | null;
  coverage: Coverage;
  classes: readonly ClassSummary[];
  skipped: readonly Skipped[];
  /** Every market's metrics, the busiest first — the screener's rows. */
  markets: readonly MarketMetrics[];
}>;
