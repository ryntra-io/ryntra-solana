/**
 * Pure formatting and view-model helpers for the Weekly Leagues terminal screen.
 * No React, no browser globals, no network.
 */

import { digits } from '../../city/lib/i18n/dict.ts';
import type { Lang } from '../../city/lib/i18n/langs.ts';
import {
  DIVISION_IDS,
  LEAGUE_KINDS,
  type DivisionId,
  type FundSummary,
  type LeagueBoardResponse,
  type LeagueKind,
  type MyStanding,
  type RankedLeagueEntry,
  type SeasonWindow,
} from '../../lib/leagues/model.ts';
import { LEAGUES } from './words.ts';

export type DivisionFilter = 'all' | DivisionId;
export type LeaguesStatus = 'idle' | 'reading' | 'ready' | 'failed';
export type JoinStatus = 'idle' | 'joining' | 'failed';

export const LEAGUE_TABS: readonly LeagueKind[] = LEAGUE_KINDS;
export const DIVISION_FILTERS: readonly DivisionFilter[] = ['all', 'master', 'gold', 'silver', 'bronze'];

const UINT_RE = /^\d{1,24}$/;

/** Safe micro-USDC parser for client views — never throws on malformed payload strings. */
export function safeMicro(raw: string | null | undefined): bigint {
  if (typeof raw !== 'string' || !UINT_RE.test(raw)) return 0n;
  return BigInt(raw);
}

/** True only when the fund wallet is configured AND its live balance was actually read from chain. */
export function fundBalanceKnown(fund: FundSummary | null | undefined): boolean {
  return Boolean(fund && fund.configured && fund.balanceMicro !== null);
}

/** True when the weekly fund has a positive pool allocated. */
export function fundHasWeeklyPool(fund: FundSummary | null | undefined): boolean {
  return fundBalanceKnown(fund) && safeMicro(fund?.weeklyPoolMicro) > 0n;
}

/** Short wallet display: `EibQ2V…89Yj`. */
export function shortWallet(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** Format numeric score with language-aware decimal separator and sign. */
export function formatScore(score: number, lang: Lang): string {
  if (!Number.isFinite(score)) return '—';
  const abs = Math.abs(score);
  const fixed = abs >= 100 ? abs.toFixed(1) : abs.toFixed(2);
  if (Number(fixed) === 0) return digits(fixed, lang);
  const sign = score > 0 ? '+' : '−';
  return `${sign}${digits(fixed, lang)}`;
}

/** Format fractional return or drawdown (e.g. 0.145 -> "+14.5%" / "+14,5%"). */
export function formatPct(fraction: number | null, lang: Lang, signed = true): string {
  if (fraction === null || !Number.isFinite(fraction)) return '—';
  const pct = fraction * 100;
  const abs = Math.abs(pct);
  const fixed = abs >= 100 ? abs.toFixed(0) : abs.toFixed(1);
  if (Number(fixed) === 0) return `${digits(fixed, lang)}%`;
  const sign = signed ? (pct > 0 ? '+' : '−') : '';
  return `${sign}${digits(fixed, lang)}%`;
}

/** Format discipline multiplier (`1.16×` / `1,16×`). */
export function formatMultiplier(mult: number | null, lang: Lang): string {
  if (mult === null || !Number.isFinite(mult)) return '—';
  return `${digits(mult.toFixed(2), lang)}×`;
}

/** Format USDC decimal string with grouping and language decimal separator. */
export function formatUsdcFigure(raw: string | null, lang: Lang): string {
  if (raw === null) return '—';
  const num = Number(raw);
  if (!Number.isFinite(num)) return '—';
  const sign = num < 0 ? '−' : '';
  const abs = Math.abs(num);
  const fixed =
    abs >= 1000
      ? String(Math.round(abs + 1e-9))
      : (Math.round((abs + 1e-9) * 100) / 100).toFixed(2);
  const [whole, frac] = fixed.split('.');
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${digits(frac ? `${grouped}.${frac}` : grouped, lang)}`;
}

/** Format a season date range cleanly in UTC (`30 Nov – 6 Dec` / `30 лист. – 6 груд.`). */
export function formatSeasonSpan(season: Pick<SeasonWindow, 'startMs' | 'endMs'>, lang: Lang): string {
  const locale = lang === 'uk' ? 'uk-UA' : 'en-US';
  const fmt = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const start = fmt.format(new Date(season.startMs));
  /* Exclusive end is Monday 00:00 UTC -> Sunday is endMs - 1ms. */
  const end = fmt.format(new Date(season.endMs - 1));
  return `${start} – ${end}`;
}

/** Compact single-line UTC date range for KPI tiles (`30.11–06.12` / `Nov 30–Dec 6`). */
export function formatSeasonCompact(season: Pick<SeasonWindow, 'startMs' | 'endMs'>, lang: Lang): string {
  const startDate = new Date(season.startMs);
  const endDate = new Date(season.endMs - 1);
  if (lang === 'uk') {
    const pad = (n: number) => String(n).padStart(2, '0');
    const a = `${pad(startDate.getUTCDate())}.${pad(startDate.getUTCMonth() + 1)}`;
    const b = `${pad(endDate.getUTCDate())}.${pad(endDate.getUTCMonth() + 1)}`;
    return `${a}–${b}`;
  }
  const fmt = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${fmt.format(startDate)}–${fmt.format(endDate)}`;
}

/** Format countdown remaining in a live season using dictionary templates. */
export function formatCountdown(remainingMs: number, lang: Lang): string {
  const dict = LEAGUES[lang];
  const totalMinutes = Math.max(0, Math.floor(remainingMs / 60_000));
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return dict.countdownDays(String(days), String(hours));
  if (hours > 0) return dict.countdownHours(String(hours), String(minutes));
  return dict.countdownMins(String(Math.max(1, minutes)));
}

/** Filter leaderboard entries by division and wallet substring query. */
export function filterEntries(entries: readonly RankedLeagueEntry[], division: DivisionFilter, query: string): readonly RankedLeagueEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (division !== 'all' && entry.division !== division) return false;
    if (q && !entry.wallet.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** Qualification progress ratio in [0, 1] for the standing panel progress bar. */
export function progressRatio(progress: MyStanding['progress']): number {
  const p1 = progress.primaryRequired > 0 ? Math.min(1, progress.primary / progress.primaryRequired) : 1;
  if (progress.secondary === null || progress.secondaryRequired === null || progress.secondaryRequired <= 0) {
    return p1;
  }
  const p2 = Math.min(1, progress.secondary / progress.secondaryRequired);
  return Math.min(1, (p1 + p2) / 2);
}

/** Where a wallet row links: trader journal for perps traders, wallet overview otherwise. */
export function walletHrefFor(league: LeagueKind, wallet: string): string {
  if (league === 'traders') return `/futures/journal?owner=${encodeURIComponent(wallet)}`;
  return `/wallet/${encodeURIComponent(wallet)}`;
}

/** Action CTA destination for an already-joined wallet in each league. */
export function actionHrefFor(league: LeagueKind): string {
  if (league === 'traders') return '/futures';
  if (league === 'predictors') return '/predictions';
  return '/agent?ai=futures';
}

/** Tone for a movement or return figure: mint only on positive/up, flare only on negative/down. */
export function valueTone(value: number | null): 'up' | 'down' | undefined {
  if (value === null || !Number.isFinite(value) || value === 0) return undefined;
  return value > 0 ? 'up' : 'down';
}

/** Validate raw JSON from `/api/leagues` into a typed `LeagueBoardResponse`. */
export function parseBoardResponse(raw: unknown): LeagueBoardResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<LeagueBoardResponse>;
  if (!r.league || !LEAGUE_KINDS.includes(r.league)) return null;
  if (!r.season || typeof r.season.id !== 'string' || typeof r.season.startMs !== 'number') return null;
  if (!r.fund || typeof r.fund.leaguePoolUsdc !== 'string' || !UINT_RE.test(r.fund.weeklyPoolMicro ?? '')) return null;
  if (!Array.isArray(r.divisions) || !Array.isArray(r.entries)) return null;
  if (!r.divisions.every((d) => d && DIVISION_IDS.includes(d.id))) return null;
  if (!r.entries.every((e) => e && typeof e.wallet === 'string' && UINT_RE.test(e.payoutMicro ?? ''))) return null;
  return r as LeagueBoardResponse;
}
