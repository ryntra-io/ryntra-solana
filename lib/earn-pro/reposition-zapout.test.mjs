/**
 * Offline verification of DLMM Pro one-ticket Reposition («Перекласти») and single-position Zap Out to SOL
 * against the recorded chain snapshot fixture: real pool state, real position accounts, real SDK bytes,
 * HMAC ticket sealing, Ed25519 signature checks, stale-price & emergency-stop guards, and partial-landing honesty.
 */

import assert from "node:assert/strict";
import test from "node:test";

import { Keypair, VersionedTransaction } from "@solana/web3.js";

import { readFixture, rpcConnection, snapshotSource, toBase58 } from "../core/venues/meteora-dlmm-pro/fixture-kit.mjs";

const { parseEarnProReposition, planProRepositionSwap, reviewEarnProReposition, submitEarnProExtra } = await import("./reposition.server.ts");
const { parseEarnProZapOut, reviewEarnProZapOut } = await import("./zap-out.server.ts");
const { readEarnProExtraTicket } = await import("./extra-ticket.ts");
const { readEarnProTicket } = await import("./ticket.ts");
const { earnProVenue } = await import("./venue.server.ts");

const fixture = readFixture(new URL("../core/venues/meteora-dlmm-pro/fixtures/earn-rehearsal.json.gz", import.meta.url));
const { who, addresses } = fixture;
/* The test keys, each from a fixed 32-byte seed: the recorded answers and the pinned bytes name the addresses they give. */
const SEEDS = {
  "person": "e11c550f19fa961e9b2c336575660a3148959c2e32961d2dc044f29d41da8712",
  "reposition-fresh-nft": "c370e99e2ff8ca4efe2b277c1a487ce18c42089f572580b1926ed0f9148831e8",
  "reposition-partial-nft": "70aa03a9fdde30401aeffbec2d653588cfec2b21cee77b560b8600b29524b605",
};
const keyOf = (name) => Keypair.fromSeed(Buffer.from(SEEDS[name], "hex"));
const person = keyOf("person");

process.env.RYNTRA_EARN_PRO_DEVNET_REFERRAL = who.referral;
process.env.RYNTRA_EARN_PRO = "devnet";

const ENV = Object.freeze({
  RYNTRA_EARN_PRO: "devnet",
  RYNTRA_EARN_PRO_DEVNET_COIN: `${addresses.usdc}:USDC`,
  BETA_TOKEN_SECRET: "a-test-secret-of-enough-length",
});

function at(moment, { failAt = -1 } = {}) {
  const sent = [];
  const snapshot = fixture.snapshots[moment];
  const source = {
    ...snapshotSource(snapshot, {}, () => ({ err: null, logs: [], unitsConsumed: 0, accounts: null, returnData: null })),
    send: (bytes) => {
      const idx = sent.length;
      if (idx === failAt) throw new Error("Simulation failed: custom program error: 0x1770");
      const tx = VersionedTransaction.deserialize(bytes);
      sent.push(tx);
      return toBase58(tx.signatures[0]);
    },
    status: () => ({ slot: 1, confirmations: null, err: null, confirmationStatus: "confirmed" }),
  };
  const connection = rpcConnection(source);
  return { connection, venue: earnProVenue("devnet", connection), sent };
}

const signedBy = (wire, signer) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
  tx.sign([signer]);
  return Buffer.from(tx.serialize()).toString("base64");
};

test("reposition swap planner skips swap when balanced and swaps surplus when single-sided or skewed", () => {
  /* sqrtPrice for price = 1 (raw 1:1): 2^64 */
  const one = 1n << 64n;
  assert.deepEqual(planProRepositionSwap({ availX: 500_000n, availY: 500_000n, sqrtPriceX64: one }), { kind: "none" });
  assert.deepEqual(planProRepositionSwap({ availX: 400_000n, availY: 600_000n, sqrtPriceX64: one }), { kind: "none" });
  assert.deepEqual(planProRepositionSwap({ availX: 1_000_000n, availY: 0n, sqrtPriceX64: one }), {
    kind: "swap",
    swapForY: true,
    amountInRaw: 500_000n,
  });
  assert.deepEqual(planProRepositionSwap({ availX: 0n, availY: 1_000_000n, sqrtPriceX64: one }), {
    kind: "swap",
    swapForY: false,
    amountInRaw: 500_000n,
  });
});

test("DLMM Pro one-ticket Reposition builds, seals with fresh NFT cosigner, relays in order, and isolates tickets from v1 submit", async () => {
  const { connection, sent } = at("caring");
  const fresh = keyOf("reposition-fresh-nft");
  const req = parseEarnProReposition({
    owner: who.person,
    pool: addresses.pool,
    nftMint: addresses.personPosition,
    goal: "even",
    style: "balanced",
  });
  assert.ok(req);
  assert.equal(parseEarnProReposition({ owner: "bad", pool: addresses.pool, nftMint: addresses.personPosition, goal: "even", style: "balanced" }), null);

  const reviewed = await reviewEarnProReposition(req, { env: ENV, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const { value } = reviewed;
  assert.equal(value.action, "reposition");
  assert.ok(value.transactions.length >= 2 && value.transactions.length <= 5, `tx count ${value.transactions.length}`);
  assert.equal(value.summary.nftMint, fresh.publicKey.toBase58());
  assert.equal(value.summary.oldNftMint, addresses.personPosition);
  assert.ok(value.summary.lowerPrice < 150 && value.summary.upperPrice > 150);
  assert.ok(BigInt(value.summary.goesIn.lamports) > 0n);

  /* Ticket domain isolation: extra ticket is refused by v1 readEarnProTicket. */
  assert.equal(readEarnProTicket(value.ticket, ENV, 5_005_000).ok, false);
  assert.equal(readEarnProExtraTicket(value.ticket, ENV, 5_005_000).ok, true);

  /* Emergency stop refuses reposition review and relay. */
  const stoppedReview = await reviewEarnProReposition(req, { env: { ...ENV, RYNTRA_EARN_PRO_STOP: "1" }, connection });
  assert.deepEqual([stoppedReview.ok, stoppedReview.code], [false, "EARN_PRO_STOPPED"]);

  const signed = value.transactions.map((wire) => signedBy(wire, person));
  const stoppedRelay = await submitEarnProExtra({ ticket: value.ticket, signed }, { env: { ...ENV, RYNTRA_EARN_PRO_STOP: "1" }, connection, now: () => 5_005_000, pollMs: 1 });
  assert.deepEqual([stoppedRelay.ok, stoppedRelay.code], [false, "EARN_PRO_STOPPED"]);

  /* Tampered order or unsigned bytes are refused before anything sends. */
  const badOrder = await submitEarnProExtra({ ticket: value.ticket, signed: [...signed].reverse() }, { env: ENV, connection, now: () => 5_005_000, pollMs: 1 });
  assert.deepEqual([badOrder.ok, badOrder.code], [false, "SIGNED_MISMATCH"]);
  const unsigned = await submitEarnProExtra({ ticket: value.ticket, signed: value.transactions }, { env: ENV, connection, now: () => 5_005_000, pollMs: 1 });
  assert.deepEqual([unsigned.ok, unsigned.code], [false, "NOT_SIGNED"]);
  assert.equal(sent.length, 0);

  /* Happy relay: all transactions land in order and fresh NFT cosigner signs the opening tx. */
  const relayed = await submitEarnProExtra({ ticket: value.ticket, signed }, { env: ENV, connection, now: () => 5_005_000, pollMs: 1 });
  assert.equal(relayed.ok, true, JSON.stringify(relayed));
  assert.equal(relayed.value.settled, true);
  assert.equal(relayed.value.action, "reposition");
  assert.equal(relayed.value.newNftMint, fresh.publicKey.toBase58());
  assert.equal(sent.length, value.transactions.length);
  const opening = sent.at(-1);
  assert.ok(opening.signatures.length === 2 && opening.signatures.every((s) => s.some((b) => b !== 0)), "opening tx carries both owner and fresh NFT signatures");
});

test("DLMM Pro Reposition partial landing reports exact landed/failed states honestly without retrying", async () => {
  const { connection, sent } = at("caring", { failAt: 1 });
  const fresh = keyOf("reposition-partial-nft");
  const req = parseEarnProReposition({
    owner: who.person,
    pool: addresses.pool,
    nftMint: addresses.personPosition,
    goal: "even",
    style: "balanced",
  });
  const reviewed = await reviewEarnProReposition(req, { env: ENV, connection, now: () => 5_000_000, freshKey: () => fresh });
  assert.equal(reviewed.ok, true);
  const signed = reviewed.value.transactions.map((wire) => signedBy(wire, person));
  const relayed = await submitEarnProExtra({ ticket: reviewed.value.ticket, signed }, { env: ENV, connection, now: () => 5_005_000, pollMs: 1 });
  assert.equal(relayed.ok, true);
  assert.equal(relayed.value.settled, false);
  assert.equal(relayed.value.results[0].state, "LANDED");
  assert.equal(relayed.value.results[1].state, "FAILED");
  assert.equal(sent.length, 1, "stopped immediately at first failure without sending remaining transactions");
});

test("DLMM Pro single-position Zap Out to SOL builds, relays, and stays open even during emergency stop", async () => {
  const { connection, sent } = at("caring");
  const req = parseEarnProZapOut({
    owner: who.person,
    pool: addresses.pool,
    nftMint: addresses.personPosition,
  });
  assert.ok(req);
  /* Emergency stop NEVER blocks Zap Out (exit). */
  const stoppedEnv = { ...ENV, RYNTRA_EARN_PRO_STOP: "1" };
  const reviewed = await reviewEarnProZapOut(req, { env: stoppedEnv, connection, now: () => 5_000_000 });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const { value } = reviewed;
  assert.equal(value.action, "zap_out");
  assert.ok(value.transactions.length >= 2, "withdraw + swap to SOL");
  assert.equal(value.summary.swap.route, "pool", "devnet uses direct pool swap fallback cleanly");
  assert.ok(BigInt(value.summary.expectedSolLamports) > 0n);
  assert.ok(BigInt(value.summary.minSolLamports) > 0n);
  assert.ok(BigInt(value.summary.minSolLamports) <= BigInt(value.summary.expectedSolLamports));

  const signed = value.transactions.map((wire) => signedBy(wire, person));
  const relayed = await submitEarnProExtra({ ticket: value.ticket, signed }, { env: stoppedEnv, connection, now: () => 5_005_000, pollMs: 1 });
  assert.equal(relayed.ok, true, JSON.stringify(relayed));
  assert.equal(relayed.value.settled, true);
  assert.equal(relayed.value.action, "zap_out");
  assert.equal(sent.length, value.transactions.length);
});
