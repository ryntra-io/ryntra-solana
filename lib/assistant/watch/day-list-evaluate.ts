/**
 * Deterministic evaluator for futures day-list signals (pure, zero I/O, zero model).
 *
 * Checks ONLY the four concrete conditions on markets pinned to the user's day list:
 * 1. `near_level`       — price approached a confirmed support/resistance level;
 * 2. `volume_spike`     — last closed hour traded >= 2x its usual hour (>= $50,000);
 * 3. `funding_flip`     — annualised funding rate flipped sign (+ <-> -) past a 1% deadband;
 * 4. `near_liquidation` — an open Phoenix position on this day-list market crossed a 10% / 5% / 2% distance threshold.
 *
 * Hysteresis & cooldowns prevent repeat spam while the price hovers near a threshold.
 */

import type { MarketMetrics } from "../../futures-brief/types.ts";
import { emptySymbolState, type DaySymbolState } from "./day-list-store.ts";

export const DAY_SIGNAL_KINDS = ["near_level", "volume_spike", "funding_flip", "near_liquidation"] as const;
export type DaySignalKind = (typeof DAY_SIGNAL_KINDS)[number];

/** Minimum cooldown between repeat alerts of the same non-liquidation signal on the same market. */
export const DAY_SIGNAL_COOLDOWN_MS = 60 * 60_000;
/** Minimum hourly volume ratio and dollar floor for a meaningful volume spike (matches `lib/futures-brief/brief.ts`). */
export const DAY_VOLUME_RATIO_MIN = 2.0;
export const DAY_VOLUME_REARM_RATIO = 1.5;
export const DAY_VOLUME_FLOOR_USD = 50_000;
/** Minimum absolute annualised funding % to count as a meaningful sign (avoids noise around 0%). */
export const DAY_FUNDING_DEADBAND_PCT = 1.0;
/** Progressive distance-to-liquidation alert thresholds (%), checked from tightest to widest. */
export const DAY_LIQUIDATION_TIERS_PCT = [10, 5, 2] as const;
/** Distance recovery margin (%) required before a fired liquidation tier re-arms. */
export const DAY_LIQUIDATION_REARM_MARGIN_PCT = 2;
/** Urgent liquidation threshold (%) that may bypass quiet hours. */
export const DAY_LIQUIDATION_URGENT_PCT = 5;

export type OpenPositionRisk = Readonly<{
  symbol: string;
  side: "long" | "short";
  markUsd: number;
  liquidationUsd: number;
}>;

export type DaySignalFacts = Readonly<Record<string, number | string | null>>;

export type DayListSignal = Readonly<{
  symbol: string;
  kind: DaySignalKind;
  /** Stable dedupe identity for this exact trigger crossing (used for inbox/outbox idempotency). */
  identity: string;
  /** True only for close-to-liquidation <= 5%, which bypasses quiet hours. */
  urgent: boolean;
  observedAt: string;
  facts: DaySignalFacts;
}>;

export type DaySymbolEvalResult = Readonly<{
  signals: readonly DayListSignal[];
  nextState: DaySymbolState;
  changed: boolean;
}>;

function fundingSign(annualPct: number): -1 | 0 | 1 {
  if (annualPct >= DAY_FUNDING_DEADBAND_PCT) return 1;
  if (annualPct <= -DAY_FUNDING_DEADBAND_PCT) return -1;
  return 0;
}

function cooledDown(lastIso: string | null | undefined, nowMs: number, cooldownMs: number): boolean {
  if (!lastIso) return true;
  const lastMs = Date.parse(lastIso);
  return !Number.isFinite(lastMs) || nowMs - lastMs >= cooldownMs;
}

function levelKeyOf(price: number): string {
  return Number(price.toPrecision(4)).toString();
}

const WATCHED_LEVEL_METHODS = new Set(["swing_cluster", "prev_day_high", "prev_day_low"]);

/** Exact percentage distance from mark price to liquidation price (positive = still solvent, <= 0 = at/past liquidation). */
export function liquidationDistancePct(position: OpenPositionRisk): number | null {
  const { side, markUsd, liquidationUsd } = position;
  if (!(markUsd > 0) || !(liquidationUsd > 0) || !Number.isFinite(markUsd) || !Number.isFinite(liquidationUsd)) return null;
  const raw = side === "long" ? ((markUsd - liquidationUsd) / markUsd) * 100 : ((liquidationUsd - markUsd) / markUsd) * 100;
  return Number.isFinite(raw) ? Math.max(0, raw) : null;
}

/**
 * Evaluates one day-list market against current Phoenix metrics and any open Phoenix position for the same symbol.
 * Returns any newly triggered signals alongside the updated hysteresis state.
 */
export function evaluateDayListSymbol(args: Readonly<{
  owner: string;
  day: string;
  symbol: string;
  market: MarketMetrics | null | undefined;
  position: OpenPositionRisk | null | undefined;
  prevState: DaySymbolState | undefined;
  nowMs: number;
}>): DaySymbolEvalResult {
  const { owner, day, symbol, market, position, nowMs } = args;
  const prev = args.prevState ?? emptySymbolState();
  const next: {
    lastFundingSign: -1 | 0 | 1 | null;
    lastLevelFired: Record<string, string>;
    lastVolumeFiredAt: string | null;
    volumeArmed: boolean;
    lastFundingFlipFiredAt: string | null;
    liquidationTiersFired: number[];
  } = {
    lastFundingSign: prev.lastFundingSign,
    lastLevelFired: { ...prev.lastLevelFired },
    lastVolumeFiredAt: prev.lastVolumeFiredAt,
    volumeArmed: prev.volumeArmed,
    lastFundingFlipFiredAt: prev.lastFundingFlipFiredAt,
    liquidationTiersFired: [...prev.liquidationTiersFired],
  };

  const signals: DayListSignal[] = [];
  const nowIso = new Date(nowMs).toISOString();
  const hourBucket = Math.floor(nowMs / DAY_SIGNAL_COOLDOWN_MS);

  /* 1. Near confirmed price level (swing clusters & previous-day extremes only — never live intraday high/low). */
  if (market?.price && market.price.value > 0 && market.levels.length > 0) {
    const price = market.price.value;
    const atr = market.atr1h?.value ?? null;
    let closest: { level: (typeof market.levels)[number]; distanceUsd: number; bandUsd: number } | null = null;
    for (const level of market.levels) {
      if (!WATCHED_LEVEL_METHODS.has(level.method)) continue;
      if (level.validUntil !== null && nowMs > level.validUntil) continue;
      if (!(level.price.value > 0)) continue;
      const bandUsd = Math.max(level.tolerance, atr !== null && atr > 0 ? atr * 0.5 : price * 0.004);
      const distanceUsd = Math.abs(price - level.price.value);
      if (distanceUsd <= bandUsd && (!closest || distanceUsd < closest.distanceUsd)) {
        closest = { level, distanceUsd, bandUsd };
      }
      /* Clear hysteresis memory once price departs comfortably (>= 2x band) from a previously rung level. */
      const key = levelKeyOf(level.price.value);
      if (next.lastLevelFired[key] && distanceUsd >= bandUsd * 2) {
        delete next.lastLevelFired[key];
      }
    }
    if (closest) {
      const key = levelKeyOf(closest.level.price.value);
      if (cooledDown(next.lastLevelFired[key], nowMs, DAY_SIGNAL_COOLDOWN_MS)) {
        const distancePct = Number(((closest.distanceUsd / price) * 100).toFixed(2));
        next.lastLevelFired[key] = nowIso;
        signals.push({
          symbol,
          kind: "near_level",
          identity: `day-list-watch:${owner}:${day}:${symbol}:near_level:${key}:${hourBucket}`,
          urgent: false,
          observedAt: new Date(market.price.at).toISOString(),
          facts: {
            priceUsd: price,
            levelUsd: closest.level.price.value,
            distancePct,
            touches: closest.level.touches,
            role: closest.level.role,
          },
        });
      }
    }
  }

  /* 2. Hourly volume spike (>= 2x usual hour and >= $50,000). */
  if (market?.volumeRatio1h && market.volume1hUsd) {
    const ratio = market.volumeRatio1h.value;
    const volUsd = market.volume1hUsd.value;
    if (ratio < DAY_VOLUME_REARM_RATIO && !next.volumeArmed) {
      next.volumeArmed = true;
    }
    if (
      ratio >= DAY_VOLUME_RATIO_MIN &&
      volUsd >= DAY_VOLUME_FLOOR_USD &&
      next.volumeArmed &&
      cooledDown(next.lastVolumeFiredAt, nowMs, DAY_SIGNAL_COOLDOWN_MS)
    ) {
      next.volumeArmed = false;
      next.lastVolumeFiredAt = nowIso;
      signals.push({
        symbol,
        kind: "volume_spike",
        identity: `day-list-watch:${owner}:${day}:${symbol}:volume_spike:${hourBucket}`,
        urgent: false,
        observedAt: new Date(market.volumeRatio1h.at).toISOString(),
        facts: {
          volumeRatio: Number(ratio.toFixed(2)),
          volume1hUsd: Math.round(volUsd),
          usualHourUsd: market.volumeUsualHourUsd ? Math.round(market.volumeUsualHourUsd.value) : null,
        },
      });
    }
  }

  /* 3. Funding rate sign flip (+ <-> -) past deadband. */
  const funding = market?.fundingNowAnnualPercent ?? market?.fundingAnnualPercent ?? null;
  if (funding && Number.isFinite(funding.value)) {
    const signNow = fundingSign(funding.value);
    if (signNow !== 0) {
      if (
        prev.lastFundingSign !== null &&
        prev.lastFundingSign !== 0 &&
        prev.lastFundingSign !== signNow &&
        cooledDown(next.lastFundingFlipFiredAt, nowMs, DAY_SIGNAL_COOLDOWN_MS)
      ) {
        next.lastFundingFlipFiredAt = nowIso;
        signals.push({
          symbol,
          kind: "funding_flip",
          identity: `day-list-watch:${owner}:${day}:${symbol}:funding_flip:${prev.lastFundingSign}to${signNow}:${hourBucket}`,
          urgent: false,
          observedAt: new Date(funding.at).toISOString(),
          facts: {
            fundingAnnualPct: Number(funding.value.toFixed(1)),
            previousDirection: prev.lastFundingSign > 0 ? "positive" : "negative",
            nextDirection: signNow > 0 ? "positive" : "negative",
          },
        });
      }
      next.lastFundingSign = signNow;
    }
  }

  /* 4. Open Phoenix position close to liquidation (10%, 5%, 2% progressive tiers with recovery hysteresis). */
  if (position) {
    const dist = liquidationDistancePct(position);
    if (dist !== null) {
      /* Re-arm any tier once price has recovered comfortably past tier + margin. */
      next.liquidationTiersFired = next.liquidationTiersFired.filter((tier) => dist < tier + DAY_LIQUIDATION_REARM_MARGIN_PCT);
      /* Find tightest crossed tier that has not fired yet. */
      const crossed = DAY_LIQUIDATION_TIERS_PCT.filter((tier) => dist <= tier);
      if (crossed.length > 0) {
        const tightest = Math.min(...crossed);
        if (!next.liquidationTiersFired.includes(tightest)) {
          /* Mark all crossed tiers <= tightest's wider bounds as fired so jumping straight to 4% fires 5% without also firing 10%. */
          for (const tier of crossed) {
            if (!next.liquidationTiersFired.includes(tier)) next.liquidationTiersFired.push(tier);
          }
          next.liquidationTiersFired.sort((a, b) => b - a);
          signals.push({
            symbol,
            kind: "near_liquidation",
            identity: `day-list-watch:${owner}:${day}:${symbol}:near_liquidation:${tightest}:${position.side}:${hourBucket}`,
            urgent: tightest <= DAY_LIQUIDATION_URGENT_PCT,
            observedAt: nowIso,
            facts: {
              distancePct: Number(dist.toFixed(2)),
              markUsd: position.markUsd,
              liquidationUsd: position.liquidationUsd,
              tierPct: tightest,
              side: position.side,
            },
          });
        }
      }
    }
  } else if (position === null && next.liquidationTiersFired.length > 0) {
    /* Position verified closed (not unread): reset liquidation tier memory cleanly for future positions. */
    next.liquidationTiersFired = [];
  }

  /* Prune stale level keys older than 24h to keep records bounded. */
  for (const [k, iso] of Object.entries(next.lastLevelFired)) {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts) || nowMs - ts > 24 * 3_600_000) delete next.lastLevelFired[k];
  }

  const changed = JSON.stringify(prev) !== JSON.stringify(next);
  return { signals, nextState: next, changed };
}
