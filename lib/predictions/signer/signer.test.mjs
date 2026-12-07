// Run from repo root: node --test lib/predictions/signer/signer.test.mjs
import assert from "node:assert/strict";
import { createHash, createPrivateKey, sign as edSign } from "node:crypto";
import test from "node:test";

import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { budgetFor, seal } from "../pm-amm/build.ts";
import { USDC_MINT } from "../pm-amm/constants.ts";
import { createAtaIdempotentIx, memoIx } from "../pm-amm/ix.ts";
import { ata } from "../pm-amm/market.ts";
import { launchAccounts } from "../pm-amm/bet/build.ts";
import { LAUNCH_RENT_LAMPORTS } from "../pm-amm/bet/constants.ts";
import { betCommitIx, claimBetIx, initializeBetVaultIx, launchBetVaultIx, refundBetIx, resolveBetVaultIx, settleBetVaultIx } from "../pm-amm/bet/ix.ts";
import { betPositionAddress, betVaultAddress, vaultCollateralAddress, vaultLpPositionAddress } from "../pm-amm/bet/vault.ts";
import { marketKeys } from "../pm-amm/market.ts";
import { callMemo, gradResultMemo, graduatedRule, priceRule, resultMemo, ruleName } from "../rule/rule.ts";
import { ruleHash } from "../rule/hash.ts";
import { rentMemo, readRentMemo } from "../judge/memo.ts";
import { DAY_CEILINGS, GRAD_UNREAD, judgeJudge, judgeMarkets, NO_COST, rentDue, TEMPORARY_REFUSALS } from "./bounds.ts";
import { memoryLedger, pariSigner, PariRefused } from "./signer.server.ts";
import { RENT_HISTORY_PAGES, RENT_PENDING_SECONDS, RENT_PROOFS, rentReturned } from "./chain.server.ts";
import { storeLedger } from "./journal.server.ts";
import { createMemoryGuardStore } from "../../guard/store.ts";
import { pariKey, pariAddress } from "./keys.server.ts";
import { pariMessageView } from "./view.ts";

const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW = Date.UTC(2026, 11, 8, 8, 0, 0) / 1000;
const markets = Keypair.generate();
const judge = Keypair.generate();
const person = Keypair.generate();
const stranger = Keypair.generate();
const M = markets.publicKey.toBase58();
const J = judge.publicKey.toBase58();
const P = person.publicKey.toBase58();
const S = stranger.publicKey.toBase58();

const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
function keySigner(keypair) {
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64u(keypair.secretKey.subarray(0, 32)), x: b64u(keypair.publicKey.toBytes()) }, format: "jwk" });
  return { mode: "kms", keyRef: null, sign: async (message) => Uint8Array.from(edSign(null, Buffer.from(message), key)) };
}
const messageOf = (bytes) => VersionedTransaction.deserialize(bytes).message.serialize();
const tx = (payer, ixs) => messageOf(seal(payer, BLOCKHASH, budgetFor(400_000), ixs));
const view = (payer, ixs) => pariMessageView(tx(payer, ixs));

/* ------------------------------------------------------------------ a call and its pari */

const at = NOW + 14 * 3600;
const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "140.00", at });
const hash = ruleHash(rule);
const vaultId = 77n;
const vault = betVaultAddress(vaultId);
const commitSeconds = 6 * 3600;
const marketSeconds = at - 180 - NOW - commitSeconds;
const openArgs = { vaultId, name: ruleName(rule), commitSeconds, marketSeconds, minTotal: 21_000_000n, lpBps: 5000, resolver: J, allowlist: [], voidGraceSeconds: 7200 };
const position = (owner, address = vault) => ({ signer: owner, betVault: address, vaultCollateral: vaultCollateralAddress(address, USDC_MINT), userCollateral: ata(USDC_MINT, owner), position: betPositionAddress(address, owner) });
const openIxs = (args = openArgs, memo = callMemo(1, 5400, hash), yes = 10_800_000n, no = 9_200_000n) => [
  initializeBetVaultIx({ authority: M, betVault: betVaultAddress(args.vaultId), collateralMint: USDC_MINT, vaultCollateral: vaultCollateralAddress(betVaultAddress(args.vaultId), USDC_MINT) }, args),
  memoIx(memo),
  betCommitIx(position(M, betVaultAddress(args.vaultId)), "yes", yes),
  betCommitIx(position(M, betVaultAddress(args.vaultId)), "no", no),
];

function vaultState(over = {}) {
  return {
    address: vault,
    authority: M,
    resolver: J,
    vaultId,
    collateralMint: USDC_MINT,
    name: ruleName(rule),
    commitEndTs: NOW + commitSeconds,
    marketEndTs: at - 180,
    yesTotal: 10_800_000n,
    noTotal: 9_200_000n,
    commitCount: 2,
    minTotal: 21_000_000n,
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
const facts = (self, vaults, extra = {}) => ({ self, judge: J, markets: M, vaults: new Map(vaults), spent: NO_COST, ceilings: DAY_CEILINGS[self === M ? "markets" : "judge"], now: NOW, ...extra });
const vf = (state, rest = {}) => ({ vault: state, launchRent: null, launch: null, rentBack: null, rule, rentOnChain: false, ...rest });
const PREPAID = { paidBy: P, lamports: 35_682_160n };
/** A minute after the rule's: when a result may be named. */
const AFTER = at + 120;

/* ------------------------------------------------------------------ markets */

test("markets: an opening with its call's memo and the fund's two stakes passes, and counts its USDC", () => {
  const judged = judgeMarkets(view(M, openIxs()), facts(M, []));
  assert.equal(judged.refusal, null);
  assert.equal(judged.cost.usdc, 20_000_000n);
  assert.equal(judged.cost.transactions, 1);
});

test("markets: the fund's own collateral account may be opened, at its own cost", () => {
  const ixs = [createAtaIdempotentIx(M, ata(USDC_MINT, M), M, USDC_MINT), ...openIxs()];
  assert.equal(judgeMarkets(view(M, ixs), facts(M, [])).refusal, null);
  const other = [createAtaIdempotentIx(M, ata(USDC_MINT, S), S, USDC_MINT), ...openIxs()];
  assert.match(judgeMarkets(view(M, other), facts(M, [])).refusal, /collateral account/);
});

test("refusal — a foreign program: a transfer of SOL in the markets key's message", () => {
  const ixs = [...openIxs(), SystemProgram.transfer({ fromPubkey: markets.publicKey, toPubkey: stranger.publicKey, lamports: 1 })];
  assert.match(judgeMarkets(view(M, ixs), facts(M, [])).refusal, /program 11111111111111111111111111111111 is not on the markets key's list/);
  const foreign = new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([1]) });
  assert.match(judgeJudge(view(J, [foreign]), facts(J, [])).refusal, /is not on the judge's list/);
});

test("refusal — a foreign recipient: a stake that pays out into another wallet's account", () => {
  const settled = vaultState({ launched: true, market: Keypair.generate().publicKey.toBase58(), settled: true, winningSide: 1 });
  const theirs = { ...position(M), userCollateral: ata(USDC_MINT, S) };
  assert.match(judgeMarkets(view(M, [claimBetIx(theirs)]), facts(M, [[vault, vf(settled)]])).refusal, /not the one the pari's address derives/);
  assert.equal(judgeMarkets(view(M, [claimBetIx(position(M))]), facts(M, [[vault, vf(settled)]])).refusal, null);
  assert.equal(judgeMarkets(view(M, [refundBetIx(position(M))]), facts(M, [[vault, vf(vaultState({ refunding: true }))]])).refusal, null);
});

test("refusal — a foreign recipient: the rent goes back to a wallet that did not put it aside", () => {
  const state = vaultState({ authority: P, commitEndTs: NOW - 10, yesTotal: 1_000_000n, noTotal: 0n });
  const rent = { paidBy: P, lamports: 35_682_160n };
  const ixs = (to) => [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: new PublicKey(to), lamports: 35_682_160 })];
  assert.match(judgeJudge(view(J, ixs(S)), facts(J, [[vault, vf(state, { launchRent: rent })]])).refusal, /not to the wallet that put it aside/);
  assert.equal(judgeJudge(view(J, ixs(P)), facts(J, [[vault, vf(state, { launchRent: rent })]])).refusal, null);
});

test("refusal — over the ceiling: the fund's USDC, the key's SOL, launches and transactions", () => {
  const spent = { ...NO_COST, usdc: DAY_CEILINGS.markets.usdc - 19_999_999n };
  assert.match(judgeMarkets(view(M, openIxs()), facts(M, [], { spent })).refusal, /ceiling of the fund's USDC/);
  const many = { ...NO_COST, transactions: DAY_CEILINGS.judge.transactions };
  const settled = vaultState({ launched: true, market: Keypair.generate().publicKey.toBase58() });
  const result = [memoIx(resultMemo({ n: 1, price: "141.20", bar: at, check: "141.10" })), resolveBetVaultIx(J, vault, settled.market, "yes")];
  assert.match(judgeJudge(view(J, result), facts(J, [[vault, vf(settled)]], { spent: many, now: AFTER })).refusal, /ceiling of transactions/);
  assert.equal(judgeJudge(view(J, result), facts(J, [[vault, vf(settled)]], { now: AFTER })).refusal, null);
});

test("refusal — not the marker: an instruction of pm-AMM that is not a pari's, and a result asked of the markets key", () => {
  const odd = new TransactionInstruction({ programId: new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"), keys: [], data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]) });
  assert.match(judgeMarkets(view(M, [odd]), facts(M, [])).refusal, /marker is not on the list/);
  assert.match(judgeJudge(view(J, [odd]), facts(J, [])).refusal, /marker is not on the list/);
  const launched = vaultState({ launched: true, market: Keypair.generate().publicKey.toBase58() });
  assert.match(judgeMarkets(view(M, [resolveBetVaultIx(M, vault, launched.market, "yes")]), facts(M, [[vault, vf(launched)]])).refusal, /the judge's, not the markets key's/);
  assert.match(judgeMarkets(view(M, openIxs(openArgs, `ryntra:pari:1|h=${hash}`)), facts(M, [])).refusal, /not a call's/);
  const otherHash = ruleHash(priceRule({ asset: "SOL", kind: "price_above", threshold: "150.00", at }));
  assert.match(judgeMarkets(view(M, openIxs(openArgs, callMemo(1, 5400, otherHash))), facts(M, [])).refusal, /does not name the rule/);
  assert.match(judgeMarkets(view(M, openIxs({ ...openArgs, resolver: S })), facts(M, [])).refusal, /not Ryntra's judge/);
});

test("refusal — a transfer with no deposit: no rent was put aside for that pari", () => {
  const state = vaultState({ authority: P, commitEndTs: NOW - 10, yesTotal: 1_000_000n, noTotal: 0n });
  const ixs = [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 1_000 })];
  assert.match(judgeJudge(view(J, ixs), facts(J, [[vault, vf(state)]])).refusal, /no rent put aside/);
  const bare = [SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 1_000 })];
  assert.match(judgeJudge(view(J, bare), facts(J, [])).refusal, /names no pari's rent/);
  const over = [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 35_682_161 })];
  assert.match(judgeJudge(view(J, over), facts(J, [[vault, vf(state, { launchRent: { paidBy: P, lamports: 35_682_160n } })]])).refusal, /more than is due back/);
});

test("rent due: all of it when the pari cannot start or another launched it, what is left when the judge did, nothing while it collects", () => {
  const rent = { paidBy: P, lamports: 35_682_160n };
  assert.equal(rentDue(vf(vaultState({ commitEndTs: NOW + 60 }), { launchRent: rent }), J, NOW), null);
  assert.equal(rentDue(vf(vaultState({ commitEndTs: NOW - 1, yesTotal: 1n, noTotal: 0n }), { launchRent: rent }), J, NOW), rent.lamports);
  assert.equal(rentDue(vf(vaultState({ refunding: true }), { launchRent: rent }), J, NOW), rent.lamports);
  const launched = vaultState({ launched: true, market: Keypair.generate().publicKey.toBase58() });
  assert.equal(rentDue(vf(launched, { launchRent: rent, launch: { by: P, spentLamports: 35_400_000n } }), J, NOW), rent.lamports);
  assert.equal(rentDue(vf(launched, { launchRent: rent, launch: { by: J, spentLamports: BigInt(LAUNCH_RENT_LAMPORTS) + 5_000n } }), J, NOW), 300_000n);
  assert.equal(rentDue(vf(launched, { launchRent: rent, launch: null }), J, NOW), null);
  assert.equal(rentDue(vf(vaultState(), { launchRent: null }), J, NOW), null);
});

test("judge: a person's launch only when its creator put the rent aside for it, and only of a pari it judges", () => {
  const state = vaultState({ authority: P, commitEndTs: NOW - 10 });
  const launch = [launchBetVaultIx(launchAccounts(J, state, 5n), 5n)];
  assert.equal(judgeJudge(view(J, launch), facts(J, [[vault, vf(state, { launchRent: { paidBy: P, lamports: 35_682_160n } })]])).refusal, null);
  assert.match(judgeJudge(view(J, launch), facts(J, [[vault, vf(state)]])).refusal, /did not put aside/);
  assert.match(judgeJudge(view(J, launch), facts(J, [[vault, vf(state, { launchRent: { paidBy: S, lamports: 35_682_160n } })]])).refusal, /did not put aside/);
  assert.match(judgeJudge(view(J, launch), facts(J, [[vault, vf({ ...state, resolver: S }, { launchRent: { paidBy: P, lamports: 35_682_160n } })]])).refusal, /does not judge/);
});

test("judge: a result carries the result's memo, and settles a person's prepaid pari in the same message", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const state = vaultState({ authority: P, launched: true, market });
  const settle = settleBetVaultIx({ signer: J, betVault: vault, market, marketVault: marketKeys(market).vault, vaultCollateral: vaultCollateralAddress(vault, USDC_MINT), vaultLpPosition: vaultLpPositionAddress(market, vault) });
  const memo = memoIx(resultMemo({ price: "141.20", bar: at, check: "141.10" }));
  const ok = facts(J, [[vault, vf(state, { launchRent: PREPAID })]], { now: AFTER });
  assert.equal(judgeJudge(view(J, [memo, resolveBetVaultIx(J, vault, market, "yes"), settle]), ok).refusal, null);
  assert.match(judgeJudge(view(J, [resolveBetVaultIx(J, vault, market, "yes")]), ok).refusal, /result carries the result's memo/);
});

test("judge: the result is the one its memo proves by the rule on chain — side, minute, bar, both sources, the gap", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const call = vaultState({ launched: true, market });
  const result = (side, memo) => [memoIx(resultMemo(memo)), resolveBetVaultIx(J, vault, market, side)];
  const yes = { n: 1, price: "141.20", bar: at, check: "141.10" };
  const judged = (ixs, extra = {}, rest = {}) => judgeJudge(view(J, ixs), facts(J, [[vault, vf(call, rest)]], { now: AFTER, ...extra })).refusal;
  assert.equal(judged(result("yes", yes)), null);
  assert.match(judged(result("no", yes)), /side its memo's prices do not/, "a side the memo does not prove");
  assert.match(judged(result("yes", yes), { now: at + 30 }), /before the rule's minute/, "earlier than the rule's minute");
  assert.match(judged(result("yes", { ...yes, bar: at - 60 })), /another bar/, "the bar of another minute");
  assert.match(judged(result("yes", { ...yes, check: "139.90" })), /side its memo's prices do not/, "the second source on the other side");
  assert.match(judged(result("yes", { ...yes, price: "150.00", check: "143.00" })), /further apart/, "the two sources too far apart");
  assert.match(judged(result("yes", yes), {}, { rule: null }), /names no rule on chain/, "no rule on chain");
  const otherRule = priceRule({ asset: "SOL", kind: "price_above", threshold: "142.00", at });
  assert.match(judged(result("yes", yes), {}, { rule: otherRule }), /side its memo's prices do not/, "the stored rule is not the judge's word: the chain's is");
});

test("judge: a person's pari with no rent put aside gets no result, no settlement and no void from the judge", () => {
  const market = Keypair.generate().publicKey.toBase58();
  const state = vaultState({ authority: P, launched: true, market });
  const memo = memoIx(resultMemo({ price: "141.20", bar: at, check: "141.10" }));
  const accounts = { signer: J, betVault: vault, market, marketVault: marketKeys(market).vault, vaultCollateral: vaultCollateralAddress(vault, USDC_MINT), vaultLpPosition: vaultLpPositionAddress(market, vault) };
  assert.match(judgeJudge(view(J, [memo, resolveBetVaultIx(J, vault, market, "yes")]), facts(J, [[vault, vf(state)]], { now: AFTER })).refusal, /put no rent aside/);
  assert.match(judgeJudge(view(J, [settleBetVaultIx(accounts)]), facts(J, [[vault, vf(state)]], { now: AFTER })).refusal, /put no rent aside/);
  assert.equal(judgeJudge(view(J, [settleBetVaultIx(accounts)]), facts(J, [[vault, vf(state, { launchRent: PREPAID })]], { now: AFTER })).refusal, null);
  const call = vaultState({ launched: true, market });
  const result = [memo, resolveBetVaultIx(J, vault, market, "yes"), settleBetVaultIx(accounts)];
  assert.equal(judgeJudge(view(J, result), facts(J, [[vault, vf(call)]], { now: AFTER })).refusal, null, "a call's result and its settlement in one message");
});

test("judge: a rent's way back counts against no ceiling — with every ceiling of the day spent it still passes, at no cost", () => {
  const state = vaultState({ authority: P, commitEndTs: NOW - 10, yesTotal: 1_000_000n, noTotal: 0n });
  const back = [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 35_682_160 })];
  const spent = { usdc: 0n, lamports: DAY_CEILINGS.judge.lamports, launches: DAY_CEILINGS.judge.launches, transactions: DAY_CEILINGS.judge.transactions };
  const judged = judgeJudge(view(J, back), facts(J, [[vault, vf(state, { launchRent: PREPAID })]], { spent }));
  assert.equal(judged.refusal, null);
  assert.deepEqual(judged.cost, NO_COST);
  const withLaunch = [...back, launchBetVaultIx(launchAccounts(J, state, 5n), 5n)];
  assert.match(judgeJudge(view(J, withLaunch), facts(J, [[vault, vf(state, { launchRent: PREPAID })]])).refusal, /goes alone/);
});

test("judge: a rent's return the judge's history on chain already holds is refused; unread history signs nothing", () => {
  const state = vaultState({ authority: P, commitEndTs: NOW - 10, yesTotal: 1_000_000n, noTotal: 0n });
  const back = [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 35_682_160 })];
  assert.match(judgeJudge(view(J, back), facts(J, [[vault, vf(state, { launchRent: PREPAID, rentOnChain: true })]])).refusal, /history on chain holds its return/);
  assert.match(judgeJudge(view(J, back), facts(J, [[vault, vf(state, { launchRent: PREPAID, rentOnChain: null })]])).refusal, /could not be read/);
});

/* A network for the judge's returns: its history pages, each transaction's payer and transfers, each signature's word. */
function witnessOf({ rows = [], txs = {}, words = {}, pages = null } = {}) {
  const asked = { pages: 0, txs: 0 };
  return {
    asked,
    witness: {
      page: async (address, before) => ((asked.pages += 1), pages ? pages(before) : rows),
      tx: async (signature) => ((asked.txs += 1), txs[signature] ?? null),
      word: async (signature) => words[signature] ?? "unknown",
    },
  };
}

test("the judge's returns: only a transaction the judge paid for and that pays the person back counts — a stranger's memo blocks nothing", async () => {
  const memo = `[${rentMemo(vault).length}] ${rentMemo(vault)}`;
  const question = { judge: J, vault: { address: vault, commitEndTs: NOW }, paidBy: P, signed: [], now: NOW + 600 };
  const ours = { payer: J, transfers: [{ from: J, to: P }] };
  const theirs = { payer: S, transfers: [{ from: S, to: J }] };
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "a", err: null, memo, blockTime: NOW }], txs: { a: ours } }).witness), true);
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "a", err: null, memo, blockTime: NOW }], txs: { a: theirs } }).witness), false, "a stranger sent the judge the memo: no return");
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "a", err: null, memo, blockTime: NOW }], txs: { a: { payer: J, transfers: [{ from: J, to: S }] } } }).witness), false, "the judge paid someone else: not this rent's return");
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "a", err: { InstructionError: [1, "x"] }, memo, blockTime: NOW }], txs: { a: ours } }).witness), false);
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "a", err: null, memo: "other", blockTime: NOW }] }).witness), false);
  /* Strangers' memos first, the judge's own return behind them: still found. */
  assert.equal(await rentReturned(question, witnessOf({ rows: [{ signature: "x", err: null, memo, blockTime: NOW }, { signature: "a", err: null, memo, blockTime: NOW }], txs: { x: theirs, a: ours } }).witness), true);
  /* More strangers' memos than are read whole: the journal's answer stands, the person is not stopped. */
  const flood = Array.from({ length: RENT_PROOFS + 5 }, (_, i) => ({ signature: `x${i}`, err: null, memo, blockTime: NOW }));
  const spam = witnessOf({ rows: flood, txs: Object.fromEntries(flood.map((row) => [row.signature, theirs])) });
  assert.equal(await rentReturned(question, spam.witness), false);
  assert.equal(spam.asked.txs, RENT_PROOFS);
});

test("the judge's returns: a history too long to read back stops no one — the journal's own returns, read back by signature, answer", async () => {
  const question = { judge: J, vault: { address: vault, commitEndTs: NOW }, paidBy: P, signed: [], now: NOW + 3600 };
  const full = Array.from({ length: 1_000 }, (_, i) => ({ signature: `s${i}`, err: null, memo: null, blockTime: NOW }));
  const flooded = witnessOf({ rows: full });
  assert.equal(await rentReturned(question, flooded.witness), false, "flooded: not refused");
  assert.equal(flooded.asked.pages, RENT_HISTORY_PAGES);
  const signedAt = new Date((NOW + 3600 - 2 * RENT_PENDING_SECONDS) * 1000).toISOString();
  assert.equal(await rentReturned({ ...question, signed: [{ signature: "r", at: signedAt }] }, witnessOf({ rows: full, words: { r: "landed" } }).witness), true, "the journal's return landed");
  assert.equal(await rentReturned({ ...question, signed: [{ signature: "r", at: signedAt }] }, witnessOf({ rows: full, words: { r: "failed" } }).witness), false);
  assert.equal(await rentReturned({ ...question, signed: [{ signature: "r", at: signedAt }] }, witnessOf({ rows: full }).witness), false, "unseen long after its blockhash: it never landed");
  const young = new Date((NOW + 3600 - 10) * 1000).toISOString();
  await assert.rejects(rentReturned({ ...question, signed: [{ signature: "r", at: young }] }, witnessOf({ rows: [] }).witness), /may still land/);
  const old = full.map((row) => ({ ...row, blockTime: NOW - 3600 }));
  const short = witnessOf({ rows: old });
  assert.equal(await rentReturned(question, short.witness), false, "older than the end of its collection: its rent cannot be there");
  assert.equal(short.asked.pages, 1);
  assert.equal(await rentReturned({ ...question, untilMs: Date.now() - 1 }, witnessOf({ rows: full }).witness), false, "out of time on the history: the journal answered");
  await assert.rejects(rentReturned({ ...question, signed: [{ signature: "r", at: signedAt }], untilMs: Date.now() - 1 }, witnessOf({ rows: [] }).witness), /in time/, "the journal itself unread: held for a round");
});

test("the judge's returns: slow pages of a flooded history within the round's own budget answer «not returned», never a refusal", async () => {
  const question = { judge: J, vault: { address: vault, commitEndTs: NOW }, paidBy: P, signed: [], now: NOW + 3600 };
  const full = Array.from({ length: 1_000 }, (_, i) => ({ signature: `s${i}`, err: null, memo: null, blockTime: NOW }));
  const slow = witnessOf({ pages: () => new Promise((resolve) => setTimeout(() => resolve(full), 40)) });
  const started = Date.now();
  assert.equal(await rentReturned({ ...question, untilMs: started + 300 }, slow.witness), false);
  assert.ok(slow.asked.pages < RENT_HISTORY_PAGES, "stopped by time, not by the page limit");
  assert.ok(Date.now() - started < 1_000);
  /* One page that never answers: no longer than the budget. */
  const stuck = witnessOf({ pages: () => new Promise(() => undefined) });
  assert.equal(await rentReturned({ ...question, untilMs: Date.now() + 100 }, stuck.witness), false);
});

test("the judge's returns: past the strangers' memos read whole, the judge's own signature further back is still found", async () => {
  const memo = `[${rentMemo(vault).length}] ${rentMemo(vault)}`;
  const signedAt = new Date((NOW + 3600 - 2 * RENT_PENDING_SECONDS) * 1000).toISOString();
  /* Its word lost to a network failure, its marker let go after its height: only the history can still tell. */
  const question = { judge: J, vault: { address: vault, commitEndTs: NOW }, paidBy: P, signed: [{ signature: "ours", at: signedAt }], now: NOW + 3600 };
  const strangers = Array.from({ length: RENT_PROOFS + 1 }, (_, i) => ({ signature: `x${i}`, err: null, memo, blockTime: NOW + 100 }));
  const theirs = { payer: S, transfers: [{ from: S, to: J }] };
  const net = witnessOf({ rows: [...strangers, { signature: "ours", err: null, memo, blockTime: NOW + 50 }], txs: Object.fromEntries(strangers.map((row) => [row.signature, theirs])) });
  assert.equal(await rentReturned(question, net.witness), true);
  assert.equal(net.asked.txs, RENT_PROOFS, "no transaction read whole past the limit");
});

test("the reader refuses a v0 message that hides accounts in a lookup table", () => {
  const table = new AddressLookupTableAccount({ key: Keypair.generate().publicKey, state: { deactivationSlot: BigInt("18446744073709551615"), lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [stranger.publicKey] } });
  const message = new TransactionMessage({ payerKey: judge.publicKey, recentBlockhash: BLOCKHASH, instructions: [SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: stranger.publicKey, lamports: 1 })] }).compileToV0Message([table]);
  assert.throws(() => pariMessageView(message.serialize()), /lookup table/);
});

/* ------------------------------------------------------------------ the signer */

const chainOf = (map) => async (names) => new Map(names.filter((name) => map.has(name)).map((name) => [name, map.get(name)]));

test("signer: signs within the bounds, keeps the row, and counts the day", async () => {
  const ledger = memoryLedger();
  const signer = pariSigner(keySigner(markets), { role: "markets", address: M, judge: J, cluster: "mainnet", chain: chainOf(new Map()), ledger, now: () => new Date(NOW * 1000) });
  const message = tx(M, openIxs());
  const signature = await signer.signMessage(message);
  assert.equal(signature.length, 64);
  assert.equal(ledger.rows.at(-1).outcome, "SIGNED");
  assert.equal((await ledger.spent("mainnet", "markets", "2026-12-08")).usdc, 20_000_000n);
});

test("signer: refuses with its reason, writes the refusal, never asks the key", async () => {
  const ledger = memoryLedger();
  let asked = 0;
  const key = { ...keySigner(markets), sign: async () => ((asked += 1), new Uint8Array(64)) };
  const signer = pariSigner(key, { role: "markets", address: M, judge: J, cluster: "mainnet", chain: chainOf(new Map()), ledger, now: () => new Date(NOW * 1000) });
  await assert.rejects(signer.signMessage(tx(M, [...openIxs(), SystemProgram.transfer({ fromPubkey: markets.publicKey, toPubkey: stranger.publicKey, lamports: 1 })])), PariRefused);
  assert.equal(asked, 0);
  assert.equal(ledger.rows.at(-1).outcome, "REFUSED");
});

test("signer: a key that is not the role's address signs nothing", async () => {
  const signer = pariSigner(keySigner(stranger), { role: "markets", address: M, judge: J, cluster: "mainnet", chain: chainOf(new Map()), ledger: memoryLedger(), now: () => new Date(NOW * 1000) });
  await assert.rejects(signer.signMessage(tx(M, openIxs())), /signature is not/);
});

test("signer: a launch rent goes back once — a second return of the same pari is refused; a return that never landed can be made again", async () => {
  const ledger = memoryLedger();
  const state = vaultState({ authority: P, commitEndTs: NOW - 10, yesTotal: 1_000_000n, noTotal: 0n });
  const chain = chainOf(new Map([[vault, { vault: state, launchRent: { paidBy: P, lamports: 35_682_160n }, launch: null, rentOnChain: false }]]));
  const signer = pariSigner(keySigner(judge), { role: "judge", address: J, judge: J, markets: M, cluster: "mainnet", chain, ledger, now: () => new Date(NOW * 1000) });
  const back = tx(J, [memoIx(rentMemo(vault)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: person.publicKey, lamports: 35_682_160 })]);
  const height = { lastValidBlockHeight: 1_000 };
  await assert.rejects(signer.signMessage(back), /last block height of its blockhash/, "without the height the marker could not be let go safely");
  await signer.signMessage(back, height);
  assert.ok((await ledger.rentBack("mainnet", vault)).signature);
  await assert.rejects(signer.signMessage(back, height), /went back already/);
  const sha = createHash("sha256").update(back).digest("hex");
  await ledger.releaseRent("mainnet", vault, "another message");
  assert.ok(await ledger.rentBack("mainnet", vault), "another message's release lets go of nothing");
  await ledger.releaseRent("mainnet", vault, sha);
  assert.equal((await signer.signMessage(back, height)).length, 64);
  assert.deepEqual((await ledger.rentSignatures("mainnet", vault)).length, 2, "both signed returns are in the journal");
  await ledger.landRent("mainnet", vault, sha);
  await ledger.releaseRent("mainnet", vault, sha);
  assert.ok((await ledger.rentBack("mainnet", vault)).landed, "a return that landed is never let go");
  await assert.rejects(signer.signMessage(back, height), /went back already/);
  assert.equal(readRentMemo(rentMemo(vault)), vault);
});

test("the store's rent markers change only while they are the same message's: a round that outlived its turn neither overwrites nor lets go of a newer claim", async () => {
  const store = createMemoryGuardStore();
  const ledger = storeLedger(() => store, () => undefined);
  const hold = { blockhash: BLOCKHASH, lastValidBlockHeight: 100 };
  assert.equal(await ledger.claimRent("mainnet", vault, "old", hold), true);
  assert.equal(await ledger.claimRent("mainnet", vault, "other", hold), false, "claimed already");
  await ledger.releaseRent("mainnet", vault, "old");
  assert.equal(await ledger.rentBack("mainnet", vault), null, "let go");
  assert.equal(await ledger.claimRent("mainnet", vault, "new", { blockhash: BLOCKHASH, lastValidBlockHeight: 200 }), true, "a released claim is taken over");
  /* The old round wakes up late: its keep, landing and release all miss the new claim. */
  await assert.rejects(ledger.keepRent("mainnet", vault, "old", "sigOld"), /not this message's/);
  await ledger.landRent("mainnet", vault, "old");
  await ledger.releaseRent("mainnet", vault, "old");
  const [marker] = (await store.collection("pariSentinel").valuesWithPrefix("rent:mainnet:")).filter((m) => !m.released);
  assert.equal(marker.messageSha256, "new");
  assert.equal(marker.lastValidBlockHeight, 200, "the new claim's height is kept");
  assert.equal(marker.landed, undefined);
  await ledger.keepRent("mainnet", vault, "new", "sigNew");
  assert.equal((await ledger.rentBack("mainnet", vault)).signature, "sigNew");
  assert.equal((await store.collection("pariSentinel").get(`rent:mainnet:${vault}`)).lastValidBlockHeight, 200, "keeping the signature keeps the height");
  await ledger.landRent("mainnet", vault, "new");
  await ledger.releaseRent("mainnet", vault, "new");
  assert.equal((await ledger.rentBack("mainnet", vault)).landed, true, "landed: final");
});

test("keys: a role is on only with its address, its KMS key and a token; the switch closes both; no value is read beyond the names", () => {
  const keyVersion = "projects/ryntra-prod/locations/global/keyRings/pari/cryptoKeys/judge/cryptoKeyVersions/1";
  assert.equal(pariKey("judge", {}), null);
  assert.equal(pariKey("judge", { RYNTRA_PARI_JUDGE: J }), null);
  const env = { RYNTRA_PARI_JUDGE: J, RYNTRA_PARI_JUDGE_KMS_KEY: keyVersion, RYNTRA_LAUNCH_KMS_ACCESS_TOKEN: "t" };
  assert.equal(pariKey("judge", env).address, J);
  assert.equal(pariKey("judge", { ...env, RYNTRA_PARI_SIGNER: "closed" }), null);
  assert.equal(pariAddress("markets", { RYNTRA_PARI_MARKETS: "not an address" }), null);
});

test("judge: graduated_by resolution requires independent chain verification — refuses forged, early, mismatched or unread proofs", () => {
  const mint = Keypair.generate().publicKey.toBase58();
  const curve = Keypair.generate().publicKey.toBase58();
  const sig = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const otherSig = "4eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const gRule = graduatedRule({ asset: "KITE", mint, curve, at });
  const market = Keypair.generate().publicKey.toBase58();
  const state = vaultState({ authority: P, name: ruleName(gRule), launched: true, market });
  const settle = settleBetVaultIx({
    signer: J,
    betVault: vault,
    market,
    marketVault: marketKeys(market).vault,
    vaultCollateral: vaultCollateralAddress(vault, USDC_MINT),
    vaultLpPosition: vaultLpPositionAddress(market, vault),
  });
  const check = (memo, side, graduation, now = AFTER) =>
    judgeJudge(
      view(J, [memoIx(memo), resolveBetVaultIx(J, vault, market, side), settle]),
      facts(J, [[vault, vf(state, { launchRent: PREPAID, rule: gRule, graduation })]], { now }),
    ).refusal;

  /* Valid Yes: migrated on/before deadline, memo matches chain fact. */
  assert.equal(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", { state: "graduated", at: at - 10, signature: sig }), null);
  assert.equal(check(gradResultMemo({ grad: true, at, tx: sig }), "yes", { state: "graduated", at, signature: sig }), null);

  /* Valid No: unmigrated at finalized chain time >= deadline, or migrated strictly after deadline. */
  assert.equal(check(gradResultMemo({ grad: false, by: at }), "no", { state: "not_graduated", checkedAt: at }), null);
  assert.equal(check(gradResultMemo({ grad: false, by: at, at: at + 5, tx: sig }), "no", { state: "graduated", at: at + 5, signature: sig }), null);
  /* Race tolerance: sentinel prepared grad=0|by=at before a late migration landed strictly after deadline. */
  assert.equal(check(gradResultMemo({ grad: false, by: at }), "no", { state: "graduated", at: at + 5, signature: sig }), null);

  /* Refusals: temporary unread/unfinalized, forged Yes, wrong tx, late Yes, false No, wrong kind, early clock. */
  assert.equal(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", null), GRAD_UNREAD);
  assert.ok(TEMPORARY_REFUSALS.has(GRAD_UNREAD));
  assert.equal(check(gradResultMemo({ grad: false, by: at }), "no", { state: "not_graduated", checkedAt: at - 1 }), GRAD_UNREAD);
  assert.match(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", { state: "not_graduated", checkedAt: at }), /does not confirm/);
  assert.match(check(gradResultMemo({ grad: true, at: at - 10, tx: otherSig }), "yes", { state: "graduated", at: at - 10, signature: sig }), /disagrees with the chain/);
  assert.match(check(gradResultMemo({ grad: true, at: at + 1, tx: sig }), "yes", { state: "graduated", at: at + 1, signature: sig }), /after the rule's deadline/);
  assert.match(check(gradResultMemo({ grad: false, by: at }), "no", { state: "graduated", at: at - 1, signature: sig }), /graduated before the deadline/);
  assert.match(check(gradResultMemo({ grad: false, by: at, at: at + 5, tx: otherSig }), "no", { state: "graduated", at: at + 5, signature: sig }), /disagrees with the chain/);
  assert.match(check(gradResultMemo({ grad: false, by: at, at: at + 5, tx: sig }), "no", { state: "not_graduated", checkedAt: at + 10 }), /does not show/);
  assert.match(check(resultMemo({ price: "141.20", bar: at, check: "141.10" }), "yes", { state: "graduated", at: at - 10, signature: sig }), /not a graduation result/);
  assert.match(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", { state: "graduated", at: at - 10, signature: sig }, at + 30), /before the rule's minute/);
  assert.match(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", { state: "invalid_curve" }), /cannot be verified/);
  assert.equal(check(gradResultMemo({ grad: true, at: at - 10, tx: sig }), "yes", { state: "migrated_no_tx" }), GRAD_UNREAD);
});
