// Run from repo root: node --test terminal/futures/delegate.test.mjs
//
// This device's key for trades in one tap: made by WebCrypto so its secret cannot be exported, kept per
// wallet, and signing only bytes it pays for and alone signs — legacy or v1 — exactly as the engine laid them out.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } from "@solana/web3.js";

import { DISCRIMINANTS, flight } from "@ellipsis-labs/rise";
import { TransactionInstruction } from "@solana/web3.js";

import { buildV1Wire, kitInstruction, readV1 } from "../../lib/solana/v1-tx.ts";
import { base58, deviceKey, deviceKeysSupported, forgetDeviceKey, makeDeviceKey, ORDER_TAGS, PROXY_TAG, signWire } from "./delegate-key.ts";

const OWNER = Keypair.fromSeed(new Uint8Array(32).fill(7)).publicKey.toBase58();
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

/** An Ed25519 signature checked by WebCrypto against the key's public address. */
async function verifies(message, signature, address) {
  const publicKey = await crypto.subtle.importKey("raw", new PublicKey(address).toBytes(), { name: "Ed25519" }, true, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, message);
}

function memoryStore() {
  const held = new Map();
  return { held, get: async (owner) => held.get(owner) ?? null, put: async (owner, value) => void held.set(owner, value), remove: async (owner) => void held.delete(owner) };
}

const legacyOf = (payer, to = OWNER) =>
  new Transaction({ feePayer: new PublicKey(payer), blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 })
    .add(SystemProgram.transfer({ fromPubkey: new PublicKey(payer), toPubkey: new PublicKey(to), lamports: 1_000 }))
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString("base64");

test("the key: Ed25519 from WebCrypto, its secret not exportable, kept per wallet and forgotten on request", async () => {
  assert.equal(await deviceKeysSupported(), true);
  const store = memoryStore();
  const key = await makeDeviceKey(OWNER, store);
  assert.equal(key.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", key.privateKey), "the secret never comes out as bytes");
  assert.equal(new PublicKey(key.address).toBase58(), key.address);
  assert.equal((await deviceKey(OWNER, store)).address, key.address);
  assert.equal(await deviceKey(Keypair.generate().publicKey.toBase58(), store), null, "another wallet has no key here");
  await forgetDeviceKey(OWNER, store);
  assert.equal(await deviceKey(OWNER, store), null);
  assert.equal(base58(new Uint8Array([0, 0, 1])), "112");
});

test("it signs legacy bytes it pays for and alone signs, the message untouched — and nothing else", async () => {
  const key = await makeDeviceKey(OWNER, memoryStore());
  const unsigned = legacyOf(key.address);
  const signed = await signWire(unsigned, key);
  const tx = VersionedTransaction.deserialize(Buffer.from(signed, "base64"));
  const original = VersionedTransaction.deserialize(Buffer.from(unsigned, "base64"));
  assert.deepEqual(Buffer.from(tx.message.serialize()), Buffer.from(original.message.serialize()), "the engine's message, byte for byte");
  assert.equal(await verifies(tx.message.serialize(), tx.signatures[0], key.address), true);
  /* Another payer, or a second signer: not the key's to sign. */
  assert.equal(await signWire(legacyOf(OWNER), key), null);
  const two = new Transaction({ feePayer: new PublicKey(key.address), blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(key.address), lamports: 1 }));
  assert.equal(await signWire(two.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), key), null);
  assert.equal(await signWire("not base64 at all", key), null);
});

test("it signs v1 bytes it pays for: the signature over the message, in the payer's slot", async () => {
  const key = await makeDeviceKey(OWNER, memoryStore());
  const transfer = kitInstruction(SystemProgram.transfer({ fromPubkey: new PublicKey(key.address), toPubkey: new PublicKey(OWNER), lamports: 1_000 }));
  const unsigned = buildV1Wire({ owner: key.address, instructions: [transfer], blockhash: BLOCKHASH, lastValidBlockHeight: 1_000, limits: { computeUnitLimit: 50_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 0n } });
  const signed = await signWire(unsigned, key);
  const read = readV1(Buffer.from(signed, "base64"));
  assert.deepEqual(read.signers, [key.address]);
  assert.equal(await verifies(read.messageBytes, read.signatures[0], key.address), true);
  const otherPayer = buildV1Wire({ owner: OWNER, instructions: [kitInstruction(SystemProgram.transfer({ fromPubkey: new PublicKey(OWNER), toPubkey: new PublicKey(key.address), lamports: 1 }))], blockhash: BLOCKHASH, lastValidBlockHeight: 1_000, limits: { computeUnitLimit: 50_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 0n } });
  assert.equal(await signWire(otherPayer, key), null);
});

const PHOENIX = new PublicKey("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih");
const FLIGHT = new PublicKey("F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W");
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const paidBy = (payer, ...instructions) =>
  new Transaction({ feePayer: new PublicKey(payer), blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(...instructions).serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
const phoenixIx = (signer, tag, rest = []) => new TransactionInstruction({ programId: PHOENIX, keys: [{ pubkey: new PublicKey(signer), isSigner: true, isWritable: false }], data: Buffer.concat([Buffer.from(tag), Buffer.from(rest)]) });

test("the key's own list: Phoenix's order, cancel and TP/SL tags as the SDK has them, and Flight's plain proxy", () => {
  assert.deepEqual(ORDER_TAGS, ["PLACE_MARKET_ORDER", "PLACE_LIMIT_ORDER", "CANCEL_ALL", "CANCEL_ORDERS_BY_ID", "CREATE_CONDITIONAL_ORDERS_ACCOUNT", "PLACE_POSITION_CONDITIONAL_ORDER", "CANCEL_CONDITIONAL_ORDER", "PLACE_LIMIT_ORDER_WITH_CONDITIONALS"].map((name) => hex(DISCRIMINANTS[name])));
  assert.equal(PROXY_TAG, hex(flight.FLIGHT_DISCRIMINANTS.PROXY_INSTRUCTION));
});

test("the key signs every step the engine plans for a delegate — a limit with its TP/SL attached included — and never the swap lock", async () => {
  /* The engine's own map of a step to Phoenix's instruction (`lib/phoenix/orders.ts` `discriminant`): each one the key signs. */
  for (const name of ["PLACE_MARKET_ORDER", "PLACE_LIMIT_ORDER", "CANCEL_ORDERS_BY_ID", "CANCEL_ALL", "CREATE_CONDITIONAL_ORDERS_ACCOUNT", "CANCEL_CONDITIONAL_ORDER", "PLACE_POSITION_CONDITIONAL_ORDER", "PLACE_LIMIT_ORDER_WITH_CONDITIONALS"]) {
    assert.ok(ORDER_TAGS.includes(hex(DISCRIMINANTS[name])), name);
  }
  const key = await makeDeviceKey(OWNER, memoryStore());
  const legs = phoenixIx(key.address, DISCRIMINANTS.PLACE_LIMIT_ORDER_WITH_CONDITIONALS, [1, 2, 3]);
  assert.notEqual(await signWire(paidBy(key.address, legs), key), null, "a limit with its TP/SL, directly");
  const flightKeys = [0, 1].map((at) => ({ pubkey: at === 1 ? PHOENIX : Keypair.generate().publicKey, isSigner: false, isWritable: false }));
  const proxied = new TransactionInstruction({ programId: FLIGHT, keys: [...flightKeys, ...legs.keys], data: Buffer.concat([Buffer.from(flight.FLIGHT_DISCRIMINANTS.PROXY_INSTRUCTION), legs.data]) });
  assert.notEqual(await signWire(paidBy(key.address, proxied), key), null, "a limit with its TP/SL, through Ryntra's builder");
  /* The trader's preference bits are the wallet's alone: the key never signs them (the swap lock, or its clearing). */
  const { UPDATE_TRADER_PREFERENCE_BITS_TAG } = await import("../../lib/phoenix/delegate.ts");
  assert.equal(await signWire(paidBy(key.address, phoenixIx(key.address, UPDATE_TRADER_PREFERENCE_BITS_TAG, [1, 0, 0, 0, 1, 1])), key), null);
});

test("it signs a delegate's order — directly or through Flight — and refuses a withdrawal, a swap, a new delegate, a fee override or SOL to anyone but the wallet", async () => {
  const key = await makeDeviceKey(OWNER, memoryStore());
  const order = phoenixIx(key.address, DISCRIMINANTS.PLACE_MARKET_ORDER, [1, 2, 3]);
  assert.notEqual(await signWire(paidBy(key.address, order), key), null);
  const flightKeys = [0, 1].map((at) => ({ pubkey: at === 1 ? PHOENIX : Keypair.generate().publicKey, isSigner: false, isWritable: false }));
  const proxied = new TransactionInstruction({ programId: FLIGHT, keys: [...flightKeys, ...order.keys], data: Buffer.concat([Buffer.from(flight.FLIGHT_DISCRIMINANTS.PROXY_INSTRUCTION), order.data]) });
  assert.notEqual(await signWire(paidBy(key.address, proxied), key), null);
  for (const name of ["WITHDRAW_FUNDS", "SWAP_NATIVE", "SWAP_SPOT_WITH_USDC", "DELEGATE_TRADER", "TRANSFER_COLLATERAL", "WITHDRAW_SPOT"]) {
    assert.equal(await signWire(paidBy(key.address, phoenixIx(key.address, DISCRIMINANTS[name])), key), null, name);
  }
  const override = new TransactionInstruction({ programId: FLIGHT, keys: order.keys, data: Buffer.concat([Buffer.from(flight.FLIGHT_DISCRIMINANTS.PROXY_INSTRUCTION_WITH_FEE_OVERRIDE), order.data]) });
  const elsewhere = new TransactionInstruction({ programId: FLIGHT, keys: [flightKeys[0], { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false }, ...order.keys], data: proxied.data });
  assert.equal(await signWire(paidBy(key.address, elsewhere), key), null, "Flight into another program");
  const { ComputeBudgetProgram } = await import("@solana/web3.js");
  assert.equal(await signWire(paidBy(key.address, ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })), key), null, "a budget alone");
  assert.notEqual(await signWire(paidBy(key.address, ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }), order), key), null, "the engine's own priority");
  assert.equal(await signWire(paidBy(key.address, ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 5_000_000 }), order), key), null, "a priority that would burn the key's SOL");
  assert.equal(await signWire(paidBy(key.address, override), key), null, "a fee override");
  const stranger = Keypair.generate().publicKey.toBase58();
  assert.equal(await signWire(legacyOf(key.address, stranger), key), null, "the key's SOL to someone else");
  const sweepAndMore = paidBy(key.address, SystemProgram.transfer({ fromPubkey: new PublicKey(key.address), toPubkey: new PublicKey(OWNER), lamports: 1 }), order);
  assert.equal(await signWire(sweepAndMore, key), null, "the sweep rides alone");
});

test("a kept key is never overwritten: a second «make» on the same wallet gives the key already there", async () => {
  const store = memoryStore();
  const first = await makeDeviceKey(OWNER, store);
  const second = await makeDeviceKey(OWNER, store);
  assert.equal(second.address, first.address);
});

test("a key named before the account's swap lock signs the way out, never an open — the wallet opens until «Renew» sets the lock", async () => {
  const { keyExits, keyTrades, needsLock } = await import("./delegate-key.ts");
  /* The way out: the chain names the key and one tap is not stopped — whatever the lock says, read or not. */
  for (const swapLocked of [true, false, null]) assert.equal(keyExits({ open: true, active: true, swapLocked }), true, `exits, lock ${swapLocked}`);
  assert.equal(keyExits({ open: false, active: true, swapLocked: true }), false, "one tap stopped");
  assert.equal(keyExits({ open: true, active: false, swapLocked: true }), false, "another key named");
  assert.equal(keyExits(null), false);
  /* What adds risk: only while the lock does not read as off. */
  assert.equal(keyTrades({ open: true, active: true, swapLocked: true }), true);
  assert.equal(keyTrades({ open: true, active: true, swapLocked: false }), false, "the engine would refuse an open: DELEGATE_UNLOCKED");
  assert.equal(keyTrades({ open: true, active: true, swapLocked: null }), true, "an engine before the lock says nothing of it; the engine still checks");
  assert.equal(keyTrades({ open: false, active: true, swapLocked: true }), false, "one tap stopped");
  assert.equal(keyTrades({ open: true, active: false, swapLocked: true }), false, "another key named");
  assert.equal(keyTrades(null), false);
  assert.equal(needsLock({ open: true, active: true, swapLocked: false }), true);
  assert.equal(needsLock({ open: true, active: true, swapLocked: true }), false);
  assert.equal(needsLock({ open: true, active: false, swapLocked: false }), false, "not ours: the switch turns it on, lock first");
});

const sourceOf = (file) => readFileSync(new URL(`./${file}`, import.meta.url), "utf8");

test("the Exchange is handed the key for every exit while the chain names it, and for an open only on a locked account", () => {
  const store = sourceOf("delegate-store.ts");
  assert.match(store, /if \(!owner \|\| !key \|\| !keyExits\(status\)\) return setOrderDelegate\(null\);/, "the key is handed over by the exits' rule, not the opens'");
  assert.match(store, /opens: keyTrades\(status\),/, "what adds risk keeps the lock's rule");
  assert.doesNotMatch(store, /!keyTrades\(status\)\) return setOrderDelegate\(null\)/, "the lock never takes the key away from an exit");
  /* A first status read that did not come is asked again: until it is in, every action would wait on the wallet. */
  assert.match(store, /if \(!heard && mine\(owner\) && statusRetries < STATUS_RETRIES\)/);
  /* The key's last word kept on this device wires it at page open — the first tap does not wait on the wallet —
     and a word kept from before never sweeps the key's SOL: only the chain's own does. */
  assert.match(store, /const kept = key \? keptStatus\(owner, key\.address\) : null;/);
  assert.match(store, /if \(kept\) wire\(\);/);
  assert.match(store, /if \(key\) keepStatus\(owner, key\.address, status\);/);
  assert.match(store, /if \(!options\?\.quiet && heard && key && status\?\.account && !status\.active/);
  /* A refused open on an unlocked account marks the lock off and keeps the key for exits. */
  assert.match(store, /code === 'DELEGATE_UNLOCKED'\) set\(\{ status: get\(\)\.status \? \{ \.\.\.get\(\)\.status!, swapLocked: false \} : null \}\);/);
});

test("one tap is said beside the positions: «Renew» when the lock is off, «Turn on here» when another key is named — and only where the action can be taken", async () => {
  const { oneTapNote } = await import("./delegate-key.ts");
  const mine = { open: true, active: true, elsewhere: false, swapLocked: true };
  assert.equal(oneTapNote(mine, true), null, "one tap in full: nothing to say");
  assert.equal(oneTapNote({ ...mine, swapLocked: false }, true), "renew");
  assert.equal(oneTapNote({ ...mine, swapLocked: null }, true), null, "a lock that was not read is not said to be off");
  assert.equal(oneTapNote({ ...mine, active: false, elsewhere: true }, true), "elsewhere", "phoenix.trade's one-click, another browser, or this browser's key cleared");
  assert.equal(oneTapNote({ ...mine, active: false, elsewhere: true, swapLocked: false }, true), "elsewhere");
  assert.equal(oneTapNote({ ...mine, active: false }, true), null, "never turned on: the wallet signs, as the person expects");
  assert.equal(oneTapNote({ ...mine, swapLocked: false, open: false }, true), null, "one tap stopped: nothing to renew now");
  assert.equal(oneTapNote({ ...mine, swapLocked: false }, false), null, "a browser that makes no such keys");
  assert.equal(oneTapNote({ ...mine, swapLocked: false }, null), null);
  assert.equal(oneTapNote(null, true), null);
  /* Drawn under the positions and the orders, on a desk and a phone, with the one action each needs. */
  const under = sourceOf("FuturesUnder.tsx");
  assert.equal(under.match(/<OneTapLine \/>/g)?.length, 4, "positions and orders, table and cards");
  assert.match(under, /const note = oneTapNote\(status, supported\);/);
  assert.match(under, /note === 'renew' \? fw\.oneTapExits : fw\.oneTapAway/);
  assert.match(under, /note === 'renew' \? fw\.oneTapRelock : fw\.oneTapHere/);
  assert.match(under, /onClick=\{\(\) => void useDelegate\.getState\(\)\.enable\(connection\)\}/, "one signature: the key named here, the lock set");
  /* The open form keeps its own «Renew». */
  assert.match(sourceOf("FuturesTicket.tsx"), /const relock = needsLock\(status\) && status\.open && !moving && phase !== 'failed';/);
});

test("a row's exit goes through the one-press door, and a row in flight shows where it is instead of its buttons", () => {
  const under = sourceOf("FuturesUnder.tsx");
  assert.match(under, /cut: \(\) => connection && half && void act\(connection, \{ kind: 'close', symbol: row\.symbol \}, half, flightKey\)/);
  assert.match(under, /close: \(\) => connection && void act\(connection, \{ kind: 'close', symbol: row\.symbol \}, closeBody\(connection\.address, row\.symbol, slippageBps, v1\), flightKey\)/, "the tolerance is the ticket's own, never wider");
  assert.match(under, /void act\(connection, \{ kind: 'cancel', symbol: row\.symbol, leg: row\.leg \}, body, exitKey\.order\(row\.key\)\)/);
  assert.match(under, /flight === null && \(instant \|\| !BUSY\.has\(phase\)\)/, "a row in flight takes no press; with the key the ticket's own wait never holds an exit");
  assert.match(under, /if \(p\.flight\)\s+return \(\s+<span className=\{f\.dim\} role="status">\s+\{flightWord\(p\.flight, fw\)\}/);
  /* What adds risk has no one-press door: the ticket's open and the TP/SL form stay on the Review. */
  assert.doesNotMatch(sourceOf("FuturesTicket.tsx"), /\bact\(connection/);
  assert.match(under, /void review\(connection, \{ kind: 'protect', symbol: form\.symbol \}, body\)/);
  assert.match(under, /void review\(connection, \{ kind: 'cancelAll', symbol \}/, "«cancel all» is read first");
});

test("what a row says while its exit is on its way, and the table's one line of what it came to", async () => {
  const { exitKey, exitScope, flightWord, quickLine } = await import("./quick.ts");
  const { FUT } = await import("./words.ts");
  const fw = FUT.en;
  assert.equal(exitScope(exitKey.position("0:SOL")), "pos");
  assert.equal(exitScope(exitKey.order("0:SOL:101")), "ord");
  assert.notEqual(exitKey.position("0:SOL"), exitKey.order("0:SOL"));
  assert.equal(flightWord({ intent: { kind: "close", symbol: "SOL" }, stage: "building" }, fw), "Closing…");
  assert.equal(flightWord({ intent: { kind: "close", symbol: "SOL" }, stage: "sending" }, fw), "Closing…");
  assert.equal(flightWord({ intent: { kind: "close", symbol: "SOL" }, stage: "sent" }, fw), "Sent…");
  assert.equal(flightWord({ intent: { kind: "cancel", symbol: "SOL", leg: null }, stage: "building" }, fw), "Cancelling…");
  assert.equal(flightWord({ intent: { kind: "protect", symbol: "SOL" }, stage: "building" }, fw), "Setting…");
  const say = {
    words: { ...fw, closedSize: (size) => `Closed ${size}`, outFailed: "Didn’t go through", onlyFee: "Only the network fee spent", nothingFilled: "Nothing filled", outCancelled: "Cancelled", outSet: "TP/SL set", broken: "Nothing was sent. Try again." },
    refusal: (code) => `refused:${code}`,
    size: (units, symbol) => `${units} ${symbol}`,
    price: (usd) => `$${usd}`,
    money: (usd) => `${usd >= 0 ? "+" : "−"}$${Math.abs(usd)}`,
  };
  const base = { token: 1, key: "pos:0:SOL", intent: { kind: "close", symbol: "SOL" }, owner: "wallet", ok: true, review: { kind: "reduce", symbol: "SOL", sizeUnits: "4" }, landed: true, reading: false };
  const receipt = (outcome, fills = null) => ({ outcome, signature: "sig", reason: null, fills });
  assert.deepEqual(quickLine({ ...base, receipt: receipt("filled", { sizeUnits: 4, averageUsd: 149.9, feeUsd: 0.2, realizedPnlUsd: 10.8 }) }, say), { text: "Closed 4 SOL at $149.9 · +$10.8", tone: "ok", signature: "sig", settled: true });
  assert.equal(quickLine({ ...base, receipt: receipt("partial", { sizeUnits: 2, averageUsd: 149.9, feeUsd: 0.1, realizedPnlUsd: null }) }, say).text, "Closed 2 SOL at $149.9");
  assert.deepEqual(quickLine({ ...base, reading: true, receipt: receipt("pending") }, say), { text: "Confirmed — reading the fill…", tone: "ok", signature: "sig", settled: false }, "the chain's word first, the figures after");
  assert.equal(quickLine({ ...base, receipt: receipt("pending") }, say).text, fw.confirmedLate);
  assert.deepEqual(quickLine({ ...base, landed: false, receipt: receipt("pending") }, say), { text: fw.sentUnsure, tone: "warn", signature: "sig", settled: true });
  assert.equal(quickLine({ ...base, receipt: receipt("failed") }, say).tone, "error");
  assert.equal(quickLine({ ...base, receipt: receipt("cancelled") }, say).text, "Nothing filled", "a close that filled nothing is not «cancelled»");
  assert.equal(quickLine({ ...base, review: { kind: "cancel", symbol: "SOL", sizeUnits: "0" }, receipt: receipt("cancelled") }, say).text, "Cancelled");
  assert.equal(quickLine({ ...base, review: { kind: "protect", symbol: "SOL", sizeUnits: "0" }, receipt: receipt("set") }, say).text, "TP/SL set");
  const refused = { token: 1, key: "pos:0:SOL", intent: { kind: "close", symbol: "SOL" }, owner: "wallet", ok: false };
  assert.deepEqual(quickLine({ ...refused, code: "NOT_FILLABLE" }, say), { text: "refused:NOT_FILLABLE", tone: "error", signature: null, settled: true }, "the engine's refusal in a person's words");
  assert.equal(quickLine({ ...refused, code: "PRICE_MOVED" }, say).text, fw.priceMoved);
  assert.equal(quickLine({ ...refused, code: "LOST" }, say).text, fw.sentUnsure, "signed and no answer: nothing is sent again");
  assert.equal(quickLine({ ...refused, code: "BROKEN" }, say).text, "Nothing was sent. Try again.");
});

test("the Review says where the wallet's window may be once its approval has been awaited a while — and never for the key's own signature", () => {
  const ticket = sourceOf("FuturesTicket.tsx");
  assert.match(ticket, /const WALLET_HINT_MS = 8_000;/);
  assert.match(ticket, /const askingWallet = phase === 'wallet' && !delegated;/);
  assert.match(ticket, /setTimeout\(\(\) => setWalletLate\(true\), WALLET_HINT_MS\)/);
  assert.match(ticket, /\{walletLate && askingWallet \? \(\s+<p className=\{s\.note\} role="status">\s+\{fw\.walletWindow\}/);
});

test("the key's own signature takes milliseconds: a one-tap exit never waits on a person", async (t) => {
  const key = await makeDeviceKey(OWNER, memoryStore());
  const order = phoenixIx(key.address, DISCRIMINANTS.PLACE_MARKET_ORDER, [1, 2, 3]);
  const unsigned = paidBy(key.address, order);
  await signWire(unsigned, key);
  const rounds = 50;
  const from = performance.now();
  for (let round = 0; round < rounds; round += 1) assert.notEqual(await signWire(unsigned, key), null);
  const each = (performance.now() - from) / rounds;
  t.diagnostic(`the device key checks and signs an order's bytes in ${each.toFixed(2)} ms`);
  assert.ok(each < 100);
});

test("the collateral turning one tap on brings is named whenever it goes into the signature — off, after a failed try, beside another app's key, while it moves — and never brought unnamed", async () => {
  const { oneTapTopUp } = await import("./one-tap.ts");
  const off = { moving: false, action: null, active: false, topUp: 12_340_000n, topUpText: "$12.34", inFlight: null };
  /* Off, a failed try or another app's key: the same row, the same switch — the sum named and brought. */
  assert.deepEqual(oneTapTopUp(off), { amount: "$12.34", deposit: 12_340_000n });
  /* While the enable moves: the sum it was started with stays named; nothing more is brought. */
  assert.deepEqual(oneTapTopUp({ ...off, moving: true, action: "enable", inFlight: "$12.34" }), { amount: "$12.34", deposit: null });
  assert.deepEqual(oneTapTopUp({ ...off, moving: true, action: "enable", inFlight: null }), { amount: null, deposit: null }, "an enable that brings nothing");
  assert.deepEqual(oneTapTopUp({ ...off, moving: true, action: "stop" }), { amount: null, deposit: null });
  /* On: the switch turns it off — nothing is brought, nothing said. The account carries the order: nothing either. */
  assert.deepEqual(oneTapTopUp({ ...off, active: true }), { amount: null, deposit: null });
  assert.deepEqual(oneTapTopUp({ ...off, topUp: null }), { amount: null, deposit: null });
  assert.deepEqual(oneTapTopUp({ ...off, topUp: 0n }), { amount: null, deposit: null });
  assert.deepEqual(oneTapTopUp({ ...off, topUpText: null }), { amount: null, deposit: null }, "a sum that cannot be written is not brought");
  for (const moving of [false, true]) {
    for (const active of [false, true]) {
      for (const topUp of [null, 0n, 5n]) {
        const top = oneTapTopUp({ moving, action: moving ? "enable" : null, active, topUp, topUpText: topUp === null ? null : "$x", inFlight: moving ? "$x" : null });
        if (top.deposit !== null) assert.notEqual(top.amount, null, "never brought unnamed");
      }
    }
  }
  /* The row brings only that sum, and names it on its own line; the cost said is the one the transaction takes. */
  const ticket = readFileSync(new URL("./FuturesTicket.tsx", import.meta.url), "utf8");
  assert.match(ticket, /const top = oneTapTopUp\(\{ moving, action, active: status\.active, topUp, topUpText, inFlight \}\);/);
  assert.match(ticket, /const deposit = top\.deposit;[\s\S]{0,200}\.enable\(connection, deposit\)/);
  assert.doesNotMatch(ticket, /\.enable\(connection, topUp\)/, "never the ticket's sum straight into the signature");
  assert.match(ticket, /status\.enableLamports \+ \(top\.deposit !== null \? status\.depositRentLamports : 0\)/);
  assert.match(ticket, /\{toAccount \? <span className=\{f\.oneTapNote\}>\{toAccount\}<\/span> : null\}/);
  /* A refusal reads whole: its own line, wrapping, above the sum — never the row's one cut line. */
  assert.match(ticket, /const refused = !moving && phase === 'failed' \? text : null;/);
  assert.match(ticket, /<span className=\{f\.oneTapRefused\} role="status">\s+\{refused\}/);
  assert.match(ticket, /\{refused \? null : text\}/);
  const css = readFileSync(new URL("./futures.module.css", import.meta.url), "utf8");
  assert.match(css, /\.oneTapRefused \{[^}]*grid-column: 1 \/ 3;[^}]*line-height: 1\.3;/);
  assert.doesNotMatch(css.match(/\.oneTapRefused \{[^}]*\}/)[0], /white-space: nowrap|text-overflow/);
});
