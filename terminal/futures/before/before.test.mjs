// Run from repo root: node --test terminal/futures/before/before.test.mjs
//
// The line before an entry: the risk between the entry and the person's own stop for the size typed, and the size from
// the risk the person names; the records of entries and the rule for tomorrow kept on the device. Nothing here holds an
// order back. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { beforeLine, entryFrom, entryOf, riskFor, sizeForRisk, sizeUsdOf, stopOf, stopSides } from "./before-view.ts";
import { entriesKey, keepEntry, keepRule, nextDay, readEntriesOf, readRule, ruleKept, ruleKey } from "./kept.ts";

const draft = (fields = {}) => ({ side: "long", type: "market", price: "", size: { kind: "usd", text: "500" }, tpsl: true, sl: "95", ...fields });

test("the entry: the price typed for a limit, the mark for a market order", () => {
  assert.equal(entryOf({ type: "market", price: "" }, 100), 100);
  assert.equal(entryOf({ type: "market", price: "" }, null), null);
  assert.equal(entryOf({ type: "limit", price: "98,5" }, 100), 98.5);
  assert.equal(entryOf({ type: "limit", price: "" }, 100), null);
  assert.equal(entryOf({ type: "limit", price: "1,000" }, 100), null, "a comma that groups thousands is not guessed");
});

test("the stop is the ticket's own, with its TP/SL on; the size is the dollars typed", () => {
  assert.equal(stopOf({ tpsl: true, sl: "95" }), 95);
  assert.equal(stopOf({ tpsl: false, sl: "95" }), null);
  assert.equal(stopOf({ tpsl: true, sl: "" }), null);
  assert.equal(sizeUsdOf({ size: { kind: "usd", text: "250.5" } }), 250.5);
  assert.equal(sizeUsdOf({ size: { kind: "share", percent: 50 } }), null);
  assert.equal(stopSides("long", 100, 95), true);
  assert.equal(stopSides("long", 100, 101), false);
  assert.equal(stopSides("short", 100, 101), true);
  assert.equal(stopSides(null, 100, 95), false);
});

test("the risk for a size, and the size for a risk, are one another's inverse", () => {
  assert.equal(riskFor(500, 100, 95), 25);
  assert.equal(sizeForRisk(25, 100, 95), 500);
  assert.equal(sizeForRisk(10, 50, 52), 250);
  assert.equal(sizeForRisk(0, 100, 95), null);
  assert.equal(sizeForRisk(10, 100, 100), null);
});

test("the line: the risk only when the size, the entry and a stop on the right side are all there", () => {
  assert.deepEqual(beforeLine(draft(), 100), { entry: 100, stop: 95, stopWrong: false, riskUsd: 25 });
  assert.deepEqual(beforeLine(draft({ sl: "101" }), 100), { entry: 100, stop: 101, stopWrong: true, riskUsd: null });
  assert.equal(beforeLine(draft({ size: { kind: "share", percent: 25 } }), 100).riskUsd, null);
  assert.equal(beforeLine(draft({ tpsl: false }), 100).riskUsd, null);
  assert.equal(beforeLine(draft({ type: "limit", price: "96" }), 100).riskUsd, (500 * 1) / 96);
});

test("the record of an entry: from the order's own Review, the risk only at a stop that bounds a loss", () => {
  const review = { symbol: "sol", side: "long", type: "market", priceUsd: 101, markUsd: 100, notionalUsd: 500, slUsd: 95 };
  assert.deepEqual(entryFrom(review, 7, ["SOL", "BTC"], "  level held  "), { at: 7, symbol: "SOL", side: "long", list: ["SOL", "BTC"], why: "level held", stopUsd: 95, riskUsd: 25, call: null });
  assert.equal(entryFrom(review, 7, [], "", 42).call, 42, "an entry from the agent's call keeps its number");
  assert.equal(entryFrom({ ...review, type: "limit", priceUsd: 96 }, 7, [], "").riskUsd, (500 * 1) / 96, "a limit's entry is its price");
  assert.equal(entryFrom({ ...review, slUsd: 105 }, 7, [], "").riskUsd, null, "a stop above a long bounds nothing");
  assert.equal(entryFrom({ ...review, slUsd: null }, 7, [], "").stopUsd, null);
  assert.equal(entryFrom(review, 7, [], "x".repeat(300)).why.length, 120);
});

function memory() {
  const map = new Map();
  return { getItem: (key) => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), map };
}

const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);

test("entries are kept per wallet on the device, cleaned on the way in", () => {
  const storage = memory();
  keepEntry(storage, "W1", { at: T0, symbol: "sol", side: "long", list: ["SOL"], why: "level held", stopUsd: 95, riskUsd: 25 }, T0);
  keepEntry(storage, "W1", { at: T0 + 1, symbol: "BTC", side: "short", list: [], why: "", stopUsd: null, riskUsd: null }, T0 + 1);
  assert.deepEqual(readEntriesOf(storage, "W1").map((one) => one.symbol), ["SOL", "BTC"]);
  assert.deepEqual(readEntriesOf(storage, "W2"), []);
  assert.ok(storage.map.has(entriesKey("W1")));
  assert.deepEqual(readEntriesOf(null, "W1"), []);
  const shut = { getItem: () => null, setItem: () => { throw new Error("full"); } };
  assert.equal(keepEntry(shut, "W1", { at: T0, symbol: "SOL", side: "long", list: [], why: "", stopUsd: null, riskUsd: null }, T0).length, 1, "a full storage breaks nothing");
});

test("the rule for tomorrow: kept for its day, read only on that day", () => {
  const storage = memory();
  assert.equal(nextDay("2026-12-02"), "2026-12-03");
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
  assert.equal(keepRule(storage, "W1", { forDay: "2026-12-03", text: "A stop on every entry within its first minute." }), true);
  assert.deepEqual(readRule(storage, "W1", "2026-12-03"), { forDay: "2026-12-03", text: "A stop on every entry within its first minute." });
  assert.equal(readRule(storage, "W1", "2026-12-04"), null, "another day: no rule");
  assert.equal(readRule(storage, "W2", "2026-12-03"), null);
  assert.equal(ruleKept(storage, "W1", { forDay: "2026-12-03", text: "A stop on every entry within its first minute." }), true);
  assert.equal(ruleKept(storage, "W1", { forDay: "2026-12-03", text: "Something else." }), false);
  assert.equal(keepRule(storage, "W1", { forDay: "tomorrow", text: "x" }), false);
  storage.setItem(ruleKey("W3"), "{not json");
  assert.equal(readRule(storage, "W3", "2026-12-03"), null);
});
