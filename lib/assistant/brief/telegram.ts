/**
 * «Ранковий огляд» in Telegram + direct terminal links for futures briefs:
 * the whole brief of a wallet's day read from its record when the monitoring cron sends the note, plus direct
 * terminal coin buttons (`/futures/<SYMBOL>`) when the brief includes futures day-list or candidate lines.
 */

import type { GuardStore } from "../../guard/store.ts";
import { briefHasFuturesLines, FUTURES_TODAY_HREF, futuresCoinLinksOf } from "./futures.ts";
import type { BriefLocale } from "./lines.ts";
import { readBrief } from "./store.ts";
import { briefNoteText } from "./words.ts";

export type BriefTelegramDelivery = Readonly<{
  text: string | null;
  /** Live terminal destination (`/futures/today`) when the brief carries futures lines; null preserves default `briefHref`. */
  href: string | null;
  /** Up to 3 direct terminal coin links (`/futures/<SYMBOL>`) for one-tap Telegram buttons. */
  coinLinks: readonly Readonly<{ symbol: string; href: string }>[];
}>;

export async function briefTelegramText(store: GuardStore, owner: string, day: string, locale: BriefLocale): Promise<string | null> {
  const record = await readBrief(store, owner, day);
  return record ? briefNoteText(record, locale) : null;
}

export async function briefTelegramDelivery(
  store: GuardStore,
  owner: string,
  day: string,
  locale: BriefLocale,
): Promise<BriefTelegramDelivery> {
  const record = await readBrief(store, owner, day);
  if (!record) return { text: null, href: null, coinLinks: [] };
  const allLines = [...(record.personal?.lines ?? []), ...record.market.lines];
  const hasFutures = briefHasFuturesLines(allLines);
  return {
    text: briefNoteText(record, locale),
    href: hasFutures ? FUTURES_TODAY_HREF : null,
    coinLinks: hasFutures ? futuresCoinLinksOf(allLines) : [],
  };
}
