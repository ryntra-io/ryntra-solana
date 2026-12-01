/**
 * «Grid Auto», as the drive hears it: one grid's record (`../../grid-auto/service.server.ts` `GridEntry`) in,
 * the moves worth telling out. Pure.
 *
 * - **a level filled** — the agent collected what an order of the grid sold or bought (`collected`, or a collect the
 *   round before left in flight and this one saw landed); one note for one round of the agent, however many orders it
 *   collected in it — the grid's round comes every few minutes, never a message a minute;
 * - **her stop under the band** — the price went under it and the agent took every order off (`halted`): told once, with
 *   what it did not do — it sold nothing, the coin waits in her account;
 * - **stopped** — her stop landed: no rule of the grid stands; **its term is over** — a grid approved with an end date.
 *   Each once for the grid (`createdAt` — a vault's index may serve another grid later).
 *
 * An order placed, a refusal and an unread round are not told: placing follows every fill, and the grid's page says the
 * rest.
 */

import type { GridEntry } from "../../grid-auto/service.server.ts";
import { FRESH_MS } from "../events.ts";
import type { BotEvent } from "./event.ts";

export type GridSeen = Pick<GridEntry, "key" | "status" | "events" | "createdAt" | "updatedAt"> & Readonly<{ grid: Pick<GridEntry["grid"], "cluster" | "owner" | "pool"> }>;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/u;

/** A level's proceeds collected: the round's own collect, or one in flight seen landed (a place that landed names its side). */
const isFill = (event: GridEntry["events"][number]): boolean => event.did === "collected" || (event.did === "landed" && event.side === null);

export function gridEvents(entry: GridSeen, now: number): readonly BotEvent[] {
  const base = { bot: "grid" as const, owner: entry.grid.owner, cluster: entry.grid.cluster, ref: entry.key, coin: { mint: entry.grid.pool.mintX, symbol: null } };
  const fresh = (at: number) => at >= now - FRESH_MS && at <= now;
  const events: BotEvent[] = [];
  const rounds = new Set<number>();
  /* Once her stop began taking the orders off, a collect that lands is the stop's own — never «a level filled». */
  const stopFrom = Math.min(...entry.events.filter((event) => event.did === "cancelled" || event.did === "halted").map((event) => event.at), Number.POSITIVE_INFINITY);
  for (const event of entry.events) {
    if (!isFill(event) || !fresh(event.at) || rounds.has(event.at) || event.at >= stopFrom) continue;
    rounds.add(event.at);
    const signature = entry.events.find((one) => one.at === event.at && isFill(one) && typeof one.signature === "string" && SIGNATURE.test(one.signature))?.signature ?? null;
    events.push({ ...base, what: "filled", at: event.at, signature });
  }
  /* Her stop under the band: the round that ended the grid says so once — its moment is the event's own. */
  const halted = entry.events.find((event) => event.did === "halted" && fresh(event.at));
  if (halted) events.push({ ...base, what: "halted", at: halted.at, mark: `halted:${entry.createdAt}` });
  if ((entry.status === "stopped" || entry.status === "expired") && fresh(entry.updatedAt)) {
    events.push({ ...base, what: entry.status === "stopped" ? "stopped" : "ended", at: entry.updatedAt, mark: String(entry.createdAt) });
  }
  return events;
}

/** The rounds in a span in which the grid collected a filled level, for the day's report. */
export function gridDay(entry: Pick<GridEntry, "events">, since: number, until: number): number {
  return new Set(entry.events.filter((event) => isFill(event) && event.at >= since && event.at <= until).map((event) => event.at)).size;
}
