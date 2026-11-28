/**
 * «Conviction Pool» — the server's pieces that need no chain: the gate, the prices the venue is handed, the
 * connection a ladder is built against before its pool exists, and the refusals before anything is read. The chain
 * itself is rehearsed in `scripts/launch-qa/conviction-engine-rehearsal.mjs` (LiteSVM, mainnet bytes).
 */

import assert from "node:assert/strict";
import test from "node:test";

import { PublicKey } from "@solana/web3.js";

const { CONVICTION_FLAG, convictionOpenFor, overlayConnection, plainDecimal, plainPriceOfSqrt, quoteConviction, submitConviction } = await import("./conviction.server.ts");
const { sqrtPriceX64OfPrice, priceOfSqrtX64 } = await import("../core/venues/meteora-dlmm-pro/ticks.ts");
const { createMemoryGuardStore } = await import("../guard/store.ts");

const MINT = "So11111111111111111111111111111111111111112";
const OWNER = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("the gate: open everywhere; a deployment closes mainnet with RYNTRA_CONVICTION=closed", () => {
  assert.equal(CONVICTION_FLAG, "RYNTRA_CONVICTION");
  assert.equal(convictionOpenFor({ cluster: "devnet" }, {}), true);
  assert.equal(convictionOpenFor({ cluster: "mainnet" }, {}), true);
  assert.equal(convictionOpenFor({ cluster: "mainnet" }, { RYNTRA_CONVICTION: "open" }), true);
  assert.equal(convictionOpenFor({ cluster: "mainnet" }, { RYNTRA_CONVICTION: "closed" }), false);
  assert.equal(convictionOpenFor({ cluster: "devnet" }, { RYNTRA_CONVICTION: "closed" }), true, "the stand stays open");
});

test("closed mainnet answers NOT_OPEN before reading anything", async () => {
  const deps = { network: { cluster: "mainnet" }, connection: null, store: createMemoryGuardStore(), now: () => new Date(), env: { RYNTRA_CONVICTION: "closed" } };
  const quote = await quoteConviction(deps, MINT, { owner: OWNER, x: 1.25, lockMonths: 6 });
  assert.equal(quote.code, "NOT_OPEN");
  const sent = await submitConviction(deps, { buildId: "0".repeat(32), owner: OWNER, signedWireBase64: ["AA=="] });
  assert.equal(sent.code, "NOT_OPEN");
});

test("the request is refused in a person's words before the chain is read", async () => {
  const deps = { network: { cluster: "devnet" }, connection: null, store: createMemoryGuardStore(), now: () => new Date(), env: {} };
  for (const [body, words] of [
    [{ owner: "nope", x: 1.25, lockMonths: 6 }, /not an address/],
    [{ owner: OWNER, x: 3, lockMonths: 6 }, /1\.25, 2 or 5/],
    [{ owner: OWNER, x: 2, lockMonths: 9 }, /3, 6 or 12/],
    [{ owner: OWNER, x: 2, lockMonths: 3, amount: "0" }, /above zero/],
    [{ owner: OWNER, x: 2, lockMonths: 3, ranges: 46 }, /1 to 45/],
  ]) {
    const quote = await quoteConviction(deps, MINT, body);
    assert.equal(quote.code, "VALIDATION_ERROR");
    assert.match(quote.message, words);
  }
  const build = await submitConviction(deps, { buildId: "not-a-build", owner: OWNER, signedWireBase64: [] });
  assert.equal(build.code, "VALIDATION_ERROR");
});

test("the DAMM v2 price is handed to the venue as a plain decimal that comes back to the same square root", () => {
  for (const price of ["0.000075", "1.5", "123456.789", "0.00000000123"]) {
    const sqrt = sqrtPriceX64OfPrice(price, 6, 6);
    const text = plainPriceOfSqrt(sqrt, 6, 6);
    assert.match(text, /^\d+(\.\d+)?$/);
    const back = sqrtPriceX64OfPrice(text, 6, 6);
    assert.ok(back <= sqrt && sqrt - back <= 1n << 20n, `${price}: ${text}`);
    assert.ok(Math.abs(Number(text) / Number(price) - 1) < 1e-9);
  }
  /* Other decimals: 9 against 6. */
  const sqrt = sqrtPriceX64OfPrice("0.0042", 9, 6);
  assert.ok(Math.abs(Number(plainPriceOfSqrt(sqrt, 9, 6)) / priceOfSqrtX64(sqrt, 9, 6) - 1) < 1e-9);
  assert.equal(plainDecimal(0.0000752), "0.0000752");
  assert.equal(plainDecimal(1234.5), "1234.5");
  assert.doesNotMatch(plainDecimal(1e-12), /e/);
  assert.throws(() => plainDecimal(0));
});

test("the overlay connection answers the simulated accounts and leaves the rest to the chain", async () => {
  const pool = new PublicKey(MINT);
  const other = new PublicKey(OWNER);
  const simulated = { data: Buffer.from([1, 2, 3]), owner: other, lamports: 7, executable: false, rentEpoch: 0 };
  const base = {
    getAccountInfo: async () => null,
    getAccountInfoAndContext: async () => ({ context: { slot: 5 }, value: null }),
    getMultipleAccountsInfo: async (keys) => keys.map(() => null),
    getMultipleAccountsInfoAndContext: async (keys) => ({ context: { slot: 5 }, value: keys.map(() => null) }),
    getSlot: async function () {
      return this === base ? 9 : -1;
    },
  };
  const overlay = overlayConnection(base, new Map([[pool.toBase58(), simulated]]));
  assert.equal(await overlay.getAccountInfo(pool), simulated);
  assert.equal(await overlay.getAccountInfo(other), null);
  assert.deepEqual((await overlay.getAccountInfoAndContext(pool)).context, { slot: 5 });
  assert.equal((await overlay.getAccountInfoAndContext(pool)).value, simulated);
  assert.deepEqual(await overlay.getMultipleAccountsInfo([other, pool]), [null, simulated]);
  assert.deepEqual((await overlay.getMultipleAccountsInfoAndContext([pool])).value, [simulated]);
  assert.equal(await overlay.getSlot(), 9, "every other call is the chain's own, bound to it");
});

test("the ladders' read says whether it was whole and the chain's height — from the epoch, never a slot read as a height (1.112.0)", async () => {
  const { readConviction } = await import("./conviction.server.ts");
  const known = { creator: OWNER, firstBuyOutRaw: "0", pairMint: MINT, preset: "classic" };
  const deps = (epoch) => {
    const asked = [];
    return {
      asked,
      deps: {
        network: { cluster: "devnet" },
        store: createMemoryGuardStore(),
        now: () => new Date(),
        connection: {
          getEpochInfo: async () => (asked.push("epoch"), epoch()),
          getBlockHeight: async () => (asked.push("height"), 400_000_000),
        },
      },
    };
  };
  const good = deps(() => ({ blockHeight: 300_000_000, absoluteSlot: 322_000_000 }));
  const read = await readConviction(good.deps, MINT, known);
  assert.equal(read.complete, true);
  assert.equal(read.blockHeight, 300_000_000);
  assert.deepEqual(good.asked, ["epoch"]);
  // A height not below the slot is no height; a failed read of it is none either.
  assert.equal((await readConviction(deps(() => ({ blockHeight: 322_000_000, absoluteSlot: 322_000_000 })).deps, MINT, known)).blockHeight, null);
  assert.equal((await readConviction(deps(() => Promise.reject(new Error("rpc"))).deps, MINT, known)).blockHeight, null);
  // The coin's own line needs no height: none is asked.
  const line = deps(() => ({ blockHeight: 1, absoluteSlot: 2 }));
  await readConviction(line.deps, MINT, known, "creator");
  assert.deepEqual(line.asked, []);
});
