// Run from repo root: node --test lib/earn/entries-server.test.mjs
// With RYNTRA_PGLITE_DIR (a folder whose node_modules holds @electric-sql/pglite) the migration itself runs too.
//
// The engine's answer of what went into pool positions, on a chain and an index of its own — read once and
// kept, read on from where it stopped, never a part counted as the whole, a device's entry only for its proven wallet's
// own positions and never over the chain's. And the migration applied: the database's own two functions, the secret,
// the two sources kept apart.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { isProLedger } from "../portfolio/pool-result.ts";
import { ENTRY_STANDARD, foldPro, proEntryOf, proFoldStart } from "./entries.ts";
import { acceptDeviceEntries, deviceEntriesOf, entriesAnswer, PRO_LIMITS, proRecordOf, walkPro } from "./entries.server.ts";
import { createFallbackEntryStore, createMemoryEntryStore, createSupabaseEntryStore, ENTRIES_KEEP_DAYS, entriesPurgeDue, EntryStoreUnavailable } from "./entries-store.ts";

const isqrt = (value) => {
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
};
const SQRT = isqrt((18n << 128n) / 100n).toString();
const NFT = "Nft1111111111111111111111111111111111111111";
const NFT2 = "Nft2222222222222222222222222222222222222222";
const POOL = "Pier1111111111111111111111111111111111111111";
const ME = "Me11111111111111111111111111111111111111111";
const OTHER = "Other11111111111111111111111111111111111111";
const DLMM = "E7RTPndwi1EeVpu8NgSFxcuDMj3Sij9tpD7esWsy8Ha8";

/** A chain of one's own: the position's transactions, oldest first, and the opener's own list; every call counted. */
function chainOf(history, opener = []) {
  const calls = { list: 0, record: 0 };
  const all = [...history, ...opener];
  const lists = { [`acct:${NFT}`]: history, [`acct:${NFT2}`]: [], [ME]: opener };
  return {
    calls,
    positionOf: (nftMint) => `acct:${nftMint}`,
    async list(address, { limit, before, until }) {
      calls.list += 1;
      const newest = [...(lists[address] ?? [])].reverse();
      let rows = newest;
      if (until) rows = rows.slice(0, Math.max(0, rows.findIndex((row) => row.signature === until)));
      if (before) rows = rows.slice(rows.findIndex((row) => row.signature === before) + 1);
      return rows.slice(0, limit).map((row) => ({ signature: row.signature, slot: row.slot, err: row.err ?? null }));
    },
    async record(signature) {
      calls.record += 1;
      const found = all.find((row) => row.signature === signature);
      return found && !found.gone ? found : null;
    },
  };
}
const tx = (slot, events, extra = {}) => ({ signature: `sig${slot}`, slot, blockTime: 1_795_000_000 + slot, feeLamports: 5_000, feePayer: ME, events, ...extra });
const add = (xRaw, yRaw) => ({ name: "add", xRaw, yRaw, sqrtPrice: SQRT });
const claim = (xRaw, yRaw) => ({ name: "claim", xRaw, yRaw, sqrtPrice: SQRT });
const OPEN = tx(10, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });

test("a transaction cut to one position: its own events, its pool's swaps with their whole fee, the opening's deposit", () => {
  const ACCOUNT = "Acct111111111111111111111111111111111111111";
  const ATA = "Ata1111111111111111111111111111111111111111";
  const events = [
    { name: "evtSwap", user: ME, data: { pool: POOL, mmFee: "10", protocolFee: "2", limitOrderFee: "0", hostFee: "1", partnerFee: "0", feesOnTokenX: true, preSqrtPrice: SQRT } },
    { name: "evtSwap", user: OTHER, data: { pool: OTHER, mmFee: "99", feesOnTokenX: true, preSqrtPrice: SQRT } },
    { name: "evtOpenPosition", user: null, data: { pool: POOL, owner: ME, nftMint: NFT } },
    { name: "evtAddLiquidity", user: null, data: { pool: POOL, owner: ME, nftMint: NFT, amountX: "500000000", amountY: "100000000", currentSqrtPrice: SQRT } },
    { name: "evtAddLiquidity", user: null, data: { pool: POOL, owner: OTHER, nftMint: NFT2, amountX: "1", amountY: "1", currentSqrtPrice: SQRT } },
    { name: "evtClaimReward", user: null, data: { pool: POOL, nftMint: NFT, amount: "5" } },
  ];
  const record = proRecordOf(
    { signature: "sigA", slot: 7, blockTime: 100, fee: 15_000, keys: [ME, ACCOUNT, NFT, ATA, POOL], postBalances: [9, 2_000_000, 3_000_000, 2_039_280, 1] },
    events,
    { nftMint: NFT, pool: POOL, account: ACCOUNT },
    (nftMint, owner) => (nftMint === NFT && owner === ME ? ATA : "none"),
  );
  assert.deepEqual(record, {
    signature: "sigA",
    slot: 7,
    blockTime: 100,
    feeLamports: 15_000,
    feePayer: ME,
    events: [
      { name: "swap", user: ME, feeRaw: "13", feeOnX: true, sqrtPrice: SQRT },
      { name: "open", owner: ME },
      { name: "add", xRaw: "500000000", yRaw: "100000000", sqrtPrice: SQRT },
    ],
    rentLamports: String(2_000_000 + 3_000_000 + 2_039_280),
  });
});

test("a history read whole: the same fold as the chain's transactions folded by hand; the opening's swap found before it", async () => {
  const swap = tx(8, [{ name: "swap", user: ME, feeRaw: "200000", feeOnX: true, sqrtPrice: SQRT }]);
  const history = [OPEN, tx(20, [claim("1000000", "0")]), tx(21, [], { err: { InstructionError: [0, "Custom"] } })];
  const chain = chainOf(history, [tx(5, []), swap]);
  const walked = await walkPro(proFoldStart(NFT, POOL, true), chain);
  assert.equal(walked.complete, true);
  const byHand = foldPro(proFoldStart(NFT, POOL, true), history.slice(0, 2));
  assert.equal(walked.fold.costsLamports, String(BigInt(byHand.costsLamports) + 5_000n + 200_000n), "the swap's network fee and pool fee");
  assert.deepEqual({ ...walked.fold, costsLamports: byHand.costsLamports }, byHand);
  assert.equal(walked.fold.txs, 2, "a failed transaction is passed over");
});

test("a long history is read over several reads, from where the last stopped, and is not counted until it is whole", async () => {
  const history = [OPEN, ...Array.from({ length: 9 }, (_, i) => tx(20 + i, [claim("1000", "0")]))];
  const chain = chainOf(history);
  const limits = { page: 4, pages: 5, reads: 4, concurrency: 2, swapSlots: 150 };
  let walked = await walkPro(proFoldStart(NFT, POOL, true), chain, limits);
  assert.equal(walked.complete, false);
  assert.equal(walked.fold.txs, 4);
  walked = await walkPro(walked.fold, chain, limits);
  walked = await walkPro(walked.fold, chain, limits);
  assert.equal(walked.complete, true);
  assert.deepEqual(walked.fold.collectedLamports, "9000");
  assert.deepEqual(walked.fold, (await walkPro(proFoldStart(NFT, POOL, true), chainOf(history), { ...limits, reads: 100 })).fold);
  // Longer than the pages: its first deposit is not reached, and nothing is folded — where the listing stopped is kept.
  const deep = await walkPro(proFoldStart(NFT, POOL, true), chainOf(history), { ...limits, pages: 2 });
  assert.deepEqual(deep, { fold: proFoldStart(NFT, POOL, true), complete: false, back: { marks: ["sig25", "sig21"], bottom: false, page: 4, to: null } });
  // A transaction the node does not give stops the read where it is.
  const gone = await walkPro(proFoldStart(NFT, POOL, true), chainOf([OPEN, { ...tx(20, [claim("1", "0")]), gone: true }, tx(30, [claim("1", "0")])]));
  assert.equal(gone.complete, false);
  assert.equal(gone.fold.cursor.signature, "sig10");
});

test("a history since the cursor longer than a read's pages is listed down between reads, then folded up — never from the newest again", async () => {
  const history = [OPEN, ...Array.from({ length: 30 }, (_, i) => tx(20 + i, [claim("1000", "0")]))];
  const whole = (await walkPro(proFoldStart(NFT, POOL, true), chainOf(history), { page: 1_000, pages: 1, reads: 100, concurrency: 4, swapSlots: 150 })).fold;
  const chain = chainOf(history);
  const limits = { page: 4, pages: 2, reads: 6, concurrency: 4, swapSlots: 150 };
  let walked = { fold: proFoldStart(NFT, POOL, true), complete: false, back: null };
  let walks = 0;
  for (; walks < 20 && !walked.complete; walks += 1) walked = await walkPro(walked.fold, chain, limits, () => true, walked.back);
  assert.equal(walked.complete, true, "read to the newest");
  assert.deepEqual(walked.fold, whole, "the same fold as one read of the whole");
  assert.equal(walked.back, null);
  assert.ok(walks <= 9, `${walks} reads: down 2 pages a read, then up 6 transactions a read`);
  assert.ok(chain.calls.list <= walks * limits.pages, "never past the read's pages");
  // A node that refuses half-way down: what was listed is kept, the next read goes on from it.
  let refuse = false;
  const flaky = { ...chainOf(history), list: async (address, options) => { if (refuse) throw new Error("spent"); refuse = true; return chainOf(history).list(address, options); } };
  const half = await walkPro(proFoldStart(NFT, POOL, true), flaky, limits);
  assert.deepEqual(half.back, { marks: ["sig46"], bottom: false, page: 4, to: null });
  // A node that refuses at once: the caller's to handle, as before.
  await assert.rejects(walkPro(proFoldStart(NFT, POOL, true), { ...chainOf(history), list: async () => { throw new Error("refused"); } }, limits));
});

/* Every read of a walk, one after another, until it is whole (a read the node refused at once is simply tried again). */
async function walkWhole(chain, limits, most = 300) {
  let walked = { fold: proFoldStart(NFT, POOL, true), complete: false, back: null };
  for (let read = 0; read < most && !walked.complete; read += 1) walked = await walkPro(walked.fold, chain, limits, () => true, walked.back).catch(() => walked);
  return walked;
}

test("two transactions of one slot under a page's edge are folded once — a page kept from earlier in the read is cut at the cursor", async () => {
  const one = (signature, slot) => ({ ...tx(slot, [claim("1000", "0")]), signature });
  /* The reviewer's case: b and c share slot 12, under the edge of the newest page; a mark laid again would fold b twice. */
  const history = [OPEN, one("a", 11), one("b", 12), one("c", 12), one("d", 13), one("e", 14)];
  const walked = await walkWhole(chainOf(history), { page: 2, pages: 2, reads: 3, concurrency: 4, swapSlots: 150 });
  assert.equal(walked.complete, true);
  assert.deepEqual([walked.fold.collectedLamports, walked.fold.txs], ["5000", 6], "each claim once");
  /* Every layout of shared slots, every small page, read budget and listing budget — and a node that refuses now and then. */
  let runs = 0;
  for (let n = 2; n <= 6; n += 1) {
    for (let shared = 0; shared < 2 ** (n - 1); shared += 1) {
      let slot = 20;
      const claims = Array.from({ length: n }, (_, i) => one(`s${i}`, i > 0 && (shared >> (i - 1)) & 1 ? slot : (slot += 1)));
      const all = [OPEN, ...claims];
      const whole = (await walkPro(proFoldStart(NFT, POOL, true), chainOf(all), { page: 1_000, pages: 2, reads: 1_000, concurrency: 4, swapSlots: 150 })).fold;
      for (const page of [2, 3])
        for (const pages of [1, 2, 3])
          for (const reads of [1, 2, 3, 5])
            for (const flaky of [false, true]) {
              const base = chainOf(all);
              let calls = 0;
              /* The opener's own list fails on a count of its own (the opening is one step of three calls now). */
              let openers = 0;
              const chain = flaky ? { ...base, list: async (...args) => { if (args[0] !== `acct:${NFT}`) { openers += 1; if (openers % 3 === 0) throw new Error("spent"); return base.list(...args); } calls += 1; if (calls % 3 === 0) throw new Error("spent"); return base.list(...args); }, record: async (signature) => { calls += 1; return calls % 5 === 0 ? null : base.record(signature); } } : base;
              const walked = await walkWhole(chain, { page, pages, reads, concurrency: 2, swapSlots: 150 });
              runs += 1;
              assert.equal(walked.complete, true, `n=${n} shared=${shared} page=${page} pages=${pages} reads=${reads} flaky=${flaky}`);
              assert.deepEqual(walked.fold, whole, `n=${n} shared=${shared} page=${page} pages=${pages} reads=${reads} flaky=${flaky}`);
            }
    }
  }
  assert.equal(runs, 62 * 48);
});

test("a long history in the answer — the listing's place kept in the store with the fold, the figure known once it is whole", async () => {
  const history = [OPEN, ...Array.from({ length: 30 }, (_, i) => tx(20 + i, [claim("1000", "0")]))];
  const chain = { ...chainOf(history), pools: async (mints) => new Map(mints.map((mint) => [mint, POOL])) };
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  const d = deps(chain, { store, now: () => now, attempts: new Map(), limits: { page: 4, pages: 2, reads: 6, concurrency: 4, swapSlots: 150 } });
  let answer;
  for (let ask = 0; ask < 20; ask += 1) {
    answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
    if (answer.pro[0].status !== "unknown") break;
    now += 61_000;
  }
  assert.equal(answer.pro[0].status, "known");
  assert.equal(answer.pro[0].ledger.collectedLamports, "30000");
});

test("a keeper's move read from the chain — the «out» alone is not known (never «changed»), the «in» makes it known; an «out» with no «in» settles as changed", async () => {
  const AGENT = "Agent111111111111111111111111111111111111111";
  const out = tx(20, [claim("2000000", "0"), { name: "remove", xRaw: "500000000", yRaw: "100000000", sqrtPrice: SQRT }], { feePayer: AGENT });
  const into = tx(24, [add("500000000", "100000000")], { feePayer: AGENT });
  const outAt = (1_795_000_000 + 20) * 1000;
  let now = outAt + 10_000;
  const store = createMemoryEntryStore(() => now);
  const attempts = new Map();
  /* The chain as the read finds it: the «out» landed, then — a few slots later — the «in». */
  const first = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN, out]), { store, now: () => now, attempts }));
  assert.deepEqual([first.pro[0].status, first.pro[0].ledger], ["unknown", null]);
  now += 61_000;
  const second = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, deps(chainOf([OPEN, out, into]), { store, now: () => now, attempts }));
  assert.equal(second.pro[0].status, "known");
  assert.equal(second.pro[0].ledger.collectedLamports, "2000000");
  // The keeper only took out (its bounds put nothing back): settled as a withdrawal by a read well after it.
  const pulled = chainOf([OPEN, out]);
  let later = outAt + 10_000;
  const d2 = deps(pulled, { store: createMemoryEntryStore(() => later), now: () => later, attempts: new Map() });
  assert.equal((await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d2)).pro[0].status, "unknown");
  later = outAt + 10 * 60_000;
  assert.equal((await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d2)).pro[0].status, "changed");
});

test("a fold kept before the keeper's move was known, «changed» by such a move, is walked once more from the start", async () => {
  const AGENT = "Agent111111111111111111111111111111111111111";
  const out = tx(20, [{ name: "remove", xRaw: "500000000", yRaw: "100000000", sqrtPrice: SQRT }], { feePayer: AGENT });
  const into = tx(24, [add("500000000", "100000000")], { feePayer: AGENT });
  let now = (1_795_000_000 + 24) * 1000 + 3_600_000;
  const store = createMemoryEntryStore(() => now);
  /* What the store kept before this PR: the move taken for a withdrawal, no `moving` in the fold. */
  const { moving: _gone, ...whole } = foldPro(proFoldStart(NFT, POOL, true), [OPEN, out, into]);
  const before = { ...whole, changed: true };
  await store.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "changed", payload: { fold: before, complete: true }, owner: null }]);
  now += 600_000;
  const chain = chainOf([OPEN, out, into]);
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chain, { store, now: () => now }));
  assert.equal(answer.pro[0].status, "known", "walked again from the start: the move is a move");
  assert.equal(chain.calls.record, 3);
  const [row] = await store.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.equal(row.payload.fold.moving, null, "the fold walked again carries `moving`");
  // Not walked from the start again: the next read lists only what landed since.
  now += 600_000;
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chain, { store, now: () => now }));
  assert.equal(chain.calls.record, 3);
  // A real withdrawal kept so: walked again, and still changed.
  const pulled = createMemoryEntryStore(() => now);
  const { moving: _none, ...gone } = foldPro(proFoldStart(NFT, POOL, true), [OPEN, out]);
  await pulled.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "changed", payload: { fold: { ...gone, changed: true }, complete: true }, owner: null }]);
  now += 600_000;
  assert.equal((await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN, out]), { store: pulled, now: () => now }))).pro[0].status, "changed");
});

test("the index's DLMM rows are kept for the proven wallet's own positions only — asked once an answer", async () => {
  const store = createMemoryEntryStore(() => 1_000_000);
  const writes = [];
  const watched = { read: (network, keys) => store.read(network, keys), write: async (network, rows) => { writes.push(...rows); return store.write(network, rows); } };
  let asked = 0;
  const holdings = async (owner) => {
    asked += 1;
    return { pro: new Set(), dlmm: new Set(owner === ME ? [DLMM] : []) };
  };
  const OTHER_DLMM = "F7RTPndwi1EeVpu8NgSFxcuDMj3Sij9tpD7esWsy8Ha8";
  const d = deps(null, { proNetwork: null, store: watched, holdings });
  const mine = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM, OTHER_DLMM] }, d);
  assert.deepEqual(mine.dlmm.map((row) => row.status), ["known", "known"], "the index answers for both");
  assert.deepEqual(writes.map((row) => row.position), [DLMM], "only the position the wallet holds is kept");
  assert.equal(asked, 1, "one read of the holdings for the answer");
  // A proven wallet naming a position it does not hold writes nothing; an anonymous read asks nothing.
  const fresh = () => ({ read: async () => [], write: async (network, rows) => void writes.push(...rows) });
  await entriesAnswer({ owner: OTHER, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh(), holdings }));
  await entriesAnswer({ pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh(), holdings }));
  assert.equal(writes.length, 1);
  assert.equal(asked, 2);
  // Holdings that did not read, or none to ask: nothing kept, the index still answers.
  const down = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh(), holdings: async () => { throw new Error("down"); } }));
  assert.equal(down.dlmm[0].status, "known");
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh() }));
  assert.equal(writes.length, 1);
  // Review of #2080: what the wallet holds is waited for only within what is left of the answer's budget.
  const slow = async () => new Promise((resolve) => setTimeout(() => resolve({ pro: new Set(), dlmm: new Set([DLMM]) }), 400));
  const started = Date.now();
  const late = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh(), holdings: slow, budgetMs: 100 }));
  assert.ok(Date.now() - started < 350, `answered within its budget: ${Date.now() - started} ms`);
  assert.equal(late.dlmm[0].status, "known", "the index still answers");
  assert.equal(writes.length, 1, "past the budget nothing is kept now");
  await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { proNetwork: null, store: fresh(), holdings: slow }));
  assert.equal(writes.length, 2, "within it, kept");
});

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

test("the answer: read from the chain once and kept; a fresh ask reads only what landed since; unknown is never zero", async () => {
  const chain = chainOf([OPEN]);
  const d = deps(chain);
  const first = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }, { nftMint: NFT2, pool: POOL }], dlmm: [DLMM] }, d);
  assert.equal(first.standard, ENTRY_STANDARD);
  assert.equal(first.pro[0].status, "known");
  assert.equal(first.pro[0].source, "chain");
  assert.ok(isProLedger(first.pro[0].ledger));
  assert.deepEqual(first.pro[1], { nftMint: NFT2, status: "unknown", source: null, ledger: null }, "no deposit in its history: unknown");
  assert.deepEqual(first.dlmm[0], { position: DLMM, status: "known", source: "chain", entry: { x: 0.66, y: 0, usd: 50.6, claimedUsd: 0, at: 1795447655000 } });
  const reads = chain.calls.record;
  const again = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.deepEqual(again.pro[0], first.pro[0]);
  assert.equal(chain.calls.record, reads, "kept: the chain is not read again");
  const fresh = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, d);
  assert.deepEqual(fresh.pro[0], first.pro[0]);
  assert.equal(chain.calls.record, reads, "nothing landed since: nothing read");
  // A pool asked with the wrong position: its events never match, nothing is counted.
  const wrong = await entriesAnswer({ pro: [{ nftMint: NFT, pool: OTHER }], dlmm: [] }, deps(chainOf([OPEN]), { solIsXOf: async () => null }));
  assert.equal(wrong.pro[0].status, "unknown");
});

test("a node and an index that do not answer: what was kept stands, and a position never read stays unknown", async () => {
  const broken = { positionOf: (n) => n, list: async () => { throw new Error("refused"); }, record: async () => null };
  const d = deps(broken, { dlmmHistory: async () => { throw new Error("down"); } });
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [DLMM] }, d);
  assert.deepEqual([answer.pro[0].status, answer.dlmm[0].status], ["unknown", "unknown"]);
  // A store that does not answer: the chain is read all the same.
  const down = { read: async () => { throw new EntryStoreUnavailable("down"); }, write: async () => { throw new EntryStoreUnavailable("down"); } };
  const read = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN]), { store: down }));
  assert.equal(read.pro[0].status, "known");
});

test("a device's entry: only its proven wallet's own positions, only its own shape, never over the chain's", async () => {
  const store = createMemoryEntryStore(() => 1_000_000);
  const ledger = proEntryOf(foldPro(proFoldStart(NFT2, POOL, true), [{ ...OPEN, events: [{ name: "open", owner: ME }, add("1000000000", "0")] }])).ledger;
  const chainLedger = { ...ledger, nftMint: NFT };
  const body = { owner: ME, pro: [ledger, chainLedger], dlmm: [{ position: DLMM, entry: { x: 1, y: 2, usd: 3, claimedUsd: 0, at: 4 } }] };
  const entries = deviceEntriesOf(JSON.parse(JSON.stringify(body)));
  assert.equal(entries.pro.length, 2);
  assert.equal(deviceEntriesOf({ pro: [{ ...ledger, lost: true }] }), null, "an entry the device itself lost is no entry");
  assert.equal(deviceEntriesOf({ pro: [{ nftMint: NFT }] }), null);
  assert.equal(deviceEntriesOf({ dlmm: [{ position: "x", entry: {} }] }), null);
  // The wallet holds the Pro positions, not the DLMM one: that one is dropped.
  const kept = await acceptDeviceEntries(ME, entries, { proNetwork: "devnet", dlmmOpen: true, store, holdings: async () => ({ pro: new Set([NFT, NFT2]), dlmm: new Set() }) });
  assert.equal(kept.kept, 2);
  const answer = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }, { nftMint: NFT2, pool: POOL }], dlmm: [DLMM] }, deps(chainOf([OPEN]), { store, dlmmHistory: async () => [] }));
  assert.equal(answer.pro[0].source, "chain", "the chain's figure first");
  assert.equal(answer.pro[0].ledger.in.lamports !== chainLedger.in.lamports, true);
  assert.deepEqual([answer.pro[1].status, answer.pro[1].source], ["known", "device"], "where the chain says nothing, the device's");
  assert.deepEqual([answer.dlmm[0].status, answer.dlmm[0].source], ["unknown", null], "a position the wallet does not hold: nobody's entry");
  // Another wallet on screen never sees the device's entry of this one.
  const other = await entriesAnswer({ owner: OTHER, pro: [{ nftMint: NFT2, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN]), { store }));
  assert.deepEqual([other.pro[0].status, other.pro[0].source], ["unknown", null]);
  // Past the answer's time, a position not kept yet is not read now — answered as not known, never waited on.
  const late = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([OPEN]), { budgetMs: 0 }));
  assert.equal(late.pro[0].status, "unknown");
});

/* The chain as the node cuts a transaction: a position's events only under its own pool (`proRecordOf`). */
const ownPool = (chain) => ({
  ...chain,
  async record(signature, position) {
    const found = await chain.record(signature, position);
    return found && position.pool !== POOL ? { ...found, events: [] } : found;
  },
});

test("the store keeps only what the chain showed of a position that exists — a mint at random or a pool not its own writes nothing", async () => {
  const store = createMemoryEntryStore(() => 1_000_000);
  const writes = [];
  const watched = { read: (network, keys) => store.read(network, keys), write: async (network, rows) => { writes.push(...rows); return store.write(network, rows); } };
  /* A mint with no history, a position asked under a pool not its own, a DLMM position the index knows nothing of. */
  const nothing = await entriesAnswer({ pro: [{ nftMint: NFT2, pool: POOL }, { nftMint: NFT, pool: OTHER }], dlmm: [DLMM] }, deps(ownPool(chainOf([OPEN])), { store: watched, dlmmHistory: async () => [] }));
  assert.deepEqual(nothing.pro.map((row) => row.status), ["unknown", "unknown"]);
  assert.deepEqual(writes, [], "nothing seen, nothing kept");
  /* The position that exists is kept; asked again under a pool not its own, the kept fold is not written over. */
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(ownPool(chainOf([OPEN])), { store: watched }));
  assert.equal(writes.length, 1);
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: OTHER }], dlmm: [] }, deps(ownPool(chainOf([OPEN])), { store: watched }));
  assert.equal(writes.length, 1, "a pool not its own never writes over the kept fold");
  const again = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(ownPool(chainOf([OPEN])), { store: watched }));
  assert.equal(again.pro[0].status, "known");
});

test("a history is walked only where a position of the pool asked stands — a mint at random or a pool not its own costs one read for all", async () => {
  const chain = { ...chainOf([OPEN]), pools: async (mints) => new Map(mints.filter((mint) => mint === NFT).map((mint) => [mint, POOL])) };
  const d = deps(chain, { dlmmHistory: async () => [] });
  const nothing = await entriesAnswer({ pro: [{ nftMint: NFT2, pool: POOL }, { nftMint: NFT, pool: OTHER }], dlmm: [] }, d);
  assert.deepEqual(nothing.pro.map((row) => row.status), ["unknown", "unknown"]);
  assert.equal(chain.calls.list + chain.calls.record, 0, "nothing walked");
  const known = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.equal(known.pro[0].status, "known");
  /* A node that does not say which stand: none is walked, what was kept answers. */
  const silent = { ...chainOf([OPEN]), pools: async () => { throw new Error("refused"); } };
  const quiet = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(silent));
  assert.equal(quiet.pro[0].status, "unknown");
  assert.equal(silent.calls.list, 0);
});

test("a position that stands, its opening behind more than one read's worth: read on over the next reads, never from the start; a walk that came to nothing rests", async () => {
  /* Transactions naming the position's account before it opened — anyone's, as many as they pay for. */
  const junk = Array.from({ length: 45 }, (_, i) => tx(i + 1, []));
  const opening = tx(100, [{ name: "open", owner: ME }, add("500000000", "100000000")], { rentLamports: "57000000" });
  const chain = { ...chainOf([...junk, opening]), pools: async (mints) => new Map(mints.map((mint) => [mint, POOL])) };
  let now = 1_000_000;
  const d = deps(chain, { store: createMemoryEntryStore(() => now), now: () => now, attempts: new Map() });
  const first = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.equal(first.pro[0].status, "unknown");
  const read = chain.calls.record;
  assert.equal(read, PRO_LIMITS.reads, "one read's worth");
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, d);
  assert.equal(chain.calls.record, read, "a walk that came to nothing rests — whoever asks, fresh or not");
  now += 61_000;
  const second = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.equal(second.pro[0].status, "known");
  assert.ok(chain.calls.record - read <= 6, `read on from where it stopped: ${chain.calls.record - read}`);
});

test("a position whose history since the last read is too long to list is not known today — the figure from before is never told as today's", async () => {
  const history = [OPEN];
  const chain = chainOf(history);
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  const d = deps(chain, { store, now: () => now, attempts: new Map(), limits: { ...PRO_LIMITS, page: 2, pages: 1 } });
  const first = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.equal(first.pro[0].status, "known");
  /* A claim the read cannot reach: the old figure would count the fees still in the position. */
  history.push(tx(11, []), tx(12, []), tx(13, [claim("1000000", "0")]));
  now += 5_000;
  const after = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, d);
  assert.deepEqual([after.pro[0].status, after.pro[0].ledger], ["unknown", null]);
  /* And the store says so too: a later ask, past the window, is not told the old figure either. */
  now += 200_000;
  const later = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  assert.equal(later.pro[0].status, "unknown");
});

test("`fresh` that cannot read today — a node that did not answer, a walk that rests — is never told the figure from before", async () => {
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  const good = chainOf([OPEN]);
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(good, { store, now: () => now }));
  now += 30_000;
  const down = { ...chainOf([OPEN]), list: async () => { throw new Error("refused"); } };
  const fresh = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, deps(down, { store, now: () => now }));
  assert.equal(fresh.pro[0].status, "unknown");
  const kept = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(down, { store, now: () => now }));
  assert.equal(kept.pro[0].status, "known", "an ask that is not `fresh` is told what was kept, within its window");
});

test("a history that does not show its opening says nothing of what went in — a later deposit alone is no record", async () => {
  const late = tx(20, [add("1000000", "0")]);
  const answer = await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, deps(chainOf([late])));
  assert.deepEqual([answer.pro[0].status, answer.pro[0].ledger], ["unknown", null]);
});

test("`fresh` reads again at once for the proven wallet; anyone else's waits the floor after the last read", async () => {
  let now = 1_000_000;
  const store = createMemoryEntryStore(() => now);
  const chain = chainOf([OPEN]);
  const d = deps(chain, { store, now: () => now });
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [] }, d);
  const listed = chain.calls.list;
  now += 5_000;
  await entriesAnswer({ pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, d);
  assert.equal(chain.calls.list, listed, "anyone's fresh within the floor: the kept fold answers");
  await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [], fresh: true }, d);
  assert.ok(chain.calls.list > listed, "the proven wallet's fresh: read now");
});

test("a device's body is kept in its own shape alone: known fields, addresses as addresses, one per position", () => {
  const ledger = proEntryOf(foldPro(proFoldStart(NFT2, POOL, true), [{ ...OPEN, events: [{ name: "open", owner: ME }, add("1000000000", "0")] }])).ledger;
  const entries = deviceEntriesOf({ pro: [{ ...ledger, extra: "x".repeat(20_000) }, ledger], dlmm: [] });
  assert.equal(entries.pro.length, 1, "one per position");
  assert.equal("extra" in entries.pro[0], false, "nothing beyond the device's own shape");
  assert.deepEqual(entries.pro[0], ledger);
  assert.equal(deviceEntriesOf({ pro: [{ ...ledger, pool: "not a pool" }] }), null, "a pool is an address");
});

test("the database first, the process's memory behind it", async () => {
  let reads = 0;
  const primary = { read: async () => { reads += 1; throw new EntryStoreUnavailable("down"); }, write: async () => { throw new EntryStoreUnavailable("down"); } };
  let now = 0;
  const store = createFallbackEntryStore(primary, createMemoryEntryStore(() => now), () => now, 30_000);
  await store.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "known", payload: null, owner: null }]);
  assert.equal((await store.read("devnet", [{ kind: "pro", position: NFT }])).length, 1);
  await store.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.equal(reads, 0, "left alone while it rests");
  now = 31_000;
  await store.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.equal(reads, 1);
});

test("the cron's broom takes the pass's own minute and runs beside the step, never after it", () => {
  const cron = readFileSync(new URL("../../app/api/cron/pro-pools/route.ts", import.meta.url), "utf8");
  assert.ok(cron.indexOf("const passAt = Date.now()") >= 0 && cron.indexOf("const passAt = Date.now()") < cron.indexOf("runProPoolsStep("), "the minute taken before the step");
  assert.match(cron, /await Promise\.all\(\[runProPoolsStep\(gate\.network\), sweepEntries\(passAt\)\]\)/);
  assert.doesNotMatch(cron, /await runProPoolsStep/);
});

/* ── the migration itself ── */

const { proPoolsDatabase, noDatabase: skip, SECRET } = await import("../pro-pools/fixtures/database.mjs");

test("the migration applied: two functions behind the secret, the two sources kept apart, a device's row names its wallet", { skip }, async () => {
  const db = await proPoolsDatabase(["20261125120000_earn_position_entries_v1.sql"]);
  try {
    const store = createSupabaseEntryStore(db.rpc(SECRET));
    await assert.rejects(createSupabaseEntryStore(db.rpc("not-the-secret")).read("mainnet", [{ kind: "pro", position: NFT }]), EntryStoreUnavailable);
    /* A proven wallet: DLMM rows are kept for it alone (an anonymous read is answered from the index, not stored). */
    const chain = await entriesAnswer({ owner: ME, pro: [{ nftMint: NFT, pool: POOL }], dlmm: [DLMM] }, deps(chainOf([OPEN]), { store, now: Date.now, holdings: async () => ({ pro: new Set(), dlmm: new Set([DLMM]) }) }));
    assert.equal(chain.pro[0].status, "known");
    const rows = await store.read("devnet", [{ kind: "pro", position: NFT }]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].source, "chain");
    assert.ok(Math.abs(rows[0].checkedAt - Date.now()) < 60_000);
    assert.deepEqual(rows[0].payload.fold.cursor, { signature: "sig10", slot: 10 });
    assert.equal((await store.read("mainnet", [{ kind: "dlmm", position: DLMM }]))[0].payload.usd, 50.6);
    // The device's row beside it, never over it.
    await store.write("devnet", [{ kind: "pro", position: NFT, source: "device", status: "known", payload: chain.pro[0].ledger, owner: ME }]);
    const both = await store.read("devnet", [{ kind: "pro", position: NFT }]);
    assert.deepEqual(both.map((row) => row.source).sort(), ["chain", "device"]);
    assert.equal(both.find((row) => row.source === "device").owner, ME);
    // A device's row without its wallet, a chain's row with one, a bad network: refused.
    await assert.rejects(store.write("devnet", [{ kind: "pro", position: NFT2, source: "device", status: "known", payload: null, owner: null }]), EntryStoreUnavailable);
    await assert.rejects(store.write("devnet", [{ kind: "pro", position: NFT2, source: "chain", status: "known", payload: null, owner: ME }]), EntryStoreUnavailable);
    await assert.rejects(store.write("testnet", [{ kind: "pro", position: NFT2, source: "chain", status: "known", payload: null, owner: null }]), EntryStoreUnavailable);
    // Nobody but the functions reaches the table.
    const grants = await db.query("select has_table_privilege('anon', 'private.earn_position_entries', 'select') as a");
    assert.equal(grants[0].a, false);
  } finally {
    await db.close();
  }
});


test("rows nobody wrote again for the days kept go — a device's row stays while the chain's of its position is still written", async () => {
  const DAY = 86_400_000;
  let now = 100 * DAY;
  const store = createMemoryEntryStore(() => now);
  await store.write("devnet", [
    { kind: "pro", position: NFT, source: "chain", status: "known", payload: null, owner: null },
    { kind: "pro", position: NFT, source: "device", status: "known", payload: null, owner: ME },
    { kind: "pro", position: NFT2, source: "device", status: "known", payload: null, owner: ME },
  ]);
  now += 40 * DAY;
  /* NFT is still looked at: its chain row written again today. */
  await store.write("devnet", [{ kind: "pro", position: NFT, source: "chain", status: "known", payload: null, owner: null }]);
  assert.equal(await store.purge(ENTRIES_KEEP_DAYS), 1, "NFT2's device row, nobody asked since");
  const left = await store.read("devnet", [{ kind: "pro", position: NFT }, { kind: "pro", position: NFT2 }]);
  assert.deepEqual(left.map((row) => `${row.position}:${row.source}`).sort(), [`${NFT}:chain`, `${NFT}:device`]);
  assert.equal(await store.purge(1), 0, "never fewer than a week");
  /* The fallback store tidies the database where it answers: none here — null. */
  assert.equal(await createFallbackEntryStore(null, createMemoryEntryStore()).purge(30), null);
  /* A database without the broom's function yet (v1 applied, v2 not): null — and its reads and writes are not rested for it. */
  let reads = 0;
  const v1Only = { read: async () => { reads += 1; return []; }, write: async () => undefined, purge: async () => { throw new EntryStoreUnavailable("earn_entries_purge: no such function"); } };
  const both = createFallbackEntryStore(v1Only, createMemoryEntryStore());
  assert.equal(await both.purge(30), null);
  await both.read("devnet", [{ kind: "pro", position: NFT }]);
  assert.equal(reads, 1, "the database still read");
  /* Once an hour, in one minute of it: a cron that runs each minute calls it once. */
  const HOUR = 3_600_000;
  const due = Array.from({ length: 60 }, (_, minute) => entriesPurgeDue(5 * HOUR + minute * 60_000 + 30_000)).filter(Boolean).length;
  assert.equal(due, 1);
});

test("a device's row of a position still asked about stays — marked once a day, even where the chain keeps no row of it", async () => {
  const DAY = 86_400_000;
  let now = 100 * DAY;
  const entry = { x: 0.66, y: 0, usd: 50.6, claimedUsd: 0, at: 1 };
  const deviceRow = { kind: "dlmm", position: DLMM, source: "device", status: "known", payload: entry, owner: ME };
  /* Meteora's index says nothing of the position: no chain row is written, only the device's stands. */
  const quiet = { proNetwork: null, dlmmHistory: async () => null, now: () => now };
  const asked = createMemoryEntryStore(() => now);
  const touches = [];
  const spied = { read: (n, k) => asked.read(n, k), write: (n, r) => asked.write(n, r), purge: (d) => asked.purge(d), touch: async (n, k) => { touches.push(...k.map((key) => key.position)); return asked.touch(n, k); } };
  await asked.write("mainnet", [deviceRow]);
  const nobody = createMemoryEntryStore(() => now);
  await nobody.write("mainnet", [deviceRow]);
  now += 20 * DAY;
  const answer = await entriesAnswer({ owner: ME, pro: [], dlmm: [DLMM] }, deps(null, { ...quiet, store: spied }));
  assert.deepEqual([answer.dlmm[0].status, answer.dlmm[0].source], ["known", "device"]);
  assert.deepEqual(touches, [DLMM], "marked as asked about");
  assert.equal((await asked.read("mainnet", [{ kind: "dlmm", position: DLMM }]))[0].checkedAt, now);
  // Within a day: not marked again.
  now += 3_600_000;
  await entriesAnswer({ pro: [], dlmm: [DLMM] }, deps(null, { ...quiet, store: spied }));
  assert.deepEqual(touches, [DLMM]);
  // Forty days after it was written: the row asked about stays, the row nobody asked about goes.
  now += 20 * DAY;
  assert.equal(await asked.purge(ENTRIES_KEEP_DAYS), 0);
  assert.equal(await nobody.purge(ENTRIES_KEEP_DAYS), 1);
  // A chain's row is never marked: its age is when the chain was last read.
  const chainOnly = createMemoryEntryStore(() => now);
  await chainOnly.write("mainnet", [{ kind: "dlmm", position: DLMM, source: "chain", status: "known", payload: entry, owner: null }]);
  now += 2 * DAY;
  await chainOnly.touch("mainnet", [{ kind: "dlmm", position: DLMM }]);
  assert.equal((await chainOnly.read("mainnet", [{ kind: "dlmm", position: DLMM }]))[0].checkedAt, now - 2 * DAY);
  /* The fallback store marks memory and the database; a database without the function yet is not rested for it. */
  let reads = 0;
  const v1Only = { read: async () => { reads += 1; return []; }, write: async () => undefined, touch: async () => { throw new EntryStoreUnavailable("earn_entries_touch: no such function"); } };
  const both = createFallbackEntryStore(v1Only, createMemoryEntryStore());
  await both.touch("mainnet", [{ kind: "dlmm", position: DLMM }]);
  await both.read("mainnet", [{ kind: "dlmm", position: DLMM }]);
  assert.equal(reads, 1, "the database still read");
});

test("the broom's migration — behind the secret, the old rows go, a device's row of a position still read stays, a week at least", { skip }, async () => {
  const db = await proPoolsDatabase(["20261125120000_earn_position_entries_v1.sql", "20261125180000_earn_position_entries_purge_v2.sql"]);
  try {
    const store = createSupabaseEntryStore(db.rpc(SECRET));
    await assert.rejects(createSupabaseEntryStore(db.rpc("not-the-secret")).purge(30), EntryStoreUnavailable);
    await store.write("devnet", [
      { kind: "pro", position: NFT, source: "chain", status: "known", payload: null, owner: null },
      { kind: "pro", position: NFT, source: "device", status: "known", payload: null, owner: ME },
      { kind: "pro", position: NFT2, source: "chain", status: "unknown", payload: null, owner: null },
      { kind: "pro", position: NFT2, source: "device", status: "known", payload: null, owner: ME },
    ]);
    await store.write("mainnet", [{ kind: "dlmm", position: DLMM, source: "chain", status: "known", payload: null, owner: null }]);
    /* Everything last written 40 days ago, but NFT's chain row — 2 days ago: NFT is still looked at. */
    await db.exec("update private.earn_position_entries set checked_at = now() - interval '40 days'");
    await db.exec(`update private.earn_position_entries set checked_at = now() - interval '2 days' where position = '${NFT}' and source = 'chain'`);
    const left = async () => (await db.query("select position, source from private.earn_position_entries order by position, source")).map((row) => `${row.position}:${row.source}`);
    assert.equal(await store.purge(ENTRIES_KEEP_DAYS), 3, "NFT2's two rows and the DLMM row");
    assert.deepEqual(await left(), [`${NFT}:chain`, `${NFT}:device`], "a device's row of a position still read stays");
    assert.equal(await store.purge(ENTRIES_KEEP_DAYS), 0);
    /* Never fewer than a week, whatever is asked. */
    await db.exec("update private.earn_position_entries set checked_at = now() - interval '3 days'");
    assert.equal(await store.purge(1), 0);
    await db.exec("update private.earn_position_entries set checked_at = now() - interval '8 days'");
    assert.equal(await store.purge(1), 2);
    /* Review of #2080 — the mark: a device's row asked about, a day old or more, is marked now; a younger one and a chain's are not. */
    await assert.rejects(createSupabaseEntryStore(db.rpc("not-the-secret")).touch("devnet", [{ kind: "pro", position: NFT }]), EntryStoreUnavailable);
    await assert.rejects(store.touch("testnet", [{ kind: "pro", position: NFT }]), EntryStoreUnavailable);
    await store.write("devnet", [
      { kind: "pro", position: NFT, source: "chain", status: "known", payload: null, owner: null },
      { kind: "pro", position: NFT, source: "device", status: "known", payload: { a: 1 }, owner: ME },
      { kind: "pro", position: NFT2, source: "device", status: "known", payload: null, owner: ME },
    ]);
    await db.exec("update private.earn_position_entries set checked_at = now() - interval '40 days'");
    await db.exec(`update private.earn_position_entries set checked_at = now() - interval '2 hours' where position = '${NFT2}'`);
    await store.touch("devnet", [{ kind: "pro", position: NFT }, { kind: "pro", position: NFT }, { kind: "pro", position: NFT2 }]);
    const ages = async () => Object.fromEntries((await db.query("select position, source, extract(epoch from now() - checked_at)::int as ago, payload, owner from private.earn_position_entries")).map((row) => [`${row.position === NFT ? "nft" : "nft2"}:${row.source}`, row]));
    const marked = await ages();
    assert.ok(marked["nft:device"].ago < 60, "the device's row asked about: marked now");
    assert.deepEqual([marked["nft:device"].payload, marked["nft:device"].owner], [{ a: 1 }, ME], "what it says is not touched");
    assert.ok(marked["nft:chain"].ago > 39 * 86_400, "a chain's row: never marked");
    assert.ok(marked["nft2:device"].ago >= 7_000 && marked["nft2:device"].ago < 7_300, "marked less than a day ago: not again");
    /* Forty days on, the chain's row goes and the device's row asked about stays. */
    await db.exec(`update private.earn_position_entries set checked_at = now() - interval '40 days' where position = '${NFT2}'`);
    assert.equal(await store.purge(ENTRIES_KEEP_DAYS), 2, "NFT's chain row and NFT2's device row");
    assert.deepEqual(await left(), [`${NFT}:device`]);
    const grants = await db.query("select has_function_privilege('authenticated', 'public.earn_entries_purge(text, integer)', 'execute') as a, has_function_privilege('authenticated', 'public.earn_entries_touch(text, text, jsonb)', 'execute') as b");
    assert.deepEqual([grants[0].a, grants[0].b], [false, false]);
  } finally {
    await db.close();
  }
});
