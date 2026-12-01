/* The copy's own stop. Until now a copy with money left a coin only with its leader: a leader that kept a
   dying coin kept hers too. Her rule from the ticket — a coin worth so much less than the copy paid for it is sold whole,
   and not bought again — kept beside the copy's row and run every minute before the leader's trades, paused or not.
   The chain here is a stand-in, the trade the tests' own; no network, no key. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Keypair } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { planEnable } from "../mandate/human.ts";
import { AGENT_JUPITER_PER_SECOND, createPacer } from "../mandate/pace.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID } from "../mandate/ssa.ts";
import { heldAccountOf } from "../mandate/terms.ts";
import { COPY_STOP_HOLD_MS, COPY_STOPPED_OUT, copyMoneyKey, copyRowOf, nextCopySteps } from "./copy-money.ts";
import { COPY_PASS_MAX, COPY_PASS_MS, COPY_STOP_SLICE_MS, changeCopyRow, copyPassOrder, readCopyRow, readCopyStop, runCopyMoneyPass, setCopyFrozen, stopRaceOf } from "./copy-money.server.ts";
import { COPY_STOP_DEFAULT, COPY_STOPS, copyStopBps, copyStopKey, copyStopTyped, newCopyStop, foldOrders, isStopOrder, parseCopyStop, stopBlindOf, stopFires, stopOrderKey, stopPosition, stopRound, stopTryDue, withBlind, withinRoom, withoutTries, withReceipts } from "./copy-stop.ts";
import { WALLET_WATCH_COLLECTION } from "./store.ts";

const seeded = (name) => Keypair.fromSeed(createHash("sha256").update(`city-493 copy stop ${name}`).digest()).publicKey;
const T0 = Date.parse("2026-11-30T10:00:00Z");
const human = seeded("human");
const agent = seeded("agent");
const leader = seeded("leader").toBase58();
const coinA = seeded("coin a");
const coinB = seeded("coin b");
const A = coinA.toBase58();
const B = coinB.toBase58();
const config = { smartAccountIndex: 5n, creationFee: 0n, treasury: seeded("treasury") };
const terms = {
  human,
  agent,
  budgetMint: NATIVE_MINT,
  perTrade: 25_000_000n,
  perDay: 100_000_000n,
  slippageBps: 100,
  expiresAt: BigInt(Math.floor(T0 / 1000)) + 7n * 86_400n,
  venue: { kind: "jupiter" },
  copyCoins: [
    { mint: coinA, program: TOKEN_PROGRAM_ID, dailyMax: 8_000_000n },
    { mint: coinB, program: TOKEN_PROGRAM_ID, dailyMax: 3_000_000n },
  ],
};
const mandate = planEnable({ cluster: "mainnet", terms, account: { kind: "absent", config }, fund: 700_000_000n, nowSeconds: BigInt(Math.floor(T0 / 1000)), agentFeeLamports: 10_000_000n }).mandate;
const POLICY = mandate.policy.toBase58();
const baseRow = copyRowOf({ mandate, leader, sharePct: 25, boundPct: 5, nowIso: new Date(T0).toISOString() });
const stopOf = (pct = 25) => newCopyStop({ cluster: "mainnet", owner: human.toBase58(), policy: POLICY, stopBps: pct * 100, nowIso: new Date(T0).toISOString() });

let n = 0;
/** One order of the copy as its book keeps it. */
const order = (side, mint, amount, extra = {}) => {
  n += 1;
  return { key: `lead${n}:${mint}:${side}`, side, mint, at: T0 + n * 1_000, leaderAt: Math.floor(T0 / 1000), dayN: 0, amountRaw: String(amount), status: "ok", signature: `s${n}`, receivedRaw: side === "buy" ? "1000000" : "20000000", reason: null, ...extra };
};
const iso = new Date(T0 + 3_600_000).toISOString();

/* ------------------------------------------------------------- what the rule is judged by */

test("the ticket's stops: off, 15, 25, 35 — a quarter by default; any whole percent of the agent's own bounds is a rule, anything else is none", () => {
  assert.deepEqual([...COPY_STOPS], [0, 15, 25, 35]);
  assert.equal(COPY_STOP_DEFAULT, 25);
  assert.deepEqual([0, null, undefined, 2, 51, 12.5].map(copyStopBps), [null, null, null, null, null, null]);
  assert.deepEqual([3, 25, 50].map(copyStopBps), [300, 2_500, 5_000]);
  /* Her own figure, as typed: nothing or 0 — none; a whole percent of the bounds — that; anything else — said, never rounded. */
  assert.deepEqual(["", " ", "0", "00", "3", "17", "17%", " 50 "].map(copyStopTyped), [0, 0, 0, 0, 3, 17, 17, 50]);
  assert.deepEqual(["2", "51", "12.5", "-5", "abc", "100"].map(copyStopTyped), [null, null, null, null, null, null]);
});

test("the copy's orders fold into what each coin cost: buys add, a sale takes its share out, a miss is nothing — once each, in order, up to the order on its way", () => {
  const b1 = order("buy", A, 25_000_000);
  const b2 = order("buy", A, 25_000_000, { receivedRaw: "3000000" });
  const missed = order("buy", B, 0, { status: "missed", signature: null, receivedRaw: null, missed: "drift" });
  let record = foldOrders(stopOf(), [b2, missed, b1], iso);
  assert.deepEqual(record.coins[A], { unitsRaw: "4000000", costRaw: "50000000" });
  assert.equal(record.coins[B], undefined, "a miss bought nothing");
  assert.equal(record.foldedAt, b2.at);
  assert.equal(foldOrders(record, [b2, missed, b1], iso), record, "nothing new — the very record back");
  /* The leader sold a quarter: a quarter of the cost leaves with the coins. */
  const sale = order("sell", A, 1_000_000);
  record = foldOrders(record, [sale, b2, b1], iso);
  assert.deepEqual(record.coins[A], { unitsRaw: "3000000", costRaw: "37500000" });
  /* An order on its way is not folded, nor anything after it — it settles first. */
  const onItsWay = order("buy", A, 25_000_000, { status: "sent", receivedRaw: null });
  const after = order("buy", B, 25_000_000);
  const waiting = foldOrders(record, [after, onItsWay], iso);
  assert.equal(waiting, record);
  /* Settled: both fold, each once. */
  const settled = foldOrders(record, [after, { ...onItsWay, status: "ok", receivedRaw: "500000" }], iso);
  assert.deepEqual(settled.coins[A], { unitsRaw: "3500000", costRaw: "62500000" });
  assert.deepEqual(settled.coins[B], { unitsRaw: "1000000", costRaw: "25000000" });
  /* The leader out of all of it: the coin is no longer the copy's. */
  const all = foldOrders(settled, [order("sell", A, 9_999_999)], iso);
  assert.equal(all.coins[A], undefined);
  assert.ok(parseCopyStop(all), "what is kept reads back");
});

test("a buy whose receipt did not read: its cost is known, its coins are not — the vault's own balance stands for them", () => {
  const record = foldOrders(stopOf(), [order("buy", A, 25_000_000), order("buy", A, 25_000_000, { receivedRaw: null })], iso);
  assert.deepEqual(record.coins[A], { unitsRaw: "1000000", costRaw: "50000000", loose: true });
  assert.deepEqual(stopPosition(record.coins[A], 2_100_000n), { amount: 2_100_000n, cost: 50_000_000n });
});

test("the position a stop sells: the copy's own coins, never more than the vault holds — and no stop on a cost not known", () => {
  const coin = { unitsRaw: "4000000", costRaw: "50000000" };
  assert.deepEqual(stopPosition(coin, 9_000_000n), { amount: 4_000_000n, cost: 50_000_000n }, "what another budget keeps in the same account is not the copy's");
  assert.deepEqual(stopPosition(coin, 1_000_000n), { amount: 1_000_000n, cost: 12_500_000n });
  assert.equal(stopPosition(coin, 0n), null);
  assert.equal(stopPosition(undefined, 5n), null);
  assert.equal(stopPosition({ unitsRaw: "5", costRaw: "0" }, 5n), null, "she put the coin in herself: no cost, no stop");
  assert.deepEqual(withinRoom({ amount: 4_000_000n, cost: 50_000_000n }, 1_000_000n), { amount: 1_000_000n, cost: 12_500_000n });
  assert.equal(withinRoom({ amount: 4n, cost: 5n }, 0n), null);
  /* −25 %: at 75 % of the cost and under. */
  assert.equal(stopFires(37_500_001n, 50_000_000n, 2_500), false);
  assert.equal(stopFires(37_500_000n, 50_000_000n, 2_500), true);
  assert.equal(stopFires(0n, 0n, 2_500), false);
});

test("a stop's sale: the coin is out for good and kept for the drive; a refusal counts a try, spaced — a minute thrice, ten minutes thrice, then an hour", () => {
  const bought = foldOrders(stopOf(), [order("buy", A, 50_000_000, { receivedRaw: "4000000" })], iso);
  const refused = { key: stopOrderKey(A, T0 + 500_000), side: "sell", mint: A, at: T0 + 500_000, leaderAt: 0, dayN: 0, amountRaw: "4000000", status: "failed", signature: "x1", receivedRaw: null, reason: "slipped" };
  assert.ok(isStopOrder(refused));
  assert.ok(!isStopOrder(order("sell", A, 1)));
  const tried = foldOrders(bought, [refused], iso);
  assert.deepEqual(tried.tries[A], { n: 1, at: refused.at });
  assert.deepEqual(tried.coins[A], bought.coins[A], "nothing left the vault");
  assert.equal(stopTryDue(undefined, T0), true);
  assert.deepEqual([59_999, 60_000].map((ms) => stopTryDue({ n: 2, at: T0 }, T0 + ms)), [false, true]);
  assert.deepEqual([599_999, 600_000].map((ms) => stopTryDue({ n: 3, at: T0 }, T0 + ms)), [false, true]);
  assert.deepEqual([3_599_999, 3_600_000].map((ms) => stopTryDue({ n: 6, at: T0 }, T0 + ms)), [false, true]);
  const sold = { ...refused, key: stopOrderKey(A, T0 + 600_000), at: T0 + 600_000, status: "ok", signature: "x2", receivedRaw: "30000000", reason: null };
  const done = foldOrders(tried, [sold, refused], iso);
  assert.deepEqual(done.out, [A]);
  assert.equal(done.coins[A], undefined);
  assert.equal(done.tries[A], undefined);
  assert.deepEqual(done.sold, [{ mint: A, at: sold.at, soldRaw: "4000000", gotRaw: "30000000", costRaw: "50000000", signature: "x2" }]);
});

test("the leader's next buy of a coin her stop sold is not the copy's — missed, and said why", () => {
  const buy = { signature: "sigL", slot: 900, at: Math.floor(T0 / 1000) + 30, side: "buy", mint: A, tokensRaw: "4000000", decimals: 6, quote: "SOL", quoteAmount: 0.1, paidBy: null };
  assert.deepEqual(nextCopySteps(baseRow, [buy], T0 + 60_000).map((step) => step.kind), ["buy"]);
  const steps = nextCopySteps(baseRow, [buy], T0 + 60_000, new Set([A]));
  assert.deepEqual(steps.map((step) => [step.kind, step.missed, step.reason]), [["miss", "exited", COPY_STOPPED_OUT]]);
  /* Another coin of hers is bought as ever. */
  assert.deepEqual(nextCopySteps(baseRow, [{ ...buy, mint: B }], T0 + 60_000, new Set([A])).map((step) => step.kind), ["buy"]);
});

test("a minute's round of coins moves on, so none waits behind the same others; a coin's blindness is marked once and cleared", () => {
  assert.deepEqual(stopRound(["a", "b", "c"], 0), ["a", "b", "c"]);
  assert.deepEqual(stopRound(["a", "b", "c"], 60_000), ["b", "c", "a"]);
  const record = stopOf();
  const blind = withBlind(record, A, true, T0);
  assert.equal(blind.blind[A], T0);
  assert.equal(withBlind(blind, A, true, T0 + 60_000), blind, "since the first minute it did not read");
  assert.deepEqual(withBlind(blind, A, false, T0 + 60_000).blind, {});
  assert.equal(withBlind(record, A, false, T0), record);
});

/* ------------------------------------------------------------- the independent review's findings */

test("review: a stop's sale the coin's day cut short keeps the rest under the stop — the coin is not out, and only the sold share of the cost leaves", () => {
  const bought = foldOrders(stopOf(), [order("buy", A, 50_000_000, { receivedRaw: "4000000" })], iso);
  const part = { key: stopOrderKey(A, T0 + 700_000), side: "sell", mint: A, at: T0 + 700_000, leaderAt: 0, dayN: 0, amountRaw: "1000000", status: "ok", signature: "p1", receivedRaw: "9000000", reason: null };
  const after = foldOrders(bought, [part], iso);
  assert.deepEqual(after.coins[A], { unitsRaw: "3000000", costRaw: "37500000" });
  assert.deepEqual(after.out, [], "the rest is still the copy's, and still under her stop");
  assert.deepEqual(after.sold.map((sale) => [sale.soldRaw, sale.costRaw]), [["1000000", "12500000"]]);
});

test("review: a buy's receipt not read is given the chain's own figure — and where it never reads, the coin stays in the record and is said, never dropped in silence", () => {
  const unread = order("buy", A, 25_000_000, { receivedRaw: null });
  /* The vault holds 1 000 000 of the coin and the book knew none: that buy brought them. */
  const filled = withReceipts(stopOf(), [unread], new Map([[A, 1_000_000n]]));
  assert.equal(filled[0].receivedRaw, "1000000");
  assert.deepEqual(foldOrders(stopOf(), filled, iso).coins[A], { unitsRaw: "1000000", costRaw: "25000000" });
  /* Beside coins the book already knows, only what is over them. */
  const known = foldOrders(stopOf(), [order("buy", A, 25_000_000, { receivedRaw: "400000" })], iso);
  const second = order("buy", A, 25_000_000, { receivedRaw: null });
  assert.equal(withReceipts(known, [second], new Map([[A, 1_000_000n]]))[0].receivedRaw, "600000");
  /* Two orders of the coin not folded yet, or the balance not read: left as it is — never a guess. */
  assert.equal(withReceipts(stopOf(), [unread, order("sell", A, 5)], new Map([[A, 1_000_000n]]))[0].receivedRaw, null);
  assert.equal(withReceipts(stopOf(), [unread], new Map())[0].receivedRaw, null);
  /* Never read at all, then the leader sells a part: the coin stays in the record — with no cost to judge by, it is said. */
  const loose = foldOrders(stopOf(), [unread], iso);
  assert.deepEqual(loose.coins[A], { unitsRaw: "0", costRaw: "25000000", loose: true });
  const sold = foldOrders(loose, [order("sell", A, 300_000)], iso);
  assert.deepEqual(sold.coins[A], { unitsRaw: "0", costRaw: "0", loose: true }, "kept, not deleted");
  assert.equal(stopPosition(sold.coins[A], 700_000n), null, "no stop on a cost not known");
  assert.equal(stopBlindOf(sold.coins[A], 700_000n), true, "and she is told the stop cannot see it");
  assert.equal(stopBlindOf(sold.coins[A], 0n), false);
  assert.equal(stopBlindOf({ unitsRaw: "5", costRaw: "9" }, 5n), false);
});

test("review: marks do not outlive what they were about — a coin no longer held loses its blindness and its tries; a rule that no longer fires forgets an old «no»", () => {
  const held = { ...foldOrders(stopOf(), [order("buy", A, 50_000_000, { receivedRaw: "4000000" })], iso), blind: { [A]: T0 }, tries: { [A]: { n: 6, at: T0 } } };
  /* The leader sells all of it: nothing to be blind to, nothing to try. */
  const gone = foldOrders(held, [order("sell", A, 4_000_000)], iso);
  assert.deepEqual([gone.coins[A], gone.blind, gone.tries], [undefined, {}, {}]);
  assert.deepEqual(withoutTries(held, A, T0).tries, {});
  assert.equal(withoutTries(stopOf(), A, T0).tries[A], undefined);
});

test("review: a stop's order is never sent on a book another order has moved since it was read; a book that fits one pass turns by one a minute, so no copy is always last", () => {
  assert.match(stopRaceOf({ ...baseRow, lastOrderAt: T0 + 5 }, T0 + 60_000, T0), /another order went out meanwhile/);
  assert.equal(stopRaceOf({ ...baseRow, lastOrderAt: T0 }, T0 + 60_000, T0), null);
  const ten = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const firsts = new Set();
  for (let minute = 0; minute < 10; minute += 1) firsts.add(copyPassOrder(ten, minute * 60_000)[0]);
  assert.equal(firsts.size, 10, "every copy of ten is the first in its minute");
  /* A book larger than a pass still moves on by a pass. */
  const many = Array.from({ length: COPY_PASS_MAX + 3 }, (_unused, i) => i);
  assert.equal(copyPassOrder(many, 60_000)[0], COPY_PASS_MAX);
  /* Her stops' quotes take half a pass at most: settling and the leaders' trades always reach every copy. */
  assert.ok(COPY_STOP_SLICE_MS * 2 <= COPY_PASS_MS);
});

/* ------------------------------------------------------------- the pass, on the tests' own chain */

const u64 = (value) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
};
const tokenAccount = (mint, owner, amount) => ({ owner: TOKEN_PROGRAM_ID, data: Buffer.concat([mint.toBuffer(), owner.toBuffer(), u64(amount), Buffer.alloc(93)]), lamports: 2_039_280, executable: false });
const heldA = heldAccountOf(mandate.vault, terms.copyCoins[0]);
const heldB = heldAccountOf(mandate.vault, terms.copyCoins[1]);

/** A chain: her policies standing, what the vault holds of each coin. */
function chain(held = { a: 4_000_000n, b: 0n }) {
  const accounts = new Map();
  const policyInfo = { owner: SSA_PROGRAM_ID, data: Buffer.alloc(8), lamports: 1, executable: false };
  accounts.set(POLICY, policyInfo);
  for (const policy of mandate.salePolicies) accounts.set(policy.toBase58(), policyInfo);
  accounts.set(heldA.toBase58(), tokenAccount(coinA, mandate.vault, held.a));
  accounts.set(heldB.toBase58(), tokenAccount(coinB, mandate.vault, held.b));
  return {
    accounts,
    reads: 0,
    async getAccountInfo(key) {
      this.reads += 1;
      return accounts.get(key.toBase58()) ?? null;
    },
    async getMultipleAccountsInfo(keys) {
      return keys.map((key) => accounts.get(key.toBase58()) ?? null);
    },
    async getTransaction() {
      return null;
    },
    async getBlockHeight() {
      return 10;
    },
  };
}

/** A venue: what a coin's units are worth now, lamports a base unit by coin; every ask noted. */
function venue(price = { [A]: 12.5, [B]: 25 }) {
  const calls = [];
  return {
    calls,
    price,
    async unitsFor(_m, coin, lamports) {
      calls.push(["units", coin.toBase58(), lamports]);
      return 1_000_000n;
    },
    async worth(_m, coin, units) {
      calls.push(["worth", coin.toBase58(), units]);
      const at = price[coin.toBase58()];
      if (at === null) throw new Error("Jupiter did not quote");
      return BigInt(Math.floor(Number(units) * at));
    },
    async buy(_m, amount, receiver, coin) {
      calls.push(["buy", coin.toBase58(), amount]);
      return { instruction: { tag: "buy" }, setup: [], promisedOut: 1n, feeSides: {} };
    },
    async sell(_m, amount, coin) {
      calls.push(["sell", coin.toBase58(), amount]);
      if (price.noRoute) throw new Error("no route");
      return { instruction: { tag: "sell" }, setup: [], promisedOut: 1n, feeSides: {} };
    },
    async received() {
      return 29_000_000n;
    },
  };
}

const KEY = { mode: "env", keyRef: null, async sign() {
  throw new Error("the tests' trade signs nothing");
} };

/** The copy in the book with one buy of coin A landed — 50 000 000 lamports for 4 000 000 units, 12.5 a unit — and, when given, her stop. */
async function bookWith(stopPct = 25, rowOver = {}) {
  const store = createMemoryGuardStore();
  const bought = { key: `lead0:${A}:buy`, side: "buy", mint: A, at: T0 + 1_000, leaderAt: Math.floor(T0 / 1000), dayN: 0, amountRaw: "50000000", status: "ok", signature: "b0", receivedRaw: "4000000", reason: null };
  const row = { ...baseRow, orders: [bought], lastOrderAt: T0 + 1_000, ...rowOver };
  assert.ok(await store.versioned(WALLET_WATCH_COLLECTION).compareAndSet(copyMoneyKey("mainnet", POLICY), null, row));
  if (stopPct !== null) assert.ok(await store.versioned(WALLET_WATCH_COLLECTION).compareAndSet(copyStopKey("mainnet", POLICY), null, stopOf(stopPct)));
  return store;
}

/** The tests' trade: writes down through `beforeSend` as the real one does, then the chain's answer — and notes what the book held at the send. */
function trader(store, answer = () => ({ status: "landed", ok: true })) {
  const sent = [];
  const trade = async (input) => {
    const signature = `stop-${sent.length + 1}`;
    const outcome = answer(input, signature);
    if (outcome.status === "refused-by-agent") {
      sent.push({ input, signature: null, booked: null });
      return outcome;
    }
    await input.beforeSend({ signature, validUntilHeight: 50 });
    const booked = await readCopyRow(store, "mainnet", POLICY);
    sent.push({ input, signature, booked });
    if (outcome.status === "landed") return { status: "landed", signature, ok: outcome.ok, size: 900, computeUnits: 1, fee: 5000, ...(outcome.ok ? {} : { refusal: outcome.refusal ?? null }) };
    return outcome;
  };
  return { trade, sent };
}

const passDeps = (store, connection, v, trade, trades, now, extra = {}) => ({ store, cluster: "mainnet", connection, key: KEY, agent, journal: async () => {}, venue: v, readLeader: async () => trades(), now: () => now.at, trade, screen: { origin: async () => ({ launchedHere: false, creator: null }), ryntra: async () => new Set() }, ...extra });
const none = () => [];
const leaderBuy = (mint, slot = 950) => ({ signature: `sig${slot}`, slot, at: Math.floor(T0 / 1000) + 3_590, side: "buy", mint, tokensRaw: "4000000", decimals: 6, quote: "SOL", quoteAmount: 0.1, paidBy: null });

test("before: a copy without a stop holds a falling coin whatever its price — nothing is quoted, nothing sold", async () => {
  const store = await bookWith(null);
  const v = venue({ [A]: 1, [B]: 25 });
  const { trade, sent } = trader(store);
  const lines = await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, { at: T0 + 3_600_000 }));
  assert.deepEqual(lines, [{ policy: POLICY, did: "idle" }]);
  assert.deepEqual([sent.length, v.calls.length], [0, 0]);
});

test("her stop: the coin worth a quarter less than the copy paid is sold whole, under the sale's policy of its group, written down before it is sent — and not bought again", async () => {
  const store = await bookWith(25);
  const connection = chain();
  const now = { at: T0 + 3_600_000 };
  /* At 10 lamports a unit the coins are worth 40 000 000 of the 50 000 000 they cost: −20 % — held. */
  const v = venue({ [A]: 10, [B]: 25 });
  const { trade, sent } = trader(store);
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "idle" }]);
  assert.deepEqual(v.calls, [["worth", A, 4_000_000n]], "exactly the coins a stop would sell, and only the coin the copy holds");
  assert.equal(sent.length, 0);
  assert.deepEqual((await readCopyStop(store, "mainnet", POLICY)).coins[A], { unitsRaw: "4000000", costRaw: "50000000" });
  /* At 9.375 they are worth 37 500 000: −25 % — sold. */
  v.price[A] = 9.375;
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "sold" }]);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].input.side, sent[0].input.salePolicy.toBase58()], ["sell", mandate.salePolicies[0].toBase58()]);
  const atSend = sent[0].booked.orders[0];
  assert.deepEqual([atSend.status, atSend.signature, atSend.side, atSend.amountRaw, atSend.key], ["sent", "stop-1", "sell", "4000000", stopOrderKey(A, now.at)]);
  const after = await readCopyRow(store, "mainnet", POLICY);
  assert.deepEqual([after.orders[0].status, after.orders[0].receivedRaw], ["ok", "29000000"]);
  const kept = await readCopyStop(store, "mainnet", POLICY);
  assert.deepEqual(kept.out, [A]);
  assert.equal(kept.coins[A], undefined);
  assert.deepEqual(kept.sold.map((sale) => [sale.mint, sale.soldRaw, sale.gotRaw, sale.costRaw, sale.signature]), [[A, "4000000", "29000000", "50000000", "stop-1"]]);
  /* The leader buys the coin again a minute on: missed, and the other coin of hers is bought as ever. */
  connection.accounts.set(heldA.toBase58(), tokenAccount(coinA, mandate.vault, 0n));
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, () => [leaderBuy(A)], now)), [{ policy: POLICY, did: "missed" }]);
  const missed = (await readCopyRow(store, "mainnet", POLICY)).orders[0];
  assert.deepEqual([missed.status, missed.missed, missed.reason], ["missed", "exited", COPY_STOPPED_OUT]);
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, () => [leaderBuy(B, 960)], now)), [{ policy: POLICY, did: "bought" }]);
});

test("her pause stops the buys — never her stop: a paused copy still sells the falling coin, and buys nothing", async () => {
  const store = await bookWith(25);
  assert.deepEqual(await setCopyFrozen(store, { cluster: "mainnet", owner: human.toBase58(), policy: POLICY, frozen: true }), { ok: true, frozen: true });
  const now = { at: T0 + 3_600_000 };
  const v = venue({ [A]: 20, [B]: 25 });
  const { trade, sent } = trader(store);
  /* The price holds: paused — nothing bought, the leader's buy not followed. */
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, () => [leaderBuy(B)], now)), [{ policy: POLICY, did: "frozen" }]);
  assert.equal(sent.length, 0);
  /* The price falls: her stop sells, paused as the copy is. */
  v.price[A] = 5;
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, () => [leaderBuy(B)], now)), [{ policy: POLICY, did: "sold" }]);
  assert.deepEqual([sent.length, sent[0].input.side], [1, "sell"]);
  assert.equal((await readCopyRow(store, "mainnet", POLICY)).frozen, true, "her pause stands");
  assert.equal(stopRaceOf({ ...baseRow, frozen: true }, now.at), null);
});

test("her «Stop» on its way holds the stop's order: it takes every coin home itself, and no order lands beside it", async () => {
  const store = await bookWith(25);
  const now = { at: T0 + 3_600_000 };
  await changeCopyRow(store, baseRow, (current) => ({ ...current, frozen: true, stoppingAt: now.at - 1_000 }));
  const v = venue({ [A]: 1, [B]: 25 });
  const { trade, sent } = trader(store);
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now)), [{ policy: POLICY, did: "frozen" }]);
  assert.deepEqual([sent.length, v.calls.length], [0, 0]);
  assert.match(stopRaceOf({ ...baseRow, stoppingAt: now.at - 1_000 }, now.at), /her stop is on its way/);
  assert.match(stopRaceOf({ ...baseRow, status: "stopped" }, now.at), /stopped/);
  /* Her «Stop» marked while the sale was being signed: the order is never written, nothing is sent. */
  const racing = await bookWith(25);
  const late = trader(racing);
  const lateTrade = async (input) => {
    await changeCopyRow(racing, baseRow, (current) => ({ ...current, frozen: true, stoppingAt: now.at }));
    return late.trade(input);
  };
  assert.deepEqual(await runCopyMoneyPass(passDeps(racing, chain(), venue({ [A]: 1, [B]: 25 }), lateTrade, none, now)), [{ policy: POLICY, did: "idle" }]);
  assert.equal(late.sent.length, 0);
  assert.equal((await readCopyRow(racing, "mainnet", POLICY)).orders.length, 1, "only the buy it held");
  /* Past the time her «Stop» could land, and not signed: the copy stays paused, and her stop works again. */
  now.at += COPY_STOP_HOLD_MS + 1;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now)), [{ policy: POLICY, did: "sold" }]);
});

test("a worth, or a route, that does not read is never a sale: marked since when, cleared once it reads", async () => {
  const store = await bookWith(25);
  const now = { at: T0 + 3_600_000 };
  const v = venue({ [A]: null, [B]: 25 });
  const { trade, sent } = trader(store);
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now)), [{ policy: POLICY, did: "idle" }]);
  assert.equal((await readCopyStop(store, "mainnet", POLICY)).blind[A], now.at);
  /* It reads, the stop fires, and no route is built: no try is counted — it is asked again the next minute. */
  v.price[A] = 1;
  v.price.noRoute = true;
  const first = now.at;
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now)), [{ policy: POLICY, did: "idle" }]);
  let kept = await readCopyStop(store, "mainnet", POLICY);
  assert.deepEqual([kept.blind[A], kept.tries[A], sent.length], [first, undefined, 0]);
  v.price.noRoute = false;
  now.at += 60_000;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now)), [{ policy: POLICY, did: "sold" }]);
  kept = await readCopyStop(store, "mainnet", POLICY);
  assert.deepEqual([kept.blind, kept.out], [{}, [A]]);
});

test("a sale the chain refuses is tried again the next minute with a fresh route — three times, then spaced; it never gives up and never sells twice", async () => {
  const store = await bookWith(25);
  const connection = chain();
  const now = { at: T0 + 3_600_000 };
  const v = venue({ [A]: 1, [B]: 25 });
  let ok = false;
  const { trade, sent } = trader(store, () => ({ status: "landed", ok, refusal: { reason: "slipped past its minimum" } }));
  for (const expected of [1, 2, 3]) {
    assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "failed" }]);
    assert.equal((await readCopyStop(store, "mainnet", POLICY)).tries[A].n, expected);
    now.at += 60_000;
  }
  /* The fourth waits ten minutes from the third. */
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "idle" }]);
  assert.equal(sent.length, 3);
  now.at += 9 * 60_000;
  ok = true;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "sold" }]);
  const kept = await readCopyStop(store, "mainnet", POLICY);
  assert.deepEqual([kept.tries, kept.out, sent.length], [{}, [A], 4]);
  /* Sold: the vault is empty, and the next minute asks nothing more of the coin. */
  connection.accounts.set(heldA.toBase58(), tokenAccount(coinA, mandate.vault, 0n));
  now.at += 60_000;
  const asked = v.calls.length;
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, trade, none, now)), [{ policy: POLICY, did: "idle" }]);
  assert.equal(v.calls.length, asked);
});

test("an order sent whose fate is not read holds everything: read back first, folded after — the stop never sells the same coins twice", async () => {
  const store = await bookWith(25);
  const connection = chain();
  const now = { at: T0 + 3_600_000 };
  const v = venue({ [A]: 1, [B]: 25 });
  const { trade, sent } = trader(store, () => ({ status: "unknown" }));
  const unknown = async (input) => {
    const outcome = await trade(input);
    return { status: "unknown", signature: sent.at(-1).signature, size: 900, validUntilHeight: 50, ...(outcome.status === "unknown" ? {} : {}) };
  };
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, unknown, none, now)), [{ policy: POLICY, did: "waited" }]);
  assert.equal((await readCopyRow(store, "mainnet", POLICY)).orders[0].status, "sent");
  now.at += 60_000;
  /* Not on chain yet, its blockhash alive: waited — and no second sale. */
  assert.deepEqual(await runCopyMoneyPass(passDeps(store, connection, v, unknown, none, now)), [{ policy: POLICY, did: "waited" }]);
  assert.equal(sent.length, 1);
});

test("the quotes go at the agent's pace on Jupiter, and none is asked past the pass's own end", async () => {
  assert.equal(AGENT_JUPITER_PER_SECOND.copyStop, 1);
  const store = await bookWith(25);
  const now = { at: T0 + 3_600_000 };
  const v = venue({ [A]: 20, [B]: 25 });
  const { trade } = trader(store);
  const slept = [];
  const pacer = createPacer(AGENT_JUPITER_PER_SECOND.copyStop, { now: () => now.at, sleep: async (ms) => void slept.push(ms) });
  await pacer.take();
  await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now, { pacer }));
  assert.deepEqual(slept, [1_000], "the quote waited for its slot");
  /* Past the pass's end no quote is asked: the coin's turn is the next minute's. */
  const asked = v.calls.length;
  await runCopyMoneyPass(passDeps(store, chain(), v, trade, none, now, { until: now.at }));
  assert.equal(v.calls.length, asked);
});
