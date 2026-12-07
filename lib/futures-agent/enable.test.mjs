// Run from repo root: node --test lib/futures-agent/enable.test.mjs
//
// What her one approval carries (her money into the vault, the vault's deposit into Phoenix, the swap lock, the agent's
// key named the delegate, the return policy), what her stop carries, and the bounds over the agent's key: the Phoenix
// engine's own order check with the vault in the wallet's place, and the way home through the policy only. Offline: the
// SDK's instructions are the recorded ones (`fixtures/phoenix.json`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PublicKey, TransactionInstruction } from "@solana/web3.js";

import { fits } from "../mandate/human.ts";
import { SSA_PROGRAM_ID, policyExecuteInstruction, ssaAddress } from "../mandate/ssa.ts";
import { buildV1Wire, kitInstruction, readV1 } from "../solana/v1-tx.ts";
import { futuresAccountsOf } from "./accounts.ts";
import { futuresRefusal } from "./bounds.ts";
import { planEnable, planHerWithdraw, planStop, vaultCollateral } from "./enable.ts";
import { RETURN, TAG, delegateInstruction, toHerInstruction } from "./policy.ts";

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const human = new PublicKey(FIX.human);
const agentKey = new PublicKey(FIX.agent);
const settings = new PublicKey(FIX.settings);
const NOW = 1_800_000_000n;
const ix = (json) => new TransactionInstruction({ programId: new PublicKey(json.programId), keys: json.keys.map((key) => ({ pubkey: new PublicKey(key.pubkey), isSigner: key.isSigner, isWritable: key.isWritable })), data: Buffer.from(json.data, "base64") });
const big = (_key, value) => (value && typeof value === "object" && "$big" in value ? BigInt(value.$big) : value);
const steps = (json) => JSON.parse(JSON.stringify(json), big);

const terms = { human, agent: agentKey, symbol: "SOL", marginMicro: BigInt(FIX.margin), leverage: 3, stopPercent: 5, takePercent: 10, side: "auto", expiresAt: NOW + 7n * 86_400n };
const absent = { kind: "absent", config: { smartAccountIndex: 0n, creationFee: 0n, treasury: new PublicKey("11111111111111111111111111111111") } };
/* The account the fixtures were recorded for: the program's next index then. */
const present = { kind: "present", settings, state: { signers: [{ key: human, permissions: 7 }], threshold: 1, timeLock: 0, policySeed: null } };
const deposit = FIX.deposit.map(ix);
const createConditional = ix(FIX.createConditional);

const plan = () => planEnable({ terms, account: present, nowSeconds: NOW, maxLeverage: 25, deposit, createConditional, agentLamports: 10_000_000n, vaultIndex: 60 });

test("her one approval: every transaction fits a packet, she pays and signs alone", () => {
  const { transactions, agent } = plan();
  assert.ok(transactions.length >= 1 && transactions.length <= 3, `${transactions.length} transactions`);
  for (const instructions of transactions) {
    assert.ok(fits(human, instructions));
    for (const instruction of instructions) assert.ok(instruction.keys.every((key) => !key.isSigner || key.pubkey.equals(human)), "only her wallet signs");
  }
  assert.equal(agent.vaultIndex, 60);
  assert.equal(agent.vault.toBase58(), futuresAccountsOf(settings, human, 1n, 60).vault.toBase58());
});

test("as the vault, in her signature: the deposit for exactly her margin, the swap lock, and the agent's key named — nothing else", () => {
  const { transactions, agent } = plan();
  const all = transactions.flat();
  const executions = all.filter((instruction) => instruction.programId.equals(SSA_PROGRAM_ID) && instruction.data[8] === 60);
  assert.equal(executions.length, 1, "one execution of the vault");
  const execution = executions[0];
  /* The settings signer's execution reads as raw inner instructions: decode them the way the program does. */
  const inner = innerOf(execution);
  assert.deepEqual(inner.map((entry) => entry.programId.toBase58()), ["EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy", "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih", "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih"]);
  assert.equal(Buffer.from(inner[0].data.subarray(8)).readBigUInt64LE(0), terms.marginMicro, "Ember: exactly her margin");
  assert.equal(Buffer.from(inner[1].data.subarray(8)).readBigUInt64LE(0), terms.marginMicro, "Phoenix: exactly her margin");
  assert.equal(Buffer.from(inner[2].data.subarray(0, 8)).toString("hex"), "03f9759eed1f5a99", "the swap lock");
  assert.equal(Buffer.from(inner[2].data).at(-1), 0, "set=false: the delegate's swap is off");
  assert.deepEqual([...inner[3].data], [...TAG.delegateTrader]);
  assert.ok(inner[3].accounts[5].equals(agentKey), "the agent's key is the new delegate");
  assert.ok(inner[3].accounts[3].equals(agent.vault));
  /* Her USDC into the vault: exactly the margin, from her own account to the vault's. */
  const moves = all.filter((instruction) => instruction.programId.toBase58() === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  assert.equal(moves.length, 1);
  assert.equal(Buffer.from(moves[0].data).readBigUInt64LE(1), terms.marginMicro);
  assert.ok(moves[0].keys[0].pubkey.equals(agent.humanUsdc) && moves[0].keys[2].pubkey.equals(agent.vaultUsdc));
  /* The return policy in the same approval, the agent its one signer; and the agent's SOL. */
  const settingsChange = all.filter((instruction) => instruction.programId.equals(SSA_PROGRAM_ID) && Buffer.from(instruction.data.subarray(0, 8)).toString("hex") === Buffer.from([138, 209, 64, 163, 79, 67, 233, 76]).toString("hex"));
  assert.equal(settingsChange.length, 1);
  assert.ok(Buffer.from(settingsChange[0].data).includes(agentKey.toBuffer()), "the policy's signer is the agent's key");
  assert.ok(Buffer.from(settingsChange[0].data).includes(agent.humanUsdc.toBuffer()), "the policy pins her USDC account");
});

test("a new smart account is created in the same approval when she has none", () => {
  const { transactions } = planEnable({ terms, account: absent, nowSeconds: NOW, maxLeverage: 25, deposit: depositFor(1n), createConditional: null, agentLamports: 0n, vaultIndex: 60 });
  const first = transactions[0][0];
  assert.ok(first.programId.equals(SSA_PROGRAM_ID));
  assert.equal(Buffer.from(first.data.subarray(0, 8)).toString("hex"), Buffer.from([197, 102, 253, 231, 77, 84, 50, 17]).toString("hex"));
});

test("the SDK's deposit is held to her margin and the vault's own accounts — a changed amount or another owner is refused before her wallet", () => {
  const vault = futuresAccountsOf(settings, human, 1n, 60).vault;
  assert.equal(vaultCollateral("deposit", vault, terms.marginMicro, deposit).length, 2, "the SDK's account opening is dropped: she opens it");
  assert.throws(() => vaultCollateral("deposit", vault, terms.marginMicro + 1n, deposit), /not as built here/);
  assert.throws(() => vaultCollateral("deposit", futuresAccountsOf(settings, human, 1n, 61).vault, terms.marginMicro, deposit), /not as built here/);
  assert.throws(() => planEnable({ terms: { ...terms, marginMicro: terms.marginMicro + 1n }, account: present, nowSeconds: NOW, maxLeverage: 25, deposit, createConditional, agentLamports: 0n, vaultIndex: 60 }), /not as built here/);
});

test("a smart account another signs too, or with a time lock, is not hers alone: refused", () => {
  const shared = { ...present, state: { ...present.state, signers: [{ key: human, permissions: 7 }, { key: agentKey, permissions: 7 }], threshold: 2 } };
  assert.throws(() => planEnable({ terms, account: shared, nowSeconds: NOW, maxLeverage: 25, deposit, createConditional, agentLamports: 0n, vaultIndex: 60 }), /alone/);
  const locked = { ...present, state: { ...present.state, timeLock: 3600 } };
  assert.throws(() => planEnable({ terms, account: locked, nowSeconds: NOW, maxLeverage: 25, deposit, createConditional, agentLamports: 0n, vaultIndex: 60 }), /alone/);
});

test("her stop: the delegate back to the vault first, then the close — as the vault, signed by her alone", () => {
  const { agent } = plan();
  const close = FIX.close.instructions.map(ix).map((instruction) => withSigner(instruction, agentKey, agent.vault));
  /* Her own close goes straight to Phoenix, not through the builder: the first is Flight's here, so take Phoenix's cancel only. */
  const phoenixOnly = close.filter((instruction) => instruction.programId.toBase58() === "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
  const transactions = planStop(agent, phoenixOnly);
  assert.equal(transactions.length, 1);
  const inner = innerOf(transactions[0][0]);
  assert.deepEqual([...inner[0].data], [...TAG.delegateTrader]);
  assert.ok(inner[0].accounts[5].equals(agent.vault), "the key handed back to the vault");
  assert.throws(() => planStop(agent, [ix(FIX.close.instructions[0])]), /not Phoenix's own|signed by someone other/);
});

test("her own withdrawal, no Ryntra: out of Phoenix and every USDC to her own account, then the policy gone", () => {
  const { agent } = plan();
  const withdraw = FIX.withdraw.map(ix);
  const transactions = planHerWithdraw(agent, { freeMicro: 30_000_000n, vaultUsdcMicro: 5_000n, withdraw, removePolicy: true });
  const all = transactions.flat();
  assert.ok(all.every((instruction) => instruction.programId.equals(SSA_PROGRAM_ID)));
  const inner = innerOf(all[0]);
  const transfer = inner.at(-1);
  assert.equal(transfer.data[0], 12);
  assert.equal(Buffer.from(transfer.data).readBigUInt64LE(1), 30_005_000n, "what came out and what waited");
  assert.ok(transfer.accounts[2].equals(agent.humanUsdc));
  assert.throws(() => planHerWithdraw(agent, { freeMicro: 29_000_000n, vaultUsdcMicro: 0n, withdraw, removePolicy: false }), /not as built here/, "the SDK's withdrawal must be for exactly the amount");
});

/* ---------------------------------------------------------------- the bounds over the agent's key */

const agent = plan().agent;
const v1 = (instructions, payer = agentKey) =>
  readV1(Buffer.from(buildV1Wire({ owner: payer.toBase58(), instructions: instructions.map(kitInstruction), blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1, limits: { computeUnitLimit: 400_000, loadedAccountsDataSizeLimit: 32 * 1024 * 1024, priorityFeeLamports: 20_000n } }), "base64")).view;
const orderBounds = (which) => ({ kind: "order", steps: steps(FIX[which].steps), orderbook: FIX.market.orderbook, spline: FIX.market.spline, builder: FIX.builder, flightRoot: FIX.flightRoot });

test("the agent's open and close as the SDK built them pass the engine's own order check, the vault in the wallet's place", () => {
  assert.equal(futuresRefusal(v1(FIX.open.instructions.map(ix)), agent, orderBounds("open")), null);
  assert.equal(futuresRefusal(v1(FIX.close.instructions.map(ix)), agent, orderBounds("close")), null);
});

test("an order paid by another, a second signer, a step more, a heap or a fee over the ceiling — refused", () => {
  const open = FIX.open.instructions.map(ix);
  assert.match(futuresRefusal(v1(open, human), agent, orderBounds("open")), /does not pay/);
  const extra = [...open, toHerInstruction(agent, 1n)];
  assert.ok(futuresRefusal(v1(extra), agent, orderBounds("open")));
  assert.ok(futuresRefusal(v1(open.slice(0, 1)), agent, orderBounds("open")), "a step missing");
  const view = v1(open);
  assert.match(futuresRefusal({ ...view, config: { ...view.config, priorityFeeLamports: 10_000_000n } }, agent, orderBounds("open")), /ceiling/);
  assert.match(futuresRefusal({ ...view, config: { ...view.config, heapSize: 262_144 } }, agent, orderBounds("open")), /heap/);
});

const home = (instructions, indices) => policyExecuteInstruction({ policy: agent.policy, signer: agentKey, instructions, constraintIndices: indices, accountIndex: 60 });
const withdrawInner = () => vaultCollateral("withdraw", agent.vault, 30_000_000n, FIX.withdraw.map(ix));

test("the way home passes: out of Phoenix into the vault, USDC to her own account — no more than goes home", () => {
  const execution = home([...withdrawInner(), toHerInstruction(agent, 30_000_000n)], [RETURN.approve, RETURN.withdraw, RETURN.unwrap, RETURN.toHer]);
  assert.equal(futuresRefusal(v1([execution]), agent, { kind: "return", homeMicro: 30_000_000n, handBack: false }), null);
  assert.match(futuresRefusal(v1([execution]), agent, { kind: "return", homeMicro: 29_000_000n, handBack: false }), /more USDC/);
  const back = home([delegateInstruction(agent, agent.vault)], [RETURN.handBack]);
  assert.equal(futuresRefusal(v1([back]), agent, { kind: "return", homeMicro: 0n, handBack: true }), null);
  assert.match(futuresRefusal(v1([back]), agent, { kind: "return", homeMicro: 0n, handBack: false }), /not planned/);
});

test("USDC to anyone but her, the delegate to anyone but the vault, another policy — the key is never asked", () => {
  const thief = new PublicKey("FRFocmX1BFfMcAhRcoLC2FxYrxNva9ycgEhxULXc74P7");
  const toThief = toHerInstruction({ ...agent, humanUsdc: thief }, 1_000_000n);
  assert.match(futuresRefusal(v1([home([toThief], [RETURN.toHer])]), agent, { kind: "return", homeMicro: 1_000_000n, handBack: false }), /her own account/);
  const toOther = delegateInstruction(agent, thief);
  assert.match(futuresRefusal(v1([home([toOther], [RETURN.handBack])]), agent, { kind: "return", homeMicro: 0n, handBack: true }), /other than the vault/);
  const wrongRule = home([toHerInstruction(agent, 1n)], [RETURN.withdraw]);
  assert.ok(futuresRefusal(v1([wrongRule]), agent, { kind: "return", homeMicro: 1n, handBack: false }));
  const otherPolicy = policyExecuteInstruction({ policy: new PublicKey(FIX.settings), signer: agentKey, instructions: [toHerInstruction(agent, 1n)], constraintIndices: [RETURN.toHer], accountIndex: 60 });
  assert.match(futuresRefusal(v1([otherPolicy]), agent, { kind: "return", homeMicro: 1n, handBack: false }), /not the return policy/);
  const otherVault = policyExecuteInstruction({ policy: agent.policy, signer: agentKey, instructions: [toHerInstruction(agent, 1n)], constraintIndices: [RETURN.toHer], accountIndex: 0 });
  assert.ok(futuresRefusal(v1([otherVault]), agent, { kind: "return", homeMicro: 1n, handBack: false }), "the spot budget's vault is never touched");
  /* The vault's own transfer, not through the policy: the vault would have to sign — the key never does that. */
  assert.match(futuresRefusal(v1([toHerInstruction(agent, 1n)]), agent, { kind: "return", homeMicro: 1n, handBack: false }), /other than the agent signs/);
});

/* ---------------------------------------------------------------- helpers */

/** The settings signer's execution's inner instructions, read back as the program reads them. */
function innerOf(execution) {
  const keys = execution.keys.map((key) => key.pubkey);
  const data = Uint8Array.from(execution.data);
  /* executeTransactionSyncV2 with SyncPayload::Transaction: [tag 8][index][signers][0][u32 len][bytes] — read via the policy reader's layout. */
  let at = 8 + 1 + 1;
  if (data[at] !== 0) throw new Error("not an owner's execution");
  at += 1;
  const length = Buffer.from(data.subarray(at, at + 4)).readUInt32LE(0);
  at += 4;
  const inner = data.subarray(at, at + length);
  const accounts = keys.slice(3);
  let i = 0;
  const out = [];
  for (let n = inner[i++], k = 0; k < n; k += 1) {
    const programId = accounts[inner[i++]];
    const count = inner[i++];
    const list = Array.from({ length: count }, () => accounts[inner[i++]]);
    const len = inner[i] | (inner[i + 1] << 8);
    i += 2;
    out.push({ programId, accounts: list, data: inner.subarray(i, i + len) });
    i += len;
  }
  return out;
}

function withSigner(instruction, from, to) {
  return new TransactionInstruction({ programId: instruction.programId, data: instruction.data, keys: instruction.keys.map((key) => (key.pubkey.equals(from) ? { ...key, pubkey: to } : key)) });
}

/** The recorded deposit, rebuilt for the vault of a new account (the program's next index, 1 here): only its addresses move. */
function depositFor(index) {
  const from = futuresAccountsOf(settings, human, 1n, 60);
  const to = futuresAccountsOf(ssaAddress.settings(index), human, 1n, 60);
  const swap = new Map([
    [from.vault.toBase58(), to.vault],
    [from.vaultUsdc.toBase58(), to.vaultUsdc],
    [from.vaultPhoenixUsd.toBase58(), to.vaultPhoenixUsd],
    [from.trader.toBase58(), to.trader],
  ]);
  return FIX.deposit.map(ix).map((instruction) => new TransactionInstruction({ programId: instruction.programId, data: instruction.data, keys: instruction.keys.map((key) => ({ ...key, pubkey: swap.get(key.pubkey.toBase58()) ?? key.pubkey })) }));
}
