// Run from repo root: node --test lib/predictions/pm-amm/pm-amm-actions.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { signAsync } from "@noble/ed25519";
import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { ACTION_KINDS, canonicalTerms, checkAction, coinAmount, creationMemo, creationProblem, DEFAULT_TOLERANCE_BPS, intentOf, isNewRisk, lettersOf, marketName, priceMoved, PROGRAM_FACTS, questionInMemo, readTerms, smallestDeposit, termsOf, textRefusal } from "./action.ts";
import { forgetNotes, withWholeQuestions } from "./question.server.ts";
import { acceptAction, actionRefusal, actionTicket } from "./action.server.ts";
import { addBytes, budgetFor, claimBytes, collectBytes, createBytes, MAX_TX_BYTES, redeemBytes, residualsBytes, resolveBytes, withdrawBytes } from "./build.ts";
import { checkCreatorTransaction, checkPersonTransaction, checkPoolTransaction } from "./check.ts";
import { GROUP_ACCOUNT_SIZE, GROUP_DISCRIMINATOR, IX, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, SWAP_DIRECTION, USDC_MINT } from "./constants.ts";
import { judgeAction, movesOf } from "./effects.ts";
import {
  claimLpResidualsIx,
  claimWinningsIx,
  createAtaIdempotentIx,
  creationMemoIn,
  depositLiquidityIx,
  initializeMarketIx,
  readDeposit,
  readRedeem,
  readWithdraw,
  readResolveGroupLeg,
  redeemPairIx,
  resolveGroupLegIx,
  resolveMarketIx,
  shownText,
  swapIx,
  textProblem,
  unitLimitIx,
  withdrawLiquidityIx,
} from "./ix.ts";
import { ata, cascadeFor, daoFeeAccount, decodeGroup, decodeMarket, LP_POSITION_DISCRIMINATOR, lpHolding, lpPositionAddress, marketAddress, marketKeys, metadataAddress, resultOf } from "./market.ts";
import { capitalPhi, depositPrice, estimateDeposit, expectedLossPerDay, phi, phiInverse, poolNow, poolValue, reservesAt } from "./math.ts";
import { groupView, lpView } from "./pool.server.ts";
import { openAction, sealAction } from "./seal.server.ts";

/* Any wallet creates a market, names its result and collects; liquidity in and out; a pair redeemed. The bytes of each
   are held to the program's own interface, to the terms of their ticket, and to the wallet's own signature. */

const fixture = JSON.parse(readFileSync(new URL("./fixtures/markets-mainnet.json", import.meta.url), "utf8"));
const IDL = JSON.parse(readFileSync(new URL("./fixtures/idl-instructions.json", import.meta.url), "utf8"));
const OPEN_ADDRESS = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const RESOLVED_ADDRESS = "GaQNugHPuNbKCUmtn5SA6UZjU6MaJ22FA91nNEPNkmBP";
const marketFrom = (address) => decodeMarket(address, Buffer.from(fixture.accounts[address], "base64"));
const MARKET = marketFrom(OPEN_ADDRESS);
const RESOLVED = marketFrom(RESOLVED_ADDRESS);
const PERSON = "5fyDQGEkupmkacUwG1CSmzfL7e1AUA2uUe7VgvuH63Xx";
const STRANGER = "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho";
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW_IN_MARKET = MARKET.endTs - 86_400;
const ONE = 1n << 48n;
const KEYS = marketKeys(OPEN_ADDRESS);
const ALL = { collateral: true, yes: true, no: true };

const anchor = (preimage) => [...createHash("sha256").update(preimage).digest().subarray(0, 8)];
const camel = (snake) => snake.replace(/_(\w)/g, (_, c) => c.toUpperCase());

/** The same message with one more instruction or another account list — what a tampered build looks like. */
function rebuilt(bytes, change) {
  const decompiled = TransactionMessage.decompile(VersionedTransaction.deserialize(bytes).message);
  change(decompiled);
  return new VersionedTransaction(decompiled.compileToV0Message()).serialize();
}
const ownIxs = (bytes) => {
  const message = VersionedTransaction.deserialize(bytes).message;
  return message.compiledInstructions.filter((c) => message.staticAccountKeys[c.programIdIndex].toBase58() === PM_AMM_PROGRAM_ID);
};

/* ------------------------------------------------------------------ the program's own interface */

test("every instruction the adapter writes is the program's own: name, arguments, accounts in order, who signs and what is written", () => {
  assert.equal(IDL.address, PM_AMM_PROGRAM_ID);
  const swapAccounts = { signer: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: KEYS.yesMint, noMint: KEYS.noMint, vault: KEYS.vault, userCollateral: ata(USDC_MINT, PERSON), userYes: ata(KEYS.yesMint, PERSON), userNo: ata(KEYS.noMint, PERSON) };
  const lp = lpPositionAddress(OPEN_ADDRESS, PERSON);
  const built = {
    swap: swapIx({ ...swapAccounts, daoCollateral: daoFeeAccount(USDC_MINT), creatorCollateral: ata(USDC_MINT, MARKET.authority, true) }, "UsdcToYes", 7n, 5n),
    claim_winnings: claimWinningsIx(swapAccounts),
    initialize_market: initializeMarketIx({ authority: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: KEYS.yesMint, noMint: KEYS.noMint, vault: KEYS.vault, yesMetadata: metadataAddress(KEYS.yesMint), noMetadata: metadataAddress(KEYS.noMint) }, 9n, 1_800_000_000, "Q?", 6_000),
    deposit_liquidity: depositLiquidityIx({ signer: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, vault: KEYS.vault, userCollateral: swapAccounts.userCollateral, lpPosition: lp }, 11n),
    resolve_market: resolveMarketIx(PERSON, OPEN_ADDRESS, "no"),
    claim_lp_residuals: claimLpResidualsIx({ signer: PERSON, market: OPEN_ADDRESS, yesMint: KEYS.yesMint, noMint: KEYS.noMint, lpPosition: lp, userYes: swapAccounts.userYes, userNo: swapAccounts.userNo }),
    withdraw_liquidity: withdrawLiquidityIx({ signer: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: KEYS.yesMint, noMint: KEYS.noMint, lpPosition: lp, userYes: swapAccounts.userYes, userNo: swapAccounts.userNo }, 13n * ONE),
    redeem_pair: redeemPairIx(swapAccounts, 17n),
    resolve_group_leg: resolveGroupLegIx(STRANGER, OPEN_ADDRESS, 3),
  };
  const size = { u8: 1, u16: 2, u64: 8, i64: 8, u128: 16, SwapDirection: 1, Side: 1 };
  assert.deepEqual(Object.keys(built).sort(), Object.keys(IDL.instructions).sort());
  for (const [name, ix] of Object.entries(built)) {
    const spec = IDL.instructions[name];
    assert.deepEqual(anchor(`global:${name}`), spec.discriminator, `${name}: the IDL's discriminator is Anchor's`);
    assert.deepEqual([...IX[camel(name)]], spec.discriminator, `${name}: discriminator`);
    assert.deepEqual([...ix.data.subarray(0, 8)], spec.discriminator, `${name}: data starts with it`);
    assert.equal(ix.programId.toBase58(), PM_AMM_PROGRAM_ID);
    assert.equal(ix.keys.length, spec.accounts.length, `${name}: account count`);
    spec.accounts.forEach((account, i) => {
      assert.equal(ix.keys[i].isSigner, account.signer, `${name}.${account.name}: signer`);
      assert.equal(ix.keys[i].isWritable, account.writable, `${name}.${account.name}: writable`);
      if (account.address) assert.equal(ix.keys[i].pubkey.toBase58(), account.address, `${name}.${account.name}: fixed address`);
    });
    const fixed = spec.args.filter((a) => a.type !== "string").reduce((sum, a) => sum + size[a.type], 0);
    const text = spec.args.some((a) => a.type === "string") ? 4 + 2 : 0;
    assert.equal(ix.data.length, 8 + fixed + text, `${name}: argument bytes`);
  }
  assert.equal(built.swap.data[8], SWAP_DIRECTION.UsdcToYes);
  assert.equal(built.swap.data.readBigUInt64LE(9), 7n);
  assert.equal(built.swap.data.readBigUInt64LE(17), 5n);
  assert.equal(readDeposit(built.deposit_liquidity.data), 11n);
  assert.equal(readWithdraw(built.withdraw_liquidity.data), 13n * ONE, "shares are u128, little-endian");
  assert.equal(readRedeem(built.redeem_pair.data), 17n);
  assert.equal(built.resolve_market.data[8], 1, "Side::No");
  assert.equal(readResolveGroupLeg(built.resolve_group_leg.data), 3);
  assert.deepEqual(built.resolve_group_leg.keys.map((k) => k.pubkey.toBase58()), [STRANGER, OPEN_ADDRESS], "the group, then the outcome's market; no signer of its own");
  assert.throws(() => resolveGroupLegIx(STRANGER, OPEN_ADDRESS, 256), RangeError);
  assert.deepEqual(anchor("account:GroupMarket"), [...GROUP_DISCRIMINATOR]);
  assert.deepEqual(IDL.accounts.GroupMarket, [...GROUP_DISCRIMINATOR]);
  assert.deepEqual(IDL.accounts.LpPosition, [...LP_POSITION_DISCRIMINATOR]);
  assert.throws(() => withdrawLiquidityIx({ signer: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: KEYS.yesMint, noMint: KEYS.noMint, lpPosition: lp, userYes: swapAccounts.userYes, userNo: swapAccounts.userNo }, 0n), RangeError);
});

test("the program's own refusals are said in one line each", () => {
  const said = (code) => actionRefusal([`Program log: AnchorError occurred. Error Code: ${code}. Error Number: 6000.`], null);
  for (const code of ["NoResidualsToClaim", "Unauthorized", "MarketNotExpired", "LegMustCascadeResolve", "InvalidDuration", "InvalidName", "InvalidPrice", "InvalidBudget", "InsufficientLiquidity"]) {
    assert.ok(IDL.errors.some((e) => e.name === code), `${code} is the program's`);
    assert.equal(said(code).ok, false);
    assert.ok(!said(code).message.includes(code), `${code} is said in words`);
    assert.ok(said(code).message.length <= 120);
  }
  assert.equal(said("Unauthorized").code, "FORBIDDEN");
  assert.equal(actionRefusal(["Allocate: account Address { address: X, base: None } already in use"], null).code, "QUOTE_EXPIRED");
  assert.equal(actionRefusal(["Program log: Error: insufficient funds"], null).message, "Not enough balance for this amount.");
});

/* ------------------------------------------------------------------ reads */

function lpBytes(owner, market, { shares, deposited = 0n, yesCheckpoint = 0n, noCheckpoint = 0n, excessYes = 0n, excessNo = 0n }) {
  const data = Buffer.alloc(145);
  Buffer.from(LP_POSITION_DISCRIMINATOR).copy(data, 0);
  new PublicKey(owner).toBuffer().copy(data, 8);
  new PublicKey(market).toBuffer().copy(data, 40);
  const u128 = (value, at) => {
    data.writeBigUInt64LE(value & ((1n << 64n) - 1n), at);
    data.writeBigUInt64LE(value >> 64n, at + 8);
  };
  u128(shares, 72);
  data.writeBigUInt64LE(deposited, 88);
  u128(yesCheckpoint, 96);
  u128(noCheckpoint, 112);
  data.writeBigUInt64LE(excessYes, 129);
  data.writeBigUInt64LE(excessNo, 137);
  return data;
}

test("a market's counters and an LP position read from their bytes; a position's holding is its residuals and its part of the reserves", async () => {
  const { decodeLpPosition } = await import("./market.ts");
  assert.equal(typeof MARKET.releasedYes, "bigint");
  assert.equal(MARKET.unclaimedExcessYes >= 0n && MARKET.unclaimedExcessNo >= 0n, true);
  const market = { ...MARKET, totalLpShares: 40_000_000n * ONE, reserveYes: 8_000_000n * ONE, reserveNo: 20_000_000n * ONE, cumYesPerShare: ONE / 2n, cumNoPerShare: ONE / 4n };
  const lp = decodeLpPosition(lpBytes(PERSON, OPEN_ADDRESS, { shares: 10_000_000n * ONE, deposited: 12_000_000n, yesCheckpoint: ONE / 10n, excessYes: 5n }));
  assert.equal(lp.deposited, 12_000_000n);
  const holding = lpHolding(market, lp);
  assert.deepEqual(holding.pending, { yes: 4_000_005n, no: 2_500_000n });
  assert.equal(holding.yes, 4_000_005n + 2_000_000n, "a quarter of the «Yes» reserve");
  assert.equal(holding.no, 2_500_000n + 5_000_000n);
  assert.equal(holding.shareBps, 2_500);
  const view = lpView(market, lp, NOW_IN_MARKET);
  assert.deepEqual([view.shares, view.deposited, view.pairs, view.ifYes, view.ifNo], ["10000000", "12000000", "6000005", "6000005", "7500000"]);
  const yes = poolNow(market, NOW_IN_MARKET).yes;
  assert.ok(Math.abs(Number(view.value) - (6_000_005 * yes + 7_500_000 * (1 - yes))) <= 1);
  assert.deepEqual(lpHolding({ ...market, totalLpShares: 0n }, lp).shareBps, 0);
});

test("a group reads as one event with its outcomes", () => {
  const data = Buffer.alloc(GROUP_ACCOUNT_SIZE);
  Buffer.from(GROUP_DISCRIMINATOR).copy(data, 0);
  new PublicKey(STRANGER).toBuffer().copy(data, 8);
  data.writeBigUInt64LE(77n, 40);
  data.writeBigInt64LE(BigInt(MARKET.startTs), 48);
  data.writeBigInt64LE(BigInt(MARKET.endTs), 56);
  data[64] = 3;
  new PublicKey(OPEN_ADDRESS).toBuffer().copy(data, 65);
  new PublicKey(RESOLVED_ADDRESS).toBuffer().copy(data, 65 + 32);
  const tail = 65 + 32 * 32;
  data[tail + 1] = 255;
  Buffer.from("Who wins?").copy(data, tail + 3);
  const group = decodeGroup("G1", data);
  assert.deepEqual([group.authority, group.groupId, group.name, group.resolved, group.winningLeg, group.cancelled], [STRANGER, 77n, "Who wins?", false, null, false]);
  assert.deepEqual(group.legs, [OPEN_ADDRESS, RESOLVED_ADDRESS, null]);
  const view = groupView(group, new Map([[OPEN_ADDRESS, MARKET]]), NOW_IN_MARKET);
  assert.equal(view.status, "open");
  assert.deepEqual(view.legs.map((leg) => [leg.index, leg.market, leg.label, leg.won]), [[0, OPEN_ADDRESS, MARKET.name, null], [1, RESOLVED_ADDRESS, null, null], [2, null, null, null]]);
  assert.equal(view.priceSum, null, "not every outcome has a price");
  data[tail] = 1;
  data[tail + 1] = 1;
  const won = groupView(decodeGroup("G1", data), new Map(), MARKET.endTs + 1);
  assert.deepEqual([won.status, won.legs.map((leg) => leg.won)], ["resolved", [false, true, false]]);
  data[tail + 1] = 255;
  assert.equal(groupView(decodeGroup("G1", data), new Map(), MARKET.endTs + 1).status, "cancelled");
  assert.equal(decodeGroup("G1", Buffer.alloc(GROUP_ACCOUNT_SIZE)), null);
  assert.equal(decodeGroup("G1", data.subarray(0, 443)), null);
});

/* ------------------------------------------------------------------ quotes against the program's reference maths */

/* The SDK's own estimate of a follow-up deposit (`packages/sdk/src/math.ts`, `simulateLpDeposit` and `poolValue`, MIT),
   written out here as the reference the adapter's figures are held to. */
function sdkDeposit(amount, price, lEff, totalShares) {
  const u = phiInverse(price);
  const cY = u * price + phi(u);
  const cMax = Math.max(cY - u, cY);
  const added = amount / cMax;
  const newShares = (totalShares * added) / lEff;
  return { newShares, part: newShares / (totalShares + newShares), newPoolValue: (lEff + added) * phi(u) };
}

test("a deposit's estimate is the program's: liquidity added so the larger reserve grows by the deposit, shares by the liquidity added", () => {
  const pool = poolNow(MARKET, NOW_IN_MARKET);
  const amount = 25_000_000n;
  const estimate = estimateDeposit(MARKET, NOW_IN_MARKET, amount);
  const total = Number(MARKET.totalLpShares / ONE);
  const sdk = sdkDeposit(Number(amount), pool.yes, pool.l, total);
  assert.ok(Math.abs(estimate.shares - sdk.newShares) / sdk.newShares < 1e-6, "shares as the SDK counts them");
  assert.ok(Math.abs(estimate.part - sdk.part) < 1e-6);
  assert.ok(Math.abs(estimate.value + poolValue(pool) - sdk.newPoolValue) / sdk.newPoolValue < 1e-6, "pool value after is L·φ(u)");
  assert.equal(estimate.yes, pool.yes, "a deposit does not move the price");

  /* The larger reserve grows by exactly the deposit; the other side's shortfall is the surplus the position is owed. */
  const u = (pool.y - pool.x) / pool.l;
  const added = estimate.liquidityAfter - pool.l;
  const grown = reservesAt(u, added);
  assert.ok(Math.abs(Math.max(grown.x, grown.y) - Number(amount)) < 1);
  assert.ok(Number(estimate.excessYes) + Number(estimate.excessNo) > 0);
  assert.ok(Math.abs(Number(estimate.excessYes) - Math.max(0, Number(amount) - grown.x)) <= 1);
  assert.ok(Math.abs(Number(estimate.excessNo) - Math.max(0, Number(amount) - grown.y)) <= 1);

  /* A first deposit at the creator's opening price: one share a raw unit, the whole pool, and at 50 % no surplus. */
  const empty = { ...MARKET, lZero: 0n, totalLpShares: 0n, reserveYes: 0n, reserveNo: 0n };
  const even = estimateDeposit({ ...empty, initialPriceBps: 5_000 }, NOW_IN_MARKET, 10_000_000n);
  assert.deepEqual([even.shares, even.part, even.excessYes, even.excessNo], [10_000_000, 1, 0n, 0n]);
  assert.ok(Math.abs(even.value - 10_000_000) < 1, "at 50 % the pool is worth the deposit");
  const skew = estimateDeposit({ ...empty, initialPriceBps: 7_000 }, NOW_IN_MARKET, 10_000_000n);
  assert.equal(skew.excessNo, 0n, "«No» is the larger reserve above 50 %");
  assert.ok(skew.excessYes > 0n && skew.value < 10_000_000);
  assert.ok(Math.abs(capitalPhi(phiInverse(0.7)) - 0.7) < 1e-9 && Math.abs(phiInverse(0.5)) < 1e-6);
  assert.equal(estimateDeposit(MARKET, MARKET.endTs, amount), null, "nothing is added past the end");
  assert.equal(estimateDeposit(RESOLVED, RESOLVED.endTs - 10, amount), null);

  /* The paper's rate of loss: V / (2·(T − t)) a second; over the last day it is half the pool. */
  assert.ok(Math.abs(expectedLossPerDay(pool, 10 * 86_400) - poolValue(pool) / 20) < 1e-6);
  assert.ok(Math.abs(expectedLossPerDay(pool, 3_600) - poolValue(pool) / 2) < 1e-6);
  assert.equal(expectedLossPerDay(pool, 0), 0);
  /* The paper's half is an expectation at an even opening, and is named so; an LP's share of the fee is the program's own nothing. */
  assert.deepEqual([PROGRAM_FACTS.paperExpectation.endValueBps, PROGRAM_FACTS.paperExpectation.atOpeningBps, PROGRAM_FACTS.paperExpectation.exact], [5_000, 5_000, false]);
  assert.equal("expectedEndValueBps" in PROGRAM_FACTS, false);
  assert.match(PROGRAM_FACTS.lpFeeSource, /^program:/);
  assert.equal(PROGRAM_FACTS.depositPriceGuard, false, "the program holds no price on a deposit");
  assert.deepEqual([PROGRAM_FACTS.resolver, PROGRAM_FACTS.oracle, PROGRAM_FACTS.dispute, PROGRAM_FACTS.lpFeeBps, PROGRAM_FACTS.creatorFeeBps], ["creator", false, false, 0, 100]);
});

/* ------------------------------------------------------------------ the byte check, action by action */

const budget = budgetFor(400_000);
const lastOwn = (m) => m.instructions.findLast((ix) => ix.programId.toBase58() === PM_AMM_PROGRAM_ID);
const firstOwn = (m) => m.instructions.find((ix) => ix.programId.toBase58() === PM_AMM_PROGRAM_ID);
const strangerTransfer = (m) => m.instructions.push(SystemProgram.transfer({ fromPubkey: new PublicKey(PERSON), toPubkey: new PublicKey(STRANGER), lamports: 1 }));
const swapOf = (owner) =>
  swapIx(
    { signer: owner, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: KEYS.yesMint, noMint: KEYS.noMint, vault: KEYS.vault, userCollateral: ata(USDC_MINT, owner), userYes: ata(KEYS.yesMint, owner), userNo: ata(KEYS.noMint, owner), daoCollateral: daoFeeAccount(USDC_MINT), creatorCollateral: ata(USDC_MINT, MARKET.authority, true) },
    "YesToUsdc",
    1n,
    1n,
  );

test("liquidity added passes as built; a larger deposit, another market, another's account or anything more is refused", () => {
  const intent = { kind: "add", owner: PERSON, market: MARKET, amount: 5_000_000n };
  const bytes = addBytes(PERSON, MARKET, 5_000_000n, BLOCKHASH, budget);
  assert.deepEqual(checkPoolTransaction(bytes, intent), { ok: true });
  assert.equal(ownIxs(bytes).length, 1);
  assert.equal(checkPoolTransaction(addBytes(PERSON, MARKET, 5_000_001n, BLOCKHASH, budget), intent).reason, "AMOUNT", "more than entered");
  assert.equal(checkPoolTransaction(addBytes(PERSON, MARKET, 4_999_999n, BLOCKHASH, budget), intent).reason, "AMOUNT", "the amount is the ticket's to the unit");
  assert.equal(checkPoolTransaction(addBytes(PERSON, MARKET, 999n, BLOCKHASH, budget), { ...intent, amount: 999n }).reason, "AMOUNT", "below the program's smallest deposit");
  assert.equal(checkPoolTransaction(bytes, { ...intent, market: RESOLVED }).reason, "ACCOUNTS", "another market");
  assert.equal(checkPoolTransaction(bytes, { ...intent, owner: STRANGER }).reason, "PAYER");
  const foreignVault = rebuilt(bytes, (m) => {
    lastOwn(m).keys[3] = { ...lastOwn(m).keys[3], pubkey: new PublicKey(ata(USDC_MINT, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignVault, intent).reason, "ACCOUNTS", "the deposit goes only to the market's vault");
  const foreignPosition = rebuilt(bytes, (m) => {
    lastOwn(m).keys[5] = { ...lastOwn(m).keys[5], pubkey: new PublicKey(lpPositionAddress(OPEN_ADDRESS, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignPosition, intent).reason, "ACCOUNTS", "the shares go only to the signer's position");
  assert.equal(checkPoolTransaction(rebuilt(bytes, strangerTransfer), intent).reason, "PROGRAM");
  assert.equal(checkPoolTransaction(rebuilt(bytes, (m) => m.instructions.push(lastOwn(m))), intent).reason, "SHAPE", "two deposits");
  assert.equal(checkPoolTransaction(rebuilt(bytes, (m) => m.instructions.push(swapOf(PERSON))), intent).reason, "SHAPE", "a trade riding along");
  assert.equal(checkPoolTransaction(rebuilt(bytes, (m) => m.instructions.push({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from("x") })), intent).reason, "TERMS", "one memo only: Ryntra's mark");
  const noMark = (m) => { m.instructions = m.instructions.filter((ix) => ix.programId.toBase58() !== MEMO_PROGRAM_ID); };
  assert.equal(checkPoolTransaction(rebuilt(bytes, noMark), intent).reason, "TERMS", "Ryntra's mark left out");
  assert.equal(checkPoolTransaction(rebuilt(bytes, (m) => { noMark(m); m.instructions.push({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from("ryntra:via:2") }); }), intent).reason, "TERMS", "a mark that is not Ryntra's");
  assert.equal(checkPoolTransaction(bytes, { kind: "redeem", owner: PERSON, market: MARKET, amount: 5_000_000n }).reason, "SHAPE", "a deposit is not a redemption");
});

test("a withdrawal burns the ticket's shares and redeems the ticket's pairs, into the signer's own accounts only", () => {
  const shares = 3_000_000n * ONE;
  const intent = { kind: "withdraw", owner: PERSON, market: MARKET, shares, pairs: 1_200_000n };
  const bytes = withdrawBytes(PERSON, MARKET, shares, 1_200_000n, { collateral: false, yes: false, no: false }, BLOCKHASH, budget);
  assert.deepEqual(checkPoolTransaction(bytes, intent), { ok: true });
  assert.equal(ownIxs(bytes).length, 2);
  const plain = withdrawBytes(PERSON, MARKET, shares, 0n, { collateral: false, yes: true, no: true }, BLOCKHASH, budget);
  assert.deepEqual(checkPoolTransaction(plain, { ...intent, pairs: 0n }), { ok: true });
  assert.equal(VersionedTransaction.deserialize(plain).message.staticAccountKeys.some((k) => k.toBase58() === ata(USDC_MINT, PERSON)), false, "no collateral account is opened when nothing is redeemed");
  assert.equal(checkPoolTransaction(plain, intent).reason, "SHAPE", "the redemption the ticket shows is missing");
  assert.equal(checkPoolTransaction(withdrawBytes(PERSON, MARKET, shares, 1_200_000n, ALL, BLOCKHASH, budget), { ...intent, pairs: 0n }).reason, "SHAPE", "a redemption the ticket does not show");
  assert.equal(checkPoolTransaction(bytes, { ...intent, pairs: 0n }).reason, "TOKEN_ACCOUNT", "a collateral account is opened only for a redemption");
  assert.equal(checkPoolTransaction(withdrawBytes(PERSON, MARKET, shares + 1n, 1_200_000n, ALL, BLOCKHASH, budget), intent).reason, "AMOUNT", "more shares burned");
  assert.equal(checkPoolTransaction(withdrawBytes(PERSON, MARKET, shares, 1_200_001n, ALL, BLOCKHASH, budget), intent).reason, "AMOUNT", "more pairs redeemed");
  assert.equal(checkPoolTransaction(withdrawBytes(PERSON, MARKET, shares, 1_200_000n, ALL, BLOCKHASH, budget), { ...intent, market: RESOLVED }).reason, "ACCOUNTS", "another market");
  assert.equal(checkPoolTransaction(bytes, { ...intent, market: RESOLVED }).reason, "TOKEN_ACCOUNT", "accounts opened for another market's tokens");
  const foreignYes = rebuilt(bytes, (m) => {
    firstOwn(m).keys[6] = { ...firstOwn(m).keys[6], pubkey: new PublicKey(ata(KEYS.yesMint, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignYes, intent).reason, "ACCOUNTS", "outcome tokens are minted only to the signer");
  const foreignPayout = rebuilt(bytes, (m) => {
    lastOwn(m).keys[8] = { ...lastOwn(m).keys[8], pubkey: new PublicKey(ata(USDC_MINT, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignPayout, intent).reason, "ACCOUNTS", "collateral is paid only to the signer");
  const foreignAta = rebuilt(bytes, (m) => m.instructions.splice(2, 0, createAtaIdempotentIx(PERSON, ata(USDC_MINT, STRANGER), STRANGER, USDC_MINT)));
  assert.equal(checkPoolTransaction(foreignAta, intent).reason, "TOKEN_ACCOUNT");
  assert.equal(checkPoolTransaction(rebuilt(bytes, strangerTransfer), intent).reason, "PROGRAM");
  assert.equal(checkPoolTransaction(rebuilt(bytes, (m) => m.instructions.push(swapOf(PERSON))), intent).reason, "SHAPE");
  assert.equal(checkPoolTransaction(bytes, { kind: "residuals", owner: PERSON, market: MARKET, pairs: 1_200_000n }).reason, "SHAPE", "a withdrawal is not the residuals");
});

test("residuals and a pair redeemed are the signer's own, to the unit", () => {
  const residuals = residualsBytes(PERSON, MARKET, 700n, { collateral: true, yes: false, no: false }, BLOCKHASH, budget);
  const intent = { kind: "residuals", owner: PERSON, market: MARKET, pairs: 700n };
  assert.deepEqual(checkPoolTransaction(residuals, intent), { ok: true });
  assert.deepEqual(checkPoolTransaction(residualsBytes(PERSON, MARKET, 0n, ALL, BLOCKHASH, budget), { ...intent, pairs: 0n }), { ok: true });
  assert.equal(checkPoolTransaction(residuals, { ...intent, pairs: 699n }).reason, "AMOUNT");
  const foreignPosition = rebuilt(residuals, (m) => {
    firstOwn(m).keys[4] = { ...firstOwn(m).keys[4], pubkey: new PublicKey(lpPositionAddress(OPEN_ADDRESS, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignPosition, intent).reason, "ACCOUNTS");
  assert.equal(checkPoolTransaction(residualsBytes(PERSON, MARKET, 700n, ALL, BLOCKHASH, budget), { ...intent, market: RESOLVED }).reason, "ACCOUNTS", "another market");

  const redeem = redeemBytes(PERSON, MARKET, 2_500_000n, { collateral: false, yes: true, no: true }, BLOCKHASH, budget);
  const redeemIntent = { kind: "redeem", owner: PERSON, market: MARKET, amount: 2_500_000n };
  assert.deepEqual(checkPoolTransaction(redeem, redeemIntent), { ok: true });
  assert.equal(checkPoolTransaction(redeem, { ...redeemIntent, amount: 2_499_999n }).reason, "AMOUNT", "more pairs burned than the ticket shows");
  assert.equal(checkPoolTransaction(redeemBytes(PERSON, MARKET, 0n, ALL, BLOCKHASH, budget), { ...redeemIntent, amount: 0n }).reason, "AMOUNT");
  assert.equal(checkPoolTransaction(redeemBytes(PERSON, MARKET, 2_500_000n, ALL, BLOCKHASH, budget), { ...redeemIntent, market: RESOLVED }).reason, "ACCOUNTS", "another market");
  assert.equal(checkPoolTransaction(redeem, { ...redeemIntent, owner: STRANGER }).reason, "PAYER");
  const foreignPayout = rebuilt(redeem, (m) => {
    lastOwn(m).keys[8] = { ...lastOwn(m).keys[8], pubkey: new PublicKey(ata(USDC_MINT, STRANGER)) };
  });
  assert.equal(checkPoolTransaction(foreignPayout, redeemIntent).reason, "ACCOUNTS");
  assert.equal(checkPoolTransaction(rebuilt(redeem, (m) => m.instructions.push(lastOwn(m))), redeemIntent).reason, "SHAPE", "two redemptions");
  assert.equal(checkPoolTransaction(rebuilt(redeem, strangerTransfer), redeemIntent).reason, "PROGRAM");
  const cosigned = rebuilt(redeem, (m) => lastOwn(m).keys.push({ pubkey: Keypair.generate().publicKey, isSigner: true, isWritable: false }));
  assert.equal(checkPoolTransaction(cosigned, redeemIntent).reason, "SIGNERS");
});

test("any wallet collects what a resolved market owes it — an LP that is not the creator too", () => {
  const lp = STRANGER;
  assert.notEqual(RESOLVED.authority, lp);
  const both = collectBytes(lp, RESOLVED, { collateral: true, yes: false, no: false }, BLOCKHASH, budget, true);
  const collect = (over = {}) => ({ kind: "collect", owner: lp, market: RESOLVED, residuals: false, cascade: null, ...over });
  assert.deepEqual(checkPoolTransaction(both, collect({ residuals: true })), { ok: true });
  assert.equal(checkPoolTransaction(both, collect()).reason, "SHAPE");
  assert.equal(checkCreatorTransaction(both, { kind: "collect", creator: lp, market: RESOLVED, residuals: true }).reason, "AUTHORITY", "the creator's own tool stays the creator's");
  const claim = collectBytes(lp, RESOLVED, ALL, BLOCKHASH, budget, false);
  assert.deepEqual(checkPoolTransaction(claim, collect()), { ok: true });
  const foreignPayout = rebuilt(claim, (m) => {
    lastOwn(m).keys[8] = { ...lastOwn(m).keys[8], pubkey: new PublicKey(ata(USDC_MINT, PERSON)) };
  });
  assert.equal(checkPoolTransaction(foreignPayout, collect()).reason, "ACCOUNTS");
  assert.equal(checkPoolTransaction(claim, collect({ market: MARKET })).reason, "ACCOUNTS", "another market");
});

/* ------------------------------------------------------------------ an outcome of a resolved group */

const GROUP = "2xNweLHLqrbx4zo1waDvgWJHgsUpPj8Y8icbAFeR4a8i";
const LEG = { ...MARKET, group: GROUP };
const groupOf = (over = {}) => ({ address: GROUP, authority: STRANGER, groupId: 7n, startTs: MARKET.startTs, endTs: MARKET.endTs, legs: [RESOLVED_ADDRESS, OPEN_ADDRESS, null], resolved: true, winningLeg: 1, cancelled: false, name: "Who wins?", ...over });

test("an outcome of a resolved group is cascaded by whoever collects first: the instruction pinned to the market's own group", () => {
  const after = MARKET.endTs + 1;
  assert.deepEqual(cascadeFor(LEG, groupOf(), after), { group: GROUP, leg: 1, side: "yes" });
  assert.deepEqual(cascadeFor(LEG, groupOf({ winningLeg: 0 }), after), { group: GROUP, leg: 1, side: "no" });
  assert.deepEqual(cascadeFor(LEG, groupOf({ winningLeg: null, cancelled: true }), after)?.side, "no", "a cancelled group pays «No» on every outcome");
  assert.equal(cascadeFor(LEG, groupOf({ resolved: false, winningLeg: null }), after), null, "the group has no result yet");
  assert.equal(cascadeFor(LEG, groupOf(), MARKET.endTs - 1), null, "the outcome's market has not ended");
  assert.equal(cascadeFor(LEG, groupOf({ legs: [RESOLVED_ADDRESS] }), after), null, "the market is not among the group's outcomes");
  assert.equal(cascadeFor(LEG, groupOf({ address: STRANGER }), after), null, "another group");
  assert.equal(cascadeFor({ ...LEG, resolved: true, winningSide: 2 }, groupOf(), after), null, "already cascaded");
  assert.equal(cascadeFor(MARKET, groupOf(), after), null, "a market of its own");
  assert.deepEqual([resultOf(LEG, groupOf(), after), resultOf({ ...LEG, resolved: true, winningSide: 2 }, groupOf(), after), resultOf(LEG, null, after)], ["yes", "no", null]);

  const cascade = { group: GROUP, leg: 1 };
  const intent = { kind: "collect", owner: PERSON, market: LEG, residuals: true, cascade: 1 };
  const bytes = collectBytes(PERSON, LEG, { collateral: true, yes: false, no: false }, BLOCKHASH, budget, true, cascade);
  assert.deepEqual(checkPoolTransaction(bytes, intent), { ok: true });
  const own = ownIxs(bytes);
  assert.equal(own.length, 3, "cascade, residuals, claim");
  assert.equal(readResolveGroupLeg(own[0].data), 1);
  assert.equal(checkPoolTransaction(bytes, { ...intent, cascade: 2 }).reason, "TERMS", "another outcome's index");
  assert.equal(checkPoolTransaction(bytes, { ...intent, cascade: null }).reason, "SHAPE", "a cascade the ticket does not show");
  assert.equal(checkPoolTransaction(collectBytes(PERSON, LEG, ALL, BLOCKHASH, budget, true), intent).reason, "SHAPE", "the cascade is missing");
  assert.equal(checkPoolTransaction(collectBytes(PERSON, LEG, ALL, BLOCKHASH, budget, true, { group: STRANGER, leg: 1 }), intent).reason, "ACCOUNTS", "another group");
  const otherMarket = rebuilt(collectBytes(PERSON, LEG, ALL, BLOCKHASH, budget, true, cascade), (m) => {
    firstOwn(m).keys[1] = { ...firstOwn(m).keys[1], pubkey: new PublicKey(RESOLVED_ADDRESS) };
  });
  assert.equal(checkPoolTransaction(otherMarket, intent).reason, "ACCOUNTS", "the cascade resolves another market");
  assert.equal(checkPoolTransaction(collectBytes(PERSON, MARKET, ALL, BLOCKHASH, budget, true, cascade), { ...intent, market: MARKET }).reason, "ACCOUNTS", "a market of its own has no cascade");
  const claimOnly = collectBytes(PERSON, LEG, ALL, BLOCKHASH, budget, false, cascade);
  assert.deepEqual(checkPoolTransaction(claimOnly, { ...intent, residuals: false }), { ok: true });

  /* The claim of a holding walks the same way: with the index it is exact, and the signed bytes are held to the market's own group. */
  const claim = claimBytes(PERSON, LEG, ALL, BLOCKHASH, budget, cascade);
  const person = (over = {}) => ({ kind: "claim", owner: PERSON, market: LEG, ...over });
  assert.deepEqual(checkPersonTransaction(claim, person({ cascade: 1 })), { ok: true });
  assert.deepEqual(checkPersonTransaction(claim, person()), { ok: true }, "the send reads the market again and holds the cascade to its group");
  assert.equal(checkPersonTransaction(claim, person({ cascade: 0 })).reason, "TERMS");
  assert.equal(checkPersonTransaction(claim, person({ cascade: null })).reason, "SHAPE");
  assert.equal(checkPersonTransaction(claimBytes(PERSON, LEG, ALL, BLOCKHASH, budget), person({ cascade: 1 })).reason, "SHAPE", "the cascade is missing");
  assert.equal(checkPersonTransaction(claimBytes(PERSON, LEG, ALL, BLOCKHASH, budget, { group: STRANGER, leg: 1 }), person()).reason, "ACCOUNTS", "another group, whatever the ticket knows");
  assert.equal(checkPersonTransaction(claimBytes(PERSON, MARKET, ALL, BLOCKHASH, budget, cascade), person({ market: MARKET })).reason, "ACCOUNTS");
  assert.equal(checkPersonTransaction(rebuilt(claim, (m) => m.instructions.push(lastOwn(m))), person()).reason, "SHAPE", "a cascade and one claim, no more");
  assert.deepEqual(checkPersonTransaction(claimBytes(PERSON, RESOLVED, ALL, BLOCKHASH, budget), { kind: "claim", owner: PERSON, market: RESOLVED }), { ok: true });
});

test("a leg of a resolved group collects in one ticket: cascade, residuals, claim", async () => {
  const lp = Keypair.generate();
  const owner = lp.publicKey.toBase58();
  const { chain, s } = chainOf();
  const after = MARKET.endTs + 60;
  s.markets.set(OPEN_ADDRESS, LEG);
  s.groups.set(GROUP, groupOf({ resolved: false, winningLeg: null }));
  s.tokens.set(ata(KEYS.yesMint, owner), 500_000n);
  assert.equal((await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after)).message, "The market has no result yet.", "the group has none");
  s.groups.set(GROUP, groupOf());
  assert.equal((await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, MARKET.endTs - 1)).message, "The market has no result yet.", "the outcome's market has not ended");

  /* A holder: the cascade, then the claim — the outcome won, so its «Yes» is paid one for one. */
  const claim = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after);
  assert.equal(claim.ok, true, JSON.stringify(claim));
  assert.deepEqual([s.runs.at(-1), claim.value.facts.cascade, claim.value.facts.winner, claim.value.facts.paid, claim.value.terms.leg], ["cascade+claim", true, "yes", "500000", 1]);
  assert.equal(claim.value.transactions, 1);
  assert.equal(ownIxs(Buffer.from(claim.value.transaction, "base64")).length, 2);
  assert.equal((await acceptAction(claim.value.terms, sign(claim.value, lp), chain, after)).ok, true);
  assert.equal((await acceptAction({ ...claim.value.terms, leg: 0 }, sign(claim.value, lp), chain, after)).message, "signed:TERMS");
  assert.equal((await acceptAction({ ...claim.value.terms, leg: null }, sign(claim.value, lp), chain, after)).message, "signed:SHAPE");

  /* An LP: the cascade's final accrual releases the pool, so its residuals are minted and paid in the same ticket. */
  s.lps.set(`${OPEN_ADDRESS}:${owner}`, position(owner, 8_000_000n * ONE));
  s.residuals = { yes: 2_000_000n, no: 300_000n };
  const all = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after);
  assert.deepEqual([s.runs.at(-1), all.value.facts.residuals, all.value.facts.paid], ["cascade+residuals+claim", true, "2500000"]);

  /* A position the accrual owes nothing falls back to its tokens alone, still behind the cascade. */
  s.residuals = { yes: 0n, no: 0n };
  const bare = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after);
  assert.deepEqual([s.runs.at(-1), bare.value.facts.residuals, bare.value.facts.paid], ["cascade+claim", false, "500000"]);

  /* The losing outcome of the same group: its «Yes» is burned for nothing, its «No» would be paid. */
  s.groups.set(GROUP, groupOf({ winningLeg: 0 }));
  const lost = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after);
  assert.deepEqual([lost.value.facts.winner, lost.value.facts.paid], ["no", "0"]);

  /* Someone cascaded meanwhile: the old ticket's bytes would only fail, so they are not sent; a fresh ticket has no cascade. */
  s.groups.set(GROUP, groupOf());
  s.markets.set(OPEN_ADDRESS, { ...LEG, resolved: true, winningSide: 1 });
  const late = await acceptAction(claim.value.terms, sign(claim.value, lp), chain, after);
  assert.deepEqual([late.ok, late.code], [false, "QUOTE_EXPIRED"]);
  const fresh = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain, after);
  assert.deepEqual([fresh.value.facts.cascade, fresh.value.terms.leg, s.runs.at(-1)], [false, null, "claim"]);
});

/* ------------------------------------------------------------------ what the check lets pass around an action */

test("nothing rides beside an action: a compute-budget instruction names no accounts, and only the accounts the action needs are opened, once", () => {
  const add = addBytes(PERSON, MARKET, 5_000_000n, BLOCKHASH, budget);
  const addIntent = { kind: "add", owner: PERSON, market: MARKET, amount: 5_000_000n };
  const withAccount = rebuilt(add, (m) => {
    m.instructions[0] = { ...m.instructions[0], keys: [{ pubkey: new PublicKey(STRANGER), isSigner: false, isWritable: true }] };
  });
  assert.equal(checkPoolTransaction(withAccount, addIntent).reason, "BUDGET");
  const ownAta = (mint) => createAtaIdempotentIx(PERSON, ata(mint, PERSON), PERSON, mint);
  assert.equal(checkPoolTransaction(rebuilt(add, (m) => m.instructions.splice(2, 0, ownAta(USDC_MINT))), addIntent).reason, "TOKEN_ACCOUNT", "a deposit opens nothing");
  const redeem = redeemBytes(PERSON, MARKET, 9n, { collateral: false, yes: true, no: true }, BLOCKHASH, budget);
  const redeemIntent = { kind: "redeem", owner: PERSON, market: MARKET, amount: 9n };
  assert.deepEqual(checkPoolTransaction(redeem, redeemIntent), { ok: true });
  assert.equal(checkPoolTransaction(rebuilt(redeem, (m) => m.instructions.splice(2, 0, ownAta(KEYS.yesMint))), redeemIntent).reason, "TOKEN_ACCOUNT", "a redemption opens the collateral's account only");
  assert.equal(checkPoolTransaction(rebuilt(redeem, (m) => m.instructions.splice(2, 0, ownAta(USDC_MINT))), redeemIntent).reason, "TOKEN_ACCOUNT", "the same account twice");
  const creator = MARKET.authority;
  const resolved = rebuilt(resolveBytes(creator, MARKET, "no", BLOCKHASH, budget), (m) => m.instructions.push(createAtaIdempotentIx(creator, ata(USDC_MINT, creator), creator, USDC_MINT)));
  assert.equal(checkCreatorTransaction(resolved, { kind: "resolve", creator, market: MARKET, side: "no" }).reason, "TOKEN_ACCOUNT", "a resolution opens nothing");
  assert.equal(checkCreatorTransaction(rebuilt(creationBytes(), (m) => m.instructions.push(ownAta(USDC_MINT))), creation()).reason, "TOKEN_ACCOUNT", "a creation opens nothing");
  assert.deepEqual(unitLimitIx(1).keys, []);
});

test("free text goes on chain plain or not at all: no control characters, no marks that reorder it, no bytes that are not text", async () => {
  for (const [text, problem] of [
    ["Will it rain in Kyiv on 1 Jan 2027?", null],
    ["Чи піде дощ? ☔ 100 %", null],
    ["two\nlines", "CONTROL"],
    ["a\tb", "CONTROL"],
    ["nul\u0000", "CONTROL"],
    ["del\u007f", "CONTROL"],
    ["c1\u0085", "CONTROL"],
    ["sep\u2028", "CONTROL"],
    ["Yes \u202egnol si siht", "DIRECTION"],
    ["\u2066isolate\u2069", "DIRECTION"],
    ["lone \ud800", "MALFORMED"],
  ]) {
    assert.equal(textProblem(text), problem, JSON.stringify(text));
  }
  assert.equal(shownText("Yes \u202eon\u0000 chain\n"), "Yes on chain");
  assert.equal(textRefusal("The rule", "plain"), null);
  assert.match(textRefusal("The rule", "a\nb"), /^The rule must be one line/);
  assert.match(textRefusal("The question", "\u202eevil"), /reorder text/);
  assert.equal(creationProblem("Will it\nrain?", END, 5_000, 1_000n, NOW_IN_MARKET).code, "TEXT");
  assert.equal(creationProblem("\u202eWill it rain?", END, 5_000, 1_000n, NOW_IN_MARKET).code, "TEXT");

  const person = Keypair.generate().publicKey.toBase58();
  const { chain, s } = chainOf();
  s.tokens.set(ata(USDC_MINT, person), 50_000_000n);
  const request = { action: "create", owner: person, question: "Will it rain?", endTs: END, openingBps: 5_000, liquidity: 1_000_000n };
  for (const bad of [{ question: "Will it\nrain?" }, { question: "Will \u202eit rain?" }, { rule: "Yes if\nit rains." }, { source: "https://example.org\u0000" }, { rule: "\u2067Yes" }]) {
    const refused = await actionTicket({ ...request, ...bad }, chain, NOW_IN_MARKET);
    assert.deepEqual([refused.ok, refused.code], [false, "VALIDATION_ERROR"], JSON.stringify(bad));
  }
  assert.deepEqual(s.runs, [], "nothing of it is even simulated");

  /* Bytes that are not UTF-8 equal no memo — not even an intent that carries the replacement character. */
  const invalid = rebuilt(creationBytes(), (m) => {
    const memo = m.instructions.find((ix) => ix.programId.toBase58() === MEMO_PROGRAM_ID);
    memo.data = Buffer.from([0x52, 0xff, 0x6c]);
  });
  assert.equal(checkCreatorTransaction(invalid, creation({ memo: "R\ufffdl" })).reason, "TERMS");
  const message = VersionedTransaction.deserialize(invalid).message;
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  assert.equal(creationMemoIn(keys, message.compiledInstructions, marketAddress(424_242n)), null, "and are not read back as a creator's rule");
  const spoof = VersionedTransaction.deserialize(creationBytes({ memo: "Rule: \u202eseY" })).message;
  assert.equal(creationMemoIn(spoof.staticAccountKeys.map((k) => k.toBase58()), spoof.compiledInstructions, marketAddress(424_242n)), null, "a rule another tool wrote with such marks is not shown");
  const marked = VersionedTransaction.deserialize(creationBytes({ memo: null })).message;
  assert.equal(creationMemoIn(marked.staticAccountKeys.map((k) => k.toBase58()), marked.compiledInstructions, marketAddress(424_242n)), null, "Ryntra's mark is not read back as a creator's rule");
});

test("a creation takes any classic coin the program does, by the mint's own decimals; and a wallet short of rent is told the figure", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const COIN = "So11111111111111111111111111111111111111112";
  const { chain, s } = chainOf({ decimals: 9 });
  s.tokens.set(ata(COIN, owner), 5_000_000_000n);
  const request = { action: "create", owner, question: "Nine decimals?", endTs: END, openingBps: 5_000, liquidity: 2_000_000_000n, collateral: COIN };
  const unlisted = await actionTicket(request, chain, NOW_IN_MARKET);
  assert.deepEqual([unlisted.ok, unlisted.code], [false, "ORDER_REFUSED"], "the protocol must hold a fee account for the coin, or the market could not trade");
  s.taken.add(daoFeeAccount(COIN));
  const made = await actionTicket(request, chain, NOW_IN_MARKET);
  assert.equal(made.ok, true, JSON.stringify(made));
  assert.deepEqual(made.value.pay, { mint: COIN, symbol: null, decimals: 9 });
  assert.deepEqual([made.value.terms.collateralMint, made.value.moves.collateral, made.value.facts.liquidity], [COIN, "-2000000000", "2000000000"]);
  const message = VersionedTransaction.deserialize(Buffer.from(made.value.transaction, "base64")).message;
  const keys = message.staticAccountKeys.map((k) => k.toBase58());
  assert.ok(keys.includes(COIN) && keys.includes(ata(COIN, owner)) && !keys.includes(USDC_MINT), "the coin's own mint and the creator's own account of it");
  assert.equal((await acceptAction(made.value.terms, sign(made.value, person), chain)).ok, true);
  assert.equal((await actionTicket({ ...request, liquidity: 999n }, chain, NOW_IN_MARKET)).message, "The program's smallest deposit is 0.000001.");
  const { chain: none } = chainOf();
  none.mint = async () => null;
  assert.equal((await actionTicket(request, none, NOW_IN_MARKET)).message, "The program takes a classic SPL coin as a market's collateral.");

  const poor = chainOf({ lamports: 20_000_000 });
  poor.s.tokens.set(ata(USDC_MINT, owner), 50_000_000n);
  const short = await actionTicket({ ...request, collateral: null, liquidity: 1_000_000n }, poor.chain, NOW_IN_MARKET);
  assert.deepEqual([short.ok, short.code], [false, "ORDER_REFUSED"]);
  assert.equal(short.message, "Not enough SOL: a market's rent and the network fee take about 0.0357 SOL; this wallet has 0.0200.");
  assert.ok(short.message.length <= 120);
  assert.deepEqual(poor.s.runs, []);
});

const END = NOW_IN_MARKET + 30 * 86_400;
const creation = (over = {}) => ({ kind: "create", creator: PERSON, marketId: 424_242n, endTs: END, name: "Will it rain in Kyiv on 1 Jan 2027?", initialPriceBps: 6_500, liquidity: 20_000_000n, collateralMint: USDC_MINT, memo: "Rule: Yes if it rains. Source: https://example.org/weather", ...over });
const creationBytes = (over = {}) => createBytes({ ...creation(), blockhash: BLOCKHASH, budget: budgetFor(1_100_000), ...over });

test("a creation by any wallet carries its rule as a memo, checked to the letter; without a rule, Ryntra's mark", () => {
  const intent = creation();
  assert.deepEqual(checkCreatorTransaction(creationBytes(), intent), { ok: true });
  assert.deepEqual(checkAction(creationBytes(), intent), { ok: true });
  assert.equal(checkCreatorTransaction(creationBytes({ memo: "Rule: Yes if the creator says so." }), intent).reason, "TERMS", "another rule");
  assert.equal(checkCreatorTransaction(creationBytes({ memo: null }), intent).reason, "TERMS", "the rule is missing: the mark alone does not stand for it");
  const bare = creation({ memo: null });
  assert.deepEqual(checkCreatorTransaction(creationBytes({ memo: null }), bare), { ok: true });
  assert.equal(checkCreatorTransaction(creationBytes(), bare).reason, "TERMS", "a memo the ticket does not show");
  assert.equal(checkCreatorTransaction(creationBytes({ marketId: 424_243n }), intent).reason, "TERMS", "another market");
  assert.equal(checkCreatorTransaction(creationBytes({ liquidity: 20_000_001n }), intent).reason, "AMOUNT", "a larger deposit");
  assert.equal(checkCreatorTransaction(creationBytes({ initialPriceBps: 6_400 }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(creationBytes(), creation({ creator: STRANGER })).reason, "PAYER", "the signer is the market's authority");
  const market = marketAddress(424_242n);
  const foreignAuthority = rebuilt(creationBytes(), (m) => {
    const deposit = m.instructions.filter((ix) => ix.programId.toBase58() === PM_AMM_PROGRAM_ID)[1];
    deposit.keys[5] = { ...deposit.keys[5], pubkey: new PublicKey(lpPositionAddress(market, STRANGER)) };
  });
  assert.equal(checkCreatorTransaction(foreignAuthority, intent).reason, "ACCOUNTS", "the opening liquidity is the creator's own position");
  assert.equal(checkCreatorTransaction(rebuilt(creationBytes(), strangerTransfer), intent).reason, "PROGRAM");
  assert.equal(checkCreatorTransaction(rebuilt(creationBytes(), (m) => m.instructions.push(swapOf(PERSON))), intent).reason, "SHAPE");
  assert.equal(checkCreatorTransaction(rebuilt(creationBytes(), (m) => m.instructions.push({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from("second") })), intent).reason, "TERMS", "one memo, the rule's");
});

test("a creation's terms are the program's own bounds, each said in one line", () => {
  const ok = (over = {}) => creationProblem(over.question ?? "Will it rain?", over.endTs ?? NOW_IN_MARKET + 3_600, over.openingBps ?? 5_000, over.liquidity ?? 1_000n, NOW_IN_MARKET);
  assert.equal(ok(), null);
  assert.equal(ok({ question: "я".repeat(32) }), null, "64 bytes");
  assert.equal(ok({ question: "я".repeat(33) }), null, "past the name's 64 bytes the question rides whole in the memo");
  assert.equal(ok({ question: "я".repeat(150) }), null);
  assert.equal(ok({ question: "я".repeat(151) }).code, "QUESTION");
  assert.ok(ok({ question: "я".repeat(151) }).message.includes("151"));
  assert.equal(ok({ question: "" }).code, "QUESTION");
  assert.equal(ok({ endTs: NOW_IN_MARKET + 300 }).code, "END_NEAR");
  assert.match(ok({ endTs: NOW_IN_MARKET + 300 }).message, /over 5 minutes.*at least 7 minutes from now/, "the line says the threshold it applies");
  assert.equal(ok({ endTs: NOW_IN_MARKET + 421 }), null, "five minutes and the time the bytes take to land");
  assert.equal(ok({ endTs: NOW_IN_MARKET + 51 * 365 * 86_400 }).code, "END_FAR");
  assert.equal(ok({ openingBps: 99 }).code, "OPENING");
  assert.equal(ok({ openingBps: 9_901 }).code, "OPENING");
  assert.equal(ok({ openingBps: 55.5 }).code, "OPENING");
  assert.equal(ok({ liquidity: 999n }).code, "LIQUIDITY");
  assert.equal(ok({ liquidity: 999n }).message, "The program's smallest deposit is 0.001 USDC.");
  assert.equal(smallestDeposit({ decimals: 9, symbol: null }), "The program's smallest deposit is 0.000001.", "the same thousand raw units in a coin of nine decimals");
  assert.deepEqual([coinAmount(1_500_000n, { decimals: 6, symbol: "USDC" }), coinAmount(7n, { decimals: 0, symbol: null }), coinAmount(1_000_000_000n, { decimals: 9, symbol: null })], ["1.5 USDC", "7", "1"]);
  assert.equal(creationMemo(null, undefined), null);
  assert.equal(creationMemo("  Yes if\n it rains. ", " https://example.org "), "Rule: Yes if it rains. Source: https://example.org");
  assert.equal(creationMemo("", "Pyth"), "Source: Pyth");
});

test("a question past the name's 64 bytes: the name cut on a letter with «…», the whole question first in the memo, read back only as the name's own", () => {
  const short = "Will it rain in Kyiv on 1 Jan 2027?";
  assert.equal(marketName(short), short);
  assert.equal(creationMemo(null, null, short), null, "a whole name needs no memo");
  const long = "Чи перевищить ціна SOL 300 доларів до кінця першого кварталу 2027 року?";
  assert.equal(lettersOf(long), 71);
  const name = marketName(long);
  assert.ok(new TextEncoder().encode(name).length <= 64, "the name fits the program's 64 bytes");
  assert.ok(name.endsWith("…"));
  assert.ok(long.startsWith(name.slice(0, -1)), "cut on a whole letter, never inside one");
  assert.equal(marketName("я".repeat(40)), `${"я".repeat(30)}…`, "30 letters and the mark: 63 bytes");
  const memo = creationMemo("Yes if a Pyth price is above 300.", "https://pyth.network", long);
  assert.equal(memo, `Question: ${long} Rule: Yes if a Pyth price is above 300. Source: https://pyth.network`);
  assert.equal(questionInMemo(name, memo), long);
  assert.equal(questionInMemo(name, `Question: ${long}`), long, "a memo of the question alone");
  assert.equal(questionInMemo(short, memo), null, "a whole name stands as it is");
  assert.equal(questionInMemo(name, "Rule: Yes if it rains."), null, "a memo without the question says nothing of it");
  assert.equal(questionInMemo(name, "Question: Something else entirely, long enough to pass"), null, "a memo cannot put another question over a market");
  assert.equal(questionInMemo(name, null), null);
  assert.equal(questionInMemo(name, `Question: ${long.slice(0, -1)}‮?`), null, "a mark a creation refuses is not shown from a memo either");
});

test("the list shows a cut name whole once its creation's memo is read — and reads only cut names, each once", async () => {
  forgetNotes();
  const long = "Чи перевищить ціна SOL 300 доларів до кінця першого кварталу 2027 року?";
  const markets = [
    { address: "A1", name: "Will it rain?" },
    { address: "A2", name: marketName(long) },
    { address: "A3", name: marketName(`${"я".repeat(40)} інше`) },
  ];
  const asked = [];
  const read = async (market) => (asked.push(market), market === "A2" ? { read: true, memo: `Question: ${long} Rule: Pyth.` } : { read: true, memo: "Question: not this one at all, no" });
  const shown = await withWholeQuestions(markets, read);
  assert.deepEqual(shown.map((m) => m.name), ["Will it rain?", long, markets[2].name]);
  assert.deepEqual(asked, ["A2", "A3"], "a whole name costs no read");
  await withWholeQuestions(markets, read);
  assert.deepEqual(asked, ["A2", "A3"], "a memo once read is kept");
  forgetNotes();
});

test("what a simulation moved is judged against the action", () => {
  const m = (collateral, yes = 0n, no = 0n) => ({ collateral, yes, no });
  assert.deepEqual(movesOf({ collateral: 10n, yes: null, no: 3n }, { collateral: 4n, yes: 5n, no: null }), m(-6n, 5n, -3n));
  assert.equal(judgeAction(m(-5n), { kind: "add", amount: 5n }).ok, true);
  assert.equal(judgeAction(m(-6n), { kind: "add", amount: 5n }).ok, false, "more leaves than entered");
  assert.equal(judgeAction(m(-5n, 1n), { kind: "create", amount: 5n }).ok, false);
  const out = (pairs, yes, no) => ({ pairs, minted: { yes, no }, tolerance: 2n });
  assert.equal(judgeAction(m(7n, 2n, 0n), { kind: "withdraw", ...out(7n, 9n, 7n) }).ok, true);
  assert.equal(judgeAction(m(6n, 2n, 0n), { kind: "withdraw", ...out(7n, 9n, 7n) }).ok, false, "the pairs pay less");
  assert.equal(judgeAction(m(7n, -3n, 0n), { kind: "withdraw", ...out(7n, 4n, 7n) }).ok, true, "pairs the wallet held already are redeemed too");
  assert.equal(judgeAction(m(7n, -6n, 0n), { kind: "withdraw", ...out(7n, 4n, 7n) }).ok, false, "more tokens leave than the pairs burn");
  assert.equal(judgeAction(m(7n, 1n, -1n), { kind: "withdraw", ...out(7n, 9n, 7n) }).ok, true, "a rounding's worth between two runs");
  assert.equal(judgeAction(m(0n, -1n, 4n), { kind: "residuals", ...out(0n, 3n, 4n) }).ok, false, "a way out takes nothing");
  assert.equal(judgeAction(m(0n), { kind: "residuals", ...out(0n, 0n, 0n) }).ok, false, "nothing is paid out");
  assert.equal(judgeAction(m(9n, -9n, -9n), { kind: "redeem", amount: 9n }).ok, true);
  assert.equal(judgeAction(m(9n, -9n, -10n), { kind: "redeem", amount: 9n }).ok, false);
  assert.equal(judgeAction(m(8n, -9n, -9n), { kind: "redeem", amount: 9n }).ok, false);
  assert.equal(judgeAction(m(12n, -9n, -1n), { kind: "collect", held: 9n }).ok, true, "the residuals add to the winning tokens held");
  assert.equal(judgeAction(m(8n, -9n), { kind: "collect", held: 9n }).ok, false);
  assert.equal(judgeAction(m(0n), { kind: "resolve" }).ok, true);
  assert.equal(judgeAction(m(-1n), { kind: "resolve" }).ok, false);
});

/* ------------------------------------------------------------------ terms and their seal */

test("a ticket's terms make the same intent again, and the seal lets only the server's own terms back", () => {
  const intents = [
    creation(),
    creation({ memo: null }),
    { kind: "resolve", creator: MARKET.authority, market: MARKET, side: "no" },
    { kind: "collect", owner: PERSON, market: RESOLVED, residuals: true, cascade: null },
    { kind: "collect", owner: PERSON, market: MARKET, residuals: false, cascade: 2 },
    { kind: "add", owner: PERSON, market: MARKET, amount: 5n },
    { kind: "withdraw", owner: PERSON, market: MARKET, shares: 3n * ONE, pairs: 2n },
    { kind: "residuals", owner: PERSON, market: MARKET, pairs: 0n },
    { kind: "redeem", owner: PERSON, market: MARKET, amount: 8n },
  ];
  assert.deepEqual([...new Set(intents.map((i) => i.kind))].sort(), [...ACTION_KINDS].sort(), "every action has terms");
  assert.deepEqual(ACTION_KINDS.filter(isNewRisk), ["create", "add"]);
  const env = { BETA_TOKEN_SECRET: "test-key" };
  for (const intent of intents) {
    const terms = termsOf(intent);
    const back = intentOf(readTerms(JSON.parse(JSON.stringify(terms))), intent.kind === "create" ? null : intent.market);
    assert.deepEqual(back, intent, intent.kind);
    const seal = sealAction(terms, 1_000, env);
    const opened = openAction(seal, 999, env);
    assert.deepEqual(opened, { ok: true, terms, until: 1_000 });
    assert.deepEqual(openAction(seal, 1_001, env), { ok: false, reason: "AGED" });
  }
  const terms = termsOf(intents[5], { yesPpm: 412_345, toleranceBps: 100 });
  assert.deepEqual([terms.kind, terms.yesPpm, terms.toleranceBps, termsOf(intents[4]).leg], ["add", 412_345, 100, 2]);
  assert.notEqual(canonicalTerms(terms), canonicalTerms({ ...terms, yesPpm: 412_346 }), "the price a deposit was built at is under the seal");
  assert.notEqual(canonicalTerms(terms), canonicalTerms({ ...terms, toleranceBps: 10_000 }), "and so is the tolerance");
  assert.notEqual(canonicalTerms(termsOf(intents[4])), canonicalTerms({ ...termsOf(intents[4]), leg: 3 }));
  const seal = sealAction(terms, 1_000, env);
  const [head, tag] = seal.split(".");
  const forged = `${Buffer.from(JSON.stringify({ terms: { ...terms, amount: "6" }, until: 1_000 })).toString("base64url")}.${tag}`;
  assert.deepEqual(openAction(forged, 0, env), { ok: false, reason: "SEAL" }, "another amount under the same tag");
  const later = `${Buffer.from(JSON.stringify({ terms, until: 9_000 })).toString("base64url")}.${tag}`;
  assert.deepEqual(openAction(later, 0, env), { ok: false, reason: "SEAL" }, "a longer life under the same tag");
  assert.deepEqual(openAction(`${head}.${tag}`, 0, { BETA_TOKEN_SECRET: "another" }), { ok: false, reason: "SEAL" });
  assert.equal(sealAction(terms, 1_000, {}), null, "no key, no seal");
  assert.deepEqual(openAction(seal, 0, {}), { ok: false, reason: "SEAL" });
  assert.deepEqual(openAction(42, 0, env), { ok: false, reason: "SEAL" });
  assert.notEqual(canonicalTerms(terms), canonicalTerms({ ...terms, owner: STRANGER }));
  assert.equal(intentOf({ ...termsOf(intents[0]), market: OPEN_ADDRESS }, null), null, "a creation's market is its id's own address");
  assert.equal(intentOf(terms, RESOLVED), null, "the market read is the ticket's market");
  assert.equal(readTerms({ ...terms, kind: "swap" }), null);
  assert.equal(readTerms({ ...terms, owner: "x" }), null);
});

/* ------------------------------------------------------------------ the ticket, on a chain the test holds */

/** A chain in memory: balances, one market, LP positions, and the program's moves of each instruction the adapter writes. */
function chainOf(over = {}) {
  const s = {
    open: true,
    markets: new Map([[OPEN_ADDRESS, MARKET], [RESOLVED_ADDRESS, RESOLVED]]),
    groups: new Map(),
    decimals: 6,
    lps: new Map(),
    tokens: new Map(),
    taken: new Set(),
    lamports: 5_000_000_000,
    rent: 0,
    /** What a full withdrawal mints, and what the residuals mint. */
    position: { yes: 0n, no: 0n },
    residuals: { yes: 0n, no: 0n },
    runs: [],
    ...over,
  };
  const refuse = (line) => ({ ok: false, error: "{}", logs: [line], unitsConsumed: null, balances: [], lamports: [] });
  const simulate = async (bytes, watch) => {
    const message = VersionedTransaction.deserialize(bytes).message;
    const keys = message.staticAccountKeys.map((k) => k.toBase58());
    const tokens = new Map(s.tokens);
    const add = (account, amount) => tokens.set(account, (tokens.get(account) ?? 0n) + amount);
    const kinds = [];
    /* Results the run itself gave: an outcome cascaded earlier in the same transaction. */
    const cascaded = new Map();
    for (const ix of message.compiledInstructions) {
      if (keys[ix.programIdIndex] !== PM_AMM_PROGRAM_ID) continue;
      const accounts = ix.accountKeyIndexes.map((i) => keys[i]);
      const data = Buffer.from(ix.data);
      const is = (name) => IX[name].every((b, i) => data[i] === b);
      if (is("depositLiquidity")) {
        const amount = readDeposit(data);
        if ((tokens.get(accounts[4]) ?? 0n) < amount) return refuse("Program log: Error: insufficient funds");
        add(accounts[4], -amount);
        kinds.push("deposit");
      } else if (is("withdrawLiquidity")) {
        const lp = s.lps.get(`${accounts[1]}:${accounts[0]}`);
        const part = (whole) => (whole * readWithdraw(data)) / lp.shares;
        add(accounts[6], part(s.position.yes));
        add(accounts[7], part(s.position.no));
        kinds.push("withdraw");
      } else if (is("claimLpResiduals")) {
        if (s.residuals.yes === 0n && s.residuals.no === 0n) return refuse("Program log: AnchorError occurred. Error Code: NoResidualsToClaim. Error Number: 6011.");
        add(accounts[5], s.residuals.yes);
        add(accounts[6], s.residuals.no);
        kinds.push("residuals");
      } else if (is("redeemPair")) {
        const amount = readRedeem(data);
        if ((tokens.get(accounts[6]) ?? 0n) < amount || (tokens.get(accounts[7]) ?? 0n) < amount) return refuse("Program log: AnchorError occurred. Error Code: InsufficientBalance. Error Number: 6006.");
        add(accounts[6], -amount);
        add(accounts[7], -amount);
        add(accounts[8], amount);
        kinds.push("redeem");
      } else if (is("resolveGroupLeg")) {
        const group = s.groups.get(accounts[0]);
        const market = s.markets.get(accounts[1]);
        if (!group?.resolved) return refuse("Program log: AnchorError occurred. Error Code: GroupNotResolved. Error Number: 6022.");
        if (market.resolved) return refuse("Program log: AnchorError occurred. Error Code: MarketAlreadyResolved. Error Number: 6000.");
        if (group.legs[data[8]] !== accounts[1]) return refuse("Program log: AnchorError occurred. Error Code: LegMismatch. Error Number: 6020.");
        cascaded.set(accounts[1], group.winningLeg === data[8] ? 1 : 2);
        kinds.push("cascade");
      } else if (is("claimWinnings")) {
        const market = s.markets.get(accounts[1]);
        const side = cascaded.get(accounts[1]) ?? (market.resolved ? market.winningSide : 0);
        if (side === 0) return refuse("Program log: AnchorError occurred. Error Code: MarketNotResolved. Error Number: 6001.");
        const winning = side === 1 ? accounts[6] : accounts[7];
        add(accounts[8], tokens.get(winning) ?? 0n);
        tokens.delete(accounts[6]);
        tokens.delete(accounts[7]);
        kinds.push("claim");
      } else if (is("initializeMarket")) kinds.push("create");
      else if (is("resolveMarket")) kinds.push("resolve");
      else return refuse("unknown instruction");
    }
    s.runs.push(kinds.join("+"));
    return { ok: true, error: null, logs: [], unitsConsumed: 200_000, balances: watch.map((a) => tokens.get(a) ?? null), lamports: watch.map((a) => (a === keys[0] ? s.lamports - s.rent : 0)) };
  };
  return {
    s,
    chain: {
      open: () => s.open,
      market: async (address) => s.markets.get(address) ?? null,
      group: async (address) => s.groups.get(address) ?? null,
      lp: async (market, owner) => s.lps.get(`${market}:${owner}`) ?? null,
      exist: async (addresses) => addresses.map((a) => s.tokens.has(a) || s.taken.has(a)),
      balances: async (addresses) => addresses.map((a) => s.tokens.get(a) ?? null),
      lamports: async () => s.lamports,
      mint: async () => ({ decimals: s.decimals, supply: 0n }),
      blockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 321 }),
      simulate,
      marketId: () => 424_242n,
    },
  };
}

const sign = (ticket, signer) => {
  const tx = VersionedTransaction.deserialize(Buffer.from(ticket.transaction, "base64"));
  tx.sign([signer]);
  return Buffer.from(tx.serialize()).toString("base64");
};
const position = (owner, shares) => ({ owner, market: OPEN_ADDRESS, shares, deposited: 0n, yesCheckpoint: MARKET.cumYesPerShare, noCheckpoint: MARKET.cumNoPerShare, excessYes: 0n, excessNo: 0n });

test("any wallet creates a market: one transaction, its own authority, the rule in the bytes, the creator's facts on the ticket", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const { chain, s } = chainOf({ rent: 35_000_000 });
  s.tokens.set(ata(USDC_MINT, owner), 50_000_000n);
  const request = { action: "create", owner, question: " Will it rain in Kyiv on 1 Jan 2027? ", endTs: END, openingBps: 6_500, liquidity: 20_000_000n, rule: "Yes if it rains.", source: "https://example.org/weather" };
  const answer = await actionTicket(request, chain, NOW_IN_MARKET);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const ticket = answer.value;
  const market = marketAddress(424_242n);
  assert.deepEqual([ticket.action, ticket.owner, ticket.market, ticket.transactions], ["create", owner, market, 1]);
  assert.deepEqual(ticket.moves, { collateral: "-20000000", yes: "0", no: "0" });
  assert.equal(ticket.solLamports, "-35000000");
  assert.ok(BigInt(ticket.networkFeeLamports) >= 5_000n && BigInt(ticket.networkFeeLamports) <= 305_000n);
  assert.equal(BigInt(ticket.rentLamports) + BigInt(ticket.networkFeeLamports), 35_000_000n, "what leaves the wallet is the rent and the network's fee");
  assert.deepEqual([ticket.facts.question, ticket.facts.openingBps, ticket.facts.liquidity, ticket.facts.shares, ticket.facts.memo], ["Will it rain in Kyiv on 1 Jan 2027?", 6_500, "20000000", "20000000", "Rule: Yes if it rains. Source: https://example.org/weather"]);
  assert.ok(BigInt(ticket.facts.excessYes) > 0n && ticket.facts.excessNo === "0");
  assert.ok(BigInt(ticket.facts.expectedLossPerDay) > 0n);
  assert.deepEqual([ticket.program.resolver, ticket.program.oracle, ticket.program.dispute, ticket.program.creatorFeeBps, ticket.program.paperExpectation.atOpeningBps], ["creator", false, false, 100, 5_000]);
  const bytes = Buffer.from(ticket.transaction, "base64");
  assert.ok(bytes.length <= MAX_TX_BYTES);
  const message = VersionedTransaction.deserialize(bytes).message;
  assert.equal(message.staticAccountKeys[0].toBase58(), owner, "the creator pays and is the only signer");
  const memo = message.compiledInstructions.find((c) => message.staticAccountKeys[c.programIdIndex].toBase58() === MEMO_PROGRAM_ID);
  assert.equal(Buffer.from(memo.data).toString("utf8"), ticket.facts.memo);
  assert.deepEqual(s.runs, ["create+deposit", "create+deposit"], "measured, then proven");

  /* What the creator wrote reads back from the creation's own message — and only from that market's creation. */
  const compiled = message.compiledInstructions;
  const keysOf = message.staticAccountKeys.map((k) => k.toBase58());
  assert.equal(creationMemoIn(keysOf, compiled, market), ticket.facts.memo);
  assert.equal(creationMemoIn(keysOf, compiled, OPEN_ADDRESS), null, "another market's creation says nothing of this one");
  assert.equal(creationMemoIn(keysOf, compiled.filter((c) => keysOf[c.programIdIndex] !== PM_AMM_PROGRAM_ID), market), null, "a memo alone is not a creation");

  /* The signed bytes are held to the ticket's terms, and are the ones relayed. */
  const signed = sign(ticket, person);
  const accepted = await acceptAction(ticket.terms, signed, chain);
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(Buffer.from(accepted.value.wire).toString("base64"), signed);
  assert.equal((await acceptAction({ ...ticket.terms, amount: "19999999" }, signed, chain)).message, "signed:AMOUNT");
  assert.equal((await acceptAction({ ...ticket.terms, memo: null }, signed, chain)).message, "signed:TERMS");
  assert.equal((await acceptAction(ticket.terms, ticket.transaction, chain)).message, "signed:SIGNATURE", "unsigned");
  const other = VersionedTransaction.deserialize(bytes);
  other.signatures[0] = await signAsync(other.message.serialize(), Keypair.generate().secretKey.slice(0, 32));
  assert.equal((await acceptAction(ticket.terms, Buffer.from(other.serialize()).toString("base64"), chain)).message, "signed:SIGNATURE", "another key's signature");
  assert.equal((await acceptAction(ticket.terms, "AAAA", chain)).message, "signed:UNREADABLE");

  /* Without a rule there is no memo; a rule too long for one transaction is refused with its size. */
  const bare = await actionTicket({ ...request, rule: null, source: null }, chain, NOW_IN_MARKET);
  assert.equal(bare.value.facts.memo, null);
  assert.equal(bare.value.terms.memo, null);
  const bareMessage = VersionedTransaction.deserialize(Buffer.from(bare.value.transaction, "base64")).message;
  assert.equal(creationMemoIn(bareMessage.staticAccountKeys.map((k) => k.toBase58()), bareMessage.compiledInstructions, market), null);
  const long = await actionTicket({ ...request, rule: "r".repeat(900) }, chain, NOW_IN_MARKET);
  assert.deepEqual([long.ok, long.code], [false, "VALIDATION_ERROR"]);
  assert.match(long.message, /take \d+ bytes; \d+ fit/);
  assert.equal((await actionTicket({ ...request, question: "q".repeat(151) }, chain, NOW_IN_MARKET)).code, "VALIDATION_ERROR");

  /* A long Cyrillic question: the name cut on chain, the whole question first in the memo — one transaction, checked. */
  const whole = "Чи перевищить ціна SOL 300 доларів до кінця першого кварталу 2027 року, за даними Pyth?";
  const cyr = await actionTicket({ ...request, question: whole }, chain, NOW_IN_MARKET);
  assert.equal(cyr.ok, true, JSON.stringify(cyr));
  assert.equal(cyr.value.facts.question, whole, "the ticket reads the whole question");
  assert.equal(cyr.value.terms.name, marketName(whole));
  assert.equal(cyr.value.facts.memo, `Question: ${whole} Rule: Yes if it rains. Source: https://example.org/weather`);
  const cyrBytes = Buffer.from(cyr.value.transaction, "base64");
  assert.ok(cyrBytes.length <= MAX_TX_BYTES);
  const cyrMessage = VersionedTransaction.deserialize(cyrBytes).message;
  const cyrKeys = cyrMessage.staticAccountKeys.map((k) => k.toBase58());
  const cyrMemo = creationMemoIn(cyrKeys, cyrMessage.compiledInstructions, market);
  assert.equal(questionInMemo(marketName(whole), cyrMemo), whole, "read back from the creation's own message");
  assert.equal((await acceptAction(cyr.value.terms, sign(cyr.value, person), chain)).ok, true, "the byte check holds the cut name and the memo");
  assert.equal((await acceptAction({ ...cyr.value.terms, name: whole }, sign(cyr.value, person), chain)).ok, false, "a name other than the sealed one is refused");
  const crowded = await actionTicket({ ...request, question: "я".repeat(150), rule: "п".repeat(120) }, chain, NOW_IN_MARKET);
  assert.match(crowded.message, /The question, the rule and the source take \d+ bytes; \d+ fit/);
  assert.equal((await actionTicket({ ...request, endTs: NOW_IN_MARKET + 200 }, chain, NOW_IN_MARKET)).code, "VALIDATION_ERROR");
  assert.equal((await actionTicket({ ...request, liquidity: 60_000_000n }, chain, NOW_IN_MARKET)).message, "Not enough balance for this amount.");
  assert.equal((await actionTicket({ ...request, owner: "nope" }, chain, NOW_IN_MARKET)).code, "VALIDATION_ERROR");
  s.taken.add(market);
  assert.equal((await actionTicket(request, chain, NOW_IN_MARKET)).code, "PROVIDER_UNAVAILABLE", "an address already taken is never built over");
});

test("liquidity goes in at the amount entered and comes out as tokens, with the pairs among them redeemed", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const { chain, s } = chainOf();
  s.tokens.set(ata(USDC_MINT, owner), 9_000_000n);

  const added = await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 4_000_000n }, chain, NOW_IN_MARKET);
  assert.equal(added.ok, true, JSON.stringify(added));
  assert.deepEqual(added.value.moves, { collateral: "-4000000", yes: "0", no: "0" });
  assert.deepEqual([added.value.facts.amount, added.value.facts.firstDeposit, added.value.terms.amount], ["4000000", true, "4000000"]);
  assert.ok(Number(added.value.facts.shares) > 0 && added.value.facts.partBps > 0 && added.value.facts.partBps < 10_000);
  assert.equal((await acceptAction(added.value.terms, sign(added.value, person), chain, NOW_IN_MARKET)).ok, true);

  /* The deposit's price guard: the chance it was built at is sealed, and a pool that has moved past the person's
     tolerance by the send is not deposited into — the program itself would take the deposit at any price. */
  const yesThen = depositPrice(MARKET, NOW_IN_MARKET);
  assert.deepEqual([added.value.terms.yesPpm, added.value.terms.toleranceBps], [Math.round(yesThen * 1_000_000), DEFAULT_TOLERANCE_BPS]);
  assert.deepEqual([added.value.facts.toleranceBps, added.value.facts.programHoldsPrice, added.value.program.depositPriceGuard], [100, false, false]);
  const pushed = { ...MARKET, reserveYes: MARKET.reserveNo, reserveNo: MARKET.reserveYes };
  assert.ok(Math.abs(depositPrice(pushed, NOW_IN_MARKET) - yesThen) > 0.01, "the pool was pushed more than a point of chance");
  s.markets.set(OPEN_ADDRESS, pushed);
  const stale = await acceptAction(added.value.terms, sign(added.value, person), chain, NOW_IN_MARKET);
  assert.deepEqual([stale.ok, stale.code, stale.message], [false, "QUOTE_EXPIRED", "The pool's price moved since this ticket; ask for a fresh one."]);
  assert.equal(priceMoved(added.value.terms, pushed, NOW_IN_MARKET), true);
  assert.equal(priceMoved({ ...added.value.terms, toleranceBps: 10_000 }, pushed, NOW_IN_MARKET), false, "the tolerance is the person's own, as wide as they set it");
  assert.equal(priceMoved({ ...added.value.terms, yesPpm: null }, MARKET, NOW_IN_MARKET), true, "a deposit with no sealed price is never sent");
  assert.equal(priceMoved(added.value.terms, MARKET, MARKET.endTs), true, "nor one whose market has ended meanwhile");
  s.markets.set(OPEN_ADDRESS, MARKET);
  const wide = await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 4_000_000n, slippageBps: 2_500 }, chain, NOW_IN_MARKET);
  assert.equal(wide.value.terms.toleranceBps, 2_500);
  assert.equal((await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 4_000_000n, slippageBps: -1 }, chain, NOW_IN_MARKET)).code, "VALIDATION_ERROR");
  assert.equal((await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 999n }, chain, NOW_IN_MARKET)).code, "VALIDATION_ERROR");
  assert.equal((await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 4_000_000n }, chain, MARKET.endTs)).message, "The market has ended; it takes no more liquidity.");
  assert.equal((await actionTicket({ action: "add", owner, market: RESOLVED_ADDRESS, amount: 4_000_000n }, chain, NOW_IN_MARKET)).code, "ORDER_REFUSED");
  assert.equal((await actionTicket({ action: "add", owner, market: PERSON, amount: 4_000_000n }, chain, NOW_IN_MARKET)).code, "NOT_FOUND");

  /* Out: the whole position mints 3.0 «Yes» and 5.0 «No»; the pairs among them come back as collateral. */
  assert.equal((await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true }, chain)).message, "This wallet has no liquidity on this market.");
  s.lps.set(`${OPEN_ADDRESS}:${owner}`, position(owner, 4_000_000n * ONE));
  s.position = { yes: 3_000_000n, no: 5_000_000n };
  s.runs.length = 0;
  const all = await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true, slippageBps: 0 }, chain);
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.deepEqual(s.runs, ["withdraw", "withdraw+redeem", "withdraw+redeem"], "what the program mints is read from a run before the pairs are set");
  assert.deepEqual([all.value.facts.yesOut, all.value.facts.noOut, all.value.facts.pairs, all.value.facts.closes], ["3000000", "5000000", "2999998", true]);
  assert.deepEqual(all.value.moves, { collateral: "2999998", yes: "2", no: "2000002" });
  assert.deepEqual([all.value.terms.shares, all.value.terms.pairs], [(4_000_000n * ONE).toString(), "2999998"]);
  assert.equal((await acceptAction(all.value.terms, sign(all.value, person), chain)).ok, true);
  assert.equal((await acceptAction({ ...all.value.terms, pairs: "2999997" }, sign(all.value, person), chain)).message, "signed:AMOUNT");

  const half = await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 5_000, redeem: false }, chain);
  assert.deepEqual([half.value.terms.shares, half.value.terms.pairs, half.value.facts.closes], [(2_000_000n * ONE).toString(), "0", false]);
  assert.deepEqual(half.value.moves, { collateral: "0", yes: "1500000", no: "2500000" });
  const margin = await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true }, chain);
  assert.deepEqual([margin.value.facts.pairs, margin.value.facts.toleranceBps], ["2970000", DEFAULT_TOLERANCE_BPS], "unnamed, a hundredth of the pairs stays unredeemed so a trade that lands first does not fail the withdrawal");
  assert.equal((await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true, slippageBps: 500 }, chain)).value.facts.pairs, "2850000", "the margin is the person's own");
  assert.equal((await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 0, redeem: true }, chain)).code, "VALIDATION_ERROR");
  assert.equal((await actionTicket({ action: "withdraw", owner, market: RESOLVED_ADDRESS, shareBps: 10_000, redeem: true }, chain)).message, "The market has its result: collect what it owes this wallet.");

  /* Residuals: nothing released yet is the program's own refusal, in words; released, they are minted and their pairs redeemed. */
  assert.equal((await actionTicket({ action: "residuals", owner, market: OPEN_ADDRESS, redeem: true }, chain)).message, "Nothing has been released to this position yet.");
  s.residuals = { yes: 40_000n, no: 90_000n };
  const residuals = await actionTicket({ action: "residuals", owner, market: OPEN_ADDRESS, redeem: true, slippageBps: 0 }, chain);
  assert.deepEqual([residuals.value.facts.yesOut, residuals.value.facts.noOut, residuals.value.facts.pairs], ["40000", "90000", "39998"]);
  assert.deepEqual(residuals.value.moves, { collateral: "39998", yes: "2", no: "50002" });

  /* A pair redeemed: every pair held unless an amount is named; never more than held. */
  assert.equal((await actionTicket({ action: "redeem", owner, market: OPEN_ADDRESS, amount: null }, chain)).code, "ORDER_REFUSED");
  s.tokens.set(ata(KEYS.yesMint, owner), 700_000n);
  s.tokens.set(ata(KEYS.noMint, owner), 900_000n);
  /* Tokens already in the wallet are the person's own position: a withdrawal never burns them unless asked. */
  const own = await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true, slippageBps: 0 }, chain);
  assert.deepEqual([own.value.facts.pairs, own.value.facts.redeemsHeld], ["2999998", false], "only the pairs the withdrawal itself mints");
  assert.deepEqual(own.value.moves, { collateral: "2999998", yes: "2", no: "2000002" }, "what the wallet held before is all still there");
  const withHeld = await actionTicket({ action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true, redeemHeld: true, slippageBps: 0 }, chain);
  assert.deepEqual([withHeld.value.facts.yesOut, withHeld.value.facts.noOut, withHeld.value.facts.pairs, withHeld.value.facts.redeemsHeld], ["3000000", "5000000", "3699998", true]);
  assert.deepEqual(withHeld.value.moves, { collateral: "3699998", yes: "-699998", no: "1300002" });
  const pair = await actionTicket({ action: "redeem", owner, market: OPEN_ADDRESS, amount: null }, chain);
  assert.deepEqual([pair.value.facts.pairs, pair.value.facts.held, pair.value.moves], ["700000", "700000", { collateral: "700000", yes: "-700000", no: "-700000" }]);
  assert.equal((await acceptAction(pair.value.terms, sign(pair.value, person), chain)).ok, true);
  const some = await actionTicket({ action: "redeem", owner, market: OPEN_ADDRESS, amount: 250_000n }, chain);
  assert.equal(some.value.terms.amount, "250000");
  assert.equal((await actionTicket({ action: "redeem", owner, market: OPEN_ADDRESS, amount: 700_001n }, chain)).message, "This wallet holds fewer pairs than that.");
});

test("the creator — any wallet that is the market's authority — names the result; a claim in a request is not enough", async () => {
  const creator = Keypair.generate();
  const owner = creator.publicKey.toBase58();
  const own = { ...MARKET, authority: owner };
  const { chain, s } = chainOf();
  s.markets.set(OPEN_ADDRESS, own);
  const after = MARKET.endTs + 60;
  assert.equal((await actionTicket({ action: "resolve", owner, market: OPEN_ADDRESS, side: "yes" }, chain, MARKET.endTs - 1)).message, "The market has not ended yet.");
  const answer = await actionTicket({ action: "resolve", owner, market: OPEN_ADDRESS, side: "yes" }, chain, after);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual([answer.value.facts.side, answer.value.terms.side, answer.value.moves], ["yes", "yes", { collateral: "0", yes: "0", no: "0" }]);
  assert.equal((await acceptAction(answer.value.terms, sign(answer.value, creator), chain)).ok, true);
  assert.equal((await acceptAction({ ...answer.value.terms, side: "no" }, sign(answer.value, creator), chain)).message, "signed:DIRECTION");

  /* Another wallet asks for the same market: refused at the ticket, and its own signature over such bytes is refused at the send. */
  const stranger = Keypair.generate();
  const refused = await actionTicket({ action: "resolve", owner: stranger.publicKey.toBase58(), market: OPEN_ADDRESS, side: "no" }, chain, after);
  assert.deepEqual([refused.ok, refused.code], [false, "FORBIDDEN"]);
  const forged = termsOf({ kind: "resolve", creator: stranger.publicKey.toBase58(), market: own, side: "no" });
  const bytes = VersionedTransaction.deserialize(resolveBytes(stranger.publicKey.toBase58(), own, "no", BLOCKHASH, budget));
  bytes.sign([stranger]);
  assert.equal((await acceptAction(forged, Buffer.from(bytes.serialize()).toString("base64"), chain)).message, "signed:AUTHORITY");
  /* The creator's signature over bytes that name the stranger as the signer is not a signature of those bytes. */
  assert.equal((await acceptAction(answer.value.terms, Buffer.from(bytes.serialize()).toString("base64"), chain)).ok, false);

  s.markets.set(OPEN_ADDRESS, { ...own, group: STRANGER });
  assert.equal((await actionTicket({ action: "resolve", owner, market: OPEN_ADDRESS, side: "yes" }, chain, after)).message, "An outcome of a group resolves with its group.");
  s.markets.set(OPEN_ADDRESS, { ...own, resolved: true, winningSide: 1 });
  assert.equal((await actionTicket({ action: "resolve", owner, market: OPEN_ADDRESS, side: "yes" }, chain, after)).message, "The market already has its result.");
});

test("after the result any wallet collects: its residuals minted, its winning tokens paid one for one", async () => {
  const lp = Keypair.generate();
  const owner = lp.publicKey.toBase58();
  const { chain, s } = chainOf();
  const won = { ...MARKET, resolved: true, winningSide: 1, cumYesPerShare: MARKET.cumYesPerShare + ONE / 4n };
  s.markets.set(OPEN_ADDRESS, won);
  assert.equal((await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain)).message, "Nothing left to collect on this market.");
  s.lps.set(`${OPEN_ADDRESS}:${owner}`, position(owner, 8_000_000n * ONE));
  s.residuals = { yes: 2_000_000n, no: 0n };
  s.tokens.set(ata(KEYS.yesMint, owner), 500_000n);
  const answer = await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain);
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(s.runs.at(-1), "residuals+claim");
  assert.deepEqual([answer.value.facts.residuals, answer.value.facts.winner, answer.value.facts.paid, answer.value.terms.residuals], [true, "yes", "2500000", true]);
  assert.equal((await acceptAction(answer.value.terms, sign(answer.value, lp), chain)).ok, true);

  /* A holder with no LP position: the claim alone. */
  const holder = Keypair.generate().publicKey.toBase58();
  s.tokens.set(ata(KEYS.yesMint, holder), 300_000n);
  s.residuals = { yes: 0n, no: 0n };
  const claim = await actionTicket({ action: "collect", owner: holder, market: OPEN_ADDRESS }, chain);
  assert.deepEqual([claim.value.facts.residuals, claim.value.facts.paid, s.runs.at(-1)], [false, "300000", "claim"]);
  s.markets.set(OPEN_ADDRESS, MARKET);
  assert.equal((await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain)).message, "The market has no result yet.");
});

/* ------------------------------------------------------------------ the stop */

test("the stop holds a new market and added liquidity only; every way out is built and accepted whatever is stopped", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const { chain, s } = chainOf({ open: false });
  s.tokens.set(ata(USDC_MINT, owner), 9_000_000n);
  s.tokens.set(ata(KEYS.yesMint, owner), 700_000n);
  s.tokens.set(ata(KEYS.noMint, owner), 900_000n);
  s.lps.set(`${OPEN_ADDRESS}:${owner}`, position(owner, 4_000_000n * ONE));
  s.position = { yes: 3_000_000n, no: 5_000_000n };
  s.residuals = { yes: 40_000n, no: 90_000n };
  const create = { action: "create", owner, question: "Q?", endTs: END, openingBps: 5_000, liquidity: 1_000_000n };
  for (const request of [create, { action: "add", owner, market: OPEN_ADDRESS, amount: 1_000_000n }]) {
    const held = await actionTicket(request, chain, NOW_IN_MARKET);
    assert.deepEqual([held.ok, held.code], [false, "UNAVAILABLE"], request.action);
  }
  assert.deepEqual(s.runs, [], "nothing of new risk is even simulated");
  const exits = [
    { action: "withdraw", owner, market: OPEN_ADDRESS, shareBps: 10_000, redeem: true },
    { action: "residuals", owner, market: OPEN_ADDRESS, redeem: false },
    { action: "redeem", owner, market: OPEN_ADDRESS, amount: null },
  ];
  for (const request of exits) {
    const answer = await actionTicket(request, chain, NOW_IN_MARKET);
    assert.equal(answer.ok, true, `${request.action}: ${JSON.stringify(answer)}`);
    assert.equal((await acceptAction(answer.value.terms, sign(answer.value, person), chain)).ok, true, request.action);
  }
  s.markets.set(OPEN_ADDRESS, { ...MARKET, authority: owner });
  const resolve = await actionTicket({ action: "resolve", owner, market: OPEN_ADDRESS, side: "no" }, chain, MARKET.endTs + 1);
  assert.equal(resolve.ok, true);
  assert.equal((await acceptAction(resolve.value.terms, sign(resolve.value, person), chain)).ok, true);
  s.markets.set(OPEN_ADDRESS, { ...MARKET, resolved: true, winningSide: 2 });
  assert.equal((await actionTicket({ action: "collect", owner, market: OPEN_ADDRESS }, chain)).ok, true);

  /* New risk sealed while open is new risk still once the stop is on: its signed bytes are not accepted. */
  s.open = true;
  s.markets.set(OPEN_ADDRESS, MARKET);
  const sealedOpen = await actionTicket({ action: "add", owner, market: OPEN_ADDRESS, amount: 1_000_000n }, chain, NOW_IN_MARKET);
  s.open = false;
  assert.equal((await acceptAction(sealedOpen.value.terms, sign(sealedOpen.value, person), chain)).code, "UNAVAILABLE");
});

test("the provider's own switch holds a buy only: a sell and a claim are never answered «switched off»", async () => {
  const before = { rpc: process.env.RYNTRA_SOLANA_RPC_MAINNET, sw: process.env.RYNTRA_PMAMM };
  /* No endpoint answers here: whatever gets past the switch reaches for the chain and finds none. */
  process.env.RYNTRA_SOLANA_RPC_MAINNET = "http://127.0.0.1:9";
  process.env.RYNTRA_PMAMM = "closed";
  try {
    const { pmAmmProvider, pmAmmOpen } = await import("./provider.ts");
    assert.equal(pmAmmOpen(), false);
    const trade = (kind) => pmAmmProvider.ticket({ owner: PERSON, market: OPEN_ADDRESS, kind, side: "yes", amount: 1_000_000n });
    const buy = await trade("buy");
    assert.deepEqual([buy.ok, buy.code], [false, "UNAVAILABLE"]);
    const sell = await trade("sell");
    assert.deepEqual([sell.ok, sell.code], [false, "PROVIDER_UNAVAILABLE"], "past the switch, at the chain");
    const claim = await pmAmmProvider.claim(PERSON, RESOLVED_ADDRESS);
    assert.deepEqual([claim.ok, claim.code], [false, "PROVIDER_UNAVAILABLE"]);
    assert.equal((await pmAmmProvider.market(OPEN_ADDRESS)).code, "PROVIDER_UNAVAILABLE", "the market a holding is on still reads");
    assert.equal((await pmAmmProvider.positions(PERSON)).code, "PROVIDER_UNAVAILABLE", "holdings still read");
    assert.equal((await pmAmmProvider.markets()).code, "UNAVAILABLE", "the list is what the switch hides");
  } finally {
    for (const [name, value] of [["RYNTRA_SOLANA_RPC_MAINNET", before.rpc], ["RYNTRA_PMAMM", before.sw]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
