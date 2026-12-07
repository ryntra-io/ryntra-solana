/**
 * The futures agent's terms — what the person signs once: this much USDC into futures, this leverage, this stop, until
 * then. The agent opens, carries and closes one position on one Phoenix market within them by itself; the money it
 * trades is only what she put in, and it comes back only to her wallet.
 *
 * Her numbers are her own — no ceiling of Ryntra's stands under them: any sum, any leverage the market takes, any stop
 * and any term. What stands is only what the protocol stands on: Phoenix's least deposit, a whole leverage from 1 to the
 * market's most, a stop above 0 and under 100 % of the price, a term that ends after it starts.
 *
 * Pure: the routes, the agent's pass, the screens and the tests read it as it is.
 */

import { PublicKey } from "@solana/web3.js";

import { MIN_COLLATERAL_MICRO } from "../phoenix/collateral-model.ts";
import { DEFAULT_PERP_SLIPPAGE_BPS, MAX_PERP_SLIPPAGE_BPS, MIN_PERP_SLIPPAGE_BPS } from "../phoenix/orders-model.ts";

/** The side the agent takes: hers, or the day's — the mark above yesterday's is a long, under it a short. */
export type FuturesSide = "long" | "short" | "auto";
export const FUTURES_SIDES: readonly FuturesSide[] = ["long", "short", "auto"];

/** Time-sliced entry rule (TWAP): splits the agent's budget across slices spaced in time, with optional price cap. */
export type TwapRule = Readonly<{
  /** Total entry slices (whole integer ≥ 2; no artificial upper bound). */
  slices: number;
  /** Minimum interval between slices, seconds (whole integer ≥ 60). */
  intervalSeconds: number;
  /** Optional worst entry price cap in USD; null — no cap. */
  priceLimitUsd: number | null;
  /** Market slippage tolerance per slice, bps (1..9900). */
  slippageBps: number;
}>;

export const TWAP_MIN_SLICES = 2;
export const TWAP_MIN_INTERVAL_SECONDS = 60;
export const TWAP_SLICE_CHOICES: readonly number[] = Object.freeze([4, 8, 12, 24]);
export const TWAP_INTERVAL_CHOICES_SECONDS: readonly number[] = Object.freeze([60, 300, 900, 3_600]);
export const TWAP_DEFAULT_SLIPPAGE_BPS = DEFAULT_PERP_SLIPPAGE_BPS;

export type FuturesTerms = Readonly<{
  /** Her wallet: the settings signer of her smart account, and the only place the money goes back to. */
  human: PublicKey;
  /** The agent's key: the trader's delegate, and the one signer of the return policy. */
  agent: PublicKey;
  /** Phoenix's market, upper case as Phoenix spells it: «SOL». */
  symbol: string;
  /** USDC she puts into futures, micro-dollars: the margin, and everything the agent ever trades. */
  marginMicro: bigint;
  /** The position is the margin times this: a whole number from 1 to the market's most. */
  leverage: number;
  /** The price's move against the position, per cent, at which the stop closes it. */
  stopPercent: number;
  /** The price's move for the position, per cent, at which the take closes it; null — none. */
  takePercent: number | null;
  side: FuturesSide;
  /** Unix seconds: at the end of the term the agent closes, brings the money back and hands its key back. */
  expiresAt: bigint;
  /** Optional TWAP schedule: absent or null opens in one entry. */
  twap?: TwapRule | null;
}>;

/** The term a budget runs when she says none: a week. */
export const FUTURES_DAYS_DEFAULT = 7;
/** A day in seconds. */
export const DAY_SECONDS = 86_400n;
/** Phoenix's least deposit — its own, not ours (`MIN_COLLATERAL_MICRO`): a dollar. */
export const FUTURES_MARGIN_MIN_MICRO = MIN_COLLATERAL_MICRO;
/** The share of the margin the position leaves aside for fees and the price's move on the way in. */
export const OPEN_ROOM_BPS = 300n;

const SYMBOL = /^[A-Z0-9]{1,20}$/;
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** A per cent a stop or a take may stand at: above zero, under a hundred, at most two decimals. */
export function percentOk(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 100 && Math.round(value * 100) === value * 100;
}

/** Validates a TWAP rule against protocol/arithmetic bounds; returns a short refusal or null. */
export function twapRefusal(twap: TwapRule, marginMicro: bigint, leverage: number, termSeconds: bigint): string | null {
  if (!Number.isSafeInteger(twap.slices) || twap.slices < TWAP_MIN_SLICES) return "TWAP needs at least 2 slices";
  if (!Number.isSafeInteger(twap.intervalSeconds) || twap.intervalSeconds < TWAP_MIN_INTERVAL_SECONDS) return "the slice interval is at least 1 minute";
  if (!Number.isSafeInteger(twap.slippageBps) || twap.slippageBps < MIN_PERP_SLIPPAGE_BPS || twap.slippageBps > MAX_PERP_SLIPPAGE_BPS) return "the slippage tolerance is out of range";
  if (twap.priceLimitUsd !== null && (!Number.isFinite(twap.priceLimitUsd) || !(twap.priceLimitUsd > 0))) return "the price limit must be positive";
  const targetNotionalMicro = (marginMicro * BigInt(leverage) * (10_000n - OPEN_ROOM_BPS)) / 10_000n;
  const perSliceMicro = targetNotionalMicro / BigInt(twap.slices);
  if (perSliceMicro < FUTURES_MARGIN_MIN_MICRO) return "each slice must be at least one dollar of notional";
  const neededSeconds = BigInt(twap.slices - 1) * BigInt(twap.intervalSeconds) + 60n;
  if (termSeconds < neededSeconds) return "the term ends before the last slice";
  return null;
}

/**
 * Why these terms cannot be signed, or null. `maxLeverage` — the market's own most, when it was read; the leverage is
 * whole and at least 1 either way. Nothing here is a limit of Ryntra's: each line is the protocol's or arithmetic's.
 */
export function termsRefusal(terms: FuturesTerms, nowSeconds: bigint, maxLeverage: number | null = null): string | null {
  if (terms.human.equals(terms.agent)) return "the agent is not the person";
  if (!SYMBOL.test(terms.symbol)) return "not a market";
  if (terms.marginMicro < FUTURES_MARGIN_MIN_MICRO) return "less than Phoenix takes as a deposit";
  if (!Number.isSafeInteger(terms.leverage) || terms.leverage < 1) return "the leverage is a whole number from 1";
  if (maxLeverage !== null && terms.leverage > maxLeverage) return `the market takes at most ${maxLeverage}×`;
  if (!percentOk(terms.stopPercent)) return "the stop is a move of the price above 0 and under 100 %";
  if (terms.takePercent !== null && !percentOk(terms.takePercent)) return "the take is a move of the price above 0 and under 100 %";
  if (!FUTURES_SIDES.includes(terms.side)) return "not a side";
  if (terms.expiresAt <= nowSeconds) return "the term has ended";
  if (terms.twap) {
    const why = twapRefusal(terms.twap, terms.marginMicro, terms.leverage, terms.expiresAt - nowSeconds);
    if (why) return why;
  }
  return null;
}

/** The terms as a record keeps them and a route answers them: strings for keys and amounts. */
export type FuturesTermsJson = Readonly<{
  human: string;
  agent: string;
  symbol: string;
  margin: string;
  leverage: number;
  stopPercent: number;
  takePercent: number | null;
  side: FuturesSide;
  expiresAt: string;
  twap?: TwapRule | null;
}>;

export const termsJson = (terms: FuturesTerms): FuturesTermsJson => ({
  human: terms.human.toBase58(),
  agent: terms.agent.toBase58(),
  symbol: terms.symbol,
  margin: terms.marginMicro.toString(),
  leverage: terms.leverage,
  stopPercent: terms.stopPercent,
  takePercent: terms.takePercent,
  side: terms.side,
  expiresAt: terms.expiresAt.toString(),
  ...(terms.twap ? { twap: terms.twap } : {}),
});

function keyOf(value: unknown): PublicKey | null {
  if (typeof value !== "string" || !WALLET.test(value)) return null;
  try {
    return new PublicKey(value);
  } catch {
    return null;
  }
}

const digits = (value: unknown): bigint | null => (typeof value === "string" && /^\d{1,20}$/.test(value) ? BigInt(value) : null);

function twapFromJson(value: unknown): TwapRule | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const slices = typeof raw.slices === "number" && Number.isSafeInteger(raw.slices) && raw.slices >= TWAP_MIN_SLICES ? raw.slices : null;
  const intervalSeconds = typeof raw.intervalSeconds === "number" && Number.isSafeInteger(raw.intervalSeconds) && raw.intervalSeconds >= TWAP_MIN_INTERVAL_SECONDS ? raw.intervalSeconds : null;
  const priceLimitUsd = raw.priceLimitUsd === null || raw.priceLimitUsd === undefined ? null : typeof raw.priceLimitUsd === "number" && Number.isFinite(raw.priceLimitUsd) && raw.priceLimitUsd > 0 ? raw.priceLimitUsd : undefined;
  const slippageBps =
    raw.slippageBps === undefined
      ? TWAP_DEFAULT_SLIPPAGE_BPS
      : typeof raw.slippageBps === "number" && Number.isSafeInteger(raw.slippageBps) && raw.slippageBps >= MIN_PERP_SLIPPAGE_BPS && raw.slippageBps <= MAX_PERP_SLIPPAGE_BPS
        ? raw.slippageBps
        : null;
  if (slices === null || intervalSeconds === null || priceLimitUsd === undefined || slippageBps === null) return null;
  return { slices, intervalSeconds, priceLimitUsd, slippageBps };
}

/** The terms back from their JSON; null for anything that is not exactly their shape. */
export function termsFromJson(value: unknown): FuturesTerms | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const human = keyOf(raw.human);
  const agent = keyOf(raw.agent);
  const marginMicro = digits(raw.margin);
  const expiresAt = digits(raw.expiresAt);
  const symbol = typeof raw.symbol === "string" && SYMBOL.test(raw.symbol) ? raw.symbol : null;
  const side = FUTURES_SIDES.find((entry) => entry === raw.side) ?? null;
  const leverage = typeof raw.leverage === "number" && Number.isSafeInteger(raw.leverage) && raw.leverage >= 1 ? raw.leverage : null;
  const stopPercent = percentOk(raw.stopPercent) ? raw.stopPercent : null;
  const takePercent = raw.takePercent === null ? null : percentOk(raw.takePercent) ? raw.takePercent : undefined;
  const twap = twapFromJson(raw.twap);
  if (!human || !agent || marginMicro === null || expiresAt === null || !symbol || !side || leverage === null || stopPercent === null || takePercent === undefined || twap === null) return null;
  return { human, agent, symbol, marginMicro, leverage, stopPercent, takePercent, side, expiresAt, ...(twap ? { twap } : {}) };
}

/** The end of a term of `days` from `nowSeconds`. */
export const termEnd = (nowSeconds: bigint, days: number): bigint => nowSeconds + BigInt(Math.max(1, Math.floor(days))) * DAY_SECONDS;

/** The end of a term of `seconds` from `nowSeconds` (used by short TWAP schedules, e.g. hours). */
export const termEndSeconds = (nowSeconds: bigint, seconds: number): bigint => nowSeconds + BigInt(Math.max(60, Math.floor(seconds)));
