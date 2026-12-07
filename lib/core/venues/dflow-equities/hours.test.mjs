// Run from repo root: node --test lib/core/venues/dflow-equities/hours.test.mjs
//
// The market makers' window on dated cases — DFlow's «Sunday 20:00 ET to Friday 20:00 ET, except on US market
// holidays» — and the one rule of where the lane is offered.
import assert from "node:assert/strict";
import test from "node:test";

import { NYSE_HOLIDAYS } from "../../../stocks/us-holidays.ts";
import { US_MARKET_HOLIDAYS_2026_2027, isTradingDay, rfqOpenAt, rfqWindowAt, tradingDayOf } from "./hours.ts";

const at = (iso) => Date.parse(iso);
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

test("the window opens Sunday 20:00 and closes Friday 20:00, New York time", () => {
  assert.equal(rfqOpenAt(at("2026-12-06T19:59:00-05:00")), false, "Sunday 19:59");
  assert.equal(rfqOpenAt(at("2026-12-06T20:00:00-05:00")), true, "Sunday 20:00");
  assert.equal(rfqOpenAt(at("2026-12-09T03:30:00-05:00")), true, "Wednesday, the small hours");
  assert.equal(rfqOpenAt(at("2026-12-11T19:59:00-05:00")), true, "Friday 19:59");
  assert.equal(rfqOpenAt(at("2026-12-11T20:00:00-05:00")), false, "Friday 20:00");
  assert.equal(rfqOpenAt(at("2026-12-11T20:01:00-05:00")), false, "Friday 20:01");
  assert.equal(rfqOpenAt(at("2026-12-12T12:00:00-05:00")), false, "Saturday noon");
  assert.equal(rfqOpenAt(Number.NaN), false);
});

test("a market holiday closes its trading day: from 20:00 of the evening before to 20:00 of the holiday", () => {
  /* Thanksgiving, Thursday 26 November 2026. */
  assert.equal(rfqOpenAt(at("2026-11-25T19:59:00-05:00")), true, "Wednesday 19:59");
  assert.equal(rfqOpenAt(at("2026-11-25T20:00:00-05:00")), false, "Wednesday 20:00 — the holiday's trading day");
  assert.equal(rfqOpenAt(at("2026-11-26T12:00:00-05:00")), false, "the holiday's noon");
  assert.equal(rfqOpenAt(at("2026-11-26T20:00:00-05:00")), true, "Thursday 20:00 — Friday's trading day");
  /* The day after is an early close, not a holiday: a trading day. */
  assert.equal(rfqOpenAt(at("2026-11-27T15:00:00-05:00")), true);
  /* Christmas 2026 is a Friday: the window closes Thursday 20:00 and opens Sunday 20:00. */
  assert.equal(rfqOpenAt(at("2026-12-24T20:00:00-05:00")), false);
  assert.equal(iso(rfqWindowAt(at("2026-12-24T21:00:00-05:00")).changesAt), "2026-12-28T01:00:00.000Z");
  /* Independence Day 2027 is observed on Monday 5 July: the window opens Monday 20:00, not Sunday. */
  assert.equal(rfqOpenAt(at("2027-07-04T21:00:00-04:00")), false);
  assert.equal(rfqOpenAt(at("2027-07-05T20:00:00-04:00")), true);
});

test("the clocks' change moves the hour in UTC, never the hour in New York", () => {
  /* 8 March 2026: New York springs forward that morning; 20:00 is 00:00 UTC from then on. */
  assert.equal(rfqOpenAt(at("2026-03-08T23:59:00Z")), false);
  assert.equal(rfqOpenAt(at("2026-03-09T00:00:00Z")), true);
  assert.equal(iso(rfqWindowAt(at("2026-03-08T12:00:00Z")).changesAt), "2026-03-09T00:00:00.000Z");
  /* The Friday before it was still winter time: 20:00 is 01:00 UTC. */
  assert.equal(rfqOpenAt(at("2026-03-07T00:59:00Z")), true);
  assert.equal(rfqOpenAt(at("2026-03-07T01:00:00Z")), false);
  /* 1 November 2026: back to winter time that morning; Sunday 20:00 is 01:00 UTC of Monday. */
  assert.equal(rfqOpenAt(at("2026-11-02T00:30:00Z")), false);
  assert.equal(rfqOpenAt(at("2026-11-02T01:00:00Z")), true);
  /* The Friday before it was still summer time. */
  assert.equal(rfqOpenAt(at("2026-10-30T23:59:00Z")), true);
  assert.equal(rfqOpenAt(at("2026-10-31T00:00:00Z")), false);
});

test("the window says when it next turns", () => {
  const friday = rfqWindowAt(at("2026-12-04T19:59:00-05:00"));
  assert.deepEqual({ open: friday.open, changesAt: iso(friday.changesAt) }, { open: true, changesAt: "2026-12-05T01:00:00.000Z" });
  const weekend = rfqWindowAt(at("2026-12-05T10:00:00-05:00"));
  assert.deepEqual({ open: weekend.open, changesAt: iso(weekend.changesAt) }, { open: false, changesAt: "2026-12-07T01:00:00.000Z" });
  const monday = rfqWindowAt(at("2026-12-07T09:00:00-05:00"));
  assert.deepEqual({ open: monday.open, changesAt: iso(monday.changesAt) }, { open: true, changesAt: "2026-12-12T01:00:00.000Z" });
  /* The week of Thanksgiving closes on Wednesday evening. */
  assert.equal(iso(rfqWindowAt(at("2026-11-23T09:00:00-05:00")).changesAt), "2026-11-26T01:00:00.000Z");
});

test("the trading day of an instant, and which days trade", () => {
  assert.deepEqual(tradingDayOf(at("2026-12-06T20:00:00-05:00")), { key: "2026-12-07", weekday: 1 });
  assert.deepEqual(tradingDayOf(at("2026-12-07T19:59:00-05:00")), { key: "2026-12-07", weekday: 1 });
  assert.deepEqual(tradingDayOf(at("2026-12-31T20:30:00-05:00")), { key: "2027-01-01", weekday: 5 });
  assert.equal(isTradingDay({ key: "2027-01-01", weekday: 5 }), false);
  assert.equal(isTradingDay({ key: "2026-12-07", weekday: 1 }), true);
  assert.equal(isTradingDay({ key: "2026-12-05", weekday: 6 }), false);
});

test("the dated table of 2026 and 2027 is the exchange's own calendar the stocks engine holds, day for day", () => {
  assert.equal(US_MARKET_HOLIDAYS_2026_2027.length, 20);
  for (const day of US_MARKET_HOLIDAYS_2026_2027) assert.ok(NYSE_HOLIDAYS.has(day.date), `${day.date} ${day.name}`);
  const engine = [...NYSE_HOLIDAYS].filter((date) => date.startsWith("2026-") || date.startsWith("2027-")).sort();
  assert.deepEqual(US_MARKET_HOLIDAYS_2026_2027.map((day) => day.date).sort(), engine);
  /* Every one is a weekday: a holiday on a weekend is observed on the weekday beside it. */
  for (const day of US_MARKET_HOLIDAYS_2026_2027) assert.ok([1, 2, 3, 4, 5].includes(new Date(`${day.date}T12:00:00Z`).getUTCDay()), day.date);
});
