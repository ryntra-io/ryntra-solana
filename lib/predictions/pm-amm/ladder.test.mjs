// Run from repo root: node --test lib/predictions/pm-amm/ladder.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { budgetFor, createBytes } from "./build.ts";
import { endSeconds, recordOf, recordProblems, ruleMemo, ryntraRecordOf } from "./catalog.ts";
import { checkCreatorTransaction } from "./check.ts";
import { USDC_MINT } from "./constants.ts";
import { capitalPhi } from "./math.ts";
import { decodeMarket, marketAddress } from "./market.ts";
import { eventSummary } from "./view.ts";
import {
  fairChance,
  hourlyVolatility,
  ladderCoin,
  ladderEnd,
  ladderLevels,
  ladderMarketId,
  ladderRecord,
  ladderRecordOf,
  niceStep,
  openingBpsOf,
  readThreshold,
  stepDecimals,
  thresholdText,
} from "./ladder.ts";
import { LADDER_VERSION } from "./ladder.ts";
import { phoenixRule, phoenixRuleOf } from "./phoenix-rule.ts";
import { MAX_TX_BYTES } from "./build.ts";
import { priceQuestionOf } from "../explain/question.ts";
import { pickHedge } from "../../../terminal/futures/hedge/model.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/markets-mainnet.json", import.meta.url), "utf8"));
const OPEN_ADDRESS = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const MARKET = decodeMarket(OPEN_ADDRESS, Buffer.from(fixture.accounts[OPEN_ADDRESS], "base64"));
const CREATOR = "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho";
const OTHER = "5fyDQGEkupmkacUwG1CSmzfL7e1AUA2uUe7VgvuH63Xx";
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

const NOW = Date.parse("2026-12-06T14:40:00Z");

test("the end: 20:00 UTC today while three hours are left, else tomorrow", () => {
  assert.equal(ladderEnd(NOW), "2026-12-06T20:00:00Z");
  assert.equal(ladderEnd(Date.parse("2026-12-06T16:59:59Z")), "2026-12-06T20:00:00Z");
  assert.equal(ladderEnd(Date.parse("2026-12-06T17:00:01Z")), "2026-12-07T20:00:00Z");
  assert.equal(ladderEnd(Date.parse("2026-12-06T21:00:00Z")), "2026-12-07T20:00:00Z");
  assert.equal(ladderEnd(Date.parse("2026-12-31T22:00:00Z")), "2027-01-01T20:00:00Z", "across the year");
});

test("steps are readable prices and their decimals", () => {
  assert.equal(niceStep(0.58), 0.5);
  assert.equal(niceStep(0.8), 1);
  assert.equal(niceStep(268), 250);
  assert.equal(niceStep(11.6), 10);
  assert.equal(niceStep(170), 200);
  assert.equal(niceStep(0.0031), 0.0025);
  assert.equal(niceStep(0), 0);
  assert.equal(stepDecimals(500), 0);
  assert.equal(stepDecimals(1), 0);
  assert.equal(stepDecimals(0.5), 2);
  assert.equal(stepDecimals(2.5), 2);
  assert.equal(stepDecimals(0.0025), 4);
});

test("thresholds stand around the price on half the expected move", () => {
  const sol = ladderLevels(61.25, 1.13);
  assert.equal(sol.step, 0.5);
  assert.deepEqual(sol.thresholds, [60.5, 61, 61.5, 62, 62.5]);
  const btc = ladderLevels(46_396, 536);
  assert.equal(btc.step, 250);
  assert.deepEqual(btc.thresholds, [46_000, 46_250, 46_500, 46_750, 47_000]);
  assert.equal(ladderLevels(61.25, 1.13, 3).thresholds.length, 3);
  assert.equal(ladderLevels(0, 1), null);
  assert.equal(ladderLevels(10, 0), null);
});

test("the opening price is the log-normal chance of ending above", () => {
  const sigma = 0.008;
  const hours = 5.33;
  const s = sigma * Math.sqrt(hours);
  for (const k of [58, 61.25, 64]) {
    assert.ok(Math.abs(fairChance(61.25, k, sigma, hours) - capitalPhi((Math.log(61.25 / k) - (s * s) / 2) / s)) < 1e-12);
  }
  const atTheMoney = fairChance(61.25, 61.25, sigma, hours);
  assert.ok(atTheMoney < 0.5 && atTheMoney > 0.49, "a hair under a half: the log-normal's median is below its mean");
  assert.ok(fairChance(61.25, 60, sigma, hours) > fairChance(61.25, 61, sigma, hours), "a lower line is likelier");
  assert.ok(fairChance(61.25, 61.25, sigma, 24) < fairChance(61.25, 61.25, sigma, 1) + 1e-12);
  assert.equal(fairChance(61.25, 61, 0, hours), null);
  assert.equal(fairChance(61.25, 61, sigma, 0), null);
  assert.equal(openingBpsOf(0.583), 5_800);
  assert.equal(openingBpsOf(0.0001), 100);
  assert.equal(openingBpsOf(0.9999), 9_900);
  assert.equal(openingBpsOf(Number.NaN), 5_000);
});

test("σ per √hour from Phoenix's hourly bars", () => {
  const bars = [];
  let c = 60;
  for (let i = 0; i < 200; i += 1) {
    c *= i % 2 === 0 ? Math.exp(0.01) : Math.exp(-0.01);
    bars.push({ t: NOW - (200 - i) * 3_600_000, c });
  }
  const sigma = hourlyVolatility(bars, NOW);
  assert.ok(Math.abs(sigma - 0.01) < 0.0005, String(sigma));
  assert.equal(hourlyVolatility(bars.slice(-10), NOW), null, "fewer than a day of bars");
  const flat = bars.map((b) => ({ ...b, c: 60 }));
  assert.equal(hourlyVolatility(flat, NOW), null, "a price that never moves gives no σ");
  const open = [...bars, { t: NOW - 1_000, c: 1 }];
  assert.equal(hourlyVolatility(open, NOW), sigma, "the open bar is left out");
});

test("a ladder record: the question the shelf and the agent read, its rule, and an id from its words", () => {
  const record = ladderRecord({ asset: "SOL", threshold: "$60.50", endsAt: "2026-12-06T20:00:00Z" }, 7_400);
  assert.equal(record.question, "SOL above $60.50 at 20:00 UTC on 6 Dec 2026?");
  assert.equal(
    record.rule,
    "Yes if the mark price of the Phoenix SOL perpetual at 2026-12-06 20:00:00 UTC (the mark close of its one-minute bar that opens at 19:59:00 UTC, or of the latest earlier bar if that minute has none) is above $60.50; otherwise No.",
  );
  assert.equal(record.source, "Phoenix market data, https://perp-api.phoenix.trade/v1/candles_v2/SOL?timeframe=1m");
  assert.ok(/^[\x20-\x7e]+$/.test(ruleMemo(record)), "the memo is ASCII");
  assert.deepEqual(phoenixRuleOf(record.rule), { symbol: "SOL", atSeconds: Date.parse("2026-12-06T20:00:00Z") / 1000, threshold: 60.5, thresholdText: "$60.50" });
  assert.equal(LADDER_VERSION, 2);
  assert.equal(record.openingBps, 7_400);
  assert.deepEqual(recordProblems(record), []);
  assert.equal(record.marketId, ladderMarketId(record.question, record.endsAt, ruleMemo(record)), "the id is the hash of the question, the end and the memo");
  assert.ok(record.marketId > 0n && record.marketId < 1n << 48n);
  assert.equal(ladderRecord({ asset: "SOL", threshold: "$60.50", endsAt: "2026-12-06T20:00:00Z" }).marketId, record.marketId, "the opening price is not part of the rule");
  assert.notEqual(ladderRecord({ asset: "SOL", threshold: "$61.00", endsAt: "2026-12-06T20:00:00Z" }).marketId, record.marketId);
  assert.notEqual(ladderRecord({ asset: "SOL", threshold: "$60.50", endsAt: "2026-12-07T20:00:00Z" }).marketId, record.marketId);

  const btc = ladderRecord({ asset: "BTC", threshold: "$47,000", endsAt: "2026-12-07T20:00:00Z" });
  assert.equal(btc.question, "BTC above $47,000 at 20:00 UTC on 7 Dec 2026?");
  assert.match(btc.rule, /^Yes if the mark price of the Phoenix BTC perpetual at 2026-12-07 20:00:00 UTC .* above \$47,000\.00; otherwise No\.$/);
  assert.equal(phoenixRuleOf(btc.rule).threshold, 47_000);
  assert.match(ladderRecord({ asset: "ETH", threshold: "$1,440", endsAt: "2026-12-07T20:00:00Z" }).source, /candles_v2\/ETH\?timeframe=1m$/);

  /* The question reads as a price question everywhere: the agent's explanation and the hedge on the futures ticket. */
  assert.deepEqual(priceQuestionOf(record.question), { asset: "SOL", kind: "above", threshold: { usd: 60.5 }, touch: false });
  assert.deepEqual(priceQuestionOf(btc.question), { asset: "BTC", kind: "above", threshold: { usd: 47_000 }, touch: false });
});

test("only the one way the template writes a market is a ladder market", () => {
  const end = "2026-12-06T20:00:00Z";
  for (const threshold of ["$61.0", "$61.5", "$1000", "$1,0000", "61", "$0", "$-1", "$61.50 "]) {
    assert.equal(ladderRecord({ asset: "SOL", threshold, endsAt: end }), null, threshold);
  }
  assert.equal(ladderRecord({ asset: "DOGE", threshold: "$1", endsAt: end }), null, "a coin off the ladder");
  assert.equal(ladderRecord({ asset: "SOL", threshold: "$61", endsAt: "2026-12-06T20:30:00Z" }), null, "a whole hour only");
  assert.equal(ladderRecord({ asset: "SOL", threshold: "$61", endsAt: "2026-12-06T20:00:00.000Z" }), null);
  assert.equal(ladderRecord({ asset: "SOL", threshold: "$61", endsAt: "2026-02-30T20:00:00Z" }), null, "a day that is not");
  assert.deepEqual(readThreshold("$47,500"), { value: 47_500, decimals: 0 });
  assert.deepEqual(readThreshold("$60.50"), { value: 60.5, decimals: 2 });
  assert.equal(thresholdText(47_500, 0), "$47,500");
  assert.equal(thresholdText(61, 2), "$61.00");
});

test("the record read back from the chain: the name and the end through the template", () => {
  const record = ladderRecord({ asset: "SOL", threshold: "$61.50", endsAt: "2026-12-06T20:00:00Z" });
  const back = ladderRecordOf(record.question, endSeconds(record));
  assert.equal(back.marketId, record.marketId);
  assert.equal(back.rule, record.rule);
  assert.equal(ladderRecordOf(record.question, endSeconds(record) + 3_600), null, "the same words, another end");
  assert.equal(ladderRecordOf("SOL above $61.5 at 20:00 UTC on 6 Dec 2026?", endSeconds(record)), null, "another spelling");
  assert.equal(ladderRecordOf("Will SOL be above $61.50?", endSeconds(record)), null);
});

test("Ryntra's ladder market is Ryntra's only at its own address, by its own creator, with its own words", () => {
  const record = ladderRecord({ asset: "SOL", threshold: "$62.00", endsAt: "2026-12-06T20:00:00Z" });
  const address = marketAddress(record.marketId);
  const state = { ...MARKET, address, authority: CREATOR, name: record.question, endTs: endSeconds(record), marketId: record.marketId };
  assert.equal(ryntraRecordOf(state, CREATOR)?.marketId, record.marketId);
  assert.equal(recordOf(address, state)?.question, record.question);
  assert.equal(recordOf(address), null, "a ladder record is found only with the chain's words");
  assert.equal(ryntraRecordOf({ ...state, authority: OTHER }, CREATOR), null, "another wallet created it first");
  assert.equal(ryntraRecordOf({ ...state, address: OPEN_ADDRESS }, CREATOR), null, "the ladder's words at another address");
  assert.equal(ryntraRecordOf({ ...state, endTs: state.endTs + 60 }, CREATOR), null, "another end");

  /* On the shelf it is Ryntra's, with its rule; the hedge of a SOL long finds it. */
  const summary = eventSummary(state, Math.floor(NOW / 1000), CREATOR);
  assert.equal(summary.title, record.question);
  assert.equal(summary.pool.ryntra, true);
  const row = { provider: "pm-amm", label: "pm-AMM", summary: { ...summary, status: "open" } };
  const pick = pickHedge([row], "SOL", "long", 62.4, NOW);
  assert.equal(pick?.event, address);
  assert.equal(pick?.side, "no", "a long is covered by «No» on a line above: it wins when the price falls");
});

test("a ladder creation passes the creator check only with its own terms and memo", () => {
  const record = ladderRecord({ asset: "ETH", threshold: "$1,440", endsAt: "2026-12-07T20:00:00Z" }, 4_600);
  const intent = { kind: "create", creator: CREATOR, marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: 4_600, liquidity: 50_000_000n, collateralMint: USDC_MINT, memo: ruleMemo(record) };
  const bytes = (over = {}) => createBytes({ ...intent, blockhash: BLOCKHASH, budget: budgetFor(1_200_000), ...over });
  assert.deepEqual(checkCreatorTransaction(bytes(), intent), { ok: true });
  assert.equal(checkCreatorTransaction(bytes({ memo: ruleMemo({ ...record, rule: record.rule.replace("$1,440.00", "$1,450.00") }) }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(bytes({ name: "ETH above $1,450 at 20:00 UTC on 7 Dec 2026?" }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(bytes({ endTs: intent.endTs + 3_600 }), intent).reason, "TERMS");
});

test("the day's plan for a coin: five rows, fair prices falling as the line rises", () => {
  const coin = ladderCoin("SOL", 61.25, 0.008, "2026-12-06T20:00:00Z", NOW);
  assert.equal(coin.rows.length, 5);
  assert.ok(Math.abs(coin.move - 61.25 * 0.008 * Math.sqrt(coin.hours)) < 1e-9);
  const prices = coin.rows.map((r) => r.openingBps);
  assert.deepEqual([...prices].sort((a, b) => b - a), prices);
  assert.ok(coin.rows.every((r) => r.record.question.startsWith("SOL above $") && r.record.endsAt === "2026-12-06T20:00:00Z"));
  assert.equal(new Set(coin.rows.map((r) => r.record.marketId)).size, 5);
  assert.equal(ladderCoin("SOL", 61.25, 0.008, "2026-12-06T14:00:00Z", NOW), null, "an end already past");
});

test("the Phoenix rule reads back only as the template writes it", () => {
  const at = Date.parse("2026-12-07T20:00:00Z") / 1000;
  const rule = phoenixRule("SOL", at, "$96.00");
  assert.deepEqual(phoenixRuleOf(rule), { symbol: "SOL", atSeconds: at, threshold: 96, thresholdText: "$96.00" });
  assert.equal(phoenixRuleOf(rule.replace("19:59:00", "19:58:00")), null, "a bar that is not the minute before");
  assert.equal(phoenixRuleOf(rule.replace("above", "below")), null);
  assert.equal(phoenixRuleOf(rule.replace("2026-12-07", "2026-02-30")), null, "a day that is not");
  assert.equal(phoenixRuleOf(rule.replace("20:00:00 UTC (", "20:00:30 UTC (")), null, "a whole minute only");
  assert.equal(phoenixRuleOf(`${rule} `), null);
  assert.equal(phoenixRuleOf(phoenixRule("SOL", Date.parse("2027-01-01T00:00:00Z") / 1000, "$1,000.50")).thresholdText, "$1,000.50", "the bar of a new year opens on the old one");
  assert.match(phoenixRule("SOL", Date.parse("2027-01-01T00:00:00Z") / 1000, "$1.00"), /bar that opens at 23:59:00 UTC/);
});

test("the creation of the longest market the template writes fits one transaction", () => {
  let longest = null;
  for (const asset of ["SOL", "BTC", "ETH"]) {
    for (let groups = 1; groups <= 7; groups += 1) {
      for (const decimals of [0, 2, 4, 8]) {
        const whole = Array.from({ length: groups }, () => "999").join(",");
        const record = ladderRecord({ asset, threshold: decimals ? `$${whole}.${"9".repeat(decimals)}` : `$${whole}`, endsAt: "2026-12-30T20:00:00Z" });
        if (record && (!longest || Buffer.byteLength(ruleMemo(record)) > Buffer.byteLength(ruleMemo(longest)))) longest = record;
      }
    }
  }
  assert.ok(longest);
  assert.deepEqual(recordProblems(longest), []);
  const bytes = createBytes({
    creator: CREATOR,
    marketId: longest.marketId,
    endTs: endSeconds(longest),
    name: longest.question,
    initialPriceBps: 5_000,
    liquidity: 50_000_000n,
    collateralMint: USDC_MINT,
    memo: ruleMemo(longest),
    blockhash: BLOCKHASH,
    budget: budgetFor(1_200_000),
  });
  assert.ok(bytes.length <= MAX_TX_BYTES, `${bytes.length} bytes`);
  assert.ok(Buffer.byteLength(ruleMemo(longest)) <= 420, "the memo's room");
});

/*
 * Template v2, frozen. Each market's id and address hash these exact words: once one market is created by the
 * template, a changed word, source or version leaves it unreadable. A change here is a new template version.
 */
const GOLDEN_V2 = [
  {
    spec: { asset: "SOL", threshold: "$96.00", endsAt: "2026-12-07T20:00:00Z" },
    question: "SOL above $96.00 at 20:00 UTC on 7 Dec 2026?",
    memo: "Rule: Yes if the mark price of the Phoenix SOL perpetual at 2026-12-07 20:00:00 UTC (the mark close of its one-minute bar that opens at 19:59:00 UTC, or of the latest earlier bar if that minute has none) is above $96.00; otherwise No. Source: Phoenix market data, https://perp-api.phoenix.trade/v1/candles_v2/SOL?timeframe=1m",
    marketId: 240929647589736n,
    address: "EvkTNQbiAFUxNA2kfrsx4xFMEvTcjsy7jGTomXhaB9bV",
  },
  {
    spec: { asset: "BTC", threshold: "$89,500.00", endsAt: "2026-12-07T20:00:00Z" },
    question: "BTC above $89,500.00 at 20:00 UTC on 7 Dec 2026?",
    memo: "Rule: Yes if the mark price of the Phoenix BTC perpetual at 2026-12-07 20:00:00 UTC (the mark close of its one-minute bar that opens at 19:59:00 UTC, or of the latest earlier bar if that minute has none) is above $89,500.00; otherwise No. Source: Phoenix market data, https://perp-api.phoenix.trade/v1/candles_v2/BTC?timeframe=1m",
    marketId: 18250101762099n,
    address: "9euJnAi3rfKGveqyQgAzaGtgowinZJUMch6W2CCsCjem",
  },
];

test("template v2 is frozen: its words, its source, its ids and addresses never move", () => {
  assert.equal(LADDER_VERSION, 2);
  for (const golden of GOLDEN_V2) {
    const record = ladderRecord(golden.spec);
    assert.equal(record.question, golden.question);
    assert.equal(ruleMemo(record), golden.memo, "the memo, word for word");
    assert.equal(record.marketId, golden.marketId, "the id from the template");
    assert.equal(ladderMarketId(golden.question, golden.spec.endsAt, golden.memo), golden.marketId, "the id from the pinned words");
    assert.equal(marketAddress(golden.marketId), golden.address);
    const back = ladderRecordOf(golden.question, endSeconds(record));
    assert.equal(back.marketId, golden.marketId, "read back from the chain's name and end");
  }
});
