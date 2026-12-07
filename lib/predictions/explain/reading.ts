/**
 * The agent's reading of a price market: where the price stands against the threshold the market asks about,
 * in the coin's usual daily moves; the chance of «Yes» those moves give by the market's end; and whether that differs
 * from the market's own price enough to say so. Pure: the numbers in, the reading out — the screen writes the words.
 *
 * - **The usual daily move** is the futures brief's own `volatilityDay` (the standard deviation of a day's log returns,
 *   from Phoenix's bars); the time left is the market's.
 * - **The chance** is the same lognormal reading the agent's calls stand on (`calls/engine.ts`, `normalCdf`), without
 *   their tilt: the price at the end beyond the threshold, `Φ(ln(S/K) / (σ√τ))`; for a question any moment before the
 *   end decides («by»), the chance the price touches it, `2·Φ(−|ln(K/S)| / (σ√τ))` — a path that crosses counts.
 * - **No edge** unless the two differ by `EDGE` or more: the program's 2 % fee, the pool's slippage and the model's own
 *   error take anything smaller. The agent then says it sees no edge — a full answer, not a missing one.
 *
 * Never a promise: a reading of past moves, said as one.
 */

import { normalCdf } from "../calls/engine.ts";
import { thresholdUsd, type PriceQuestion } from "./question.ts";

/** The least difference between the reading and the market's price that the agent names as an edge, 0–1. */
export const EDGE = 0.1;
/** The least time a chance is read over: a minute, so a market at its last second is not divided by zero. */
const LEAST_DAYS = 1 / 1440;

/** The coin's numbers the agent reads: the price now, its usual daily move, the price when the market opened. */
export type ReadingFacts = Readonly<{
  price: number | null;
  /** The standard deviation of a day's log returns, a fraction: 0.04 — a usual day moves about 4 %. */
  volatilityDay: number | null;
  /** The price when the market opened, for a question about a move from it; null when not read. */
  opening: number | null;
}>;

export type Verdict =
  /** The numbers and the market agree within `EDGE`: no edge. */
  | "none"
  /** The usual moves give «Yes» more than the market does. */
  | "yes"
  /** The usual moves give «Yes» less than the market does. */
  | "no"
  /** Nothing to read the chance from: not a price question, or the coin's numbers did not come. */
  | "unknown";

export type Reading = Readonly<{
  /** The threshold in dollars; null when a move's opening price was not read. */
  threshold: number | null;
  /** Which way the price has to go for «Yes»: up to the threshold or down to it. */
  way: "up" | "down" | null;
  /** How far the threshold is from the price now, a signed fraction: 0.05 — 5 % above. */
  distance: number | null;
  /** That distance in the coin's usual daily moves (positive). */
  dayMoves: number | null;
  /** Whether «Yes» already stands now: the price is beyond the threshold. */
  yesNow: boolean | null;
  /** Days until the market ends. */
  days: number;
  /** The chance of «Yes» by the usual moves, 0–1. */
  chance: number | null;
  verdict: Verdict;
}>;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The chance of «Yes» by the usual moves; null without the numbers it needs. */
export function chanceOf(question: PriceQuestion, threshold: number, price: number, volatilityDay: number, days: number): number {
  const spread = volatilityDay * Math.sqrt(Math.max(days, LEAST_DAYS));
  const up = question.kind === "above" || (question.kind === "reach" && threshold >= price);
  const gap = Math.log(threshold / price);
  if (question.touch) {
    // Already beyond it: the question has its answer as it stands.
    if ((up && gap <= 0) || (!up && gap >= 0)) return 0.99;
    return clamp(2 * normalCdf(-Math.abs(gap) / spread), 0.01, 0.99);
  }
  const above = normalCdf(-gap / spread);
  return clamp(up ? above : 1 - above, 0.01, 0.99);
}

/**
 * The reading of a price question at `nowSeconds` for a market that ends at `endSeconds`, against the market's own
 * chance of «Yes» (`marketChance`, 0–1; null — the pool has none).
 */
export function readingOf(question: PriceQuestion, facts: ReadingFacts, marketChance: number | null, endSeconds: number, nowSeconds: number): Reading {
  const days = Math.max(0, endSeconds - nowSeconds) / 86_400;
  const threshold = thresholdUsd(question, facts.opening);
  const price = facts.price !== null && facts.price > 0 ? facts.price : null;
  if (threshold === null || price === null) return { threshold, way: null, distance: null, dayMoves: null, yesNow: null, days, chance: null, verdict: "unknown" };
  const up = question.kind === "above" || (question.kind === "reach" && threshold >= price);
  const distance = threshold / price - 1;
  const yesNow = up ? price > threshold : price < threshold;
  const sigma = facts.volatilityDay !== null && facts.volatilityDay > 0 ? facts.volatilityDay : null;
  const dayMoves = sigma === null ? null : Math.abs(Math.log(threshold / price)) / sigma;
  const chance = sigma === null || days <= 0 ? null : chanceOf(question, threshold, price, sigma, days);
  const verdict: Verdict = chance === null || marketChance === null ? "unknown" : Math.abs(chance - marketChance) < EDGE ? "none" : chance > marketChance ? "yes" : "no";
  return { threshold, way: up ? "up" : "down", distance, dayMoves, yesNow, days, chance, verdict };
}
