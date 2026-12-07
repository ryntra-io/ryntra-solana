import { LAUNCH_PREPAY_LAMPORTS, MAX_ALLOWLIST, MAX_BET_MARKET_SECONDS, MAX_BET_NAME_BYTES, MAX_COMMIT_SECONDS, MIN_BET_MARKET_SECONDS, MIN_COMMIT_RAW, MIN_COMMIT_SECONDS } from '../../../lib/predictions/pm-amm/bet/constants.ts';
import { USDC_MINT } from '../../../lib/predictions/pm-amm/constants.ts';
import type { PariAction, PariState } from '../../../lib/predictions/pm-amm/bet/state.ts';
import type { PariView } from '../../../lib/predictions/pm-amm/bet/view.ts';
import { isGraduatedRule, isPriceRule, type PriceRuleKind } from '../../../lib/predictions/rule/rule.ts';

/**
 * Pari between people, the pure parts of their screens: the addresses, where a pari stands as a screen draws
 * it, the one thing a wallet does on it now, amounts in its coin, the two sides' split, the time left, the deciding
 * minute, the request a new pari asks the server for and what the form still lacks, the rows of «Mine», and every
 * refusal of a pari ticket in the screens' own set. No React, no network: the figures are the engine's reads
 * (`lib/predictions/pm-amm/bet/view.ts`), never made here.
 */

export type { PariView };

export const PARI_PATH = '/predictions/pari';
export const NEW_PARI_PATH = '/predictions/pari/new';
export const PARI_API = '/api/predictions/pari';
/** The shelf's own read of a sent transaction's word (`app/api/predictions/shelf/status`). */
export const STATUS_API = '/api/predictions/shelf/status';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isAddress = (value: string): boolean => ADDRESS.test(value);

/** A pari's own page. */
export const pariHref = (vault: string): string => `${PARI_PATH}/${encodeURIComponent(vault)}`;

/* ------------------------------------------------------------------ reads */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const STATES: readonly PariState[] = ['collecting', 'ready', 'stuck', 'live', 'awaiting', 'resolved', 'settled', 'voided'];

/** A pari read back from the server: the contract's shape, or null — a read that is not one is a failed read, never a zero. */
export function viewOf(value: unknown): PariView | null {
  if (!isObject(value)) return null;
  const v = value;
  const coin = v.collateral;
  if (typeof v.vault !== 'string' || typeof v.name !== 'string' || !STATES.includes(v.state as PariState)) return null;
  if (!isObject(coin) || typeof coin.symbol !== 'string' || typeof coin.decimals !== 'number') return null;
  if (typeof v.yesTotal !== 'string' || typeof v.noTotal !== 'string' || typeof v.commitEnd !== 'number' || typeof v.marketEnd !== 'number') return null;
  return value as unknown as PariView;
}

export type PariPage = Readonly<{ pari: readonly PariView[]; next: string | null }>;

export function pageOf(value: unknown): PariPage | null {
  if (!isObject(value) || !Array.isArray(value.pari)) return null;
  const pari = value.pari.map(viewOf);
  if (pari.some((p) => p === null)) return null;
  return { pari: pari as PariView[], next: typeof value.next === 'string' ? value.next : null };
}

/** Whether Ryntra's judge is set up now (`GET …/pari/judge`); null — not known: the choice is not offered. */
export function judgeOn(value: unknown): boolean | null {
  return isObject(value) && typeof value.ryntra === 'boolean' ? value.ryntra : null;
}

/* ------------------------------------------------------------------ where a pari stands */

/**
 * What a pari's page draws:
 * - `collect` — stakes are taken: the two sides' split, the time left and «Stake»;
 * - `starting` — the collection is over and the market can start;
 * - `live` — the market trades: the market's own ticket;
 * - `deciding` — the market has ended and the result is not named yet;
 * - `result` — the result is named: the winners take their share;
 * - `back` — it never started, or no result came in time: every stake comes back.
 */
export type Stage = 'collect' | 'starting' | 'live' | 'deciding' | 'result' | 'back';

export const STAGE_OF: Readonly<Record<PariState, Stage>> = {
  collecting: 'collect',
  ready: 'starting',
  live: 'live',
  awaiting: 'deciding',
  resolved: 'result',
  settled: 'result',
  stuck: 'back',
  voided: 'back',
};

export const stageOf = (view: Pick<PariView, 'state'>): Stage => STAGE_OF[view.state];

/**
 * The one thing the wallet does on a pari now, as the engine allows it (`mine.can`): its money out first — a claim, a
 * refund, a void that returns the stakes —, then what only it can do (name the result, start the market), then a stake.
 */
export type Move = 'claim' | 'close' | 'refund' | 'void' | 'resolve' | 'launch' | 'commit';

export function moveOf(view: PariView): Move | null {
  const can = view.mine?.can ?? [];
  if (can.includes('claim')) return view.state === 'voided' ? 'refund' : lostOf(view) ? 'close' : 'claim';
  if (can.includes('refund')) return 'refund';
  if (can.includes('void')) return 'void';
  if (can.includes('resolve')) return 'resolve';
  if (can.includes('launch')) return 'launch';
  if (can.includes('commit')) return 'commit';
  return null;
}

const MOVES: ReadonlySet<string> = new Set<Move>(['claim', 'close', 'refund', 'void', 'resolve', 'launch', 'commit']);

/** A ticket's key on a page: `<move>:<bet>:…:<wallet>` — the move and the bet it was built for, and whose wallet. */
export const ticketKey = (move: Move, vault: string, rest: string, owner: string): string => `${move}:${vault}:${rest}:${owner}`;

/**
 * The move whose ticket still holds the page — being signed, sent, or saying how it went — for this bet and wallet, or
 * null. A bet read afresh after «Collect» no longer offers the move; the ticket that made it stays until «Done».
 */
export function heldMove(key: string | null, vault: string, owner: string | null): Move | null {
  if (!key || !owner) return null;
  const parts = key.split(':');
  const move = parts[0];
  return parts[1] === vault && parts[parts.length - 1] === owner && MOVES.has(move) ? (move as Move) : null;
}

/** What a held ticket's key says beside its move and bet: a stake's side and units, a result's side. */
export const restOf = (key: string): string[] => key.split(':').slice(2, -1);

/** The action a move asks the server to build. */
export const ACTION_OF: Readonly<Record<Move, PariAction>> = { claim: 'claim', close: 'claim', refund: 'refund', void: 'void', resolve: 'resolve', launch: 'launch', commit: 'commit' };

/** A move that takes the wallet's money out: never hidden, never held by another block's read. */
export const isWayOut = (move: Move | null): boolean => move === 'claim' || move === 'close' || move === 'refund' || move === 'void';

const raw = (text: string | null | undefined): bigint => (text && /^\d+$/.test(text) ? BigInt(text) : 0n);

/** The wallet's whole stake on a pari, raw. */
export const stakeOf = (view: PariView): bigint => raw(view.mine?.yes) + raw(view.mine?.no);

/** Whether the wallet's stake lost: the result is named and none of it stood on the winning side. */
export function lostOf(view: PariView): boolean {
  if (!view.mine || view.winning === null || view.state === 'voided') return false;
  return raw(view.winning === 'yes' ? view.mine.yes : view.mine.no) === 0n && stakeOf(view) > 0n;
}

/* ------------------------------------------------------------------ amounts */

/** Raw units in the coin's own measure: «70», «12.5», «0.01»; up to `places` decimals, trailing zeros dropped. */
export function coinText(value: bigint | string, decimals: number, places = 2): string {
  const n = typeof value === 'bigint' ? value : raw(value);
  const unit = 10n ** BigInt(decimals);
  const whole = n / unit;
  const keep = Math.min(places, decimals);
  let rest = (n % unit).toString().padStart(decimals, '0').slice(0, keep).replace(/0+$/, '');
  // A stake smaller than the shown places is never shown as nothing.
  if (whole === 0n && !rest && n > 0n) rest = `${'0'.repeat(Math.max(0, keep - 1))}1`;
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return rest ? `${grouped}.${rest}` : grouped;
}

/** SOL from lamports, four places: «0.0357». */
export function solText(lamports: bigint | string | number): string {
  const sol = Number(typeof lamports === 'bigint' ? lamports : BigInt(String(lamports))) / 1e9;
  // Four places for what a person notices; a network's fee of a few thousand lamports keeps its two first digits.
  const text = Math.abs(sol) >= 0.01 ? sol.toFixed(4) : Number(sol.toPrecision(2)).toFixed(9);
  return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
}

/**
 * What a person typed as raw units of a coin, or null when it is not an amount. Read in the screen's language: in
 * English «1,000» is a thousand and a lone comma a decimal point; in Ukrainian the comma is the decimal point and
 * spaces group the thousands.
 */
export function rawOfTyped(text: string, decimals: number, lang: 'en' | 'uk' = 'uk'): bigint | null {
  let t = text.trim().replace(/[\s\u00a0\u202f]/g, '');
  if (lang === 'en' && /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  else t = t.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, part = ''] = t.split('.');
  if (part.length > decimals) return null;
  const value = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt((part + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return value > 0n ? value : null;
}

/** Raw units back as a person would type them, every place kept: «12.5». */
export function typedOfRaw(value: bigint | string, decimals: number): string {
  const n = typeof value === 'bigint' ? value : raw(value);
  const unit = 10n ** BigInt(decimals);
  const part = (n % unit).toString().padStart(decimals, '0').replace(/0+$/, '');
  return part ? `${n / unit}.${part}` : `${n / unit}`;
}

/** The program's smallest stake, raw — the same count of units whatever the coin's decimals. */
export const MIN_STAKE_RAW = MIN_COMMIT_RAW;

/** A new bet's coin when the form names none: the engine's own default, USDC. */
export const STAKE_COIN: PariView['collateral'] = { mint: USDC_MINT, symbol: 'USDC', decimals: 6 };

/** Wrapped SOL: a stake in SOL is a stake of this coin, from the wallet's own wSOL account. */
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

/** What the wallet holds, as the stake coin needs it: each coin's decimals and spendable units, and its name. */
export type Held = Readonly<{
  tokens: ReadonlyMap<string, Readonly<{ spendableRaw: string; decimals: number }>>;
  names?: ReadonlyMap<string, Readonly<{ symbol: string | null; verified: boolean | null }>>;
}>;

/** The stake coin a form names, or why it cannot be one yet. */
export type CoinPick = Readonly<{ ok: true; coin: PariView['collateral'] }> | Readonly<{ ok: false; lack: 'coin' | 'coinMissing' | 'coinSol' }>;

const symbolOf = (held: Held | null, mint: string): string | null => held?.names?.get(mint)?.symbol?.trim() || null;

/**
 * The stake coin as typed: a ticker of a coin the wallet holds, or any coin's address. Any classic SPL coin the program
 * takes; its decimals come from the wallet, which must hold it to stake it. USDC is known without a wallet.
 */
export function stakeCoinOf(text: string, held: Held | null): CoinPick {
  const t = text.trim();
  if (!t) return { ok: false, lack: 'coin' };
  const upper = t.toUpperCase();
  if (upper === 'USDC' || t === USDC_MINT) return { ok: true, coin: STAKE_COIN };
  const of = (mint: string): CoinPick => {
    const balance = held?.tokens.get(mint);
    if (!balance) return { ok: false, lack: mint === WSOL_MINT ? 'coinSol' : 'coinMissing' };
    return { ok: true, coin: { mint, symbol: mint === WSOL_MINT ? 'SOL' : (symbolOf(held, mint) ?? `${mint.slice(0, 4)}…`), decimals: balance.decimals } };
  };
  if (isAddress(t)) return of(t);
  if (upper === 'SOL' || upper === 'WSOL') return of(WSOL_MINT);
  const named = [...(held?.tokens.keys() ?? [])].filter((mint) => symbolOf(held, mint)?.toUpperCase() === upper);
  // Two coins under one ticker: the one the engine knows as verified, else the address is asked for.
  const verified = named.filter((mint) => held?.names?.get(mint)?.verified === true);
  const pick = named.length === 1 ? named[0] : verified.length === 1 ? verified[0] : null;
  return pick ? of(pick) : { ok: false, lack: named.length > 1 ? 'coin' : 'coinMissing' };
}

/**
 * The quick stake coins beside the field: USDC, then the coins the wallet holds and can spend — the ones the engine
 * verified first —, as their tickers (or their address, when a ticker is shared). The field itself takes any coin.
 */
export function stakeChoices(held: Held | null, count = 3): readonly Readonly<{ text: string; symbol: string; mint: string }>[] {
  const out: { text: string; symbol: string; mint: string }[] = [{ text: 'USDC', symbol: 'USDC', mint: USDC_MINT }];
  if (!held) return out;
  const rows = [...held.tokens.entries()]
    .filter(([mint, b]) => mint !== USDC_MINT && raw(b.spendableRaw) > 0n && (mint === WSOL_MINT || symbolOf(held, mint)))
    .sort(([a], [b]) => Number(held.names?.get(b)?.verified === true) - Number(held.names?.get(a)?.verified === true));
  for (const [mint] of rows) {
    if (out.length > count) break;
    const symbol = mint === WSOL_MINT ? 'SOL' : symbolOf(held, mint)!;
    const shared = rows.filter(([m]) => symbolOf(held, m)?.toUpperCase() === symbol.toUpperCase()).length > 1;
    out.push({ text: shared ? mint : symbol, symbol, mint });
  }
  return out;
}

/** The launch's rent a new pari puts aside when Ryntra starts its market, lamports: it comes back if the pari never starts. */
export const LAUNCH_RENT_LAMPORTS = BigInt(LAUNCH_PREPAY_LAMPORTS);

/* ------------------------------------------------------------------ the two sides */

export type Split = Readonly<{ yes: bigint; no: bigint; total: bigint; yesShare: number; noShare: number; even: boolean }>;

/** How the two sides share the bank: each side's part of it (0–1); with nothing staked, an even split drawn quiet. */
export function splitOf(view: Pick<PariView, 'yesTotal' | 'noTotal'>): Split {
  const yes = raw(view.yesTotal);
  const no = raw(view.noTotal);
  const total = yes + no;
  if (total === 0n) return { yes, no, total, yesShare: 0.5, noShare: 0.5, even: true };
  const yesShare = Number((yes * 10_000n) / total) / 10_000;
  return { yes, no, total, yesShare, noShare: 1 - yesShare, even: false };
}

/** A share as a whole percent, never 0 or 100 for a side that holds anything and does not hold everything. */
export function percentText(share: number): string {
  const p = share * 100;
  if (p > 0 && p < 1) return '<1';
  if (p < 100 && p > 99) return '>99';
  return String(Math.round(p));
}

/** Whether one side stands alone, or so thin the market cannot start (under 1 % of the bank): said before the collection ends. */
export function oneSided(view: Pick<PariView, 'yesTotal' | 'noTotal'>): boolean {
  const { yes, no, total } = splitOf(view);
  if (total === 0n) return false;
  return yes === 0n || no === 0n || yes * 100n < total || no * 100n < total;
}

/**
 * What a stake would take if its side wins, before anyone trades: the bank after the stake, shared by the side's stakes
 * after it. An estimate — the market's trading moves it — so the screen says «≈».
 */
export function payoutIf(view: Pick<PariView, 'yesTotal' | 'noTotal' | 'mine'>, side: 'yes' | 'no', amount: bigint): bigint | null {
  if (amount <= 0n) return null;
  const { yes, no, total } = splitOf(view);
  const mine = raw(side === 'yes' ? view.mine?.yes : view.mine?.no) + amount;
  const sideAfter = (side === 'yes' ? yes : no) + amount;
  return ((total + amount) * mine) / sideAfter;
}

/* ------------------------------------------------------------------ time */

export type Units = Readonly<{ d: string; h: string; m: string; s: string }>;

/** No break inside a span of time: «3 d 4 h» never leaves its «h» alone on the next line. */
const KEEP = ' ';

/** Time left in its two largest units: «3 d 4 h», «2 h 14 m», «45 s», held on one line; null once it has passed. */
export function leftText(seconds: number, units: Units): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const s = Math.floor(seconds);
  const parts: [number, string][] = [
    [Math.floor(s / 86_400), units.d],
    [Math.floor((s % 86_400) / 3_600), units.h],
    [Math.floor((s % 3_600) / 60), units.m],
    [s % 60, units.s],
  ];
  const first = parts.findIndex(([n]) => n > 0);
  if (first < 0) return null;
  return parts
    .slice(first, first + 2)
    .filter(([n], i) => i === 0 || n > 0)
    .map(([n, unit]) => `${n}${KEEP}${unit}`)
    .join(KEEP);
}

/** The moment the page counts down to now: the collection's end, the market's end, the judge's grace — or nothing. */
export function countdownOf(view: PariView, now: number): Readonly<{ to: 'stakes' | 'market' | 'grace'; at: number }> | null {
  if (view.state === 'collecting') return { to: 'stakes', at: view.commitEnd };
  if (view.state === 'live') return { to: 'market', at: view.marketEnd };
  if (view.state === 'awaiting' && now < view.voidAt) return { to: 'grace', at: view.voidAt };
  return null;
}

/** A local date-and-time field's value («2026-12-08T16:00») as unix seconds on a whole minute; null when it is not one. */
export function secondsOfLocal(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 60_000) * 60 : null;
}

/** Unix seconds as a local date-and-time field's value. */
export function localOfSeconds(seconds: number): string {
  const d = new Date(seconds * 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The next whole hour a day from now: where a new pari's deciding minute starts. */
export function defaultMinute(now: number): number {
  return Math.ceil((now + 86_400) / 3_600) * 3_600;
}

/* ------------------------------------------------------------------ ready bets */

/** A price bet ready to open: a coin, above or below a level near its price now, and the minute that decides. */
export type ReadyBet = Readonly<{ asset: string; kind: PriceRuleKind; threshold: string; at: number }>;

/**
 * The ready bets an empty list opens with (the first frame people see before anyone has opened one): SOL a little above
 * its price tomorrow, JUP a little below in two days, MET a little above in two days — each only while its price is read.
 */
const READY_PLAN: readonly Readonly<{ asset: string; kind: PriceRuleKind; days: number }>[] = [
  { asset: 'SOL', kind: 'price_above', days: 1 },
  { asset: 'JUP', kind: 'price_below', days: 2 },
  { asset: 'MET', kind: 'price_above', days: 2 },
];

/** A level near a price, two in a hundred above (or below) it, in three significant digits: 142.37 → «145»; null when the price is not one. */
export function levelNear(price: number, kind: PriceRuleKind): string | null {
  if (!Number.isFinite(price) || price <= 0) return null;
  const near = price * (kind === 'price_above' ? 1.02 : 0.98);
  const power = Math.floor(Math.log10(near));
  const decimals = Math.max(0, 2 - power);
  if (decimals > 8) return null;
  const text = (Math.round(near / 10 ** (power - 2)) * 10 ** (power - 2)).toFixed(decimals);
  const level = text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  return PRICE.test(level) && Number(level) > 0 ? level : null;
}

/** The ready bets for the prices read now, by ticker; a coin without a price is left out. */
export function readyBets(prices: ReadonlyMap<string, number>, now: number): ReadyBet[] {
  return READY_PLAN.flatMap(({ asset, kind, days }) => {
    const threshold = levelNear(prices.get(asset) ?? Number.NaN, kind);
    return threshold ? [{ asset, kind, threshold, at: Math.ceil((now + days * 86_400) / 3_600) * 3_600 }] : [];
  });
}

/** «New bet» filled in with a ready bet: one tap and only the stake is left. */
export function readyHref(bet: ReadyBet): string {
  return `${NEW_PARI_PATH}?${new URLSearchParams({ asset: bet.asset, kind: bet.kind, level: bet.threshold, at: String(bet.at) })}`;
}

/** A ready bet read back from «New bet»'s address; null when it is not a whole one, or its minute has passed. */
export function readyOf(search: string, now: number): ReadyBet | null {
  const q = new URLSearchParams(search);
  const asset = (q.get('asset') ?? '').toUpperCase();
  const kind = q.get('kind');
  const threshold = q.get('level') ?? '';
  const at = Number(q.get('at'));
  if (!TICKER.test(asset) || (kind !== 'price_above' && kind !== 'price_below')) return null;
  if (!PRICE.test(threshold) || Number(threshold) <= 0) return null;
  if (!Number.isInteger(at) || at <= now) return null;
  return { asset, kind, threshold, at };
}

/** How a deciding minute reads: the time and the day, in the screen's own zone. */
export const MINUTE_OPTIONS: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' };

/* ------------------------------------------------------------------ the question */

/** A price pari's parts, as its rule names them; null — not a price rule. */
export function priceOf(view: Pick<PariView, 'rule'>): Readonly<{ asset: string; above: boolean; threshold: string; at: number }> | null {
  const rule = view.rule;
  return rule && isPriceRule(rule) ? { asset: rule.asset, above: rule.kind === 'price_above', threshold: rule.threshold, at: rule.at } : null;
}

/** A curve-graduation pari's parts, as its rule names them; null — not a graduation rule. */
export function graduatedOf(view: Pick<PariView, 'rule'>): Readonly<{ asset: string; mint: string; curve: string; at: number }> | null {
  const rule = view.rule;
  return rule && isGraduatedRule(rule) ? { asset: rule.asset, mint: rule.mint, curve: rule.curve, at: rule.at } : null;
}

/** A dollar threshold as a person reads it: «$75.00», «$0.0123», grouped. */
export function dollarText(threshold: string): string {
  const [whole = '0', part] = threshold.split('.');
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${part ? `.${part}` : ''}`;
}

/* ------------------------------------------------------------------ a new pari */

export type Judge = 'ryntra' | 'me' | 'wallet';
export type Template = 'price' | 'event';

export type PariForm = Readonly<{
  template: Template;
  /** A price: the coin's ticker, above or below, the dollar level and the deciding minute (a local field's value). */
  asset: string;
  kind: PriceRuleKind;
  threshold: string;
  minute: string;
  /** The creator's own event: the question and when its answer is known (a local field's value). */
  question: string;
  known: string;
  side: 'yes' | 'no';
  amount: string;
  /** The stake coin as typed: a ticker of a held coin or any coin's address. */
  stake: string;
  /** How long stakes are taken, seconds; null — until the person's own moment, `collectUntil`. */
  collect: number | null;
  collectUntil: string;
  judge: Judge;
  judgeWallet: string;
  /** Wallets invited, as typed: spaces, commas or lines between them. Empty — anyone stakes. */
  invited: string;
  /** Who starts the market once stakes close: Ryntra (on the rent put aside now) or the creator. */
  launch: 'ryntra' | 'self';
}>;

/** How long stakes are taken, the quick choices: ten minutes, an hour, six hours, a day, three days. */
export const COLLECT_CHOICES = [600, 3_600, 21_600, 86_400, 259_200] as const;

/** The quick coins of a price pari: SOL, JUP, MET — and any ticker the person types. */
export const QUICK_COINS = ['SOL', 'JUP', 'MET'] as const;

export function emptyForm(now: number): PariForm {
  return {
    template: 'price',
    asset: 'SOL',
    kind: 'price_above',
    threshold: '',
    minute: localOfSeconds(defaultMinute(now)),
    question: '',
    known: localOfSeconds(defaultMinute(now)),
    side: 'yes',
    amount: '',
    stake: 'USDC',
    collect: 3_600,
    collectUntil: localOfSeconds(now + 3_600),
    judge: 'ryntra',
    judgeWallet: '',
    invited: '',
    launch: 'ryntra',
  };
}

/** The wallets typed into «Invited», each once, in the order typed. */
export const invitedOf = (text: string): string[] => [...new Set(text.split(/[\s,;]+/).filter(Boolean))];

/** The judge the form stands on: Ryntra only where it judges (a price, and the judge is set up); else the creator. */
export function judgeShown(form: Pick<PariForm, 'template' | 'judge'>, ryntra: boolean | null): Judge {
  if (form.judge === 'ryntra' && (form.template !== 'price' || ryntra !== true)) return 'me';
  return form.judge;
}

/** The judges a form offers: Ryntra only for a price, and only while its judge is set up. */
export function judgeChoices(template: Template, ryntra: boolean | null): Judge[] {
  return template === 'price' && ryntra === true ? ['ryntra', 'me', 'wallet'] : ['me', 'wallet'];
}

/** What still stands in the way of a new pari — each a word of the form; empty when it can be built. */
export type Lack =
  | 'asset'
  | 'threshold'
  | 'minute'
  | 'minuteSoon'
  | 'minuteFar'
  | 'question'
  | 'questionLong'
  | 'known'
  | 'knownSoon'
  | 'knownFar'
  | 'collect'
  | 'coin'
  | 'coinMissing'
  | 'coinSol'
  | 'amount'
  | 'minimum'
  | 'judgeWallet'
  | 'invited'
  | 'invitedMany';

const TICKER = /^[A-Z0-9]{1,10}$/;
const PRICE = /^(0|[1-9]\d{0,11})(\.\d{1,8})?$/;

/** The market's earliest end after stakes close, seconds: the program's five minutes, and a price pari's three before its minute. */
const MARKET_ROOM = MIN_BET_MARKET_SECONDS;
const MINUTE_ROOM = 180;

/** What a form is read against: the moment, the stake coin it names, Ryntra's judge, the creator, the screen's language. */
export type FormFacts = Readonly<{ now: number; coin: CoinPick; ryntra: boolean | null; owner: string | null; lang: 'en' | 'uk' }>;

/** Whether a collection's length is one the program takes: a minute to seven days. */
export const collectFits = (seconds: number): boolean => seconds >= MIN_COMMIT_SECONDS && seconds <= MAX_COMMIT_SECONDS;

/** When stakes stop being taken, unix seconds: a quick length from now, or the person's own moment. */
export function commitEndOf(form: Pick<PariForm, 'collect' | 'collectUntil'>, now: number): number | null {
  return form.collect !== null ? now + form.collect : secondsOfLocal(form.collectUntil);
}

/** The invited as the program counts them: each once, the creator left out — they stake in the same transaction. */
const invitedFor = (form: Pick<PariForm, 'invited'>, owner: string | null) => invitedOf(form.invited).filter((a) => a !== owner);

export function lacksOf(form: PariForm, at: FormFacts): Lack[] {
  const out: Lack[] = [];
  const { now, coin, ryntra, owner, lang } = at;
  const commitEnd = commitEndOf(form, now);
  const collects = commitEnd !== null && collectFits(commitEnd - now);
  if (form.template === 'price') {
    if (!TICKER.test(form.asset.trim().toUpperCase())) out.push('asset');
    const t = form.threshold.trim().replace(',', '.');
    if (!PRICE.test(t) || Number(t) <= 0) out.push('threshold');
    const minute = secondsOfLocal(form.minute);
    if (minute === null) out.push('minute');
    else if (collects && minute - MINUTE_ROOM - commitEnd < MARKET_ROOM) out.push('minuteSoon');
    else if (collects && minute - MINUTE_ROOM - commitEnd > MAX_BET_MARKET_SECONDS) out.push('minuteFar');
  } else {
    const q = form.question.trim();
    if (!q) out.push('question');
    else if (new TextEncoder().encode(q).length > MAX_BET_NAME_BYTES) out.push('questionLong');
    const end = secondsOfLocal(form.known);
    if (end === null) out.push('known');
    else if (collects && end - commitEnd < MARKET_ROOM) out.push('knownSoon');
    else if (collects && end - commitEnd > MAX_BET_MARKET_SECONDS) out.push('knownFar');
  }
  if (!collects) out.push('collect');
  if (!coin.ok) out.push(coin.lack);
  const amount = rawOfTyped(form.amount, coin.ok ? coin.coin.decimals : 9, lang);
  if (amount === null) out.push('amount');
  else if (coin.ok && amount < MIN_STAKE_RAW) out.push('minimum');
  if (judgeShown(form, ryntra) === 'wallet' && !isAddress(form.judgeWallet.trim())) out.push('judgeWallet');
  const invited = invitedFor(form, owner);
  if (invited.some((a) => !isAddress(a))) out.push('invited');
  else if (invited.length > MAX_ALLOWLIST - 1) out.push('invitedMany');
  return out;
}

/** The body a new pari asks the server for (`POST …/pari/action`, `kind: "open"`); null while the form lacks anything. */
export function openBody(form: PariForm, at: FormFacts & Readonly<{ owner: string }>): Record<string, unknown> | null {
  if (lacksOf(form, at).length || !at.coin.ok) return null;
  const { owner, now, coin, ryntra, lang } = at;
  const judge = judgeShown(form, ryntra);
  const template =
    form.template === 'price'
      ? { type: 'price', asset: form.asset.trim().toUpperCase(), kind: form.kind, threshold: form.threshold.trim().replace(',', '.'), at: secondsOfLocal(form.minute) }
      : { type: 'event', question: form.question.trim(), marketEnd: secondsOfLocal(form.known) };
  return {
    kind: 'open',
    owner,
    template,
    side: form.side,
    amountRaw: rawOfTyped(form.amount, coin.coin.decimals, lang)!.toString(),
    commitEnd: commitEndOf(form, now),
    collateral: coin.coin.mint,
    resolver: judge === 'ryntra' ? null : judge === 'me' ? owner : form.judgeWallet.trim(),
    launchBy: judge === 'ryntra' ? form.launch : 'self',
    allowlist: invitedFor(form, owner),
  };
}

/** The body of a move on a pari that stands (`POST …/pari/action`). */
export function moveBody(move: Move, owner: string, vault: string, extra: Readonly<{ side?: 'yes' | 'no'; amountRaw?: bigint }> = {}): Record<string, unknown> {
  const kind = ACTION_OF[move];
  if (kind === 'commit') return { kind, owner, vault, side: extra.side ?? 'yes', amountRaw: (extra.amountRaw ?? 0n).toString() };
  if (kind === 'resolve') return { kind, owner, vault, side: extra.side ?? 'yes' };
  return { kind, owner, vault };
}

/* ------------------------------------------------------------------ «Mine» */

/** A wallet's pari: those it staked in or can act on, the ones with its money to take out first. */
export function mineOf(rows: readonly PariView[]): PariView[] {
  const rank = (p: PariView) => {
    const move = moveOf(p);
    if (isWayOut(move)) return 0;
    if (move === 'resolve' || move === 'launch') return 1;
    return stageOf(p) === 'result' || stageOf(p) === 'back' ? 3 : 2;
  };
  return rows.filter((p) => p.mine && (stakeOf(p) > 0n || p.mine.can.some((c) => c !== 'commit'))).sort((a, b) => rank(a) - rank(b) || b.commitEnd - a.commitEnd);
}

/* ------------------------------------------------------------------ refusals */

/** Every way a pari ticket stops, in one set. */
export type Refusal = 'busy' | 'stopped' | 'aged' | 'blockhash' | 'spent' | 'gone' | 'forbidden' | 'invalid' | 'sol' | 'balance' | 'refused' | 'check' | 'network' | 'cancelled';

/** A server refusal (`{ error: { code, reason } }`) in the screens' set. */
export function refusalOf(code: string, reason: string): Refusal {
  if (code === 'RATE_LIMITED') return 'busy';
  if (code === 'UNAVAILABLE') return 'stopped';
  if (code === 'QUOTE_EXPIRED') return 'aged';
  if (code === 'NOT_FOUND') return 'gone';
  if (code === 'FORBIDDEN') return 'forbidden';
  if (code === 'VALIDATION_ERROR') return 'invalid';
  if (reason === 'signed:BLOCKHASH') return 'blockhash';
  if (reason === 'signed:SPENT') return 'spent';
  if (reason.startsWith('signed:') || reason.startsWith('check:') || reason.startsWith('effects:')) return 'check';
  if (/^Not enough SOL/.test(reason)) return 'sol';
  if (/^Not enough /.test(reason)) return 'balance';
  if (code === 'ORDER_REFUSED') return 'refused';
  return 'network';
}

/** Whether a refusal is answered by a fresh ticket on its own: the bytes aged or the wallet changed them. */
export const refusalRebuilds = (refusal: Refusal): boolean => refusal === 'aged' || refusal === 'blockhash';

/* ------------------------------------------------------------------ sharing */

/** A pari's link to share, on the site's own address. */
export const shareUrl = (origin: string, vault: string): string => `${origin}${pariHref(vault)}`;
