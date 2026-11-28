import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { alongsideMany } from "./along.ts";
import { GRID_FEE_ROOM, gridBackOf, gridSolIn } from "./grid-back.ts";
import { DUST_LAMPORTS, WSOL } from "../earn/plan.ts";
import { poolEndOfClaim, poolEndOfStop } from "../../../terminal/earn/private/step-end.ts";

/* A grid's «Stop» into the private balance in the same approval: what it brings back, as a lower bound, and
   the deposits signed with the stop — none of them sent here. */

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (p) => readFileSync(join(REPO, p), "utf8");
const MET = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";

test("what a stop brings back: the vault's balances and each order's rest, proceeds and bonus — wrapped SOL as SOL", () => {
  const back = gridBackOf({
    coin: MET,
    quote: WSOL,
    vault: { coinRaw: "1000", quoteRaw: "2000000", lamports: "3000000" },
    orders: [
      { restsIn: MET, restsRaw: "500", paysIn: WSOL, proceedsRaw: "4000000", bonus: { mint: WSOL, ownerRaw: "10" } },
      { restsIn: WSOL, restsRaw: "7000000", paysIn: MET, proceedsRaw: "250", bonus: { mint: null, ownerRaw: "99" } },
    ],
  });
  assert.equal(back.sol, 3_000_000n + 2_000_000n + 4_000_000n + 10n + 7_000_000n);
  assert.deepEqual(back.tokens, { [MET]: 1_750n });
});

test("a lower bound: the quote not known leaves its vault balance out; garbage counts as nothing; the stop's fees kept out of SOL", () => {
  const back = gridBackOf({ coin: MET, quote: null, vault: { coinRaw: "x", quoteRaw: "9000000", lamports: "-5" }, orders: [] });
  assert.deepEqual(back, { sol: 0n, tokens: {} });
  assert.equal(gridSolIn({ sol: GRID_FEE_ROOM + DUST_LAMPORTS - 1n, tokens: {} }), 0n, "dust is not worth a deposit");
  assert.equal(gridSolIn({ sol: GRID_FEE_ROOM + DUST_LAMPORTS, tokens: {} }), DUST_LAMPORTS);
});

test("alongsideMany: every deposit signed with the step in one approval; the step gets back only its own, in its order", async () => {
  const asked = [];
  const sign = async (input) => {
    asked.push(input.unsignedWireBase64);
    return { ok: true, signedWireBase64: input.unsignedWireBase64.map((w) => `signed:${w}`) };
  };
  const along = alongsideMany(sign, async () => [
    { mint: MET, amount: 5n, wire: "dep-met" },
    { mint: "SOL", amount: 9n, wire: "dep-sol" },
    { mint: "SOL", amount: 0n, wire: "dep-zero" },
  ]);
  const got = await along.sign({ wallet: "w", address: "a", unsignedWireBase64: ["stop-1", "stop-2"], chain: "solana:test" });
  assert.deepEqual(asked, [["stop-1", "stop-2", "dep-met", "dep-sol"]], "one approval; an empty deposit is left out");
  assert.deepEqual(got, { ok: true, signedWireBase64: ["signed:stop-1", "signed:stop-2"] });
  assert.deepEqual(along.signed().map((d) => [d.mint, d.amount, d.signed]), [[MET, 5n, "signed:dep-met"], ["SOL", 9n, "signed:dep-sol"]]);
});

test("alongsideMany: never held up — deposits not ready in time, or a wallet that will not sign them together, leave the step alone", async () => {
  const asked = [];
  const sign = async (input) => {
    asked.push(input.unsignedWireBase64.length);
    if (input.unsignedWireBase64.length > 1) return { ok: false, reason: "no" };
    return { ok: true, signedWireBase64: input.unsignedWireBase64 };
  };
  const slow = alongsideMany(sign, () => new Promise((resolve) => setTimeout(() => resolve([{ mint: "SOL", amount: 1n, wire: "d" }]), 200)), 20);
  assert.equal((await slow.sign({ wallet: "w", address: "a", unsignedWireBase64: ["stop"], chain: "c" })).ok, true);
  assert.deepEqual(slow.signed(), []);
  const refused = alongsideMany(sign, async () => [{ mint: "SOL", amount: 1n, wire: "d" }]);
  assert.equal((await refused.sign({ wallet: "w", address: "a", unsignedWireBase64: ["stop"], chain: "c" })).ok, true);
  assert.deepEqual(refused.signed(), []);
  assert.deepEqual(asked, [1, 2, 1], "the step alone, as it always was");
  const failing = alongsideMany(sign, async () => {
    throw new Error("build");
  });
  assert.equal((await failing.sign({ wallet: "w", address: "a", unsignedWireBase64: ["stop"], chain: "c" })).ok, true);
});

test("a step's end as the flow reads it: landed, in part, not known yet, nothing went out", () => {
  assert.deepEqual(poolEndOfStop("done"), { kind: "done", signatures: [] });
  assert.deepEqual(poolEndOfStop("sent"), { kind: "partial", signatures: [] });
  assert.deepEqual(poolEndOfStop("checking"), { kind: "unknown" });
  assert.deepEqual(poolEndOfStop("none"), { kind: "stopped" });
  const done = (state) => ({ step: "done", done: { state, receivedRaw: "1", signatures: ["s"], network: "solana:devnet" } });
  assert.deepEqual(poolEndOfClaim(done("CONFIRMED")), { kind: "done", signatures: ["s"] });
  assert.deepEqual(poolEndOfClaim(done("PARTIAL")), { kind: "partial", signatures: ["s"] });
  assert.deepEqual(poolEndOfClaim(done("PENDING")), { kind: "unknown" });
  const failed = (code, stage) => ({ step: "failed", failure: { code, stage, message: "" } });
  assert.deepEqual(poolEndOfClaim(failed("LAUNCH_SUBMIT_FAILED", "send")), { kind: "stopped" }, "the first refused: nothing landed");
  assert.deepEqual(poolEndOfClaim(failed("TIMEOUT", "send")), { kind: "partial", signatures: [] }, "may have landed: the wallet is read");
  for (const code of ["LAUNCH_NOT_FOUND", "WALLET_MISMATCH", "LAUNCH_BUILD_EXPIRED", "LAUNCH_SIGNED_OTHER_BYTES"]) assert.deepEqual(poolEndOfClaim(failed(code, "send")), { kind: "stopped" }, code);
  assert.deepEqual(poolEndOfClaim(failed("LAUNCH_BUILD_USED", "send")), { kind: "partial", signatures: [] }, "already sent once: read");
  assert.deepEqual(poolEndOfClaim(failed("WALLET_REFUSED", "before")), { kind: "stopped" });
});

test("the stop and the take: the plain step whenever the private part cannot start; the engine's own steps untouched but for the signer", () => {
  const beside = read("terminal/earn/private/beside.ts");
  assert.match(beside, /if \(!ring \|\| !ask\.network \|\| ring !== ask\.network \|\| !walletSignsV1\(ask\.connection\.wallet\)\) return 'plain';/);
  assert.match(beside, /const open = openPrivateBook\(ask\.connection\.address\);\s+if \(!open\) return 'plain';/);
  assert.match(beside, /if \(wants !== true \|\| !coins\) return 'plain';/);
  assert.match(beside, /const mints = \[\.\.\.new Set\(\[\.\.\.coins, WSOL\]\)\];/, "wrapped SOL always read");
  assert.match(beside, /, ALONG_DEADLINE_MS\);\n\s+return ran/, "the wallet's first read within its deadline");
  assert.match(beside, /return ran \? 'ran' : 'plain';/);
  const grid = read("terminal/bots/grid-private.ts");
  assert.match(grid, /if \(keep \|\| GRID_AUTO_MODE === 'closed'\) return plain\(\);/);
  assert.match(grid, /if \(ran === 'plain'\) await plain\(\);/);
  assert.match(read("city/lib/bots/grid-auto.ts"), /const signed = await signAll\(connection, built\.transactions, deps\.sign\);/);
  const take = read("terminal/launch/creator-fees.ts");
  assert.match(take, /if \(ran === 'plain'\) await claimWith\(base\);/);
  assert.match(take, /runClaim\(\{ engine, signer, token, pairMint: review\.pair\.mint, network, open, onPhase \}\)/, "the engine's claim, as it is");
  // The city's window is not touched (decision 105), and no money word of the engine's is rebuilt here.
  for (const path of ["terminal/earn/private/beside.ts", "terminal/bots/grid-private.ts", "terminal/launch/creator-fees.ts", "terminal/launch/TakeFees.tsx"]) {
    const code = read(path);
    assert.doesNotMatch(code, /city\/components\/berth/, path);
    assert.doesNotMatch(code, /localStorage|sessionStorage|fetch\(/, path);
  }
  assert.doesNotMatch(read("lib/privacy/income/grid-back.ts"), /mainnet/i);
});

test("«Take» on the coin's row: one quiet button with the engine's figure; nothing to take — no button", () => {
  const row = read("terminal/launch/TakeFees.tsx");
  assert.match(row, /if \(!review \|\| !connection \|\| \(!ready && !mine\)\) return null;/);
  assert.match(row, /<Quiet size="s"/);
  assert.doesNotMatch(row, /<Action\b/, "the amber button stays the screen's one action");
  const side = read("terminal/launch/Side.tsx");
  assert.match(side, /\{coin\.kind === 'pool' \? null : <TakeFees token=\{coin\.token\} \/>\}/);
});
