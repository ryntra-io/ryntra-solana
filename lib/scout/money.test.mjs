/* The Scout with money: her record, the next order the paper desk asks for, and the minute's turn on the tests' own chain —
   written down before it is sent, one a minute, her freeze, her stop. The chain's rules and the agent's signer have their own
   tests (`../mandate/open-coins.test.mjs`); here nothing signs and nothing is sent. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Keypair, PublicKey, VersionedTransaction } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { freezeKey } from "../mandate/freeze.server.ts";
import { tokenAccountOf } from "../mandate/human.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ssaAddress } from "../mandate/ssa.ts";
import { SCOUT_VAULT_INDEX, heldAccountOf, proceedsAccountOf } from "../mandate/terms.ts";
import { SCOUT_EXIT } from "./rules.ts";
import {
  SCOUT_MONEY,
  buyKey,
  dayRoom,
  daySpent,
  nextScoutStep,
  parseScoutMoneyRow,
  saleKey,
  scoutMandateOf,
  scoutMoneyKey,
  scoutMoneyView,
  scoutRowOf,
} from "./money.ts";
import { readScoutRow, reviewScoutStop, runScoutMoneyPass, scoutRaceOf, scoutTurn, setScoutFrozen } from "./money.server.ts";
import { SCOUT_EXIT_VERBS, scoutBudgetOf, scoutMoneyGate } from "./money-door.server.ts";

const seeded = (name) => Keypair.fromSeed(createHash("sha256").update(`scout money ${name}`).digest()).publicKey;
const human = seeded("human");
const agent = seeded("agent");
const coinA = seeded("coin a");
const coinB = seeded("coin b");
const settings = ssaAddress.settings(77n);
const vault = ssaAddress.vault(settings, SCOUT_VAULT_INDEX);
const T0 = Date.UTC(2026, 11, 3, 12);
const terms = { human, agent, budgetMint: NATIVE_MINT, perTrade: 20_000_000n, perDay: 50_000_000n, slippageBps: 100, expiresAt: BigInt(Math.floor(T0 / 1000) + 30 * 86_400), venue: { kind: "jupiter" }, openCoins: { vaultIndex: SCOUT_VAULT_INDEX } };
const mandate = { cluster: "mainnet", terms, settings, vault, policy: ssaAddress.policy(settings, 1n), policySeed: 1n, budgetAccount: tokenAccountOf(vault, NATIVE_MINT), openSalePolicy: ssaAddress.policy(settings, 2n) };
const baseRow = scoutRowOf({ owner: human.toBase58(), mandate, fund: 1_500_000_000n, nowMs: T0 });

const position = (mint, openedAt, over = {}) => ({ mint: mint.toBase58(), symbol: "COIN", icon: null, openedAt, entryPrice: 1, solUsdAtOpen: 150, spentLamports: "10000000", liquidityUsd: 50_000, feeBps: 0, tokens: 100, held: 100, why: [], invalidation: null, sales: [], closedAt: null, ...over });
const sale = (at, reason) => ({ at, price: 2, solUsd: 150, tokens: 50, receivedLamports: "1", reason });
const order = (over) => ({ key: "k", side: "buy", mint: coinA.toBase58(), at: T0, amountRaw: "20000000", status: "ok", signature: "s", receivedRaw: "1000", reason: null, ...over });
const desk = (open = [], closed = []) => ({ open, closed });

/* ------------------------------------------------------------- her record */

test("her record: the mandate it stands for is the Scout's own vault, both policies at their seeds, and it reads back only whole", () => {
  const back = scoutMandateOf(baseRow, agent);
  assert.equal(back.vault.toBase58(), ssaAddress.vault(settings, SCOUT_VAULT_INDEX).toBase58());
  assert.equal(back.terms.openCoins.vaultIndex, 2);
  assert.equal(back.openSalePolicy.toBase58(), ssaAddress.policy(settings, 2n).toBase58());
  assert.equal(back.terms.perDay, 50_000_000n);
  /* Money comes back to her: her own account of the budget's token, never the agent's or Ryntra's. */
  assert.equal(proceedsAccountOf(back.terms).toBase58(), tokenAccountOf(human, NATIVE_MINT).toBase58());
  assert.deepEqual(parseScoutMoneyRow(JSON.parse(JSON.stringify(baseRow))), baseRow);
  for (const broken of [{ ...baseRow, schema: "x" }, { ...baseRow, owner: "not" }, { ...baseRow, mandate: { ...baseRow.mandate, perDay: "-1" } }, { ...baseRow, status: "paused" }]) {
    assert.equal(parseScoutMoneyRow(broken), null);
  }
  assert.equal(scoutMoneyKey("mainnet", baseRow.mandate.policy), `money:mainnet:${mandate.policy.toBase58()}`);
});

test("her day is a rolling day of buys sent or landed; her trade is cut to what the day has left", () => {
  const row = { ...baseRow, orders: [order({ at: T0 + 1, amountRaw: "20000000" }), order({ at: T0 + 2, amountRaw: "20000000", status: "sent" }), order({ at: T0 + 3, status: "failed" }), order({ side: "sell", at: T0 + 4 })] };
  assert.equal(daySpent(row, T0 + 60_000), 40_000_000n);
  assert.equal(dayRoom(row, T0 + 60_000), 10_000_000n);
  assert.equal(daySpent(row, T0 + 86_400_000 + 10), 0n, "a day on, the day is new");
  const open = position(coinB, T0 + 60_000);
  const step = nextScoutStep(row, desk([open]), T0 + 120_000);
  assert.deepEqual([step.kind, step.amount], ["buy", 10_000_000n]);
});

/* ------------------------------------------------------------- the next order */

test("the desk's fresh entry after she started is bought once at her trade; an old, earlier, closed or bought entry is not", () => {
  const now = T0 + 5 * 60_000;
  const fresh = position(coinA, T0 + 60_000);
  assert.deepEqual(nextScoutStep(baseRow, desk([fresh]), now), { kind: "buy", key: buyKey(fresh), mint: coinA.toBase58(), symbol: "COIN", amount: 20_000_000n });
  assert.equal(nextScoutStep(baseRow, desk([position(coinA, T0 - 1)]), now), null, "taken before she signed");
  assert.equal(nextScoutStep(baseRow, desk([fresh]), fresh.openedAt + SCOUT_MONEY.buyLateMs + 1), null, "the price has moved on");
  assert.equal(nextScoutStep(baseRow, desk([{ ...fresh, closedAt: now }]), now), null);
  assert.equal(nextScoutStep({ ...baseRow, orders: [order({ key: buyKey(fresh), status: "failed" })] }, desk([fresh]), now), null, "a coin is tried once");
  assert.equal(nextScoutStep({ ...baseRow, status: "stopped" }, desk([fresh]), now), null);
  assert.equal(nextScoutStep(baseRow, desk([fresh]), Number(terms.expiresAt) * 1000), null, "her term is over");
  /* The newest fresh entry first. */
  const newer = position(coinB, T0 + 2 * 60_000);
  assert.equal(nextScoutStep(baseRow, desk([fresh, newer]), now).mint, coinB.toBase58());
});

test("exits before entries: the desk's sales of a coin she holds — half at twice, then all — tried again a few times, minutes apart", () => {
  const opened = T0 + 60_000;
  const bought = order({ key: buyKey({ mint: coinA.toBase58(), openedAt: opened }), at: opened + 30_000 });
  const half = sale(opened + 10 * 60_000, "half");
  const stop = sale(opened + 20 * 60_000, "stop");
  const held = position(coinA, opened, { sales: [half, stop] });
  const other = position(coinB, opened + 25 * 60_000);
  const row = { ...baseRow, orders: [bought] };
  const now = opened + 26 * 60_000;
  assert.deepEqual(nextScoutStep(row, desk([held, other]), now), { kind: "sell", key: saleKey(held, half.at), mint: coinA.toBase58(), shareBps: 5_000, reason: "half" });
  const halfDone = { ...row, orders: [bought, order({ key: saleKey(held, half.at), side: "sell", at: now, shareBps: 5_000 })] };
  assert.deepEqual(nextScoutStep(halfDone, desk([held, other]), now).shareBps, 10_000);
  /* A failed sale waits its minutes, then goes again — up to its tries. */
  const failed = (n) => Array.from({ length: n }, (_, i) => order({ key: saleKey(held, half.at), side: "sell", at: now - i, status: "failed" }));
  assert.equal(nextScoutStep({ ...row, orders: [bought, ...failed(1)] }, desk([held]), now + 1_000)?.key, saleKey(held, stop.at), "the half waits; the stop goes");
  assert.equal(nextScoutStep({ ...row, orders: [bought, ...failed(1)] }, desk([position(coinA, opened, { sales: [half] })]), now + SCOUT_MONEY.saleRetryMs).key, saleKey(held, half.at));
  assert.equal(nextScoutStep({ ...row, orders: [bought, ...failed(SCOUT_MONEY.saleTries)] }, desk([position(coinA, opened, { sales: [half] })]), now + SCOUT_MONEY.saleRetryMs * 9), null);
  /* A paper sale before her buy landed is not hers to copy. */
  assert.equal(nextScoutStep({ ...row, orders: [{ ...bought, at: half.at + 1 }] }, desk([position(coinA, opened, { sales: [half] })]), now), null);
});

test("a coin the desk lost track of is sold whole once the Scout's own clock is past", () => {
  const opened = T0 + 60_000;
  const bought = order({ key: buyKey({ mint: coinA.toBase58(), openedAt: opened }), at: opened });
  const row = { ...baseRow, orders: [bought] };
  assert.equal(nextScoutStep(row, desk(), opened + SCOUT_EXIT.maxHoldMs), null);
  assert.deepEqual(nextScoutStep(row, desk(), opened + SCOUT_MONEY.lostAfterMs), { kind: "sell", key: saleKey({ mint: coinA.toBase58(), openedAt: opened }, "lost"), mint: coinA.toBase58(), shareBps: 10_000, reason: "time" });
});

test("her screen's numbers: spent, brought back, the coins held now", () => {
  const view = scoutMoneyView({
    ...baseRow,
    rest: true,
    orders: [order({ key: "b:A:1", amountRaw: "20000000" }), order({ key: "b:B:2", mint: coinB.toBase58(), amountRaw: "10000000" }), order({ side: "sell", shareBps: 5_000, receivedRaw: "30000000" }), order({ side: "sell", mint: coinB.toBase58(), receivedRaw: "5000000" }), order({ key: "b:A:3", status: "failed", amountRaw: "99" })],
  });
  assert.deepEqual([view.spent, view.back, view.bought, view.holding, view.rest], ["30000000", "35000000", 2, [coinA.toBase58()], true]);  /* The list on her screen is the desk's entries whose buy landed — the failed one is not among them. */
  assert.deepEqual(view.buys, ["b:A:1", "b:B:2"]);
});

/* ------------------------------------------------------------- the minute, on the tests' own chain */

const u64 = (n) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(n));
  return out;
};
const tokenAccount = (mint, owner, amount) => ({ owner: TOKEN_PROGRAM_ID, data: Buffer.concat([mint.toBuffer(), owner.toBuffer(), u64(amount), Buffer.alloc(93)]), lamports: 2_039_280, executable: false });
/* A mint of Token's program: 6 decimals, initialized, no freeze authority. */
const mintData = Buffer.alloc(82);
mintData[44] = 6;
mintData[45] = 1;
const mintAccount = { owner: TOKEN_PROGRAM_ID, data: mintData, lamports: 1, executable: false };

function chain(over = {}) {
  const accounts = new Map();
  const policy = { owner: SSA_PROGRAM_ID, data: Buffer.alloc(8), lamports: 1, executable: false };
  accounts.set(mandate.policy.toBase58(), policy);
  accounts.set(mandate.openSalePolicy.toBase58(), policy);
  accounts.set(mandate.budgetAccount.toBase58(), tokenAccount(NATIVE_MINT, vault, over.budget ?? 500_000_000n));
  accounts.set(coinA.toBase58(), mintAccount);
  accounts.set(coinB.toBase58(), mintAccount);
  accounts.set(heldAccountOf(vault, { mint: coinA, program: TOKEN_PROGRAM_ID }).toBase58(), tokenAccount(coinA, vault, over.heldA ?? 1_000_000n));
  const landed = new Map();
  return {
    accounts,
    landed,
    height: 10,
    async getAccountInfo(key) {
      if (over.unread) throw new Error("unread");
      return accounts.get(key.toBase58()) ?? null;
    },
    async getMultipleAccountsInfo(keys) {
      return keys.map((key) => accounts.get(key.toBase58()) ?? null);
    },
    async getTokenAccountsByOwner(owner, { programId }) {
      const value = [...accounts.entries()].filter(([, info]) => info.owner.equals(programId) && info.data.length >= 165 && new PublicKey(info.data.subarray(32, 64)).equals(owner)).map(([pubkey, account]) => ({ pubkey: new PublicKey(pubkey), account }));
      return { value };
    },
    async getTransaction(signature) {
      const read = landed.get(signature);
      return read ? { meta: { err: read.ok ? null : { custom: 1 }, logMessages: [], computeUnitsConsumed: 1, fee: 5000 } } : null;
    },
    async getBlockHeight() {
      return this.height;
    },
    async getLatestBlockhash() {
      return { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 };
    },
  };
}

function venue(over = {}) {
  const calls = [];
  return {
    calls,
    async buy(_m, amount, receiver, coin) {
      calls.push(["buy", coin.toBase58(), amount, receiver.toBase58()]);
      if (over.buyThrows) throw new Error(over.buyThrows);
      return { instruction: { tag: "buy" }, setup: [], promisedOut: 1n, feeSides: {} };
    },
    async sell(_m, amount, coin) {
      calls.push(["sell", coin.toBase58(), amount]);
      return { instruction: { tag: "sell" }, setup: [], promisedOut: 1n, feeSides: {} };
    },
    async received() {
      return 990_000n;
    },
  };
}

const KEY = { mode: "env", keyRef: null, async sign() {
  throw new Error("the tests' trade signs nothing");
} };

async function bookWith(row = baseRow) {
  const store = createMemoryGuardStore();
  await store.versioned("agentScout").compareAndSet(scoutMoneyKey("mainnet", row.mandate.policy), null, row);
  return store;
}

/** The tests' trade: writes down through `beforeSend` as the real one does, then the chain's answer. */
function trader(store, answer = () => ({ status: "landed", ok: true })) {
  const sent = [];
  const trade = async (input) => {
    const signature = `scout-${sent.length + 1}`;
    const outcome = answer(input, signature);
    if (outcome.status === "refused-by-agent") {
      sent.push({ input, signature: null, booked: null });
      return outcome;
    }
    await input.beforeSend({ signature, validUntilHeight: 50 });
    const booked = await readScoutRow(store, "mainnet", baseRow.mandate.policy);
    sent.push({ input, signature, booked });
    if (outcome.status === "landed") return { status: "landed", signature, ok: outcome.ok, size: 900, computeUnits: 1, fee: 5000 };
    if (outcome.status === "unknown") return { status: "unknown", signature, size: 900, validUntilHeight: 50 };
    return outcome;
  };
  return { trade, sent };
}

const SCREEN = { origin: async () => ({ launchedHere: false, creator: null }), ryntra: async () => new Set() };
const passDeps = (store, connection, v, trade, theDesk, now) => ({ store, cluster: "mainnet", connection, key: KEY, agent, journal: async () => {}, venue: v, desk: async () => theDesk, now: () => now.at, trade, screen: SCREEN });

test("a buy of hers: written down with its signature before it is sent, into the Scout's vault's own account of the coin, at her trade", async () => {
  const store = await bookWith();
  const connection = chain();
  const v = venue();
  const { trade, sent } = trader(store);
  const now = { at: T0 + 2 * 60_000 };
  const lines = await runScoutMoneyPass(passDeps(store, connection, v, trade, desk([position(coinB, T0 + 60_000)]), now));
  assert.deepEqual(lines, [{ policy: mandate.policy.toBase58(), did: "bought" }]);
  const atSend = sent[0].booked.orders[0];
  assert.deepEqual([atSend.status, atSend.signature, atSend.side, atSend.amountRaw], ["sent", "scout-1", "buy", "20000000"]);
  assert.equal(v.calls[0][3], heldAccountOf(vault, { mint: coinB, program: TOKEN_PROGRAM_ID }).toBase58());
  assert.equal(sent[0].input.side, "buy");
  assert.equal(sent[0].input.salePolicy, undefined);
  const after = await readScoutRow(store, "mainnet", mandate.policy.toBase58());
  assert.deepEqual([after.orders[0].status, after.orders[0].receivedRaw, after.lastOrderAt], ["ok", "990000", now.at]);
  /* One a minute: the next minute's turn waits. */
  now.at += SCOUT_MONEY.orderEveryMs - 1;
  assert.equal((await runScoutMoneyPass(passDeps(store, connection, v, trade, desk([position(coinA, now.at - 1000)]), now)))[0].did, "waited");
});

test("a sale goes under the open sale's policy, her vault's share of the coin, its money to her own account", async () => {
  const opened = T0 + 60_000;
  const row = { ...baseRow, orders: [order({ key: buyKey({ mint: coinA.toBase58(), openedAt: opened }), at: opened + 1 })], lastOrderAt: opened + 1 };
  const store = await bookWith(row);
  const connection = chain({ heldA: 1_000_001n });
  const v = venue();
  const { trade, sent } = trader(store);
  const now = { at: opened + 30 * 60_000 };
  const lines = await runScoutMoneyPass(passDeps(store, connection, v, trade, desk([position(coinA, opened, { sales: [sale(opened + 20 * 60_000, "half")] })]), now));
  assert.equal(lines[0].did, "sold");
  assert.deepEqual(v.calls[0], ["sell", coinA.toBase58(), 500_000n]);
  assert.equal(sent[0].input.side, "sell");
  assert.equal(sent[0].input.salePolicy.toBase58(), mandate.openSalePolicy.toBase58());
  const after = await readScoutRow(store, "mainnet", mandate.policy.toBase58());
  assert.deepEqual([after.orders.at(-1).side, after.orders.at(-1).shareBps, after.orders.at(-1).status], ["sell", 5_000, "ok"]);
});

test("her freeze holds every new order; her policy gone marks the budget stopped; an unread chain sends nothing", async () => {
  const store = await bookWith();
  const theDesk = desk([position(coinB, T0 + 60_000)]);
  const now = { at: T0 + 2 * 60_000 };
  const { trade, sent } = trader(store);
  const frozen = await setScoutFrozen(store, { cluster: "mainnet", owner: human.toBase58(), policy: mandate.policy.toBase58(), frozen: true }, () => now.at);
  assert.equal(frozen.ok, true);
  assert.ok(await store.collection("agentMandates").get(freezeKey("mainnet", mandate.policy.toBase58())), "the switch every agent's signer reads");
  assert.equal((await runScoutMoneyPass(passDeps(store, chain(), venue(), trade, theDesk, now)))[0].did, "frozen");
  /* Another wallet cannot turn her switch. */
  assert.deepEqual(await setScoutFrozen(store, { cluster: "mainnet", owner: agent.toBase58(), policy: mandate.policy.toBase58(), frozen: false }), { ok: false, code: "NOT_FOUND" });
  await setScoutFrozen(store, { cluster: "mainnet", owner: human.toBase58(), policy: mandate.policy.toBase58(), frozen: false }, () => now.at);
  assert.equal((await runScoutMoneyPass(passDeps(store, chain({ unread: true }), venue(), trade, theDesk, now)))[0].did, "unread");
  const gone = chain();
  gone.accounts.delete(mandate.policy.toBase58());
  assert.equal((await runScoutMoneyPass(passDeps(store, gone, venue(), trade, theDesk, now)))[0].did, "stopped");
  assert.equal((await readScoutRow(store, "mainnet", mandate.policy.toBase58())).status, "stopped");
  assert.equal(sent.length, 0);
});

test("an order whose answer is lost is read back from the chain first — never sent again — and the minute's race is lost safely", async () => {
  const store = await bookWith();
  const connection = chain();
  const now = { at: T0 + 2 * 60_000 };
  const { trade, sent } = trader(store, () => ({ status: "unknown" }));
  const theDesk = desk([position(coinB, T0 + 60_000)]);
  assert.equal((await runScoutMoneyPass(passDeps(store, connection, venue(), trade, theDesk, now)))[0].did, "bought");
  now.at += 10 * 60_000;
  assert.equal((await runScoutMoneyPass(passDeps(store, connection, venue(), trade, theDesk, now)))[0].did, "waited", "the chain has not answered; its blockhash still lives");
  connection.landed.set("scout-1", { ok: true });
  assert.equal((await runScoutMoneyPass(passDeps(store, connection, venue(), trade, theDesk, now)))[0].did, "settled");
  assert.equal(sent.length, 1);
  const row = await readScoutRow(store, "mainnet", mandate.policy.toBase58());
  assert.equal(row.orders[0].status, "ok");
  /* The race guard, read inside the write before the send. */
  assert.equal(scoutRaceOf(row, "b:x:1", row.lastOrderAt), null);
  assert.equal(scoutRaceOf({ ...row, frozen: true }, "b:x:1", row.lastOrderAt), "the budget is frozen");
  assert.equal(scoutRaceOf(row, "b:x:1", (row.lastOrderAt ?? 0) - 1), "another order went out meanwhile");
  assert.equal(scoutRaceOf(row, row.orders[0].key, row.lastOrderAt), "this order is made already");
});

test("a buy the route will not build is written refused and never tried again; a spent budget buys nothing", async () => {
  const store = await bookWith();
  const now = { at: T0 + 2 * 60_000 };
  const { trade, sent } = trader(store);
  const theDesk = desk([position(coinB, T0 + 60_000)]);
  assert.equal((await scoutTurn(passDeps(store, chain(), venue({ buyThrows: "no route" }), trade, theDesk, now), await readScoutRow(store, "mainnet", mandate.policy.toBase58()))), "refused");
  const row = await readScoutRow(store, "mainnet", mandate.policy.toBase58());
  assert.deepEqual([row.orders[0].status, row.orders[0].reason], ["refused", "no route"]);
  now.at += SCOUT_MONEY.orderEveryMs;
  assert.equal(await scoutTurn(passDeps(store, chain(), venue(), trade, theDesk, now), row), "idle");
  const poor = await bookWith();
  assert.equal(await scoutTurn(passDeps(poor, chain({ budget: 10n }), venue(), trade, theDesk, { at: T0 + 2 * 60_000 }), baseRow), "refused");
  assert.equal(sent.length, 0);
});

test("her stop: frozen first, then one approval — both policies off and the budget home first, then each coin home, every byte paid and signed by her alone", async () => {
  const store = await bookWith({ ...baseRow, orders: [order({ key: buyKey({ mint: coinA.toBase58(), openedAt: T0 + 1 }) })] });
  const connection = chain();
  const review = await reviewScoutStop(baseRow, agent, connection, { store, now: () => T0 + 60_000 });
  assert.equal(review.ok, true);
  assert.equal(review.returnLamports, "500000000");
  assert.ok((await readScoutRow(store, "mainnet", mandate.policy.toBase58())).frozen, "frozen before a byte is built");
  assert.ok(review.transactions.length >= 2, JSON.stringify({ n: review.transactions.length, skipped: review.skipped, left: review.left }));
  for (const wire of review.transactions) {
    const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
    assert.equal(tx.message.header.numRequiredSignatures, 1);
    assert.ok(tx.message.staticAccountKeys[0].equals(human), "she pays and alone signs");
    const programs = tx.message.compiledInstructions.map((ix) => tx.message.staticAccountKeys[ix.programIdIndex].toBase58());
    assert.ok(programs.every((program) => [SSA_PROGRAM_ID.toBase58(), "11111111111111111111111111111111", TOKEN_PROGRAM_ID.toBase58(), "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"].includes(program)), programs.join());
  }
  const first = VersionedTransaction.deserialize(Buffer.from(review.transactions[0], "base64"));
  const keys = first.message.staticAccountKeys.map((key) => key.toBase58());
  assert.ok(keys.includes(mandate.policy.toBase58()) && keys.includes(mandate.openSalePolicy.toBase58()), "both policies off in the first");
});

test("the door: her way out never waits for the switch; a new budget needs the mandate on mainnet and the switch not closed; her numbers become lamports", () => {
  assert.deepEqual([...SCOUT_EXIT_VERBS].sort(), ["freeze", "stop", "stop-send"]);
  assert.equal(scoutMoneyGate({}).open, false, "no mandate on mainnet — no new budget");
  assert.equal(scoutMoneyGate({ NEXT_PUBLIC_RYNTRA_SCOUT_MONEY: "closed", RYNTRA_CITY_MANDATE: "mainnet" }).open, false);
  assert.deepEqual(scoutBudgetOf({ perDaySol: 0.5, perTradeSol: 0.05, days: 30 }), { perDay: 500_000_000n, perTrade: 50_000_000n, days: 30 });
});
