/* Two budgets of one smart account on one vault. Every budget of hers stands on vault 0: one account of SOL for
   all of them. Her stop of one budget leaves every account another budget still lives on as it is — the budget's account
   stays open with what the other budget counts on, the other's coin stays in the vault — and takes home only the rest;
   the last budget's stop takes it all home as ever. Policies here are the bytes the program keeps (the approval's own
   state); the chain is a stand-in. No network, no key. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Keypair, PublicKey, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { writeEntry } from "./book.server.ts";
import { tokenAccountOf } from "./human.ts";
import { reviewStop } from "./service.server.ts";
import { NO_NEIGHBOURS, agentBooks, firstLimitMint, names, selfShareOf, sharedAccountAtStop, spends, vaultNeighbours } from "./shared-vault.server.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ownerExecuteInstruction, readSettings, settingsSyncInstruction, ssaAddress } from "./ssa.ts";
import { copySalePolicyOf, heldAccountOf, mandatePolicy, salePolicyOf } from "./terms.ts";

const seeded = (name) => Keypair.fromSeed(createHash("sha256").update(`shared-vault ${name}`).digest()).publicKey;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const NOW = Date.parse("2026-11-28T12:00:00Z");
const EXPIRES = BigInt(Math.floor(NOW / 1000)) + 7n * 86_400n;

const human = seeded("human");
const agent = seeded("agent");
const pool = seeded("pool");
const coin = seeded("coin");
const settings = ssaAddress.settings(9n);
const vault = ssaAddress.vault(settings, 0);
const budget = tokenAccountOf(vault, NATIVE_MINT);
const herWsol = tokenAccountOf(human, NATIVE_MINT);
const heldB = heldAccountOf(vault, { mint: coin, program: TOKEN_PROGRAM_ID });
const herCoin = tokenAccountOf(human, coin);

/* A — regular buys of the coin into her wallet; B — the agent keeps the coin in her vault and sells it on its own. */
const base = { human, agent, budgetMint: NATIVE_MINT, perTrade: 10_000_000n, perDay: 40_000_000n, slippageBps: 100, expiresAt: EXPIRES, venue: { kind: "dlmm", pool } };
const termsA = base;
const termsB = { ...base, heldCoin: { mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 5_000_000n } };
const accounts = { vault, budgetAccount: budget };
const policyA = ssaAddress.policy(settings, 1n);
const policyB = ssaAddress.policy(settings, 2n);
const saleB = ssaAddress.policy(settings, 3n);

const FUND_A = 300_000_000n;
const FUND_B = 200_000_000n;
const SPENT_A = 50_000_000n;
const SPENT_B = 20_000_000n;
const POOLED = FUND_A + FUND_B - SPENT_A - SPENT_B;

/* ------------------------------------------------------------------ accounts as the programs keep them */

const u16 = (n) => Buffer.from([n & 255, n >> 8]);
const u32 = (n) => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(n);
  return out;
};
const u64 = (n) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(n));
  return out;
};

/** A policy as the program keeps it: its head (settings, seed, one signer, threshold, time lock), then the state the approval wrote. */
function policyAccount(seed, rules, signer = agent, at = settings) {
  const head = Buffer.concat([Buffer.from([222, 135, 7, 163, 235, 177, 33, 68]), at.toBuffer(), u64(seed), Buffer.alloc(1 + 8 + 8), u32(1), signer.toBuffer(), Buffer.from([7]), u16(1), u32(0)]);
  const create = settingsSyncInstruction({ settings: at, rentPayer: human, signers: [human], policyAccounts: [ssaAddress.policy(at, BigInt(seed))], actions: [{ kind: "policyCreate", create: { seed: BigInt(seed), policy: rules, signers: [{ key: signer, permissions: 7 }], threshold: 1, start: null, expiresAt: EXPIRES } }] });
  /* The instruction's bytes: discriminator, signers' count, the actions' count, the action's tag and seed — then the state. */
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

/** The devnet chain as a stand-in: her smart account, both budgets' policies, the shared account, B's coin in the vault. */
function chain(options = {}) {
  const map = new Map([
    [settings.toBase58(), settingsAccount(options.counter ?? 3n)],
    [policyA.toBase58(), policyAccount(1, mandatePolicy(termsA, accounts))],
    [policyB.toBase58(), policyAccount(2, mandatePolicy(termsB, accounts))],
    [saleB.toBase58(), policyAccount(3, salePolicyOf(termsB, accounts))],
    [budget.toBase58(), tokenAccount(NATIVE_MINT, vault, POOLED)],
    [heldB.toBase58(), tokenAccount(coin, vault, 7_000n)],
    [coin.toBase58(), mintAccount()],
    [herWsol.toBase58(), tokenAccount(NATIVE_MINT, human, 0n)],
  ]);
  for (const gone of options.gone ?? []) map.delete(gone.toBase58());
  for (const [key, info] of options.extra ?? []) map.set(key.toBase58(), info);
  return {
    map,
    getGenesisHash: async () => DEVNET_GENESIS,
    getAccountInfo: async (key) => map.get(key.toBase58()) ?? null,
    getMultipleAccountsInfo: async (keys) => {
      /* Only the read of the other policies names B's buy among many. */
      if (options.policiesFail && keys.some((key) => key.equals(policyB))) throw new Error("rpc down");
      return keys.map((key) => map.get(key.toBase58()) ?? null);
    },
    getTokenAccountBalance: async (key) => {
      const info = map.get(key.toBase58());
      if (!info || !info.owner.equals(TOKEN_PROGRAM_ID)) throw new Error("no such account");
      return { value: { amount: info.data.readBigUInt64LE(64).toString() } };
    },
    getTokenAccountsByOwner: async (owner, { programId }) => ({
      value: [...map].filter(([, info]) => info.owner.equals(programId) && info.data.length >= 64 && new PublicKey(info.data.subarray(32, 64)).equals(owner)).map(([key, info]) => ({ pubkey: new PublicKey(key), account: info })),
    }),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
  };
}

/** The agent's book: both budgets, what she moved in for each and what each one's done trades spent. */
async function book(only = ["a", "b"], options = {}) {
  const store = createMemoryGuardStore();
  const entry = (policy, fund, spent, extra = {}) => ({
    v: 1,
    cluster: "devnet",
    record: { owner: human.toBase58(), settings: settings.toBase58(), vault: vault.toBase58(), policy: policy.toBase58(), budget: budget.toBase58(), perTrade: base.perTrade.toString(), perDay: base.perDay.toString(), expiresAt: EXPIRES.toString(), ...(extra.record ?? {}) },
    fundRaw: fund.toString(),
    strategy: "steady",
    said: null,
    receiveMint: coin.toBase58(),
    status: "working",
    trades: [
      { at: NOW - 60_000, status: "ok", signature: "done", spentRaw: spent.toString(), receivedRaw: "1", reason: null },
      { at: NOW - 30_000, status: "failed", signature: "refused", spentRaw: "0", receivedRaw: null, reason: "x" },
      ...(extra.pending ? [{ at: NOW - 10_000, status: "failed", signature: "on its way", spentRaw: "0", receivedRaw: null, unsettledRaw: extra.pending, reason: null }] : []),
    ],
    createdAt: NOW - 86_400_000,
    updatedAt: NOW,
  });
  if (only.includes("a")) await writeEntry(store, entry(policyA, FUND_A, SPENT_A, { pending: options.pendingA }));
  if (only.includes("b")) await writeEntry(store, entry(policyB, FUND_B, SPENT_B, { record: { salePolicy: saleB.toBase58(), held: coin.toBase58(), heldDaily: "5000000" } }));
  return store;
}

/* ------------------------------------------------------------------ the stop's own transaction, read back */

const TRANSFER_CHECKED = 12;
const CLOSE_ACCOUNT = 9;
/** The program's synchronous execution: an owner's (`SyncPayload::Transaction`, 0) or a policy's. */
const EXECUTE_SYNC = Buffer.from(ownerExecuteInstruction({ settings, signer: human, instructions: [] }).data.subarray(0, 8));

/** Every instruction of a stop's transactions, the owner's executions opened into the instructions they run for the vault. */
function stopInstructions(answer) {
  assert.equal(answer.ok, true, answer.reason);
  const out = [];
  for (const wire of answer.transactions) {
    for (const ix of TransactionMessage.decompile(VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message).instructions) {
      out.push({ program: ix.programId, keys: ix.keys.map((key) => key.pubkey), data: ix.data });
      /* `ownerExecuteInstruction`: discriminator, vault index, one signer, `SyncPayload::Transaction` (0), the inner bytes. */
      if (!ix.programId.equals(SSA_PROGRAM_ID) || !Buffer.from(ix.data.subarray(0, 8)).equals(EXECUTE_SYNC) || ix.data[10] !== 0) continue;
      const accounts = ix.keys.slice(3).map((key) => key.pubkey);
      const inner = ix.data.subarray(15);
      let at = 1;
      for (let n = 0; n < inner[0]; n += 1) {
        const program = accounts[inner[at]];
        const count = inner[at + 1];
        const keys = [...inner.subarray(at + 2, at + 2 + count)].map((index) => accounts[index]);
        at += 2 + count;
        const length = inner.readUInt16LE(at);
        out.push({ program, keys, data: inner.subarray(at + 2, at + 2 + length), vault: true });
        at += 2 + length;
      }
    }
  }
  return out;
}
const closes = (ixs, account) => ixs.some((ix) => ix.program.equals(TOKEN_PROGRAM_ID) && ix.data[0] === CLOSE_ACCOUNT && ix.keys[0].equals(account));
const transferred = (ixs, from, to) => ixs.filter((ix) => ix.program.equals(TOKEN_PROGRAM_ID) && ix.data[0] === TRANSFER_CHECKED && ix.keys[0].equals(from) && ix.keys[2].equals(to)).map((ix) => ix.data.readBigUInt64LE(1));
const named = (answer, key) => answer.transactions.some((wire) => VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message.staticAccountKeys.some((k) => k.equals(key)));
const stopOf = (policy) => ({ owner: human.toBase58(), settings: settings.toBase58(), policy: policy.toBase58() });

/* ------------------------------------------------------------------ the policies' own bytes */

const PER_TRADE = base.perTrade;
const NEED_A = FUND_A - SPENT_A;
const NEED_B = FUND_B - SPENT_B;
const booksOf = async (only, options) => agentBooks({ store: await book(only, options), network: "devnet" });
/** A copy beside the budgets: its buy names the shared account and SOL's day; no agent's book keeps it. */
const copyTerms = { ...base, copyCoins: [{ mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 1_000n, pool }] };
const copyAt = (seed) => [ssaAddress.policy(settings, BigInt(seed)), policyAccount(seed, mandatePolicy(copyTerms, accounts))];

test("a policy's day's limits are read from the bytes the program keeps: the budget's for a buy, the coin's for a sale", () => {
  assert.ok(firstLimitMint(policyAccount(1, mandatePolicy(termsA, accounts)).data).equals(NATIVE_MINT));
  assert.ok(firstLimitMint(policyAccount(3, salePolicyOf(termsB, accounts)).data).equals(coin));
  const copy = { ...base, copyCoins: [{ mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 1n, pool }, { mint: seeded("other"), program: TOKEN_PROGRAM_ID, dailyMax: 2n, pool }] };
  assert.ok(firstLimitMint(policyAccount(4, copySalePolicyOf(copy, accounts, 0)).data).equals(coin));
  assert.equal(firstLimitMint(policyAccount(5, { ...mandatePolicy(termsA, accounts), spendingLimits: [] }).data), null);
  assert.equal(firstLimitMint(Buffer.alloc(200)), undefined);
  const whole = policyAccount(1, mandatePolicy(termsA, accounts)).data;
  assert.equal(firstLimitMint(whole.subarray(0, whole.length - 300)), undefined);
  /* Who may lower the shared account: a buy of its token; a policy with no limit (the program tracks no account of it);
     one whose later limit is of the token; bytes that do not read. Never a sale of coins only. */
  const neighbour = (data) => ({ address: policyA, data });
  const limit = (mint) => ({ mint, start: 0n, expiration: EXPIRES, period: "daily", maxPerPeriod: 1n });
  assert.equal(spends(neighbour(policyAccount(1, mandatePolicy(termsA, accounts)).data), NATIVE_MINT), true);
  assert.equal(spends(neighbour(policyAccount(3, salePolicyOf(termsB, accounts)).data), NATIVE_MINT), false);
  assert.equal(spends(neighbour(policyAccount(4, copySalePolicyOf(copy, accounts, 0)).data), NATIVE_MINT), false);
  assert.equal(spends(neighbour(policyAccount(5, { ...mandatePolicy(termsA, accounts), spendingLimits: [] }).data), NATIVE_MINT), true);
  assert.equal(spends(neighbour(policyAccount(6, { ...salePolicyOf(termsB, accounts), spendingLimits: [limit(coin), limit(NATIVE_MINT)] }).data), NATIVE_MINT), true);
  assert.equal(spends(neighbour(Buffer.alloc(200)), NATIVE_MINT), true);
});

test("the neighbours on the vault: every standing policy of her account but the stop's own, a foreign one and another vault's — however many seeds", async () => {
  const care = ssaAddress.policy(settings, 4n);
  const income = ssaAddress.policy(settings, 5n);
  const foreign = ssaAddress.policy(settings, 6n);
  const c = chain({
    counter: 6n,
    extra: [
      [care, policyAccount(4, { ...mandatePolicy(termsA, accounts), accountIndex: 1 })],
      [income, policyAccount(5, { ...mandatePolicy(termsA, accounts), accountIndex: 99 })],
      [foreign, policyAccount(6, mandatePolicy(termsA, accounts), agent, ssaAddress.settings(10n))],
    ],
  });
  const state = readSettings(c.map.get(settings.toBase58()).data);
  const around = await vaultNeighbours(c, settings, state, [policyA]);
  assert.deepEqual(around.policies.map((policy) => policy.address.toBase58()).sort(), [policyB, saleB].map(String).sort());
  assert.equal(names(around, budget), true);
  assert.equal(names(around, heldB), true, "B's coin stays in the vault");
  assert.equal(names(around, seeded("nobody")), false);
  /* An account with 1 500 policies: every seed is read, the far one too — never «everything named» on a guess. */
  const far = ssaAddress.policy(settings, 1_500n);
  const crowded = await vaultNeighbours(chain({ counter: 1_500n, gone: [policyB, saleB], extra: [[far, policyAccount(1_500, mandatePolicy(termsB, accounts))]] }), settings, { ...state, policySeed: 1_500n }, [policyA]);
  assert.deepEqual(crowded.policies.map((policy) => policy.address.toBase58()), [far.toBase58()]);
  assert.equal(names(crowded, seeded("nobody")), false);
  await assert.rejects(vaultNeighbours(chain({ policiesFail: true }), settings, state, [policyA]));
  /* A counter no account could have written is no account read: no stop on a guess. */
  await assert.rejects(vaultNeighbours(chain(), settings, { ...state, policySeed: 100_001n }, [policyA]));
});

test("what the shared account gives back: all of it alone; with others, what they count on and one trade of the stopping budget stay", async () => {
  const c = chain();
  const state = readSettings(c.map.get(settings.toBase58()).data);
  const books = await booksOf();
  const bLives = await vaultNeighbours(c, settings, state, [policyA]);
  const fullA = selfShareOf({ fund: FUND_A, spent: SPENT_A, pending: 0n, perTrade: PER_TRADE, whole: true }, true);
  const at = (neighbours, use, self = fullA, balance = POOLED) => sharedAccountAtStop({ neighbours, owner: human, settings, account: budget, mint: NATIVE_MINT, balance, self: async () => self }, use);
  assert.deepEqual(await at(NO_NEIGHBOURS, books), { shared: false, home: POOLED, kept: 0n, own: 0n });
  /* B keeps what its book counts on; A's one more trade stays too — the rest comes home. Of what stays, A's own is that trade. */
  assert.deepEqual(await at(bLives, books), { shared: true, home: POOLED - NEED_B - PER_TRADE, kept: NEED_B + PER_TRADE, own: PER_TRADE });
  /* A trade of A's on its way stays as well. */
  const pending = selfShareOf({ fund: FUND_A, spent: SPENT_A, pending: 7_000_000n, perTrade: PER_TRADE, whole: true }, true);
  assert.equal((await at(bLives, books, pending)).home, POOLED - NEED_B - PER_TRADE - 7_000_000n);
  /* A's rules gone already: nothing of A spends — all but what B counts on comes home, the margin too. */
  assert.equal((await at(bLives, books, selfShareOf(null, false))).home, POOLED - NEED_B);
  /* A sale through Jupiter alone (its buy gone): it lands SOL in the account first but spends none — all but A's trade comes home, the account stays. */
  const jupiterSale = chain({ gone: [policyB], extra: [[saleB, policyAccount(3, salePolicyOf({ ...termsB, venue: { kind: "jupiter" } }, accounts))]] });
  assert.deepEqual(await at(await vaultNeighbours(jupiterSale, settings, state, [policyA]), books), { shared: true, home: POOLED - PER_TRADE, kept: PER_TRADE, own: 0n });
  /* The devnet pool's sale does not name the account at all: nothing lives on it but A. */
  assert.equal((await at(await vaultNeighbours(chain({ gone: [policyB] }), settings, state, [policyA]), books)).shared, false);
  /* B not known — no book of it (a copy, a budget the book never joined): A's own rest by its own book, less its trade. */
  assert.deepEqual(await at(bLives, await booksOf(["a"])), { shared: true, home: NEED_A - PER_TRADE, kept: POOLED - NEED_A + PER_TRADE, own: PER_TRADE });
  /* …and A's own rest not known either (its book cut short, or its rules gone): nothing comes home now. */
  assert.equal((await at(bLives, await booksOf(["a"]), selfShareOf({ fund: FUND_A, spent: SPENT_A, pending: 0n, perTrade: PER_TRADE, whole: false }, true))).home, 0n);
  assert.equal((await at(bLives, await booksOf(["a"]), selfShareOf(null, false))).home, 0n);
  /* No books at all: nothing of a shared account comes home. A book that does not read: nothing comes home, all stays. */
  assert.equal((await at(bLives, undefined)).home, 0n);
  assert.deepEqual(await at(bLives, async () => Promise.reject(new Error("store down"))), { shared: true, home: 0n, kept: POOLED, own: null, unread: true });
  /* Alone on the account: no book is asked at all — a store that is down never touches the stop of her one budget. */
  let asked = 0;
  assert.deepEqual(await sharedAccountAtStop({ neighbours: NO_NEIGHBOURS, owner: human, settings, account: budget, mint: NATIVE_MINT, balance: POOLED, self: async () => (asked++, fullA) }, async () => (asked++, Promise.reject(new Error("store down")))), { shared: false, home: POOLED, kept: 0n, own: 0n });
  assert.equal(asked, 0);
  /* Another owner's entry is not B's book; an entry that does not know what she moved in knows its trade's size still. */
  assert.equal(await books({ owner: seeded("stranger"), settings, account: budget, policy: policyB }), null);
  const store = createMemoryGuardStore();
  await writeEntry(store, { v: 1, cluster: "devnet", record: { owner: human.toBase58(), settings: settings.toBase58(), vault: vault.toBase58(), policy: policyB.toBase58(), budget: budget.toBase58(), perTrade: "7", perDay: "7", expiresAt: "1" }, strategy: "steady", said: null, receiveMint: coin.toBase58(), status: "working", trades: [], createdAt: NOW, updatedAt: NOW });
  const unknownFund = await agentBooks({ store, network: "devnet" })({ owner: human, settings, account: budget, policy: policyB });
  assert.equal(unknownFund.fund, null);
  assert.deepEqual(selfShareOf(unknownFund, true), { margin: 7n, rest: null }, "its last trade stays all the same");
  /* As a neighbour such a budget is not known: A's own rest comes home, never more. */
  assert.equal((await at(bLives, agentBooks({ store, network: "devnet" }))).home, NEED_A - PER_TRADE);
  /* Counted more than it holds (B spent A's money): nothing to give back, never below zero — and A's own share is never
     said to be more than stays. */
  assert.deepEqual(await at(bLives, books, fullA, NEED_B - 1n), { shared: true, home: 0n, kept: NEED_B - 1n, own: NEED_B - 1n });
});

test("the stopping budget's last trade before her stop lands never leaves the other budget short of what its book counts on", async () => {
  const c = chain();
  const state = readSettings(c.map.get(settings.toBase58()).data);
  const books = await booksOf(["a", "b"], { pendingA: "3000000" });
  const self = selfShareOf(await books({ owner: human, settings, account: budget, policy: policyA }), true);
  const { home } = await sharedAccountAtStop({ neighbours: await vaultNeighbours(c, settings, state, [policyA]), owner: human, settings, account: budget, mint: NATIVE_MINT, balance: POOLED, self: async () => self }, books);
  /* A buys its full trade and its trade on the way lands before the stop: what is left after the stop is still B's. */
  for (const spentMeanwhile of [0n, PER_TRADE, PER_TRADE + 3_000_000n]) assert.ok(POOLED - spentMeanwhile - home >= NEED_B, String(spentMeanwhile));
});

/* ------------------------------------------------------------------ her stop */

test("her stop of A while B lives on the same vault: A's rules off, the budget's account stays open, A's rest less one trade comes home, B's coin stays", async () => {
  const answer = await reviewStop(stopOf(policyA), "devnet", chain(), { books: await booksOf() });
  const ixs = stopInstructions(answer);
  assert.ok(named(answer, policyA), "A's policy removed");
  assert.ok(!named(answer, policyB) && !named(answer, saleB), "B's policies stand");
  assert.equal(closes(ixs, budget), false, "the shared account is not closed");
  assert.deepEqual(transferred(ixs, budget, herWsol), [NEED_A - PER_TRADE], "A's rest less its one more trade, into her own wrapped SOL");
  /* B's sale pays into her wrapped SOL: it stays wrapped there, hers, until no other budget's sale does. */
  assert.equal(closes(ixs, herWsol), false);
  assert.ok(!named(answer, heldB) && !named(answer, herCoin), "B's coin stays in the vault");
  assert.equal(answer.fundLamports, (NEED_A - PER_TRADE).toString());
  assert.equal(answer.keptLamports, (NEED_B + PER_TRADE).toString(), "what stays is said");
  assert.equal(answer.keptOwnLamports, PER_TRADE.toString(), "and how much of it is A's own");
  assert.equal(answer.homeWrapped, true, "what came home stays wrapped: B's sale pays into her wrapped SOL");
  /* B a budget that only buys: A's rest is unwrapped into her wallet in the same signature. */
  const plain = stopInstructions(await reviewStop(stopOf(policyA), "devnet", chain({ gone: [saleB] }), { books: await booksOf() }));
  assert.deepEqual(transferred(plain, budget, herWsol), [NEED_A - PER_TRADE]);
  assert.equal(closes(plain, herWsol), true, "unwrapped into her wallet");
  assert.equal((await reviewStop(stopOf(policyA), "devnet", chain({ gone: [saleB] }), { books: await booksOf() })).homeWrapped, undefined);
  assert.equal(closes(plain, budget), false);
  /* Her stop again once A's rules are gone: A's margin comes home too — never a lamport of what B counts on. */
  const again = stopInstructions(await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyA] }), { books: await booksOf() }));
  assert.deepEqual(transferred(again, budget, herWsol), [POOLED - NEED_B]);
});

test("her stop of A beside a copy no agent's book keeps: A's own rest less one trade comes home — the copy does not spend it", async () => {
  const [copyPolicy, copyInfo] = copyAt(4);
  const answer = await reviewStop(stopOf(policyA), "devnet", chain({ counter: 4n, gone: [policyB, saleB], extra: [[copyPolicy, copyInfo]] }), { books: await booksOf() });
  const ixs = stopInstructions(answer);
  assert.ok(!named(answer, copyPolicy), "the copy's policy stands");
  assert.equal(closes(ixs, budget), false);
  assert.deepEqual(transferred(ixs, budget, herWsol), [NEED_A - PER_TRADE]);
});

test("her stop of A without the books: A's rules off, nothing leaves the shared account, nothing is closed", async () => {
  const answer = await reviewStop(stopOf(policyA), "devnet", chain(), {});
  const ixs = stopInstructions(answer);
  assert.ok(named(answer, policyA));
  assert.equal(closes(ixs, budget), false);
  assert.deepEqual(transferred(ixs, budget, herWsol), []);
  assert.equal(answer.fundLamports, "0");
  /* A the agent's book never joined: the agent never trades it, so no trade of it stays behind — all B does not count on comes home. */
  assert.deepEqual(transferred(stopInstructions(await reviewStop(stopOf(policyA), "devnet", chain(), { books: await booksOf(["b"]) })), budget, herWsol), [POOLED - NEED_B]);
  /* B not known, A's rules gone: nothing to take home now, nothing to stop. */
  const again = await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyA] }), { books: await booksOf(["a"]) });
  assert.equal(again.ok, false);
  assert.equal(again.code, "NOTHING");
});

test("her stop of B while A lives: B's both rules off and its coin home, the shared account open with what A counts on and B's one more trade", async () => {
  const answer = await reviewStop(stopOf(policyB), "devnet", chain(), { books: await booksOf() });
  const ixs = stopInstructions(answer);
  assert.ok(named(answer, policyB) && named(answer, saleB), "both of B's policies");
  assert.ok(!named(answer, policyA), "A's stands");
  assert.deepEqual(transferred(ixs, heldB, herCoin), [7_000n], "B's coin home");
  assert.equal(closes(ixs, heldB), true);
  assert.equal(closes(ixs, budget), false, "A still lives on the account");
  assert.deepEqual(transferred(ixs, budget, herWsol), [POOLED - NEED_A - PER_TRADE]);
});

test("the last budget's stop is the stop it always was: everything home, the account closed", async () => {
  const answer = await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyB, saleB] }), { books: await booksOf() });
  const ixs = stopInstructions(answer);
  assert.equal(closes(ixs, budget), true, "the account closed into her wallet, all of it");
  assert.deepEqual(transferred(ixs, budget, herWsol), []);
  assert.equal(answer.fundLamports, POOLED.toString());
  assert.equal(answer.keptLamports, undefined);
  assert.equal(closes(stopInstructions(await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyB, saleB] }))), budget), true, "without the book the same");
  /* 1 500 policies on her account, none of them another budget's: still the stop it always was. */
  assert.equal(closes(stopInstructions(await reviewStop(stopOf(policyA), "devnet", chain({ counter: 1_500n, gone: [policyB, saleB] }), { books: await booksOf() })), budget), true);
});

test("a policy of another vault on her account — a care, the income vault — is no budget on this one: the stop closes as ever", async () => {
  const answer = await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyB, saleB], counter: 4n, extra: [[ssaAddress.policy(settings, 4n), policyAccount(4, { ...mandatePolicy(termsA, accounts), accountIndex: 1 })]] }));
  assert.equal(closes(stopInstructions(answer), budget), true);
});

test("her own wrapped SOL is not closed under another budget's sale that pays into it; A's rest lands there, hers", async () => {
  const pinned = ssaAddress.policy(settings, 4n);
  const answer = await reviewStop(stopOf(policyA), "devnet", chain({ counter: 4n, gone: [saleB], extra: [[pinned, policyAccount(4, { accountIndex: 0, constraints: [{ programId: TOKEN_PROGRAM_ID, accounts: [{ index: 0, rule: { kind: "keys", keys: [herWsol] }, owner: null }], data: [] }], spendingLimits: [{ mint: coin, start: 0n, expiration: EXPIRES, period: "daily", maxPerPeriod: 1n }] })]] }), { books: await booksOf() });
  const ixs = stopInstructions(answer);
  assert.deepEqual(transferred(ixs, budget, herWsol), [NEED_A - PER_TRADE]);
  assert.equal(closes(ixs, herWsol), false);
});

test("the other budgets not read: no stop on a guess — she taps again", async () => {
  const answer = await reviewStop(stopOf(policyA), "devnet", chain({ policiesFail: true }), {});
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "UNAVAILABLE");
});

test("the agent's book not read: her rules still go and the money stays — and her one budget's stop never asks the book", async () => {
  const down = { books: async () => Promise.reject(new Error("store down")) };
  /* B lives on the account: A's rules off, nothing leaves, nothing closes; what stays is said. */
  const shared = await reviewStop(stopOf(policyA), "devnet", chain(), down);
  const ixs = stopInstructions(shared);
  assert.ok(named(shared, policyA));
  assert.equal(closes(ixs, budget), false);
  assert.deepEqual(transferred(ixs, budget, herWsol), []);
  assert.equal(shared.fundLamports, "0");
  assert.equal(shared.keptLamports, POOLED.toString());
  assert.equal(shared.keptOwnLamports, undefined, "A's own part is not known without its book");
  /* A alone: the stop it always was — everything home, the account closed — however the store answers. */
  const alone = await reviewStop(stopOf(policyA), "devnet", chain({ gone: [policyB, saleB] }), down);
  assert.equal(closes(stopInstructions(alone), budget), true);
  assert.equal(alone.fundLamports, POOLED.toString());
});
