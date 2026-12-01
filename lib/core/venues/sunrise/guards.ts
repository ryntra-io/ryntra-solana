/**
 * Earnings, Dividend, and 24/5 Weekend Shield for tokenized stocks (Sunrise Stock Data × Meteora Stock Keeper).
 *
 * LP positions on tokenized equities face three predictable toxic-flow events where naive pools get drained by
 * arbitrageurs:
 * 1. **Earnings releases** (`stock.earnings` from Sunrise Stock Data): ±5–15 % price jumps at pre-market or
 *    post-market announcements;
 * 2. **Ex-dividend / multiplier steps** (on-chain Token-2022 `ScaledUiAmount` step AND Sunrise announced
 *    `stock.dividends`): AMM reserves lag the ex-date adjustment;
 * 3. **24/5 RFQ weekend close** (Friday 20:00 ET → Sunday 20:00 ET): institutional RFQ liquidity pauses and on-chain
 *    pools carry full weekend gap risk until Sunday overnight open.
 *
 * Uses `Intl.DateTimeFormat` with `America/New_York` so EST (UTC-5) and EDT (UTC-4) DST transitions are exact with
 * zero hardcoded UTC offsets. Pure: no I/O, no system clock.
 */

import {
  type StockStep,
  dividendGuard,
  GUARD_BEFORE_MS,
  GUARD_SIGHT_MS,
  type Guard,
} from "../../../../city/lib/earn/stock-pier-hours.ts";
import { ACTIVATION_WINDOW_MS } from "../../../stocks/units.ts";
import type { SunriseDividend, SunriseEarning, SunriseReportSession } from "./types.ts";

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NY_TIMEZONE = "America/New_York";

/** Lead time before an earnings release session starts when liquidity should step aside: 30 minutes. */
export const EARNINGS_HOLD_BEFORE_MS = 30 * 60_000;
/** Horizon ahead of an earnings release when the terminal warns the user: 7 days. */
export const EARNINGS_SIGHT_MS = 7 * 24 * 60 * 60_000;
/** Lead time before Friday 20:00 ET weekend RFQ close when a weekend-safe keeper pulls/widens: 15 minutes. */
export const WEEKEND_HOLD_BEFORE_MS = 15 * 60_000;

type NyParts = Readonly<{
  year: number;
  month: number;
  day: number;
  weekday: string;
  hour: number;
  minute: number;
  second: number;
}>;

const nyFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** Breaks a UTC epoch timestamp into exact `America/New_York` wall-clock components (handles EST and EDT). */
export function nyWallClockOf(utcMs: number): NyParts {
  const map: Record<string, string> = {};
  for (const part of nyFormatter.formatToParts(new Date(utcMs))) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    weekday: map.weekday ?? "",
    hour: Number(map.hour) % 24,
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

/**
 * Converts a New York wall-clock date + hour/minute (`YYYY-MM-DD`, `hour`, `minute`) into exact UTC epoch milliseconds,
 * resolving EST (-05:00) vs EDT (-04:00) cleanly via fixed-point iteration.
 */
export function nyDateTimeToUtcMs(dateIso: string, hour: number, minute: number): number | null {
  const match = ISO_DATE.exec(dateIso.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  /* Target wall clock treated as UTC first, then shift by the NY offset observed at that instant (2 passes handle DST boundary). */
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc + 5 * 3_600_000;
  for (let i = 0; i < 3; i += 1) {
    const ny = nyWallClockOf(guess);
    const observedAsUtc = Date.UTC(ny.year, ny.month - 1, ny.day, ny.hour, ny.minute, ny.second, 0);
    const delta = targetAsUtc - observedAsUtc;
    if (delta === 0) return guess;
    guess += delta;
  }
  return guess;
}

/**
 * Release window in `America/New_York` wall-clock hours for each Sunrise `reportSession`:
 * - `pre-market`: 06:00–09:30 ET (hold starts 30 min prior at 05:30 ET, covers opening auction settlement to 09:45 ET);
 * - `during-market`: 09:30–16:00 ET (hold starts 09:00 ET through 16:15 ET);
 * - `post-market`: 16:00–20:00 ET (hold starts 15:30 ET — 30 min before close — through 20:00 ET);
 * - `unknown`: full extended day 04:00–20:00 ET (hold starts 03:30 ET through 20:00 ET).
 */
function earningsWindowUtcMs(
  reportDate: string,
  session: SunriseReportSession,
  holdBeforeMs: number,
): Readonly<{ holdFrom: number; holdUntil: number }> | null {
  let startHour: number;
  let startMin: number;
  let endHour: number;
  let endMin: number;

  switch (session) {
    case "pre-market":
      startHour = 6;
      startMin = 0;
      endHour = 9;
      endMin = 45;
      break;
    case "during-market":
      startHour = 9;
      startMin = 30;
      endHour = 16;
      endMin = 15;
      break;
    case "post-market":
      startHour = 16;
      startMin = 0;
      endHour = 20;
      endMin = 0;
      break;
    case "unknown":
    default:
      startHour = 4;
      startMin = 0;
      endHour = 20;
      endMin = 0;
      break;
  }

  const startMs = nyDateTimeToUtcMs(reportDate, startHour, startMin);
  const endMs = nyDateTimeToUtcMs(reportDate, endHour, endMin);
  if (startMs === null || endMs === null) return null;
  return { holdFrom: startMs - holdBeforeMs, holdUntil: endMs };
}

export type EarningsGuard =
  | Readonly<{ kind: "clear" }>
  | Readonly<{ kind: "upcoming"; reportDate: string; reportSession: SunriseReportSession; holdFrom: number; holdUntil: number }>
  | Readonly<{ kind: "hold"; reportDate: string; reportSession: SunriseReportSession; holdFrom: number; holdUntil: number }>;

/**
 * Evaluates Sunrise `stock.earnings` to decide whether an upcoming earnings release requires pulling LP liquidity.
 *
 * Only entries whose `eps.reported === null` (not yet reported, per `recipes/stock-data.md`) trigger a guard.
 * Once results are reported (`eps.reported !== null`), the guard clears automatically.
 */
export function earningsGuard(
  earnings: readonly SunriseEarning[] | null | undefined,
  nowMs: number,
  opts: Readonly<{ holdBeforeMs?: number; sightMs?: number }> = {},
): EarningsGuard {
  if (!earnings || earnings.length === 0) return { kind: "clear" };
  const holdBeforeMs = opts.holdBeforeMs ?? EARNINGS_HOLD_BEFORE_MS;
  const sightMs = opts.sightMs ?? EARNINGS_SIGHT_MS;

  let soonestUpcoming: Extract<EarningsGuard, { kind: "upcoming" }> | null = null;

  for (const entry of earnings) {
    if (entry.eps.reported !== null) continue;
    const window = earningsWindowUtcMs(entry.reportDate, entry.reportSession, holdBeforeMs);
    if (!window) continue;
    if (nowMs >= window.holdFrom && nowMs <= window.holdUntil) {
      return { kind: "hold", reportDate: entry.reportDate, reportSession: entry.reportSession, ...window };
    }
    if (window.holdFrom > nowMs && window.holdFrom - nowMs <= sightMs) {
      if (!soonestUpcoming || window.holdFrom < soonestUpcoming.holdFrom) {
        soonestUpcoming = { kind: "upcoming", reportDate: entry.reportDate, reportSession: entry.reportSession, ...window };
      }
    }
  }
  return soonestUpcoming ?? { kind: "clear" };
}

export type SunriseDividendGuard =
  | Readonly<{ kind: "clear" }>
  | Readonly<{ kind: "upcoming"; exDividendDate: string; holdFrom: number; holdUntil: number; amount: number | null }>
  | Readonly<{ kind: "hold"; exDividendDate: string; holdFrom: number; holdUntil: number; amount: number | null }>;

/**
 * Evaluates announced dividends from Sunrise Stock Data (`stock.dividends`), protecting LPs from 24 hours before
 * ex-dividend NY open (09:30 ET) until 15 minutes after open.
 */
export function sunriseDividendGuard(
  dividends: readonly SunriseDividend[] | null | undefined,
  nowMs: number,
  opts: Readonly<{ holdBeforeMs?: number; sightMs?: number }> = {},
): SunriseDividendGuard {
  if (!dividends || dividends.length === 0) return { kind: "clear" };
  const holdBeforeMs = opts.holdBeforeMs ?? GUARD_BEFORE_MS;
  const sightMs = opts.sightMs ?? GUARD_SIGHT_MS;

  let soonestUpcoming: Extract<SunriseDividendGuard, { kind: "upcoming" }> | null = null;

  for (const div of dividends) {
    const rawDate = typeof div.exDividendDate === "string" ? div.exDividendDate : null;
    if (!rawDate) continue;
    const dateOnly = rawDate.slice(0, 10);
    const openMs = nyDateTimeToUtcMs(dateOnly, 9, 30);
    if (openMs === null) continue;
    const holdFrom = openMs - holdBeforeMs;
    const holdUntil = openMs + ACTIVATION_WINDOW_MS;
    /* The OpenAPI names it `amountPerShare`. */
    const amount = typeof div.amountPerShare === "number" && Number.isFinite(div.amountPerShare) ? div.amountPerShare : null;

    if (nowMs >= holdFrom && nowMs <= holdUntil) {
      return { kind: "hold", exDividendDate: dateOnly, holdFrom, holdUntil, amount };
    }
    if (holdFrom > nowMs && holdFrom - nowMs <= sightMs) {
      if (!soonestUpcoming || holdFrom < soonestUpcoming.holdFrom) {
        soonestUpcoming = { kind: "upcoming", exDividendDate: dateOnly, holdFrom, holdUntil, amount };
      }
    }
  }
  return soonestUpcoming ?? { kind: "clear" };
}

export type WeekendRfqState = "rfq-open-24-5" | "weekend-closing" | "weekend-closed";

/**
 * Evaluates Sunrise's 24/5 RFQ weekend schedule (confirmed by Sunrise 2026-11-30):
 * - Closed from Friday 20:00 ET through Sunday 20:00 ET (pools/PMMs only);
 * - `weekend-closing` during the final 15 minutes before Friday 20:00 ET (19:45–20:00 ET).
 *
 * Note: US market holidays are still reported dynamically by Sunrise (`market_closed`) and issuer session feeds;
 * this helper strictly classifies the recurring weekend gap window.
 */
export function weekendRfqStateOf(nowMs: number, closingLeadMs: number = WEEKEND_HOLD_BEFORE_MS): WeekendRfqState {
  const ny = nyWallClockOf(nowMs);
  const minuteOfDay = ny.hour * 60 + ny.minute;
  const closeMinute = 20 * 60;
  const leadMinutes = Math.max(0, Math.round(closingLeadMs / 60_000));

  if (ny.weekday === "Sat") return "weekend-closed";
  if (ny.weekday === "Sun") return minuteOfDay < closeMinute ? "weekend-closed" : "rfq-open-24-5";
  if (ny.weekday === "Fri") {
    if (minuteOfDay >= closeMinute) return "weekend-closed";
    if (minuteOfDay >= closeMinute - leadMinutes) return "weekend-closing";
  }
  return "rfq-open-24-5";
}

export type ShieldReason = "earnings" | "dividend";

export type StockShieldVerdict = Readonly<{
  kind: "clear" | "upcoming" | "hold";
  reasons: readonly ShieldReason[];
  earnings: EarningsGuard;
  sunriseDividend: SunriseDividendGuard;
  chainDividend: Guard;
}>;

/**
 * Unified LP & Wheel Shield combining:
 * - Sunrise `stock.earnings` (pre/during/post-market report windows);
 * - Sunrise `stock.dividends` (announced ex-dividend dates);
 * - On-chain Token-2022 `ScaledUiAmount` scheduled multiplier step (`dividendGuard`).
 */
export function stockShieldOf(input: Readonly<{
  earnings?: readonly SunriseEarning[] | null;
  dividends?: readonly SunriseDividend[] | null;
  step?: StockStep | null;
  nowMs: number;
}>): StockShieldVerdict {
  const earnings = earningsGuard(input.earnings, input.nowMs);
  const sunriseDividend = sunriseDividendGuard(input.dividends, input.nowMs);
  const chainDividend = dividendGuard(input.step ?? null, input.nowMs);

  const holdReasons: ShieldReason[] = [];
  if (earnings.kind === "hold") holdReasons.push("earnings");
  if (sunriseDividend.kind === "hold" || chainDividend.kind === "hold") holdReasons.push("dividend");
  if (holdReasons.length > 0) {
    return { kind: "hold", reasons: holdReasons, earnings, sunriseDividend, chainDividend };
  }

  const upcomingReasons: ShieldReason[] = [];
  if (earnings.kind === "upcoming") upcomingReasons.push("earnings");
  if (sunriseDividend.kind === "upcoming" || chainDividend.kind === "ahead") upcomingReasons.push("dividend");
  if (upcomingReasons.length > 0) {
    return { kind: "upcoming", reasons: upcomingReasons, earnings, sunriseDividend, chainDividend };
  }

  return { kind: "clear", reasons: [], earnings, sunriseDividend, chainDividend };
}
