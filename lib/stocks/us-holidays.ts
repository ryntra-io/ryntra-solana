/**
 * Official New York Stock Exchange (NYSE / Nasdaq) US equities calendar: full holidays and 13:00 ET early closes
 * for 2025–2028.
 *
 * Pure and client-safe: used by Market's quick exchange-hours indicator (`exchangeOpen`) so US holidays and half-days
 * are never misreported as open regular sessions.
 */

/** Full NYSE market holidays (YYYY-MM-DD in America/New_York). */
export const NYSE_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2025
  "2025-01-01", // New Year's Day
  "2025-01-09", // National Day of Mourning (Jimmy Carter)
  "2025-01-20", // Martin Luther King, Jr. Day
  "2025-02-17", // Washington's Birthday
  "2025-04-18", // Good Friday
  "2025-05-26", // Memorial Day
  "2025-06-19", // Juneteenth
  "2025-07-04", // Independence Day
  "2025-09-01", // Labor Day
  "2025-11-27", // Thanksgiving Day
  "2025-12-25", // Christmas Day
  // 2026
  "2026-01-01", // New Year's Day
  "2026-01-19", // Martin Luther King, Jr. Day
  "2026-02-16", // Washington's Birthday
  "2026-04-03", // Good Friday
  "2026-05-25", // Memorial Day
  "2026-06-19", // Juneteenth
  "2026-07-03", // Independence Day (observed)
  "2026-09-07", // Labor Day
  "2026-11-26", // Thanksgiving Day
  "2026-12-25", // Christmas Day
  // 2027
  "2027-01-01", // New Year's Day
  "2027-01-18", // Martin Luther King, Jr. Day
  "2027-02-15", // Washington's Birthday
  "2027-03-26", // Good Friday
  "2027-05-31", // Memorial Day
  "2027-06-18", // Juneteenth (observed)
  "2027-07-05", // Independence Day (observed)
  "2027-09-06", // Labor Day
  "2027-11-25", // Thanksgiving Day
  "2027-12-24", // Christmas Day (observed)
  // 2028
  "2028-01-17", // Martin Luther King, Jr. Day
  "2028-02-21", // Washington's Birthday
  "2028-04-14", // Good Friday
  "2028-05-29", // Memorial Day
  "2028-06-19", // Juneteenth
  "2028-07-04", // Independence Day
  "2028-09-04", // Labor Day
  "2028-11-23", // Thanksgiving Day
  "2028-12-25", // Christmas Day
]);

/** Official NYSE 13:00 ET early-close sessions (YYYY-MM-DD in America/New_York). */
export const NYSE_EARLY_CLOSES: ReadonlySet<string> = new Set([
  // 2025
  "2025-07-03", // Day before Independence Day
  "2025-11-28", // Day after Thanksgiving
  "2025-12-24", // Christmas Eve
  // 2026
  "2026-11-27", // Day after Thanksgiving
  "2026-12-24", // Christmas Eve
  // 2027
  "2027-11-26", // Day after Thanksgiving
  // 2028
  "2028-07-03", // Day before Independence Day
  "2028-11-24", // Day after Thanksgiving
]);

const NY_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Regular NYSE trading session open right now, accounting for weekends, official US holidays, and 13:00 ET half-days. */
export function nyseRegularOpen(nowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const parts = NY_PARTS.formatToParts(new Date(nowMs));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = part("weekday");
  if (weekday === "Sat" || weekday === "Sun") return false;
  const dateKey = `${part("year")}-${part("month")}-${part("day")}`;
  if (NYSE_HOLIDAYS.has(dateKey)) return false;
  const minutes = Number(part("hour")) * 60 + Number(part("minute"));
  const closeMinutes = NYSE_EARLY_CLOSES.has(dateKey) ? 13 * 60 : 16 * 60;
  return minutes >= 9 * 60 + 30 && minutes < closeMinutes;
}
