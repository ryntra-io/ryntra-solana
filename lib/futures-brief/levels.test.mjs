// Run from repo root: node --test lib/futures-brief/levels.test.mjs
//
// Levels from Phoenix's candles: turning points of closed bars confirmed by the bars after them, grouped
// into levels with their touches; today's and yesterday's extremes. A level states its rule and its cancel, and is never
// drawn back in time.
import assert from "node:assert/strict";
import test from "node:test";

import { MS_1H, MS_5M } from "./metrics.ts";
import { PIVOT_BARS, dayLevels, pivotsOf, swingLevels, toleranceOf, touchesOf } from "./levels.ts";

const T0 = Date.UTC(2026, 10, 28, 0, 0);
const hourBar = (index, low, high, close = (low + high) / 2) => ({ t: T0 + index * MS_1H, o: close, h: high, l: low, c: close, v: 1, final: true });

/** A range between 100 and 110: the low touched at hours 10, 30 and 50, the high at 20 and 40. */
function range(count = 60) {
  return Array.from({ length: count }, (_, index) => {
    if (index === 10 || index === 30 || index === 50) return hourBar(index, 100, 103);
    if (index === 20 || index === 40) return hourBar(index, 107, 110);
    return hourBar(index, 103.5, 106.5);
  });
}

test("a turning point counts only once the bars after it have closed", () => {
  const bars = range(54);
  const pivots = pivotsOf(bars, MS_1H);
  const lows = pivots.filter((pivot) => pivot.price === 100);
  assert.equal(lows.length, 3);
  /* The low of hour 50 is confirmed at the close of hour 53. */
  assert.equal(Math.max(...lows.map((pivot) => pivot.confirmedAt)), T0 + (50 + PIVOT_BARS + 1) * MS_1H);
  assert.equal(pivotsOf(bars.slice(0, 53), MS_1H).filter((pivot) => pivot.price === 100).length, 2, "not yet confirmed");
});

test("a level of turning points: its touches, its rule and its cancel", () => {
  const bars = range();
  const now = T0 + 60 * MS_1H;
  const levels = swingLevels(bars, 105, 2, now);
  const support = levels.find((level) => level.role === "support");
  const resistance = levels.find((level) => level.role === "resistance");
  assert.equal(support.price.value, 100);
  assert.equal(support.touches, 3);
  assert.equal(support.method, "swing_cluster");
  assert.equal(support.price.source, "phoenix.candles.1h");
  assert.deepEqual(support.rule, { timeframe: "1h", lookbackBars: 60, pivotBars: PIVOT_BARS });
  assert.equal(support.tolerance, toleranceOf(105, 2));
  assert.deepEqual(support.cancel, { close: "below", price: 100 - support.tolerance, timeframe: "1h" });
  assert.equal(resistance.price.value, 110);
  assert.equal(resistance.touches, 2);
  assert.deepEqual(resistance.cancel, { close: "above", price: 110 + resistance.tolerance, timeframe: "1h" });
});

test("a touch is a visit that turned back; a pass straight through the band is not one", () => {
  const bars = [
    hourBar(0, 103, 106, 105),
    /* Down into the band from above, and out of it below: the level did not hold — a pass. */
    hourBar(1, 99.8, 105, 100.2),
    hourBar(2, 97, 100.4, 97.5),
    hourBar(3, 96, 98, 97),
    /* Back up to the band from below, and down again: it turned the price — a touch. */
    hourBar(4, 97, 99.7, 98),
    hourBar(5, 96, 98.5, 97),
  ];
  assert.deepEqual(touchesOf(bars, 99.5, 100.5), { count: 1, lastAt: bars[4].t });
  /* A visit still on at the last bar is judged by that bar's close: back on the side it came from. */
  assert.deepEqual(touchesOf([...bars, hourBar(6, 96.5, 99.6, 97.2)], 99.5, 100.5), { count: 2, lastAt: bars[5].t + MS_1H });
  /* The same bars up to the pass alone: no touch at all. */
  assert.deepEqual(touchesOf(bars.slice(0, 4), 99.5, 100.5), { count: 0, lastAt: null });
});

test("a fixed level does not move when later bars come", () => {
  const now = T0 + 60 * MS_1H;
  const before = swingLevels(range(), 105, 2, now).find((level) => level.role === "support");
  const later = [...range(), ...Array.from({ length: 5 }, (_, index) => hourBar(60 + index, 103.5, 106.5))];
  const after = swingLevels(later, 105, 2, now + 5 * MS_1H).find((level) => level.role === "support");
  assert.equal(after.price.value, before.price.value);
  assert.equal(after.confirmedAt, before.confirmedAt);
  assert.equal(after.touches, before.touches);
});

test("a level a closed bar went through is cancelled", () => {
  const bars = range();
  bars[56] = hourBar(56, 95, 101, 96);
  const now = T0 + 60 * MS_1H;
  assert.equal(
    swingLevels(bars, 105, 2, now).some((level) => Math.abs(level.price.value - 100) < 0.5),
    false,
  );
});

test("today's high and low by the 5m bars, yesterday's by the 1h bars; both lapse at the day's end", () => {
  const dayStart = Date.UTC(2026, 11, 1);
  const now = dayStart + 2 * MS_1H + 60_000;
  const bars5m = Array.from({ length: 25 }, (_, index) => ({ t: dayStart + index * MS_5M, o: 50, h: index === 7 ? 53 : 51, l: index === 3 ? 48 : 49, c: 50, v: 1, final: true }));
  const bars1h = Array.from({ length: 26 }, (_, index) => ({ t: dayStart - 24 * MS_1H + index * MS_1H, o: 50, h: index === 5 ? 56 : 52, l: index === 9 ? 44 : 48, c: 50, v: 1, final: true }));
  const levels = dayLevels(bars5m, bars1h, 50, 1, now);
  const by = Object.fromEntries(levels.map((level) => [level.method, level]));
  assert.equal(by.day_high.price.value, 53);
  assert.equal(by.day_low.price.value, 48);
  assert.deepEqual(by.day_high.cancel, { close: "above", price: 53, timeframe: "5m" });
  assert.equal(by.prev_day_high.price.value, 56);
  assert.equal(by.prev_day_low.price.value, 44);
  assert.equal(by.prev_day_high.role, "resistance");
  for (const level of levels) assert.equal(level.validUntil, dayStart + 24 * MS_1H);
  assert.equal(dayLevels(bars5m.slice(0, 5), [], 50, 1, now).length, 0, "an hour of the day and a whole yesterday first");
});
