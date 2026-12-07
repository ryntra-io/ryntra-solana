/**
 * The DLMM Pro pools' store and indexer as the deployed server runs them: the database through the secret-gated
 * `public.pro_pool_*` functions (`./supabase-store.ts`, the server's usual transport), the node through earning's one
 * door to the venue. Server only.
 *
 * A deployment without the database's settings has no store, and the routes answer from the instance's memory. A
 * store that did not answer is left alone for `REST_MS`, so a database that is down costs a request no wait.
 */

import "server-only";

import type { EarnProNetwork } from "../earn-pro/gate.ts";
import { reportError } from "../monitor.ts";
import { rpcResult, type RpcTarget } from "../supabase-rpc.ts";
import { createProStoreBackoff, poolSlow } from "./backoff.ts";
import { indexerStep, stepLine, type StepReport } from "./indexer.server.ts";
import { readProPools } from "./read.server.ts";
import type { ProStore, StoreHealth } from "./store.ts";
import { createSupabaseProStore } from "./supabase-store.ts";
import { nodeTapeSource } from "./tape.server.ts";

const HEALTH_EVERY_MS = 10 * 60_000;
/* 26 hours of every pool's transactions stand under 450 MB on mainnet at 06.12's pace (~430 thousand a day); the alert is for growth past that, not for the steady size. */
const TABLE_ALERT_BYTES = 450 * 1024 * 1024;
const DB_ALERT_BYTES = 1_200 * 1024 * 1024;
const SLOW_STEP_MS = 35_000;
const PURGE_LAG_CEILING = 2_000;

/**
 * The functions only the indexer calls, and how long each may take, ms. A busy pool's day counted in the database, a
 * thousand rows written or a pool's old rows let go can take longer than a request's eight seconds; cut there, the step
 * failed every minute and the pools' days stood still. A person's answer never waits on these.
 */
const INDEXER_WAIT_MS = 20_000;
const INDEXER_ONLY = new Set(["pro_pool_txs_put", "pro_pool_state_put", "pro_pool_day", "pro_pool_txs_unread", "pro_pool_purge", "pro_pool_health"]);

let store: ProStore | null = null;
let storeKey = "";
const backoff = createProStoreBackoff();
let consecutivePurgeLag = 0;
let lastHealthAt = 0;
let lastHealth: StoreHealth | null = null;

/** Dedicated market-data Supabase target when set (`PRO_POOLS_SUPABASE_*`), else the shared deployment DB. */
export function proStoreTarget(env: NodeJS.ProcessEnv = process.env): Readonly<{ target?: RpcTarget; dedicated: boolean }> | null {
  const dedUrl = env.PRO_POOLS_SUPABASE_URL?.trim().replace(/\/+$/u, "");
  const dedKey = env.PRO_POOLS_SUPABASE_ANON_KEY?.trim();
  const dedSecret = (env.PRO_POOLS_APP_SECRET ?? env.BETA_APP_SECRET)?.trim();
  if (dedUrl && dedKey && dedSecret) return { target: { url: dedUrl, anonKey: dedKey, secret: dedSecret }, dedicated: true };
  if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.BETA_APP_SECRET) return { dedicated: false };
  return null;
}

/** Open by default; `RYNTRA_PRO_POOLS_INDEXER=closed` pauses cron writes without closing DLMM Pro reads. */
export function proPoolsIndexerOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.RYNTRA_PRO_POOLS_INDEXER ?? "").trim().toLowerCase() !== "closed";
}

/** The deployment's store; null where it has none, or while it rests after not answering. */
export function proStore(now: number = Date.now()): ProStore | null {
  const cfg = proStoreTarget();
  if (!cfg) return null;
  const key = cfg.dedicated ? `${cfg.target!.url}:${cfg.target!.anonKey.slice(-8)}` : "shared";
  if (storeKey && storeKey !== key) {
    backoff.reset();
    store = null;
  }
  if (backoff.isResting(now)) return null;
  if (!store || storeKey !== key) {
    storeKey = key;
    store = createSupabaseProStore((fn, args) =>
      rpcResult("pro-pools", fn, args, {
        ...(INDEXER_ONLY.has(fn) ? { timeoutMs: INDEXER_WAIT_MS } : {}),
        ...(cfg.target ? { target: cfg.target } : {}),
      }),
    );
  }
  return store;
}

/** The store did not answer: yield to money/auth workloads with bounded exponential back-off (30s -> 2m -> 5m). */
export function restProStore(now: number = Date.now()): void {
  backoff.recordFailure(now);
}

/** The store answered cleanly: clear back-off so the next outage starts at 30s even on read-only instances. */
export function noteProStoreOk(startedAt?: number): void {
  backoff.recordSuccess(startedAt);
}

/** One step of the network's indexer (`./indexer.server.ts`); it does nothing where another runs or the store is away. */
export async function runProPoolsStep(network: EarnProNetwork): Promise<StepReport & Readonly<{ health?: StoreHealth | null }>> {
  const now = Date.now();
  const kept = proStore(now);
  const report: StepReport = kept
    ? await indexerStep({ network, store: kept, source: nodeTapeSource(network), pools: async () => (await readProPools(network)).pools })
    : { ran: false, reason: "store", leased: false, pools: 0, lists: 0, unlisted: 0, listed: 0, read: 0, lost: 0, counted: 0, purged: 0, ms: 0 };

  if (kept && (report.reason === "store" || (report.failed && /timeout|unavailable|wait/i.test(report.failed) && !poolSlow(report)))) {
    restProStore(Date.now());
  } else if (kept && !report.failed && (report.ran || report.reason === "lease")) {
    noteProStoreOk(now);
  }

  /* Alert operator (throttled in lib/monitor.ts) on DB trouble, slow steps, backlog, or purge lag. */
  if (report.failed) {
    void reportError("pro-pools:indexer-failed", new Error(`pro-pools step failed (${network}): ${report.failed}`), {
      network,
      ms: report.ms,
      uncounted: report.uncounted ?? 0,
      unwritten: report.unwritten ?? 0,
    });
  } else if (report.ran && (report.ms >= SLOW_STEP_MS || (report.uncounted ?? 0) > 5 || (report.unwritten ?? 0) > 5)) {
    void reportError("pro-pools:indexer-slow", new Error(`pro-pools step slow/backlog (${network}): ${report.ms}ms`), {
      network,
      ms: report.ms,
      uncounted: report.uncounted ?? 0,
      unwritten: report.unwritten ?? 0,
    });
  }
  if (report.ran && report.purged >= PURGE_LAG_CEILING * 3) {
    consecutivePurgeLag += 1;
    if (consecutivePurgeLag >= 3) {
      void reportError("pro-pools:purge-lag", new Error(`pro-pools purge lagging (${network}): ${report.purged} rows/step`), {
        network,
        purged: report.purged,
        consecutivePurgeLag,
      });
    }
  } else if (report.ran) {
    consecutivePurgeLag = 0;
  }

  /* Periodic v6 DB size check (every 10m; no-op returning null until v6 migration is applied). */
  let health = lastHealth;
  if (kept?.health && report.ran && Date.now() - lastHealthAt >= HEALTH_EVERY_MS) {
    lastHealthAt = Date.now();
    health = await kept.health(network).catch(() => null);
    lastHealth = health;
    if (health && (health.tableBytes > TABLE_ALERT_BYTES || health.dbBytes > DB_ALERT_BYTES)) {
      void reportError("pro-pools:db-size", new Error(`pro_pool_txs=${Math.round(health.tableBytes / 1048576)}MB db=${Math.round(health.dbBytes / 1048576)}MB`), {
        network,
        ...health,
      });
    }
  }

  /* One line a step in the function's log: that the indexer runs, and what it costs. */
  console.info(stepLine(network, report));
  return health ? { ...report, health } : report;
}
