// Run from repo root: node --test lib/predictions/sentinel/round.test.mjs
//
// The sentinel's whole round against a network stand-in: the program's vaults, their creations, the judge's history,
// the mainnet simulation and the send — and a real judge key signing under its bounds. What it shows: a launch rent goes
// back to a person exactly once, whatever the network says about a return already made.
import assert from "node:assert/strict";
import { createPrivateKey, sign as edSign } from "node:crypto";
import test from "node:test";

import { Keypair, PublicKey, SystemProgram, VersionedTransaction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { createMemoryGuardStore } from "../../guard/store.ts";
import { budgetFor, seal } from "../pm-amm/build.ts";
import { PM_AMM_PROGRAM_ID, SYSTEM_PROGRAM_ID, USDC_MINT } from "../pm-amm/constants.ts";
import { memoIx } from "../pm-amm/ix.ts";
import { BET_VAULT_DISCRIMINATOR, BET_VAULT_SIZE, LAUNCH_PREPAY_LAMPORTS } from "../pm-amm/bet/constants.ts";
import { initializeBetVaultIx } from "../pm-amm/bet/ix.ts";
import { betVaultAddress, vaultCollateralAddress } from "../pm-amm/bet/vault.ts";
import { pariMemo, priceRule, ruleName } from "../rule/rule.ts";
import { ruleHash } from "../rule/hash.ts";
import { rentMemo } from "../judge/memo.ts";
import { liveChainFacts } from "../signer/chain.server.ts";
import { PARI_SENTINEL, readRentMarkers, storeLedger } from "../signer/journal.server.ts";
import { pariSigner } from "../signer/signer.server.ts";
import { panelBuild, panelSend } from "./panel.server.ts";
import { holdUntil, readWorld, reconcileRents, RENT_HOLD_SECONDS, RENT_LAPSE_SECONDS, sentinelRound, takeTurn } from "./run.server.ts";

const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const base58 = (bytes) => getBase58Decoder().decode(bytes);
const judge = Keypair.generate();
const J = judge.publicKey.toBase58();
const RENT = BigInt(LAUNCH_PREPAY_LAMPORTS);
const T0 = Math.floor(Date.now() / 1000);
const at = Math.floor((T0 + 3 * 3600) / 60) * 60;
const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.0", at });

const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
function keySigner(keypair) {
  const key = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64u(keypair.secretKey.subarray(0, 32)), x: b64u(keypair.publicKey.toBytes()) }, format: "jwk" });
  return { mode: "kms", keyRef: null, sign: async (message) => Uint8Array.from(edSign(null, Buffer.from(message), key)) };
}

/* ------------------------------------------------------------------ three persons' paris that never started */

let nextId = 900n;
function pari(rent = true) {
  const person = Keypair.generate().publicKey.toBase58();
  const vaultId = (nextId += 1n);
  const address = betVaultAddress(vaultId);
  const state = {
    address, authority: person, resolver: J, vaultId, collateralMint: USDC_MINT, name: ruleName(rule),
    commitEndTs: T0 - 600, marketEndTs: at - 180, yesTotal: 1_000_000n, noTotal: 0n, commitCount: 1, minTotal: 2_000_000n, lpBps: 5000, voidGraceSecs: 7200,
  };
  const args = { vaultId, name: state.name, commitSeconds: 3600, marketSeconds: 7200, minTotal: state.minTotal, lpBps: 5000, resolver: J, allowlist: [], voidGraceSeconds: 7200 };
  const made = VersionedTransaction.deserialize(
    seal(person, BLOCKHASH, budgetFor(200_000), [
      initializeBetVaultIx({ authority: person, betVault: address, collateralMint: USDC_MINT, vaultCollateral: vaultCollateralAddress(address, USDC_MINT) }, args),
      memoIx(pariMemo(ruleHash(rule))),
      ...(rent ? [SystemProgram.transfer({ fromPubkey: new PublicKey(person), toPubkey: judge.publicKey, lamports: Number(RENT) })] : []),
    ]),
  ).message;
  return { state, person, made };
}

function encodeVault(v) {
  const d = Buffer.alloc(BET_VAULT_SIZE);
  Buffer.from(BET_VAULT_DISCRIMINATOR).copy(d, 0);
  new PublicKey(v.authority).toBuffer().copy(d, 8);
  new PublicKey(v.resolver).toBuffer().copy(d, 40);
  d.writeBigUInt64LE(v.vaultId, 72);
  new PublicKey(v.collateralMint).toBuffer().copy(d, 80);
  Buffer.from(v.name).copy(d, 112);
  d.writeBigInt64LE(BigInt(v.commitEndTs), 176);
  d.writeBigInt64LE(BigInt(v.marketEndTs), 184);
  d.writeBigUInt64LE(v.yesTotal, 192);
  d.writeBigUInt64LE(v.noTotal, 200);
  d.writeUInt32LE(v.commitCount, 208);
  d.writeBigUInt64LE(v.minTotal, 212);
  d.writeUInt16LE(v.lpBps, 220);
  d.writeUInt16LE(v.lpBps, 222);
  d.writeBigInt64LE(BigInt(v.voidGraceSecs), 543);
  d[552] = 255;
  return d;
}

const A = pari();
const B = pari();
const C = pari();
const PARIS = [A, B, C];

/**
 * The network: the program's vaults, their creations, the judge's history (`history`, each row's transaction in `txs`;
 * `flood` — a history of a thousand strangers' rows a page, without end), a simulation and a send.
 */
function network(paris = PARIS) {
  const sent = [];
  const history = [];
  const txs = new Map();
  const reads = [];
  const owner = new PublicKey(PM_AMM_PROGRAM_ID);
  const byAddress = new Map(paris.map((p) => [p.state.address, p]));
  const state = { flood: false, vaultFlood: false };
  const connection = {
    async getProgramAccounts() {
      return paris.map((p) => ({ pubkey: new PublicKey(p.state.address), account: { data: encodeVault(p.state), owner, lamports: 1, executable: false } }));
    },
    async getAccountInfo(key) {
      const p = byAddress.get(key.toBase58());
      return p ? { data: encodeVault(p.state), owner, lamports: 1, executable: false } : null;
    },
    async getSignaturesForAddress(key) {
      const address = key.toBase58();
      reads.push(address);
      if (address === J) return state.flood ? Array.from({ length: 1_000 }, (_, i) => ({ signature: `spam${i}`, err: null, memo: null, blockTime: T0 })) : [...history];
      if (state.vaultFlood && byAddress.has(address)) return Array.from({ length: 1_000 }, (_, i) => ({ signature: `noise${i}`, err: null, memo: null, blockTime: T0 }));
      return byAddress.has(address) ? [{ signature: `made-${address}`, err: null, memo: null, blockTime: T0 - 3600 }] : [];
    },
    async getTransaction(signature) {
      const told = txs.get(signature);
      if (told) return { transaction: { message: told }, meta: { err: null, preBalances: [], postBalances: [], loadedAddresses: undefined } };
      const p = byAddress.get(signature.replace(/^made-/, ""));
      return p ? { transaction: { message: p.made }, meta: { err: null, preBalances: [], postBalances: [], loadedAddresses: undefined } } : null;
    },
    async getLatestBlockhash() {
      return { blockhash: BLOCKHASH, lastValidBlockHeight: 500 };
    },
    async getBalance() {
      return 1_000_000_000;
    },
    async sendRawTransaction(wire) {
      sent.push(Uint8Array.from(wire));
      return base58(VersionedTransaction.deserialize(wire).signatures[0]);
    },
    async getSignatureStatuses() {
      return { value: [{ err: null, confirmationStatus: "confirmed" }] };
    },
    async simulateTransaction(tx) {
      const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
      const transfer = tx.message.compiledInstructions.find((ix) => keys[ix.programIdIndex] === SYSTEM_PROGRAM_ID);
      const lamports = transfer ? Number(Buffer.from(transfer.data).readBigUInt64LE(4)) : 0;
      return { value: { err: null, logs: [], unitsConsumed: 23_390, accounts: [{ lamports: 1_000_000_000 + lamports, data: ["", "base64"] }] } };
    },
  };
  /** The judge's returns as sent: to whom, how much, for which pari. */
  const returns = () =>
    sent.map((wire) => {
      const tx = VersionedTransaction.deserialize(wire);
      const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
      const transfer = tx.message.compiledInstructions.find((ix) => keys[ix.programIdIndex] === SYSTEM_PROGRAM_ID);
      return { to: keys[transfer.accountKeyIndexes[1]], lamports: Buffer.from(transfer.data).readBigUInt64LE(4) };
    });
  /** A landed transaction in the judge's history carrying `p`'s rent memo — paid by the judge to its person, or a stranger's. */
  const landed = (p, signature, by = "judge") => {
    const stranger = Keypair.generate();
    const payer = by === "judge" ? judge.publicKey : stranger.publicKey;
    const to = by === "judge" ? new PublicKey(p.person) : judge.publicKey;
    txs.set(signature, VersionedTransaction.deserialize(seal(payer.toBase58(), BLOCKHASH, budgetFor(30_000), [memoIx(rentMemo(p.state.address)), SystemProgram.transfer({ fromPubkey: payer, toPubkey: to, lamports: by === "judge" ? Number(RENT) : 0 })])).message);
    history.push({ signature, err: null, memo: `[${rentMemo(p.state.address).length}] ${rentMemo(p.state.address)}`, blockTime: T0 - 400 });
  };
  return { connection, sent, history, returns, landed, reads, state };
}
const old = new Date((T0 - RENT_LAPSE_SECONDS - 300) * 1000).toISOString();
const marker = (p, over = {}) => ({ version: 1, vault: p.state.address, messageSha256: "x", signature: null, at: old, blockhash: BLOCKHASH, lastValidBlockHeight: 100, ...over });

function setUp(markers, word, paris = PARIS) {
  const store = createMemoryGuardStore();
  const net = network(paris);
  const rents = store.collection(PARI_SENTINEL);
  const words = [];
  const sentinelDeps = {
    store,
    connection: net.connection,
    markets: null,
    judge: J,
    send: async (wire) => {
      net.sent.push(wire);
      return base58(VersionedTransaction.deserialize(wire).signatures[0]);
    },
    word: async (signature) => {
      words.push(signature);
      const own = net.sent.some((wire) => base58(VersionedTransaction.deserialize(wire).signatures[0]) === signature);
      return own ? "landed" : word(signature);
    },
    height: async () => 200,
  };
  const signer = pariSigner(keySigner(judge), { role: "judge", address: J, judge: J, markets: null, cluster: "mainnet", chain: liveChainFacts(net.connection), ledger: storeLedger(() => store, () => undefined) });
  const deps = { ...sentinelDeps, signers: { judge: signer } };
  return { store, net, deps, words, put: async () => Promise.all(markers.map((m) => rents.set(`rent:mainnet:${m.vault}`, m))) };
}

const round = (deps) => sentinelRound(deps, Date.now() + 50_000);
const markerOf = async (store, p) => (await readRentMarkers(store, "mainnet")).find((m) => m.vault === p.state.address) ?? null;

test("a 429 on an old marker whose return landed gives no second return; an expired blockhash lets go of its marker and the rent goes back exactly once", async () => {
  /* A — its return landed, but the network answers 429. B — its return never landed and its blockhash is gone. C — landed, final. */
  const { store, net, deps, put } = setUp([marker(A, { signature: "sigA" }), marker(B, { signature: "sigB" }), marker(C, { signature: "sigC", landed: true })], async (signature) => {
    if (signature === "sigA") throw new Error("429 Too Many Requests");
    return "unknown";
  });
  net.landed(A, "sigA");
  net.landed(C, "sigC");
  await put();

  const first = await round(deps);
  assert.equal(first.ran, true);
  assert.deepEqual(net.returns(), [{ to: B.person, lamports: RENT }], "only B's rent goes back, once, all of it, to who put it aside");
  assert.ok(await markerOf(store, A), "A's marker stays through the 429");
  assert.equal((await markerOf(store, B)).landed, true, "B's new return landed: its marker is final");

  const second = await round(deps);
  assert.equal(second.ran, true);
  assert.equal(net.returns().length, 1, "the next round returns nothing again");
  assert.deepEqual(second.planned.filter((s) => s.kind === "rent-back"), []);
});

test("defence in depth: a marker lost by any means still signs no second return — the judge's history on chain holds it", async () => {
  const { net, deps, put } = setUp([marker(B, { signature: "sigB", landed: true }), marker(C, { signature: "sigC", landed: true })], async () => "unknown");
  net.landed(A, "sigA");
  await put();
  const result = await round(deps);
  assert.deepEqual(result.planned.map((s) => [s.kind, s.vault]), [["rent-back", A.state.address]]);
  assert.equal(net.returns().length, 0);
  assert.match(result.steps[0].reason, /history on chain holds its return/);
  const again = await round(deps);
  assert.equal(again.steps[0].outcome, "skipped", "a refused step is not asked again every minute");
  assert.match(again.steps[0].reason, /asked again later/);
});

test("a stranger's memo in the judge's history, or a history flooded past what is read back, keeps no one's rent: it goes back once", async () => {
  const memoed = setUp([marker(B, { signature: "sigB", landed: true }), marker(C, { signature: "sigC", landed: true })], async () => "unknown");
  memoed.net.landed(A, "spamA", "stranger");
  await memoed.put();
  await round(memoed.deps);
  assert.deepEqual(memoed.net.returns(), [{ to: A.person, lamports: RENT }], "the stranger's memo blocks nothing");

  const flooded = setUp([marker(B, { signature: "sigB", landed: true }), marker(C, { signature: "sigC", landed: true })], async () => "unknown");
  flooded.net.state.flood = true;
  await flooded.put();
  await round(flooded.deps);
  assert.deepEqual(flooded.net.returns(), [{ to: A.person, lamports: RENT }], "a flooded history blocks nothing: the journal answers");
  await round(flooded.deps);
  assert.equal(flooded.net.returns().length, 1, "and once only");
});

test("markers: a landed return is made final and never read again; a failed one is let go; an unanswered read or a missing height lets go of nothing", async () => {
  const { store, deps, words, put } = setUp(
    [marker(A, { signature: "sigA" }), marker(B, { signature: "sigB" }), marker(C, { signature: "sigC", lastValidBlockHeight: undefined })],
    async (signature) => (signature === "sigA" ? "landed" : signature === "sigB" ? "failed" : "unknown"),
  );
  await put();
  await reconcileRents(deps);
  assert.equal((await markerOf(store, A)).landed, true);
  assert.equal(await markerOf(store, B), null);
  assert.ok(await markerOf(store, C), "no height: kept");
  const asked = words.length;
  await reconcileRents(deps);
  assert.ok(!words.slice(asked).includes("sigA"), "a final marker is not read again");

  const stillLive = setUp([marker(A, { signature: "sigA", lastValidBlockHeight: 300 })], async () => "unknown");
  await stillLive.put();
  await reconcileRents(stillLive.deps);
  assert.ok(await markerOf(stillLive.store, A), "the network is not past the blockhash's height yet: kept");

  const noHeight = setUp([marker(A, { signature: "sigA" })], async () => "unknown");
  await noHeight.put();
  await reconcileRents({ ...noHeight.deps, height: async () => Promise.reject(new Error("timeout")) });
  assert.ok(await markerOf(noHeight.store, A), "the height unread: kept");

  const young = setUp([marker(A, { signature: "sigA", at: new Date().toISOString() })], async () => "unknown");
  await young.put();
  await reconcileRents(young.deps);
  assert.ok(await markerOf(young.store, A), "too young to be read back: kept");
});

test("the round keeps to its deadline: with no time left for reads it plans nothing and signs nothing", async () => {
  const { net, deps } = setUp([], async () => "unknown");
  const result = await sentinelRound(deps, Date.now() + 10_000);
  assert.equal(result.ran, true);
  assert.equal(result.partial, true);
  assert.equal(net.returns().length, 0);
});

test("a refusal holds a step only as long as it may: none while the chain is unread, five minutes for a rent, never past a result's void", () => {
  const now = 1_000_000;
  assert.equal(holdUntil({ kind: "rent-back" }, 1, now, true, null), null, "a temporary refusal holds nothing");
  assert.equal(holdUntil({ kind: "rent-back" }, 9, now, false, null), now + RENT_HOLD_SECONDS, "a rent waits five minutes, however often refused");
  assert.equal(holdUntil({ kind: "resolve" }, 1, now, false, now + 10_000), now + 300);
  assert.equal(holdUntil({ kind: "resolve" }, 6, now, false, now + 1_000), now + 1_000 - 120, "a result is held only to the minute before its void");
  assert.equal(holdUntil({ kind: "resolve" }, 1, now, false, now + 100), null, "too near its void: not held at all");
  assert.equal(holdUntil({ kind: "launch" }, 3, now, false, null), now + 1_200);
});

test("a pari's history flooded past its creation: the creation read by the signature kept for it still tells its rent", async () => {
  const D = pari();
  const net = network([D]);
  net.state.vaultFlood = true;
  const facts = liveChainFacts(net.connection);
  const blind = await facts([D.state.address], {});
  assert.equal(blind.get(D.state.address).launchRent, null, "paged back, the creation is out of reach");
  const kept = await facts([D.state.address], { rentOf: D.state.address, kept: { created: `made-${D.state.address}` } });
  assert.deepEqual(kept.get(D.state.address).launchRent, { paidBy: D.person, lamports: RENT }, "read by its kept signature, it is checked as the reader checks it");
  const forged = await facts([D.state.address], { rentOf: D.state.address, kept: { created: `made-${A.state.address}` } });
  assert.equal(forged.get(D.state.address).launchRent, null, "another pari's creation tells nothing of this one");
});

/* ------------------------------------------------------------------ the panel */

const ROLES = { markets: null, judge: J };
const signedBy = (keypair, base64) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  tx.sign([keypair]);
  return Buffer.from(tx.serialize()).toString("base64");
};

test("panel: the bytes it built are signed and sent once, the rent's marker final; bytes it did not build are refused", async () => {
  const { store, net } = setUp([], async () => "unknown");
  const deps = { store, connection: net.connection };
  const built = await panelBuild({ kind: "rent-back", vault: B.state.address }, ROLES, deps);
  assert.equal(built.ok, true);

  /* The same step, other bytes: the amount changed and signed by the judge's wallet all the same. */
  const other = VersionedTransaction.deserialize(
    seal(J, BLOCKHASH, budgetFor(30_000), [memoIx(rentMemo(B.state.address)), SystemProgram.transfer({ fromPubkey: judge.publicKey, toPubkey: new PublicKey(B.person), lamports: Number(RENT) - 1 })]),
  );
  other.sign([judge]);
  const refused = await panelSend({ kind: "rent-back", vault: B.state.address, signed: Buffer.from(other.serialize()).toString("base64") }, ROLES, deps);
  assert.match(refused.reason, /not the bytes the panel built/);
  assert.equal(net.sent.length, 0);

  const sent = await panelSend({ kind: "rent-back", vault: B.state.address, signed: signedBy(judge, built.transaction) }, ROLES, deps);
  assert.equal(sent.ok, true);
  assert.equal(sent.landed, true);
  assert.deepEqual(net.returns(), [{ to: B.person, lamports: RENT }]);
  const kept = await markerOf(store, B);
  assert.equal(kept.landed, true);
  assert.equal(kept.lastValidBlockHeight, 500, "the latest blockhash's height bounds the signed one's from above");

  const again = await panelSend({ kind: "rent-back", vault: B.state.address, signed: signedBy(judge, built.transaction) }, ROLES, deps);
  assert.equal(again.ok, false, "the step is not in the plan any more");
  assert.equal(net.sent.length, 1);
});

test("panel: while the round holds the turn, a send at the panel waits — the two never sign at once past a ceiling", async () => {
  const { store, net } = setUp([], async () => "unknown");
  const deps = { store, connection: net.connection };
  const built = await panelBuild({ kind: "rent-back", vault: C.state.address }, ROLES, deps);
  assert.ok(await takeTurn(store, Date.now(), 30_000));
  const busy = await panelSend({ kind: "rent-back", vault: C.state.address, signed: signedBy(judge, built.transaction) }, ROLES, deps);
  assert.match(busy.reason, /a round is signing now/);
  assert.equal(net.sent.length, 0);
});

/* Last: it moves the clock past the program read's fifteen-second keep. */
test("spam paris push no rent out of the round: a rent put aside is read first, and a pari the judge does not serve is set aside after one read", async (t) => {
  const spam = Array.from({ length: 40 }, () => pari(false));
  const paris = [...spam, B];
  const { store, net, deps } = setUp([], async () => "unknown", paris);
  /* The program's vaults are read once in fifteen seconds per server: the clock is moved past that for each read here. */
  const real = Date.now;
  let offset = 0;
  Date.now = () => real() + offset;
  t.after(() => {
    Date.now = real;
  });
  offset += 20_000;
  /* The first round reads every creation once: the spam is set aside for good, B's creation is kept. */
  const first = await readWorld(deps);
  assert.deepEqual(first.vaults.map((w) => w.vault.address), [B.state.address]);
  assert.equal((await store.collection(PARI_SENTINEL).valuesWithPrefix("done:mainnet:")).length, spam.length);
  /* More spam arrives; a round with time for a few reads only still reads B first. */
  const more = Array.from({ length: 40 }, () => pari(false));
  paris.unshift(...more);
  offset += 20_000;
  let ms = Date.now();
  const clock = () => (ms += 1_000);
  net.reads.length = 0;
  const tight = await readWorld({ ...deps, now: clock }, ms + 4_000);
  assert.equal(tight.partial, true);
  assert.ok(tight.vaults.some((w) => w.vault.address === B.state.address), "B, whose creator put a rent aside, is read before the new spam");
  assert.ok(!net.reads.some((address) => spam.some((p) => p.state.address === address)), "spam already set aside is never read again");
});

/* Last of all: it moves the clock furthest, past the spam test's. */
test("a judge's history flooded and slow to page, read within the round's own budget: the rent goes back exactly once", async (t) => {
  const { net, deps, put } = setUp([marker(B, { signature: "sigB", landed: true }), marker(C, { signature: "sigC", landed: true })], async () => "unknown");
  net.state.flood = true;
  await put();
  const real = Date.now;
  let offset = 10 * 60_000;
  Date.now = () => real() + offset;
  t.after(() => {
    Date.now = real;
  });
  /* Each page of the judge's history takes a second and a half. */
  const page = net.connection.getSignaturesForAddress;
  let pages = 0;
  net.connection.getSignaturesForAddress = async (key, ...rest) => {
    if (key.toBase58() === J) {
      pages += 1;
      offset += 1_500;
    }
    return page(key, ...rest);
  };
  const deadline = Date.now() + 50_000;
  const first = await sentinelRound(deps, deadline);
  assert.equal(first.ran, true);
  assert.deepEqual(net.returns(), [{ to: A.person, lamports: RENT }], "A's rent goes back, all of it, to who put it aside");
  assert.ok(pages > 1 && pages < 50, `the history is read until the round's time runs out, not to its end (${pages} pages)`);
  assert.ok(Date.now() <= deadline, "the round ends within its deadline");
  offset += 60_000;
  await sentinelRound(deps, Date.now() + 50_000);
  assert.equal(net.returns().length, 1, "and once only");
});
