/* «до» і «після»: the audit's five faults, each
   as one test written only against what both engines export, so the same file runs on master (and fails there, one test a
   fault) and on the branch (and passes). The detailed suite is `./stop-faults.test.mjs`. No network; nothing is signed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";

import { createMemoryGuardStore } from "../guard/store.ts";
import { envKey } from "../launch/signer/env.server.ts";
import { joinBook } from "./agent-service.server.ts";
import { chainRefusal, readEntry, writeEntry } from "./book.server.ts";
import { TRADER_EXIT, exitText } from "./exit.ts";
import { agentFeeAccount, currentAgentFeeWallet, pairFeeBps, uncataloguedFacts } from "./fee.ts";
import { setFrozen } from "./freeze.server.ts";
import { tokenAccountOf } from "./human.ts";
import { reviewEnable } from "./service.server.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ssaAddress } from "./ssa.ts";
import { heldAccountOf } from "./terms.ts";
import { runAgentPass } from "./tick.server.ts";

const NOW = Date.UTC(2026, 10, 30, 12, 0, 0);
const DAY = 86_400_000;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const agentPair = Keypair.generate();
const agent = agentPair.publicKey;
const pool = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const gate = { open: true, network: "devnet", pool, agent };
const KEY = envKey(JSON.stringify([...agentPair.secretKey])).signer;
const BUY = { spent: 10_000_000n, got: 1_000n };

const u16 = (n) => [n & 255, n >> 8];
const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const mintData = () => Uint8Array.from({ length: 82 }, (_, at) => (at === 44 ? 6 : at === 45 ? 1 : 0));
const settingsData = (signers) =>
  Uint8Array.from([223, 179, 163, 190, 177, 224, 67, 173, ...new Array(16).fill(0), ...new Array(32).fill(0), ...u16(1), ...u32(0), ...u64(0), ...u64(0), 0, ...u64(0), 255, ...u32(signers.length), ...signers.flatMap((key) => [...key.toBytes(), 7]), 0, 1, ...u64(2)]);
const policyData = (settings, seed, signer, keys = [], numbers = []) =>
  Uint8Array.from([222, 135, 7, 163, 235, 177, 33, 68, ...settings.toBytes(), ...u64(seed), 255, ...u64(0), ...u64(0), ...u32(1), ...signer.toBytes(), 7, ...u16(1), ...new Array(64).fill(0), ...keys.flatMap((key) => [...key.toBytes()]), ...numbers.flatMap((n) => [3, ...u64(n)])]);
/* The smart account program's config as the chain holds it: its mark, the next account's number, no fee. */
const CONFIG = Uint8Array.from([196, 210, 90, 231, 144, 149, 140, 63, 7, ...new Array(87).fill(0)]);

/** A mandate in the book, its agent keeping the coin; `heldDaily` — the sale's coin limit its review signed. */
function mandateAt(index, options = {}) {
  const owner = Keypair.generate().publicKey;
  const settings = ssaAddress.settings(BigInt(700 + index));
  const vault = ssaAddress.vault(settings, 0);
  const record = {
    owner: owner.toBase58(),
    settings: settings.toBase58(),
    vault: vault.toBase58(),
    policy: ssaAddress.policy(settings, 1n).toBase58(),
    budget: tokenAccountOf(vault, NATIVE_MINT).toBase58(),
    perTrade: BUY.spent.toString(),
    perDay: (BUY.spent * 2n).toString(),
    expiresAt: String(Math.floor((NOW + 29 * DAY) / 1000)),
    ...(options.held === false ? {} : { salePolicy: ssaAddress.policy(settings, 2n).toBase58(), held: coin.toBase58(), heldDaily: options.heldDaily }),
  };
  const days = options.days ?? 1;
  const trades = Array.from({ length: days }, (_, day) => ({ at: NOW - (days - day) * DAY, status: "ok", signature: `b${index}.${day}`, spentRaw: BUY.spent.toString(), receivedRaw: BUY.got.toString(), reason: null }));
  const entry = { v: 1, cluster: "devnet", record, fundRaw: (BUY.spent * 60n).toString(), networkRaw: "10000000", strategy: "steady", plan: "steady", said: null, receiveMint: coin.toBase58(), status: "working", trades, ...(options.held === false ? {} : { exit: exitText(TRADER_EXIT), sales: [] }), createdAt: index, updatedAt: index };
  return { entry, held: BUY.got * BigInt(days), vaultCoin: heldAccountOf(vault, { mint: coin, program: TOKEN_PROGRAM_ID }) };
}

function chainOf(mandates) {
  const balances = new Map(mandates.map((one) => [one.vaultCoin.toBase58(), one.held]));
  return {
    getGenesisHash: async () => DEVNET_GENESIS,
    getAccountInfo: async (key) => (key.equals(coin) ? { owner: TOKEN_PROGRAM_ID, data: mintData(), lamports: 1, executable: false } : { owner: SSA_PROGRAM_ID, data: new Uint8Array(8), lamports: 1, executable: false }),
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

/** The venue at `ratio` per mille of what the coins cost; every sale it builds is counted. */
const venueAt = (ratio, sold) => ({
  buy: async () => assert.fail("no buy in these passes"),
  received: async () => 1n,
  worth: async (_mandate, amount) => (amount * BUY.spent * BigInt(ratio)) / (BUY.got * 1_000n),
  sell: async (_mandate, amount) => {
    sold.push(amount);
    return { instruction: new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.alloc(0) }), setup: [], promisedOut: 1n, feeSides: { input: uncataloguedFacts(coin.toBase58()), output: uncataloguedFacts(NATIVE_MINT.toBase58()), nowMs: NOW } };
  },
});
const landing = async (input) => {
  await input.beforeSend?.({ signature: "s", validUntilHeight: 1 });
  return { status: "landed", ok: true, signature: "s", size: 1, computeUnits: null, fee: null };
};

async function standOf(mandates, ratio = 500) {
  const store = createMemoryGuardStore();
  for (const one of mandates) await writeEntry(store, one.entry);
  const sold = [];
  return { store, sold, deps: { gate, store, connection: chainOf(mandates), key: KEY, journal: async () => undefined, venue: venueAt(ratio, sold), trade: landing, now: () => NOW, switches: { agentExit: true, bots: { grid: false, signals: false } } } };
}

/** What the engine's own review signs as the sale's coin limit of a budget today, on a stand-in devnet. */
async function signedHeldDaily() {
  const owner = Keypair.generate().publicKey;
  const chain = {
    getGenesisHash: async () => DEVNET_GENESIS,
    getSlot: async () => 1,
    getBlockTime: async () => null,
    getEpochInfo: async () => ({ epoch: 1 }),
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    getAccountInfo: async (key) =>
      key.equals(ssaAddress.programConfig())
        ? { owner: PublicKey.default, data: CONFIG }
        : key.equals(coin)
          ? { owner: TOKEN_PROGRAM_ID, data: mintData() }
          : /* The fee wallet of 2026-12-01: its SOL account open, as the review asks before her signature. */
            key.equals(agentFeeAccount(NATIVE_MINT, currentAgentFeeWallet()))
            ? { owner: TOKEN_PROGRAM_ID, data: Buffer.concat([NATIVE_MINT.toBuffer(), currentAgentFeeWallet().toBuffer(), Buffer.alloc(101)]) }
            : null,
  };
  /* Her day's cap buys 2 000 coins at the price she signs at — what a master review reads the coin's limit from. */
  const review = await reviewEnable({ owner: owner.toBase58(), budget: { perDay: BUY.spent * 2n, perTrade: BUY.spent, days: 29 }, exit: true }, gate, chain, { receiveMint: async () => coin, dayCoins: async () => 2_000n, remember: async () => undefined, rememberFund: async () => undefined, env: {} });
  assert.equal(review.ok, true, review.reason);
  return review.record.heldDaily;
}

/* ------------------------------------------------------------------ the five faults */

test("вада 1: a stranger's join of a plain budget — no proof of her wallet — is refused before the book or the chain is read", async () => {
  const one = mandateAt(1, { held: false, days: 0 });
  let read = false;
  const chain = { getGenesisHash: async () => ((read = true), "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"), getAccountInfo: async () => ((read = true), null) };
  const joined = await joinBook({ record: one.entry.record, strategy: "steady", said: null, coin: Keypair.generate().publicKey.toBase58() }, { open: true, network: "mainnet", agent }, { store: { ...createMemoryGuardStore(), durability: "DURABLE_SINGLE_WRITER" }, connection: chain });
  assert.equal(joined.ok, false);
  assert.equal(read, false, "nothing of hers is read for a stranger");
  assert.equal(joined.code, "UNAUTHORIZED");
});

test("вада 1: a record whose end is not the one her policy holds on chain is not her mandate", async () => {
  const one = mandateAt(2, { held: false, days: 0 });
  const record = one.entry.record;
  const settings = new PublicKey(record.settings);
  const ends = BigInt(record.expiresAt);
  const chain = {
    getAccountInfo: async (key) => {
      if (key.toBase58() === record.policy) return { owner: SSA_PROGRAM_ID, data: policyData(settings, 1, agent, [agentFeeAccount(NATIVE_MINT)], [BigInt(record.perTrade), BigInt(record.perDay), ends]), lamports: 1, executable: false };
      if (key.toBase58() === record.settings) return { owner: SSA_PROGRAM_ID, data: settingsData([new PublicKey(record.owner)]), lamports: 1, executable: false };
      return null;
    },
  };
  assert.equal(await chainRefusal(record, gate, chain), null);
  assert.notEqual(await chainRefusal({ ...record, expiresAt: String(ends + 86_400n) }, gate, chain), null, "an end a day later than her policy's");
});

test("вада 2: a budget signed today, twenty days of buys, the price halves — its stop sells the whole position in one sale", async () => {
  const heldDaily = await signedHeldDaily();
  const one = mandateAt(3, { days: 20, heldDaily });
  const stand = await standOf([one]);
  await runAgentPass(stand.deps);
  assert.deepEqual(stand.sold, [20_000n], `the sale's coin limit signed today: ${heldDaily}`);
});

test("вада 3: «Freeze» from a message, then the price falls through her stop — the stop still sells", async () => {
  const one = mandateAt(4, { days: 3, heldDaily: "18446744073709551615" });
  const stand = await standOf([one]);
  await setFrozen({ owner: one.entry.record.owner, policy: one.entry.record.policy, frozen: true }, "devnet", { store: stand.store });
  const lines = await runAgentPass(stand.deps);
  assert.deepEqual(lines, [{ policy: one.entry.record.policy, did: "sold" }]);
  assert.equal((await readEntry(stand.store, one.entry.record.policy, "devnet")).sales.at(-1).why, "stop");
});

test("вада 4: ten agents at their stop — one pass sells for every one of them", async () => {
  const ten = Array.from({ length: 10 }, (_, index) => mandateAt(10 + index, { days: 2, heldDaily: "18446744073709551615" }));
  const stand = await standOf(ten);
  const lines = await runAgentPass(stand.deps);
  assert.equal(lines.filter((line) => line.did === "sold").length, 10);
});

test("вада 5: a listed company of Backpack, on the shelf — the agent has a rate for it, the one a person's swap pays", () => {
  const SOL = NATIVE_MINT.toBase58();
  const mint = Keypair.generate().publicKey.toBase58();
  const sides = { input: { mint: SOL, verified: true, tags: [], firstPoolAt: null }, output: { mint, verified: true, tags: ["verified", "stocks", "rwa", "backpack", "token-2022"], firstPoolAt: null }, nowMs: NOW };
  assert.equal(pairFeeBps(SOL, mint, sides), 10, "the table's BACKPACK row, as a person's swap pays");
});

test("залишок слів: «why it stays» no longer says her other bots buy from it", () => {
  const words = readFileSync(new URL("../../terminal/agents/words.ts", import.meta.url), "utf8");
  assert.doesNotMatch(words, /they buy from it|купують із нього/);
});
