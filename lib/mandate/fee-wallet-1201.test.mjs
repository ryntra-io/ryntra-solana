/* The fee wallet of 2026-12-01 — the fee wallet of 2026-10 is lost, and the operator's new one takes Ryntra's fee from now on.
   An agent's mandate pins its fee account in the policy the person signed on chain, so a mandate pays the fee wallet it was
   signed with: one of before names none and keeps the wallet of 2026-10, exactly as before; one signed now names the new
   wallet, in its terms and in its record. No network; nothing is signed. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { Keypair, PublicKey, TransactionInstruction, VersionedTransaction } from "@solana/web3.js";

import { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } from "../attribution/registry.ts";
import { chainRefusal, feeWalletOfRecord, mandateOf } from "./book.server.ts";
import { AGENT_FEE_CEILING_BPS, AGENT_FEE_WALLET_2026_10, agentFeeAccount, agentFeeRaw, currentAgentFeeWallet, feeTransferInstruction } from "./fee.ts";
import { tokenAccountOf } from "./human.ts";
import { recordOf, reviewEnable } from "./service.server.ts";
import { agentFeeRefusal, agentSaleFeeRefusal } from "./signer.server.ts";
import { NATIVE_MINT, SSA_PROGRAM_ID, TOKEN_PROGRAM_ID, ssaAddress } from "./ssa.ts";
import { DLMM_PROGRAM_ID, DLMM_SWAP2, LAYOUT, heldAccountOf, mandatePolicy } from "./terms.ts";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
/** A rate of the table: its highest. */
const RATE = AGENT_FEE_CEILING_BPS;
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const agent = Keypair.generate().publicKey;
const pool = Keypair.generate().publicKey;
const coin = Keypair.generate().publicKey;
const gate = { open: true, network: "devnet", pool, agent };
const NEW = new PublicKey(SOLANA_FEE_WALLET);
const OLD = new PublicKey(SOLANA_FEE_WALLET_2026_10);

const u16 = (n) => [n & 255, n >> 8];
const u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24];
const u64 = (n) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
  return [...out];
};
const mintData = () => Uint8Array.from({ length: 82 }, (_, at) => (at === 44 ? 6 : at === 45 ? 1 : 0));
const settingsData = (signers) =>
  Uint8Array.from([223, 179, 163, 190, 177, 224, 67, 173, ...new Array(16).fill(0), ...new Array(32).fill(0), ...u16(1), ...u32(0), ...u64(0), ...u64(0), 0, ...u64(0), 255, ...u32(signers.length), ...signers.flatMap((key) => [...key.toBytes(), 7]), 0, 1, ...u64(2)]);
const policyData = (settings, seed, signer, keys = [], numbers = []) =>
  Uint8Array.from([222, 135, 7, 163, 235, 177, 33, 68, ...settings.toBytes(), ...u64(seed), 255, ...u64(0), ...u64(0), ...u32(1), ...signer.toBytes(), 7, ...u16(1), ...new Array(64).fill(0), ...keys.flatMap((key) => [...key.toBytes()]), ...numbers.flatMap((n) => [3, ...u64(n)])]);
const CONFIG = Uint8Array.from([196, 210, 90, 231, 144, 149, 140, 63, 7, ...new Array(87).fill(0)]);
const inner = (ix) => ({ programId: ix.programId, accounts: ix.keys.map((k) => k.pubkey), data: ix.data });

/** A budget's record as the book keeps it; `feeWallet` — what the review wrote in it, absent for a budget of before. */
function recordAt(index, feeWallet) {
  const owner = Keypair.generate().publicKey;
  const settings = ssaAddress.settings(BigInt(900 + index));
  const vault = ssaAddress.vault(settings, 0);
  return {
    owner: owner.toBase58(),
    settings: settings.toBase58(),
    vault: vault.toBase58(),
    policy: ssaAddress.policy(settings, 1n).toBase58(),
    budget: tokenAccountOf(vault, NATIVE_MINT).toBase58(),
    perTrade: "10000000",
    perDay: "20000000",
    expiresAt: String(Math.floor(NOW / 1000) + 29 * 86_400),
    ...(feeWallet ? { feeWallet: feeWallet.toBase58() } : {}),
  };
}

/** The chain as her signature left it: the policy names `feeAccount` for Ryntra's fee, with her caps and end. */
function chainWith(record, feeAccount) {
  const settings = new PublicKey(record.settings);
  return {
    getAccountInfo: async (key) => {
      if (key.toBase58() === record.policy) return { owner: SSA_PROGRAM_ID, data: policyData(settings, 1, agent, [feeAccount], [BigInt(record.perTrade), BigInt(record.perDay), BigInt(record.expiresAt)]), lamports: 1, executable: false };
      if (key.toBase58() === record.settings) return { owner: SSA_PROGRAM_ID, data: settingsData([new PublicKey(record.owner)]), lamports: 1, executable: false };
      return null;
    },
  };
}

/** Devnet's buy as the agent builds it: the fee transfer into `feeAccount`, then the pool's swap of the rest. */
function devnetBuy(mandate, gross, feeAccount) {
  const fee = agentFeeRaw(gross, RATE);
  const keys = Array.from({ length: 16 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true }));
  keys[LAYOUT.dlmmSwap2.pool] = { pubkey: pool, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.source] = { pubkey: mandate.budgetAccount, isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.receiver] = { pubkey: tokenAccountOf(mandate.terms.human, coin), isSigner: false, isWritable: true };
  keys[LAYOUT.dlmmSwap2.user] = { pubkey: mandate.vault, isSigner: true, isWritable: false };
  const data = Buffer.alloc(24);
  Buffer.from(DLMM_SWAP2).copy(data, 0);
  data.writeBigUInt64LE(gross - fee, LAYOUT.dlmmSwap2.inAmount);
  data.writeBigUInt64LE(5n, LAYOUT.dlmmSwap2.minOut);
  const transfer = feeTransferInstruction({ budgetMint: NATIVE_MINT, budgetAccount: mandate.budgetAccount, vault: mandate.vault, fee, decimals: 9, feeWallet: mandate.terms.feeWallet });
  if (feeAccount) transfer.keys[2] = { ...transfer.keys[2], pubkey: feeAccount };
  return [inner(transfer), inner(new TransactionInstruction({ programId: DLMM_PROGRAM_ID, keys, data }))];
}

test("a mandate signed before 2026-12-01 works exactly as before: its record names no wallet, its terms pay the wallet of 2026-10, the chain and the signer agree", async () => {
  const record = recordAt(1);
  assert.equal("feeWallet" in record, false);
  assert.equal(feeWalletOfRecord(record), undefined);
  const mandate = mandateOf({ record }, gate);
  assert.equal(mandate.terms.feeWallet, undefined, "its terms are the ones she signed — no field added");
  /* The record the engine writes back for it is the same bytes as before: no new key. */
  assert.deepEqual(Object.keys(recordOf(mandate)).sort(), Object.keys(record).sort());
  const old = agentFeeAccount(NATIVE_MINT, undefined);
  assert.equal(old.toBase58(), "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578");
  /* Its policy on chain names the account of 2026-10: the book takes it, as it always did. */
  assert.equal(await chainRefusal(record, gate, chainWith(record, old)), null);
  /* The policy the engine writes from its terms names the same account and not the new wallet's. */
  const keys = Buffer.concat(mandatePolicy(mandate.terms, mandate).constraints.flatMap((c) => c.accounts.flatMap((a) => (a.rule.kind === "keys" ? a.rule.keys.map((k) => k.toBuffer()) : []))));
  assert.equal(keys.includes(old.toBuffer()), true);
  assert.equal(keys.includes(agentFeeAccount(NATIVE_MINT, NEW).toBuffer()), false);
  /* The signer passes its fee into the old account and refuses it anywhere else — the new wallet's included. */
  assert.equal(agentFeeRefusal(mandate, devnetBuy(mandate, 1_000_000n), RATE), null);
  assert.match(agentFeeRefusal(mandate, devnetBuy(mandate, 1_000_000n, agentFeeAccount(NATIVE_MINT, NEW)), RATE), /other than Ryntra's/);
});

/** A devnet the review reads: the smart account program's config, the coin, and — `feeOpen` — the new wallet's SOL account. */
const standIn = (feeOpen = true) => ({
  getGenesisHash: async () => DEVNET_GENESIS,
  getSlot: async () => 1,
  getBlockTime: async () => null,
  getEpochInfo: async () => ({ epoch: 1 }),
  getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
  getAccountInfo: async (key) => {
    if (key.equals(ssaAddress.programConfig())) return { owner: PublicKey.default, data: CONFIG };
    if (key.equals(coin)) return { owner: TOKEN_PROGRAM_ID, data: mintData() };
    if (feeOpen && key.equals(agentFeeAccount(NATIVE_MINT, NEW))) return { owner: TOKEN_PROGRAM_ID, data: Uint8Array.from([...NATIVE_MINT.toBytes(), ...NEW.toBytes(), ...new Uint8Array(101)]) };
    return null;
  },
});
const reviewOn = (chain) => reviewEnable({ owner: Keypair.generate().publicKey.toBase58(), budget: { perDay: 20_000_000n, perTrade: 10_000_000n, days: 29 } }, gate, chain, { receiveMint: async () => coin, remember: async () => undefined, rememberFund: async () => undefined, env: {} });

test("a mandate signed now: the review names the new wallet in its terms and its record, and every fee of it goes there", async () => {
  const review = await reviewOn(standIn());
  assert.equal(review.ok, true, review.reason);
  assert.equal(review.record.feeWallet, SOLANA_FEE_WALLET, "the record she keeps names the wallet her policy pins");
  assert.ok(currentAgentFeeWallet().equals(NEW));
  /* The transactions she signs name the new wallet's account, and nowhere the lost wallet's. */
  const bytes = Buffer.concat(review.transactions.map((wire) => Buffer.from(VersionedTransaction.deserialize(Buffer.from(wire, "base64")).message.serialize())));
  assert.equal(bytes.includes(agentFeeAccount(NATIVE_MINT, NEW).toBuffer()), true);
  assert.equal(bytes.includes(agentFeeAccount(NATIVE_MINT, undefined).toBuffer()), false);
  assert.equal(bytes.includes(OLD.toBuffer()), false);
  /* The book reads the record back into the same terms, and the chain's policy with the new account is hers. */
  const mandate = mandateOf({ record: review.record }, gate);
  assert.ok(mandate.terms.feeWallet?.equals(NEW));
  const fresh = agentFeeAccount(NATIVE_MINT, NEW);
  assert.equal(fresh.toBase58(), "8b7WfXWc7aKfX3cU73wbeyoUpEDydcDHchw4K9TvWKAL");
  const record = recordAt(2, NEW);
  assert.equal(await chainRefusal(record, gate, chainWith(record, fresh)), null);
  /* The signer passes the new account and refuses the lost one. */
  const signed = mandateOf({ record }, gate);
  assert.equal(agentFeeRefusal(signed, devnetBuy(signed, 1_000_000n), RATE), null);
  assert.match(agentFeeRefusal(signed, devnetBuy(signed, 1_000_000n, agentFeeAccount(NATIVE_MINT, undefined)), RATE), /other than Ryntra's/);
});

test("before the new wallet's SOL account is opened: a new budget is not signed — said before her signature, nothing to sign", async () => {
  const closed = await reviewOn(standIn(false));
  assert.deepEqual([closed.ok, closed.code], [false, "UNAVAILABLE"]);
  assert.match(closed.reason, /fee account is not open yet/);
  assert.equal("transactions" in closed, false);
  /* A node that does not answer is not a closed account: said as unread. */
  const blind = { ...standIn(), getAccountInfo: async (key) => (key.equals(agentFeeAccount(NATIVE_MINT, NEW)) ? Promise.reject(new Error("429")) : standIn().getAccountInfo(key)) };
  assert.match((await reviewOn(blind)).reason, /not readable/);
  /* Opened: the same review goes through. */
  assert.equal((await reviewOn(standIn(true))).ok, true);
});

test("the record and the chain must agree on the wallet: a record that names the new wallet over a policy of before, or the reverse, is no mandate of the agent's", async () => {
  const before = recordAt(3);
  assert.match((await chainRefusal(before, gate, chainWith(before, agentFeeAccount(NATIVE_MINT, NEW)))) ?? "", /before Ryntra's fee/, "a record of before over a policy that pays the new wallet");
  const now = recordAt(4, NEW);
  assert.match((await chainRefusal(now, gate, chainWith(now, agentFeeAccount(NATIVE_MINT, undefined)))) ?? "", /before Ryntra's fee/, "a record that names the new wallet over a policy that pays the old one");
  /* Naming the wallet of 2026-10 explicitly is the same mandate as naming none. */
  const explicit = recordAt(5, AGENT_FEE_WALLET_2026_10);
  assert.ok(feeWalletOfRecord(explicit)?.equals(OLD));
  assert.equal(await chainRefusal(explicit, gate, chainWith(explicit, agentFeeAccount(NATIVE_MINT, undefined))), null);
});

test("a wallet that is not Ryntra's is never a mandate's fee wallet: the book, the terms and the signer refuse it", async () => {
  const stranger = Keypair.generate().publicKey;
  const record = recordAt(6, stranger);
  assert.equal(feeWalletOfRecord(record), null);
  assert.equal(feeWalletOfRecord({ feeWallet: "not an address" }), null);
  /* Even with her policy naming the stranger's account — a policy she could write herself — the agent does not take it. */
  assert.match((await chainRefusal(record, gate, chainWith(record, agentFeeAccount(NATIVE_MINT, stranger)))) ?? "", /wallet other than Ryntra's/);
  /* A mandate somehow built with it: the signer refuses before any account is compared. */
  const mandate = { ...mandateOf({ record: recordAt(7) }, gate) };
  const forged = { ...mandate, terms: { ...mandate.terms, feeWallet: stranger } };
  assert.match(agentFeeRefusal(forged, devnetBuy(forged, 1_000_000n), RATE), /wallet other than Ryntra's/);
  const held = { mint: coin, program: TOKEN_PROGRAM_ID, dailyMax: 1_000n };
  const seller = { ...forged, terms: { ...forged.terms, heldCoin: held } };
  const coinAccount = heldAccountOf(seller.vault, held);
  const sale = [inner(feeTransferInstruction({ budgetMint: coin, budgetAccount: coinAccount, vault: seller.vault, fee: 10n, decimals: 6, feeWallet: stranger })), devnetBuy(seller, 1_000n)[1]];
  assert.match(agentSaleFeeRefusal(seller, sale, RATE) ?? "", /wallet other than Ryntra's/);
});
