// Run from repo root: node --test lib/futures-journal/review-marks.test.mjs
//
// Which trades came from the person's list for the day: the ticket's record of every entry, kept on the device, matched
// to the journal's trades by market, side and time. A trade with no record, or entered on a day with no list, carries
// no mark — it is never guessed into a group. Pure.
import assert from "node:assert/strict";
import test from "node:test";

import { ENTRIES_KEEP_MS, ENTRIES_MOST, MATCH_AFTER_MS, MATCH_BEFORE_MS, WHY_MAX, callOf, callsOf, entryOf, markOf, marksOf, readEntries, withEntry } from "./review-marks.ts";

const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
const entry = (fields = {}) => ({ at: T0, symbol: "SOL", side: "long", list: ["SOL", "BTC"], why: "", stopUsd: null, riskUsd: null, call: null, ...fields });
const trade = (fields = {}) => ({ id: "t1", symbol: "SOL", side: "long", openedAt: T0, ...fields });

test("the records as kept: anything malformed is dropped, the rest cleaned", () => {
  assert.deepEqual(readEntries(null), []);
  assert.deepEqual(readEntries("not json"), []);
  assert.deepEqual(readEntries('{"a":1}'), []);
  const kept = readEntries(
    JSON.stringify([
      entry({ symbol: "sol", list: ["sol", "BTC", "sol", "no spaces!"], why: "x".repeat(500), stopUsd: 95, riskUsd: -3 }),
      { ...entry(), side: "up" },
      { ...entry(), at: "yesterday" },
      { ...entry(), symbol: "<b>" },
      null,
    ]),
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].symbol, "SOL");
  assert.deepEqual(kept[0].list, ["SOL", "BTC"]);
  assert.equal(kept[0].why.length, WHY_MAX);
  assert.equal(kept[0].stopUsd, 95);
  assert.equal(kept[0].riskUsd, null, "a risk below zero is no risk");
});

test("a new record keeps the newest, none older than the keeping time", () => {
  const old = entry({ at: T0 - ENTRIES_KEEP_MS - 1 });
  const fresh = entry({ at: T0 - 1_000 });
  assert.deepEqual(withEntry([old, fresh], entry({ at: T0 }), T0).map((one) => one.at), [T0 - 1_000, T0]);
  const many = Array.from({ length: ENTRIES_MOST + 5 }, (_, i) => entry({ at: T0 - i }));
  const next = withEntry(many, entry({ at: T0 + 1 }), T0 + 1);
  assert.equal(next.length, ENTRIES_MOST);
  assert.equal(next.at(-1).at, T0 + 1);
});

test("a trade is matched to the nearest record of its market and side around its first fill", () => {
  const near = entry({ at: T0 + 20_000 });
  const far = entry({ at: T0 + 90_000 });
  assert.equal(entryOf(trade(), [far, near]), near);
  assert.equal(entryOf(trade({ side: "short" }), [near]), null);
  assert.equal(entryOf(trade({ symbol: "BTC" }), [near]), null);
  /* The answer reached the device up to three minutes after the first fill, or a minute before it (a clock's drift). */
  assert.equal(entryOf(trade(), [entry({ at: T0 + MATCH_BEFORE_MS })]).at, T0 + MATCH_BEFORE_MS);
  assert.equal(entryOf(trade(), [entry({ at: T0 + MATCH_BEFORE_MS + 1 })]), null);
  assert.equal(entryOf(trade(), [entry({ at: T0 - MATCH_AFTER_MS })]).at, T0 - MATCH_AFTER_MS);
  assert.equal(entryOf(trade(), [entry({ at: T0 - MATCH_AFTER_MS - 1 })]), null);
});

test("a mark: from the list, off it, or none — no record, or no list that day", () => {
  assert.equal(markOf(trade(), [entry()]), "list");
  assert.equal(markOf(trade({ symbol: "ETH" }), [entry({ symbol: "ETH" })]), "off");
  assert.equal(markOf(trade(), [entry({ list: [] })]), null);
  assert.equal(markOf(trade(), []), null);
  const marks = marksOf([trade({ id: "a" }), trade({ id: "b", symbol: "ETH" }), trade({ id: "c", symbol: "JUP" })], [entry(), entry({ symbol: "ETH" })]);
  assert.deepEqual(marks, { a: "list", b: "off" });
});

test("an entry opened from a call keeps the call's number; anything else is no call", () => {
  const kept = readEntries(JSON.stringify([entry({ call: 42 }), entry({ at: T0 + 1, call: -1 }), entry({ at: T0 + 2, call: 1.5 }), entry({ at: T0 + 3, call: "42" }), { ...entry({ at: T0 + 4 }), call: undefined }]));
  assert.deepEqual(kept.map((one) => one.call), [42, null, null, null, null]);
  assert.equal(callOf(trade(), [entry({ call: 42 })]), 42);
  assert.equal(callOf(trade(), [entry()]), null, "the person's own entry");
  assert.equal(callOf(trade({ side: "short" }), [entry({ call: 42 })]), null, "another side is another entry");
  assert.deepEqual(callsOf([trade({ id: "a" }), trade({ id: "b", symbol: "ETH" })], [entry({ call: 42 }), entry({ symbol: "ETH" })]), { a: 42 });
});
