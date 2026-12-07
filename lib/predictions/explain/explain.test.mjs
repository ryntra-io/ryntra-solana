import assert from "node:assert/strict";
import test from "node:test";

import { newsOf, namesCoin, readAssetFacts } from "./asset.server.ts";
import { factsHref, factsOf } from "./facts.ts";
import { priceQuestionOf, thresholdUsd } from "./question.ts";
import { EDGE, chanceOf, readingOf } from "./reading.ts";
import { explainAnswer } from "./route.server.ts";

/* ------------------------------------------------------------------ the question */

test("a market's question is read as a price question, from the names markets really carry", () => {
  assert.deepEqual(priceQuestionOf("SOL +5% by Dec 4 16:00 UTC"), { asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true });
  assert.deepEqual(priceQuestionOf("BTC −3.5% today"), { asset: "BTC", kind: "below", threshold: { move: -0.035 }, touch: false });
  assert.deepEqual(priceQuestionOf("SOL > 75.00 USD @ 08 Dec 16:00 UTC"), { asset: "SOL", kind: "above", threshold: { usd: 75 }, touch: false });
  assert.deepEqual(priceQuestionOf("JUP < 0.45 USD @ 09 Dec 12:00 UTC"), { asset: "JUP", kind: "below", threshold: { usd: 0.45 }, touch: false });
  assert.deepEqual(priceQuestionOf("Will SOL be above $80 at 16:00 UTC?"), { asset: "SOL", kind: "above", threshold: { usd: 80 }, touch: false });
  assert.deepEqual(priceQuestionOf("Will Bitcoin hit $100k before January?"), { asset: "BTC", kind: "reach", threshold: { usd: 100_000 }, touch: true });
  assert.deepEqual(priceQuestionOf("Чи буде SOL вище $70 до п'ятниці?"), { asset: "SOL", kind: "above", threshold: { usd: 70 }, touch: true });
  assert.deepEqual(priceQuestionOf("ETH below 2,500 by Friday"), { asset: "ETH", kind: "below", threshold: { usd: 2500 }, touch: true });
});

test("a question it cannot read whole is not a price question — never a guess", () => {
  for (const text of ["Will it rain in Kyiv tomorrow?", "Who wins the final?", "Will the price go above $80?", "", null, undefined, "x".repeat(301)]) {
    assert.equal(priceQuestionOf(text), null, String(text).slice(0, 40));
  }
});

test("a move's threshold needs the opening price; a price's is as written", () => {
  assert.equal(thresholdUsd({ asset: "SOL", kind: "above", threshold: { usd: 80 }, touch: false }, null), 80);
  assert.equal(thresholdUsd({ asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true }, null), null);
  assert.ok(Math.abs(thresholdUsd({ asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true }, 140) - 147) < 1e-9);
});

/* ------------------------------------------------------------------ the reading */

const above80 = { asset: "SOL", kind: "above", threshold: { usd: 80 }, touch: false };
const DAY = 86_400;

test("the chance by usual moves: at the threshold it is even; far above, nearly sure; far below, nearly none", () => {
  assert.ok(Math.abs(chanceOf(above80, 80, 80, 0.04, 1) - 0.5) < 1e-6);
  assert.equal(chanceOf(above80, 80, 120, 0.04, 1), 0.99);
  assert.equal(chanceOf(above80, 80, 50, 0.04, 1), 0.01);
  const below = { ...above80, kind: "below" };
  assert.ok(Math.abs(chanceOf(below, 80, 78, 0.04, 1) + chanceOf(above80, 80, 78, 0.04, 1) - 1) < 1e-9, "above and below add up to one");
});

test("a touch question counts a path that crosses: twice the chance of ending beyond, and sure once past", () => {
  const touch = { ...above80, touch: true };
  const end = chanceOf(above80, 84, 80, 0.04, 2);
  assert.ok(Math.abs(chanceOf(touch, 84, 80, 0.04, 2) - 2 * end) < 1e-9);
  assert.equal(chanceOf(touch, 78, 80, 0.04, 2), 0.99, "already above the line");
});

test("the reading: distance, usual moves, time left and the agent's word against the market", () => {
  const facts = { price: 76, volatilityDay: 0.04, opening: null };
  const now = 1_800_000_000;
  const reading = readingOf(above80, facts, 0.3, now + 2 * DAY, now);
  assert.equal(reading.threshold, 80);
  assert.equal(reading.way, "up");
  assert.ok(Math.abs(reading.distance - (80 / 76 - 1)) < 1e-12);
  assert.ok(Math.abs(reading.dayMoves - Math.log(80 / 76) / 0.04) < 1e-12);
  assert.equal(reading.yesNow, false);
  assert.equal(reading.days, 2);
  assert.ok(reading.chance > 0.1 && reading.chance < 0.4);
  // Within the edge of the market's own chance — no edge.
  assert.equal(readingOf(above80, facts, reading.chance + EDGE / 2, now + 2 * DAY, now).verdict, "none");
  assert.equal(readingOf(above80, facts, reading.chance - EDGE - 0.01, now + 2 * DAY, now).verdict, "yes");
  assert.equal(readingOf(above80, facts, reading.chance + EDGE + 0.01, now + 2 * DAY, now).verdict, "no");
});

test("without the coin's numbers, or the market's chance, the agent says it has nothing to set beside it", () => {
  const now = 1_800_000_000;
  assert.equal(readingOf(above80, { price: null, volatilityDay: 0.04, opening: null }, 0.4, now + DAY, now).verdict, "unknown");
  assert.equal(readingOf(above80, { price: 76, volatilityDay: null, opening: null }, 0.4, now + DAY, now).verdict, "unknown");
  assert.equal(readingOf(above80, { price: 76, volatilityDay: 0.04, opening: null }, null, now + DAY, now).verdict, "unknown");
  const move = { asset: "SOL", kind: "above", threshold: { move: 0.05 }, touch: true };
  assert.equal(readingOf(move, { price: 76, volatilityDay: 0.04, opening: null }, 0.4, now + DAY, now).threshold, null, "a move without its opening");
  assert.equal(readingOf(above80, { price: 76, volatilityDay: 0.04, opening: null }, 0.4, now - 10, now).chance, null, "past its end");
});

/* ------------------------------------------------------------------ the facts and the news */

const news = (title, at, coins = []) => ({ title, url: `https://news.example/${encodeURIComponent(title)}`, source: "Desk", publishedAt: at, coins });

test("news names the coin by its ticker or name as a word — never inside another word", () => {
  assert.equal(namesCoin(news("SOL breaks out", 0), "SOL", "Solana"), true);
  assert.equal(namesCoin(news("Solana validators upgrade", 0), "SOL", "Solana"), true);
  assert.equal(namesCoin(news("Console sales rise", 0), "SOL", "Solana"), false);
  assert.equal(namesCoin(news("Market wrap", 0, ["Solana"]), "SOL", "Solana"), true);
});

test("the day's news of a coin: within the last day, newest first, two at most", () => {
  const now = 1_800_000_000_000;
  const items = [news("SOL one", now - 3_600_000), news("SOL two", now - 60_000), news("SOL old", now - 2 * 86_400_000), news("BTC only", now - 1_000), news("SOL three", now - 7_200_000)];
  const day = newsOf(items, "SOL", "Solana", now);
  assert.equal(day.count, 3);
  assert.deepEqual(day.latest.map((line) => line.title), ["SOL two", "SOL one"]);
});

const metrics = (symbol, extra = {}) => ({
  symbol,
  name: symbol === "SOL" ? "Solana" : symbol,
  price: { value: 76.5, at: 1_800_000_000_000 },
  volatilityDay: { value: 0.042 },
  move24h: { value: -0.012 },
  fundingAnnualPercent: { value: 8 },
  fundingNowAnnualPercent: { value: 11.5 },
  fundingVsVenues: { medianAnnualPercent: { value: 6.2 }, venues: 5 },
  ...extra,
});

test("the coin's facts come from the futures brief, Phoenix's bars and the news — each on its own", async () => {
  const now = 1_800_000_000_000;
  const asked = [];
  const reads = {
    brief: async () => [metrics("BTC"), metrics("SOL")],
    opening: async (symbol, at) => (asked.push([symbol, at]), 72),
    news: async () => [news("Solana ETF talk", now - 1_000)],
  };
  const facts = await readAssetFacts("SOL", now - 3_600_000, now, reads);
  assert.equal(facts.market, "SOL");
  assert.equal(facts.price, 76.5);
  assert.equal(facts.volatilityDay, 0.042);
  assert.equal(facts.fundingAnnualPercent, 11.5, "the funding now before the settled one");
  assert.deepEqual(facts.fundingElsewhere, { annualPercent: 6.2, venues: 5 });
  assert.deepEqual(facts.opening, { price: 72, at: now - 3_600_000 });
  assert.equal(facts.news.count, 1);
  assert.deepEqual(asked, [["SOL", now - 3_600_000]]);

  const down = await readAssetFacts("SOL", null, now, { brief: async () => null, opening: async () => 1, news: async () => null });
  assert.equal(down.price, null);
  assert.equal(down.opening, null);
  assert.equal(down.news, null);
});

test("the screen reads the answer strictly, and asks the opening to the minute", () => {
  assert.equal(factsOf(null), null);
  assert.equal(factsOf({ asset: "SOL" }), null);
  const read = factsOf({ asset: "SOL", readAt: 1, price: 2, news: { count: 1, latest: [{ title: "a", url: "javascript:alert(1)" }, { title: "b", url: "https://x.example" }] } });
  assert.deepEqual(read.news.latest.map((line) => line.title), ["b"], "a link that is not the web is dropped");
  assert.equal(factsHref("SOL", null), "/api/predictions/explain?asset=SOL");
  assert.equal(factsHref("SOL", 1_800_000_059_999), "/api/predictions/explain?asset=SOL&from=1800000000000");
});

/* ------------------------------------------------------------------ the route */

const request = (query, ip = "203.0.113.7") => new Request(`https://ryntra.test/api/predictions/explain${query}`, { headers: { "x-forwarded-for": ip } });

test("the route answers a ticker with the coin's facts, public and cached; refuses what is not one", async () => {
  const reads = { brief: async () => [metrics("SOL")], opening: async () => 70, news: async () => [] };
  const now = () => 1_800_000_000_000;
  const ok = await explainAnswer(request("?asset=sol&from=1799999000000", "203.0.113.8"), reads, now);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /public/);
  const body = await ok.json();
  assert.equal(body.asset, "SOL");
  assert.deepEqual(body.opening, { price: 70, at: 1_799_999_000_000 });

  for (const query of ["", "?asset=", "?asset=../x", "?asset=SOL&from=yesterday", "?asset=SOL&from=1000000000000"]) {
    const refused = await explainAnswer(request(query, "203.0.113.9"), reads, now);
    assert.equal(refused.status, 400, query);
    assert.match(refused.headers.get("cache-control") ?? "", /no-store/);
  }
});
