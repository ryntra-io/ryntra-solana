/**
 * «Trade from the day's plan»: the futures agent takes its entry from the day's analysis instead of its own side rule —
 * on the same market, within the same budget the person signed, with the same key and the same bounds. Nothing new is
 * signed and nothing new is allowed: the agent's market is still the one in her terms, its money still the margin she
 * put in, its stop still standing on Phoenix from the first fill.
 *
 * What changes is when and how it enters:
 * - **Only on a plan.** The day's analysis has a plan for the agent's market, read within `PLAN_MAX_AGE_MS`, on the side
 *   she allowed (hers, or either with «auto»), with the price now inside the plan's entry zone and short of its stop.
 * - **The plan's stop and target.** The position carries the plan's stop and target, not her per cent.
 * - **Her risk per trade.** The size is what loses about `riskUsd` at the plan's stop — never more than her margin
 *   times her leverage allows; a smaller position then, said so in the journal.
 *
 * And before every entry, plan or not, the price check: the agent's price against CoinGecko's for the asset. A gap past
 * her threshold, a CoinGecko price older than `PRICE_MAX_AGE_MS`, or none at all — the agent does not enter, and says
 * why in one line. The check stands only in front of an entry: a stop, a close and the way home never wait for it.
 *
 * Every decision — took or skipped — is written with its reason and the numbers it stood on (`Decision`). Pure.
 */

import { worstPriceUsd } from "../phoenix/orders-model.ts";
import type { Candidate } from "../futures-brief/types.ts";
import { AGENT_SLIPPAGE_BPS, lotsFor, lotsForNotional, notionalMicroOfLots, ticksAt, type MarketNow, type Move, type Side } from "./decide.ts";
import type { FuturesTerms } from "./terms.ts";

/** The price gap past which the agent does not enter, per cent, when the person names none. */
export const PRICE_GAP_DEFAULT_PERCENT = 1;
/** A CoinGecko price older than this is not a price to check against. */
export const PRICE_MAX_AGE_MS = 5 * 60_000;
/** A plan read longer ago than this is not the market now — the same age «Today» sends a plan to the ticket within. */
export const PLAN_MAX_AGE_MS = 10 * 60_000;
/** After a skip the agent looks again this much later: the journal is not a minute-by-minute log, nor CoinGecko asked every minute. */
export const LOOK_AGAIN_MS = 5 * 60_000;
/** The decisions a record keeps: the newest. */
export const DECISIONS_KEPT = 30;

/** Her settings for the plan: on or off, the risk per trade in dollars, the price gap in per cent. Off-chain; she changes them any time. */
export type PlanMode = Readonly<{ on: boolean; riskUsd: number | null; gapPercent: number }>;

export const PLAN_MODE_OFF: PlanMode = { on: false, riskUsd: null, gapPercent: PRICE_GAP_DEFAULT_PERCENT };

/** Why these settings cannot stand, or null. No ceiling of Ryntra's: a risk above zero, a gap above zero and under 100 %. */
export function planModeRefusal(mode: PlanMode): string | null {
  if (mode.on && (mode.riskUsd === null || !Number.isFinite(mode.riskUsd) || !(mode.riskUsd > 0))) return "the risk per trade is a dollar amount above zero";
  if (mode.riskUsd !== null && (!Number.isFinite(mode.riskUsd) || !(mode.riskUsd > 0))) return "the risk per trade is a dollar amount above zero";
  if (!Number.isFinite(mode.gapPercent) || !(mode.gapPercent > 0) || !(mode.gapPercent < 100)) return "the price gap is above 0 and under 100 %";
  return null;
}

/** The settings as kept, checked: what does not stand falls back to off, with the default gap where that does not stand either. */
export function planModeOf(value: unknown): PlanMode {
  if (!value || typeof value !== "object") return { ...PLAN_MODE_OFF };
  const raw = value as Partial<PlanMode>;
  const gapPercent = typeof raw.gapPercent === "number" && planModeRefusal({ ...PLAN_MODE_OFF, gapPercent: raw.gapPercent }) === null ? raw.gapPercent : PRICE_GAP_DEFAULT_PERCENT;
  const mode: PlanMode = { on: raw.on === true, riskUsd: typeof raw.riskUsd === "number" ? raw.riskUsd : null, gapPercent };
  return planModeRefusal(mode) === null ? mode : { ...PLAN_MODE_OFF, gapPercent };
}

/** The day's analysis as the agent reads it: when it was counted and its plans. */
export type PlanRound = Readonly<{ computedAt: number; candidates: readonly Pick<Candidate, "symbol" | "plan">[] }>;

/** CoinGecko's price of the asset: what it is, when CoinGecko stated it, and which of its reads it came from. */
export type ReferencePrice = Readonly<{ priceUsd: number; at: number; source: "coingecko.price" | "coingecko.venues" | "coingecko.rwa" }>;

export type DecisionCode =
  | "TOOK"
  /** Her own rule or TWAP entered as it did before the check: CoinGecko had no fresh price to check against. */
  | "TOOK_UNCHECKED"
  | "NO_PLAN"
  | "PLAN_OLD"
  | "SIDE_DIFFERS"
  | "OUTSIDE_ZONE"
  | "PAST_STOP"
  | "TOO_SMALL"
  | "PRICE_GAP"
  | "PRICE_STALE"
  | "PRICE_NONE";

/** One number a decision stood on: its value, whose it is, when it was stated. */
export type DecisionFigure = Readonly<{ value: number; source: string; at: number }>;

export type Decision = Readonly<{
  at: number;
  verdict: "took" | "skipped";
  code: DecisionCode;
  symbol: string;
  /** The analysis round the decision read, ms; null — none was read. */
  round: number | null;
  /** `plan` — an entry from the day's plan; `own` — the agent's own rule, checked against CoinGecko's price. */
  mode: "plan" | "own";
  figures: Readonly<Record<string, DecisionFigure>>;
}>;

type Open = Extract<Move, { kind: "open" }>;

export type PlanOpen =
  | Readonly<{ ok: true; move: Open; figures: Readonly<Record<string, DecisionFigure>>; round: number }>
  | Readonly<{ ok: false; code: DecisionCode; figures: Readonly<Record<string, DecisionFigure>>; round: number | null }>;

const PHOENIX = "phoenix.mark";
const PLAN = "ryntra.plan";
const HERS = "person";

/**
 * The entry from the day's plan, or why not. `market` — Phoenix's mark now (its time `nowMs`); `freeMicro` — what the
 * trader account holds to trade with, null when not read (her margin then).
 */
export function planOpen(input: Readonly<{ terms: FuturesTerms; mode: PlanMode; round: PlanRound | null; market: MarketNow; freeMicro: bigint | null; nowMs: number }>): PlanOpen {
  const { terms, mode, round, market, nowMs } = input;
  const mark = market.markUsd;
  const markFigure = { value: mark, source: PHOENIX, at: nowMs };
  if (!round) return { ok: false, code: "NO_PLAN", figures: { mark: markFigure }, round: null };
  const age = { value: Math.max(0, nowMs - round.computedAt), source: PLAN, at: round.computedAt };
  if (nowMs - round.computedAt > PLAN_MAX_AGE_MS) return { ok: false, code: "PLAN_OLD", figures: { mark: markFigure, planAgeMs: age }, round: round.computedAt };
  const candidate = round.candidates.find((one) => one.symbol.trim().toUpperCase() === terms.symbol.toUpperCase());
  if (!candidate) return { ok: false, code: "NO_PLAN", figures: { mark: markFigure }, round: round.computedAt };
  const plan = candidate.plan;
  const at = round.computedAt;
  const planFigures = {
    mark: markFigure,
    entryLow: { value: plan.entry.low, source: PLAN, at },
    entryHigh: { value: plan.entry.high, source: PLAN, at },
    stop: { value: plan.stop, source: PLAN, at },
    target: { value: plan.target, source: PLAN, at },
  };
  const side: Side = plan.side;
  if (terms.side !== "auto" && terms.side !== side) return { ok: false, code: "SIDE_DIFFERS", figures: planFigures, round: at };
  if (side === "long" ? !(mark > plan.stop) || !(plan.target > mark) : !(mark < plan.stop) || !(plan.target < mark)) return { ok: false, code: "PAST_STOP", figures: planFigures, round: at };
  if (mark < plan.entry.low || mark > plan.entry.high) return { ok: false, code: "OUTSIDE_ZONE", figures: planFigures, round: at };

  const riskUsd = mode.riskUsd ?? 0;
  const perUnit = Math.abs(mark - plan.stop);
  const notionalUsd = (riskUsd / perUnit) * mark;
  const notionalMicro = Number.isFinite(notionalUsd) && notionalUsd > 0 ? BigInt(Math.floor(notionalUsd * 1_000_000)) : 0n;
  const byRisk = lotsForNotional(notionalMicro, mark, market.units);
  const byBudget = lotsFor(input.freeMicro ?? terms.marginMicro, terms.leverage, mark, market.units);
  const lots = byRisk < byBudget ? byRisk : byBudget;
  const sizedUsd = Number(notionalMicroOfLots(lots, mark, market.units)) / 1_000_000;
  const riskAtStopUsd = mark > 0 ? (sizedUsd / mark) * perUnit : 0;
  const sized = {
    ...planFigures,
    riskUsd: { value: riskUsd, source: HERS, at: nowMs },
    positionUsd: { value: sizedUsd, source: PLAN, at: nowMs },
    riskAtStopUsd: { value: riskAtStopUsd, source: PLAN, at: nowMs },
    ...(byBudget < byRisk ? { budgetCapped: { value: 1, source: HERS, at: nowMs } } : {}),
  };
  if (lots <= 0n) return { ok: false, code: "TOO_SMALL", figures: sized, round: at };

  /* A long's stop sells: rounded up, never under the plan's; a short's buys back: rounded down. The target, the other way. */
  const worstTicks = ticksAt(worstPriceUsd(side, mark, AGENT_SLIPPAGE_BPS), market.units, side === "long" ? "ceil" : "floor");
  const stopTicks = ticksAt(plan.stop, market.units, side === "long" ? "ceil" : "floor");
  const takeTicks = ticksAt(plan.target, market.units, side === "long" ? "floor" : "ceil");
  if (worstTicks === null || stopTicks === null || takeTicks === null) return { ok: false, code: "NO_PLAN", figures: sized, round: at };
  return { ok: true, move: { kind: "open", side, lots, worstTicks, stopTicks, takeTicks, entryUsd: mark, stopUsd: plan.stop, takeUsd: plan.target }, figures: sized, round: at };
}

export type PriceCheck =
  | Readonly<{ ok: true; figures: Readonly<Record<string, DecisionFigure>> }>
  | Readonly<{ ok: false; code: "PRICE_GAP" | "PRICE_STALE" | "PRICE_NONE"; figures: Readonly<Record<string, DecisionFigure>> }>;

/**
 * The agent's price against CoinGecko's, before an entry: within `gapPercent` of each other, CoinGecko's price stated
 * within `PRICE_MAX_AGE_MS`. Anything else — no entry.
 */
export function priceCheck(input: Readonly<{ entryUsd: number; reference: ReferencePrice | null; gapPercent: number; nowMs: number }>): PriceCheck {
  const mine = { value: input.entryUsd, source: PHOENIX, at: input.nowMs };
  const limit = { value: input.gapPercent, source: HERS, at: input.nowMs };
  const ref = input.reference;
  if (!ref || !(ref.priceUsd > 0) || !Number.isFinite(ref.priceUsd)) return { ok: false, code: "PRICE_NONE", figures: { mark: mine, gapLimitPercent: limit } };
  const theirs = { value: ref.priceUsd, source: ref.source, at: ref.at };
  const ageMs = input.nowMs - ref.at;
  if (ageMs > PRICE_MAX_AGE_MS || ref.at > input.nowMs + 60_000) return { ok: false, code: "PRICE_STALE", figures: { mark: mine, coingecko: theirs, ageMs: { value: Math.max(0, ageMs), source: ref.source, at: ref.at } } };
  const gap = (Math.abs(input.entryUsd - ref.priceUsd) / ref.priceUsd) * 100;
  const figures = { mark: mine, coingecko: theirs, gapPercent: { value: gap, source: ref.source, at: ref.at }, gapLimitPercent: limit };
  return gap > input.gapPercent ? { ok: false, code: "PRICE_GAP", figures } : { ok: true, figures };
}

/** Whether the agent waits before looking again: its last decision a skip, made under `LOOK_AGAIN_MS` ago. */
export function lookingAgainLater(decisions: readonly Decision[] | undefined, nowMs: number): boolean {
  const last = decisions?.[decisions.length - 1];
  return Boolean(last && last.verdict === "skipped" && nowMs - last.at < LOOK_AGAIN_MS && last.at <= nowMs);
}

/** The decisions with one more, the oldest dropped past `DECISIONS_KEPT`. */
export const withDecision = (decisions: readonly Decision[] | undefined, decision: Decision): readonly Decision[] => [...(decisions ?? []), decision].slice(-DECISIONS_KEPT);

/** A decision read from the store, checked; null for anything else. */
export function decisionOf(value: unknown): Decision | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Decision>;
  if (typeof raw.at !== "number" || (raw.verdict !== "took" && raw.verdict !== "skipped") || typeof raw.code !== "string" || typeof raw.symbol !== "string") return null;
  if (raw.mode !== "plan" && raw.mode !== "own") return null;
  if (!raw.figures || typeof raw.figures !== "object") return null;
  return raw as Decision;
}
