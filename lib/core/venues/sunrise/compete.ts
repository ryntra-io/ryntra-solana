/**
 * Sunrise against Jupiter and DFlow: which route gives the person more of the coin she buys for what she
 * pays, after every fee. Pure.
 *
 * Every candidate is read as what the person gives and what she gets:
 * - the engine's quote (Jupiter `/build` or `/order`, or DFlow — `lib/core/solana-swap/fee-route.server.ts` picks its
 *   own best) — `inAmountRaw` and `outAmountRaw`, Ryntra's fee already out of them as that lane takes it;
 * - Sunrise's `rfq-fill` quote — `fromAmount` (a buy may round down to a size the solver delivers: the rest stays in
 *   the wallet) and `toAmount` (after Ryntra's fee, which comes out of `fromAmount`).
 *
 * The amounts in may differ, so the routes are compared by their price — out per in, cross-multiplied in whole raw
 * units, never in floats. A tie keeps the engine's route: nothing changes for the person without a reason.
 */

export type RouteCandidate = Readonly<{ venue: "engine" | "sunrise"; inRaw: string; outRaw: string }>;

const RAW = /^[1-9]\d{0,38}$/;

/** Whether `a` gives more out per in than `b`. */
export function paysMore(a: Pick<RouteCandidate, "inRaw" | "outRaw">, b: Pick<RouteCandidate, "inRaw" | "outRaw">): boolean {
  return BigInt(a.outRaw) * BigInt(b.inRaw) > BigInt(b.outRaw) * BigInt(a.inRaw);
}

/**
 * The route the person trades on: Sunrise only where it pays her more than the engine's own best. A candidate that is
 * not two whole positive amounts takes no part.
 */
export function bestRoute(engine: RouteCandidate | null, sunrise: RouteCandidate | null): RouteCandidate | null {
  const valid = (candidate: RouteCandidate | null) => (candidate && RAW.test(candidate.inRaw) && RAW.test(candidate.outRaw) ? candidate : null);
  const e = valid(engine);
  const s = valid(sunrise);
  if (!s) return e;
  if (!e) return s;
  return paysMore(s, e) ? s : e;
}

/** How much more the winner pays than the other, in basis points of the other's price; null — no other, or not more. */
export function edgeBps(winner: RouteCandidate, other: RouteCandidate | null): number | null {
  if (!other || !paysMore(winner, other)) return null;
  const top = BigInt(winner.outRaw) * BigInt(other.inRaw) * 10_000n;
  const bottom = BigInt(other.outRaw) * BigInt(winner.inRaw);
  return bottom > 0n ? Number(top / bottom - 10_000n) : null;
}
