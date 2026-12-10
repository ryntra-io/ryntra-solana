/**
 * CoinGecko's price of the asset a futures agent is about to enter, for the price check (`./plan-mode.ts`
 * `priceCheck`). The asset is found by Phoenix's own row in CoinGecko's derivatives board (the board the brief already
 * reads, shared); then, in order:
 * - a coin: CoinGecko's price of the coin (`/simple/price`), with the time CoinGecko last updated it;
 * - else the same asset's last price on the other venues CoinGecko lists, their median, at the oldest of their reads;
 * - else, for a real-world asset, its tokenized market's price.
 * None — null, and the agent does not enter. Never throws.
 */

import { assetKey } from "../coingecko/derivatives.ts";
import { readCoinPrice, readRwa, readVenueBoard } from "../coingecko/readers.server.ts";
import { phoenixTicker, venuesOf } from "../futures-brief/context.ts";
import type { ReferencePrice } from "./plan-mode.ts";

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2]! : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
};

export async function readReferencePrice(symbol: string, now: () => number = Date.now): Promise<ReferencePrice | null> {
  try {
    const board = await readVenueBoard({ priority: "read" });
    const ticker = phoenixTicker(board, symbol);
    if (!ticker) return null;
    if (ticker.coinId) {
      const read = await readCoinPrice(ticker.coinId, { priority: "read" });
      if (read.ok) return { priceUsd: read.value.priceUsd, at: read.value.updatedAt ?? read.readAt, source: "coingecko.price" };
    }
    const key = assetKey(ticker);
    if (key && !key.startsWith("base:")) {
      const rows = venuesOf(board, key, now()).filter((row) => row.priceUsd !== null);
      if (rows.length) return { priceUsd: median(rows.map((row) => row.priceUsd as number)), at: Math.min(...rows.map((row) => row.at)), source: "coingecko.venues" };
    }
    if (ticker.rwaId) {
      const read = await readRwa(ticker.rwaId, { priority: "read" });
      if (read.ok && read.value.priceUsd !== null && read.value.priceUsd > 0) return { priceUsd: read.value.priceUsd, at: read.value.updatedAt ?? read.readAt, source: "coingecko.rwa" };
    }
    return null;
  } catch {
    return null;
  }
}
