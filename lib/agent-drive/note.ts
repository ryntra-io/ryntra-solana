import { createHash } from "node:crypto";

import type { InboxRecord } from "../monitoring/store.ts";
import { botHref, botMoveOf, type BotEvent } from "./bots/event.ts";
import { DRIVE_TRIGGER, EXIT_FAILED, xText, type DriveEvent } from "./events.ts";
import { coinName, heldText, solPlain, solSigned, type Lang } from "./figures.ts";
import { DRIVE_WORDS } from "./words.ts";

/**
 * A drive event as the engine's inbox keeps it — both languages, said in hers — and as Telegram and the phone carry it:
 * one line, one line under it, and the buttons. Every note of a mandate opens the agent's own page (`/agent/pulse`),
 * where «Stop» is the one action; in Telegram «Stop» stands under the message itself, and a closed trade that came back
 * with more carries «Share on X». The week opens the person's bots. A bot's move — her copy, her grid, her
 * pool keeper, her autopilot — is said the same way and opens that bot's own page. Pure.
 */

/** The agent's own page: what it just did, and «Stop». */
export const PULSE_PATH = "/agent/pulse";
/** Where the week opens: the bots at work, the week under them. */
export const DRIVE_HOME = "/bots/recurring";

export const pulseHref = (policy: string, card: string | null = null) => `${PULSE_PATH}?p=${policy}${card ? `&x=${card}` : ""}`;
/** «Pause buying» from a message: the agent's page, that action ready — her stop keeps selling. */
export const stopHref = (href: string) => `${href}${href.includes("?") ? "&" : "?"}do=stop`;
/** «Stop and withdraw» from a message: the agent's page, the stop that brings everything home ready to sign. */
export const homeHref = (href: string) => `${href}${href.includes("?") ? "&" : "?"}do=home`;
/** «Share on X» from a message: the card's own way to X's composer (`/api/v1/agent-drive/card/<id>/post`). */
export const shareHref = (card: string, lang: Lang) => `/api/v1/agent-drive/card/${card}/post?l=${lang}`;

export function isDriveNote(note: Readonly<{ triggerId: string }>): boolean {
  return typeof note.triggerId === "string" && note.triggerId.startsWith(DRIVE_TRIGGER);
}

/** The kind a drive note tells, read from its identity; null — not a drive note. */
export function driveKindOf(note: Readonly<{ triggerId: string }>): DriveEvent["kind"] | "week" | "watchdog" | null {
  if (!isDriveNote(note)) return null;
  const kind = note.triggerId.slice(DRIVE_TRIGGER.length).split(":")[0];
  return kind === "bought" || kind === "sold" || kind === "paused" || kind === "stopped" || kind === EXIT_FAILED || kind === "week" || kind === "watchdog" ? kind : null;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);

/** An event's two lines in one language. */
export function driveWords(event: DriveEvent, lang: Lang): Readonly<{ title: string; reason: string }> {
  const w = DRIVE_WORDS[lang];
  const coin = coinName(event.coin, lang);
  switch (event.kind) {
    case "bought":
      return { title: w.bought(coin), reason: w.boughtLine(solPlain(event.spentRaw, lang)) };
    case "sold": {
      const entry = BigInt(event.entryRaw);
      const x = entry > 0n ? xText(Number((BigInt(event.exitRaw) * 1000n) / entry) / 1000, lang) : solSigned((BigInt(event.exitRaw) - entry).toString(), lang);
      const held = event.openedAt === null ? null : heldText(event.at - event.openedAt, lang);
      const line = w.soldLine(solPlain(event.entryRaw, lang), solPlain(event.exitRaw, lang), held);
      return { title: w.sold(coin, x), reason: event.why ? `${line} · ${w[`sale_${event.why}`]}` : line };
    }
    case "paused":
      return { title: w.paused, reason: `${coin} · ${w[`pause_${event.why}`]}` };
    case "stopped":
      return { title: w.stopped, reason: `${coin} · ${w[`stop_${event.why}`]}` };
    case EXIT_FAILED:
      return { title: w.exitFailed(coin), reason: w.exitFailedLine(w[`sale_${event.why}`]) };
  }
}

/** The note of one event: it opens the agent's page — with the closed trade's card when it is worth sharing. */
export function driveNote(event: DriveEvent, identity: string, locale: Lang, nowMs: number, card: string | null = null): InboxRecord {
  const en = driveWords(event, "en");
  const uk = driveWords(event, "uk");
  const own = locale === "uk" ? uk : en;
  return {
    id: `inb_${hash(identity)}`,
    owner: event.owner,
    monitorId: `mon_${hash(`${DRIVE_TRIGGER}${event.owner}`)}`,
    triggerId: identity,
    title: own.title,
    reason: own.reason,
    context: own.title,
    href: pulseHref(event.policy, event.kind === "sold" ? card : null),
    cta: DRIVE_WORDS[locale].open,
    paper: false,
    unread: true,
    createdAt: new Date(nowMs).toISOString(),
    locale,
    text: { en, uk },
  };
}

/** A bot's coin as a line names it beside other words: its ticker when one was read, else the start of its address. */
const plainName = (coin: Readonly<{ mint: string; symbol: string | null }>) => coin.symbol ?? `${coin.mint.slice(0, 4)}…`;

/** A bot's move in two lines, in one language: what it did, and the one thing to know or do. */
export function botWords(event: BotEvent, lang: Lang): Readonly<{ title: string; reason: string }> {
  const w = DRIVE_WORDS[lang];
  const coin = event.coin ? coinName(event.coin, lang) : "";
  const sol = (raw: string | null | undefined) => (raw ? solPlain(raw, lang) : null);
  switch (botMoveOf(event)) {
    case "copy:bought":
      return { title: w.copyBought(coin), reason: w.boughtLine(solPlain(event.spentRaw ?? "0", lang)) };
    case "copy:sold":
      return { title: w.copySold(coin), reason: w.copySoldLine(sol(event.gotRaw)) };
    case "copy:stop_sold":
      return { title: w.copyStopSold(coin), reason: w.copyStopSoldLine(sol(event.costRaw), sol(event.gotRaw)) };
    case "copy:stop_stuck":
      return { title: w.copyStuck(coin), reason: w.copyStuckLine };
    case "copy:stop_blind":
      return { title: w.copyBlind(coin), reason: w.copyBlindLine(event.minutes ?? 30) };
    case "copy:stopped":
      return { title: w.copyStopped, reason: w.copyStoppedLine };
    case "grid:filled":
      return { title: w.gridFilled, reason: event.coin ? w.gridFilledLine(plainName(event.coin)) : w.gridOnLine };
    case "grid:stopped":
      return { title: w.gridStopped, reason: w.gridOffLine };
    case "grid:ended":
      return { title: w.gridEnded, reason: w.gridOffLine };
    case "grid:halted":
      return { title: w.gridHalted, reason: w.gridHaltedLine };
    case "keeper:moved":
      return { title: w.keeperMoved, reason: w[`keeper_${event.why === "narrow" || event.why === "wide" ? event.why : "price"}`] };
    case "keeper:out":
      return { title: w.keeperOut, reason: w[`keeper_${event.why === "aside" ? "aside" : "stop"}`] };
    case "keeper:refused":
      return { title: w.keeperRefused, reason: w.keeperRefusedLine };
    case "pilot:go":
      return { title: w.pilotGo, reason: w.pilotGoLine };
  }
}

/** The note of a bot's move: said in her language, kept in both, opening the bot's own page. */
export function botNote(event: BotEvent, identity: string, locale: Lang, nowMs: number): InboxRecord {
  const en = botWords(event, "en");
  const uk = botWords(event, "uk");
  const own = locale === "uk" ? uk : en;
  return {
    id: `inb_${hash(identity)}`,
    owner: event.owner,
    monitorId: `mon_${hash(`${DRIVE_TRIGGER}${event.owner}`)}`,
    triggerId: identity,
    title: own.title,
    reason: own.reason,
    context: own.title,
    href: botHref(event),
    cta: DRIVE_WORDS[locale][event.bot === "keeper" ? "openPool" : "openBot"],
    paper: false,
    unread: true,
    createdAt: new Date(nowMs).toISOString(),
    locale,
    text: { en, uk },
  };
}

/** The week as one note: its two lines in both languages, opening the person's bots. */
export function weekNote(owner: string, identity: string, text: Readonly<Record<Lang, Readonly<{ title: string; reason: string }>>>, locale: Lang, nowMs: number): InboxRecord {
  const own = text[locale];
  return {
    id: `inb_${hash(identity)}`,
    owner,
    monitorId: `mon_${hash(`${DRIVE_TRIGGER}${owner}`)}`,
    triggerId: identity,
    title: own.title,
    reason: own.reason,
    context: own.title,
    href: DRIVE_HOME,
    cta: DRIVE_WORDS[locale].open,
    paper: false,
    unread: true,
    createdAt: new Date(nowMs).toISOString(),
    locale,
    text: { en: text.en, uk: text.uk },
  };
}

type Button = Readonly<{ text: string; url?: string; callback_data?: string }>;
export type DriveKeyboard = readonly (readonly Button[])[];

/** The card a note links to, from its address; null — none. */
export function cardOfHref(href: string): string | null {
  const match = /[?&]x=([a-f0-9]{20})(?:&|$)/u.exec(href);
  return match ? match[1]! : null;
}

/** Watchdog alert note: unknown on-chain transaction signed by the agent key; leads straight to Stop and withdraw. */
export function watchdogNote(owner: string, policy: string, identity: string, locale: Lang, nowMs: number): InboxRecord {
  const en = { title: DRIVE_WORDS.en.watchdogTitle, reason: DRIVE_WORDS.en.watchdogLine };
  const uk = { title: DRIVE_WORDS.uk.watchdogTitle, reason: DRIVE_WORDS.uk.watchdogLine };
  const own = locale === "uk" ? uk : en;
  return {
    id: `inb_${hash(identity)}`,
    owner,
    monitorId: `mon_${hash(`${DRIVE_TRIGGER}${owner}`)}`,
    triggerId: identity,
    title: own.title,
    reason: own.reason,
    context: own.title,
    href: homeHref(pulseHref(policy)),
    cta: DRIVE_WORDS[locale].home,
    paper: false,
    unread: true,
    createdAt: new Date(nowMs).toISOString(),
    locale,
    text: { en, uk },
  };
}

/**
 * The note's buttons in Telegram: under every move of an agent still at work, «Pause buying» (her stop keeps selling)
 * and «Stop and withdraw» (everything home in one signature); «Share on X» under a closed trade whose note
 * carries its card (only one that came back with more does), and the link to the agent. A bot's note carries
 * its link alone — the bot's own page is where its «Stop» stands.
 */
export function driveKeyboard(note: Readonly<{ triggerId: string; href: string; locale: Lang }>, link: Readonly<{ text: string; url: string }>, origin: string): DriveKeyboard {
  const w = DRIVE_WORDS[note.locale === "uk" ? "uk" : "en"];
  const kind = driveKindOf(note);
  if (kind === "watchdog") {
    return [[link]];
  }
  const card = kind === "sold" ? cardOfHref(note.href) : null;
  const share: readonly Button[] = card ? [{ text: w.share, url: `${origin}${shareHref(card, note.locale)}` }] : [];
  if (kind === "bought" || kind === "paused" || kind === "sold" || kind === EXIT_FAILED) {
    return [...(share.length ? [share] : []), [{ text: w.stop, url: `${origin}${stopHref(note.href)}` }, { text: w.home, url: `${origin}${homeHref(note.href)}` }], [link]];
  }
  return [[link]];
}
