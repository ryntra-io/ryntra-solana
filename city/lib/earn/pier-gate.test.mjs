import { test } from "node:test";
import assert from "node:assert/strict";

import { admitPierAdd, admitPierExit, checkPierAdd, isCityPair, isPair, isSolPair, pierMode, pierStates, pierStopped, withinCeiling } from "./pier-gate.ts";

const OWNER = "4EeXyPQ1u3bWMZ3C3BaG2Tn9z8W1E6uN9rT5aS8dPGWw";
const OTHER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const on = { status: "on" };
const later = { status: "later" };
const engineOpen = { add: on, remove: on, claim: on, maxDepositUsd: null };

test("the Harbor's switch is open until `closed` — a missing variable means open; the canary is retired", () => {
  assert.equal(pierMode(undefined), "open", "a missing variable means open");
  assert.equal(pierMode(""), "open");
  assert.equal(pierMode("yes"), "open");
  assert.equal(pierMode(" Canary "), "open", "«only the owner's wallet» is no state a function is left in");
  assert.equal(pierMode("OPEN"), "open");
  assert.equal(pierMode("closed"), "closed");
  assert.equal(pierMode(" CLOSED "), "closed");
});

test("open admits every wallet, with no sum of Ryntra's; DLMM and DAMM v2 both take an add", () => {
  for (const env of [{}, { NEXT_PUBLIC_RYNTRA_CITY_HARBOR: "open" }, { NEXT_PUBLIC_RYNTRA_CITY_HARBOR: "canary" }]) {
    assert.deepEqual(admitPierAdd(OTHER, "meteora-dlmm", env), { ok: true, mode: "open" });
    assert.deepEqual(admitPierAdd(null, "meteora-dlmm", env), { ok: true, mode: "open" });
    assert.deepEqual(admitPierAdd(OTHER, "meteora-damm2", env), { ok: true, mode: "open" }, "DAMM v2 adds, not only shows");
    assert.equal(admitPierExit(OTHER, env), true);
  }
  assert.deepEqual(admitPierAdd(OTHER, "__proto__", {}), { ok: false, code: "PIER_VENUE" });
  const closed = { NEXT_PUBLIC_RYNTRA_CITY_HARBOR: "closed" };
  assert.deepEqual(admitPierAdd(OWNER, "meteora-dlmm", closed), { ok: false, code: "PIER_CLOSED" });
  assert.equal(admitPierExit(OWNER, closed), false);
});

test("the stop holds new money at once and never holds anyone's money in", () => {
  assert.equal(pierStopped({}), false);
  assert.equal(pierStopped({ RYNTRA_CITY_HARBOR_STOP: "0" }), false);
  assert.equal(pierStopped({ RYNTRA_CITY_HARBOR_STOP: "off" }), false);
  assert.equal(pierStopped({ RYNTRA_CITY_HARBOR_STOP: "1" }), true);
  const stopped = { RYNTRA_CITY_HARBOR_STOP: "stop" };
  assert.deepEqual(admitPierAdd(OTHER, "meteora-dlmm", stopped), { ok: false, code: "PIER_STOPPED" });
  assert.deepEqual(admitPierAdd(OTHER, "meteora-damm2", stopped), { ok: false, code: "PIER_STOPPED" });
  assert.equal(admitPierExit(OTHER, stopped), true);
});

test("a deposit without a price is never within the ceiling", () => {
  assert.equal(withinCeiling(4.99, 5), true);
  assert.equal(withinCeiling(5.01, 5), false);
  assert.equal(withinCeiling(null, 5), false);
  assert.equal(withinCeiling(0, 5), false);
  assert.equal(withinCeiling(Number.NaN, 5), false);
  assert.equal(withinCeiling(1_000_000, null), true, "no sum of Ryntra's");
  assert.equal(withinCeiling(null, null), false, "still priced");
});

test("the window's states join the city's word with the engine's: both on, the engine's own bound only", () => {
  const open = { NEXT_PUBLIC_RYNTRA_CITY_HARBOR: "open" };
  assert.deepEqual(pierStates(OTHER, open, engineOpen), { add: "on", exit: "on", ceilingUsd: null, stopped: false });
  assert.deepEqual(pierStates(OTHER, open, { ...engineOpen, maxDepositUsd: 5 }), { add: "on", exit: "on", ceilingUsd: 5, stopped: false });
  assert.deepEqual(pierStates(OTHER, open, { add: later, remove: later, claim: later, maxDepositUsd: null }), { add: "off", exit: "off", ceilingUsd: null, stopped: false });
  assert.deepEqual(pierStates(OTHER, {}, engineOpen), { add: "on", exit: "on", ceilingUsd: null, stopped: false }, "a missing variable means open");
  assert.deepEqual(pierStates(OTHER, { NEXT_PUBLIC_RYNTRA_CITY_HARBOR: "closed" }, engineOpen), { add: "off", exit: "off", ceilingUsd: null, stopped: false });
  assert.deepEqual(pierStates(OTHER, { ...open, RYNTRA_CITY_HARBOR_STOP: "1" }, engineOpen), { add: "off", exit: "on", ceilingUsd: null, stopped: true });
});

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const HYPE = "HYPEhypehypehypehypehypehypehypehypehypehype";

test("a pier builds on SOL against any other coin; the city's own list stays SOL against USDC or an LST", () => {
  assert.equal(isSolPair(SOL, USDC), true);
  assert.equal(isSolPair(JITOSOL, SOL), true);
  assert.equal(isSolPair(SOL, HYPE), true, "any coin the protocol takes");
  assert.equal(isSolPair(HYPE, SOL), true);
  assert.equal(isSolPair(USDC, JITOSOL), false, "no SOL side: a deposit from SOL alone has nothing to stand on");
  assert.equal(isSolPair(SOL, SOL), false);
  assert.equal(isCityPair(SOL, USDC), true);
  assert.equal(isCityPair(JITOSOL, SOL), true);
  assert.equal(isCityPair(SOL, HYPE), false, "the city's list keeps its own pairs");
  /* An add of a pool's own two coins needs no SOL. */
  assert.equal(isPair(USDC, JITOSOL), true);
  assert.equal(isPair(HYPE, USDC), true);
  assert.equal(isPair(USDC, USDC), false);
  assert.equal(isPair("", USDC), false);
});

test("an add is held to its ceiling by the most it can put in, at the venue's prices", () => {
  const pool = { x: { mint: SOL, decimals: 9, priceUsd: 180 }, y: { mint: USDC, decimals: 6, priceUsd: 1 } };
  // 0.01 SOL + 1.8 USDC = $3.60.
  assert.deepEqual(checkPierAdd({ amountX: "10000000", amountY: "1800000" }, pool, 5), { ok: true, usd: 3.6 });
  assert.deepEqual(checkPierAdd({ amountX: "100000000", amountY: "18000000" }, pool, 5), { ok: false, code: "PIER_CEILING" });
  assert.deepEqual(checkPierAdd({ amountX: "10000000", amountY: "1800000" }, { ...pool, y: { ...pool.y, priceUsd: null } }, 5), { ok: false, code: "PIER_UNPRICED" }, "a bound of the engine's needs a price to hold");
  /* No bound, no dollars asked — a coin the venue does not price goes in all the same. */
  assert.deepEqual(checkPierAdd({ amountX: "10000000", amountY: "1800000" }, { ...pool, y: { ...pool.y, priceUsd: null } }), { ok: true, usd: null });
  assert.deepEqual(checkPierAdd({ amountX: "10000000", amountY: "0" }, { ...pool, y: { mint: HYPE, decimals: null, priceUsd: null } }), { ok: true, usd: null }, "decimals not read: no bound needs them");
  assert.deepEqual(checkPierAdd({ amountX: "1", amountY: "1" }, { ...pool, y: { mint: HYPE, decimals: 6, priceUsd: 30 } }, 5), { ok: true, usd: 0.00003018 }, "SOL against any coin: priced, it goes in");
  /* A pool without SOL takes an add of its own two coins (USDC · HYPE, JitoSOL · USDC). */
  assert.deepEqual(checkPierAdd({ amountX: "1000000", amountY: "0" }, { x: { mint: USDC, decimals: 6, priceUsd: 1 }, y: { mint: HYPE, decimals: 6, priceUsd: 30 } }), { ok: true, usd: 1 });
  assert.deepEqual(checkPierAdd({ amountX: "1", amountY: "1" }, { x: { mint: USDC, decimals: 6, priceUsd: 1 }, y: { mint: USDC, decimals: 6, priceUsd: 1 } }), { ok: false, code: "PIER_PAIR" }, "one coin twice is no pair");
  assert.deepEqual(checkPierAdd({ amountX: "1", amountY: "1" }, null, 5), { ok: false, code: "PIER_PAIR" });
  // No sum of Ryntra's: without a bound of the engine's, a large add is the person's.
  assert.deepEqual(checkPierAdd({ amountX: "100000000000", amountY: "18000000000" }, pool), { ok: true, usd: 36_000 });
});
