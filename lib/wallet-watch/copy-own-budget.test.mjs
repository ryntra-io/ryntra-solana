/* A copy with money counts and spends only what she moved in for it. Every budget of her smart account may
   stand on the same account of vault 0: a bot of regular buys (A), an agent that keeps its coin and sells it on
   its own (B), a copy (C) and another copy (D). The copy's record keeps what her signature moved in for it (the review's
   own figure) and what its buys spent, however many orders it lets go; it buys only from its own; her stop of any budget
   beside a copy — and of a copy beside a copy — takes home exactly what no other budget counts on, and says how much came
   home and how much stays. Policies here are the bytes the program keeps; the chain is a stand-in. No network, no key. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { writeEntry } from "../mandate/book.server.ts";
import { budgetFund } from "../mandate/budget.ts";
import { agentFeeAccount, currentAgentFeeWallet, uncataloguedFacts } from "../mandate/fee.ts";
import { tokenAccountOf } from "../mandate/human.ts";
import { MAINNET_GENESIS, reviewStop } from "../mandate/service.server.ts";
import { NO_STOCKS } from "../mandate/stocks.server.ts";
import { agentBooks } from "../mandate/shared-vault.server.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ownerExecuteInstruction, settingsSyncInstruction, ssaAddress } from "../mandate/ssa.ts";
import { copyBuySize, copySalePolicyOf, heldAccountOf, mandatePolicy, salePolicyOf } from "../mandate/terms.ts";
import { copyBooks, vaultBooks } from "./copy-book.server.ts";
import { COPY_ORDERS_KEPT, COPY_STOP_HOLD_MS, copyFundOf, copyMoneyKey, copyOwnLeft, copyRestOf, copyRowOf, copySpent, nextCopySteps, parseCopyRow, withOrders } from "./copy-money.ts";
import { COPY_SHARED_COIN, copyStanding, raceOf, readCopyRow, reviewCopyEnable, reviewCopyStop, runCopyMoneyPass, setCopyFrozen, stopMoneyOf } from "./copy-money.server.ts";
import { WALLET_WATCH_COLLECTION } from "./store.ts";

const seeded = (name) => Keypair.fromSeed(createHash("sha256").update(`copy-budget ${name}`).digest()).publicKey;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const NOW = Date.parse("2026-11-29T12:00:00Z");
const EXPIRES = BigInt(Math.floor(NOW / 1000)) + 7n * 86_400n;

const human = seeded("human");
const agent = seeded("agent");
const pool = seeded("pool");
const leader = seeded("leader").toBase58();
const coinB = seeded("coin b");
const coinC = seeded("coin c");
const coinD = seeded("coin d");
const settings = ssaAddress.settings(11n);
const vault = ssaAddress.vault(settings, 0);
const budget = tokenAccountOf(vault, NATIVE_MINT);
const herWsol = tokenAccountOf(human, NATIVE_MINT);
const accounts = { vault, budgetAccount: budget };
const plain = (mint) => ({ mint, program: TOKEN_PROGRAM_ID });

/* A — regular buys into her wallet; B — the agent keeps its coin in her vault and sells it; C and D — two copies. */
const base = { human, agent, budgetMint: NATIVE_MINT, perTrade: 10_000_000n, perDay: 40_000_000n, slippageBps: 100, expiresAt: EXPIRES, venue: { kind: "dlmm", pool } };
const termsA = base;
const termsB = { ...base, heldCoin: { ...plain(coinB), dailyMax: 5_000_000n } };
const copyTerms = (mint) => ({ ...base, copyCoins: [{ ...plain(mint), dailyMax: 5_000_000n, pool }] });
const termsC = copyTerms(coinC);
const termsD = copyTerms(coinD);
const policyA = ssaAddress.policy(settings, 1n);
const policyB = ssaAddress.policy(settings, 2n);
const saleB = ssaAddress.policy(settings, 3n);
const policyC = ssaAddress.policy(settings, 4n);
const saleC = ssaAddress.policy(settings, 5n);
const policyD = ssaAddress.policy(settings, 6n);
const saleD = ssaAddress.policy(settings, 7n);
const mandateOf = (terms, policy, seed, sale) => ({ cluster: "devnet", terms, settings, vault, policy, policySeed: seed, budgetAccount: budget, salePolicies: [sale] });
const mandateC = mandateOf(termsC, policyC, 4n, saleC);
const mandateD = mandateOf(termsD, policyD, 6n, saleD);
const heldB = heldAccountOf(vault, plain(coinB));
const heldC = heldAccountOf(vault, plain(coinC));
const heldD = heldAccountOf(vault, plain(coinD));

const FUND_A = 300_000_000n;
const SPENT_A = 50_000_000n;
const FUND_B = 200_000_000n;
const SPENT_B = 20_000_000n;
/* C's numbers: 0.04 SOL a day, 0.01 a trade, seven days — what her review moves in. */
const FUND_C = budgetFund({ perDay: termsC.perDay, perTrade: termsC.perTrade, days: 7 });
const SPENT_C = 30_000_000n;
const FUND_D = 120_000_000n;
const SPENT_D = 10_000_000n;
const REST = { a: FUND_A - SPENT_A, b: FUND_B - SPENT_B, c: FUND_C - SPENT_C, d: FUND_D - SPENT_D };
const POOLED = REST.a + REST.b + REST.c + REST.d;

/* ------------------------------------------------------------------ the records */

let n = 0;
/** One order of a copy: a buy of `amount` lamports, its status, when. */
const buyOrder = (mint, amount, status = "ok", at = NOW - 60_000, dayN = 0) => {
  n += 1;
  return { key: `lead${n}:${mint.toBase58()}:buy`, side: "buy", mint: mint.toBase58(), at, leaderAt: Math.floor(at / 1000), dayN, amountRaw: amount.toString(), status, signature: status === "missed" ? null : `s${n}`, receivedRaw: status === "ok" ? "1" : null, reason: null };
};
/** A copy's record as her start writes it — with what her review moved in, or (a copy of before) without — and its orders. */
const rowOf = (mandate, { fund, orders = [], since = NOW - 3_600_000 } = {}) => ({ ...copyRowOf({ mandate, leader, sharePct: 25, boundPct: 5, nowIso: new Date(since).toISOString(), ...(fund === undefined ? {} : { fund }) }), orders });

const rowC = (over = {}) => rowOf(mandateC, { fund: FUND_C, orders: [buyOrder(coinC, SPENT_C)], ...over });
const rowD = (over = {}) => rowOf(mandateD, { fund: FUND_D, orders: [buyOrder(coinD, SPENT_D)], ...over });

/** The book: the agent's budgets A and B, and the copies given. */
async function storeWith(copies = [], agents = ["a", "b"]) {
  const store = createMemoryGuardStore();
  const entry = (policy, fund, spent, extra = {}) => ({
    v: 1,
    cluster: "devnet",
    record: { owner: human.toBase58(), settings: settings.toBase58(), vault: vault.toBase58(), policy: policy.toBase58(), budget: budget.toBase58(), perTrade: base.perTrade.toString(), perDay: base.perDay.toString(), expiresAt: EXPIRES.toString(), ...(extra.record ?? {}) },
    fundRaw: fund.toString(),
    strategy: "steady",
    said: null,
    receiveMint: coinB.toBase58(),
    status: "working",
    trades: [{ at: NOW - 60_000, status: "ok", signature: `done ${policy.toBase58()}`, spentRaw: spent.toString(), receivedRaw: "1", reason: null }],
    createdAt: NOW - 86_400_000,
    updatedAt: NOW,
  });
  if (agents.includes("a")) await writeEntry(store, entry(policyA, FUND_A, SPENT_A));
  if (agents.includes("b")) await writeEntry(store, entry(policyB, FUND_B, SPENT_B, { record: { salePolicy: saleB.toBase58(), held: coinB.toBase58(), heldDaily: "5000000" } }));
  for (const row of copies) assert.ok(await store.versioned(WALLET_WATCH_COLLECTION).compareAndSet(copyMoneyKey("devnet", row.mandate.policy), null, row));
  return store;
}

/* ------------------------------------------------------------------ accounts as the programs keep them */

const u16 = (value) => Buffer.from([value & 255, value >> 8]);
const u32 = (value) => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
};
const u64 = (value) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
};

/** A policy as the program keeps it: its head (settings, seed, one signer, threshold, time lock), then the state her approval wrote. */
function policyAccount(seed, rules) {
  const head = Buffer.concat([Buffer.from([222, 135, 7, 163, 235, 177, 33, 68]), settings.toBuffer(), u64(seed), Buffer.alloc(1 + 8 + 8), u32(1), agent.toBuffer(), Buffer.from([7]), u16(1), u32(0)]);
  const create = settingsSyncInstruction({ settings, rentPayer: human, signers: [human], policyAccounts: [ssaAddress.policy(settings, BigInt(seed))], actions: [{ kind: "policyCreate", create: { seed: BigInt(seed), policy: rules, signers: [{ key: agent, permissions: 7 }], threshold: 1, start: null, expiresAt: EXPIRES } }] });
  return { owner: SSA_PROGRAM_ID, data: Buffer.concat([head, Buffer.from(create.data.subarray(8 + 1 + 4 + 1 + 8))]), lamports: 1, executable: false };
}
const settingsAccount = (counter) =>
  ({ owner: SSA_PROGRAM_ID, lamports: 1, executable: false, data: Buffer.concat([Buffer.from([223, 179, 163, 190, 177, 224, 67, 173]), Buffer.alloc(16 + 32), u16(1), u32(0), u64(0), u64(0), Buffer.from([0]), u64(0), Buffer.from([255]), u32(1), human.toBuffer(), Buffer.from([7, 0, 1]), u64(counter)]) });
const tokenAccount = (mint, owner, amount) => ({ owner: TOKEN_PROGRAM_ID, lamports: 2_039_280, executable: false, data: Buffer.concat([mint.toBuffer(), owner.toBuffer(), u64(amount), Buffer.alloc(93)]) });
const mintAccount = () => {
  const data = Buffer.alloc(82);
  data[44] = 6;
  data[45] = 1;
  return { owner: TOKEN_PROGRAM_ID, data, lamports: 1, executable: false };
};

/** The devnet chain as a stand-in: her smart account, every budget's policies, the shared account, each budget's coin in the vault. */
function chain(options = {}) {
  const map = new Map([
    [settings.toBase58(), settingsAccount(7n)],
    [policyA.toBase58(), policyAccount(1, mandatePolicy(termsA, accounts))],
    [policyB.toBase58(), policyAccount(2, mandatePolicy(termsB, accounts))],
    [saleB.toBase58(), policyAccount(3, salePolicyOf(termsB, accounts))],
    [policyC.toBase58(), policyAccount(4, mandatePolicy(termsC, accounts))],
    [saleC.toBase58(), policyAccount(5, copySalePolicyOf(termsC, accounts, 0))],
    [policyD.toBase58(), policyAccount(6, mandatePolicy(termsD, accounts))],
    [saleD.toBase58(), policyAccount(7, copySalePolicyOf(termsD, accounts, 0))],
    [budget.toBase58(), tokenAccount(NATIVE_MINT, vault, options.pooled ?? POOLED)],
    [heldB.toBase58(), tokenAccount(coinB, vault, 7_000n)],
    [heldC.toBase58(), tokenAccount(coinC, vault, 5_000n)],
    [heldD.toBase58(), tokenAccount(coinD, vault, 3_000n)],
    [coinB.toBase58(), mintAccount()],
    [coinC.toBase58(), mintAccount()],
    [coinD.toBase58(), mintAccount()],
    [herWsol.toBase58(), tokenAccount(NATIVE_MINT, human, 0n)],
  ]);
  for (const gone of options.gone ?? []) map.delete(gone.toBase58());
  return {
    map,
    getGenesisHash: async () => DEVNET_GENESIS,
    getAccountInfo: async (key) => map.get(key.toBase58()) ?? null,
    getMultipleAccountsInfo: async (keys) => keys.map((key) => map.get(key.toBase58()) ?? null),
    getTokenAccountBalance: async (key) => {
      const info = map.get(key.toBase58());
      if (!info || !info.owner.equals(TOKEN_PROGRAM_ID)) throw new Error("no such account");
      return { value: { amount: info.data.readBigUInt64LE(64).toString() } };
    },
    getTokenAccountsByOwner: async (owner, { programId }) => ({
      value: [...map].filter(([, info]) => info.owner.equals(programId) && info.data.length >= 64 && new PublicKey(info.data.subarray(32, 64)).equals(owner)).map(([key, info]) => ({ pubkey: new PublicKey(key), account: info })),
    }),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    getBlockHeight: async () => 10,
  };
}

/* ------------------------------------------------------------------ the stop's transactions, read back */

const TRANSFER_CHECKED = 12;
const EXECUTE_SYNC = Buffer.from(ownerExecuteInstruction({ settings, signer: human, instructions: [] }).data.subarray(0, 8));

/** Every instruction of a stop's transactions, the owner's executions opened into the instructions they run for the vault. */
function stopInstructions(answer) {
  assert.equal(answer.ok, true, answer.reason);
  const out = [];
  for (const wire of answer.transactions) {
    for (const ix of TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message).instructions) {
      out.push({ program: ix.programId, keys: ix.keys.map((key) => key.pubkey), data: ix.data });
      if (!ix.programId.equals(SSA_PROGRAM_ID) || !Buffer.from(ix.data.subarray(0, 8)).equals(EXECUTE_SYNC) || ix.data[10] !== 0) continue;
      const keys = ix.keys.slice(3).map((key) => key.pubkey);
      const inner = ix.data.subarray(15);
      let at = 1;
      for (let index = 0; index < inner[0]; index += 1) {
        const program = keys[inner[at]];
        const count = inner[at + 1];
        const named = [...inner.subarray(at + 2, at + 2 + count)].map((k) => keys[k]);
        at += 2 + count;
        const length = inner.readUInt16LE(at);
        out.push({ program, keys: named, data: inner.subarray(at + 2, at + 2 + length) });
        at += 2 + length;
      }
    }
  }
  return out;
}
const transferred = (ixs, from, to) => ixs.filter((ix) => ix.program.equals(TOKEN_PROGRAM_ID) && ix.data[0] === TRANSFER_CHECKED && ix.keys[0].equals(from) && ix.keys[2].equals(to)).map((ix) => ix.data.readBigUInt64LE(1));
const named = (answer, key) => answer.transactions.some((wire) => VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message.staticAccountKeys.some((k) => k.equals(key)));
const stopCopy = async (row, store, connection = chain()) => reviewCopyStop(row, agent, connection, { store, now: () => NOW });

/* ------------------------------------------------------------------ 1. what she moved in, and what it spent */

test("her review writes what her signature moves in for the copy — the review's own figure — and the record counts every buy from it", async () => {
  /* The review's record: the very sum its first transaction moves into her vault. */
  const store = createMemoryGuardStore();
  const configData = Buffer.alloc(96);
  Buffer.from([196, 210, 90, 231, 144, 149, 140, 63]).copy(configData, 0);
  configData.writeBigUInt64LE(4n, 8);
  seeded("treasury").toBuffer().copy(configData, 64);
  const known = new Map([
    [coinC.toBase58(), mintAccount()],
    [ssaAddress.programConfig().toBase58(), { owner: SSA_PROGRAM_ID, data: configData, lamports: 1, executable: false }],
    /* The fee wallet of 2026-12-01: its SOL account open, as the review asks before her signature. */
    [agentFeeAccount(NATIVE_MINT, currentAgentFeeWallet()).toBase58(), { owner: TOKEN_PROGRAM_ID, data: Buffer.concat([NATIVE_MINT.toBuffer(), currentAgentFeeWallet().toBuffer(), Buffer.alloc(101)]), lamports: 1, executable: false }],
  ]);
  const connection = {
    getGenesisHash: async () => MAINNET_GENESIS,
    getAccountInfo: async (key) => known.get(key.toBase58()) ?? null,
    getEpochInfo: async () => ({ epoch: 800 }),
    getSlot: async () => 1,
    getBlockTime: async () => Math.floor(NOW / 1000),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 9 }),
  };
  const review = await reviewCopyEnable(
    { owner: human.toBase58(), leader, budget: { perDay: termsC.perDay, perTrade: termsC.perTrade, days: 7 }, sharePct: 25, boundPct: 5, coins: [{ mint: coinC.toBase58() }] },
    { open: true, network: "mainnet", pool: null, agent },
    connection,
    { origin: async () => ({ launchedHere: false, creator: null }), dayCoins: async () => 4_000_000n, sides: async (mint) => uncataloguedFacts(mint), stocks: NO_STOCKS, store, now: () => NOW },
  );
  assert.equal(review.ok, true, review.reason);
  assert.equal(review.row.fundRaw, review.fundLamports, "the record's figure is what the review moves in");
  assert.equal(review.row.fundRaw, FUND_C.toString());
  assert.equal(review.row.spentGoneRaw, "0", "and it counts from the start");
  const herBudget = tokenAccountOf(new PublicKey(review.row.mandate.vault), NATIVE_MINT);
  const moved = review.transactions
    .flatMap((wire) => TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message).instructions)
    .filter((ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 2 && ix.keys[1].pubkey.equals(herBudget));
  assert.deepEqual(moved.map((ix) => ix.data.readBigUInt64LE(4)), [FUND_C], "one transfer of exactly that into her vault's budget");
  /* A copy of before knows neither: its rest is not known, and it buys by its day's cap as ever. */
  const before = rowOf(mandateC, { orders: [buyOrder(coinC, SPENT_C)] });
  assert.equal(before.fundRaw, undefined);
  assert.deepEqual([copyFundOf(before), copyRestOf(before), copyOwnLeft(before)], [null, null, null]);
});

test("its own: what she moved in less what its done buys spent, less its buys on their way; a failed or refused buy spent nothing", () => {
  const row = rowC({ orders: [buyOrder(coinC, 20_000_000n), buyOrder(coinC, 10_000_000n), buyOrder(coinC, 10_000_000n, "failed"), buyOrder(coinC, 10_000_000n, "refused"), buyOrder(coinC, 10_000_000n, "missed"), buyOrder(coinC, 7_000_000n, "sent")] });
  assert.deepEqual(copySpent(row), { spent: 30_000_000n, pending: 7_000_000n });
  assert.equal(copyRestOf(row), FUND_C - 30_000_000n);
  assert.equal(copyOwnLeft(row), FUND_C - 37_000_000n);
  /* Spent past what she moved in (a record written by hand): nothing left, never below zero. */
  assert.equal(copyOwnLeft(rowC({ fund: 1_000n })), 0n);
});

test("a buy only from its own: past what she moved in the copy misses the leader's buy as «budget» — however much the shared account holds, whatever the day allows", async () => {
  const size = copyBuySize(termsC.perTrade, termsC.perDay, 1);
  const trade = { signature: "leader-buy", slot: 500, at: Math.floor(NOW / 1000) - 30, side: "buy", mint: coinC.toBase58(), tokensRaw: "4000000", decimals: 6, quote: "SOL", quoteAmount: 0.1, paidBy: null };
  /* Its day: 0.03 SOL spent of 0.04 — the day lets one more buy of 0.01; its own: 0.035 moved in, 0.005 left. */
  const short = rowC({ fund: SPENT_C + size / 2n });
  assert.deepEqual(nextCopySteps(short, [trade], NOW).map((step) => [step.kind, step.missed]), [["miss", "budget"]]);
  /* Its own holds the buy: it buys, as before. */
  assert.deepEqual(nextCopySteps(rowC({ fund: SPENT_C + size }), [trade], NOW).map((step) => step.kind), ["buy"]);
  /* A buy on its way counts: what it may still spend is not spent twice — a lamport short, no buy. */
  const onTheWay = (amount) => rowC({ fund: 20_000_000n + size, orders: [buyOrder(coinC, 20_000_000n - 1n), buyOrder(coinC, amount, "sent")] });
  assert.deepEqual(nextCopySteps(onTheWay(2n), [trade], NOW).map((step) => step.missed ?? step.kind), ["budget"]);
  assert.deepEqual(nextCopySteps(onTheWay(1n), [trade], NOW).map((step) => step.missed ?? step.kind), ["buy"]);
  /* A copy of before buys by its day's cap alone, as ever. */
  assert.deepEqual(nextCopySteps(rowOf(mandateC, { orders: [buyOrder(coinC, SPENT_C)] }), [trade], NOW).map((step) => step.kind), ["buy"]);

  /* The pass beside the bot and the agent on her shared account: written as missed, nothing built, nothing sent. */
  const store = await storeWith([short]);
  const sent = [];
  const lines = await runCopyMoneyPass({
    store,
    cluster: "devnet",
    connection: chain(),
    key: { mode: "env", keyRef: null, sign: async () => assert.fail("nothing is signed") },
    agent,
    journal: async () => {},
    venue: { unitsFor: async () => assert.fail("no price asked"), buy: async () => assert.fail("no buy built"), sell: async () => assert.fail("no sale"), received: async () => null },
    readLeader: async () => [trade],
    now: () => NOW,
    trade: async (input) => (sent.push(input), assert.fail("nothing is sent")),
    screen: { origin: async () => ({ launchedHere: false, creator: null }), ryntra: async () => new Set() },
  });
  assert.deepEqual(lines, [{ policy: policyC.toBase58(), did: "missed" }]);
  const after = await readCopyRow(store, "devnet", policyC.toBase58());
  assert.deepEqual([after.orders[0].status, after.orders[0].missed], ["missed", "budget"]);
  assert.equal(copySpent(after).spent, SPENT_C, "nothing more spent");
  assert.equal(sent.length, 0);
});

test("a long copy: the orders the record lets go are counted — what every buy spent stays known; an order on its way is never let go", () => {
  /* 450 buys, each on a day of its own, with misses between: far past the orders a record keeps. */
  let row = rowC({ orders: [], since: NOW - 500 * 86_400_000 });
  let total = 0n;
  for (let day = 0; day < 450; day += 1) {
    const at = NOW - (450 - day) * 86_400_000;
    const amount = 1_000_000n + BigInt(day);
    total += amount;
    row = withOrders(row, [buyOrder(coinC, amount, "ok", at, day), buyOrder(coinC, 0n, "missed", at + 1, day), buyOrder(coinC, 5_000_000n, "failed", at + 2, day)], new Date(at + 3).toISOString());
  }
  assert.ok(row.orders.length <= COPY_ORDERS_KEPT, "the record keeps only so many");
  assert.ok(parseCopyRow(row), "and stays a record");
  assert.equal(copySpent(row).spent, total, "yet knows what every buy spent");
  assert.equal(copyRestOf(row), FUND_C > total ? FUND_C - total : 0n);
  /* A buy on its way, days old, is never pushed out by misses: its fate is read back first. */
  const stuck = buyOrder(coinC, 9_000_000n, "sent", NOW - 5 * 86_400_000, 1);
  let held = withOrders(rowC({ orders: [] }), [stuck], new Date(NOW - 5 * 86_400_000).toISOString());
  for (let index = 0; index < 3 * COPY_ORDERS_KEPT; index += 1) held = withOrders(held, [buyOrder(coinC, 0n, "missed", NOW - 1_000 + index)], new Date(NOW).toISOString());
  assert.ok(held.orders.some((order) => order.signature === stuck.signature && order.status === "sent"));
  assert.equal(copySpent(held).pending, 9_000_000n);
  /* A copy of before never gets a count: one shorter than the truth would read as its own. */
  const old = withOrders(rowOf(mandateC, { orders: [] }), [buyOrder(coinC, 1n)], new Date(NOW).toISOString());
  assert.equal(old.spentGoneRaw, undefined);
});

/* ------------------------------------------------------------------ 2. the books a stop asks */

test("a copy's record is a book to every stop: what she moved in and what it spent — only hers, on this account, spending from it", async () => {
  const store = await storeWith([rowC(), rowOf(mandateD, { orders: [buyOrder(coinD, SPENT_D)] })]);
  const ask = (policy, over = {}) => ({ owner: human, settings, account: budget, policy, ...over });
  assert.deepEqual(await copyBooks({ store, network: "devnet" })(ask(policyC)), { fund: FUND_C, spent: SPENT_C, pending: 0n, perTrade: termsC.perTrade, whole: true });
  /* A copy of before: a budget whose fund is not known. */
  assert.equal((await copyBooks({ store, network: "devnet" })(ask(policyD))).fund, null);
  /* Not hers, not this account, not spending from it, another network — no book. */
  for (const over of [{ owner: seeded("stranger") }, { settings: ssaAddress.settings(12n) }, { account: herWsol }]) assert.equal(await copyBooks({ store, network: "devnet" })(ask(policyC, over)), null);
  assert.equal(await copyBooks({ store, network: "mainnet" })(ask(policyC)), null);
  /* Every budget at once: the agent's book first, then the copies'. */
  const books = vaultBooks({ store, network: "devnet" });
  assert.equal((await books(ask(policyA))).fund, FUND_A);
  assert.equal((await books(ask(policyC))).fund, FUND_C);
  assert.equal(await books(ask(saleC)), null);
  /* A book that does not answer throws: the stop leaves the money where it is. */
  const down = { ...store, versioned: () => ({ get: async () => Promise.reject(new Error("store down")) }), collection: () => ({ get: async () => Promise.reject(new Error("store down")) }) };
  await assert.rejects(vaultBooks({ store: down, network: "devnet" })(ask(policyC)));
});

/* ------------------------------------------------------------------ 3. her stop */

test("her copy's stop beside the bot and the agent: exactly its own rest comes home — the bot's and the agent's money and coin stay — and the answer says so", async () => {
  const store = await storeWith([rowC()]);
  const pooled = REST.a + REST.b + REST.c;
  const answer = await stopCopy(await readCopyRow(store, "devnet", policyC.toBase58()), store, chain({ pooled, gone: [policyD, saleD] }));
  const ixs = stopInstructions(answer);
  assert.deepEqual(transferred(ixs, budget, herWsol), [REST.c], "its own rest, to the lamport, into her own wrapped SOL");
  assert.ok(named(answer, policyC) && named(answer, saleC), "the copy's policies off");
  assert.ok(!named(answer, policyA) && !named(answer, policyB) && !named(answer, saleB) && !named(answer, heldB), "the bot's and the agent's policies and coin stay");
  assert.deepEqual(transferred(ixs, heldC, tokenAccountOf(human, coinC)), [5_000n], "its coin home");
  assert.deepEqual([answer.returnLamports, answer.keptLamports, answer.keptOwnLamports, answer.homeWrapped], [REST.c.toString(), (REST.a + REST.b).toString(), "0", true]);
  /* Its freeze not in the book (the book did not take it): one order more stays behind, as before. */
  const unfrozen = await reviewCopyStop(rowC(), agent, chain({ pooled, gone: [policyD, saleD] }), { store: await storeWith([]), now: () => NOW });
  assert.deepEqual(transferred(stopInstructions(unfrozen), budget, herWsol), [REST.c - termsC.perTrade]);
  /* A buy of its on its way stays behind too — and is said as the copy's own. */
  const moving = await storeWith([rowC({ orders: [buyOrder(coinC, SPENT_C), buyOrder(coinC, 4_000_000n, "sent")] })]);
  const held = await stopCopy(await readCopyRow(moving, "devnet", policyC.toBase58()), moving, chain({ pooled, gone: [policyD, saleD] }));
  assert.deepEqual(transferred(stopInstructions(held), budget, herWsol), [REST.c - 4_000_000n]);
  assert.equal(held.keptOwnLamports, "4000000");
});

test("her copy's stop beside another copy: its own rest comes home — never 0 — and never a lamport of the other's", async () => {
  /* Both copies know what she moved in: every budget on the account is known, all that is free comes home. */
  const both = await storeWith([rowC(), rowD()]);
  const answer = await stopCopy(await readCopyRow(both, "devnet", policyC.toBase58()), both);
  assert.deepEqual(transferred(stopInstructions(answer), budget, herWsol), [REST.c]);
  assert.ok(!named(answer, policyD) && !named(answer, saleD) && !named(answer, heldD), "the other copy's policies and coin stay");
  assert.equal(answer.keptLamports, (REST.a + REST.b + REST.d).toString());
  /* The other a copy of before, which knows nothing: still its own rest by its own record. */
  const old = await storeWith([rowC(), rowOf(mandateD, { orders: [buyOrder(coinD, SPENT_D)] })]);
  const beside = await stopCopy(await readCopyRow(old, "devnet", policyC.toBase58()), old);
  assert.deepEqual(transferred(stopInstructions(beside), budget, herWsol), [REST.c]);
  /* This one a copy of before, the other known: what no budget counts on comes home — its rest, as the books say. */
  const mine = await storeWith([rowOf(mandateC, { orders: [buyOrder(coinC, SPENT_C)] }), rowD()]);
  const known = await stopCopy(await readCopyRow(mine, "devnet", policyC.toBase58()), mine);
  assert.deepEqual(transferred(stopInstructions(known), budget, herWsol), [REST.c]);
  assert.equal(known.keptOwnLamports, undefined, "its own share is not known");
  /* Both of before: as before — nothing comes home, the rules still go. */
  const neither = await storeWith([rowOf(mandateC, { orders: [buyOrder(coinC, SPENT_C)] }), rowOf(mandateD, { orders: [buyOrder(coinD, SPENT_D)] })]);
  const none = await stopCopy(await readCopyRow(neither, "devnet", policyC.toBase58()), neither);
  assert.deepEqual(transferred(stopInstructions(none), budget, herWsol), []);
  assert.ok(named(none, policyC));
  assert.equal(none.returnLamports, "0");
});

test("the bot's stop beside a copy: the copy is a budget its book knows — her stop again brings the bot's last margin home, never the copy's money", async () => {
  /* After the bot's first stop: its rules gone, its margin (one trade) still in the account beside the agent's and the copy's money. */
  const margin = termsA.perTrade;
  const pooled = REST.b + REST.c + margin;
  const connection = chain({ pooled, gone: [policyA, policyD, saleD] });
  const store = await storeWith([rowC()]);
  const stopA = { owner: human.toBase58(), settings: settings.toBase58(), policy: policyA.toBase58() };
  const before = await reviewStop(stopA, "devnet", connection, { books: agentBooks({ store, network: "devnet" }) });
  assert.equal(before.ok === false || before.fundLamports === "0", true, "the agent's book alone: the copy is not known, nothing comes home");
  const after = await reviewStop(stopA, "devnet", connection, { books: vaultBooks({ store, network: "devnet" }) });
  assert.equal(after.fundLamports, margin.toString(), "the margin home, exactly");
  assert.deepEqual(transferred(stopInstructions(after), budget, herWsol), [margin]);
  assert.equal(after.keptLamports, (REST.b + REST.c).toString(), "what the agent and the copy count on stays");
  /* The first stop of the bot beside the copy: its rest less one trade home — the copy's untouched. */
  const first = await reviewStop(stopA, "devnet", chain({ pooled: REST.a + REST.b + REST.c, gone: [policyD, saleD] }), { books: vaultBooks({ store, network: "devnet" }) });
  assert.deepEqual(transferred(stopInstructions(first), budget, herWsol), [REST.a - margin]);
  assert.equal(first.keptLamports, (REST.b + REST.c + margin).toString());
});

test("after her copy's stop, the shared account and the others' coins are theirs — never «the rest» of the copy", async () => {
  const row = rowC();
  /* Her copy's rules gone; its coin home; the shared account open for the others, their coin in the vault. */
  const shared = await copyStanding(row, agent, chain({ gone: [policyC, saleC, heldC] }));
  assert.deepEqual(shared, { buy: false, policies: 0, budget: false, account: true, accounts: 0, rest: false });
  /* Its own coin still there: the rest to take. */
  assert.equal((await copyStanding(row, agent, chain({ gone: [policyC, saleC] }))).accounts, 1);
  /* Alone on its account: the budget's account still standing is the rest, as ever. */
  const alone = await copyStanding(row, agent, chain({ gone: [policyC, saleC, heldC, policyA, policyB, saleB, policyD, saleD, heldB, heldD] }));
  assert.deepEqual(alone, { buy: false, policies: 0, budget: true, account: true, accounts: 0, rest: true });
});

test("the stop's answer of the money: what comes home, what stays and how much of it is the copy's — alone, all of it home", () => {
  assert.deepEqual(stopMoneyOf(null, true), {});
  assert.deepEqual(stopMoneyOf({ shared: false, home: 700n, kept: 0n, own: 0n }, true), { returnLamports: "700" });
  assert.deepEqual(stopMoneyOf({ shared: true, home: 50n, kept: 30n, own: 10n }, false), { returnLamports: "50", keptLamports: "30", keptOwnLamports: "10", homeWrapped: true });
  assert.deepEqual(stopMoneyOf({ shared: true, home: 0n, kept: 30n, own: null, unread: true }, false), { returnLamports: "0", keptLamports: "30" });
});

/* ------------------------------------------------------------------ 4. the review of this branch */

test("her stop on its way, marked in the copy's own record with her freeze: no order of the copy and no «Resume» until it can no longer land", async () => {
  const store = await storeWith([rowC()]);
  const pooled = REST.a + REST.b + REST.c;
  const connection = chain({ pooled, gone: [policyD, saleD] });
  const answer = await stopCopy(await readCopyRow(store, "devnet", policyC.toBase58()), store, connection);
  assert.deepEqual(transferred(stopInstructions(answer), budget, herWsol), [REST.c]);
  const marked = await readCopyRow(store, "devnet", policyC.toBase58());
  assert.deepEqual([marked.frozen, marked.stoppingAt], [true, NOW], "her freeze and her stop's mark — one write");
  /* No order is written while it may land, even unfrozen. */
  const { frozen: _frozen, ...unfrozen } = marked;
  const trade = { signature: "leader-buy", slot: 900, mint: coinC.toBase58(), side: "buy" };
  assert.equal(raceOf(unfrozen, trade, NOW + 60_000), "her stop is on its way");
  assert.equal(raceOf(unfrozen, trade, NOW + COPY_STOP_HOLD_MS), null);
  /* «Resume» waits — decided in the record's own compare-and-set. */
  const resume = (at) => setCopyFrozen(store, { cluster: "devnet", owner: human.toBase58(), policy: policyC.toBase58(), frozen: false }, () => at);
  assert.deepEqual(await resume(NOW + 60_000), { ok: false, code: "STOPPING" }, "a minute on: still held");
  assert.equal((await readCopyRow(store, "devnet", policyC.toBase58())).frozen, true, "and still frozen");
  assert.equal((await resume(NOW + COPY_STOP_HOLD_MS)).ok, true, "past the hold: hers to resume");
  /* Her freeze not in the book (the record did not take it): one order more stays behind, as before. */
  const stubborn = await storeWith([rowC()]);
  const versioned = stubborn.versioned.bind(stubborn);
  stubborn.versioned = (name) => {
    const inner = versioned(name);
    return { get: inner.get.bind(inner), set: inner.set.bind(inner), delete: inner.delete?.bind(inner), valuesWithPrefix: inner.valuesWithPrefix?.bind(inner), compareAndSet: async () => false };
  };
  const kept = await stopCopy(rowC(), stubborn, connection);
  assert.deepEqual(transferred(stopInstructions(kept), budget, herWsol), [REST.c - termsC.perTrade]);
  /* A stop that hands out nothing can never land: its mark goes, her freeze stays. */
  const idle = await storeWith([rowC()]);
  const nothing = await stopCopy(await readCopyRow(idle, "devnet", policyC.toBase58()), idle, chain({ gone: [policyC, saleC, budget, heldC] }));
  assert.equal(nothing.ok, false);
  const after = await readCopyRow(idle, "devnet", policyC.toBase58());
  assert.deepEqual([after.frozen, after.stoppingAt], [true, undefined]);
  assert.equal((await setCopyFrozen(idle, { cluster: "devnet", owner: human.toBase58(), policy: policyC.toBase58(), frozen: false }, () => NOW + 1_000)).ok, true);
});

test("a coin of her copy's own that another bot of hers lives on stays with it — and her stop names it, never «your coins are back»", async () => {
  /* D copies the same coin as C: the coin's account in her vault is named by D's sale. */
  const termsSame = copyTerms(coinC);
  const store = await storeWith([rowC(), rowOf(mandateOf(termsSame, policyD, 6n, saleD), { fund: FUND_D, orders: [buyOrder(coinC, SPENT_D)] })]);
  const connection = chain({ gone: [heldD] });
  connection.map.set(policyD.toBase58(), policyAccount(6, mandatePolicy(termsSame, accounts)));
  connection.map.set(saleD.toBase58(), policyAccount(7, copySalePolicyOf(termsSame, accounts, 0)));
  const answer = await stopCopy(await readCopyRow(store, "devnet", policyC.toBase58()), store, connection);
  assert.deepEqual(answer.skipped, [{ mint: coinC.toBase58(), reason: COPY_SHARED_COIN }]);
  assert.ok(!named(answer, heldC), "the coin's account stays with D");
  assert.deepEqual(transferred(stopInstructions(answer), budget, herWsol), [REST.c], "C's own money still comes home");
});

test("a second stop that hands out nothing gives the first one's mark back; a stop whose switch did not take still takes its own mark back", async () => {
  const store = await storeWith([rowC()]);
  const connection = chain({ pooled: REST.a + REST.b + REST.c, gone: [policyD, saleD] });
  /* The first stop, built and out for her signature. */
  assert.equal((await reviewCopyStop(await readCopyRow(store, "devnet", policyC.toBase58()), agent, connection, { store, now: () => NOW })).ok, true);
  /* A second, from another device, half a minute on: its reads fail — nothing handed out. */
  const broken = { ...connection, getMultipleAccountsInfo: async () => Promise.reject(new Error("rpc down")) };
  const second = await reviewCopyStop(await readCopyRow(store, "devnet", policyC.toBase58()), agent, broken, { store, now: () => NOW + 30_000 });
  assert.equal(second.ok, false);
  assert.equal((await readCopyRow(store, "devnet", policyC.toBase58())).stoppingAt, NOW, "the first stop's mark is back");
  assert.deepEqual(await setCopyFrozen(store, { cluster: "devnet", owner: human.toBase58(), policy: policyC.toBase58(), frozen: false }, () => NOW + 60_000), { ok: false, code: "STOPPING" });
  /* Her freeze's switch does not take, the record does: the stop knows its mark, and takes it back when it hands out nothing. */
  const switchless = await storeWith([rowC()]);
  const collection = switchless.collection.bind(switchless);
  switchless.collection = (name) => {
    const inner = collection(name);
    return { ...inner, get: inner.get.bind(inner), delete: inner.delete.bind(inner), set: async () => Promise.reject(new Error("store down")) };
  };
  assert.equal((await reviewCopyStop(await readCopyRow(switchless, "devnet", policyC.toBase58()), agent, broken, { store: switchless, now: () => NOW })).ok, false);
  const after = await readCopyRow(switchless, "devnet", policyC.toBase58());
  assert.deepEqual([after.frozen, after.stoppingAt], [true, undefined]);
});

test("a mark that can no longer land goes — on the pass's next turn and with «Resume» — so every build reads the record", async () => {
  const stale = { ...rowC(), frozen: true, stoppingAt: NOW - COPY_STOP_HOLD_MS - 1 };
  const store = await storeWith([stale]);
  const lines = await runCopyMoneyPass({
    store,
    cluster: "devnet",
    connection: chain(),
    key: { mode: "env", keyRef: null, sign: async () => assert.fail("nothing is signed") },
    agent,
    journal: async () => {},
    venue: { unitsFor: async () => assert.fail("no price"), buy: async () => assert.fail("no buy"), sell: async () => assert.fail("no sale"), received: async () => null },
    readLeader: async () => [],
    now: () => NOW,
    screen: { origin: async () => ({ launchedHere: false, creator: null }), ryntra: async () => new Set() },
  });
  assert.deepEqual(lines, [{ policy: policyC.toBase58(), did: "frozen" }]);
  const after = await readCopyRow(store, "devnet", policyC.toBase58());
  assert.deepEqual([after.frozen, after.stoppingAt], [true, undefined], "frozen still, the mark gone");
  /* «Resume» past the hold drops a mark left behind too. */
  const resumed = await storeWith([stale]);
  assert.equal((await setCopyFrozen(resumed, { cluster: "devnet", owner: human.toBase58(), policy: policyC.toBase58(), frozen: false }, () => NOW)).ok, true);
  const open = await readCopyRow(resumed, "devnet", policyC.toBase58());
  assert.deepEqual([open.frozen, open.stoppingAt], [undefined, undefined]);
});
