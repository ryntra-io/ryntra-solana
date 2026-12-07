import { z } from "zod";
import { accountByWallet } from "@/lib/account/rpc";
import { readTelegramChannel } from "@/lib/account/notifications";
import { apiFailure, apiJson, apiMajorRefusal, readApiBody } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { listWebPush, vapidKey } from "@/lib/assistant/push/webpush";
import {
  defaultDozorConfig,
  DozorUpdateSchema,
  publicDozorConfig,
  readDozorRecord,
  upsertDozorConfig,
} from "@/lib/assistant/watch/dozor-store";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { storeSurvivesColdStart } from "@/lib/guard/store";
import { FixedWindowLimiter, privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";
import { isValidQuietHours } from "@/lib/monitoring/quiet-hours";
import { preferencesOf, readPreferences } from "@/lib/monitoring/store";
import { QUIET_HOURS_REFUSAL } from "@/lib/monitoring/write-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = privateNoStoreHeaders();
const limiter = new FixedWindowLimiter({ limit: 20, windowMs: 60_000, maxKeys: 5_000 });

const QuietHoursInputSchema = z
  .object({
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.string().min(1).max(64),
  })
  .strict()
  .nullable();

const DozorPutBodySchema = DozorUpdateSchema.extend({
  quietHours: QuietHoursInputSchema.optional(),
}).strict();

async function telegramLinked(store: ReturnType<typeof getGuardRuntime>["store"], owner: string): Promise<boolean> {
  try {
    const accountId = await accountByWallet("solana", owner);
    if (!accountId) return false;
    const channel = await readTelegramChannel(store, accountId);
    return Boolean(channel && channel.telegramId);
  } catch {
    return false;
  }
}

/**
 * `GET /api/dozor` — authenticated wallet's Dozor settings, channel preferences, Web Push and Telegram status.
 * Always echoes `owner` so clients verify cross-wallet isolation.
 */
export async function GET(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const proof = await requireWalletProof(request, "read");
  if (!proof.ok) return proof.response;

  const url = new URL(request.url);
  const locale = url.searchParams.get("locale") === "en" ? "en" : "uk";
  const store = getGuardRuntime().store;

  const [record, preferences, browsers, telegramConnected] = await Promise.all([
    readDozorRecord(store, proof.address).catch(() => null),
    readPreferences(store, proof.address),
    listWebPush(store, proof.address).catch(() => []),
    telegramLinked(store, proof.address),
  ]);

  const effective = record ?? defaultDozorConfig(proof.address, locale);
  const vapid = vapidKey();

  return apiJson(
    {
      owner: proof.address,
      configured: record !== null,
      config: publicDozorConfig(effective),
      preferences: {
        telegram: preferences.telegram,
        push: preferences.push,
        quietHours: preferences.quietHours,
      },
      push: {
        configured: vapid !== null,
        publicKey: vapid?.publicKey ?? null,
        browsers: browsers.length,
      },
      telegramConnected,
    },
    200,
    NO_STORE,
  );
}

/**
 * `PUT /api/dozor` — saves per-wallet Dozor watch settings and optional delivery quiet-hours / channel preferences.
 * Never signs transactions or moves funds.
 */
export async function PUT(request: Request) {
  const refused = apiMajorRefusal(request.headers);
  if (refused) return refused;
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;

  const rate = limiter.consume(proof.address);
  if (!rate.allowed) {
    return apiFailure("RATE_LIMITED", "Too many watch updates; try again shortly.", {
      headers: { ...rateLimitHeaders(rate), ...NO_STORE },
    });
  }

  const read = await readApiBody(request, DozorPutBodySchema, 8_192);
  if (!read.ok) return read.response;

  const guard = getGuardRuntime();
  if (!guard.writes.allowed || !storeSurvivesColdStart(guard.store)) {
    return apiFailure("UNAVAILABLE", "Watch settings need a durable store; try again later.", { headers: NO_STORE });
  }

  const { quietHours, ...dozorPatch } = read.body;
  if (quietHours !== undefined && quietHours !== null && !isValidQuietHours(quietHours)) {
    return apiFailure("VALIDATION_ERROR", QUIET_HOURS_REFUSAL, { headers: NO_STORE });
  }

  const nowMs = Date.now();
  const saved = await upsertDozorConfig(guard.store, proof.address, dozorPatch, nowMs);
  if (!saved) {
    return apiFailure("WATCH_VERSION_CONFLICT", "Watch settings changed concurrently; reload and try again.", { headers: NO_STORE });
  }

  /* Keep shared monitoring preferences synced with bounded CAS retries so conflicts are never silently dropped. */
  let nextPrefs = await readPreferences(guard.store, proof.address);
  if (quietHours !== undefined || dozorPatch.channels !== undefined) {
    let wrote = false;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const currentPrefs = attempt === 0 ? nextPrefs : await readPreferences(guard.store, proof.address);
      const updatedPrefs = {
        version: currentPrefs.version + 1,
        owner: proof.address,
        inbox: true as const,
        telegram: dozorPatch.channels?.telegram ?? currentPrefs.telegram,
        push: dozorPatch.channels?.push ?? currentPrefs.push,
        quietHours: quietHours === undefined ? currentPrefs.quietHours : quietHours,
        updatedAt: new Date(nowMs).toISOString(),
      };
      if (
        await preferencesOf(guard.store).compareAndSet(
          `solana:mainnet:${proof.address}`,
          currentPrefs.version === 0 ? null : currentPrefs.version,
          updatedPrefs,
        )
      ) {
        nextPrefs = updatedPrefs;
        wrote = true;
        break;
      }
    }
    if (!wrote) {
      return apiFailure("WATCH_VERSION_CONFLICT", "Delivery preferences changed concurrently; reload and try again.", {
        headers: NO_STORE,
      });
    }
  }

  return apiJson(
    {
      owner: proof.address,
      configured: true,
      config: publicDozorConfig(saved),
      preferences: {
        telegram: nextPrefs.telegram,
        push: nextPrefs.push,
        quietHours: nextPrefs.quietHours,
      },
    },
    200,
    { ...rateLimitHeaders(rate), ...NO_STORE },
  );
}
