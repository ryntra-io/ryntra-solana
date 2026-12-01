// Run from repo root: node --test terminal/futures/delegate.test.mjs
//
// This device's key for trades in one tap: made by WebCrypto so its secret cannot be exported, kept per
// wallet, and signing only bytes it pays for and alone signs — legacy or v1 — exactly as the engine laid them out.
import assert from "node:assert/strict";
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

test("a key named before the account's swap lock signs nothing — the wallet signs, and «Renew» sets the lock", async () => {
  const { keyTrades, needsLock } = await import("./delegate-key.ts");
  assert.equal(keyTrades({ open: true, active: true, swapLocked: true }), true);
  assert.equal(keyTrades({ open: true, active: true, swapLocked: false }), false, "the engine would refuse it: DELEGATE_UNLOCKED");
  assert.equal(keyTrades({ open: true, active: true, swapLocked: null }), true, "an engine before the lock says nothing of it; the engine still checks");
  assert.equal(keyTrades({ open: false, active: true, swapLocked: true }), false, "one tap stopped");
  assert.equal(keyTrades({ open: true, active: false, swapLocked: true }), false, "another key named");
  assert.equal(keyTrades(null), false);
  assert.equal(needsLock({ open: true, active: true, swapLocked: false }), true);
  assert.equal(needsLock({ open: true, active: true, swapLocked: true }), false);
  assert.equal(needsLock({ open: true, active: false, swapLocked: false }), false, "not ours: the switch turns it on, lock first");
});
