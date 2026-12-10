// Run from repo root: node --test lib/solana/limits/dlmm-pools.test.mjs
//
// A classic DLMM limit order rests in any pool of the pair Meteora lists, however thin:
// the $5 000 floor that hid a thinner pool is gone; a thin pool is said in one line before the signature, never refused.
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

/* Node without a bundler: the SDK's ESM build imports a directory; the lane takes its CommonJS build, as Next does. */
const sdkRequire = createRequire(import.meta.url);
const DLMM_CJS = pathToFileURL(sdkRequire.resolve("@meteora-ag/dlmm")).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@meteora-ag/dlmm") return { url: DLMM_CJS, format: "commonjs", shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { DLMM_THIN_POOL_TVL_USD, isThinPool, listedPools } = await import("./dlmm.server.ts");

test("every listed pool of the pair is a place for the order — no floor of Ryntra's on its liquidity", () => {
  const listed = listedPools([
    { address: "deep", tvl: 2_000_000 },
    { address: "thin", tvl: 120 },
    { address: "empty", tvl: 0 },
    { address: "unpriced" },
    { address: "banned", tvl: 9_000_000, is_blacklisted: true },
    { tvl: 50_000 },
  ]);
  assert.deepEqual(
    listed.map((pool) => pool.address),
    ["deep", "thin", "empty", "unpriced"],
    "a thin, an empty and an unpriced pool stay; Meteora's own blacklist and a row with no address do not",
  );
});

test("a thin pool is said, not hidden: one line before the signature", () => {
  assert.equal(DLMM_THIN_POOL_TVL_USD, 5_000);
  assert.equal(isThinPool(4_999), true);
  assert.equal(isThinPool(0), true);
  assert.equal(isThinPool(null), true, "a pool whose liquidity is not stated is not called deep");
  assert.equal(isThinPool(undefined), true);
  assert.equal(isThinPool(Number.NaN), true);
  assert.equal(isThinPool(5_000), false);
  assert.equal(isThinPool(1_000_000), false);
  const source = readFileSync(new URL("./dlmm.server.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\(pool\.tvl \?\? 0\) >=/, "no filter on the pool's liquidity is left");
  const review = readFileSync(new URL("./review.server.ts", import.meta.url), "utf8");
  assert.match(review, /thin: pool\.thin/, "the Review carries the pool's thinness into the risk line");
});
