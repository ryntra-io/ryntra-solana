// Run from repo root: node --test lib/earn/entries-failed-runs.test.mjs
//
// What the third review of #2080 left: a long run of failed transactions above the cursor is gone through and
// never listed again from the newest; a record the node refused stops the read where it is instead of losing it; a fold
// kept under its own standard, which the code before it does not take; marks laid with another page listed again; what
// the wallet holds read after the answer, DLMM alone; a keeper's move read again soon, not rested; the mark's function
// found absent remembered.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ENTRY_STANDARD, foldPro, isProFold, PRO_FOLD_STANDARD, proFoldStart } from "./entries.ts";
import { ATTEMPT_MS, entriesAnswer, isProBack, PRO_LIMITS, UNKNOWN_FRESH_MS, walkPro } from "./entries.server.ts";
import { ABSENT_REST_MS, createMemoryEntryStore, createSupabaseEntryStore, EntryStoreUnavailable } from "./entries-store.ts";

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

/** A chain of one's own: the position's transactions, oldest first; every call counted, and a hook on each record. */
function chainOf(history, onRecord = () => undefined) {
  const calls = { list: 0, record: 0 };
  const newest = [...history].reverse();
  const at = new Map(newest.map((row, index) => [row.signature, index]));
  return {
    calls,
    positionOf: (nftMint) => `acct:${nftMint}`,
    async list(address, { limit, before, until }) {
      calls.list += 1;
      if (address !== `acct:${NFT}`) return [];
      const top = before ? (at.get(before) ?? -1) + 1 : 0;
      const end = until ? (at.get(until) ?? 0) : newest.length;
      return newest.slice(top, Math.max(top, Math.min(end, top + limit))).map((row) => ({ signature: row.signature, slot: row.slot, err: row.err ?? null }));
    },
    async record(signature) {
      calls.record += 1;
      onRecord(signature, calls.record);
      const found = history[newest.length - 1 - (at.get(signature) ?? -1)];
      return found && found.signature === signature ? found : null;
    },
  };
}
const tx = (slot, events, extra = {}) => ({ signature: `sig${slot}`, slot, blockTime: 1_795_000_000 + slot, feeLamports: 5_000, feePayer: ME, events, ...extra });
const add = (xRaw, yRaw) => ({ name: "add", xRaw, yRaw, sqrtPrice: SQRT });
const claim = (xRaw, yRaw) => ({ name: "claim", xRaw, yRaw, sqrtPrice: SQRT });
const failedTx = (slot) => tx(slot, [], { err: { InstructionError: [0, "Custom"] } });
const OPEN = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });
/* The fold of a history as one read of the whole gives it: failed transactions fold nothing. */
const wholeOf = (history) => foldPro(proFoldStart(NFT, POOL, true), history.filter((row) => !row.err));

/* Every read of a walk, one after another, until it is whole (a read the node refused at once is simply tried again). */
async function walkWhole(chain, limits, most = 300, start = { fold: proFoldStart(NFT, POOL, true), complete: false, back: null }) {
  let walked = start;
  let read = 0;
  for (; read < most && !walked.complete; read += 1) walked = await walkPro(walked.fold, chain, limits, () => true, walked.back).catch(() => walked);
  return { ...walked, reads: read };
}

const deps = (chain, extra = {}) => ({
  proNetwork: "devnet",
  dlmmOpen: true,
  store: createMemoryEntryStore(() => 1_000_000),
  chain,
  dlmmHistory: async () => [{ signature: "a", at: 1795447655000, type: "add", x: 0.66, y: 0, usd: 50.6 }],
  solIsXOf: async () => true,
  now: () => 1_000_000,
  ...extra,
});

test("1 · 2 000 failed transactions above the cursor and 1 000 landed above them: gone through, the history read whole — never from the newest again", async () => {
  let slot = 10;
  const failedRun = Array.from({ length: 2_000 }, () => failedTx((slot += 1)));
  const landed = Array.from({ length: 1_000 }, () => tx((slot += 1), [claim("1000", "0")]));
  const history = [OPEN, ...failedRun, ...landed];
  /* The opening already folded: the cursor stands under the failed run, as the reviewer laid it out. */
  const start = { fold: foldPro(proFoldStart(NFT, POOL, true), [OPEN]), complete: false, back: null };
  const chain = chainOf(history);
  const walked = await walkWhole(chain, PRO_LIMITS, 300, start);
  assert.equal(walked.complete, true, "read to the newest");
  assert.equal(walked.fold.txs, 1_001, "every landed one folded once");
  assert.deepEqual(walked.fold, wholeOf(history));
  assert.ok(walked.reads <= 30, `${walked.reads} reads: a failed run costs listings, never a read each`);
  assert.equal(chain.calls.record, 1_000, "a failed transaction is never asked for");
});

test("1 · a run of failed transactions at the top: a whole read keeps where it read to — the next read lists only what landed since", async () => {
  let slot = 10;
  const history = [OPEN, ...Array.from({ length: 2_500 }, () => failedTx((slot += 1)))];
  const chain = chainOf(history);
  const walked = await walkWhole(chain, PRO_LIMITS);
  assert.equal(walked.complete, true);
  assert.deepEqual(walked.fold, wholeOf(history));
  assert.deepEqual(walked.back, { marks: [], bottom: false, page: PRO_LIMITS.page, to: { signature: `sig${slot}`, slot } }, "read to the newest failed one");
  assert.ok(isProBack(JSON.parse(JSON.stringify(walked.back))), "kept in the store as it is");
  const lists = chain.calls.list;
  const again = await walkPro(walked.fold, chain, PRO_LIMITS, () => true, walked.back);
  assert.equal(again.complete, true);
  assert.equal(chain.calls.list - lists, 1, "one listing, from where it read to");
  // Something landed since: folded, and the cursor is where it is read to.
  const more = [...history, tx(slot + 1, [claim("7", "0")])];
  const next = await walkPro(again.fold, chainOf(more), PRO_LIMITS, () => true, again.back);
  assert.equal(next.complete, true);
  assert.equal(next.back, null);
  assert.deepEqual(next.fold, wholeOf(more));
});

test("1 · failed transactions anywhere, small pages, any budget, a node that refuses now and then: the same fold as one read of the whole", async () => {
  let runs = 0;
  for (let n = 3; n <= 7; n += 1) {
    for (let pattern = 0; pattern < 2 ** n; pattern += 3) {
      let slot = 20;
      const rows = Array.from({ length: n }, (_, i) => ((pattern >> i) & 1 ? failedTx((slot += 1)) : tx((slot += 1), [claim("1000", "0")])));
      const all = [OPEN, ...rows];
      const whole = wholeOf(all);
      for (const page of [2, 3])
        for (const pages of [1, 2])
          for (const reads of [1, 2, 4])
            for (const flaky of [false, true]) {
              const base = chainOf(all);
              let calls = 0;
              /*
               * The opener's own list (the look for the opening's swap) fails on a count of its own — the opening
               * is one step of three calls now, and one period over all of them would fail that same step forever.
               */
              let openers = 0;
              const chain = flaky ? { ...base, list: async (...args) => { if (args[0] !== `acct:${NFT}`) { openers += 1; if (openers % 3 === 0) throw new Error("spent"); return base.list(...args); } calls += 1; if (calls % 3 === 0) throw new Error("spent"); return base.list(...args); }, record: async (signature) => { calls += 1; if (calls % 5 === 0) throw new Error("429"); return base.record(signature); } } : base;
              const walked = await walkWhole(chain, { page, pages, reads, concurrency: 2, swapSlots: 150 });
              runs += 1;
              const label = `n=${n} pattern=${pattern} page=${page} pages=${pages} reads=${reads} flaky=${flaky}`;
              assert.equal(walked.complete, true, label);
              assert.deepEqual(walked.fold, whole, label);
            }
    }
  }
  assert.ok(runs > 500, `${runs} runs`);
});

test("2 · a record the node refused (a 429): the read stops where it is, what it folded and where it listed are kept", async () => {
  const history = [OPEN, ...Array.from({ length: 12 }, (_, i) => tx(20 + i, [claim("1000", "0")]))];
  const limits = { page: 1_000, pages: 3, reads: 40, concurrency: 4, swapSlots: 150 };
  /* The sixth record asked for is refused once. */
  let refused = false;
  const chain = chainOf(history, (signature, count) => {
    if (count === 6 && !refused) {
      refused = true;
      throw new Error("429 Too Many Requests");
    }
  });
  const first = await walkPro(proFoldStart(NFT, POOL, true), chain, limits);
  assert.equal(first.complete, false, "stopped, not thrown");
  assert.equal(first.fold.txs, 5, "everything before the refused one folded, in order");
  const second = await walkPro(first.fold, chain, limits, () => true, first.back);
  assert.equal(second.complete, true);
  assert.deepEqual(second.fold, wholeOf(history));
  // In the answer: the row is written with what was folded — the next read goes on from it.
  const store = createMemoryEntryStore(() => 1_000_000);
  let once = false;
  const throwing = { ...chainOf(history, (signature, count) => { if (count === 3 && !once) { once = true; throw new Error("429"); } }), pools: async (mints) => new Map(mints.map((mint) => [mint, POOL])) };
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(throwing, { store, attempts: new Map() }));
  assert.equal(answer.pro[0].status, "unknown");
  const [row] = await store.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.ok(row, "the read is kept");
  assert.equal(row.payload.fold.txs, 2, "the two before the refused one folded");
});

test("3 · a fold is kept under its own standard, which the code before it does not take; a fold kept before it is read and kept again under it", async () => {
  /* The code before this standard took a fold only under the answer's standard (`v.standard === ENTRY_STANDARD`). */
  const takenBefore = (fold) => fold.standard === ENTRY_STANDARD;
  assert.notEqual(PRO_FOLD_STANDARD, ENTRY_STANDARD);
  const AGENT = "Agent111111111111111111111111111111111111111";
  const out = tx(20, [{ name: "remove", xRaw: "500000000", yRaw: "100000000", sqrtPrice: SQRT }], { feePayer: AGENT });
  const held = foldPro(proFoldStart(NFT, POOL, true), [OPEN, out]);
  assert.ok(held.moving, "an «out» held for its «in»");
  assert.equal(held.standard, PRO_FOLD_STANDARD);
  assert.equal(takenBefore(JSON.parse(JSON.stringify(held))), false, "rolled back, the old code walks it again — never reads the held «out» as money that stayed");
  assert.ok(isProFold(JSON.parse(JSON.stringify(held)), NFT));
  // What release 68 wrote: the answer's standard, with `moving` — read as it is, kept again under the fold's own.
  const into = tx(24, [add("500000000", "100000000")], { feePayer: AGENT });
  const legacy = { ...foldPro(proFoldStart(NFT, POOL, true), [OPEN, out, into]), standard: ENTRY_STANDARD };
  assert.ok(isProFold(JSON.parse(JSON.stringify(legacy)), NFT));
  let now = (1_795_000_000 + 24) * 1000 + 3_600_000;
  const store = createMemoryEntryStore(() => now);
  await store.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "known", payload: { fold: legacy, complete: true }, owner: null }]);
  now += 600_000;
  const chain = chainOf([OPEN, out, into]);
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chain, { store, now: () => now }));
  assert.equal(answer.pro[0].status, "known");
  assert.equal(chain.calls.record, 0, "not walked from the start: only what landed since");
  const [row] = await store.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.equal(row.payload.fold.standard, PRO_FOLD_STANDARD, "kept again under the fold's own standard");
  // Anything else under another mark is no fold.
  assert.equal(isProFold({ ...legacy, standard: "ryntra.pro-fold/9" }, NFT), false);
});

test("4 · marks laid with another page are listed again, never trusted; where the history was read to stands", async () => {
  const history = [OPEN, ...Array.from({ length: 30 }, (_, i) => tx(20 + i, [claim("1000", "0")]))];
  const whole = wholeOf(history);
  const small = { page: 4, pages: 2, reads: 6, concurrency: 4, swapSlots: 150 };
  const half = await walkPro(proFoldStart(NFT, POOL, true), chainOf(history), small);
  assert.equal(half.back.page, 4);
  for (const page of [3, 5, 7]) {
    const limits = { ...small, page };
    const walked = await walkWhole(chainOf(history), limits, 300, half);
    assert.equal(walked.complete, true, `page ${page}`);
    assert.deepEqual(walked.fold, whole, `page ${page}: nothing skipped, nothing twice`);
  }
  /* Marks from another page are dropped at once: the first listing is from the newest. */
  const listed = [];
  const watching = { ...chainOf(history), list: async (address, options) => { listed.push(options.before ?? null); return chainOf(history).list(address, options); } };
  await walkPro(half.fold, watching, { ...small, page: 5 }, () => true, half.back);
  assert.equal(listed[0], null);
  // Where a walk stopped, as release 68 kept it — no page: not taken, listed again.
  assert.equal(isProBack({ marks: ["sig46"], bottom: false }), false);
  assert.equal(isProBack({ marks: [], bottom: false, page: 4, to: null }), false, "nothing to say");
  assert.ok(isProBack({ marks: ["sig46"], bottom: true, page: 1000, to: { signature: "sig45", slot: 45 } }));
});

test("5 · what the wallet holds is read after the answer has left; its DLMM rows kept there — the answer never waits", async () => {
  const store = createMemoryEntryStore(() => 1_000_000);
  const tasks = [];
  let asked = 0;
  const holdings = async (owner) => {
    asked += 1;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { pro: new Set(), dlmm: new Set(owner === ME ? [DLMM] : []) };
  };
  const started = Date.now();
  const answer = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store, holdings, later: (task) => tasks.push(task) }));
  assert.ok(Date.now() - started < 200, `answered at once: ${Date.now() - started} ms`);
  assert.equal(answer.dlmm[0].status, "known");
  assert.equal(asked, 0, "nothing asked before the answer left");
  assert.equal(tasks.length, 1);
  assert.equal((await store.read("mainnet", [{ kind: "dlmm", position: DLMM }])).length, 0);
  await tasks[0]();
  assert.equal(asked, 1);
  assert.equal((await store.read("mainnet", [{ kind: "dlmm", position: DLMM }])).length, 1, "kept after the answer");
  // Nothing to keep, or an anonymous read: no work after the answer either.
  await entriesAnswer({ pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: createMemoryEntryStore(() => 1_000_000), holdings, later: (task) => tasks.push(task) }));
  assert.equal(tasks.length, 1);
  // Holdings that fail after the answer: nothing kept, nothing thrown.
  const failing = [];
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: createMemoryEntryStore(() => 1_000_000), holdings: async () => { throw new Error("down"); }, later: (task) => failing.push(task) }));
  await failing[0]();
  // The deployment: the route hands Next's `after`, and the wallet's DLMM positions alone are read.
  const route = readFileSync(new URL("../../app/api/city/earn/entries/route.ts", import.meta.url), "utf8");
  assert.match(route, /import \{ after \} from 'next\/server'/);
  assert.match(route, /later: \(task\) => after\(task\)/);
  const node = readFileSync(new URL("./entries-node.server.ts", import.meta.url), "utf8");
  assert.match(node, /readWalletDlmmPositions\(owner\)/);
  assert.doesNotMatch(node, /readWalletPositions\(/, "DAMM v2 is not scanned for an entry");
  const catalog = readFileSync(new URL("../liquidity/catalog/chain.server.ts", import.meta.url), "utf8");
  const dlmmOnly = catalog.slice(catalog.indexOf("export async function readWalletDlmmPositions"), catalog.indexOf("export function readWalletPositions"));
  assert.match(dlmmOnly, /readKind\("dlmm"/);
  assert.doesNotMatch(dlmmOnly, /damm-v2"\)/);
});

test("6 · a keeper's move half-way: not known, read again as soon as anything not known — never rested a minute", async () => {
  const AGENT = "Agent111111111111111111111111111111111111111";
  const out = tx(20, [claim("2000000", "0"), { name: "remove", xRaw: "500000000", yRaw: "100000000", sqrtPrice: SQRT }], { feePayer: AGENT });
  const into = tx(24, [add("500000000", "100000000")], { feePayer: AGENT });
  let now = (1_795_000_000 + 20) * 1000 + 10_000;
  const store = createMemoryEntryStore(() => now);
  const attempts = new Map();
  const first = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN, out]), { store, now: () => now, attempts }));
  assert.equal(first.pro[0].status, "unknown");
  assert.equal(attempts.size, 0, "not a walk that came to nothing");
  /* The «in» lands; the next ask, just past the window of anything not known and well inside a rest, reads it. */
  now += UNKNOWN_FRESH_MS + 1_000;
  assert.ok(UNKNOWN_FRESH_MS + 1_000 < ATTEMPT_MS);
  const chain = chainOf([OPEN, out, into]);
  const second = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chain, { store, now: () => now, attempts }));
  assert.equal(chain.calls.list, 1, "read again");
  assert.equal(second.pro[0].status, "known");
  // A walk that truly came to nothing still rests: a history with no opening.
  const nothing = new Map();
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps({ ...chainOf([tx(30, [claim("1", "0")])]), pools: async (mints) => new Map(mints.map((mint) => [mint, POOL])) }, { store: createMemoryEntryStore(() => now), now: () => now, attempts: nothing }));
  assert.equal(nothing.size, 1);
});

test("NIT · the mark's function absent from the database: remembered in the process, asked again only after a while", async () => {
  let now = 0;
  const called = [];
  let absent = true;
  const rpc = async (fn) => {
    called.push(fn);
    if (fn === "earn_entries_touch" && absent) return { ok: false, error: "Could not find the function public.earn_entries_touch(p_keys, p_network, p_secret) in the schema cache" };
    return { ok: true, data: { ok: true, rows: [] } };
  };
  const store = createSupabaseEntryStore(rpc, () => now);
  const keys = [{ kind: "dlmm", position: DLMM }];
  await assert.rejects(store.touch("mainnet", keys), EntryStoreUnavailable);
  await store.touch("mainnet", keys);
  now += ABSENT_REST_MS - 1;
  await store.touch("mainnet", keys);
  assert.equal(called.length, 1, "asked once while absent");
  absent = false;
  now += 1;
  await store.touch("mainnet", keys);
  assert.equal(called.length, 2, "the applied migration picked up");
  // Any other refusal is not taken for an absence.
  const other = [];
  const busy = createSupabaseEntryStore(async (fn) => (other.push(fn), { ok: false, error: "temporarily unavailable" }), () => now);
  await assert.rejects(busy.touch("mainnet", keys));
  await assert.rejects(busy.touch("mainnet", keys));
  assert.equal(other.length, 2);
});
