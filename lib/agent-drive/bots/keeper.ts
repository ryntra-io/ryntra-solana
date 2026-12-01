/**
 * The keeper of a pool, as the drive hears it. The care's book (`agentCare`) keeps three kinds of rows, each
 * with its own journal of what the agent did; one record in, the moves worth telling out. Pure.
 *
 * - the care of a pool position (`../../care/service.server.ts` `CareEntry`, rows `c:`) and of a DLMM Pro position
 *   (`../../earn-pro/care.ts` `ProCareEntry`, rows `p:`): **moved the range** back around the price, **took the money
 *   out** at her stop;
 * - the keeper of a stock pool (`../../care/stock-keeper-book.ts` `KeeperEntry`, rows `k:`): **moved the range** —
 *   narrow while the exchange is open, wide while it is closed — and **took the money out** of the way;
 * - all three: **a move did not go** — told at the first refusal of a run, never at each try (the care comes back
 *   every few minutes and would say so every time).
 *
 * Fees collected or put back are not told at once — they are a line of the day's report (`keeperDay`).
 */

import type { CareEvent } from "../../care/decide.ts";
import type { CareEntry } from "../../care/service.server.ts";
import type { KeeperEntry, KeeperEvent } from "../../care/stock-keeper-book.ts";
import type { ProCareEntry } from "../../earn-pro/care.ts";
import { FRESH_MS } from "../events.ts";
import type { BotEvent, BotWhy } from "./event.ts";

export type CareSeen = Pick<CareEntry, "key" | "events"> & Readonly<{ care: Readonly<{ cluster: CareEntry["care"]["cluster"]; owner: string; pool: Pick<CareEntry["care"]["pool"], "address"> }> }>;
export type ProCareSeen = Pick<ProCareEntry, "key" | "network" | "owner" | "pool" | "events">;
export type StockKeeperSeen = Pick<KeeperEntry, "key" | "network" | "owner" | "pool" | "events">;

type Journal = readonly Readonly<{ at: number; kind: CareEvent["kind"] | KeeperEvent["kind"]; signature: string | null }>[];
type Base = Pick<BotEvent, "owner" | "cluster" | "ref" | "pool">;

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/u;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const MOVES: Partial<Record<Journal[number]["kind"], Readonly<{ what: "moved" | "out"; why: BotWhy }>>> = {
  rebalance: { what: "moved", why: "price" },
  narrow: { what: "moved", why: "narrow" },
  wide: { what: "moved", why: "wide" },
  exit: { what: "out", why: "stop" },
  pull: { what: "out", why: "aside" },
};

function journalEvents(base: Base, journal: Journal, now: number): readonly BotEvent[] {
  const fresh = (at: number) => at >= now - FRESH_MS && at <= now;
  const events: BotEvent[] = [];
  journal.forEach((entry, index) => {
    if (!fresh(entry.at)) return;
    const signature = typeof entry.signature === "string" && SIGNATURE.test(entry.signature) ? entry.signature : null;
    const move = MOVES[entry.kind];
    if (move) events.push({ bot: "keeper", ...base, what: move.what, why: move.why, at: entry.at, signature });
    /* The first refusal of a run: the one before it, if any, was a move that went. A refusal has no transaction to stand on. */
    else if (entry.kind === "refused" && journal[index - 1]?.kind !== "refused") events.push({ bot: "keeper", ...base, what: "refused", at: entry.at });
  });
  return events;
}

const poolOf = (address: string): Pick<BotEvent, "pool"> => (BASE58.test(address) ? { pool: address } : {});

export const careEvents = (entry: CareSeen, now: number): readonly BotEvent[] =>
  journalEvents({ owner: entry.care.owner, cluster: entry.care.cluster, ref: entry.key, ...poolOf(entry.care.pool.address) }, entry.events, now);

export const proCareEvents = (entry: ProCareSeen, now: number): readonly BotEvent[] => journalEvents({ owner: entry.owner, cluster: entry.network, ref: entry.key, ...poolOf(entry.pool) }, entry.events, now);

export const stockKeeperEvents = (entry: StockKeeperSeen, now: number): readonly BotEvent[] => journalEvents({ owner: entry.owner, cluster: entry.network, ref: entry.key, ...poolOf(entry.pool) }, entry.events, now);

/** What a keeper did in a span, for the day's report: the range moved, the money taken out, the fees collected or put back. */
export function keeperDay(journal: Journal, since: number, until: number): Readonly<{ moves: number; outs: number; fees: number }> {
  const day = journal.filter((entry) => entry.at >= since && entry.at <= until);
  const count = (...kinds: Journal[number]["kind"][]) => day.filter((entry) => kinds.includes(entry.kind)).length;
  return { moves: count("rebalance", "narrow", "wide"), outs: count("exit", "pull"), fees: count("claim", "reinvest") };
}
