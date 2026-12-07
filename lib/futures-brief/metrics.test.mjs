// Run from repo root: node --test lib/futures-brief/metrics.test.mjs
//
// The brief's measures: moves, the volume against its usual hour, volatility, the hour's range, funding a
// year and against other venues, the open interest's change and the book's cost for a size. Pure arithmetic.
import assert from "node:assert/strict";
import test from "node:test";

import {
  MS_1H,
  MS_5M,
  VOLUME_BASELINE_MIN_USD,
  VOLUME_MIN_SESSIONS,
  averageTrueRange,
  closeAt,
  closedBars,
  depthFor,
  fundingAgainstVenues,
  fundingAnnualPercent,
  moveOver,
  openInterestChange,
  sideDepthUsd,
  volatilityDay,
  volumeAroundClock,
  volumeBySession,
} from "./metrics.ts";

const T0 = Date.UTC(2026, 11, 1, 0, 0);
const bar = (t, c, extra = {}) => ({ t, o: c, h: c, l: c, c, v: 1, final: true, ...extra });
const series = (count, span, price, start = T0) => Array.from({ length: count }, (_, index) => bar(start + index * span, price(index)));

test("closed bars only: the open bar is never part of a rule", () => {
  const bars = series(3, MS_5M, () => 10);
  const now = T0 + 2 * MS_5M + 60_000;
  assert.equal(closedBars(bars, MS_5M, now).length, 2);
  assert.equal(closeAt(bars, MS_5M, T0 + MS_5M), 10);
  assert.equal(closeAt(bars, MS_5M, T0), null, "nothing had closed yet");
});

test("a move is measured from the close the window ago, and is null where the bars do not reach", () => {
  const bars = series(30, MS_5M, (index) => 100 + index);
  const now = T0 + 30 * MS_5M;
  /* The close 5 minutes before now is the bar that closed at now − 5m: index 28 (close 128). */
  assert.ok(Math.abs(moveOver(bars, MS_5M, MS_5M, 129, now) - (129 / 128 - 1)) < 1e-12);
  assert.ok(Math.abs(moveOver(bars, MS_5M, MS_1H, 129, now) - (129 / 117 - 1)) < 1e-12);
  assert.equal(moveOver(bars, MS_5M, 24 * MS_1H, 129, now), null);
});

test("a market that never shuts: the last sixty closed minutes over the median hour of the 24 before, in dollars", () => {
  const start = T0;
  /* 100 units at $10 each 5m: $12,000 an hour; the last hour three times that. */
  const bars = Array.from({ length: 300 }, (_, index) => bar(start + index * MS_5M, 10, { v: index >= 288 ? 300 : 100 }));
  const now = start + 300 * MS_5M + 1_000;
  assert.deepEqual(volumeAroundClock(bars, now), { lastUsd: 36_000, usualUsd: 12_000, ratio: 3, samples: 24 });
  /* A missing bar is a 5m without a trade: no volume, not a hole that shifts the hours. */
  const gapped = bars.filter((_, index) => index !== 5);
  assert.equal(volumeAroundClock(gapped, now).ratio, 3);
  assert.deepEqual(volumeAroundClock(bars.slice(10), now), { lastUsd: null, usualUsd: null, ratio: null, samples: 0 }, "the bars do not reach 25 hours back");
  assert.equal(volumeAroundClock(bars.map((item) => ({ ...item, v: null })), now).ratio, null);
});

test("a usual hour under the floor is nothing to measure against: the dollars stay, the ratio is null", () => {
  /* One unit at $10 each 5m: $120 an hour — a market at rest. Its hour of $360 is not «three times». */
  const bars = Array.from({ length: 300 }, (_, index) => bar(T0 + index * MS_5M, 10, { v: index >= 288 ? 3 : 1 }));
  const now = T0 + 300 * MS_5M + 1_000;
  assert.ok(VOLUME_BASELINE_MIN_USD > 120);
  assert.deepEqual(volumeAroundClock(bars, now), { lastUsd: 360, usualUsd: 120, ratio: null, samples: 24 });
  assert.equal(volumeAroundClock(bars, now, 100).ratio, 3, "the floor is the rule, not the arithmetic");
});

/** 1h traded bars over the days before `hour`, by the dollars each day's same clock hour traded (`null` — no bar). */
const sameHours = (hour, dollarsByDayBack, between = 50) => {
  const bars = [];
  const days = dollarsByDayBack.length - 1;
  for (let t = hour - days * 24 * MS_1H; t <= hour; t += MS_1H) {
    const back = (hour - t) / (24 * MS_1H);
    const usd = Number.isInteger(back) ? dollarsByDayBack[back] : between;
    if (usd !== null) bars.push(bar(t, 100, { v: usd / 100 }));
  }
  return bars;
};

test("a market on a calendar: the last closed clock hour against the same hour of earlier weekdays", () => {
  /* Tuesday 1 December 2026, 18:10 UTC: the last closed hour is 17:00–18:00. */
  const now = Date.UTC(2026, 11, 1, 18, 10);
  const hour = Date.UTC(2026, 11, 1, 17);
  /* NVDA as Phoenix sent it: $1,536 that hour; Monday $159,125, Sunday $672, Saturday $2,487, Friday $4,122, the
     holiday Thursday $318, Wednesday $398,333. The weekend is left out; the median of the four weekdays is $81,623.50. */
  const nvda = volumeBySession(sameHours(hour, [1_536, 159_125, 672, 2_487, 4_122, 318, 398_333]), now);
  assert.equal(nvda.samples, 4);
  assert.ok(Math.abs(nvda.usualUsd - 81_623.5) < 1e-6);
  assert.ok(Math.abs(nvda.lastUsd - 1_536) < 1e-6);
  assert.ok(nvda.ratio < 0.02, "an open hour against open hours: no spike, where the day before's shut hours read 7.7");
  /* MRNA: $61,497 against hours of $200–250 — a market at rest gives no ratio, whatever the hour traded. */
  const mrna = volumeBySession(sameHours(hour, [61_497, 247, 198, 205, 207, 216, 240]), now);
  assert.ok(Math.abs(mrna.usualUsd - 228) < 1e-6);
  assert.equal(mrna.ratio, null);
  assert.ok(Math.abs(mrna.lastUsd - 61_497) < 1e-6);
  /* The hours between do not count: a day of shut hours around a busy open one changes nothing. */
  assert.equal(volumeBySession(sameHours(hour, [1_536, 159_125, 672, 2_487, 4_122, 318, 398_333], 5), now).usualUsd, nvda.usualUsd);
});

test("a market on a calendar without three earlier sessions has no usual hour; a covered hour without a bar traded nothing", () => {
  const now = Date.UTC(2026, 11, 1, 18, 10);
  const hour = Date.UTC(2026, 11, 1, 17);
  /* Tuesday back to Saturday: Monday is the one weekday. */
  const short = volumeBySession(sameHours(hour, [40_000, 20_000, 10, 10]), now);
  assert.deepEqual({ ratio: short.ratio, usualUsd: short.usualUsd, samples: short.samples }, { ratio: null, usualUsd: null, samples: 1 });
  assert.ok(Math.abs(short.lastUsd - 40_000) < 1e-6);
  assert.ok(VOLUME_MIN_SESSIONS >= 3);
  /* Friday's hour has no bar: it traded nothing, and is still one of the four. */
  const gap = volumeBySession(sameHours(hour, [30_000, 10_000, 0, 0, null, 20_000, 30_000]), now);
  assert.equal(gap.samples, 4);
  assert.ok(Math.abs(gap.usualUsd - 15_000) < 1e-6);
  assert.ok(Math.abs(gap.ratio - 2) < 1e-9);
  assert.deepEqual(volumeBySession([], now), { lastUsd: null, usualUsd: null, ratio: null, samples: 0 });
  assert.equal(volumeBySession(sameHours(hour, [1, 1, 1, 1, 1, 1, 1]).map((item) => ({ ...item, v: null })), now).lastUsd, null);
});

test("volatility: the day's 5m log returns scaled to a day; flat prices are none", () => {
  const flat = series(289, MS_5M, () => 50);
  const now = T0 + 289 * MS_5M;
  assert.equal(volatilityDay(flat, now), 0);
  const zigzag = series(289, MS_5M, (index) => (index % 2 ? 101 : 100));
  const sigma = volatilityDay(zigzag, now);
  const step = Math.log(101 / 100);
  assert.ok(Math.abs(sigma - step * Math.sqrt(288) * Math.sqrt(288 / 287)) < 1e-9);
  assert.equal(volatilityDay(flat.slice(1), now), null, "a day of returns needs 289 closes");
});

test("the hour's range: the average true range of 14 closed bars, gaps included", () => {
  const bars = Array.from({ length: 15 }, (_, index) => ({ t: T0 + index * MS_1H, o: 100, h: 101, l: 99, c: 100, v: 1, final: true }));
  assert.equal(averageTrueRange(bars, T0 + 15 * MS_1H), 2);
  const gap = bars.map((item, index) => (index === 14 ? { ...item, o: 110, h: 111, l: 109, c: 110 } : item));
  /* The last bar's true range runs from the previous close (100) to its high (111). */
  assert.ok(Math.abs(averageTrueRange(gap, T0 + 15 * MS_1H) - (2 * 13 + 11) / 14) < 1e-12);
});

test("funding a year from Phoenix's rate per period: AAPL's 0.000571 % an hour is 5 % a year", () => {
  assert.ok(Math.abs(fundingAnnualPercent({ ratePercent: 0.000571, periodSeconds: 3600 }, null) - 5.00196) < 1e-9);
  assert.equal(fundingAnnualPercent({ ratePercent: 0.01, periodSeconds: null }, 28_800), 0.01 * 1095);
  assert.equal(fundingAnnualPercent({ ratePercent: 0.01, periodSeconds: null }, null), null);
  /* A skipped point doubles the spacing of the points; the market's own interval still says an hour. */
  assert.ok(Math.abs(fundingAnnualPercent({ ratePercent: 0.000571, periodSeconds: 7200 }, 3600) - 5.00196) < 1e-9);
});

test("funding against other venues: the median, Phoenix's own row never counted", () => {
  const cross = {
    source: "coingecko",
    observedAt: T0,
    quotes: [
      { symbol: "sol", venue: "Binance", fundingAnnualPercent: 10, openInterestUsd: 1, at: T0 },
      { symbol: "SOL", venue: "Bybit", fundingAnnualPercent: 20, openInterestUsd: 1, at: T0 + 1 },
      { symbol: "SOL", venue: "Northbook", fundingAnnualPercent: 40, openInterestUsd: 1, at: T0 + 2 },
      { symbol: "SOL", venue: "Phoenix", fundingAnnualPercent: 99, openInterestUsd: 1, at: T0 },
      { symbol: "SOL", venue: "Drift", fundingAnnualPercent: null, openInterestUsd: 1, at: T0 },
      { symbol: "BTC", venue: "Binance", fundingAnnualPercent: 5, openInterestUsd: 1, at: T0 },
    ],
  };
  const gap = fundingAgainstVenues("SOL", 50, cross);
  assert.equal(gap.venues, 3);
  assert.equal(gap.medianAnnualPercent.value, 20);
  assert.equal(gap.deviationPoints.value, 30);
  assert.equal(gap.deviationPoints.source, "cross.coingecko");
  assert.equal(gap.deviationPoints.at, T0, "as old as the oldest row behind it");
  assert.equal(fundingAgainstVenues("ETH", 50, cross), null);
  assert.equal(fundingAgainstVenues("SOL", 50, null), null);
});

test("funding against other venues: each venue beside the median, by name, an uncertain period marked", () => {
  const cross = {
    source: "coingecko",
    observedAt: T0,
    quotes: [
      { symbol: "SOL", venue: "Northbook", fundingAnnualPercent: 40, openInterestUsd: 1, at: T0 + 2 },
      { symbol: "SOL", venue: "Eastgate", fundingAnnualPercent: 12, openInterestUsd: 1, at: T0, approximate: true },
      { symbol: "SOL", venue: "Phoenix", fundingAnnualPercent: 99, openInterestUsd: 1, at: T0 },
      { symbol: "SOL", venue: "Drift", fundingAnnualPercent: null, openInterestUsd: 1, at: T0 },
    ],
  };
  const gap = fundingAgainstVenues("SOL", 50, cross);
  assert.deepEqual(
    gap.each.map((row) => [row.venue, row.annualPercent.value, row.approximate]),
    [
      ["Eastgate", 12, true],
      ["Northbook", 40, false],
    ],
  );
  assert.equal(gap.each[1].annualPercent.at, T0 + 2, "each row keeps its own time");
  assert.equal(gap.each[0].annualPercent.source, "cross.coingecko");
});

test("the open interest's change since an earlier read", () => {
  assert.deepEqual(openInterestChange(110, { units: 100, at: T0 }, T0 + MS_1H), { change: 0.10000000000000009, spanMs: MS_1H });
  assert.equal(openInterestChange(110, null, T0), null);
  assert.equal(openInterestChange(null, { units: 100, at: T0 }, T0 + MS_1H), null);
  assert.equal(openInterestChange(110, { units: 100, at: T0 }, T0), null, "an earlier read is earlier");
});

test("the book's cost for a size: walked level by level against the mid, short books named", () => {
  const book = { symbol: "SOL", slot: 1, observedAt: T0, bids: [{ price: 99, size: 10 }, { price: 98, size: 10 }], asks: [{ price: 101, size: 10 }, { price: 102, size: 10 }] };
  const depth = depthFor(book, 1_515);
  assert.equal(depth.mid, 100);
  /* 1 010 at 101 (10 units) and 505 at 102 (4.95 units). */
  const units = 10 + 505 / 102;
  assert.ok(Math.abs(depth.buy.averagePrice - 1_515 / units) < 1e-9);
  assert.ok(Math.abs(depth.buy.slippage.value - (1_515 / units / 100 - 1)) < 1e-12);
  assert.equal(depth.buy.slippage.source, "phoenix.book");
  assert.equal(depth.buy.complete, true);
  const big = depthFor(book, 1_000_000);
  assert.equal(big.sell.complete, false);
  assert.equal(big.sell.filledUsd, 990 + 980);
  assert.equal(sideDepthUsd(book.bids), 990 + 980);
  assert.equal(sideDepthUsd(book.asks), 1_010 + 1_020);
  assert.equal(depthFor({ ...book, asks: [] }, 100), null);
});
