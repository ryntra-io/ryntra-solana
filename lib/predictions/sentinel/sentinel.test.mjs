// Run from repo root: node --test lib/predictions/sentinel/sentinel.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { Keypair, VersionedTransaction } from "@solana/web3.js";

import { budgetFor, seal } from "../pm-amm/build.ts";
import { USDC_MINT } from "../pm-amm/constants.ts";
import { betVaultAddress } from "../pm-amm/bet/vault.ts";
import { gradResultMemo, graduatedRule, priceRule, resultMemo, ruleName } from "../rule/rule.ts";
import { callFor } from "../calls/engine.ts";
import { callRecord } from "../calls/record.server.ts";
import { templateWords } from "../calls/words.ts";
import { judgeJudge, judgeMarkets, NO_COST, DAY_CEILINGS } from "../signer/bounds.ts";
import { memoryLedger, pariSigner } from "../signer/signer.server.ts";
import { pariMessageView } from "../signer/view.ts";
import { createMemoryGuardStore } from "../../guard/store.ts";
import { memoIx } from "../pm-amm/ix.ts";
import { resolveBetVaultIx } from "../pm-amm/bet/ix.ts";
import { readCall, writeCall } from "../calls/record.server.ts";
import { coreDigest } from "./panel.server.ts";
import { noteLanded, resultIn } from "./run.server.ts";
import { planRound } from "./plan.ts";
import { openCallIxs, stepIxs } from "./steps.ts";

const M = Keypair.generate().publicKey.toBase58();
const J = Keypair.generate().publicKey.toBase58();
const P = Keypair.generate().publicKey.toBase58();
const Q = Keypair.generate().publicKey.toBase58();
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW = Date.UTC(2026, 11, 8, 8, 30) / 1000;
const at = Date.UTC(2026, 11, 8, 22, 0) / 1000;
const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.0", at });
const RENT = 35_682_160n;

let id = 1n;
function vault(over = {}) {
  const vaultId = (id += 1n);
  return {
    address: betVaultAddress(vaultId),
    authority: P,
    resolver: J,
    vaultId,
    collateralMint: USDC_MINT,
    name: ruleName(rule),
    commitEndTs: NOW + 3600,
    marketEndTs: at - 180,
    yesTotal: 5_000_000n,
    noTotal: 5_000_000n,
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
  };
}
const wv = (v, over = {}) => ({ vault: v, market: null, rule, n: null, launchRent: null, launch: null, fundPosition: false, rentBack: false, ...over });
const world = (vaults, over = {}) => ({ now: NOW, markets: M, judge: J, vaults, todayCall: "opened", ...over });
const kinds = (steps) => steps.map((s) => s.kind);

test("rent back when the pari never starts: all of it, to the wallet that put it aside — and first in the round", () => {
  const dead = vault({ commitEndTs: NOW - 60, yesTotal: 1_000_000n, noTotal: 0n });
  const steps = planRound(world([wv(vault({ authority: M, commitEndTs: NOW - 60 }), { fundPosition: false }), wv(dead, { launchRent: { paidBy: P, lamports: RENT } })], { todayCall: "none" }));
  assert.equal(steps[0].kind, "rent-back");
  assert.equal(steps[0].to, P);
  assert.equal(steps[0].lamports, RENT.toString());
  assert.equal(steps.at(-1).kind, "open-call");
});

test("rent back when the person launched it themselves: all of it; when the judge did: what is left; never twice", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const live = vault({ launched: true, market, commitEndTs: NOW - 60 });
  const byPerson = planRound(world([wv(live, { market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT }, launch: { by: P, spentLamports: 35_400_000n } })]));
  assert.deepEqual([byPerson[0].kind, byPerson[0].lamports], ["rent-back", RENT.toString()]);
  const byJudge = planRound(world([wv(live, { market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT }, launch: { by: J, spentLamports: 35_382_160n } })]));
  assert.deepEqual([byJudge[0].kind, byJudge[0].lamports], ["rent-back", "300000"]);
  assert.equal(planRound(world([wv(live, { market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT }, launch: { by: P, spentLamports: 1n }, rentBack: true })])).length, 0);
});

test("the rent's return is a transaction the judge's bounds sign: the memo naming the pari and one transfer to its payer", () => {
  const dead = vault({ commitEndTs: NOW - 60, yesTotal: 1_000_000n, noTotal: 0n });
  const [step] = planRound(world([wv(dead, { launchRent: { paidBy: P, lamports: RENT } })]));
  const bytes = seal(J, BLOCKHASH, budgetFor(10_000), stepIxs(step, { self: J, vault: dead }));
  const view = pariMessageView(VersionedTransaction.deserialize(bytes).message.serialize());
  const facts = { self: J, judge: J, vaults: new Map([[dead.address, { vault: dead, launchRent: { paidBy: P, lamports: RENT }, launch: null, rentBack: null, rentOnChain: false }]]), spent: NO_COST, ceilings: DAY_CEILINGS.judge, now: NOW };
  assert.equal(judgeJudge(view, facts).refusal, null);
});

test("a person's pari is launched by the judge only with its rent put aside; a call is launched by the markets key", () => {
  const ready = vault({ commitEndTs: NOW - 60 });
  assert.deepEqual(kinds(planRound(world([wv(ready, { launchRent: { paidBy: P, lamports: RENT } })]))), ["launch-pari"]);
  assert.deepEqual(kinds(planRound(world([wv(ready)]))), []);
  assert.deepEqual(kinds(planRound(world([wv(vault({ authority: M, commitEndTs: NOW - 60 }))]))), ["launch-call"]);
});

test("the fund's own way out of its calls: refund, claim (settling first), void and claim", () => {
  const market = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(kinds(planRound(world([wv(vault({ authority: M, refunding: true }), { fundPosition: true })]))), ["refund-call"]);
  assert.deepEqual(kinds(planRound(world([wv(vault({ authority: M, launched: true, market }), { fundPosition: true, market: { resolved: true, endTs: at - 180 } })]))), ["claim-call"]);
  const late = { ...world([wv(vault({ authority: M, launched: true, market }), { fundPosition: true, market: { resolved: false, endTs: at - 180 } })]), now: at + 7200 };
  assert.deepEqual(kinds(planRound(late)), ["void-call"]);
});

test("the result: only after the rule's minute, only before the grace runs out, only of a pari the judge reads", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const live = vault({ launched: true, market, commitEndTs: NOW - 60 });
  const w = (now, over = {}) => ({ ...world([wv(live, { market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT }, ...over })]), now });
  assert.deepEqual(kinds(planRound(w(at + 30))), []);
  assert.deepEqual(kinds(planRound(w(at + 90))), ["resolve"]);
  assert.deepEqual(kinds(planRound(w(at + 90, { rule: null }))), []);
  assert.deepEqual(kinds(planRound(w(at + 7200))), ["void"]);
});

test("a judge's «no result» is final: the result is never asked again, and the pari waits for its void", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const live = vault({ launched: true, market, commitEndTs: NOW - 60 });
  const w = (now) => ({ ...world([wv(live, { market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT }, noResult: true })]), now });
  assert.deepEqual(kinds(planRound(w(at + 90))), []);
  assert.deepEqual(kinds(planRound(w(at + 7200))), ["void"]);
});

test("the judge serves only paris with their rent put aside: no result, settlement, void or launch for any other person's pari", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const live = vault({ launched: true, market, commitEndTs: NOW - 60 });
  const w = (now, over = {}) => ({ ...world([wv(live, { market: { resolved: false, endTs: at - 180 }, ...over })]), now });
  assert.deepEqual(kinds(planRound(w(at + 90))), []);
  assert.deepEqual(kinds(planRound(w(at + 7200))), []);
  assert.deepEqual(kinds(planRound(w(at + 90, { market: { resolved: true, endTs: at - 180 } }))), []);
  assert.deepEqual(kinds(planRound(w(at + 90, { launchRent: { paidBy: P, lamports: 1_000n } }))), [], "a rent short of the launch's is no prepay");
  const call = vault({ authority: M, launched: true, market, commitEndTs: NOW - 60 });
  assert.deepEqual(kinds(planRound({ ...world([wv(call, { market: { resolved: false, endTs: at - 180 } })]), now: at + 90 })), ["resolve"], "a call needs no prepay");
});

test("a person's settled-for-claim pari: the judge settles it so its people can claim", () => {
  const market = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(kinds(planRound(world([wv(vault({ launched: true, market }), { market: { resolved: true, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT } })]))), ["settle"]);
});

test("the day's call opens once, from 08:00 UTC, and its bytes pass the markets key's bounds", async () => {
  assert.deepEqual(kinds(planRound({ ...world([], { todayCall: "none" }), now: Date.UTC(2026, 11, 8, 7, 59) / 1000 })), []);
  assert.deepEqual(kinds(planRound(world([], { todayCall: "pending" }))), ["open-call"]);
  assert.deepEqual(kinds(planRound(world([], { todayCall: "opened" }))), []);
  const plan = callFor({ symbol: "SOL", price: 71.86, volatilityDay: 0.045, move24h: 0, fundingAnnualPercent: 0, levels: [], volume24hUsd: 1, aroundTheClock: true, candidate: true }, NOW);
  const record = callRecord({ n: 7, cluster: "mainnet", now: NOW, plan, words: templateWords(plan), markets: M, judge: J });
  const message = VersionedTransaction.deserialize(seal(M, BLOCKHASH, budgetFor(300_000), openCallIxs(record))).message.serialize();
  const facts = { self: M, judge: J, vaults: new Map(), spent: NO_COST, ceilings: DAY_CEILINGS.markets, now: NOW };
  assert.equal(judgeMarkets(pariMessageView(message), facts).refusal, null);
  const markets = Keypair.generate();
  const ledger = memoryLedger();
  const key = { mode: "kms", keyRef: null, sign: async () => new Uint8Array(64) };
  const signer = pariSigner(key, { role: "markets", address: markets.publicKey.toBase58(), judge: J, cluster: "mainnet", chain: async () => new Map(), ledger, now: () => new Date(NOW * 1000) });
  await assert.rejects(signer.signMessage(message), /fee payer/);
});

test("no step stands in a person's way: the plan holds no person's claim, refund or void — those are their own", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const all = planRound({ ...world([wv(vault({ launched: true, market, settled: true }), { market: { resolved: true, endTs: at - 180 } }), wv(vault({ refunding: true }))]), now: at + 100 });
  assert.ok(all.every((s) => s.role === "judge" || s.role === "markets"));
  assert.ok(!all.some((s) => s.kind === "refund-call" || s.kind === "claim-call"));
  assert.ok(Q);
});

test("the panel's core: the blockhash and the budget aside, the same bytes; another side is other bytes", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const v = vault({ launched: true, market });
  const result = (side) => [memoIx(resultMemo({ price: "76.10", bar: at, check: "76.00" })), resolveBetVaultIx(J, v.address, market, side)];
  const core = (side, blockhash = BLOCKHASH, units = 120_000) => coreDigest(pariMessageView(VersionedTransaction.deserialize(seal(J, blockhash, budgetFor(units), result(side))).message.serialize()));
  assert.equal(core("yes"), core("yes", "11111111111111111111111111111111", 30_000));
  assert.notEqual(core("yes"), core("no"));
});

test("what the call's row keeps of a result is what landed on chain — the side and prices of the signed bytes", async () => {
  const store = createMemoryGuardStore();
  const plan = callFor({ symbol: "SOL", price: 71.86, volatilityDay: 0.045, move24h: 0, fundingAnnualPercent: 0, levels: [], volume24hUsd: 1, aroundTheClock: true, candidate: true }, NOW);
  const record = { ...callRecord({ n: 4, cluster: "mainnet", now: NOW, plan, words: templateWords(plan), markets: M, judge: J }), verdict: { kind: "result", side: "yes", price: "1", check: "1", bar: at } };
  await writeCall(store, record);
  const market = Keypair.generate().publicKey.toBase58();
  const message = VersionedTransaction.deserialize(seal(J, BLOCKHASH, budgetFor(120_000), [memoIx(resultMemo({ n: 4, price: "70.10", bar: at, check: "70.00" })), resolveBetVaultIx(J, record.vault, market, "no")])).message.serialize();
  assert.deepEqual(resultIn(message), { kind: "result", side: "no", price: "70.10", check: "70.00", bar: at });
  await noteLanded(store, { kind: "resolve", role: "judge", vault: record.vault, n: 4 }, null, message, "sig");
  const kept = await readCall(store, "mainnet", 4);
  assert.deepEqual(kept.verdict, { kind: "result", side: "no", price: "70.10", check: "70.00", bar: at });
  assert.equal(kept.result.signature, "sig");
});

test("sentinel: graduated_by pari plans resolve step, builds matching resultIxs and passes judge bounds", () => {
  const mint = Keypair.generate().publicKey.toBase58();
  const curve = Keypair.generate().publicKey.toBase58();
  const market = Keypair.generate().publicKey.toBase58();
  const sig = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const gRule = graduatedRule({ asset: "KITE", mint, curve, at });
  const live = vault({ name: ruleName(gRule), launched: true, market, commitEndTs: NOW - 60 });
  const [step] = planRound({
    ...world([wv(live, { rule: gRule, market: { resolved: false, endTs: at - 180 }, launchRent: { paidBy: P, lamports: RENT } })]),
    now: at + 90,
  });
  assert.equal(step.kind, "resolve");
  assert.deepEqual(step.rule, gRule);

  const verdict = { kind: "result", side: "yes", grad: true, at: at - 30, tx: sig };
  const bytes = seal(J, BLOCKHASH, budgetFor(200_000), stepIxs(step, { self: J, vault: live, verdict }));
  const msg = VersionedTransaction.deserialize(bytes).message.serialize();
  assert.deepEqual(resultIn(msg), verdict);
  const judged = judgeJudge(pariMessageView(msg), {
    self: J,
    judge: J,
    vaults: new Map([[live.address, { vault: live, launchRent: { paidBy: P, lamports: RENT }, launch: null, rentBack: null, rule: gRule, graduation: { state: "graduated", at: at - 30, signature: sig }, rentOnChain: false }]]),
    spent: NO_COST,
    ceilings: DAY_CEILINGS.judge,
    now: at + 90,
  });
  assert.equal(judged.refusal, null);
  assert.equal(gradResultMemo({ grad: false, by: at }), `ryntra:result:1|grad=0|by=${at}`);
});
