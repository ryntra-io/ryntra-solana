/**
 * Per-wallet Dozor watch settings and runtime hysteresis state in GuardStore (`assistantWatches` collection, zero DDL).
 *
 * Key: `dozor:solana:mainnet:<wallet>` — disjoint from `watch:solana:mainnet:`, `task:solana:mainnet:`,
 * and `daylist:solana:mainnet:`.
 *
 * All thresholds are user-configurable with sensible defaults; no platform ceiling stops a person from tuning
 * their own risk levels or turning individual monitors on/off.
 */

import { z } from "zod";
import { isoDateTime } from "../../zod/iso-datetime.ts";
import type { GuardStore } from "../../guard/store.ts";

export const DOZOR_COLLECTION = "assistantWatches" as const;
const DOZOR_PREFIX = "dozor:solana:mainnet:";

const Wallet = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Iso = isoDateTime({ offset: true });

export const DEFAULT_LIQ_TIERS_PCT: readonly number[] = [10, 5, 2];
export const DEFAULT_NO_STOP_MINUTES = 1;
export const DEFAULT_COIN_MOVE_PCT = 5;
export const DEFAULT_USUAL_MULTIPLIER = 2;
export const DOZOR_WATCHED_MINTS_MAX = 50;

export const DozorPerpsConfigSchema = z
  .object({
    enabled: z.boolean(),
    /** Liquidation distance tiers (%) sorted descending on normalization, e.g. [10, 5, 2]. */
    liqTiersPct: z.array(z.number().finite().min(0.5).max(50)).min(1).max(6),
    /** Alert when a held perpetual's funding rate changes sign. */
    fundingFlip: z.boolean(),
    /** Alert when an open perpetual stays without a stop-loss for >= N minutes (0 disables). */
    noStopMinutes: z.number().int().min(0).max(1440),
  })
  .strict();
export type DozorPerpsConfig = z.infer<typeof DozorPerpsConfigSchema>;

export const DozorPredictionsConfigSchema = z
  .object({
    enabled: z.boolean(),
    live: z.boolean(),
    resolved: z.boolean(),
    claimable: z.boolean(),
    refund: z.boolean(),
    voided: z.boolean(),
  })
  .strict();
export type DozorPredictionsConfig = z.infer<typeof DozorPredictionsConfigSchema>;

export const DozorCoinsConfigSchema = z
  .object({
    enabled: z.boolean(),
    /** Floor threshold (%) for significant price move alerts: max(movePct, usualMultiplier * usualDailyPct). */
    movePct: z.number().finite().min(1).max(100),
    /** Multiplier over usual daily range (default 2x). */
    usualMultiplier: z.number().finite().min(1).max(10),
    /** Alert on fresh tagged news for watched/held coins. */
    news: z.boolean(),
    /** Saved or held mints tracked by Dozor. */
    watchedMints: z.array(Wallet).max(DOZOR_WATCHED_MINTS_MAX),
  })
  .strict();
export type DozorCoinsConfig = z.infer<typeof DozorCoinsConfigSchema>;

export const DozorChannelsSchema = z
  .object({
    telegram: z.boolean(),
    push: z.boolean(),
  })
  .strict();
export type DozorChannels = z.infer<typeof DozorChannelsSchema>;

export const DozorPerpSeenSchema = z
  .object({
    firstNoStopAt: Iso.nullable(),
    noStopNotifiedAt: Iso.nullable(),
    liqTierSent: z.number().finite().nullable(),
    lastFundingSign: z.union([z.literal(-1), z.literal(0), z.literal(1)]).nullable(),
    fundingNotifiedAt: Iso.nullable(),
  })
  .strict();
export type DozorPerpSeen = z.infer<typeof DozorPerpSeenSchema>;

export const DozorPariSeenSchema = z
  .object({
    lastState: z.string().max(32),
    liveSent: z.boolean(),
    resolvedSent: z.boolean(),
    claimSent: z.boolean(),
    refundSent: z.boolean(),
    voidedSent: z.boolean(),
  })
  .strict();
export type DozorPariSeen = z.infer<typeof DozorPariSeenSchema>;

export const DozorCoinSeenSchema = z
  .object({
    lastMoveAt: Iso.nullable(),
    lastMoveDirection: z.enum(["up", "down"]).nullable(),
    lastNewsId: z.string().max(48).nullable(),
  })
  .strict();
export type DozorCoinSeen = z.infer<typeof DozorCoinSeenSchema>;

export const DozorStateSchema = z
  .object({
    perps: z.record(z.string().max(24), DozorPerpSeenSchema),
    pari: z.record(z.string().max(64), DozorPariSeenSchema),
    coins: z.record(z.string().max(64), DozorCoinSeenSchema),
  })
  .strict();
export type DozorState = z.infer<typeof DozorStateSchema>;

export const DozorRecordSchema = z
  .object({
    schema: z.literal("ryntra.assistant.dozor"),
    version: z.number().int().min(1),
    owner: Wallet,
    enabled: z.boolean(),
    locale: z.enum(["en", "uk"]),
    perps: DozorPerpsConfigSchema,
    predictions: DozorPredictionsConfigSchema,
    coins: DozorCoinsConfigSchema,
    channels: DozorChannelsSchema,
    state: DozorStateSchema,
    createdAt: Iso,
    updatedAt: Iso,
  })
  .strict();
export type DozorRecord = z.infer<typeof DozorRecordSchema>;

export const DozorUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    locale: z.enum(["en", "uk"]).optional(),
    perps: DozorPerpsConfigSchema.partial().optional(),
    predictions: DozorPredictionsConfigSchema.partial().optional(),
    coins: DozorCoinsConfigSchema.partial().optional(),
    channels: DozorChannelsSchema.partial().optional(),
  })
  .strict();
export type DozorUpdate = z.infer<typeof DozorUpdateSchema>;

export const dozorKey = (owner: string): string => `${DOZOR_PREFIX}${owner}`;

export function defaultDozorConfig(owner: string, locale: "en" | "uk" = "uk", nowIso = new Date().toISOString()): DozorRecord {
  return {
    schema: "ryntra.assistant.dozor",
    version: 1,
    owner,
    enabled: true,
    locale,
    perps: {
      enabled: true,
      liqTiersPct: [...DEFAULT_LIQ_TIERS_PCT],
      fundingFlip: true,
      noStopMinutes: DEFAULT_NO_STOP_MINUTES,
    },
    predictions: {
      enabled: true,
      live: true,
      resolved: true,
      claimable: true,
      refund: true,
      voided: true,
    },
    coins: {
      enabled: true,
      movePct: DEFAULT_COIN_MOVE_PCT,
      usualMultiplier: DEFAULT_USUAL_MULTIPLIER,
      news: true,
      watchedMints: [],
    },
    channels: {
      telegram: true,
      push: true,
    },
    state: {
      perps: {},
      pari: {},
      coins: {},
    },
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function normalizeLiqTiers(tiers: readonly number[]): number[] {
  const unique = new Set<number>();
  for (const t of tiers) {
    if (Number.isFinite(t) && t >= 0.5 && t <= 50) unique.add(Math.round(t * 10) / 10);
  }
  const sorted = [...unique].sort((a, b) => b - a);
  return sorted.length > 0 ? sorted.slice(0, 6) : [...DEFAULT_LIQ_TIERS_PCT];
}

export function normalizeWatchedMints(mints: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of mints) {
    const clean = m.trim();
    if (!Wallet.safeParse(clean).success || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= DOZOR_WATCHED_MINTS_MAX) break;
  }
  return out;
}

type Versioned = { version: number };
const collection = (store: GuardStore) => store.versioned<Versioned & Record<string, unknown>>(DOZOR_COLLECTION);

function parseRecord(raw: unknown): DozorRecord | null {
  const parsed = DozorRecordSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function readDozorRecord(store: GuardStore, owner: string): Promise<DozorRecord | null> {
  const parsed = parseRecord(await collection(store).get(dozorKey(owner)));
  return parsed && parsed.owner === owner ? parsed : null;
}

export async function listAllDozorRecords(store: GuardStore): Promise<readonly DozorRecord[]> {
  const rows = await collection(store).valuesWithPrefix(DOZOR_PREFIX);
  const out: DozorRecord[] = [];
  for (const row of rows) {
    const parsed = parseRecord(row);
    if (parsed) out.push(parsed);
  }
  return out;
}

export async function writeDozorRecord(store: GuardStore, record: DozorRecord, expectedVersion: number | null): Promise<boolean> {
  return collection(store).compareAndSet(
    dozorKey(record.owner),
    expectedVersion,
    record as unknown as Versioned & Record<string, unknown>,
  );
}

export async function upsertDozorConfig(
  store: GuardStore,
  owner: string,
  patch: DozorUpdate,
  nowMs: number,
): Promise<DozorRecord | null> {
  const at = new Date(nowMs).toISOString();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const existing = await readDozorRecord(store, owner);
    const base = existing ?? defaultDozorConfig(owner, patch.locale ?? "uk", at);
    const next: DozorRecord = {
      ...base,
      version: existing ? existing.version + 1 : 1,
      enabled: patch.enabled ?? base.enabled,
      locale: patch.locale ?? base.locale,
      perps: {
        enabled: patch.perps?.enabled ?? base.perps.enabled,
        liqTiersPct: patch.perps?.liqTiersPct ? normalizeLiqTiers(patch.perps.liqTiersPct) : base.perps.liqTiersPct,
        fundingFlip: patch.perps?.fundingFlip ?? base.perps.fundingFlip,
        noStopMinutes: patch.perps?.noStopMinutes ?? base.perps.noStopMinutes,
      },
      predictions: {
        enabled: patch.predictions?.enabled ?? base.predictions.enabled,
        live: patch.predictions?.live ?? base.predictions.live,
        resolved: patch.predictions?.resolved ?? base.predictions.resolved,
        claimable: patch.predictions?.claimable ?? base.predictions.claimable,
        refund: patch.predictions?.refund ?? base.predictions.refund,
        voided: patch.predictions?.voided ?? base.predictions.voided,
      },
      coins: {
        enabled: patch.coins?.enabled ?? base.coins.enabled,
        movePct: patch.coins?.movePct ?? base.coins.movePct,
        usualMultiplier: patch.coins?.usualMultiplier ?? base.coins.usualMultiplier,
        news: patch.coins?.news ?? base.coins.news,
        watchedMints: patch.coins?.watchedMints ? normalizeWatchedMints(patch.coins.watchedMints) : base.coins.watchedMints,
      },
      channels: {
        telegram: patch.channels?.telegram ?? base.channels.telegram,
        push: patch.channels?.push ?? base.channels.push,
      },
      updatedAt: at,
    };
    if (await writeDozorRecord(store, next, existing ? existing.version : null)) {
      return next;
    }
  }
  return null;
}

/** Public view of Dozor config sent to the UI (excludes internal hysteresis state). */
export type DozorPublicConfig = Omit<DozorRecord, "state" | "schema">;

export function publicDozorConfig(record: DozorRecord): DozorPublicConfig {
  return {
    version: record.version,
    owner: record.owner,
    enabled: record.enabled,
    locale: record.locale,
    perps: record.perps,
    predictions: record.predictions,
    coins: record.coins,
    channels: record.channels,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
