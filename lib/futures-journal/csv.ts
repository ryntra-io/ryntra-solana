/**
 * The journal as a table to keep: one row per trade, the figures as plain numbers (a point for decimals, no thousands
 * separator) so any spreadsheet reads them, the person's note and labels beside. The heading is the screen's words; the
 * two moments are written in UTC (`…Z`), and their headings say so. A trade whose funding is not read back to its open
 * leaves its funding, its result and its return empty: a figure that is not final is not kept as one.
 *
 * Pure.
 */

import type { Trip } from "./trips.ts";

export type CsvHead = Readonly<{
  opened: string;
  closed: string;
  market: string;
  side: string;
  size: string;
  entry: string;
  exit: string;
  gross: string;
  fees: string;
  funding: string;
  net: string;
  returnPct: string;
  stop: string;
  note: string;
  labels: string;
}>;

export type CsvNotes = (trip: Trip) => Readonly<{ note: string; labels: readonly string[] }>;

/** A cell as a spreadsheet reads it: quoted when it holds a comma, a quote or a line break; a formula is never started. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(Number(value.toFixed(8))) : "";
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The trades, oldest first, as CSV text with a heading row. */
export function tripsCsv(trips: readonly Trip[], head: CsvHead, words: Readonly<{ long: string; short: string; stop: Readonly<Record<Trip["stop"], string>> }>, notes: CsvNotes): string {
  const rows: string[] = [[head.opened, head.closed, head.market, head.side, head.size, head.entry, head.exit, head.gross, head.fees, head.funding, head.net, head.returnPct, head.stop, head.note, head.labels].map(csvCell).join(",")];
  for (const trip of [...trips].sort((a, b) => a.openedAt - b.openedAt)) {
    const own = notes(trip);
    rows.push(
      [
        new Date(trip.openedAt).toISOString(),
        trip.closedAt === null ? null : new Date(trip.closedAt).toISOString(),
        trip.symbol,
        trip.side === "long" ? words.long : words.short,
        trip.peakUnits,
        trip.entryPriceUsd,
        trip.exitPriceUsd,
        trip.grossUsd,
        trip.feesUsd,
        trip.fundingPartial ? null : trip.fundingUsd,
        trip.fundingPartial ? null : trip.netUsd,
        trip.fundingPartial ? null : trip.returnPct,
        words.stop[trip.stop],
        own.note,
        own.labels.join(" "),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return `${rows.join("\r\n")}\r\n`;
}
