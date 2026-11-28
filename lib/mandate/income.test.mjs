/**
 * The income policy: her income goes into her private balance by itself. The bytes, the policy, the agent's
 * signer and the plans her one approval signs; the chain's own answers are the devnet pass's
 * (`docs/research/ryntra-private-2026-11-27/city-434-devnet.json`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { agentTradeInstructions } from "./agent.ts";
import { agentFeeRaw, feeTransferInstruction, pairFeeBps, uncataloguedFacts } from "./fee.ts";
import { MAX_TRANSACTION_BYTES, fits, planEnable, planIncomeWithdraw, planStop, tokenAccountOf, unsignedTransaction, wireSize } from "./human.ts";
import {
  DEPOSIT_LAYOUT,
  INCOME_RESERVE_LAMPORTS,
  INCOME_RULE,
  INCOME_VAULT_INDEX,
  RING_PROGRAM_ID,
  RING_SOL_INTERFACE,
  incomeAccountOf,
  incomeDepositOf,
  incomeExecuteInstruction,
  incomeInner,
  incomePolicyOf,
  incomeTermsOf,
  incomeVaultOf,
  ownerHashOf,
  readUserRecord,
  ringCoinVault,
  ringDepositInstruction,
  ringTree,
  solIncomeAmount,
  userRecordOf,
} from "./income.ts";
import { instructionRefusal } from "./judge.ts";
import { incomeOnlyRefusal, tradeRefusal } from "./signer.server.ts";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, policyExecuteInstruction, readPolicyExecute, settingsSyncInstruction, ssaAddress, ALL_PERMISSIONS } from "./ssa.ts";
import { DLMM_PROGRAM_ID, DLMM_SWAP2, LAYOUT, mandatePolicy, payeeOf, proceedsAccountOf, termsRefusal } from "./terms.ts";

const K = (text) => new PublicKey(text);
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const NOW_S = BigInt(Math.floor(Date.now() / 1000));

/* The devnet stand's person and her record in the ring's registry, read from the chain 28.11 (public data). */
const STAND = K("G7FUp66pjy46QBHFtzB7ahqNTBZPvZrYjaqR7ogPxpsS");
const STAND_RECORD = Buffer.from(
  "01e07929297debb9f15610c684773740353396099ee5b4082a5cec8f62c58cd8e1fd05e7ee96f9cccdf1297d7b978f1d6cd8ce221df8ab0a29d7c03c9acc5dd2f8b004aa6810d29c6d0a7ad5cf3dd00283dd3631f5c6705d38e5fcb2c7701f65f1280d00",
  "hex",
);
/* The SDK's own `ShieldedAddress.ownerHash()` for the same wallet's keys (`@heliuslabs/spr@0.9.0-alpha`, devnet 28.11). */
const STAND_OWNER_HASH = "1b5ea9ee785d3a7d70526d802757abe089421e19688197fb427959c2a514ee93";

test("her owner hash from the chain's record is the SDK's own", () => {
  const read = readUserRecord(STAND_RECORD, STAND);
  assert.ok(read);
  assert.equal(hex(ownerHashOf(STAND, read.nullifier)), STAND_OWNER_HASH);
  /* Another wallet's record, or bytes that are not a record, give nothing. */
  assert.equal(readUserRecord(STAND_RECORD, Keypair.generate().publicKey), null);
  assert.equal(readUserRecord(STAND_RECORD.subarray(0, 99), STAND), null);
  const wrongKind = Buffer.from(STAND_RECORD);
  wrongKind[0] = 2;
  assert.equal(readUserRecord(wrongKind, STAND), null);
  /* The record's address is the registry's PDA of her wallet. */
  assert.equal(userRecordOf(STAND).toBase58(), "3g2rP7A7eDthkvNXSh4T5YzUyBYWvL58wPG7Aspd23r7");
});

test("the ring's accounts: the SOL interface, the default tree, a coin's vault", () => {
  assert.equal(RING_SOL_INTERFACE.toBase58(), "CiNmas621VuyofiDSrEPfTXHKrdZuB6jMKECyNiMpLXE");
  assert.ok(PublicKey.findProgramAddressSync([Buffer.from("sol_interface"), Uint8Array.of(0)], RING_PROGRAM_ID)[0].equals(RING_SOL_INTERFACE));
  assert.equal(ringTree().toBase58(), "777pvSGe5LaBd9nCczvE2FXEauiwtfGJ5XRpjKyniGor");
  const vault = ringCoinVault(K("9oAzLLVTTHDW587KyoHK5L5fmU9aDCcR1t3GoeycH1ne"));
  assert.equal(vault.address.toBase58(), "2vtA8VftywAoX8HUB43kyGyEhUTPj9KMHeVLhvtapcWn");
  assert.equal(vault.bump, 254);
});

/* ------------------------------------------------------------------ one person and her smart account */

const human = STAND;
const agent = Keypair.generate().publicKey;
const attacker = Keypair.generate().publicKey;
const settings = ssaAddress.settings(4242n);
const vault = ssaAddress.vault(settings, 0);
const budgetAccount = tokenAccountOf(vault, NATIVE_MINT);
const income = incomeTermsOf({ settings, owner: human, record: STAND_RECORD });
const incomePolicy = ssaAddress.policy(settings, 2n);
const coin = Keypair.generate().publicKey;
const pool = Keypair.generate().publicKey;
const incomeCoin = incomeAccountOf(income.vault, coin);
const incomeWrapped = incomeAccountOf(income.vault, NATIVE_MINT);
const terms = { human, agent, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 40_000_000n, slippageBps: 100, expiresAt: NOW_S + 86_400n, venue: { kind: "dlmm", pool }, income };
const mandate = { cluster: "devnet", terms, settings, vault, policy: ssaAddress.policy(settings, 1n), policySeed: 1n, budgetAccount, incomePolicy };

test("the income terms: the income vault, her owner hash, her wallet as the view tag", () => {
  assert.ok(income);
  assert.ok(income.vault.equals(ssaAddress.vault(settings, INCOME_VAULT_INDEX)));
  assert.ok(income.vault.equals(incomeVaultOf(settings)));
  assert.equal(hex(income.ownerHash), STAND_OWNER_HASH);
  assert.equal(hex(income.viewTag), hex(human.toBytes()));
  assert.equal(incomeTermsOf({ settings, owner: human, record: undefined }), null);
  /* Her money's payee and a sale's account move to the income vault; without income, her wallet as before. */
  assert.ok(payeeOf(terms).equals(income.vault));
  assert.ok(proceedsAccountOf(terms).equals(incomeWrapped));
  const { income: _income, ...plain } = terms;
  assert.ok(payeeOf(plain).equals(human));
  assert.ok(proceedsAccountOf(plain).equals(tokenAccountOf(human, NATIVE_MINT)));
  assert.equal(termsRefusal(terms, NOW_S), null);
  assert.match(termsRefusal({ ...terms, income: { ...income, viewTag: attacker.toBytes() } }, NOW_S), /her own private address/);
  assert.match(termsRefusal({ ...terms, income: { ...income, ownerHash: new Uint8Array(31) } }, NOW_S), /32 \+ 32 bytes/);
});

test("the ring's deposit: the SDK's bytes — one asset, one note, her view tag and owner hash, the amount, no memo", () => {
  const sol = ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: income.viewTag, amount: 10_000_000n });
  assert.ok(sol.programId.equals(RING_PROGRAM_ID));
  assert.equal(sol.data.length, DEPOSIT_LAYOUT.sol.size);
  assert.deepEqual([...sol.data.subarray(0, 5)], [15, 1, 0, 1, 0]);
  assert.equal(hex(sol.data.subarray(5, 37)), hex(human.toBytes()));
  assert.equal(hex(sol.data.subarray(37, 69)), STAND_OWNER_HASH);
  assert.equal(sol.data.readBigUInt64LE(69), 10_000_000n);
  assert.equal(sol.data[77], 0);
  assert.deepEqual(
    sol.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]),
    [
      [ringTree().toBase58(), false, true],
      [income.vault.toBase58(), true, true],
      [RING_PROGRAM_ID.toBase58(), false, false],
      [SystemProgram.programId.toBase58(), false, false],
      [RING_SOL_INTERFACE.toBase58(), false, true],
    ],
  );
  const spl = ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: income.viewTag, amount: 7n, coin: { mint: coin, program: TOKEN_PROGRAM_ID, source: incomeCoin } });
  assert.equal(spl.data.length, DEPOSIT_LAYOUT.coin.size);
  assert.deepEqual([...spl.data.subarray(0, 6)], [15, 1, 1, ringCoinVault(coin).bump, 1, 0]);
  assert.equal(spl.data.readBigUInt64LE(70), 7n);
  assert.deepEqual(
    spl.keys.slice(3).map((key) => key.pubkey.toBase58()),
    [TOKEN_PROGRAM_ID, coin, incomeCoin, ringCoinVault(coin).address].map(String),
  );
  assert.throws(() => ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: income.viewTag, amount: 0n }), /above zero/);
});

const innerOf = (ix) => ({ programId: ix.programId, accounts: ix.keys.map((key) => key.pubkey), data: ix.data });

test("the income policy: four rules, no spending limit, the income vault — and its bytes fit one transaction", () => {
  const policy = incomePolicyOf(income);
  assert.equal(policy.accountIndex, INCOME_VAULT_INDEX);
  assert.equal(policy.spendingLimits.length, 0);
  assert.equal(policy.constraints.length, 4);
  const facts = new Map();
  const coinMove = incomeInner(income, { kind: "coin", mint: coin, program: TOKEN_PROGRAM_ID, source: incomeCoin, amount: 5n });
  assert.deepEqual(coinMove.indices, [INCOME_RULE.depositCoin]);
  assert.equal(instructionRefusal(innerOf(coinMove.instructions[0]), policy.constraints[INCOME_RULE.depositCoin], facts), null);
  const solMove = incomeInner(income, { kind: "sol", amount: 9n });
  assert.deepEqual(solMove.indices, [INCOME_RULE.closeWrapped, INCOME_RULE.depositSol, INCOME_RULE.openWrapped]);
  solMove.instructions.forEach((ix, at) => assert.equal(instructionRefusal(innerOf(ix), policy.constraints[solMove.indices[at]], facts), null));
  /* Anyone else's private address, a second note, a transfer out, a close to someone else: no rule lets them through. */
  const other = Uint8Array.from(income.ownerHash);
  other[0] ^= 1;
  const toOther = ringDepositInstruction({ depositor: income.vault, ownerHash: other, viewTag: income.viewTag, amount: 5n, coin: { mint: coin, program: TOKEN_PROGRAM_ID, source: incomeCoin } });
  assert.match(instructionRefusal(innerOf(toOther), policy.constraints[INCOME_RULE.depositCoin], facts), /not the pinned ones/);
  const twoNotes = ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: income.viewTag, amount: 5n });
  twoNotes.data[3] = 2;
  assert.match(instructionRefusal(innerOf(twoNotes), policy.constraints[INCOME_RULE.depositSol], facts), /not the pinned ones/);
  const otherTag = ringDepositInstruction({ depositor: income.vault, ownerHash: income.ownerHash, viewTag: attacker.toBytes(), amount: 5n });
  assert.match(instructionRefusal(innerOf(otherTag), policy.constraints[INCOME_RULE.depositSol], facts), /not the pinned ones/);
  assert.match(instructionRefusal(innerOf(SystemProgram.transfer({ fromPubkey: income.vault, toPubkey: attacker, lamports: 1n })), policy.constraints[INCOME_RULE.depositSol], facts), /outside the mandate/);
  const closeToAttacker = new TransactionInstruction({ programId: TOKEN_PROGRAM_ID, keys: [incomeWrapped, attacker, income.vault].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.from([9]) });
  assert.match(instructionRefusal(innerOf(closeToAttacker), policy.constraints[INCOME_RULE.closeWrapped], facts), /account 1/);
  const openOther = createAssociatedTokenAccountIdempotentInstruction(income.vault, getAssociatedTokenAddressSync(NATIVE_MINT, attacker, true), attacker, NATIVE_MINT);
  assert.match(instructionRefusal(innerOf(openOther), policy.constraints[INCOME_RULE.openWrapped], facts), /account 1/);
  /* Her one signature writes it: within the packet (devnet: 842 bytes; with the vault's setup 1 029). */
  const create = settingsSyncInstruction({ settings, rentPayer: human, signers: [human], policyAccounts: [incomePolicy], actions: [{ kind: "policyCreate", create: { seed: 2n, policy, signers: [{ key: agent, permissions: ALL_PERMISSIONS }], threshold: 1, start: null, expiresAt: terms.expiresAt } }] });
  const size = wireSize(unsignedTransaction(human, [create], PublicKey.default.toBase58()));
  assert.ok(size <= MAX_TRANSACTION_BYTES, `${size} bytes`);
  assert.ok(size <= 900, `${size} bytes — the policy grew`);
});

test("the agent's income execution: for the income vault, and the deposit it made read back from the transaction", () => {
  const execution = incomeExecuteInstruction({ policy: incomePolicy, agent, income, move: { kind: "coin", mint: coin, program: TOKEN_PROGRAM_ID, source: incomeCoin, amount: 5n } });
  const view = readPolicyExecute({ programId: execution.programId, keys: execution.keys.map((key) => key.pubkey), data: execution.data }, INCOME_VAULT_INDEX);
  assert.ok(view.policy.equals(incomePolicy));
  assert.throws(() => readPolicyExecute({ programId: execution.programId, keys: execution.keys.map((key) => key.pubkey), data: execution.data }), /account index/);
  const top = [execution].map((ix) => ({ programId: ix.programId, keys: ix.keys.map((key) => key.pubkey), data: ix.data }));
  assert.deepEqual(incomeDepositOf(top, incomeCoin), { amount: 5n, vault: income.vault });
  assert.equal(incomeDepositOf(top, budgetAccount), null);
  const sol = incomeExecuteInstruction({ policy: incomePolicy, agent, income, move: { kind: "sol", amount: 9n } });
  assert.deepEqual(incomeDepositOf([{ programId: sol.programId, keys: sol.keys.map((key) => key.pubkey), data: sol.data }], incomeWrapped), { amount: 9n, vault: income.vault });
});

test("SOL a sale brings: what it brought at least, and the vault's own SOL over its reserve", () => {
  assert.equal(solIncomeAmount({ atLeast: 10_000_000n, vaultLamports: INCOME_RESERVE_LAMPORTS }), 10_000_000n);
  assert.equal(solIncomeAmount({ atLeast: 10_000_000n, vaultLamports: INCOME_RESERVE_LAMPORTS + 33n }), 10_000_033n);
  /* A vault under its reserve takes it back from the sale first: it never ends below rent. */
  assert.equal(solIncomeAmount({ atLeast: 10_000_000n, vaultLamports: 0n }), 10_000_000n - INCOME_RESERVE_LAMPORTS);
  assert.equal(solIncomeAmount({ atLeast: 100n, vaultLamports: 0n }), null);
});

/* ------------------------------------------------------------------ the signer: a devnet buy that pays the income vault */

const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
const tokenData = (mint, owner, amount = 0n) => Uint8Array.from([...mint.toBytes(), ...owner.toBytes(), ...u64(amount), ...new Array(93).fill(0)]);
const BLOCKHASH = PublicKey.default.toBase58();
const SIDES = { input: uncataloguedFacts(NATIVE_MINT.toBase58()), output: uncataloguedFacts(coin.toBase58()), nowMs: Date.now() };
const FEE_BPS = pairFeeBps(NATIVE_MINT.toBase58(), coin.toBase58(), SIDES);
const SIZE = 10_000_000n;
const FEE = agentFeeRaw(SIZE, FEE_BPS);
const MIN_OUT = 500n;

function swap2(receiver) {
  const keys = Array.from({ length: 11 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })); // the rules' places only: the real size is the devnet pass's
  keys[LAYOUT.dlmmSwap2.pool] = { pubkey: pool, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.source] = { pubkey: budgetAccount, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.receiver] = { pubkey: receiver, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.user] = { pubkey: vault, isSigner: true, isWritable: false };
  const data = Buffer.alloc(24);
  Buffer.from(DLMM_SWAP2).copy(data, 0);
  data.writeBigUInt64LE(SIZE - FEE, LAYOUT.dlmmSwap2.inAmount);
  data.writeBigUInt64LE(MIN_OUT, LAYOUT.dlmmSwap2.minOut);
  return new TransactionInstruction({ programId: DLMM_PROGRAM_ID, keys, data });
}
const feeIx = feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount, vault, fee: FEE, decimals: 9 });
const HOLDING = 3n;
const facts = new Map([
  [incomeCoin.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coin, income.vault, HOLDING) }],
  [userRecordOf(human).toBase58(), { owner: K("regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ"), data: Uint8Array.from(STAND_RECORD) }],
]);
const request = { facts, promisedOut: MIN_OUT, feeSides: SIDES };
const policy = mandatePolicy(terms, { vault, budgetAccount });
const messageOf = (instructions) => unsignedTransaction(agent, instructions, BLOCKHASH).message.serialize();
const deposit = (amount = HOLDING + MIN_OUT, over = {}) => incomeExecuteInstruction({ policy: over.policy ?? incomePolicy, agent, income: over.income ?? income, move: { kind: "coin", mint: coin, program: TOKEN_PROGRAM_ID, source: over.source ?? incomeCoin, amount } });
const trade = (income) => agentTradeInstructions({ mandate, venueInstruction: swap2(incomeCoin), fee: feeIx, holding: HOLDING, ...(income ? { income } : {}) });

test("the signer: a buy into the income vault with its deposit after the rule — signed; alone, its deposit to follow — signed", () => {
  assert.equal(tradeRefusal(messageOf(trade(deposit())), mandate, policy, request), null);
  /* Too large for the packet with it, the trade goes alone: the money waits in her own vault for the deposit that follows. */
  assert.equal(tradeRefusal(messageOf(trade()), mandate, policy, request), null);
  /* Less than it brought is fine (what is over the minimum waits for the next one); more is not. */
  assert.equal(tradeRefusal(messageOf(trade(deposit(MIN_OUT))), mandate, policy, request), null);
  assert.match(tradeRefusal(messageOf(trade(deposit(HOLDING + MIN_OUT + 1n))), mandate, policy, request), /more than the trade brought/);
  /* From another account, under another policy, to someone else's private address — refused. */
  const other = { ...income, ownerHash: Uint8Array.from(income.ownerHash).map((byte, at) => (at === 0 ? byte ^ 1 : byte)) };
  assert.match(tradeRefusal(messageOf(trade(deposit(undefined, { income: other }))), mandate, policy, request), /not the pinned ones/);
  assert.match(tradeRefusal(messageOf(trade(deposit(undefined, { policy: ssaAddress.policy(settings, 9n) }))), mandate, policy, request), /another policy|other than this mandate's trade/);
  const strangerCoin = incomeAccountOf(income.vault, Keypair.generate().publicKey);
  assert.match(tradeRefusal(messageOf(trade(deposit(undefined, { source: strangerCoin }))), mandate, policy, request), /not of the coin the trade brought/);
  /* Twice, or before the rule — refused. */
  /* Two deposits do not fit a packet by themselves: a lookup table of every account but the agent's makes them fit. */
  const twice = [...trade(deposit()), deposit()];
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [...new Map(twice.flatMap((ix) => ix.keys.filter((key) => !key.isSigner).map((key) => [key.pubkey.toBase58(), key.pubkey]))).values()] },
  });
  const twiceMessage = unsignedTransaction(agent, twice, BLOCKHASH, [table]).message.serialize();
  assert.match(tradeRefusal(twiceMessage, mandate, policy, { ...request, lookupTables: [table] }), /more than one income deposit/);
  const [budget, heap, ...rest] = trade(deposit());
  const rule = rest.at(-2);
  const execution = rest.at(-3);
  assert.match(tradeRefusal(messageOf([budget, heap, execution, rest.at(-1), rule]), mandate, policy, request), /before the trade and its rule/);
  /* Her private address changed since she signed: no deposit. */
  const changed = Buffer.from(STAND_RECORD);
  changed[40] ^= 1;
  const moved = { ...request, facts: new Map([...facts, [userRecordOf(human).toBase58(), { owner: K("regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ"), data: Uint8Array.from(changed) }]]) };
  assert.match(tradeRefusal(messageOf(trade(deposit())), mandate, policy, moved), /not the one her income policy names/);
  /* A mandate without income terms takes no deposit at all. */
  const { income: _i, ...plainTerms } = terms;
  const plain = { ...mandate, terms: plainTerms, incomePolicy: undefined };
  const herCoin = tokenAccountOf(human, coin);
  const plainFacts = new Map([[herCoin.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coin, human) }]]);
  const plainTrade = agentTradeInstructions({ mandate: plain, venueInstruction: swap2(herCoin), fee: feeIx, holding: 0n });
  assert.equal(tradeRefusal(messageOf(plainTrade), plain, mandatePolicy(plainTerms, { vault, budgetAccount }), { ...request, facts: plainFacts }), null);
  assert.match(tradeRefusal(messageOf([...plainTrade, deposit()]), plain, mandatePolicy(plainTerms, { vault, budgetAccount }), { ...request, facts: plainFacts }), /under another policy|other than this mandate's trade/);
});

test("the signer: a sale's SOL into the income vault — closed, deposited with the vault's own over its reserve, opened again", () => {
  const heldCoin = { mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 1_000_000n };
  const saleTerms = { ...terms, heldCoin };
  const salePolicy = ssaAddress.policy(settings, 2n);
  const sMandate = { ...mandate, terms: saleTerms, salePolicy, incomePolicy: ssaAddress.policy(settings, 3n) };
  const coinAccount = getAssociatedTokenAddressSync(coin, vault, true);
  const keys = Array.from({ length: 11 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })); // the rules' places only: the real size is the devnet pass's
  keys[LAYOUT.dlmmSwap2.pool] = { pubkey: pool, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.source] = { pubkey: coinAccount, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.receiver] = { pubkey: incomeWrapped, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.user] = { pubkey: vault, isSigner: true, isWritable: false };
  const sideFacts = { input: uncataloguedFacts(coin.toBase58()), output: uncataloguedFacts(NATIVE_MINT.toBase58()), nowMs: Date.now() };
  const saleFee = agentFeeRaw(1_000n, pairFeeBps(coin.toBase58(), NATIVE_MINT.toBase58(), sideFacts));
  const data = Buffer.alloc(24);
  Buffer.from(DLMM_SWAP2).copy(data, 0);
  data.writeBigUInt64LE(1_000n - saleFee, LAYOUT.dlmmSwap2.inAmount);
  data.writeBigUInt64LE(2_000_000n, LAYOUT.dlmmSwap2.minOut);
  const swap = new TransactionInstruction({ programId: DLMM_PROGRAM_ID, keys, data });
  const fee = feeTransferInstruction({ budgetMint: coin, budgetAccount: coinAccount, vault, fee: saleFee, decimals: 6 });
  const sFacts = new Map([
    [incomeWrapped.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(NATIVE_MINT, income.vault, 0n) }],
    [userRecordOf(human).toBase58(), { owner: K("regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ"), data: Uint8Array.from(STAND_RECORD) }],
  ]);
  const sRequest = { facts: sFacts, promisedOut: 2_000_000n, feeSides: sideFacts, incomeVaultLamports: INCOME_RESERVE_LAMPORTS + 7n };
  const solDeposit = (amount) => incomeExecuteInstruction({ policy: sMandate.incomePolicy, agent, income, move: { kind: "sol", amount } });
  const sale = (income) => agentTradeInstructions({ mandate: sMandate, venueInstruction: swap, fee, holding: 0n, side: "sell", ...(income ? { income } : {}) });
  const sPolicy = mandatePolicy(saleTerms, { vault, budgetAccount });
  assert.equal(tradeRefusal(messageOf(sale(solDeposit(2_000_007n))), sMandate, sPolicy, sRequest), null);
  assert.match(tradeRefusal(messageOf(sale(solDeposit(2_000_008n))), sMandate, sPolicy, sRequest), /more than the trade brought/);
  assert.equal(tradeRefusal(messageOf(sale()), sMandate, sPolicy, sRequest), null);
});

test("the signer: the deposit that follows — what waits in the income vault, and nothing else", () => {
  const waiting = new Map([...facts, [incomeCoin.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenData(coin, income.vault, 777n) }]]);
  const only = (instructions) => messageOf(instructions);
  assert.equal(incomeOnlyRefusal(only([deposit(777n)]), mandate, { facts: waiting }), null);
  assert.equal(incomeOnlyRefusal(only([deposit(700n)]), mandate, { facts: waiting }), null);
  assert.match(incomeOnlyRefusal(only([deposit(778n)]), mandate, { facts: waiting }), /more than the trade brought/);
  assert.match(incomeOnlyRefusal(only([deposit(777n), deposit(1n)]), mandate, { facts: waiting }), /more than one income deposit/);
  assert.match(incomeOnlyRefusal(only([deposit(777n), SystemProgram.transfer({ fromPubkey: agent, toPubkey: attacker, lamports: 1n })]), mandate, { facts: waiting }), /other than the income deposit/);
  assert.match(incomeOnlyRefusal(only([]), mandate, { facts: waiting }), /no income deposit/);
  const stranger = Uint8Array.from(income.ownerHash).map((byte, at) => (at === 1 ? byte ^ 1 : byte));
  assert.match(incomeOnlyRefusal(only([deposit(777n, { income: { ...income, ownerHash: stranger } })]), mandate, { facts: waiting }), /not the pinned ones/);
  const { income: _i, ...plainTerms } = terms;
  assert.match(incomeOnlyRefusal(only([deposit(777n)]), { ...mandate, terms: plainTerms, incomePolicy: undefined }, { facts: waiting }), /does not go private/);
});

/* ------------------------------------------------------------------ her one approval, her stop */

const config = { smartAccountIndex: 4241n, creationFee: 0n, treasury: Keypair.generate().publicKey };

test("her one approval: the budget, the mandate and the income policy — every transaction within the packet", () => {
  const plan = planEnable({ cluster: "devnet", terms, account: { kind: "absent", config }, fund: 40_000_000n, nowSeconds: NOW_S, receiveMints: [coin], agentFeeLamports: 10_000_000n });
  assert.ok(plan.mandate.incomePolicy?.equals(ssaAddress.policy(settings, 2n)));
  assert.ok(plan.transactions.length >= 2 && plan.transactions.length <= 4);
  for (const instructions of plan.transactions) assert.ok(fits(human, instructions));
  const all = plan.transactions.flat();
  /* Her coin's account is the income vault's, not her wallet's; the wrapped SOL account and the reserve are the vault's. */
  const opened = all.filter((ix) => ix.programId.toBase58() === "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL").map((ix) => ix.keys[1].pubkey.toBase58());
  assert.ok(opened.includes(incomeCoin.toBase58()) && opened.includes(incomeWrapped.toBase58()));
  assert.ok(!opened.includes(tokenAccountOf(human, coin).toBase58()));
  assert.ok(all.some((ix) => ix.programId.equals(SystemProgram.programId) && ix.keys[1]?.pubkey.equals(income.vault) && ix.data.readBigUInt64LE(4) === INCOME_RESERVE_LAMPORTS));
  /* Without income: no income policy, as before. */
  const { income: _income, ...plainTerms } = terms;
  const plain = planEnable({ cluster: "devnet", terms: plainTerms, account: { kind: "absent", config }, fund: 40_000_000n, nowSeconds: NOW_S, receiveMints: [coin], agentFeeLamports: 10_000_000n });
  assert.equal(plain.mandate.incomePolicy, undefined);
  assert.ok(plain.transactions.length < plan.transactions.length);
});

test("her stop removes the income policy too, and empties the income vault to her", () => {
  const [stop] = planStop(mandate);
  assert.ok(stop.keys.some((key) => key.pubkey.equals(incomePolicy)));
  const instructions = planIncomeWithdraw(mandate, { coins: [{ mint: coin, program: TOKEN_PROGRAM_ID, decimals: 6, balance: 12n }], wrapped: true, lamports: INCOME_RESERVE_LAMPORTS });
  const execution = instructions.at(-1);
  const view = execution.data;
  assert.equal(view[8], INCOME_VAULT_INDEX);
  assert.ok(fits(human, instructions));
  assert.deepEqual(planIncomeWithdraw({ ...mandate, terms: { ...terms, income: undefined } }, { coins: [], wrapped: true, lamports: 1n }), []);
});

test("a v0 message the signer reads names the income execution after the trade", () => {
  const tx = new VersionedTransaction(new TransactionMessage({ payerKey: agent, recentBlockhash: BLOCKHASH, instructions: [...trade(deposit())] }).compileToV0Message());
  assert.ok(tx.message.compiledInstructions.length >= 5);
  void policyExecuteInstruction;
});

test("her copy: a sale's money pays the income vault, and the copy's record keeps her income terms", async () => {
  const { copyRowOf, copyMandateOf, parseCopyRow } = await import("../wallet-watch/copy-money.ts");
  const { copySalePolicyOf } = await import("./terms.ts");
  const copyTerms = { ...terms, copyCoins: [{ mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 5_000n, pool }] };
  const plan = planEnable({ cluster: "devnet", terms: copyTerms, account: { kind: "absent", config }, fund: 1n, nowSeconds: NOW_S, agentFeeLamports: 1n });
  assert.ok(plan.mandate.incomePolicy);
  for (const instructions of plan.transactions) assert.ok(fits(human, instructions));
  const { COPY_BOUNDS } = await import("../wallet-watch/copy-agent.ts");
  const row = copyRowOf({ mandate: plan.mandate, leader: attacker.toBase58(), sharePct: 10, boundPct: COPY_BOUNDS[0], nowIso: new Date().toISOString() });
  assert.equal(row.mandate.incomeHash, STAND_OWNER_HASH);
  const again = copyMandateOf(parseCopyRow(JSON.parse(JSON.stringify(row))), agent);
  assert.ok(again.incomePolicy.equals(plan.mandate.incomePolicy));
  assert.equal(hex(again.terms.income.ownerHash), STAND_OWNER_HASH);
  const sale = copySalePolicyOf(again.terms, { vault, budgetAccount }, 0);
  const pinned = sale.constraints.flatMap((rule) => rule.accounts.flatMap((account) => (account.rule.kind === "keys" ? account.rule.keys.map(String) : [])));
  assert.ok(pinned.includes(incomeWrapped.toBase58()));
  assert.ok(!pinned.includes(tokenAccountOf(human, NATIVE_MINT).toBase58()));
});

/* ------------------------------------------------------------------ her stop's income, against a chain read in a test */

const SSA = K("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
const TOKEN_2022 = K("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const policyData = (seed, extra = []) => {
  const out = Buffer.alloc(8 + 32 + 8 + 1 + 8 + 8 + 4 + 33 + 2);
  Buffer.from([222, 135, 7, 163, 235, 177, 33, 68]).copy(out, 0);
  settings.toBuffer().copy(out, 8);
  out.writeBigUInt64LE(seed, 40);
  out.writeUInt32LE(1, 65);
  agent.toBuffer().copy(out, 69);
  out[101] = 7;
  out.writeUInt16LE(1, 102);
  return Buffer.concat([out, ...extra]);
};
const settingsData = (counter) => {
  const out = Buffer.alloc(8 + 16 + 32 + 2 + 4 + 8 + 8 + 1 + 8 + 1 + 4 + 33 + 1 + 9);
  Buffer.from([223, 179, 163, 190, 177, 224, 67, 173]).copy(out, 0);
  out.writeUInt16LE(1, 56);
  out[78] = 0;
  out.writeUInt32LE(1, 88);
  human.toBuffer().copy(out, 92);
  out[124] = 7;
  out[126] = 1;
  out.writeBigUInt64LE(counter, 127);
  return out;
};
const tokenAccount = (mint, amount, state = 1) => {
  const data = Buffer.alloc(165);
  mint.toBuffer().copy(data, 0);
  income.vault.toBuffer().copy(data, 32);
  data.writeBigUInt64LE(amount, 64);
  data[108] = state;
  return data;
};
function chainOf(accounts, tokens) {
  return {
    async getMultipleAccountsInfo(keys) {
      return keys.map((key) => accounts.get(key.toBase58()) ?? null);
    },
    async getTokenAccountsByOwner(_owner, { programId }) {
      return { value: tokens.filter((entry) => entry.program.equals(programId)).map((entry) => ({ pubkey: entry.pubkey, account: { data: entry.data, owner: entry.program } })) };
    },
  };
}

test("her stop: the income policy off; the income vault home only when no other income policy stands — and only what moves safely", async () => {
  const { incomeStopParts } = await import("./service.server.ts");
  const mine = ssaAddress.policy(settings, 3n);
  const other = ssaAddress.policy(settings, 5n);
  const wrappedBytes = [RING_PROGRAM_ID.toBuffer(), incomeWrapped.toBuffer()];
  const sale = ssaAddress.policy(settings, 4n); // a sale's policy: names the income vault's wSOL (its money lands there), never the ring
  const frozen = Keypair.generate().publicKey;
  const hooked = Keypair.generate().publicKey;
  const accounts = new Map([
    [settings.toBase58(), { owner: SSA, data: settingsData(5n) }],
    [mine.toBase58(), { owner: SSA, data: policyData(3n, wrappedBytes) }],
    [other.toBase58(), { owner: SSA, data: policyData(5n, wrappedBytes) }],
    [sale.toBase58(), { owner: SSA, data: policyData(4n, [incomeWrapped.toBuffer()]) }],
    [income.vault.toBase58(), { owner: SystemProgram.programId, data: Buffer.alloc(0), lamports: Number(INCOME_RESERVE_LAMPORTS) }],
    [incomeWrapped.toBase58(), { owner: TOKEN_PROGRAM_ID, data: tokenAccount(NATIVE_MINT, 0n) }],
    [coin.toBase58(), { owner: TOKEN_PROGRAM_ID, data: Buffer.from([...new Array(44).fill(0), 6, ...new Array(37).fill(0)]) }],
  ]);
  const tokens = [
    { pubkey: incomeCoin, program: TOKEN_PROGRAM_ID, data: tokenAccount(coin, 12n) },
    { pubkey: incomeAccountOf(income.vault, frozen), program: TOKEN_PROGRAM_ID, data: tokenAccount(frozen, 5n, 2) },
    { pubkey: incomeAccountOf(income.vault, hooked, TOKEN_2022), program: TOKEN_2022, data: tokenAccount(hooked, 5n) },
  ];
  /* Another income policy stands: her policy goes, the vault stays. */
  const both = await incomeStopParts(chainOf(accounts, tokens), { owner: human, settings }, mine);
  assert.equal(both.remove.length, 1);
  assert.equal(both.home.length, 0);
  /* The last one: the vault comes home — her coin and the wrapped account, never the frozen one or a Token-2022 coin. */
  accounts.delete(other.toBase58());
  const last = await incomeStopParts(chainOf(accounts, tokens), { owner: human, settings }, mine);
  assert.equal(last.remove.length, 1);
  assert.ok(last.home.length >= 1 && fits(human, last.home));
  const named = last.home.flatMap((ix) => ix.keys.map((key) => key.pubkey.toBase58()));
  assert.ok(named.includes(incomeCoin.toBase58()) && named.includes(incomeWrapped.toBase58()));
  assert.ok(!named.includes(incomeAccountOf(income.vault, frozen).toBase58()));
  assert.ok(!named.includes(incomeAccountOf(income.vault, hooked, TOKEN_2022).toBase58()));
  /* A policy of another account, or one that names no income vault, is not hers to remove. */
  const stranger = await incomeStopParts(chainOf(new Map([...accounts, [mine.toBase58(), { owner: SSA, data: policyData(3n) }]]), tokens), { owner: human, settings }, mine);
  assert.equal(stranger.remove.length, 0);
});
