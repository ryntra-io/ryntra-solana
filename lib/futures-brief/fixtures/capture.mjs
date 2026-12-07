// Run from repo root: node lib/futures-brief/fixtures/capture.mjs
//
// The brief's fixtures from Phoenix's public API (no key): the markets and their stats, and for the markets
// the brief reads deep (`deepListOf`, as many as the route reads) the 5m and 1h candles, the book and the
// funding rates — the answers exactly as Phoenix sent them, gzipped. `quiet.json.gz` keeps the same read's markets that
// show no reason at all (their real answers), for the stand-aside verdict.
import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

import { PHOENIX_API_URL } from "../../phoenix/market-data.ts";
import { briefCandlesQuery, inputFrom } from "../assemble.ts";
import { BARS_1H, BARS_5M, DEEP_MAX, briefFrom, deepListOf, reasonsOf } from "../brief.ts";
import { catalogFrom } from "../classes.ts";
import { marketsFrom } from "../../phoenix/market-data.ts";

const DEEP = DEEP_MAX;
const dir = new URL(".", import.meta.url);

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* One read at a time, a breath apart; Phoenix's 429 is waited out and asked again. */
async function get(path) {
  for (let attempt = 0; ; attempt += 1) {
    await pause(150);
    const response = await fetch(`${PHOENIX_API_URL}${path}`, { headers: { accept: "application/json" } });
    if (response.status === 429 && attempt < 6) {
      await pause(1000 * 2 ** attempt);
      continue;
    }
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  }
}

const at = Date.now();
const config = await get("/v1/view/exchange/markets");
const stats = await get("/v1/markets/stats/latest");
const { markets } = marketsFrom(config, stats, at);
const symbols = deepListOf(markets, catalogFrom(config), at, DEEP);
const deep = {};
for (const symbol of symbols) {
  const s = encodeURIComponent(symbol);
  const candles5m = await get(`/v1/candles_v2/${s}?${briefCandlesQuery("5m", BARS_5M, at)}`);
  const candles1h = await get(`/v1/candles_v2/${s}?${briefCandlesQuery("1h", BARS_1H, at)}`);
  const book = await get(`/v1/view/orderbook/${s}?bypassExecutionBand=true`);
  const funding = await get(`/v1/funding/${s}/rates?limit=24`).catch(() => undefined);
  deep[symbol] = { candles5m, candles1h, book, ...(funding ? { funding } : {}) };
}
const snapshot = { at, config, stats, deep };
writeFileSync(new URL("snapshot.json.gz", dir), gzipSync(JSON.stringify(snapshot), { level: 9 }));

/* The quiet read: the deep markets with no reason at all, and only them. */
const input = inputFrom(snapshot, { sizeUsd: 10_000, riskUsd: 100 });
const quietSymbols = briefFrom(input)
  .markets.filter((metrics) => metrics.deep && reasonsOf(metrics).length === 0)
  .map((metrics) => metrics.symbol);
const keep = new Set(quietSymbols.map((symbol) => symbol.toLowerCase()));
const quiet = {
  at,
  config: config.filter((market) => keep.has(String(market.symbol).toLowerCase())),
  stats: { markets: stats.markets.filter((market) => keep.has(String(market.symbol).toLowerCase())) },
  deep: Object.fromEntries(Object.entries(deep).filter(([symbol]) => keep.has(symbol.toLowerCase()))),
};
writeFileSync(new URL("quiet.json.gz", dir), gzipSync(JSON.stringify(quiet), { level: 9 }));
console.log(JSON.stringify({ at: new Date(at).toISOString(), markets: markets.length, deep: symbols, quiet: quietSymbols }));
