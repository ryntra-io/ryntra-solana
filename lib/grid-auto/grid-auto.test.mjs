// The grid that runs by itself: the program's layout held to the SDK's IDL, the two policies and their
// size, the person's approvals, the signer's judge on every way out, and the agent's round over a fake chain — the
// first orders, the cycle, a restart, a refusal, a crash. Nothing is sent: the chain here is this file's own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DlmmProIDL, deriveLimitOrder } from "@meteora-ag/dlmm-pro-sdk";
import { ComputeBudgetProgram, Keypair, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

const terms = await import("./terms.ts");
const { DLMM_PRO_PROGRAM_ID, GRID_DISC, GRID_LAYOUT, GRID_VAULT_BASE, LAMPORTS_MINT, OPEN_DATA, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, gridPolicies, gridRuleOf, gridTermsRefusal, readOpen, vaultAccountOf } = terms;
const { planGridEnable, planGridRevoke, planGridStop } = await import("./enable.ts");
const { gridAutoRefusal } = await import("./judge.ts");
const { GridSendRefused, GRID_FULL_READ_SECONDS, GRID_PENDING_SECONDS, EMPTY_QUEUE, firstQueue, freshState, gridPass, levelGapOf } = await import("./cycle.ts");
const { gridAutoGate, gridAutoDrawn } = await import("./gate.ts");
const { carePolicyExecuteInstruction } = await import("../care/ssa-care.ts");
const { MAX_TRANSACTION_BYTES } = await import("../mandate/human.ts");
const { ALL_PERMISSIONS, settingsSyncInstruction, ssaAddress } = await import("../mandate/ssa.ts");

const key = (seed) => Keypair.fromSeed(Buffer.alloc(32, seed)).publicKey;
const HUMAN = key(1);
const AGENT = key(2);
const POOL = key(3);
const MINT_X = key(4);
const MINT_Y = key(5);
const REFERRAL = key(6);
const THIEF = key(8);
const NOW = 1_800_000_000n;
const LEVELS = [-900, -600, -300, 0, 300, 600, 900];

const pool = { address: POOL, mintX: MINT_X, mintY: MINT_Y, programX: TOKEN_2022_PROGRAM, programY: TOKEN_PROGRAM };
const baseTerms = {
  human: HUMAN,
  agent: AGENT,
  pool,
  referral: { owner: REFERRAL, accounts: [vaultAccountOf(REFERRAL, MINT_Y, TOKEN_PROGRAM)] },
  /* No cap on any sum and no end date. */
  caps: null,
  levels: LEVELS,
  expiresAt: null,
};
/* A grid approved before 27.11: its policy still bounds an order and a day, and ends; it must be read as it was written. */
const legacyTerms = { ...baseTerms, caps: { perOrder: { x: 1_000n, y: 2_000n }, daily: { x: 4_000n, y: 8_000n }, rentDaily: 100_000_000n }, expiresAt: NOW + 30n * 86_400n };
const ssaConfig = { smartAccountIndex: 41n, creationFee: 0n, treasury: key(9) };
const enable = planGridEnable({ cluster: "devnet", terms: baseTerms, account: { kind: "absent", config: ssaConfig }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW });
const GRID = enable.grid;
/* The same smart account and vault, approved before 27.11 with the bounds its policy still carries. */
const LEGACY = planGridEnable({ cluster: "devnet", terms: legacyTerms, account: { kind: "absent", config: ssaConfig }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW }).grid;
const VAULT_X = vaultAccountOf(GRID.vault, MINT_X, TOKEN_2022_PROGRAM);
const VAULT_Y = vaultAccountOf(GRID.vault, MINT_Y, TOKEN_PROGRAM);
/* The round's tests: both coins of the classic token program, so the fake chain need not carry a Token-2022 mint. */
const GRID2 = planGridEnable({ cluster: "devnet", terms: { ...baseTerms, pool: { ...pool, programX: TOKEN_PROGRAM } }, account: { kind: "absent", config: ssaConfig }, fund: { x: 900n, y: 1_800n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW }).grid;

/* ------------------------------------------------------------------ the program's own layout */

test("the discriminators and account places are the IDL's, the order's parameters in the IDL's order", () => {
  const ix = (name) => DlmmProIDL.instructions.find((entry) => entry.name === name);
  for (const [name, disc] of [["open_limit_order", GRID_DISC.open], ["cancel_limit_order", GRID_DISC.cancel], ["close_limit_order", GRID_DISC.close]]) assert.deepEqual(Buffer.from(ix(name).discriminator), Buffer.from(disc), name);
  const at = (name) => Object.fromEntries(ix(name).accounts.map((account, index) => [account.name, index]));
  const open = at("open_limit_order");
  assert.equal(open.pool, GRID_LAYOUT.open.pool);
  assert.equal(open.nft_mint, GRID_LAYOUT.open.nftMint);
  assert.equal(open.token_mint, GRID_LAYOUT.open.tokenMint);
  assert.equal(open.user_token, GRID_LAYOUT.open.userToken);
  assert.equal(open.referral, GRID_LAYOUT.open.referral);
  assert.equal(open.payer, GRID_LAYOUT.open.payer);
  assert.equal(open.owner, GRID_LAYOUT.open.owner);
  assert.equal(ix("open_limit_order").accounts.length, GRID_LAYOUT.open.accounts);
  const cancel = at("cancel_limit_order");
  for (const [name, place] of [["pool", "pool"], ["token_x_mint", "tokenXMint"], ["token_y_mint", "tokenYMint"], ["limit_order", "limitOrder"], ["nft_account", "nftAccount"], ["user_token_x", "userTokenX"], ["user_token_y", "userTokenY"], ["referral_token", "referralToken"], ["signer", "signer"]]) assert.equal(cancel[name], GRID_LAYOUT.cancel[place], name);
  const close = at("close_limit_order");
  for (const [name, place] of [["pool", "pool"], ["limit_order", "limitOrder"], ["nft_mint", "nftMint"], ["nft_account", "nftAccount"], ["owner", "owner"], ["rent_receiver", "rentReceiver"]]) assert.equal(close[name], GRID_LAYOUT.close[place], name);
  const fields = DlmmProIDL.types.find((type) => type.name === "OpenLimitOrderParameters").type.fields.map((field) => field.name);
  assert.deepEqual(fields, ["is_ask_side", "max_amount", "relative_tick", "ticks"]);
  assert.deepEqual(DlmmProIDL.types.find((type) => type.name === "TickLimitOrderAmount").type.fields.map((field) => [field.name, field.type]), [["id", "i32"], ["amount", "u64"]]);
});

/* ------------------------------------------------------------------ the terms and the policies */

test("the terms: a grid of the person's own, levels lowest first — no cap and no end date needed; an old grid's bounds still whole base units", () => {
  assert.equal(gridTermsRefusal(baseTerms, NOW), null, "no caps, no end date: a grid");
  assert.equal(gridTermsRefusal({ ...baseTerms, expiresAt: undefined, caps: undefined }, NOW), null, "absent is none");
  assert.match(gridTermsRefusal({ ...baseTerms, agent: HUMAN }, NOW), /person's wallet/);
  assert.match(gridTermsRefusal({ ...baseTerms, levels: [300, 0] }, NOW), /lowest first/);
  assert.match(gridTermsRefusal({ ...baseTerms, levels: [0] }, NOW), /2 to 50/);
  /* A caller that asks for an end date gets one in the future, within 90 days. */
  assert.equal(gridTermsRefusal({ ...baseTerms, expiresAt: NOW + 30n * 86_400n }, NOW), null);
  assert.match(gridTermsRefusal({ ...baseTerms, expiresAt: NOW + 91n * 86_400n }, NOW), /90 days/);
  assert.match(gridTermsRefusal({ ...baseTerms, expiresAt: NOW }, NOW), /future/);
  /* An old grid's terms, as they were written. */
  assert.equal(gridTermsRefusal(legacyTerms, NOW), null);
  assert.match(gridTermsRefusal({ ...legacyTerms, caps: { ...legacyTerms.caps, perOrder: { x: 5_000n, y: 1n } } }, NOW), /no more than a day/);
  assert.match(gridTermsRefusal({ ...legacyTerms, caps: { ...legacyTerms.caps, rentDaily: 0n } }, NOW), /rent/);
});

test("«place»: an order on the one pool, owned by the vault, from the vault's own account of the side's coin, absolute — no bound on its sum, no spending limit, no end date", () => {
  const { place } = gridPolicies(baseTerms, GRID.vault, GRID.vaultIndex);
  assert.equal(place.accountIndex, GRID_VAULT_BASE);
  assert.equal(place.constraints.length, 2);
  for (const [index, isAsk] of [[0, true], [1, false]]) {
    const rule = place.constraints[index];
    assert.ok(rule.programId.equals(DLMM_PRO_PROGRAM_ID));
    const pinned = Object.fromEntries(rule.accounts.map((account) => [account.index, account.rule.keys.map((k) => k.toBase58())]));
    assert.deepEqual(pinned[GRID_LAYOUT.open.pool], [POOL.toBase58()]);
    assert.deepEqual(pinned[GRID_LAYOUT.open.owner], [GRID.vault.toBase58()]);
    assert.deepEqual(pinned[GRID_LAYOUT.open.userToken], [(isAsk ? VAULT_X : VAULT_Y).toBase58()]);
    const data = Object.fromEntries(rule.data.map((entry) => [entry.offset, entry]));
    assert.deepEqual(Buffer.from(data[0].value.value), Buffer.from(GRID_DISC.open));
    assert.deepEqual([data[OPEN_DATA.isAsk].value.value, data[OPEN_DATA.isAsk].operator], [isAsk ? 1 : 0, "equals"]);
    assert.equal(data[OPEN_DATA.maxAmount], undefined, "no bound on an order's sum");
    assert.deepEqual([data[OPEN_DATA.relative].value.value, data[OPEN_DATA.relative].operator], [0, "equals"]);
    assert.ok(rule.data.every((entry) => entry.operator === "equals"), "nothing «at most»");
  }
  assert.equal(place.spendingLimits.length, 0, "no day's limit of any coin or of the rent");
  /* The approval writes no end date: the policies stand until the person stops or revokes them. */
  assert.equal(GRID.terms.expiresAt, null);
});

test("«place» of a grid approved before 27.11: the very bytes it was approved with — the order's bound and the day's three limits, to its end", () => {
  const { place } = gridPolicies(legacyTerms, GRID.vault, GRID.vaultIndex);
  assert.equal(place.accountIndex, GRID_VAULT_BASE);
  assert.equal(place.constraints.length, 2);
  for (const [index, isAsk] of [[0, true], [1, false]]) {
    const rule = place.constraints[index];
    assert.ok(rule.programId.equals(DLMM_PRO_PROGRAM_ID));
    const pinned = Object.fromEntries(rule.accounts.map((account) => [account.index, account.rule.keys.map((k) => k.toBase58())]));
    assert.deepEqual(pinned[GRID_LAYOUT.open.pool], [POOL.toBase58()]);
    assert.deepEqual(pinned[GRID_LAYOUT.open.owner], [GRID.vault.toBase58()]);
    assert.deepEqual(pinned[GRID_LAYOUT.open.userToken], [(isAsk ? VAULT_X : VAULT_Y).toBase58()]);
    const data = Object.fromEntries(rule.data.map((entry) => [entry.offset, entry]));
    assert.deepEqual(Buffer.from(data[0].value.value), Buffer.from(GRID_DISC.open));
    assert.deepEqual([data[OPEN_DATA.isAsk].value.value, data[OPEN_DATA.isAsk].operator], [isAsk ? 1 : 0, "equals"]);
    assert.deepEqual([data[OPEN_DATA.maxAmount].value.value, data[OPEN_DATA.maxAmount].operator], [isAsk ? 1_000n : 2_000n, "lessThanOrEqualTo"]);
    assert.deepEqual([data[OPEN_DATA.relative].value.value, data[OPEN_DATA.relative].operator], [0, "equals"]);
  }
  const limits = Object.fromEntries(place.spendingLimits.map((limit) => [limit.mint.toBase58(), limit]));
  assert.equal(limits[MINT_X.toBase58()].maxPerPeriod, 4_000n);
  assert.equal(limits[MINT_Y.toBase58()].maxPerPeriod, 8_000n);
  assert.equal(limits[LAMPORTS_MINT.toBase58()].maxPerPeriod, 100_000_000n);
  assert.ok(place.spendingLimits.every((limit) => limit.period === "daily" && limit.expiration === legacyTerms.expiresAt));
});

test("«tend»: a collect only into the vault's two accounts and Ryntra's referral, a close only to the vault — with no spending limit, so a close is not tracked", () => {
  const { tend } = gridPolicies(baseTerms, GRID.vault, GRID.vaultIndex);
  assert.equal(tend.spendingLimits.length, 0);
  const [collect, close] = tend.constraints;
  const pinned = (rule) => Object.fromEntries(rule.accounts.map((account) => [account.index, account.rule.keys.map((k) => k.toBase58())]));
  assert.deepEqual(pinned(collect)[GRID_LAYOUT.cancel.userTokenX], [VAULT_X.toBase58()]);
  assert.deepEqual(pinned(collect)[GRID_LAYOUT.cancel.userTokenY], [VAULT_Y.toBase58()]);
  assert.deepEqual(pinned(collect)[GRID_LAYOUT.cancel.signer], [GRID.vault.toBase58()]);
  assert.deepEqual(pinned(collect)[GRID_LAYOUT.cancel.referralToken], [baseTerms.referral.accounts[0].toBase58(), DLMM_PRO_PROGRAM_ID.toBase58()]);
  assert.deepEqual(pinned(close)[GRID_LAYOUT.close.rentReceiver], [GRID.vault.toBase58()]);
  assert.deepEqual(pinned(close)[GRID_LAYOUT.close.owner], [GRID.vault.toBase58()]);
});

test("the person's approval: three transactions, each in the packet — the setup, then each policy", () => {
  assert.equal(enable.transactions.length, 3);
  for (const instructions of enable.transactions) {
    const message = new TransactionMessage({ payerKey: HUMAN, recentBlockhash: "11111111111111111111111111111111", instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...instructions] }).compileToV0Message();
    assert.ok(new VersionedTransaction(message).serialize().length <= MAX_TRANSACTION_BYTES);
  }
  assert.equal(GRID.vaultIndex, GRID_VAULT_BASE);
  assert.ok(GRID.placePolicy.equals(ssaAddress.policy(GRID.settings, 1n)) && GRID.tendPolicy.equals(ssaAddress.policy(GRID.settings, 2n)));
  assert.throws(() => planGridEnable({ cluster: "devnet", terms: baseTerms, account: { kind: "absent", config: ssaConfig }, fund: { x: 1n, y: 1n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW, vaultIndex: 1 }), /vault 200/);
  /* A policy with the referral's two accounts still fits: the bound of the packet is the person's one approval. */
  const both = { ...baseTerms, referral: { owner: REFERRAL, accounts: [key(10), key(11)] } };
  assert.equal(planGridEnable({ cluster: "devnet", terms: both, account: { kind: "absent", config: ssaConfig }, fund: { x: 1n, y: 1n }, decimals: { x: 6, y: 6 }, nowSeconds: NOW }).transactions.length, 3);
});

test("revoke removes both policies; stop revokes first, then the orders, then empties the vault", () => {
  const revoke = planGridRevoke(GRID);
  assert.equal(revoke.length, 1);
  const held = { x: { exists: true, amount: 5n }, y: { exists: true, amount: 7n }, lamports: 9n };
  const stop = planGridStop(GRID, [], held, { x: 6, y: 6 });
  assert.equal(stop.length, 2);
  assert.deepEqual(stop[0], revoke);
  assert.equal(planGridStop(GRID, [], held, { x: 6, y: 6 }, { policies: [] }).length, 1);
});

/* ------------------------------------------------------------------ the signer's judge */

const meta = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
function openIx(input = {}) {
  const isAsk = input.isAsk ?? false;
  const ticks = input.ticks ?? [{ id: -300, amount: 100n }];
  const head = Buffer.alloc(OPEN_DATA.ticks);
  Buffer.from(GRID_DISC.open).copy(head, 0);
  head[OPEN_DATA.isAsk] = isAsk ? 1 : 0;
  head.writeBigUInt64LE(input.maxAmount ?? ticks.reduce((sum, tick) => sum + tick.amount, 0n), OPEN_DATA.maxAmount);
  head[OPEN_DATA.relative] = input.relative ? 1 : 0;
  head.writeUInt32LE(ticks.length, OPEN_DATA.ticksLength);
  const body = Buffer.concat(ticks.map((tick) => {
    const entry = Buffer.alloc(12);
    entry.writeInt32LE(tick.id, 0);
    entry.writeBigUInt64LE(tick.amount, 4);
    return entry;
  }));
  const nft = input.nft ?? key(20);
  const keys = Array.from({ length: GRID_LAYOUT.open.accounts }, (_, index) => meta(key(100 + index)));
  const set = (index, pubkey, signer = false) => (keys[index] = meta(pubkey, signer, true));
  set(GRID_LAYOUT.open.pool, input.pool ?? POOL);
  set(GRID_LAYOUT.open.nftMint, nft, true);
  set(GRID_LAYOUT.open.tokenMint, isAsk ? MINT_X : MINT_Y);
  set(GRID_LAYOUT.open.userToken, input.userToken ?? (isAsk ? VAULT_X : VAULT_Y));
  set(GRID_LAYOUT.open.referral, input.referral ?? REFERRAL);
  set(GRID_LAYOUT.open.payer, input.payer ?? GRID.vault, true);
  set(GRID_LAYOUT.open.owner, input.owner ?? GRID.vault, true);
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys, data: Buffer.concat([head, body, Buffer.from([0, 0, 0, 0])]) });
}
function cancelIx(input = {}) {
  const keys = Array.from({ length: GRID_LAYOUT.cancel.accounts }, (_, index) => meta(key(150 + index)));
  const set = (index, pubkey) => (keys[index] = meta(pubkey, false, true));
  set(GRID_LAYOUT.cancel.pool, POOL);
  set(GRID_LAYOUT.cancel.tokenXMint, MINT_X);
  set(GRID_LAYOUT.cancel.tokenYMint, MINT_Y);
  set(GRID_LAYOUT.cancel.userTokenX, input.toX ?? VAULT_X);
  set(GRID_LAYOUT.cancel.userTokenY, input.toY ?? VAULT_Y);
  set(GRID_LAYOUT.cancel.referralToken, DLMM_PRO_PROGRAM_ID);
  keys[GRID_LAYOUT.cancel.signer] = meta(GRID.vault, true, false);
  return new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys, data: Buffer.concat([Buffer.from(GRID_DISC.cancel), Buffer.alloc(24)]) });
}
const via = (policy, inner, indices, options = {}) => carePolicyExecuteInstruction({ policy, signer: options.signer ?? AGENT, instructions: inner, constraintIndices: indices, accountIndex: options.accountIndex ?? GRID.vaultIndex, freshSigners: options.fresh ?? [] });
const messageOf = (instructions, payer = AGENT) => new TransactionMessage({ payerKey: payer, recentBlockhash: "11111111111111111111111111111111", instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 800_000 }), ...instructions] }).compileToV0Message().serialize();
const FACTS = { tickCurrent: 10, transferFeeBps: { x: 0, y: 0 } };
const judge = (instructions, facts = FACTS, payer = AGENT) => gridAutoRefusal(messageOf(instructions, payer), GRID, facts);

test("the judge signs a bid on the grid's levels under the price and an ask over it, and a collect into the vault", () => {
  const nft = key(20);
  assert.equal(judge([via(GRID.placePolicy, [openIx({ nft, ticks: [{ id: -600, amount: 10n }, { id: -300, amount: 10n }] })], [1], { fresh: [nft] })]), null);
  assert.equal(judge([via(GRID.placePolicy, [openIx({ nft, isAsk: true, ticks: [{ id: 300, amount: 5n }] })], [0], { fresh: [nft] })]), null);
  assert.equal(judge([via(GRID.tendPolicy, [cancelIx()], [0])]), null);
});

test("the judge refuses every way out: off the levels, the wrong side, relative, a foreign payer or referral, another vault, a thief's account, a key that is not the agent's", () => {
  const nft = key(20);
  const place = (ix, index = 1, options = {}) => [via(GRID.placePolicy, [ix], [index], { fresh: [nft], ...options })];
  assert.match(judge(place(openIx({ nft, ticks: [{ id: -100, amount: 10n }] }))), /off the grid's levels/);
  assert.match(judge(place(openIx({ nft, ticks: [{ id: 300, amount: 10n }] }))), /wrong side/);
  assert.match(judge(place(openIx({ nft, isAsk: true, ticks: [{ id: 0, amount: 10n }] }), 0)), /wrong side/);
  assert.match(judge(place(openIx({ nft, relative: true }))), /number at 17|relative/);
  assert.match(judge(place(openIx({ nft, payer: AGENT }))), /rent the vault does not pay|agent.s key stands among/);
  assert.match(judge(place(openIx({ nft, referral: THIEF }))), /referral other than Ryntra's/);
  assert.match(judge(place(openIx({ nft, maxAmount: 1n }))), /more than its prices rest/);
  /* No cap on an order's sum: the whole vault in one order is the grid's to place. */
  assert.equal(judge(place(openIx({ nft, ticks: [{ id: -300, amount: 3_000n }] }))), null, "no bound on an order");
  /* A grid approved before still keeps the bound its policy carries — the chain would refuse past it. */
  assert.match(gridAutoRefusal(messageOf(place(openIx({ nft, ticks: [{ id: -300, amount: 3_000n }] })), AGENT), LEGACY, FACTS), /breaks lessThanOrEqualTo 2000/);
  assert.match(judge(place(openIx({ nft, pool: THIEF }))), /account 0 is not a pinned one/);
  assert.match(judge(place(openIx({ nft, owner: THIEF }))), /account 11 is not a pinned one/);
  assert.match(judge(place(openIx({ nft, userToken: vaultAccountOf(THIEF, MINT_Y, TOKEN_PROGRAM) }))), /account 8 is not a pinned one/);
  assert.match(judge(place(openIx({ nft }), 0)), /account 8 is not a pinned one/);
  assert.match(judge(place(openIx({ nft }), 1, { accountIndex: GRID.vaultIndex + 1 })), /another vault/);
  assert.match(judge([via(GRID.tendPolicy, [cancelIx({ toY: vaultAccountOf(THIEF, MINT_Y, TOKEN_PROGRAM) })], [0])]), /account 10 is not a pinned one/);
  assert.match(judge([via(GRID.tendPolicy, [SystemProgram.transfer({ fromPubkey: GRID.vault, toPubkey: THIEF, lamports: 1n })], [0])]), /outside the mandate/);
  assert.match(judge([SystemProgram.transfer({ fromPubkey: AGENT, toPubkey: THIEF, lamports: 1n })]), /outside the grid/);
  assert.match(judge([via(GRID.placePolicy, [openIx({ nft })], [1], { signer: THIEF, fresh: [nft] })]), /not signed by the agent|signers other than the agent/);
  assert.match(judge(place(openIx({ nft })), FACTS, THIEF), /agent does not pay/);
  assert.match(judge([via(ssaAddress.policy(GRID.settings, 9n), [openIx({ nft })], [1], { fresh: [nft] })]), /not this grid's/);
  assert.match(judge([ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 10_000_000_000n }), ...place(openIx({ nft }))]), /compute budget/);
  const other = key(21);
  assert.match(judge([via(GRID.placePolicy, [openIx({ nft }), openIx({ nft: other })], [1, 1], { fresh: [nft, other] })]), /signers other than|more than one order/);
});

test("the judge reads an order's bytes: absolute ticks with their amounts, or the mark of a relative one", () => {
  const read = readOpen(openIx({ ticks: [{ id: -600, amount: 7n }, { id: -300, amount: 9n }] }).data);
  assert.deepEqual(read, { isAsk: false, maxAmount: 16n, relative: false, ticks: [{ id: -600, amount: 7n }, { id: -300, amount: 9n }] });
  assert.equal(readOpen(openIx({ relative: true }).data).relative, true);
  assert.equal(gridRuleOf(DLMM_PRO_PROGRAM_ID, openIx({ isAsk: true }).data).rule, "askFromVault");
  assert.equal(gridRuleOf(DLMM_PRO_PROGRAM_ID, cancelIx().data).rule, "collectToVault");
  assert.equal(gridRuleOf(THIEF, cancelIx().data), null);
});

/* ------------------------------------------------------------------ the agent's round over a fake chain */

function fakeChain(options = {}) {
  const orders = new Map();
  const vaultX = vaultAccountOf(GRID2.vault, MINT_X, TOKEN_PROGRAM);
  const vaultY = vaultAccountOf(GRID2.vault, MINT_Y, TOKEN_PROGRAM);
  const balances = new Map([[vaultX.toBase58(), options.x ?? 10_000n], [vaultY.toBase58(), options.y ?? 10_000n]]);
  const state = { tick: options.tick ?? 10 };
  const accountData = (amount) => {
    const data = Buffer.alloc(165);
    data.writeBigUInt64LE(amount, 64);
    return data;
  };
  const connection = {
    getAccountInfo: async (address) => {
      const text = address.toBase58();
      if (balances.has(text)) return { owner: TOKEN_PROGRAM, data: accountData(balances.get(text)), lamports: 1, executable: false };
      for (const order of orders.values()) if (order.address.equals(address)) return { owner: DLMM_PRO_PROGRAM_ID, data: Buffer.alloc(8), lamports: 1, executable: false };
      return null;
    },
    getEpochInfo: async () => ({ epoch: 900 }),
  };
  const instruction = (disc) => new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys: [], data: Buffer.concat([Buffer.from(disc), Buffer.alloc(20)]) });
  const asked = [];
  const client = {
    connection,
    state: { fetchPool: async () => ({ tickCurrentId: state.tick, tickSpacing: 100, isBitmapExtensionInitialized: 1 }) },
    limitOrder: {
      openLimitOrder: async (params) => {
        asked.push(params.parameters.ticks.map((tick) => [tick.id, tick.amount.toString()]));
        const data = Buffer.concat([Buffer.from(GRID_DISC.open), Buffer.from([params.parameters.isAskSide ? 1 : 0]), Buffer.alloc(20)]);
        return { tx: { instructions: [new TransactionInstruction({ programId: DLMM_PRO_PROGRAM_ID, keys: [], data })] }, limitOrder: deriveLimitOrder(params.nftMint, DLMM_PRO_PROGRAM_ID), nftAccount: key(60) };
      },
      cancelLimitOrder: async () => ({ tx: { instructions: [instruction(GRID_DISC.cancel)] } }),
      closeLimitOrder: async () => ({ tx: { instructions: [instruction(GRID_DISC.close)] } }),
    },
  };
  const rests = (nft) => orders.set(nft.toBase58(), { address: deriveLimitOrder(nft, DLMM_PRO_PROGRAM_ID) });
  return { client, orders, balances, state, asked, rests };
}

const memoryBook = () => {
  const kept = new Map();
  return { kept, read: async (k) => (kept.has(k) ? JSON.parse(JSON.stringify(kept.get(k))) : null), write: async (k, value) => void kept.set(k, JSON.parse(JSON.stringify(value))) };
};

test("the first round places the grid's first orders: buys under the price, sells over it", async () => {
  const chain = fakeChain({ tick: 10 });
  const book = memoryBook();
  const queue = firstQueue(LEVELS, 10, { x: 100n, y: 200n }, 100);
  assert.deepEqual(Object.keys(queue.bid).map(Number).sort((a, b) => a - b), [-900, -600, -300]);
  assert.deepEqual(Object.keys(queue.ask).map(Number).sort((a, b) => a - b), [300, 600, 900]);
  await book.write("k", freshState(queue));
  const placed = [];
  const lines = await gridPass({
    client: chain.client,
    grid: GRID2,
    now: () => 1_000,
    nftMint: () => Keypair.generate(),
    send: async (instructions, fresh) => {
      placed.push(fresh[0].publicKey.toBase58());
      chain.rests(fresh[0].publicKey);
      return "sig";
    },
    book,
    read: async () => null,
    key: "k",
  });
  assert.deepEqual(lines.map((line) => [line.did, line.side]), [["placed", "ask"], ["placed", "bid"]]);
  const state = await book.read("k");
  assert.equal(state.orders.length, 2);
  assert.deepEqual(state.queue, EMPTY_QUEUE);
  assert.equal(state.pending, null);
});

test("a filled buy is collected into the vault and sold one level up; an emptied order is closed in the same execution", async () => {
  const chain = fakeChain({ tick: -700 });
  const book = memoryBook();
  const nft = Keypair.generate().publicKey.toBase58();
  await book.write("k", { v: 1, orders: [{ nftMint: nft, side: "bid" }], queue: EMPTY_QUEUE, pending: null });
  const views = new Map([[nft, { side: "bid", feeIn: MINT_Y.toBase58(), referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: -600, state: "filled", proceedsRaw: "40" }, { tickId: -300, state: "filled", proceedsRaw: "30" }] }]]);
  const sent = [];
  const lines = await gridPass({
    client: chain.client,
    grid: GRID2,
    now: () => 1_000,
    nftMint: () => Keypair.generate(),
    send: async (instructions, fresh) => {
      sent.push(instructions);
      if (!fresh.length) views.delete(nft);
      return "sig";
    },
    book,
    read: async (mint) => views.get(mint.toBase58()) ?? null,
    key: "k",
  });
  assert.deepEqual(lines.map((line) => line.did), ["collected", "placed"]);
  assert.equal(lines[1].side, "ask");
  /* The collect and the close in one execution under «tend». */
  const { readCarePolicyExecute } = await import("../care/ssa-care.ts");
  const collect = readCarePolicyExecute({ programId: sent[0][0].programId, keys: sent[0][0].keys.map((k) => k.pubkey), data: sent[0][0].data });
  assert.ok(collect.policy.equals(GRID2.tendPolicy));
  assert.deepEqual(chain.asked.at(-1), [[-300, "40"], [0, "30"]]);
  assert.deepEqual(collect.constraintIndices, [0, 1]);
  const state = await book.read("k");
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].side, "ask");
});

test("her stop: with the price under it every order comes off — what rests and what filled back into the vault, the order closed — nothing is placed again, and the round says halted", async () => {
  const { readCarePolicyExecute } = await import("../care/ssa-care.ts");
  const chain = fakeChain({ tick: -1_300 });
  const book = memoryBook();
  const ask = Keypair.generate().publicKey.toBase58();
  const bid = Keypair.generate().publicKey.toBase58();
  const start = { v: 1, orders: [{ nftMint: ask, side: "ask" }, { nftMint: bid, side: "bid" }], queue: { ask: { 900: "50" }, bid: {} }, pending: null };
  await book.write("k", start);
  const views = () =>
    new Map([
      [ask, { side: "ask", feeIn: MINT_Y.toBase58(), referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: 300, state: "resting", proceedsRaw: "0" }, { tickId: 600, state: "resting", proceedsRaw: "0" }] }],
      [bid, { side: "bid", feeIn: MINT_Y.toBase58(), referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: -600, state: "filled", proceedsRaw: "40" }, { tickId: -900, state: "collected", proceedsRaw: "0" }] }],
    ]);
  let seen = views();
  const sent = [];
  const deps = (stop) => ({
    client: chain.client,
    grid: GRID2,
    now: () => 1_000,
    nftMint: () => Keypair.generate(),
    send: async (instructions, fresh) => {
      sent.push({ instructions, fresh: fresh.length });
      return "sig";
    },
    book,
    read: async (mint) => seen.get(mint.toBase58()) ?? null,
    key: "k",
    ...(stop === undefined ? {} : { stop }),
  });
  /* The price over her stop: the round works as ever — nothing is cancelled, the round is not ended. */
  const over = await gridPass(deps({ belowTick: -1_400 }));
  assert.ok(!over.some((line) => line.did === "cancelled" || line.did === "halted"));
  /* Back to the start; the price under her stop. */
  sent.length = 0;
  seen = views();
  await book.write("k", start);
  const lines = await gridPass(deps({ belowTick: -1_200 }));
  assert.deepEqual(lines.map((line) => [line.did, line.side ?? null]), [["cancelled", "ask"], ["cancelled", "bid"], ["halted", null]]);
  assert.deepEqual(sent.map((one) => one.fresh), [0, 0], "no order is placed — a place carries a fresh mint");
  /* Each a collect of every price not yet taken, and the close, in one execution under «tend». */
  for (const one of sent) {
    const call = readCarePolicyExecute({ programId: one.instructions[0].programId, keys: one.instructions[0].keys.map((k) => k.pubkey), data: one.instructions[0].data });
    assert.ok(call.policy.equals(GRID2.tendPolicy));
    assert.deepEqual(call.constraintIndices, [0, 1]);
  }
  const state = await book.read("k");
  assert.deepEqual([state.orders, state.queue, state.pending], [[], EMPTY_QUEUE, null], "nothing left to place, nothing on its way");
  assert.equal(state.halting, true);
  /* A stop begun is finished whatever the price does: an order the chain refused is taken off the next round, with the price back over her stop — never placed again from a queue the grid no longer has. */
  seen = views();
  await book.write("k", { v: 1, orders: [{ nftMint: ask, side: "ask" }], queue: EMPTY_QUEUE, pending: null, halting: true });
  sent.length = 0;
  const finishing = await gridPass(deps({ belowTick: -1_400 }));
  assert.deepEqual(finishing.map((line) => line.did), ["cancelled", "halted"]);
  assert.deepEqual(sent.map((one) => one.fresh), [0]);
  /* A send the chain refuses leaves the order for the next round — and the round is not said over. */
  await book.write("k", { v: 1, orders: [{ nftMint: ask, side: "ask" }], queue: EMPTY_QUEUE, pending: null });
  const refused = await gridPass({
    ...deps({ belowTick: -1_200 }),
    send: async () => {
      throw new GridSendRefused("the price moved");
    },
  });
  assert.deepEqual(refused.map((line) => line.did), ["refused"]);
  assert.equal((await book.read("k")).orders.length, 1);
  /* A grid without a stop never cancels, whatever the price. */
  seen = views();
  await book.write("k", start);
  const none = await gridPass(deps(undefined));
  assert.ok(!none.some((line) => line.did === "cancelled" || line.did === "halted"));
});

test("a grid at rest: while the price crosses no level a round reads the pool alone — her stop still every round; a level crossed or five minutes, and every order is read again", async () => {
  assert.equal(levelGapOf(LEVELS, 150, 100), 4, "between 0 and 300");
  assert.equal(levelGapOf(LEVELS, 250, 100), null, "within a tick spacing of a level: read whole");
  const chain = fakeChain({ tick: 150 });
  const book = memoryBook();
  const ask = Keypair.generate().publicKey.toBase58();
  await book.write("k", { v: 1, orders: [{ nftMint: ask, side: "ask" }], queue: EMPTY_QUEUE, pending: null });
  const view = { side: "ask", feeIn: MINT_Y.toBase58(), referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: 600, state: "resting", proceedsRaw: "0" }] };
  let reads = 0;
  let pools = 0;
  const fetchPool = chain.client.state.fetchPool;
  chain.client.state.fetchPool = async (address) => ((pools += 1), fetchPool(address));
  let clock = 1_000;
  let resting = true;
  const round = async (stop) =>
    (
      await gridPass({
        client: chain.client,
        grid: GRID2,
        now: () => clock,
        nftMint: () => Keypair.generate(),
        send: async () => ((resting = false), "sig"),
        book,
        read: async () => ((reads += 1), resting ? view : null),
        key: "k",
        ...(stop ? { stop } : {}),
      })
    ).map((line) => line.did);
  assert.deepEqual(await round(), ["nothing"]);
  assert.equal(reads, 1, "the first round reads every order");
  /* The price moves inside the same gap: the pool read, no order. */
  clock += 60;
  chain.state.tick = 120;
  assert.deepEqual(await round(), ["nothing"]);
  assert.equal(reads, 1, "at rest: no order read");
  assert.equal(pools, 2, "the pool is read every round");
  /* A level crossed: every order read again. */
  clock += 60;
  chain.state.tick = 450;
  assert.deepEqual(await round(), ["nothing"]);
  assert.equal(reads, 2);
  clock += 60;
  assert.deepEqual(await round(), ["nothing"]);
  assert.equal(reads, 2);
  /* Five minutes at rest: read whole once more. */
  clock += GRID_FULL_READ_SECONDS;
  assert.deepEqual(await round(), ["nothing"]);
  assert.equal(reads, 3);
  /* Her stop is read before rest: the price under it in the same gap — every order comes off at once. */
  clock += 60;
  assert.deepEqual(await round({ belowTick: 500 }), ["cancelled", "halted"]);
  assert.equal(reads, 4);
});

test("after a restart nothing goes twice: an order the last round sent and the chain holds is booked, not placed again", async () => {
  const chain = fakeChain({ tick: 10 });
  const book = memoryBook();
  const sentNft = Keypair.generate().publicKey;
  chain.rests(sentNft);
  await book.write("k", { v: 1, orders: [], queue: { ask: { 300: "100" }, bid: {} }, pending: { kind: "place", nftMint: sentNft.toBase58(), side: "ask", ticks: [{ id: 300, amount: "100" }], signature: null, sentAt: 990 } });
  let sends = 0;
  const lines = await gridPass({ client: chain.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async () => (sends += 1, "sig"), book, read: async () => ({ side: "ask", feeIn: null, referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: 300, state: "resting", proceedsRaw: "0" }] }), key: "k" });
  assert.equal(sends, 0);
  assert.deepEqual(lines.map((line) => line.did), ["landed"]);
  const state = await book.read("k");
  assert.deepEqual(state.orders.map((order) => order.nftMint), [sentNft.toBase58()]);
  assert.deepEqual(state.queue, EMPTY_QUEUE);
});

test("a send that may still land holds the round; once its blockhash has lived, an order that never landed is built again", async () => {
  const chain = fakeChain({ tick: 10 });
  const book = memoryBook();
  const lost = Keypair.generate().publicKey.toBase58();
  await book.write("k", { v: 1, orders: [], queue: { ask: { 300: "100" }, bid: {} }, pending: { kind: "place", nftMint: lost, side: "ask", ticks: [{ id: 300, amount: "100" }], signature: null, sentAt: 1_000 } });
  let sends = 0;
  const deps = (now) => ({ client: chain.client, grid: GRID2, now: () => now, nftMint: () => Keypair.generate(), send: async () => (sends += 1, "sig"), book, read: async () => null, key: "k" });
  assert.deepEqual((await gridPass(deps(1_000 + GRID_PENDING_SECONDS - 1))).map((line) => line.did), ["waiting"]);
  assert.equal(sends, 0);
  assert.deepEqual((await gridPass(deps(1_000 + GRID_PENDING_SECONDS + 1))).map((line) => line.did), ["placed"]);
  assert.equal(sends, 1);
});

test("the chain's refusal leaves the grid as it was, nothing pending; a crash after the send leaves it pending", async () => {
  const chain = fakeChain({ tick: 10 });
  const book = memoryBook();
  await book.write("k", freshState({ ask: { 300: "100" }, bid: {} }));
  const refused = await gridPass({ client: chain.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async () => { throw new GridSendRefused("the day's budget is spent"); }, book, read: async () => null, key: "k" });
  assert.deepEqual(refused.map((line) => [line.did, line.why]), [["refused", "the day's budget is spent"]]);
  let state = await book.read("k");
  assert.equal(state.pending, null);
  assert.deepEqual(state.queue.ask, { 300: "100" });
  const crashed = await gridPass({ client: chain.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async () => { throw new Error("socket hang up"); }, book, read: async () => null, key: "k" });
  assert.equal(crashed[0].did, "unknown");
  state = await book.read("k");
  assert.equal(state.pending.kind, "place");
});

test("the vault's coin running out takes the whole side off the queue — no dust order follows", async () => {
  const chain = fakeChain({ tick: 10, x: 150n });
  const book = memoryBook();
  await book.write("k", freshState({ ask: { 300: "100", 600: "100" }, bid: {} }));
  await gridPass({ client: chain.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async (_, fresh) => (chain.rests(fresh[0].publicKey), "sig"), book, read: async () => ({ side: "ask", feeIn: null, referral: null, bonus: { referralPaid: false }, ticks: [{ tickId: 300, state: "resting", proceedsRaw: "0" }] }), key: "k" });
  assert.deepEqual(chain.asked, [[[300, "100"], [600, "50"]]]);
  assert.deepEqual((await book.read("k")).queue.ask, {});
  /* No cap on an order: a vault that holds enough rests the whole queue in one order. */
  const rich = fakeChain({ tick: 10, x: 100_000n });
  const book2 = memoryBook();
  await book2.write("k", freshState({ ask: { 300: "800", 600: "800" }, bid: {} }));
  await gridPass({ client: rich.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async (_, fresh) => (rich.rests(fresh[0].publicKey), "sig"), book: book2, read: async () => ({ side: "ask", feeIn: null, referral: null, bonus: { referralPaid: false }, ticks: [] }), key: "k" });
  assert.deepEqual(rich.asked, [[[300, "800"], [600, "800"]]]);
  assert.deepEqual((await book2.read("k")).queue.ask, {});
  /* A grid approved before 27.11 keeps the order's bound its policy carries: what is left waits for the next round. */
  const old = { ...GRID2, terms: { ...GRID2.terms, caps: legacyTerms.caps, expiresAt: legacyTerms.expiresAt } };
  const bound = fakeChain({ tick: 10, x: 100_000n });
  const book3 = memoryBook();
  await book3.write("k", freshState({ ask: { 300: "800", 600: "800" }, bid: {} }));
  await gridPass({ client: bound.client, grid: old, now: () => 1_000, nftMint: () => Keypair.generate(), send: async (_, fresh) => (bound.rests(fresh[0].publicKey), "sig"), book: book3, read: async () => ({ side: "ask", feeIn: null, referral: null, bonus: { referralPaid: false }, ticks: [] }), key: "k" });
  assert.deepEqual(bound.asked, [[[300, "800"], [600, "200"]]]);
  assert.deepEqual((await book3.read("k")).queue.ask, { 600: "600" });
  /* More prices than one order holds (the program's 25), the vault enough for one order: the rest waits, nothing is dropped. */
  const many = fakeChain({ tick: 10, x: 2_500n });
  const book4 = memoryBook();
  const asks = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [String(300 + index * 10), "100"]));
  await book4.write("k", freshState({ ask: asks, bid: {} }));
  await gridPass({ client: many.client, grid: GRID2, now: () => 1_000, nftMint: () => Keypair.generate(), send: async (_, fresh) => (many.rests(fresh[0].publicKey), "sig"), book: book4, read: async () => ({ side: "ask", feeIn: null, referral: null, bonus: { referralPaid: false }, ticks: [] }), key: "k" });
  assert.equal(many.asked[0].length, 25, "one order of 25 prices");
  assert.deepEqual(Object.keys((await book4.read("k")).queue.ask).length, 5, "the five past it wait for the next round");
});

/* ------------------------------------------------------------------ the switch */

test("the switch: open on mainnet unless it says closed; devnet with its agent; mainnet only with the registry's agent and DLMM Pro's limits open", () => {
  /* What is built and rehearsed is open — the variable is only the emergency switch. */
  const unset = gridAutoGate({}, true);
  assert.equal(unset.open && unset.network, "mainnet", "nothing said: open on mainnet, with the registry's agent");
  assert.equal(gridAutoGate({}, false).open, false, "DLMM Pro's limit orders closed on mainnet: the grid is too");
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "closed" }, true).open, false);
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "off" }, true).open, false);
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "on" }).open, false, "a word the switch does not know opens nothing");
  assert.equal(gridAutoDrawn("mainnet", undefined), true);
  assert.equal(gridAutoDrawn("mainnet", "closed"), false);
  assert.equal(gridAutoDrawn("devnet", undefined), false);
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "devnet" }).open, false);
  const devnet = gridAutoGate({ RYNTRA_GRID_AUTO: "devnet", RYNTRA_GRID_AUTO_AGENT: AGENT.toBase58() });
  assert.equal(devnet.open && devnet.network, "devnet");
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "mainnet" }, false).open, false);
  assert.equal(gridAutoGate({ RYNTRA_GRID_AUTO: "mainnet", RYNTRA_GRID_AUTO_AGENT: THIEF.toBase58() }, true).open, false);
  assert.equal(gridAutoDrawn("devnet", "devnet"), true);
  assert.equal(gridAutoDrawn("mainnet", "devnet"), false);
});

test("the grids have their own pass every minute; closed, it loads nothing of the grid, and the ladders' pass runs none", () => {
  const route = readFileSync(new URL("../../app/api/cron/grid-auto/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(!gridAutoGate\(process\.env\)\.open\) return/);
  assert.match(route, /await import\("@\/lib\/grid-auto\/service\.server"\)/);
  assert.doesNotMatch(route, /^import .*grid-auto\/service/m);
  assert.match(route, /decideBearerAuth\([\s\S]*CRON_SECRET/);
  const ladders = readFileSync(new URL("../../app/api/cron/agent-ladders/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(ladders, /gridAutoMinute/);
  const crons = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons;
  assert.deepEqual(crons.filter((cron) => cron.path === "/api/cron/grid-auto"), [{ path: "/api/cron/grid-auto", schedule: "* * * * *" }]);
});

test("the grid's engine never imports the old interface, and holds no key", () => {
  for (const file of ["terms.ts", "enable.ts", "judge.ts", "cycle.ts", "build.server.ts", "signer.server.ts", "service.server.ts", "gate.ts"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from ["'](?:@\/|\.\.\/\.\.\/)?(?:components|app\/app|app\/solana\/workspace)\//, file);
    assert.doesNotMatch(source, /secretKey|fromSecretKey/, file);
  }
  /* The policies' builder is plain: the window, the server and the agent share it. */
  assert.doesNotMatch(readFileSync(new URL("./terms.ts", import.meta.url), "utf8"), /from ["'][^"']*(?:.server|node:)/);
  void ALL_PERMISSIONS;
  void settingsSyncInstruction;
});
