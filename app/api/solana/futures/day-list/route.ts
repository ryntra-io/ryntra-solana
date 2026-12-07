/**
 * `GET` / `PUT /api/solana/futures/day-list` — syncs a proven wallet's futures day list (1–3 Phoenix markets)
 * with the server-side watch engine (`lib/assistant/watch/day-list-*.ts`).
 *
 * Read-only alerts only: never signs, builds, or submits a transaction.
 */

import { z } from "zod";

import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import {
  DAY_LIST_MAX,
  isDayListFresh,
  keepSymbolState,
  normalizeDaySymbols,
  readDayListWatch,
  writeDayListWatch,
  type DayListWatchRecord,
} from "@/lib/assistant/watch/day-list-store";
import { isDayListWatchNote } from "@/lib/assistant/watch/day-list-words";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { storeSurvivesColdStart } from "@/lib/guard/store";
import { FixedWindowLimiter, rateLimitHeaders } from "@/lib/http-control";
import { listInbox, readPreferences } from "@/lib/monitoring/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "private, no-store" } as const;
const limiter = new FixedWindowLimiter({ limit: 30, windowMs: 60_000, maxKeys: 5_000 });

const UpdateDayListSchema = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    symbols: z.array(z.string().trim().regex(/^[A-Za-z0-9]{1,20}$/)).max(DAY_LIST_MAX),
    enabled: z.boolean(),
    channels: z
      .object({
        telegram: z.boolean(),
        push: z.boolean(),
      })
      .strict()
      .optional(),
    locale: z.enum(["en", "uk"]).optional(),
  })
  .strict();

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

async function surfaceFor(owner: string, locale: "en" | "uk", nowMs: number) {
  const { store } = getGuardRuntime();
  const [record, prefs, inbox] = await Promise.all([
    readDayListWatch(store, owner),
    readPreferences(store, owner),
    listInbox(store, owner).catch(() => []),
  ]);
  const fresh = record && isDayListFresh(record, nowMs) ? record : null;
  const recent = inbox
    .filter(isDayListWatchNote)
    .slice(0, 6)
    .map((row) => {
      const words = row.text?.[locale] ?? { title: row.title, reason: row.reason };
      return {
        id: row.id,
        symbol: row.context,
        title: words.title,
        reason: words.reason,
        href: row.href,
        createdAt: row.createdAt,
        unread: row.unread,
      };
    });
  return {
    owner,
    exists: record !== null,
    day: fresh?.day ?? utcDay(nowMs),
    symbols: fresh?.symbols ?? [],
    enabled: fresh?.enabled ?? false,
    channels: fresh?.channels ?? { telegram: prefs.telegram, push: prefs.push },
    locale: fresh?.locale ?? locale,
    preferences: { telegram: prefs.telegram, push: prefs.push },
    recent,
  };
}

export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const proof = await requireWalletProof(request, "read");
  if (!proof.ok) return proof.response;
  const guard = getGuardRuntime();
  if (!storeSurvivesColdStart(guard.store)) {
    return apiFailure("UNAVAILABLE", "Day-list watching needs a durable store; this deployment does not have one.");
  }
  const locale = new URL(request.url).searchParams.get("locale") === "uk" ? "uk" : "en";
  return apiJson(await surfaceFor(proof.address, locale, Date.now()), 200, NO_STORE);
}

export async function PUT(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const rate = limiter.consume(proof.address);
  if (!rate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many day-list updates in a minute; try again shortly.", {
      headers: rateLimitHeaders(rate),
    });
  }
  const read = await readApiBody(request, UpdateDayListSchema, 1_024);
  if (!read.ok) return read.response;
  const guard = getGuardRuntime();
  if (!guard.writes.allowed || !storeSurvivesColdStart(guard.store)) {
    return apiFailure("UNAVAILABLE", "Day-list watching needs a durable store; this deployment does not have one.");
  }

  const nowMs = Date.now();
  if (!isDayListFresh({ day: read.body.day }, nowMs)) {
    return apiFailure("VALIDATION_ERROR", "Day must be the current calendar date.");
  }
  const at = new Date(nowMs).toISOString();
  const symbols = normalizeDaySymbols(read.body.symbols);
  const locale = read.body.locale ?? (new URL(request.url).searchParams.get("locale") === "uk" ? "uk" : "en");

  let saved = false;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const found = await readDayListWatch(guard.store, proof.address);
    const sameDay = found && found.day === read.body.day;
    const next: DayListWatchRecord = {
      schema: "ryntra.assistant.futures-day-list",
      version: (found?.version ?? 0) + 1,
      owner: proof.address,
      day: read.body.day,
      symbols,
      enabled: read.body.enabled,
      channels: read.body.channels ?? found?.channels ?? { telegram: true, push: true },
      locale,
      state: keepSymbolState(sameDay ? found.state : undefined, symbols),
      createdAt: found?.createdAt ?? at,
      updatedAt: at,
    };
    if (await writeDayListWatch(guard.store, next, found?.version ?? null)) {
      saved = true;
      break;
    }
  }
  if (!saved) {
    return apiFailure("UNAVAILABLE", "Day-list settings kept changing meanwhile; try again.");
  }
  return apiJson(await surfaceFor(proof.address, locale, nowMs), 200, { ...rateLimitHeaders(rate), ...NO_STORE });
}
