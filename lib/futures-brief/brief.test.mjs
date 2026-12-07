// Run from repo root: node --test lib/futures-brief/brief.test.mjs
//
// The brief on Phoenix's real answers (`fixtures/capture.mjs`, 01.12.2026 18:10 UTC): all 115 markets with
// their stats and the 30 the brief reads deep. It gives its candidates, five at most, each with its reasons by data and a
// draft plan; on the quiet read (the same read's markets that showed no reason) it says to stand aside; on a read of
// too little it says so, and never «stand aside».
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";

import { inputFrom } from "./assemble.ts";
import { CANDIDATE_BARS, CANDLES_MAX_AGE_MS, MAX_CANDIDATES, barsOf, MIN_DEEP_COVERAGE, MIN_SCORE, THRESHOLDS, briefFrom, coverageOf, deepListOf, reasonsOf, setupOf } from "./brief.ts";
import { catalogFrom } from "./classes.ts";
import { LIQUIDATION_BUFFER, planFor } from "./plan.ts";
import { marketsFrom, symbolKey, tickUsd } from "../phoenix/market-data.ts";

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))));
const SNAPSHOT = load("snapshot");
const QUIET = load("quiet");
const PARAMS = { sizeUsd: 10_000, riskUsd: 100 };

const SOURCES = /^(phoenix\.(markets|stats|candles\.5m|candles\.1h|book|funding|snapshots)|ryntra\.builder|cross\.[a-z0-9-]+)$/;

/**
 * Every plan the read can make, a candidate or not: each market with a setup, planned from the named risk. The rules of
 * a plan hold for all of them, not for the few the score lets through.
 */
function plansOf(snapshot, riskUsd) {
  const input = inputFrom(snapshot, { ...PARAMS, riskUsd, builderBps: { bps: 2, at: snapshot.at } });
  const { markets } = marketsFrom(snapshot.config, snapshot.stats, snapshot.at);
  const out = [];
  for (const metrics of briefFrom(input).markets) {
    const setup = setupOf(metrics, reasonsOf(metrics));
    if (!setup) continue;
    const market = markets.find((item) => item.symbol === metrics.symbol);
    const book = input.deep.get(symbolKey(metrics.symbol))?.book;
    const planned = planFor(setup, metrics, market, book, riskUsd, { marketsAt: input.marketsAt, fundingNow: metrics.fundingNowAnnualPercent, builderBps: input.builderBps });
    if (planned.ok) out.push({ symbol: metrics.symbol, market, book, plan: planned.plan });
  }
  return out;
}

/** Every figure anywhere in a value: an object with exactly a number, a source and a time. */
function figuresIn(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => figuresIn(item, out));
  else if (value && typeof value === "object") {
    if (typeof value.value === "number" && typeof value.source === "string" && "at" in value) out.push(value);
    else Object.values(value).forEach((item) => figuresIn(item, out));
  }
  return out;
}

/** Every string anywhere in a value. */
function stringsIn(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => stringsIn(item, out));
  else if (value && typeof value === "object") Object.values(value).forEach((item) => stringsIn(item, out));
  return out;
}

test("the fixture is a whole read: every market of Phoenix, thirty read deep", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  assert.equal(brief.markets.length, 115);
  assert.equal(brief.markets.filter((metrics) => metrics.deep).length, 30);
  const classes = Object.fromEntries(brief.classes.map((summary) => [summary.assetClass, summary.markets]));
  assert.deepEqual(classes, { crypto: 56, equity: 52, commodity: 4, fx: 3 });
  /* The deep list the route reads is the one the fixture holds. */
  const { markets } = marketsFrom(SNAPSHOT.config, SNAPSHOT.stats, SNAPSHOT.at);
  assert.deepEqual(deepListOf(markets, catalogFrom(SNAPSHOT.config), SNAPSHOT.at).sort(), Object.keys(SNAPSHOT.deep).sort());
});

test("all markets: the candidates, five at most, each with its reasons by data and a draft plan", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  assert.equal(brief.verdict, null);
  assert.deepEqual(brief.coverage, { priced: 115, wanted: 30, read: 30, share: 1, enough: true });
  assert.ok(brief.candidates.length >= 1 && brief.candidates.length <= MAX_CANDIDATES, `${brief.candidates.length} candidates`);
  /* NVDA and MSTR stood here on a volume «spike» measured against their shut hours, HYPE on a level whose third
     «touch» was the price going through it: with both counted honestly this read has two. */
  assert.deepEqual(
    brief.candidates.map((candidate) => candidate.symbol),
    ["JUP", "SNDK"],
  );
  for (const candidate of brief.candidates) {
    assert.ok(candidate.score >= MIN_SCORE);
    assert.ok(candidate.reasons.length > 0);
    for (const reason of candidate.reasons) {
      assert.ok(reason.strength >= 1);
      assert.ok(Object.keys(reason.figures).length > 0, `${candidate.symbol} ${reason.code} has its numbers`);
    }
    const { plan } = candidate;
    const long = plan.side === "long";
    assert.ok(plan.entry.low < plan.entry.high);
    assert.ok(long ? plan.stop < plan.entry.low && plan.target > plan.entry.high : plan.stop > plan.entry.high && plan.target < plan.entry.low, `${candidate.symbol}: stop and target on their sides`);
    assert.ok(plan.rewardRisk >= 1.5);
    assert.ok(plan.riskUsd <= PARAMS.riskUsd + 1e-9 && plan.riskUsd > PARAMS.riskUsd * 0.99, `${candidate.symbol}: the size loses the named risk at the stop`);
    assert.ok(candidate.levels.length >= 1, "the plan names the levels it stands on");
  }
});

test("every plan this read can make: a fill at either edge of the zone loses the named risk at most", () => {
  for (const riskUsd of [100, 2_500]) {
    const plans = plansOf(SNAPSHOT, riskUsd);
    assert.ok(plans.length >= 6, `${plans.length} plans`);
    /* The plans that stood in the candidates before are among them, NVDA and MSTR included. */
    for (const symbol of ["NVDA", "MSTR", "JUP", "SNDK"]) assert.ok(plans.some((item) => item.symbol === symbol), symbol);
    for (const { symbol, plan } of plans) {
      const lossAt = (fill) => plan.sizeUnits * (plan.side === "long" ? fill - plan.stop : plan.stop - fill);
      for (const fill of [plan.entry.low, plan.entry.mid, plan.entry.high]) {
        assert.ok(lossAt(fill) > 0 && lossAt(fill) <= riskUsd + 1e-6, `${symbol}: a fill at ${fill} loses ${lossAt(fill)} of ${riskUsd}`);
      }
      const worst = plan.side === "long" ? plan.entry.high : plan.entry.low;
      assert.ok(Math.abs(lossAt(worst) - plan.riskUsd) < 1e-6, `${symbol}: the plan's risk is the worst edge's`);
      /* The lot rounds the size down by less than one lot's risk. */
      assert.ok(plan.riskUsd > riskUsd * 0.98, `${symbol}: ${plan.riskUsd}`);
      assert.ok(plan.rewardRisk >= 1.5 - 1e-9);
    }
  }
});

test("every plan this read can make: the entry is a fill now only with the price in the zone", () => {
  const plans = plansOf(SNAPSHOT, 100);
  const where = new Set();
  for (const { symbol, market, plan } of plans) {
    const price = plan.priceVsZone.price.value;
    const inside = price >= plan.entry.low - 1e-9 && price <= plan.entry.high + 1e-9;
    where.add(plan.priceVsZone.where);
    assert.equal(plan.priceVsZone.where === "in", inside, symbol);
    assert.equal(plan.priceVsZone.price.source, "phoenix.stats");
    if (inside) {
      assert.equal(plan.entryOrder, "market", symbol);
      assert.equal(plan.entryPrice, price);
      assert.equal(plan.priceVsZone.distanceUsd, 0);
      assert.equal(plan.fees.entryLiquidity, "taker");
      assert.ok(Math.abs(plan.fees.builderUsd - (plan.notionalUsd * 2) / 10_000) < 1e-9);
    } else {
      assert.equal(plan.entryOrder, "resting", symbol);
      assert.equal(plan.entrySlippage, null, `${symbol}: a resting order has no slippage figure`);
      assert.equal(plan.fees.entryLiquidity, "maker");
      assert.equal(plan.fees.builderUsd, 0);
      assert.ok(plan.priceVsZone.distanceUsd > 0);
      assert.ok(plan.entryPrice === plan.entry.low || plan.entryPrice === plan.entry.high);
    }
    assert.ok(Math.abs(plan.notionalUsd - plan.sizeUnits * plan.entryPrice) < 1e-6);
    /* Every price of the plan is on the market's tick. */
    const tick = tickUsd(market);
    for (const value of [plan.entry.low, plan.entry.high, plan.stop, plan.target]) {
      assert.ok(Math.abs(value / tick - Math.round(value / tick)) < 1e-6, `${symbol}: ${value} on the tick of ${tick}`);
    }
  }
  /* In this read every price has left its zone toward the target: the old drafts counted a fill now for each of them. */
  assert.deepEqual([...where], ["target_side"]);
});

test("every plan this read can make: at the suggested leverage the liquidation lies past the stop", () => {
  const plans = plansOf(SNAPSHOT, 100);
  for (const { symbol, market, plan } of plans) {
    assert.equal(market.maintenanceRatio, 0.5, `${symbol}: Phoenix's maintenance share`);
    assert.ok(Number.isInteger(plan.suggestedLeverage) && plan.suggestedLeverage >= 1 && plan.suggestedLeverage <= plan.maxLeverage, `${symbol}: ${plan.suggestedLeverage} of ${plan.maxLeverage}`);
    assert.ok(Math.abs(plan.marginAtSuggestedLeverageUsd - plan.notionalUsd / plan.suggestedLeverage) < 1e-9);
    const worst = plan.side === "long" ? plan.entry.high : plan.entry.low;
    const stopAway = Math.abs(worst - plan.stop);
    const liquidation = plan.liquidationAtSuggestedLeverage;
    if (liquidation === null) {
      assert.ok(plan.side === "long" && plan.suggestedLeverage === 1, `${symbol}: only a long without leverage has none`);
      continue;
    }
    /* Farther from any entry in the zone than the stop, with half the stop's distance to spare. */
    assert.ok(plan.side === "long" ? liquidation < plan.stop : liquidation > plan.stop, `${symbol}: ${liquidation} against the stop ${plan.stop}`);
    assert.ok(Math.abs(worst - liquidation) >= stopAway * (1 + LIQUIDATION_BUFFER) - 1e-9, symbol);
    /* One step of leverage more, where the market has one, would not keep that room — the suggestion is the highest. */
    assert.ok(plan.suggestedLeverage === Math.floor(plan.maxLeverage) || Math.abs(worst - plan.liquidationAtMaxLeverage) < stopAway * (1 + LIQUIDATION_BUFFER));
  }
});

test("a session market's volume is measured against the same hour of its earlier sessions", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  const of = (symbol) => brief.markets.find((metrics) => metrics.symbol === symbol);
  /* NVDA, 17:00–18:00 UTC: $1,536 against a usual $81,623 — where the day before's shut hours read 7.7 times. */
  const nvda = of("NVDA");
  assert.equal(nvda.volumeBaseline, "same_hour_prior_sessions");
  assert.equal(nvda.volumeRatio1h.source, "phoenix.candles.1h");
  assert.ok(Math.abs(nvda.volume1hUsd.value - 1_536) < 1 && Math.abs(nvda.volumeUsualHourUsd.value - 81_623) < 1);
  assert.ok(nvda.volumeRatio1h.value < 0.02);
  /* MRNA (492 times before), CBRS (250) and USDJPY (67): a usual hour of some $200 is no measure — no ratio. */
  for (const [symbol, hourUsd] of [["MRNA", 61_497], ["CBRS", 152_139], ["USDJPY", 37_709]]) {
    const metrics = of(symbol);
    assert.equal(metrics.volumeRatio1h, null, symbol);
    assert.ok(Math.abs(metrics.volume1hUsd.value - hourUsd) < 1, symbol);
    assert.ok(metrics.volumeUsualHourUsd.value < 300, symbol);
    assert.equal(reasonsOf(metrics).some((reason) => reason.code === "VOLUME_SPIKE"), false, symbol);
  }
  /* MSTR: 4.7 times its usual hour, on $45,686 — under the floor an hour must trade to be a signal. */
  const mstr = of("MSTR");
  assert.ok(mstr.volumeRatio1h.value > 4.5 && mstr.volume1hUsd.value < THRESHOLDS.VOLUME_SPIKE.minUsd);
  assert.equal(reasonsOf(mstr).some((reason) => reason.code === "VOLUME_SPIKE"), false);
  /* A market that never shuts keeps the day before as its measure. */
  const sol = of("SOL");
  assert.equal(sol.volumeBaseline, "prior_24h");
  assert.equal(sol.volumeRatio1h.source, "phoenix.candles.5m");
  /* No market of this read clears the score on volume alone. */
  for (const metrics of brief.markets) {
    const spike = reasonsOf(metrics).find((reason) => reason.code === "VOLUME_SPIKE");
    if (spike) assert.ok(spike.figures.volume1hUsd.value >= THRESHOLDS.VOLUME_SPIKE.minUsd && spike.figures.volumeUsualHourUsd.value >= 1_000, metrics.symbol);
  }
});

test("a size the book cannot fill is said, never cut: no slippage figure, the depth and the notional as numbers", () => {
  /* NVDA at a risk of $10,000: some $1.27M of notional against $0.94M of visible asks. */
  const nvda = plansOf(SNAPSHOT, 10_000).find((item) => item.symbol === "NVDA").plan;
  assert.ok(nvda.notionalUsd > 1_200_000 && nvda.notionalUsd < 1_350_000, String(nvda.notionalUsd));
  assert.ok(nvda.book.entryDepthUsd.value > 900_000 && nvda.book.entryDepthUsd.value < 980_000, String(nvda.book.entryDepthUsd.value));
  assert.equal(nvda.book.fills, false);
  assert.equal(nvda.entrySlippage, null);
  assert.ok(nvda.riskUsd > 9_990, "the size is the risk's");
  /* In the brief: the same candidates as at $100, a hundred times the size, each carrying the fact. */
  const small = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  const big = briefFrom(inputFrom(SNAPSHOT, { ...PARAMS, riskUsd: 10_000 }));
  assert.deepEqual(big.candidates.map((candidate) => candidate.symbol), small.candidates.map((candidate) => candidate.symbol));
  for (const candidate of big.candidates) {
    const before = small.candidates.find((item) => item.symbol === candidate.symbol).plan;
    assert.ok(Math.abs(candidate.plan.sizeUnits / before.sizeUnits - 100) < 0.2, candidate.symbol);
    const short = candidate.risks.find((risk) => risk.code === "BOOK_SHORT");
    assert.ok(short, `${candidate.symbol} names the short book`);
    assert.deepEqual(Object.keys(short.figures).sort(), ["entryDepthUsd", "exitDepthUsd", "notionalUsd"]);
    assert.equal(short.figures.notionalUsd.value, candidate.plan.notionalUsd);
    assert.ok(Math.min(short.figures.entryDepthUsd.value, short.figures.exitDepthUsd.value) < short.figures.notionalUsd.value);
    assert.equal(candidate.plan.entrySlippage, null);
    assert.equal(small.candidates.find((item) => item.symbol === candidate.symbol).risks.some((risk) => risk.code === "BOOK_SHORT"), false);
  }
  assert.equal(big.skipped.some((skip) => skip.code === "THIN_BOOK"), false, "no market is dropped for the size");
});

test("funding against the plan is a risk only when a day of it takes 5 % of the risk", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  const paying = brief.candidates.filter((candidate) => candidate.risks.some((risk) => risk.code === "FUNDING_AGAINST")).map((candidate) => candidate.symbol);
  assert.deepEqual(paying, ["JUP"]);
  for (const candidate of brief.candidates) {
    const share = candidate.plan.fundingPerDayUsd / candidate.plan.riskUsd;
    assert.equal(share >= 0.05, paying.includes(candidate.symbol), `${candidate.symbol}: ${share}`);
    /* The plan counts funding from the running hour's rate, which the stats state with their own time. */
    assert.equal(candidate.plan.basis.funding.source, "phoenix.stats");
    assert.equal(candidate.plan.basis.funding.at, 1_796_148_620_000);
  }
  /* Both rates are carried, each with its own time: the last settled hour's and the running one's. */
  const sol = brief.markets.find((metrics) => metrics.symbol === "SOL");
  assert.ok(Math.abs(sol.fundingAnnualPercent.value - 0.001232 * 8_760) < 1e-9, "the market's own interval, not the points' spacing of 3 599 s");
  assert.equal(sol.fundingAnnualPercent.at, 1_796_148_000_000);
  assert.ok(Math.abs(sol.fundingNowAnnualPercent.value - 8.54805159166) < 1e-9);
  assert.equal(sol.price.at, 1_796_148_620_000, "the stats' own time, not the read's");
});

test("every number carries its source and its time; no sentence, no chance of success", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  const figures = figuresIn(brief);
  assert.ok(figures.length > 500, `${figures.length} figures`);
  for (const item of figures) {
    assert.match(item.source, SOURCES);
    assert.ok(Number.isFinite(item.value));
    assert.ok(Number.isFinite(item.at) && item.at > Date.UTC(2026, 0, 1) && item.at <= SNAPSHOT.at, `${item.source} at ${item.at}`);
  }
  const text = JSON.stringify(brief).toLowerCase();
  for (const word of ["probab", "chance", "confidence", "win rate", "winrate", "success"]) assert.equal(text.includes(word), false, word);
  /* Strings out are codes, names and symbols only — never a sentence for a person. */
  for (const value of stringsIn(brief.candidates)) assert.match(value, /^[A-Za-z0-9_.-]{1,40}$/, value);
});

test("the quiet read: no reason anywhere, the verdict to stand aside", () => {
  const brief = briefFrom(inputFrom(QUIET, PARAMS));
  assert.ok(brief.markets.length >= 5);
  for (const metrics of brief.markets) assert.deepEqual(reasonsOf(metrics), [], metrics.symbol);
  assert.deepEqual(brief.candidates, []);
  /* Stand aside is a word about a market that was read: every market of this read came whole. */
  assert.equal(brief.coverage.enough, true);
  assert.equal(brief.coverage.read, brief.coverage.wanted);
  assert.deepEqual(brief.verdict, { code: "STAND_ASIDE", checked: brief.markets.length, withSignals: 0 });
});

test("without the deep reads nothing is suggested, and it is not called a quiet market", () => {
  const brief = briefFrom(inputFrom({ ...SNAPSHOT, deep: {} }, PARAMS));
  assert.deepEqual(brief.candidates, []);
  assert.deepEqual(brief.coverage, { priced: 115, wanted: 30, read: 0, share: 0, enough: false });
  assert.equal(brief.verdict.code, "NOT_ENOUGH_READ");
  assert.ok(brief.skipped.every((skip) => skip.code === "NO_DEEP_READ" || skip.code === "UNDERLYING_CLOSED" || skip.code === "NOT_TRADING"));
});

test("the stats not read is not enough either: no price, no brief", () => {
  const brief = briefFrom(inputFrom({ ...SNAPSHOT, stats: null }, PARAMS));
  assert.equal(brief.coverage.priced, 0);
  assert.equal(brief.coverage.enough, false);
  assert.deepEqual(brief.candidates, []);
  assert.equal(brief.verdict.code, "NOT_ENOUGH_READ");
});

test("four in five of the deep reads make a brief; fewer do not, and what qualified is named, not suggested", () => {
  const wanted = Object.keys(SNAPSHOT.deep);
  const keep = (count, always) => {
    const rest = wanted.filter((symbol) => !always.includes(symbol)).slice(0, count - always.length);
    return Object.fromEntries(Object.entries(SNAPSHOT.deep).filter(([symbol]) => always.includes(symbol) || rest.includes(symbol)));
  };
  assert.equal(MIN_DEEP_COVERAGE, 0.8);
  /* 24 of 30 with JUP and SNDK among them: a brief. */
  const enough = briefFrom(inputFrom({ ...SNAPSHOT, deep: keep(24, ["JUP", "SNDK"]) }, PARAMS));
  assert.equal(Object.keys(keep(24, ["JUP", "SNDK"])).length, 24);
  assert.deepEqual(enough.coverage, { priced: 115, wanted: wanted.length, read: 24, share: 0.8, enough: true });
  assert.deepEqual(enough.candidates.map((candidate) => candidate.symbol), ["JUP", "SNDK"]);
  /* 23 of 30: the same two qualified, and neither is suggested. */
  const short = briefFrom(inputFrom({ ...SNAPSHOT, deep: keep(23, ["JUP", "SNDK"]) }, PARAMS));
  assert.equal(short.coverage.read, 23);
  assert.equal(short.coverage.enough, false);
  assert.deepEqual(short.candidates, []);
  assert.equal(short.verdict.code, "NOT_ENOUGH_READ");
  assert.deepEqual(short.skipped.filter((skip) => skip.code === "NOT_ENOUGH_READ").map((skip) => skip.symbol), ["JUP", "SNDK"]);
  assert.equal(short.classes.reduce((sum, summary) => sum + summary.candidates, 0), 0);
  assert.deepEqual(coverageOf(inputFrom({ ...SNAPSHOT, deep: keep(23, ["JUP", "SNDK"]) }, PARAMS)), short.coverage);
});

test("a market whose newest candle is older than the stated age is not measured as now", () => {
  /* JUP's candles as read 25 minutes before the markets: its newest 5m bar is past the age. */
  const old = SNAPSHOT.at - 25 * 60_000;
  const cut = (candles) => ({ ...candles, bars: candles.bars.filter((bar) => bar.time <= old) });
  const jup = SNAPSHOT.deep.JUP;
  const brief = briefFrom(inputFrom({ ...SNAPSHOT, deep: { ...SNAPSHOT.deep, JUP: { ...jup, candles5m: cut(jup.candles5m), candles1h: cut(jup.candles1h) } } }, PARAMS));
  const metrics = brief.markets.find((item) => item.symbol === "JUP");
  assert.ok(SNAPSHOT.at - metrics.lastCandleAt > CANDLES_MAX_AGE_MS);
  assert.equal(brief.candidates.some((candidate) => candidate.symbol === "JUP"), false);
  assert.equal(brief.skipped.find((skip) => skip.symbol === "JUP")?.code, "STALE_CANDLES");
  assert.equal(brief.coverage.read, 29, "and it is not counted as read");
  /* Every market of the whole read is fresh. */
  for (const item of briefFrom(inputFrom(SNAPSHOT, PARAMS)).markets) if (item.deep) assert.ok(SNAPSHOT.at - item.lastCandleAt <= CANDLES_MAX_AGE_MS, item.symbol);
});

test("other venues' funding, when given, is measured against Phoenix's and can be a reason", () => {
  const base = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  const sol = base.markets.find((metrics) => metrics.symbol === "SOL");
  assert.equal(sol.fundingVsVenues, null, "Phoenix alone without the input");
  const phoenix = sol.fundingAnnualPercent.value;
  const crossVenue = {
    source: "coingecko",
    observedAt: SNAPSHOT.at - 60_000,
    quotes: [
      { symbol: "SOL", venue: "Binance", fundingAnnualPercent: phoenix - 40, openInterestUsd: 1e9, at: SNAPSHOT.at - 60_000 },
      { symbol: "SOL", venue: "Bybit", fundingAnnualPercent: phoenix - 30, openInterestUsd: 5e8, at: SNAPSHOT.at - 60_000 },
    ],
  };
  const brief = briefFrom(inputFrom(SNAPSHOT, { ...PARAMS, crossVenue }));
  const withVenues = brief.markets.find((metrics) => metrics.symbol === "SOL");
  assert.ok(Math.abs(withVenues.fundingVsVenues.deviationPoints.value - 35) < 1e-9);
  assert.equal(withVenues.fundingVsVenues.venues, 2);
  assert.ok(reasonsOf(withVenues).some((reason) => reason.code === "FUNDING_GAP"));
  assert.equal(brief.inputsAt.crossVenue, crossVenue.observedAt);
});

test("a shut underlying is never a candidate, whatever it shows", () => {
  const closed = SNAPSHOT.config.map((market) => (market.symbol === "NVDA" ? { ...market, commodityMetadata: { ...market.commodityMetadata, status: "closed" } } : market));
  const brief = briefFrom(inputFrom({ ...SNAPSHOT, config: closed }, PARAMS));
  assert.equal(brief.candidates.some((candidate) => candidate.symbol === "NVDA"), false);
  const nvda = brief.markets.find((metrics) => metrics.symbol === "NVDA");
  assert.equal(nvda.session.underlyingOpen, false);
  assert.deepEqual(brief.skipped.find((skip) => skip.symbol === "NVDA")?.code, "UNDERLYING_CLOSED");
});

test("the named risk sizes the plan; the named size walks the book", () => {
  const small = briefFrom(inputFrom(SNAPSHOT, { sizeUsd: 1_000, riskUsd: 25 }));
  const big = briefFrom(inputFrom(SNAPSHOT, { sizeUsd: 100_000, riskUsd: 400 }));
  const pick = (brief) => brief.candidates.find((candidate) => candidate.symbol === "SNDK").plan;
  assert.ok(Math.abs(pick(big).sizeUnits / pick(small).sizeUnits - 16) < 0.01);
  const sol = (brief) => brief.markets.find((metrics) => metrics.symbol === "SOL").depth;
  assert.equal(sol(small).sizeUsd, 1_000);
  assert.ok(sol(big).buy.slippage.value >= sol(small).buy.slippage.value);
});

test("each candidate carries its market's last hours — the same 1h mark bars its levels came from, newest last", () => {
  const brief = briefFrom(inputFrom(SNAPSHOT, PARAMS));
  assert.ok(brief.candidates.length > 0);
  for (const candidate of brief.candidates) {
    assert.ok(candidate.bars, candidate.symbol);
    assert.equal(candidate.bars.source, "phoenix.candles.1h");
    assert.equal(candidate.bars.timeframe, "1h");
    assert.ok(candidate.bars.bars.length > 0 && candidate.bars.bars.length <= CANDIDATE_BARS);
    for (let i = 1; i < candidate.bars.bars.length; i += 1) assert.ok(candidate.bars.bars[i].t > candidate.bars.bars[i - 1].t, "oldest first");
    for (const bar of candidate.bars.bars) assert.ok(bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c), `${candidate.symbol}: a bar's range holds its open and close`);
  }
  assert.equal(barsOf(undefined, 1), null, "no read, no picture");
  assert.equal(barsOf({ candles1h: [] }, 1), null);
});
