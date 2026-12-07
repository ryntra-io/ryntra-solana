/**
 * Honest scope:
 * - GeckoTerminal tracks DLMM Pro pools' 24h USD volume and swap counts (`buys`, `sells`, `buyers`, `sellers`),
 *   giving every active pool beyond slot 64 live market activity without touching Supabase or Helius RPC.
 * - GeckoTerminal does NOT expose DLMM Pro limit-order fills or fee splits (`lp` vs `orders` vs `protocol`); those
 *   fields stay honestly `null` / zero so the UI shows volume & trades without fabricating fee splits.
 * - With Ryntra's CoinGecko key the batch is read from the paid on-chain API inside the one CoinGecko budget;
 *   the keyless GeckoTerminal read below stays the spare.
 * - Strictly rate-capped (3-minute TTL per pool, max 4 batch requests per refresh = 120 tail pools) so spot charts
 *   are never starved.
 */

import { GECKOTERMINAL_PUBLIC_BASE } from "../coingecko/access.ts";
import { readOnchainPro } from "../coingecko/client.server.ts";
import type { ProPoolRow } from "./model.ts";
import { STATS_HOURS, type ProDayEntry, type ProPoolStats, type TwoCoins } from "./tape.ts";

/* The public address; with Ryntra's CoinGecko key the same path is asked of the paid on-chain API first
   (`…/api/v3/onchain/networks/solana/pools/multi`), this keyless way the spare. */
const GECKO_MULTI_BASE = `${GECKOTERMINAL_PUBLIC_BASE}/networks/solana/pools/multi`;
const CACHE_TTL_MS = 3 * 60_000;
const STALE_TTL_MS = 15 * 60_000;
const CHUNK_SIZE = 30;
const MAX_CHUNKS_PER_CALL = 4;
const MAX_CACHE_ENTRIES = 1_000;
const FETCH_TIMEOUT_MS = 4_500;
const COOLDOWN_ON_429_MS = 90_000;

const ZERO_COINS: TwoCoins = Object.freeze({ xRaw: "0", yRaw: "0", usd: null });

type Cached = Readonly<{ at: number; entry: ProDayEntry | null }>;
const cache = new Map<string, Cached>();
const inFlight = new Map<string, Promise<void>>();
let rateLimitedUntil = 0;

function cachePut(address: string, value: Cached): void {
  if (cache.has(address)) cache.delete(address);
  cache.set(address, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function nonNegNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function nonNegInt(value: unknown): number {
  const n = nonNegNum(value);
  return n === null ? 0 : Math.floor(n);
}

/** Pure parser for one GeckoTerminal pool resource → `ProDayEntry` (`state: "ready"`), or null when unreadable. */
export function geckoPoolToDayEntry(item: unknown, now: number): ProDayEntry | null {
  if (!item || typeof item !== "object") return null;
  const attrs = (item as { attributes?: unknown }).attributes;
  if (!attrs || typeof attrs !== "object") return null;
  const a = attrs as Record<string, unknown>;
  const pool = typeof a.address === "string" && a.address.length >= 32 ? a.address : null;
  if (!pool) return null;

  const vol24 = nonNegNum((a.volume_usd as Record<string, unknown> | undefined)?.h24);
  const tx24 = ((a.transactions as Record<string, unknown> | undefined)?.h24 ?? {}) as Record<string, unknown>;
  const buys = nonNegInt(tx24.buys);
  const sells = nonNegInt(tx24.sells);
  const buyers = nonNegInt(tx24.buyers);
  const sellers = nonNegInt(tx24.sellers);
  const count = buys + sells;
  const wallets = Math.max(buyers, sellers);

  if (vol24 === null && count === 0) return null;

  const nowIso = new Date(now).toISOString();
  const fromIso = new Date(now - STATS_HOURS * 3_600_000).toISOString();
  const stats: ProPoolStats = {
    hours: STATS_HOURS,
    from: fromIso,
    to: nowIso,
    whole: false,
    trades: { count, buys, sells, wallets },
    volume: { coinRaw: "0", quoteRaw: "0", usd: vol24 ?? 0 },
    fees: {
      total: ZERO_COINS,
      lp: ZERO_COINS,
      orders: ZERO_COINS,
      protocol: ZERO_COINS,
      referral: ZERO_COINS,
      partner: ZERO_COINS,
    },
    orders: {
      placed: 0,
      fillingTrades: 0,
      filled: 0,
      partial: 0,
      unfilled: 0,
      unknown: 0,
      bonusEarned: ZERO_COINS,
      bonusPaid: ZERO_COINS,
      referralPaid: ZERO_COINS,
    },
    price: { first: null, last: null },
  };
  return {
    pool,
    state: "ready",
    at: nowIso,
    depth: { from: fromIso, checked: nowIso, transactions: count, whole: false, stop: "window" },
    stats,
  };
}

/** Reads 24h volume/trades for tail DLMM Pro pools from GeckoTerminal in batches of 30; never throws. */
export async function readGeckoProDays(
  rows: readonly ProPoolRow[],
  now: number = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<ReadonlyMap<string, ProDayEntry>> {
  const out = new Map<string, ProDayEntry>();
  if (rows.length === 0) return out;

  const missing: string[] = [];
  for (const row of rows) {
    const hit = cache.get(row.address);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      if (hit.entry) out.set(row.address, hit.entry);
    } else {
      if (hit && now - hit.at < STALE_TTL_MS && hit.entry) out.set(row.address, hit.entry);
      missing.push(row.address);
    }
  }

  if (missing.length === 0 || now < rateLimitedUntil) return out;

  const chunks: string[][] = [];
  for (let i = 0; i < missing.length && chunks.length < MAX_CHUNKS_PER_CALL; i += CHUNK_SIZE) {
    chunks.push(missing.slice(i, i + CHUNK_SIZE));
  }

  for (const chunk of chunks) {
    if (now < rateLimitedUntil) break;
    const key = [...chunk].sort().join(",");
    let pending = inFlight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const url = `${GECKO_MULTI_BASE}/${chunk.map(encodeURIComponent).join(",")}`;
          const paid = await readOnchainPro(url, { priority: "read", fetcher, timeoutMs: FETCH_TIMEOUT_MS });
          let body: { data?: unknown } | null;
          if (paid?.ok) body = paid.body as { data?: unknown } | null;
          /* A refusal keeps what is held, as the keyless read's does below; an unreadable body is an empty batch. */
          else if (paid?.code === "NOT_FOUND") return;
          else if (paid) body = null;
          else {
            const res = await fetcher(url, {
              headers: { accept: "application/json;version=20230302" },
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (res.status === 429) {
              rateLimitedUntil = now + COOLDOWN_ON_429_MS;
              return;
            }
            if (!res.ok) return;
            body = (await res.json().catch(() => null)) as { data?: unknown } | null;
          }
          const items = Array.isArray(body?.data) ? body.data : [];
          const seen = new Set<string>();
          for (const item of items) {
            const entry = geckoPoolToDayEntry(item, now);
            if (!entry) continue;
            seen.add(entry.pool);
            cachePut(entry.pool, { at: now, entry });
          }
          for (const address of chunk) {
            if (!seen.has(address)) cachePut(address, { at: now, entry: null });
          }
        } catch {
          /* Network hiccup: keep any stale cached entries and move on quietly. */
        } finally {
          inFlight.delete(key);
        }
      })();
      inFlight.set(key, pending);
    }
    await pending;
    for (const address of chunk) {
      const hit = cache.get(address);
      if (hit?.entry) out.set(address, hit.entry);
    }
  }
  return out;
}

/** Test helper to clear the in-memory cache and rate-limit cooldown. */
export function resetGeckoProDaysCache(): void {
  cache.clear();
  inFlight.clear();
  rateLimitedUntil = 0;
}
