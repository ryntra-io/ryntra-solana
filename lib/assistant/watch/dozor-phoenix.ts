/**
 * Pure multi-subaccount Phoenix position & stop-loss extractor for Dozor.
 *
 * Inspects every subaccount (cross = 0 and isolated > 0) of a Phoenix trader state snapshot:
 * - computes exact liquidation prices via `@ellipsis-labs/rise` (`lib/phoenix/margin.ts`),
 * - checks whether each open position has an active stop-loss (conditional SL trigger OR active `isStopLoss` resting order),
 * - normalizes all symbols to canonical uppercase,
 * - fails closed (`null`) if the snapshot or any subaccount is malformed, any open position lacks a mark price,
 *   or any subaccount has `spotUnvalued` — preserving hysteresis rather than falsely wiping state.
 */

import { liquidationPricesOf, marginAccountFrom } from "../../phoenix/margin.ts";
import { num } from "../../phoenix/market-data.ts";
import { liquidationDistancePct } from "./day-list-evaluate.ts";
import { normalizeWatchSymbol, type PhoenixMarginContext } from "./day-list-phoenix.ts";

export type DozorPerpPosition = Readonly<{
  symbol: string;
  side: "long" | "short";
  markUsd: number;
  liquidationUsd: number | null;
  hasStop: boolean;
}>;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const ACTIVE_STATUSES = new Set(["open", "active", "pending"]);

function parseSignedLots(raw: unknown): bigint | null {
  if (typeof raw === "string" && /^-?\d{1,30}$/.test(raw.trim())) return BigInt(raw.trim());
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return BigInt(raw);
  return null;
}

function hasActiveConditionalStop(rawPosition: Json): boolean {
  const list = rawPosition.conditionalStopLossTriggers;
  if (!Array.isArray(list)) return false;
  for (const entry of list) {
    if (!isObject(entry)) continue;
    const status = typeof entry.status === "string" ? entry.status.toLowerCase() : "active";
    if (ACTIVE_STATUSES.has(status)) return true;
  }
  return false;
}

function stopSymbolsInSubaccount(sub: Json): ReadonlySet<string> {
  const out = new Set<string>();
  if (Array.isArray(sub.positions)) {
    for (const pos of sub.positions) {
      if (!isObject(pos) || typeof pos.symbol !== "string") continue;
      if (hasActiveConditionalStop(pos)) out.add(normalizeWatchSymbol(pos.symbol));
    }
  }
  if (Array.isArray(sub.orders)) {
    for (const group of sub.orders) {
      if (!isObject(group) || typeof group.symbol !== "string" || !Array.isArray(group.orders)) continue;
      const key = normalizeWatchSymbol(group.symbol);
      for (const order of group.orders) {
        if (!isObject(order) || order.change === "closed") continue;
        if (typeof order.status === "string" && !ACTIVE_STATUSES.has(order.status.toLowerCase())) continue;
        const left = parseSignedLots(order.sizeRemainingLots);
        if (left !== null && left <= 0n) continue;
        if (order.isStopLoss === true) {
          out.add(key);
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Extracts all open Phoenix perpetual positions across all subaccounts along with stop-loss presence.
 * Returns `null` on malformed payload, unparseable lots, missing mark price for an open position,
 * or unvalued spot collateral so callers preserve prior state.
 */
export function openPositionsWithStopsFromTraderState(
  stateValue: unknown,
  ctx: PhoenixMarginContext,
): ReadonlyMap<string, DozorPerpPosition> | null {
  if (!isObject(stateValue) || !isObject(stateValue.snapshot) || !Array.isArray(stateValue.snapshot.subaccounts)) {
    return null;
  }
  const rawSubs = stateValue.snapshot.subaccounts;
  if (rawSubs.length === 0) return new Map();

  const subByIndex = new Map<number, Json>();
  for (const sub of rawSubs) {
    if (!isObject(sub)) return null;
    const idx = num(sub.subaccountIndex);
    if (idx === null || !Number.isInteger(idx) || idx < 0) return null;
    subByIndex.set(idx, sub);
  }
  if (subByIndex.size === 0) return null;

  const out = new Map<string, DozorPerpPosition>();
  for (const [idx, rawSub] of subByIndex.entries()) {
    let account: ReturnType<typeof marginAccountFrom>;
    let liqsBySym: Map<string, number | null>;
    try {
      account = marginAccountFrom(stateValue, ctx.spot, idx);
      if (!account) return null;
      if (account.spotUnvalued) return null;
      const liqs = liquidationPricesOf(ctx.params, account);
      liqsBySym = new Map<string, number | null>();
      for (const [sym, price] of liqs.entries()) {
        liqsBySym.set(normalizeWatchSymbol(sym), price);
      }
    } catch {
      return null;
    }

    const stops = stopSymbolsInSubaccount(rawSub);
    for (const m of account.subaccount.markets) {
      const lots = parseSignedLots(m.position?.basePositionLots ?? "0");
      if (lots === null) return null;
      if (lots === 0n) continue;
      const key = normalizeWatchSymbol(m.symbol);
      const markUsd = ctx.markBySymbol.get(key) ?? null;
      if (markUsd === null || !(markUsd > 0)) return null;
      const rawLiq = liqsBySym.get(key) ?? null;
      const liquidationUsd = rawLiq !== null && rawLiq > 0 ? rawLiq : null;
      const candidate: DozorPerpPosition = {
        symbol: key,
        side: lots > 0n ? "long" : "short",
        markUsd,
        liquidationUsd,
        hasStop: stops.has(key),
      };
      const prior = out.get(key);
      if (!prior) {
        out.set(key, candidate);
      } else {
        /* Prefer the closer liquidation risk; if tied/absent, prefer the unprotected subaccount so side matches the no-stop warning. */
        const dPrev =
          prior.liquidationUsd !== null
            ? liquidationDistancePct({ symbol: prior.symbol, side: prior.side, markUsd: prior.markUsd, liquidationUsd: prior.liquidationUsd })
            : null;
        const dNext =
          candidate.liquidationUsd !== null
            ? liquidationDistancePct({ symbol: candidate.symbol, side: candidate.side, markUsd: candidate.markUsd, liquidationUsd: candidate.liquidationUsd })
            : null;
        const closer =
          dNext !== null && (dPrev === null || dNext < dPrev)
            ? true
            : dNext === null && dPrev === null && !candidate.hasStop && prior.hasStop;
        const mergedHasStop = prior.hasStop && candidate.hasStop;
        out.set(key, { ...(closer ? candidate : prior), hasStop: mergedHasStop });
      }
    }
  }
  return out;
}
