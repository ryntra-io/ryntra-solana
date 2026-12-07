// Run from repo root: node --test lib/phoenix/delegate.test.mjs
//
// Trades in one tap through the trader's delegate: the request, the plan from the chain's facts, the exact
// instructions of «enable», «stop» and the sweep (Phoenix's own `DelegateTrader` by its SDK, SOL by the system program),
// what a built transaction may call, the seal, and the build and the relay against a chain that answers from the test.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildDelegateTraderIx, DISCRIMINANTS } from "@ellipsis-labs/rise";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

import { ownAta, PHOENIX_PROGRAM, PHOENIX_USD_MINT, traderAccountOf, USDC_MINT, web3Instruction } from "./collateral.ts";
import { TOKEN_ACCOUNT_RENT_LAMPORTS } from "./collateral-actions.ts";
import {
  DELEGATE_FLOAT_LAMPORTS,
  delegateCallsOnly,
  LOCK_SWAP_DATA,
  UPDATE_TRADER_PREFERENCE_BITS_TAG,
  issueDelegateTicket,
  parseDelegateRequest,
  planDelegate,
  readDelegateTicket,
  SIGNATURE_FEE_LAMPORTS,
  stepInstruction,
} from "./delegate.ts";
import { buildDelegate, readDelegate, sendDelegate } from "./delegate-flow.ts";
import { conditionalOrdersOf, PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY } from "./orders.ts";

const OWNER = Keypair.fromSeed(new Uint8Array(32).fill(7));
const OWNER_ADDRESS = OWNER.publicKey.toBase58();
const DEVICE = Keypair.fromSeed(new Uint8Array(32).fill(13));
const DEVICE_ADDRESS = DEVICE.publicKey.toBase58();
const STRANGER = Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58();
const KEY = "a-test-key-that-is-long-enough";
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";
const open = { RYNTRA_PHOENIX_ORDERS: "OPEN", RYNTRA_PHOENIX_DELEGATE: "OPEN", BETA_TOKEN_SECRET: KEY };
/* The delegate's own emergency stop: every wallet has one tap unless this is set. */
const ordersOnly = { RYNTRA_PHOENIX_ORDERS: "OPEN", RYNTRA_PHOENIX_DELEGATE: "closed", BETA_TOKEN_SECRET: KEY };

const txOf = (steps, owner, key, payer) => new Transaction({ feePayer: new PublicKey(payer), blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(...steps.map((step) => stepInstruction(step, owner, key)));

test("a request: the wallet, the action, and the device key on the curve and not the wallet — «stop» and the status may come without one", () => {
  assert.deepEqual(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }), { action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, depositMicro: 0n });
  assert.deepEqual(parseDelegateRequest({ action: "stop", owner: OWNER_ADDRESS }), { action: "stop", owner: OWNER_ADDRESS, key: null, depositMicro: 0n });
  assert.deepEqual(parseDelegateRequest({ action: "status", owner: OWNER_ADDRESS }), { action: "status", owner: OWNER_ADDRESS, key: null, depositMicro: 0n });
  /* An enable may bring collateral — whole micro-dollars, a dollar at least, any sum above; nothing else may. */
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: "250000000000" }).depositMicro, 250_000_000_000n, "no ceiling of Ryntra's");
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: "999999" }), null, "under a dollar");
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: 5_000_000 }), null, "digits only");
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: "-5000000" }), null);
  assert.equal(parseDelegateRequest({ action: "stop", owner: OWNER_ADDRESS, deposit: "5000000" }), null, "only an enable brings collateral");
  assert.equal(parseDelegateRequest({ action: "sweep", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: "5000000" }), null);
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS }), null, "an enable names its key");
  assert.equal(parseDelegateRequest({ action: "sweep", owner: OWNER_ADDRESS }), null);
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: OWNER_ADDRESS }), null, "the wallet is not its own delegate");
  assert.equal(parseDelegateRequest({ action: "enable", owner: OWNER_ADDRESS, key: traderAccountOf(OWNER_ADDRESS) }), null, "a program's address signs for no one");
  assert.equal(parseDelegateRequest({ action: "withdraw", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }), null);
  assert.equal(parseDelegateRequest({ action: "enable", owner: traderAccountOf(OWNER_ADDRESS), key: DEVICE_ADDRESS }), null);
});

test("the plan from the chain: lock the swap, name the key, top it up, open the TP/SL account — each only when the chain does not show it; «stop» names the wallet; the sweep leaves exactly zero", () => {
  const enable = { action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS };
  /* An account without the swap lock gets it first, in the same signature — never a delegate before it. */
  assert.deepEqual(planDelegate(enable, { account: true, authority: OWNER_ADDRESS, swapLocked: false, keyLamports: 0, conditionalAccount: true }).steps, [{ ix: "lockSwap" }, { ix: "delegate", to: DEVICE_ADDRESS }, { ix: "fund", lamports: DELEGATE_FLOAT_LAMPORTS }]);
  assert.deepEqual(planDelegate(enable, { account: true, authority: DEVICE_ADDRESS, swapLocked: false, keyLamports: DELEGATE_FLOAT_LAMPORTS, conditionalAccount: true }).steps, [{ ix: "lockSwap" }], "a delegate already named on an unlocked account: the lock alone");
  assert.equal(planDelegate(enable, { account: true, authority: OWNER_ADDRESS, swapLocked: null, keyLamports: 0, conditionalAccount: true }).code, "PHOENIX_UNREADABLE", "a lock the chain did not show is no lock: nothing is built");
  assert.deepEqual(planDelegate(enable, { account: true, authority: OWNER_ADDRESS, keyLamports: 0, swapLocked: true, conditionalAccount: false }), { ok: true, payer: OWNER_ADDRESS, steps: [{ ix: "delegate", to: DEVICE_ADDRESS }, { ix: "fund", lamports: DELEGATE_FLOAT_LAMPORTS }, { ix: "createConditional" }] });
  assert.deepEqual(planDelegate(enable, { account: true, authority: DEVICE_ADDRESS, keyLamports: 600_000, swapLocked: true, conditionalAccount: true }).steps, [{ ix: "fund", lamports: DELEGATE_FLOAT_LAMPORTS - 600_000 }], "a top-up alone");
  assert.deepEqual(planDelegate(enable, { account: true, authority: DEVICE_ADDRESS, keyLamports: DELEGATE_FLOAT_LAMPORTS - 1, swapLocked: true, conditionalAccount: true }).steps, [], "nothing worth a signature");
  assert.deepEqual(planDelegate(enable, { account: true, authority: STRANGER, keyLamports: DELEGATE_FLOAT_LAMPORTS, swapLocked: true, conditionalAccount: true }).steps, [{ ix: "delegate", to: DEVICE_ADDRESS }], "another app's delegate is replaced");
  assert.equal(planDelegate(enable, { account: false, authority: null, keyLamports: 0, swapLocked: true, conditionalAccount: false }).code, "ACCOUNT_NEEDED");
  assert.equal(planDelegate(enable, { account: true, authority: null, keyLamports: 0, swapLocked: true, conditionalAccount: false }).code, "PHOENIX_UNREADABLE", "never names a key on an account it cannot read");
  const stop = { action: "stop", owner: OWNER_ADDRESS, key: null };
  assert.deepEqual(planDelegate(stop, { account: true, authority: DEVICE_ADDRESS, keyLamports: 0, swapLocked: true, conditionalAccount: true }).steps, [{ ix: "delegate", to: OWNER_ADDRESS }]);
  assert.deepEqual(planDelegate(stop, { account: true, authority: null, keyLamports: 0, swapLocked: true, conditionalAccount: true }).steps, [{ ix: "delegate", to: OWNER_ADDRESS }], "«stop» stands even when the account bytes do not read");
  assert.deepEqual(planDelegate(stop, { account: true, authority: OWNER_ADDRESS, keyLamports: 0, swapLocked: true, conditionalAccount: true }).steps, []);
  const sweep = { action: "sweep", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS };
  assert.deepEqual(planDelegate(sweep, { account: true, authority: OWNER_ADDRESS, keyLamports: 4_200_000, swapLocked: true, conditionalAccount: true }), { ok: true, payer: DEVICE_ADDRESS, steps: [{ ix: "sweep", lamports: 4_200_000 - SIGNATURE_FEE_LAMPORTS }] });
  assert.deepEqual(planDelegate(sweep, { account: true, authority: OWNER_ADDRESS, keyLamports: SIGNATURE_FEE_LAMPORTS, swapLocked: true, conditionalAccount: true }).steps, []);
  assert.equal(planDelegate(sweep, { account: true, authority: DEVICE_ADDRESS, keyLamports: 4_200_000, swapLocked: true, conditionalAccount: true }).code, "DELEGATE_ACTIVE", "never the live delegate's fee SOL");
});

test("the swap lock is Phoenix's `UpdateTraderPreferenceBits` exactly as SDK 0.7.2+ writes it — one toggle that sets bit 1, the wallet signing for its own account", () => {
  const tag = Buffer.from(createHash("sha256").update("global:update_trader_preference_bits").digest().subarray(0, 8));
  assert.deepEqual(Buffer.from(UPDATE_TRADER_PREFERENCE_BITS_TAG), tag);
  /* toggles: u32 count 1, then { target: PositionAuthoritySwap = 1, set: false } — «set: false» sets the disable bit. */
  assert.equal(Buffer.from(LOCK_SWAP_DATA).toString("hex"), `${tag.toString("hex")}010000000100`);
  const ix = stepInstruction({ ix: "lockSwap" }, OWNER_ADDRESS, DEVICE_ADDRESS);
  assert.deepEqual(ix.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]), [
    [PHOENIX_PROGRAM, false, false],
    [PHOENIX_LOG_AUTHORITY, false, false],
    [PHOENIX_GLOBAL_CONFIG, false, false],
    [OWNER_ADDRESS, true, false],
    [OWNER_ADDRESS, false, false],
    [traderAccountOf(OWNER_ADDRESS), false, true],
  ]);
  const expected = { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: OWNER_ADDRESS, steps: [{ ix: "lockSwap" }, { ix: "delegate", to: DEVICE_ADDRESS }] };
  assert.deepEqual(delegateCallsOnly(txOf(expected.steps, OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected), { ok: true });
  /* The toggle that clears the lock, the collateral sweep's toggle, another wallet's account: refused. */
  const tx = (data, owner = OWNER_ADDRESS) => new Transaction({ feePayer: OWNER.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add({ ...stepInstruction({ ix: "lockSwap" }, owner, DEVICE_ADDRESS), data: Buffer.from(data) }, stepInstruction(expected.steps[1], OWNER_ADDRESS, DEVICE_ADDRESS));
  assert.equal(delegateCallsOnly(tx([...LOCK_SWAP_DATA.subarray(0, 13), 1]), expected).ok, false, "set: true clears the lock");
  assert.equal(delegateCallsOnly(tx([...LOCK_SWAP_DATA.subarray(0, 12), 0, 0]), expected).ok, false, "the collateral sweep's toggle");
  assert.equal(delegateCallsOnly(tx(LOCK_SWAP_DATA, STRANGER), expected).ok, false, "a stranger's account");
  /* The delegate named with no lock before it, when the plan has one: refused. */
  assert.equal(delegateCallsOnly(txOf(expected.steps.slice(1), OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
});

test("the instructions: Phoenix's `DelegateTrader` as its SDK builds it — the wallet signing, its own account, the new authority, only the tag", () => {
  const ix = stepInstruction({ ix: "delegate", to: DEVICE_ADDRESS }, OWNER_ADDRESS, DEVICE_ADDRESS);
  const sdk = web3Instruction(buildDelegateTraderIx({ traderWallet: OWNER_ADDRESS, traderAccount: traderAccountOf(OWNER_ADDRESS), newPositionAuthority: DEVICE_ADDRESS }));
  assert.deepEqual(Buffer.from(ix.data), Buffer.from(DISCRIMINANTS.DELEGATE_TRADER));
  assert.deepEqual(ix.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]), sdk.keys.map((key) => [key.pubkey.toBase58(), key.isSigner, key.isWritable]));
  assert.deepEqual(ix.keys.slice(3).map((key) => key.pubkey.toBase58()), [OWNER_ADDRESS, traderAccountOf(OWNER_ADDRESS), DEVICE_ADDRESS]);
});

test("what a build may call: exactly the plan, paid and signed by the one it names; another key, sum, account, signer, payer or step is refused", () => {
  const steps = [{ ix: "delegate", to: DEVICE_ADDRESS }, { ix: "fund", lamports: 9_000_000 }, { ix: "createConditional" }];
  const expected = { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: OWNER_ADDRESS, steps };
  assert.deepEqual(delegateCallsOnly(txOf(steps, OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected), { ok: true });
  /* Another key named, a bigger top-up, the SOL to a stranger, another wallet's account, a stranger paying. */
  assert.equal(delegateCallsOnly(txOf([{ ix: "delegate", to: STRANGER }, ...steps.slice(1)], OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
  assert.equal(delegateCallsOnly(txOf([steps[0], { ix: "fund", lamports: 9_000_001 }, steps[2]], OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
  assert.equal(delegateCallsOnly(txOf(steps, OWNER_ADDRESS, STRANGER, OWNER_ADDRESS), expected).ok, false);
  assert.equal(delegateCallsOnly(txOf(steps.slice(0, 1), STRANGER, DEVICE_ADDRESS, OWNER_ADDRESS), { ...expected, steps: steps.slice(0, 1) }).ok, false);
  assert.equal(delegateCallsOnly(txOf(steps, OWNER_ADDRESS, DEVICE_ADDRESS, STRANGER), expected).ok, false);
  /* A step missing, one too many, out of order. */
  assert.equal(delegateCallsOnly(txOf(steps.slice(0, 2), OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
  assert.equal(delegateCallsOnly(txOf([...steps, { ix: "fund", lamports: 1 }], OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
  assert.equal(delegateCallsOnly(txOf([...steps].reverse(), OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false);
  /* `DelegateTrader` with a byte after its tag, or co-signed by a stranger. */
  const padded = new Transaction({ feePayer: OWNER.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add({ ...stepInstruction(steps[0], OWNER_ADDRESS, DEVICE_ADDRESS), data: Buffer.concat([Buffer.from(DISCRIMINANTS.DELEGATE_TRADER), Buffer.from([1])]) });
  assert.equal(delegateCallsOnly(padded, { ...expected, steps: steps.slice(0, 1) }).ok, false);
  const cosigned = stepInstruction(steps[0], OWNER_ADDRESS, DEVICE_ADDRESS);
  cosigned.keys.push({ pubkey: new PublicKey(STRANGER), isSigner: true, isWritable: false });
  assert.equal(delegateCallsOnly(new Transaction({ feePayer: OWNER.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(cosigned), { ...expected, steps: steps.slice(0, 1) }).ok, false);
  /* A plain transfer of the wallet's SOL dressed as the sweep: the sweep is from the key to the wallet only. */
  const sweep = [{ ix: "sweep", lamports: 4_000_000 }];
  assert.deepEqual(delegateCallsOnly(txOf(sweep, OWNER_ADDRESS, DEVICE_ADDRESS, DEVICE_ADDRESS), { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: DEVICE_ADDRESS, steps: sweep }), { ok: true });
  const reversed = new Transaction({ feePayer: DEVICE.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(SystemProgram.transfer({ fromPubkey: DEVICE.publicKey, toPubkey: new PublicKey(STRANGER), lamports: 4_000_000 }));
  assert.equal(delegateCallsOnly(reversed, { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: DEVICE_ADDRESS, steps: sweep }).ok, false);
});

test("the seal: under its own purpose, the payer the action's own (the wallet; the key for the sweep), refused when stale or touched", () => {
  const base = { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, action: "enable", payer: OWNER_ADDRESS, messages: ["a".repeat(64)] };
  const sealed = issueDelegateTicket(base, open, 1_000, 30_000);
  assert.equal(readDelegateTicket(sealed, open, 2_000).ok, true);
  assert.equal(readDelegateTicket(sealed, open, 40_000).code, "TICKET_EXPIRED");
  assert.equal(readDelegateTicket(`${sealed}x`, open, 2_000).code, "TICKET_INVALID");
  assert.equal(readDelegateTicket(issueDelegateTicket({ ...base, payer: DEVICE_ADDRESS }, open, 1_000, 30_000), open, 2_000).code, "TICKET_INVALID", "an enable the key pays");
  assert.equal(readDelegateTicket(issueDelegateTicket({ ...base, action: "sweep", payer: DEVICE_ADDRESS }, open, 1_000, 30_000), open, 2_000).ok, true);
  assert.equal(readDelegateTicket(issueDelegateTicket({ ...base, action: "sweep" }, open, 1_000, 30_000), open, 2_000).code, "TICKET_INVALID", "a sweep the wallet pays");
});

/** A chain that answers from the test: the key's SOL, the TP/SL account, the simulations and one send. */
function chain({ keyLamports = 0, conditional = false, simulationError = null, rent = 19_344_640, account = true, usdc = 0n, phoenixUsd = true, send = "ok", seen = true } = {}) {
  const calls = { sent: 0, simulated: [] };
  const tokenAccount = (amount) => {
    const data = Buffer.alloc(165);
    data.writeBigUInt64LE(amount, 64);
    return { data, lamports: 2_039_280, owner: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") };
  };
  const connection = {
    async getMultipleAccountsInfo(addresses) {
      assert.deepEqual(addresses.map((address) => address.toBase58()), [ownAta(OWNER_ADDRESS, USDC_MINT), ownAta(OWNER_ADDRESS, PHOENIX_USD_MINT)], "the wallet's own USDC and Phoenix dollar accounts");
      return [tokenAccount(usdc), phoenixUsd ? tokenAccount(0n) : null];
    },
    async getBalance(address) {
      assert.equal(address.toBase58(), DEVICE_ADDRESS, "only the device key's SOL is read");
      return keyLamports;
    },
    async getAccountInfo(address) {
      if (address.toBase58() === traderAccountOf(OWNER_ADDRESS)) return account ? { data: Buffer.alloc(8), lamports: 1, owner: new PublicKey(PHOENIX_PROGRAM) } : null;
      if (address.toBase58() === ownAta(OWNER_ADDRESS, PHOENIX_USD_MINT)) return phoenixUsd ? tokenAccount(0n) : null;
      assert.equal(address.toBase58(), conditionalOrdersOf(traderAccountOf(OWNER_ADDRESS)));
      return conditional ? { data: Buffer.alloc(8), lamports: 1 } : null;
    },
    async getLatestBlockhash() {
      return { blockhash: BLOCKHASH, lastValidBlockHeight: 1_150 };
    },
    async getMinimumBalanceForRentExemption(bytes) {
      assert.equal(bytes, 3_680, "the TP/SL account's own size");
      return rent;
    },
    async _rpcRequest(method, args) {
      assert.equal(method, "simulateTransaction");
      calls.simulated.push(args[0]);
      if (simulationError) return { result: { value: { err: simulationError, logs: [] } } };
      const watched = args[1].accounts?.addresses ?? [];
      return { result: { value: { err: null, unitsConsumed: 30_000, logs: [], accounts: watched.map(() => ({ lamports: rent })) } } };
    },
    async sendRawTransaction() {
      calls.sent += 1;
      if (send === "busy") throw new Error("failed to send transaction: 429 Too Many Requests");
      return "sig";
    },
    async getSignatureStatuses(signatures) {
      calls.statuses = (calls.statuses ?? 0) + 1;
      return { value: signatures.map(() => (seen ? { confirmationStatus: "confirmed", err: null } : null)) };
    },
  };
  return { connection, calls };
}

function deps(env, { authority = OWNER_ADDRESS, swapLocked = true, ...chainOptions } = {}) {
  const { connection, calls } = chain(chainOptions);
  return {
    calls,
    deps: {
      env,
      now: () => 5_000,
      connections: [connection],
      readPositionAuthority: async () => authority,
      readSwapLocked: async () => (authority === null ? null : swapLocked),
      blockhashLife: async () => ({ state: "LIVE", msLeft: 50_000, msPerSlot: 400, blocksLeft: 125 }),
      sleep: async () => {},
      /* The SDK's own deposit of 2.5 USDC for this wallet, recorded (`fixtures/collateral-instructions.json`). */
      buildDeposit: async (owner, amount) => (amount === DEPOSIT_AMOUNT && owner === OWNER_ADDRESS ? depositKit() : Promise.reject(new Error("no fixture for this deposit"))),
    },
  };
}

const DEPOSIT_FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/collateral-instructions.json", import.meta.url), "utf8"));
const DEPOSIT_AMOUNT = BigInt(DEPOSIT_FIXTURE.amount);
const depositKit = () => DEPOSIT_FIXTURE.deposit.map((row) => ({ programAddress: row.programAddress, accounts: row.accounts, data: Uint8Array.from(Buffer.from(row.data, "hex")) }));
const WITHDRAW_KIT = () => DEPOSIT_FIXTURE.withdraw.map((row) => ({ programAddress: row.programAddress, accounts: row.accounts, data: Uint8Array.from(Buffer.from(row.data, "hex")) }));

test("what an enable that brings collateral may call — the plan's steps, then the wallet's own deposit of exactly that amount, nothing else", () => {
  const steps = [{ ix: "delegate", to: DEVICE_ADDRESS }, { ix: "fund", lamports: 9_000_000 }];
  const expected = { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: OWNER_ADDRESS, steps, depositMicro: DEPOSIT_AMOUNT };
  const withDeposit = (kit, first = steps) => new Transaction({ feePayer: OWNER.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(...first.map((step) => stepInstruction(step, OWNER_ADDRESS, DEVICE_ADDRESS)), ...kit.map(web3Instruction));
  assert.deepEqual(delegateCallsOnly(withDeposit(depositKit()), expected), { ok: true });
  assert.deepEqual(delegateCallsOnly(withDeposit(depositKit(), []), { ...expected, steps: [] }), { ok: true }, "the key already on: the collateral alone");
  assert.equal(delegateCallsOnly(withDeposit(depositKit()), { ...expected, depositMicro: DEPOSIT_AMOUNT + 1n }).ok, false, "another amount");
  assert.equal(delegateCallsOnly(withDeposit(depositKit()), { ...expected, depositMicro: 0n }).ok, false, "a deposit nobody asked for");
  assert.equal(delegateCallsOnly(txOf(steps, OWNER_ADDRESS, DEVICE_ADDRESS, OWNER_ADDRESS), expected).ok, false, "the asked collateral missing");
  assert.equal(delegateCallsOnly(withDeposit(WITHDRAW_KIT()), expected).ok, false, "a withdrawal dressed as the collateral");
  assert.equal(delegateCallsOnly(withDeposit(depositKit().slice(0, 2)), expected).ok, false, "half a deposit");
  /* The deposit stands after the steps, never among them. */
  const mixed = new Transaction({ feePayer: OWNER.publicKey, blockhash: BLOCKHASH, lastValidBlockHeight: 1_000 }).add(stepInstruction(steps[0], OWNER_ADDRESS, DEVICE_ADDRESS), ...depositKit().map(web3Instruction), stepInstruction(steps[1], OWNER_ADDRESS, DEVICE_ADDRESS));
  assert.equal(delegateCallsOnly(mixed, expected).ok, false);
  /* The sweep is the key's: it never brings collateral. */
  assert.equal(delegateCallsOnly(txOf([{ ix: "sweep", lamports: 1_000 }], OWNER_ADDRESS, DEVICE_ADDRESS, DEVICE_ADDRESS), { owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, payer: DEVICE_ADDRESS, steps: [{ ix: "sweep", lamports: 1_000 }], depositMicro: DEPOSIT_AMOUNT }).ok, false);
});

test("enable with collateral — one signature names the key and brings the wallet's USDC; its gate, its USDC, the dollar account's rent, the seal", async () => {
  const body = { action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: DEPOSIT_AMOUNT.toString() };
  const built = await buildDelegate(body, deps(open, { usdc: 10_000_000n }).deps);
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.deepEqual([built.steps, built.depositMicro], [["delegate", "fund", "createConditional"], DEPOSIT_AMOUNT.toString()]);
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  assert.ok(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length <= 1_232, "legacy bytes the wallet signs");
  assert.equal(readDelegateTicket(built.ticket, open, 5_000).ticket.depositMicro, DEPOSIT_AMOUNT.toString());
  /* The Phoenix dollar account not there yet: its rent is in the SOL the wallet gives. */
  const fresh = await buildDelegate(body, deps(open, { usdc: 10_000_000n, phoenixUsd: false }).deps);
  assert.equal(fresh.costLamports - built.costLamports, Number(TOKEN_ACCOUNT_RENT_LAMPORTS));
  /* The key already on and topped up: the collateral alone, still one signature. */
  const alone = await buildDelegate(body, deps(open, { usdc: 10_000_000n, authority: DEVICE_ADDRESS, keyLamports: DELEGATE_FLOAT_LAMPORTS, conditional: true }).deps);
  assert.deepEqual([alone.ok, alone.steps, alone.depositMicro], [true, [], DEPOSIT_AMOUNT.toString()]);
  assert.equal((await buildDelegate(body, deps(open, { usdc: DEPOSIT_AMOUNT - 1n }).deps)).code, "INSUFFICIENT_USDC");
  assert.equal((await buildDelegate(body, deps({ ...open, RYNTRA_PHOENIX_COLLATERAL: "closed" }, { usdc: 10_000_000n }).deps)).code, "ACTIONS_CLOSED", "the deposit's own stop");
  const { buildDeposit: _none, ...bare } = deps(open, { usdc: 10_000_000n }).deps;
  assert.equal((await buildDelegate(body, bare)).code, "UNAVAILABLE");
  /* The relay asks the deposit's stop again: a stop set meanwhile sends nothing. */
  const made = deps(open, { usdc: 10_000_000n });
  const sealed = await buildDelegate(body, made.deps);
  const signedTx = Transaction.from(Buffer.from(sealed.transaction, "base64"));
  signedTx.sign(OWNER);
  const relay = { ticket: sealed.ticket, signed: [signedTx.serialize().toString("base64")] };
  assert.equal((await sendDelegate(relay, { ...made.deps, env: { ...open, RYNTRA_PHOENIX_COLLATERAL: "closed" } })).code, "ACTIONS_CLOSED");
  assert.equal(made.calls.sent, 0);
  assert.deepEqual([(await sendDelegate(relay, made.deps)).ok, made.calls.sent], [true, 1]);
});

test("the status: open or not, whether this device's key is the delegate, its SOL running low, another app's delegate", async () => {
  const active = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps(open, { account: true, authority: DEVICE_ADDRESS, keyLamports: 500_000 }).deps);
  assert.deepEqual([active.open, active.account, active.active, active.elsewhere, active.low, active.keyLamports], [true, true, true, false, true, 500_000]);
  const elsewhere = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps(ordersOnly, { account: true, authority: STRANGER }).deps);
  assert.deepEqual([elsewhere.open, elsewhere.active, elsewhere.elsewhere], [false, false, true]);
  /* Open to every wallet with nothing set; the lock as the chain holds it. */
  const everyone = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps({ BETA_TOKEN_SECRET: KEY }, { account: true, authority: STRANGER, swapLocked: false }).deps);
  assert.deepEqual([everyone.open, everyone.elsewhere, everyone.swapLocked], [true, true, false], "phoenix.trade's one-click took the account over");
  const none = await readDelegate({ action: "status", owner: OWNER_ADDRESS }, deps(open, { authority: null, account: false }).deps);
  assert.deepEqual([none.account, none.active, none.keyLamports], [false, false, null]);
  /* What an enable would take before it is asked: the key's top-up, the TP/SL account's rent where it is missing, the fee. */
  const fresh = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps(open).deps);
  assert.equal(fresh.enableLamports, DELEGATE_FLOAT_LAMPORTS + 19_344_640 + 15_000);
  const kept = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps(open, { account: true, authority: DEVICE_ADDRESS, keyLamports: 9_500_000, conditional: true }).deps);
  assert.equal(kept.enableLamports, 15_000, "a top-up too small to ask for, the account there");
  /* What turning on with collateral adds — the Phoenix dollar account the deposit opens, as the build counts it. */
  assert.equal(fresh.depositRentLamports, 0, "the dollar account is there");
  const noDollars = await readDelegate({ action: "status", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, deps(open, { phoenixUsd: false }).deps);
  assert.equal(noDollars.depositRentLamports, Number(TOKEN_ACCOUNT_RENT_LAMPORTS));
});

test("refused for the rate on every try — the chain is asked for the signature first: seen, it went; unseen, nothing was sent", async () => {
  const made = deps(open, { usdc: 5_000_000n });
  const built = await buildDelegate({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS, deposit: "2500000" }, made.deps);
  assert.equal(built.ok, true, JSON.stringify(built));
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  tx.partialSign(OWNER);
  const relay = { ticket: built.ticket, signed: [tx.serialize({ requireAllSignatures: false }).toString("base64")] };
  /* A node that forwarded the bytes and still answered 429: the chain has the signature — never «nothing was sent». */
  const forwarded = deps(open, { send: "busy", seen: true });
  const went = await sendDelegate(relay, forwarded.deps);
  assert.equal(went.ok, true, JSON.stringify(went));
  assert.equal(went.state, "LANDED");
  assert.equal(forwarded.calls.sent, 4, "the first try and three after a pause");
  /* Nothing on the chain: nothing was taken, the person may send again. */
  const unseen = deps(open, { send: "busy", seen: false });
  const busy = await sendDelegate(relay, unseen.deps);
  assert.deepEqual([busy.ok, busy.status, busy.code], [false, 429, "RATE_LIMITED"]);
  assert.equal(unseen.calls.statuses, 1, "one read of the signature before the answer");
});

test("enable: its gate, the plan's bytes held and sealed, the cost the wallet gives — fee, the key's SOL and the TP/SL account's rent", async () => {
  const body = { action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS };
  assert.equal((await buildDelegate(body, deps(ordersOnly).deps)).code, "DELEGATE_CLOSED");
  assert.equal((await buildDelegate(body, deps(open, { authority: null, account: false }).deps)).code, "ACCOUNT_NEEDED");
  assert.equal((await buildDelegate(body, deps(open, { simulationError: { InsufficientFundsForRent: { account_index: 0 } } }).deps)).code, "NEEDS_SOL", "the wallet would fall under its rent floor");
  assert.equal((await buildDelegate(body, deps(open, { simulationError: "InsufficientFundsForFee" }).deps)).code, "NEEDS_SOL");
  assert.deepEqual(await buildDelegate(body, deps(open, { account: true, authority: DEVICE_ADDRESS, keyLamports: DELEGATE_FLOAT_LAMPORTS, conditional: true }).deps), { ok: true, nothing: true });
  const built = await buildDelegate(body, deps(open).deps);
  assert.equal(built.ok, true, JSON.stringify(built));
  assert.deepEqual(built.steps, ["delegate", "fund", "createConditional"]);
  /* An account without the lock: the same one signature sets it first. */
  const locking = await buildDelegate(body, deps({ BETA_TOKEN_SECRET: KEY }, { swapLocked: false }).deps);
  assert.equal(locking.ok, true, JSON.stringify(locking));
  assert.deepEqual(locking.steps, ["lockSwap", "delegate", "fund", "createConditional"]);
  assert.equal((await buildDelegate(body, deps(open, { swapLocked: null }).deps)).code, "PHOENIX_UNREADABLE");
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  assert.equal(tx.feePayer.toBase58(), OWNER_ADDRESS);
  /* The fee: one signature and the priority over the simulation's units with room (30 000 × 1.2 + 5 000). */
  assert.equal(built.costLamports, 5_000 + Math.ceil((41_000 * 50_000) / 1_000_000) + DELEGATE_FLOAT_LAMPORTS + 19_344_640);
  const read = readDelegateTicket(built.ticket, open, 5_000);
  assert.deepEqual([read.ticket.owner, read.ticket.key, read.ticket.action, read.ticket.payer], [OWNER_ADDRESS, DEVICE_ADDRESS, "enable", OWNER_ADDRESS]);
});

test("the relay: the signer's own signature over the sealed bytes, sent once; the device key cannot sign an enable, a closed gate sends nothing", async () => {
  const made = deps(open);
  const built = await buildDelegate({ action: "enable", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, made.deps);
  /* The device key signing the wallet's enable makes other bytes: refused, nothing sent. */
  const byKey = Transaction.from(Buffer.from(built.transaction, "base64"));
  byKey.sign(DEVICE);
  assert.equal((await sendDelegate({ ticket: built.ticket, signed: [byKey.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64")] }, made.deps)).ok, false);
  const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
  tx.sign(OWNER);
  const body = { ticket: built.ticket, signed: [tx.serialize().toString("base64")] };
  assert.equal((await sendDelegate(body, { ...made.deps, env: ordersOnly })).code, "DELEGATE_CLOSED");
  assert.equal(made.calls.sent, 0);
  const sent = await sendDelegate(body, made.deps);
  assert.deepEqual([sent.ok, sent.state], [true, "LANDED"]);
  assert.equal(made.calls.sent, 1);
  /* «Stop» stands with every gate closed: it only takes away. */
  const stop = await buildDelegate({ action: "stop", owner: OWNER_ADDRESS }, deps({ BETA_TOKEN_SECRET: KEY }, { account: true, authority: DEVICE_ADDRESS }).deps);
  assert.deepEqual([stop.ok, stop.steps], [true, ["delegate"]]);
  /* The sweep: the key signs and pays, no budget, to the last lamport. */
  const sweepDeps = deps(ordersOnly, { keyLamports: 2_000_000 });
  const sweep = await buildDelegate({ action: "sweep", owner: OWNER_ADDRESS, key: DEVICE_ADDRESS }, sweepDeps.deps);
  const sweepTx = Transaction.from(Buffer.from(sweep.transaction, "base64"));
  assert.deepEqual([sweepTx.feePayer.toBase58(), sweepTx.instructions.length], [DEVICE_ADDRESS, 1]);
  sweepTx.sign(DEVICE);
  assert.equal((await sendDelegate({ ticket: sweep.ticket, signed: [sweepTx.serialize().toString("base64")] }, sweepDeps.deps)).ok, true);
});
