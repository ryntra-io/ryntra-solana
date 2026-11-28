import { digits } from '../../city/lib/i18n/dict.ts';
import type { Lang } from '../../city/lib/i18n/langs.ts';

/**
 * How the Futures screen writes Phoenix's figures, in the terminal's way (`terminal/ui/figures.ts`): the language's own
 * decimal mark, a per cent straight after its number. Only for the eye — a value that goes back into a field or an
 * order never passes here.
 */

/** The decimals a market's tick is written with: $0.01 → 2, $0.25 → 2, $0.0025 → 4, $1 → 0; never more than eight. */
export function tickPlaces(tickUsd: number | null | undefined): number | null {
  if (tickUsd === null || tickUsd === undefined || !(tickUsd > 0) || !Number.isFinite(tickUsd)) return null;
  for (let places = 0; places < 8; places += 1) {
    const scaled = tickUsd * 10 ** places;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return places;
  }
  return 8;
}

/** The decimals a price shows without its market's tick: cents above a dollar, more below. */
function placesOf(value: number): number {
  if (value >= 1) return 2;
  if (value >= 0.01) return 4;
  return Math.min(8, Math.max(4, -Math.floor(Math.log10(value)) + 3));
}

/** A perpetual's price at its market's tick — «$59,262», «$70.51», «$1.30942» — thousands grouped. */
export function perpPrice(value: number | null | undefined, tickUsd: number | null | undefined, lang: Lang): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return '—';
  const places = tickPlaces(tickUsd) ?? placesOf(value);
  return digits(`$${value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })}`, lang);
}

/** A plain amount — a size in the market's asset — with at most `places` decimals, trailing zeros dropped. */
export function amountText(value: number | null | undefined, lang: Lang, places = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return digits(value.toLocaleString('en-US', { maximumFractionDigits: Math.min(20, Math.max(0, places)) }), lang);
}

/** The decimals a market's size is counted in: its lot's (a lot of 0.0001 BTC → 4; a lot of a hundred coins → 0). */
export function lotPlaces(baseLotsDecimals: number | null | undefined): number {
  return baseLotsDecimals === null || baseLotsDecimals === undefined || !Number.isFinite(baseLotsDecimals) ? 4 : Math.max(0, baseLotsDecimals);
}

/** Dollars to the cent — a margin, a fee, a result: «$1,234.56», «$0.07»; signed with `sign` — «+$7.49», «−$2.10». */
export function dollars(value: number | null | undefined, lang: Lang, sign = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const text = `$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const tiny = abs > 0 && abs < 0.005;
  const shown = tiny ? '<$0.01' : text;
  if (abs < 0.005) return digits(shown, lang);
  // A negative sum keeps its minus whether or not a sign was asked for: a debt never reads as money.
  if (!sign) return digits(value < 0 ? `−${shown}` : shown, lang);
  return digits(`${value > 0 ? '+' : '−'}${shown}`, lang);
}

/** A per cent: «0.0125%», «−3.2%»; signed with `sign`. */
export function percentText(value: number | null | undefined, lang: Lang, places = 2, sign = false): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const text = `${Math.abs(value).toFixed(places)}%`;
  if (!sign) return digits(value < 0 ? `−${text}` : text, lang);
  return digits(`${value > 0 ? '+' : value < 0 ? '−' : ''}${text}`, lang);
}

/** A leverage: «5×», «2.5×». */
export function leverageText(value: number | null | undefined, lang: Lang): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return '—';
  const text = value >= 10 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, '');
  return digits(`${text}×`, lang);
}

/** The time left to a moment, as a clock: «42:07», «1:02:05»; «0:00» once it has passed. */
export function countdown(at: number | null | undefined, now: number, lang: Lang): string | null {
  if (at === null || at === undefined || !Number.isFinite(at)) return null;
  const left = Math.max(0, Math.round((at - now) / 1000));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return digits(h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`, lang);
}
