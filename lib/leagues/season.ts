/**
 * Weekly UTC season windows for Ryntra Leagues.
 *
 * Every season runs Monday 00:00:00.000 UTC to next Monday 00:00:00.000 UTC
 * (Sunday 24:00 UTC). The canonical season id is the UTC Monday date
 * `YYYY-MM-DD`, which is unambiguous across year boundaries and sorts
 * chronologically.
 */

import type { SeasonStatus, SeasonWindow } from "./model.ts";

export const DAY_MS = 86_400_000;
export const WEEK_MS = 7 * DAY_MS;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Monday 00:00:00.000 UTC of the ISO week containing `atMs`. */
export function weekStartMs(atMs: number): number {
  const d = new Date(atMs);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  /* getUTCDay(): Sun=0, Mon=1, ..., Sat=6 → offset from Monday = (day + 6) % 7. */
  const sinceMonday = (new Date(midnight).getUTCDay() + 6) % 7;
  return midnight - sinceMonday * DAY_MS;
}

/** ISO week number (1–53) for a UTC timestamp. */
export function isoWeekNumber(atMs: number): number {
  const d = new Date(atMs);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const weekday = (new Date(day).getUTCDay() + 6) % 7; // Mon=0..Sun=6
  const thursday = new Date(day + (3 - weekday) * DAY_MS);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  return Math.floor((thursday.getTime() - yearStart) / WEEK_MS) + 1;
}

/** Format a UTC midnight timestamp as `YYYY-MM-DD`. */
export function utcDateKey(atMs: number): string {
  return new Date(atMs).toISOString().slice(0, 10);
}

/** Canonical season id (`YYYY-MM-DD` of UTC Monday) for any timestamp. */
export function seasonIdAt(atMs: number): string {
  return utcDateKey(weekStartMs(atMs));
}

/** Parse and validate a season id: must be a real calendar date that falls on a UTC Monday. */
export function parseSeasonId(id: string): number | null {
  const match = DATE_RE.exec(id.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 2024 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const ms = Date.UTC(year, month - 1, day);
  if (utcDateKey(ms) !== id.trim()) return null;
  if (new Date(ms).getUTCDay() !== 1) return null; // Must be Monday UTC
  return ms;
}

/** Build a `SeasonWindow` for a given season id (or current week if omitted). */
export function seasonWindow(seasonId: string | null | undefined, nowMs: number = Date.now()): SeasonWindow | null {
  const startMs = seasonId ? parseSeasonId(seasonId) : weekStartMs(nowMs);
  if (startMs === null) return null;
  const endMs = startMs + WEEK_MS;
  const status: SeasonStatus = nowMs >= endMs ? "closed" : "live";
  const remainingMs = status === "live" ? Math.max(0, endMs - nowMs) : 0;
  return {
    id: utcDateKey(startMs),
    startMs,
    endMs,
    weekNumber: isoWeekNumber(startMs),
    status,
    remainingMs,
  };
}

/** Step forward or backward by `deltaWeeks` seasons from a valid `seasonId`. */
export function stepSeasonId(seasonId: string, deltaWeeks: number): string | null {
  const startMs = parseSeasonId(seasonId);
  if (startMs === null || !Number.isInteger(deltaWeeks)) return null;
  return utcDateKey(startMs + deltaWeeks * WEEK_MS);
}

/** Recent seasons list (current live season first, followed by `pastCount` closed weeks). */
export function recentSeasons(nowMs: number = Date.now(), pastCount = 6): readonly SeasonWindow[] {
  const currentStart = weekStartMs(nowMs);
  const out: SeasonWindow[] = [];
  for (let i = 0; i <= pastCount; i += 1) {
    const startMs = currentStart - i * WEEK_MS;
    const w = seasonWindow(utcDateKey(startMs), nowMs);
    if (w) out.push(w);
  }
  return out;
}

/** Whether a timestamp (ms) falls strictly inside `[season.startMs, season.endMs)`. */
export function inSeasonMs(atMs: number, season: Pick<SeasonWindow, "startMs" | "endMs">): boolean {
  return atMs >= season.startMs && atMs < season.endMs;
}

/** Whether a timestamp (unix seconds) falls strictly inside `[season.startMs / 1000, season.endMs / 1000)`. */
export function inSeasonSec(atSec: number, season: Pick<SeasonWindow, "startMs" | "endMs">): boolean {
  const ms = atSec * 1_000;
  return ms >= season.startMs && ms < season.endMs;
}
