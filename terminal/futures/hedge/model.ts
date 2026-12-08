import { priceQuestionOf, type PriceQuestion } from '../../../lib/predictions/explain/question.ts';
import { symbolKey } from '../../../lib/phoenix/market-data.ts';
import type { ShelfSummary } from '../../../lib/predictions/shelf/types.ts';

/**
 * «Cover with a bet» on the futures ticket — pure: the loss the position can take, the open prediction market
 * on the same coin whose one side wins when the position loses, and the address of that market's page with the side, the
 * stake and the loss carried to its ticket. Nothing is bought here: the person reads the count, opens the market and
 * signs the bet there, on its own ticket.
 */

export type Position = 'long' | 'short';
export type Side = 'yes' | 'no';

/**
 * The loss the position can take, dollars: its size times the move from its entry to where it closes — the stop, or the
 * liquidation without one. Null without a size, an entry or an exit, or when the exit is on the winning side.
 */
export function lossOf(position: Position, sizeUsd: number | null, entry: number | null, exit: number | null): number | null {
  if (sizeUsd === null || entry === null || exit === null || !(sizeUsd > 0) || !(entry > 0) || !(exit > 0)) return null;
  const move = position === 'long' ? (entry - exit) / entry : (exit - entry) / entry;
  return move > 0 ? sizeUsd * move : null;
}

/** Whether «Yes» of a price question wins when the price goes up: above, a move up, a price above it to reach. */
export function yesOnRise(question: PriceQuestion, mark: number): boolean {
  if (question.kind === 'above') return true;
  if (question.kind === 'below') return false;
  return 'move' in question.threshold ? question.threshold.move > 0 : question.threshold.usd >= mark;
}

/** The side of a price question that wins when the position loses: a long loses on a fall, a short on a rise. */
export function hedgeSide(question: PriceQuestion, position: Position, mark: number): Side {
  return yesOnRise(question, mark) === (position === 'short') ? 'yes' : 'no';
}

export type HedgePick = Readonly<{
  provider: string;
  event: string;
  /** The market of the event the bet is on: its first one. */
  market: string;
  title: string;
  question: PriceQuestion;
  side: Side;
}>;

/**
 * Whether a question's line stands on the side the position loses toward — below the mark for a long, above it for a
 * short: its covering side then wins only on a move against the position, not on any small one its way.
 */
export function lossSide(question: PriceQuestion, position: Position, mark: number): boolean {
  const down = 'move' in question.threshold ? question.threshold.move < 0 : question.threshold.usd < mark;
  return position === 'long' ? down : !down;
}

/**
 * The market a position is covered with: an open one, its question about the position's own coin, its end still ahead —
 * a line on the losing side first, then Ryntra's, then the soonest end. Null when none asks about the coin.
 */
export function pickHedge(rows: readonly ShelfSummary[], symbol: string, position: Position, mark: number, nowMs: number): HedgePick | null {
  const key = symbolKey(symbol);
  const ends = (row: ShelfSummary) => (row.summary.endDate ? Date.parse(row.summary.endDate) : Number.POSITIVE_INFINITY);
  const ahead = (yes: boolean) => (yes ? 0 : 1);
  const fits = rows
    .filter((row) => row.summary.status === 'open' && ends(row) > nowMs && row.summary.leading[0]?.venueMarketId)
    .map((row) => ({ row, question: priceQuestionOf(row.summary.leadingQuestion ?? null) ?? priceQuestionOf(row.summary.title) }))
    .filter((it): it is { row: ShelfSummary; question: PriceQuestion } => it.question !== null && symbolKey(it.question.asset) === key)
    .sort(
      (a, b) =>
        ahead(lossSide(a.question, position, mark)) - ahead(lossSide(b.question, position, mark)) ||
        ahead(Boolean(a.row.summary.pool?.ryntra)) - ahead(Boolean(b.row.summary.pool?.ryntra)) ||
        ends(a.row) - ends(b.row),
    );
  const first = fits[0];
  if (!first) return null;
  return {
    provider: first.row.provider,
    event: first.row.summary.id,
    market: first.row.summary.leading[0]!.venueMarketId,
    title: first.row.summary.title,
    question: first.question,
    side: hedgeSide(first.question, position, mark),
  };
}

/** A number as the address carries it: twelve figures at most, so a price with a float's tail still reads back. */
const numberText = (value: number): string => String(Number(value.toPrecision(12)));

/**
 * The cover's market page: its side on the ticket, the stake typed in, the loss the stake is counted against — and the
 * position itself, so the market's ticket can set the two legs side by side at the market's end.
 */
export function hedgeHref(pick: Pick<HedgePick, 'provider' | 'event' | 'market' | 'side'>, stake: string, loss: number, perp: PerpLeg | null = null, mark: number | null = null): string {
  const params = new URLSearchParams({ market: pick.market, side: pick.side, amount: stake, cover: loss.toFixed(2) });
  if (perp) for (const [name, value] of Object.entries(perpParams(perp))) params.set(name, value);
  if (perp && mark !== null && mark > 0) params.set('mark', numberText(mark));
  return `/predictions/${encodeURIComponent(pick.provider)}/${encodeURIComponent(pick.event)}?${params}`;
}

/* ------------------------------------------------------------------ the two legs at the market's end */

/** Where a position closes against itself: its stop, or its liquidation. */
export type ExitKind = 'stop' | 'liquidation';

/**
 * Where a position is closed first on its way against itself: its stop, or its liquidation where that comes first or
 * there is no stop — a long's higher of the two, a short's lower. Null with neither.
 */
export function exitOf(position: Position, stop: number | null, liquidation: number | null): Readonly<{ price: number; kind: ExitKind }> | null {
  const s = stop !== null && stop > 0 && Number.isFinite(stop) ? stop : null;
  const l = liquidation !== null && liquidation > 0 && Number.isFinite(liquidation) ? liquidation : null;
  if (s === null) return l === null ? null : { price: l, kind: 'liquidation' };
  if (l === null) return { price: s, kind: 'stop' };
  const liqFirst = position === 'long' ? l > s : l < s;
  return liqFirst ? { price: l, kind: 'liquidation' } : { price: s, kind: 'stop' };
}

/** The position as the ticket holds it, for the two legs. */
export type PerpLeg = Readonly<{
  position: Position;
  /** Its size at the entry, dollars. */
  sizeUsd: number;
  entry: number;
  /** Where it closes against itself first. */
  exit: number;
  exitKind: ExitKind;
  /** Its take-profit; null without one. */
  target: number | null;
  /** Phoenix's rate on the entry, a fraction: the taker's for a market order, the maker's for a resting one. */
  entryRate: number;
  /** Phoenix's taker rate on the way out, a fraction: the stop, the target or the close all take liquidity. */
  exitRate: number;
  /** Ryntra's fee on an entry that takes liquidity, basis points; 0 — none (a resting entry, or no wallet to read it). */
  builderBps: number;
  /**
   * Ryntra's fee on a close through Ryntra, basis points: a position still open at the market's end is counted as closed
   * then, as a market order; its stop, target or liquidation pays none. 0 — none, or not read.
   */
  closeBps: number;
  /** The exit is the ticket's estimate of the liquidation, not Phoenix's figure yet: it is shown with «≈». */
  exitApprox?: true;
  /** No exit can be named (no stop, no liquidation at this size, or none known): the picture draws none. */
  exitOpen?: true;
}>;

type PerpInput = Readonly<{ position: Position | null; sizeUsd: number | null; entry: number | null; stop: number | null; liquidation: number | null; target: number | null; entryRate: number | null; exitRate: number | null; builderBps: number | null; closeBps?: number | null; liquidationApprox?: boolean }>;

/**
 * A position for the two legs, or null when it is not one: a size, an entry, an exit on its losing side and the market's
 * fee rates. A target on its losing side is no target. With `liquidationApprox`, the liquidation is an estimate and the
 * leg says so when it is the exit.
 */
export function perpLeg(input: PerpInput): PerpLeg | null {
  const { position, sizeUsd, entry, entryRate, exitRate } = input;
  if (!position || sizeUsd === null || entry === null || !(sizeUsd > 0) || !(entry > 0)) return null;
  // A maker's rate may be a rebate; neither rate is ever a tenth of the size.
  if (entryRate === null || !(entryRate > -0.1 && entryRate < 0.1) || exitRate === null || !(exitRate >= 0 && exitRate < 0.1)) return null;
  const exit = exitOf(position, input.stop, input.liquidation);
  if (!exit || lossOf(position, sizeUsd, entry, exit.price) === null) return null;
  const long = position === 'long';
  const target = input.target !== null && Number.isFinite(input.target) && (long ? input.target > entry : input.target < entry && input.target > 0) ? input.target : null;
  const bps = (value: number | null | undefined) => (value !== null && value !== undefined && value > 0 && value < 1_000 ? value : 0);
  const leg: PerpLeg = { position, sizeUsd, entry, exit: exit.price, exitKind: exit.kind, target, entryRate, exitRate, builderBps: bps(input.builderBps), closeBps: bps(input.closeBps) };
  return exit.kind === 'liquidation' && input.liquidationApprox ? { ...leg, exitApprox: true } : leg;
}

/**
 * The position for the payoff picture alone when no exit can be named — no stop, and no liquidation known or none at
 * this size: never closed against itself on the way, so drawn without an exit (a long's at nothing, a short's past any
 * price). Null when it is not a position. Never carried to an address or a table: they need an exit.
 */
export function perpLegOpen(input: Omit<PerpInput, 'stop' | 'liquidation' | 'liquidationApprox'>): PerpLeg | null {
  // Checked as any position is, with a stand-in exit on its losing side; the exit is then taken away.
  const away = input.entry !== null && input.entry > 0 ? (input.position === 'short' ? input.entry * 2 : input.entry / 2) : null;
  const one = perpLeg({ ...input, stop: away, liquidation: null });
  return one ? { ...one, exit: one.position === 'long' ? 0 : Number.POSITIVE_INFINITY, exitKind: 'liquidation', exitOpen: true } : null;
}

export type PerpAt = Readonly<{
  /** The result after Phoenix's fees in and out and Ryntra's on a market entry and a close, dollars; funding left out. */
  usd: number;
  /** Closed before the end: at its stop, its liquidation or its target; null — still open, counted at that price. */
  closed: ExitKind | 'target' | null;
}>;

/**
 * The position with the price at `price` when the market ends, the price having gone there the straight way: past its
 * exit it was closed at the exit, past its target at the target; between them it is counted as closed at that price.
 */
export function perpAt(leg: PerpLeg, price: number): PerpAt {
  const long = leg.position === 'long';
  let at = price;
  let closed: PerpAt['closed'] = null;
  if (long ? price <= leg.exit : price >= leg.exit) [at, closed] = [leg.exit, leg.exitKind];
  else if (leg.target !== null && (long ? price >= leg.target : price <= leg.target)) [at, closed] = [leg.target, 'target'];
  const units = leg.sizeUsd / leg.entry;
  const gross = units * (at - leg.entry) * (long ? 1 : -1);
  const fees = leg.sizeUsd * (leg.entryRate + leg.builderBps / 10_000) + units * at * (leg.exitRate + (closed === null ? leg.closeBps / 10_000 : 0));
  return { usd: gross - fees, closed };
}

/** The bet beside the position: its question and side, the stake and what its tokens pay if the side wins. */
export type BetLeg = Readonly<{
  question: PriceQuestion;
  side: Side;
  /** The coin's price when the bet is placed: a question about any moment («by», «reach») is read from it. */
  mark: number;
  /** The stake paid, dollars. */
  stake: number;
  /** What the side's tokens pay if it wins, dollars — one token, one dollar; the market's 2 % is taken from the stake before. */
  wins: number;
  /** The tokens counted at the side's price, not on the pool's curve: shown as an estimate. */
  approx: boolean;
}>;

/** A price question's line in dollars; null for a move from the market's opening, whose line is not known here. */
export const lineOf = (question: PriceQuestion): number | null => ('usd' in question.threshold ? question.threshold.usd : null);

/**
 * Whether `side` wins with the price at `price` when the market ends, gone there from `mark` the straight way. Above and
 * below are decided strictly past the line at the end; a question about any moment, by the line touched on the way.
 * Null without a line in dollars.
 */
export function betWins(question: PriceQuestion, side: Side, price: number, mark: number): boolean | null {
  const line = lineOf(question);
  if (line === null) return null;
  let yes: boolean;
  if (question.kind === 'reach') yes = line >= mark ? price >= line : price <= line;
  else if (question.kind === 'above') yes = question.touch ? Math.max(mark, price) > line : price > line;
  else yes = question.touch ? Math.min(mark, price) < line : price < line;
  return side === 'yes' ? yes : !yes;
}

export type Edge = '<' | '>' | '≤' | '≥';

/**
 * The side of the line `side` wins on, as a sign before the line («< $90», «≥ $140»); null when the line does not
 * decide it from where the price stands (a question about any moment already touched).
 */
export function edgeOf(question: PriceQuestion, side: Side, mark: number): Edge | null {
  const line = lineOf(question);
  if (line === null || !(line > 0)) return null;
  const step = line * 1e-9;
  const [above, at, below] = [line + step, line, line - step].map((price) => betWins(question, side, price, mark));
  if (above && !below) return at ? '≥' : '>';
  if (below && !above) return at ? '≤' : '<';
  return null;
}

export type ScenarioKind = 'target' | 'entry' | 'line' | ExitKind;

/** One price at the market's end, and what each leg and both come to there. */
export type Scenario = Readonly<{
  kind: ScenarioKind;
  price: number;
  /** On the line's row: the side of the line the bet wins on — the row stands for a price just past it. */
  edge: Edge | null;
  perp: number;
  closed: PerpAt['closed'];
  /** The bet's payout less its stake, or the stake lost; null without a bet. */
  bet: number | null;
  total: number;
}>;

const ROW_ORDER: Readonly<Record<ScenarioKind, number>> = { target: 0, entry: 1, line: 2, stop: 3, liquidation: 3 };
const same = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b)));

/**
 * The two legs at the market's end, at up to four prices, highest first: the target, the entry, the market's line —
 * just past it on the bet's winning side — and the exit (the stop, or the liquidation that comes first). Phoenix's
 * fees in and out and Ryntra's on a market entry are in the position's figure; the market's 2 % is in what the stake buys.
 * Funding is not counted. Without a bet, the position alone; a line already decided from here gets no row.
 */
export function scenariosOf(perp: PerpLeg, bet: BetLeg | null): Scenario[] {
  const rows: Scenario[] = [];
  // `+ 0` keeps a zero stake's loss a plain zero, not a minus zero.
  const betAt = (won: boolean | null): number | null => (bet === null || won === null ? null : (won ? bet.wins - bet.stake : -bet.stake) + 0);
  const make = (kind: ScenarioKind, price: number, edge: Edge | null, won: boolean | null): Scenario => {
    const leg = perpAt(perp, price);
    const result = betAt(won);
    return { kind, price, edge, perp: leg.usd, closed: leg.closed, bet: result, total: leg.usd + (result ?? 0) };
  };
  const wonAt = (price: number) => (bet ? betWins(bet.question, bet.side, price, bet.mark) : null);
  if (perp.target !== null) rows.push(make('target', perp.target, null, wonAt(perp.target)));
  rows.push(make('entry', perp.entry, null, wonAt(perp.entry)));
  rows.push(make(perp.exitKind, perp.exit, null, wonAt(perp.exit)));
  const line = bet ? lineOf(bet.question) : null;
  const edge = bet && line !== null ? edgeOf(bet.question, bet.side, bet.mark) : null;
  if (line !== null && edge !== null) {
    const row = make('line', line, edge, true);
    // A row already at the line with the same figures says it: the line's row would only repeat it.
    if (!rows.some((one) => same(one.price, row.price) && same(one.perp, row.perp) && same(one.bet, row.bet))) rows.push(row);
  }
  return rows.sort((a, b) => b.price - a.price || ROW_ORDER[a.kind] - ROW_ORDER[b.kind]);
}

/* ------------------------------------------------------------------ the position carried to the market's ticket */

/** The position in the market page's address, as `perpAsked` reads it back. */
export function perpParams(leg: PerpLeg): Record<string, string> {
  const params: Record<string, string> = {
    perp: leg.position,
    size: String(Math.round(leg.sizeUsd * 100) / 100),
    entry: numberText(leg.entry),
    exit: numberText(leg.exit),
    by: leg.exitKind === 'liquidation' ? 'liq' : 'stop',
    in: numberText(leg.entryRate),
    out: numberText(leg.exitRate),
  };
  if (leg.target !== null) params.tp = numberText(leg.target);
  if (leg.builderBps > 0) params.bps = numberText(leg.builderBps);
  if (leg.closeBps > 0) params.cbps = numberText(leg.closeBps);
  return params;
}

const NUMBER = /^-?\d{1,15}(\.\d{1,18})?(e-\d{1,2})?$/;
const numberOf = (text: string | null): number | null => {
  if (text === null || !NUMBER.test(text.trim())) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};
const positiveOf = (text: string | null): number | null => {
  const value = numberOf(text);
  return value !== null && value > 0 ? value : null;
};

/** The position a market page was opened with (`?perp=long&size=…`); null when the address carries none, or not whole. */
export function perpAsked(params: Pick<URLSearchParams, 'get'>): PerpLeg | null {
  const position = params.get('perp');
  if (position !== 'long' && position !== 'short') return null;
  const exit = positiveOf(params.get('exit'));
  const by = params.get('by');
  return perpLeg({
    position,
    sizeUsd: positiveOf(params.get('size')),
    entry: positiveOf(params.get('entry')),
    stop: by === 'liq' ? null : exit,
    liquidation: by === 'liq' ? exit : null,
    target: positiveOf(params.get('tp')),
    entryRate: numberOf(params.get('in')),
    exitRate: numberOf(params.get('out')),
    builderBps: positiveOf(params.get('bps')),
    closeBps: positiveOf(params.get('cbps')),
  });
}

/** The coin's price the cover was counted at (`?mark=`): a question about any moment is read from it; null — none carried. */
export function markAsked(params: Pick<URLSearchParams, 'get'>): number | null {
  return positiveOf(params.get('mark'));
}

/** A stake in raw units as the ticket's field takes it, rounded up to the cent: «4.21». */
export function stakeText(raw: bigint, decimals: number): string {
  const cent = 10n ** BigInt(Math.max(0, decimals - 2));
  const cents = (raw + cent - 1n) / cent;
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** A dollar figure as the ticket's field holds it («1,250.5», «80»): the number, null for none or not one. */
export function hedgeSize(text: string | null | undefined): number | null {
  const value = Number((text ?? '').replace(/[,\s]/g, ''));
  return Number.isFinite(value) && value > 0 ? value : null;
}
