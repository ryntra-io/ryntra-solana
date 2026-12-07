import assert from "node:assert/strict";
import test from "node:test";

import { capitalPhi, estimateBuy, reservesAt } from "../../../lib/predictions/pm-amm/math.ts";
import { DEFAULT_AMOUNT, amountAsked, buyOf, coverAsked, coverShare, dataOf, needsOpening, pariQuestion, poolOf, priceQuestionOf, stakeToNet, winsAtPrice } from "./model.ts";
import { EXPLAIN } from "./words.ts";

/** A pool of a thousand dollars' liquidity at the given price of «Yes», in raw USDC units. */
function poolAt(yes, l = 1_000_000_000) {
  // The price is Φ(u): find u by halving, then the reserves the curve holds there.
  let [low, high] = [-6, 6];
  for (let i = 0; i < 80; i += 1) {
    const mid = (low + high) / 2;
    if (capitalPhi(mid) < yes) low = mid;
    else high = mid;
  }
  const u = (low + high) / 2;
  return { ...reservesAt(u, l), l, yes: capitalPhi(u) };
}

test("the pool is read from its public view, and nothing trades without reserves and liquidity", () => {
  assert.equal(poolOf(null), null);
  assert.equal(poolOf({ reserves: null, liquidity: "1", yes: 0.5 }), null);
  assert.equal(poolOf({ reserves: { yes: "10", no: "10" }, liquidity: null, yes: 0.5 }), null);
  assert.equal(poolOf({ reserves: { yes: "10", no: "10" }, liquidity: "0", yes: 0.5 }), null);
  assert.deepEqual(poolOf({ reserves: { yes: "120", no: "80" }, liquidity: "500", yes: 0.42 }), { x: 120, y: 80, l: 500, yes: 0.42 });
});

test("what a buy gets: more than it pays on a side under a dollar, the 2 % fee, and the price it leaves", () => {
  const pool = poolAt(0.42);
  const buy = buyOf(pool, "yes", 10_000_000n);
  assert.ok(buy.wins > buy.paid, "a share under a dollar pays more than it cost if it wins");
  assert.equal(buy.fee, 200_000n);
  assert.ok(Math.abs(buy.before - 0.42) < 1e-6);
  assert.ok(buy.after > buy.before, "buying a side lifts its price");
  const no = buyOf(pool, "no", 10_000_000n);
  assert.ok(Math.abs(no.before - 0.58) < 1e-6, "the other side's price is one minus «Yes»");
  assert.ok(no.after > no.before);
  assert.equal(buyOf(pool, "yes", 0n), null);
});

test("the least stake whose payout beats it by a sum — the payout less the stake, never the payout alone", () => {
  const pool = poolAt(0.3);
  const net = (stake) => (estimateBuy(pool, "yes", stake)?.amountOut ?? 0n) - stake;
  for (const gain of [1_000_000n, 30_000_000n, 250_000_000n]) {
    const stake = stakeToNet(pool, "yes", gain);
    assert.ok(stake !== null);
    assert.ok(net(stake) >= gain, "what it wins beyond itself is the sum");
    assert.ok(net(stake - 1n) < gain, "and one unit less is not");
  }
  // At 30 ¢ a share, a gain of $1 takes a stake of about 43 ¢ (a payout of about $1.43), not the 30 ¢ a payout of $1 would.
  const one = stakeToNet(pool, "yes", 1_000_000n);
  assert.ok(one > 420_000n && one < 450_000n, String(one));
  // A side near a dollar gains next to nothing on its stake; a pool cannot give more than it holds.
  assert.equal(stakeToNet(poolAt(0.99), "yes", 1_000_000n), null);
  assert.equal(stakeToNet(pool, "yes", 1_000_000_000_000n), null);
  assert.equal(stakeToNet(pool, "yes", 0n), null);
});

test("an amount and a loss carried in the address are taken only when they are one", () => {
  assert.equal(amountAsked("4.20"), "4.20");
  assert.equal(amountAsked(" 25 "), "25");
  assert.equal(amountAsked("4,5"), "4,5");
  for (const text of [null, "", "0", "-3", "1e3", "abc", "1.1234567"]) assert.equal(amountAsked(text), "", String(text));
  assert.equal(coverAsked("12.50"), 12.5);
  for (const text of [null, "", "0", "-1", "x", "Infinity"]) assert.equal(coverAsked(text), null, String(text));
  assert.equal(coverShare(15, 30), 0.5);
  assert.equal(coverShare(15, null), null);
  assert.equal(coverShare(0, 30), null, "no gain covers nothing");
  assert.equal(coverShare(-2, 30), null);
  assert.equal(DEFAULT_AMOUNT, "10");
});

test("the data is read only for a price question with an end, against the market's own chance", () => {
  const question = priceQuestionOf("SOL above $80 at 16:00 UTC");
  const now = 1_800_000_000;
  assert.equal(dataOf(null, null, 0.4, now + 86_400, now), null);
  assert.equal(dataOf(question, null, 0.4, null, now), null);
  const without = dataOf(question, null, 0.4, now + 86_400, now);
  assert.equal(without.reading.verdict, "unknown", "no numbers yet — nothing to set beside the market");
  const facts = { asset: "SOL", market: "SOL", price: 79.5, priceAt: 0, volatilityDay: 0.04, move24h: 0, fundingAnnualPercent: null, fundingElsewhere: null, opening: null, news: null, readAt: 0 };
  const read = dataOf(question, facts, 0.45, now + 86_400, now);
  assert.equal(read.reading.verdict, "none", "close to the market — the agent sees no edge");
  assert.equal(needsOpening(question), false);
  assert.equal(needsOpening(priceQuestionOf("SOL +5% by Dec 4")), true);
});

test("a bet's question: its written rule first, its name otherwise", () => {
  assert.deepEqual(pariQuestion({ rule: { kind: "price_below", asset: "SOL", threshold: "75.00" }, name: "anything" }), { asset: "SOL", kind: "below", threshold: { usd: 75 }, touch: false });
  assert.deepEqual(pariQuestion({ rule: null, name: "SOL > 80.00 USD @ 08 Dec 16:00 UTC" }), { asset: "SOL", kind: "above", threshold: { usd: 80 }, touch: false });
  assert.equal(pariQuestion({ rule: null, name: "Will it rain?" }), null);
  assert.equal(pariQuestion({ rule: { kind: "price_above", asset: "SOL", threshold: "0" }, name: "" }), null);
});

test("the agent's words promise nothing and speak both languages alike", () => {
  const keys = Object.keys(EXPLAIN.en);
  assert.deepEqual(Object.keys(EXPLAIN.uk), keys);
  for (const lang of ["en", "uk"]) {
    for (const key of keys) {
      const entry = EXPLAIN[lang][key];
      const said = typeof entry === "function" ? entry("A", "B", "C", "D") : entry;
      assert.doesNotMatch(said, /\bwill (win|profit|earn)\b|guaranteed|you('ll| will) (make|earn)|гарантовано|точно виграєш|заробиш/i, `${lang}.${key}`);
    }
  }
  assert.match(EXPLAIN.en.edgeUnknown, /no edge/i, "the agent may say it sees no edge");
  assert.match(EXPLAIN.uk.edgeNone("1", "2"), /Переваги не бачу/);
});

test("before the curve is read: the stake at the side's price, the market's fee taken first", () => {
  // $10 at 0.62: $9.80 after the 2% buys 15.806451 contracts, each paying $1.
  assert.equal(winsAtPrice(10_000_000n, 620_000), 15_806_451n);
  assert.equal(winsAtPrice(0n, 620_000), null);
  assert.equal(winsAtPrice(10_000_000n, null), null);
  assert.equal(winsAtPrice(10_000_000n, 0), null);
});
