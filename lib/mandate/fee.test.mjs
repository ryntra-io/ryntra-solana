/* Ryntra's fee on the agent's trades: the person's table, the registry's account, the limits counting it. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair, PublicKey } from "@solana/web3.js";

import { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } from "../attribution/registry.ts";
import { FEE_POLICY_V2, classifyPair, inputSideFeeRaw } from "../core/fee-policy.ts";
import {
  AGENT_CARRIED_FLOWS,
  AGENT_CARRIER_BPS,
  AGENT_FEE_CEILING_BPS,
  AGENT_FEE_FLOOR_BPS,
  AGENT_FEE_FLOWS,
  AGENT_FEE_RATES,
  AGENT_FEE_WALLET_2026_10,
  agentFeeAccount,
  agentFeeBps,
  agentFeeRaw,
  agentFeeWallet,
  currentAgentFeeWallet,
  feeAccountRefusal,
  feeTransferInstruction,
  isAgentFeeWallet,
  pairFeeBps,
  policyCarriesFee,
  readFeeTransfer,
  uncataloguedFacts,
} from "./fee.ts";
import { MAX_TRANSACTION_BYTES, planEnable, unsignedTransaction, wireSize } from "./human.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "./ssa.ts";
import { mandatePolicy, termsRefusal } from "./terms.ts";

/* Any caps the person signs; these are just numbers of hers. */
const CAPS = { perTrade: 100_000_000n, perDay: 500_000_000n };

const K = (text) => new PublicKey(text);
const USDC = K("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const WSOL = NATIVE_MINT.toBase58();

test("the agent's rates are the person's table: the router's flows with a fee, nothing new", () => {
  assert.deepEqual([...AGENT_FEE_FLOWS].sort(), ["BACKPACK", "LST_DOLLAR", "MAJOR", "MEME", "PRESTOCK", "SOL_DOLLAR", "TRENDING", "XSTOCK"]);
  assert.deepEqual(AGENT_FEE_RATES, [2, 5, 10, 50]);
  assert.equal(AGENT_FEE_FLOOR_BPS, 2);
  assert.equal(AGENT_FEE_CEILING_BPS, 50);
  for (const flow of AGENT_FEE_FLOWS) assert.equal(agentFeeBps(flow), FEE_POLICY_V2[flow].bps, flow);
  /* SOL or a dollar into JUP, JLP or JupSOL, SOL into staked SOL: nothing on a person's swap, but the agent's route must carry
     Ryntra's fee account, which the chain refuses at 0 bps — the agent's trade carries the standard rate, as before. */
  assert.deepEqual([...AGENT_CARRIED_FLOWS], ["PEGGED", "JUPITER"]);
  for (const flow of AGENT_CARRIED_FLOWS) assert.equal(agentFeeBps(flow), AGENT_CARRIER_BPS, flow);
  assert.equal(AGENT_CARRIER_BPS, 10);
  /* Dollar to dollar stays no agent trade; a stock by RFQ and an unread side take `/order`: not agent trades either. */
  for (const flow of ["STABLE", "ONDO", "AS_NOW"]) assert.equal(agentFeeBps(flow), null, flow);
});

test("the fee is the same share Jupiter's program takes of a person's swap", () => {
  for (const [amount, bps] of [[50_000_000n, 100], [12_345_678n, 25], [1n, 10], [500_000_000n, 10]]) {
    assert.equal(agentFeeRaw(amount, bps).toString(), inputSideFeeRaw(amount.toString(), bps));
  }
});

test("the fee lands in the fee wallet the mandate was signed with, in its canonical account of the budget's mint", () => {
  /* A mandate signed now names the registry's open wallet — the operator's of 2026-12-01. */
  assert.equal(currentAgentFeeWallet().toBase58(), SOLANA_FEE_WALLET);
  assert.equal(SOLANA_FEE_WALLET, "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N");
  const now = currentAgentFeeWallet();
  assert.equal(agentFeeWallet(now).toBase58(), SOLANA_FEE_WALLET);
  /* Its accounts: USDC's read on mainnet 01.12 (9xctRf…, on chain); wSOL's and USDT's are the operator's one signature to create. */
  assert.equal(agentFeeAccount(NATIVE_MINT, now).toBase58(), "8b7WfXWc7aKfX3cU73wbeyoUpEDydcDHchw4K9TvWKAL");
  assert.equal(agentFeeAccount(USDC, now).toBase58(), "9xctRfSVbBJKDf2A3YDyUwvtY2EWreGUjs26uhPsq1u1");
  /* A mandate signed before 2026-12-01 names none: the wallet of 2026-10, whose accounts a person's swap paid into (read on mainnet 02.11). */
  assert.equal(AGENT_FEE_WALLET_2026_10.toBase58(), SOLANA_FEE_WALLET_2026_10);
  assert.equal(agentFeeWallet(undefined).toBase58(), SOLANA_FEE_WALLET_2026_10);
  assert.equal(agentFeeAccount(NATIVE_MINT, undefined).toBase58(), "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578");
  assert.equal(agentFeeAccount(USDC, undefined).toBase58(), "GfZQv5L2fAmqNgMsUv97ecV3MUF8GYs7rE7K4ySJDhod");
  /* Both are Ryntra's; no other wallet is. */
  assert.equal(isAgentFeeWallet(now), true);
  assert.equal(isAgentFeeWallet(AGENT_FEE_WALLET_2026_10), true);
  assert.equal(isAgentFeeWallet(Keypair.generate().publicKey), false);
});

test("a coin no catalogue reads is a token nobody verified — the table's MEME; SOL and dollars stay what they are", () => {
  const coin = Keypair.generate().publicKey.toBase58();
  const flow = (output) => classifyPair({ inputMint: WSOL, outputMint: output, input: uncataloguedFacts(WSOL), output: uncataloguedFacts(output), nowMs: Date.now() });
  assert.equal(flow(coin), "MEME");
  assert.equal(flow(USDC.toBase58()), "SOL_DOLLAR");
  assert.equal(agentFeeBps(flow(coin)), 50);
});

test("the pair's rate: a dollar or a major by its mint, any other coin by its own facts; facts of another mint are none", () => {
  const coin = Keypair.generate().publicKey.toBase58();
  const now = Date.parse("2026-11-02T00:00:00Z");
  const sides = (output) => ({ input: null, output, nowMs: now });
  assert.equal(pairFeeBps(WSOL, USDC.toBase58(), sides(null)), 2);
  /* Facts that call USDC a new unverified token do not make it one. */
  assert.equal(pairFeeBps(WSOL, USDC.toBase58(), sides({ mint: USDC.toBase58(), verified: false, tags: [], firstPoolAt: null })), 2);
  assert.equal(pairFeeBps(WSOL, coin, sides({ mint: coin, verified: true, tags: [], firstPoolAt: "2026-10-01T00:00:00Z" })), 10);
  assert.equal(pairFeeBps(WSOL, coin, sides({ mint: coin, verified: false, tags: [], firstPoolAt: "2026-11-01T20:00:00Z" })), 50, "younger than a day");
  assert.equal(pairFeeBps(WSOL, coin, sides({ mint: coin, verified: false, tags: [], firstPoolAt: null })), null, "a token of unknown age is not guessed");
  assert.equal(pairFeeBps(WSOL, coin, sides({ mint: coin, verified: true, tags: ["xstocks"], firstPoolAt: null })), 10);
  /* A stock of every issuer pays what a person's swap pays for it — no new rate. */
  for (const [tag, flow] of [["ondo", "ONDO"], ["prestocks", "PRESTOCK"], ["backpack", "BACKPACK"]]) assert.equal(pairFeeBps(WSOL, coin, sides({ mint: coin, verified: true, tags: [tag], firstPoolAt: null })), FEE_POLICY_V2[flow].bps, tag);
  assert.equal(pairFeeBps(WSOL, coin, sides(null)), null, "unread");
  assert.equal(pairFeeBps(WSOL, coin, sides({ mint: WSOL, verified: false, tags: [], firstPoolAt: null })), null, "facts of another mint");
  assert.equal(pairFeeBps(USDC.toBase58(), "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", sides(null)), null, "dollar to dollar");
});

test("the fee account must be on chain, a Token account of the budget's mint, the fee wallet's own — as a person's swap checks", () => {
  const data = (mint, owner) => Uint8Array.from([...mint.toBytes(), ...owner.toBytes(), ...new Uint8Array(101)]);
  const wallet = agentFeeWallet();
  assert.equal(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(NATIVE_MINT, wallet) }, NATIVE_MINT), null);
  assert.match(feeAccountRefusal(null, NATIVE_MINT), /not on chain/);
  assert.match(feeAccountRefusal({ owner: K("11111111111111111111111111111111"), data: data(NATIVE_MINT, wallet) }, NATIVE_MINT), /not a token account/);
  assert.match(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(USDC, wallet) }, NATIVE_MINT), /fee wallet's/);
  assert.match(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(NATIVE_MINT, Keypair.generate().publicKey) }, NATIVE_MINT), /fee wallet's/);
});

test("the devnet fee transfer reads back from its own bytes, and only Token's TransferChecked is one", () => {
  const vault = Keypair.generate().publicKey;
  const budget = Keypair.generate().publicKey;
  const ix = feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount: budget, vault, fee: 200_000n, decimals: 9 });
  const read = readFeeTransfer({ programId: ix.programId, accounts: ix.keys.map((k) => k.pubkey), data: ix.data });
  assert.ok(read.source.equals(budget) && read.mint.equals(NATIVE_MINT) && read.authority.equals(vault));
  assert.ok(read.destination.equals(agentFeeAccount(NATIVE_MINT)));
  assert.equal(read.amount, 200_000n);
  assert.equal(readFeeTransfer({ programId: K("11111111111111111111111111111111"), accounts: ix.keys.map((k) => k.pubkey), data: ix.data }), null);
  assert.equal(readFeeTransfer({ programId: TOKEN_PROGRAM_ID, accounts: ix.keys.map((k) => k.pubkey), data: Uint8Array.of(3, ...ix.data.subarray(1, 9)) }), null);
  /* Zero where the table's share of a small trade rounds to nothing: the trade goes with no fee rather than not at all. */
  const nothing = feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount: budget, vault, fee: 0n, decimals: 9 });
  assert.equal(readFeeTransfer({ programId: nothing.programId, accounts: nothing.keys.map((k) => k.pubkey), data: nothing.data }).amount, 0n);
  assert.throws(() => feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount: budget, vault, fee: -1n, decimals: 9 }), /not below zero/);
});

test("a policy written with the fee rule names Ryntra's account; one written before it does not", () => {
  const vault = Keypair.generate().publicKey;
  const terms = { human: Keypair.generate().publicKey, agent: Keypair.generate().publicKey, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps: 100, expiresAt: 2_000_000_000n, venue: { kind: "dlmm", pool: Keypair.generate().publicKey } };
  const policy = mandatePolicy(terms, { vault, budgetAccount: Keypair.generate().publicKey });
  const bytes = Buffer.concat(policy.constraints.flatMap((c) => c.accounts.flatMap((a) => (a.rule.kind === "keys" ? a.rule.keys.map((k) => k.toBuffer()) : []))));
  assert.equal(policyCarriesFee(bytes, NATIVE_MINT, undefined), true);
  assert.equal(policyCarriesFee(new Uint8Array(400), NATIVE_MINT, undefined), false);
});

/* ------------------------------------------------------------------ the fee wallet of 2026-12-01 */

const keysOf = (policy) => Buffer.concat(policy.constraints.flatMap((c) => c.accounts.flatMap((a) => (a.rule.kind === "keys" ? a.rule.keys.map((k) => k.toBuffer()) : []))));

test("the fee wallet of 2026-12-01: a mandate of before pins and pays the wallet of 2026-10, a new one the new wallet — each its own, never the other's", () => {
  const vault = Keypair.generate().publicKey;
  const budgetAccount = Keypair.generate().publicKey;
  const base = { human: Keypair.generate().publicKey, agent: Keypair.generate().publicKey, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps: 100, expiresAt: 2_000_000_000n };
  const now = currentAgentFeeWallet();
  for (const venue of [{ kind: "jupiter" }, { kind: "dlmm", pool: Keypair.generate().publicKey }]) {
    const before = keysOf(mandatePolicy({ ...base, venue }, { vault, budgetAccount }));
    const after = keysOf(mandatePolicy({ ...base, venue, feeWallet: now }, { vault, budgetAccount }));
    /* The terms of before, unchanged: the policy names the account of 2026-10, as the person signed it. */
    assert.equal(policyCarriesFee(before, NATIVE_MINT, undefined), true, venue.kind);
    assert.equal(policyCarriesFee(before, NATIVE_MINT, now), false, `${venue.kind}: a mandate of before never reads as the new wallet's`);
    assert.equal(before.includes(agentFeeAccount(NATIVE_MINT, now).toBuffer()), false);
    /* A mandate signed now: the new wallet's account, and the lost wallet's nowhere in it. */
    assert.equal(policyCarriesFee(after, NATIVE_MINT, now), true, venue.kind);
    assert.equal(after.includes(agentFeeAccount(NATIVE_MINT, undefined).toBuffer()), false, `${venue.kind}: nothing of a new mandate goes to the lost wallet`);
  }
  /* The devnet transfer goes to the mandate's own account. */
  const transfer = (feeWallet) => readFeeTransfer((({ programId, keys, data }) => ({ programId, accounts: keys.map((k) => k.pubkey), data }))(feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount, vault, fee: 1_000n, decimals: 9, feeWallet })));
  assert.ok(transfer(undefined).destination.equals(agentFeeAccount(NATIVE_MINT, undefined)));
  assert.ok(transfer(now).destination.equals(agentFeeAccount(NATIVE_MINT, now)));
  /* The account check reads the mandate's own wallet: the old account is not the new mandate's, nor the reverse. */
  const data = (owner) => Uint8Array.from([...NATIVE_MINT.toBytes(), ...owner.toBytes(), ...new Uint8Array(101)]);
  assert.equal(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(now) }, NATIVE_MINT, now), null);
  assert.equal(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(AGENT_FEE_WALLET_2026_10) }, NATIVE_MINT, undefined), null);
  assert.match(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(AGENT_FEE_WALLET_2026_10) }, NATIVE_MINT, now), /fee wallet's/);
  assert.match(feeAccountRefusal({ owner: TOKEN_PROGRAM_ID, data: data(now) }, NATIVE_MINT, undefined), /fee wallet's/);
});

test("the fee wallet of 2026-12-01: terms that name a wallet not Ryntra's are no mandate", () => {
  const base = { human: Keypair.generate().publicKey, agent: Keypair.generate().publicKey, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps: 100, expiresAt: 1_762_000_000n + 86_400n, venue: { kind: "jupiter" } };
  const at = 1_762_000_000n;
  assert.equal(termsRefusal(base, at), null, "none named — a mandate of before");
  assert.equal(termsRefusal({ ...base, feeWallet: currentAgentFeeWallet() }, at), null);
  assert.equal(termsRefusal({ ...base, feeWallet: AGENT_FEE_WALLET_2026_10 }, at), null);
  assert.match(termsRefusal({ ...base, feeWallet: Keypair.generate().publicKey }, at), /Ryntra's fee wallet/);
});

test("the limits count the fee with the amount: Jupiter's input is the whole trade, devnet's fee is capped by the trade cap's share", () => {
  const terms = { human: Keypair.generate().publicKey, agent: Keypair.generate().publicKey, budgetMint: NATIVE_MINT, perTrade: CAPS.perTrade, perDay: CAPS.perDay, slippageBps: 100, expiresAt: 2_000_000_000n };
  const accounts = { vault: Keypair.generate().publicKey, budgetAccount: Keypair.generate().publicKey };
  /* Jupiter takes the fee out of `in_amount`: the one input rule — at most the trade cap — holds the fee with the amount. */
  const [route] = mandatePolicy({ ...terms, venue: { kind: "jupiter" } }, accounts).constraints;
  assert.deepEqual(route.data.filter((d) => d.offset === 8).map((d) => [d.operator, d.value.value]), [["lessThanOrEqualTo", CAPS.perTrade]]);
  const dlmm = mandatePolicy({ ...terms, venue: { kind: "dlmm", pool: Keypair.generate().publicKey } }, accounts);
  assert.equal(dlmm.constraints[1].data[1].value.value, agentFeeRaw(CAPS.perTrade, AGENT_FEE_CEILING_BPS), "the table's highest share of the trade cap: 0.5 %");
  assert.equal(agentFeeRaw(CAPS.perTrade, AGENT_FEE_CEILING_BPS), CAPS.perTrade / 200n);
  /* The day's cap is the vault's loss of the budget's mint, fee and swap alike. */
  for (const policy of [dlmm, mandatePolicy({ ...terms, venue: { kind: "jupiter" } }, accounts)]) assert.deepEqual(policy.spendingLimits.map((l) => [l.mint.toBase58(), l.maxPerPeriod]), [[WSOL, CAPS.perDay]]);
});

test("with the fee rule every policy still fits the person's packet", () => {
  const human = Keypair.generate().publicKey;
  const config = { smartAccountIndex: 597_750n, creationFee: 0n, treasury: K("BrQAbGdWQ9YUHmWWgKFdFe4miTURH71jkYFPXfaosqDv") };
  const base = { human, agent: Keypair.generate().publicKey, budgetMint: NATIVE_MINT, perTrade: 500_000_000n, perDay: 2_000_000_000n, slippageBps: 100, expiresAt: 1_762_000_000n + 30n * 86_400n };
  const fixed = { amountIn: 500_000_000n, outputMint: USDC, minOut: 45_000_000n };
  const pool = Keypair.generate().publicKey;
  for (const terms of [
    { ...base, venue: { kind: "jupiter" } },
    { ...base, venue: { kind: "jupiter" }, fixedBuy: fixed },
    { ...base, budgetMint: USDC, perTrade: 10_000_000n, perDay: 50_000_000n, venue: { kind: "jupiter" }, fixedBuy: { ...fixed, amountIn: 10_000_000n, outputMint: NATIVE_MINT } },
    { ...base, venue: { kind: "dlmm", pool } },
    { ...base, venue: { kind: "dlmm", pool }, fixedBuy: fixed },
  ]) {
    const plan = planEnable({ cluster: "devnet", terms, account: { kind: "absent", config }, fund: 250_000_000n, nowSeconds: 1_762_000_000n, receiveMints: [], agentFeeLamports: 10_000_000n });
    for (const instructions of plan.transactions) assert.ok(wireSize(unsignedTransaction(human, instructions, "11111111111111111111111111111111")) <= MAX_TRANSACTION_BYTES);
  }
});
