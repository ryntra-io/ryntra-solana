/**
 * The warm-up of the brief's deep reads: the pace Phoenix's limit allows, which markets a step reads, and the compact
 * form a market's read is kept in for every instance. Pure — `warm.server.ts` reads Phoenix and the store.
 *
 * **Phoenix's limit, measured.** Its public API counts every read of one address in one bucket, whatever the path —
 * candles, the book, the funding rates, the markets and their stats alike: about twenty reads at once, refilled at one
 * a second (sixty a minute). Past it the answer is 429 `{"error":"rate_limited"}` with `Retry-After: 2`. There is no
 * read of many markets' candles or books in one; the funding overview of every market names its rate in a unit that
 * differs from market to market, so the rates are read a market at a time, as before.
 *
 * **The pace.** A market costs three reads (5m candles, 1h candles, the book) every five minutes and a fourth (the
 * funding rates, a point an hour) every twenty. A step makes at most `STEP_READS` reads — the markets and their stats
 * and seven markets — one after another, `READ_GAP_MS` apart: under the refill while it runs, so it never spends the
 * twenty at once, and two fifths of a minute's sixty at most. Thirty markets every five minutes are about 21 reads a
 * minute; the other reads of the same deployment keep the rest and the whole burst.
 */

import { symbolKey } from "../phoenix/market-data.ts";
import type { RawDeep } from "./assemble.ts";

/** Phoenix's limit as measured from one address: reads at once, and reads a minute after them. */
export const PHOENIX_BURST = 20;
export const PHOENIX_READS_PER_MINUTE = 60;

/** The most reads one step makes, the markets and their stats among them: two fifths of a minute's refill. */
export const STEP_READS = 24;
/** From the start of one read to the start of the next: slower than Phoenix refills. */
export const READ_GAP_MS = 1_200;
/** The candles of 5m and 1h and the book. */
export const CORE_READS = 3;
/** The markets a step reads when none needs its funding: what `STEP_READS` leaves after the markets and their stats. */
export const CORE_PER_STEP = Math.floor((STEP_READS - 2) / CORE_READS);
/** A step's turn lasts as long as its reads are worth at this pace — a whole step's reads, the schedule's 45 s. */
export const STEP_TURN_MS = 45_000;
export const TURN_PER_READ_MS = STEP_TURN_MS / STEP_READS;
/** The schedule runs a step this often. */
export const STEP_PERIOD_MS = 60_000;

/** A market's candles and book are fresh this long; older, the next step reads them again. */
export const DEEP_TTL_MS = 5 * 60_000;
/** A deep read older than this is not used for a brief. */
export const DEEP_MAX_AGE_MS = 15 * 60_000;
/** The funding rates are a point an hour: read again this often. */
export const FUNDING_TTL_MS = 20 * 60_000;
/** A kept read of a market no longer among the deep ones is removed once this old. */
export const FORGET_MS = 3_600_000;

/** After a 429 the warm-up rests for Phoenix's `Retry-After`, within these; without the header, the fallback. */
export const REST_MIN_MS = 2_000;
export const REST_FALLBACK_MS = 5_000;
export const REST_MAX_MS = 120_000;

export function restAfter(retryAfterSeconds: number | null | undefined): number {
  if (retryAfterSeconds == null || !Number.isFinite(retryAfterSeconds)) return REST_FALLBACK_MS;
  return Math.min(REST_MAX_MS, Math.max(REST_MIN_MS, Math.ceil(retryAfterSeconds * 1000)));
}

/* ----------------------------------------------------------------- the state */

/** When a market was last read: its candles and book, its funding rates, and the last try of the first. 0 — never. */
export type WarmTimes = readonly [core: number, funding: number, tried: number];

/**
 * The warm-up's one shared record. `leaseUntil` — no other step starts before it; `restUntil` — Phoenix asked to slow
 * down until then; `steppedAt` — the last step of any kind; `scheduledAt` — the last step of the schedule.
 */
export type WarmState = Readonly<{
  version: number;
  leaseUntil: number;
  restUntil: number;
  steppedAt: number;
  scheduledAt: number;
  times: Readonly<Record<string, WarmTimes>>;
}>;

const time = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** The state as stored, read defensively; null for anything that is not one. */
export function stateFrom(raw: unknown): WarmState | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(record.version) || (record.version as number) < 0) return null;
  const times: Record<string, WarmTimes> = {};
  if (record.times && typeof record.times === "object") {
    for (const [key, value] of Object.entries(record.times as Record<string, unknown>)) {
      if (Array.isArray(value)) times[key] = [time(value[0]), time(value[1]), time(value[2])];
    }
  }
  return { version: record.version as number, leaseUntil: time(record.leaseUntil), restUntil: time(record.restUntil), steppedAt: time(record.steppedAt), scheduledAt: time(record.scheduledAt), times };
}

/** Whether a market's kept read can be used at `now`. */
export const usableAt = (times: WarmTimes | undefined, now: number): boolean => !!times && times[0] > 0 && now - times[0] <= DEEP_MAX_AGE_MS;

/* ------------------------------------------------------- which markets a step reads */

export type StepTask = Readonly<{ symbol: string; funding: boolean }>;

/**
 * The markets a step reads, in order, from `symbols` — the deep list, the busiest first. First those with no usable
 * read, in the list's order: what matters most comes first. Then those read more than `DEEP_TTL_MS` ago, the stalest
 * first. A market tried and failed within the last `DEEP_TTL_MS` waits its turn again. The funding rates are read with
 * a market when theirs are `FUNDING_TTL_MS` old — but not while fewer than `enough` markets are usable: until then
 * every read goes to candles and books, which a brief cannot be made without.
 */
export function stepQueue(symbols: readonly string[], times: Readonly<Record<string, WarmTimes>>, now: number, enough: number): StepTask[] {
  const missing: { symbol: string; funding: boolean }[] = [];
  const stale: { symbol: string; funding: boolean; core: number; index: number }[] = [];
  let usable = 0;
  symbols.forEach((symbol, index) => {
    const [core, funding, tried] = times[symbolKey(symbol)] ?? [0, 0, 0];
    const has = usableAt([core, funding, tried], now);
    if (has) usable += 1;
    if (now - Math.max(core, tried) < DEEP_TTL_MS) return;
    const task = { symbol, funding: funding === 0 || now - funding >= FUNDING_TTL_MS };
    if (has) stale.push({ ...task, core, index });
    else missing.push(task);
  });
  stale.sort((a, b) => a.core - b.core || a.index - b.index);
  const cold = usable < enough;
  return [...missing, ...stale].map(({ symbol, funding }) => ({ symbol, funding: funding && !cold }));
}

/* ------------------------------------------------- one market's read, kept compactly */

/** The fields of a candle the parser reads (`candlesFrom`), in the order they are kept. */
const BAR_FIELDS = ["time", "open", "high", "low", "close", "markOpen", "markHigh", "markLow", "markClose", "volume", "isFinal"] as const;

/** A row's `z` may be at most this long: a market's week of candles and a deep book are a third of it. */
export const ROW_MAX_CHARS = 96_000;
export const ROW_VERSION = 1;

/**
 * One market's read as the store keeps it: `at` — when its candles and book were read, `fundingAt` — when its funding
 * rates were (0 — none), and `z` — `Packed`, gzipped and in base64 by `warm.server.ts`.
 */
export type WarmRow = Readonly<{ v: number; symbol: string; at: number; fundingAt: number; z: string }>;

type Scalar = number | string | boolean | null;
type Columns = Scalar[][];

/** What `z` holds: the candles by column, the book as Phoenix sent it, the funding rates as pairs. */
export type Packed = Readonly<{
  m5?: Columns;
  h1?: Columns;
  book?: Readonly<{ slot: Scalar; bids: unknown[]; asks: unknown[] }>;
  funding?: [Scalar, Scalar][];
}>;

const scalar = (value: unknown): Scalar => (typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? value : null);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function packBars(raw: unknown): Columns | undefined {
  if (!isRecord(raw) || !Array.isArray(raw.bars)) return undefined;
  const bars = raw.bars.filter(isRecord);
  return BAR_FIELDS.map((field) => bars.map((bar) => scalar(bar[field])));
}

function unpackBars(columns: unknown): unknown {
  if (!Array.isArray(columns) || columns.length !== BAR_FIELDS.length || !columns.every(Array.isArray)) return undefined;
  const count = (columns[0] as unknown[]).length;
  const bars: Record<string, Scalar>[] = [];
  for (let row = 0; row < count; row += 1) {
    const bar: Record<string, Scalar> = {};
    BAR_FIELDS.forEach((field, column) => {
      const value = scalar((columns[column] as unknown[])[row]);
      if (value !== null) bar[field] = value;
    });
    bars.push(bar);
  }
  return { bars };
}

/** A market's answers cut to what the parsers read: nothing a figure is counted from is rounded or dropped. */
export function packDeep(raw: RawDeep): Packed {
  const book = isRecord(raw.book) ? { slot: scalar(raw.book.slot), bids: Array.isArray(raw.book.bids) ? raw.book.bids : [], asks: Array.isArray(raw.book.asks) ? raw.book.asks : [] } : undefined;
  const rates = isRecord(raw.funding) && Array.isArray(raw.funding.rates) ? raw.funding.rates.filter(isRecord).map((point): [Scalar, Scalar] => [scalar(point.timestamp), scalar(point.fundingRatePercentage)]) : undefined;
  const m5 = packBars(raw.candles5m);
  const h1 = packBars(raw.candles1h);
  return { ...(m5 ? { m5 } : {}), ...(h1 ? { h1 } : {}), ...(book ? { book } : {}), ...(rates ? { funding: rates } : {}) };
}

/** The answers again, in the shape Phoenix sends them, with the times they were read. */
export function unpackDeep(packed: unknown, at: number, fundingAt: number): RawDeep {
  const body = isRecord(packed) ? packed : {};
  const book = isRecord(body.book) && Array.isArray(body.book.bids) && Array.isArray(body.book.asks) ? { slot: scalar(body.book.slot), bids: body.book.bids, asks: body.book.asks } : undefined;
  const funding = Array.isArray(body.funding) && fundingAt > 0 ? { rates: body.funding.filter(Array.isArray).map((pair) => ({ timestamp: scalar(pair[0]), fundingRatePercentage: scalar(pair[1]) })) } : undefined;
  const candles5m = unpackBars(body.m5);
  const candles1h = unpackBars(body.h1);
  return {
    at,
    ...(funding ? { funding, fundingAt } : {}),
    ...(candles5m ? { candles5m } : {}),
    ...(candles1h ? { candles1h } : {}),
    ...(book ? { book } : {}),
  };
}

/** A stored row read defensively: its name, its times and its packed text; null for anything that is not one. */
export function rowFrom(raw: unknown): WarmRow | null {
  if (!isRecord(raw) || raw.v !== ROW_VERSION || typeof raw.symbol !== "string" || typeof raw.z !== "string") return null;
  const at = time(raw.at);
  return at > 0 ? { v: ROW_VERSION, symbol: raw.symbol, at, fundingAt: time(raw.fundingAt), z: raw.z } : null;
}
