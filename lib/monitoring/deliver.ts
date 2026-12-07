/**
 * Outbox delivery — Telegram through the person's connected channel, push
 * through the device registry when the push provider's key is set. The
 * Telegram side (the wallet → account lookup and the bot send) is passed in,
 * so this module imports no account RPC and the whole durable loop runs in
 * a test with a memory store and a fake bot. A note is never permission to
 * trade; nothing here reads a quote or an authorization.
 */

import { deliverToTelegramChannel } from "../account/notifications.ts";
import { assetHrefOfRef, BUDGET_HREF, dueOfIdentity, rulePurchaseHref, symbolOfIdentity } from "../autoinvest/links.ts";
import { readRule } from "../autoinvest/store.ts";
import { reminderTelegramText } from "../autoinvest/words.ts";
import type { GuardStore } from "../guard/store.ts";
import { limitOrderSpotHref } from "../solana/limits/notes.server.ts";
import { isStopNote, stopTelegramText } from "../stops/notes.ts";
import { earnTelegramText, isEarnNote } from "../../city/lib/earn/notes.ts";
import { isAgentReportNote, reportKeyboard } from "../../city/lib/autopilot/report.ts";
import { driveKeyboard, driveKindOf, isDriveNote } from "../agent-drive/note.ts";
import { isDayListWatchNote, isUrgentDayListNote } from "../assistant/watch/day-list-words.ts";
import { isDozorNote, isUrgentDozorNote } from "../assistant/watch/dozor-words.ts";
import { isFundingBotNote, isUrgentFundingBotNote } from "../bots/funding/notes.ts";
import { telegramText, words } from "./copy.ts";
import { readChat } from "../assistant/telegram/link.ts";
import { briefTelegramDelivery } from "../assistant/brief/telegram.ts";
import { vapidKey, wakeBrowsers } from "../assistant/push/webpush.ts";
import { assistantTaskHref, briefHref, issuerEventHref, LAUNCH_CABINET_HREF, positionNoteHref, tokenWatchHref, walletWatchHref } from "./inbox.ts";
import { pushProviderConfigured, sendPushNote } from "./push.ts";
import { inQuietHours, nextQuietEndMs } from "./quiet-hours.ts";
import { listDevices, listInbox, outboxOf, readPreferences, type InboxRecord } from "./store.ts";
import { noteForChat, type NoteLocale } from "./telegram-locale.ts";

export const APP = process.env.RYNTRA_PUBLIC_ORIGIN?.replace(/\/$/, "") || "https://ryntra.io";
export const MAX_ATTEMPTS = 6;
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000, 6 * 60 * 60_000] as const;

function backoffMs(attempts: number): number {
  return BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
}

/** The Telegram side of delivery, injectable for tests; production uses the account service and the bot. */
export type TelegramDelivery = Readonly<{
  accountByWallet: (chain: "solana", address: string) => Promise<string | null | undefined>;
  /**
   * The language the person reads this chat in — the chat's own row (`ChatRecord.locale`); null where the
   * chat has none. Absent, the delivery reads the chat's row itself.
   */
  chatLocale?: (store: GuardStore, chatId: number) => Promise<NoteLocale | null>;
  send: (chatId: number, text: string, keyboard: TelegramKeyboard) => Promise<unknown>;
  /** The assistant's buttons under a note («Чому?», «Мій план», «Пауза»), its link first; absent, the link alone. */
  buttons?: (inbox: InboxRecord, link: Readonly<{ text: string; url: string }>) => TelegramKeyboard;
}>;

export type TelegramKeyboard = readonly (readonly Readonly<{ text: string; url?: string; callback_data?: string }>[])[];

/**
 * An autoinvest reminder as a channel carries it (1.12.0): the rule's words in
 * the language the rule was written in, the action on the button, and the link
 * straight to the purchase — the company with the rule and the occurrence,
 * which the page reads afresh behind the wallet's proof. A rule removed since
 * the note falls back to the note itself.
 */
async function reminderMessage(
  store: GuardStore,
  inbox: InboxRecord,
): Promise<Readonly<{ href: string; text: string; button: string; coinLinks?: readonly Readonly<{ symbol: string; href: string }>[] }> | null> {
  /* A reached stop: «Стоп SOL досягнуто — продати?», and the button to the city on the stop's sale (`lib/stops/notes.ts`). */
  if (isStopNote(inbox)) {
    const href = `${APP}${inbox.href}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: stopTelegramText(words), button: inbox.cta };
  }
  /* An Earn note of the city, or the agent's daily report: its line and its reason, and the button to its window in the city. */
  /* The agent's drive: its every move, said the same way, the button to the agent's own page. */
  if (isEarnNote(inbox) || isAgentReportNote(inbox) || isDriveNote(inbox) || isDayListWatchNote(inbox) || isDozorNote(inbox) || isFundingBotNote(inbox)) {
    const href = `${APP}${inbox.href}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: earnTelegramText(words), button: inbox.cta };
  }
  /* The month's budget spent (1.13.0): its words, and the button straight to the budget's sheet on Home. */
  if (inbox.subject?.kind === "autoinvest-budget") {
    const href = `${APP}${BUDGET_HREF}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* An issuer's event (1.15.0): the event's words, and the button straight to the swap's Review on the token's page. */
  if (inbox.subject?.kind === "issuer-event") {
    const href = `${APP}${issuerEventHref(inbox.subject.id)}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* A spot limit order (1.42.0): «Ордер виконано» or «Квитанція готова», and the button «Мої ордери» on the base token's Spot page. */
  if (inbox.subject?.kind === "limit-order") {
    const href = `${APP}${await limitOrderSpotHref(store, inbox.owner, inbox.subject.id)}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* «Ранковий огляд»: the brief's whole text as the note holds it, and direct terminal coin buttons when futures lines are present. */
  if (inbox.subject?.kind === "assistant-brief") {
    const delivery = await briefTelegramDelivery(store, inbox.owner, inbox.subject.id, inbox.locale).catch(() => ({
      text: null,
      href: null,
      coinLinks: [] as const,
    }));
    const href = `${APP}${delivery.href ?? briefHref(inbox.subject.id)}`;
    return {
      href,
      text: `Ryntra · ${inbox.title}\n\n${delivery.text ?? inbox.reason}`,
      button: inbox.cta,
      ...(delivery.coinLinks.length > 0 ? { coinLinks: delivery.coinLinks } : {}),
    };
  }
  /* A token watch that rang: its words, and the button to the watch on the assistant's page — «Пауза», «Змінити», «Вимкнути», «Чому?». */
  if (inbox.subject?.kind === "token-watch") {
    const href = `${APP}${tokenWatchHref(inbox.subject.id)}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* A followed wallet's trade: its words, and the button to the wallet in «Гаманці». */
  if (inbox.subject?.kind === "wallet-watch") {
    const href = `${APP}${walletWatchHref(inbox.subject.id)}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* A «Доручення»: the assistant's answer as the note holds it, and the button to the task's conversation. */
  if (inbox.subject?.kind === "assistant-task") {
    const href = `${APP}${assistantTaskHref(inbox.subject.id)}`;
    return { href, text: `Ryntra · ${inbox.title}\n\n${inbox.reason}\n\n${href}`, button: inbox.cta };
  }
  /* A creator's note: its words, and the button straight to «Мої лаунчі». */
  if (inbox.subject?.kind === "launch-creator") {
    const href = `${APP}${LAUNCH_CABINET_HREF}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  /* «Ryntra попередить» on a position (1.21.0): the warning's words in the language it was turned on in, and the button straight to the sale. */
  if (inbox.subject?.kind === "position") {
    const href = `${APP}${await positionNoteHref(store, inbox.owner, inbox)}`;
    const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
    return { href, text: reminderTelegramText(words, href), button: inbox.cta };
  }
  if (inbox.subject?.kind !== "autoinvest-rule") return null;
  const rule = await readRule(store, inbox.owner, inbox.subject.id).catch(() => null);
  const due = dueOfIdentity(inbox.triggerId, inbox.subject.id);
  const symbol = symbolOfIdentity(inbox.triggerId);
  const href = `${APP}${rule && due ? rulePurchaseHref(rule, due) : symbol ? assetHrefOfRef(symbol) : inbox.href}`;
  const words = inbox.text?.[inbox.locale] ?? { title: inbox.title, reason: inbox.reason };
  return { href, text: reminderTelegramText(words, href), button: inbox.cta };
}

/** The chat's own language, from its row; null where the chat has no row or the store did not answer. */
async function chatLocaleOf(store: GuardStore, chatId: number): Promise<NoteLocale | null> {
  return (await readChat(store, chatId))?.locale ?? null;
}

export async function deliverOutbox(store: GuardStore, nowMs: number, deps: Readonly<{ telegram: TelegramDelivery }>): Promise<void> {
  const telegram = deps.telegram;
  const rows = await outboxOf(store).valuesWithPrefix("");
  const at = new Date(nowMs).toISOString();
  for (const row of rows) {
    if (row.state !== "pending") continue;
    if (Date.parse(row.nextAttemptAt) > nowMs) continue;
    const prefs = await readPreferences(store, row.owner);
    const written = (await listInbox(store, row.owner)).find((item) => item.id === row.inboxId);
    const urgentSecurity = Boolean(
      written &&
        ((isDriveNote(written) && driveKindOf(written) === "watchdog") ||
          isUrgentDayListNote(written) ||
          isUrgentDozorNote(written) ||
          isUrgentFundingBotNote(written)),
    );
    if (!urgentSecurity && inQuietHours(nowMs, prefs.quietHours)) {
      const until = nextQuietEndMs(nowMs, prefs.quietHours) ?? nowMs + 15 * 60_000;
      await outboxOf(store).set(row.id, {
        ...row,
        nextAttemptAt: new Date(until).toISOString(),
        updatedAt: at,
      });
      continue;
    }
    if (row.channel === "telegram") {
      const accountId = await telegram.accountByWallet("solana", row.owner);
      let result: "sent" | "no_channel" | "failed";
      if (accountId === undefined) result = "failed";
      else if (!accountId) result = "no_channel";
      else {
        /* The message is said once the chat is known: in the language the person reads that chat in. */
        result = await deliverToTelegramChannel(store, accountId, "", async (chatId) => {
          const locale = await (telegram.chatLocale ?? chatLocaleOf)(store, chatId).catch(() => null);
          const inbox = written ? noteForChat(written, locale) : undefined;
          const said = (inbox?.locale ?? locale ?? "en") as NoteLocale;
          const reminder = inbox ? await reminderMessage(store, inbox) : null;
          const href = reminder?.href ?? (inbox ? `${APP}${inbox.href}` : `${APP}/app/alerts`);
          const text = reminder
            ? reminder.text
            : inbox
              ? telegramText({ label: inbox.context || inbox.title, reason: inbox.reason, href, paper: inbox.paper }, said)
              : telegramText({ label: null, reason: null, href, paper: false }, said);
          const button = reminder?.button ?? (inbox?.cta || words(said).reviewPlan);
          const link = { text: button, url: href };
          /* The agent's daily report carries its own «Turn off daily report» under the link. */
          /* The agent's drive carries «Stop agent» under its moves, and «Share on X» under a closed trade worth it. */
          const baseKeyboard = inbox && isAgentReportNote(inbox) ? reportKeyboard(inbox, link) : inbox && isDriveNote(inbox) ? driveKeyboard(inbox, link, APP) : inbox && telegram.buttons ? telegram.buttons(inbox, link) : [[link]];
          const coinRow =
            reminder?.coinLinks && reminder.coinLinks.length > 0
              ? [reminder.coinLinks.map((coin) => ({ text: coin.symbol, url: `${APP}${coin.href}` }))]
              : [];
          const keyboard = coinRow.length > 0 ? [baseKeyboard[0]!, ...coinRow, ...baseKeyboard.slice(1)] : baseKeyboard;
          const sent = await telegram.send(chatId, text, keyboard);
          if (!sent) throw new Error("not delivered");
          return sent;
        });
      }
      const attempts = row.attempts + 1;
      if (result === "sent") {
        await outboxOf(store).set(row.id, { ...row, state: "sent", attempts, lastError: null, updatedAt: at });
      } else if (result === "no_channel") {
        await outboxOf(store).set(row.id, { ...row, state: "skipped_no_destination", attempts, lastError: null, updatedAt: at });
      } else if (attempts >= MAX_ATTEMPTS) {
        await outboxOf(store).set(row.id, { ...row, state: "failed", attempts, lastError: "delivery failed", updatedAt: at });
      } else {
        await outboxOf(store).set(row.id, {
          ...row,
          state: "pending",
          attempts,
          lastError: "delivery failed",
          nextAttemptAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
          updatedAt: at,
        });
      }
      continue;
    }
    const devices = await listDevices(store, row.owner);
    /*
     * A computer's browser too — woken with an empty Web Push on the row's first attempt only (a retry of the
     * phone's push never wakes a browser twice); its service worker reads the note from Ryntra.
     */
    const browsers = row.attempts === 0 ? await wakeBrowsers(store, row.owner, nowMs).catch(() => ({ sent: 0, subscriptions: 0 })) : { sent: 0, subscriptions: 0 };
    if (devices.length === 0) {
      const state = browsers.sent > 0 ? "sent" : browsers.subscriptions > 0 && !vapidKey() ? "skipped_no_provider" : "skipped_no_destination";
      await outboxOf(store).set(row.id, { ...row, state, attempts: row.attempts + 1, lastError: null, updatedAt: at });
      continue;
    }
    if (!pushProviderConfigured()) {
      await outboxOf(store).set(row.id, { ...row, state: "skipped_no_provider", attempts: row.attempts + 1, lastError: null, updatedAt: at });
      continue;
    }
    const inbox = (await listInbox(store, row.owner)).find((item) => item.id === row.inboxId);
    /* A reached stop and an Earn note open their own city address and say their one line. */
    const stop = inbox !== undefined && (isStopNote(inbox) || isEarnNote(inbox) || isAgentReportNote(inbox) || isDriveNote(inbox));
    const briefTarget =
      inbox?.subject?.kind === "assistant-brief"
        ? (await briefTelegramDelivery(store, inbox.owner, inbox.subject.id, inbox.locale).catch(() => null))?.href ?? briefHref(inbox.subject.id)
        : null;
    const href = inbox
      ? `${APP}${stop ? inbox.href : briefTarget !== null ? briefTarget : inbox.subject?.kind === "token-watch" ? tokenWatchHref(inbox.subject.id) : inbox.subject?.kind === "assistant-task" ? assistantTaskHref(inbox.subject.id) : inbox.subject?.kind === "wallet-watch" ? walletWatchHref(inbox.subject.id) : inbox.href}`
      : `${APP}/app/alerts`;
    const title = "Ryntra";
    const body = inbox ? (stop || isDayListWatchNote(inbox) || isDozorNote(inbox) || isFundingBotNote(inbox) || inbox.subject?.kind === "assistant-brief" || inbox.subject?.kind === "token-watch" || inbox.subject?.kind === "assistant-task" || inbox.subject?.kind === "wallet-watch" ? inbox.title : `${inbox.context} — ${inbox.title}`) : "Your plan needs attention.";
    let sent = 0;
    let unregistered = 0;
    let failed = 0;
    for (const device of devices) {
      const outcome = await sendPushNote({ token: device.token, title, body, href });
      if (outcome === "sent") sent += 1;
      else if (outcome === "unregistered") unregistered += 1;
      else failed += 1;
    }
    const attempts = row.attempts + 1;
    /* The phone's push decides the row: a browser woken beside it never stops the phone's retries. */
    if (sent > 0) {
      await outboxOf(store).set(row.id, { ...row, state: "sent", attempts, lastError: null, updatedAt: at });
    } else if (unregistered === devices.length) {
      await outboxOf(store).set(row.id, { ...row, state: "skipped_no_destination", attempts, lastError: null, updatedAt: at });
    } else if (attempts >= MAX_ATTEMPTS) {
      await outboxOf(store).set(row.id, { ...row, state: "failed", attempts, lastError: "delivery failed", updatedAt: at });
    } else {
      await outboxOf(store).set(row.id, {
        ...row,
        state: "pending",
        attempts,
        lastError: failed > 0 ? "delivery failed" : null,
        nextAttemptAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
        updatedAt: at,
      });
    }
  }
}
