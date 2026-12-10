import { spendable } from '../../../city/lib/districts/harbor/deposit.ts';
import { GOAL_SHAPE, PIER_RESERVE_LAMPORTS, PIER_SLIPPAGE_BPS, STYLE_HALF, type PierGoal, type PierStyle } from '../../../city/lib/earn/pier.ts';
import type { Holdings } from '../../../city/lib/trade/wallet.ts';
import { rawFromText, textFromRaw } from '../../../lib/earn/model.ts';
import type { LiquidityReview } from '../../../lib/liquidity/studio/actions.ts';
import { unitsAgree, type TwoCoinPool } from '../../../lib/liquidity/studio/two-coin.ts';

/**
 * A position in any Meteora pool, DLMM or DAMM v2, put in with the pool's own two coins — a pool without SOL
 * included (USDC · JUP, JitoSOL · USDC), decided apart from the markup: the two amounts, what the wallet holds against
 * them, the request the engine's add is asked for, and the figures of the Review it builds.
 *
 * - **DAMM v2** — one curve: both coins go in at the pool's proportion, so the second amount follows the first at the
 *   pool's price (`typedAfter`); what does not fit stays in the wallet, and the Review says what goes in.
 * - **DLMM** — the Pier's own range: a goal (how the money spreads) and a width (how far it reaches). Both coins — around
 *   the price; one coin alone — the range waits on its side of the price (`placeOf`): X above it, Y below it.
 *
 * Nothing is swapped: both coins go in as they are. A coin the wallet does not hold is got on the pool's Swap tab first.
 *
 * Pure.
 */

export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
export const DEFAULT_GOAL: PierGoal = 'even';
export const DEFAULT_STYLE: PierStyle = 'balanced';

export type Side = 'x' | 'y';
export type Typed = Readonly<{ x: string; y: string; lead: Side }>;
export const NO_TYPED: Typed = { x: '', y: '', lead: 'x' };

/** Places a figure the eye reads is cut to: four for a coin under a hundred, two above. */
const placesFor = (decimals: number, worth: number): number => Math.min(decimals, worth >= 100 ? 2 : worth >= 1 ? 4 : 6);

/** The amount the other field follows to at the pool's price (Y per one X); empty where `text` does not read. */
export function followOf(read: Pick<TwoCoinPool, 'price' | 'x' | 'y'>, lead: Side, text: string): string {
  const from = read[lead].decimals;
  const other = lead === 'x' ? read.y : read.x;
  const raw = rawFromText(text, from);
  if (raw === null || raw <= 0n || read.price === null || !(read.price > 0)) return '';
  const whole = Number(raw) / 10 ** from;
  const worth = lead === 'x' ? whole * read.price : whole / read.price;
  if (!Number.isFinite(worth) || worth <= 0) return '';
  const places = placesFor(other.decimals, worth);
  const units = BigInt(Math.floor(worth * 10 ** places)) * 10n ** BigInt(other.decimals - places);
  return units > 0n ? textFromRaw(units, other.decimals, places) : '';
}

/** Whether the second amount follows the first: on DAMM v2's curve both go in at its proportion. */
export const follows = (read: Pick<TwoCoinPool, 'venue'>): boolean => read.venue === 'meteora-damm2';

/** What the two fields say after a person types in one: on DAMM v2 the other follows; on DLMM each is the person's own. */
export function typedAfter(read: Pick<TwoCoinPool, 'venue' | 'price' | 'x' | 'y'>, typed: Typed, lead: Side, text: string): Typed {
  if (!follows(read)) return { ...typed, [lead]: text, lead };
  const other = followOf(read, lead, text);
  return lead === 'x' ? { x: text, y: other, lead } : { x: other, y: text, lead };
}

export type Place = 'around' | 'above' | 'below';

/** Where a DLMM range stands: both coins around the price; X alone above it (it sells as the price rises), Y alone below it. */
export function placeOf(x: bigint, y: bigint): Place {
  if (x > 0n && y > 0n) return 'around';
  return x > 0n ? 'above' : 'below';
}

/** `format` — an amount that does not read, or nothing at all; `x` / `y` — more than the wallet holds; `sol` — no SOL left for the network and the deposit. */
export type Problem = 'format' | 'x' | 'y' | 'sol';

export type Choice = Readonly<{
  x: string;
  y: string;
  problem: Problem | null;
  /** The Review's key for this exact choice; null when it cannot be asked. */
  key: string | null;
}>;

/**
 * The choice on the form against the wallet: each coin within what the wallet holds, and SOL kept aside for the
 * position's deposit and the network (`reserve`: the Review's own figure once there is one) — beside the SOL that goes in
 * where SOL is a coin of the pool. A wallet not read yet fits: the engine has the last word.
 */
export function choiceOf(read: TwoCoinPool, owner: string | null, typed: Typed, holdings: Holdings | null, goal: PierGoal, style: PierStyle, reserve: bigint = PIER_RESERVE_LAMPORTS): Choice {
  const x = typed.x.trim() ? rawFromText(typed.x, read.x.decimals) : 0n;
  const y = typed.y.trim() ? rawFromText(typed.y, read.y.decimals) : 0n;
  let problem: Problem | null = null;
  if (x === null || y === null || (x === 0n && y === 0n)) problem = 'format';
  else if (follows(read) && (x === 0n || y === 0n)) problem = 'format';
  else {
    const heldX = spendable(holdings, read.x.mint);
    const heldY = spendable(holdings, read.y.mint);
    const sol = spendable(holdings, WRAPPED_SOL);
    const solIn = (read.x.mint === WRAPPED_SOL ? x : 0n) + (read.y.mint === WRAPPED_SOL ? y : 0n);
    if (heldX !== null && x > heldX) problem = 'x';
    else if (heldY !== null && y > heldY) problem = 'y';
    else if (sol !== null && solIn + reserve > sol) problem = solIn > 0n ? (read.x.mint === WRAPPED_SOL ? 'x' : 'y') : 'sol';
  }
  const shape = follows(read) ? 'curve' : `${style}:${goal}`;
  const key = owner && !problem && x !== null && y !== null ? `two-coin:${owner}:${read.venue}:${read.pool}:${shape}:${x}:${y}` : null;
  return { x: (x ?? 0n).toString(), y: (y ?? 0n).toString(), problem, key };
}

export type AddBody = Readonly<{
  action: 'add';
  venue: TwoCoinPool['venue'];
  range?: Readonly<{ place: Place; half: number }>;
  request: Readonly<{ pool: string; owner: string; amountX: string; amountY: string; shape?: string; slippageBps: number }>;
}>;

/** The engine's add for the choice: DLMM — a new position in the goal's shape and the style's width, on its side of the price; DAMM v2 — the curve. */
export function addBody(read: TwoCoinPool, owner: string, choice: Choice, goal: PierGoal, style: PierStyle): AddBody {
  const request = { pool: read.pool, owner, amountX: choice.x, amountY: choice.y, slippageBps: PIER_SLIPPAGE_BPS };
  if (follows(read)) return { action: 'add', venue: read.venue, request };
  return {
    action: 'add',
    venue: read.venue,
    range: { place: placeOf(BigInt(choice.x), BigInt(choice.y)), half: STYLE_HALF[style] },
    request: { ...request, shape: GOAL_SHAPE[goal] },
  };
}

export type Figures = Readonly<{
  /** Each coin that goes in, «1.05 JUP», «100 USDC». */
  goesIn: readonly string[];
  /** SOL paid for the position's own account — it comes back when the position is closed. */
  depositBack: bigint;
  /** SOL paid for the pool's new space the position needs — it does not come back. */
  kept: bigint;
  network: bigint;
  /** Every lamport the add needs besides the coins: what the wallet keeps aside. */
  reserve: bigint;
  transactions: number;
  /** Part of what was asked does not fit at this price and stays in the wallet. */
  partial: boolean;
}>;

/**
 * Whether the Review counted the coins in the units the form typed them in: the amounts became base units with the pool's
 * read (`choiceOf`); the Review read each mint's own decimals on the chain. A Review that differs is never drawn or
 * signed — one line says so (`COIN_UNITS`).
 */
export const countedAlike = (review: Pick<LiquidityReview, 'preview'>, read: Pick<TwoCoinPool, 'x' | 'y'>): boolean => unitsAgree(read, review.preview);

const digitsOf = (text: string): bigint => (/^\d+$/.test(text) ? BigInt(text) : 0n);

/** A Review as the form reads it: every figure the engine's own. */
export function figuresOf(review: Pick<LiquidityReview, 'preview' | 'networkFeeLamports' | 'transactions'>, read: Pick<TwoCoinPool, 'x' | 'y'>): Figures {
  const preview = review.preview;
  const deposit = preview.action === 'add' ? preview.deposit : null;
  const coin = (units: string, decimals: number, symbol: string) => (digitsOf(units) > 0n ? `${textFromRaw(digitsOf(units), decimals, Math.min(decimals, 4))} ${symbol}` : null);
  const goesIn = deposit ? [coin(deposit.x.units, read.x.decimals, read.x.symbol), coin(deposit.y.units, read.y.decimals, read.y.symbol)].filter((text): text is string => text !== null) : [];
  let depositBack = 0n;
  let kept = 0n;
  for (const row of preview.rent) {
    if (row.direction !== 'pay') continue;
    if (row.refundable) depositBack += digitsOf(row.lamports);
    else kept += digitsOf(row.lamports);
  }
  const network = digitsOf(review.networkFeeLamports);
  return { goesIn, depositBack, kept, network, reserve: depositBack + kept + network, transactions: review.transactions.length, partial: preview.notices.includes('partial_deposit') };
}
