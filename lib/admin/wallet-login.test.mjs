/*
 * The admin's door is the operator's wallet. These are the ways a signed
 * sign-in transaction must be refused, and the one way it opens.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction } from "@solana/web3.js";

import { ADMIN_WALLET_LOGIN_TTL_MS, adminLoginMemo, buildAdminLoginTransaction, parseAdminLoginMemo, verifyAdminLoginTransaction } from "./wallet-login.ts";

const NOW = Date.UTC(2026, 11, 7, 16, 0, 0);
const DOMAIN = "ryntra.io";
const NONCE = "AbCdEfGhIjKl0123456789Mn";
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";

function signed(keypair, { memo = adminLoginMemo({ domain: DOMAIN, nonce: NONCE, expiresAt: NOW + ADMIN_WALLET_LOGIN_TTL_MS }), extra = [] } = {}) {
  const unsigned = buildAdminLoginTransaction({ address: keypair.publicKey.toBase58(), memo, blockhash: BLOCKHASH });
  const tx = Transaction.from(Buffer.from(unsigned, "base64"));
  for (const ix of extra) tx.add(ix);
  tx.sign(keypair);
  return Buffer.from(tx.serialize()).toString("base64");
}

const verify = (wire, address, now = NOW, domain = DOMAIN) => verifyAdminLoginTransaction({ signedWireBase64: wire, expected: { address, domain }, now });

test("the memo reads back what was issued", () => {
  const memo = adminLoginMemo({ domain: DOMAIN, nonce: NONCE, expiresAt: NOW });
  assert.deepEqual(parseAdminLoginMemo(memo), { domain: DOMAIN, nonce: NONCE, expiresAt: NOW });
  assert.match(memo, /^[\x20-\x7e]+$/, "ASCII only, so the Ledger shows it as it is");
  assert.equal(parseAdminLoginMemo(`${memo} and more`), null);
});

test("the operator's own signature over the issued memo opens", async () => {
  const key = Keypair.generate();
  const result = await verify(signed(key), key.publicKey.toBase58());
  assert.deepEqual(result, { ok: true, address: key.publicKey.toBase58(), nonce: NONCE, expiresAt: NOW + ADMIN_WALLET_LOGIN_TTL_MS });
});

test("a compute-budget instruction a wallet adds is tolerated", async () => {
  const key = Keypair.generate();
  const result = await verify(signed(key, { extra: [ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 })] }), key.publicKey.toBase58());
  assert.equal(result.ok, true);
});

test("anything that could move value is refused", async () => {
  const key = Keypair.generate();
  const transfer = SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 });
  assert.deepEqual(await verify(signed(key, { extra: [transfer] }), key.publicKey.toBase58()), { ok: false, reason: "shape" });
});

test("another address, another site, an old or far expiry are refused", async () => {
  const key = Keypair.generate();
  const wire = signed(key);
  assert.deepEqual(await verify(wire, Keypair.generate().publicKey.toBase58()), { ok: false, reason: "payer" });
  assert.deepEqual(await verify(wire, key.publicKey.toBase58(), NOW, "evil.example"), { ok: false, reason: "domain" });
  assert.deepEqual(await verify(wire, key.publicKey.toBase58(), NOW + ADMIN_WALLET_LOGIN_TTL_MS + 1), { ok: false, reason: "expired" });
  const far = signed(key, { memo: adminLoginMemo({ domain: DOMAIN, nonce: NONCE, expiresAt: NOW + 24 * 3600_000 }) });
  assert.deepEqual(await verify(far, key.publicKey.toBase58()), { ok: false, reason: "expired" });
});

test("a memo that is not ours, or bytes changed after signing, are refused", async () => {
  const key = Keypair.generate();
  assert.deepEqual(await verify(signed(key, { memo: "hello" }), key.publicKey.toBase58()), { ok: false, reason: "memo" });
  const bytes = Buffer.from(signed(key), "base64");
  bytes[bytes.length - 3] ^= 0x01;
  const result = await verify(bytes.toString("base64"), key.publicKey.toBase58());
  assert.equal(result.ok, false);
  assert.deepEqual(await verify("not a transaction", key.publicKey.toBase58()), { ok: false, reason: "unparseable" });
});

test("an unsigned transaction proves nothing", async () => {
  const key = Keypair.generate();
  const unsigned = buildAdminLoginTransaction({ address: key.publicKey.toBase58(), memo: adminLoginMemo({ domain: DOMAIN, nonce: NONCE, expiresAt: NOW + 60_000 }), blockhash: BLOCKHASH });
  assert.deepEqual(await verify(unsigned, key.publicKey.toBase58()), { ok: false, reason: "signature" });
});
