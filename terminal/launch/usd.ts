import { num } from '../../city/lib/i18n/dict.ts';

/** A dollar figure for a launch's line: `$2.2M`, `$45K`, `$720`. */
export function usdShort(value: number): string {
  if (value >= 1e6) return `$${num(Number((value / 1e6).toFixed(2)))}M`;
  if (value >= 1e3) return `$${num(Number((value / 1e3).toFixed(value >= 1e4 ? 0 : 1)))}K`;
  return `$${num(Math.round(value))}`;
}
