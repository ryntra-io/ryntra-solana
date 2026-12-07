// Run from repo root: node --test lib/futures-brief/plan.test.mjs
//
// The draft plan and the asset classes: the entry zone, the stop where the idea is wrong, the target, the
// size from the named risk counted at the zone's worst edge, with no ceiling of Ryntra's; where the price stands against
// the zone and so how the entry is assumed; the leverage that keeps the liquidation past the stop; the book for the
// plan's own size; crypto, stocks, commodities and currency pairs told apart, a shut underlying named.
import assert from "node:assert/strict";
import test from "node:test";

import { assetClassOf, catalogFrom, isCurrencyPair, sessionOf, statsFrom } from "./classes.ts";
import { LIQUIDATION_BUFFER, MIN_REWARD_RISK, leverageBeyondStop, leverageFor, liquidationEstimate, planFor } from "./plan.ts";

const AT = Date.UTC(2026, 11, 1, 18);
const fig = (value, source = "phoenix.candles.1h") => ({ value, source, at: AT });
const level = (price, role, touches = 4, tolerance = 0.5, method = "swing_cluster") => ({
  method,
  role,
  price: fig(price),
  touches,
  tolerance,
  confirmedAt: AT,
  lastTouchAt: AT,
  rule: { timeframe: "1h", lookbackBars: 168, pivotBars: 3 },
  cancel: role === "support" ? { close: "below", price: price - tolerance, timeframe: "1h" } : { close: "above", price: price + tolerance, timeframe: "1h" },
  validUntil: null,
});
const MARKET = { baseLotsDecimals: 2, leverageTiers: [{ maxLeverage: 20, maxSizeUnits: 100 }, { maxLeverage: 10, maxSizeUnits: null }], maxLeverage: 20, takerRate: 0.00035, makerRate: 0.00005, maintenanceRatio: 0.5 };
const deepBook = { symbol: "X", slot: 1, observedAt: AT, bids: [{ price: 100.3, size: 1e6 }], asks: [{ price: 100.5, size: 1e6 }] };
const close = (a, b, epsilon = 1e-9) => Math.abs(a - b) < epsilon;

test("a bounce off support: entry at the level, stop past its cancel, target at the resistance, size from the zone's worst edge", () => {
  const support = level(100, "support");
  const resistance = level(108, "resistance");
  const metrics = { price: fig(100.4, "phoenix.stats"), atr1h: fig(2), levels: [support, resistance], fundingAnnualPercent: fig(10.95, "phoenix.funding") };
  const result = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, deepBook, 100);
  assert.equal(result.ok, true);
  const { plan } = result;
  assert.deepEqual(plan.entry, { low: 100, high: 100.5, mid: 100.25 });
  assert.equal(plan.stop, 100 - 0.5 - 0.2);
  assert.equal(plan.stopRule, "level_cancel");
  assert.equal(plan.target, 108);
  assert.equal(plan.targetRule, "level");
  /* The worst fill in the zone is its high: 100.5 − 99.3 = 1.2 a unit. Reward and size are counted from there. */
  const perUnit = 100.5 - 99.3;
  assert.ok(close(plan.rewardRisk, (108 - 100.5) / perUnit));
  /* 100 / 1.2 = 83.33… units, down to the lot of 0.01. */
  assert.equal(plan.sizeUnits, 83.33);
  assert.ok(plan.riskUsd <= 100 && plan.riskUsd > 99.9);
  /* A fill anywhere in the zone loses the named risk at most: all of it at the high, less at the mid and the low. */
  for (const fill of [plan.entry.low, plan.entry.mid, plan.entry.high]) assert.ok(plan.sizeUnits * (fill - plan.stop) <= 100 + 1e-9, `a fill at ${fill}`);
  assert.ok(close(plan.sizeUnits * (plan.entry.high - plan.stop), plan.riskUsd, 1e-6));
  /* The price is in the zone: a fill now, at the price. */
  assert.deepEqual(plan.priceVsZone, { where: "in", price: metrics.price, distanceUsd: 0 });
  assert.equal(plan.entryOrder, "market");
  assert.equal(plan.entryPrice, 100.4);
  assert.ok(close(plan.notionalUsd, 83.33 * 100.4, 1e-6));
  assert.equal(plan.maxLeverage, 20);
  assert.ok(close(plan.marginAtMaxLeverageUsd, plan.notionalUsd / 20));
  assert.deepEqual(plan.fees.entryLiquidity, "taker");
  assert.ok(close(plan.fees.entryUsd, plan.notionalUsd * 0.00035));
  assert.ok(close(plan.fees.exitUsd, 83.33 * plan.stop * 0.00035));
  assert.equal(plan.fees.builderUsd, null, "no builder fee was read: none is stated");
  assert.ok(close(plan.feesUsd, plan.fees.entryUsd + plan.fees.exitUsd));
  assert.equal(plan.entrySlippage.source, "phoenix.book");
  assert.ok(close(plan.entrySlippage.value, 100.5 / 100.4 - 1));
  assert.equal(plan.book.fills, true);
  /* A long pays positive funding: 10.95 % a year of the notional is 0.03 % a day. */
  assert.ok(close(plan.fundingPerDayUsd, plan.notionalUsd * 0.0003, 1e-6));
  assert.equal(plan.basis.funding, metrics.fundingAnnualPercent);
  assert.deepEqual(result.levels, [support, resistance]);
});

test("a short off resistance mirrors it: the worst edge is the zone's low; funding the shorts receive is a negative cost", () => {
  const resistance = level(110, "resistance");
  const metrics = { price: fig(109.8, "phoenix.stats"), atr1h: fig(2), levels: [resistance, level(100, "support")], fundingAnnualPercent: fig(36.5, "phoenix.funding") };
  const { plan } = planFor({ method: "level_bounce", side: "short", level: resistance }, metrics, MARKET, null, 50);
  assert.deepEqual(plan.entry, { low: 109.5, high: 110, mid: 109.75 });
  assert.equal(plan.stop, 110.7);
  assert.equal(plan.target, 100);
  assert.equal(plan.sizeUnits, 41.66, "50 / (110.7 − 109.5), down to the lot");
  for (const fill of [plan.entry.low, plan.entry.mid, plan.entry.high]) assert.ok(plan.sizeUnits * (plan.stop - fill) <= 50 + 1e-9);
  assert.ok(close(plan.rewardRisk, (109.5 - 100) / 1.2));
  assert.ok(plan.fundingPerDayUsd < 0);
  assert.equal(plan.entrySlippage, null, "no book read, no figure");
  assert.equal(plan.book, null);
});

test("the price outside the zone: the entry is an order resting at the zone — no slippage, the maker's fee, no builder fee", () => {
  const support = level(100, "support");
  const metrics = { price: fig(101.2, "phoenix.stats"), atr1h: fig(2), levels: [support, level(108, "resistance")], fundingAnnualPercent: null };
  const builderBps = { bps: 2, at: AT - 1_000 };
  const { plan } = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, deepBook, 100, { builderBps });
  assert.equal(plan.priceVsZone.where, "target_side");
  assert.ok(close(plan.priceVsZone.distanceUsd, 101.2 - 100.5));
  assert.equal(plan.entryOrder, "resting");
  assert.equal(plan.entryPrice, 100.5, "the edge the price reaches first coming back");
  assert.equal(plan.entrySlippage, null, "a resting order walks no book");
  assert.equal(plan.fees.entryLiquidity, "maker");
  assert.ok(close(plan.fees.entryUsd, plan.notionalUsd * 0.00005));
  assert.equal(plan.fees.builderUsd, 0);
  assert.deepEqual(plan.basis.builderBps, { value: 2, source: "ryntra.builder", at: AT - 1_000 });
  /* The same plan with the price in the zone takes liquidity: the builder's two basis points of the notional. */
  const taking = planFor({ method: "level_bounce", side: "long", level: support }, { ...metrics, price: fig(100.4, "phoenix.stats") }, MARKET, deepBook, 100, { builderBps }).plan;
  assert.ok(close(taking.fees.builderUsd, taking.notionalUsd * 0.0002));
  assert.ok(close(taking.feesUsd, taking.fees.entryUsd + taking.fees.exitUsd + taking.fees.builderUsd));
  /* A price that went through the zone toward the stop is named; one at the stop or past it is no plan at all. */
  const through = planFor({ method: "level_bounce", side: "long", level: support }, { ...metrics, price: fig(99.6, "phoenix.stats") }, MARKET, deepBook, 100).plan;
  assert.equal(through.priceVsZone.where, "stop_side");
  assert.equal(through.entryOrder, "resting");
  assert.deepEqual(planFor({ method: "level_bounce", side: "long", level: support }, { ...metrics, price: fig(99.3, "phoenix.stats") }, MARKET, deepBook, 100), { ok: false, code: "NO_PLAN" });
});

test("no level ahead: the target is two risks away from the worst edge", () => {
  const support = level(100, "support");
  const metrics = { price: fig(100.2, "phoenix.stats"), atr1h: fig(2), levels: [support], fundingAnnualPercent: null };
  const { plan } = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, null, 100);
  assert.equal(plan.targetRule, "r_multiple");
  assert.ok(close(plan.target, 100.5 + 2 * 1.2));
  assert.ok(close(plan.rewardRisk, 2));
  assert.equal(plan.fundingPerDayUsd, null);
});

test("a level ahead too near is no plan: reward under risk", () => {
  const support = level(100, "support");
  const metrics = { price: fig(100.2, "phoenix.stats"), atr1h: fig(2), levels: [support, level(101, "resistance")], fundingAnnualPercent: null };
  const result = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, null, 100);
  assert.deepEqual(result, { ok: false, code: "LOW_REWARD_RISK" });
  assert.ok(MIN_REWARD_RISK > 1);
});

test("momentum: a stop at a level behind, or one and a half ranges away", () => {
  const metrics = { price: fig(120, "phoenix.stats"), atr1h: fig(2), levels: [], fundingAnnualPercent: null };
  const { plan } = planFor({ method: "momentum", side: "long", level: null }, metrics, MARKET, null, 100);
  assert.deepEqual(plan.entry, { low: 119, high: 120, mid: 119.5 });
  assert.equal(plan.stop, 116.5);
  assert.equal(plan.stopRule, "atr_multiple");
  assert.equal(plan.priceVsZone.where, "in");
  assert.ok(plan.sizeUnits * (plan.entry.high - plan.stop) <= 100 + 1e-9);
  const behind = level(117, "support", 3, 0.5);
  const withLevel = planFor({ method: "momentum", side: "long", level: null }, { ...metrics, levels: [behind] }, MARKET, null, 100).plan;
  assert.equal(withLevel.stopRule, "level_cancel");
  assert.equal(withLevel.stop, 116.5 - 0.2);
});

test("a size as large as the risk asks: Ryntra sets no ceiling, and says what the book holds", () => {
  const support = level(100, "support");
  const metrics = { price: fig(100.4, "phoenix.stats"), atr1h: fig(2), levels: [support], fundingAnnualPercent: null };
  const small = { ...deepBook, bids: [{ price: 100.3, size: 10 }], asks: [{ price: 100.5, size: 10 }] };
  const { plan } = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, small, 5_000_000);
  assert.ok(plan.notionalUsd > 400_000_000);
  assert.ok(plan.riskUsd > 4_999_999, "the size is the risk's, uncut");
  /* The visible book is $1,005 of asks and $1,003 of bids: it cannot fill the plan, so no slippage is made up. */
  assert.equal(plan.entryOrder, "market");
  assert.equal(plan.entrySlippage, null);
  assert.deepEqual(plan.book, { entryDepthUsd: { value: 1_005, source: "phoenix.book", at: AT }, exitDepthUsd: { value: 1_003, source: "phoenix.book", at: AT }, fills: false });
  assert.equal(planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, null, 0).ok, false);
});

test("prices are put on the market's tick", () => {
  /* NVDA's units: a tick of 10 quote lots at three base decimals is one cent. */
  const market = { ...MARKET, baseLotsDecimals: 3, tickSize: 10 };
  const support = level(155.94, "support", 4, 0.5123);
  const metrics = { price: fig(156.2, "phoenix.stats"), atr1h: fig(2.0493), levels: [support, level(160.6712, "resistance", 3, 0.5123)], fundingAnnualPercent: null };
  const { plan } = planFor({ method: "level_bounce", side: "long", level: support }, metrics, market, null, 100);
  assert.deepEqual([plan.entry.low, plan.entry.high, plan.stop, plan.target], [155.94, 156.45, 155.22, 160.67]);
  /* Without the tick the same plan keeps its raw prices. */
  const raw = planFor({ method: "level_bounce", side: "long", level: support }, metrics, MARKET, null, 100).plan;
  assert.ok(close(raw.entry.high, 155.94 + 2.0493 * 0.25));
});

test("the liquidation estimate: Phoenix's maintenance margin on the tier's leverage", () => {
  /* A short at 10× on a 10× market keeping half the initial margin: liquidated 4.76 % above the entry. */
  assert.ok(close(liquidationEstimate("short", 100, 10, 10, 0.5), 110 / 1.05));
  /* A long at 20× on a 20× market: 2.56 % below. Without leverage a long has none. */
  assert.ok(close(liquidationEstimate("long", 100, 20, 20, 0.5), 95 / 0.975));
  assert.equal(liquidationEstimate("long", 100, 1, 20, 0.5), null);
  /* Less leverage on the same market puts it farther: 5× on the 20× market. */
  assert.ok(close(liquidationEstimate("long", 100, 5, 20, 0.5), 80 / 0.975));
  assert.equal(liquidationEstimate("long", 100, 20, 20, 0), null, "no margin rule read, no estimate");
});

test("the suggested leverage keeps the liquidation past the stop, with half the stop's distance to spare", () => {
  /* A stop 6.39 % above a short's entry on a 10× market: at 10× the liquidation (4.76 %) comes first. Six is the most. */
  assert.equal(leverageBeyondStop("short", 100, 106.39, 10, 0.5), 6);
  const at6 = liquidationEstimate("short", 100, 6, 10, 0.5);
  const at7 = liquidationEstimate("short", 100, 7, 10, 0.5);
  assert.ok(at6 >= 106.39 + 6.39 * LIQUIDATION_BUFFER && at7 < 106.39 + 6.39 * LIQUIDATION_BUFFER);
  /* A tight stop leaves the market's own leverage. */
  assert.equal(leverageBeyondStop("long", 100, 99.2, 20, 0.5), 20);
  /* In a plan: the tier's leverage stays a fact beside the suggestion. */
  const market = { ...MARKET, leverageTiers: [{ maxLeverage: 10, maxSizeUnits: null }], maxLeverage: 10 };
  const resistance = level(100, "resistance", 4, 5.19);
  const metrics = { price: fig(99.5, "phoenix.stats"), atr1h: fig(4), levels: [resistance], fundingAnnualPercent: null };
  const { plan } = planFor({ method: "level_bounce", side: "short", level: resistance }, metrics, market, null, 100);
  assert.deepEqual([plan.entry.low, plan.entry.high], [99, 100]);
  assert.ok(close(plan.stop, 105.59));
  assert.equal(plan.maxLeverage, 10);
  assert.ok(plan.liquidationAtMaxLeverage < plan.stop, "at the market's leverage the liquidation comes before the stop");
  assert.equal(plan.suggestedLeverage, 6);
  assert.ok(plan.liquidationAtSuggestedLeverage - plan.entry.low >= (plan.stop - plan.entry.low) * (1 + LIQUIDATION_BUFFER));
  assert.ok(close(plan.marginAtSuggestedLeverageUsd, plan.notionalUsd / 6));
  assert.deepEqual(plan.basis.maintenanceRatio, { value: 0.5, source: "phoenix.markets", at: AT });
  /* Without the market's margin rule nothing is suggested. */
  const blind = planFor({ method: "level_bounce", side: "short", level: resistance }, metrics, { ...market, maintenanceRatio: null }, null, 100).plan;
  assert.deepEqual([blind.suggestedLeverage, blind.liquidationAtSuggestedLeverage, blind.liquidationAtMaxLeverage, blind.maxLeverage], [null, null, null, 10]);
});

test("leverage by the tier the size falls in", () => {
  assert.equal(leverageFor(MARKET, 50), 20);
  assert.equal(leverageFor(MARKET, 500), 10);
  assert.equal(leverageFor({ leverageTiers: [], maxLeverage: 5 }, 1), 5);
});

test("asset classes from Phoenix's catalog: crypto, stocks, commodities and currency pairs", () => {
  const config = [
    { symbol: "SOL", metadata: { assetClass: "crypto" } },
    { symbol: "AAPL", metadata: { assetClass: "equities", calendar: { nextMarketTransitionUtc: "2026-12-05T01:00:00Z" }, earningsDates: ["2027-02-04T00:00:00Z", "2026-10-30T00:00:00Z"] } },
    { symbol: "GOLD", metadata: { assetClass: "commodities" } },
    { symbol: "EURUSD", metadata: { assetClass: null, calendar: null } },
    { symbol: "MYSTERY", metadata: {} },
  ];
  const catalog = catalogFrom(config);
  const of = (symbol, group, calendar) => assetClassOf({ symbol, group, calendar }, catalog.get(symbol.toLowerCase()));
  assert.equal(of("SOL", "crypto", false), "crypto");
  assert.equal(of("AAPL", "rwa", true), "equity");
  assert.equal(of("GOLD", "rwa", true), "commodity");
  assert.equal(of("EURUSD", "rwa", true), "fx");
  assert.equal(of("MYSTERY", "rwa", true), "other", "a calendar market is never guessed a stock");
  assert.equal(isCurrencyPair("USDJPY"), true);
  assert.equal(isCurrencyPair("WTIOIL"), false);
  const aapl = catalog.get("aapl");
  assert.deepEqual(aapl.earningsAt, [Date.parse("2026-10-30T00:00:00Z"), Date.parse("2027-02-04T00:00:00Z")]);
  const session = sessionOf({ status: "active", state: "trading", calendar: true }, "equity", aapl, AT);
  assert.deepEqual(session, { state: "trading", underlyingOpen: true, nextTransitionAt: Date.parse("2026-12-05T01:00:00Z"), nextEarningsAt: Date.parse("2027-02-04T00:00:00Z") });
});

test("a shut underlying is its own sign: Phoenix pricing it itself is no open market", () => {
  assert.equal(sessionOf({ status: "active", state: "internalPricing", calendar: true }, "equity", undefined, AT).underlyingOpen, false);
  assert.equal(sessionOf({ status: "active", state: "underlyingClosed", calendar: true }, "commodity", undefined, AT).underlyingOpen, false);
  assert.equal(sessionOf({ status: "active", state: "unknown", calendar: true }, "fx", undefined, AT).underlyingOpen, null);
  assert.equal(sessionOf({ status: "active", state: "trading", calendar: false }, "crypto", undefined, AT).underlyingOpen, true);
});

test("the stats' own time and the running funding, by symbol", () => {
  const stats = statsFrom({ markets: [{ symbol: "NVDA", timestamp_ms: "1796148620000", annualized_funding_rate: 5.5927983145 }, { symbol: "ODD", annualized_funding_rate: 99_999 }, { symbol: "BARE" }] });
  assert.deepEqual(stats.get("nvda"), { at: 1_796_148_620_000, fundingNowAnnualPercent: 5.5927983145 });
  assert.deepEqual(stats.get("odd"), { at: null, fundingNowAnnualPercent: null }, "a rate no market pays is a unit misread");
  assert.deepEqual(stats.get("bare"), { at: null, fundingNowAnnualPercent: null });
  assert.equal(statsFrom(null).size, 0);
});
