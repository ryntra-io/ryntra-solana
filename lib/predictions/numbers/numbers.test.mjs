/* pm-AMM's numbers through Ryntra: real mainnet transactions read into events, the week and all time summed, the chain read incrementally and kept. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Keypair, PublicKey, TransactionMessage } from "@solana/web3.js";

import { createMemoryGuardStore } from "../../guard/store.ts";
import { base58 } from "../pm-amm/base58.ts";
import { MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, RYNTRA_MARK, USDC_MINT } from "../pm-amm/constants.ts";
import { markIx, memoIx } from "../pm-amm/ix.ts";
import { ata } from "../pm-amm/market.ts";
import { betCommitIx } from "../pm-amm/bet/ix.ts";
import { betPositionAddress, betVaultAddress, vaultCollateralAddress } from "../pm-amm/bet/vault.ts";
import { jsonRpc, scanProgram, SIGNATURE_PAGE } from "./chain.ts";
import { eventOf, readEvent, viaOf } from "./events.ts";
import { numbersMemory, PM_AMM_NUMBERS, readNumbers, rowKey, ryntraNumbersAnswer } from "./read.server.ts";
import { amountOf, RECENT_COUNT, shareBps, summarize, WEEK_SECONDS } from "./summary.ts";

const { transactions: TX } = JSON.parse(readFileSync(new URL("./fixtures/mainnet-transactions.json", import.meta.url), "utf8"));

/**
 * The same mainnet transaction with one more memo, `text`, at its end — derived for the tests, never on chain. Every
 * fixture is a legacy message with no lookup table, so a key appended at the end of the static keys moves no index.
 */
function withMemo(tx, text, accounts = []) {
  const copy = structuredClone(tx);
  const message = copy.transaction.message;
  assert.equal(copy.meta.loadedAddresses?.writable?.length ?? 0, 0);
  assert.equal(copy.meta.loadedAddresses?.readonly?.length ?? 0, 0);
  let at = message.accountKeys.indexOf(MEMO_PROGRAM_ID);
  if (at < 0) {
    message.accountKeys.push(MEMO_PROGRAM_ID);
    message.header.numReadonlyUnsignedAccounts += 1;
    at = message.accountKeys.length - 1;
  }
  message.instructions.push({ programIdIndex: at, accounts, data: base58(new TextEncoder().encode(text)), stackHeight: null });
  copy.transaction.signatures = [`${copy.transaction.signatures[0].slice(0, -4)}Mark`];
  return copy;
}

/* ------------------------------------------------------------------ one transaction, one event */

test("real mainnet transactions read as the chain says: who acted, what, how much USDC, the 2 % fee", () => {
  const e = (label) => eventOf(TX[label]);
  const pick = (event) => ({ kind: event.kind, wallet: event.wallet, market: event.market, trades: event.trades, traded: event.traded, fee: event.fee, staked: event.staked, added: event.added, paid: event.paid, via: event.via });
  const none = { trades: 0, traded: "0", fee: "0", staked: "0", added: "0", paid: "0", via: null };

  /* A buy: the amount in by its data (0.756902 USDC), the fee 2 % of it, split 7 569 + 7 569 between the protocol and the market's creator. */
  assert.deepEqual(pick(e("buy")), { kind: "trade", wallet: "EE8dCYP49b8sTTtv7X9t8emkwCnJszWhsHkPqBFnNynx", market: "ERvcbMmxHy5TLCRfVCJhKT9cS9jzmNUK9tXMpL1SdgR9", ...none, trades: 1, traded: "756902", fee: "15138" });
  /* The market's creator buying in it: 0.49 USDC into the vault, 0.005 to the protocol, the creator's half stays with them — the fee is 5 000. */
  assert.deepEqual(pick(e("buyHalf")), { kind: "trade", wallet: "4omNoYMLqJuTV1t2sm2TUr3GNkTLNoKhZ361j4FNf5iD", market: "9gTrGPRbR4x6sQk6VCrozZwmKzykHBcgtUUz8yY5bAeZ", ...none, trades: 1, traded: "500000", fee: "5000" });
  /* A sell: the collateral that left the market's vault (1.082872 USDC); the seller got 1.061215, the protocol 0.010828, the creator 0.010829. */
  assert.deepEqual(pick(e("sellNo")), { kind: "trade", wallet: "Go8GPxdTyaLqjC91QqBExddTCSVdoXHFBdNjc3LTM1E", market: "GaQNugHPuNbKCUmtn5SA6UZjU6MaJ22FA91nNEPNkmBP", ...none, trades: 1, traded: "1082872", fee: "21657" });
  /* The market's creator selling in it: 0.166245 USDC left the vault, the protocol took 0.001662 and the creator kept the rest. */
  assert.deepEqual(pick(e("sellYes")), { kind: "trade", wallet: "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho", market: "eWtaZ8YcpPCkMSBPBTQC3efc78VLG8QNAFKCv4Ldvxr", ...none, trades: 1, traded: "166245", fee: "1662" });

  assert.deepEqual(pick(e("createWithDeposit")), { kind: "create", wallet: "5sGbKbqR3Mziinyc7yeZBSucdnfUQkrChXTsAfBGuS1G", market: "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6", ...none, added: "5000000" });
  assert.deepEqual(pick(e("createThroughProgram")), { kind: "create", wallet: "8BnT5iYP6oPbcz7yNGEQzR7C3jJJWtopZKW1ocy3ZdQa", market: "1hT4RUt8n2sawvHii5oKb1w2CuiYghenc5saioTFpHo", ...none, added: "10000000" }, "a creation another program called: the inner instructions count, the fee payer acted");
  assert.deepEqual(pick(e("createAlone")), { kind: "create", wallet: "3EQSsunGViwr7k9qqj92rgdyoRqNuqsv7C7dfEkJCvYn", market: "ERvcbMmxHy5TLCRfVCJhKT9cS9jzmNUK9tXMpL1SdgR9", ...none });
  assert.deepEqual(pick(e("add")), { kind: "add", wallet: "3EQSsunGViwr7k9qqj92rgdyoRqNuqsv7C7dfEkJCvYn", market: "ERvcbMmxHy5TLCRfVCJhKT9cS9jzmNUK9tXMpL1SdgR9", ...none, added: "3000000" });
  /* A claim another wallet paid the network fee for: the claimer is the instruction's signer, paid 10.98024 USDC. */
  assert.deepEqual(pick(e("claimRelayed")), { kind: "claim", wallet: "5fyDQGEkupmkacUwG1CSmzfL7e1AUA2uUe7VgvuH63Xx", market: "GaQNugHPuNbKCUmtn5SA6UZjU6MaJ22FA91nNEPNkmBP", ...none, paid: "10980240" });
  assert.equal(TX.claimRelayed.transaction.message.accountKeys[0], "6A8gucNNTC49E6f8qtwLhRCunntrVvNFjKZQhNgUvC3h", "the fee payer is another wallet");
  assert.deepEqual(pick(e("residuals")), { kind: "residuals", wallet: "4omNoYMLqJuTV1t2sm2TUr3GNkTLNoKhZ361j4FNf5iD", market: "9gTrGPRbR4x6sQk6VCrozZwmKzykHBcgtUUz8yY5bAeZ", ...none });
  assert.equal(e("withdrawThroughProgram").kind, "withdraw");
  assert.equal(e("resolve").kind, "resolve");
  assert.equal(e("commitmentVault").kind, "other", "another vault of the program: counted in the protocol, not as a trade");
  assert.deepEqual(pick(e("accrue")), { kind: "other", wallet: "6A8gucNNTC49E6f8qtwLhRCunntrVvNFjKZQhNgUvC3h", market: null, ...none });

  assert.equal(e("failed"), null, "a failed transaction is no event");
  assert.equal(e("notCalled"), null, "a transaction that names the program without calling it is no event");
  assert.equal(e("buy").signature, "2SjWvmSnoE4D2T4GWu2Gx2VdK8BQVuzYV7PPdw4NsztnXKT7vq49oVYR58TLtbdHz4BQPQqibQCk2M23pFhusuoz");
  assert.equal(e("buy").slot, 477109548);
  assert.equal(e("buy").at, 1796330661);
});

test("through Ryntra is a memo only Ryntra writes; any other memo, or a memo naming an account, is not", () => {
  assert.equal(eventOf(TX.buy).via, null, "no mainnet transaction carried a Ryntra memo before the mark");
  assert.equal(eventOf(withMemo(TX.buy, RYNTRA_MARK)).via, "mark");
  assert.equal(eventOf(withMemo(TX.buy, "ryntra:via:2")).via, null);
  assert.equal(eventOf(withMemo(TX.buy, "gm")).via, null);
  assert.equal(eventOf(withMemo(TX.buy, RYNTRA_MARK, [0])).via, null, "a memo that names an account is not a mark");
  assert.equal(eventOf(withMemo(TX.createAlone, "Rule: Yes if SOL closes above $250. Source: Pyth SOL/USD")).via, "creation");
  assert.equal(eventOf(withMemo(TX.add, "Rule: Yes if SOL closes above $250.")).via, null, "a rule's words mark a creation only");
  assert.equal(eventOf(withMemo(TX.createAlone, RYNTRA_MARK)).via, "mark", "a creation without a rule carries the mark");
  assert.equal(eventOf(withMemo(TX.createAlone, `ryntra:pari:1|h=${"a".repeat(64)}`)).via, "pari");
  /* The mark counts as the transaction's last instruction only, at its top level, and only on an action Ryntra builds. */
  const markThenGm = withMemo(withMemo(TX.buy, RYNTRA_MARK), "gm");
  assert.equal(eventOf(markThenGm).via, null, "a mark that is not the last instruction is not Ryntra's");
  const inner = structuredClone(withMemo(TX.buy, RYNTRA_MARK));
  const moved = inner.transaction.message.instructions.pop();
  inner.meta.innerInstructions = [...(inner.meta.innerInstructions ?? []), { index: 0, instructions: [moved] }];
  assert.equal(eventOf(inner).via, null, "a mark another program wrote is not Ryntra's");
  assert.equal(eventOf(withMemo(TX.accrue, RYNTRA_MARK)).via, null, "an action Ryntra does not build is not counted through Ryntra");
  assert.equal(eventOf(withMemo(withMemo(TX.createAlone, "gm"), RYNTRA_MARK)).via, "mark");
  assert.equal(viaOf([`ryntra:call:1|n=3|p=6400|h=${"b".repeat(64)}`], false), "call");
  assert.equal(viaOf(["ryntra:result:1|price=230.5|bar=1796330000|chk=230.4"], false), "result");
  assert.equal(viaOf(["ryntra:rent:1|v=9gTrGPRbR4x6sQk6VCrozZwmKzykHBcgtUUz8yY5bAeZ"], false), "rent");
  assert.equal(viaOf(["ryntra:pari:1|h=nothex"], false), null);
  /* The mark changes nothing else of the event. */
  const plain = eventOf(TX.sellNo);
  const marked = eventOf(withMemo(TX.sellNo, RYNTRA_MARK));
  assert.deepEqual({ ...marked, signature: plain.signature, via: null }, plain);
});

test("a stake built by Ryntra's own builder reads as a stake through Ryntra, its amount from the data", () => {
  /* Built by the adapter, never on chain: no bet vault has been opened on mainnet yet. */
  const owner = Keypair.generate().publicKey.toBase58();
  const vault = betVaultAddress(7n);
  const accounts = { signer: owner, betVault: vault, vaultCollateral: vaultCollateralAddress(vault, USDC_MINT), userCollateral: ata(USDC_MINT, owner), position: betPositionAddress(vault, owner) };
  const message = new TransactionMessage({ payerKey: new PublicKey(owner), recentBlockhash: "11111111111111111111111111111111", instructions: [betCommitIx(accounts, "yes", 30_000_000n), markIx()] }).compileToV0Message();
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  const raw = {
    slot: 1,
    blockTime: 1_796_400_000,
    transaction: {
      signatures: [base58(new Uint8Array(64).fill(7))],
      message: {
        accountKeys: keys,
        header: message.header,
        instructions: message.compiledInstructions.map((c) => ({ programIdIndex: c.programIdIndex, accounts: [...c.accountKeyIndexes], data: base58(c.data) })),
      },
    },
    meta: {
      err: null,
      loadedAddresses: { writable: [], readonly: [] },
      innerInstructions: [],
      preTokenBalances: [
        { accountIndex: keys.indexOf(accounts.vaultCollateral), mint: USDC_MINT, owner: vault, uiTokenAmount: { amount: "0" } },
        { accountIndex: keys.indexOf(accounts.userCollateral), mint: USDC_MINT, owner, uiTokenAmount: { amount: "50000000" } },
      ],
      postTokenBalances: [
        { accountIndex: keys.indexOf(accounts.vaultCollateral), mint: USDC_MINT, owner: vault, uiTokenAmount: { amount: "30000000" } },
        { accountIndex: keys.indexOf(accounts.userCollateral), mint: USDC_MINT, owner, uiTokenAmount: { amount: "20000000" } },
      ],
    },
  };
  const event = eventOf(raw);
  assert.equal(keys.includes(PM_AMM_PROGRAM_ID), true);
  assert.deepEqual({ kind: event.kind, wallet: event.wallet, market: event.market, stakes: event.stakes, staked: event.staked, traded: event.traded, via: event.via }, { kind: "stake", wallet: owner, market: vault, stakes: 1, staked: "30000000", traded: "0", via: "mark" });
});

test("a stored event reads back as itself; anything else is refused", () => {
  const event = eventOf(withMemo(TX.buy, RYNTRA_MARK));
  assert.deepEqual(readEvent(JSON.parse(JSON.stringify(event))), event);
  assert.equal(readEvent({ ...event, v: 2 }), null);
  assert.equal(readEvent({ ...event, traded: "-1" }), null);
  assert.equal(readEvent({ ...event, kind: "swap" }), null);
  assert.equal(readEvent({ ...event, via: "anyone" }), null);
  assert.equal(readEvent({ ...event, wallet: "0x00" }), null);
  assert.equal(readEvent(null), null);
  assert.equal(rowKey(event), `tx:mainnet:v1:000477109548:${event.signature}`);
});

/* ------------------------------------------------------------------ the week and all time */

const NOW = 1_796_400_000;
const fake = (n, over = {}) => ({
  v: 1,
  signature: base58(new Uint8Array(64).fill(n)),
  slot: 1_000 + n,
  at: NOW - 3_600 * n,
  wallet: Keypair.generate().publicKey.toBase58(),
  kind: "trade",
  via: "mark",
  market: null,
  trades: 1,
  traded: "1000000",
  fee: "20000",
  stakes: 0,
  staked: "0",
  added: "0",
  paid: "0",
  ...over,
});

test("people, volume and fees count only what came through Ryntra; Ryntra's own wallets stand apart; the protocol is everyone", () => {
  const person = Keypair.generate().publicKey.toBase58();
  const fund = Keypair.generate().publicKey.toBase58();
  const events = [
    fake(1, { wallet: person }),
    fake(2, { wallet: person, traded: "2500000", fee: "50000" }),
    fake(3, { kind: "stake", trades: 0, traded: "0", fee: "0", stakes: 1, staked: "4000000" }),
    fake(4, { kind: "pari-open", trades: 0, traded: "0", fee: "0", stakes: 1, staked: "10000000", via: "pari" }),
    fake(5, { kind: "pari-open", wallet: fund, trades: 0, traded: "0", fee: "0", stakes: 2, staked: "20000000", via: "call" }),
    fake(6, { kind: "create", trades: 0, traded: "0", fee: "0", added: "25000000", via: "creation" }),
    fake(7, { kind: "claim", trades: 0, traded: "0", fee: "0", paid: "3000000" }),
    fake(8, { via: null, traded: "9000000", fee: "180000" }),
    fake(9, { slot: 9, at: NOW - WEEK_SECONDS - 1, wallet: person, traded: "7000000", fee: "140000" }),
  ];
  const summary = summarize(events, { now: NOW, own: new Set([fund]), complete: true });
  assert.deepEqual(summary.week, {
    people: 5,
    actions: 6,
    trades: 2,
    volume: String(1_000_000 + 2_500_000 + 4_000_000 + 10_000_000),
    traded: "3500000",
    staked: "14000000",
    fees: "70000",
    added: "25000000",
    paid: "3000000",
    markets: 1,
    paris: 1,
    calls: 1,
    own: { actions: 1, traded: "0", staked: "20000000" },
    protocol: { people: 7, actions: 8, trades: 3, volume: String(3_500_000 + 14_000_000 + 20_000_000 + 9_000_000), fees: String(70_000 + 180_000) },
  });
  assert.equal(summary.all.people, 5, "the same person a week back is one person");
  assert.equal(summary.all.trades, 3);
  assert.equal(summary.all.volume, String(17_500_000 + 7_000_000));
  assert.equal(summary.all.protocol.actions, 9);
  assert.equal(summary.complete, true);
  assert.equal(summary.newestAt, events[7].at, "the newest by slot");
  assert.equal(summary.recent.length, 7);
  assert.deepEqual(summary.recent[0], { signature: events[6].signature, kind: "claim", at: events[6].at, usdc: "3000000" }, "newest first, by slot");
  assert.equal(summary.recent.at(-1).signature, events[8].signature);
  assert.equal(summary.recent.some((r) => r.signature === events[4].signature), false, "Ryntra's own wallets are not people's actions");
  assert.equal(summary.recent.some((r) => r.signature === events[7].signature), false, "nor is a trade that came another way");
  assert.equal(amountOf(events[5]), 25_000_000n);
  assert.equal(shareBps(summary.week.volume, summary.week.protocol.volume), Math.floor((17_500_000 * 10_000) / 46_500_000));
  assert.equal(shareBps("0", "0"), null);
  assert.equal(summarize(Array.from({ length: 20 }, (_, i) => fake(i + 1)), { now: NOW, own: new Set(), complete: true }).recent.length, RECENT_COUNT);
});

test("zero is zero: the real mainnet history has no transaction through Ryntra", () => {
  const events = Object.values(TX).map(eventOf).filter(Boolean);
  const summary = summarize(events, { now: 1_796_400_000, own: new Set(), complete: true });
  assert.equal(summary.all.people, 0);
  assert.equal(summary.all.volume, "0");
  assert.equal(summary.all.fees, "0");
  assert.equal(summary.recent.length, 0);
  assert.ok(summary.all.protocol.people > 0);
  assert.equal(shareBps(summary.all.volume, summary.all.protocol.volume), 0);
});

/* ------------------------------------------------------------------ the chain, read incrementally */

/** A node holding `history` (oldest first): signatures newest first in pages, each transaction by its signature. */
function nodeOf(history, failed = new Set()) {
  const calls = { signatures: 0, transactions: [] };
  const rpc = {
    async signatures({ before, until, limit }) {
      calls.signatures += 1;
      const newest = [...history].reverse().map((tx) => ({ signature: tx.transaction.signatures[0], slot: tx.slot, err: failed.has(tx.transaction.signatures[0]) ? { InstructionError: [0, "Custom"] } : null, blockTime: tx.blockTime }));
      let from = before ? newest.findIndex((r) => r.signature === before) + 1 : 0;
      const stop = until ? newest.findIndex((r) => r.signature === until) : newest.length;
      return newest.slice(from, Math.min(stop < 0 ? newest.length : stop, from + limit));
    },
    async transaction(signature) {
      calls.transactions.push(signature);
      return history.find((tx) => tx.transaction.signatures[0] === signature) ?? null;
    },
  };
  return { rpc, calls };
}

const ordered = Object.values(TX).sort((a, b) => a.slot - b.slot);

test("a read lists the program's signatures, fetches only the new successful ones, oldest first, up to its cap", async () => {
  const failed = new Set([TX.failed.transaction.signatures[0]]);
  const { rpc, calls } = nodeOf(ordered, failed);
  const first = await scanProgram(rpc, { until: null, known: new Set(), cap: 5 });
  assert.equal(first.events.length + first.empty.length, 5);
  assert.equal(first.pending, ordered.length - 1 - 5);
  assert.equal(first.listed, true);
  assert.deepEqual(calls.transactions, ordered.filter((tx) => !failed.has(tx.transaction.signatures[0])).slice(0, 5).map((tx) => tx.transaction.signatures[0]), "oldest first, the failed one never fetched");
  const all = await scanProgram(rpc, { until: null, known: new Set(calls.transactions), cap: 100 });
  assert.equal(all.pending, 0);
  assert.equal(calls.transactions.length, ordered.length - 1, "nothing fetched twice");
  assert.equal(all.empty.includes(TX.notCalled.transaction.signatures[0]), true);
  const newest = ordered.at(-1).transaction.signatures[0];
  const none = await scanProgram(rpc, { until: newest, known: new Set(), cap: 100 });
  assert.deepEqual({ events: none.events.length, pending: none.pending }, { events: 0, pending: 0 }, "nothing past the newest");
});

test("a long history is listed page by page", async () => {
  const many = Array.from({ length: SIGNATURE_PAGE + 3 }, (_, i) => ({ ...TX.buy, slot: i + 1, transaction: { ...TX.buy.transaction, signatures: [base58(new Uint8Array(64).fill(1).map((b, j) => (j < 4 ? (i >> (8 * j)) & 255 : b)))] } }));
  const { rpc, calls } = nodeOf(many);
  const scan = await scanProgram(rpc, { until: null, known: new Set(), cap: 2 });
  assert.equal(calls.signatures, 2);
  assert.equal(scan.pending, SIGNATURE_PAGE + 1);
  assert.deepEqual(calls.transactions, many.slice(0, 2).map((tx) => tx.transaction.signatures[0]));
});

test("events are kept once; a cold server reads them back and fetches only what the rows do not hold", async () => {
  const store = createMemoryGuardStore();
  const half = ordered.slice(0, 8);
  const node = nodeOf(half);
  const deps = (rpc, memory = numbersMemory()) => ({ store: () => store, rpc: () => rpc, now: () => 1_796_400_000, own: () => new Set(), memory });
  const first = await readNumbers(deps(node.rpc));
  assert.equal(first.complete, true);
  const rows = await store.collection(PM_AMM_NUMBERS).valuesWithPrefix("tx:mainnet:v1:");
  const kept = half.map(eventOf).filter(Boolean);
  assert.equal(rows.length, kept.length);

  const later = nodeOf(ordered);
  const memory = numbersMemory();
  const cold = await readNumbers(deps(later.rpc, memory));
  const keptSignatures = new Set(kept.map((e) => e.signature));
  assert.deepEqual(later.calls.transactions, ordered.map((tx) => tx.transaction.signatures[0]).filter((sig) => !keptSignatures.has(sig)), "every transaction the rows do not hold, oldest first, and none they do");
  assert.equal(cold.all.protocol.actions, ordered.map(eventOf).filter(Boolean).length);
  /* Having read the whole history once, the server lists only what is newer than its newest event. */
  const fetched = later.calls.transactions.length;
  const again = await readNumbers(deps(later.rpc, memory));
  assert.equal(later.calls.transactions.length, fetched, "nothing fetched twice");
  assert.equal(again.complete, true);

  const broken = { store: () => { throw new Error("down"); }, rpc: () => nodeOf(ordered).rpc, now: () => 1_796_400_000, own: () => new Set(), memory: numbersMemory() };
  const alone = await readNumbers(broken);
  assert.equal(alone.all.protocol.actions, cold.all.protocol.actions, "a store that refuses leaves the chain's own answer");
});

test("a row the store missed is read again by the next cold server; a hole is never left", async () => {
  const store = createMemoryGuardStore();
  const events = ordered.map(eventOf).filter(Boolean);
  const missing = events[4];
  for (const e of events) if (e !== missing) await store.collection(PM_AMM_NUMBERS).insertIfAbsent(rowKey(e), e);
  const node = nodeOf(ordered);
  const summary = await readNumbers({ store: () => store, rpc: () => node.rpc, now: () => 1_796_400_000, own: () => new Set(), memory: numbersMemory() });
  assert.equal(node.calls.transactions.includes(missing.signature), true, "the missing one is fetched although newer rows are kept");
  assert.equal(summary.all.protocol.actions, events.length);
  assert.deepEqual(await store.collection(PM_AMM_NUMBERS).get(rowKey(missing)), missing, "and kept this time");
});

test("a node that does not give a transaction ends the read there; the rest waits, and nothing is lost", async () => {
  const signatures = ordered.map((tx) => tx.transaction.signatures[0]);
  const node = nodeOf(ordered);
  const lacking = signatures[6];
  const flaky = { ...node.rpc, transaction: async (signature) => (signature === lacking ? null : node.rpc.transaction(signature)) };
  const scan = await scanProgram(flaky, { until: null, known: new Set(), cap: 100, concurrency: 4 });
  const read = [...scan.events.map((e) => e.signature), ...scan.empty];
  assert.deepEqual(new Set(read), new Set(signatures.slice(0, 6)), "everything before it, nothing after it");
  assert.equal(scan.pending, signatures.length - 6);

  const memory = numbersMemory();
  const deps = (rpc) => ({ store: () => null, rpc: () => rpc, now: () => 1_796_400_000, own: () => new Set(), memory });
  const partial = await readNumbers(deps(flaky));
  assert.equal(partial.complete, false);
  const whole = await readNumbers(deps(node.rpc));
  assert.equal(whole.complete, true);
  assert.equal(whole.all.protocol.actions, ordered.map(eventOf).filter(Boolean).length);
  /* A node that then refuses to list: the server answers from what it read, and says it is not whole. */
  const down = await readNumbers(deps({ signatures: async () => { throw new Error("refused"); }, transaction: async () => null }));
  assert.equal(down.complete, false);
  assert.equal(down.all.protocol.actions, whole.all.protocol.actions);
});

test("the answer is public and cached at the edge; a node that fails is said as unavailable", async () => {
  const ok = await ryntraNumbersAnswer({ store: () => createMemoryGuardStore(), rpc: () => nodeOf(ordered).rpc, now: () => 1_796_400_000, own: () => new Set(), memory: numbersMemory() });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /public/);
  const body = await ok.json();
  assert.equal(body.cluster, "mainnet");
  assert.equal(body.week.people, 0);
  const down = await ryntraNumbersAnswer({ store: () => null, rpc: () => ({ signatures: async () => { throw new Error("refused"); }, transaction: async () => null }), now: () => 0, own: () => new Set(), memory: numbersMemory() });
  assert.equal(down.status, 503);
  const text = await down.text();
  assert.doesNotMatch(text, /refused|api-key|http/i, "nothing of the node is said");
});

test("the JSON-RPC client asks again after a limit, and never puts its address in an error", async () => {
  let asked = 0;
  const url = "https://node.example/?api-key=SECRET";
  const rpc = jsonRpc(url, {
    waitMs: 1,
    fetch: async (to, init) => {
      asked += 1;
      assert.equal(to, url);
      const body = JSON.parse(init.body);
      assert.equal(body.params[1].commitment, "finalized");
      if (asked < 3) return new Response("", { status: 429 });
      return Response.json({ jsonrpc: "2.0", id: 1, result: [{ signature: "x", slot: 1, err: null, blockTime: 1 }] });
    },
  });
  assert.equal((await rpc.signatures({ limit: 10 })).length, 1);
  assert.equal(asked, 3);
  const failing = jsonRpc(url, { waitMs: 1, fetch: async () => new Response("", { status: 503 }) });
  await assert.rejects(failing.transaction("x"), (error) => !String(error.message).includes("SECRET"));
  const refused = jsonRpc(url, { waitMs: 1, fetch: async () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "bad" } }) });
  await assert.rejects(refused.transaction("x"), /-32602/);
});

test("the memo the reader looks for is the one the builders write", () => {
  const ix = markIx();
  assert.equal(ix.programId.toBase58(), MEMO_PROGRAM_ID);
  assert.equal(ix.keys.length, 0);
  assert.equal(Buffer.from(ix.data).toString("utf8"), RYNTRA_MARK);
  assert.deepEqual(memoIx(RYNTRA_MARK).data, ix.data);
});
