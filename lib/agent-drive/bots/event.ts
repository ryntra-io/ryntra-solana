/**
 * A bot's move as the drive tells it. Until now the drive saw only the agent's mandate book: a person heard
 * nothing of her copy with money, her «Grid Auto», her pool keeper or her money autopilot. A `BotEvent` is one move of
 * one of those bots, read from the bot's own record (`./copy.ts`, `./grid.ts`, `./keeper.ts`, `./pilot.ts`) — never a
 * new record, never a cursor: every move carries its own moment, is told only while it is fresh (`FRESH_MS`) and once
 * by its identity (`botIdentity`, claimed in the engine's triggers like every drive note).
 *
 * The agent's own event (`../events.ts` `DriveEvent`) is left as it is: it names a mandate and a coin, a bot's move
 * names neither always. A bot's note still starts with the drive's trigger, so the delivery carries it the same way
 * (`../note.ts` `isDriveNote`) — its line, the line under it and one button to the bot's own page; «Pause buying» and
 * «Stop and withdraw» stand only under a mandate's note (`driveKindOf` reads no mandate's kind from a bot's identity).
 *
 * Her switches are the drive's four (`../settings.ts`) — no new one, nothing to migrate (`botTopic`): what a bot bought
 * or moved is under «Bought», what it sold, took out or could not sell under «Sold», a move it could not make and a
 * pause lifted under «Paused», its end under «Stopped».
 *
 * Pure: the shape, the identity, the switch and the page.
 */

import { z } from "zod";

import { DRIVE_TRIGGER, type DriveKind } from "../events.ts";

export const BOTS = ["copy", "grid", "keeper", "pilot"] as const;
export type Bot = (typeof BOTS)[number];

/** What each bot's move is told under, of her four switches. Every move a bot may tell is a key here — nothing else is told. */
const TOPICS = {
  /* The copy with money: its buy and its sale after the leader's, her own stop's sale and its two troubles, its end. */
  "copy:bought": "bought",
  "copy:sold": "sold",
  "copy:stop_sold": "sold",
  "copy:stop_stuck": "sold",
  "copy:stop_blind": "sold",
  "copy:stopped": "stopped",
  /* The grid: a level that filled, her stop, its term over. */
  "grid:filled": "sold",
  "grid:stopped": "stopped",
  "grid:ended": "stopped",
  /* Her stop under the band ended the grid's round: every order is off, nothing sold (`../../grid-auto/cycle.ts`). */
  "grid:halted": "stopped",
  /* The keeper of a pool: the range moved, the money taken out, a move that did not go. */
  "keeper:moved": "bought",
  "keeper:out": "sold",
  "keeper:refused": "paused",
  /* The money autopilot: its own pause lifted — the pause itself and its end are its mandate's notes already. */
  "pilot:go": "paused",
} as const satisfies Readonly<Record<`${Bot}:${string}`, DriveKind>>;

export type BotMove = keyof typeof TOPICS;
export const BOT_MOVES = Object.keys(TOPICS) as readonly BotMove[];

/** Why a keeper moved or took out: the price left her range, her stop under the price, the exchange's hours. */
export const BOT_WHYS = ["price", "stop", "narrow", "wide", "aside"] as const;
export type BotWhy = (typeof BOT_WHYS)[number];

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u);
const Signature = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/u);
const Raw = z.string().regex(/^\d{1,30}$/u);
const Ticker = z.string().regex(/^[A-Za-z0-9]{1,10}$/u);

export const BotEventSchema = z
  .object({
    bot: z.enum(BOTS),
    what: z.string().min(1).max(24),
    owner: Base58,
    cluster: z.enum(["devnet", "mainnet"]),
    /** The bot's own record: the copy's policy, the grid's or the keeper's key, the autopilot's owner. */
    ref: z.string().min(1).max(160),
    at: z.number().int().nonnegative(),
    /** The transaction of the move, when it has one: its identity. */
    signature: Signature.nullable().optional(),
    /** A notice told once whatever its moment — the coin her stop cannot sell, the bot's end: what its identity stands on. */
    mark: z.string().min(1).max(120).optional(),
    coin: z.object({ mint: Base58, symbol: Ticker.nullable() }).strict().optional(),
    /** Lamports: what a buy spent, what a sale brought back, what the coins sold had cost her; null — not read. */
    spentRaw: Raw.optional(),
    gotRaw: Raw.nullable().optional(),
    costRaw: Raw.nullable().optional(),
    why: z.enum(BOT_WHYS).optional(),
    /** How long a coin's price has not read, minutes — the copy's stop waiting on it. */
    minutes: z.number().int().positive().optional(),
    /** The keeper's pool: its page carries the care and its «Stop». */
    pool: Base58.optional(),
  })
  .strict()
  .refine((event) => `${event.bot}:${event.what}` in TOPICS, { message: "Not a move this bot tells." });

export type BotEvent = z.infer<typeof BotEventSchema>;

export const botMoveOf = (event: Pick<BotEvent, "bot" | "what">): BotMove => `${event.bot}:${event.what}` as BotMove;

/** The switch of her settings a bot's move is told under. */
export const botTopic = (event: Pick<BotEvent, "bot" | "what">): DriveKind => TOPICS[botMoveOf(event)];

/** Every bot's note carries this in the engine's inbox: the drive's own trigger, then `bot:`. */
export const BOT_TRIGGER = `${DRIVE_TRIGGER}bot:` as const;

/**
 * The identity that tells a bot's move once: its transaction — or, for a move without one, the bot's record, the move
 * and its mark (a notice told once) or its moment.
 */
export function botIdentity(event: Pick<BotEvent, "bot" | "cluster" | "ref" | "what" | "at" | "signature" | "mark">): string {
  return `${BOT_TRIGGER}${event.bot}:${event.cluster}:${event.signature ?? `${event.ref}:${event.what}:${event.mark ?? event.at}`}`;
}

export function isBotNote(note: Readonly<{ triggerId: string }>): boolean {
  return typeof note.triggerId === "string" && note.triggerId.startsWith(BOT_TRIGGER);
}

/** Where a bot is managed: the copy, the grid and the autopilot under «Bots», the keeper on its pool's page — Earn where the pool is not named. */
export const BOT_PATHS = Object.freeze({ copy: "/bots/copy", grid: "/bots/grid", pilot: "/bots/autopilot", pool: "/pool", earn: "/earn" });

export function botHref(event: Pick<BotEvent, "bot" | "pool">): string {
  if (event.bot === "keeper") return event.pool ? `${BOT_PATHS.pool}/${event.pool}` : BOT_PATHS.earn;
  return event.bot === "copy" ? BOT_PATHS.copy : event.bot === "grid" ? BOT_PATHS.grid : BOT_PATHS.pilot;
}
