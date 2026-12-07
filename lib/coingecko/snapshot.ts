/**
 * Hourly snapshots of funding and open interest by venue — the format, no network and no storage.
 *
 * CoinGecko gives the funding and open interest of now, not their history; Ryntra keeps its own from the first day.
 * Every hour the venue board (`readVenueBoard`) is cut to one compact table — every Phoenix perpetual, and the
 * perpetual on the same asset on each compared venue — and the tables stand in **a ring of 168 hours, one week**
 * (`snapshot.server.ts` keeps them in the Guard store: no table of their own, no migration):
 *
 *     { "v": 1, "hour": 496338, "at": 1796148180000, "source": "coingecko",
 *       "venues": ["phoenix", …], "periods": [1, …], "certain": [1, …], "assets": ["coin:bitcoin", …],
 *       "rows": [[venue, asset, "BTC", fundingPercent, rounded, openInterestUsd], …] }
 *
 * - **Only what a funding and open-interest chart draws.** A row is a venue and an asset by their place in the hour's
 *   own lists, the market's symbol, its funding for one period of the venue (as read — null is unknown, never zero),
 *   whether that funding is the venue answer's rounded figure (1) or full precision (0), and its open interest in USD
 *   to six significant digits. The venue's period and whether it is certain stand once an hour, not on every row.
 * - **A ring, so it never grows.** An hour's place is `hour mod 168` (`slotKey`): the hour replaces the one of a week
 *   before, and running an hour twice replaces itself. 168 rows, for good.
 * - **A ceiling an hour.** An hour is at most `MAX_HOUR_BYTES` (64 KB) of JSON — about 600 rows are 25–40 KB. Past
 *   it, whole assets are left out from the end (`fitHour`), the ones Phoenix holds least open interest in first, and
 *   the answer says how many. The whole ring is therefore at most 168 × 64 KB ≈ 10.5 MB, about 5 MB as it runs.
 */

import { annualFundingPercent, assetKey, FUNDING_VENUE_IDS, FUNDING_VENUES, perpetualsOn, type DerivativeTicker, type FundingVenue } from "./derivatives.ts";

export const SNAPSHOT_VERSION = 1;
export const HOUR_MS = 3_600_000;
/** The ring: a week of hours. */
export const HISTORY_HOURS = 7 * 24;
/** The most one hour's table may take, bytes of JSON. */
export const MAX_HOUR_BYTES = 64 * 1024;
export const HOUR_KEY_PREFIX = "hour:";

export type HourRow = readonly [venue: number, asset: number, symbol: string, fundingPercent: number | null, rounded: 0 | 1, openInterestUsd: number | null];

export type FundingHour = Readonly<{
  v: typeof SNAPSHOT_VERSION;
  /** The UTC hour, hours since the epoch. */
  hour: number;
  /** When the hour was collected, ms. */
  at: number;
  source: "coingecko";
  /** The venues of this hour, CoinGecko's ids; a row names one by its place. */
  venues: readonly string[];
  /** Each venue's funding period, hours. */
  periods: readonly (number | null)[];
  /** Whether each venue's period is the market's own (1) or the venue's default (0 — a year's figure is approximate). */
  certain: readonly (0 | 1)[];
  /** The assets of this hour (`assetKey`); a row names one by its place. Most open interest on Phoenix first. */
  assets: readonly string[];
  rows: readonly HourRow[];
}>;

/** The UTC hour a moment falls in, hours since the epoch. */
export function hourIndex(at: number): number {
  return Math.floor(at / HOUR_MS);
}

/** The UTC hour a moment falls in, ISO (`2026-12-01T18:00:00Z`). */
export function hourOf(at: number): string {
  return new Date(hourIndex(at) * HOUR_MS).toISOString().replace(".000Z", "Z");
}

/** An hour's place in the ring: the same key a week later. */
export function slotKey(hour: number): string {
  if (!Number.isSafeInteger(hour) || hour < 0) throw new Error("slotKey: an hour is a whole number of hours since the epoch");
  return `${HOUR_KEY_PREFIX}${String(hour % HISTORY_HOURS).padStart(3, "0")}`;
}

/** Whether `hour` stands in the ring that ends at `nowHour`. */
export function inRing(hour: number, nowHour: number): boolean {
  return hour <= nowHour && hour > nowHour - HISTORY_HOURS;
}

/** Six significant digits: a row keeps what the source said, not float noise. */
function trim(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Number(value.toPrecision(6));
}

/**
 * One hour's table from the venue board: every Phoenix perpetual, and for each of its assets the perpetual on every
 * compared venue (the one with the most open interest where a venue lists several). A venue given as null — not read,
 * or read too long ago to be this hour's — has no rows.
 */
export function snapshotHour(venues: Readonly<Record<FundingVenue, readonly DerivativeTicker[] | null>>, at: number): FundingHour {
  const all: DerivativeTicker[] = [];
  for (const venue of FUNDING_VENUE_IDS) all.push(...(venues[venue] ?? []));
  const held = new Map<string, number>();
  for (const ticker of venues.phoenix ?? []) {
    const key = assetKey(ticker);
    if (!key || ticker.contract !== "perpetual") continue;
    held.set(key, Math.max(held.get(key) ?? -1, ticker.openInterestUsd ?? -1));
  }
  const assets = [...held.keys()].sort((a, b) => held.get(b)! - held.get(a)! || (a < b ? -1 : a > b ? 1 : 0));
  const rows: HourRow[] = [];
  assets.forEach((asset, place) => {
    const across = perpetualsOn(asset, all);
    FUNDING_VENUE_IDS.forEach((venue, index) => {
      const ticker = across.get(venue);
      if (ticker) rows.push([index, place, ticker.symbol, ticker.fundingPercent, ticker.fundingPercent !== null && ticker.fundingStep !== null ? 1 : 0, trim(ticker.openInterestUsd)]);
    });
  });
  return {
    v: SNAPSHOT_VERSION,
    hour: hourIndex(at),
    at,
    source: "coingecko",
    venues: [...FUNDING_VENUE_IDS],
    periods: FUNDING_VENUE_IDS.map((venue) => FUNDING_VENUES[venue].periodHours),
    certain: FUNDING_VENUE_IDS.map((venue) => (FUNDING_VENUES[venue].periodCertain ? 1 : 0)),
    assets,
    rows,
  };
}

export function hourBytes(hour: FundingHour): number {
  return Buffer.byteLength(JSON.stringify(hour), "utf8");
}

/**
 * The hour inside the ceiling: whole assets leave from the end — the least open interest on Phoenix first — until
 * the table is at most `maxBytes`. Says how many assets left and what the table weighs.
 */
export function fitHour(hour: FundingHour, maxBytes: number = MAX_HOUR_BYTES): Readonly<{ hour: FundingHour; dropped: number; bytes: number }> {
  let fitted = hour;
  let bytes = hourBytes(fitted);
  while (bytes > maxBytes && fitted.assets.length > 0) {
    const keep = fitted.assets.length - 1;
    fitted = { ...fitted, assets: fitted.assets.slice(0, keep), rows: fitted.rows.filter((row) => row[1] < keep) };
    bytes = hourBytes(fitted);
  }
  return { hour: fitted, dropped: hour.assets.length - fitted.assets.length, bytes };
}

function isWhole(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** An hour as the store holds it, or null when the value is not one (another version, damaged). Rows that are not rows are left out. */
export function parseHour(value: unknown): FundingHour | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Partial<Record<keyof FundingHour, unknown>>;
  if (raw.v !== SNAPSHOT_VERSION || !isWhole(raw.hour) || !isWhole(raw.at)) return null;
  if (!Array.isArray(raw.venues) || !Array.isArray(raw.assets) || !Array.isArray(raw.rows)) return null;
  const venues = raw.venues.filter((venue): venue is string => typeof venue === "string");
  const assets = raw.assets.filter((asset): asset is string => typeof asset === "string");
  if (venues.length !== raw.venues.length || assets.length !== raw.assets.length) return null;
  const periods = Array.isArray(raw.periods) ? raw.periods : [];
  const certain = Array.isArray(raw.certain) ? raw.certain : [];
  const rows: HourRow[] = [];
  for (const row of raw.rows) {
    if (!Array.isArray(row) || !isWhole(row[0]) || row[0] >= venues.length || !isWhole(row[1]) || row[1] >= assets.length || typeof row[2] !== "string") continue;
    rows.push([row[0], row[1], row[2], numberOrNull(row[3]), row[4] === 1 ? 1 : 0, numberOrNull(row[5])]);
  }
  return {
    v: SNAPSHOT_VERSION,
    hour: raw.hour,
    at: raw.at,
    source: "coingecko",
    venues,
    periods: venues.map((_, index) => {
      const period = numberOrNull(periods[index]);
      return period !== null && period > 0 ? period : null;
    }),
    certain: venues.map((_, index) => (certain[index] === 1 ? 1 : 0)),
    assets,
    rows,
  };
}

/* ------------------------------------------------------------------ reading the ring */

export type FundingPoint = Readonly<{
  /** The start of the hour, ms. */
  at: number;
  /** Funding, per cent of the position for one period of the venue, positive — longs pay; null — unknown. */
  fundingPercent: number | null;
  /** The same, per cent a year; approximate where the series' `periodCertain` is false. */
  fundingAnnualPercent: number | null;
  /** True when the funding is a venue answer's rounded figure (three decimals of a per cent a period). */
  fundingRounded: boolean;
  openInterestUsd: number | null;
}>;

export type FundingSeries = Readonly<{
  /** CoinGecko's venue id (`phoenix`, `binance_futures`, …). */
  venue: string;
  symbol: string;
  /** The asset (`assetKey`: `coin:bitcoin`, `rwa:apple`). */
  asset: string;
  fundingPeriodHours: number | null;
  /** False — the period is the venue's default (Binance, Bybit, OKX): a year's figure is approximate. */
  periodCertain: boolean;
  /** One point an hour, oldest first; an hour not collected has no point. */
  points: readonly FundingPoint[];
}>;

/**
 * Every series of the ring that ends at `nowHour`, by asset: one per venue and symbol, points oldest first. Should
 * the same hour come twice, the later collection stands.
 */
export function fundingSeries(hours: readonly FundingHour[], nowHour: number): ReadonlyMap<string, readonly FundingSeries[]> {
  const latest = new Map<number, FundingHour>();
  for (const hour of hours) {
    if (!inRing(hour.hour, nowHour)) continue;
    const was = latest.get(hour.hour);
    if (!was || hour.at >= was.at) latest.set(hour.hour, hour);
  }
  type Open = { venue: string; symbol: string; asset: string; fundingPeriodHours: number | null; periodCertain: boolean; points: FundingPoint[] };
  const byAsset = new Map<string, Map<string, Open>>();
  for (const hour of [...latest.values()].sort((a, b) => a.hour - b.hour)) {
    for (const [venueAt, assetAt, symbol, fundingPercent, rounded, openInterestUsd] of hour.rows) {
      const venue = hour.venues[venueAt];
      const asset = hour.assets[assetAt];
      if (venue === undefined || asset === undefined) continue;
      const period = hour.periods[venueAt] ?? null;
      let ofAsset = byAsset.get(asset);
      if (!ofAsset) byAsset.set(asset, (ofAsset = new Map()));
      const key = `${venue}|${symbol}`;
      let series = ofAsset.get(key);
      if (!series) ofAsset.set(key, (series = { venue, symbol, asset, fundingPeriodHours: period, periodCertain: hour.certain[venueAt] === 1, points: [] }));
      /* The newest hour's period is the series' own. */
      series.fundingPeriodHours = period;
      series.periodCertain = hour.certain[venueAt] === 1;
      series.points.push({ at: hour.hour * HOUR_MS, fundingPercent, fundingAnnualPercent: annualFundingPercent(fundingPercent, period), fundingRounded: rounded === 1, openInterestUsd });
    }
  }
  const out = new Map<string, readonly FundingSeries[]>();
  for (const [asset, ofAsset] of byAsset) out.set(asset, [...ofAsset.values()]);
  return out;
}
