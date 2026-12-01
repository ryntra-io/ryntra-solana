import assert from "node:assert/strict";
import test from "node:test";

import { stockKeeperAction } from "./stock-hours.ts";

const NOW = Date.parse("2026-11-30T16:00:00.000Z"); // open session
const OPEN_SESSION = { open: true, nextChangeAt: "2026-11-30T21:00:00.000Z" };
const SHIFT_LIMITS = {
  narrowestBps: 100,
  widestBps: 500,
  minIntervalMs: 15 * 60_000,
  maxShiftsPerDay: 6,
  maxCostPerShiftLamports: 10_000_000,
  maxCostPerDayLamports: 40_000_000,
  maxPutBackPerShift: { xRaw: "1000000000", yRaw: "100000000000" },
  maxPutBackPerDay: { xRaw: "4000000000", yRaw: "400000000000" },
};
const PULL_LIMITS = {
  ...SHIFT_LIMITS,
  maxPutBackPerShift: { xRaw: "0", yRaw: "0" },
  maxPutBackPerDay: { xRaw: "0", yRaw: "0" },
};

function openState(overrides = {}) {
  return {
    session: OPEN_SESSION,
    openSeenAt: NOW - 30 * 60_000,
    step: null,
    poolPrice: 100,
    reference: { price: 100, current: true },
    range: { centerPrice: 100, halfWidthBps: 100, lowerPrice: 99, upperPrice: 101 },
    waitingInWallet: false,
    expectedGapBps: 200,
    ...overrides,
  };
}

test("stockKeeperAction pulls liquidity before earnings when earningsHold is true and plan is leave", () => {
  const pullAction = stockKeeperAction(openState({ earningsHold: true }), PULL_LIMITS, "leave", [], NOW);
  assert.deepEqual(pullAction, { kind: "pull", reason: "earnings" });

  const shiftAction = stockKeeperAction(openState({ earningsHold: true }), SHIFT_LIMITS, "leave", [], NOW);
  assert.deepEqual(shiftAction, { kind: "pull", reason: "earnings" });
});

test("stockKeeperAction waits with earnings-hold when earningsPlan is stay or position is already out", () => {
  const stayAction = stockKeeperAction(openState({ earningsHold: true }), SHIFT_LIMITS, "leave", [], NOW, "stay");
  assert.deepEqual(stayAction, { kind: "wait", reason: "earnings-hold" });

  const alreadyOut = stockKeeperAction(openState({ earningsHold: true, range: null, waitingInWallet: true }), SHIFT_LIMITS, "leave", [], NOW);
  assert.deepEqual(alreadyOut, { kind: "wait", reason: "earnings-hold" });
});

test("stockKeeperAction preserves existing behavior when earningsHold is omitted or false", () => {
  const normal = stockKeeperAction(openState(), PULL_LIMITS, "leave", [], NOW);
  assert.deepEqual(normal, { kind: "wait", reason: "in-shape" });

  const explicitFalse = stockKeeperAction(openState({ earningsHold: false }), PULL_LIMITS, "leave", [], NOW);
  assert.deepEqual(explicitFalse, { kind: "wait", reason: "in-shape" });
});
