/**
 * Which counter a request to «Ф'ючерси» is held to, apart from the door so a test can hold it. Every action
 * that takes the person further in — an open, a deposit, a key turned on, an account opened — shares the actions'
 * window. A Review built ahead while the person types has a window of its own, so it never takes an action's place.
 * The person's way out — a close, a cut, a TP/SL, a cancel, a withdrawal, «Stop» on the key and its SOL back — is held
 * to no counter at all. A status read counts as a read.
 *
 * A submit is read from its ticket, which the server sealed: a forged kind fails the seal and goes back to the actions.
 */

import type { RateLimitDecision } from "../http-control.ts";

import { readTicket, type Env } from "./collateral.ts";
import { NO_COUNTER } from "./collateral-routes.ts";
import { readDelegateTicket } from "./delegate.ts";
import { addsRisk, readOrderTicket } from "./orders.ts";

export type DoorLane = "action" | "ahead" | "exit" | "read";
export type LaneOf = (body: unknown, request: Request) => DoorLane;
export type Counter = (headers: Headers) => RateLimitDecision;

/** The window of the Reviews built ahead (at most one each 4 s from a page): as wide as the actions', and apart from it. */
export const AHEAD_WINDOW = Object.freeze({ namespace: "futures-ahead", principalLimit: 60, ipLimit: 60, provenIpCeiling: 300, windowMs: 60_000 });

/** The counter a lane is held to: the way out to none — it is never refused, and nothing it does is counted anywhere. */
export function countBy(lane: DoorLane, headers: Headers, counters: Readonly<Record<Exclude<DoorLane, "exit">, Counter>>): RateLimitDecision {
  return lane === "exit" ? NO_COUNTER : counters[lane](headers);
}

/** The orders that never add risk, by name: anything else — an open, or a kind no one knows — is an action. */
const EXIT_ORDERS: ReadonlySet<string> = new Set(["reduce", "protect", "cancel", "cancelAll", "cancelConditional"]);
const field = (body: unknown, name: string): unknown => (body && typeof body === "object" ? (body as Record<string, unknown>)[name] : undefined);

/** An order's Review: an exit by its kind (or a reduce-only scale ladder); an open built ahead (`?ahead=1`) in its own window. */
export const orderReviewLane: LaneOf = (body, request) => {
  const kind = field(body, "kind");
  if (typeof kind === "string" && EXIT_ORDERS.has(kind)) return "exit";
  if (kind === "scale" && field(body, "reduceOnly") === true) return "exit";
  if (kind === "open" && new URL(request.url).searchParams.get("ahead") === "1") return "ahead";
  return "action";
};

/** An order's relay: an exit when its sealed ticket is one. */
export const orderSubmitLane =
  (env: () => Env): LaneOf =>
  (body) => {
    const read = readOrderTicket(field(body, "ticket"), env());
    return read.ok && !addsRisk(read.ticket.kind, read.ticket.reduceOnly) ? "exit" : "action";
  };

/** A collateral Review: a withdrawal is the person's money going back. */
export const collateralReviewLane: LaneOf = (body) => (field(body, "action") === "withdraw" ? "exit" : "action");

export const collateralSubmitLane =
  (env: () => Env): LaneOf =>
  (body) => {
    const read = readTicket(field(body, "ticket"), env());
    return read.ok && read.ticket.action === "withdraw" ? "exit" : "action";
  };

/** The key: «Stop» and its SOL back are exits; its status is a read; turning it on is an action. */
export const delegateLane: LaneOf = (body) => {
  const action = field(body, "action");
  return action === "stop" || action === "sweep" ? "exit" : action === "status" ? "read" : "action";
};

export const delegateSubmitLane =
  (env: () => Env): LaneOf =>
  (body) => {
    const read = readDelegateTicket(field(body, "ticket"), env());
    return read.ok && (read.ticket.action === "stop" || read.ticket.action === "sweep") ? "exit" : "action";
  };
