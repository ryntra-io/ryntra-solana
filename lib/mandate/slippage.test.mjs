import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair } from "@solana/web3.js";

import { chainRefusal, mandateOf } from "./book.server.ts";
import { planEnable, tokenAccountOf } from "./human.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, dataConstraintBytes, ssaAddress } from "./ssa.ts";
import { SLIPPAGE_DEFAULT_BPS, SLIPPAGE_MAX_BPS, mandatePolicy, slippageHeldRefusal, slippageOfRecord, slippageSigns } from "./terms.ts";
import { SLIPPAGE_PICKS, SLIPPAGE_RISK_BPS, slippagePct, slippageRisky, slippageShown, slippageTyped } from "../../terminal/agents/slippage.ts";
import { AGENTS } from "../../terminal/agents/words.ts";

/* The slippage of her agent's trades is hers — no bound she did not set. */

test("any whole number of basis points under the whole trade is hers to sign", () => {
  for (const bps of [1, 50, 100, 300, 2_500, SLIPPAGE_MAX_BPS]) assert.equal(slippageSigns(bps), true, String(bps));
  for (const bps of [0, -1, 1.5, 10_000, Number.NaN]) assert.equal(slippageSigns(bps), false, String(bps));
  assert.equal(SLIPPAGE_DEFAULT_BPS, 100, "1 % when she picks none, as every budget before");
  for (const bps of SLIPPAGE_PICKS) assert.equal(slippageSigns(bps), true, `the ready pick ${bps}`);
});

test("a budget's record names her slippage; a record of before names none and is the 1 % it was signed with", () => {
  assert.equal(slippageOfRecord({}), 100);
  assert.equal(slippageOfRecord({ slippageBps: undefined }), 100);
  assert.equal(slippageOfRecord({ slippageBps: "300" }), 300);
  assert.equal(slippageOfRecord({ slippageBps: "9999" }), 9_999);
  for (const bad of ["0", "10000", "1.5", "-1", "", " 300", "3e2", "abc"]) assert.equal(slippageOfRecord({ slippageBps: bad }), null, bad);
});

test("her own figure is typed in per cent and read back in per cent", () => {
  assert.equal(slippageTyped("2"), 200);
  assert.equal(slippageTyped("2,5"), 250);
  assert.equal(slippageTyped("0.75 %"), 75);
  assert.equal(slippageTyped("99.99"), 9_999);
  for (const bad of ["", "0", "100", "abc", "1.234", "-1"]) assert.equal(slippageTyped(bad), null, bad);
  assert.equal(slippagePct(50), "0.5%");
  assert.equal(slippagePct(100), "1%");
  assert.equal(slippagePct(1_250), "12.5%");
  assert.equal(slippagePct(50, "uk"), "0,5%");
  assert.equal(slippagePct(75, "uk"), "0,75%");
});

test("«Own» with no figure she may sign gives nothing — never the figure typed before it", () => {
  assert.equal(slippageShown(true, "2,5", 100), 250);
  for (const bad of ["", "0", "100", "abc"]) assert.equal(slippageShown(true, bad, 100), null, bad);
  assert.equal(slippageShown(false, "abc", 300), 300, "a ready pick is the pick, whatever the field holds");
});

test("a high slippage is said in one line before her signature, EN and UK — no bound on it", () => {
  assert.equal(SLIPPAGE_RISK_BPS, 500);
  for (const bps of [null, 50, 100, 300, 500]) assert.equal(slippageRisky(bps), false, String(bps));
  for (const bps of [501, 1_000, SLIPPAGE_MAX_BPS]) assert.equal(slippageRisky(bps), true, String(bps));
  assert.equal(slippageSigns(SLIPPAGE_MAX_BPS), true, "the line warns, it does not refuse");
  assert.match(AGENTS.en.slippageRisk("10%"), /^With 10% slippage a trade can fill far below the price/u);
  assert.match(AGENTS.uk.slippageRisk("10%"), /^З прослизанням 10% угода може пройти значно нижче ціни/u);
});

/* ------------------------------------------------------------------ the slippage of her policy's bytes */

const NOW_S = 1_800_000_000n;
const human = Keypair.generate().publicKey;
const agent = Keypair.generate().publicKey;
const config = { smartAccountIndex: 41n, creationFee: 0n, treasury: Keypair.generate().publicKey };
const jupiterTerms = (slippageBps) => ({ human, agent, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 100_000_000n, slippageBps, expiresAt: NOW_S + 7n * 86_400n, venue: { kind: "jupiter" } });
/** Every byte her wallet is asked to sign to the smart account program, start to end. */
const signedBytes = (slippageBps) =>
  Buffer.concat(
    planEnable({ cluster: "mainnet", terms: jupiterTerms(slippageBps), account: { kind: "absent", config }, fund: 100_000_000n, nowSeconds: NOW_S, agentFeeLamports: 5_000_000n })
      .transactions.flat()
      .filter((ix) => ix.programId.equals(SSA_PROGRAM_ID))
      .map((ix) => ix.data),
  );

test("the slippage her wallet signs is read from the policy's own bytes — every Jupiter route carries it, and only hers", () => {
  assert.equal(slippageHeldRefusal(signedBytes(300), 300), null);
  assert.equal(slippageHeldRefusal(signedBytes(SLIPPAGE_MAX_BPS), SLIPPAGE_MAX_BPS), null);
  assert.equal(slippageHeldRefusal(signedBytes(9_999), 300), "a slippage she did not pick");
  assert.equal(slippageHeldRefusal(signedBytes(300), SLIPPAGE_DEFAULT_BPS), "a slippage she did not pick");
  /* A route rule with its slippage rule cut out: the route trades with no slippage of hers. */
  const policy = mandatePolicy(jupiterTerms(300), { vault: Keypair.generate().publicKey, budgetAccount: Keypair.generate().publicKey });
  const cut = Buffer.concat(policy.constraints.flatMap((constraint) => constraint.data.filter((rule) => rule.value.kind !== "u16" || rule.operator !== "lessThanOrEqualTo").map(dataConstraintBytes)));
  assert.equal(slippageHeldRefusal(cut, 300), "a route of the policy without her slippage");
});

/* ------------------------------------------------------------------ the book reads the chain's policy */

const u16 = (n) => [n & 255, n >> 8];
const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const settingsData = (signers) =>
  Uint8Array.from([223, 179, 163, 190, 177, 224, 67, 173, ...new Array(16).fill(0), ...new Array(32).fill(0), ...u16(1), ...u32(0), ...u64(0), ...u64(0), 0, ...u64(0), 255, ...u32(signers.length), ...signers.flatMap((key) => [...key.toBytes(), 7]), 0, 1, ...u64(2)]);

test("the book takes a budget only when the policy on chain holds the slippage its record names — the record's word alone is never enough", async () => {
  const pool = Keypair.generate().publicKey;
  const gate = { open: true, network: "devnet", pool, agent };
  const owner = Keypair.generate().publicKey;
  const settings = ssaAddress.settings(901n);
  const vault = ssaAddress.vault(settings, 0);
  const base = { owner: owner.toBase58(), settings: settings.toBase58(), vault: vault.toBase58(), policy: ssaAddress.policy(settings, 1n).toBase58(), budget: tokenAccountOf(vault, NATIVE_MINT).toBase58(), perTrade: "10000000", perDay: "20000000", expiresAt: String(Number(NOW_S) + 29 * 86_400) };
  /* The policy as the program keeps it: its head, then the rules exactly as her wallet wrote them. */
  const chainWith = (record, slippageBps) => {
    const mandate = mandateOf({ record }, gate);
    const policy = mandatePolicy({ ...mandate.terms, venue: { kind: "jupiter" }, slippageBps }, mandate);
    const rules = Buffer.concat(policy.constraints.flatMap((constraint) => constraint.data.map(dataConstraintBytes)));
    const head = Uint8Array.from([222, 135, 7, 163, 235, 177, 33, 68, ...settings.toBytes(), ...u64(1), 255, ...u64(0), ...u64(0), ...u32(1), ...agent.toBytes(), 7, ...u16(1), ...new Array(64).fill(0)]);
    const keys = policy.constraints.flatMap((constraint) => constraint.accounts.flatMap((account) => (account.rule.kind === "keys" ? account.rule.keys.map((key) => [...key.toBytes()]) : []))).flat();
    const numbers = [BigInt(record.perTrade), BigInt(record.perDay), BigInt(record.expiresAt)].flatMap((n) => [3, ...u64(n)]);
    return {
      getAccountInfo: async (key) => {
        if (key.toBase58() === record.policy) return { owner: SSA_PROGRAM_ID, data: Buffer.concat([head, Uint8Array.from(keys), Uint8Array.from(numbers), rules]), lamports: 1, executable: false };
        if (key.toBase58() === record.settings) return { owner: SSA_PROGRAM_ID, data: settingsData([owner]), lamports: 1, executable: false };
        return null;
      },
    };
  };
  const mine = { ...base, slippageBps: "300" };
  assert.equal(await chainRefusal(mine, gate, chainWith(mine, 300)), null, "the record and the policy hold the same 3 %");
  assert.equal(await chainRefusal(mine, gate, chainWith(mine, 9_999)), "the slippage is not the policy's", "a record that says 3 % over a policy that lets the trade slip to nothing");
  assert.equal(await chainRefusal(base, gate, chainWith(base, 300)), "the slippage is not the policy's", "a record of before is the 1 % it was signed with");
  assert.equal(await chainRefusal(base, gate, chainWith(base, SLIPPAGE_DEFAULT_BPS)), null);
});
