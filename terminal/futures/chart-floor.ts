/**
 * The prediction markets on the futures chart — pure: which floor lines stand over the candles, which open position
 * carries a floor, and which of the coin's markets show their chance on their line. Rows and marks the screens already
 * read go in; prices, moments, chances and words come out. Nothing is read, built or sent here.
 *
 * - The floor while the ticket counts it: a dashed line on the chosen market's line, until that market ends.
 * - The floor of an open perp: a solid line where this device keeps a floor mark for the coin and the position's side
 *   AND the wallet holds that market's paying side right now, until the market ends. The bet pays on the price at the
 *   end, so after the end it is no longer a floor: the line goes, the way to its market stays while the side is held.
 * - The day's odds: the coin's open pm-AMM markets made by Ryntra, decided by the price at their end, those of the
 *   soonest end only, at most five lines nearest the mark, each with the chance its pool gives its own question.
 */
import type { ChartLevel, PriceBasis } from '@ryntra/core/adapters';
import { priceQuestionOf } from '../../lib/predictions/explain/question.ts';
import type { ShelfPosition, ShelfSummary } from '../../lib/predictions/shelf/types.ts';
import { hedgeSide } from './hedge/model.ts';
import type { FloorMark } from './journal/notes.ts';

type Lang = 'en' | 'uk';

const keyOf = (symbol: string): string => symbol.trim().toUpperCase().replace(/-PERP$/, '');

/** A chance as a whole percent, never 0 % or 100 % for a market still open: «62 %», «<1 %», «>99 %». */
export function chanceText(chance: number, lang: Lang): string {
  const gap = lang === 'uk' ? ' ' : '';
  if (chance < 0.005) return `<1${gap}%`;
  if (chance > 0.995) return `>99${gap}%`;
  return `${Math.round(chance * 100)}${gap}%`;
}

/* ------------------------------------------------------------------ the floor */

/** The floor the ticket counted, as the chart needs it. */
export type FloorPlanLine = Readonly<{ symbol: string; line: number; endMs: number; event: string; market: string }>;

export type FloorLine = Readonly<{
  /** `plan` — the ticket's floor, not yet bought: dashed; `open` — an open perp's floor: solid. */
  state: 'plan' | 'open';
  price: number;
  endMs: number;
  event: string;
  market: string;
}>;

/** The end of each market the shelf lists, by its event. */
export function endsOf(rows: readonly ShelfSummary[] | null): ReadonlyMap<string, number> {
  const ends = new Map<string, number>();
  for (const row of rows ?? []) {
    const endMs = row.summary.endDate ? Date.parse(row.summary.endDate) : Number.NaN;
    if (row.provider === 'pm-amm' && Number.isFinite(endMs)) ends.set(row.summary.id, endMs);
  }
  return ends;
}

/**
 * The wallet's prediction holdings as a fresh read gave them; null when they are not known — no wallet, the read not
 * in yet, failed, stale, or pm-AMM down in it. A floor is never shown on holdings that are not known.
 */
export type Holdings = readonly ShelfPosition[] | null;

/** The holding states in which a side still has something to come: its market open, ended awaiting a result, or won and not collected. */
const STILL_HELD: ReadonlySet<ShelfPosition['state']> = new Set(['open', 'closed', 'claimable']);

/** The side of a floor's market that pays when the price ends past the line, read from the market's own question. */
export function payingSide(question: string | null, side: 'long' | 'short'): 'yes' | 'no' | null {
  const read = priceQuestionOf(question);
  if (!read || read.touch || (read.kind !== 'above' && read.kind !== 'below') || !('usd' in read.threshold)) return null;
  return hedgeSide(read, side, read.threshold.usd);
}

const heldTokens = (raw: string): boolean => /^\d{1,30}$/.test(raw) && /[1-9]/.test(raw);

/** The wallet's holding of a floor mark's paying side, if it holds one now. */
function holdingOf(mark: FloorMark, holdings: readonly ShelfPosition[]): ShelfPosition | null {
  for (const one of holdings) {
    if (one.provider !== 'pm-amm' || one.market !== mark.market || !STILL_HELD.has(one.state) || !heldTokens(one.contractsMicro)) continue;
    if (one.side === payingSide(one.question ?? one.title, mark.side)) return one;
  }
  return null;
}

export type HeldFloor = FloorMark &
  Readonly<{
    /** When the bet's market ends; null when the shelf no longer lists it. */
    endMs: number | null;
    /** The bet is still a floor: its market open, its end ahead. False after the end: only the way to its market stays. */
    live: boolean;
  }>;

/**
 * An open position's floor: the newest mark this device keeps for the coin and the side whose market's paying side the
 * wallet holds now. Null — no floor: no mark, the side not held (sold, collected, lost), or the holdings not known.
 */
export function heldFloor(symbol: string, side: 'long' | 'short', marks: readonly FloorMark[], holdings: Holdings, ends: ReadonlyMap<string, number>, nowMs: number): HeldFloor | null {
  if (!holdings) return null;
  const key = keyOf(symbol);
  let found: HeldFloor | null = null;
  for (const mark of marks) {
    if (keyOf(mark.symbol) !== key || mark.side !== side || mark.at > nowMs || (found && mark.at <= found.at)) continue;
    const holding = holdingOf(mark, holdings);
    if (!holding) continue;
    const endMs = ends.get(mark.event) ?? ends.get(mark.market) ?? null;
    found = { ...mark, endMs, live: holding.state === 'open' && endMs !== null && endMs > nowMs };
  }
  return found;
}

export type FloorLinesInput = Readonly<{
  symbol: string;
  /** The ticket's floor while «With a floor» is on; null otherwise. */
  plan: FloorPlanLine | null;
  /** The open positions on the screen: their market and side. */
  positions: readonly Readonly<{ symbol: string; side: 'long' | 'short' }>[];
  marks: readonly FloorMark[];
  holdings: Holdings;
  ends: ReadonlyMap<string, number>;
  nowMs: number;
}>;

/** The floor lines over this coin's candles: the open perps' first, then the ticket's — one line per market. */
export function floorLines(input: FloorLinesInput): FloorLine[] {
  const key = keyOf(input.symbol);
  const out: FloorLine[] = [];
  const sides = new Set(input.positions.filter((row) => keyOf(row.symbol) === key).map((row) => row.side));
  for (const side of ['long', 'short'] as const) {
    if (!sides.has(side)) continue;
    const held = heldFloor(input.symbol, side, input.marks, input.holdings, input.ends, input.nowMs);
    if (held?.live && held.endMs !== null) out.push({ state: 'open', price: held.line, endMs: held.endMs, event: held.event, market: held.market });
  }
  const plan = input.plan;
  if (plan && keyOf(plan.symbol) === key && plan.line > 0 && plan.endMs > input.nowMs && !out.some((one) => one.market === plan.market)) {
    out.push({ state: 'plan', price: plan.line, endMs: plan.endMs, event: plan.event, market: plan.market });
  }
  return out;
}

/* ------------------------------------------------------------------ the day's odds */

export type OddsLevel = Readonly<{
  price: number;
  /** The market's own question: the price ends strictly above the line, or below it. */
  kind: 'above' | 'below';
  /** The chance of the market's own question («Yes»), from its pool's curve, 0–1. */
  chance: number;
  endMs: number;
  provider: string;
  event: string;
  market: string;
}>;

/** The most lines of odds the chart shows. */
export const ODDS_MOST = 5;

/**
 * The coin's odds: its open pm-AMM markets made by Ryntra (the creator record the shelf reads, which no one else can
 * write) decided by the price at their end («above» or «below», never a line touched on the way), of the soonest end
 * only, one per line, the `most` lines nearest the mark, highest first. Anyone can open a market with any title: a
 * stranger's market never reaches the chart, so its line, its chance and its link cannot stand in for the terminal's.
 */
export function oddsLevels(rows: readonly ShelfSummary[] | null, symbol: string, mark: number | null, nowMs: number, most = ODDS_MOST): OddsLevel[] {
  const key = keyOf(symbol);
  const fits: OddsLevel[] = [];
  for (const row of rows ?? []) {
    const summary = row.summary;
    if (row.provider !== 'pm-amm' || summary.status !== 'open' || summary.pool?.ryntra !== true) continue;
    const endMs = summary.endDate ? Date.parse(summary.endDate) : Number.NaN;
    if (!Number.isFinite(endMs) || endMs <= nowMs) continue;
    const question = priceQuestionOf(summary.leadingQuestion ?? null) ?? priceQuestionOf(summary.title);
    if (!question || keyOf(question.asset) !== key || question.touch || (question.kind !== 'above' && question.kind !== 'below')) continue;
    if (!('usd' in question.threshold) || !(question.threshold.usd > 0)) continue;
    const yesRow = summary.leading.find((one) => one.label.toLowerCase() === 'yes') ?? summary.leading[0];
    const yes = yesRow?.probability;
    if (typeof yes !== 'number' || !Number.isFinite(yes) || yes < 0 || yes > 1 || !yesRow?.venueMarketId) continue;
    fits.push({ price: question.threshold.usd, kind: question.kind, chance: yes, endMs, provider: row.provider, event: summary.id, market: yesRow.venueMarketId });
  }
  if (!fits.length) return [];
  // One end: the soonest; markets of the same minute are the same day's ladder.
  const soonest = Math.min(...fits.map((one) => one.endMs));
  const byLine = new Map<number, OddsLevel>();
  for (const one of fits) if (one.endMs - soonest < 60_000 && !byLine.has(one.price)) byLine.set(one.price, one);
  const near = [...byLine.values()].sort((a, b) => (mark !== null && mark > 0 ? Math.abs(a.price - mark) - Math.abs(b.price - mark) : 0) || b.price - a.price).slice(0, Math.max(0, most));
  return near.sort((a, b) => b.price - a.price);
}

/* ------------------------------------------------------------------ the chart's levels */

/** The ids of the chart's levels: the kind and the market, so a click finds its way back. */
export const LEVEL_ID = {
  floor: (state: FloorLine['state'], market: string) => `floor-${state}:${market}`,
  odds: (market: string) => `odds:${market}`,
} as const;

/** What a level of the chart is, by its id; null for a level that is not one of these. */
export function levelOf(id: string): Readonly<{ kind: 'floor-plan' | 'floor-open' | 'odds'; market: string }> | null {
  const found = /^(floor-plan|floor-open|odds):(.+)$/.exec(id);
  return found ? { kind: found[1] as 'floor-plan' | 'floor-open' | 'odds', market: found[2]! } : null;
}

/** A price as the chart's level carries it: a plain decimal, no more places than it needs. */
export function levelPrice(value: number): string {
  return String(Number(value.toPrecision(12)));
}

export type LevelWords = Readonly<{
  floor: (price: string, at: string) => string;
  odds: (chance: string, price: string, at: string) => string;
  oddsBelow: (chance: string, price: string, at: string) => string;
}>;

/**
 * How the levels write a line's price and a market's end: the futures ticket's own formats, so the screen shows one
 * money and one time — the price at the market's tick, the end as a clock in the person's own time.
 */
export type LevelFormat = Readonly<{ price: (value: number) => string; at: (endMs: number) => string }>;

/** A chart level with the words it says. */
export type SaidLevel = ChartLevel & Readonly<{ say: string; tone: 'floor-plan' | 'floor-open' | 'odds'; event: string; provider: string }>;

/**
 * The chart's levels: the floors first, then the odds. A line of odds on a floor's own market, or at a floor's own
 * price, gives way to the floor: one line, one set of words at each height.
 */
export function chartLevels(floors: readonly FloorLine[], odds: readonly OddsLevel[], basis: PriceBasis, words: LevelWords, format: LevelFormat, lang: Lang): SaidLevel[] {
  const out: SaidLevel[] = floors.map((one) => {
    const say = words.floor(format.price(one.price), format.at(one.endMs));
    return { id: LEVEL_ID.floor(one.state, one.market), kind: 'level', price: levelPrice(one.price), basis, label: say, say, tone: one.state === 'plan' ? 'floor-plan' : 'floor-open', event: one.event, provider: 'pm-amm' };
  });
  const taken = new Set(floors.map((floor) => levelPrice(floor.price)));
  for (const one of odds) {
    if (floors.some((floor) => floor.market === one.market) || taken.has(levelPrice(one.price))) continue;
    const say = (one.kind === 'below' ? words.oddsBelow : words.odds)(chanceText(one.chance, lang), format.price(one.price), format.at(one.endMs));
    out.push({ id: LEVEL_ID.odds(one.market), kind: 'level', price: levelPrice(one.price), basis, label: say, say, tone: 'odds', event: one.event, provider: one.provider });
  }
  return out;
}

/** What the chart draws of a set of levels, as one string: the same string — the same lines and words, nothing to redraw. */
export function levelsKey(levels: readonly SaidLevel[]): string {
  return levels.map((one) => [one.id, one.price, one.tone, one.say, one.event, one.provider].join('\u0001')).join('\u0002');
}

/* ------------------------------------------------------------------ the «Odds» switch, kept on this device */

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

export const ODDS_KEY = 'ryntra.futures.chart-odds.v1';

/** The person's choice of the odds on the chart: on unless they turned them off on this device. */
export function readOdds(storage: Storage | null): boolean {
  try {
    return storage?.getItem(ODDS_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function keepOdds(storage: Storage | null, on: boolean): void {
  try {
    storage?.setItem(ODDS_KEY, on ? 'on' : 'off');
  } catch {
    /* A closed or full storage keeps nothing: the switch holds for this visit. */
  }
}
