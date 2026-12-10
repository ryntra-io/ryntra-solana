import { CREATE_FEE_CHOICES, feeFits } from '../../../lib/liquidity/studio/create-fee.ts';
import type { CreateReview } from '../../../lib/liquidity/studio/actions.ts';
import { rawFromText, textFromRaw } from '../../../lib/earn/model.ts';
import type { Holdings } from '../../../city/lib/trade/wallet.ts';

/**
 * «Create a pool», apart from the markup: the wallet's coins to pick from (any coin it holds, one launched
 * anywhere included), the two amounts that make the start price, the fee, the wallet against both coins and the SOL the
 * new accounts take, the engine's request, and the Review's figures as the form reads them.
 *
 * Pure: the store and the tests read it alike.
 */

export const WRAPPED_SOL = 'So11111111111111111111111111111111111111112';
/** The fees a screen offers first, bps — any the program takes is the person's. */
export const FEE_CHOICES = CREATE_FEE_CHOICES;
export const DEFAULT_FEE_BPS = 100;
/**
 * SOL kept aside before a Review says its own: the pool's account and its two vaults (they stay with the pool), the
 * position's three (they come back on exit), and the network. The Review's figure replaces it at once.
 */
export const CREATE_RESERVE_LAMPORTS = 30_000_000n;

export type CreateCoin = Readonly<{ mint: string; symbol: string; decimals: number; spendableRaw: bigint }>;
export type CreateSide = 'a' | 'b';
export type CreateTyped = Readonly<{ a: string; b: string }>;
export const NO_TYPED: CreateTyped = { a: '', b: '' };

export type CreateProblem = 'pick' | 'same' | 'format' | 'a' | 'b' | 'sol' | 'fee';
export type CreateBody = Readonly<{ action: 'create'; venue: 'meteora-damm2'; request: Readonly<{ owner: string; mintA: string; amountA: string; mintB: string; amountB: string; feeBps: number }> }>;
export type CreateChoice = Readonly<{ key: string | null; body: CreateBody | null; problem: CreateProblem | null }>;

/** A coin's short name where the wallet's read names none: the start of its address. */
export const shortMint = (mint: string): string => `${mint.slice(0, 4)}…`;

/** The wallet's coins a pool can be made of: SOL first, then every coin it holds, the most named first, by name. */
export function walletCoins(holdings: Holdings | null): CreateCoin[] {
  if (!holdings) return [];
  const coins: CreateCoin[] = [];
  if (holdings.sol && BigInt(holdings.sol.spendableRaw) > 0n) coins.push({ mint: WRAPPED_SOL, symbol: 'SOL', decimals: 9, spendableRaw: BigInt(holdings.sol.spendableRaw) });
  const rest: CreateCoin[] = [];
  for (const [mint, balance] of holdings.tokens) {
    if (mint === WRAPPED_SOL || !/^\d{1,30}$/.test(balance.spendableRaw) || BigInt(balance.spendableRaw) === 0n) continue;
    rest.push({ mint, symbol: holdings.names?.get(mint)?.symbol ?? shortMint(mint), decimals: balance.decimals, spendableRaw: BigInt(balance.spendableRaw) });
  }
  rest.sort((x, y) => Number(x.symbol.endsWith('…')) - Number(y.symbol.endsWith('…')) || x.symbol.localeCompare(y.symbol));
  return [...coins, ...rest];
}

/** A coin named by an address the page was opened with (`?coin=`), when the wallet holds it. */
export function coinOf(coins: readonly CreateCoin[], mint: string | null): CreateCoin | null {
  return mint ? (coins.find((coin) => coin.mint === mint) ?? null) : null;
}

/**
 * What the form asks: both coins picked and different, each amount a number the wallet holds, SOL kept aside for the new
 * accounts and the network (counted beside SOL put in), a fee the program takes. The key names the very request, so a
 * Review answers only the form it was built for.
 */
export function createChoice(owner: string | null, a: CreateCoin | null, b: CreateCoin | null, typed: CreateTyped, feeBps: number, solFree: bigint | null, reserve: bigint = CREATE_RESERVE_LAMPORTS): CreateChoice {
  const none = (problem: CreateProblem | null): CreateChoice => ({ key: null, body: null, problem });
  if (!a || !b) return none('pick');
  if (a.mint === b.mint) return none('same');
  if (!feeFits(feeBps)) return none('fee');
  const rawA = rawFromText(typed.a, a.decimals);
  const rawB = rawFromText(typed.b, b.decimals);
  if (rawA === null || rawB === null || rawA === 0n || rawB === 0n) return none(typed.a.trim() || typed.b.trim() ? 'format' : null);
  if (rawA > a.spendableRaw) return none('a');
  if (rawB > b.spendableRaw) return none('b');
  if (solFree !== null) {
    const solIn = (a.mint === WRAPPED_SOL ? rawA : 0n) + (b.mint === WRAPPED_SOL ? rawB : 0n);
    if (solIn + reserve > solFree) return none('sol');
  }
  if (!owner) return { key: null, body: null, problem: null };
  const request = { owner, mintA: a.mint, amountA: rawA.toString(), mintB: b.mint, amountB: rawB.toString(), feeBps };
  return { key: `create:${owner}:${a.mint}:${rawA}:${b.mint}:${rawB}:${feeBps}`, body: { action: 'create', venue: 'meteora-damm2', request }, problem: null };
}

/** The start price the two amounts make: so many of the second coin for one of the first, as typed — null until both are. */
export function startPrice(a: CreateCoin | null, b: CreateCoin | null, typed: CreateTyped): number | null {
  if (!a || !b) return null;
  const x = Number(typed.a.replace(',', '.'));
  const y = Number(typed.b.replace(',', '.'));
  return x > 0 && y > 0 && Number.isFinite(x) && Number.isFinite(y) ? y / x : null;
}

export type CreateFigures = Readonly<{
  goesIn: readonly string[];
  /** The position's accounts: they come back when it is closed. */
  depositBack: bigint;
  /** The pool's own accounts: they stay with the pool. */
  kept: bigint;
  network: bigint;
  /** What the Review keeps aside in SOL, all told. */
  reserve: bigint;
  price: string;
  pool: string;
  /** A coin of the pair takes its own fee on every transfer: one line before the signature. */
  coinFee: boolean;
  /** The start price stands beyond 1 % of the market's: per cent of the market's price, positive above — one warning line; null where it does not, or the market prices a coin not. */
  startGapPct: number | null;
}>;

/** A Review as the form reads it: what goes in of each coin, the SOL that comes back and the SOL that stays, the network. */
export function createFigures(review: CreateReview, a: CreateCoin, b: CreateCoin): CreateFigures {
  const { preview } = review;
  const rentOf = (refundable: boolean) => preview.rent.filter((rent) => rent.direction === 'pay' && rent.refundable === refundable).reduce((sum, rent) => sum + BigInt(rent.lamports), 0n);
  const depositBack = rentOf(true);
  const kept = rentOf(false);
  const network = BigInt(review.networkFeeLamports);
  const text = (units: string, coin: CreateCoin) => `${textFromRaw(BigInt(units), coin.decimals, Math.min(coin.decimals, 6)) || '0'} ${coin.symbol}`;
  const coinFee = Array.isArray(preview.notices) && preview.notices.includes('transfer_fee');
  const gap = review.startGap;
  const startGapPct = gap && gap.far && Number.isFinite(gap.pct) ? gap.pct : null;
  return { goesIn: [text(preview.deposit.x.units, a), text(preview.deposit.y.units, b)], depositBack, kept, network, reserve: depositBack + kept + network, price: preview.price, pool: preview.pool, coinFee, startGapPct };
}

/** Whether an answer reads as a Review of a new pool: the figures the form draws and the bytes the wallet signs are there. */
export function isCreateReview(value: unknown): value is CreateReview {
  if (!value || typeof value !== 'object') return false;
  const v = value as { preview?: unknown; transactions?: unknown; networkFeeLamports?: unknown };
  const preview = v.preview as { deposit?: { x?: { units?: unknown }; y?: { units?: unknown } }; rent?: unknown; pool?: unknown; price?: unknown } | undefined;
  const units = (x: unknown) => typeof x === 'string' && /^\d+$/.test(x);
  const rentOk = Array.isArray(preview?.rent) && (preview.rent as { lamports?: unknown }[]).every((row) => row && units(row.lamports));
  return Boolean(preview) && units(preview?.deposit?.x?.units) && units(preview?.deposit?.y?.units) && rentOk && typeof preview?.pool === 'string' && typeof preview?.price === 'string' && Array.isArray(v.transactions) && v.transactions.length > 0 && units(v.networkFeeLamports);
}

/** The pool a refusal named as the pair's own (`POOL_EXISTS`): its address, or null. */
export function existingPoolOf(code: string, message: string | null | undefined): string | null {
  return code === 'POOL_EXISTS' && typeof message === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(message) ? message : null;
}
