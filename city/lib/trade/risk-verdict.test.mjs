/**
 * The price no longer waits for the risk verdict; the wallet still does. An order that came without the
 * verdict over the trade is neither offered for signing nor signed on a press — whatever its other checks read. An
 * order with a verdict, any of its four words, is the person's to decide on, as before.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import * as flow from "./flow.ts";
import { memoryAttempts, ORDER, scriptedEngine, signingWallet, signWire, T0, TAKER, testClock, USDT, WSOL } from "./test-fixtures.mjs";

const { confirmTrade, prepareOrder } = flow;
const INTENT = { side: "buy", inputMint: WSOL, outputMint: USDT, amountRaw: "10000000", taker: TAKER };

function setup(script) {
  const scripted = scriptedEngine(script);
  const attempts = memoryAttempts();
  const clock = testClock(T0 + 1_000);
  const signer = signingWallet(signWire);
  const walletDeadline = () => ({ done: new Promise(() => {}), cancel: () => {} });
  const deps = { engine: scripted.engine, sign: signer.sign, attempts: attempts.store, now: clock.now, sleep: clock.sleep, walletDeadline };
  return { ...scripted, signer, deps };
}

function withoutVerdict(change = (order) => delete order.risk) {
  const order = structuredClone(ORDER);
  change(order);
  return order;
}

test("the recorded order carries its verdict over the trade", () => {
  assert.equal(flow.riskVerdictOf(ORDER), ORDER.risk.verdict);
  assert.ok(["BLOCKED", "INCOMPLETE", "REVIEW_REQUIRED", "NO_KNOWN_BLOCKER"].includes(ORDER.risk.verdict));
});

for (const [what, change] of [
  ["no risk at all", (order) => delete order.risk],
  ["a risk of null", (order) => (order.risk = null)],
  ["a verdict in no known word", (order) => (order.risk = { ...order.risk, verdict: "SAFE" })],
  ["a verdict over no findings", (order) => (order.risk = { ...order.risk, findings: [] })],
]) {
  test(`an order with ${what} is not built for the wallet`, async () => {
    const { deps } = setup({ order: [{ status: 200, body: withoutVerdict(change) }] });
    const prepared = await prepareOrder(INTENT, deps);
    assert.equal(prepared.kind, "refused");
    assert.equal(prepared.refusal.code, "RISK_VERDICT_MISSING");
  });
}

test("an order on screen without its verdict never reaches the wallet on a press", async () => {
  const { deps, signer, routes } = setup({ execute: [] });
  const outcome = await confirmTrade({ intent: INTENT, order: withoutVerdict(), receivedAt: T0 + 1_000 }, deps);
  assert.equal(outcome.kind, "refused");
  assert.equal(outcome.refusal.code, "RISK_VERDICT_MISSING");
  assert.deepEqual(signer.shown, [], "the wallet was never shown the bytes");
  assert.equal(routes("execute").length, 0, "nothing was sent");
});

test("an order with its verdict — here INCOMPLETE, the gateway silent — is offered for the person to decide", async () => {
  assert.equal(ORDER.risk.verdict, "INCOMPLETE");
  const { deps } = setup({ order: [{ status: 200, body: ORDER }] });
  const prepared = await prepareOrder(INTENT, deps);
  assert.equal(prepared.kind, "ready");
});
