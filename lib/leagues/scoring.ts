/**
 * Pure skill-based scoring for the three weekly leagues.
 *
 * Core anti-gaming invariants:
 * - Neither trading volume nor leverage adds points.
 * - Only activity opened/committed AFTER the wallet joined the league counts.
 * - Traders & Agents:
 *     R = netReturn / capitalBase
 *     effectiveLeverage = max(1, peakConcurrentNotionalUsd / capitalBase)
 *     base = R / max(drawdownPct, 0.02 * effectiveLeverage)
 *     discipline = 0.8 + 0.4 * firstMinuteStopShare   (1.0 when order history unread)
 *     score = base >= 0 ? base * discipline : base / discipline
 *   Peak concurrent exposure (sweep-line across simultaneous open positions) prevents
 *   multi-market leverage splitting as well as single-trade 20x low-drawdown amplification
 *   and deposit-then-withdraw collateral inflation.
 *   Threshold: >= 3 closed trades AND >= 3 distinct UTC active days.
 * - Predictors:
 *     Only official Ryntra-created public USDC markets judged by Ryntra's price judge
 *     (never self-judged events, never voided/refunded vaults, never private allowlists).
 *     Per market: +(1 - q) on hit, -q on miss, where q is crowd launch odds
 *     of the participant's net side. Bet size adds zero points.
 *     Equal stakes on both sides net to zero; any pre-join commit excludes that market.
 *   Threshold: >= 5 resolved markets in the weekly season.
 */

import type { FuturesOrderRecord } from "../phoenix/history.ts";
import { curveOf, drawdownOf, summaryOf } from "../futures-journal/stats.ts";
import type { Trip } from "../futures-journal/trips.ts";
import { LEAGUE_RULES, type DivisionId, type LeagueScoreRow, type SeasonWindow } from "./model.ts";
import { inSeasonMs, inSeasonSec, utcDateKey } from "./season.ts";

const STOP_WINDOW_MS = 60_000;
const STOP_ENTRY_SLACK_MS = 10_000;
const STOP_CLOSE_SLACK_MS = 5_000;
const STOP_MIN_SIZE_RATIO = 0.5;

/* ---------------------------------------------------------------- shared math */

/** Discipline multiplier in [0.8, 1.2] from first-minute stop share [0, 1]; 1.0 when unknown. */
export function disciplineMultiplierOf(stopShare: number | null): number {
  if (stopShare === null || !Number.isFinite(stopShare)) return 1;
  const clamped = Math.max(0, Math.min(1, stopShare));
  const { disciplineMin, disciplineMax } = LEAGUE_RULES;
  return disciplineMin + (disciplineMax - disciplineMin) * clamped;
}

/**
 * Combine return-on-capital, drawdown, discipline, and leverage-scaled drawdown floor
 * into one composite score.
 * Monotonic in return, lower drawdown, and higher discipline across all signs of R.
 */
export function compositeCapitalScore(
  returnPct: number,
  drawdownPct: number,
  disciplineMultiplier: number,
  effectiveLeverage = 1,
): number {
  if (
    !Number.isFinite(returnPct) ||
    !Number.isFinite(drawdownPct) ||
    !Number.isFinite(disciplineMultiplier) ||
    disciplineMultiplier <= 0
  ) {
    return 0;
  }
  const lev = Number.isFinite(effectiveLeverage) && effectiveLeverage > 1 ? effectiveLeverage : 1;
  const denom = Math.max(Math.max(0, drawdownPct), LEAGUE_RULES.minDrawdownPct * lev);
  const base = returnPct / denom;
  const raw = base >= 0 ? base * disciplineMultiplier : base / disciplineMultiplier;
  return roundScore(raw);
}

export function roundScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundCents(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Sweep-line computation of peak concurrent notional USD and peak concurrent initial margin
 * requirement across overlapping trips (`[openedAt, closedAt]`).
 *
 * Closes sort before opens at identical timestamps so sequential back-to-back trades never stack,
 * while N simultaneous positions across correlated markets sum their true combined leverage.
 */
export function peakConcurrentExposure(
  trips: readonly Trip[],
  maxLeverageBySymbol?: Readonly<Record<string, number>>,
): Readonly<{ peakNotionalUsd: number; peakMarginFloor: number }> {
  /* Event kinds at identical timestamps: normal closes (0) -> opens (1) -> zero-duration closes (2). */
  const events: { at: number; kind: 0 | 1 | 2; notional: number; margin: number }[] = [];
  for (const trip of trips) {
    if (!Number.isFinite(trip.entryNotionalUsd) || trip.entryNotionalUsd <= 0) continue;
    const symbol = trip.symbol.toUpperCase();
    const lev = maxLeverageBySymbol?.[symbol];
    const maxLev = typeof lev === "number" && Number.isFinite(lev) && lev >= 1 ? lev : LEAGUE_RULES.defaultMaxLeverage;
    const margin = trip.entryNotionalUsd / maxLev;
    const closeAt = trip.closedAt !== null && trip.closedAt >= trip.openedAt ? trip.closedAt : trip.openedAt;
    const closeKind: 0 | 2 = closeAt === trip.openedAt ? 2 : 0;
    events.push({ at: trip.openedAt, kind: 1, notional: trip.entryNotionalUsd, margin });
    events.push({ at: closeAt, kind: closeKind, notional: -trip.entryNotionalUsd, margin: -margin });
  }
  events.sort((a, b) => a.at - b.at || a.kind - b.kind);

  let curNotional = 0;
  let curMargin = 0;
  let peakNotionalUsd = 0;
  let peakMarginFloor = 0;
  for (const ev of events) {
    curNotional = Math.max(0, curNotional + ev.notional);
    curMargin = Math.max(0, curMargin + ev.margin);
    if (curNotional > peakNotionalUsd) peakNotionalUsd = curNotional;
    if (curMargin > peakMarginFloor) peakMarginFloor = curMargin;
  }
  return { peakNotionalUsd, peakMarginFloor };
}

/**
 * Adversarial first-minute stop-loss check for one closed Phoenix trip.
 *
 * Unlike a personal journal hint, league scoring requires a real protective stop:
 * - Matching symbol and closing side (`sell` for long, `buy` for short);
 * - Trigger price on the loss-bounding side of entry when both prices are known;
 * - Size covering at least 50 % of the trade's peak units when size is known;
 * - Placed for THIS trade within `[openedAt - 10s, min(openedAt + 60s, closedAt)]`
 *   (rejects stale resting stops from prior trades, late stops, and post-close retroactive spoofing);
 * - Not cancelled or expired immediately after placement (must survive >= 60s or until trade close).
 * - If order history was truncated before covering `openedAt + 60s` (`ordersFrom > openedAt + 60s`)
 *   and no matching stop was found, returns `"unknown"` (1.0x neutral) instead of penalizing.
 */
export function leagueFirstMinuteStop(
  trip: Trip,
  orders: readonly FuturesOrderRecord[] | null,
  ordersFrom: number | null = null,
): "yes" | "no" | "unknown" {
  if (orders === null) return "unknown";
  const expectedSide: "buy" | "sell" = trip.side === "long" ? "sell" : "buy";
  const sym = trip.symbol.toLowerCase();
  const closedAt = trip.closedAt ?? Number.POSITIVE_INFINITY;
  const maxPlaceAt = Math.min(trip.openedAt + STOP_WINDOW_MS, closedAt);

  for (const order of orders) {
    if (!order.stop) continue;
    if (order.symbol.toLowerCase() !== sym) continue;
    if (order.side !== expectedSide) continue;
    if (order.placedAt === null) continue;
    if (order.placedAt < trip.openedAt - STOP_ENTRY_SLACK_MS) continue;
    if (order.placedAt > maxPlaceAt) continue;

    /* Loss-bounding trigger price check when both entry and stop prices are known. */
    if (trip.entryPriceUsd !== null && order.priceUsd !== null) {
      if (trip.side === "long" && !(order.priceUsd < trip.entryPriceUsd)) continue;
      if (trip.side === "short" && !(order.priceUsd > trip.entryPriceUsd)) continue;
    }

    /* Meaningful coverage check prevents $0.01 dummy stop orders. */
    if (order.sizeUnits !== null && trip.peakUnits > 0 && order.sizeUnits < trip.peakUnits * STOP_MIN_SIZE_RATIO) {
      continue;
    }

    /* Reject place-then-immediately-cancel or immediate-expiry spoofing. */
    if (order.status === "cancelled" || order.status === "expired") {
      if (order.endedAt === null) continue;
      const livedMs = order.endedAt - order.placedAt;
      const heldToClose = Number.isFinite(closedAt) && order.endedAt >= closedAt - STOP_CLOSE_SLACK_MS;
      if (!heldToClose && livedMs < STOP_WINDOW_MS) continue;
    } else if (order.endedAt !== null && order.endedAt < trip.openedAt - STOP_ENTRY_SLACK_MS) {
      continue;
    }

    return "yes";
  }

  /* Truncated order history that did not cover the full entry stop window stays neutral (`unknown`). */
  if (ordersFrom !== null && ordersFrom > trip.openedAt - STOP_ENTRY_SLACK_MS) {
    return "unknown";
  }

  return "no";
}

/* ---------------------------------------------------------------- traders league */

export type TraderScoreInput = Readonly<{
  wallet: string;
  division: DivisionId;
  joinedAt: number;
  season: Pick<SeasonWindow, "startMs" | "endMs">;
  /** All closed trips reconstructed from Phoenix fills + funding + orders. */
  closedTrips: readonly Trip[];
  /** Order history for first-minute stop-loss verification; null when unavailable. */
  orders: readonly FuturesOrderRecord[] | null;
  /** Oldest timestamp reached when order history was truncated; null when complete. */
  ordersFrom?: number | null;
  /** Phoenix collateral observed at season start or join time (USD); null if unavailable. */
  joinCollateralUsd: number | null;
  /** Current Phoenix collateral/equity USD (closing/live anchor, backed out of post-season PnL); null if unavailable. */
  currentCollateralUsd: number | null;
  /** Optional map of market symbol -> max leverage on Phoenix, for minimum margin floor. */
  maxLeverageBySymbol?: Readonly<Record<string, number>>;
  /** Magnitude (>= 0 USD) of unrealized loss on open positions at evaluation time. */
  openUnrealizedLossUsd?: number;
  /** Set true when upstream fills/orders/account/mark-price reads were incomplete. */
  partial?: boolean;
}>;

/**
 * Compute capital base across a sequence of closed trips without unweighted trade-count averaging.
 *
 * Defends against withdrawal exploits, multi-market leverage splitting, and dust-trade spam by taking
 * the maximum of:
 * 1) Collateral observed at season start / join (`joinCollateralUsd`),
 * 2) Implied starting equity (`currentCollateralUsd - netUsd`),
 * 3) Peak concurrent initial margin required by Phoenix (`peakConcurrentExposure`),
 * 4) Drawdown coverage (`maxDrawdownUsd + peakMarginFloor`).
 */
export function averageCollateralUsd(
  trips: readonly Trip[],
  netUsd: number,
  maxDrawdownUsd: number,
  joinCollateralUsd: number | null,
  currentCollateralUsd: number | null,
  maxLeverageBySymbol?: Readonly<Record<string, number>>,
): number {
  const { peakMarginFloor } = peakConcurrentExposure(trips, maxLeverageBySymbol);
  const joinAnchor = joinCollateralUsd !== null && Number.isFinite(joinCollateralUsd) && joinCollateralUsd > 0 ? joinCollateralUsd : 0;
  const safeNet = Number.isFinite(netUsd) ? netUsd : 0;
  const impliedStart = currentCollateralUsd !== null && Number.isFinite(currentCollateralUsd) ? Math.max(0, currentCollateralUsd - safeNet) : 0;
  const safeDd = Number.isFinite(maxDrawdownUsd) && maxDrawdownUsd > 0 ? maxDrawdownUsd : 0;
  const drawdownFloor = safeDd > 0 ? safeDd + Math.max(peakMarginFloor, LEAGUE_RULES.minCapitalUsd) : 0;

  return Math.max(joinAnchor, impliedStart, peakMarginFloor, drawdownFloor, LEAGUE_RULES.minCapitalUsd);
}

/** Filter closed trips belonging to this season and opened strictly after the wallet joined. */
export function seasonTripsFor(closedTrips: readonly Trip[], joinedAt: number, season: Pick<SeasonWindow, "startMs" | "endMs">): Trip[] {
  return closedTrips
    .filter((trip) => trip.closedAt !== null && trip.openedAt >= joinedAt && inSeasonMs(trip.closedAt, season))
    .sort((a, b) => (a.closedAt as number) - (b.closedAt as number));
}

export function scoreTrader(input: TraderScoreInput): LeagueScoreRow {
  const trips = seasonTripsFor(input.closedTrips, input.joinedAt, input.season);
  const tradesCount = trips.length;
  const activeDaySet = new Set<string>();
  let stopYes = 0;
  let stopNo = 0;
  let partial = input.partial === true;

  for (const trip of trips) {
    if (trip.closedAt !== null) activeDaySet.add(utcDateKey(trip.closedAt));
    if (trip.fundingPartial || trip.feesPartial) partial = true;
    const stop = leagueFirstMinuteStop(trip, input.orders, input.ordersFrom ?? null);
    if (stop === "yes") stopYes += 1;
    else if (stop === "no") stopNo += 1;
  }

  const activeDays = activeDaySet.size;
  const qualified = tradesCount >= LEAGUE_RULES.traderMinTrades && activeDays >= LEAGUE_RULES.traderMinDays;

  if (tradesCount === 0) {
    return {
      wallet: input.wallet,
      league: "traders",
      division: input.division,
      joinedAt: input.joinedAt,
      qualified: false,
      score: 0,
      returnPct: 0,
      drawdownPct: 0,
      disciplineMultiplier: 1,
      stopShare: null,
      tradesCount: 0,
      activeDays: 0,
      marketsCount: 0,
      hitsCount: 0,
      agentsCount: 0,
      netUsd: 0,
      partial,
    };
  }

  const summary = summaryOf(trips);
  const realizedNet = Number.isFinite(summary.netUsd) ? summary.netUsd : 0;
  const curve = curveOf(trips);
  const realizedDd = drawdownOf(curve);
  const openLoss =
    typeof input.openUnrealizedLossUsd === "number" && Number.isFinite(input.openUnrealizedLossUsd) && input.openUnrealizedLossUsd > 0
      ? input.openUnrealizedLossUsd
      : 0;

  /* Incorporate open unrealized losses so holding losing positions open past Sunday cannot hide drawdown. */
  const peakRealized = curve.reduce((m, pt) => (pt.valueUsd > m ? pt.valueUsd : m), 0);
  const markToMarketNet = realizedNet - openLoss;
  const maxDrawdownUsd = Math.max(realizedDd, Math.max(0, peakRealized - markToMarketNet));

  const { peakNotionalUsd } = peakConcurrentExposure(trips, input.maxLeverageBySymbol);
  const capital = averageCollateralUsd(
    trips,
    realizedNet,
    maxDrawdownUsd,
    input.joinCollateralUsd,
    input.currentCollateralUsd,
    input.maxLeverageBySymbol,
  );

  const returnPct = markToMarketNet / capital;
  const drawdownPct = maxDrawdownUsd / capital;
  const effectiveLeverage = Math.max(1, peakNotionalUsd / capital);
  const knownStops = stopYes + stopNo;
  const stopShare = knownStops > 0 ? stopYes / knownStops : null;
  const disciplineMultiplier = disciplineMultiplierOf(stopShare);
  const score = compositeCapitalScore(returnPct, drawdownPct, disciplineMultiplier, effectiveLeverage);

  return {
    wallet: input.wallet,
    league: "traders",
    division: input.division,
    joinedAt: input.joinedAt,
    qualified,
    score,
    returnPct: roundScore(returnPct),
    drawdownPct: roundScore(drawdownPct),
    disciplineMultiplier: roundScore(disciplineMultiplier),
    stopShare: stopShare === null ? null : roundScore(stopShare),
    tradesCount,
    activeDays,
    marketsCount: 0,
    hitsCount: 0,
    agentsCount: 0,
    netUsd: roundCents(markToMarketNet),
    partial,
  };
}

/* ---------------------------------------------------------------- predictors league */

export type PredictorMarketSample = Readonly<{
  /** Unique market/vault address. */
  market: string;
  /** True only when judged by Ryntra's price judge on a verified rule. */
  ryntraJudged: boolean;
  /** Resolved winning side; null if unresolved or voided. */
  winning: "yes" | "no" | null;
  voided: boolean;
  /** Resolution/decision timestamp, unix seconds. */
  decidedAtSec: number;
  /** Crowd launch probability of YES in basis points (100..9900). */
  launchYesBps: number;
  /** Wallet's total post-join YES commitment (raw units). */
  yesAmount: bigint;
  /** Wallet's total post-join NO commitment (raw units). */
  noAmount: bigint;
  /** Earliest post-join commitment timestamp, unix seconds. */
  committedAtSec: number;
  /** True if the wallet committed on this vault BEFORE joining the league (excludes whole vault). */
  hasPreJoinCommit?: boolean;
}>;

export type PredictorScoreInput = Readonly<{
  wallet: string;
  division: DivisionId;
  joinedAt: number;
  season: Pick<SeasonWindow, "startMs" | "endMs">;
  markets: readonly PredictorMarketSample[];
  partial?: boolean;
}>;

/**
 * Single market prediction score against launch crowd odds:
 *   hit  -> +(1 - q)
 *   miss -> -q
 * where q is the crowd launch odds of the chosen side in [0.01, 0.99].
 * Against a calibrated crowd, random guessing has zero expected value.
 */
export function predictionMarketScore(side: "yes" | "no", winning: "yes" | "no", launchYesBps: number): number | null {
  if (!Number.isFinite(launchYesBps) || launchYesBps < 100 || launchYesBps > 9_900) return null;
  const qYes = launchYesBps / 10_000;
  const q = side === "yes" ? qYes : 1 - qYes;
  return side === winning ? 1 - q : -q;
}

export function scorePredictor(input: PredictorScoreInput): LeagueScoreRow {
  /* Round UP join time to the next whole second so same-second pre-join commits never slip in. */
  const joinedSec = Math.ceil(input.joinedAt / 1_000);
  const seen = new Set<string>();
  let marketsCount = 0;
  let hitsCount = 0;
  let scoreSum = 0;

  for (const sample of input.markets) {
    if (!sample.ryntraJudged || sample.voided || sample.winning === null) continue;
    if (sample.hasPreJoinCommit === true) continue;
    if (seen.has(sample.market)) continue;
    if (!inSeasonSec(sample.decidedAtSec, input.season)) continue;
    if (sample.committedAtSec < joinedSec) continue;

    /* Net side prevents two-sided hedging on one vault from farming count or guaranteed hits. */
    if (sample.yesAmount === sample.noAmount) continue;
    const side: "yes" | "no" = sample.yesAmount > sample.noAmount ? "yes" : "no";
    const delta = predictionMarketScore(side, sample.winning, sample.launchYesBps);
    if (delta === null) continue;

    seen.add(sample.market);
    marketsCount += 1;
    if (side === sample.winning) hitsCount += 1;
    scoreSum += delta;
  }

  const qualified = marketsCount >= LEAGUE_RULES.predictorMinMarkets;

  return {
    wallet: input.wallet,
    league: "predictors",
    division: input.division,
    joinedAt: input.joinedAt,
    qualified,
    score: roundScore(scoreSum),
    returnPct: null,
    drawdownPct: null,
    disciplineMultiplier: null,
    stopShare: null,
    tradesCount: 0,
    activeDays: 0,
    marketsCount,
    hitsCount,
    agentsCount: 0,
    netUsd: null,
    partial: input.partial === true,
  };
}

/* ---------------------------------------------------------------- agents league */

export type FuturesAgentSample = Readonly<{
  kind: "futures";
  /** Dedicated agent vault address. */
  vault: string;
  /** Signed USDC margin budget of the agent (USD). */
  budgetUsd: number;
  closedTrips: readonly Trip[];
  orders: readonly FuturesOrderRecord[] | null;
  /** Oldest timestamp reached when order history was truncated; null when complete. */
  ordersFrom?: number | null;
  /** Observed current collateral on the agent vault (prevents direct top-up budget gaming). */
  currentCollateralUsd?: number | null;
  /** Unrealized loss on open positions held by this agent vault (>= 0 USD). */
  openUnrealizedLossUsd?: number;
}>;

export type SpotAgentTradeCycle = Readonly<{
  closedAt: number;
  openedAt: number;
  /** Realized net PnL of this cycle in USD. */
  netUsd: number;
  /** Whether an automated stop exit rule was configured on the mandate. */
  hasStopRule: boolean;
}>;

export type SpotAgentSample = Readonly<{
  kind: "spot";
  policy: string;
  /** Signed budget in USD at evaluation price. */
  budgetUsd: number;
  cycles: readonly SpotAgentTradeCycle[];
}>;

export type AgentSample = FuturesAgentSample | SpotAgentSample;

export type AgentScoreInput = Readonly<{
  wallet: string;
  division: DivisionId;
  joinedAt: number;
  season: Pick<SeasonWindow, "startMs" | "endMs">;
  agents: readonly AgentSample[];
  maxLeverageBySymbol?: Readonly<Record<string, number>>;
  partial?: boolean;
}>;

type AgentEventPoint = Readonly<{
  closedAt: number;
  netUsd: number;
  stop: "yes" | "no" | "unknown";
  partial: boolean;
}>;

export function scoreAgent(input: AgentScoreInput): LeagueScoreRow {
  const events: AgentEventPoint[] = [];
  const allFuturesTrips: Trip[] = [];
  const seenTripIds = new Set<string>();
  const seenVaultCollateral = new Set<string>();
  const seenVaultOpenLoss = new Set<string>();
  let totalBudgetUsd = 0;
  let openLossTotal = 0;
  let vaultCollateralFloor = 0;
  let futuresRealizedNet = 0;
  let agentsCount = 0;
  let partial = input.partial === true;

  for (const agent of input.agents) {
    if (!Number.isFinite(agent.budgetUsd) || agent.budgetUsd <= 0) continue;

    if (agent.kind === "futures") {
      /* Always include vault-level collateral & open unrealized losses even when this record has 0 closed trips. */
      if (
        !seenVaultCollateral.has(agent.vault) &&
        typeof agent.currentCollateralUsd === "number" &&
        Number.isFinite(agent.currentCollateralUsd) &&
        agent.currentCollateralUsd > 0
      ) {
        seenVaultCollateral.add(agent.vault);
        vaultCollateralFloor += agent.currentCollateralUsd;
      }
      if (
        !seenVaultOpenLoss.has(agent.vault) &&
        typeof agent.openUnrealizedLossUsd === "number" &&
        Number.isFinite(agent.openUnrealizedLossUsd) &&
        agent.openUnrealizedLossUsd > 0
      ) {
        seenVaultOpenLoss.add(agent.vault);
        openLossTotal += agent.openUnrealizedLossUsd;
      }

      const trips = seasonTripsFor(agent.closedTrips, input.joinedAt, input.season).filter((trip) => {
        const key = `${agent.vault}:${trip.id}`;
        if (seenTripIds.has(key)) return false;
        seenTripIds.add(key);
        return true;
      });
      if (trips.length === 0) continue;

      agentsCount += 1;
      totalBudgetUsd += agent.budgetUsd;
      for (const trip of trips) {
        allFuturesTrips.push(trip);
        const net = Number.isFinite(trip.netUsd) ? trip.netUsd : 0;
        futuresRealizedNet += net;
        events.push({
          closedAt: trip.closedAt as number,
          netUsd: net,
          stop: leagueFirstMinuteStop(trip, agent.orders, agent.ordersFrom ?? null),
          partial: trip.fundingPartial || trip.feesPartial,
        });
      }
    } else {
      const cycles = agent.cycles.filter((c) => c.openedAt >= input.joinedAt && inSeasonMs(c.closedAt, input.season));
      if (cycles.length === 0) continue;
      agentsCount += 1;
      totalBudgetUsd += agent.budgetUsd;
      for (const cycle of cycles) {
        events.push({
          closedAt: cycle.closedAt,
          netUsd: Number.isFinite(cycle.netUsd) ? cycle.netUsd : 0,
          stop: cycle.hasStopRule ? "yes" : "no",
          partial: false,
        });
      }
    }
  }

  events.sort((a, b) => a.closedAt - b.closedAt);

  if (events.length === 0 || totalBudgetUsd <= 0) {
    return {
      wallet: input.wallet,
      league: "agents",
      division: input.division,
      joinedAt: input.joinedAt,
      qualified: false,
      score: 0,
      returnPct: 0,
      drawdownPct: 0,
      disciplineMultiplier: 1,
      stopShare: null,
      tradesCount: 0,
      activeDays: 0,
      marketsCount: 0,
      hitsCount: 0,
      agentsCount,
      netUsd: 0,
      partial,
    };
  }

  const activeDaySet = new Set<string>();
  let realizedNet = 0;
  let peak = 0;
  let realizedDd = 0;
  let stopYes = 0;
  let stopNo = 0;

  for (const ev of events) {
    activeDaySet.add(utcDateKey(ev.closedAt));
    realizedNet += ev.netUsd;
    if (realizedNet > peak) peak = realizedNet;
    const dd = peak - realizedNet;
    if (dd > realizedDd) realizedDd = dd;
    if (ev.stop === "yes") stopYes += 1;
    else if (ev.stop === "no") stopNo += 1;
    if (ev.partial) partial = true;
  }

  const tradesCount = events.length;
  const activeDays = activeDaySet.size;
  const qualified = tradesCount >= LEAGUE_RULES.agentMinTrades && activeDays >= LEAGUE_RULES.agentMinDays;

  const { peakNotionalUsd, peakMarginFloor } = peakConcurrentExposure(allFuturesTrips, input.maxLeverageBySymbol);
  const markToMarketNet = realizedNet - openLossTotal;
  const maxDrawdownUsd = Math.max(realizedDd, Math.max(0, peak - markToMarketNet));
  /* Back out ONLY futures realized PnL from futures vault collateral so spot gains cannot mask futures top-ups. */
  const impliedFuturesStart = vaultCollateralFloor > 0 ? Math.max(0, vaultCollateralFloor - futuresRealizedNet) : 0;
  const drawdownFloor = maxDrawdownUsd > 0 ? maxDrawdownUsd + Math.max(peakMarginFloor, LEAGUE_RULES.minCapitalUsd) : 0;
  const capital = Math.max(totalBudgetUsd, impliedFuturesStart, peakMarginFloor, drawdownFloor, LEAGUE_RULES.minCapitalUsd);
  const effectiveLeverage = Math.max(1, peakNotionalUsd / capital);

  const returnPct = markToMarketNet / capital;
  const drawdownPct = maxDrawdownUsd / capital;
  const knownStops = stopYes + stopNo;
  const stopShare = knownStops > 0 ? stopYes / knownStops : null;
  const disciplineMultiplier = disciplineMultiplierOf(stopShare);
  const score = compositeCapitalScore(returnPct, drawdownPct, disciplineMultiplier, effectiveLeverage);

  return {
    wallet: input.wallet,
    league: "agents",
    division: input.division,
    joinedAt: input.joinedAt,
    qualified,
    score,
    returnPct: roundScore(returnPct),
    drawdownPct: roundScore(drawdownPct),
    disciplineMultiplier: roundScore(disciplineMultiplier),
    stopShare: stopShare === null ? null : roundScore(stopShare),
    tradesCount,
    activeDays,
    marketsCount: 0,
    hitsCount: 0,
    agentsCount,
    netUsd: roundCents(markToMarketNet),
    partial,
  };
}
