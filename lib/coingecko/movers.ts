/**
 * The market's movement from CoinGecko — types and parsing, no network.
 *
 *  - `/coins/top_gainers_losers` — the coins that rose and fell most (paid plan only);
 *  - `/onchain/networks/solana/trending_pools`, `/onchain/networks/solana/new_pools` — Solana pools that trend and that
 *    were just made (keyless too, through GeckoTerminal's public API);
 *  - `/onchain/pools/megafilter?networks=solana` — pools by the filters the caller names (paid plan only).
 * Unknown is null, never zero.
 */

import { numberOf, timeOf } from "./derivatives.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = 200): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value.trim() : null;
}

function nonNegative(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n >= 0 ? n : null;
}

function positive(value: unknown): number | null {
  const n = numberOf(value);
  return n !== null && n > 0 ? n : null;
}

/* ------------------------------------------------------------------ gainers and losers */

export type CoinMove = Readonly<{
  id: string;
  symbol: string | null;
  name: string | null;
  image: string | null;
  rank: number | null;
  priceUsd: number | null;
  volume24hUsd: number | null;
  /** The move over the asked window, per cent. */
  changePercent: number | null;
}>;

export type TopMovers = Readonly<{ gainers: readonly CoinMove[]; losers: readonly CoinMove[] }>;

/** The windows `/coins/top_gainers_losers` takes. */
export const MOVER_WINDOWS = ["1h", "24h", "7d", "14d", "30d", "60d", "1y"] as const;
export type MoverWindow = (typeof MOVER_WINDOWS)[number];

function moveOf(raw: unknown, window: MoverWindow): CoinMove | null {
  if (!isObject(raw)) return null;
  const id = text(raw.id, 120);
  if (!id) return null;
  return {
    id,
    symbol: text(raw.symbol, 40),
    name: text(raw.name, 120),
    image: text(raw.image, 500),
    rank: positive(raw.market_cap_rank),
    priceUsd: positive(raw.usd),
    volume24hUsd: nonNegative(raw.usd_24h_vol),
    changePercent: numberOf(raw[`usd_${window}_change`]),
  };
}

/** `/coins/top_gainers_losers?vs_currency=usd&duration=<window>`; null when the body is not that answer. */
export function parseTopMovers(body: unknown, window: MoverWindow = "24h"): TopMovers | null {
  if (!isObject(body) || (!Array.isArray(body.top_gainers) && !Array.isArray(body.top_losers))) return null;
  const list = (raw: unknown) => (Array.isArray(raw) ? raw.map((item) => moveOf(item, window)).filter((item): item is CoinMove => item !== null) : []);
  return { gainers: list(body.top_gainers), losers: list(body.top_losers) };
}

/* ------------------------------------------------------------------ pools */

export type Windows = Readonly<{ m5: number | null; h1: number | null; h6: number | null; h24: number | null }>;

export type OnchainPool = Readonly<{
  address: string;
  name: string | null;
  /** The DEX's id (`meteora`, `pump-fun`, `raydium-clmm`, …). */
  dex: string | null;
  /** The pool's coins by mint. */
  baseMint: string | null;
  quoteMint: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  liquidityUsd: number | null;
  volumeUsd: Windows;
  changePercent: Windows;
  buys24h: number | null;
  sells24h: number | null;
  /** The wallets that traded in the day, as the source counts them (`transactions.h24.unique_traders`, beside `buyers` and `sellers`). */
  traders24h: number | null;
  createdAt: number | null;
}>;

const NETWORK_PREFIX = /^[a-z0-9-]+_/;

/** `solana_<mint>` → `<mint>`. */
function idOf(relationship: unknown): string | null {
  if (!isObject(relationship) || !isObject(relationship.data)) return null;
  const id = text(relationship.data.id, 160);
  return id ? id.replace(NETWORK_PREFIX, "") : null;
}

function windows(raw: unknown, signed: boolean): Windows {
  const value = isObject(raw) ? raw : {};
  const read = signed ? numberOf : nonNegative;
  return { m5: read(value.m5), h1: read(value.h1), h6: read(value.h6), h24: read(value.h24) };
}

/** One pool of an on-chain answer (JSON:API resource); null when it is not one. */
export function parseOnchainPool(raw: unknown): OnchainPool | null {
  if (!isObject(raw) || !isObject(raw.attributes)) return null;
  const a = raw.attributes;
  const address = text(a.address, 64);
  if (!address) return null;
  const rel = isObject(raw.relationships) ? raw.relationships : {};
  const day = isObject(a.transactions) && isObject(a.transactions.h24) ? a.transactions.h24 : null;
  return {
    address,
    name: text(a.name),
    dex: idOf(rel.dex),
    baseMint: idOf(rel.base_token),
    quoteMint: idOf(rel.quote_token),
    priceUsd: positive(a.base_token_price_usd),
    fdvUsd: nonNegative(a.fdv_usd),
    marketCapUsd: nonNegative(a.market_cap_usd),
    liquidityUsd: nonNegative(a.reserve_in_usd),
    volumeUsd: windows(a.volume_usd, false),
    changePercent: windows(a.price_change_percentage, true),
    buys24h: day ? nonNegative(day.buys) : null,
    sells24h: day ? nonNegative(day.sells) : null,
    traders24h: day ? nonNegative(day.unique_traders) : null,
    createdAt: timeOf(a.pool_created_at),
  };
}

/** A list of pools (`{ data: [...] }`); null when the body is not one. */
export function parseOnchainPools(body: unknown): readonly OnchainPool[] | null {
  if (!isObject(body) || !Array.isArray(body.data)) return null;
  return body.data.map(parseOnchainPool).filter((pool): pool is OnchainPool => pool !== null);
}

/** The filters of `/onchain/pools/megafilter` Ryntra asks with (more — liquidity, age — once read against the paid answer). */
export type MegafilterQuery = Readonly<{
  dexes?: readonly string[];
  sort?: "h24_volume_usd_desc" | "h24_tx_count_desc" | "pool_created_at_desc";
  page?: number;
}>;

/** The path of a megafilter read on Solana (stable key: filters in one order). */
export function megafilterPath(query: MegafilterQuery = {}): string {
  const params = new URLSearchParams({ networks: "solana" });
  if (query.dexes?.length) params.set("dexes", [...query.dexes].sort().join(","));
  params.set("sort", query.sort ?? "h24_volume_usd_desc");
  params.set("page", String(Math.max(1, Math.floor(query.page ?? 1))));
  return `/onchain/pools/megafilter?${params.toString()}`;
}
