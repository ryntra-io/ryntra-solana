// Run from repo root: node --test lib/earn/entries-late-rows.test.mjs
//
// What the review of #2084 left: a DLMM row written late, after the answer, never covers a newer one; the
// wallet's DLMM positions read once for those who ask at once; the opening's swap that could not be looked for stops
// the read before the opening, never folds it without its costs; where a walk stopped is taken only with its own fold.
import assert from "node:assert/strict";
import test from "node:test";

import { createSharedRead } from "../liquidity/catalog/shared-read.ts";
import { foldPro, proFoldStart } from "./entries.ts";
import { entriesAnswer, isProBack, walkPro } from "./entries.server.ts";
import { createMemoryEntryStore } from "./entries-store.ts";

const isqrt = (value) => {
  if (value < 2n) return value;
  let x = value;
  let y = (x + 1n) >> 1n;
  while (y < x) [x, y] = [y, (y + value / y) >> 1n];
  return x;
};
const SQRT = isqrt((18n << 128n) / 100n).toString();
const NFT = "Nft1111111111111111111111111111111111111111";
const POOL = "Pier1111111111111111111111111111111111111111";
const ME = "Me11111111111111111111111111111111111111111";
const DLMM = "E7RTPndwi1EeVpu8NgSFxcuDMj3Sij9tpD7esWsy8Ha8";

const tx = (slot, events, extra = {}) => ({ signature: `sig${slot}`, slot, blockTime: 1_795_000_000 + slot, feeLamports: 5_000, feePayer: ME, events, ...extra });
const add = (xRaw, yRaw) => ({ name: "add", xRaw, yRaw, sqrtPrice: SQRT });
const claim = (xRaw, yRaw) => ({ name: "claim", xRaw, yRaw, sqrtPrice: SQRT });
const OPEN = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });
const SWAP = tx(8, [{ name: "swap", user: ME, feeRaw: "200000", feeOnX: true, sqrtPrice: SQRT }]);

/** A chain of one's own: the position's history and the opener's own list, oldest first; faults on demand, reads counted. */
function chainOf(history, opener = [], faults = {}) {
  const calls = { list: [], record: [] };
  const lists = { [`acct:${NFT}`]: history, [ME]: opener };
  const all = [...history, ...opener];
  return {
    calls,
    positionOf: (nftMint) => `acct:${nftMint}`,
    async list(address, { limit, before, until }) {
      calls.list.push({ address, before: before ?? null, until: until ?? null });
      if (address === ME && faults.list?.()) throw new Error("429 Too Many Requests");
      let rows = [...(lists[address] ?? [])].reverse();
      if (until) rows = rows.slice(0, Math.max(0, rows.findIndex((row) => row.signature === until)));
      if (before) rows = rows.slice(rows.findIndex((row) => row.signature === before) + 1);
      return rows.slice(0, limit).map((row) => ({ signature: row.signature, slot: row.slot, err: row.err ?? null }));
    },
    async record(signature) {
      calls.record.push(signature);
      if (faults.record?.(signature)) return null;
      return all.find((row) => row.signature === signature) ?? null;
    },
  };
}

const deps = (extra = {}) => ({
  proNetwork: null,
  dlmmOpen: true,
  store: createMemoryEntryStore(() => 1_000_000),
  chain: null,
  dlmmHistory: async () => [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd: 50.6 }],
  solIsXOf: async () => true,
  now: () => 1_000_000,
  ...extra,
});
const HELD = { pro: new Set(), dlmm: new Set([DLMM]) };
const dlmmRow = async (store) => (await store.read("mainnet", [{ kind: "dlmm", position: DLMM }])).find((row) => row.source === "chain");

/* ── 1 · a late DLMM write ────────────────────────────────────────────────────────────────────────────────────────── */

test("1 · A's slow work after the answer lands after B's fresh write: B's figure stays, and C on another device reads it", async () => {
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  let usd = 50.6;
  const index = async () => [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd }];
  // A: answered; what the wallet holds is slow to read, so its row waits.
  let releaseA;
  const slowA = new Promise((resolve) => (releaseA = resolve));
  let taskA = null;
  const a = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store, now: () => now, dlmmHistory: index, holdings: () => slowA.then(() => HELD), later: (task) => (taskA = task) }));
  assert.equal(a.dlmm[0].entry.usd, 50.6);
  const runningA = taskA();
  // The person adds; B — `fresh` — reads the index now and keeps what it says.
  now += 5_000;
  usd = 120;
  let taskB = null;
  const b = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM], fresh: true }, deps({ store, now: () => now, dlmmHistory: index, holdings: async () => HELD, later: (task) => (taskB = task) }));
  assert.equal(b.dlmm[0].entry.usd, 120);
  await taskB();
  assert.equal((await dlmmRow(store)).payload.usd, 120);
  // A's work ends now, with an older figure: it is not written over B's.
  now += 5_000;
  releaseA();
  await runningA;
  assert.equal((await dlmmRow(store)).payload.usd, 120, "the newer row stands");
  // C — another device, nobody proven, within the fresh window: answered from the store, B's figure, the index not asked.
  let askedC = 0;
  const c = await entriesAnswer({ pro: [], dlmm: [DLMM] }, deps({ store, now: () => now, dlmmHistory: async () => (askedC += 1, []) }));
  assert.equal(askedC, 0);
  assert.equal(c.dlmm[0].status, "known");
  assert.equal(c.dlmm[0].entry.usd, 120);
  assert.deepEqual(Object.keys(c.dlmm[0].entry).sort(), ["at", "claimedUsd", "usd", "x", "y"], "the answer gives the entry's own fields only");
});

test("1 · the other order: A writes first, B — read later — still writes over it", async () => {
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  let usd = 50.6;
  const index = async () => [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd }];
  let taskA = null;
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store, now: () => now, dlmmHistory: index, holdings: async () => HELD, later: (task) => (taskA = task) }));
  now += 5_000;
  usd = 120;
  let taskB = null;
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM], fresh: true }, deps({ store, now: () => now, dlmmHistory: index, holdings: async () => HELD, later: (task) => (taskB = task) }));
  now += 1_000;
  await taskA();
  assert.equal((await dlmmRow(store)).payload.usd, 50.6);
  now += 1_000;
  await taskB();
  assert.equal((await dlmmRow(store)).payload.usd, 120, "written after its ask, A's row is still older than B's read");
});

test("1 · in one process, two late writes of a position go one after another: the read again sees the one before", async () => {
  let now = 1_000_000;
  const memory = createMemoryEntryStore(() => now);
  /* A database slow to read: without the queue both would read before either wrote. */
  const store = { read: async (network, keys) => (await new Promise((resolve) => setTimeout(resolve, 40)), memory.read(network, keys)), write: (network, rows) => memory.write(network, rows) };
  let usd = 50.6;
  const index = async () => [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd }];
  let taskA = null;
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store, now: () => now, dlmmHistory: index, holdings: async () => HELD, later: (task) => (taskA = task) }));
  now += 5_000;
  usd = 120;
  let taskB = null;
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM], fresh: true }, deps({ store, now: () => now, dlmmHistory: index, holdings: async () => HELD, later: (task) => (taskB = task) }));
  /* B's work first, A's right behind it — at once. */
  await Promise.all([taskB(), taskA()]);
  assert.equal((await dlmmRow(memory)).payload.usd, 120);
});

test("1 · a row kept before this release (no `readAt`), written after A asked: A does not write over it; a store that does not answer the read again is written nothing", async () => {
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  let taskA = null;
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store, now: () => now, holdings: async () => HELD, later: (task) => (taskA = task) }));
  now += 3_000;
  await store.write("mainnet", [{ kind: "dlmm", position: DLMM, source: "chain", status: "known", payload: { x: 1, y: 0, usd: 99, claimedUsd: 0, at: 1795447655000 }, owner: null }]);
  await taskA();
  assert.equal((await dlmmRow(store)).payload.usd, 99);
  // The read again refused: nothing written, nothing thrown.
  const writes = [];
  const refusing = { read: async () => { throw new Error("down"); }, write: async (network, rows) => void writes.push(...rows) };
  const tasks = [];
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store: refusing, holdings: async () => HELD, later: (task) => tasks.push(task) }));
  await tasks[0]();
  assert.equal(writes.length, 0);
  // Where nothing newer is kept, the row is written — with when the index said it.
  const clean = createMemoryEntryStore(() => 2_000_000);
  const later = [];
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store: clean, now: () => 2_000_000, holdings: async () => HELD, later: (task) => later.push(task) }));
  await later[0]();
  assert.equal((await dlmmRow(clean)).payload.readAt, 2_000_000);
  // An index that says when it said it: a kept answer is as old as its asking.
  const kept = createMemoryEntryStore(() => 3_000_000);
  const keptLater = [];
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps({ store: kept, now: () => 3_000_000, dlmmHistory: async () => ({ events: [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd: 50.6 }], at: 2_990_000 }), holdings: async () => HELD, later: (task) => keptLater.push(task) }));
  await keptLater[0]();
  assert.equal((await dlmmRow(kept)).payload.readAt, 2_990_000);
});

test("1 · the wallet's DLMM positions: one read for those who ask at once, its answer kept briefly where it went through", async () => {
  let now = 0;
  const shared = createSharedRead({ ttlMs: 25_000, keep: (read) => read.ok, clock: () => now });
  let scans = 0;
  let answer = { ok: true, value: [DLMM] };
  /* What the chain holds when the scan begins. */
  const scan = async () => {
    scans += 1;
    const held = answer;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return held;
  };
  const three = await Promise.all([shared.read(ME, scan), shared.read(ME, scan), shared.read(ME, scan)]);
  assert.equal(scans, 1, "asked at once: one scan");
  assert.deepEqual(three.map((read) => read.ok), [true, true, true]);
  now += 24_000;
  await shared.read(ME, scan);
  assert.equal(scans, 1, "kept within its time");
  now += 2_000;
  await shared.read(ME, scan);
  assert.equal(scans, 2, "past it, read again");
  // A refusal is not kept: asked again.
  shared.forget(ME);
  answer = { ok: false, reason: "429" };
  await shared.read(ME, scan);
  await shared.read(ME, scan);
  assert.equal(scans, 4);
  // A read that throws is the caller's, and not kept either.
  const throwing = async () => {
    scans += 1;
    throw new Error("down");
  };
  await assert.rejects(shared.read("other", throwing));
  await assert.rejects(shared.read("other", throwing));
  assert.equal(scans, 6);
  // After the wallet acted: a read out before it is answered, but neither shared nor kept.
  answer = { ok: true, value: [] };
  const before = shared.read("acted", scan);
  shared.forget("acted");
  answer = { ok: true, value: [DLMM] };
  const after = shared.read("acted", scan);
  assert.deepEqual((await before).value, []);
  assert.deepEqual((await after).value, [DLMM], "the ask after the action reads anew");
  await shared.read("acted", scan);
  assert.equal(scans, 8, "what is kept is the read after the action");
  assert.deepEqual((await shared.read("acted", scan)).value, [DLMM]);
});

/* ── 2 · the opening's swap that could not be looked for ───────────────────────────────────────────────────────── */

test("2 · the node refuses the look for the opening's swap: the read stops before the opening — never folds it without the swap's costs", async () => {
  const history = [OPEN, tx(20, [claim("1000000", "0")])];
  const whole = await walkPro(proFoldStart(NFT, POOL, true), chainOf(history, [tx(5, []), SWAP]));
  assert.equal(whole.complete, true);
  assert.equal(whole.fold.costsLamports, String(BigInt(foldPro(proFoldStart(NFT, POOL, true), history).costsLamports) + 5_000n + 200_000n), "the swap's costs are the opening's");
  for (const [name, faults] of [
    ["the opener's list refused (429, the share spent)", { list: () => true }],
    ["the swap's record not given", { record: (signature) => signature === SWAP.signature }],
  ]) {
    let broken = true;
    const once = { list: () => broken && faults.list?.(), record: (signature) => broken && faults.record?.(signature) };
    const chain = chainOf(history, [tx(5, []), SWAP], once);
    const first = await walkPro(proFoldStart(NFT, POOL, true), chain);
    assert.equal(first.complete, false, name);
    assert.equal(first.fold.opener, null, `${name}: the opening is not folded`);
    assert.equal(first.fold.cursor, null, `${name}: the cursor stays before it`);
    broken = false;
    const second = await walkPro(first.fold, chain, undefined, () => true, first.back);
    assert.equal(second.complete, true, name);
    assert.deepEqual(second.fold, whole.fold, `${name}: once the node answers, the same fold as a read that never failed`);
  }
  // A look that went through every candidate and found no swap is only that: the opening is folded.
  const none = await walkPro(proFoldStart(NFT, POOL, true), chainOf(history, [tx(5, [])]));
  assert.equal(none.complete, true);
  assert.equal(none.fold.costsLamports, foldPro(proFoldStart(NFT, POOL, true), history).costsLamports);
});

test("2 · in the answer: a refused look is not known, never a better result; the next read counts the swap", async () => {
  const history = [OPEN, tx(20, [claim("1000000", "0")])];
  let broken = true;
  const chain = chainOf(history, [SWAP], { list: () => broken });
  const store = createMemoryEntryStore(() => 1_000_000);
  const first = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps({ proNetwork: "devnet", chain, store }));
  assert.equal(first.pro[0].status, "unknown");
  broken = false;
  const second = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps({ proNetwork: "devnet", chain, store, now: () => 1_000_000 + 120_000 }));
  assert.equal(second.pro[0].status, "known");
  const byHand = foldPro(proFoldStart(NFT, POOL, true), history);
  assert.equal(second.pro[0].ledger.costsLamports, String(BigInt(byHand.costsLamports) + 5_000n + 200_000n));
});

/* ── 3 · where a walk stopped, only with its own fold ──────────────────────────────────────────────────────────── */

test("3 · where a walk stopped below the fold's cursor is not that fold's: not taken, listed from the cursor", async () => {
  const history = [OPEN, tx(20, [claim("1000000", "0")]), tx(30, [claim("2000000", "0")])];
  const read = await walkPro(proFoldStart(NFT, POOL, true), chainOf(history));
  assert.deepEqual(read.fold.cursor, { signature: "sig30", slot: 30 });
  const below = { marks: [], bottom: false, page: 1_000, to: { signature: "sig20", slot: 20 } };
  assert.equal(isProBack(below), true, "a place on its own");
  assert.equal(isProBack(below, read.fold.cursor), false, "below this fold's cursor");
  assert.equal(isProBack({ ...below, to: { signature: "sig30", slot: 30 } }, read.fold.cursor), true, "at the cursor's slot");
  assert.equal(isProBack({ ...below, to: { signature: "sig35", slot: 35 } }, read.fold.cursor), true, "above it");
  // A walk handed the pair lists from the cursor and reads only what landed since.
  const grown = [...history, tx(40, [claim("3000000", "0")])];
  const chain = chainOf(grown);
  const walked = await walkPro(read.fold, chain, undefined, () => true, below);
  assert.equal(chain.calls.list[0].until, "sig30");
  assert.deepEqual(chain.calls.record, ["sig40"]);
  assert.equal(walked.complete, true);
  assert.deepEqual(walked.fold, foldPro(proFoldStart(NFT, POOL, true), grown));
  // Kept in the store with such a pair: the answer reads it the same way.
  const store = createMemoryEntryStore(() => 1_000_000);
  await store.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "known", payload: { fold: read.fold, complete: true, back: below }, owner: null }]);
  const stored = chainOf(grown);
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true, owner: ME }, deps({ proNetwork: "devnet", chain: stored, store }));
  assert.equal(stored.calls.list[0].until, "sig30");
  assert.deepEqual(stored.calls.record, ["sig40"]);
  assert.equal(answer.pro[0].status, "known");
});
