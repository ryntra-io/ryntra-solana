/**
 * Pure Phoenix market-indexing and multi-subaccount position extraction helpers for the futures day-list watch pass.
 * Kept free of server/account I/O so production runtime (`day-list-runtime.server.ts`) and Node ESM unit tests
 * exercise the exact same uppercase normalization and cross+isolated liquidation extraction logic.
 */

import type { MarketMetrics } from "../../futures-brief/types.ts";
import { liquidationPricesOf, marginAccountFrom, type marketParamsFrom, type spotParamsFrom } from "../../phoenix/margin.ts";
import { num } from "../../phoenix/market-data.ts";
import { liquidationDistancePct, type OpenPositionRisk } from "./day-list-evaluate.ts";

/** Canonical uppercase lookup key matching `day-list-store.ts` (`^[A-Z0-9]{1,20}$`). */
export function normalizeWatchSymbol(symbol: string): string {
  return symbol.trim().toUpperCase();
}

export type PhoenixMarginContext = Readonly<{
  params: ReturnType<typeof marketParamsFrom>;
  spot: ReturnType<typeof spotParamsFrom>;
  markBySymbol: ReadonlyMap<string, number>;
}>;

function parseSignedLots(raw: unknown): bigint | null {
  if (typeof raw === "string" && /^-?\d{1,30}$/.test(raw.trim())) return BigInt(raw.trim());
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return BigInt(raw);
  return null;
}

/**
 * Extracts all open Phoenix positions across every subaccount (cross = 0 and isolated > 0) of a trader state snapshot,
 * keyed by canonical uppercase symbol. Returns `null` when any subaccount with collateral/positions could not be
 * valued reliably (so hysteresis is preserved rather than wiped on partial reads).
 */
export function positionsFromTraderState(
  stateValue: unknown,
  ctx: PhoenixMarginContext,
): ReadonlyMap<string, OpenPositionRisk> | null {
  const snapshot =
    typeof stateValue === "object" && stateValue !== null && "snapshot" in stateValue
      ? (stateValue as { snapshot?: unknown }).snapshot
      : null;
  if (typeof snapshot !== "object" || snapshot === null || !("subaccounts" in snapshot) || !Array.isArray((snapshot as { subaccounts?: unknown }).subaccounts)) {
    return null;
  }
  const rawSubs = (snapshot as { subaccounts: unknown[] }).subaccounts;
  const indices: number[] = [];
  for (const sub of rawSubs) {
    if (typeof sub === "object" && sub !== null && "subaccountIndex" in sub) {
      const idx = num((sub as { subaccountIndex?: unknown }).subaccountIndex);
      if (idx !== null && Number.isInteger(idx) && idx >= 0) indices.push(idx);
    }
  }
  if (indices.length === 0) return new Map();

  const out = new Map<string, OpenPositionRisk>();
  for (const idx of indices) {
    let account: ReturnType<typeof marginAccountFrom>;
    let liqsBySym: Map<string, number | null>;
    try {
      account = marginAccountFrom(stateValue, ctx.spot, idx);
      if (!account) continue;
      if (account.spotUnvalued) return null;
      const liqs = liquidationPricesOf(ctx.params, account);
      liqsBySym = new Map<string, number | null>();
      for (const [sym, price] of liqs.entries()) {
        liqsBySym.set(normalizeWatchSymbol(sym), price);
      }
    } catch {
      return null;
    }
    for (const m of account.subaccount.markets) {
      const lots = parseSignedLots(m.position?.basePositionLots ?? "0");
      if (lots === null || lots === 0n) continue;
      const key = normalizeWatchSymbol(m.symbol);
      const markUsd = ctx.markBySymbol.get(key) ?? null;
      const liquidationUsd = liqsBySym.get(key) ?? null;
      if (markUsd === null || liquidationUsd === null || !(liquidationUsd > 0)) continue;
      const candidate: OpenPositionRisk = {
        symbol: key,
        side: lots > 0n ? "long" : "short",
        markUsd,
        liquidationUsd,
      };
      const prior = out.get(key);
      if (!prior) {
        out.set(key, candidate);
      } else {
        const dPrev = liquidationDistancePct(prior);
        const dNext = liquidationDistancePct(candidate);
        if (dNext !== null && (dPrev === null || dNext < dPrev)) {
          out.set(key, candidate);
        }
      }
    }
  }
  return out;
}

export function indexMarketsBySymbol(markets: readonly MarketMetrics[]): ReadonlyMap<string, MarketMetrics> {
  const map = new Map<string, MarketMetrics>();
  for (const m of markets) {
    map.set(normalizeWatchSymbol(m.symbol), m);
  }
  return map;
}
