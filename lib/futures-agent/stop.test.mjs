// Run from repo root: node --test lib/futures-agent/stop.test.mjs
//
// Her «Stop and all to wallet», as the routes build and relay it: no gate and no switch holds it (her stop needs no key of
// Ryntra's); with no position standing, one approval brings everything out of Phoenix and every USDC of the vault to her
// own account and removes the agent's policy — no Ryntra after it; with a position standing, it closes it, the delegate
// handed back first. Offline: a book in memory, a chain and a Phoenix that answer from the test, the SDK's recorded
// instructions (`fixtures/phoenix.json`), and a real ed25519 key for her wallet.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PublicKey, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { createMemoryGuardStore } from "../guard/store.ts";
import { SSA_PROGRAM_ID } from "../mandate/ssa.ts";
import { futuresAccountsOf } from "./accounts.ts";
import { TAG } from "./policy.ts";
import { newRecord, readRecord, recordKey } from "./record.ts";
import { readSeal } from "./seal.ts";
import { reviewStop, submitStop } from "./service.server.ts";

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const NOW_MS = 1_800_000_000_000;
const NOW = BigInt(NOW_MS / 1000);
/* Every gate closed: no agents' network, the futures agent's and Phoenix's orders switched off. Only the seal's key is here. */
const ENV = { BETA_TOKEN_SECRET: "a-seal-key-for-tests-only-0123456789", RYNTRA_FUTURES_AGENT: "closed", RYNTRA_PHOENIX_ORDERS: "closed" };

/* Her wallet: a real ed25519 key, here only. The vault depends on her smart account and its index, not on her key. */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const human = new PublicKey(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const agentKey = new PublicKey(FIX.agent);
const accounts = futuresAccountsOf(new PublicKey(FIX.settings), human, 1n, FIX.vaultIndex);
const terms = { human, agent: agentKey, symbol: "SOL", marginMicro: BigInt(FIX.margin), leverage: 3, stopPercent: 5, takePercent: 10, side: "long", expiresAt: NOW + 86_400n };
const agent = { terms, ...accounts };
const MARKET = { ...FIX.market, prevDayMarkUsd: FIX.market.markUsd, maxLeverage: 25, active: true };
const PHOENIX = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

const ix = (json) => new TransactionInstruction({ programId: new PublicKey(json.programId), keys: json.keys.map((entry) => ({ pubkey: new PublicKey(entry.pubkey), isSigner: entry.isSigner, isWritable: entry.isWritable })), data: Buffer.from(json.data, "base64") });
const asVault = (instruction) => new TransactionInstruction({ programId: instruction.programId, data: instruction.data, keys: instruction.keys.map((key) => (key.pubkey.equals(agentKey) ? { ...key, pubkey: accounts.vault } : key)) });

const phoenix = {
  market: async () => MARKET,
  builder: () => FIX.builder,
  flightRoot: async () => FIX.flightRoot,
  buildRegister: async () => null,
  sendRegister: async () => ({ ok: false, status: 0 }),
  deposit: async () => [],
  createConditional: async () => null,
  withdraw: async (_vault, amount) => {
    assert.equal(amount, 30_000_000n, "the recorded withdrawal is for $30");
    return FIX.withdraw.map(ix);
  },
  /* Her own close: straight to Phoenix, signed by the vault. */
  steps: async () => FIX.close.instructions.map(ix).filter((instruction) => instruction.programId.toBase58() === PHOENIX).map(asVault),
};

function chain({ policyThere = true } = {}) {
  const sent = [];
  return {
    sent,
    accounts: async (addresses) => addresses.map((address) => (address.equals(accounts.policy) && policyThere ? { owner: SSA_PROGRAM_ID, data: new Uint8Array(8), lamports: 1 } : null)),
    blockhash: async () => ({ blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi", lastValidBlockHeight: 1 }),
    seconds: async () => NOW,
    simulate: async () => ({ err: null, units: 300_000, loaded: 2_000_000, logs: [] }),
    send: async (bytes) => {
      sent.push(bytes);
      return getBase58Decoder().decode(VersionedTransaction.deserialize(bytes).signatures[0]);
    },
    confirm: async () => "landed",
  };
}

const traderNow = (over = {}) => ({ delegate: "agent", swapLocked: true, collateralMicro: 30_000_000n, positionLots: 0n, entryUsd: null, conditionals: 0, conditionalIndexes: [], freeMicro: 30_000_000n, ...over });
const live = (trader, vaultUsdcMicro = 0n, traderThere = true) => async () => ({ trader, market: trader ? MARKET : null, vaultUsdcMicro, traderThere });

async function book(over = {}) {
  const store = createMemoryGuardStore();
  const record = { ...newRecord(agent, NOW_MS - 60_000), ...over };
  await store.collection("agentMandates").set(recordKey("mainnet", record.owner, accounts.policy.toBase58()), record);
  return { store, record };
}
const input = { owner: human.toBase58(), policy: accounts.policy.toBase58() };
const deps = (store, over = {}) => ({ env: ENV, now: () => NOW_MS, chain: chain(), phoenix, store, ...over });

/** The legacy wire's instructions, with their accounts resolved. */
function instructionsOf(wire) {
  const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
  const keys = tx.message.staticAccountKeys;
  return { tx, list: tx.message.compiledInstructions.map((entry) => ({ programId: keys[entry.programIdIndex], accounts: entry.accountKeyIndexes.map((at) => keys[at]), data: Buffer.from(entry.data) })) };
}
const signedBy = (wire) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(wire, "base64"));
  tx.signatures[0] = new Uint8Array(sign(null, Buffer.from(tx.message.serialize()), privateKey));
  return Buffer.from(tx.serialize()).toString("base64");
};

test("no position: one approval brings everything home and removes the agent's policy — every gate closed", async () => {
  const { store } = await book({ status: "returning" });
  const answer = await reviewStop(input, deps(store, { live: live(traderNow(), 5_000n) }));
  assert.equal(answer.ok, true, answer.reason);
  assert.equal(answer.closes, false);
  assert.equal(answer.homeMicro, "30005000", "what Phoenix frees and what already waits in the vault");
  const all = answer.transactions.flatMap((wire) => instructionsOf(wire).list);
  for (const wire of answer.transactions) assert.ok(instructionsOf(wire).tx.message.staticAccountKeys[0].equals(human), "she pays");
  assert.ok(all.every((entry) => entry.programId.equals(SSA_PROGRAM_ID)), "only her smart account's own instructions");
  const raw = Buffer.concat(all.map((entry) => entry.data));
  assert.ok(raw.includes(Buffer.from(TAG.delegateTrader)), "the delegate handed back to the vault");
  assert.ok(raw.includes(Buffer.from(TAG.withdrawFunds)), "out of Phoenix");
  assert.ok(all.some((entry) => entry.accounts.some((key) => key.equals(accounts.humanUsdc))), "to her own USDC account");
  assert.ok(all.some((entry) => entry.accounts.some((key) => key.equals(accounts.policy))), "the policy removed in the same approval");
  const seal = readSeal(answer.ticket, ENV, NOW_MS);
  assert.equal(seal.ok && seal.seal.homeMicro, "30005000");
});

test("her signed way home is relayed and the agent is done — no Ryntra key after it", async () => {
  const { store } = await book({ status: "returning", homeMicro: "1000" });
  const c = chain();
  const answer = await reviewStop(input, deps(store, { chain: c, live: live(traderNow(), 5_000n) }));
  const sent = await submitStop({ ticket: answer.ticket, signed: answer.transactions.map(signedBy) }, deps(store, { chain: c }));
  assert.equal(sent.ok, true, sent.reason);
  assert.equal(c.sent.length, answer.transactions.length);
  const after = readRecord(await store.collection("agentMandates").get(recordKey("mainnet", human.toBase58(), accounts.policy.toBase58())));
  assert.equal(after.status, "done");
  assert.equal(after.homeMicro, "30006000");
  assert.equal(after.actions.at(-1).kind, "stop");
  /* Bytes she did not sign as sealed are never relayed. */
  const again = await reviewStop(input, deps(store, { live: live(traderNow(), 5_000n) }));
  assert.equal((await submitStop({ ticket: again.ticket, signed: answer.transactions }, deps(store))).code, "SIGNED_MISMATCH");
});

test("a position standing: the stop closes it as the vault, the delegate back first — and the money follows", async () => {
  const { store, record } = await book({ opened: { side: "long", lots: String(FIX.lots), entryUsd: FIX.market.markUsd, stopUsd: 1, takeUsd: null, at: NOW_MS - 30_000 } });
  const c = chain();
  const answer = await reviewStop(input, deps(store, { chain: c, live: live(traderNow({ positionLots: BigInt(FIX.lots), freeMicro: 0n, conditionals: 1, conditionalIndexes: [1] })) }));
  assert.equal(answer.ok, true, answer.reason);
  assert.equal(answer.closes, true);
  assert.equal(answer.homeMicro, "0");
  const raw = Buffer.concat(answer.transactions.flatMap((wire) => instructionsOf(wire).list.map((entry) => entry.data)));
  assert.ok(raw.indexOf(Buffer.from(TAG.delegateTrader)) >= 0, "the delegate back");
  assert.equal(raw.indexOf(Buffer.from(TAG.withdrawFunds)), -1, "nothing withdrawn blind: what the close frees is known only after it");
  const sent = await submitStop({ ticket: answer.ticket, signed: answer.transactions.map(signedBy) }, deps(store, { chain: c }));
  assert.equal(sent.ok, true, sent.reason);
  assert.equal(sent.record.status, "stopping");
  assert.equal(sent.record.homeMicro, record.homeMicro);
});

test("her approval stopped before Phoenix's account: what waits in the vault comes home, the policy goes", async () => {
  const { store } = await book();
  const answer = await reviewStop(input, deps(store, { live: live(null, 7_000_000n, false) }));
  assert.equal(answer.ok, true, answer.reason);
  assert.equal(answer.homeMicro, "7000000");
  const raw = Buffer.concat(answer.transactions.flatMap((wire) => instructionsOf(wire).list.map((entry) => entry.data)));
  assert.equal(raw.indexOf(Buffer.from(TAG.delegateTrader)), -1, "no trader account to hand back");
});

test("nothing left: said, not built; a trader account not read: nothing built blind", async () => {
  const { store } = await book();
  const home = await reviewStop(input, deps(store, { chain: chain({ policyThere: false }), live: live(traderNow({ delegate: "vault", freeMicro: 0n, collateralMicro: 0n })) }));
  assert.equal(home.code, "HOME");
  const blind = await reviewStop(input, deps(store, { live: async () => ({ trader: null, market: null, vaultUsdcMicro: 0n, traderThere: true }) }));
  assert.equal(blind.code, "UPSTREAM");
  const silent = await reviewStop(input, deps(store, { live: async () => ({ trader: null, market: null, vaultUsdcMicro: null, traderThere: null }) }));
  assert.equal(silent.code, "UPSTREAM");
});
