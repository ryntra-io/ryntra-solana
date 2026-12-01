import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import test from "node:test";

/* One copy of a slow read for every instance, never trusted past its age. These tests run the real
   `unstable_cache` over a data cache held in memory, as `lib/stocks/shared-read.test.mjs` does. */

globalThis.AsyncLocalStorage = AsyncLocalStorage;
const require = createRequire(import.meta.url);
const { workAsyncStorage } = require("next/dist/server/app-render/work-async-storage.external.js");
const { warmShared } = await import("./warm-read.ts");

function dataCache() {
  const entries = new Map();
  return {
    entries,
    staleNow: false,
    async generateSimpleCacheKey(key) {
      return key;
    },
    async get(key) {
      const entry = entries.get(key);
      return entry ? { value: entry, isStale: this.staleNow } : null;
    },
    async set(key, value) {
      entries.set(key, value);
    },
  };
}

async function request(cache, run) {
  const store = { incrementalCache: cache, pendingRevalidates: undefined, isDraftMode: false, isOnDemandRevalidate: false, fetchCache: undefined, nextFetchId: 1 };
  const answer = await workAsyncStorage.run(store, run);
  await Promise.all(Object.values(store.pendingRevalidates ?? {}));
  return answer;
}

const T0 = Date.parse("2026-11-30T10:00:00.000Z");
const at = (ms) => new Date(T0 + ms).toISOString();

test("a warm copy is answered as it is; a second instance meets the same copy without reading", async () => {
  const cache = dataCache();
  let reads = 0;
  const read = async () => {
    reads += 1;
    return { ok: true, observedAt: at(0), rows: [1, 2] };
  };
  const first = await request(cache, () => warmShared(["pulse", "new"], 10, read, { heldMs: 180_000, now: () => T0 + 1_000 }));
  assert.deepEqual(first, { ok: true, observedAt: at(0), rows: [1, 2] });
  const second = await request(cache, () => warmShared(["pulse", "new"], 10, read, { heldMs: 180_000, now: () => T0 + 5_000 }));
  assert.deepEqual(second, first);
  assert.equal(reads, 1, "the source was read once for both");
});

test("a copy past its time is answered at once and the next one is read behind it", async () => {
  const cache = dataCache();
  let n = 0;
  const read = async () => ({ ok: true, observedAt: at(n++ * 60_000), turn: n });
  await request(cache, () => warmShared(["k"], 10, read, { heldMs: 180_000, now: () => T0 }));
  cache.staleNow = true;
  const answer = await request(cache, () => warmShared(["k"], 10, read, { heldMs: 180_000, now: () => T0 + 60_000 }));
  assert.equal(answer.turn, 1, "the warm copy, not a wait for the source");
  assert.equal(n, 2, "and the source was read behind it");
});

test("a copy older than it may be held is no copy: the source is read now and its answer is the answer", async () => {
  const cache = dataCache();
  let n = 0;
  const read = async () => ({ ok: true, observedAt: at(n * 1_000), turn: ++n });
  await request(cache, () => warmShared(["k"], 10, read, { heldMs: 180_000, now: () => T0 }));
  const late = await request(cache, () => warmShared(["k"], 10, read, { heldMs: 180_000, now: () => T0 + 10 * 60_000 }));
  assert.equal(late.turn, 2);
});

test("a copy older than `staleAfterMs` is answered as a held copy; a younger one as it is", async () => {
  const cache = dataCache();
  const read = async () => ({ ok: true, observedAt: at(0), stale: false });
  await request(cache, () => warmShared(["t"], 15, read, { heldMs: 150_000, staleAfterMs: 30_000, now: () => T0 }));
  const young = await request(cache, () => warmShared(["t"], 15, read, { heldMs: 150_000, staleAfterMs: 30_000, now: () => T0 + 20_000 }));
  assert.equal(young.stale, false);
  const held = await request(cache, () => warmShared(["t"], 15, read, { heldMs: 150_000, staleAfterMs: 30_000, now: () => T0 + 60_000 }));
  assert.equal(held.stale, true);
  assert.equal(held.observedAt, at(0), "with its own time");
});

test("a refusal is never kept for anyone; a held copy is not kept either", async () => {
  const cache = dataCache();
  const refused = { ok: false, code: "RATE_LIMITED", reason: "busy" };
  assert.deepEqual(await request(cache, () => warmShared(["r"], 10, async () => refused, { heldMs: 60_000, now: () => T0 })), refused);
  assert.equal(cache.entries.size, 0);
  const held = { ok: true, observedAt: at(0), stale: true };
  assert.deepEqual(await request(cache, () => warmShared(["h"], 10, async () => held, { heldMs: 60_000, now: () => T0 })), held);
  assert.equal(cache.entries.size, 0);
});

test("a held copy the source answers with, older than may be held, is the answer of that read — never a second read", async () => {
  const cache = dataCache();
  let reads = 0;
  const held = async () => (reads += 1, { ok: true, observedAt: at(-9 * 60_000), stale: true });
  const answer = await request(cache, () => warmShared(["held"], 15, held, { heldMs: 150_000, staleAfterMs: 30_000, now: () => T0 }));
  assert.equal(answer.stale, true);
  assert.equal(reads, 1, "a refusing source is asked once");
});

test("a copy far past its age is not trusted though the platform reads behind it at once", async () => {
  const cache = dataCache();
  let n = 0;
  const read = async () => ({ ok: true, observedAt: at(n * 60_000), turn: ++n });
  await request(cache, () => warmShared(["bg"], 10, read, { heldMs: 180_000, now: () => T0 }));
  cache.staleNow = true;
  const late = await request(cache, () => warmShared(["bg"], 10, read, { heldMs: 180_000, now: () => T0 + 30 * 60_000 }));
  assert.notEqual(late.turn, 1, "the half-hour-old copy is not the answer");
});

test("outside a request (a script, a test) the source is read as it always was", async () => {
  let reads = 0;
  const answer = await warmShared(["x"], 10, async () => ({ ok: true, observedAt: at(0), turn: ++reads }), { heldMs: 60_000, now: () => T0 });
  assert.equal(answer.turn, 1);
});
