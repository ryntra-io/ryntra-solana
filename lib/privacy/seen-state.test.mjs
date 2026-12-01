import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { balanceSeen, blurredCoins } from "./seen-state.ts";
import { useSeenNow } from "./seen-now.ts";

/* No line says «your balance is hidden» to a person whose balance anyone counts — deposits and withdrawals are
   public and tied to the wallet; only a transfer inside the ring carries an amount nobody reads. */

const SOL = "11111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const record = (kind, direction, asset = SOL, over = {}) => ({ id: { signature: "sig", slot: 1n, index: 0n }, kind, direction, status: "confirmed", asset, amount: 1n, ...over });

test("a balance that was only hidden and returned is counted by anyone", () => {
  const history = [record("deposit", "inbound"), record("deposit", "inbound"), record("publicWithdrawal", "outbound")];
  assert.equal(balanceSeen(history), "counted");
  assert.equal(balanceSeen(history, [SOL]), "counted");
  assert.deepEqual([...blurredCoins(history)], []);
});

test("a private transfer in or out blurs the coin it moved", () => {
  assert.equal(balanceSeen([record("deposit", "inbound"), record("privateTransfer", "inbound")]), "blurred");
  assert.equal(balanceSeen([record("deposit", "inbound"), record("privateTransfer", "outbound")]), "blurred");
  assert.deepEqual([...blurredCoins([record("privateTransfer", "outbound", USDC)])], [USDC]);
});

test("moving one's own money between its parts tells nobody anything new: a split or a merge never blurs", () => {
  const history = [record("deposit", "inbound"), record("split", "selfTransfer"), record("merge", "selfTransfer"), record("privateTransfer", "selfTransfer")];
  assert.equal(balanceSeen(history), "counted");
});

test("the safe side: nothing read, nothing held or nothing that reads as a record says «counted»", () => {
  for (const nothing of [null, undefined, [], "history", [null, 3, "x", {}]]) assert.equal(balanceSeen(nothing), "counted", JSON.stringify(nothing));
  assert.equal(balanceSeen([record("privateTransfer", "inbound")], []), "counted", "nothing held: nothing to call hidden");
  assert.equal(balanceSeen([record("privateTransfer", "inbound", SOL, { status: "pending" })]), "counted", "a transfer not confirmed yet blurs nothing");
  assert.equal(balanceSeen([record("privateTransfer", "inbound", null)]), "counted", "a record without a coin is not read");
});

test("one coin still counted keeps the whole line at «counted»", () => {
  const history = [record("deposit", "inbound", SOL), record("privateTransfer", "inbound", SOL), record("deposit", "inbound", USDC)];
  assert.equal(balanceSeen(history, [SOL, USDC]), "counted", "USDC went in and never moved privately");
  assert.equal(balanceSeen(history), "counted", "the same without the balance handed in");
  assert.equal(balanceSeen(history, [SOL]), "blurred", "USDC is gone: what is held has all moved privately");
  assert.equal(balanceSeen([...history, record("privateTransfer", "outbound", USDC)], [SOL, USDC]), "blurred");
});

test("the mirror starts on the safe side and the private balance writes it after every read", () => {
  assert.equal(useSeenNow.getState().balance, "counted");
  const store = readFileSync(new URL("./usePrivate.ts", import.meta.url), "utf8");
  assert.match(store, /usePrivate\.subscribe\(/, "one place writes the mirror");
  assert.match(store, /useSeenNow\.setState\(\{ balance: /);
  assert.match(store, /balanceSeen\(/);
});
