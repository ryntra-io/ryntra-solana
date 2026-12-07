import type { PredictionEventSummary, PredictionPoolFacts } from '../../lib/predictions/model.ts';
import type { BuildRefusal } from '../../lib/predictions/shelf/jupiter/map.ts';
import type { MarketPrices, PositionState, ShelfIntent, ShelfPosition, ShelfSide, ShelfSummary } from '../../lib/predictions/shelf/types.ts';
import type { PREDICT } from './words.ts';

/**
 * The «Predictions» shelf, its pure parts: the addresses, the views of the list, a market's state, prices in
 * cents, amounts typed and shown, the intent a ticket asks for, and every refusal in the shelf's own words. No React,
 * no network.
 */

type W = (typeof PREDICT)['en'];
export type WordKey = { [K in keyof W]: W[K] extends string ? K : never }[keyof W];

export const PREDICT_PATH = '/predictions';
/** «My predictions»: the wallet's holdings, a page of the shelf. */
export const MINE_PATH = '/predictions/mine';
export const SHELF_API = '/api/predictions/shelf';
/** pm-AMM's numbers through Ryntra, read from the chain: people, trades, volume and fees. */
export const RYNTRA_NUMBERS_API = '/api/predictions/numbers';

/** A market's own page: `/predictions/<provider>/<event>`. */
export function marketHref(provider: string, event: string): string {
  return `${PREDICT_PATH}/${encodeURIComponent(provider)}/${encodeURIComponent(event)}`;
}

/** A «Yes» or «No» picked on a card: the market's own page, its ticket already on that side. */
export function pickHref(provider: string, event: string, market: string, side: ShelfSide): string {
  return `${marketHref(provider, event)}?${new URLSearchParams({ market, side })}`;
}

/** Where a market stands: trading, past its end and waiting for its result, or with its result named. */
export type Phase = 'open' | 'awaiting' | 'resolved';

export function phaseOf(summary: Pick<PredictionEventSummary, 'status'>): Phase {
  return summary.status === 'open' ? 'open' : summary.status === 'resolved' ? 'resolved' : 'awaiting';
}

/**
 * The views of the list — what a pool market really has to sort by: everything, the open ones by their end, the open
 * ones by when they opened, and the ones past their end.
 */
export const VIEWS = ['all', 'ending', 'fresh', 'ended'] as const;
export type View = (typeof VIEWS)[number];
export const VIEW_WORD: Readonly<Record<View, WordKey>> = { all: 'viewAll', ending: 'viewEnding', fresh: 'viewFresh', ended: 'viewEnded' };

const endOf = (row: ShelfSummary): number => (row.summary.endDate ? Date.parse(row.summary.endDate) : Number.POSITIVE_INFINITY);
const madeAt = (row: ShelfSummary): number => (row.summary.pool?.createdAt ? Date.parse(row.summary.pool.createdAt) : 0);
/** When a market past its end ended: its end, or never known — then it stands with the oldest. */
const endedAt = (row: ShelfSummary): number => (row.summary.endDate ? Date.parse(row.summary.endDate) : Number.NEGATIVE_INFINITY);

/** The cards a list opens on, and how many more each «Show more» brings. */
export const ROWS_FIRST = 24;
export const ROWS_MORE = 24;

/** «Ended» opens on the markets that ended in the last 30 days; the older ones wait under «Show more», never gone. */
export const ENDED_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The markets of a view, in its order. «All» — the shelf's face, the markets a person can trade now: the open ones,
 * Ryntra's first, by the soonest end. A market past its end — waiting for its result or with it named — is not the
 * face and stands under «Ended»; with no open market «All» is the invitation to create one. «Ending soon» and «New»:
 * the open ones only. «Ended»: past the end, the latest first — the ones still waiting for a result and the ones with it
 * named alike.
 */
export function inView(rows: readonly ShelfSummary[], view: View): ShelfSummary[] {
  const phase = (row: ShelfSummary) => phaseOf(row.summary);
  const open = rows.filter((row) => phase(row) === 'open');
  if (view === 'ending') return open.sort((a, b) => endOf(a) - endOf(b));
  if (view === 'fresh') return open.sort((a, b) => madeAt(b) - madeAt(a));
  if (view === 'ended') return rows.filter((row) => phase(row) !== 'open').sort((a, b) => endedAt(b) - endedAt(a));
  const ours = (row: ShelfSummary) => (row.summary.pool?.ryntra ? 0 : 1);
  return open.sort((a, b) => ours(a) - ours(b) || endOf(a) - endOf(b));
}

/** How many cards to draw: whole rows of the grid, so «Show more» never stands under a ragged row. */
export function wholeRows(limit: number, columns: number, total: number): number {
  if (total <= limit || columns < 2) return Math.min(limit, total);
  return Math.max(columns, Math.floor(limit / columns) * columns);
}

/** How many of «Ended» (latest first, as `inView` gives them) ended within the window before `now`. */
export function endedRecently(rows: readonly ShelfSummary[], now: number): number {
  const since = now - ENDED_WINDOW_MS;
  const older = rows.findIndex((row) => !(endedAt(row) >= since));
  return older === -1 ? rows.length : older;
}

/**
 * How many cards a view draws after `more` presses of «Show more». A view opens on a page of whole rows; «Ended» opens
 * on the last 30 days alone — a short row of them rather than an old market to fill it, and none at all when nothing
 * ended lately — and each press brings the next page.
 */
export function shownCount(view: View, rows: readonly ShelfSummary[], more: number, columns: number, now: number): number {
  if (view !== 'ended') return wholeRows(ROWS_FIRST + more * ROWS_MORE, columns, rows.length);
  const recent = endedRecently(rows, now);
  if (more === 0) return recent < ROWS_FIRST ? recent : wholeRows(ROWS_FIRST, columns, rows.length);
  return wholeRows(Math.min(recent, ROWS_FIRST) + more * ROWS_MORE, columns, rows.length);
}

/**
 * What a pool's vault holds, as a card says it: «$1.2K» for a pool in dollars, the amount with its coin's name for
 * another coin whose name is known; null when the vault was not read or the coin's measure is not known — no figure
 * stands then, never a zero.
 */
export function heldText(pool: PredictionPoolFacts | null | undefined): string | null {
  if (!pool || pool.heldRaw === null || pool.coin.decimals === null || !/^\d+$/.test(pool.heldRaw)) return null;
  const amount = Number(pool.heldRaw) / 10 ** pool.coin.decimals;
  if (!Number.isFinite(amount)) return null;
  // A small pool to the cent, a big one short: «5.98», «843», «1.8K», «2.3M».
  const short = (value: number, unit: string) => `${value.toFixed(1).replace(/\.0$/, '')}${unit}`;
  const text = amount < 0.005 ? '0' : amount < 100 ? amount.toFixed(2) : amount < 1e3 ? String(Math.round(amount)) : amount < 1e6 ? short(amount / 1e3, 'K') : amount < 1e9 ? short(amount / 1e6, 'M') : short(amount / 1e9, 'B');
  if (pool.coin.symbol === 'USDC' || pool.coin.symbol === 'USDT') return `$${text}`;
  return pool.coin.symbol ? `${text} ${pool.coin.symbol}` : null;
}

/** A pool's fee as the person reads it: «2%», «0.5%». */
export function feeText(pool: Pick<PredictionPoolFacts, 'feeBps'>): string {
  return `${String(pool.feeBps / 100)}%`;
}

/** An address, short: its first and last four characters. */
export const shortAddress = (address: string): string => (address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address);

/** The market an event's card trades: its leading one. */
export function leadingOf(summary: PredictionEventSummary): string | null {
  return summary.leading[0]?.venueMarketId ?? null;
}

/** The parts of a day to say: the day and the month, and the year when it is not this one. */
export function dayOptions(at: number, now: number): Intl.DateTimeFormatOptions {
  return new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
}

/** Whether what a read holds is older than its last try: a refresh failed, and the earlier answer still stands. */
export function staleOf(status: 'reading' | 'ready' | 'failed', value: unknown): boolean {
  return status === 'failed' && value !== null;
}


/** A chance (0–1) or a price (micro-USD) in cents, as the person reads it: «62», «0.4», «99.6»; null when unknown. */
export function centsOf(value: number | null, unit: 'chance' | 'micro'): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  const cents = unit === 'chance' ? value * 100 : value / 10_000;
  if (cents < 0 || cents > 100) return null;
  if (cents > 0 && cents < 1) return cents.toFixed(1);
  if (cents > 99 && cents < 100) return cents.toFixed(1);
  return String(Math.round(cents));
}

/** The «Yes» and «No» of an event's leading market, in cents. */
export function leadingCents(summary: PredictionEventSummary): Readonly<{ yes: string | null; no: string | null }> {
  const yes = summary.leading.find((o) => o.label === 'Yes')?.probability ?? null;
  const no = summary.leading.find((o) => o.label === 'No')?.probability ?? null;
  return { yes: centsOf(yes, 'chance'), no: centsOf(no, 'chance') };
}

/** Dollars from micro-USD, two places: «$5.69». */
export function usdOfMicro(micro: string | number | bigint | null): string | null {
  if (micro === null) return null;
  const n = Number(micro);
  if (!Number.isFinite(n)) return null;
  const usd = Math.abs(n) / 1_000_000;
  const text = usd >= 1000 ? usd.toLocaleString('en-US', { maximumFractionDigits: 0 }) : usd.toFixed(2);
  return `${n < 0 ? '−' : ''}$${text}`;
}

/** Contracts from micro-contracts: «5.69», «2,063.98». */
export function contractsOf(micro: string | number | bigint): string {
  const n = Number(micro) / 1_000_000;
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** A short volume in dollars: «$1.2M», «$84K», «$312». */
export function volumeText(usd: number | null): string | null {
  if (usd === null || !Number.isFinite(usd) || usd < 0) return null;
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(1)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(1)}M`;
  if (usd >= 1e3) return `$${Math.round(usd / 1e3)}K`;
  return `$${Math.round(usd)}`;
}

/** What the person typed as raw units of a coin, or null when it is not an amount; a comma is a decimal point too. */
export function rawOfTyped(text: string, decimals: number): bigint | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [whole, part = ''] = t.split('.');
  if (part.length > decimals) return null;
  const raw = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt((part + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return raw > 0n ? raw : null;
}

/** The side's price of a market now, micro-USD: what buying it costs, or what selling it fetches. */
export function sidePrice(prices: MarketPrices | undefined, side: ShelfSide, buying: boolean): number | null {
  if (!prices) return null;
  return buying ? (side === 'yes' ? prices.buyYes : prices.buyNo) : side === 'yes' ? prices.sellYes : prices.sellNo;
}

export const DEFAULT_SLIPPAGE_BPS = 500;

export function buyIntent(input: Readonly<{ provider: string; owner: string; event: string; market: string; side: ShelfSide; amountRaw: bigint; slippageBps?: number }>): ShelfIntent {
  return { provider: input.provider, owner: input.owner, event: input.event, market: input.market, action: 'buy', side: input.side, amountRaw: input.amountRaw.toString(), slippageBps: input.slippageBps ?? DEFAULT_SLIPPAGE_BPS, position: null };
}

/** A sell of a whole position, or a claim of a winning one. */
export function exitIntent(owner: string, position: ShelfPosition, slippageBps = DEFAULT_SLIPPAGE_BPS): ShelfIntent {
  const action = position.state === 'claimable' ? 'claim' : 'sell';
  return { provider: position.provider, owner, event: position.event, market: position.market, action, side: position.side, amountRaw: action === 'sell' ? position.contractsMicro : '0', slippageBps, position: position.id };
}

/** What a holding can do now: sold while its market trades, collected once it won. */
export function exitOf(position: ShelfPosition): 'sell' | 'collect' | null {
  return position.state === 'open' ? 'sell' : position.state === 'claimable' ? 'collect' : null;
}

export const STATE_WORD: Readonly<Record<PositionState, WordKey>> = { open: 'sOpen', closed: 'sClosed', claimable: 'sClaimable', lost: 'sLost', claimed: 'sClaimed' };

/** Holdings that can act first, then the open ones, then the rest. */
export function positionsInOrder(rows: readonly ShelfPosition[]): ShelfPosition[] {
  const rank: Readonly<Record<PositionState, number>> = { claimable: 0, open: 1, closed: 2, lost: 3, claimed: 4 };
  return [...rows].sort((a, b) => rank[a.state] - rank[b.state] || Number(b.payoutMicroUsd ?? 0) - Number(a.payoutMicroUsd ?? 0));
}

/** The markets that match a search typed on the shelf (the server searches too; this narrows what is held). */
export function matching(rows: readonly ShelfSummary[], q: string): ShelfSummary[] {
  const t = q.trim().toLowerCase();
  return t ? rows.filter((row) => row.summary.title.toLowerCase().includes(t) || (row.summary.leadingQuestion ?? '').toLowerCase().includes(t)) : [...rows];
}

/** Every way a ticket stops, in one set: the words a person reads for each. */
export type Refusal = 'region' | 'minimum' | 'balance' | 'moved' | 'busy' | 'closed' | 'paused' | 'aged' | 'cancelled' | 'network' | 'refused' | 'check' | 'stopped';

export const REFUSAL_WORD: Readonly<Record<Exclude<Refusal, 'region' | 'minimum'>, WordKey>> = {
  balance: 'rBalance',
  moved: 'rMoved',
  busy: 'rBusy',
  closed: 'rClosed',
  paused: 'rPaused',
  aged: 'rAged',
  cancelled: 'rCancelled',
  network: 'rNetwork',
  refused: 'rRefused',
  check: 'rCheck',
  stopped: 'rStopped',
};

/** The provider's own refusal of a build, as the browser read it. */
export function refusalOfBuild(refusal: BuildRefusal): Refusal {
  return refusal === 'other' ? 'refused' : refusal;
}

/** The shelf's server refusal (`{ error: { code, reason } }`) in the shelf's set. */
export function refusalOfServer(code: string, reason: string): Refusal {
  if (code === 'RATE_LIMITED') return 'busy';
  if (code === 'UNAVAILABLE' && reason === 'closed') return 'stopped';
  if (code === 'QUOTE_EXPIRED') return reason === 'aged' ? 'aged' : 'moved';
  if (code === 'PROVIDER_UNAVAILABLE' || code === 'NETWORK' || code === 'TIMEOUT') return 'network';
  if (reason === 'balance') return 'balance';
  if (reason === 'closed') return 'closed';
  if (reason === 'aged') return 'aged';
  if (reason.startsWith('check:') || reason.startsWith('effects:') || reason.startsWith('signed:')) return 'check';
  return 'refused';
}

/** A provider's own name, as it is in every language. */
export const PROVIDER_LABELS: Readonly<Record<string, string>> = { 'pm-amm': 'pm-AMM' };
export const labelOf = (provider: string): string => PROVIDER_LABELS[provider] ?? provider;

/** A refusal as the one line the person reads. `minimum` — the provider's own smallest order in dollars, where it has one. */
export function refusalLine(w: W, refusal: Refusal, provider: string, minimum: string | null): string {
  if (refusal === 'region') return w.rRegion(labelOf(provider));
  if (refusal === 'minimum') return minimum ? w.rMinimum(minimum) : w.rRefused;
  return w[REFUSAL_WORD[refusal]] as string;
}
