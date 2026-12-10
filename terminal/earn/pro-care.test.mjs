import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { PRO_STOPS } from "../../city/lib/earn/pro.ts";
import { CARE_RIGHTS } from "../../lib/earn-pro/venue.server.ts";
import { PRO_CARE_STOP_IDS, proCareEligible, proCaredHere, proCareStopOf } from "./pro-care-ticket.ts";
import { EARN } from "./words.ts";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const UNKNOWN = "METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL";

const pierOf = (otherMint, otherSymbol = "USDC") => ({
  address: "Pier1111111111111111111111111111111111111111",
  x: { mint: SOL, symbol: "SOL", decimals: 9 },
  y: { mint: otherMint, symbol: otherSymbol, decimals: 6 },
  solIsX: true,
  price: 150,
  feeBps: 4,
  tickSpacing: 1,
  tickId: 0,
  depthLamports: null,
  rewards: [],
  takesDeposits: true,
});

test("DLMM Pro care stops match the engine's stop percentages", () => {
  assert.deepEqual(PRO_CARE_STOP_IDS.map(proCareStopOf), [...PRO_STOPS]);
});

test("DLMM Pro care is strictly read/collect/exit to owner — never delegate rebalance or addLiquidity", () => {
  assert.deepEqual([...CARE_RIGHTS], ["claimFee", "claimReward", "removeLiquidity"]);
  assert.equal(CARE_RIGHTS.includes("addLiquidity"), false);
  assert.equal(CARE_RIGHTS.includes("updateRange"), false);
});

test("DLMM Pro care eligibility requires server care open and a known coin on mainnet (or devnet)", () => {
  assert.equal(proCareEligible(pierOf(USDC), "mainnet", true), true);
  assert.equal(proCareEligible(pierOf(USDC), "mainnet", false), false);
  assert.equal(proCareEligible(pierOf(UNKNOWN, "MET"), "mainnet", true), true, "any coin the protocol takes");
  assert.equal(proCareEligible({ ...pierOf(UNKNOWN, "ANT"), stock: { issuer: "Sunrise" } }, "mainnet", true), false, "a stock's pool: its market closes");
  assert.equal(proCareEligible(pierOf(UNKNOWN, "TEST"), "devnet", true), true);
  assert.equal(proCareEligible(pierOf(UNKNOWN, "TEST"), "devnet", false), false);
});

test("proCaredHere returns only active, non-empty, cared positions in the current pool", () => {
  const boats = [
    { nftMint: "A", pool: "P1", empty: false, cared: true },
    { nftMint: "B", pool: "P1", empty: true, cared: true },
    { nftMint: "C", pool: "P1", empty: false, cared: false },
    { nftMint: "D", pool: "P2", empty: false, cared: true },
  ];
  assert.deepEqual(proCaredHere(boats, "P1").map((b) => b.nftMint), ["A"]);
  assert.deepEqual(proCaredHere(null, "P1"), []);
});

test("ProTicket wires the agent-care toggle cleanly with symmetric EN/UK copy and no delegate rebalance claim", () => {
  const source = readFileSync(new URL("./ProTicket.tsx", import.meta.url), "utf8");
  assert.match(source, /SwitchRow/);
  assert.match(source, /data-earn-care="pro"/);
  assert.match(source, /proCareEligible/);
  assert.match(source, /kind: 'care_on'/);
  assert.match(source, /kind: 'care_off'/);
  assert.doesNotMatch(source, /data-pro/);
  for (const key of ["proCareLine", "proCareHow", "proCareText1", "proCareText2", "proCareText3", "proCareNext", "proCareActivate", "proCareOffAction", "doneCareOn", "doneCareOnLine", "doneCareOff", "doneCareOffLine"]) {
    assert.equal(typeof EARN.en[key], "string", `en.${key}`);
    assert.equal(typeof EARN.uk[key], "string", `uk.${key}`);
  }
  assert.equal(typeof EARN.en.proCareStopPrice("100 USDC"), "string");
  assert.equal(typeof EARN.uk.proCareStopPrice("100 USDC"), "string");
});
