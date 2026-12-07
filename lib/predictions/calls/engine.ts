/**
 * The agent's call — the numbers, all by code. Pure: the markets' figures in, one call out (or none).
 *
 * - **The market.** The futures brief's candidates first, then every market by its day's volume. Only a market whose
 *   price is read around the clock — crypto — can be called for a minute at night: that is a condition of the data,
 *   not a list of coins. Any such market Phoenix lists is a candidate.
 * - **The level.** The brief's own support and resistance levels first, then round prices near the price. The call
 *   takes the level nearest the price whose chance lies in `CHANCE_RANGE` — a question the market has not answered yet.
 * - **The chance.** A lognormal reading of the day's volatility to the rule's minute,
 *   `p = Φ(ln(S/L) / (σ√τ))` for «above», with a small tilt by the day's move and the funding, held within
 *   ±`TILT_LIMIT`. It is the agent's reading, written beside the call — never a promise.
 * - **The opening.** The fund stakes `stakeRaw` on both sides in the chance's proportion — «Yes» `p·S`, «No» the rest,
 *   each at least one dollar — so the pari opens at the agent's own odds; a person joins at those odds. The minimum
 *   total is the fund's stake and a dollar more: with no one else in, the pari does not start and the fund takes its
 *   stake back.
 * - **The day.** Opened at about 08:00 UTC, stakes taken until 14:00 UTC, the rule's minute 22:00 UTC, the market's end
 *   three minutes before it (`END_BEFORE_MINUTE_SECONDS`), the judge's grace two hours.
 */

import { MIN_COMMIT_RAW } from "../pm-amm/bet/constants.ts";
import { priceRule, type PriceRule, type PriceRuleKind } from "../rule/rule.ts";

/** The market ends this long before the rule's minute — the pari engine's own (`action.server.ts`); a test holds them equal. */
export const END_BEFORE_MINUTE_SECONDS = 180;
export const CHANCE_RANGE = [0.3, 0.7] as const;
export const TILT_LIMIT = 0.08;
export const DEFAULT_STAKE_RAW = 20_000_000n;
export const CALL_LP_BPS = 5000;
export const CALL_GRACE_SECONDS = 7200;
export const OPEN_HOUR_UTC = 8;
export const COMMIT_END_HOUR_UTC = 14;
export const RULE_HOUR_UTC = 22;
/** The last moment of a day a call may still be opened: an hour before its stakes close. */
export const LAST_OPEN_BEFORE_COMMIT_END_SECONDS = 3600;

/** What the engine reads of a market. Prices in dollars; the volatility a day, a fraction; the move a day, a fraction. */
export type CallMarket = Readonly<{
  /** Phoenix's symbol: `SOL`. */
  symbol: string;
  price: number;
  volatilityDay: number;
  move24h: number | null;
  fundingAnnualPercent: number | null;
  levels: readonly number[];
  volume24hUsd: number | null;
  /** Its price is read around the clock (crypto, underlying never closed). */
  aroundTheClock: boolean;
  /** One of the brief's candidates. */
  candidate: boolean;
}>;

/** The figures the call stands on — what the words may say, and nothing else. */
export type CallInputs = Readonly<{
  symbol: string;
  price: number;
  volatilityDay: number;
  move24h: number | null;
  fundingAnnualPercent: number | null;
  /** Where the level came from: the brief's level, or a round price. */
  levelFrom: "level" | "round";
  readAt: number;
}>;

export type CallPlan = Readonly<{
  rule: PriceRule;
  chanceBps: number;
  stakes: Readonly<{ yes: bigint; no: bigint }>;
  minTotal: bigint;
  commitSeconds: number;
  marketSeconds: number;
  lpBps: number;
  voidGraceSeconds: number;
  inputs: CallInputs;
}>;

/** The standard normal distribution function (Abramowitz–Stegun 7.1.26; error below 1.5e-7). */
export function normalCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * The chance the price is above `level` at the minute, `days` ahead: the lognormal reading, tilted by the day's move
 * (a quarter of it carried on, pro rata) and leaning against the funding the crowd pays, the tilt within ±`TILT_LIMIT`.
 */
export function chanceAbove(market: Pick<CallMarket, "price" | "volatilityDay" | "move24h" | "fundingAnnualPercent">, level: number, days: number): number {
  const spread = market.volatilityDay * Math.sqrt(Math.max(days, 1 / 1440));
  const plain = normalCdf(Math.log(market.price / level) / spread);
  const drift = (market.move24h ?? 0) * 0.25 * days;
  const lean = -clamp((market.fundingAnnualPercent ?? 0) / 1000, -0.02, 0.02);
  const tilt = clamp(normalCdf((Math.log(market.price / level) + drift) / spread) - plain + lean, -TILT_LIMIT, TILT_LIMIT);
  return clamp(plain + tilt, 0.01, 0.99);
}

/** A round step for a price: a third significant digit in steps of 1, 2 or 5. */
export function roundStep(price: number): number {
  const unit = 10 ** (Math.floor(Math.log10(price)) - 2);
  return price / unit >= 500 ? unit * 5 : price / unit >= 200 ? unit * 2 : unit;
}

/** A threshold as the rule writes it: the step's own decimals, at most eight. */
export function thresholdText(value: number, step: number): string | null {
  const decimals = clamp(Math.ceil(-Math.log10(step) - 1e-9), 0, 8);
  const text = value.toFixed(decimals);
  return /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/.test(text) && Number(text) > 0 ? text : null;
}

/** The call's day: when stakes close, the rule's minute, and how long each part lasts from `now`; null — too late today. */
export function callDay(now: number): Readonly<{ commitEnd: number; at: number; commitSeconds: number; marketSeconds: number }> | null {
  const day = Math.floor(now / 86_400) * 86_400;
  const commitEnd = day + COMMIT_END_HOUR_UTC * 3600;
  const at = day + RULE_HOUR_UTC * 3600;
  if (now > commitEnd - LAST_OPEN_BEFORE_COMMIT_END_SECONDS) return null;
  return { commitEnd, at, commitSeconds: commitEnd - now, marketSeconds: at - END_BEFORE_MINUTE_SECONDS - commitEnd };
}

const TICKER = /^[A-Z0-9]{1,10}$/;

/** The opening stakes at a chance: «Yes» `p·S`, «No» the rest, each at least the program's minimum stake. */
export function openingStakes(chanceBps: number, stakeRaw: bigint): Readonly<{ yes: bigint; no: bigint }> | null {
  const yes = (stakeRaw * BigInt(chanceBps) + 5_000n) / 10_000n;
  const no = stakeRaw - yes;
  return yes >= MIN_COMMIT_RAW && no >= MIN_COMMIT_RAW ? { yes, no } : null;
}

/** The call for a market at `now`; null — no level whose chance is an open question, or no fair figures. */
export function callFor(market: CallMarket, now: number, stakeRaw: bigint = DEFAULT_STAKE_RAW): CallPlan | null {
  const day = callDay(now);
  if (!day || !TICKER.test(market.symbol) || !market.aroundTheClock) return null;
  if (!(market.price > 0) || !(market.volatilityDay > 0) || !Number.isFinite(market.price)) return null;
  const days = (day.at - now) / 86_400;
  const step = roundStep(market.price);
  const spread = market.price * market.volatilityDay * Math.sqrt(days);
  const options: { level: number; from: "level" | "round" }[] = [];
  for (const level of market.levels) if (level > 0 && Math.abs(level - market.price) > step / 2) options.push({ level: Math.round(level / step) * step, from: "level" });
  for (let k = 1; k <= 12; k += 1) {
    const away = Math.max(step, Math.round((spread * k) / 4 / step) * step);
    options.push({ level: market.price + away, from: "round" }, { level: market.price - away, from: "round" });
  }
  const byDistance = options.filter((o) => o.level > 0).sort((a, b) => (a.from === b.from ? Math.abs(a.level - market.price) - Math.abs(b.level - market.price) : a.from === "level" ? -1 : 1));
  for (const option of byDistance) {
    const threshold = thresholdText(option.level, step);
    if (!threshold) continue;
    const level = Number(threshold);
    const kind: PriceRuleKind = level > market.price ? "price_above" : "price_below";
    const above = chanceAbove(market, level, days);
    const chance = kind === "price_above" ? above : 1 - above;
    if (chance < CHANCE_RANGE[0] || chance > CHANCE_RANGE[1]) continue;
    const chanceBps = Math.round(chance * 10_000);
    const stakes = openingStakes(chanceBps, stakeRaw);
    if (!stakes) continue;
    return {
      rule: priceRule({ asset: market.symbol, kind, threshold, at: day.at }),
      chanceBps,
      stakes,
      minTotal: stakeRaw + MIN_COMMIT_RAW,
      commitSeconds: day.commitSeconds,
      marketSeconds: day.marketSeconds,
      lpBps: CALL_LP_BPS,
      voidGraceSeconds: CALL_GRACE_SECONDS,
      inputs: { symbol: market.symbol, price: market.price, volatilityDay: market.volatilityDay, move24h: market.move24h, fundingAnnualPercent: market.fundingAnnualPercent, levelFrom: option.from, readAt: now },
    };
  }
  return null;
}

/** The day's call: the candidates first, then the busiest markets; the first market with a call. */
export function pickCall(markets: readonly CallMarket[], now: number, stakeRaw: bigint = DEFAULT_STAKE_RAW): CallPlan | null {
  const order = [...markets].sort((a, b) => Number(b.candidate) - Number(a.candidate) || (b.volume24hUsd ?? 0) - (a.volume24hUsd ?? 0));
  for (const market of order) {
    const plan = callFor(market, now, stakeRaw);
    if (plan) return plan;
  }
  return null;
}
