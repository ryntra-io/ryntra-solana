/**
 * Production runtime for the per-wallet Dozor pass:
 * - Reads Phoenix markets once per pass (`readFuturesBrief`) and multi-subaccount open positions with stops (`@ellipsis-labs/rise`).
 * - Reads wallet pari/prediction positions (`pariList(owner, {}, null, true)`).
 * - Batches ALL watched coins across all active wallets ONCE per pass via `readWatchMarkets` (Jupiter Price v3 + DexScreener
 *   for real 24h change %) and computes usual daily volatility from stored watch samples where available.
 * - Delivers newly queued Telegram/push outbox rows through the shared monitoring outbox.
 */

import { readFuturesBrief } from "../../futures-brief/read.server.ts";
import type { GuardStore } from "../../guard/store.ts";
import { deliverOutbox } from "../../monitoring/service.server.ts";
import { marketParamsFrom, spotParamsFrom } from "../../phoenix/margin.ts";
import { marketsFrom } from "../../phoenix/market-data.ts";
import { getJson } from "../../phoenix/read.server.ts";
import { pariList } from "../../predictions/pm-amm/bet/read.server.ts";
import { resolveJupiterCatalogEndpoint } from "../../solana/quotes.ts";
import { digestKey, NEWS_COLLECTION, NewsDigestSchema, type DigestStory } from "../news/store.ts";
import { indexMarketsBySymbol, normalizeWatchSymbol, type PhoenixMarginContext } from "./day-list-phoenix.ts";
import type { DozorCoinSnapshot } from "./dozor-evaluate.ts";
import { openPositionsWithStopsFromTraderState, type DozorPerpPosition } from "./dozor-phoenix.ts";
import { runDozorPass, type DozorPassReport } from "./dozor-run.ts";
import { readWatchMarkets } from "./reads.ts";
import { onlyRows } from "./runtime.server.ts";
import { readMarket } from "./store.ts";

async function readPhoenixMarginContext(): Promise<PhoenixMarginContext | null> {
  const [config, stats, assets] = await Promise.all([
    getJson("/v1/view/exchange/markets"),
    getJson("/v1/markets/stats/latest"),
    getJson("/v1/collateral/assets").then((res) => (res.ok ? res.value : null), () => null),
  ]);
  if (!config.ok || !stats.ok) return null;
  const params = marketParamsFrom(config.value, stats.value);
  const spot = spotParamsFrom(assets, params);
  const { markets } = marketsFrom(config.value, stats.value, Date.now());
  const markBySymbol = new Map<string, number>();
  for (const m of markets) {
    if (m.markPrice !== null && m.markPrice > 0) markBySymbol.set(normalizeWatchSymbol(m.symbol), m.markPrice);
  }
  return { params, spot, markBySymbol };
}

export async function readOwnerPerpsWithStops(
  owner: string,
  ctx: PhoenixMarginContext,
): Promise<ReadonlyMap<string, DozorPerpPosition> | null> {
  const state = await getJson(`/v1/trader/state/${encodeURIComponent(owner)}?traderPdaIndex=0`);
  if (!state.ok) {
    return state.code === "NOT_FOUND" ? new Map() : null;
  }
  return openPositionsWithStopsFromTraderState(state.value, ctx);
}

export async function readLatestNewsForMint(store: GuardStore, mint: string): Promise<DigestStory | null> {
  const raw = await store.collection<unknown>(NEWS_COLLECTION).get(digestKey(mint)).catch(() => null);
  const parsed = NewsDigestSchema.safeParse(raw);
  if (!parsed.success || parsed.data.stories.length === 0) return null;
  return parsed.data.stories[0] ?? null;
}

/**
 * Estimates usual daily move (%) from stored `market:<mint>` watch samples (>= 4 priced samples).
 * Returns null when insufficient history exists so Dozor falls back cleanly to the configured floor `movePct`.
 */
async function readUsualDailyPct(store: GuardStore, mint: string): Promise<number | null> {
  const rec = await readMarket(store, mint).catch(() => null);
  if (!rec || rec.samples.length < 4) return null;
  const prices = rec.samples.map((s) => s.price).filter((p): p is number => typeof p === "number" && Number.isFinite(p) && p > 0);
  if (prices.length < 4) return null;
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  if (!(lo > 0)) return null;
  const rangePct = ((hi - lo) / lo) * 100;
  return Number.isFinite(rangePct) && rangePct > 0 ? Math.round(rangePct * 10) / 10 : null;
}

/**
 * Reads live price, 24h % change (Jupiter Price v3 + DexScreener), usual daily range, and latest tagged news
 * for a batch of unique Solana mints. Returns a map keyed by mint.
 */
export async function readDozorCoinsBatch(
  store: GuardStore,
  mints: readonly string[],
): Promise<ReadonlyMap<string, DozorCoinSnapshot> | null> {
  const unique = [...new Set(mints)];
  if (unique.length === 0) return new Map();

  const endpoint = resolveJupiterCatalogEndpoint();
  const url = endpoint.tier === "pro" ? "https://api.jup.ag/price/v3" : "https://lite-api.jup.ag/price/v3";
  const marketRes = await readWatchMarkets(unique, {
    jupiter: { url, apiKey: endpoint.apiKey },
    clock: Date.now,
  }).catch(() => null);
  if (!marketRes) return null;

  const extras = await Promise.all(
    unique.map(async (mint) => {
      const [latestNews, usualDailyPct] = await Promise.all([
        readLatestNewsForMint(store, mint),
        readUsualDailyPct(store, mint),
      ]);
      return [mint, { latestNews, usualDailyPct }] as const;
    }),
  );
  const extraByMint = new Map(extras);

  const out = new Map<string, DozorCoinSnapshot>();
  for (const mint of unique) {
    const read = marketRes.reads.get(mint);
    if (!read || read.priceUsd === null || !(read.priceUsd > 0)) continue;
    const rawChange = read.changePct.h24;
    const change24hPct = rawChange !== null && Number.isFinite(rawChange) ? rawChange : null;
    const extra = extraByMint.get(mint);
    if (change24hPct === null && !extra?.latestNews) continue;
    out.set(mint, {
      mint,
      symbol: read.symbol ?? mint.slice(0, 4),
      priceUsd: read.priceUsd,
      change24hPct,
      usualDailyPct: extra?.usualDailyPct ?? null,
      latestNews: extra?.latestNews ?? null,
    });
  }
  return out;
}

export async function runDozorWatches(store: GuardStore): Promise<DozorPassReport> {
  let marginCtxPromise: Promise<PhoenixMarginContext | null> | null = null;
  const getMarginCtx = () => {
    marginCtxPromise ??= readPhoenixMarginContext().catch(() => null);
    return marginCtxPromise;
  };

  return runDozorPass({
    store,
    clock: Date.now,
    readMarkets: async () => {
      const read = await readFuturesBrief({ sizeUsd: 10_000, riskUsd: 100 });
      if (!read.ok) return null;
      return indexMarketsBySymbol(read.value.markets);
    },
    readPositions: async (owner) => {
      const ctx = await getMarginCtx();
      if (!ctx) return null;
      return readOwnerPerpsWithStops(owner, ctx);
    },
    readPariMine: async (owner) => {
      const res = await pariList(owner, {}, null, true).catch(() => null);
      if (!res || !res.ok) return null;
      return res.value.pari;
    },
    readCoins: async (mints) => readDozorCoinsBatch(store, mints),
    deliver: (rows, atMs) => deliverOutbox(onlyRows(store, rows), atMs),
    concurrency: process.env.RYNTRA_AGENT_FIXTURES === "1" ? 1 : undefined,
  });
}

export { readPhoenixMarginContext };
