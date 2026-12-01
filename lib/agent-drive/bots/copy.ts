/**
 * The copy with money, as the drive hears it: one record of a copy (`../../wallet-watch/copy-money.ts`) and
 * the record of its own stop (`../../wallet-watch/copy-stop.ts`) in, the moves worth telling out. Pure.
 *
 * - **bought**, **sold** — an order of the copy that landed after the leader's trade, by its signature;
 * - **her stop sold a coin** — from the stop's own record (`sold[]`: what the coins had cost her, what came back); a
 *   stop's order in the copy's row is told from there only when the stop's record was not read, so one sale is one note;
 * - **her stop cannot sell a coin** — once, when its tries in a row reach `COPY_STOP_TELL_AT`;
 * - **a coin's price has not read** for `COPY_STOP_BLIND_MS` while her stop stands over it — once for that stretch;
 * - **stopped** — the copy's end, once.
 *
 * A miss, a refusal or a failed order of the copy is not told: the copy's page says them, and a busy leader would make
 * a message a minute.
 */

import type { CopyMoneyRow } from "../../wallet-watch/copy-money.ts";
import { COPY_STOP_BLIND_MS, COPY_STOP_TELL_AT, isStopOrder, type CopyStopRecord } from "../../wallet-watch/copy-stop.ts";
import { FRESH_MS } from "../events.ts";
import type { BotEvent } from "./event.ts";

export type CopySeen = Pick<CopyMoneyRow, "cluster" | "owner" | "mandate" | "status" | "orders" | "updatedAt">;
/** The copy's stop: its record; null — the copy has none; undefined — not read this time. */
export type CopyStopSeen = Pick<CopyStopRecord, "sold" | "tries" | "blind"> | null | undefined;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/u;
const DIGITS = /^\d{1,30}$/u;
const raw = (value: string | null | undefined): string | null => (typeof value === "string" && DIGITS.test(value) ? value : null);
const signed = (value: string | null | undefined): string | null => (typeof value === "string" && SIGNATURE.test(value) ? value : null);

export function copyEvents(row: CopySeen, stop: CopyStopSeen, now: number): readonly BotEvent[] {
  const base = { bot: "copy" as const, owner: row.owner, cluster: row.cluster, ref: row.mandate.policy };
  const fresh = (at: number) => at >= now - FRESH_MS && at <= now;
  const coin = (mint: string) => ({ mint, symbol: null });
  const events: BotEvent[] = [];
  for (const order of row.orders) {
    const signature = signed(order.signature);
    if (order.status !== "ok" || !signature || !fresh(order.at)) continue;
    if (order.side === "buy") events.push({ ...base, what: "bought", at: order.at, signature, coin: coin(order.mint), spentRaw: order.amountRaw });
    else if (!isStopOrder(order)) events.push({ ...base, what: "sold", at: order.at, signature, coin: coin(order.mint), gotRaw: raw(order.receivedRaw) });
    /* Her stop's sale is its record's to tell, with what the coins had cost; not read — said here, without the cost. */
    else if (!stop) events.push({ ...base, what: "stop_sold", at: order.at, signature, coin: coin(order.mint), gotRaw: raw(order.receivedRaw), costRaw: null });
  }
  if (stop) {
    for (const sale of stop.sold) {
      if (!fresh(sale.at)) continue;
      events.push({ ...base, what: "stop_sold", at: sale.at, signature: signed(sale.signature), coin: coin(sale.mint), gotRaw: raw(sale.gotRaw), costRaw: raw(sale.costRaw) });
    }
    if (row.status === "working") {
      for (const [mint, tried] of Object.entries(stop.tries)) {
        /* Once for the coin: a stop's sale that lands puts the coin out for good, so a second run of tries never comes. */
        if (tried.n >= COPY_STOP_TELL_AT && fresh(tried.at)) events.push({ ...base, what: "stop_stuck", at: tried.at, mark: mint, coin: coin(mint) });
      }
      for (const [mint, since] of Object.entries(stop.blind)) {
        const at = since + COPY_STOP_BLIND_MS;
        /* Once for the stretch: a price that reads again clears the mark, and the next stretch has its own start. */
        if (fresh(at)) events.push({ ...base, what: "stop_blind", at, mark: `${mint}:${since}`, coin: coin(mint), minutes: Math.round(COPY_STOP_BLIND_MS / 60_000) });
      }
    }
  }
  const ended = Date.parse(row.updatedAt);
  if (row.status === "stopped" && Number.isFinite(ended) && fresh(ended)) events.push({ ...base, what: "stopped", at: ended, mark: "end" });
  return events;
}

/** What the copy did in a span, for the day's report: its buys and its sales that landed — her stop's among them. */
export function copyDay(row: Pick<CopyMoneyRow, "orders">, since: number, until: number): Readonly<{ buys: number; sells: number }> {
  const done = row.orders.filter((order) => order.status === "ok" && order.at >= since && order.at <= until);
  return { buys: done.filter((order) => order.side === "buy").length, sells: done.filter((order) => order.side === "sell").length };
}
