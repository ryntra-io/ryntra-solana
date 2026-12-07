import type { BriefBar, Level, PlanDraft } from '../../../lib/futures-brief/types.ts';

/**
 * A plan on its price, as a still picture: the market's last hours by the hour, the entry zone as a band, the stop and
 * the target as lines, the levels the plan stands on, and — at the plot's edge — the price scale of the plan itself: the
 * target, the entry zone, the stop and the price now, each named at its own height. Geometry only, in the picture's own
 * units (0 … 100 across, 0 … `CHART_TALL` down): the component draws it. Pure.
 */

export const CHART_TALL = 100;
/** The room kept above the highest and under the lowest price, of the span. */
const ROOM = 0.08;

export type ChartLine = Readonly<{ kind: 'stop' | 'target' | 'level'; price: number; y: number }>;

export type PlanPicture = Readonly<{
  /** The closes as one line: «x,y x,y …». */
  path: string;
  /** Each hour's range as a thin bar: where it stands across, its top and bottom, and whether it closed up. */
  bars: readonly Readonly<{ x: number; top: number; bottom: number; up: boolean }>[];
  zone: Readonly<{ top: number; bottom: number }>;
  lines: readonly ChartLine[];
  /** The last close, where it stands down. */
  last: Readonly<{ y: number; price: number }>;
}>;

/** The picture of a plan over its bars; null without two bars to draw a line through. */
export function pictureOf(bars: readonly BriefBar[], plan: Pick<PlanDraft, 'entry' | 'stop' | 'target'>, levels: readonly Pick<Level, 'price'>[]): PlanPicture | null {
  const shown = bars.filter((bar) => [bar.o, bar.h, bar.l, bar.c].every((n) => Number.isFinite(n) && n > 0));
  if (shown.length < 2) return null;
  const marks = [plan.entry.low, plan.entry.high, plan.stop, plan.target];
  let low = Math.min(...shown.map((bar) => bar.l), ...marks);
  let high = Math.max(...shown.map((bar) => bar.h), ...marks);
  if (!(high > low)) {
    high = low * 1.01;
    low = low * 0.99;
  }
  const room = (high - low) * ROOM;
  low -= room;
  high += room;
  const y = (price: number) => Number((((high - price) / (high - low)) * CHART_TALL).toFixed(3));
  const step = 100 / shown.length;
  const x = (i: number) => Number((step * (i + 0.5)).toFixed(3));
  const path = shown.map((bar, i) => `${x(i)},${y(bar.c)}`).join(' ');
  const inView = (price: number) => price > low && price < high;
  const own = new Set([plan.stop, plan.target, plan.entry.low, plan.entry.high].map((p) => p.toPrecision(10)));
  const levelLines: ChartLine[] = levels
    .map((level) => level.price.value)
    .filter((price) => inView(price) && !own.has(price.toPrecision(10)))
    .map((price) => ({ kind: 'level' as const, price, y: y(price) }));
  const last = shown[shown.length - 1]!;
  return {
    path,
    bars: shown.map((bar, i) => ({ x: x(i), top: y(bar.h), bottom: y(bar.l), up: bar.c >= bar.o })),
    zone: { top: y(plan.entry.high), bottom: y(plan.entry.low) },
    lines: [{ kind: 'stop', price: plan.stop, y: y(plan.stop) }, { kind: 'target', price: plan.target, y: y(plan.target) }, ...levelLines],
    last: { y: y(last.c), price: last.c },
  };
}

/** A name at the plot's edge: what it marks, its price (the zone has two and shows none), where the mark is and where the name stands. */
export type ChartLabel = Readonly<{ kind: 'target' | 'zone' | 'stop' | 'now'; price: number | null; y: number; at: number }>;

/**
 * The least room between two names and the nearest a name stands to the frame's top or bottom, in the picture's units:
 * a name is two short lines — what it is, and its price under it — on a picture 160 to 180 px tall.
 */
export const LABEL_GAP = 17;
const LABEL_EDGE = 9;

/**
 * The names at the plot's edge, top to bottom: each at its mark's height, moved apart just enough to be read when two
 * marks stand close (a stop beside its zone) and kept inside the frame.
 */
export function labelsOf(picture: PlanPicture): readonly ChartLabel[] {
  const stop = picture.lines.find((line) => line.kind === 'stop');
  const target = picture.lines.find((line) => line.kind === 'target');
  const marks: { kind: ChartLabel['kind']; price: number | null; y: number }[] = [
    ...(target ? [{ kind: 'target' as const, price: target.price, y: target.y }] : []),
    { kind: 'zone' as const, price: null, y: (picture.zone.top + picture.zone.bottom) / 2 },
    ...(stop ? [{ kind: 'stop' as const, price: stop.price, y: stop.y }] : []),
    { kind: 'now' as const, price: picture.last.price, y: picture.last.y },
  ].sort((a, b) => a.y - b.y);
  const at = marks.map((mark) => mark.y);
  const low = LABEL_EDGE;
  const high = CHART_TALL - LABEL_EDGE;
  for (let i = 0; i < at.length; i += 1) at[i] = Math.max(at[i]!, i === 0 ? low : at[i - 1]! + LABEL_GAP);
  for (let i = at.length - 1; i >= 0; i -= 1) at[i] = Math.min(at[i]!, i === at.length - 1 ? high : at[i + 1]! - LABEL_GAP);
  return marks.map((mark, i) => ({ ...mark, at: Number(at[i]!.toFixed(3)) }));
}
