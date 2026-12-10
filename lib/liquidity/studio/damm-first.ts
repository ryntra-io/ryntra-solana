/**
 * The price check every add of two coins into a Meteora DAMM v2 pool asks before the engine's Review, as the
 * DLMM doors ask theirs by the active bin (`lib/earn-pools/first-deposit.server.ts`).
 *
 * DAMM v2 is one continuous curve: an add goes in at the pool's own price, both coins in its proportion. Where the pool's
 * price stands far from the market's, the deposit goes in at the old price and the first arbitrage takes the difference
 * out of it. The verdicts are the DLMM doors' own (`firstDeposit`):
 *
 * - the gap is within 1 % — `open`;
 * - the gap is beyond it and the pool holds liquidity — `warn`: the add stands, with one line before the signature;
 * - the gap is beyond it and the pool holds nothing — `held`: the deposit alone would set the price;
 * - the pool holds nothing and the market's price was not there to be read — `unread` or `unpriced`: held as well.
 *
 * The door decides on the chain (`dammChainFirst`, read by `./damm-first.server.ts` right before the Review): the pool's
 * price and reserves as its account holds them, each coin's dollars from the market (Jupiter). An indexed record is
 * seconds behind and never the price before a signature (`meteora-truth`, trap 6); it only draws the page's line
 * (`dammFirstDeposit`). A pool that holds no more of either coin than the deposit brings counts as holding nothing: the
 * deposit, not the pool, would set its price — a pair's pool made first with dust at its maker's price is held as an
 * empty one is. A pool the chain did not show is not verified, and held. A curve has no steps, so the bound is the 1 %
 * floor alone (`DAMM_STEP_BPS`).
 *
 * Pure: the record, the chain's read and the market's prices are arguments.
 */

import { firstDeposit, marketSeenOf, priceDrift, type FirstDeposit, type PriceDrift } from "../../earn-pools/first-deposit.ts";

/** A step of one basis point: two of them are far inside the 1 % floor, so the floor alone decides on a curve. */
export const DAMM_STEP_BPS = 1;

type PricedSide = Readonly<{ priceUsd: number | null }>;
export type DammRecord = Readonly<{ price: number | null; tvlUsd: number | null; x: PricedSide; y: PricedSide }>;

/** `empty` — nothing at all in the pool; `thin` — no more of either coin than the deposit brings (an empty pool is thin). */
export type DammFirst = Readonly<{ verdict: FirstDeposit; drift: PriceDrift | null; empty: boolean; thin?: boolean }>;

const priced = (usd: number | null | undefined): usd is number => typeof usd === "number" && Number.isFinite(usd) && usd > 0;

/** Y per one X as the market prices the pair, from each coin's dollars; null where either is not priced. */
export function marketPriceOf(record: Pick<DammRecord, "x" | "y">): number | null {
  return priced(record.x.priceUsd) && priced(record.y.priceUsd) ? record.x.priceUsd / record.y.priceUsd : null;
}

/** What an add of two coins into the DAMM v2 pool of this record may be — the page's line; the door asks the chain. */
export function dammFirstDeposit(record: DammRecord): DammFirst {
  /* A pool whose liquidity is not stated is not called empty: the engine's Review still reads its reserves. */
  const empty = record.tvlUsd !== null && Number.isFinite(record.tvlUsd) && record.tvlUsd <= 0;
  const market = marketPriceOf(record);
  const drift = record.price !== null && record.price > 0 ? priceDrift(record.price, market, DAMM_STEP_BPS) : null;
  const seen = marketSeenOf(record.x.priceUsd, record.y.priceUsd, true);
  return { verdict: firstDeposit(drift, empty, seen), drift, empty };
}

/** The pool as its account holds it: its price, Y per one X in whole coins, and its reserves, base units. */
export type DammChainPool = Readonly<{ price: number; reserveX: bigint; reserveY: bigint }>;

/**
 * What an add of `deposit` (base units of X and Y) into the DAMM v2 pool the chain shows may be, against the market's
 * dollars of each coin. Null where the chain did not show the pool, or showed no price: nothing is known of it — not
 * verified (`dammChainHold` holds it).
 */
export function dammChainFirst(pool: DammChainPool | null, market: Readonly<{ xUsd: number | null; yUsd: number | null }>, deposit: Readonly<{ x: bigint; y: bigint }>): DammFirst | null {
  if (!pool || !Number.isFinite(pool.price) || !(pool.price > 0)) return null;
  const empty = pool.reserveX === 0n && pool.reserveY === 0n;
  /* No more of either coin than the deposit brings: the deposit would set the price, as it would in an empty pool. */
  const thin = pool.reserveX <= deposit.x && pool.reserveY <= deposit.y;
  const marketPrice = priced(market.xUsd) && priced(market.yUsd) ? market.xUsd / market.yUsd : null;
  const drift = priceDrift(pool.price, marketPrice, DAMM_STEP_BPS);
  return { verdict: firstDeposit(drift, thin, marketSeenOf(market.xUsd, market.yUsd, true)), drift, empty, thin };
}

export type DammHold = Readonly<{ code: "PIER_PRICE_STALE" | "PIER_MARKET_UNREAD" | "PIER_MARKET_UNPRICED"; message: string }>;

/** The pool's state did not come back from the chain: its price cannot be set against the market's now. */
export const DAMM_POOL_UNREAD: DammHold = { code: "PIER_MARKET_UNREAD", message: "The pool's price could not be read against the market's right now: try again in a moment. Nothing was built." };

/** The door's refusal for a verdict that takes no deposit; null — the add may go on (`warn` included). */
export function dammHold(first: DammFirst): DammHold | null {
  const holds = first.empty ? "the pool holds nothing" : "the pool holds less than this deposit";
  if (first.verdict === "unread") return { code: "PIER_MARKET_UNREAD", message: `The market's price was not read right now and ${holds}: try again in a moment. Nothing was built.` };
  if (first.verdict === "unpriced") return { code: "PIER_MARKET_UNPRICED", message: `The market has no price for one coin of this pair now, and ${holds}: a deposit would set the price alone. Nothing was built.` };
  if (first.verdict !== "held" || !first.drift) return null;
  const gap = Math.abs(first.drift.gapPct).toFixed(2);
  const side = first.drift.gapPct > 0 ? "above" : "below";
  return { code: "PIER_PRICE_STALE", message: `The pool's price stands ${gap} % ${side} the market's and ${holds}: a deposit would go in at that price and arbitrage would take the difference. Nothing was built.` };
}

/** The door's refusal from the chain's read: a pool not read is held (not verified); otherwise as `dammHold`. */
export function dammChainHold(first: DammFirst | null): DammHold | null {
  return first === null ? DAMM_POOL_UNREAD : dammHold(first);
}
