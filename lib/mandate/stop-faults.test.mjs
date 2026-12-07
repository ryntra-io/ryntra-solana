/* The agent's money, the audit's five faults
   and their fixes:
   1. the book takes every budget only from its own proven wallet, and its end only as the policy holds it;
   2. a stop sells the whole position at once — a budget signed now has no day's ceiling on its sale; one signed before
      keeps its own ceiling, and the screen says so;
   3. «Freeze» stops the buys and the agent's own sales, never her stop;
   4. the pass is a fair queue — exits first, a round that starts elsewhere every minute, several agents at once, each
      under its own lease, no ceiling of six trades — and her stop is looked at every minute;
   5. a stock of every issuer on the shelf has a rate: the one a person's swap already pays.
   The chain is a stand-in and the trade is the test's own (nothing is signed or sent); no network. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

import { classifySide, FEE_POLICY_V2 } from "../core/fee-policy.ts";
import { createMemoryGuardStore } from "../guard/store.ts";
import { envKey } from "../launch/signer/env.server.ts";
import { joinBook } from "./agent-service.server.ts";
import { bookOf, chainRefusal, policyCarriesEnd, readEntry, writeEntry } from "./book.server.ts";
import { SALE_WHOLE_RAW, TRADER_EXIT, exitText, saleCapped } from "./exit.ts";
import { AGENT_FEE_CEILING_BPS, AGENT_FEE_FLOOR_BPS, AGENT_FEE_RATES, agentFeeAccount, pairFeeBps, uncataloguedFacts } from "./fee.ts";
import { setFrozen } from "./freeze.server.ts";
import { tokenAccountOf } from "./human.ts";
import { createPacer, pacedVenue, AGENT_JUPITER_PER_SECOND } from "./pace.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ssaAddress } from "./ssa.ts";
import { HELD_SALE_WHOLE, heldAccountOf, heldDailyMax, salePolicyOf } from "./terms.ts";
import { agentLeaseKeys, fullPassMinute, FULL_PASS_EVERY_MIN, passCursorKey, passOrder, PASS_STARTS_WITHIN_MS, PASS_WORKERS, runAgentPass, runExitPass } from "./tick.server.ts";

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const DAY = 86_400_000;
const agentPair = Keypair.generate();
const agent = agentPair.publicKey;
const pool = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const gate = { open: true, network: "devnet", pool, agent };
const OPEN = { agentExit: true, bots: { grid: false, signals: false } };
const KEY = envKey(JSON.stringify([...agentPair.secretKey])).signer;
/** One buy: 0.01 SOL for 1 000 coins. */
const BUY = { spent: 10_000_000n, got: 1_000n };
/** The old sale's day: two days' buys of 1 000 coins. */
const OLD_DAY = heldDailyMax(1_000n);

/* ------------------------------------------------------------------ mandates and a chain that holds them */

function mandateAt(index, options = {}) {
  const owner = options.owner ?? Keypair.generate().publicKey;
  const settings = ssaAddress.settings(BigInt(500 + index));
  const vault = ssaAddress.vault(settings, 0);
  const policy = ssaAddress.policy(settings, 1n);
  const salePolicy = ssaAddress.policy(settings, 2n);
  const record = {
    owner: owner.toBase58(),
    settings: settings.toBase58(),
    vault: vault.toBase58(),
    policy: policy.toBase58(),
    budget: tokenAccountOf(vault, NATIVE_MINT).toBase58(),
    perTrade: BUY.spent.toString(),
    perDay: (BUY.spent * 2n).toString(),
    expiresAt: String(Math.floor((NOW + 29 * DAY) / 1000)),
    ...(options.held === false ? {} : { salePolicy: salePolicy.toBase58(), held: coin.toBase58(), heldDaily: options.heldDaily ?? SALE_WHOLE_RAW }),
  };
  const days = options.days ?? 1;
  const trades = Array.from({ length: days }, (_, day) => ({ at: NOW - (days - day) * DAY, status: "ok", signature: `b${index}.${day}`, spentRaw: BUY.spent.toString(), receivedRaw: BUY.got.toString(), reason: null }));
  const entry = {
    v: 1,
    cluster: "devnet",
    record,
    fundRaw: (BUY.spent * 60n).toString(),
    networkRaw: "10000000",
    strategy: "steady",
    plan: "steady",
    said: null,
    receiveMint: coin.toBase58(),
    status: "working",
    trades,
    ...(options.held === false ? {} : { exit: exitText(TRADER_EXIT), sales: [] }),
    createdAt: index,
    updatedAt: index,
  };
  return { entry, held: BUY.got * BigInt(days), vaultCoin: heldAccountOf(vault, { mint: coin, program: TOKEN_PROGRAM_ID }) };
}

const mintData = () => Uint8Array.from({ length: 82 }, (_, at) => (at === 44 ? 6 : at === 45 ? 1 : 0));

/** Every policy stands, the coin's mint reads, the vault holds what the book says it bought. */
function chainOf(mandates, options = {}) {
  const balances = new Map(mandates.map((one) => [one.vaultCoin.toBase58(), one.held]));
  return {
    getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getAccountInfo: async (key) => (key.equals(coin) ? { owner: TOKEN_PROGRAM_ID, data: mintData(), lamports: 1, executable: false } : options.gone?.has(key.toBase58()) ? null : { owner: SSA_PROGRAM_ID, data: new Uint8Array(8), lamports: 1, executable: false }),
    getMultipleAccountsInfo: async (keys) => keys.map(() => ({ owner: TOKEN_PROGRAM_ID, data: new Uint8Array(165), lamports: 1, executable: false })),
    getTokenAccountBalance: async (key) => {
      const amount = balances.get(key.toBase58());
      if (amount === undefined) throw new Error("no such account");
      return { value: { amount: String(amount) } };
    },
    getBlockHeight: async () => 1,
    getTransaction: async () => null,
  };
}

/** The venue: what the coins fetch now as a share of what they cost (`ratio` in per mille), a sale built for any amount. */
function venueAt(ratio, sold) {
  return {
    buy: async () => assert.fail("no buy in these passes"),
    received: async () => 1n,
    worth: async (_mandate, amount) => (amount * BUY.spent * BigInt(ratio)) / (BUY.got * 1_000n),
    sell: async (_mandate, amount) => {
      sold.push(amount);
      return {
        instruction: new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.alloc(0) }),
        setup: [],
        promisedOut: 1n,
        feeSides: { input: uncataloguedFacts(coin.toBase58()), output: uncataloguedFacts(NATIVE_MINT.toBase58()), nowMs: NOW },
      };
    },
  };
}

/** The test's own trade: written down before it is «sent», then landed — nothing signed, nothing sent. */
const landing = (trades) => async (input) => {
  trades.push(input);
  const signature = `s${trades.length}`;
  await input.beforeSend?.({ signature, validUntilHeight: 1 });
  return { status: "landed", ok: true, signature, size: 1, computeUnits: null, fee: null };
};

async function standOf(mandates, options = {}) {
  const store = createMemoryGuardStore();
  for (const one of mandates) await writeEntry(store, one.entry);
  const sold = [];
  const trades = [];
  const deps = { gate, store, connection: chainOf(mandates, options), key: KEY, journal: async () => undefined, venue: venueAt(options.ratio ?? 500, sold), trade: landing(trades), now: () => NOW, switches: OPEN };
  return { store, sold, trades, deps };
}

/* ------------------------------------------------------------------ 2. a stop sells the whole position at once */

test("twenty days of buys, the price halves — the stop sells all 20 000 coins in one sale; a budget signed before sells its day's two", async () => {
  const now = mandateAt(1, { days: 20 });
  const fresh = await standOf([now]);
  const lines = await runAgentPass(fresh.deps);
  assert.deepEqual(lines, [{ policy: now.entry.record.policy, did: "sold" }]);
  assert.deepEqual(fresh.sold, [20_000n], "the whole position, one sale");
  const after = await readEntry(fresh.store, now.entry.record.policy, "devnet");
  assert.equal(after.sales.at(-1).why, "stop");
  assert.equal(after.sales.at(-1).partial, undefined, "nothing is left for another day");
  assert.equal(after.status, "paused");

  const before = mandateAt(2, { days: 20, heldDaily: OLD_DAY.toString() });
  const old = await standOf([before]);
  await runAgentPass(old.deps);
  assert.deepEqual(old.sold, [OLD_DAY], "two days' buys, the rest as the ceiling comes back");
  assert.equal((await readEntry(old.store, before.entry.record.policy, "devnet")).sales.at(-1).partial, true);
});

test("the sale's policy of a budget signed now names the coin with the whole of a u64 — the limit the program needs, never binding", () => {
  assert.equal(HELD_SALE_WHOLE, (1n << 64n) - 1n);
  assert.equal(HELD_SALE_WHOLE.toString(), SALE_WHOLE_RAW, "the screen's figure and the chain's are one");
  const owner = Keypair.generate().publicKey;
  const settings = ssaAddress.settings(9n);
  const vault = ssaAddress.vault(settings, 0);
  const terms = { human: owner, agent, budgetMint: NATIVE_MINT, perTrade: BUY.spent, perDay: BUY.spent * 2n, slippageBps: 100, expiresAt: 2_000_000_000n, venue: { kind: "jupiter" }, heldCoin: { mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: HELD_SALE_WHOLE } };
  const sale = salePolicyOf(terms, { vault, budgetAccount: tokenAccountOf(vault, NATIVE_MINT) });
  assert.deepEqual(sale.spendingLimits, [{ mint: coin, start: 0n, expiration: 2_000_000_000n, period: "daily", maxPerPeriod: HELD_SALE_WHOLE }]);
  /* What still holds every sale: Jupiter's two routes, her own account pinned, slippage ≤ 1 %, no share of positive slippage. */
  assert.equal(sale.constraints.length, 2);
  for (const rule of sale.constraints) {
    assert.ok(rule.data.some((data) => data.operator === "lessThanOrEqualTo" && data.value.kind === "u16" && data.value.value === 100), "slippage at most 1 %");
    assert.ok(rule.data.some((data) => data.operator === "equals" && data.value.kind === "u16" && data.value.value === 0), "no share of positive slippage");
  }
});

test("the screen knows a budget signed before — its stop sells in parts — and no other", () => {
  assert.equal(saleCapped({ salePolicy: "x", heldDaily: OLD_DAY.toString() }), true);
  assert.equal(saleCapped({ salePolicy: "x", heldDaily: SALE_WHOLE_RAW }), false);
  assert.equal(saleCapped({ heldDaily: OLD_DAY.toString() }), false, "no sale, nothing capped");
  assert.equal(saleCapped({}), false);
  assert.equal(saleCapped({ salePolicy: "x", heldDaily: "not a number" }), false);
});

/* ------------------------------------------------------------------ 3. «Freeze» never takes away her stop */

test("frozen, the price falls through her stop — the stop still sells; frozen at 2x — nothing is sold, nothing bought", async () => {
  const falling = mandateAt(3, { days: 5 });
  const stand = await standOf([falling]);
  assert.deepEqual(await setFrozen({ owner: falling.entry.record.owner, policy: falling.entry.record.policy, frozen: true }, "devnet", { store: stand.store }), { ok: true, frozen: true });
  assert.deepEqual(await runAgentPass(stand.deps), [{ policy: falling.entry.record.policy, did: "sold" }]);
  assert.deepEqual(stand.sold, [5_000n]);

  const rising = mandateAt(4, { days: 5 });
  const up = await standOf([rising], { ratio: 2_500 });
  await setFrozen({ owner: rising.entry.record.owner, policy: rising.entry.record.policy, frozen: true }, "devnet", { store: up.store });
  assert.deepEqual(await runAgentPass(up.deps), [{ policy: rising.entry.record.policy, did: "frozen" }]);
  assert.deepEqual(up.sold, [], "half at 2x is the agent's own choice — frozen, it waits");
  /* The minute's exit pass, the same: her stop goes, the agent's own choice waits. */
  assert.deepEqual(await runExitPass(up.deps), [{ policy: rising.entry.record.policy, did: "frozen" }]);
  assert.deepEqual(up.sold, []);
});

test("a freeze switch that cannot be read is no switch off for the buys — and no switch on for her stop", async () => {
  const one = mandateAt(5, { days: 2 });
  const stand = await standOf([one]);
  const store = { ...stand.store, collection: (name) => {
    const real = stand.store.collection(name);
    return { ...real, valuesWithPrefix: async (prefix) => (prefix.startsWith("f:") ? Promise.reject(new Error("down")) : real.valuesWithPrefix(prefix)), get: async (key) => (key.startsWith("f:") ? Promise.reject(new Error("down")) : real.get(key)) };
  } };
  assert.deepEqual(await runAgentPass({ ...stand.deps, store }), [{ policy: one.entry.record.policy, did: "sold" }]);
  assert.deepEqual(stand.sold, [2_000n]);
});

/* ------------------------------------------------------------------ 4. a fair queue, no ceiling of six */

test("ten agents at their stop — one pass sells for all ten (before: six at most), several at once", async () => {
  const ten = Array.from({ length: 10 }, (_, index) => mandateAt(10 + index, { days: 3 }));
  const stand = await standOf(ten);
  let inFlight = 0;
  let most = 0;
  const trade = stand.deps.trade;
  const lines = await runAgentPass({
    ...stand.deps,
    trade: async (input) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      try {
        return await trade(input);
      } finally {
        inFlight -= 1;
      }
    },
  });
  assert.equal(lines.filter((line) => line.did === "sold").length, 10);
  assert.equal(stand.sold.length, 10);
  assert.ok(most > 1 && most <= PASS_WORKERS, `several at once, never more than ${PASS_WORKERS} (saw ${most})`);
});

test("exits first, then buys, then a trade still on its way — the round starts at the cursor; dead rows are not walked", () => {
  const holders = [mandateAt(30, { days: 1 }), mandateAt(31, { days: 1 }), mandateAt(32, { days: 1 })].map((one) => one.entry);
  const buyers = [mandateAt(33, { held: false, days: 0 }), mandateAt(34, { held: false, days: 0 })].map((one) => one.entry);
  const open = { at: NOW, status: "failed", signature: "x", spentRaw: "0", receivedRaw: null, reason: "not confirmed in time", unsettledRaw: "1", validUntilHeight: 1 };
  const done = { ...mandateAt(35, { held: false, days: 0 }).entry, status: "stopped", trades: [open] };
  /* Stopped with nothing on its way: not walked at all — the book's dead rows cost the pass nothing. */
  const quiet = { ...mandateAt(36, { held: false, days: 0 }).entry, status: "ended" };
  const book = [quiet, done, buyers[0], holders[0], buyers[1], holders[1], holders[2]];
  const names = (list) => list.map((entry) => entry.record.policy);
  assert.deepEqual(names(passOrder(book, { exits: 0, buys: 0 })), names([...holders, ...buyers, done]));
  assert.deepEqual(names(passOrder(book, { exits: 1, buys: 1 })), names([holders[1], holders[2], holders[0], buyers[1], buyers[0], done]));
  assert.deepEqual(names(passOrder(book, { exits: 2, buys: 0 })), names([holders[2], holders[0], holders[1], buyers[0], buyers[1], done]));
});

test("an agent another pass is working on is left to it — one agent, one worker", async () => {
  const busy = mandateAt(40, { days: 2 });
  const free = mandateAt(41, { days: 2 });
  const stand = await standOf([busy, free]);
  const [key] = agentLeaseKeys("devnet", busy.entry.record.policy, NOW);
  await bookOf(stand.store).set(key, { claimedAt: NOW });
  assert.deepEqual(await runAgentPass(stand.deps), [{ policy: free.entry.record.policy, did: "sold" }]);
  assert.deepEqual(await runExitPass(stand.deps), [], "the free one is sold; the busy one stays the other pass's");
  /* Its work done, the lease is given back: the next minute's pass takes it. */
  assert.equal(await bookOf(stand.store).get(agentLeaseKeys("devnet", free.entry.record.policy, NOW)[0]), undefined);
});

test("the minute's exit pass looks only at agents that hold a coin, and sells by her stop", async () => {
  const holding = mandateAt(50, { days: 4 });
  const buying = mandateAt(51, { held: false, days: 0 });
  const stand = await standOf([holding, buying]);
  assert.deepEqual(await runExitPass(stand.deps), [{ policy: holding.entry.record.policy, did: "sold" }]);
  assert.deepEqual(stand.sold, [4_000n]);
  /* Sold out: the next minute has nothing to look at. */
  assert.deepEqual(await runExitPass({ ...stand.deps, now: () => NOW + 60_000 }), []);
});

test("one mandate whose figures cannot be read costs only itself — the minute's exit pass and a frozen pass go on for the others", async () => {
  const broken = mandateAt(80, { days: 2 });
  const fine = mandateAt(81, { days: 2 });
  /* An open trade: the pass reads its receiver's mint first — and that read throws (Jupiter's or the node's 429). */
  const open = { at: NOW - 60_000, status: "failed", signature: "o", spentRaw: "0", receivedRaw: null, reason: "not confirmed in time", unsettledRaw: "1", validUntilHeight: 1 };
  broken.entry = { ...broken.entry, trades: [...broken.entry.trades, open] };
  const stand = await standOf([broken, fine]);
  const read = stand.deps.connection.getAccountInfo;
  const connection = { ...stand.deps.connection, getAccountInfo: async (key, ...rest) => (key.equals(coin) ? Promise.reject(new Error("429")) : read(key, ...rest)), getTransaction: async () => Promise.reject(new Error("429")) };
  const lines = await runExitPass({ ...stand.deps, connection });
  assert.deepEqual(lines.find((line) => line.policy === fine.entry.record.policy), { policy: fine.entry.record.policy, did: "sold" });
  /* Frozen, the same: the others' stops still sell. */
  const other = mandateAt(82, { days: 2 });
  const frozen = await standOf([broken, other]);
  for (const one of [broken, other]) assert.equal((await setFrozen({ owner: one.entry.record.owner, policy: one.entry.record.policy, frozen: true }, "devnet", { store: frozen.store })).ok, true);
  const all = await runAgentPass({ ...frozen.deps, connection: { ...frozen.deps.connection, getAccountInfo: connection.getAccountInfo, getTransaction: connection.getTransaction } });
  assert.ok(all.some((line) => line.did === "sold"), JSON.stringify(all));
});

test("a pass that cannot look at every agent leaves its cursor where it stopped — the next one starts there", async () => {
  const nine = Array.from({ length: 9 }, (_, index) => mandateAt(90 + index, { days: 2 }));
  /* The price at cost: every agent holds — the pass only looks. Which ones it looked at, the venue's quotes say. */
  const stand = await standOf(nine, 1_000);
  const looked = [];
  const worth = stand.deps.venue.worth;
  const venue = { ...stand.deps.venue, worth: async (mandate, ...rest) => (looked.push(mandate.policy.toBase58()), worth(mandate, ...rest)) };
  /* A clock that runs out early: one pass takes a few, never all nine. */
  let clock = NOW;
  const pass = () => runExitPass({ ...stand.deps, venue, now: () => (clock += PASS_STARTS_WITHIN_MS / 4) });
  await pass();
  const first = [...looked];
  assert.ok(first.length > 0 && first.length < 9, `a pass takes a few (${first.length})`);
  assert.equal((await bookOf(stand.store).get(passCursorKey("devnet", "exit"))).exits, first.length, "the cursor moved on by what the pass took");
  looked.length = 0;
  await pass();
  const second = [...looked];
  assert.equal(second.filter((policy) => first.includes(policy)).length, Math.max(0, first.length + second.length - 9), "the second pass starts where the first stopped");
  assert.equal(new Set([...first, ...second]).size, Math.min(9, first.length + second.length));
});

test("in the full pass's own minute the minute's exit pass stands aside; an agent another pass holds is tried again at the end of the queue", async () => {
  assert.equal(fullPassMinute(Date.UTC(2026, 10, 30, 12, 5, 30)), true);
  assert.equal(fullPassMinute(Date.UTC(2026, 10, 30, 12, 6, 0)), false);
  const crons = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")).crons;
  assert.equal(crons.find((row) => row.path === "/api/cron/agent-mandate").schedule, `*/${FULL_PASS_EVERY_MIN} * * * *`);
  assert.equal(crons.find((row) => row.path === "/api/cron/agent-exit").schedule, "* * * * *");
  const { agentExitMinute } = await import("./agent-service.server.ts");
  assert.deepEqual(await agentExitMinute({}, { now: () => Date.UTC(2026, 10, 30, 12, 10, 1) }), { ran: false, why: "full-pass" });
  /* The full pass finds an agent's lease taken by the exit pass at first; once that pass gives it back, it takes it. */
  const held = mandateAt(100, { days: 2 });
  const stand = await standOf([held, mandateAt(101, { days: 2 })]);
  const real = stand.store.collection;
  let refused = false;
  const store = {
    ...stand.store,
    collection: (name) => {
      const coll = real(name);
      return { ...coll, insertAllIfAbsent: async (rows) => (!refused && rows[0].key.includes(held.entry.record.policy) ? ((refused = true), false) : coll.insertAllIfAbsent(rows)) };
    },
  };
  const lines = await runAgentPass({ ...stand.deps, store });
  assert.equal(refused, true);
  assert.ok(lines.some((line) => line.policy === held.entry.record.policy && line.did === "sold"), "tried again at the end of the queue");
});

test("the venue asks Jupiter at the pass's pace — slot after slot, never in a burst; what landed is read without waiting", async () => {
  let clock = 0;
  const waits = [];
  const pacer = createPacer(2, { now: () => clock, sleep: async (ms) => void waits.push(ms) });
  const calls = [];
  const venue = pacedVenue({ buy: async () => calls.push("buy"), worth: async () => calls.push("worth"), sell: async () => calls.push("sell"), received: async () => calls.push("received") }, pacer);
  await venue.worth();
  await venue.buy();
  await venue.sell();
  await venue.received();
  assert.deepEqual(calls, ["worth", "buy", "sell", "received"]);
  assert.deepEqual(waits, [500, 1_000], "two asks a second: the second waits half a second, the third a whole one");
  assert.ok(AGENT_JUPITER_PER_SECOND.full + AGENT_JUPITER_PER_SECOND.exit <= 5, "the two passes together stay under half of the window's ten a second");
});

/* ------------------------------------------------------------------ 1. the book: only her wallet, only her policy's end */

test("a plain budget's stranger is refused before the book or the chain is read — only the budget's own wallet joins it", async () => {
  const one = mandateAt(60, { held: false, days: 0 });
  const untouched = { getGenesisHash: async () => assert.fail("the chain is not read"), getAccountInfo: async () => assert.fail("the chain is not read") };
  const store = { ...createMemoryGuardStore(), durability: "DURABLE_SINGLE_WRITER", collection: () => assert.fail("the book is not read") };
  const ask = { record: one.entry.record, strategy: "steady", said: null, coin: Keypair.generate().publicKey.toBase58() };
  const mainnet = { open: true, network: "mainnet", agent };
  for (const provenOwner of [undefined, null, "", Keypair.generate().publicKey.toBase58()]) {
    const joined = await joinBook(ask, mainnet, { store, connection: untouched, provenOwner });
    assert.deepEqual([joined.ok, joined.code], [false, "UNAUTHORIZED"], `proven: ${String(provenOwner)}`);
  }
  /* The route asks the wallet's proof for every budget — not only for one that sells. */
  const route = readFileSync(new URL("../../app/api/bots/mandate/agent/route.ts", import.meta.url), "utf8");
  const post = route.slice(route.indexOf("export async function POST"), route.indexOf("export async function GET"));
  assert.match(post, /\n  const refused = await ownerProof\(request, body\.record\.owner, gate\.rate\);\n  if \(refused\) return refused;/);
  assert.match(post, /provenOwner: body\.record\.owner/);
  assert.doesNotMatch(post, /if \(salePolicy !== undefined/);
});

/* The smart account program's accounts, as the chain writes them (the shape of `./exit-pass.test.mjs`). */
const u16 = (n) => [n & 255, n >> 8];
const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const settingsData = (signers) =>
  Uint8Array.from([223, 179, 163, 190, 177, 224, 67, 173, ...new Array(16).fill(0), ...new Array(32).fill(0), ...u16(1), ...u32(0), ...u64(0), ...u64(0), 0, ...u64(0), 255, ...u32(signers.length), ...signers.flatMap((key) => [...key.toBytes(), 7]), 0, 1, ...u64(2)]);
const policyData = (settings, seed, signer, keys = [], numbers = []) =>
  Uint8Array.from([222, 135, 7, 163, 235, 177, 33, 68, ...settings.toBytes(), ...u64(seed), 255, ...u64(0), ...u64(0), ...u32(1), ...signer.toBytes(), 7, ...u16(1), ...new Array(64).fill(0), ...keys.flatMap((key) => [...key.toBytes()]), ...numbers.flatMap((n) => [3, ...u64(n)])]);

test("the end the book keeps is the policy's own — a record that names another end is not her mandate", async () => {
  const one = mandateAt(70, { held: false, days: 0 });
  const record = one.entry.record;
  const settings = new PublicKey(record.settings);
  const human = new PublicKey(record.owner);
  const ends = BigInt(record.expiresAt);
  const chain = (numbers) => ({
    getAccountInfo: async (key) => {
      if (key.toBase58() === record.policy) return { owner: SSA_PROGRAM_ID, data: policyData(settings, 1, agent, [agentFeeAccount(NATIVE_MINT)], numbers), lamports: 1, executable: false };
      if (key.toBase58() === record.settings) return { owner: SSA_PROGRAM_ID, data: settingsData([human]), lamports: 1, executable: false };
      return null;
    },
  });
  const caps = [BigInt(record.perTrade), BigInt(record.perDay)];
  assert.equal(await chainRefusal(record, gate, chain([...caps, ends])), null, "the policy holds her end");
  assert.equal(await chainRefusal(record, gate, chain(caps)), "the end is not the policy's");
  assert.equal(await chainRefusal({ ...record, expiresAt: String(ends + 86_400n) }, gate, chain([...caps, ends])), "the end is not the policy's", "a later end she never signed");
  assert.equal(policyCarriesEnd(Uint8Array.from(u64(ends)), ends), true);
  assert.equal(policyCarriesEnd(Uint8Array.from(u64(ends)), 0n), false, "no end is no end");
});

/* ------------------------------------------------------------------ 5. a stock of every issuer on the shelf */

test("a stock of every shelf issuer has the agent's rate — the very rate a person's swap pays; no rate new, none changed", () => {
  const SOL = NATIVE_MINT.toBase58();
  const at = Date.UTC(2026, 10, 30);
  const stock = (tags) => {
    const mint = Keypair.generate().publicKey.toBase58();
    return { mint, sides: { input: { mint: SOL, verified: true, tags: [], firstPoolAt: null }, output: { mint, verified: true, tags, firstPoolAt: null }, nowMs: at } };
  };
  const xstock = stock(["verified", "stocks", "rwa", "xstocks", "token-2022"]);
  const backpack = stock(["verified", "stocks", "rwa", "backpack", "token-2022"]);
  const ondo = stock(["verified", "rwa", "ondo"]);
  const prestock = stock(["prestocks"]);
  assert.equal(pairFeeBps(SOL, xstock.mint, xstock.sides), FEE_POLICY_V2.XSTOCK.bps);
  assert.equal(classifySide(backpack.mint, backpack.sides.output, at), "BACKPACK");
  assert.equal(pairFeeBps(SOL, backpack.mint, backpack.sides), FEE_POLICY_V2.BACKPACK.bps, "Backpack's listed company: what the swap takes for it");
  assert.equal(pairFeeBps(SOL, ondo.mint, ondo.sides), FEE_POLICY_V2.ONDO.bps);
  assert.equal(pairFeeBps(SOL, prestock.mint, prestock.sides), FEE_POLICY_V2.PRESTOCK.bps);
  /* Selling it back into SOL, the same. */
  assert.equal(pairFeeBps(backpack.mint, SOL, { input: backpack.sides.output, output: backpack.sides.input, nowMs: at }), FEE_POLICY_V2.BACKPACK.bps);
  /* The agent's table: its rates, its ceiling, its floor — every stock's rate among them. */
  assert.deepEqual(AGENT_FEE_RATES, [2, 5, 10, 50]);
  assert.equal(AGENT_FEE_CEILING_BPS, 50);
  assert.equal(AGENT_FEE_FLOOR_BPS, 2);
  for (const bps of [FEE_POLICY_V2.BACKPACK.bps, FEE_POLICY_V2.ONDO.bps, FEE_POLICY_V2.PRESTOCK.bps, FEE_POLICY_V2.AS_NOW.bps]) assert.ok(AGENT_FEE_RATES.includes(bps));
  /* Never a guess: a side not read, a stock against another issuer's stock, an unread coin. */
  assert.equal(pairFeeBps(SOL, backpack.mint, { ...backpack.sides, output: null }), null);
  assert.equal(pairFeeBps(backpack.mint, xstock.mint, { input: backpack.sides.output, output: xstock.sides.output, nowMs: at }), null);
});

/* ------------------------------------------------------------------ the words */

test("the words say what each button does — and the vault's words no longer say the others buy from it", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const bots = read("../../terminal/agents/words.ts");
  assert.doesNotMatch(bots, /they buy from it/);
  assert.doesNotMatch(bots, /купують із нього/);
  assert.match(bots, /each spends only its own part/);
  assert.match(bots, /кожен витрачає лише свою частку/);
  const drive = read("../../terminal/agents/drive/words.ts");
  assert.match(drive, /stop: 'Pause buying'/);
  assert.match(drive, /stopLine: 'No new buys until you resume · its stop still sells'/);
  assert.match(drive, /stop: 'Зупинити купівлі'/);
  assert.match(drive, /стоп-лосс працює далі/);
  assert.match(drive, /home: 'Stop and withdraw'/);
  assert.match(drive, /home: 'Стоп і все в гаманець'/);
  const push = read("../../public/ryntra-push-sw.js");
  assert.match(push, /action: "home"/);
  assert.match(push, /do=home/);
});
