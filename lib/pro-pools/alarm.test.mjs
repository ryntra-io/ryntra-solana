import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * The store's size alarm tells a change, not each check: once when the pools' store crosses its budget, once
 * when it is back under nine tenths of it; whichever instance checks (the state kept in the store, v8), and in the
 * instance's own memory where the store cannot keep it. The message never waits in the indexer's path.
 */

const { createSizeAlarm, sizeLevel, sizeMessage, TABLE_ALERT_BYTES, DB_ALERT_BYTES } = await import("./alarm.ts");
const { createMemoryProStore } = await import("./store.ts");

const MB = 1_048_576;
const MAINNET = "mainnet";
const health = (tableMb, dbMb = tableMb + 30) => ({ tableBytes: tableMb * MB, dbBytes: dbMb * MB, liveRows: 0, deadRows: 0, unreadRows: 0, oldestSec: null });

test("past the budget is raised, under nine tenths of it is fallen, in between the state stays", () => {
  assert.equal(TABLE_ALERT_BYTES, 450 * MB);
  assert.equal(DB_ALERT_BYTES, 1_200 * MB);
  assert.equal(sizeLevel(health(451)), true);
  assert.equal(sizeLevel(health(300, 1_201)), true, "the whole database past its own budget");
  assert.equal(sizeLevel(health(430)), null);
  assert.equal(sizeLevel(health(404)), false);
  assert.equal(sizeLevel(health(300, 1_100)), null, "the database between nine tenths and its budget");
  assert.match(sizeMessage(true, health(612, 640)), /over its budget: store=612MB\/450MB db=640MB\/1200MB/);
  assert.match(sizeMessage(false, health(300, 330)), /back under its budget/);
});

test("with the state in the store, one message when it crosses and one when it is back — whichever instance checks", async () => {
  const store = createMemoryProStore();
  const [one, two] = [createSizeAlarm(), createSizeAlarm()];
  const said = [];
  for (const [alarm, mb] of [[one, 300], [two, 300], [one, 612], [two, 640], [one, 609], [two, 430], [one, 400], [two, 300], [one, 460]]) {
    const change = await alarm.check(store, MAINNET, health(mb));
    said.push(change ? (change.on ? "on" : "off") : "-");
  }
  assert.deepEqual(said, ["-", "-", "on", "-", "-", "-", "off", "-", "on"], "113 a day before, three here");
});

test("where the store keeps no state — before v8, or it did not answer — the instance's own memory tells the change", async () => {
  for (const store of [null, {}, { alarm: async () => null }, { alarm: async () => Promise.reject(new Error("timeout")) }]) {
    const alarm = createSizeAlarm();
    const said = [];
    for (const mb of [612, 612, 430, 300, 300, 500]) {
      const change = await alarm.check(store, MAINNET, health(mb));
      said.push(change ? (change.on ? "on" : "off") : "-");
    }
    assert.deepEqual(said, ["on", "-", "-", "off", "-", "on"]);
  }
});

test("the indexer sends its alerts off its own path, and the size alarm only on a change", () => {
  const source = readFileSync(new URL("./store.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /void reportError|await reportError/, "no alert in the step's own path");
  assert.match(source, /after\(send\)/, "sent after the answer, while the function lives");
  assert.match(source, /sizeAlarm\.check\(kept, network, health\)/);
  assert.doesNotMatch(source, /TABLE_ALERT_BYTES|DB_ALERT_BYTES/, "the budget lives in the alarm alone");
  /* Each alert's words are the same each time — the numbers are beside them — so the monitor's own window holds. */
  for (const [, message] of source.matchAll(/alert\("pro-pools:[\w-]+", new Error\(`([^`]*)`\)/g)) assert.doesNotMatch(message, /report\.(ms|purged)/, message);
});
