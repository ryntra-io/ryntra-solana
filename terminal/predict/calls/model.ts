import type { CallDetail, CallView, CallsScore } from '../../../lib/predictions/calls/view.ts';

/**
 * The agent's calls, the pure parts of their screens: the addresses, the reads back from the server, which call is
 * today's, where a call stands as a screen draws it, the side the agent looks to, the people's stakes apart from the
 * fund's opening, the score's rows and the moment the agent looks again. No React, no network: every figure is the
 * calls' own read (`lib/predictions/calls/view.ts`), never made here.
 */

export type { CallDetail, CallView, CallsScore };

export const CALLS_PATH = '/predictions/calls';
export const CALLS_API = '/api/predictions/calls';
/** The Perps' bars of a market, for the call's chart (`app/api/solana/futures/candles`). */
export const CANDLES_API = '/api/solana/futures/candles';

/** A call's own page by its number. */
export const callHref = (n: number): string => `${CALLS_PATH}/${n}`;
/** The agent's score, a tab of the calls' page. */
export const SCORE_HREF = `${CALLS_PATH}?tab=score`;

/** A side of a call's question. */
export type Side = 'yes' | 'no';
/** With the agent or against it. */
export type Stance = 'for' | 'against';

/* ------------------------------------------------------------------ reads */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const RAW = /^\d+$/;
const STATES = ['opening', 'collecting', 'ready', 'stuck', 'live', 'awaiting', 'resolved', 'settled', 'voided'];
const OUTCOMES = ['pending', 'yes', 'no', 'void'];

/** One call read back: the contract's shape, or null — a read that is not one is a failed read, never a zero. */
export function callOf(value: unknown): CallView | null {
  if (!isObject(value)) return null;
  const v = value;
  if (typeof v.n !== 'number' || !Number.isSafeInteger(v.n) || v.n < 1) return null;
  if (!isObject(v.title) || typeof v.title.en !== 'string' || typeof v.title.uk !== 'string') return null;
  if (!isObject(v.why) || typeof v.why.en !== 'string' || typeof v.why.uk !== 'string') return null;
  if (typeof v.asset !== 'string' || (v.kind !== 'price_above' && v.kind !== 'price_below') || typeof v.threshold !== 'string') return null;
  if (typeof v.at !== 'number' || typeof v.chanceBps !== 'number' || typeof v.vault !== 'string') return null;
  if (!STATES.includes(v.state as string) || !OUTCOMES.includes(v.outcome as string)) return null;
  if (typeof v.commitEndTs !== 'number' || typeof v.marketEndTs !== 'number') return null;
  for (const pair of [v.fund, v.totals]) if (!isObject(pair) || typeof pair.yes !== 'string' || typeof pair.no !== 'string' || !RAW.test(pair.yes) || !RAW.test(pair.no)) return null;
  return value as unknown as CallView;
}

export type CallsList = Readonly<{ calls: readonly CallView[]; observedAt: number }>;

export function listOf(value: unknown): CallsList | null {
  if (!isObject(value) || !Array.isArray(value.calls)) return null;
  const calls = value.calls.map(callOf);
  if (calls.some((call) => call === null)) return null;
  return { calls: calls as CallView[], observedAt: typeof value.observedAt === 'number' ? value.observedAt : 0 };
}

export function detailOf(value: unknown): CallDetail | null {
  const call = isObject(value) ? value.call : null;
  if (!callOf(call)) return null;
  const c = call as Record<string, unknown>;
  if (!isObject(c.rule) || typeof c.ruleHash !== 'string' || !isObject(c.inputs)) return null;
  return call as unknown as CallDetail;
}

export function scoreOf(value: unknown): CallsScore | null {
  const s = isObject(value) ? value.score : null;
  if (!isObject(s)) return null;
  for (const key of ['calls', 'decided', 'hits', 'misses', 'voided']) if (typeof s[key] !== 'number') return null;
  if (s.brier !== null && typeof s.brier !== 'number') return null;
  if (!isObject(s.fund) || typeof s.fund.pnl !== 'string' || typeof s.fund.staked !== 'string') return null;
  return s as unknown as CallsScore;
}

/* ------------------------------------------------------------------ which call, where it stands */

const DAY = 86_400;
export const utcDayOf = (seconds: number): number => Math.floor(seconds / DAY);

/**
 * Today's call: the newest one while its result is still to come, or while its deciding minute is today (UTC) — so a
 * result stays on the page until the day is over. Null — the agent has not called today: the page says when it looks
 * again and shows the last call's result beside it.
 */
export function todayOf(calls: readonly CallView[], now: number): CallView | null {
  const newest = [...calls].sort((a, b) => b.n - a.n)[0];
  if (!newest) return null;
  if (newest.outcome === 'pending' && newest.state !== 'stuck' && newest.state !== 'voided') return newest;
  return utcDayOf(newest.at) === utcDayOf(now) ? newest : null;
}

/** The last call whose result is known, for the day without a call. */
export function lastDecided(calls: readonly CallView[]): CallView | null {
  return [...calls].sort((a, b) => b.n - a.n).find((call) => call.outcome !== 'pending') ?? null;
}

/**
 * What a call's page draws:
 * - `opening` — numbered, its opening not on chain yet;
 * - `collect` — stakes are taken: the two sides, the time left and a stake;
 * - `starting` — the collection is over and its market is about to start;
 * - `live` — the market trades: the market's own ticket;
 * - `deciding` — waiting for the deciding minute or for the result;
 * - `result` — the result is named: the agent hit or missed;
 * - `void` — no result by the rule, or the market never started without one: every stake comes back.
 */
export type CallStage = 'opening' | 'collect' | 'starting' | 'live' | 'deciding' | 'result' | 'void';

export function stageOf(call: Pick<CallView, 'state' | 'outcome'>): CallStage {
  if (call.outcome === 'yes' || call.outcome === 'no') return 'result';
  if (call.outcome === 'void' || call.state === 'voided') return 'void';
  switch (call.state) {
    case 'opening':
      return 'opening';
    case 'collecting':
      return 'collect';
    case 'ready':
      return 'starting';
    case 'live':
      return 'live';
    default:
      return 'deciding';
  }
}

/** The side the agent looks to: the one its chance favours; a chance of exactly half leans to «Yes». */
export const agentSide = (call: Pick<CallView, 'chanceBps'>): Side => (call.chanceBps >= 5000 ? 'yes' : 'no');
/** The agent's chance of the side it looks to, 0..1. */
export const agentChance = (call: Pick<CallView, 'chanceBps'>): number => (call.chanceBps >= 5000 ? call.chanceBps : 10_000 - call.chanceBps) / 10_000;

export const other = (side: Side): Side => (side === 'yes' ? 'no' : 'yes');
/** The side a stance takes on a call: with the agent, or the other one. */
export const sideOf = (stance: Stance, call: Pick<CallView, 'chanceBps'>): Side => (stance === 'for' ? agentSide(call) : other(agentSide(call)));
export const stanceOf = (side: Side, call: Pick<CallView, 'chanceBps'>): Stance => (side === agentSide(call) ? 'for' : 'against');

const big = (text: string): bigint => (RAW.test(text) ? BigInt(text) : 0n);

/**
 * The people's stakes apart from the fund's opening: the bank now less what the agent opened with, never below zero.
 * The fund's own stakes are never counted as people's.
 */
export function peopleOf(call: Pick<CallView, 'totals' | 'fund'>): Readonly<{ yes: bigint; no: bigint; total: bigint }> {
  const yes = big(call.totals.yes) - big(call.fund.yes);
  const no = big(call.totals.no) - big(call.fund.no);
  const y = yes > 0n ? yes : 0n;
  const n = no > 0n ? no : 0n;
  return { yes: y, no: n, total: y + n };
}

/** The fund's whole opening. */
export const fundOf = (call: Pick<CallView, 'fund'>): bigint => big(call.fund.yes) + big(call.fund.no);

/** The bank's split now, «Yes» of the whole, 0..1; null — nothing staked yet. */
export function bankChance(call: Pick<CallView, 'totals'>): number | null {
  const yes = big(call.totals.yes);
  const total = yes + big(call.totals.no);
  if (total === 0n) return null;
  return Number((yes * 10_000n) / total) / 10_000;
}

/** A share as a whole percent, never 0 or 100 for a share that is neither: «42». */
export function percentText(share: number): string {
  const p = Math.round(share * 100);
  if (share > 0 && p === 0) return '<1';
  if (share < 1 && p === 100) return '>99';
  return String(p);
}

/** The one clock a call has now: stakes close, trading ends, the deciding minute. */
export function clockOf(call: CallView, now: number): Readonly<{ to: 'stakes' | 'market' | 'decides'; at: number }> | null {
  const stage = stageOf(call);
  if ((stage === 'collect' || stage === 'opening') && call.commitEndTs > now) return { to: 'stakes', at: call.commitEndTs };
  if (stage === 'live' && call.marketEndTs > now) return { to: 'market', at: call.marketEndTs };
  if ((stage === 'starting' || stage === 'deciding' || stage === 'live') && call.at > now) return { to: 'decides', at: call.at };
  return null;
}

/** Hours and minutes of what is left: «5 h 12 min», «42 min», «38 s». */
export function leftText(seconds: number, units: Readonly<{ h: string; m: string; s: string }>): string | null {
  if (!(seconds > 0)) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} ${units.h} ${m} ${units.m}` : `${h} ${units.h}`;
  if (m > 0) return `${m} ${units.m}`;
  return `${Math.floor(seconds)} ${units.s}`;
}

/**
 * When the agent looks for a call again: it opens one a day between 08:00 and 13:00 UTC. Before the window — that
 * morning; inside it — now (`looking`); after it — the next morning.
 */
export const OPEN_FROM_UTC = 8;
export const OPEN_UNTIL_UTC = 13;
export function nextLook(now: number): Readonly<{ looking: boolean; at: number }> {
  const day = utcDayOf(now) * DAY;
  const from = day + OPEN_FROM_UTC * 3600;
  const until = day + OPEN_UNTIL_UTC * 3600;
  if (now < from) return { looking: false, at: from };
  if (now < until) return { looking: true, at: until };
  return { looking: false, at: from + DAY };
}

/**
 * The price a chart says beside its last bar, in plain digits: «67.020», «1234.50», «0.5123». The line it stands in
 * goes through `digits` once, which writes it the person's way — never twice, or the decimal comma reads as a
 * thousands mark and SOL at 67 shows as «67 020 $».
 */
export function chartPrice(value: number): string {
  return value >= 100 ? value.toFixed(2) : value >= 1 ? value.toFixed(3) : value.toPrecision(4);
}

/** A threshold in dollars as people read it: «75», «75.5», «0.0123». */
export function dollarText(threshold: string): string {
  const [whole, part = ''] = threshold.split('.');
  const kept = part.replace(/0+$/, '');
  const grouped = (whole ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return kept ? `${grouped}.${kept}` : grouped;
}

/** USDC raw units in its own measure, two places: «8.46», «1,240». */
export function usdcText(value: bigint | string): string {
  const n = typeof value === 'bigint' ? value : big(value);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = (abs / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = ((abs % 1_000_000n) / 10_000n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${neg ? '−' : ''}${cents ? `${whole}.${cents}` : whole}`;
}

/** A signed sum of the fund, with its sign always shown: «+2.4», «−1.05», «0». */
export function signedUsdc(value: string): string {
  const n = /^-?\d+$/.test(value) ? BigInt(value) : 0n;
  if (n === 0n) return '0';
  return n > 0n ? `+${usdcText(n)}` : usdcText(n);
}

/* ------------------------------------------------------------------ the score */

export type Verdict = 'hit' | 'miss' | 'void' | 'pending' | 'even';

/** A call's line in the score: the agent hit, missed, the call was voided, its result is still to come, or it said half. */
export function verdictOf(call: Pick<CallView, 'outcome' | 'hit'>): Verdict {
  if (call.outcome === 'pending') return 'pending';
  if (call.outcome === 'void') return 'void';
  if (call.hit === true) return 'hit';
  if (call.hit === false) return 'miss';
  return 'even';
}

/** The share of decided calls the agent hit, 0..1; null without a decided call. */
export function hitShare(score: Pick<CallsScore, 'hits' | 'misses'>): number | null {
  const judged = score.hits + score.misses;
  return judged > 0 ? score.hits / judged : null;
}

/* ------------------------------------------------------------------ the ticket */

/** What the call's page was opened with: `?side=yes|no|for|against&stake=20` — a strip's pick or the agent's sentence. */
export type Preset = Readonly<{ side: Side | null; stance: Stance | null; amount: string | null }>;

const AMOUNT = /^\d{1,9}(?:[.,]\d{1,6})?$/;

export function presetOf(search: string): Preset {
  const query = new URLSearchParams(search);
  const side = query.get('side');
  const stake = query.get('stake');
  return {
    side: side === 'yes' || side === 'no' ? side : null,
    stance: side === 'for' || side === 'against' ? side : null,
    amount: stake && AMOUNT.test(stake) && Number(stake.replace(',', '.')) > 0 ? stake : null,
  };
}

/** A strip's or a sentence's pick as an address: the call's page (today's when no number) with its side. */
export function pickHref(stance: Stance, n: number | null = null, amount: string | null = null): string {
  const query = new URLSearchParams({ side: stance });
  if (amount) query.set('stake', amount);
  return `${n ? callHref(n) : CALLS_PATH}?${query}`;
}

/** Whether a call number in an address is one: a whole number from 1. */
export const isCallNumber = (text: string): boolean => /^[1-9]\d{0,8}$/.test(text);
