// Run from repo root: node --test lib/phoenix/onboard.test.mjs
//
// A person's Phoenix account opened from the ticket's first tap: Phoenix's builder onboarding, the person's
// wallet paying the rent and signing, Phoenix adding its onboarder's signature. Phoenix and the chain are answered here;
// nothing leaves.
import assert from "node:assert/strict";
import test from "node:test";

import { Keypair, PublicKey, Transaction } from "@solana/web3.js";

import { PHOENIX_PROGRAM, ownAta, traderAccountOf, USDC_MINT } from "./collateral.ts";
import {
  checkRegister,
  checkRegisterSigned,
  issueRegisterTicket,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_LOG_AUTHORITY,
  readRegisterTicket,
  registerCost,
  REGISTER_MAX_POSITIONS,
  registerTransaction,
  registerWire,
  sendBody,
} from "./onboard.ts";
import { buildRegister, sendRegister } from "./onboard-flow.ts";

const wallet = Keypair.generate();
const owner = wallet.publicKey.toBase58();
const onboarder = Keypair.generate().publicKey.toBase58();
const ENV = { BETA_TOKEN_SECRET: "a-test-secret-long-enough", RYNTRA_PHOENIX_ORDERS: "OPEN" };
const NOW = 1_795_800_000_000;
const BLOCKHASH = "11111111111111111111111111111111";
const SYSTEM = "11111111111111111111111111111111";
/** Phoenix's other accounts in the switch-on, as the live answer named them on 28.11. */
const PERMISSION = "6UCimUpRW2CGh3ESJm3S59c4WcCaVLYcpPPbbrfX2nzr";
const ARENA = ["HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK", "2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok"];
const ACCOUNT_RENT = 8_371_840;
const TOKEN_RENT = 1_488_440;

const k = (pubkey, isSigner = false, isWritable = false) => ({ pubkey, isSigner, isWritable });
const PHOENIX_HEAD = [k(PHOENIX_PROGRAM), k(PHOENIX_LOG_AUTHORITY), k(PHOENIX_GLOBAL_CONFIG)];

/** `register_trader` exactly as Phoenix built it on 28.11: 32 positions, preferences 0, PDA 0, subaccount 0. */
const register = (who = owner, data = [75, 243, 224, 167, 1, 5, 51, 32, 32, 0, 0, 0, 0, 0, 0, 0, 0, 0]) => ({
  programId: PHOENIX_PROGRAM,
  data,
  keys: [...PHOENIX_HEAD, k(who, true, true), k(who), k(traderAccountOf(who), false, true), k(SYSTEM)],
});
/** The onboarder's switch-on, as built on 28.11: six capabilities, each on. */
const switchOn = (data = [207, 170, 17, 21, 53, 35, 88, 151, 6, 0, 0, 0, 0, 1, 1, 1, 3, 1, 2, 1, 4, 1, 5, 1]) => ({
  programId: PHOENIX_PROGRAM,
  data,
  keys: [...PHOENIX_HEAD, k(onboarder, true), k(PERMISSION, false, true), k(traderAccountOf(owner), false, true), k(ARENA[0], false, true), k(ARENA[1], false, true)],
});

function built(changes = {}) {
  return {
    instructions: [register(), switchOn()],
    traderPda: traderAccountOf(owner),
    traderOnboarder: onboarder,
    txFeePayer: owner,
    maxPositions: REGISTER_MAX_POSITIONS,
    includeRegisterTrader: true,
    ...changes,
  };
}

/** The registration as the server builds it, then signed by `signer` (the wallet by default) — the onboarder's place left for Phoenix. */
function signedBy(signer = wallet, registration = built()) {
  const { wire, digest } = registerWire(registerTransaction(registration, owner, BLOCKHASH));
  const tx = Transaction.from(Buffer.from(wire, "base64"));
  if (signer === wallet) tx.partialSign(signer);
  else {
    // Another key's signature put in the wallet's place: real bytes, not the wallet's.
    const other = new Transaction({ feePayer: signer.publicKey, recentBlockhash: BLOCKHASH });
    other.add(...tx.instructions);
    other.partialSign(signer);
    tx.addSignature(wallet.publicKey, other.signatures[0].signature);
  }
  return { digest, wire: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"), unsigned: wire };
}

test("only exactly the opening of this wallet's own account passes: each instruction checked in its bytes and accounts, not in Phoenix's labels", () => {
  assert.deepEqual(checkRegister(built(), owner), { ok: true, registers: true });
  assert.deepEqual(checkRegister(built({ includeRegisterTrader: false, instructions: [switchOn()] }), owner), { ok: true, registers: false }, "an account registered before: the switch-on alone");

  const refused = (registration, why) => assert.equal(checkRegister(registration, owner).ok, false, why);
  refused(built({ traderPda: traderAccountOf(Keypair.generate().publicKey.toBase58()) }), "another wallet's account named");
  refused(built({ txFeePayer: onboarder }), "someone else pays");
  refused(built({ maxPositions: 128 }), "a bigger account named");
  refused(built({ traderOnboarder: owner }), "the wallet is not its own onboarder");
  refused(null, "no answer");
  // The labels say PDA 0 and 32 positions; the bytes say otherwise.
  refused(built({ instructions: [register(owner, [75, 243, 224, 167, 1, 5, 51, 32, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0]), switchOn()] }), "128 positions in the bytes");
  refused(built({ instructions: [register(owner, [75, 243, 224, 167, 1, 5, 51, 32, 32, 0, 0, 0, 0, 0, 0, 0, 0, 7]), switchOn()] }), "subaccount 7 in the bytes");
  const elsewhere = register();
  elsewhere.keys[5] = k(traderAccountOf(Keypair.generate().publicKey.toBase58()), false, true);
  refused(built({ instructions: [elsewhere, switchOn()] }), "another account in the accounts");
  refused(built({ instructions: [register(), register(), switchOn()] }), "a second registration");
  refused(built({ instructions: [register(), switchOn(), switchOn()] }), "anything more");
  refused(built({ instructions: [switchOn(), register()] }), "out of order");
  refused(built({ instructions: [register(), { ...switchOn(), data: [9, 9, 9, 9, 9, 9, 9, 9, 0, 0, 0, 0] }] }), "an instruction that is not the switch-on");
  const noOnboarder = switchOn();
  noOnboarder.keys[3] = k(onboarder, false, false);
  refused(built({ instructions: [register(), noOnboarder] }), "the onboarder does not sign");
  const asksOwner = switchOn();
  asksOwner.keys[4] = k(owner, true, true);
  refused(built({ instructions: [register(), asksOwner] }), "the wallet in the switch-on");
  const foreign = switchOn();
  refused(built({ instructions: [register(), { ...foreign, programId: SYSTEM }] }), "a program that is not Phoenix's");
  const broken = switchOn();
  broken.keys[6] = { pubkey: 42, isSigner: false, isWritable: true };
  refused(built({ instructions: [register(), broken] }), "a malformed key is refused, not thrown on");
  // Only switching on, all six a trader needs: an account that could not withdraw is never paid for.
  refused(built({ instructions: [register(), switchOn([207, 170, 17, 21, 53, 35, 88, 151, 6, 0, 0, 0, 0, 1, 1, 1, 3, 1, 2, 1, 4, 1, 5, 0])] }), "withdrawals switched off");
  refused(built({ instructions: [register(), switchOn([207, 170, 17, 21, 53, 35, 88, 151, 5, 0, 0, 0, 0, 1, 1, 1, 3, 1, 2, 1, 4, 1])] }), "withdrawals left out");
  refused(built({ instructions: [register(), switchOn([207, 170, 17, 21, 53, 35, 88, 151, 6, 0, 0, 0, 0, 1, 0, 1, 3, 1, 2, 1, 4, 1, 5, 1])] }), "one capability named twice");
  refused(built({ instructions: [register(owner, [75, 243, 224, 167, 1, 5, 51, 32, 32, 0, 0, 0, 1, 0, 0, 0, 0, 0]), switchOn()] }), "a preference bit set");
  // Phoenix may add an arena: one more writable account at the end still passes.
  const grown = switchOn();
  grown.keys.push(k(Keypair.generate().publicKey.toBase58(), false, true));
  assert.deepEqual(checkRegister(built({ instructions: [register(), grown] }), owner), { ok: true, registers: true });
});

test("the wallet's bytes go only as they were built and sealed, its own signature real, the onboarder's place for Phoenix", () => {
  const { digest, wire, unsigned } = signedBy();
  const ticket = { owner, onboarder, digest };
  assert.equal(checkRegisterSigned(ticket, wire).ok, true);
  assert.equal(checkRegisterSigned(ticket, unsigned).code, "NOT_SIGNED", "bytes the wallet never signed");
  assert.equal(checkRegisterSigned(ticket, signedBy(Keypair.generate()).wire).code, "NOT_SIGNED", "another key's signature in the wallet's place");
  assert.equal(checkRegisterSigned({ ...ticket, onboarder: Keypair.generate().publicKey.toBase58() }, wire).ok, false, "another onboarder than the build's");
  const other = signedBy(wallet, built({ instructions: [register(), switchOn([207, 170, 17, 21, 53, 35, 88, 151, 1, 0, 0, 0, 0, 1])] }));
  assert.equal(checkRegisterSigned(ticket, other.wire).ok, false, "bytes that do something else");
  const body = sendBody(wire, owner);
  assert.deepEqual([body.traderAuthority, body.txFeePayer, body.maxPositions, body.traderPdaIndex, body.traderSubaccountIndex], [owner, owner, REGISTER_MAX_POSITIONS, 0, 0]);
});

test("the seal is the server's alone and dies with the bytes' blockhash", () => {
  const input = { owner, onboarder, digest: "a".repeat(64), registers: true };
  const sealed = issueRegisterTicket(input, ENV, NOW, 30_000);
  assert.equal(readRegisterTicket(sealed, ENV, NOW + 29_999).ok, true);
  assert.equal(readRegisterTicket(sealed, ENV, NOW + 30_001).code, "TICKET_EXPIRED");
  assert.equal(readRegisterTicket(sealed, { BETA_TOKEN_SECRET: "another-secret-long-enough" }, NOW).ok, false);
  assert.equal(issueRegisterTicket(input, {}, NOW), null);
});

/** A chain and Phoenix that answer as told. */
function deps(changes = {}) {
  const posted = [];
  let landed = changes.landed ?? "LANDED";
  const connection = {
    getAccountInfo: async (address) => {
      assert.equal(address.toBase58(), traderAccountOf(owner));
      return changes.onChain ? { owner: new PublicKey(PHOENIX_PROGRAM), lamports: ACCOUNT_RENT, data: Buffer.alloc(0) } : null;
    },
    getTokenAccountBalance: async (address) => {
      assert.equal(address.toBase58(), ownAta(owner, USDC_MINT));
      if (changes.noUsdcAccount) throw new Error("failed to get token account balance: Invalid param: could not find account");
      return { value: { amount: changes.usdc ?? "5000000" } };
    },
    getBalance: async () => changes.sol ?? 50_000_000,
    getMinimumBalanceForRentExemption: async (bytes) => (bytes === 1_520 ? ACCOUNT_RENT : TOKEN_RENT),
    getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 1000 }),
    getSignatureStatuses: async () => ({ value: [landed === "LANDED" ? { confirmationStatus: "confirmed", err: null } : landed === "FAILED" ? { confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] } } : null] }),
  };
  let clock = NOW;
  return {
    posted,
    land: () => void (landed = "LANDED"),
    deps: {
      env: changes.env ?? ENV,
      now: () => clock,
      connections: [connection],
      post: async (path, body) => {
        posted.push({ path, body });
        if (path.endsWith("build-register-ixs")) return { ok: true, status: 200, json: changes.built ?? built() };
        return changes.send ?? { ok: true, status: 200, json: { signature: "whatever" } };
      },
      accountState: async () => changes.state ?? "none",
      blockhashLife: async () => ({ state: "LIVE", blocksLeft: 100, msPerSlot: 400, msLeft: 40_000, signableMs: 35_000 }),
      sleep: async (ms) => {
        clock += ms;
      },
    },
  };
}

const signedWire = (transaction) => {
  const tx = Transaction.from(Buffer.from(transaction, "base64"));
  tx.partialSign(wallet);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
};

test("a new wallet with USDC and SOL: the build is for the wallet to sign, the wallet paying; the signed bytes go through Phoenix and land", async () => {
  const run = deps();
  const build = await buildRegister(owner, run.deps);
  assert.equal(build.ok && !build.there, true);
  assert.equal(build.costLamports, registerCost(ACCOUNT_RENT));
  assert.equal(build.signableMs, 25_000, "the seal's 30 s less the margin");
  assert.deepEqual(run.posted[0], { path: "/v1/exchange/build-register-ixs", body: { traderAuthority: owner, txFeePayer: owner, maxPositions: REGISTER_MAX_POSITIONS } });
  const tx = Transaction.from(Buffer.from(build.transaction, "base64"));
  assert.equal(tx.feePayer.toBase58(), owner);
  assert.equal(tx.signatures.every((entry) => entry.signature === null), true, "nothing is signed for the person");
  const signed = signedWire(build.transaction);
  const sent = await sendRegister({ ticket: build.ticket, signed: [signed] }, run.deps);
  assert.equal(sent.ok && sent.opened, true);
  assert.equal(run.posted[1].path, "/v1/exchange/send-register-ixs");
  assert.equal(run.posted[1].body.transaction, signed);
});

test("nothing is built: no seal key (before Phoenix is asked), orders closed to the wallet, an account there or just landed, no USDC, too little SOL, a build not as expected", async () => {
  const closed = deps({ env: { RYNTRA_PHOENIX_ORDERS: "OPEN" } });
  assert.equal((await buildRegister(owner, closed.deps)).code, "ONBOARD_CLOSED");
  assert.equal(closed.posted.length, 0, "Phoenix is not asked without the seal's key");
  assert.equal((await buildRegister(owner, deps({ env: { BETA_TOKEN_SECRET: ENV.BETA_TOKEN_SECRET, RYNTRA_PHOENIX_ORDERS: "closed" } }).deps)).code, "ORDERS_CLOSED");
  assert.deepEqual(await buildRegister(owner, deps({ state: "active" }).deps), { ok: true, there: true });
  // Phoenix's record still says none, the chain already holds the account: it was just opened — never a second registration.
  const lag = deps({ onChain: true });
  assert.deepEqual(await buildRegister(owner, lag.deps), { ok: true, there: true });
  assert.equal(lag.posted.length, 0);
  assert.equal((await buildRegister(owner, deps({ usdc: "999999" }).deps)).code, "NO_USDC");
  assert.equal((await buildRegister(owner, deps({ noUsdcAccount: true }).deps)).code, "NO_USDC");
  // The account's cost and the first deposit's token account: a wallet with only the account's cost is told so before it pays.
  assert.equal((await buildRegister(owner, deps({ sol: registerCost(ACCOUNT_RENT) + 50_000 }).deps)).code, "NO_SOL");
  assert.equal((await buildRegister(owner, deps({ built: built({ txFeePayer: onboarder }) }).deps)).code, "REFUSED");
});

test("the send holds the seal: an expired seal, unsigned bytes, an account opened meanwhile — nothing goes to Phoenix", async () => {
  const run = deps();
  const build = await buildRegister(owner, run.deps);
  assert.equal((await sendRegister({ ticket: build.ticket, signed: [build.transaction] }, run.deps)).code, "NOT_SIGNED");
  assert.equal(run.posted.length, 1);
  const late = deps();
  const lateBuild = await buildRegister(owner, late.deps);
  await late.deps.sleep(31_000);
  assert.equal((await sendRegister({ ticket: lateBuild.ticket, signed: [signedWire(lateBuild.transaction)] }, late.deps)).code, "TICKET_EXPIRED");
  const meanwhile = deps();
  const meanwhileBuild = await buildRegister(owner, meanwhile.deps);
  const there = deps({ onChain: true });
  assert.deepEqual(await sendRegister({ ticket: meanwhileBuild.ticket, signed: [signedWire(meanwhileBuild.transaction)] }, there.deps), { ok: true, opened: false, signature: null });
  assert.equal(there.posted.length, 0);
});

test("after the send: Phoenix's refusal sent nothing; a failure on the chain is said; a send that went quiet is followed, «not yet» rather than «not sent»", async () => {
  const refused = deps({ send: { ok: false, status: 400, json: { message: "simulation failed" } } });
  const a = await buildRegister(owner, refused.deps);
  assert.equal((await sendRegister({ ticket: a.ticket, signed: [signedWire(a.transaction)] }, refused.deps)).code, "REFUSED");

  const failed = deps({ landed: "FAILED" });
  const b = await buildRegister(owner, failed.deps);
  assert.equal((await sendRegister({ ticket: b.ticket, signed: [signedWire(b.transaction)] }, failed.deps)).code, "REFUSED");

  // Phoenix's call timed out (status 0), yet the registration landed: it is opened, not «not sent».
  const quiet = deps({ send: { ok: false, status: 0, json: null } });
  const c = await buildRegister(owner, quiet.deps);
  assert.equal((await sendRegister({ ticket: c.ticket, signed: [signedWire(c.transaction)] }, quiet.deps)).opened, true);

  const slow = deps({ landed: "PENDING" });
  const d = await buildRegister(owner, slow.deps);
  const started = slow.deps.now();
  const answer = await sendRegister({ ticket: d.ticket, signed: [signedWire(d.transaction)] }, slow.deps);
  assert.equal(answer.code, "NOT_LANDED");
  assert.ok(slow.deps.now() - started <= 45_000, "the wait stays inside the route's minute");
});
