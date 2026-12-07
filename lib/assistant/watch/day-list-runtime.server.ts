/**
 * Production runtime for the futures day-list watch pass:
 * - Reads Phoenix market metrics ONCE per pass via `readFuturesBrief` (reusing the warmed shared brief store).
 * - Reads open Phoenix positions & exact liquidation prices across ALL subaccounts (cross + isolated) via
 *   `@ellipsis-labs/rise` (`lib/phoenix/margin.ts`).
 * - Attaches optional one-sentence `watch_explain` context (`createDayListExplainer`).
 * - Delivers newly queued Telegram/push outbox rows through the shared monitoring outbox.
 */

import { readFuturesBrief } from "../../futures-brief/read.server.ts";
import type { GuardStore } from "../../guard/store.ts";
import { deliverOutbox } from "../../monitoring/service.server.ts";
import { marketParamsFrom, spotParamsFrom } from "../../phoenix/margin.ts";
import { marketsFrom } from "../../phoenix/market-data.ts";
import { getJson } from "../../phoenix/read.server.ts";
import { createDayListExplainer } from "../day-list-explain.server.ts";
import type { OpenPositionRisk } from "./day-list-evaluate.ts";
import {
  indexMarketsBySymbol,
  normalizeWatchSymbol,
  positionsFromTraderState,
  type PhoenixMarginContext,
} from "./day-list-phoenix.ts";
import { runDayListWatchPass, type DayListPassReport } from "./day-list-run.ts";
import { onlyRows } from "./runtime.server.ts";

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

async function readOwnerPositions(owner: string, ctx: PhoenixMarginContext): Promise<ReadonlyMap<string, OpenPositionRisk> | null> {
  const state = await getJson(`/v1/trader/state/${encodeURIComponent(owner)}?traderPdaIndex=0`);
  if (!state.ok) {
    /* HTTP 404 means this wallet has no Phoenix trader state yet (verified zero positions), not a transient failure. */
    return state.code === "NOT_FOUND" ? new Map() : null;
  }
  return positionsFromTraderState(state.value, ctx);
}

export async function runDayListWatches(store: GuardStore): Promise<DayListPassReport> {
  let marginCtxPromise: Promise<PhoenixMarginContext | null> | null = null;
  const getMarginCtx = () => {
    marginCtxPromise ??= readPhoenixMarginContext().catch(() => null);
    return marginCtxPromise;
  };

  return runDayListWatchPass({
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
      return readOwnerPositions(owner, ctx);
    },
    explain: createDayListExplainer({ store }),
    deliver: (rows, atMs) => deliverOutbox(onlyRows(store, rows), atMs),
  });
}
