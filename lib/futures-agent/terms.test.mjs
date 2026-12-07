// Run from repo root: node --test lib/futures-agent/terms.test.mjs
//
// The futures agent's terms (her numbers, no ceiling of ours), its addresses, the return policy that is the only way the
// agent's key acts for the vault, Phoenix's registration of the vault held byte for byte, and the seal between a review
// and its relay. Offline: Phoenix's builds come from `fixtures/phoenix.json` (recorded by `fixtures/record.mjs`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildDelegateTraderIx } from "@ellipsis-labs/rise";
import { Keypair, PublicKey } from "@solana/web3.js";

import { ssaAddress, TOKEN_PROGRAM_ID } from "../mandate/ssa.ts";
import { traderAccountOf } from "../phoenix/collateral.ts";
import { FUTURES_VAULT_FIRST, FUTURES_VAULT_LAST, futuresAccountsOf, PHOENIX, PHOENIX_USD, USDC } from "./accounts.ts";
import { EMBER, RETURN, TAG, delegateInstruction, returnPolicyOf, toHerInstruction } from "./policy.ts";
import { checkVaultRegister, registerSendBody } from "./register.ts";
import { issueSeal, readSeal } from "./seal.ts";
import { FUTURES_MARGIN_MIN_MICRO, termEnd, termsFromJson, termsJson, termsRefusal } from "./terms.ts";

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const human = new PublicKey(FIX.human);
const agent = new PublicKey(FIX.agent);
const settings = new PublicKey(FIX.settings);
const NOW = 1_800_000_000n;

const terms = (over = {}) => ({ human, agent, symbol: "SOL", marginMicro: 50_000_000n, leverage: 3, stopPercent: 5, takePercent: null, side: "auto", expiresAt: NOW + 86_400n, ...over });

test("her numbers stand as she writes them: any sum, any leverage the market takes, any term — no ceiling of ours", () => {
  assert.equal(termsRefusal(terms(), NOW), null);
  assert.equal(termsRefusal(terms({ marginMicro: 10n ** 15n }), NOW), null, "a million million dollars is hers to sign");
  assert.equal(termsRefusal(terms({ leverage: 25 }), NOW, 25), null, "the market's most");
  assert.equal(termsRefusal(terms({ expiresAt: NOW + 3650n * 86_400n }), NOW), null, "ten years");
  assert.equal(termsRefusal(terms({ stopPercent: 99.5, takePercent: 0.01 }), NOW), null);
});

test("what refuses is only the protocol's or arithmetic's", () => {
  assert.match(termsRefusal(terms({ marginMicro: FUTURES_MARGIN_MIN_MICRO - 1n }), NOW), /deposit/);
  assert.match(termsRefusal(terms({ leverage: 26 }), NOW, 25), /25×/);
  assert.match(termsRefusal(terms({ leverage: 2.5 }), NOW), /whole/);
  assert.match(termsRefusal(terms({ stopPercent: 0 }), NOW), /stop/);
  assert.match(termsRefusal(terms({ stopPercent: 100 }), NOW), /stop/);
  assert.match(termsRefusal(terms({ takePercent: 120 }), NOW), /take/);
  assert.match(termsRefusal(terms({ expiresAt: NOW }), NOW), /ended/);
  assert.match(termsRefusal(terms({ agent: human }), NOW), /agent/);
  assert.match(termsRefusal(terms({ symbol: "sol-perp" }), NOW), /market/);
});

test("the terms keep their shape through JSON, and a broken JSON is no terms", () => {
  const back = termsFromJson(termsJson(terms({ takePercent: 12.5, side: "short" })));
  assert.ok(back);
  assert.equal(back.marginMicro, 50_000_000n);
  assert.equal(back.takePercent, 12.5);
  assert.equal(back.side, "short");
  assert.ok(back.human.equals(human));
  assert.equal(termsFromJson({ ...termsJson(terms()), margin: "-1" }), null);
  assert.equal(termsFromJson({ ...termsJson(terms()), side: "sideways" }), null);
  assert.equal(termEnd(NOW, 7), NOW + 7n * 86_400n);
});

test("each agent lives in a vault of its own, in a band apart from every other vault of her account", () => {
  assert.equal(FUTURES_VAULT_FIRST, 60);
  assert.equal(FUTURES_VAULT_LAST, 98);
  const accounts = futuresAccountsOf(settings, human, 1n, 60);
  assert.ok(accounts.vault.equals(ssaAddress.vault(settings, 60)));
  assert.equal(FIX.register.traderPda, traderAccountOf(accounts.vault.toBase58()), "Phoenix registers the trader account of exactly this vault");
  assert.equal(accounts.trader.toBase58(), traderAccountOf(accounts.vault.toBase58()));
  assert.equal(PublicKey.isOnCurve(accounts.vault.toBytes()), false, "a program address: no key signs for it");
  assert.notEqual(futuresAccountsOf(settings, human, 1n, 61).vault.toBase58(), accounts.vault.toBase58());
  assert.throws(() => futuresAccountsOf(settings, human, 1n, 1), /vault 60 to 98/);
  assert.throws(() => futuresAccountsOf(settings, human, 1n, 99), /vault 60 to 98/);
});

test("the return policy: five rules, every account that matters pinned — USDC only to her own account, the delegate only back to the vault", () => {
  const accounts = futuresAccountsOf(settings, human, 1n, 60);
  const policy = returnPolicyOf(accounts);
  assert.equal(policy.accountIndex, 60);
  assert.equal(policy.constraints.length, 5);
  const keysAt = (rule, index) => rule.accounts.find((entry) => entry.index === index)?.rule.keys.map((key) => key.toBase58());
  const toHer = policy.constraints[RETURN.toHer];
  assert.ok(toHer.programId.equals(TOKEN_PROGRAM_ID));
  assert.deepEqual(keysAt(toHer, 2), [accounts.humanUsdc.toBase58()], "the receiver is her own USDC account and nothing else");
  /* The source and the authority are the vault's by force (the vault is the only signer inside an execution): not pinned again. */
  assert.deepEqual(toHer.accounts.map((entry) => entry.index), [2]);
  assert.deepEqual(keysAt(policy.constraints[RETURN.withdraw], 4), [accounts.trader.toBase58()]);
  assert.deepEqual(keysAt(policy.constraints[RETURN.approve], 1), ["6ur7v6AXNpnHeEb6xuk7PyezvZ1i5GrgYyWZkNCpzbRz"], "the approval only ever to Ember's state");
  const handBack = policy.constraints[RETURN.handBack];
  assert.ok(handBack.programId.equals(PHOENIX));
  assert.deepEqual(keysAt(handBack, 5), [accounts.vault.toBase58()], "the new delegate can only be the vault");
  assert.deepEqual([...handBack.data[0].value.value], [...TAG.delegateTrader]);
  const withdraw = policy.constraints[RETURN.withdraw];
  assert.deepEqual(keysAt(withdraw, 7), [accounts.vaultPhoenixUsd.toBase58()], "Phoenix pays out into the vault's own account");
  assert.ok(policy.constraints[RETURN.unwrap].programId.equals(EMBER));
  assert.deepEqual([...policy.constraints[RETURN.unwrap].data[0].value.value], [...TAG.emberWithdraw, 1]);
  assert.deepEqual(policy.spendingLimits.map((limit) => limit.mint.toBase58()).sort(), [USDC.toBase58(), PHOENIX_USD.toBase58()].sort());
  assert.ok(policy.spendingLimits.every((limit) => limit.maxPerPeriod === (1n << 64n) - 1n), "the vault may lower them only through these rules — every way out lands with her");
  /* No rule deposits, swaps or names another delegate: no instruction of the policy carries a deposit's tag. */
  assert.ok(policy.constraints.every((rule) => !rule.data.some((entry) => Buffer.from(entry.value.value).subarray(0, 8).equals(Buffer.from(TAG.depositFunds)))));
});

test("the delegate's instruction is Phoenix's own, byte for byte (SDK `buildDelegateTraderIx`)", () => {
  const accounts = futuresAccountsOf(settings, human, 1n, 60);
  const ours = delegateInstruction(accounts, agent);
  const sdk = FIX.sdkDelegate;
  assert.equal(ours.programId.toBase58(), sdk.programId);
  assert.deepEqual(
    ours.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]),
    sdk.keys.map((key) => [key.pubkey, key.isSigner, key.isWritable]),
  );
  assert.equal(Buffer.from(ours.data).toString("base64"), sdk.data);
  assert.equal(typeof buildDelegateTraderIx, "function");
});

test("money home is TransferChecked from the vault's USDC to her own account, by the vault", () => {
  const accounts = futuresAccountsOf(settings, human, 1n, 60);
  const ix = toHerInstruction(accounts, 1_234_567n);
  assert.ok(ix.programId.equals(TOKEN_PROGRAM_ID));
  assert.equal(ix.data[0], 12);
  assert.equal(Buffer.from(ix.data).readBigUInt64LE(1), 1_234_567n);
  assert.equal(ix.data[9], 6);
  assert.deepEqual(ix.keys.map((key) => key.pubkey.toBase58()), [accounts.vaultUsdc, USDC, accounts.humanUsdc, accounts.vault].map(String));
});

test("Phoenix's registration of the vault: her wallet pays, the vault is only named, the onboarder switches it on — anything else is refused", () => {
  const vault = futuresAccountsOf(settings, human, 1n, 60).vault.toBase58();
  const good = checkVaultRegister(FIX.register, human.toBase58(), vault);
  assert.deepEqual(good, { ok: true, registers: true, onboarder: FIX.register.traderOnboarder });
  const copy = () => JSON.parse(JSON.stringify(FIX.register));
  const otherPayer = copy();
  otherPayer.txFeePayer = Keypair.generate().publicKey.toBase58();
  assert.equal(checkVaultRegister(otherPayer, human.toBase58(), vault).ok, false);
  const signingVault = copy();
  signingVault.instructions[0].keys[4].isSigner = true;
  assert.deepEqual(checkVaultRegister(signingVault, human.toBase58(), vault), { ok: false, reason: "registration" });
  const withBits = copy();
  withBits.instructions[0].data[12] = 1;
  assert.deepEqual(checkVaultRegister(withBits, human.toBase58(), vault), { ok: false, reason: "registration" });
  const oneOff = copy();
  oneOff.instructions[1].data[13] = 0;
  assert.deepEqual(checkVaultRegister(oneOff, human.toBase58(), vault), { ok: false, reason: "capabilities" });
  const extra = copy();
  extra.instructions.push(extra.instructions[1]);
  assert.deepEqual(checkVaultRegister(extra, human.toBase58(), vault), { ok: false, reason: "instructions" });
  assert.equal(checkVaultRegister(FIX.register, vault, vault).ok, false, "the vault never pays");
  assert.deepEqual(registerSendBody("WIRE", human.toBase58(), vault), { transaction: "WIRE", traderAuthority: vault, txFeePayer: human.toBase58(), maxPositions: 32, traderPdaIndex: 0, traderSubaccountIndex: 0 });
});

test("the seal: what was built is what is relayed — tampered, expired or keyless, refused", () => {
  const env = { BETA_TOKEN_SECRET: "a-secret-long-enough-for-the-seal" };
  const input = { owner: human.toBase58(), action: "enable", key: "f:mainnet:x:y", messages: ["a".repeat(64), "b".repeat(64)], register: { digest: "c".repeat(64), onboarder: agent.toBase58() } };
  const ticket = issueSeal(input, env, 1_000, 60_000);
  const read = readSeal(ticket, env, 2_000);
  assert.equal(read.ok, true);
  assert.deepEqual(read.seal.messages, input.messages);
  assert.deepEqual(readSeal(ticket, env, 70_000), { ok: false, code: "TICKET_EXPIRED" });
  const [payload, mac] = ticket.split(".");
  const forged = `${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, "base64url").toString()), owner: agent.toBase58() })).toString("base64url")}.${mac}`;
  assert.deepEqual(readSeal(forged, env, 2_000), { ok: false, code: "TICKET_INVALID" });
  assert.equal(issueSeal(input, {}, 1_000, 60_000), null);
  assert.deepEqual(readSeal(ticket, { BETA_TOKEN_SECRET: "another-secret-long-enough" }, 2_000), { ok: false, code: "TICKET_INVALID" });
});
