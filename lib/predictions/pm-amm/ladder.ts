/**
 * The day's ladder — Ryntra's daily pm-AMM markets around the live Phoenix price: «SOL above $X at 20:00 UTC on 6 Dec
 * 2026?» for a few thresholds X on one end, each opened at a fair chance.
 *
 * Pure. The rule of a ladder market is fixed before it exists without a code release: everything it says — the coin,
 * the threshold, the moment — is in its question and its end, and the rule, the source, the memo and the market's id
 * are derived from those two by one versioned template (`LADDER_VERSION`). So the record of a ladder market is
 * reconstructed from the chain alone (`ladderRecordOf`): the market's address is the hash of its question, its end and
 * its memo — a market at that address whose on-chain name and end are those exact words is the market of that exact
 * rule, and its creation's memo says the rule in full. A template, once a market was created by it, never changes: a new
 * wording is a new version with new ids, and the old version keeps reading the old markets.
 *
 * - Thresholds: the expected move to the end (σ√t, σ from Phoenix's hourly bars) sets the step — half of it, rounded to a
 *   readable price (1, 2, 2.5, 5 × 10ⁿ) — and the levels stand around the price on that step.
 * - Opening price: the chance the price ends above the threshold under a log-normal walk without drift,
 *   P = Φ((ln(S/K) − σ²t/2) / (σ√t)) — the very dynamics «price above K at T» pm-AMM is built for.
 */

import { sha256 } from "@noble/hashes/sha2.js";

import { MAX_INITIAL_PRICE_BPS, MAX_NAME_BYTES, MIN_INITIAL_PRICE_BPS } from "./constants.ts";
import { capitalPhi } from "./math.ts";
import { phoenixRule, phoenixSource } from "./phoenix-rule.ts";

/**
 * The template's version: part of every ladder market's id. Never edit a version a market was created by. Version 2
 * resolves on the mark price of the coin's Phoenix perpetual, which anyone can read without a key; version 1 (Pyth's
 * archive) created no market on mainnet and is neither written nor read.
 */
export const LADDER_VERSION = 2;

/** The coins of the ladder: Phoenix's main perpetuals, each by its Phoenix symbol. */
export const LADDER_ASSETS = {
  SOL: { symbol: "SOL" },
  BTC: { symbol: "BTC" },
  ETH: { symbol: "ETH" },
} as const;
export type LadderAsset = keyof typeof LADDER_ASSETS;
export const isLadderAsset = (value: unknown): value is LadderAsset => typeof value === "string" && Object.hasOwn(LADDER_ASSETS, value);

/** The ladder's hour of the day, UTC. */
export const LADDER_HOUR_UTC = 20;
/** Today's end is taken while at least this much time is left to it; otherwise tomorrow's. */
export const LADDER_MIN_HOURS = 3;
/** How many thresholds a coin gets. */
export const LADDER_LEVELS = 5;

/** The end of today's ladder, or tomorrow's when today's is too near: ISO-8601 UTC, whole hour. */
export function ladderEnd(nowMs: number, hour = LADDER_HOUR_UTC, minHours = LADDER_MIN_HOURS): string {
  const day = new Date(nowMs);
  let end = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour);
  if (end - nowMs < minHours * 3_600_000) end += 86_400_000;
  return new Date(end).toISOString().replace(".000Z", "Z");
}

/**
 * The end of a ladder on a chosen day: the ladder's hour UTC of that day, ISO-8601 UTC — null for a day that is not one
 * («YYYY-MM-DD»). Any day: the plan refuses only an end that has already passed.
 */
export function ladderEndOn(day: string, hour = LADDER_HOUR_UTC): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), hour));
  if (at.getUTCFullYear() !== Number(match[1]) || at.getUTCMonth() !== Number(match[2]) - 1 || at.getUTCDate() !== Number(match[3])) return null;
  return at.toISOString().replace(".000Z", "Z");
}

/* ------------------------------------------------------------------ volatility, steps and thresholds */

type Bar = Readonly<{ t: number; c: number }>;

/**
 * The standard deviation of hourly log returns over the last `hours` closed bars — σ per √hour. Null with fewer than a
 * day of bars, or with a price that is not one.
 */
export function hourlyVolatility(bars: readonly Bar[], nowMs: number, hours = 168): number | null {
  const closed = bars.filter((bar) => bar.t + 3_600_000 <= nowMs && bar.c > 0 && Number.isFinite(bar.c)).slice(-(hours + 1));
  if (closed.length < 25) return null;
  const returns: number[] = [];
  for (let i = 1; i < closed.length; i += 1) returns.push(Math.log(closed[i]!.c / closed[i - 1]!.c));
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (returns.length - 1);
  const sigma = Math.sqrt(variance);
  return sigma > 0 && Number.isFinite(sigma) ? sigma : null;
}

/** The readable step nearest (in ratio) to `raw`: 1, 2, 2.5 or 5 × 10ⁿ. */
export function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 0;
  const power = 10 ** Math.floor(Math.log10(raw));
  let best = power;
  for (const m of [1, 2, 2.5, 5, 10]) {
    const candidate = m * power;
    if (Math.abs(Math.log(candidate / raw)) < Math.abs(Math.log(best / raw))) best = candidate;
  }
  return best;
}

/** The decimals a price on this step is written with: none for whole dollars, otherwise at least the cents. */
export function stepDecimals(step: number): number {
  if (step >= 1 && Number.isInteger(step)) return 0;
  let decimals = 0;
  while (decimals < 8 && Math.abs(Math.round(step * 10 ** decimals) - step * 10 ** decimals) > 1e-9) decimals += 1;
  return Math.max(2, decimals);
}

/** The expected move of the price to the end, dollars: S·σ·√hours. */
export const expectedMove = (price: number, sigmaHour: number, hours: number): number => price * sigmaHour * Math.sqrt(Math.max(0, hours));

export type LadderLevels = Readonly<{ step: number; decimals: number; thresholds: readonly number[] }>;

/** `count` thresholds on a readable step around the price — half the expected move apart, the middle one nearest the price. */
export function ladderLevels(price: number, move: number, count = LADDER_LEVELS): LadderLevels | null {
  const step = niceStep(move / 2);
  if (!(price > 0) || !(step > 0)) return null;
  const decimals = stepDecimals(step);
  const center = Math.round(price / step);
  const half = Math.floor(count / 2);
  const thresholds: number[] = [];
  for (let k = -half; k < count - half; k += 1) {
    const value = Number(((center + k) * step).toFixed(decimals));
    if (value > 0) thresholds.push(value);
  }
  return { step, decimals, thresholds };
}

/** The chance the price ends above `threshold` after `hours`, log-normal without drift. */
export function fairChance(price: number, threshold: number, sigmaHour: number, hours: number): number | null {
  if (!(price > 0) || !(threshold > 0) || !(sigmaHour > 0) || !(hours > 0)) return null;
  const spread = sigmaHour * Math.sqrt(hours);
  return capitalPhi((Math.log(price / threshold) - (spread * spread) / 2) / spread);
}

/** A chance as the opening price the program takes: whole percents, 1…99 %. */
export function openingBpsOf(chance: number): number {
  const bps = Math.round((Number.isFinite(chance) ? chance : 0.5) * 100) * 100;
  return Math.min(MAX_INITIAL_PRICE_BPS, Math.max(MIN_INITIAL_PRICE_BPS, bps));
}

/* ------------------------------------------------------------------ the record of a ladder market */

/** A threshold as the question writes it: «$61», «$60.50», «$47,500». */
export function thresholdText(value: number, decimals: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const two = (n: number) => String(n).padStart(2, "0");

/** One ladder market as the pult asks for it: the coin, the threshold as written, the end. */
export type LadderSpec = Readonly<{ asset: LadderAsset; threshold: string; endsAt: string }>;

export type LadderRecord = Readonly<{
  marketId: bigint;
  question: string;
  endsAt: string;
  rule: string;
  source: string;
  openingBps: number;
  ladder: LadderSpec;
}>;

const THRESHOLD = /^\$(\d{1,3}(?:,\d{3})*)(?:\.(\d{2,8}))?$/;
const END = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):00:00Z$/;

/** A threshold as written, read back: its value and decimals — only when it is written the one way `thresholdText` writes it. */
export function readThreshold(text: string): Readonly<{ value: number; decimals: number }> | null {
  const match = THRESHOLD.exec(text);
  if (!match) return null;
  const decimals = match[2]?.length ?? 0;
  const value = Number(`${match[1]!.replace(/,/g, "")}${match[2] ? `.${match[2]}` : ""}`);
  if (!(value > 0) || !Number.isFinite(value) || thresholdText(value, decimals) !== text) return null;
  return { value, decimals };
}

/** A market's id from its words: the first six bytes of SHA-256 over the version, the question, the end and the memo. */
export function ladderMarketId(question: string, endsAt: string, memo: string): bigint {
  const digest = sha256(new TextEncoder().encode(`ryntra:ladder:${LADDER_VERSION}\n${question}\n${endsAt}\n${memo}`));
  let id = 0n;
  for (let i = 0; i < 6; i += 1) id = (id << 8n) | BigInt(digest[i]!);
  return id === 0n ? 1n : id;
}

/** The record of one ladder market — null when the spec is not one the template writes. */
export function ladderRecord(spec: LadderSpec, openingBps = 5_000): LadderRecord | null {
  if (!isLadderAsset(spec.asset)) return null;
  const end = END.exec(spec.endsAt);
  const threshold = readThreshold(spec.threshold);
  if (!end || !threshold) return null;
  const at = new Date(spec.endsAt);
  if (!Number.isFinite(at.getTime()) || at.toISOString().replace(".000Z", "Z") !== spec.endsAt) return null;
  const { symbol } = LADDER_ASSETS[spec.asset];
  const clock = `${two(at.getUTCHours())}:00`;
  const question = `${spec.asset} above ${spec.threshold} at ${clock} UTC on ${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}?`;
  if (new TextEncoder().encode(question).length > MAX_NAME_BYTES) return null;
  const ruleThreshold = threshold.decimals === 0 ? `${spec.threshold}.00` : spec.threshold;
  const rule = phoenixRule(symbol, at.getTime() / 1000, ruleThreshold);
  const source = phoenixSource(symbol);
  const memo = `Rule: ${rule} Source: ${source}`;
  return { marketId: ladderMarketId(question, spec.endsAt, memo), question, endsAt: spec.endsAt, rule, source, openingBps, ladder: { asset: spec.asset, threshold: spec.threshold, endsAt: spec.endsAt } };
}

const QUESTION = /^([A-Z]{2,5}) above (\$[\d,.]+) at (\d{2}):00 UTC on (\d{1,2}) ([A-Z][a-z]{2}) (\d{4})\?$/;

/**
 * The record of a ladder market read from the chain: its on-chain name and end, read back through the template — only
 * when the template writes exactly this name for exactly this end. The caller still checks the address and the creator.
 */
export function ladderRecordOf(name: string, endTs: number): LadderRecord | null {
  const match = QUESTION.exec(name);
  if (!match || !isLadderAsset(match[1])) return null;
  const endsAt = new Date(endTs * 1000).toISOString().replace(".000Z", "Z");
  const record = ladderRecord({ asset: match[1], threshold: match[2]!, endsAt });
  return record && record.question === name ? record : null;
}

/* ------------------------------------------------------------------ the plan */

export type LadderRow = Readonly<{ threshold: string; value: number; chance: number; openingBps: number; record: LadderRecord }>;

export type LadderCoin = Readonly<{
  asset: LadderAsset;
  /** Phoenix's mark price when the plan was made. */
  price: number;
  sigmaHour: number;
  endsAt: string;
  hours: number;
  /** The expected move to the end, dollars (one σ). */
  move: number;
  step: number;
  rows: readonly LadderRow[];
}>;

/** One coin's ladder from its price and its hourly σ; null when either is missing or the end has passed. */
export function ladderCoin(asset: LadderAsset, price: number, sigmaHour: number, endsAt: string, nowMs: number, count = LADDER_LEVELS): LadderCoin | null {
  const hours = (Date.parse(endsAt) - nowMs) / 3_600_000;
  if (!(hours > 0) || !(price > 0) || !(sigmaHour > 0)) return null;
  const move = expectedMove(price, sigmaHour, hours);
  const levels = ladderLevels(price, move, count);
  if (!levels) return null;
  const rows: LadderRow[] = [];
  for (const value of levels.thresholds) {
    const text = thresholdText(value, levels.decimals);
    const chance = fairChance(price, value, sigmaHour, hours);
    if (chance === null) continue;
    const openingBps = openingBpsOf(chance);
    const record = ladderRecord({ asset, threshold: text, endsAt }, openingBps);
    if (record) rows.push({ threshold: text, value, chance, openingBps, record });
  }
  return { asset, price, sigmaHour, endsAt, hours, move, step: levels.step, rows };
}
