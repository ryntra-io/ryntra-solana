/**
 * The Phoenix snapshot watch with the production alert channel (`lib/monitor.ts`): an alert — the format refused or
 * drifting, or Phoenix silent for about an hour — goes to Sentry and the alert chat in Telegram; a note — passed, or
 * Phoenix not answering for a quarter of an hour — goes to the alert chat alone, with a line in the log. No new
 * setting: `ALERT_TELEGRAM_ID`, `TELEGRAM_BOT_TOKEN` and `SENTRY_DSN` are the channel's own; without them the log is all.
 */

import "server-only";

import { reportError } from "@/lib/monitor";
import { sendPlainMessage } from "@/lib/telegram/api";

import type { GuardStore } from "../guard/store.ts";
import { watchPhoenixSnapshot, type SnapshotNotify, type SnapshotVerdict } from "./phoenix-snapshot.ts";

const WHERE = "phoenix-snapshot";

const PRODUCTION: SnapshotNotify = {
  alert: (text) => reportError(WHERE, new Error(text)),
  note: async (text) => {
    console.warn(`[${WHERE}] ${text}`);
    const chat = Number(process.env.ALERT_TELEGRAM_ID);
    if (!process.env.ALERT_TELEGRAM_ID || !Number.isFinite(chat)) return;
    await sendPlainMessage(chat, `Ryntra · ${text}`).catch(() => undefined);
  },
};

export function watchPhoenixSnapshotNow(store: GuardStore, nowMs: number): Promise<SnapshotVerdict> {
  return watchPhoenixSnapshot(store, nowMs, { notify: PRODUCTION });
}
