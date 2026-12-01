// The gate's list does not stand on one instance's memory and one tight read:
// 1. a process whose list is a day old takes the shared copy before it reads the file itself, and reads nothing when
//    that copy is fresh; a copy never brings an older list back, never clears an address held, and a broken one changes
//    nothing;
// 2. a list the process reads is written to the shared copy; so is the daily check's;
// 3. a list past its age is said as such — `stale` — and a move it holds gets its own line, not «try again in a minute»;
//    the way back to one's own wallet stays open.
import assert from "node:assert/strict";
import test from "node:test";

import { answerFor, staleOf } from "./answer.ts";
import { answerJson, decide, readAnswer } from "./core.ts";
import { OFAC_BACKGROUND_TIMEOUT_MS, OFAC_CACHE_EVERY_MS, OFAC_MAX_AGE_MS, OFAC_READ_TIMEOUT_MS, OFAC_REFRESH_MS, listOfSnapshot, ofacFeed, ofacSource, probeOfac, storedOf } from "./ofac.ts";
import { gateSettings } from "./settings.ts";
import { screen } from "./sources.ts";

const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 10, 29, 12);
const LISTED = "42RLPACwZPx3vYYmxSueqsogfynBDqXK298EDsNoyoHi";
const NEWLY = "6wjqWWra8ombzaw6VHrG5xpQ972jCYF6bbHiFCbWmr4U";
const ME = "GQ4fK7a5x3mQ8wPZ9WxG3CwW3Zr9Hn2Gq7mP6w3wq9Zt";
const FRIEND = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

const stored = (readAt, addresses = [LISTED], published = "2026-11-23") => ({ published, read: new Date(readAt).toISOString(), addresses });

/** A feed whose file never answers: whatever it knows came from its snapshot or the shared copy. */
function feedWith({ snapshot, copy, clock }) {
  const reads = [];
  const writes = [];
  const fetched = [];
  const kept = [];
  const cache = {
    read: async () => {
      reads.push(clock.now);
      if (copy.value instanceof Error) throw copy.value;
      return copy.value;
    },
    write: async (list) => void writes.push(list),
  };
  const feed = ofacFeed({
    snapshot,
    now: () => clock.now,
    cache,
    keepAlive: (run) => kept.push(run),
    fetchImpl: async (url) => {
      fetched.push(String(url));
      throw new Error("down");
    },
  });
  return { feed, reads, writes, fetched, kept };
}

test("1 · a day-old list takes the shared copy first, and a fresh copy means the file is not read at all", async () => {
  const clock = { now: T0 };
  const copy = { value: stored(T0 - 60_000, [LISTED, NEWLY], "2026-11-27") };
  const { feed, reads, fetched, kept } = feedWith({ snapshot: stored(T0 - 2 * DAY), copy, clock });
  // The list held is within its age: it answers at once, and the copy is asked behind the answer — never in front of a person.
  assert.deepEqual([...(await feed.current()).addresses], [LISTED], "the list held, without waiting for the store");
  await Promise.all(kept);
  const list = await feed.current();
  assert.deepEqual([...list.addresses].sort(), [LISTED, NEWLY].sort(), "what another instance read");
  assert.equal(list.published, "2026-11-27");
  assert.equal(reads.length, 1);
  assert.equal(fetched.length, 0, "the thirty-megabyte file was not asked for");
  // While its list is within a day, nothing is asked of anyone.
  clock.now += 60 * 60_000;
  await feed.current();
  assert.equal(reads.length, 1);
  assert.equal(fetched.length, 0);
  assert.ok(OFAC_BACKGROUND_TIMEOUT_MS > OFAC_READ_TIMEOUT_MS, "the feed's own read has the daily check's room, behind the answer");
});

test("1 · the copy is held to a read's own rules: never older, never clearing an address held, never a broken one", async () => {
  const clock = { now: T0 };
  const snapshot = stored(T0 - 2 * DAY, [LISTED], "2026-11-23");
  const after = async (stand) => {
    await stand.feed.current();
    await Promise.all(stand.kept);
    return [...(await stand.feed.current()).addresses].sort();
  };
  // An older list in the store: not taken.
  assert.deepEqual(await after(feedWith({ snapshot, copy: { value: stored(T0 - 3 * DAY, [NEWLY], "2026-11-20") }, clock })), [LISTED]);
  // A newer one that lost an address the process holds: the address stays marked.
  assert.deepEqual(await after(feedWith({ snapshot, copy: { value: stored(T0 - 60_000, [NEWLY], "2026-11-27") }, clock })), [LISTED, NEWLY].sort());
  // A newer list read earlier than the one held never makes a confirmed list look older.
  const earlier = feedWith({ snapshot: stored(T0 - DAY - 60_000), copy: { value: stored(T0 - OFAC_MAX_AGE_MS - DAY, [NEWLY], "2026-11-27") }, clock });
  await after(earlier);
  assert.equal(earlier.feed.stale(), false);
  // A store that does not answer stands in front of nobody while the list held is within its age.
  const slow = ofacFeed({ snapshot, now: () => clock.now, cache: { read: () => new Promise(() => {}), write: async () => undefined }, fetchImpl: async () => Promise.reject(new Error("down")) });
  assert.deepEqual([...(await Promise.race([slow.current(), new Promise((resolve) => setTimeout(() => resolve(null), 200))])).addresses], [LISTED], "answered at once");
  // Not a list at all — empty, not Solana addresses, dated in the future — or a store that throws: nothing changes.
  for (const value of [null, undefined, {}, { ...stored(T0), addresses: [] }, { ...stored(T0), addresses: ["0xabc"] }, stored(T0 + 5 * DAY), new Error("store down")]) {
    assert.deepEqual(await after(feedWith({ snapshot, copy: { value }, clock })), [LISTED], JSON.stringify(value) ?? "throws");
  }
  // And the copy is not asked for on every question while the file is down.
  const asked = feedWith({ snapshot, copy: { value: null }, clock });
  await asked.feed.current();
  await Promise.all(asked.kept);
  clock.now += 60_000;
  await asked.feed.current();
  assert.equal(asked.reads.length, 1, `once per ${OFAC_CACHE_EVERY_MS / 60_000} minutes`);
  clock.now += OFAC_CACHE_EVERY_MS;
  await asked.feed.current();
  assert.equal(asked.reads.length, 2);
  assert.ok(OFAC_CACHE_EVERY_MS < OFAC_REFRESH_MS);
});

test("2 · the daily check hands the list it read to the shared copy, in the snapshot's own shape", async () => {
  const kept = [];
  const list = listOfSnapshot(stored(T0, [NEWLY, LISTED], "2026-11-27"), T0);
  const shape = storedOf(list);
  assert.deepEqual(shape, { published: "2026-11-27", read: new Date(T0).toISOString(), addresses: [LISTED, NEWLY].sort() });
  assert.deepEqual([...listOfSnapshot(shape, T0).addresses].sort(), [LISTED, NEWLY].sort(), "read back by the snapshot's own rules");
  // A check that read nothing hands nothing over, and a copy that cannot be written fails no check.
  const failed = await probeOfac({ fetchImpl: async () => Promise.reject(new Error("down")), onList: async (l) => void kept.push(l), now: () => T0 });
  assert.equal(failed.ok, false);
  assert.deepEqual(kept, []);
});

test("3 · a list past its age is said as such, and a move it holds gets its own line — the way back stays open", async () => {
  const clock = { now: T0 };
  const { feed } = feedWith({ snapshot: stored(T0 - OFAC_MAX_AGE_MS - DAY), copy: { value: null }, clock });
  assert.equal(await feed.current(AbortSignal.timeout(50)), null, "past its age: no answer");
  assert.equal(feed.stale(), true);
  const source = ofacSource(feed);
  assert.equal(staleOf(source), true);
  const settings = gateSettings({ RYNTRA_PRIVATE_GATE_SOURCE: "ofac" });
  const answer = await answerFor([ME, FRIEND], { settings, source, testNetwork: false, solUsd: async () => null, deadlineMs: 50 });
  assert.deepEqual(answer.marks, { [ME]: "unchecked", [FRIEND]: "unchecked" }, "never clear without a list");
  assert.equal(answer.stale, true);
  assert.equal(answerJson(answer).stale, true);
  const read = readAnswer(JSON.parse(JSON.stringify(answerJson(answer))), [ME, FRIEND]);
  assert.equal(read.stale, true, "it reaches the page");
  assert.deepEqual(decide({ kind: "hide", owner: ME, amount: 1n }, read), { verdict: "refuse", code: "GATE_STALE" });
  assert.deepEqual(decide({ kind: "send", owner: ME, to: FRIEND }, read), { verdict: "back", code: "GATE_STALE" });
  assert.deepEqual(decide({ kind: "send", owner: ME, to: null }, read), { verdict: "back", code: "GATE_STALE" });
  assert.deepEqual(decide({ kind: "return", owner: ME, to: ME }, read), { verdict: "pass" }, "back to one's own wallet never waits for the list");
  // A fresh list is not stale; nor is a silence that is only a slow answer.
  const fresh = feedWith({ snapshot: stored(T0 - DAY / 2), copy: { value: null }, clock });
  assert.equal(fresh.feed.stale(), false);
  const clear = await answerFor([ME], { settings, source: ofacSource(fresh.feed), testNetwork: false, solUsd: async () => null });
  assert.deepEqual([clear.marks, clear.stale], [{ [ME]: "clear" }, undefined]);
  assert.deepEqual(decide({ kind: "hide", owner: ME, amount: 1n }, { paused: false, cap: null, marks: { [ME]: "unchecked" } }), { verdict: "refuse", code: "GATE_UNCHECKED" });
  assert.equal(readAnswer({ paused: false, cap: null, marks: {}, stale: "yes" }, [ME]).stale, undefined, "only the server's own `true`");
  // A source with no say about age, or one that throws, is not stale.
  assert.equal(staleOf({ empty: false, flagged: async () => null }), false);
  assert.equal(staleOf({ empty: false, flagged: async () => null, stale: () => { throw new Error("x"); } }), false);
  assert.deepEqual(await screen(source, [ME], { testNetwork: false, deadlineMs: 50 }), { [ME]: "unchecked" });
});
