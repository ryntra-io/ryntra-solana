import { estimateBuy, feeOf, type Pool } from '../../../lib/predictions/pm-amm/math.ts';
import { priceQuestionOf, type PriceQuestion } from '../../../lib/predictions/explain/question.ts';
import { readingOf, type Reading } from '../../../lib/predictions/explain/reading.ts';
import type { AssetFacts } from '../../../lib/predictions/explain/facts.ts';
import type { PoolView } from '../../../lib/predictions/shelf/types.ts';
import { isPriceRule, type Rule } from '../../../lib/predictions/rule/rule.ts';

/**
 * The agent's explanation of a market, as the screen counts it — pure: what the price means, what the coin's
 * numbers say against it, and what a named amount wins or loses. Every figure from the market itself (the pool's
 * reserves, liquidity and end, read from the chain) or from the coin's numbers; nothing here reads the network.
 */

export type Side = 'yes' | 'no';

/** The amount the explanation counts with until the person types one in the ticket, dollars. */
export const DEFAULT_AMOUNT = '10';

/** The pool's curve as the next trade finds it, from its read; null when nothing trades. */
export function poolOf(view: Pick<PoolView, 'reserves' | 'liquidity' | 'yes'> | null): Pool | null {
  if (!view?.reserves || view.liquidity === null || view.yes === null) return null;
  const x = Number(view.reserves.yes);
  const y = Number(view.reserves.no);
  const l = Number(view.liquidity);
  if (!(x >= 0) || !(y >= 0) || !(l > 0)) return null;
  return { x, y, l, yes: view.yes };
}

export type BuyFigures = Readonly<{
  /** What goes in, raw collateral. */
  paid: bigint;
  /** What the side's tokens pay if it wins, raw collateral — one token, one unit. */
  wins: bigint;
  /** The program's 2 % fee on it, raw. */
  fee: bigint;
  /** The side's price before and after the buy, 0–1. */
  before: number;
  after: number;
}>;

/** What a buy of `side` with `paid` raw collateral comes to on the curve now; null when it comes to nothing. */
export function buyOf(pool: Pool, side: Side, paid: bigint): BuyFigures | null {
  const estimate = estimateBuy(pool, side, paid);
  if (!estimate || estimate.amountOut <= 0n) return null;
  const price = (yes: number) => (side === 'yes' ? yes : 1 - yes);
  return { paid, wins: estimate.amountOut, fee: estimate.fee, before: price(pool.yes), after: price(estimate.yesAfter) };
}

/**
 * What `paid` raw collateral comes to at the side's price (in millionths), the program's fee taken first — the count
 * before the pool's curve is read; null without a stake or a price.
 */
export const winsAtPrice = (paid: bigint, priceMicro: number | null): bigint | null =>
  paid > 0n && priceMicro !== null && Number.isInteger(priceMicro) && priceMicro > 0 ? ((paid - feeOf(paid)) * 1_000_000n) / BigInt(priceMicro) : null;

/**
 * The least stake on `side` whose payout beats it by at least `gain`, raw — what covers a loss of `gain`: the payout less
 * the stake itself, never the payout alone. The gain grows with the stake while a share costs under what it pays, then
 * shrinks as the pool runs dry; null when the pool cannot give that much (or would need over a thousand times it). Found
 * by doubling, then halving.
 */
export function stakeToNet(pool: Pool, side: Side, gain: bigint): bigint | null {
  if (gain <= 0n) return null;
  const net = (paid: bigint) => (estimateBuy(pool, side, paid)?.amountOut ?? 0n) - paid;
  let [low, lowNet, high] = [0n, 0n, 1_000n];
  for (;;) {
    const highNet = net(high);
    if (highNet >= gain) break;
    if (highNet <= lowNet || high > gain * 1_000n) return null;
    [low, lowNet, high] = [high, highNet, high * 2n];
  }
  for (let i = 0; i < 80 && high - low > 1n; i += 1) {
    const mid = (low + high) / 2n;
    if (net(mid) >= gain) high = mid;
    else low = mid;
  }
  return high;
}

/** An amount carried in the page's address (`?amount=4.20`) as the ticket's field takes it; empty when it is not one. */
export function amountAsked(text: string | null): string {
  const plain = (text ?? '').trim();
  return /^\d{1,12}([.,]\d{1,6})?$/.test(plain) && Number(plain.replace(',', '.')) > 0 ? plain : '';
}

/** A loss to cover carried in the address (`?cover=12.50`), dollars; null when it is not one. */
export function coverAsked(text: string | null): number | null {
  const value = Number((text ?? '').trim());
  return Number.isFinite(value) && value > 0 && value < 1e12 ? value : null;
}

/** The share of a loss a bet's gain — its payout less the stake — covers, 0–1 and above; null without a loss or a gain. */
export const coverShare = (gainUsd: number, loss: number | null): number | null => (loss === null || loss <= 0 || !(gainUsd > 0) ? null : gainUsd / loss);

/* ------------------------------------------------------------------ the data */

export type DataRead = Readonly<{
  question: PriceQuestion;
  reading: Reading;
}>;

/**
 * The market's question read against the coin's facts: null when the question is not about a price. The market's own
 * chance of «Yes» is what the reading is set against.
 */
export function dataOf(question: PriceQuestion | null, facts: AssetFacts | null, marketChance: number | null, endSeconds: number | null, nowSeconds: number): DataRead | null {
  if (!question || endSeconds === null) return null;
  const reading = readingOf(question, { price: facts?.price ?? null, volatilityDay: facts?.volatilityDay ?? null, opening: facts?.opening?.price ?? null }, marketChance, endSeconds, nowSeconds);
  return { question, reading };
}

export { priceQuestionOf };

/** When the coin's facts need the opening price: a question about a move from it. */
export const needsOpening = (question: PriceQuestion | null): boolean => question !== null && 'move' in question.threshold;

/** The question a bet asks, as the agent reads it: its written price rule when it has one, else its name. */
export function pariQuestion(view: Readonly<{ rule: Rule | null; name: string }>): PriceQuestion | null {
  const rule = view.rule;
  if (rule) {
    if (!isPriceRule(rule)) return null;
    const usd = Number(rule.threshold);
    return Number.isFinite(usd) && usd > 0 ? { asset: rule.asset, kind: rule.kind === 'price_below' ? 'below' : 'above', threshold: { usd }, touch: false } : null;
  }
  return priceQuestionOf(view.name);
}
