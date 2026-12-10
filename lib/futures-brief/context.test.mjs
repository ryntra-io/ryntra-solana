// Run from repo root: node --test lib/futures-brief/context.test.mjs
//
// The market around a plan, by CoinGecko, from the layer's recorded answers (`lib/coingecko/fixtures`): the asset is
// found by Phoenix's own row; the other venues come fresh, the busiest first, ours never among them; the coin's place
// among the movers, the news that name it and its insight; a read that did not come is absent, never a zero; and the
// server read waits for nobody — a slow or failing source leaves its line out.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { FUNDING_VENUE_IDS, mergeFunding, parseDerivativesTickers, parseDerivativesVenue } from "../coingecko/derivatives.ts";
import { parseInsights, parseNews } from "../coingecko/news.ts";
import { CONTEXT_VENUES_SHOWN, CONTEXT_VENUE_MAX_AGE_MS, coinIdsOf, contextOf, contextShown, contextThin, mentions, phoenixTicker, symbolsOf } from "./context.ts";
import { readContextReads } from "./context.server.ts";

const fixture = (name) => JSON.parse(readFileSync(new URL(`../coingecko/fixtures/${name}`, import.meta.url), "utf8"));
const NOW = Date.UTC(2026, 11, 9, 10, 0, 0);

function boardAt(readAt) {
  const precise = parseDerivativesTickers(fixture("derivatives.json"));
  const venues = {};
  const times = {};
  for (const venue of FUNDING_VENUE_IDS) {
    const own = existsSync(new URL(`../coingecko/fixtures/venue-${venue}.json`, import.meta.url)) ? `venue-${venue}.json` : null;
    const tickers = own ? mergeFunding(parseDerivativesVenue(fixture(own), venue).tickers, precise) : precise.filter((ticker) => ticker.venue === venue);
    venues[venue] = tickers.length ? tickers : null;
    times[venue] = tickers.length ? readAt : null;
  }
  return { venues, times, readAt, stale: false };
}

const BOARD = boardAt(NOW - 60_000);
const MOVERS = {
  value: {
    gainers: [
      { id: "dogwifcoin", symbol: "wif", name: "dogwifhat", image: null, rank: 90, priceUsd: 1, volume24hUsd: 1, changePercent: 31.2 },
      { id: "bitcoin", symbol: "btc", name: "Bitcoin", image: null, rank: 1, priceUsd: 1, volume24hUsd: 1, changePercent: 9.5 },
    ],
    losers: [{ id: "solana", symbol: "sol", name: "Solana", image: null, rank: 5, priceUsd: 1, volume24hUsd: 1, changePercent: -12.25 }],
  },
  readAt: NOW - 120_000,
};
const NEWS = {
  value: [
    { title: "Bitcoin ETF flows turn positive", url: "https://example.com/a", image: null, source: "Wire", publishedAt: NOW - 3_600_000, coins: [] },
    { title: "Markets wait for the Fed", url: "https://example.com/b", image: null, source: "Wire", publishedAt: NOW - 7_200_000, coins: ["bitcoin"] },
    { title: "BTC miners sell", url: "https://example.com/c", image: null, source: "Wire", publishedAt: NOW - 2 * 86_400_000, coins: [] },
    { title: "Solana fees fall", url: "https://example.com/d", image: null, source: "Wire", publishedAt: NOW - 600_000, coins: [] },
  ],
  readAt: NOW - 300_000,
};
const INSIGHTS = { value: [{ coinId: "bitcoin", coins: ["bitcoin"], text: "Spot ETF inflows lifted the price.", detail: null, at: NOW - 3_600_000 }], readAt: NOW - 300_000 };

/* CoinGecko's own examples (`/reference/news`, `/reference/insights`), their times moved into the last day. */
const iso = (ms) => new Date(ms).toISOString();
const DOC_NEWS = [
  { title: "European Union debates limits on Big Tech access to cloud tenders", url: "https://cryptobriefing.com/eu-big-tech-cloud-tender-limits/", image: "https://assets.coingecko.com/articles/images/107301317/large/open-uri20260527-7-l3llje.?1779877857", author: "Editorial Team", posted_at: iso(NOW - 3_600_000), type: "news", source_name: "Crypto Briefing", related_coin_ids: ["could", "union-2"] },
  { title: "Implied Volatility and IV Crush in Bitcoin Options Explained", url: "https://www.coingecko.com/learn/implied-volatility-iv-crush-bitcoin-options", image: "https://coin-images.coingecko.com/posts/images/102135679/large/Implied_Volatility_Options.png?1779696471", author: "Hans Be", posted_at: iso(NOW - 7_200_000), type: "guide", source_name: "CoinGecko", related_coin_ids: ["bitcoin", "ethereum"] },
];
const DOC_INSIGHTS = [
  { title: "Solana Experiences Surge in Memecoin Launches and Impersonation Scams", description: "Solana's network is seeing a rise in memecoin launches and rapid pumps. However, this speculative activity is accompanied by impersonation scams, posing risks to the ecosystem.", related_coin_ids: ["wrapped-solana"], posted_at: iso(NOW - 1_800_000) },
  { title: "Solana Sees Rising Tokenized Asset Volumes and Institutional RWA Products", description: "Blockworks data indicates growing tokenized-asset volumes on Solana across various categories.", related_coin_ids: ["wrapped-solana"], posted_at: iso(NOW - 3_600_000) },
];

test("an ask names Phoenix's markets: tickers only, upper case, once each, eight at most", () => {
  assert.deepEqual(symbolsOf("btc, SOL,btc"), ["BTC", "SOL"]);
  assert.equal(symbolsOf(""), null);
  assert.equal(symbolsOf("BTC,<script>"), null);
  assert.equal(symbolsOf("A,B,C,D,E,F,G,H,I,J").length, 8);
});

test("the asset is found by Phoenix's own row; the other venues come fresh, the busiest first, ours never among them", () => {
  const ticker = phoenixTicker(BOARD, "BTC");
  assert.ok(ticker, "Phoenix's BTC is in the recording");
  assert.equal(ticker.coinId, "bitcoin");
  const context = contextOf(["BTC"], { board: BOARD, movers: null, news: null, insights: null }, NOW);
  const btc = context.markets[0];
  assert.equal(btc.asset, "coin:bitcoin");
  assert.ok(btc.venues.length > 0 && btc.venues.length <= CONTEXT_VENUES_SHOWN);
  assert.ok(btc.venues.every((row) => row.venue !== "Phoenix"));
  for (let i = 1; i < btc.venues.length; i += 1) assert.ok((btc.venues[i - 1].openInterestUsd ?? -1) >= (btc.venues[i].openInterestUsd ?? -1));
  assert.ok(btc.venues.every((row) => row.at === NOW - 60_000));
  /* Not read: absent, never a zero. */
  assert.equal(btc.move, null);
  assert.equal(btc.news, null);
  assert.equal(btc.insight, null);
  assert.equal(context.source, "coingecko");
});

test("a venue read too long ago is not shown as now", () => {
  const old = boardAt(NOW - CONTEXT_VENUE_MAX_AGE_MS - 1);
  const context = contextOf(["BTC"], { board: old, movers: null, news: null, insights: null }, NOW);
  assert.deepEqual(context.markets[0].venues, []);
});

test("the coin's place among the day's movers, its news of the last day and its insight", () => {
  const [btc, sol] = contextOf(["BTC", "SOL"], { board: BOARD, movers: MOVERS, news: NEWS, insights: INSIGHTS }, NOW).markets;
  assert.deepEqual(btc.move, { side: "gainer", rank: 2, changePercent: 9.5, window: "24h", at: NOW - 120_000 });
  assert.equal(btc.news.count, 2, "the headline that says it and the piece about the coin — not the one of two days ago");
  assert.equal(btc.news.latest[0].url, "https://example.com/a");
  assert.equal(btc.news.readAt, NOW - 300_000);
  assert.equal(btc.insight.text, "Spot ETF inflows lifted the price.");
  if (sol.asset === "coin:solana") {
    assert.equal(sol.move.side, "loser");
    assert.equal(sol.news.count, 1);
  }
  assert.ok(contextShown(btc));
});

test("a two-letter ticker is not read out of a headline", () => {
  assert.equal(mentions({ title: "OP stack grows", coins: [] }, "OP", null), false);
  assert.equal(mentions({ title: "OP stack grows", coins: ["optimism"] }, "OP", "optimism"), true);
  assert.equal(mentions({ title: "Bitcoin rallies", coins: [] }, "BTC", "bitcoin"), true);
});

test("a market CoinGecko does not know stands alone: nothing to show", () => {
  const [none] = contextOf(["NOPE"], { board: BOARD, movers: MOVERS, news: NEWS, insights: INSIGHTS }, NOW).markets;
  assert.equal(none.asset, null);
  assert.deepEqual(none.venues, []);
  assert.equal(none.move, null);
  assert.equal(contextShown(none), false);
  assert.equal(contextShown(null), false);
});

test("the server read waits for nobody: a slow or failing source leaves its line out", async () => {
  const never = () => new Promise(() => {});
  const reads = await readContextReads(
    ["BTC"],
    {
      board: never,
      movers: async () => ({ ok: true, value: MOVERS.value, readAt: MOVERS.readAt, stale: false, plan: "pro", source: "coingecko" }),
      news: async () => ({ ok: false, code: "NEEDS_KEY", reason: "x" }),
      insights: async () => {
        throw new Error("down");
      },
    },
    50,
  );
  assert.equal(reads.board, null);
  assert.equal(reads.movers.readAt, MOVERS.readAt);
  assert.equal(reads.news, null);
  assert.equal(reads.insights, null);
  assert.deepEqual(reads.newsByCoin, {}, "no board, no coins to ask about");
});

test("CoinGecko's documented answers: a piece's time is posted_at, its outlet source_name; an insight is a title over a description", () => {
  const news = parseNews(DOC_NEWS);
  assert.equal(news.length, 2);
  assert.equal(news[1].source, "CoinGecko");
  assert.equal(news[1].publishedAt, NOW - 7_200_000);
  assert.deepEqual(news[1].coins, ["bitcoin", "ethereum"]);
  const insights = parseInsights(DOC_INSIGHTS);
  assert.equal(insights[0].text, DOC_INSIGHTS[0].title);
  assert.equal(insights[0].detail, DOC_INSIGHTS[0].description);
  assert.equal(insights[0].coinId, "wrapped-solana");
  assert.equal(insights[0].at, NOW - 1_800_000);
});

test("a coin's own news and insights, read by its id: every piece counts for it, the newest insight says why it moves", () => {
  const solanaNews = { value: parseNews(DOC_NEWS), readAt: NOW - 60_000 };
  const solanaInsights = { value: parseInsights(DOC_INSIGHTS), readAt: NOW - 60_000 };
  const [sol] = contextOf(["SOL"], { board: BOARD, movers: null, news: null, insights: null, newsByCoin: { solana: solanaNews }, insightsByCoin: { solana: solanaInsights } }, NOW).markets;
  if (sol.asset === "coin:solana") {
    assert.equal(sol.news.count, 2, "read for the coin: no headline has to say its name");
    assert.equal(sol.news.latest[0].source, "Crypto Briefing");
    assert.equal(sol.news.latest[0].at, NOW - 3_600_000);
    assert.equal(sol.insight.text, DOC_INSIGHTS[0].title, "the insight read for solana that names wrapped-solana");
    assert.equal(sol.insight.detail, DOC_INSIGHTS[0].description);
    assert.equal(sol.insight.at, NOW - 1_800_000);
  }
});

test("the server asks news and insights only of the coins the board names, each by its id", async () => {
  const asked = [];
  const ok = (value) => ({ ok: true, value, readAt: NOW - 1_000, stale: false, plan: "pro", source: "coingecko" });
  const reads = await readContextReads(
    ["BTC", "SOL", "NOPE"],
    {
      board: async () => BOARD,
      movers: async () => ok(MOVERS.value),
      news: async (coinId) => (asked.push(`news:${coinId}`), ok(parseNews(DOC_NEWS))),
      insights: async (coinId) => (asked.push(`insights:${coinId}`), ok(parseInsights(DOC_INSIGHTS))),
    },
    200,
  );
  const coins = coinIdsOf(BOARD, ["BTC", "SOL", "NOPE"]);
  assert.ok(coins.includes("bitcoin"));
  assert.ok(!coins.some((coin) => coin === null));
  assert.deepEqual(asked.sort(), coins.flatMap((coin) => [`insights:${coin}`, `news:${coin}`]).sort());
  assert.deepEqual(Object.keys(reads.newsByCoin).sort(), [...coins].sort());
});

test("an answer the reads did not fill is not shared at the edge", () => {
  const full = contextOf(["BTC"], { board: BOARD, movers: MOVERS, news: null, insights: null, newsByCoin: { bitcoin: { value: [], readAt: NOW } } }, NOW);
  assert.equal(contextThin(full), false);
  assert.equal(contextThin(contextOf(["BTC"], { board: null, movers: MOVERS, news: null, insights: null }, NOW)), true, "no board: no venue anywhere");
  assert.equal(contextThin(contextOf(["BTC"], { board: BOARD, movers: MOVERS, news: null, insights: null }, NOW)), true, "the coin's news not read");
});
