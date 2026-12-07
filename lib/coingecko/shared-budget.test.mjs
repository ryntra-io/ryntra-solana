import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { COINGECKO_CALLS_COLLECTION, SHARED_WINDOWS, createSharedCallBudget, sharedCallKey, sharedWindowOf } from "./shared-budget.server.ts";

const T0 = Date.UTC(2026, 11, 5, 12, 0, 30);

/** The memory store, said to be the one every instance shares — as the deployment's Postgres store is. */
function sharedStore() {
  return { ...createMemoryGuardStore(), durability: "DURABLE_MULTI_WRITER" };
}

test("the windows: the calendar minute, the UTC day, the UTC month", () => {
  assert.deepEqual(sharedWindowOf("minute", T0), { start: Date.UTC(2026, 11, 5, 12, 0, 0), end: Date.UTC(2026, 11, 5, 12, 1, 0) });
  assert.deepEqual(sharedWindowOf("day", T0), { start: Date.UTC(2026, 11, 5), end: Date.UTC(2026, 11, 6) });
  assert.deepEqual(sharedWindowOf("month", T0), { start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
  assert.deepEqual(SHARED_WINDOWS.map(sharedCallKey), ["paid:minute", "paid:day", "paid:month"]);
});

test("two instances count one minute: the ceiling holds across them, and a new minute starts again", async () => {
  const store = sharedStore();
  const one = createSharedCallBudget(() => store, { perMinute: 5, perDay: 1_000, perMonth: 10_000, reserve: 0 });
  const two = createSharedCallBudget(() => store, { perMinute: 5, perDay: 1_000, perMonth: 10_000, reserve: 0 });
  const taken = await Promise.all([one, two, one, two, one, two, one, two].map((budget) => budget.take("chart", T0)));
  assert.equal(taken.filter((answer) => answer.wait === 0).length, 5, "five calls in the minute between both instances, never ten");
  const refused = taken.find((answer) => answer.wait > 0);
  assert.equal(refused.counted, true);
  assert.equal(refused.spent, "minute");
  assert.equal(refused.wait, 30_000, "until the minute turns");
  assert.deepEqual(await two.state(T0), { minute: 5, day: 5, month: 5 }, "a refused call is given back by the windows that took it");
  assert.equal((await one.take("chart", T0 + 30_000)).wait, 0, "the next minute");
  assert.deepEqual(await one.state(T0 + 30_000), { minute: 1, day: 6, month: 6 });
});

test("the month's total holds across instances; the priorities leave the reserve for charts", async () => {
  const store = sharedStore();
  const one = createSharedCallBudget(() => store, { perMinute: 1_000, perDay: 1_000, perMonth: 10, reserve: 0.2 });
  const two = createSharedCallBudget(() => store, { perMinute: 1_000, perDay: 1_000, perMonth: 10, reserve: 0.2 });
  for (let i = 0; i < 6; i += 1) assert.equal((await (i % 2 ? one : two).take("collect", T0 + i)).wait, 0);
  const collector = await one.take("collect", T0 + 6);
  assert.equal(collector.spent, "month", "the collector stops at three fifths of the plan");
  assert.equal(collector.wait, Date.UTC(2027, 0, 1) - (T0 + 6), "until the month turns");
  assert.equal((await two.take("read", T0 + 7)).wait, 0);
  assert.equal((await one.take("read", T0 + 8)).wait, 0);
  assert.equal((await two.take("read", T0 + 9)).spent, "month", "shared reads stop at four fifths");
  assert.equal((await one.take("chart", T0 + 10)).wait, 0);
  assert.equal((await two.take("chart", T0 + 11)).wait, 0);
  assert.equal((await one.take("chart", T0 + 12)).spent, "month", "the plan's total, whoever asks");
  assert.deepEqual(await one.state(T0 + 13), { minute: 10, day: 10, month: 10 });
  assert.equal((await one.take("chart", Date.UTC(2027, 0, 1, 0, 0, 1))).wait, 0, "a new month, a new total");
});

test("the day's share holds across instances", async () => {
  const store = sharedStore();
  const budget = createSharedCallBudget(() => store, { perMinute: 1_000, perDay: 3, perMonth: 1_000, reserve: 0 });
  for (let i = 0; i < 3; i += 1) assert.equal((await budget.take("read", T0)).wait, 0);
  const spent = await budget.take("read", T0);
  assert.equal(spent.spent, "day");
  assert.equal(spent.wait, Date.UTC(2026, 11, 6) - T0);
  assert.deepEqual(await budget.state(T0), { minute: 3, day: 3, month: 3 });
});

test("a store that is one instance's own is not counted in: the instance's count stands alone", async () => {
  const local = createMemoryGuardStore();
  const budget = createSharedCallBudget(() => local, { perMinute: 1, perDay: 1, perMonth: 1 });
  for (let i = 0; i < 3; i += 1) assert.deepEqual(await budget.take("read", T0), { wait: 0, counted: false });
  assert.equal(await budget.state(T0), null);
  assert.equal((await local.collection(COINGECKO_CALLS_COLLECTION).valuesWithPrefix("")).length, 0, "nothing was written");
  assert.deepEqual(await createSharedCallBudget(() => null).take("read", T0), { wait: 0, counted: false }, "no store at all");
});

test("a store that fails or does not answer never blocks a read, and is left alone for a while", async () => {
  let asked = 0;
  const failing = createSharedCallBudget(
    () => {
      asked += 1;
      throw new Error("no store");
    },
    { restMs: 30_000 },
  );
  assert.deepEqual(await failing.take("chart", T0), { wait: 0, counted: false });
  assert.deepEqual(await failing.take("chart", T0 + 1_000), { wait: 0, counted: false });
  assert.equal(asked, 1, "inside the rest the store is not asked again");
  await failing.take("chart", T0 + 31_000);
  assert.equal(asked, 2, "after the rest it is");

  const base = sharedStore();
  const throwing = { ...base, versioned: (name) => ({ ...base.versioned(name), countStep: async () => Promise.reject(new Error("down")) }) };
  assert.deepEqual(await createSharedCallBudget(() => throwing).take("read", T0), { wait: 0, counted: false }, "a failed step — not counted, not refused");

  const hanging = { ...base, versioned: (name) => ({ ...base.versioned(name), countStep: () => new Promise(() => {}) }) };
  const slow = createSharedCallBudget(() => hanging, { timeoutMs: 20 });
  const started = Date.now();
  assert.deepEqual(await slow.take("chart", T0), { wait: 0, counted: false });
  assert.ok(Date.now() - started < 1_000, "a store that hangs is waited for the timeout only");
});

test("a store that only answered late is asked again within seconds, a failed one after its longer rest", async () => {
  const base = sharedStore();
  let hang = true;
  let asked = 0;
  const slow = {
    ...base,
    versioned: (name) => {
      const rows = base.versioned(name);
      return { ...rows, countStep: (key, step) => ((asked += 1), hang ? new Promise(() => {}) : rows.countStep(key, step)) };
    },
  };
  const budget = createSharedCallBudget(() => slow, { timeoutMs: 20, slowRestMs: 5_000, restMs: 30_000 });
  assert.deepEqual(await budget.take("read", T0), { wait: 0, counted: false });
  const first = asked;
  assert.deepEqual(await budget.take("read", T0 + 1_000), { wait: 0, counted: false });
  assert.equal(asked, first, "inside the short rest the store is not asked");
  hang = false;
  assert.deepEqual(await budget.take("read", T0 + 6_000), { wait: 0, counted: true }, "a few seconds on it is asked, and counts");
});
