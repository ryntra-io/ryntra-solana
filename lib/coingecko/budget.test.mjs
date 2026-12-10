import assert from "node:assert/strict";
import test from "node:test";

import { COINGECKO_OUR_SHARE, COINGECKO_PER_MINUTE, COINGECKO_PLAN_CALLS, COINGECKO_PLAN_PER_MINUTE, COINGECKO_PLAN_FROM, COINGECKO_PLAN_UNTIL, COINGECKO_TOTAL_CALLS, createCallBudget, dailyShare } from "./budget.ts";

const T0 = Date.UTC(2026, 11, 5, 12, 0, 0);

test("the plan's ceilings: 500 a minute, 500 000 until the end of 31.12; this deployment takes half of both — 250 a minute, about 8 000 a day", () => {
  assert.equal(COINGECKO_PLAN_PER_MINUTE, 500);
  assert.equal(COINGECKO_PER_MINUTE, 250);
  assert.equal(COINGECKO_PER_MINUTE, Math.floor(COINGECKO_PLAN_PER_MINUTE * COINGECKO_OUR_SHARE));
  assert.equal(COINGECKO_PLAN_CALLS, 500_000);
  assert.equal(COINGECKO_OUR_SHARE, 0.5);
  assert.equal(COINGECKO_TOTAL_CALLS, 250_000);
  assert.equal(new Date(COINGECKO_PLAN_FROM).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(new Date(COINGECKO_PLAN_UNTIL).toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(dailyShare(), 8_064);
  assert.ok(dailyShare() * 31 <= COINGECKO_TOTAL_CALLS);
});

test("the minute: a chart takes every call, shared reads leave the reserve, the collector twice the reserve", () => {
  const budget = createCallBudget({ perMinute: 10, perDay: 1_000, reserve: 0.2 });
  for (let i = 0; i < 6; i += 1) assert.equal(budget.take("collect", T0), 0);
  assert.ok(budget.take("collect", T0) > 0, "the collector stops at 60%");
  assert.equal(budget.take("read", T0), 0);
  assert.equal(budget.take("read", T0), 0);
  assert.ok(budget.take("read", T0) > 0, "shared reads stop at 80%");
  assert.equal(budget.take("chart", T0), 0);
  assert.equal(budget.take("chart", T0), 0);
  const wait = budget.take("chart", T0 + 1_000);
  assert.ok(wait > 0 && wait <= 60_000, "a full minute says how long until a call is free");
  assert.equal(budget.take("chart", T0 + 60_000), 0, "the window slides");
});

test("the day: its share spent, nothing but a chart's reserve is left until midnight UTC", () => {
  const budget = createCallBudget({ perMinute: 1_000, perDay: 10, reserve: 0.2 });
  for (let i = 0; i < 8; i += 1) assert.equal(budget.take("read", T0 + i), 0);
  const wait = budget.take("read", T0 + 10);
  assert.equal(wait, Date.UTC(2026, 11, 6) - (T0 + 10), "until the next UTC day");
  assert.equal(budget.take("chart", T0 + 11), 0);
  assert.equal(budget.take("read", Date.UTC(2026, 11, 6, 0, 0, 1)), 0, "a new day, a new share");
  assert.equal(budget.state(Date.UTC(2026, 11, 6, 0, 0, 2)).day, 1);
});
