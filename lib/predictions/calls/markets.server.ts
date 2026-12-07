/**
 * The markets the call engine reads: the futures brief's own figures of every Phoenix market
 * (`lib/futures-brief/read.server.ts`) — price, the day's volatility and move, funding, levels, volume — and its
 * candidates. Null when the brief cannot be read now: then there is no call this round, and the next round asks again.
 */

import { readFuturesBrief } from "../../futures-brief/read.server.ts";
import type { CallMarket } from "./engine.ts";

export async function readCallMarkets(): Promise<readonly CallMarket[] | null> {
  const read = await readFuturesBrief({ sizeUsd: 1_000, riskUsd: 20 }).catch(() => null);
  if (!read?.ok) return null;
  const brief = read.value;
  const candidates = new Set(brief.candidates.map((candidate) => candidate.symbol));
  const out: CallMarket[] = [];
  for (const market of brief.markets) {
    if (!market.price || !market.volatilityDay) continue;
    out.push({
      symbol: market.symbol,
      price: market.price.value,
      volatilityDay: market.volatilityDay.value,
      move24h: market.move24h?.value ?? null,
      fundingAnnualPercent: market.fundingAnnualPercent?.value ?? null,
      levels: market.levels.map((level) => level.price.value),
      volume24hUsd: market.volume24hUsd?.value ?? null,
      aroundTheClock: market.assetClass === "crypto" && market.session.underlyingOpen !== false,
      candidate: candidates.has(market.symbol),
    });
  }
  return out;
}
