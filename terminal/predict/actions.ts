import { CREATION_RENT_LAMPORTS, CREATION_ROOM_SECONDS, MAX_QUESTION_LETTERS, MIN_DEPOSIT_RAW, MIN_MARKET_SECONDS, PM_AMM_VENUE, USDC_MINT } from '../../lib/predictions/pm-amm/constants.ts';
import type { LpView, MineRow, Numbers, PmAmmActionTicket, ShelfSide } from '../../lib/predictions/shelf/types.ts';
import type { NumbersKind } from '../../lib/predictions/numbers/events.ts';
import type { NumbersSummary, NumbersWindow } from '../../lib/predictions/numbers/summary.ts';
import { PREDICT_PATH, type Refusal } from './model.ts';
import type { PREDICT } from './words.ts';

/**
 * What a wallet does on the shelf besides trading, its pure parts: a market created, liquidity added and withdrawn, an
 * LP position's residuals, a pair redeemed, a result named and collected. The request each asks of the shelf, the
 * program's own bounds a form says before the server does, the figures a ticket is read by, and every refusal as one
 * line in the shelf's words. No React, no network.
 */

type W = (typeof PREDICT)['en'];

/** The creation's own page: a form. */
export const CREATE_PATH = `${PREDICT_PATH}/new`;

/**
 * The program's bounds a form says itself (the server holds them too). A question is counted in letters: the name on
 * chain holds 64 bytes, and a longer question rides whole in the creation's memo.
 */
export const QUESTION_LETTERS = MAX_QUESTION_LETTERS;
export const SMALLEST_DEPOSIT_RAW = MIN_DEPOSIT_RAW;
/** A market's end stands at least this far ahead, seconds: the program's five minutes and the time the bytes need. */
export const END_AHEAD_SECONDS = MIN_MARKET_SECONDS + CREATION_ROOM_SECONDS;
/** What a new market's accounts cost in rent, lamports — said before the ticket measures it. */
export const MARKET_RENT_LAMPORTS = CREATION_RENT_LAMPORTS;
/** The coin a market made here is paid in, and the provider its page stands under. */
export const PAY_USDC = { mint: USDC_MINT, symbol: 'USDC', decimals: 6 } as const;
export const POOL_PROVIDER = PM_AMM_VENUE;
export const CHANCE_MIN = 1;
export const CHANCE_MAX = 99;
export const CHANCE_START = 50;

/** A question's length as a person counts it: letters — a Cyrillic letter and an emoji are one each. */
export function lettersOf(text: string): number {
  return [...text].length;
}

/** The request of each action, as the shelf's route reads it: amounts are raw units as strings of digits. */
export type ActionIntent =
  | Readonly<{ action: 'create'; owner: string; question: string; endsAt: string; openingBps: number; liquidityRaw: string; rule: string | null; source: string | null; collateral?: string }>
  | Readonly<{ action: 'resolve'; owner: string; market: string; side: ShelfSide }>
  | Readonly<{ action: 'collect'; owner: string; market: string }>
  | Readonly<{ action: 'add'; owner: string; market: string; amountRaw: string; slippageBps: number }>
  | Readonly<{ action: 'withdraw'; owner: string; market: string; shareBps: number }>
  | Readonly<{ action: 'residuals'; owner: string; market: string }>
  | Readonly<{ action: 'redeem'; owner: string; market: string }>;

/** One key for an intent: the same form asks for the same ticket once. */
export function intentKey(intent: ActionIntent): string {
  return JSON.stringify(intent);
}

/* ------------------------------------------------------------------ the creation's form */

export type CreateForm = Readonly<{
  question: string;
  /** The end in the person's own zone, as a date-and-time field writes it: «2026-12-31T18:00». */
  end: string;
  /** The opening chance of «Yes», whole per cent. */
  chance: number;
  /** The opening liquidity, as typed. */
  liquidity: string;
  rule: string;
  source: string;
}>;

export const BLANK_FORM: CreateForm = { question: '', end: '', chance: CHANCE_START, liquidity: '', rule: '', source: '' };

/** A local date-and-time field's value as a moment, ms; null when it is not one. */
export function endOf(local: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(local)) return null;
  const at = new Date(local).getTime();
  return Number.isFinite(at) ? at : null;
}

/** A moment as a local date-and-time field writes it. */
export function localField(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The quick ends of the form: a day, a week, a month and three months from now, on the minute. */
export const QUICK_ENDS = ['day', 'week', 'month', 'quarter'] as const;
export type QuickEnd = (typeof QUICK_ENDS)[number];

export function quickEnd(id: QuickEnd, now: number): string {
  const d = new Date(now);
  d.setSeconds(0, 0);
  if (id === 'day') d.setDate(d.getDate() + 1);
  else if (id === 'week') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + (id === 'month' ? 1 : 3));
  return localField(d.getTime());
}

/** What stops a form before it asks for a ticket. `missing` — a field not filled yet: nothing to say, nothing to build. */
export type CreateProblem = 'missing' | 'questionLong' | 'endNear' | 'liquiditySmall' | 'balance';

/** What the person typed as raw units of the coin; null when it is not an amount. */
function rawOf(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, part = ''] = t.split('.');
  if (part.length > decimals) return null;
  return BigInt(whole!) * 10n ** BigInt(decimals) + BigInt((part + '0'.repeat(decimals)).slice(0, decimals) || '0');
}

/**
 * The form's own word before the server's: the question within the program's bytes, the end far enough ahead, the
 * liquidity at least the program's smallest and within what the wallet holds (`held` null — not read: the server says).
 * No bound of Ryntra's is among them.
 */
export function createProblem(form: CreateForm, now: number, decimals: number, held: bigint | null): CreateProblem | null {
  const letters = lettersOf(form.question.trim());
  if (letters > QUESTION_LETTERS) return 'questionLong';
  const end = endOf(form.end);
  if (end !== null && end <= now + END_AHEAD_SECONDS * 1000) return 'endNear';
  const raw = rawOf(form.liquidity, decimals);
  if (raw !== null && raw < SMALLEST_DEPOSIT_RAW) return 'liquiditySmall';
  if (raw !== null && held !== null && raw > held) return 'balance';
  if (letters === 0 || end === null || raw === null) return 'missing';
  return null;
}

/**
 * The creation a form asks for; null while the form does not make one. `collateral` — the coin the market is paid in;
 * USDC, the program's own default, is not named in the request.
 */
export function createIntent(owner: string | null, form: CreateForm, now: number, decimals: number, held: bigint | null, collateral: string | null = null): Extract<ActionIntent, { action: 'create' }> | null {
  if (!owner || createProblem(form, now, decimals, held) !== null) return null;
  const end = endOf(form.end);
  const raw = rawOf(form.liquidity, decimals);
  if (end === null || raw === null) return null;
  const line = (text: string) => text.replace(/\s+/g, ' ').trim() || null;
  const chance = Math.min(CHANCE_MAX, Math.max(CHANCE_MIN, Math.round(form.chance)));
  const coin = collateral && collateral !== PAY_USDC.mint ? { collateral } : {};
  return { action: 'create', owner, question: form.question.trim(), endsAt: new Date(end).toISOString(), openingBps: chance * 100, liquidityRaw: raw.toString(), rule: line(form.rule), source: line(form.source), ...coin };
}

/** A coin a market can be paid in, as the form names it. */
export type PayCoin = Readonly<{ mint: string; symbol: string; decimals: number }>;

/** What the wallet holds, as far as the form needs it: balances by mint and the names the engine gave them. */
export type HeldCoins = Readonly<{ tokens: ReadonlyMap<string, Readonly<{ spendableRaw: string; decimals: number }>>; names?: ReadonlyMap<string, Readonly<{ symbol: string | null }>> }>;

/** A coin's name as the form says it: its symbol, or — for a coin the engine did not name — its address, short. */
export const coinName = (mint: string, symbol: string | null | undefined): string => symbol?.trim() || (mint.length > 10 ? `${mint.slice(0, 4)}…${mint.slice(-4)}` : mint);

/**
 * The coins a new market can be paid in, from the wallet: USDC first, always, then every other coin the wallet holds
 * with something to spend — by its symbol, or by its short address when the engine gave it no name. No list of
 * Ryntra's: the protocol decides whether it takes a coin, and its refusal is said in one line.
 */
export function payCoins(held: HeldCoins | null): readonly PayCoin[] {
  const coins: PayCoin[] = [PAY_USDC];
  for (const [mint, balance] of held?.tokens ?? []) {
    if (mint === PAY_USDC.mint || BigInt(balance.spendableRaw) <= 0n) continue;
    coins.push({ mint, symbol: coinName(mint, held?.names?.get(mint)?.symbol), decimals: balance.decimals });
  }
  return coins;
}

/** Whether a coin is a dollar: its amounts read as «$10», its quick amounts too. */
export const isDollar = (symbol: string | null): boolean => symbol === 'USDC' || symbol === 'USDT';

/**
 * A quick amount as its button says it, in the coin the money is in: «$10» for a dollar, «10 SOL» for a named coin,
 * the bare figure for a coin known only by its address.
 */
export function quickLabel(amount: string, symbol: string | null): string {
  if (isDollar(symbol)) return `$${amount}`;
  return symbol && !symbol.includes('…') ? `${amount} ${symbol}` : amount;
}

/** A typed chance as a whole per cent within what the program opens a market at. */
export function chanceOf(typed: string): number | null {
  if (!/^\d{1,3}$/.test(typed.trim())) return null;
  return Math.min(CHANCE_MAX, Math.max(CHANCE_MIN, Number(typed)));
}

/* ------------------------------------------------------------------ a ticket's figures */

/** A raw amount as a person reads it: up to `places` decimals, no trailing zeros — «100», «2.5», «0.001». */
export function coinText(raw: string | bigint, decimals: number, places = Math.min(decimals, 6)): string {
  const value = typeof raw === 'bigint' ? raw : BigInt(raw);
  const abs = value < 0n ? -value : value;
  const unit = 10n ** BigInt(decimals);
  const part = (abs % unit).toString().padStart(decimals, '0').slice(0, places).replace(/0+$/, '');
  return `${(abs / unit).toLocaleString('en-US')}${part ? `.${part}` : ''}`;
}

/**
 * A move of the wallet's own balance, signed: «−100 USDC» leaves, «+4.08 USDC» arrives; null when nothing moved. What
 * leaves is said to its last unit; what arrives is cut to two places and never rounded up — the figure a person reads
 * is never more than what comes (an amount under a hundredth keeps its own places).
 */
export function moveText(raw: string, decimals: number, unit: string | null): string | null {
  const value = BigInt(raw);
  if (value === 0n) return null;
  const cut = value > 0n && value >= 10n ** BigInt(Math.max(0, decimals - 2));
  return `${value < 0n ? '−' : '+'}${coinText(value, decimals, cut ? Math.min(decimals, 2) : Math.min(decimals, 6))}${unit ? ` ${unit}` : ''}`;
}

/** Lamports as SOL, to the places the figure needs: rent to four, the network's fee to five. */
export function solText(lamports: string | number | bigint, places = 4): string {
  const value = Math.abs(Number(lamports)) / 1e9;
  return `${value.toFixed(places)} SOL`;
}

/** Basis points as per cent: «1%», «12.5%», «0.04%». */
export function percentOfBps(bps: number): string {
  return `${String(Math.round(bps) / 100)}%`;
}

/** The rent a ticket opens (positive) or gets back (negative), as the person reads it; null when none moved. */
export function rentOf(ticket: Pick<PmAmmActionTicket, 'rentLamports'>): Readonly<{ back: boolean; text: string }> | null {
  const rent = Number(ticket.rentLamports);
  if (!Number.isFinite(rent) || Math.abs(rent) < 1_000) return null;
  return { back: rent < 0, text: solText(rent) };
}

/** A fact of a ticket as a number; null when the ticket carries none. */
export function factNumber(ticket: Pick<PmAmmActionTicket, 'facts'>, key: string): number | null {
  const value = ticket.facts[key];
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return null;
}

/* ------------------------------------------------------------------ a wallet's liquidity on a market */

/** A raw amount of the market's coin in dollars' form where the coin is a dollar: «$48.20»; else with its name. */
export function coinMoney(raw: string | null, pay: Readonly<{ symbol: string | null; decimals: number }>): string | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const text = coinText(raw, pay.decimals, 2);
  const shown = /\./.test(text) ? `${text}${text.split('.')[1]!.length === 1 ? '0' : ''}` : `${text}.00`;
  if (pay.symbol === 'USDC' || pay.symbol === 'USDT') return `$${shown}`;
  return pay.symbol ? `${shown} ${pay.symbol}` : null;
}

/** What an LP position has waiting to be minted — its residuals — as «4.13 Yes · 5.98 No»; null when nothing waits. */
export function pendingText(position: Pick<LpView, 'pending'>, decimals: number, yes: string, no: string): string | null {
  const parts = [BigInt(position.pending.yes) > 0n ? `${coinText(position.pending.yes, decimals, 2)} ${yes}` : '', BigInt(position.pending.no) > 0n ? `${coinText(position.pending.no, decimals, 2)} ${no}` : ''].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** The parts of a position a person withdraws with one tap. */
export const WITHDRAW_SHARES = [25, 50, 75, 100] as const;
/** How far the pool's chance may move while a deposit lands, basis points of chance: the default first. */
export const TOLERANCES = [50, 100, 200, 500] as const;
export const DEFAULT_TOLERANCE = 100;

/* ------------------------------------------------------------------ «My predictions»: the wallet's own markets */

/** The markets a wallet created, and the ones it holds liquidity in — each by what it can do there first, then by its end. */
export function mineSections(rows: readonly MineRow[]): Readonly<{ created: readonly MineRow[]; liquidity: readonly MineRow[] }> {
  const rank = (row: MineRow) => (row.can.resolve ? 0 : row.can.collect ? 1 : row.phase === 'open' ? 2 : row.phase === 'closed' ? 3 : 4);
  const order = (a: MineRow, b: MineRow) => rank(a) - rank(b) || Date.parse(a.endsAt) - Date.parse(b.endsAt);
  return { created: rows.filter((row) => row.created).sort(order), liquidity: rows.filter((row) => row.position !== null && BigInt(row.position.shares) + BigInt(row.position.pending.yes) + BigInt(row.position.pending.no) > 0n).sort(order) };
}

/** What a market of the wallet's own asks of it now: name its result, collect, or nothing. */
export function mineStep(row: MineRow): 'resolve' | 'collect' | 'withdraw' | null {
  return row.can.resolve ? 'resolve' : row.can.collect ? 'collect' : row.can.withdraw && row.phase !== 'open' ? 'withdraw' : null;
}

/* ------------------------------------------------------------------ the program's numbers */

export type NumbersShown = Readonly<{ open: number; total: number; held: string | null; creators: number }>;

/**
 * The figures the list shows, each read from the program's accounts: open markets, markets in all, what the pools'
 * vaults hold in dollars, and the wallets that created a market. Nothing the chain does not give is among them.
 */
export function numbersShown(numbers: Numbers): NumbersShown {
  const dollars = numbers.collateral.filter((row) => row.pay.symbol === 'USDC' || row.pay.symbol === 'USDT');
  const held = dollars.length ? dollars.reduce((sum, row) => sum + Number(row.locked) / 10 ** row.pay.decimals, 0) : null;
  return { open: numbers.markets.open, total: numbers.markets.total, held: held === null ? null : dollarsText(held), creators: numbers.creators };
}

/** Dollars as the row says them: cents under a thousand, then K, M, B with one decimal. */
function dollarsText(value: number): string {
  const short = (n: number, unit: string) => `${n.toFixed(1).replace(/\.0$/, '')}${unit}`;
  return `$${value < 1e3 ? value.toFixed(2) : value < 1e6 ? short(value / 1e3, 'K') : value < 1e9 ? short(value / 1e6, 'M') : short(value / 1e9, 'B')}`;
}

/** Raw USDC (six decimals, a decimal string) as dollars. */
export const usdcText = (raw: string): string => dollarsText(Number(BigInt(raw)) / 1e6);

/** The kinds of action through Ryntra, as one word each. */
export type ViaKindWord = 'kTrade' | 'kStake' | 'kCreate' | 'kAdd' | 'kWithdraw' | 'kPayout' | 'kPari' | 'kResult' | 'kOther';
const VIA_KIND_WORD: Readonly<Record<NumbersKind, ViaKindWord>> = {
  create: 'kCreate',
  'pari-open': 'kPari',
  trade: 'kTrade',
  stake: 'kStake',
  add: 'kAdd',
  withdraw: 'kWithdraw',
  claim: 'kPayout',
  residuals: 'kPayout',
  redeem: 'kPayout',
  resolve: 'kResult',
  'pari-launch': 'kPari',
  'pari-resolve': 'kResult',
  'pari-payout': 'kPayout',
  other: 'kOther',
};

export type RyntraRow = Readonly<{ word: 'viaPeople' | 'viaTrades' | 'viaVolume' | 'viaFees' | 'viaAdded' | 'viaPaid' | 'viaShare'; week: string; all: string }>;
/** How many of the newest actions the «i» names, each with its signature. */
export const RYNTRA_RECENT_SHOWN = 5;
export type RyntraShown = Readonly<{
  /** The window the band's line speaks of: the last seven days, or — with none this week — all time. */
  window: 'week' | 'all';
  people: number;
  volume: string;
  rows: readonly RyntraRow[];
  recent: readonly Readonly<{ signature: string; kind: ViaKindWord; usd: string; at: number }>[];
}>;

const shareText = (ours: string, protocol: string): string => {
  const whole = BigInt(protocol);
  if (whole === 0n) return '—';
  return `${(Number((BigInt(ours) * 10_000n) / whole) / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
};

/**
 * The band «through Ryntra» over the list: people and volume for the week (or, with no one this week, for all time),
 * and its breakdown behind the «i». Null while no person has acted through Ryntra: zero is not a band.
 */
export function ryntraShown(summary: NumbersSummary): RyntraShown | null {
  const { week, all } = summary;
  if (all.people === 0) return null;
  const window = week.people > 0 ? 'week' : 'all';
  const said = window === 'week' ? week : all;
  const row = (word: RyntraRow['word'], of: (w: NumbersWindow) => string): RyntraRow => ({ word, week: of(week), all: of(all) });
  return {
    window,
    people: said.people,
    volume: usdcText(said.volume),
    rows: [
      row('viaPeople', (w) => String(w.people)),
      row('viaTrades', (w) => String(w.trades)),
      row('viaVolume', (w) => usdcText(w.volume)),
      row('viaFees', (w) => usdcText(w.fees)),
      row('viaAdded', (w) => usdcText(w.added)),
      row('viaPaid', (w) => usdcText(w.paid)),
      row('viaShare', (w) => shareText(w.volume, w.protocol.volume)),
    ],
    recent: summary.recent.slice(0, RYNTRA_RECENT_SHOWN).map((r) => ({ signature: r.signature, kind: VIA_KIND_WORD[r.kind] ?? 'kOther', usd: usdcText(r.usdc), at: r.at })),
  };
}

/* ------------------------------------------------------------------ sharing a market */

/** A market's own address on the site. */
export function shareUrl(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, '')}${path}`;
}

/* ------------------------------------------------------------------ refusals */

/**
 * The server's own line for an action it refused, in the shelf's words and both languages: the program's bounds and
 * states it names are matched here, with their figures. Null when the line is none of them — the refusal's own word
 * (`refusalLine`) is said then.
 */
export function actionLine(w: W, reason: string | null): string | null {
  if (!reason) return null;
  const sol = /Not enough SOL: .*about (\d+(?:\.\d+)?) SOL; this wallet has (\d+(?:\.\d+)?)/.exec(reason);
  if (sol) return w.aSol(sol[1]!, sol[2]!);
  if (/Not enough SOL/.test(reason)) return w.aSolFee;
  if (/Not enough balance/.test(reason)) return w.rBalance;
  const smallest = /smallest deposit is ([^.]+(?:\.\d+)?[^.]*)\./.exec(reason);
  if (smallest) return w.aSmallest(smallest[1]!);
  const near = /set an end at least (\d+) minutes/.exec(reason);
  if (near) return w.aEndNear(near[1]!);
  if (/at most 50 years/.test(reason)) return w.aEndFar;
  if (/question takes 1–\d+ letters|question of 1–64 bytes/.test(reason)) return w.aQuestion;
  if (/marks that reorder text|one line of plain text/.test(reason)) return w.aText;
  const memo = /take (\d+) bytes; (\d+) fit/.exec(reason);
  if (memo) return w.aMemo;
  if (/Only the wallet that created|not the one the market allows/.test(reason)) return w.aNotCreator;
  if (/already has its result|has its result/.test(reason)) return w.aResolved;
  if (/has not ended yet/.test(reason)) return w.aNotEnded;
  if (/has ended; it takes no more liquidity|takes no more liquidity/.test(reason)) return w.aNoMoreLiquidity;
  if (/no result yet/.test(reason)) return w.aNoResult;
  if (/Nothing left to collect/.test(reason)) return w.aNothing;
  if (/Nothing has been released/.test(reason)) return w.aNothingReleased;
  if (/no liquidity on this market|holds less than this|too small to withdraw/.test(reason)) return w.aNoLiquidity;
  if (/holds no pair|fewer pairs/.test(reason)) return w.aNoPair;
  if (/price moved/.test(reason)) return w.rMoved;
  if (/classic SPL coin/.test(reason)) return w.aCoin;
  if (/no fee account for this coin/.test(reason)) return w.aCoinFee;
  if (/switched off/.test(reason)) return w.rStopped;
  return null;
}

/** The refusal of an action as the one line the person reads. */
export function actionRefusalLine(w: W, refusal: Refusal, reason: string | null, refusalWord: (refusal: Refusal) => string): string {
  if (refusal === 'cancelled' || refusal === 'network' || refusal === 'aged' || refusal === 'busy' || refusal === 'stopped' || refusal === 'check') return refusalWord(refusal);
  return actionLine(w, reason) ?? refusalWord(refusal);
}
