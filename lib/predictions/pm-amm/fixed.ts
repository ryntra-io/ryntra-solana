/**
 * The program's I80F48 fixed point as a number — pure, with no Solana import, so the curve's arithmetic
 * (`math.ts`) runs on a screen as it runs on the server. `market.ts` gives the same function under its old name.
 */

/** One in I80F48: 48 fractional bits. */
export const I80F48_ONE = 1n << 48n;

/** An I80F48 value as a number, without losing the integer part's precision first. */
export function i80f48ToNumber(bits: bigint): number {
  return Number(bits / I80F48_ONE) + Number(bits % I80F48_ONE) / Number(I80F48_ONE);
}
