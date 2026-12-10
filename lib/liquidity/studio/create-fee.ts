/**
 * A new pool's fee, apart from the SDK so the screen and the request parser read it alike: whole bps the DAMM
 * v2 program takes for a pool's base fee (`MIN_FEE_BPS` … `MAX_FEE_BPS_V1` of `@meteora-ag/cp-amm-sdk`, held equal by
 * `two-coin.test.mjs`), and the three a screen offers first — a choice, never a bound.
 *
 * Pure.
 */

export const CREATE_FEE_MIN_BPS = 1;
export const CREATE_FEE_MAX_BPS = 9_900;
export const CREATE_FEE_CHOICES = [25, 100, 200] as const;

/** A fee the program takes: whole bps from 1 to 9 900. */
export function feeFits(bps: unknown): bps is number {
  return typeof bps === "number" && Number.isInteger(bps) && bps >= CREATE_FEE_MIN_BPS && bps <= CREATE_FEE_MAX_BPS;
}
