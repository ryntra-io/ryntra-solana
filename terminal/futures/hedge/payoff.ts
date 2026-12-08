import type { PriceQuestion } from '../../../lib/predictions/explain/question.ts';
import { betWins, edgeOf, lineOf, perpAt, type BetLeg, type Edge, type ExitKind, type PerpLeg } from './model.ts';

/**
 * The payoff picture of a perp and the bet beside it — pure: what each comes to at every price the coin may stand at
 * when the bet's market ends, as two broken lines over one price axis. The perp alone; the perp with the bet — its
 * payout where the bet's side wins, less its stake everywhere. The bet decides on the price at the end, so the second
 * line is a step exactly at the market's line and runs parallel to the perp on both sides of it: no flat floor is drawn
 * where there is none. The same `perpAt` and `betWins` the outcomes table counts with, so at the entry, the line and
 * the exit both say the same figures.
 */

export type PayoffPoint = Readonly<{ price: number; usd: number }>;

/**
 * A price the axis names: the entry, the market's line, and where the position closes against itself — `approx` when
 * that is the ticket's estimate of the liquidation, not Phoenix's figure.
 */
export type PayoffMark = Readonly<{ kind: 'entry' | 'line' | ExitKind; price: number; approx?: true }>;

/** The figures at one named price: the perp alone and with the bet. At the line — just past it on the bet's winning side. */
export type PayoffAt = Readonly<{ perp: number; total: number }>;

export type Payoff = Readonly<{
  /** The price axis, dollars: low to high. */
  lo: number;
  hi: number;
  /** The dollar axis: lowest to highest, zero always inside. */
  low: number;
  high: number;
  /** The perp alone, left to right; a vertical step is two points at one price. */
  perp: readonly PayoffPoint[];
  /** The perp with the bet, left to right; its step stands at `line`. */
  total: readonly PayoffPoint[];
  marks: readonly PayoffMark[];
  /** The market's line, dollars. */
  line: number;
  /** The side of the line the bet wins on, as a sign before it. */
  edge: Edge;
  /** Where the bet pays: under the line or over it. */
  pays: 'below' | 'above';
  /** The exit's figures; null when the position has no exit to name (`exitOpen`). */
  at: Readonly<{ entry: PayoffAt; line: PayoffAt; exit: PayoffAt | null }>;
}>;

/** How much room the axis leaves past the outermost named price, a share of the span between them. */
export const AXIS_PAD = 0.3;
/** How much room the dollar axis leaves over and under the lines, a share of their height. */
export const USD_PAD = 0.12;

/** Less than a hundredth of a cent: a hair's difference, not a step. */
const TINY = 1e-4;

/**
 * Whether a question is decided by the price at the market's end alone: above or below a line then. A line touched on
 * the way («hits $X by …», «reach») pays on the path, not on the end — one price axis at the end cannot draw it.
 */
export function endDecided(question: PriceQuestion): boolean {
  return !question.touch && (question.kind === 'above' || question.kind === 'below');
}

/** A built ticket's payout in dollars, from the micro-dollars its text carries; null — none found yet, or not a figure. */
export function builtPayoutUsd(payoutMicroUsd: string | null | undefined): number | null {
  if (!payoutMicroUsd) return null;
  const wins = Number(payoutMicroUsd) / 1e6;
  return Number.isFinite(wins) && wins >= 0 ? wins : null;
}

/**
 * The bet as its built ticket pays: once the server's simulation found a payout, the picture counts with it — the same
 * figure the Review's row shows; before that, the curve's estimate stays.
 */
export function betAsBuilt(bet: BetLeg, payoutMicroUsd: string | null | undefined): BetLeg {
  const wins = builtPayoutUsd(payoutMicroUsd);
  return wins === null || wins === bet.wins ? bet : { ...bet, wins };
}

/**
 * The two lines for a perp and its bet, or null when the bet has no line in dollars, is not decided by the price at
 * the end alone (a line touched on the way), or the line does not decide it from where the price stands.
 */
export function payoffOf(perp: PerpLeg, bet: BetLeg): Payoff | null {
  if (!endDecided(bet.question)) return null;
  const line = lineOf(bet.question);
  if (line === null || !(line > 0)) return null;
  const edge = edgeOf(bet.question, bet.side, bet.mark);
  if (edge === null) return null;

  // A position with no exit to name is drawn over its entry and the line alone.
  const named = perp.exitOpen ? [perp.entry, line] : [perp.entry, line, perp.exit];
  const min = Math.min(...named);
  const max = Math.max(...named);
  const pad = (max - min) * AXIS_PAD || max * 0.05;
  const lo = Math.max(min - pad, min * 0.25);
  const hi = max + pad;

  const betAt = (price: number) => {
    const won = betWins(bet.question, bet.side, price, bet.mark);
    return won === null ? 0 : won ? bet.wins - bet.stake : -bet.stake;
  };
  const perpUsd = (price: number) => perpAt(perp, price).usd;
  const totalUsd = (price: number) => perpUsd(price) + betAt(price);

  // Where either line bends or steps: the exit, the target, the line; the entry is a vertex for its exact figures.
  const inside = (price: number) => price > lo && price < hi;
  const breaks = [perp.exit, perp.target, line, perp.entry].filter((price): price is number => price !== null && inside(price));
  const xs = [...new Set([lo, ...breaks, hi])].sort((a, b) => a - b);

  const trace = (value: (price: number) => number): PayoffPoint[] => {
    const points: PayoffPoint[] = [];
    // A point at the price of the last one and within a hair of it is the same point: the exact figure wins.
    const push = (price: number, usd: number, exact: boolean) => {
      const last = points[points.length - 1];
      if (last && last.price === price && Math.abs(last.usd - usd) <= TINY) {
        if (exact) points[points.length - 1] = { price, usd: usd + 0 };
        return;
      }
      points.push({ price, usd: usd + 0 });
    };
    // Both lines are straight between two breaks: each piece, read at two prices inside it, gives its ends exactly.
    const pieces = xs.slice(1).map((b, i) => {
      const a = xs[i]!;
      const [p, q] = [a + (b - a) / 3, a + (2 * (b - a)) / 3];
      const [vp, vq] = [value(p), value(q)];
      const at = (price: number) => vp + ((vq - vp) * (price - p)) / (q - p);
      return { left: at(a), right: at(b) };
    });
    xs.forEach((x, i) => {
      if (i > 0) push(x, pieces[i - 1]!.right, false);
      push(x, value(x), true);
      if (i < pieces.length) push(x, pieces[i]!.left, false);
    });
    return points;
  };
  const perpLine = trace(perpUsd);
  const totalLine = trace(totalUsd);

  const all = [...perpLine, ...totalLine].map((point) => point.usd);
  const top = Math.max(0, ...all);
  const bottom = Math.min(0, ...all);
  const room = (top - bottom) * USD_PAD || 1;

  const pays = edge === '<' || edge === '≤' ? 'below' : 'above';
  const atPrice = (price: number): PayoffAt => ({ perp: perpUsd(price), total: totalUsd(price) });
  return {
    lo,
    hi,
    low: bottom - room,
    high: top + room,
    perp: perpLine,
    total: totalLine,
    marks: [
      { kind: 'entry', price: perp.entry },
      { kind: 'line', price: line },
      ...(perp.exitOpen ? [] : [perp.exitApprox ? { kind: perp.exitKind, price: perp.exit, approx: true as const } : { kind: perp.exitKind, price: perp.exit }]),
    ],
    line,
    edge,
    pays,
    // The line's figures stand just past it, where the bet wins — as the table's row does.
    at: { entry: atPrice(perp.entry), line: { perp: perpUsd(line), total: perpUsd(line) + bet.wins - bet.stake }, exit: perp.exitOpen ? null : atPrice(perp.exit) },
  };
}

/* ------------------------------------------------------------------ the dollar axis */

/** The most characters a dollar figure on the axis takes: the picture's gutter is sized for them. */
export const AXIS_CHARS = 7;

const SCALES: readonly (readonly [number, string])[] = [
  [1e3, 'k'],
  [1e6, 'M'],
  [1e9, 'B'],
];

/**
 * A figure for the dollar axis, signed, in English digits (the chart turns them to the language's): whole dollars under
 * ten thousand («+$42», «−$9,999», «$0»), shortened from there on («−$15.3k», «+$153k», «+$1.2M») — never wider than
 * `AXIS_CHARS`.
 */
export function axisUsd(value: number): string {
  const size = Math.abs(value);
  const whole = Math.round(size);
  if (whole === 0) return '$0';
  const sign = value > 0 ? '+' : '−';
  if (whole < 10_000) return `${sign}$${whole.toLocaleString('en-US')}`;
  let text = '';
  for (const [i, [unit, suffix]] of SCALES.entries()) {
    const scaled = size / unit;
    const shown = scaled < 100 ? Math.round(scaled * 10) / 10 : Math.round(scaled);
    if (shown < 1_000 || i === SCALES.length - 1) {
      text = `${shown}${suffix}`;
      break;
    }
  }
  return `${sign}$${text}`;
}

/* ------------------------------------------------------------------ the names under the axis */

export type LabelBox = Readonly<{ x: number; width: number }>;

/**
 * Rows for the names under the axis, so that none covers another: each name, centred on its price and held inside
 * `[0, span]`, goes into the first row where it clears the one before it by `gap`. Returns each name's row and left edge,
 * in the order given.
 */
export function labelRows(boxes: readonly LabelBox[], span: number, gap = 6): { row: number; left: number }[] {
  const placed = boxes.map((box, index) => ({ index, left: Math.min(Math.max(0, box.x - box.width / 2), Math.max(0, span - box.width)), width: box.width }));
  const rights: number[] = [];
  const out: { row: number; left: number }[] = new Array(boxes.length);
  for (const box of [...placed].sort((a, b) => a.left - b.left)) {
    let row = rights.findIndex((right) => box.left >= right + gap);
    if (row < 0) row = rights.length;
    rights[row] = box.left + box.width;
    out[box.index] = { row, left: box.left };
  }
  return out;
}
