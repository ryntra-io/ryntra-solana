// Run from repo root: node --test lib/predictions/pm-amm/bet/bet.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { termsOf as actionTermsOf } from "../action.ts";
import { openAction, sealAction } from "../seal.server.ts";
import { budgetFor, MAX_TX_BYTES, seal, tradeBytes } from "../build.ts";
import { checkPersonTransaction } from "../check.ts";
import { ASSOCIATED_TOKEN_PROGRAM_ID, MEMO_PROGRAM_ID, METAPLEX_PROGRAM_ID, PM_AMM_PROGRAM_ID, RYNTRA_MARK, SYSTEM_PROGRAM_ID, SYSVAR_RENT_ID, TOKEN_PROGRAM_ID, USDC_MINT } from "../constants.ts";
import { createAtaIdempotentIx, markIx, memoIx, unitLimitIx } from "../ix.ts";
import { ata, decodeMarket, marketAddress, marketKeys } from "../market.ts";
import { pariMemo, priceRule, ruleName } from "../../rule/rule.ts";
import { ruleHash } from "../../rule/hash.ts";
import { collateralOf, pariBytes, PAYS_OUT, planInstructions } from "./build.ts";
import { checkPari } from "./check.ts";
import { BET_IX, BET_POSITION_DISCRIMINATOR, BET_POSITION_SIZE, BET_VAULT_DISCRIMINATOR, BET_VAULT_SIZE, LAUNCH_PREPAY_LAMPORTS, LAUNCH_RENT_LAMPORTS } from "./constants.ts";
import {
  betActionOf,
  betCommitIx,
  claimBetIx,
  initializeBetVaultIx,
  launchBetVaultIx,
  readBetCommit,
  readInitializeBetVault,
  readLaunchBetVault,
  readResolveBetVault,
  refundBetIx,
  resolveBetVaultIx,
  settleBetVaultIx,
  voidBetVaultIx,
} from "./ix.ts";
import { betPayout, claimOf, effectiveLpBps, exampleOutcome, hasValidOdds, launchBlock, launchPool, launchSplit, payoutBasis, rawPriceBps, refundOf, refundOpen, voidAtOf } from "./math.ts";
import { openPari, sealPari } from "./seal.server.ts";
import { pariCan, pariState, payoutOf, PARI_STATES, winningOf } from "./state.ts";
import { canonicalPariTerms, isPariNewRisk, planOf, readPariTerms, termsOf } from "./terms.ts";
import { betPositionAddress, betVaultAddress, decodeBetPosition, decodeBetVault, NO_KEY, vaultAddressHolds, vaultCollateralAddress, vaultLpPositionAddress } from "./vault.ts";
import { judgeOf, launchRentOf, NO_ORIGIN, pariView } from "./view.ts";

const IDL = JSON.parse(readFileSync(new URL("../fixtures/bet-vault-idl.json", import.meta.url), "utf8"));
const MARKETS = JSON.parse(readFileSync(new URL("../fixtures/markets-mainnet.json", import.meta.url), "utf8"));

const addressOf = (seed) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();
const CREATOR = addressOf(1);
const BOB = addressOf(2);
const CAROL = addressOf(3);
const JUDGE = addressOf(4);
const STRANGER = addressOf(5);
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const BUDGET = budgetFor(200_000);
const USDC = (n) => BigInt(Math.round(n * 1_000_000));

const anchor = (preimage) => [...createHash("sha256").update(preimage).digest().subarray(0, 8)];
const camel = (snake) => snake.replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/* ------------------------------------------------------------------ an encoder written from the IDL alone */

const fieldsOf = (name) => IDL.types.find((t) => t.name === name).type.fields;
const sizeOf = (type) =>
  type === "pubkey" ? 32 : type === "u64" || type === "i64" ? 8 : type === "u32" ? 4 : type === "u16" ? 2 : type === "u8" || type === "bool" ? 1 : type.array ? sizeOf(type.array[0]) * type.array[1] : Number.NaN;

function put(data, at, type, value) {
  if (type === "pubkey") new PublicKey(value).toBuffer().copy(data, at);
  else if (type === "u64") data.writeBigUInt64LE(BigInt(value), at);
  else if (type === "i64") data.writeBigInt64LE(BigInt(value), at);
  else if (type === "u32") data.writeUInt32LE(value, at);
  else if (type === "u16") data.writeUInt16LE(value, at);
  else if (type === "u8") data.writeUInt8(value, at);
  else if (type === "bool") data.writeUInt8(value ? 1 : 0, at);
  else if (type.array) {
    const [inner, count] = type.array;
    for (let i = 0; i < Math.min(count, value.length); i += 1) put(data, at + sizeOf(inner) * i, inner, value[i]);
  } else throw new Error(`no encoder for ${JSON.stringify(type)}`);
}

/** An account's bytes, every field placed where the IDL's own order and sizes put it. */
function encodeAccount(name, values) {
  const fields = fieldsOf(name);
  const data = Buffer.alloc(8 + fields.reduce((n, f) => n + sizeOf(f.type), 0));
  Buffer.from(IDL.accounts.find((a) => a.name === name).discriminator).copy(data, 0);
  let at = 8;
  for (const f of fields) {
    if (values[f.name] !== undefined) put(data, at, f.type, values[f.name]);
    at += sizeOf(f.type);
  }
  return data;
}

/** An instruction's arguments as Borsh writes them from the IDL; `Side` is the program's enum (Yes, No). */
function encodeArgs(name, values) {
  const ix = IDL.instructions.find((i) => i.name === name);
  const parts = [Buffer.from(ix.discriminator)];
  const one = (type, value) => {
    if (type === "string") {
      const bytes = Buffer.from(value, "utf8");
      const len = Buffer.alloc(4);
      len.writeUInt32LE(bytes.length);
      return Buffer.concat([len, bytes]);
    }
    if (type.vec) {
      const len = Buffer.alloc(4);
      len.writeUInt32LE(value.length);
      return Buffer.concat([len, ...value.map((v) => one(type.vec, v))]);
    }
    if (type.defined?.name === "Side") return Buffer.from([value === "yes" ? 0 : 1]);
    const out = Buffer.alloc(sizeOf(type));
    put(out, 0, type, value);
    return out;
  };
  for (const arg of ix.args) parts.push(one(arg.type, values[arg.name]));
  return Buffer.concat(parts);
}

/* ------------------------------------------------------------------ a vault and positions, through the real decoder */

const COMMIT_END = 1_765_000_000;
const MARKET_END = COMMIT_END + 86_400;
const VAULT_ID = 7n;
const VAULT = betVaultAddress(VAULT_ID);
const MARKET_ID = 42n;
const MARKET = marketAddress(MARKET_ID);
const NAME = "SOL > 75.00 USD @ 08 Dec 16:00 UTC";

const BASE = {
  authority: CREATOR,
  resolver: JUDGE,
  vault_id: VAULT_ID,
  collateral_mint: USDC_MINT,
  name: [...Buffer.from(NAME, "utf8")],
  commit_end_ts: COMMIT_END,
  market_end_ts: MARKET_END,
  yes_total: USDC(70),
  no_total: USDC(30),
  commit_count: 2,
  min_total: USDC(2),
  lp_bps: 5_000,
  effective_lp_bps: 0,
  allowlist_len: 0,
  allowlist: [],
  launched: false,
  price_bps: 0,
  market: NO_KEY,
  winning_side: 0,
  settled: false,
  payout_pool: 0n,
  claimed_stake: 0n,
  paid_out: 0n,
  refunding: false,
  void_grace_secs: 7_200,
  voided: false,
  bump: 254,
};

const vaultOf = (over = {}) => decodeBetVault(betVaultAddress(BigInt(over.vault_id ?? VAULT_ID)), encodeAccount("BetVault", { ...BASE, ...over }));
const LAUNCHED = { launched: true, price_bps: 7_000, effective_lp_bps: 5_000, market: MARKET };
const positionOf = (owner, yes, no, vault = VAULT) =>
  decodeBetPosition(betPositionAddress(vault, owner), encodeAccount("BetPosition", { vault, owner, yes_amount: yes, no_amount: no, bump: 255 }));
const marketOf = (over = {}) => ({ resolved: false, winningSide: 0, endTs: MARKET_END, ...over });

/* ------------------------------------------------------------------ the program's bytes */

test("every pari instruction and account is the program's own: discriminators from the IDL and from Anchor's hash", () => {
  assert.equal(IDL.address, PM_AMM_PROGRAM_ID);
  assert.equal(IDL.instructions.length, 8);
  assert.deepEqual(IDL.instructions.map((i) => camel(i.name)).sort(), Object.keys(BET_IX).sort());
  for (const ix of IDL.instructions) {
    assert.deepEqual([...BET_IX[camel(ix.name)]], ix.discriminator, ix.name);
    assert.deepEqual(ix.discriminator, anchor(`global:${ix.name}`), ix.name);
  }
  const account = (name) => IDL.accounts.find((a) => a.name === name).discriminator;
  assert.deepEqual([...BET_VAULT_DISCRIMINATOR], account("BetVault"));
  assert.deepEqual([...BET_POSITION_DISCRIMINATOR], account("BetPosition"));
  assert.deepEqual([...BET_VAULT_DISCRIMINATOR], anchor("account:BetVault"));
  assert.deepEqual([...BET_POSITION_DISCRIMINATOR], anchor("account:BetPosition"));
  assert.equal(encodeAccount("BetVault", {}).length, BET_VAULT_SIZE);
  assert.equal(encodeAccount("BetPosition", {}).length, BET_POSITION_SIZE);
});

test("each builder names the program's accounts in the IDL's order, writable and signing exactly as it says, with its arguments as Borsh writes them", () => {
  const FIXED = { system_program: SYSTEM_PROGRAM_ID, token_program: TOKEN_PROGRAM_ID, associated_token_program: ASSOCIATED_TOKEN_PROGRAM_ID, token_metadata_program: METAPLEX_PROGRAM_ID, rent: SYSVAR_RENT_ID };
  const names = ["authority", "betVault", "collateralMint", "vaultCollateral", "signer", "userCollateral", "position", "payer", "market", "yesMint", "noMint", "marketVault", "vaultLpPosition", "yesMetadata", "noMetadata", "resolver"];
  const A = Object.fromEntries(names.map((name, i) => [name, addressOf(40 + i)]));
  const ARGS = { vaultId: 9n, name: NAME, commitSeconds: 3_600, marketSeconds: 82_770, minTotal: USDC(2), lpBps: 5_000, resolver: JUDGE, allowlist: [BOB, CAROL], voidGraceSeconds: 7_200 };
  const built = {
    initialize_bet_vault: initializeBetVaultIx(A, ARGS),
    bet_commit: betCommitIx(A, "no", USDC(30)),
    launch_bet_vault: launchBetVaultIx(A, MARKET_ID),
    resolve_bet_vault: resolveBetVaultIx(A.resolver, A.betVault, A.market, "no"),
    settle_bet_vault: settleBetVaultIx(A),
    claim_bet: claimBetIx(A),
    refund_bet: refundBetIx(A),
    void_bet_vault: voidBetVaultIx(A),
  };
  const args = {
    initialize_bet_vault: {
      vault_id: ARGS.vaultId,
      name: ARGS.name,
      commit_duration_secs: ARGS.commitSeconds,
      market_duration_secs: ARGS.marketSeconds,
      min_total: ARGS.minTotal,
      lp_bps: ARGS.lpBps,
      resolver: ARGS.resolver,
      allowlist: ARGS.allowlist,
      void_grace_secs: ARGS.voidGraceSeconds,
    },
    bet_commit: { side: "no", amount: USDC(30) },
    launch_bet_vault: { market_id: MARKET_ID },
    resolve_bet_vault: { winning_side: "no" },
  };
  for (const ix of IDL.instructions) {
    const got = built[ix.name];
    assert.equal(got.programId.toBase58(), PM_AMM_PROGRAM_ID);
    assert.deepEqual(
      got.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]),
      ix.accounts.map((a) => [FIXED[a.name] ?? A[camel(a.name)], Boolean(a.writable), Boolean(a.signer)]),
      ix.name,
    );
    assert.deepEqual(Buffer.from(got.data), encodeArgs(ix.name, args[ix.name] ?? {}), ix.name);
    assert.equal(betActionOf(got.data), camel(ix.name));
  }
});

test("the builders' bytes read back to the same figures, and nothing else reads as them", () => {
  const args = { vaultId: 123n, name: "Rain in Kyiv on Friday?", commitSeconds: 600, marketSeconds: 3_600, minTotal: USDC(10), lpBps: 7_000, resolver: CREATOR, allowlist: [BOB], voidGraceSeconds: 0 };
  const init = initializeBetVaultIx({ authority: CREATOR, betVault: betVaultAddress(123n), collateralMint: USDC_MINT, vaultCollateral: vaultCollateralAddress(betVaultAddress(123n), USDC_MINT) }, args);
  assert.deepEqual(readInitializeBetVault(init.data), { ...args, nameText: args.name });
  assert.equal(readInitializeBetVault(Buffer.concat([init.data, Buffer.from([0])])), null, "a trailing byte");
  assert.equal(readInitializeBetVault(init.data.subarray(0, init.data.length - 1)), null);
  assert.throws(() => initializeBetVaultIx({ authority: CREATOR, betVault: VAULT, collateralMint: USDC_MINT, vaultCollateral: VAULT }, { ...args, name: "" }), RangeError);
  assert.throws(() => initializeBetVaultIx({ authority: CREATOR, betVault: VAULT, collateralMint: USDC_MINT, vaultCollateral: VAULT }, { ...args, name: "x".repeat(65) }), RangeError);
  assert.throws(() => initializeBetVaultIx({ authority: CREATOR, betVault: VAULT, collateralMint: USDC_MINT, vaultCollateral: VAULT }, { ...args, allowlist: Array.from({ length: 9 }, (_, i) => addressOf(60 + i)) }), RangeError);

  const accounts = { signer: BOB, betVault: VAULT, vaultCollateral: VAULT, userCollateral: VAULT, position: VAULT };
  assert.deepEqual(readBetCommit(betCommitIx(accounts, "yes", 1_000_000n).data), { side: "yes", amount: 1_000_000n });
  assert.deepEqual(readBetCommit(betCommitIx(accounts, "no", 7n).data), { side: "no", amount: 7n });
  const badSide = Buffer.from(betCommitIx(accounts, "no", 7n).data);
  badSide[8] = 2;
  assert.equal(readBetCommit(badSide), null);
  assert.equal(readLaunchBetVault(launchBetVaultIx({ payer: BOB, betVault: VAULT, market: VAULT, collateralMint: VAULT, yesMint: VAULT, noMint: VAULT, marketVault: VAULT, vaultCollateral: VAULT, vaultLpPosition: VAULT, yesMetadata: VAULT, noMetadata: VAULT }, 99n).data), 99n);
  assert.equal(readResolveBetVault(resolveBetVaultIx(JUDGE, VAULT, MARKET, "yes").data), "yes");
  assert.equal(readResolveBetVault(Buffer.from(BET_IX.resolveBetVault)), null);
  assert.equal(betActionOf(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])), null);
  assert.throws(() => betCommitIx(accounts, "yes", -1n), RangeError);
  assert.throws(() => betCommitIx(accounts, "yes", 1n << 64n), RangeError);
});

test("a vault and a position decode where the IDL places every field; anything else is no vault", () => {
  const allowlist = [BOB, CAROL];
  const vault = vaultOf({ ...LAUNCHED, allowlist_len: 2, allowlist, winning_side: 2, settled: true, payout_pool: USDC(119.8), claimed_stake: USDC(10), paid_out: USDC(12), refunding: false, voided: false, commit_count: 3 });
  assert.equal(vault.address, VAULT);
  assert.equal(vault.authority, CREATOR);
  assert.equal(vault.resolver, JUDGE);
  assert.equal(vault.vaultId, VAULT_ID);
  assert.equal(vault.collateralMint, USDC_MINT);
  assert.equal(vault.name, NAME);
  assert.equal(vault.commitEndTs, COMMIT_END);
  assert.equal(vault.marketEndTs, MARKET_END);
  assert.equal(vault.yesTotal, USDC(70));
  assert.equal(vault.noTotal, USDC(30));
  assert.equal(vault.commitCount, 3);
  assert.equal(vault.minTotal, USDC(2));
  assert.equal(vault.lpBps, 5_000);
  assert.equal(vault.effectiveLpBps, 5_000);
  assert.deepEqual(vault.allowlist, allowlist);
  assert.equal(vault.launched, true);
  assert.equal(vault.priceBps, 7_000);
  assert.equal(vault.market, MARKET);
  assert.equal(vault.winningSide, 2);
  assert.equal(vault.settled, true);
  assert.equal(vault.payoutPool, USDC(119.8));
  assert.equal(vault.claimedStake, USDC(10));
  assert.equal(vault.paidOut, USDC(12));
  assert.equal(vault.refunding, false);
  assert.equal(vault.voidGraceSecs, 7_200);
  assert.equal(vault.voided, false);
  assert.equal(vault.bump, 254);
  assert.ok(vaultAddressHolds(vault));
  assert.equal(vaultAddressHolds({ ...vault, address: betVaultAddress(8n) }), false, "a vault whose id derives another address");

  const fresh = vaultOf();
  assert.equal(fresh.market, null, "the default key is no market");
  assert.deepEqual(fresh.allowlist, []);
  assert.equal(vaultOf({ allowlist_len: 200, allowlist }).allowlist.length, 8, "the count is held to the array's size");

  const position = positionOf(BOB, 0n, USDC(30));
  assert.deepEqual(position, { address: betPositionAddress(VAULT, BOB), vault: VAULT, owner: BOB, yesAmount: 0n, noAmount: USDC(30) });

  assert.equal(decodeBetVault(VAULT, Buffer.alloc(BET_VAULT_SIZE)), null, "no discriminator");
  assert.equal(decodeBetVault(VAULT, encodeAccount("BetVault", BASE).subarray(0, 600)), null, "another size");
  assert.equal(decodeBetVault(VAULT, encodeAccount("BetPosition", {})), null, "a position is not a vault");
  assert.equal(decodeBetPosition(VAULT, encodeAccount("BetVault", BASE)), null);
});

test("every address of a vault derives from its id: the vault, its bank, a person's position, its LP position", () => {
  const seed = Buffer.alloc(8);
  seed.writeBigUInt64LE(VAULT_ID);
  const program = new PublicKey(PM_AMM_PROGRAM_ID);
  assert.equal(VAULT, PublicKey.findProgramAddressSync([Buffer.from("bet_vault"), seed], program)[0].toBase58());
  assert.equal(PublicKey.isOnCurve(new PublicKey(VAULT).toBytes()), false, "the vault is a PDA: no key signs for it");
  assert.notEqual(betVaultAddress(8n), VAULT);
  assert.equal(vaultCollateralAddress(VAULT, USDC_MINT), ata(USDC_MINT, VAULT, true));
  assert.equal(betPositionAddress(VAULT, BOB), PublicKey.findProgramAddressSync([Buffer.from("bet_position"), new PublicKey(VAULT).toBuffer(), new PublicKey(BOB).toBuffer()], program)[0].toBase58());
  assert.notEqual(betPositionAddress(VAULT, BOB), betPositionAddress(VAULT, CAROL));
  assert.equal(vaultLpPositionAddress(MARKET, VAULT), PublicKey.findProgramAddressSync([Buffer.from("lp"), new PublicKey(MARKET).toBuffer(), new PublicKey(VAULT).toBuffer()], program)[0].toBase58());
});

/* ------------------------------------------------------------------ money */

test("the authors' table, figure for figure: 70/30, half the bank to the pool, Carol buys «Yes» for 20", () => {
  const split = launchSplit(USDC(70), USDC(30), 5_000);
  assert.deepEqual(split, { priceBps: 7_000, effectiveLpBps: 5_000, liquidity: USDC(50), kept: USDC(50) });
  const curve = launchPool(split.liquidity, split.priceBps);
  assert.ok(Math.abs(curve.excessYes / 1e6 - 36.68) < 0.005, `the launch's excess «Yes»: ${curve.excessYes / 1e6}`);
  assert.equal(curve.excessNo, 0);

  const quiet = exampleOutcome({ yes: USDC(70), no: USDC(30), lpBps: 5_000, buy: null, winner: "yes" });
  assert.equal(quiet.pool, USDC(100), "no trades — the bank comes back whole");

  const carolRight = exampleOutcome({ yes: USDC(70), no: USDC(30), lpBps: 5_000, buy: { side: "yes", amount: USDC(20) }, winner: "yes" });
  assert.equal(carolRight.creatorFee, USDC(0.2), "half of a 2 % fee on 20 goes to the vault");
  assert.equal(carolRight.outsideTokens, 25_804_817n);
  assert.equal(carolRight.pool, 93_995_183n);
  assert.ok(carolRight.pool - 93_997_800n < 5_000n && 93_997_800n - carolRight.pool < 5_000n, "the devnet pass paid 93.9978");
  assert.equal(carolRight.outsideTokens - USDC(20), 5_804_817n, "Carol +5.80");

  const carolWrong = exampleOutcome({ yes: USDC(70), no: USDC(30), lpBps: 5_000, buy: { side: "yes", amount: USDC(20) }, winner: "no" });
  assert.equal(carolWrong.pool, USDC(119.8), "Bob alone on «No»: 50 kept + 0.2 fee + 69.6 in the market");
  assert.equal(carolWrong.pool, USDC(50) + USDC(0.2) + USDC(69.6));

  for (const outcome of [quiet, carolRight, carolWrong]) {
    const winners = outcome === carolWrong ? USDC(30) : USDC(70);
    assert.ok(outcome.pool >= winners, "a winner never gets less than their stake");
  }
});

test("a claim is floored, and the claim that completes the winning side sweeps the rest: the bank empties exactly", () => {
  const pool = 101_000_001n;
  const stakes = [33n, 33n, 34n];
  let claimed = 0n;
  let paid = 0n;
  const payouts = stakes.map((stake) => {
    const out = betPayout(pool, stake, 100n, claimed, paid);
    claimed += stake;
    paid += out;
    return out;
  });
  assert.deepEqual(payouts, [33_330_000n, 33_330_000n, 34_340_001n]);
  assert.equal(paid, pool);
  assert.equal(betPayout(pool, 0n, 100n, 0n, 0n), 0n);
  assert.equal(betPayout(pool, 10n, 0n, 0n, 0n), 0n);
  assert.equal(betPayout(100n, 50n, 100n, 60n, 120n), 0n, "nothing left to sweep — nothing");

  const settled = { yesTotal: USDC(70), noTotal: USDC(30), winningSide: 1, voided: false, settled: true, payoutPool: USDC(93.995183), claimedStake: 0n, paidOut: 0n };
  assert.equal(claimOf(settled, { yesAmount: USDC(70), noAmount: 0n }), USDC(93.995183), "Alice alone on «Yes» takes the whole pool");
  assert.equal(claimOf(settled, { yesAmount: 0n, noAmount: USDC(30) }), 0n, "the losing side gets nothing");
  assert.equal(claimOf({ ...settled, settled: false }, { yesAmount: USDC(70), noAmount: 0n }), null);
  const voided = { ...settled, winningSide: 0, voided: true, payoutPool: USDC(99) };
  assert.deepEqual(payoutBasis(voided, { yesAmount: USDC(10), noAmount: USDC(20) }), { stake: USDC(30), basis: USDC(100) });
  assert.equal(claimOf(voided, { yesAmount: 0n, noAmount: USDC(30) }), USDC(29.7), "a void refunds pro-rata to the whole stake");
  assert.equal(refundOf({ yesAmount: USDC(1), noAmount: USDC(2) }), USDC(3));
});

test("the odds, the liquidity cap, and why a vault cannot launch", () => {
  assert.equal(rawPriceBps(0n, 0n), 0);
  assert.equal(rawPriceBps(2n, 1n), 6_666);
  assert.ok(hasValidOdds(99n, 1n));
  assert.ok(hasValidOdds(1n, 99n));
  assert.equal(hasValidOdds(995n, 5n), false);
  assert.equal(hasValidOdds(1n, 0n), false);
  assert.equal(effectiveLpBps(10_000, 90n, 10n), 9_000, "the cap: the favourite's share");
  assert.equal(effectiveLpBps(10_000, 10n, 90n), 9_000);
  assert.equal(effectiveLpBps(3_000, 90n, 10n), 3_000);
  const v = vaultOf();
  assert.equal(launchBlock(v, COMMIT_END - 1), "COMMITTING");
  assert.equal(launchBlock(v, COMMIT_END), null);
  assert.equal(launchBlock({ ...v, launched: true }, COMMIT_END), "LAUNCHED");
  assert.equal(launchBlock({ ...v, refunding: true }, COMMIT_END), "REFUNDING");
  assert.equal(launchBlock({ ...v, minTotal: USDC(101) }, COMMIT_END), "BELOW_MIN");
  assert.equal(launchBlock({ ...v, noTotal: 0n }, COMMIT_END), "ODDS");
  assert.equal(launchBlock(v, MARKET_END - 300), "LATE");
  assert.equal(launchBlock(v, MARKET_END - 301), null);
  assert.equal(refundOpen(v, COMMIT_END - 1), false);
  assert.equal(refundOpen(v, COMMIT_END), false);
  assert.equal(refundOpen({ ...v, minTotal: USDC(101) }, COMMIT_END), true);
  assert.equal(voidAtOf(v), MARKET_END + 7_200);
});

/* ------------------------------------------------------------------ states and what a wallet can do */

test("every state a pari passes through, and what each wallet can do in it", () => {
  assert.deepEqual([...PARI_STATES], ["collecting", "ready", "stuck", "live", "awaiting", "resolved", "settled", "voided"]);
  const bob = positionOf(BOB, 0n, USDC(30));
  const seen = new Set();
  const at = (vault, market, now) => {
    const state = pariState(vault, market, now);
    seen.add(state);
    return state;
  };

  const v = vaultOf();
  assert.equal(at(v, null, COMMIT_END - 10), "collecting");
  assert.deepEqual(pariCan(v, null, null, STRANGER, COMMIT_END - 10), ["commit"], "no allowlist — anyone stakes");
  assert.deepEqual(pariCan(v, null, bob, CREATOR, COMMIT_END - 10), ["commit"], "the creator cannot launch before the collection ends");
  const invited = vaultOf({ allowlist_len: 1, allowlist: [BOB] });
  assert.deepEqual(pariCan(invited, null, null, BOB, COMMIT_END - 10), ["commit"]);
  assert.deepEqual(pariCan(invited, null, null, STRANGER, COMMIT_END - 10), [], "not invited");

  assert.equal(at(v, null, COMMIT_END), "ready");
  assert.deepEqual(pariCan(v, null, null, CREATOR, COMMIT_END), ["launch"]);
  assert.deepEqual(pariCan(v, null, null, JUDGE, COMMIT_END), ["launch"], "the resolver launches too");
  assert.deepEqual(pariCan(v, null, bob, BOB, COMMIT_END), [], "a launch is still possible — no refund");
  assert.equal(payoutOf(v, bob, COMMIT_END), null);

  for (const stuck of [vaultOf({ min_total: USDC(101) }), vaultOf({ no_total: 0n }), vaultOf({ yes_total: USDC(995), no_total: USDC(5) }), vaultOf({ refunding: true, yes_total: USDC(40) })]) {
    assert.equal(at(stuck, null, COMMIT_END), "stuck");
    assert.deepEqual(pariCan(stuck, null, bob, BOB, COMMIT_END), ["refund"]);
    assert.equal(payoutOf(stuck, bob, COMMIT_END), USDC(30), "every stake back 1:1");
  }
  assert.equal(at(v, null, MARKET_END - 300), "stuck", "too late to launch");
  assert.deepEqual(pariCan(vaultOf({ refunding: true }), null, null, STRANGER, COMMIT_END - 10), [], "no stake once someone has refunded");

  const live = vaultOf(LAUNCHED);
  assert.equal(at(live, marketOf(), MARKET_END - 1), "live");
  assert.deepEqual(pariCan(live, marketOf(), bob, BOB, MARKET_END - 1), []);
  assert.deepEqual(pariCan(live, marketOf(), null, JUDGE, MARKET_END - 1), [], "no result before the end");

  assert.equal(at(live, marketOf(), MARKET_END), "awaiting");
  assert.deepEqual(pariCan(live, marketOf(), null, JUDGE, MARKET_END), ["resolve"]);
  assert.deepEqual(pariCan(live, marketOf(), bob, BOB, MARKET_END), [], "the grace has not run out");
  assert.deepEqual(pariCan(live, marketOf(), bob, BOB, voidAtOf(live)), ["void"]);
  assert.deepEqual(pariCan(live, marketOf(), positionOf(JUDGE, USDC(1), 0n), JUDGE, voidAtOf(live)), ["resolve", "void"], "the resolver is still in time until someone voids");
  assert.deepEqual(pariCan(live, null, bob, BOB, voidAtOf(live)), [], "an unread market offers nothing");

  const resolved = marketOf({ resolved: true, winningSide: 2 });
  assert.equal(at(live, resolved, MARKET_END + 5), "resolved");
  assert.equal(winningOf(live, resolved), "no");
  assert.deepEqual(pariCan(live, resolved, bob, BOB, MARKET_END + 5), ["claim"]);
  assert.deepEqual(pariCan(live, resolved, null, JUDGE, MARKET_END + 5), [], "nothing to resolve twice");
  assert.equal(payoutOf(live, bob, MARKET_END + 5), null, "the chain decides at the claim");

  const settled = vaultOf({ ...LAUNCHED, settled: true, winning_side: 2, payout_pool: USDC(119.8) });
  assert.equal(at(settled, resolved, MARKET_END + 60), "settled");
  assert.equal(winningOf(settled, null), "no");
  assert.deepEqual(pariCan(settled, resolved, bob, BOB, MARKET_END + 60), ["claim"]);
  assert.equal(payoutOf(settled, bob, MARKET_END + 60), USDC(119.8));
  assert.equal(payoutOf(settled, positionOf(CREATOR, USDC(70), 0n), MARKET_END + 60), 0n);

  const voided = vaultOf({ ...LAUNCHED, settled: true, voided: true, payout_pool: USDC(98) });
  assert.equal(at(voided, marketOf(), voidAtOf(live) + 1), "voided");
  assert.equal(winningOf(voided, marketOf()), null);
  assert.deepEqual(pariCan(voided, marketOf(), bob, BOB, voidAtOf(live) + 1), ["claim"]);
  assert.equal(payoutOf(voided, bob, voidAtOf(live) + 1), USDC(29.4));

  assert.deepEqual([...seen].sort(), [...PARI_STATES].sort(), "every state is reached");
});

test("the view is the contract: its fields, the odds only with both sides, the judge, the wallet's own part", () => {
  const coin = { mint: USDC_MINT, symbol: "USDC", decimals: 6 };
  /* The minute after the market's end that the rule names (and the name shows): the bar that closes at it decides. */
  const DECIDES = 1_765_086_480;
  const rule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: DECIDES });
  const origin = { rule, ruleHash: ruleHash(rule), launchRent: { paidBy: CREATOR, lamports: BigInt(LAUNCH_PREPAY_LAMPORTS) } };
  const named = { name: [...Buffer.from(ruleName(rule), "utf8")] };
  const view = pariView({ vault: vaultOf(named), market: null, collateral: coin, origin, judge: JUDGE, wallet: { address: BOB, position: positionOf(BOB, 0n, USDC(30)) }, now: COMMIT_END - 10 });
  assert.deepEqual(Object.keys(view), [
    "vault",
    "vaultId",
    "name",
    "authority",
    "resolver",
    "judge",
    "collateral",
    "commitEnd",
    "marketEnd",
    "voidAt",
    "yesTotal",
    "noTotal",
    "commitCount",
    "minTotal",
    "chanceBps",
    "state",
    "market",
    "winning",
    "rule",
    "ruleHash",
    "decidesAt",
    "launchRent",
    "mine",
  ]);
  assert.equal(view.vaultId, "7");
  assert.equal(view.yesTotal, "70000000");
  assert.equal(view.chanceBps, 7_000);
  assert.equal(view.judge, "ryntra");
  assert.equal(view.decidesAt, DECIDES);
  assert.equal(view.state, "collecting");
  assert.deepEqual(view.launchRent, { paidBy: CREATOR, lamports: String(LAUNCH_PREPAY_LAMPORTS), due: "launch", spent: null, withJudge: String(LAUNCH_PREPAY_LAMPORTS) });
  assert.deepEqual(view.mine, { yes: "0", no: "30000000", payout: null, can: ["commit"] });
  assert.doesNotThrow(() => JSON.stringify(view), "no bigint escapes into the JSON");

  const oneSided = pariView({ vault: vaultOf({ no_total: 0n }), market: null, collateral: coin, origin: NO_ORIGIN, judge: JUDGE, wallet: null, now: COMMIT_END - 10 });
  assert.equal(oneSided.chanceBps, null);
  assert.equal(oneSided.mine, null);
  assert.equal(oneSided.rule, null);
  assert.equal(pariView({ vault: vaultOf({ ...LAUNCHED, price_bps: 6_123 }), market: marketOf(), collateral: coin, origin: NO_ORIGIN, judge: null, wallet: null, now: COMMIT_END }).chanceBps, 6_123, "launched — the odds it opened at");

  const ours = { authority: CREATOR, resolver: JUDGE, marketEndTs: MARKET_END };
  assert.equal(judgeOf(ours, JUDGE, origin), "ryntra");
  assert.equal(judgeOf({ ...ours, resolver: CREATOR }, JUDGE, NO_ORIGIN), "creator");
  assert.equal(judgeOf({ ...ours, resolver: STRANGER }, JUDGE, origin), "other");
  assert.equal(judgeOf(ours, null, origin), "other", "no judge set up — not Ryntra's");
  assert.equal(judgeOf(ours, JUDGE, NO_ORIGIN), "other", "the judge's address named, no rule written: Ryntra's judge does not read it");
  const farRule = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: DECIDES + 3_600 });
  const farOrigin = { ...origin, rule: farRule, ruleHash: ruleHash(farRule) };
  assert.equal(judgeOf(ours, JUDGE, farOrigin), "other", "a rule's minute far from the market's end is not one Ryntra's judge reads");
  const early = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: MARKET_END - 60 });
  assert.equal(judgeOf(ours, JUDGE, { ...origin, rule: early, ruleHash: ruleHash(early) }), "other", "a market still trading at its rule's minute is not one Ryntra's judge reads");
  const far = pariView({ vault: vaultOf(named), market: null, collateral: coin, origin: farOrigin, judge: JUDGE, wallet: null, now: COMMIT_END - 10 });
  assert.deepEqual([far.judge, far.decidesAt], ["other", DECIDES + 3_600], "the minute shown is the rule's, never one guessed from the market's end");

  const marks = pariView({ vault: vaultOf({ name: [...Buffer.from("Who\u202ewins?", "utf8")] }), market: null, collateral: coin, origin: NO_ORIGIN, judge: JUDGE, wallet: null, now: COMMIT_END - 10 });
  assert.equal(marks.name, "Whowins?", "a direction mark from the chain is taken out of the name a screen shows");
});

test("the launch's rent: held for the launch, then the creator's again — less what the judge's launch spent", () => {
  const rent = { rule: null, ruleHash: null, launchRent: { paidBy: CREATOR, lamports: 35_682_160n } };
  const L = "35682160";
  assert.equal(launchRentOf(vaultOf(), NO_ORIGIN, null, "collecting"), null, "the creator launches it: no rent put aside");
  assert.deepEqual(launchRentOf(vaultOf(), rent, null, "collecting"), { paidBy: CREATOR, lamports: L, due: "launch", spent: null, withJudge: L });
  assert.deepEqual(launchRentOf(vaultOf(), rent, null, "ready"), { paidBy: CREATOR, lamports: L, due: "launch", spent: null, withJudge: L });
  assert.deepEqual(launchRentOf(vaultOf(), rent, null, "stuck"), { paidBy: CREATOR, lamports: L, due: "back", spent: null, withJudge: L }, "it can never start: all of it back");
  const launched = vaultOf(LAUNCHED);
  assert.deepEqual(launchRentOf(launched, rent, { by: JUDGE, spentLamports: 35_428_846n }, "live"), { paidBy: CREATOR, lamports: L, due: "back", spent: "35428846", withJudge: "253314" }, "the judge launched: what the launch left");
  assert.deepEqual(launchRentOf(launched, rent, { by: CREATOR, spentLamports: 35_428_846n }, "live"), { paidBy: CREATOR, lamports: L, due: "back", spent: null, withJudge: L }, "the creator launched it: all of it back");
  assert.deepEqual(launchRentOf(launched, rent, { by: JUDGE, spentLamports: 40_000_000n }, "live").withJudge, "0", "a launch that cost more leaves nothing, never a debt");
  assert.deepEqual(launchRentOf(launched, rent, null, "live"), { paidBy: CREATOR, lamports: L, due: "back", spent: null, withJudge: null }, "the launch not read yet");
});

/* ------------------------------------------------------------------ the byte check */

const AT = Date.UTC(2026, 11, 8, 16) / 1000;
const RULE = priceRule({ asset: "SOL", kind: "price_above", threshold: "75.00", at: AT });

const OPEN_ARGS = { vaultId: VAULT_ID, name: ruleName(RULE), commitSeconds: 3_600, marketSeconds: 82_770, minTotal: USDC(2), lpBps: 5_000, resolver: JUDGE, allowlist: [], voidGraceSeconds: 7_200 };
const openPlan = ({ args = {}, ...over } = {}) => ({
  kind: "open",
  owner: CREATOR,
  collateralMint: USDC_MINT,
  args: { ...OPEN_ARGS, ...args },
  side: "yes",
  amount: USDC(70),
  memo: pariMemo(ruleHash(RULE)),
  prepay: { to: JUDGE, lamports: BigInt(LAUNCH_PREPAY_LAMPORTS) },
  ...over,
});

const LIVE = () => vaultOf(LAUNCHED);
const plans = () => [
  openPlan(),
  openPlan({ memo: null, prepay: null, args: { resolver: CREATOR } }),
  { kind: "commit", owner: BOB, vault: vaultOf(), side: "no", amount: USDC(30) },
  { kind: "launch", owner: JUDGE, vault: vaultOf(), marketId: MARKET_ID },
  { kind: "resolve", owner: JUDGE, vault: LIVE(), side: "no" },
  { kind: "claim", owner: BOB, vault: LIVE(), settle: true },
  { kind: "claim", owner: BOB, vault: LIVE(), settle: false },
  { kind: "refund", owner: BOB, vault: vaultOf() },
  { kind: "void", owner: BOB, vault: LIVE() },
];

const transactionOf = (bytes) => VersionedTransaction.deserialize(bytes);

test("every plan's own bytes pass the check — and a payout may open the wallet's own collateral account first", () => {
  for (const plan of plans()) {
    const bytes = pariBytes(plan, true, BLOCKHASH, BUDGET);
    assert.ok(bytes.length <= MAX_TX_BYTES);
    assert.deepEqual(checkPari(bytes, plan), { ok: true }, plan.kind);
    const opening = pariBytes(plan, false, BLOCKHASH, BUDGET);
    assert.deepEqual(checkPari(opening, plan), { ok: true }, `${plan.kind} with an opening`);
    const opens = transactionOf(opening).message.compiledInstructions.some((ix) => transactionOf(opening).message.staticAccountKeys[ix.programIdIndex].toBase58() === ASSOCIATED_TOKEN_PROGRAM_ID);
    assert.equal(opens, PAYS_OUT.includes(plan.kind), `${plan.kind}: an opening only on a payout`);
  }
  const fullest = openPlan({ args: { allowlist: Array.from({ length: 8 }, (_, i) => addressOf(80 + i)), name: "x".repeat(64) } });
  assert.deepEqual(checkPari(pariBytes(fullest, true, BLOCKHASH, BUDGET), fullest), { ok: true }, "eight invited, a 64-byte name, the memo and the prepay fit one transaction");
  assert.equal(collateralOf(plans()[2]), USDC_MINT);
});

test("the open is the vault, the rule's memo, the creator's stake into its own bank, and the rent put aside — in that order", () => {
  const plan = openPlan();
  const ixs = planInstructions(plan);
  assert.deepEqual(
    ixs.map((ix) => ix.programId.toBase58()),
    [PM_AMM_PROGRAM_ID, "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", PM_AMM_PROGRAM_ID, SYSTEM_PROGRAM_ID],
  );
  assert.equal(Buffer.from(ixs[1].data).toString("utf8"), pariMemo(ruleHash(RULE)));
  assert.equal(ixs[2].keys[2].pubkey.toBase58(), vaultCollateralAddress(VAULT, USDC_MINT), "the stake goes to this vault's bank");
  assert.equal(ixs[2].keys[3].pubkey.toBase58(), ata(USDC_MINT, CREATOR), "from the creator's own account");
  assert.equal(ixs[3].keys[1].pubkey.toBase58(), JUDGE);
  assert.ok(LAUNCH_PREPAY_LAMPORTS > LAUNCH_RENT_LAMPORTS);
});

test("the check refuses anything that is not exactly the plan", () => {
  const commit = { kind: "commit", owner: BOB, vault: vaultOf(), side: "no", amount: USDC(30) };
  const claim = { kind: "claim", owner: BOB, vault: LIVE(), settle: false };
  const open = openPlan();
  const sealed = (owner, instructions, budget = BUDGET) => seal(owner, BLOCKHASH, budget, instructions);
  const reason = (bytes, plan) => checkPari(bytes, plan).reason;
  const own = (vault = VAULT) => ({ signer: BOB, betVault: vault, vaultCollateral: vaultCollateralAddress(vault, USDC_MINT), userCollateral: ata(USDC_MINT, BOB), position: betPositionAddress(vault, BOB) });

  assert.equal(reason(sealed(BOB, [claimBetIx({ ...own(), userCollateral: ata(USDC_MINT, STRANGER) }), markIx()]), claim), "ACCOUNTS", "a payout to anyone but the wallet");
  assert.equal(reason(sealed(BOB, [claimBetIx({ ...own(), position: betPositionAddress(VAULT, CAROL) }), markIx()]), claim), "ACCOUNTS", "someone else's position");
  assert.equal(reason(sealed(BOB, [betCommitIx(own(betVaultAddress(8n)), "no", USDC(30)), markIx()]), commit), "ACCOUNTS", "a stake into another vault");
  assert.equal(reason(sealed(BOB, [betCommitIx({ ...own(), vaultCollateral: ata(USDC_MINT, STRANGER) }, "no", USDC(30)), markIx()]), commit), "ACCOUNTS", "a stake to a bank that is not the vault's");
  assert.equal(reason(sealed(BOB, [betCommitIx(own(), "no", USDC(31)), markIx()]), commit), "TERMS", "another amount");
  assert.equal(reason(sealed(BOB, [betCommitIx(own(), "yes", USDC(30)), markIx()]), commit), "TERMS", "the other side");
  assert.equal(reason(sealed(BOB, [...planInstructions(commit), SystemProgram.transfer({ fromPubkey: new PublicKey(BOB), toPubkey: new PublicKey(STRANGER), lamports: 1 })]), commit), "SHAPE", "an extra transfer");
  assert.equal(reason(sealed(BOB, [memoIx("hello"), ...planInstructions(commit)]), commit), "SHAPE", "a second memo beside the mark");
  assert.equal(reason(sealed(BOB, planInstructions(commit).slice(0, -1)), commit), "SHAPE", "Ryntra's mark left out");
  assert.equal(reason(sealed(BOB, [...planInstructions(commit).slice(0, -1), memoIx("ryntra:via:2")]), commit), "TERMS", "a mark that is not Ryntra's");
  assert.equal(reason(sealed(BOB, [createAtaIdempotentIx(BOB, ata(USDC_MINT, BOB), BOB, USDC_MINT), ...planInstructions(commit)]), commit), "TOKEN_ACCOUNT", "a stake opens no account");
  assert.equal(reason(sealed(BOB, [createAtaIdempotentIx(BOB, ata(USDC_MINT, STRANGER), STRANGER, USDC_MINT), ...planInstructions(claim)]), claim), "TOKEN_ACCOUNT", "an opening for someone else");
  assert.equal(reason(sealed(STRANGER, planInstructions(commit)), commit), "PAYER");
  assert.equal(reason(sealed(BOB, [...planInstructions(commit), SystemProgram.transfer({ fromPubkey: new PublicKey(STRANGER), toPubkey: new PublicKey(BOB), lamports: 1 })]), commit), "SIGNERS");
  assert.equal(reason(sealed(BOB, planInstructions(commit), { units: 1_400_000, microLamports: 10_000_000 }), commit), "BUDGET");
  assert.equal(
    reason(new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(BOB), recentBlockhash: BLOCKHASH, instructions: [...planInstructions(commit), unitLimitIx(100_000)] }).compileToV0Message()).serialize(), commit),
    "SHAPE",
    "the compute budget comes first",
  );

  const prepayElsewhere = sealed(CREATOR, planInstructions(openPlan({ prepay: { to: STRANGER, lamports: BigInt(LAUNCH_PREPAY_LAMPORTS) } })));
  assert.equal(reason(prepayElsewhere, open), "ACCOUNTS", "the rent goes to the judge the ticket named, no one else");
  assert.equal(reason(sealed(CREATOR, planInstructions(openPlan({ prepay: { to: JUDGE, lamports: 10n ** 9n } }))), open), "TERMS", "and not a lamport more");
  assert.equal(reason(sealed(CREATOR, planInstructions(openPlan({ memo: pariMemo("0".repeat(64)) }))), open), "TERMS", "another rule's memo");
  assert.equal(reason(sealed(CREATOR, planInstructions(openPlan({ args: { resolver: STRANGER } }))), open), "TERMS", "another resolver");
  assert.equal(reason(sealed(CREATOR, planInstructions(openPlan({ memo: null }))), open), "PROGRAM", "the rule's memo left out for the mark");

  const legacy = new Transaction({ feePayer: new PublicKey(BOB), recentBlockhash: BLOCKHASH }).add(...planInstructions(commit)).serialize({ requireAllSignatures: false, verifySignatures: false });
  assert.equal(reason(legacy, commit), "VERSION");
  const table = new AddressLookupTableAccount({
    key: new PublicKey(STRANGER),
    state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: undefined, addresses: [new PublicKey(vaultCollateralAddress(VAULT, USDC_MINT))] },
  });
  const looked = new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(BOB), recentBlockhash: BLOCKHASH, instructions: [unitLimitIx(100_000), ...planInstructions(commit)] }).compileToV0Message([table])).serialize();
  assert.equal(reason(looked, commit), "LOOKUP_TABLE");

  const flipped = transactionOf(pariBytes(commit, true, BLOCKHASH, BUDGET));
  flipped.message.header.numReadonlyUnsignedAccounts -= 1;
  assert.equal(reason(flipped.serialize(), commit), "ACCOUNTS", "a read-only account turned writable");

  assert.equal(reason(Uint8Array.from([1, 2, 3]), commit), "SHAPE");
  assert.equal(reason(pariBytes(commit, true, BLOCKHASH, BUDGET), { kind: "resolve", owner: BOB, vault: vaultOf(), side: "no" }), "TERMS", "a plan that cannot build");
});

test("every pari action carries one memo: Ryntra's mark, or on an opening with a rule, the rule's memo", () => {
  for (const plan of plans()) {
    const memos = planInstructions(plan).filter((ix) => ix.programId.toBase58() === MEMO_PROGRAM_ID);
    assert.equal(memos.length, 1, plan.kind);
    assert.equal(memos[0].keys.length, 0, "a memo of no accounts");
    const want = plan.kind === "open" && plan.memo !== null ? plan.memo : RYNTRA_MARK;
    assert.equal(Buffer.from(memos[0].data).toString("utf8"), want, plan.kind);
    assert.deepEqual(checkPari(pariBytes(plan, true, BLOCKHASH, BUDGET), plan), { ok: true }, plan.kind);
  }
});

/* ------------------------------------------------------------------ terms and the seal */

const HASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

test("terms carry every figure, travel as JSON, and rebuild the same plan against the vault as read", () => {
  for (const plan of plans()) {
    const terms = termsOf(plan, HASH, plan.kind === "open" ? AT : null);
    assert.equal(terms.blockhash, HASH, plan.kind);
    const wire = JSON.parse(JSON.stringify(terms));
    const read = readPariTerms(wire);
    assert.deepEqual(read, terms, plan.kind);
    const back = planOf(read, plan.kind === "open" ? null : plan.vault);
    assert.deepEqual(
      planInstructions(back).map((ix) => [ix.programId.toBase58(), ix.keys.map((k) => k.pubkey.toBase58()), [...ix.data]]),
      planInstructions(plan).map((ix) => [ix.programId.toBase58(), ix.keys.map((k) => k.pubkey.toBase58()), [...ix.data]]),
      plan.kind,
    );
  }
  assert.deepEqual(["open", "commit", "launch", "resolve", "claim", "refund", "void"].filter(isPariNewRisk), ["open", "commit"]);
  const commit = termsOf(plans()[2], HASH);
  assert.equal(planOf(commit, vaultOf({ vault_id: 8n })), null, "another vault");
  assert.equal(planOf(commit, null), null);
  const open = termsOf(openPlan(), HASH, AT);
  assert.equal(open.decidesAt, AT);
  assert.equal(planOf(open, vaultOf()), null, "an opening finds no vault there");
  assert.equal(readPariTerms({ ...commit, extra: 1 }), null);
  assert.equal(readPariTerms({ ...commit, amount: 30 }), null);
  assert.equal(readPariTerms({ ...commit, amount: "18446744073709551616" }), null);
  assert.equal(readPariTerms({ ...commit, kind: "swap" }), null);
  assert.equal(readPariTerms({ ...open, prepay: { to: JUDGE } }), null);
  assert.equal(readPariTerms({ ...open, decidesAt: "soon" }), null);
  assert.equal(readPariTerms({ ...commit, blockhash: undefined }), null, "terms without their blockhash are no terms");
  assert.equal(readPariTerms({ ...commit, blockhash: "0OIl" }), null);
  assert.deepEqual(readPariTerms({ ...open, decidesAt: null }), { ...open, decidesAt: null }, "an event has no deciding minute");
  assert.notEqual(canonicalPariTerms(commit), canonicalPariTerms({ ...commit, side: "yes" }));
  assert.notEqual(canonicalPariTerms(commit), canonicalPariTerms({ ...commit, blockhash: "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM" }), "another blockhash is another transaction");
});

test("a pari's seal opens only as a pari's, only fresh, only unchanged", () => {
  const env = { BETA_TOKEN_SECRET: "test-key" };
  const terms = termsOf(plans()[5], HASH);
  const sealed = sealPari(terms, 1_000, env);
  assert.deepEqual(openPari(sealed, 999, env), { ok: true, terms, until: 1_000 });
  assert.deepEqual(openPari(sealed, 1_001, env), { ok: false, reason: "AGED" });
  const [, tag] = sealed.split(".");
  const forged = `${Buffer.from(JSON.stringify({ terms: { ...terms, owner: STRANGER }, until: 1_000 })).toString("base64url")}.${tag}`;
  assert.deepEqual(openPari(forged, 0, env), { ok: false, reason: "SEAL" });
  assert.deepEqual(openPari(sealed, 0, { BETA_TOKEN_SECRET: "another" }), { ok: false, reason: "SEAL" });
  assert.equal(sealPari(terms, 1_000, {}), null);

  const address = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
  const mainnet = decodeMarket(address, Buffer.from(MARKETS.accounts[address], "base64"));
  const action = actionTermsOf({ kind: "resolve", creator: mainnet.authority, market: mainnet, side: "no" });
  const actionSeal = sealAction(action, 1_000, env);
  assert.equal(openAction(actionSeal, 0, env).ok, true);
  assert.deepEqual(openPari(actionSeal, 0, env), { ok: false, reason: "SEAL" }, "an action's seal opens no pari");
  assert.deepEqual(openAction(sealed, 0, env), { ok: false, reason: "SEAL" }, "a pari's seal opens no action");
});

/* ------------------------------------------------------------------ the launched market is an ordinary market */

test("a pari's market trades as any market: the creator's half of the fee goes to the vault's own bank", () => {
  const address = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
  const mainnet = decodeMarket(address, Buffer.from(MARKETS.accounts[address], "base64"));
  const pari = { ...mainnet, authority: VAULT };
  const bytes = tradeBytes({ owner: CAROL, market: pari, kind: "buy", side: "yes", amountIn: USDC(20), minOutput: USDC(25), exist: { collateral: true, yes: false, no: false }, blockhash: BLOCKHASH, budget: budgetFor(300_000) });
  const tx = transactionOf(bytes);
  const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
  const swap = tx.message.compiledInstructions.find((ix) => keys[ix.programIdIndex] === PM_AMM_PROGRAM_ID);
  assert.equal(keys[swap.accountKeyIndexes[10]], vaultCollateralAddress(VAULT, mainnet.collateralMint), "the creator's account is the vault's bank");
  assert.deepEqual(checkPersonTransaction(bytes, { kind: "buy", owner: CAROL, market: pari, side: "yes", amountIn: USDC(20), leastOut: USDC(25) }), { ok: true });
  assert.equal(marketKeys(address).market, address);
});
