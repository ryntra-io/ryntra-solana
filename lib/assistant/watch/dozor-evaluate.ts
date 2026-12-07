/**
 * Pure deterministic Dozor evaluators across all three domains:
 * 1. Open perpetuals on Phoenix (liquidation proximity tiers with hysteresis, open > N min without stop, funding sign flip)
 * 2. Predictions / Pari positions (live, resolved, claimable for winners only, refund, voided)
 * 3. Held / watched coins (move > max(movePct, usualMultiplier * usualDailyPct) and fresh tagged news)
 *
 * Pure — zero network, zero store, zero model calls.
 */

import type { MarketMetrics } from "../../futures-brief/types.ts";
import type { PariView } from "../../predictions/pm-amm/bet/view.ts";
import type { DigestStory } from "../news/store.ts";
import { liquidationDistancePct } from "./day-list-evaluate.ts";
import type { DozorPerpPosition } from "./dozor-phoenix.ts";
import type {
  DozorCoinSeen,
  DozorPariSeen,
  DozorPerpSeen,
  DozorRecord,
  DozorState,
} from "./dozor-store.ts";
import {
  DOZOR_TRIGGER_PREFIX,
  DOZOR_URGENT_PREFIX,
  dozorCoinMoveWords,
  dozorCoinNewsWords,
  dozorCta,
  dozorPariWords,
  dozorPerpFundingWords,
  dozorPerpLiqWords,
  dozorPerpNoStopWords,
  type DozorTextPair,
} from "./dozor-words.ts";

export const LIQ_HYSTERESIS_PCT = 1.5;
export const URGENT_LIQ_PCT = 5;
export const NO_STOP_COOLDOWN_MS = 6 * 3_600_000;
export const FUNDING_COOLDOWN_MS = 4 * 3_600_000;
export const COIN_MOVE_COOLDOWN_MS = 6 * 3_600_000;
export const NEWS_FRESH_MS = 24 * 3_600_000;
const FUNDING_DEADBAND_ANNUAL_PCT = 1.0;

export type DozorCoinSnapshot = Readonly<{
  mint: string;
  symbol: string;
  priceUsd: number;
  change24hPct: number | null;
  /** Estimated usual daily % range from historical samples (null when history unavailable). */
  usualDailyPct: number | null;
  latestNews: DigestStory | null;
}>;

export type DozorEvent = Readonly<{
  triggerId: string;
  scope: "perp" | "pari" | "coin";
  urgent: boolean;
  href: string;
  context: string;
  text: DozorTextPair;
  cta: Readonly<{ en: string; uk: string }>;
}>;

export type DozorEvalInput = Readonly<{
  config: DozorRecord;
  nowMs: number;
  /** Null when Phoenix trader state could not be read reliably (preserves prior state). */
  positions: ReadonlyMap<string, DozorPerpPosition> | null;
  marketsBySymbol: ReadonlyMap<string, MarketMetrics> | null;
  /** Null when pari positions could not be read reliably. */
  pariMine: readonly PariView[] | null;
  /** Null when coin quotes/news could not be read reliably. */
  coins: readonly DozorCoinSnapshot[] | null;
}>;

export type DozorEvalResult = Readonly<{
  events: readonly DozorEvent[];
  nextState: DozorState;
}>;

/** Safe unsigned decimal parser for on-chain raw token amounts (never throws). */
export function parseRawAmount(raw: string | null | undefined): bigint | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,30}$/.test(trimmed)) return null;
  return BigInt(trimmed);
}

/** True only when a participant's stake won a non-zero payout (prevents false "claim ready" alerts to losing bettors). */
export function pariHasWinningPayout(pari: Pick<PariView, "state" | "winning" | "mine">): boolean {
  if (!pari.mine || !pari.mine.can.includes("claim") || pari.state === "voided") return false;
  if (pari.state === "settled") {
    const payout = parseRawAmount(pari.mine.payout);
    return payout !== null && payout > 0n;
  }
  if (pari.state === "resolved") {
    const yesAmt = parseRawAmount(pari.mine.yes) ?? 0n;
    const noAmt = parseRawAmount(pari.mine.no) ?? 0n;
    if (pari.winning === "yes") return yesAmt > 0n;
    if (pari.winning === "no") return noAmt > 0n;
  }
  return false;
}

function fundingSign(annualPct: number | null): -1 | 0 | 1 | null {
  if (annualPct === null || !Number.isFinite(annualPct)) return null;
  if (annualPct >= FUNDING_DEADBAND_ANNUAL_PCT) return 1;
  if (annualPct <= -FUNDING_DEADBAND_ANNUAL_PCT) return -1;
  return 0;
}

function evaluatePerps(
  config: DozorRecord,
  positions: ReadonlyMap<string, DozorPerpPosition> | null,
  marketsBySymbol: ReadonlyMap<string, MarketMetrics> | null,
  nowMs: number,
  events: DozorEvent[],
): Record<string, DozorPerpSeen> {
  if (!config.perps.enabled || positions === null) {
    return { ...config.state.perps };
  }
  const nowIso = new Date(nowMs).toISOString();
  const nextPerps: Record<string, DozorPerpSeen> = {};
  const tiers = [...config.perps.liqTiersPct].sort((a, b) => b - a);
  const noStopMs = config.perps.noStopMinutes * 60_000;

  for (const [symbol, pos] of positions.entries()) {
    const prev: DozorPerpSeen = config.state.perps[symbol] ?? {
      firstNoStopAt: null,
      noStopNotifiedAt: null,
      liqTierSent: null,
      lastFundingSign: null,
      fundingNotifiedAt: null,
    };

    let firstNoStopAt = prev.firstNoStopAt;
    let noStopNotifiedAt = prev.noStopNotifiedAt;
    let liqTierSent = prev.liqTierSent;
    let lastFundingSign = prev.lastFundingSign;
    let fundingNotifiedAt = prev.fundingNotifiedAt;

    /* 1. Liquidation proximity (progressive tiers with hysteresis) */
    if (pos.liquidationUsd !== null) {
      const dist = liquidationDistancePct({
        symbol: pos.symbol,
        side: pos.side,
        markUsd: pos.markUsd,
        liquidationUsd: pos.liquidationUsd,
      });
      if (dist !== null) {
        if (liqTierSent !== null && dist > liqTierSent + LIQ_HYSTERESIS_PCT) {
          const stillBreached = tiers.filter((t) => dist <= t);
          liqTierSent = stillBreached.length > 0 ? stillBreached[stillBreached.length - 1]! : null;
        }
        const breached = tiers.filter((t) => dist <= t);
        const tightest = breached.length > 0 ? breached[breached.length - 1]! : null;
        if (tightest !== null && (liqTierSent === null || tightest < liqTierSent)) {
          const urgent = tightest <= URGENT_LIQ_PCT || dist <= URGENT_LIQ_PCT;
          const bucket = Math.floor(nowMs / (30 * 60_000));
          const prefix = urgent ? DOZOR_URGENT_PREFIX : DOZOR_TRIGGER_PREFIX;
          events.push({
            triggerId: `${prefix}liq:${symbol}:${pos.side}:${tightest}:${bucket}`,
            scope: "perp",
            urgent,
            href: `/futures/${encodeURIComponent(symbol)}`,
            context: `${symbol}-PERP`,
            text: dozorPerpLiqWords({
              symbol,
              side: pos.side,
              distancePct: dist,
              markUsd: pos.markUsd,
              liquidationUsd: pos.liquidationUsd,
              tierPct: tightest,
            }),
            cta: { en: dozorCta("en", "perp"), uk: dozorCta("uk", "perp") },
          });
          liqTierSent = tightest;
        }
      }
    }

    /* 2. Open position without stop-loss past configured minutes */
    if (pos.hasStop || config.perps.noStopMinutes === 0) {
      firstNoStopAt = null;
      noStopNotifiedAt = null;
    } else {
      const startedMs = firstNoStopAt ? Date.parse(firstNoStopAt) : NaN;
      if (!Number.isFinite(startedMs)) {
        firstNoStopAt = nowIso;
      } else {
        const elapsedMs = nowMs - startedMs;
        const lastNotifiedMs = noStopNotifiedAt ? Date.parse(noStopNotifiedAt) : 0;
        if (elapsedMs >= noStopMs && nowMs - lastNotifiedMs >= NO_STOP_COOLDOWN_MS) {
          const bucket = Math.floor(nowMs / NO_STOP_COOLDOWN_MS);
          events.push({
            triggerId: `${DOZOR_TRIGGER_PREFIX}nostop:${symbol}:${pos.side}:${bucket}`,
            scope: "perp",
            urgent: false,
            href: `/futures/${encodeURIComponent(symbol)}`,
            context: `${symbol}-PERP`,
            text: dozorPerpNoStopWords({
              symbol,
              side: pos.side,
              markUsd: pos.markUsd,
              minutesOpen: elapsedMs / 60_000,
            }),
            cta: { en: dozorCta("en", "perp"), uk: dozorCta("uk", "perp") },
          });
          noStopNotifiedAt = nowIso;
        }
      }
    }

    /* 3. Funding rate sign flip */
    const metric = marketsBySymbol?.get(symbol) ?? null;
    const rate = metric?.fundingNowAnnualPercent?.value ?? metric?.fundingAnnualPercent?.value ?? null;
    const sign = fundingSign(rate);
    if (config.perps.fundingFlip && sign !== null && sign !== 0) {
      const lastNotifiedMs = fundingNotifiedAt ? Date.parse(fundingNotifiedAt) : 0;
      if (lastFundingSign !== null && lastFundingSign !== 0 && lastFundingSign !== sign && nowMs - lastNotifiedMs >= FUNDING_COOLDOWN_MS) {
        const bucket = Math.floor(nowMs / FUNDING_COOLDOWN_MS);
        events.push({
          triggerId: `${DOZOR_TRIGGER_PREFIX}funding:${symbol}:${pos.side}:${sign > 0 ? "pos" : "neg"}:${bucket}`,
          scope: "perp",
          urgent: false,
          href: `/futures/${encodeURIComponent(symbol)}`,
          context: `${symbol}-PERP`,
          text: dozorPerpFundingWords({
            symbol,
            side: pos.side,
            annualPct: rate ?? 0,
          }),
          cta: { en: dozorCta("en", "perp"), uk: dozorCta("uk", "perp") },
        });
        fundingNotifiedAt = nowIso;
      }
      lastFundingSign = sign;
    }

    nextPerps[symbol] = {
      firstNoStopAt,
      noStopNotifiedAt,
      liqTierSent,
      lastFundingSign,
      fundingNotifiedAt,
    };
  }

  return nextPerps;
}

function evaluatePari(
  config: DozorRecord,
  pariMine: readonly PariView[] | null,
  events: DozorEvent[],
): Record<string, DozorPariSeen> {
  if (!config.predictions.enabled || pariMine === null) {
    return { ...config.state.pari };
  }
  const nextPari: Record<string, DozorPariSeen> = {};
  for (const pari of pariMine) {
    if (!pari.mine) continue;
    const yesAmt = parseRawAmount(pari.mine.yes);
    const noAmt = parseRawAmount(pari.mine.no);
    if (yesAmt === null || noAmt === null) continue;
    const hasStake = yesAmt > 0n || noAmt > 0n;
    if (!hasStake) continue;

    const prev: DozorPariSeen | undefined = config.state.pari[pari.vault];
    let liveSent = prev?.liveSent ?? false;
    let resolvedSent = prev?.resolvedSent ?? false;
    let claimSent = prev?.claimSent ?? false;
    let refundSent = prev?.refundSent ?? false;
    let voidedSent = prev?.voidedSent ?? false;

    const href = `/predictions/pari/${encodeURIComponent(pari.vault)}`;
    const hasWinningClaim = pariHasWinningPayout(pari);
    const canRefund = pari.mine.can.includes("refund");

    /* Actionable money states (voided / winner claim / refund) first, then factual transitions (resolved / live). */
    if (config.predictions.voided && pari.state === "voided" && !voidedSent) {
      events.push({
        triggerId: `${DOZOR_TRIGGER_PREFIX}pari:voided:${pari.vault}`,
        scope: "pari",
        urgent: false,
        href,
        context: pari.name.slice(0, 48),
        text: dozorPariWords({ kind: "voided", name: pari.name, winning: null }),
        cta: { en: dozorCta("en", "pari"), uk: dozorCta("uk", "pari") },
      });
      voidedSent = true;
    } else if (config.predictions.claimable && hasWinningClaim && !claimSent) {
      events.push({
        triggerId: `${DOZOR_TRIGGER_PREFIX}pari:claim:${pari.vault}`,
        scope: "pari",
        urgent: false,
        href,
        context: pari.name.slice(0, 48),
        text: dozorPariWords({ kind: "claimable", name: pari.name, winning: pari.winning }),
        cta: { en: dozorCta("en", "pari"), uk: dozorCta("uk", "pari") },
      });
      claimSent = true;
      resolvedSent = true;
    } else if (config.predictions.refund && canRefund && !refundSent) {
      events.push({
        triggerId: `${DOZOR_TRIGGER_PREFIX}pari:refund:${pari.vault}`,
        scope: "pari",
        urgent: false,
        href,
        context: pari.name.slice(0, 48),
        text: dozorPariWords({ kind: "refund", name: pari.name, winning: null }),
        cta: { en: dozorCta("en", "pari"), uk: dozorCta("uk", "pari") },
      });
      refundSent = true;
    } else if (
      config.predictions.resolved &&
      (pari.state === "resolved" || pari.state === "settled") &&
      !resolvedSent &&
      prev !== undefined
    ) {
      events.push({
        triggerId: `${DOZOR_TRIGGER_PREFIX}pari:resolved:${pari.vault}`,
        scope: "pari",
        urgent: false,
        href,
        context: pari.name.slice(0, 48),
        text: dozorPariWords({ kind: "resolved", name: pari.name, winning: pari.winning }),
        cta: { en: dozorCta("en", "pari"), uk: dozorCta("uk", "pari") },
      });
      resolvedSent = true;
    } else if (
      config.predictions.live &&
      pari.state === "live" &&
      !liveSent &&
      prev !== undefined &&
      prev.lastState !== "live"
    ) {
      events.push({
        triggerId: `${DOZOR_TRIGGER_PREFIX}pari:live:${pari.vault}`,
        scope: "pari",
        urgent: false,
        href,
        context: pari.name.slice(0, 48),
        text: dozorPariWords({ kind: "live", name: pari.name, winning: null }),
        cta: { en: dozorCta("en", "pari"), uk: dozorCta("uk", "pari") },
      });
      liveSent = true;
    } else if (prev === undefined && (pari.state === "resolved" || pari.state === "settled")) {
      /* Establish baseline on first pass so historical resolved losing positions do not storm the inbox. */
      resolvedSent = true;
    }

    nextPari[pari.vault] = {
      lastState: pari.state,
      liveSent,
      resolvedSent,
      claimSent,
      refundSent,
      voidedSent,
    };
  }
  return nextPari;
}

export function significantCoinThresholdPct(movePct: number, usualMultiplier: number, usualDailyPct: number | null): number {
  const usual = usualDailyPct !== null && Number.isFinite(usualDailyPct) && usualDailyPct > 0 ? usualDailyPct * usualMultiplier : 0;
  return Math.max(movePct, Math.round(usual * 10) / 10);
}

function evaluateCoins(
  config: DozorRecord,
  coins: readonly DozorCoinSnapshot[] | null,
  nowMs: number,
  events: DozorEvent[],
): Record<string, DozorCoinSeen> {
  if (!config.coins.enabled || coins === null) {
    return { ...config.state.coins };
  }
  const nowIso = new Date(nowMs).toISOString();
  const nextCoins: Record<string, DozorCoinSeen> = { ...config.state.coins };

  for (const coin of coins) {
    const prev: DozorCoinSeen = nextCoins[coin.mint] ?? {
      lastMoveAt: null,
      lastMoveDirection: null,
      lastNewsId: null,
    };
    let lastMoveAt = prev.lastMoveAt;
    let lastMoveDirection = prev.lastMoveDirection;
    let lastNewsId = prev.lastNewsId;

    if (coin.change24hPct !== null && Number.isFinite(coin.change24hPct)) {
      const threshold = significantCoinThresholdPct(config.coins.movePct, config.coins.usualMultiplier, coin.usualDailyPct);
      const absMove = Math.abs(coin.change24hPct);
      const direction: "up" | "down" = coin.change24hPct >= 0 ? "up" : "down";
      const lastMoveMs = lastMoveAt ? Date.parse(lastMoveAt) : 0;

      if (
        absMove >= threshold &&
        (nowMs - lastMoveMs >= COIN_MOVE_COOLDOWN_MS || lastMoveDirection !== direction)
      ) {
        const bucket = Math.floor(nowMs / COIN_MOVE_COOLDOWN_MS);
        events.push({
          triggerId: `${DOZOR_TRIGGER_PREFIX}coin:move:${coin.mint}:${direction}:${bucket}`,
          scope: "coin",
          urgent: false,
          href: `/coin/${encodeURIComponent(coin.mint)}`,
          context: coin.symbol,
          text: dozorCoinMoveWords({
            symbol: coin.symbol,
            change24hPct: coin.change24hPct,
            priceUsd: coin.priceUsd,
            thresholdPct: threshold,
          }),
          cta: { en: dozorCta("en", "coin"), uk: dozorCta("uk", "coin") },
        });
        lastMoveAt = nowIso;
        lastMoveDirection = direction;
      }
    }

    if (config.coins.news && coin.latestNews) {
      const pubMs = Date.parse(coin.latestNews.publishedAt);
      const isFresh = Number.isFinite(pubMs) && nowMs - pubMs <= NEWS_FRESH_MS;
      if (isFresh && coin.latestNews.id !== lastNewsId) {
        events.push({
          triggerId: `${DOZOR_TRIGGER_PREFIX}coin:news:${coin.mint}:${coin.latestNews.id}`,
          scope: "coin",
          urgent: false,
          href: `/coin/${encodeURIComponent(coin.mint)}`,
          context: coin.symbol,
          text: dozorCoinNewsWords({
            symbol: coin.symbol,
            headline: coin.latestNews.title,
            source: coin.latestNews.source,
          }),
          cta: { en: dozorCta("en", "coin"), uk: dozorCta("uk", "coin") },
        });
        lastNewsId = coin.latestNews.id;
      }
    }

    nextCoins[coin.mint] = { lastMoveAt, lastMoveDirection, lastNewsId };
  }

  return nextCoins;
}

export function evaluateDozor(input: DozorEvalInput): DozorEvalResult {
  if (!input.config.enabled) {
    return { events: [], nextState: input.config.state };
  }
  const events: DozorEvent[] = [];
  const perps = evaluatePerps(input.config, input.positions, input.marketsBySymbol, input.nowMs, events);
  const pari = evaluatePari(input.config, input.pariMine, events);
  const coins = evaluateCoins(input.config, input.coins, input.nowMs, events);
  return {
    events,
    nextState: { perps, pari, coins },
  };
}
