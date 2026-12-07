// Run from repo root: node --test lib/predictions/calls/view.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { Keypair } from "@solana/web3.js";

import { USDC_MINT } from "../pm-amm/constants.ts";
import { callFor } from "./engine.ts";
import { callRecord } from "./record.server.ts";
import { templateWords } from "./words.ts";
import { callsScore, callView, fundBack, hitOf, outcomeOf } from "./view.ts";

const M = Keypair.generate().publicKey.toBase58();
const J = Keypair.generate().publicKey.toBase58();
const NOW = Date.UTC(2026, 11, 8, 8, 30) / 1000;

function call(over = {}, market = {}) {
  const plan = callFor({ symbol: "SOL", price: 71.86, volatilityDay: 0.045, move24h: 0, fundingAnnualPercent: 0, levels: [], volume24hUsd: 1, aroundTheClock: true, candidate: true, ...market }, NOW);
  return { ...callRecord({ n: 3, cluster: "mainnet", now: NOW, plan, words: templateWords(plan), markets: M, judge: J, vaultId: 99n }), ...over };
}
const vault = (over = {}) => ({
  address: "v",
  authority: M,
  resolver: J,
  vaultId: 99n,
  collateralMint: USDC_MINT,
  name: "x",
  commitEndTs: NOW + 3600,
  marketEndTs: NOW + 7200,
  yesTotal: 20_000_000n,
  noTotal: 20_000_000n,
  commitCount: 2,
  minTotal: 2_000_000n,
  lpBps: 5000,
  effectiveLpBps: 5000,
  allowlist: [],
  launched: false,
  priceBps: 0,
  market: null,
  winningSide: 0,
  settled: false,
  payoutPool: 0n,
  claimedStake: 0n,
  paidOut: 0n,
  refunding: false,
  voidGraceSecs: 7200,
  voided: false,
  bump: 255,
  ...over,
});

test("outcome: the chain's word first; a call whose pari never started — the judge's read of its rule", () => {
  const c = call();
  assert.equal(outcomeOf(c, null), "pending");
  assert.equal(outcomeOf(c, { vault: vault({ voided: true }), market: null }), "void");
  assert.equal(outcomeOf(c, { vault: vault({ launched: true, settled: true, winningSide: 1 }), market: null }), "yes");
  assert.equal(outcomeOf(c, { vault: vault({ launched: true }), market: { resolved: true, winningSide: 2, endTs: 0 } }), "no");
  assert.equal(outcomeOf(c, { vault: vault({ launched: true }), market: { resolved: false, winningSide: 0, endTs: 0 } }), "pending");
  const stuck = { vault: vault({ refunding: true }), market: null };
  assert.equal(outcomeOf({ ...c, verdict: { kind: "result", side: "no", price: "70", check: "70.1" } }, stuck), "no");
  assert.equal(outcomeOf({ ...c, verdict: { kind: "none", reason: "SIDES_DIFFER", price: "75", check: "74.9" } }, stuck), "void");
  assert.equal(outcomeOf({ ...c, verdict: { kind: "wait", reason: "TOO_EARLY" } }, stuck), "pending");
});

test("hit: the chance on the side that won; exactly half is on neither; no hit without a side", () => {
  assert.equal(hitOf(6200, "yes"), true);
  assert.equal(hitOf(6200, "no"), false);
  assert.equal(hitOf(3800, "no"), true);
  assert.equal(hitOf(5000, "yes"), null);
  assert.equal(hitOf(6200, "void"), null);
  assert.equal(hitOf(6200, "pending"), null);
});

test("the view: an opening not on chain yet reads as «opening» with its own times; the totals come from the chain", () => {
  const c = call();
  const opening = callView(c, null, NOW);
  assert.equal(opening.state, "opening");
  assert.equal(opening.commitEndTs, NOW + c.commitSeconds);
  assert.equal(opening.marketEndTs, NOW + c.commitSeconds + c.marketSeconds);
  assert.deepEqual(opening.totals, { yes: "0", no: "0" });
  const live = callView(c, { vault: vault({ yesTotal: 25_000_000n }), market: null }, NOW);
  assert.equal(live.state, "collecting");
  assert.equal(live.totals.yes, "25000000");
  assert.equal(live.title.uk.length > 0 && live.title.en.length > 0, true);
});

test("the fund's money: back only once settled, voided or stuck; a stuck pari gives back the whole stake", () => {
  const c = call({ stakes: { yes: "20000000", no: "20000000" } });
  assert.equal(fundBack(c, null, NOW), null);
  assert.equal(fundBack(c, { vault: vault({ launched: true }), market: null }, NOW), null);
  assert.equal(fundBack(c, { vault: vault({ refunding: true }), market: null }, NOW), 40_000_000n);
  const settled = (over) => ({ vault: vault({ launched: true, settled: true, winningSide: 2, yesTotal: 20_000_000n, noTotal: 25_000_000n, payoutPool: 45_000_000n, ...over }), market: null });
  const share = (45_000_000n * 20_000_000n) / 25_000_000n;
  assert.equal(fundBack(c, settled({}), NOW), share, "before any claim");
  assert.equal(fundBack(c, settled({ claimedStake: 20_000_000n, paidOut: share }), NOW), share, "after the fund's own claim — the same figure");
  assert.equal(fundBack(c, settled({ claimedStake: 25_000_000n, paidOut: 45_000_000n }), NOW), share, "after every claim — the same figure");
  const voided = { vault: vault({ launched: true, voided: true, settled: true, payoutPool: 44_999_999n, yesTotal: 20_000_000n, noTotal: 25_000_000n }), market: null };
  assert.equal(fundBack(c, voided, NOW), (44_999_999n * 40_000_000n) / 45_000_000n, "voided: pro rata to the whole stake");
});

test("the score: hits, misses, voids, Brier over the decided, and the fund's staked against what came back", () => {
  const stuck = { vault: vault({ refunding: true }), market: null };
  const rows = [
    { call: { ...call({ chanceBps: 7000 }), verdict: { kind: "result", side: "yes" } }, chain: stuck },
    { call: { ...call({ chanceBps: 7000 }), verdict: { kind: "result", side: "no" } }, chain: stuck },
    { call: { ...call({ chanceBps: 4000 }), verdict: { kind: "none", reason: "GAP" } }, chain: stuck },
    { call: call(), chain: null },
  ];
  const score = callsScore(rows, NOW);
  assert.equal(score.calls, 4);
  assert.equal(score.decided, 2);
  assert.equal(score.hits, 1);
  assert.equal(score.misses, 1);
  assert.equal(score.voided, 1);
  assert.equal(score.brier, Math.round((((0.7 - 1) ** 2 + 0.7 ** 2) / 2) * 10_000) / 10_000);
  assert.equal(score.fund.settled, 3);
  assert.equal(score.fund.pnl, "0");
  assert.equal(callsScore([], NOW).brier, null);
});
