import { SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MAX_BPS, slippageSigns } from '../../lib/mandate/terms.ts';

/**
 * The slippage of her agent's trades is hers to pick: a ready pick, or her own figure. The policy
 * she signs holds it on chain; 1 % when she picks none, as every budget before. Pure.
 */

/** The ready picks, basis points: half a per cent to a tenth of the trade — the rest is her own figure. */
export const SLIPPAGE_PICKS: readonly number[] = Object.freeze([50, 100, 300, 500, 1_000]);

export { SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MAX_BPS };

/** Basis points as the screen says them, in per cent, as the grid's steps are said: 50 → «0.5%», 100 → «1%», 1 250 → «12.5%»; Ukrainian «0,5%». */
export function slippagePct(bps: number, lang: 'en' | 'uk' = 'en'): string {
  const pct = String(Number((bps / 100).toFixed(2)));
  return `${lang === 'uk' ? pct.replace('.', ',') : pct}%`;
}

/** Her own figure, typed in per cent («2», «2,5», «0.75 %»), as basis points; null — not one she may sign. */
export function slippageTyped(text: string): number | null {
  const cleaned = text.replace(/[\s %]/gu, '').replace(',', '.');
  if (!/^\d{1,2}(\.\d{1,2})?$/u.test(cleaned)) return null;
  const bps = Math.round(Number(cleaned) * 100);
  return slippageSigns(bps) ? bps : null;
}

/**
 * What her card signs: the ready pick — or, with her own figure open, that figure; null while the field holds no slippage
 * she may sign (empty, «150», «abc»). Null signs nothing: what is signed is always what the card shows.
 */
export function slippageShown(own: boolean, text: string, pick: number): number | null {
  return own ? slippageTyped(text) : pick;
}

/** Above this the card says, in one line before the signature, what so wide a slippage lets a trade do: 5 %. */
export const SLIPPAGE_RISK_BPS = 500;

/** Whether her slippage is wide enough for that line. */
export const slippageRisky = (bps: number | null): bps is number => bps !== null && bps > SLIPPAGE_RISK_BPS;
