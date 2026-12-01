import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { RING_SOL } from "../network.ts";
import { base58 } from "../relay-tx.ts";
import { decodeInvoice, encodeInvoice } from "./code.ts";
import { checkMark, decideMark, encodeMark, findMarked, isPaymentMark, markMessage, markPayload, markedFragment, readMark, splitPayHash } from "./mark.ts";
import { PRIVATE_INVOICE_COINS, makeInvoice } from "./model.ts";
import { inboundOf, settle } from "./status.ts";

/* The invoice's mark: «paid» stands on the payer's signed word that one transaction paid one invoice, held
   to the recipient's own private history and to the transaction's payer on chain — never on the sum alone. */

const REPO = fileURLToPath(new URL("../../..", import.meta.url));
const code = (path) => readFileSync(join(REPO, path), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");

const TO = "4EotVUjoPNgsBtTd82vAZMiey6Uw9uQgX4fVgkgxzFmS";
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const SOL = PRIVATE_INVOICE_COINS[0];
const SUM = 500_000_000n;

/** A wallet for the test: an Ed25519 key of Node's own WebCrypto, its address, and its signature of a text. */
async function wallet() {
  const keys = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const address = base58(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)));
  const sign = async (text) => new Uint8Array(await crypto.subtle.sign("Ed25519", keys.privateKey, new TextEncoder().encode(text)));
  return { address, sign };
}

/** A transaction signature as the chain writes one: 64 bytes in base58. */
const txSig = (seed) => base58(Uint8Array.from({ length: 64 }, (_, i) => (seed * 31 + i * 7 + 1) & 0xff));

const invoiceOf = (id, at = NOW) => ({ ...makeInvoice({ to: TO, mint: SOL.mint, typed: "0.5", forWhat: "Logo", expiry: "7d" }, at, new Uint8Array(8)), id });
const keptOf = (id, at = NOW, paid = null) => ({ invoice: invoiceOf(id, at), sinceSlot: 200n, paid });
const record = (signature, slot, amount, over = {}) => ({ id: { signature, slot, index: 0n }, kind: "privateTransfer", direction: "inbound", status: "confirmed", asset: RING_SOL, amount, ...over });

async function signedMark(by, fields) {
  const mark = { v: 1, net: "devnet", id: "aaaaaaaaaaaaaaaa", tx: txSig(1), payer: by.address, ...fields };
  return { mark, text: encodeMark(mark, await by.sign(markMessage(mark))) };
}

test("the mark is the invoice's id, the paying transaction and the payer — signed as a message, never a transaction", async () => {
  const payer = await wallet();
  const { mark, text } = await signedMark(payer);
  assert.equal(markMessage(mark), `Ryntra payment\n${markPayload(mark)}`, "the wallet signs a text that says what it is");
  assert.match(text, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/);
  assert.ok(!text.includes(payer.address), "the fields ride encoded");
  assert.deepEqual(readMark(text), mark);
  assert.deepEqual(await checkMark(text), { state: "signed", mark });
  assert.ok(isPaymentMark(mark));
  for (const bad of [{ ...mark, v: 2 }, { ...mark, net: "testnet" }, { ...mark, id: "xyz" }, { ...mark, tx: "short" }, { ...mark, payer: "0OIl" }, { ...mark, extra: 1 }, null, [mark]]) {
    assert.equal(isPaymentMark(bad), false, JSON.stringify(bad));
  }
  // No browser check of Ed25519: the mark is read, and seals nothing.
  assert.deepEqual(await checkMark(text, undefined), await checkMark(text), "Node's own subtle is the default");
  const noSubtle = await checkMark(text, null ?? { importKey: async () => { throw new Error("no Ed25519"); } });
  assert.equal(noSubtle.state, "unchecked");
});

test("a forged, cut or re-signed mark is refused before anything else is asked", async () => {
  const payer = await wallet();
  const other = await wallet();
  const { mark, text } = await signedMark(payer);
  const [payload, signature] = text.split(".");
  // Signed by another wallet than the one the mark names.
  const foreign = encodeMark(mark, await other.sign(markMessage(mark)));
  assert.deepEqual(await checkMark(foreign), { state: "broken" }, "another wallet's signature");
  // The payer's signature under another invoice's id, another transaction, another network.
  for (const change of [{ id: "bbbbbbbbbbbbbbbb" }, { tx: txSig(2) }, { net: "mainnet" }, { payer: other.address }]) {
    const moved = `${markPayload({ ...mark, ...change })}.${signature}`;
    assert.deepEqual(await checkMark(moved), { state: "broken" }, JSON.stringify(change));
  }
  // Cut, changed, unsigned, not a mark at all.
  assert.deepEqual(await checkMark(text.slice(0, -3)), { state: "broken" }, "a cut signature");
  assert.deepEqual(await checkMark(payload), { state: "broken" }, "no signature");
  assert.deepEqual(await checkMark(`${payload.slice(0, -2)}.${signature}`), { state: "broken" }, "a cut payload");
  assert.deepEqual(await checkMark(""), { state: "broken" });
  // The same fields written another way are not the bytes the page writes: refused, signed or not.
  const loose = Buffer.from(JSON.stringify({ payer: mark.payer, v: 1, net: mark.net, id: mark.id, tx: mark.tx })).toString("base64url");
  const looseSigned = `${loose}.${Buffer.from(await payer.sign(`Ryntra payment\n${loose}`)).toString("base64url")}`;
  assert.deepEqual(await checkMark(looseSigned), { state: "broken" }, "one way of writing a mark");
  // A signature of the bare payload — without the words that say what it is — is not a mark's.
  const bare = `${payload}.${Buffer.from(await payer.sign(payload)).toString("base64url")}`;
  assert.deepEqual(await checkMark(bare), { state: "broken" });
});

test("the mark rides after the invoice in the fragment; a link without one reads as it always did", async () => {
  const payer = await wallet();
  const { text } = await signedMark(payer);
  const fragment = await encodeInvoice(invoiceOf("aaaaaaaaaaaaaaaa"));
  const whole = `#${markedFragment(fragment, text)}`;
  assert.equal(whole, `#${fragment}&m=${text}`);
  assert.deepEqual(splitPayHash(whole), { invoice: fragment, mark: text });
  assert.equal((await decodeInvoice(splitPayHash(whole).invoice)).id, "aaaaaaaaaaaaaaaa");
  // An older link — the invoice alone — comes back whole, with no mark.
  assert.deepEqual(splitPayHash(`#${fragment}`), { invoice: fragment, mark: null });
  assert.deepEqual(splitPayHash(fragment), { invoice: fragment, mark: null });
  assert.equal((await decodeInvoice(splitPayHash(`#${fragment}`).invoice)).id, "aaaaaaaaaaaaaaaa");
  // Two marks in one link are no mark; a claim link is not an invoice.
  assert.equal(splitPayHash(`#${fragment}&m=${text}&m=${text}`).mark, null);
  assert.equal(await decodeInvoice(splitPayHash("#k=abc").invoice), null);
  assert.equal(await decodeInvoice(splitPayHash("").invoice), null);
});

test("two clients, one sum, one payment: the mark pays exactly the invoice it names — the sum alone pays neither", async () => {
  const alice = await wallet();
  const a = keptOf("aaaaaaaaaaaaaaaa", NOW); // Alice's invoice, the older one
  const b = keptOf("bbbbbbbbbbbbbbbb", NOW + 1); // Bob's, of the same sum
  const paidB = txSig(7);
  const inbound = inboundOf([record(paidB, 230n, SUM)]);
  // By the sum alone the payment would stand under the OLDER invoice — Alice's. It is «came», not «paid».
  const bySum = settle([a, b], inbound, NOW);
  assert.deepEqual([bySum.get(a.invoice.id).state, bySum.get(b.invoice.id).state], ["came", "waiting"]);
  // Bob paid it, and brings his mark: Bob's invoice is paid by that transaction — not Alice's.
  const bob = await wallet();
  const { text } = await signedMark(bob, { id: b.invoice.id, tx: paidB });
  const check = await checkMark(text);
  const input = { check, net: "devnet", invoiceId: b.invoice.id, kept: [a, b], inbound };
  const decided = decideMark({ ...input, chainPayer: bob.address });
  assert.deepEqual(decided, { ok: true, id: b.invoice.id, paid: { signature: paidB, slot: 230n, key: `${paidB}#0`, by: "mark", payer: bob.address } });
  const after = settle([a, { ...b, paid: decided.paid }], inbound, NOW);
  assert.equal(after.get(b.invoice.id).state, "paid", "the invoice whose mark was brought");
  assert.equal(after.get(a.invoice.id).state, "waiting", "the other one of the same sum is not paid — and no longer shows that payment");
  // Alice cannot claim the same payment afterwards with a mark of her own: another invoice took it.
  const hers = await signedMark(alice, { id: a.invoice.id, tx: paidB });
  const second = decideMark({ check: await checkMark(hers.text), net: "devnet", invoiceId: a.invoice.id, kept: [a, { ...b, paid: decided.paid }], inbound, chainPayer: alice.address });
  assert.deepEqual(second, { ok: false, why: "taken" });
});

test("a mark signed by a wallet that did not pay the transaction marks nothing", async () => {
  const bob = await wallet(); // paid
  const mallory = await wallet(); // did not
  const a = keptOf("aaaaaaaaaaaaaaaa");
  const m = keptOf("cccccccccccccccc", NOW + 2); // Mallory's own invoice of the same sum
  const paid = txSig(9);
  const inbound = inboundOf([record(paid, 230n, SUM)]);
  // Mallory signs — validly, with their own wallet — that Bob's transaction paid Mallory's invoice.
  const forged = await signedMark(mallory, { id: m.invoice.id, tx: paid });
  const check = await checkMark(forged.text);
  assert.equal(check.state, "signed", "the signature itself is good: it is the payer that is not");
  const input = { check, net: "devnet", invoiceId: m.invoice.id, kept: [a, m], inbound };
  assert.equal(findMarked(input).ok, true, "everything but the chain agrees");
  assert.deepEqual(decideMark({ ...input, chainPayer: bob.address }), { ok: false, why: "payer" }, "the chain says who paid");
  // The paying transaction could not be read: nothing is sealed on the mark's word.
  assert.deepEqual(decideMark({ ...input, chainPayer: null }), { ok: false, why: "unread" });
  // Naming Bob as the payer needs Bob's signature.
  const named = { v: 1, net: "devnet", id: m.invoice.id, tx: paid, payer: bob.address };
  const lied = encodeMark(named, await mallory.sign(markMessage(named)));
  assert.deepEqual(decideMark({ ...input, check: await checkMark(lied), chainPayer: bob.address }), { ok: false, why: "broken" });
});

test("a mark is held to the kept invoice, the network, the history and the sum — each refusal by its own name", async () => {
  const bob = await wallet();
  const a = keptOf("aaaaaaaaaaaaaaaa");
  const paid = txSig(3);
  const inbound = inboundOf([record(paid, 230n, SUM)]);
  const { text } = await signedMark(bob, { tx: paid });
  const check = await checkMark(text);
  const base = { check, net: "devnet", invoiceId: a.invoice.id, kept: [a], inbound, chainPayer: bob.address };
  assert.equal(decideMark(base).ok, true, "the whole of it agrees");
  assert.deepEqual(decideMark({ ...base, check: { state: "broken" } }), { ok: false, why: "broken" });
  assert.deepEqual(decideMark({ ...base, check: { state: "unchecked", mark: check.mark } }), { ok: false, why: "unchecked" }, "a browser that cannot check seals nothing");
  assert.deepEqual(decideMark({ ...base, net: "mainnet" }), { ok: false, why: "network" }, "a mark of another network");
  assert.deepEqual(decideMark({ ...base, invoiceId: "bbbbbbbbbbbbbbbb" }), { ok: false, why: "other" }, "a mark under another invoice's link");
  assert.deepEqual(decideMark({ ...base, kept: [] }), { ok: false, why: "notMine" }, "not an invoice this wallet keeps");
  assert.deepEqual(decideMark({ ...base, kept: [{ ...a, paid: { signature: "old", slot: 1n, key: "old#0" } }] }), { ok: false, why: "already" });
  assert.deepEqual(decideMark({ ...base, inbound: [] }), { ok: false, why: "noPayment" }, "the history does not hold the payment (yet)");
  assert.deepEqual(decideMark({ ...base, inbound: inboundOf([record(paid, 230n, SUM - 1n)]) }), { ok: false, why: "noPayment" }, "not the invoice's sum");
  assert.deepEqual(decideMark({ ...base, inbound: inboundOf([record(paid, 230n, SUM, { asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" })]) }), { ok: false, why: "noPayment" }, "not its coin");
  assert.deepEqual(decideMark({ ...base, inbound: inboundOf([record(paid, 199n, SUM)]) }), { ok: false, why: "noPayment" }, "a payment from before the invoice");
  assert.deepEqual(decideMark({ ...base, inbound: inboundOf([record(txSig(4), 230n, SUM)]) }), { ok: false, why: "noPayment" }, "another transaction of the same sum is not the one named");
  // A payment from the wallet is a deposit made out to the recipient: the mark names it the same way.
  assert.equal(decideMark({ ...base, inbound: inboundOf([record(paid, 230n, SUM, { kind: "deposit" })]) }).ok, true);
});

test("«paid» is sealed only after the whole decision; the chain is read once, through the relay; no bytes of a payment change", () => {
  const hook = code("lib/privacy/invoices/usePrivateInvoices.ts");
  assert.match(hook, /const check = await checkMark\(markText\);/);
  assert.match(hook, /const chainPayer = await payerOf\(ctx, found\.mark\.tx\)\.catch\(\(\) => null\);/, "a failed read is no payer");
  assert.ok(hook.indexOf("findMarked(input)") < hook.indexOf("payerOf(ctx"), "the chain is asked only for a mark that fits the history");
  const chain = code("lib/privacy/invoices/chain.client.ts");
  assert.match(chain, /getTransaction\(signature, \{ encoding: 'base64', maxSupportedTransactionVersion: 1, commitment: 'confirmed' \}\)\.send\(\)/);
  assert.match(chain, /return feePayerOf\(bytes\);/);
  // The mark is a signed message beside the payment: nothing is added to a transaction, nothing is sent.
  const mark = code("lib/privacy/invoices/mark.ts");
  assert.doesNotMatch(mark, /sendTransaction|buildDepositTransaction|buildTransferTransaction|\bfetch\(|localStorage|sessionStorage/);
  const page = code("terminal/money/private/PayScreen.tsx");
  assert.match(page, /const signed = await signMessageWithWallet\(connection\.wallet, connection\.address, message\);/, "a message, never a transaction");
  assert.match(page, /if \(!signedAsIs\(message, signed\.signedMessage\) \|\| signed\.signature\.length !== 64\) return setConfirmSaid\('cannot'\);/, "a wallet's envelope of the text gives no link");
  assert.match(page, /if \(!connection \|\| connection\.address !== paidHere\.payer\) return;/, "only the wallet that paid signs");
  assert.match(page, /const checks = invoice !== null && markText !== null && payer === invoice\.to;/, "only the recipient's wallet checks a mark");
  assert.match(page, /else if \(view === 'pay' && markText\) action = /, "a confirmation opened by anyone else offers no second payment");
  assert.doesNotMatch(page, /\bfetch\(/);
});
