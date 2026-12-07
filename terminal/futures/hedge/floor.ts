import { priceQuestionOf, type PriceQuestion } from '../../../lib/predictions/explain/question.ts';
import { symbolKey } from '../../../lib/phoenix/market-data.ts';
import { estimateBuy, type Pool } from '../../../lib/predictions/pm-amm/math.ts';
import type { ShelfSummary } from '../../../lib/predictions/shelf/types.ts';
import { hedgeSide, lossSide, type Position, type Side } from './model.ts';

/**
 * «Perp with a floor» — pure: the live pm-AMM market whose line stands on the position's losing side (the
 * floor), how many of its tokens make the position whole at that line when the market ends, the stake that buys them on
 * the pool's curve now, how far that stake moves the side's price, and what happens to the bet once the perp's
 * transaction has had its answer. Nothing is built, signed or sent here.
 *
 * A long of `Q` units from `E`, a line `K < E`;
 * past `K` at the market's end the perp has lost at least `Q × (E − K)`, and a token of the winning side pays one unit of
 * the collateral — so `tokens = c × Q × (E − K)`. A short mirrors it: `K > E`, `tokens = c × Q × (K − E)`.
 */

/** A market whose end is closer than this is not offered as a floor: its bet would not be through in time. */
export const FLOOR_LEAD_MS = 10 * 60_000;

export type FloorPick = Readonly<{
  provider: 'pm-amm';
  /** The event (its page's id) and its market. */
  event: string;
  market: string;
  title: string;
  question: PriceQuestion;
  /** The side that wins when the price ends past the floor. */
  side: Side;
  /** The floor: the question's line, dollars. */
  line: number;
  /** When the market ends — the moment its price decides the bet. */
  endMs: number;
}>;

/** The floor the person named: a market (an address `…&floor=<market>`) or a line («floor at 58»). */
export type FloorWant = Readonly<{ market?: string | null; line?: number | null }>;

let wanted: FloorWant | null = null;
const wantHeard = new Set<(want: FloorWant | null) => void>();

/** The floor an address or a sentence named, or null to let it go: it stands first while it still fits. */
export function wantFloor(want: FloorWant | null): void {
  wanted = want;
  for (const heard of wantHeard) heard(want);
}

/** Told each time a floor is named or let go, so a ticket already open counts its floor again; returns the way to stop. */
export function onWantFloor(heard: (want: FloorWant | null) => void): () => void {
  wantHeard.add(heard);
  return () => void wantHeard.delete(heard);
}

/**
 * Whether a market may carry a floor at all: an open pm-AMM market of Ryntra's own. A market's creator names its result,
 * so anyone could open a look-alike line and settle it against every perp paired with it; a floor relies only on a
 * result the terminal's own rule decides. A person can still bet on any market from its own page.
 */
export function floorMarket(row: ShelfSummary): boolean {
  const summary = row.summary;
  return row.provider === 'pm-amm' && summary.pool?.ryntra === true && summary.status === 'open' && Boolean(summary.leading[0]?.venueMarketId);
}

/**
 * The floor for a position: an open pm-AMM market about the position's own coin, its line in dollars on the side the
 * position loses toward (under the mark for a long, over it for a short), decided by the price at its end — «above» or
 * «below», never a line touched on the way — and ending more than ten minutes from now — and only Ryntra's own markets.
 * Among them: the market the person named first (`want`, by default the one an address or a sentence named), then, when
 * a line was named, the line nearest it, then the soonest end, then the line nearest the mark. Null when no market fits:
 * no floor is offered.
 */
export function floorPick(rows: readonly ShelfSummary[], symbol: string, position: Position, mark: number, nowMs: number, want: FloorWant | null = wanted): FloorPick | null {
  if (!(mark > 0)) return null;
  const key = symbolKey(symbol);
  const fits: { row: ShelfSummary; question: PriceQuestion; line: number; endMs: number }[] = [];
  for (const row of rows) {
    const summary = row.summary;
    if (!floorMarket(row)) continue;
    const endMs = summary.endDate ? Date.parse(summary.endDate) : Number.NaN;
    if (!Number.isFinite(endMs) || endMs - nowMs <= FLOOR_LEAD_MS) continue;
    const question = priceQuestionOf(summary.leadingQuestion ?? null) ?? priceQuestionOf(summary.title);
    if (!question || symbolKey(question.asset) !== key || question.touch || (question.kind !== 'above' && question.kind !== 'below')) continue;
    if (!('usd' in question.threshold) || !(question.threshold.usd > 0) || !lossSide(question, position, mark)) continue;
    fits.push({ row, question, line: question.threshold.usd, endMs });
  }
  const named = (fit: (typeof fits)[number]) => Boolean(want?.market && (fit.row.summary.id === want.market || fit.row.summary.leading[0]?.venueMarketId === want.market));
  // A line said that no market stands at: the nearest one there is, never the default.
  const away = (fit: (typeof fits)[number]) => (want?.line && want.line > 0 ? Math.abs(fit.line - want.line) : 0);
  fits.sort(
    (a, b) =>
      Number(!named(a)) - Number(!named(b)) ||
      away(a) - away(b) ||
      a.endMs - b.endMs ||
      Math.abs(mark - a.line) - Math.abs(mark - b.line),
  );
  const first = fits[0];
  if (!first) return null;
  return {
    provider: 'pm-amm',
    event: first.row.summary.id,
    market: first.row.summary.leading[0]!.venueMarketId,
    title: first.row.summary.title,
    question: first.question,
    side: hedgeSide(first.question, position, mark),
    line: first.line,
    endMs: first.endMs,
  };
}

/**
 * How many tokens the floor buys, in dollars (one token pays one dollar): `c × Q × |E − K|`, `Q` the position's units
 * (its size over its entry). Null without a size or an entry, or when the line is not on the losing side of the entry —
 * a limit's entry may sit past the line, and then there is nothing for a floor to make whole.
 */
export function floorTokens(position: Position, sizeUsd: number | null, entry: number | null, line: number, share = 1): number | null {
  if (sizeUsd === null || entry === null || !(sizeUsd > 0) || !(entry > 0) || !(line > 0) || !(share > 0)) return null;
  const gap = position === 'long' ? entry - line : line - entry;
  if (!(gap > 0)) return null;
  return share * (sizeUsd / entry) * gap;
}

/** Dollars as raw units of a coin with `decimals`, rounded up: a floor never buys a hair less than it counted. */
export const rawUp = (usd: number, decimals: number): bigint => {
  const raw = Math.ceil(usd * 10 ** decimals - 1e-6);
  return raw > 0 ? BigInt(raw) : 0n;
};

/**
 * The least stake whose tokens on `side` are at least `tokens`, raw, on the pool's curve now — the program's 2 % taken
 * from the stake first. Found by doubling, then halving; null when the pool cannot give that many (its tokens stop
 * growing, or it would take over a thousand dollars a token).
 */
export function stakeForTokens(pool: Pool, side: Side, tokens: bigint): bigint | null {
  if (tokens <= 0n) return null;
  const out = (paid: bigint) => estimateBuy(pool, side, paid)?.amountOut ?? 0n;
  let [low, lowOut, high] = [0n, 0n, 1_000n];
  for (;;) {
    const highOut = out(high);
    if (highOut >= tokens) break;
    if (highOut <= lowOut || high > tokens * 1_000n) return null;
    [low, lowOut, high] = [high, highOut, high * 2n];
  }
  for (let i = 0; i < 90 && high - low > 1n; i += 1) {
    const mid = (low + high) / 2n;
    if (out(mid) >= tokens) high = mid;
    else low = mid;
  }
  return high;
}

export type FloorQuote = Readonly<{
  /** The stake, raw, rounded up to the cent as the bet's ticket holds it. */
  stake: bigint;
  /** What that stake buys on the curve now, raw: what the bet pays if its side wins. */
  wins: bigint;
  /** The program's 2 % of the stake, raw. */
  fee: bigint;
  /** The side's price before and after the stake, 0–1. */
  before: number;
  after: number;
  /** How far the stake moves the side's price, a fraction of the price before it: 0.032 — up 3.2 %. */
  shift: number;
}>;

/** The floor's stake for `tokens` raw on `side`, rounded up to the cent, and what it comes to; null when the pool cannot. */
export function floorQuote(pool: Pool, side: Side, tokens: bigint, decimals: number): FloorQuote | null {
  const least = stakeForTokens(pool, side, tokens);
  if (least === null) return null;
  const cent = 10n ** BigInt(Math.max(0, decimals - 2));
  const stake = ((least + cent - 1n) / cent) * cent;
  const bought = estimateBuy(pool, side, stake);
  if (!bought || bought.amountOut < tokens) return null;
  const price = (yes: number) => (side === 'yes' ? yes : 1 - yes);
  const before = price(pool.yes);
  const after = price(bought.yesAfter);
  return { stake, wins: bought.amountOut, fee: bought.fee, before, after, shift: before > 0 ? after / before - 1 : 0 };
}

/* ------------------------------------------------------------------ the order of the two transactions */

/** The perp's transaction as its answer left it — the store's outcome, read only. */
export type PerpEnd = Readonly<{
  /** The chain confirmed the perp's transaction. */
  landed: boolean;
  /** The perp failed on the chain, or nothing of it filled. */
  failed: boolean;
}> | null;

/**
 * What becomes of the signed bet once the perp's transaction has its answer:
 * - `send` — the perp is on the chain: the bet goes now;
 * - `hold` — the perp was sent and the chain has not said yet: the bet waits, never sent beside a perp that may not be;
 * - `none` — no perp went (the wallet said no, the Review aged or was refused) or it failed: the bet is not sent, and
 *   its signed bytes die with their blockhash.
 */
export function betGoes(end: PerpEnd): 'send' | 'hold' | 'none' {
  if (!end || end.failed) return 'none';
  return end.landed ? 'send' : 'hold';
}

/** The order of two parts under one approval: the perp goes first, the bet only after it — never the other way. */
export const FLOOR_ORDER = ['perp', 'bet'] as const;
