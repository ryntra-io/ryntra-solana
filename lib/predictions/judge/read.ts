/**
 * The judge's verdict on a price rule, from what two sources said of its minute — pure, so every case is a test.
 *
 * - **The price** is the close of Phoenix's one-minute bar of the rule's market's **mark price** whose close is the
 *   rule's minute `at` — the bar that opens at `at − 60` — and only once Phoenix calls that bar final. Never the price
 *   at the market's end: the rule names its minute, and the market ends three minutes before it.
 * - **The check** is CoinGecko's price of the asset at the point nearest `at`, within `CHECK_WINDOW_SECONDS`.
 * - **A result** is named when both say the same side of the threshold and they are no further apart than the rule's
 *   `max_gap_bps`. Otherwise there is **no result**: the judge names none, and after the pari's grace anyone voids it —
 *   every stake goes back to whoever made it.
 *
 * A source that has not answered yet is not a verdict: the judge waits (`wait`) and asks again in the next round.
 */

import { sideFor, type PriceRule } from "../rule/rule.ts";

/** The bar the rule names: Phoenix's bars carry their opening time, in ms. */
export type MarkBar = Readonly<{ t: number; c: number; final: boolean }>;
/** CoinGecko's points: `[ms, price]`. */
export type CheckPoint = readonly [number, number];

/** How far from the minute the second source's point may be, seconds: CoinGecko's range read gives a point every five minutes. */
export const CHECK_WINDOW_SECONDS = 300;
/** How long after its minute a rule waits for its bar or migration tx before it has no result, seconds. */
export const NO_BAR_AFTER_SECONDS = 3 * 3600;

export type PriceResultVerdict = Readonly<{ kind: "result"; side: "yes" | "no"; price: string; check: string; bar: number }>;
export type GradResultVerdict =
  | Readonly<{ kind: "result"; side: "yes"; grad: true; at: number; tx: string }>
  | Readonly<{ kind: "result"; side: "no"; grad: false; by: number; at: number | null; tx: string | null }>;
export type ResultVerdict = PriceResultVerdict | GradResultVerdict;

export const isGradResultVerdict = (verdict: ResultVerdict): verdict is GradResultVerdict => "grad" in verdict;

export type Verdict =
  | PriceResultVerdict
  | GradResultVerdict
  | Readonly<{ kind: "none"; reason: "SIDES_DIFFER" | "GAP" | "NO_BAR" | "NO_CHECK" | "NO_CURVE" | "NO_TX"; price: string | null; check: string | null }>
  | Readonly<{ kind: "wait"; reason: "TOO_EARLY" | "NOT_FINAL" | "NO_BAR_YET" | "NO_CHECK_YET" | "CHAIN_DOWN" | "NO_TX_YET" }>;

/** A price as the memo writes it: a plain decimal, up to eight places, no exponent; null for what is not a price. */
export function priceText(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0 || value >= 1e12) return null;
  const text = value.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  return text === "0" ? null : text;
}

/** The bar whose close is `at`: it opens at `at − 60`. */
export function barAt(bars: readonly MarkBar[], at: number): MarkBar | null {
  return bars.find((bar) => bar.t === (at - 60) * 1000) ?? null;
}

/** The second source's point nearest `at`, within the window; null — none. */
export function checkAt(points: readonly CheckPoint[], at: number, window = CHECK_WINDOW_SECONDS): number | null {
  let best: CheckPoint | null = null;
  for (const point of points) {
    const off = Math.abs(point[0] / 1000 - at);
    if (off <= window && point[1] > 0 && (best === null || off < Math.abs(best[0] / 1000 - at))) best = point;
  }
  return best ? best[1] : null;
}

/**
 * `barDown` / `checkDown` — the source did not answer at all (a refusal, a limit, a timeout): its point is not known
 * to be missing, so the verdict waits for it however late, and «no result» is never named for it.
 */
export function verdictOf(rule: PriceRule, read: Readonly<{ bar: MarkBar | null; check: number | null; now: number; barDown?: boolean; checkDown?: boolean }>): Verdict {
  if (read.now < rule.at + 60) return { kind: "wait", reason: "TOO_EARLY" };
  if (read.barDown) return { kind: "wait", reason: "NO_BAR_YET" };
  const late = read.now >= rule.at + NO_BAR_AFTER_SECONDS;
  if (!read.bar) return late ? { kind: "none", reason: "NO_BAR", price: null, check: null } : { kind: "wait", reason: "NO_BAR_YET" };
  if (!read.bar.final) return late ? { kind: "none", reason: "NO_BAR", price: null, check: null } : { kind: "wait", reason: "NOT_FINAL" };
  const price = priceText(read.bar.c);
  if (price === null) return { kind: "none", reason: "NO_BAR", price: null, check: null };
  if (read.checkDown) return { kind: "wait", reason: "NO_CHECK_YET" };
  const check = read.check === null ? null : priceText(read.check);
  if (check === null) return late ? { kind: "none", reason: "NO_CHECK", price, check: null } : { kind: "wait", reason: "NO_CHECK_YET" };
  const side = sideFor(rule, price);
  if (sideFor(rule, check) !== side) return { kind: "none", reason: "SIDES_DIFFER", price, check };
  const gapBps = (Math.abs(read.bar.c - (read.check as number)) / read.bar.c) * 10_000;
  if (gapBps > rule.check.max_gap_bps) return { kind: "none", reason: "GAP", price, check };
  return { kind: "result", side, price, check, bar: rule.at };
}
