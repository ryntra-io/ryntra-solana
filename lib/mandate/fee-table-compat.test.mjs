/* The fee table of 2026-12-01 — Jupiter's own app's rates — against the budgets people signed before it. A mandate's policy
   on chain pins the ceiling of the table of its day (100 bps) and its fee account; every rate of today's table is under that
   ceiling, so its agent trades on, each trade at today's rate. A rate whose share of a small trade rounds to nothing goes with
   no fee rather than fail. Jupiter's real sale route (`./fixtures/route-sell-btc.json`), its fee slot rewritten; no network,
   no real key, nothing signed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

import { apiInstruction } from "./agent.ts";
import { AGENT_FEE_CEILING_BPS, AGENT_FEE_FLOOR_BPS, AGENT_FEE_RATES, agentFeeAccount, agentFeeRaw, feeTransferInstruction, pairFeeBps } from "./fee.ts";
import { AGENT_CARRIER_BPS } from "./fee-rates.ts";
import { tokenAccountOf } from "./human.ts";
import { instructionRefusal } from "./judge.ts";
import { agentSaleFeeRefusal } from "./signer.server.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, ssaAddress } from "./ssa.ts";
import { DLMM_PROGRAM_ID, DLMM_SWAP2, LAYOUT, heldAccountOf, heldDailyMax, salePolicyOf } from "./terms.ts";
import { TOKEN_2022_PROGRAM_ID } from "./token-2022.ts";

const K = (text) => new PublicKey(text);
const NOW_S = BigInt(Math.floor(Date.now() / 1000));
const body = JSON.parse(readFileSync(new URL("./fixtures/route-sell-btc.json", import.meta.url), "utf8"));
const fork = JSON.parse(readFileSync(new URL("./fixtures/fork-pass-2022.json", import.meta.url), "utf8"));
const REAL = JSON.parse(readFileSync(new URL("./fixtures/token-2022-mints.json", import.meta.url), "utf8"));

/** The ceiling a mandate signed before 2026-12-01 holds on chain: the highest rate of the table of its day (1 %). */
const CEILING_BEFORE = 100;

const coin = K(body.inputMint);
const human = K(fork.human);
const vault = K(fork.vault);
const agent = K(fork.agent);
const settings = ssaAddress.settings(77n);
const budgetAccount = tokenAccountOf(vault, NATIVE_MINT);
const held = { mint: coin, program: TOKEN_2022_PROGRAM_ID, dailyMax: heldDailyMax(BigInt(body.inAmount)) };
const vaultCoin = heldAccountOf(vault, held);
const herWsol = tokenAccountOf(human, NATIVE_MINT);
const terms = { human, agent, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps: 100, expiresAt: NOW_S + 86_400n, venue: { kind: "jupiter" }, heldCoin: held };
const mandate = { cluster: "mainnet", terms, settings, vault, policy: ssaAddress.policy(settings, 1n), policySeed: 1n, budgetAccount, salePolicy: ssaAddress.policy(settings, 2n) };

const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const tokenData = (mint, owner, amount = 0n) => Uint8Array.from([...mint.toBytes(), ...owner.toBytes(), ...u64(amount), ...new Array(93).fill(0)]);
const inner = (ix) => ({ programId: ix.programId, accounts: ix.keys.map((k) => k.pubkey), data: ix.data });
const facts = new Map([
  [budgetAccount.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(NATIVE_MINT, vault) }],
  [herWsol.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(NATIVE_MINT, human, 5_000n) }],
  [vaultCoin.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: tokenData(coin, vault, BigInt(body.inAmount)) }],
  [coin.toBase58(), { owner: TOKEN_2022_PROGRAM_ID, data: Buffer.from(REAL.mints.BTC_PUMP.data, "base64") }],
]);

/** Jupiter's real sale route with its fee slot at `bps` — every other byte as Jupiter built it. */
function routeAt(bps) {
  const ix = apiInstruction(body.swapInstruction);
  ix.data.writeUInt16LE(bps, LAYOUT.routeV2.platformFee);
  return ix;
}

/** The sale's policy as a person signed it before 2026-12-01: the same rules, the fee slot held to the ceiling of then. */
function signedBefore(policy) {
  const feeOffsets = new Set([LAYOUT.routeV2.platformFee, LAYOUT.sharedRouteV2.platformFee]);
  let pinned = 0;
  const constraints = policy.constraints.map((constraint) => ({
    ...constraint,
    data: constraint.data.map((rule) => {
      if (!feeOffsets.has(rule.offset) || rule.value.kind !== "u16" || rule.operator !== "lessThanOrEqualTo" || rule.value.value !== AGENT_FEE_CEILING_BPS) return rule;
      pinned += 1;
      return { ...rule, value: { kind: "u16", value: CEILING_BEFORE } };
    }),
  }));
  return { policy: { ...policy, constraints }, pinned };
}

test("today's table: Jupiter's own app's rates, every one of them under the ceiling a budget of before holds on chain", () => {
  assert.deepEqual(AGENT_FEE_RATES, [2, 5, 10, 50]);
  assert.equal(AGENT_FEE_FLOOR_BPS, 2);
  assert.equal(AGENT_FEE_CEILING_BPS, 50, "a budget signed now pins 0.5 %");
  assert.ok(AGENT_FEE_RATES.every((bps) => bps <= CEILING_BEFORE), "no rate of today's table is over the ceiling of before");
});

test("a budget signed before 2026-12-01 (its policy pins 100 bps): every rate of today's table passes its chain rules and the signer", () => {
  const today = salePolicyOf(terms, { vault, budgetAccount });
  const before = signedBefore(today);
  assert.equal(before.pinned, 2, "the route's and the shared route's fee slots, each at the ceiling of then");
  for (const bps of AGENT_FEE_RATES) {
    const route = routeAt(bps);
    assert.equal(instructionRefusal(inner(route), before.policy.constraints[0], facts), null, `${bps} bps under the policy she signed before`);
    assert.equal(instructionRefusal(inner(route), today.constraints[0], facts), null, `${bps} bps under the policy a budget signs today`);
    assert.equal(agentSaleFeeRefusal(mandate, [inner(route)], bps), null, `${bps} bps: the signer signs the table's rate`);
  }
  /* The old 1 % is no rate any more: the chain of before would take it, the signer does not — the fee only went down. */
  const old = routeAt(CEILING_BEFORE);
  assert.equal(instructionRefusal(inner(old), before.policy.constraints[0], facts), null);
  assert.match(instructionRefusal(inner(old), today.constraints[0], facts) ?? "", /breaks lessThanOrEqualTo 50/);
  assert.match(agentSaleFeeRefusal(mandate, [inner(old)], CEILING_BEFORE) ?? "", /not a rate of Ryntra's table/);
  /* A route that carries another rate than the table's for its pair is refused, as before. */
  assert.match(agentSaleFeeRefusal(mandate, [inner(routeAt(10))], 2) ?? "", /not the table's rate/);
});

test("SOL into JUP, JLP or JupSOL, SOL into staked SOL: the agent's route carries the standard rate the chain can hold", () => {
  const SOL = NATIVE_MINT.toBase58();
  const sides = { input: null, output: null, nowMs: Date.now() };
  for (const mint of ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"]) {
    assert.equal(pairFeeBps(SOL, mint, sides), AGENT_CARRIER_BPS, mint);
  }
  /* Jupiter's program refuses a route naming a fee account at 0 bps (custom error 6027, simulated on mainnet): a route at 0
     with Ryntra's account is what the policy would need and the chain will not run; the signer refuses it as no rate. */
  assert.match(agentSaleFeeRefusal(mandate, [inner(routeAt(0))], 0) ?? "", /not a rate of Ryntra's table|carries no Ryntra fee/);
  /* The carried rate passes the chain's rules of a budget signed before and of one signed today. */
  const today = salePolicyOf(terms, { vault, budgetAccount });
  assert.equal(instructionRefusal(inner(routeAt(AGENT_CARRIER_BPS)), signedBefore(today).policy.constraints[0], facts), null);
  assert.equal(instructionRefusal(inner(routeAt(AGENT_CARRIER_BPS)), today.constraints[0], facts), null);
});

test("a rate whose share of a small trade rounds to nothing: the trade goes with no fee rather than fail", () => {
  /* 2 bps of 4 999 raw is 0. Through Jupiter the route carries the rate and the program takes what it rounds to. */
  assert.equal(agentFeeRaw(4_999n, 2), 0n);
  assert.equal(agentSaleFeeRefusal(mandate, [inner(routeAt(2))], 2), null);
  /* Devnet's pool: the fee is its own transfer, exactly the table's share — zero here — and the sale goes through. */
  const pool = Keypair.generate().publicKey;
  const tRyn = Keypair.generate().publicKey;
  const dHeld = { mint: tRyn, program: TOKEN_PROGRAM_ID, dailyMax: 100_000n };
  const dMandate = { ...mandate, cluster: "devnet", terms: { ...terms, venue: { kind: "dlmm", pool }, heldCoin: dHeld } };
  const coinAccount = heldAccountOf(vault, dHeld);
  const swap2 = (amount) => {
    const keys = Array.from({ length: 16 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }));
    keys[LAYOUT.dlmmSwap2.pool] = { pubkey: pool, isSigner: false, isWritable: true };
    keys[LAYOUT.dlmmSwap2.source] = { pubkey: coinAccount, isSigner: false, isWritable: true };
    keys[LAYOUT.dlmmSwap2.receiver] = { pubkey: herWsol, isSigner: false, isWritable: true };
    keys[LAYOUT.dlmmSwap2.user] = { pubkey: vault, isSigner: true, isWritable: false };
    const data = Buffer.alloc(24);
    Buffer.from(DLMM_SWAP2).copy(data, 0);
    data.writeBigUInt64LE(amount, LAYOUT.dlmmSwap2.inAmount);
    data.writeBigUInt64LE(1n, LAYOUT.dlmmSwap2.minOut);
    return new TransactionInstruction({ programId: DLMM_PROGRAM_ID, keys, data });
  };
  const fee = (amount) => feeTransferInstruction({ budgetMint: tRyn, budgetAccount: coinAccount, vault, fee: amount, decimals: 6 });
  assert.equal(agentSaleFeeRefusal(dMandate, [inner(fee(0n)), inner(swap2(4_999n))], 2), null, "no fee where the share is none");
  assert.match(agentSaleFeeRefusal(dMandate, [inner(fee(1n)), inner(swap2(4_998n))], 2) ?? "", /not the table's share/, "never more than the share");
  assert.match(agentSaleFeeRefusal(dMandate, [inner(fee(0n)), inner(swap2(1_000_000n))], 2) ?? "", /not the table's share/, "never less where it is something");
  assert.equal(agentSaleFeeRefusal(dMandate, [inner(fee(200n)), inner(swap2(999_800n))], 2), null, "2 bps of a million is 200");
  assert.ok(agentFeeAccount(tRyn).equals(fee(0n).keys[2].pubkey), "into Ryntra's account of the coin");
});
