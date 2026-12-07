import assert from "node:assert/strict";
import test from "node:test";

import { createProStoreBackoff, poolSlow, PRO_STORE_REST_STEPS_MS } from "./backoff.ts";

test("concurrent failures during an active rest window do not double-escalate consecutiveFails", () => {
  const backoff = createProStoreBackoff();
  const t0 = 1_000_000;

  const first = backoff.recordFailure(t0);
  assert.equal(first.escalated, true);
  assert.equal(first.consecutiveFails, 1);
  assert.equal(first.restUntil, t0 + PRO_STORE_REST_STEPS_MS[0]);

  for (let i = 1; i <= 5; i += 1) {
    const dup = backoff.recordFailure(t0 + i * 200);
    assert.equal(dup.escalated, false);
    assert.equal(dup.consecutiveFails, 1);
    assert.equal(dup.restUntil, t0 + PRO_STORE_REST_STEPS_MS[0]);
  }
  assert.equal(backoff.isResting(t0 + PRO_STORE_REST_STEPS_MS[0] - 1), true);
  assert.equal(backoff.isResting(t0 + PRO_STORE_REST_STEPS_MS[0]), false);
});

test("sequential failures after cooldown escalate 30s -> 2m -> 5m and cap consecutiveFails", () => {
  const backoff = createProStoreBackoff();
  let t = 5_000_000;

  const s1 = backoff.recordFailure(t);
  assert.equal(s1.consecutiveFails, 1);
  assert.equal(s1.restUntil - t, 30_000);

  t = s1.restUntil;
  const s2 = backoff.recordFailure(t);
  assert.equal(s2.consecutiveFails, 2);
  assert.equal(s2.restUntil - t, 120_000);

  t = s2.restUntil;
  const s3 = backoff.recordFailure(t);
  assert.equal(s3.consecutiveFails, 3);
  assert.equal(s3.restUntil - t, 300_000);

  // Additional failures stay bounded at 300s and consecutiveFails === steps.length.
  t = s3.restUntil;
  const s4 = backoff.recordFailure(t);
  assert.equal(s4.consecutiveFails, 3);
  assert.equal(s4.restUntil - t, 300_000);
});

test("healthy read resets backoff after rest expires, while a stale pre-failure success does not", () => {
  const backoff = createProStoreBackoff();
  const t0 = 2_000_000;

  const s1 = backoff.recordFailure(t0);
  assert.equal(s1.consecutiveFails, 1);

  // A concurrent request that started before the failure must not prematurely clear the fresh cooldown.
  assert.equal(backoff.recordSuccess(t0 - 100), false);
  assert.equal(backoff.isResting(t0 + 1_000), true);
  assert.equal(backoff.snapshot().consecutiveFails, 1);

  // Once cooldown expires, a healthy read started at or after restUntil clears consecutiveFails back to 0.
  const recoveredAt = s1.restUntil;
  assert.equal(backoff.recordSuccess(recoveredAt), true);
  assert.deepEqual(backoff.snapshot(), { consecutiveFails: 0, restUntil: 0 });

  // A much later failure starts cleanly at 30s again rather than jumping straight to 2m/5m.
  const later = backoff.recordFailure(recoveredAt + 600_000);
  assert.equal(later.consecutiveFails, 1);
  assert.equal(later.restUntil - (recoveredAt + 600_000), 30_000);
});

test("reset clears backoff state when switching store target", () => {
  const backoff = createProStoreBackoff();
  backoff.recordFailure(10_000);
  backoff.recordFailure(40_000);
  assert.equal(backoff.snapshot().consecutiveFails, 2);

  backoff.reset();
  assert.deepEqual(backoff.snapshot(), { consecutiveFails: 0, restUntil: 0 });
  assert.equal(backoff.isResting(40_001), false);
});

test("one pool's day or the broom past its time does not rest the store; the store away does", () => {
  assert.equal(poolSlow({ ran: true, failed: "pro_pool_day:timeout" }), true);
  assert.equal(poolSlow({ ran: true, failed: "pro_pool_purge:timeout" }), true);
  assert.equal(poolSlow({ ran: true, failed: "pro_pool_day:wait" }), true);
  assert.equal(poolSlow({ ran: false, failed: "pro_pool_day:timeout" }), false, "a step that did not run is the store's trouble");
  assert.equal(poolSlow({ ran: true, failed: "pro_pool_txs_put:timeout" }), false, "a write past its time is the store's trouble");
  assert.equal(poolSlow({ ran: true, failed: "pro_pool_txs_unread:wait" }), false);
  assert.equal(poolSlow({ ran: true }), false);
});
