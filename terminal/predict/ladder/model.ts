import { LADDER_ASSETS, ladderRecordOf } from '../../../lib/predictions/pm-amm/ladder.ts';
import type { ShelfSummary } from '../../../lib/predictions/shelf/types.ts';
import { dateText } from '../../../city/lib/i18n/dict.ts';
import type { Lang } from '../../../city/lib/i18n/langs.ts';
import { dayOptions, marketHref, phaseOf } from '../model.ts';

/**
 * The day's ladder on the «Predictions» shelf, its pure part: the open ladder markets of the list gathered into one row
 * per coin — the coin, its end, and its thresholds from the lowest up, each with the pool's own chance of «Yes» — the
 * threshold nearest the price, and the way from a row to a long with a floor. No React, no network.
 *
 * A market is a ladder market when it is the terminal's own pm-AMM market and its question and its end read back
 * through the ladder's template: every coin the template writes gets its row. A market anyone else made with the same
 * words stays an ordinary card in the list, and a market past its end is not in a row.
 */

/** One threshold of a row: the market, its price as written, its value, and the chance of «Yes» from the pool's curve. */
export type LadderStep = Readonly<{
  provider: string;
  id: string;
  threshold: string;
  value: number;
  /** The pool's own price of «Yes», 0–1; null when the pool gave none. */
  chance: number | null;
  href: string;
}>;

/** One coin's row: its thresholds on one end, lowest first. */
export type LadderLine = Readonly<{
  asset: string;
  /** The end, ms since the epoch. */
  endsAt: number;
  steps: readonly LadderStep[];
}>;

/** The order of the coins: the template's own, then any other by its name. */
const ORDER: readonly string[] = Object.keys(LADDER_ASSETS);
const rank = (asset: string) => {
  const at = ORDER.indexOf(asset);
  return at === -1 ? ORDER.length : at;
};

/** The chance of «Yes» a row of the list carries — the pool's price, as the card reads it. */
const yesOf = (row: ShelfSummary): number | null => {
  const chance = row.summary.leading.find((o) => o.label === 'Yes')?.probability ?? null;
  return chance !== null && Number.isFinite(chance) ? chance : null;
};

/**
 * A row of the list as a ladder step, with its coin and end; null when it is not an open ladder market of the terminal's
 * own, or its end has passed.
 */
function stepOf(row: ShelfSummary, now: number): (LadderStep & { asset: string; endsAt: number }) | null {
  const { summary } = row;
  if (row.provider !== 'pm-amm' || summary.pool?.ryntra !== true) return null;
  if (phaseOf(summary) !== 'open' || !summary.endDate) return null;
  const endsAt = Date.parse(summary.endDate);
  if (!Number.isFinite(endsAt) || endsAt <= now) return null;
  const record = ladderRecordOf(summary.title, Math.floor(endsAt / 1000));
  if (!record) return null;
  const value = Number(record.ladder.threshold.replace(/[$,]/g, ''));
  if (!(value > 0)) return null;
  return { provider: row.provider, id: summary.id, threshold: record.ladder.threshold, value, chance: yesOf(row), href: marketHref(row.provider, summary.id), asset: record.ladder.asset, endsAt };
}

/**
 * The open ladder markets of the list at `now` (ms), one row per coin: the coin's soonest end still ahead, its thresholds
 * lowest first, one market per threshold. A coin's markets on a later end are not in its row — they stay in the list as
 * cards; a coin with no end ahead has no row, and its markets past their end stay in the list too.
 */
export function ladderLines(rows: readonly ShelfSummary[], now: number): LadderLine[] {
  const byCoin = new Map<string, (LadderStep & { asset: string; endsAt: number })[]>();
  for (const row of rows) {
    const step = stepOf(row, now);
    if (!step) continue;
    const held = byCoin.get(step.asset) ?? [];
    held.push(step);
    byCoin.set(step.asset, held);
  }
  const lines: LadderLine[] = [];
  for (const [asset, all] of byCoin) {
    const endsAt = Math.min(...all.map((step) => step.endsAt));
    const seen = new Set<number>();
    const steps = all
      .filter((step) => step.endsAt === endsAt)
      .sort((a, b) => a.value - b.value || a.id.localeCompare(b.id))
      .filter((step) => (seen.has(step.value) ? false : (seen.add(step.value), true)))
      .map(({ provider, id, threshold, value, chance, href }) => ({ provider, id, threshold, value, chance, href }));
    lines.push({ asset, endsAt, steps });
  }
  return lines.sort((a, b) => rank(a.asset) - rank(b.asset) || a.asset.localeCompare(b.asset));
}

/** The markets the ladder rows stand for, as `provider:id`: the list does not draw them again as cards. */
export function ladderKeys(lines: readonly LadderLine[]): ReadonlySet<string> {
  return new Set(lines.flatMap((line) => line.steps.map((step) => `${step.provider}:${step.id}`)));
}

/** The list without the markets the ladder rows already show. */
export function withoutLadder(rows: readonly ShelfSummary[], keys: ReadonlySet<string>): ShelfSummary[] {
  return keys.size === 0 ? [...rows] : rows.filter((row) => !keys.has(`${row.provider}:${row.summary.id}`));
}

/**
 * The threshold nearest the price, by its index in the row. With the price: the nearest by value. Without it: the one
 * whose chance stands nearest an even one — a threshold at the price is the one the pool prices at about half. Null when
 * neither is known.
 */
export function nearestStep(steps: readonly LadderStep[], price: number | null = null): number | null {
  let best: number | null = null;
  let distance = Infinity;
  steps.forEach((step, at) => {
    const away = price !== null && price > 0 ? Math.abs(step.value - price) : step.chance === null ? Infinity : Math.abs(step.chance - 0.5);
    if (away < distance) {
      best = at;
      distance = away;
    }
  });
  return best;
}

/** The perp with a floor for a coin of the ladder: its futures market, the long side, the floor on. */
export const floorHref = (asset: string): string => `/futures/${encodeURIComponent(asset)}?side=long&floor=1`;

/** A day, ms: an end further away than this says its date and counts its days. */
const DAY_MS = 86_400_000;

/** Time left to the end, as «7d 21h» more than a day away, then «5h 12m», «12m», «40s»; null once it has passed. */
export function leftText(endsAt: number, now: number, units: Readonly<{ d: string; h: string; m: string; s: string }>): string | null {
  const left = Math.floor((endsAt - now) / 1000);
  if (!(left > 0)) return null;
  if (endsAt - now > DAY_MS) {
    const d = Math.floor(left / 86_400);
    return `${d}${units.d} ${String(Math.floor((left % 86_400) / 3600)).padStart(2, '0')}${units.h}`;
  }
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  if (h > 0) return `${h}${units.h} ${String(m).padStart(2, '0')}${units.m}`;
  if (m > 0) return `${m}${units.m}`;
  return `${left}${units.s}`;
}

/** The end's hour as the row says it: «20:00» in UTC. */
export const endClock = (endsAt: number): string => {
  const at = new Date(endsAt);
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`;
};

/** The end as the row says it, in UTC: its hour, «20:00»; more than a day away its date too, «15 Dec, 20:00». */
export function endText(endsAt: number, now: number, lang: Lang): string {
  const clock = endClock(endsAt);
  if (!(endsAt - now > DAY_MS)) return clock;
  return `${dateText(endsAt, { ...dayOptions(endsAt, now), timeZone: 'UTC' }, lang)}, ${clock}`;
}

/**
 * A chance as the person reads it on an open market, whole percent: «62%»; never «0%» or «100%» — below one percent
 * «<1%», above ninety-nine «>99%». Null when the pool gave none.
 */
export function chanceText(chance: number | null): string | null {
  if (chance === null || !Number.isFinite(chance)) return null;
  if (chance < 0.01) return '<1%';
  if (chance > 0.99) return '>99%';
  return `${Math.min(99, Math.max(1, Math.round(chance * 100)))}%`;
}
