/**
 * The money autopilot, as the drive hears it: one plan's record (`../../pilot/book.server.ts` `PilotEntry`)
 * in, the move worth telling out. Pure.
 *
 * The autopilot's trading part is a mandate in the agent's book, and its two loud moves are that mandate's own: when
 * it holds the buys — the market fell, the trade outgrew its share — the mandate is paused with that very reason, and
 * when her stop ends the plan the mandate stops; the drive tells both from the book already («Your agent paused · SOL
 * fell sharply», `../watch.ts` `stateEvent`). Telling them here too would be the same news twice. What the book never
 * says is the pause **lifted** — «go»: that one is told from here, once, by its moment.
 *
 * A drift of the shares is the plan's own page to show, not a message.
 */

import type { PilotEntry } from "../../pilot/book.server.ts";
import { FRESH_MS } from "../events.ts";
import type { BotEvent } from "./event.ts";

export type PilotSeen = Pick<PilotEntry, "cluster" | "owner" | "events">;

export function pilotEvents(entry: PilotSeen, now: number): readonly BotEvent[] {
  return entry.events.flatMap((event) => (event.what === "go" && event.at >= now - FRESH_MS && event.at <= now ? [{ bot: "pilot" as const, what: "go", owner: entry.owner, cluster: entry.cluster, ref: entry.owner, at: event.at }] : []));
}
