/**
 * When DFlow's market makers answer equity orders — DFlow's «Tokenized Equities», «Equities Trading Hours»: «The RFQ
 * service handles equity orders when US equity markets are trading: from Sunday 20:00 ET to Friday 20:00 ET, except on
 * US market holidays. At all other times, orders route to AMMs.»
 *
 * Read here as trading days: a trading day is a weekday that is not a market holiday, and it runs from 20:00 New York
 * time of the evening before to 20:00 of the day itself — Monday's begins Sunday 20:00, Friday's ends Friday 20:00,
 * which are DFlow's own two bounds. A holiday therefore closes the window from 20:00 of the evening before to 20:00 of
 * the holiday. DFlow's page does not say where inside a holiday the line falls; where this reading is wrong by a few
 * hours it costs one unanswered ask or one ask not made, never a trade: outside the window the pools serve, and inside
 * it an order DFlow routes to pools is left to the pools' own lane.
 *
 * The holidays are the New York Stock Exchange's full-day closures (`lib/stocks/us-holidays.ts`, from the exchange's
 * «Holidays & Trading Hours», nyse.com/markets/hours-calendars); the years this lane leans on are written out below and
 * a test holds the two tables together. An early close (13:00) is not a holiday: the day is a trading day.
 *
 * Pure and client-safe: the route's choice reads it on the server, the shelf's quiet figure in the browser. It never
 * stops a person — it only says whether the market makers are asked first.
 */

import { NYSE_HOLIDAYS } from "../../../stocks/us-holidays.ts";

/** US market holidays of 2026 and 2027, New York dates — NYSE «Holidays & Trading Hours», read 2026-12-02. */
export const US_MARKET_HOLIDAYS_2026_2027: readonly Readonly<{ date: string; name: string }>[] = [
  { date: "2026-01-01", name: "New Year's Day" },
  { date: "2026-01-19", name: "Martin Luther King, Jr. Day" },
  { date: "2026-02-16", name: "Washington's Birthday" },
  { date: "2026-04-03", name: "Good Friday" },
  { date: "2026-05-25", name: "Memorial Day" },
  { date: "2026-06-19", name: "Juneteenth" },
  { date: "2026-07-03", name: "Independence Day (observed)" },
  { date: "2026-09-07", name: "Labor Day" },
  { date: "2026-11-26", name: "Thanksgiving Day" },
  { date: "2026-12-25", name: "Christmas Day" },
  { date: "2027-01-01", name: "New Year's Day" },
  { date: "2027-01-18", name: "Martin Luther King, Jr. Day" },
  { date: "2027-02-15", name: "Washington's Birthday" },
  { date: "2027-03-26", name: "Good Friday" },
  { date: "2027-05-31", name: "Memorial Day" },
  { date: "2027-06-18", name: "Juneteenth (observed)" },
  { date: "2027-07-05", name: "Independence Day (observed)" },
  { date: "2027-09-06", name: "Labor Day" },
  { date: "2027-11-25", name: "Thanksgiving Day" },
  { date: "2027-12-24", name: "Christmas Day (observed)" },
];

const HOLIDAYS: ReadonlySet<string> = new Set([...NYSE_HOLIDAYS, ...US_MARKET_HOLIDAYS_2026_2027.map((day) => day.date)]);

/** The hour of New York's evening a trading day begins and ends at. */
export const RFQ_DAY_TURNS_AT_HOUR = 20;

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

type NewYorkTime = Readonly<{ year: number; month: number; day: number; hour: number; minute: number }>;

function newYorkOf(ms: number): NewYorkTime {
  const parts = NEW_YORK.formatToParts(new Date(ms));
  const part = (type: string) => Number(parts.find((entry) => entry.type === type)?.value ?? "0");
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour"), minute: part("minute") };
}

const DAY_MS = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");

/** A calendar date moved by whole days, as its own year, month and day (UTC arithmetic over a date that has no zone). */
function shifted(date: Readonly<{ year: number; month: number; day: number }>, days: number): Readonly<{ year: number; month: number; day: number; weekday: number; key: string }> {
  const at = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth() + 1;
  const day = at.getUTCDate();
  return { year, month, day, weekday: at.getUTCDay(), key: `${year}-${pad(month)}-${pad(day)}` };
}

/** The trading day an instant belongs to: its New York date before 20:00, the next date from 20:00 on. */
export function tradingDayOf(ms: number): Readonly<{ key: string; weekday: number }> {
  const now = newYorkOf(ms);
  const day = shifted(now, now.hour >= RFQ_DAY_TURNS_AT_HOUR ? 1 : 0);
  return { key: day.key, weekday: day.weekday };
}

/** Whether a New York date is a trading day: a weekday that is not a market holiday. */
export function isTradingDay(day: Readonly<{ key: string; weekday: number }>): boolean {
  return day.weekday >= 1 && day.weekday <= 5 && !HOLIDAYS.has(day.key);
}

/** Whether DFlow's market makers answer equity orders at this instant. */
export function rfqOpenAt(ms: number): boolean {
  return Number.isFinite(ms) && isTradingDay(tradingDayOf(ms));
}

/** The instant New York's clock reads 20:00 on a date: 00:00 UTC of the next day in summer, 01:00 in winter. */
function eveningTurnOf(date: Readonly<{ year: number; month: number; day: number }>): number {
  const midnightUtc = Date.UTC(date.year, date.month - 1, date.day) + DAY_MS;
  for (const candidate of [midnightUtc, midnightUtc + 3_600_000]) {
    const there = newYorkOf(candidate);
    if (there.hour === RFQ_DAY_TURNS_AT_HOUR && there.minute === 0 && there.day === date.day) return candidate;
  }
  return midnightUtc;
}

export type RfqWindow = Readonly<{
  open: boolean;
  /** When the window next opens or closes; null when no turn stands within two weeks (never, with the tables above). */
  changesAt: number | null;
}>;

/** The window now and the instant it next turns — 20:00 New York time of the first evening that changes it. */
export function rfqWindowAt(ms: number): RfqWindow {
  const open = rfqOpenAt(ms);
  if (!Number.isFinite(ms)) return { open: false, changesAt: null };
  const today = newYorkOf(ms);
  for (let ahead = 0; ahead <= 14; ahead += 1) {
    const date = shifted(today, ahead);
    const turn = eveningTurnOf(date);
    if (turn <= ms) continue;
    /* Just after the turn the trading day is the next date's. */
    if (rfqOpenAt(turn + 60_000) !== open) return { open, changesAt: turn };
  }
  return { open, changesAt: null };
}
