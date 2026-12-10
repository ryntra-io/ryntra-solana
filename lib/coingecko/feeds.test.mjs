import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { megafilterPath, parseOnchainPools, parseTopMovers } from "./movers.ts";
import { parseInsights, parseNews } from "./news.ts";
import { parseRwa, parseRwaMarkets } from "./rwa.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

test("Solana's trending and new pools parse from the on-chain answer; mints without the network prefix", () => {
  for (const name of ["trending-pools.json", "new-pools.json"]) {
    const pools = parseOnchainPools(fixture(name));
    assert.equal(pools.length, 2, name);
    for (const pool of pools) {
      assert.match(pool.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
      assert.ok(pool.baseMint && !pool.baseMint.startsWith("solana_"));
      assert.ok(pool.dex);
      assert.ok(pool.createdAt > 0);
    }
  }
  const [first] = parseOnchainPools(fixture("trending-pools.json"));
  assert.equal(first.name, "INFINITE / SOL");
  assert.equal(first.quoteMint, "So11111111111111111111111111111111111111112");
  assert.equal(first.marketCapUsd, null, "a market cap the source sends as null stays null");
  assert.equal(first.volumeUsd.h24, 1936581.14834038);
  assert.equal(first.changePercent.m5, -2.503);
  assert.equal(first.buys24h, 25113);
  assert.equal(parseOnchainPools({ nope: true }), null);
});

test("gainers and losers (paid only) parse by the window asked; unknown stays null", () => {
  const body = {
    top_gainers: [{ id: "jupiter-exchange-solana", symbol: "jup", name: "Jupiter", image: "https://x/i.png", market_cap_rank: 70, usd: 0.5, usd_24h_vol: 1e8, usd_24h_change: 12.5 }],
    top_losers: [{ id: "bonk", symbol: "bonk", usd: null, usd_24h_change: "-9.1" }, { symbol: "no id" }],
  };
  const movers = parseTopMovers(body, "24h");
  assert.equal(movers.gainers[0].changePercent, 12.5);
  assert.equal(movers.gainers[0].rank, 70);
  assert.equal(movers.losers.length, 1);
  assert.equal(movers.losers[0].priceUsd, null);
  assert.equal(movers.losers[0].volume24hUsd, null);
  assert.equal(movers.losers[0].changePercent, -9.1);
  assert.equal(parseTopMovers(fixture("paid-only-refused.json")), null);
});

test("the megafilter path is one stable key on Solana", () => {
  assert.equal(megafilterPath(), "/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&page=1");
  assert.equal(megafilterPath({ dexes: ["pump-fun", "meteora"], sort: "pool_created_at_desc", page: 2 }), "/onchain/pools/megafilter?networks=solana&dexes=meteora%2Cpump-fun&sort=pool_created_at_desc&page=2");
});

test("news and insights (paid only) parse from a list or `{ data }`; a piece without a title or a link is dropped", () => {
  const news = parseNews({
    data: [
      { title: "SOL ETF flows", url: "https://news.example/a", image: "https://news.example/a.png", news_site: "Example", published_at: 1796140000, related_coin_ids: ["solana"] },
      { title: "no link" },
      { title: "bad link", url: "javascript:alert(1)" },
    ],
  });
  assert.equal(news.length, 1);
  assert.deepEqual(news[0], { title: "SOL ETF flows", url: "https://news.example/a", image: "https://news.example/a.png", source: "Example", publishedAt: 1796140000_000, coins: ["solana"] });
  const insights = parseInsights([{ coin_id: "solana", insight: "Open interest rose with price.", created_at: "2026-12-01T10:00:00Z" }, { coin_id: "x" }]);
  assert.deepEqual(insights, [{ coinId: "solana", coins: [], text: "Open interest rose with price.", detail: null, at: Date.parse("2026-12-01T10:00:00Z") }]);
  assert.equal(parseNews(fixture("paid-only-refused.json")), null);
});

test("RWA markets and one asset parse from the keyless answers", () => {
  const markets = parseRwaMarkets(fixture("rwas-markets.json"));
  const apple = markets.find((m) => m.id === "apple");
  assert.equal(apple.assetType, "stock");
  assert.ok(apple.priceUsd > 0);
  assert.ok(apple.updatedAt > 0);
  const gold = markets.find((m) => m.id === "gold");
  assert.equal(gold.assetType, "commodity");
  const one = parseRwa(fixture("rwa-apple.json"));
  assert.equal(one.id, "apple");
  assert.equal(one.name, "Apple");
  assert.equal(one.priceUsd, null, "the asset's own answer carries no market: null, not zero");
  assert.match(one.image, /^https:\/\//);
  assert.equal(parseRwaMarkets({}), null);
});

test("a pool's day of trading: buys, sells and the wallets that traded, as the source counts them", () => {
  /* The on-chain answer carries `unique_traders` beside `buyers` and `sellers` in every window (read 01.12.2026). */
  const raw = fixture("trending-pools.json").data[0].attributes.transactions.h24;
  assert.deepEqual(raw, { buys: 25113, sells: 19339, buyers: 7439, sellers: 6512, unique_traders: 9936 });
  const trending = parseOnchainPools(fixture("trending-pools.json"));
  assert.deepEqual(trending.map((pool) => pool.traders24h), [9936, 1464]);
  assert.deepEqual(parseOnchainPools(fixture("new-pools.json")).map((pool) => pool.traders24h), [24, 20]);
  assert.equal(trending[0].sells24h, 19339);
  const bare = parseOnchainPools({ data: [{ attributes: { address: "So11111111111111111111111111111111111111112", transactions: { h24: { buys: 1, sells: 2 } } } }] });
  assert.equal(bare[0].traders24h, null, "a count the source did not send is unknown, never zero");
});
