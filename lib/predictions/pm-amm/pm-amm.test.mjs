// Run from repo root: node --test lib/predictions/pm-amm/pm-amm.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { signAsync } from "@noble/ed25519";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";

import { budgetFor, claimBytes, collectBytes, createBytes, resolveBytes, seal, tradeBytes, unitsFromSimulation } from "./build.ts";
import { endSeconds, recordOf, recordProblems, RYNTRA_MARKETS, ruleMemo, ryntraRecordOf } from "./catalog.ts";
import { checkCreatorTransaction, checkPersonTransaction } from "./check.ts";
import { IX, MARKET_DISCRIMINATOR, MEMO_PROGRAM_ID, PM_AMM_PROGRAM_ID, PM_AMM_RISK, PRIORITY_FEE_CEILING_LAMPORTS, PROTOCOL_DAO, RYNTRA_MARK, USDC_MINT } from "./constants.ts";
import { effectsOf, judgeEffects, tokenAmount } from "./effects.ts";
import { createAtaIdempotentIx, readComputeBudget, readInitialize, readResolve, readSwap, swapIx, unitLimitIx } from "./ix.ts";
import { ata, daoFeeAccount, decodeLpPosition, decodeMarket, i80f48ToNumber, LP_POSITION_DISCRIMINATOR, LP_POSITION_SIZE, marketAddress, marketKeys, marketKeysHold, marketPhase, pendingResiduals, winner } from "./market.ts";
import { capitalPhi, estimateBuy, estimateSell, feeOf, feeSplit, leastOf, phi, poolNow, reservesAt, yesPrice } from "./math.ts";
import { acceptSigned, walletCore } from "./signed.ts";
import { eventOf, eventSummary, listable, parseOutcomeId, poolFacts } from "./view.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/markets-mainnet.json", import.meta.url), "utf8"));
const OPEN_ADDRESS = "8zHWRgXmACoNMpxk3wpEN64uyY69umsnqer26aghSQr6";
const RESOLVED_ADDRESS = "GaQNugHPuNbKCUmtn5SA6UZjU6MaJ22FA91nNEPNkmBP";
const marketFrom = (address) => decodeMarket(address, Buffer.from(fixture.accounts[address], "base64"));
/** The unresolved mainnet market, as if it still traded (the checks do not read the clock). */
const MARKET = marketFrom(OPEN_ADDRESS);
const RESOLVED = marketFrom(RESOLVED_ADDRESS);
const PERSON = "5fyDQGEkupmkacUwG1CSmzfL7e1AUA2uUe7VgvuH63Xx";
const STRANGER = "7dzP3oEEPtfDNhpKBhKLuJ3GQ1u3WmVG9u418sc7feho";
const BLOCKHASH = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW_IN_MARKET = MARKET.endTs - 86_400;

const anchorDiscriminator = (preimage) => [...createHash("sha256").update(preimage).digest().subarray(0, 8)];

test("the instruction and account discriminators are Anchor's own", () => {
  const names = { swap: "swap", claimWinnings: "claim_winnings", initializeMarket: "initialize_market", depositLiquidity: "deposit_liquidity", resolveMarket: "resolve_market", claimLpResiduals: "claim_lp_residuals" };
  for (const [key, snake] of Object.entries(names)) assert.deepEqual([...IX[key]], anchorDiscriminator(`global:${snake}`), key);
  assert.deepEqual([...MARKET_DISCRIMINATOR], anchorDiscriminator("account:Market"));
});

test("a mainnet market decodes, and its address and accounts derive from its id", () => {
  assert.ok(MARKET);
  assert.equal(MARKET.name, "Will Predict be hacked by the end of June");
  assert.equal(MARKET.authority, "5sGbKbqR3Mziinyc7yeZBSucdnfUQkrChXTsAfBGuS1G");
  assert.equal(MARKET.collateralMint, USDC_MINT);
  assert.equal(MARKET.resolved, false);
  assert.equal(MARKET.group, null);
  assert.equal(marketAddress(MARKET.marketId), OPEN_ADDRESS);
  assert.ok(marketKeysHold(MARKET));
  assert.ok(i80f48ToNumber(MARKET.lZero) > 0);
  assert.equal(RESOLVED.resolved, true);
  assert.equal(winner(RESOLVED), "no");
  assert.equal(marketPhase(RESOLVED, RESOLVED.endTs + 1), "resolved");
  assert.equal(marketPhase(MARKET, MARKET.endTs + 1), "closed");
  assert.equal(marketPhase(MARKET, NOW_IN_MARKET), "open");
  assert.equal(decodeMarket(OPEN_ADDRESS, Buffer.alloc(443)), null, "no discriminator — not a market");
  assert.equal(decodeMarket(OPEN_ADDRESS, Buffer.alloc(400)), null, "an old layout is skipped");
});

test("an LP's pending residuals: released per share since the checkpoint, times shares, plus the surplus", () => {
  assert.deepEqual([...LP_POSITION_DISCRIMINATOR], anchorDiscriminator("account:LpPosition"));
  const one = 1n << 48n;
  const data = Buffer.alloc(LP_POSITION_SIZE);
  Buffer.from(LP_POSITION_DISCRIMINATOR).copy(data, 0);
  new PublicKey(STRANGER).toBuffer().copy(data, 8);
  new PublicKey(OPEN_ADDRESS).toBuffer().copy(data, 40);
  const u128 = (value, at) => {
    data.writeBigUInt64LE(value & ((1n << 64n) - 1n), at);
    data.writeBigUInt64LE(value >> 64n, at + 8);
  };
  u128(10_000_000n * one, 72); // 10 USDC of shares
  u128(one / 10n, 96); // yes checkpoint 0.1 per share
  u128(0n, 112);
  data.writeBigUInt64LE(5n, 129);
  data.writeBigUInt64LE(0n, 137);
  const lp = decodeLpPosition(data);
  assert.equal(lp.owner, STRANGER);
  assert.equal(lp.shares, 10_000_000n * one);
  const market = { ...MARKET, cumYesPerShare: one / 2n, cumNoPerShare: one / 4n };
  assert.deepEqual(pendingResiduals(market, lp), { yes: 4_000_005n, no: 2_500_000n });
  assert.deepEqual(pendingResiduals({ ...market, cumYesPerShare: 0n, cumNoPerShare: 0n }, lp), { yes: 5n, no: 0n });
});

test("i80f48 keeps the integer part whole", () => {
  assert.equal(i80f48ToNumber(5n << 48n), 5);
  assert.equal(i80f48ToNumber((1n << 48n) / 2n), 0.5);
  assert.equal(i80f48ToNumber(10_000_000_000n << 48n), 10_000_000_000);
});

/* The pool right after a first deposit of 10 USDC at 50 %: L such that max(x, y) = deposit. */
function freshPool(deposit) {
  const l = deposit / phi(0);
  const { x, y } = reservesAt(0, l);
  return { x, y, l, yes: capitalPhi(0) };
}

test("the curve's estimate equals what the program paid on mainnet, to the micro-USDC", () => {
  /* Simulated on mainnet 01.12.2026 (`scripts/predictions/pm-amm-simulate.mjs`, step «cycle»):
     10 USDC of liquidity at 50 %, a buy of 1 USDC of «Yes», then a sell of 0.856091 «Yes». */
  const pool = freshPool(10_000_000);
  const buy = estimateBuy(pool, "yes", 1_000_000n);
  assert.equal(buy.amountOut, 1_902_425n);
  assert.equal(buy.fee, 20_000n);
  const net = Number(1_000_000n - buy.fee);
  const afterBuy = { x: pool.x + net - Number(buy.amountOut), y: pool.y + net, l: pool.l };
  const sell = estimateSell({ ...afterBuy, yes: capitalPhi((afterBuy.y - afterBuy.x) / pool.l) }, "yes", 856_091n);
  assert.equal(sell.amountOut, 439_159n);
  assert.ok(buy.yesAfter > 0.5 && sell.yesAfter < buy.yesAfter);
  assert.equal(estimateBuy(pool, "yes", 0n), null);
  const no = estimateBuy(pool, "no", 1_000_000n);
  assert.equal(no.amountOut, buy.amountOut, "symmetric at 50 %");
  assert.ok(no.yesAfter < 0.5);
});

test("the pool moves through the accrual to now: same price, less liquidity", () => {
  const at = poolNow(MARKET, NOW_IN_MARKET);
  const later = poolNow(MARKET, NOW_IN_MARKET + 3_600);
  assert.ok(at && later);
  assert.ok(Math.abs(at.yes - later.yes) < 1e-9);
  assert.ok(later.l < at.l && later.x < at.x && later.y < at.y);
  assert.equal(poolNow(MARKET, MARKET.endTs), null, "nothing trades past the end");
  assert.equal(poolNow(RESOLVED, RESOLVED.endTs - 10), null, "nothing trades once resolved");
  assert.equal(yesPrice(RESOLVED, RESOLVED.endTs + 1), 0);
});

test("fee, its split and the least received", () => {
  assert.equal(feeOf(1_000_000n), 20_000n);
  assert.equal(feeOf(49n), 0n);
  assert.deepEqual(feeSplit(20_001n), { protocol: 10_000n, creator: 10_001n });
  assert.equal(leastOf(1_000_000n, 100), 990_000n);
  assert.equal(leastOf(1_000_000n, 0), 1_000_000n);
  assert.equal(leastOf(1_000_000n, 10_000), 0n);
});

test("instructions read back as written", () => {
  const keys = marketKeys(OPEN_ADDRESS);
  const ix = swapIx(
    { signer: PERSON, market: OPEN_ADDRESS, collateralMint: USDC_MINT, yesMint: keys.yesMint, noMint: keys.noMint, vault: keys.vault, userCollateral: ata(USDC_MINT, PERSON), userYes: ata(keys.yesMint, PERSON), userNo: ata(keys.noMint, PERSON), daoCollateral: daoFeeAccount(USDC_MINT), creatorCollateral: null },
    "NoToUsdc",
    5n,
    3n,
  );
  assert.deepEqual(readSwap(ix.data), { direction: "NoToUsdc", amountIn: 5n, minOutput: 3n });
  assert.equal(ix.keys[10].pubkey.toBase58(), PM_AMM_PROGRAM_ID, "an absent creator account is the program's id");
  assert.equal(ix.keys[10].isWritable, false);
  assert.deepEqual(readComputeBudget(unitLimitIx(300_000).data), { kind: "limit", units: 300_000 });
  const record = RYNTRA_MARKETS[0];
  const bytes = createBytes({ creator: STRANGER, marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: 7_000, liquidity: 1n, collateralMint: USDC_MINT, memo: ruleMemo(record), blockhash: BLOCKHASH, budget: budgetFor(600_000) });
  const message = VersionedTransaction.deserialize(bytes).message;
  const init = message.compiledInstructions.find((c) => message.staticAccountKeys[c.programIdIndex].toBase58() === PM_AMM_PROGRAM_ID);
  assert.deepEqual(readInitialize(init.data), { marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: 7_000 });
  const resolve = VersionedTransaction.deserialize(resolveBytes(STRANGER, MARKET, "yes", BLOCKHASH, budgetFor(20_000))).message;
  const own = resolve.compiledInstructions.find((c) => resolve.staticAccountKeys[c.programIdIndex].toBase58() === PM_AMM_PROGRAM_ID);
  assert.equal(readResolve(own.data), "yes");
});

/* ------------------------------------------------------------------ the person's check */

const buyIntent = (extra = {}) => ({ kind: "buy", owner: PERSON, market: MARKET, side: "yes", amountIn: 2_000_000n, leastOut: 3_000_000n, ...extra });
const buyBytes = (extra = {}) =>
  tradeBytes({ owner: PERSON, market: MARKET, kind: "buy", side: "yes", amountIn: 2_000_000n, minOutput: 3_000_000n, exist: { collateral: true, yes: false, no: false }, blockhash: BLOCKHASH, budget: budgetFor(300_000), ...extra });

/** The same message with one more instruction or another account list — what a tampered build looks like. */
function rebuilt(bytes, change) {
  const message = VersionedTransaction.deserialize(bytes).message;
  const decompiled = TransactionMessage.decompile(message);
  change(decompiled);
  return new VersionedTransaction(decompiled.compileToV0Message()).serialize();
}

/** The program's own instruction of a decompiled message; Ryntra's mark rides after it. */
const ownOf = (m) => m.instructions.findLast((ix) => ix.programId.toBase58() === PM_AMM_PROGRAM_ID);
const memosOf = (bytes) => {
  const message = VersionedTransaction.deserialize(bytes).message;
  return message.compiledInstructions.filter((c) => message.staticAccountKeys[c.programIdIndex].toBase58() === MEMO_PROGRAM_ID);
};
const withoutMark = (m) => {
  m.instructions = m.instructions.filter((ix) => ix.programId.toBase58() !== MEMO_PROGRAM_ID);
};
const memo = (text) => new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [], data: Buffer.from(text) });

test("a person's buy passes its check exactly as built", () => {
  assert.deepEqual(checkPersonTransaction(buyBytes(), buyIntent()), { ok: true });
  const sell = tradeBytes({ owner: PERSON, market: MARKET, kind: "sell", side: "no", amountIn: 1_000n, minOutput: 400n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget: budgetFor(300_000) });
  assert.deepEqual(checkPersonTransaction(sell, { kind: "sell", owner: PERSON, market: MARKET, side: "no", amountIn: 1_000n, leastOut: 400n }), { ok: true });
  const claim = claimBytes(PERSON, RESOLVED, { collateral: false, yes: true, no: true }, BLOCKHASH, budgetFor(200_000));
  assert.deepEqual(checkPersonTransaction(claim, { kind: "claim", owner: PERSON, market: RESOLVED }), { ok: true });
});

test("the person's check refuses every way the bytes could take more or pay someone else", () => {
  const bytes = buyBytes();
  assert.equal(checkPersonTransaction(bytes, buyIntent({ amountIn: 1_999_999n })).reason, "AMOUNT");
  assert.equal(checkPersonTransaction(bytes, buyIntent({ leastOut: 3_000_001n })).reason, "MINIMUM");
  assert.equal(checkPersonTransaction(bytes, buyIntent({ side: "no" })).reason, "DIRECTION");
  assert.equal(checkPersonTransaction(bytes, { kind: "sell", owner: PERSON, market: MARKET, side: "yes", amountIn: 2_000_000n, leastOut: 0n }).reason, "DIRECTION");
  assert.equal(checkPersonTransaction(bytes, buyIntent({ owner: STRANGER })).reason, "PAYER");
  assert.equal(checkPersonTransaction(buyBytes({ minOutput: 0n }), buyIntent({ leastOut: 0n })).reason, "MINIMUM", "a zero minimum is never shown");

  const transfer = rebuilt(bytes, (m) => m.instructions.push(SystemProgram.transfer({ fromPubkey: new PublicKey(PERSON), toPubkey: new PublicKey(STRANGER), lamports: 1 })));
  assert.equal(checkPersonTransaction(transfer, buyIntent()).reason, "PROGRAM");

  const foreignAta = rebuilt(bytes, (m) => m.instructions.splice(2, 0, createAtaIdempotentIx(PERSON, ata(USDC_MINT, STRANGER), STRANGER, USDC_MINT)));
  assert.equal(checkPersonTransaction(foreignAta, buyIntent()).reason, "TOKEN_ACCOUNT");

  const otherCreator = rebuilt(bytes, (m) => {
    const swap = ownOf(m);
    swap.keys[10] = { ...swap.keys[10], pubkey: new PublicKey(ata(USDC_MINT, STRANGER)) };
  });
  assert.equal(checkPersonTransaction(otherCreator, buyIntent()).reason, "ACCOUNTS");

  const otherReceiver = rebuilt(bytes, (m) => {
    const swap = ownOf(m);
    swap.keys[7] = { ...swap.keys[7], pubkey: new PublicKey(ata(marketKeys(OPEN_ADDRESS).yesMint, STRANGER)) };
  });
  assert.equal(checkPersonTransaction(otherReceiver, buyIntent()).reason, "ACCOUNTS");

  const twoSwaps = rebuilt(bytes, (m) => m.instructions.push(ownOf(m)));
  assert.equal(checkPersonTransaction(twoSwaps, buyIntent()).reason, "SHAPE");

  const cosigned = rebuilt(bytes, (m) => ownOf(m).keys.push({ pubkey: Keypair.generate().publicKey, isSigner: true, isWritable: false }));
  assert.equal(checkPersonTransaction(cosigned, buyIntent()).reason, "SIGNERS");

  const pricey = tradeBytes({ owner: PERSON, market: MARKET, kind: "buy", side: "yes", amountIn: 2_000_000n, minOutput: 3_000_000n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget: { units: 1_400_000, microLamports: 10_000_000 } });
  assert.equal(checkPersonTransaction(pricey, buyIntent()).reason, "BUDGET");

  assert.equal(checkPersonTransaction(Uint8Array.from([1, 2, 3]), buyIntent()).reason, "SHAPE");
});

test("every pm-AMM transaction Ryntra builds for a person carries Ryntra's mark, and the check holds it to that", () => {
  const bytes = buyBytes();
  const memos = memosOf(bytes);
  assert.equal(memos.length, 1);
  assert.equal(memos[0].accountKeyIndexes.length, 0, "a memo of no accounts");
  assert.equal(Buffer.from(memos[0].data).toString("utf8"), RYNTRA_MARK);
  assert.equal(RYNTRA_MARK, "ryntra:via:1");
  for (const built of [
    claimBytes(PERSON, RESOLVED, { collateral: false, yes: true, no: true }, BLOCKHASH, budgetFor(200_000)),
    resolveBytes(MARKET.authority, MARKET, "no", BLOCKHASH, budgetFor(20_000)),
    collectBytes(RESOLVED.authority, RESOLVED, { collateral: true, yes: false, no: true }, BLOCKHASH, budgetFor(300_000)),
  ]) {
    assert.deepEqual(memosOf(built).map((c) => Buffer.from(c.data).toString("utf8")), [RYNTRA_MARK]);
  }
  assert.equal(checkPersonTransaction(rebuilt(bytes, withoutMark), buyIntent()).reason, "TERMS", "Ryntra's mark left out");
  assert.equal(checkPersonTransaction(rebuilt(bytes, (m) => { withoutMark(m); m.instructions.push(memo("ryntra:via:2")); }), buyIntent()).reason, "TERMS", "a mark that is not Ryntra's");
  assert.equal(checkPersonTransaction(rebuilt(bytes, (m) => m.instructions.push(memo(RYNTRA_MARK))), buyIntent()).reason, "TERMS", "one mark, not two");
  assert.equal(checkPersonTransaction(rebuilt(bytes, (m) => m.instructions.push(new TransactionInstruction({ programId: new PublicKey(MEMO_PROGRAM_ID), keys: [{ pubkey: new PublicKey(STRANGER), isSigner: false, isWritable: true }], data: Buffer.from(RYNTRA_MARK) }))), buyIntent()).reason, "PROGRAM", "a memo that names an account is not a mark");
});

test("the protocol's fee account is the protocol's own ATA, off the curve", () => {
  assert.equal(PublicKey.isOnCurve(new PublicKey(PROTOCOL_DAO).toBytes()), false);
  assert.equal(daoFeeAccount(USDC_MINT), "HdLPMNJ9M65hzrDbzAyeBZAuLz95fq61C9xUCRv65QN6");
});

/* ------------------------------------------------------------------ the creator's check */

test("a creation from the record passes; any other name, end, memo or deposit is refused", () => {
  const record = RYNTRA_MARKETS[1];
  const intent = { kind: "create", creator: STRANGER, marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: record.openingBps, liquidity: 25_000_000n, collateralMint: USDC_MINT, memo: ruleMemo(record) };
  const build = (over = {}) => createBytes({ ...intent, blockhash: BLOCKHASH, budget: budgetFor(1_100_000), ...over });
  assert.deepEqual(checkCreatorTransaction(build(), intent), { ok: true });
  assert.equal(checkCreatorTransaction(build({ name: "SOL above $1 at 00:00 UTC on 8 Dec 2026?" }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(build({ endTs: intent.endTs + 1 }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(build({ memo: "Rule: whatever the creator likes." }), intent).reason, "TERMS");
  assert.equal(checkCreatorTransaction(build({ liquidity: 1n }), intent).reason, "AMOUNT");
  assert.equal(checkCreatorTransaction(build(), { ...intent, creator: PERSON }).reason, "PAYER");
  assert.deepEqual(memosOf(build()).map((c) => Buffer.from(c.data).toString("utf8")), [ruleMemo(record)], "the rule's memo marks a creation; no second memo");
  const bare = { ...intent, memo: null };
  assert.deepEqual(memosOf(build({ memo: null })).map((c) => Buffer.from(c.data).toString("utf8")), [RYNTRA_MARK], "a creation without a rule carries the mark");
  assert.deepEqual(checkCreatorTransaction(build({ memo: null }), bare), { ok: true });
  assert.equal(checkCreatorTransaction(build({ memo: null }), intent).reason, "TERMS", "the mark in place of the rule");
  assert.equal(checkCreatorTransaction(build(), bare).reason, "TERMS", "a rule where the ticket has none");
});

test("a resolution names the side asked, by the market's own creator only", () => {
  const creator = MARKET.authority;
  const bytes = resolveBytes(creator, MARKET, "no", BLOCKHASH, budgetFor(20_000));
  assert.deepEqual(checkCreatorTransaction(bytes, { kind: "resolve", creator, market: MARKET, side: "no" }), { ok: true });
  assert.equal(checkCreatorTransaction(bytes, { kind: "resolve", creator, market: MARKET, side: "yes" }).reason, "DIRECTION");
  assert.equal(checkCreatorTransaction(resolveBytes(STRANGER, MARKET, "no", BLOCKHASH, budgetFor(20_000)), { kind: "resolve", creator: STRANGER, market: MARKET, side: "no" }).reason, "AUTHORITY");
  const collect = collectBytes(RESOLVED.authority, RESOLVED, { collateral: true, yes: false, no: true }, BLOCKHASH, budgetFor(300_000));
  assert.deepEqual(checkCreatorTransaction(collect, { kind: "collect", creator: RESOLVED.authority, market: RESOLVED, residuals: true }), { ok: true });
  assert.equal(checkCreatorTransaction(collect, { kind: "collect", creator: RESOLVED.authority, market: RESOLVED, residuals: false }).reason, "SHAPE");
  const claimOnly = collectBytes(RESOLVED.authority, RESOLVED, { collateral: true, yes: true, no: true }, BLOCKHASH, budgetFor(300_000), false);
  assert.deepEqual(checkCreatorTransaction(claimOnly, { kind: "collect", creator: RESOLVED.authority, market: RESOLVED, residuals: false }), { ok: true });
});

/* ------------------------------------------------------------------ effects */

test("simulated moves are judged against what the person was shown", () => {
  const before = { collateral: 5_000_000n, yes: null, no: null, dao: 100n, creator: 7n };
  const after = { collateral: 3_000_000n, yes: 3_100_000n, no: 0n, dao: 20_100n, creator: 20_007n };
  const effects = effectsOf(before, after);
  assert.deepEqual(judgeEffects(effects, { kind: "buy", side: "yes", amountIn: 2_000_000n, leastOut: 3_000_000n }, 40_000n), { ok: true, received: 3_100_000n, feeProven: true });
  assert.equal(judgeEffects(effects, { kind: "buy", side: "yes", amountIn: 1_999_999n, leastOut: 3_000_000n }, 40_000n).ok, false);
  assert.equal(judgeEffects(effects, { kind: "buy", side: "yes", amountIn: 2_000_000n, leastOut: 3_100_001n }, 40_000n).ok, false);
  assert.equal(judgeEffects(effects, { kind: "buy", side: "yes", amountIn: 2_000_000n, leastOut: 3_000_000n }, 40_002n).feeProven, false);
  const sold = effectsOf({ collateral: 0n, yes: 1_000n, no: 0n, dao: 0n, creator: 0n }, { collateral: 490n, yes: 0n, no: 0n, dao: 5n, creator: 5n });
  assert.deepEqual(judgeEffects(sold, { kind: "sell", side: "yes", amountIn: 1_000n, leastOut: 480n }, 10n), { ok: true, received: 490n, feeProven: true });
  assert.equal(judgeEffects(sold, { kind: "sell", side: "no", amountIn: 1_000n, leastOut: 480n }, 10n).ok, false);
  const claimed = effectsOf({ collateral: 1n, yes: 0n, no: 7_000n, dao: 0n, creator: 0n }, { collateral: 7_001n, yes: null, no: null, dao: 0n, creator: 0n });
  assert.deepEqual(judgeEffects(claimed, { kind: "claim", winning: 7_000n }, null), { ok: true, received: 7_000n, feeProven: false });
  assert.equal(judgeEffects(claimed, { kind: "claim", winning: 6_999n }, null).ok, false);
  const account = Buffer.alloc(165);
  account.writeBigUInt64LE(42n, 64);
  assert.equal(tokenAmount(account), 42n);
  assert.equal(tokenAmount(null), null);
});

/* ------------------------------------------------------------------ the record and the shelf */

test("every market on Ryntra's record fits the program and one transaction", () => {
  const addresses = new Set();
  for (const record of RYNTRA_MARKETS) {
    assert.deepEqual(recordProblems(record), [], record.question);
    const address = marketAddress(record.marketId);
    assert.ok(!addresses.has(address), "one address per record");
    addresses.add(address);
    assert.equal(recordOf(address), record);
    const bytes = createBytes({ creator: STRANGER, marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: record.openingBps, liquidity: 1_000_000_000n, collateralMint: USDC_MINT, memo: ruleMemo(record), blockhash: BLOCKHASH, budget: budgetFor(1_400_000) });
    assert.ok(bytes.length <= 1_232);
    assert.match(ruleMemo(record), /^Rule: Yes if .+ Source: .+/);
  }
});

test("a pm-AMM market is an event card like any provider's", () => {
  const card = eventSummary(MARKET, NOW_IN_MARKET, STRANGER);
  assert.equal(card.venue, "pm-amm");
  assert.equal(card.status, "open");
  assert.equal(card.leading.length, 2);
  assert.ok(Math.abs(card.leading[0].probability + card.leading[1].probability - 1) < 1e-12);
  assert.deepEqual(parseOutcomeId(card.leading[0].id), { market: OPEN_ADDRESS, side: "yes" });
  assert.equal(parseOutcomeId("nonsense:yes"), null);
  assert.ok(listable(MARKET, NOW_IN_MARKET));
  const event = eventOf(RESOLVED, RESOLVED.endTs + 10, STRANGER);
  assert.equal(event.status, "resolved");
  assert.deepEqual(event.markets[0].outcomes.map((o) => o.winner), [false, true]);
  assert.equal(event.markets[0].rules.primary, null, "another creator's market carries no rule of Ryntra's");
});

test("a card's pool facts are the chain's own: who made the market and when, what its vault holds, the fee, the side named", () => {
  // Without a read of the vault there is no figure — never a zero in its place.
  const bare = eventSummary(MARKET, NOW_IN_MARKET, STRANGER).pool;
  assert.deepEqual(bare, { createdAt: new Date(MARKET.startTs * 1000).toISOString(), creator: MARKET.authority, ryntra: false, heldRaw: null, coin: { mint: USDC_MINT, symbol: "USDC", decimals: 6 }, feeBps: 200, winner: null });
  // The vault's balance, as read, raw; an empty vault is a real zero.
  assert.equal(eventSummary(MARKET, NOW_IN_MARKET, STRANGER, { held: 1_234_560_000n }).pool.heldRaw, "1234560000");
  assert.equal(poolFacts(MARKET, STRANGER, { held: 0n }).heldRaw, "0");
  // A market in another coin says no symbol and no decimals until its mint is read; the page reads them.
  const other = { ...MARKET, collateralMint: "So11111111111111111111111111111111111111112" };
  assert.deepEqual(poolFacts(other, STRANGER).coin, { mint: other.collateralMint, symbol: null, decimals: null });
  assert.equal(poolFacts(other, STRANGER, { held: 5n, decimals: 9 }).coin.decimals, 9);
  // The side its creator named, and the same facts on the market's own page.
  const page = eventOf(RESOLVED, RESOLVED.endTs + 10, STRANGER, { held: 42n, decimals: 6 });
  assert.equal(page.pool.winner, winner(RESOLVED));
  assert.equal(page.pool.heldRaw, "42");
  // Ryntra's mark stands only on a market Ryntra's creator wallet made from its record.
  const record = RYNTRA_MARKETS[0];
  const ours = { ...MARKET, address: marketAddress(record.marketId), authority: STRANGER, name: record.question, endTs: endSeconds(record) };
  assert.equal(poolFacts(ours, STRANGER).ryntra, true);
  assert.equal(poolFacts({ ...ours, authority: PERSON }, STRANGER).ryntra, false, "another wallet's market at a record's address is not Ryntra's");
  // The list reads every vault in one call per hundred markets.
  const chain = readFileSync(new URL("./chain.server.ts", import.meta.url), "utf8");
  assert.match(chain, /export async function readVaults\(/);
  assert.match(readFileSync(new URL("./provider.ts", import.meta.url), "utf8"), /eventSummary\(m, t, creator, \{ held: vaults\.get\(m\.address\) \?\? null \}\)/);
});

test("the compute budget stays within its ceiling", () => {
  const budget = budgetFor(1_400_000, 10_000_000);
  assert.ok((budget.units * budget.microLamports) / 1_000_000 <= PRIORITY_FEE_CEILING_LAMPORTS);
  assert.equal(unitsFromSimulation(100_000, 7), 125_000);
  assert.equal(unitsFromSimulation(null, 7), 7);
  assert.equal(unitsFromSimulation(1_300_000, 7), 1_400_000);
  assert.throws(() => seal(PERSON, BLOCKHASH, budgetFor(1), Array.from({ length: 40 }, () => SystemProgram.transfer({ fromPubkey: new PublicKey(PERSON), toPubkey: Keypair.generate().publicKey, lamports: 1 }))));
});

test("the risk line reads the same in both languages", () => {
  assert.equal(PM_AMM_RISK.en, "Unaudited protocol; the market's creator decides the result.");
  assert.equal(PM_AMM_RISK.uk, "Протокол без аудиту; результат вирішує творець ринку.");
});

test("signed bytes are accepted only as the ticket's own, signed by the person", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const build = (budget) => tradeBytes({ owner, market: MARKET, kind: "buy", side: "yes", amountIn: 2_000_000n, minOutput: 3_000_000n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget });
  const unsigned = build(budgetFor(300_000, 50_000));
  const ticket = { provider: "pm-amm", kind: "buy", side: "yes", market: OPEN_ADDRESS, owner, transaction: Buffer.from(unsigned).toString("base64"), amountIn: "2000000", leastOut: "3000000" };
  const sign = (bytes, signer = person) => {
    const tx = VersionedTransaction.deserialize(bytes);
    tx.sign([signer]);
    return Buffer.from(tx.serialize()).toString("base64");
  };
  const same = await acceptSigned(ticket, sign(unsigned), MARKET);
  assert.equal(same.ok, true);
  assert.equal(same.changedByWallet, false);
  const repriced = await acceptSigned(ticket, sign(build(budgetFor(300_000, 100_000))), MARKET);
  assert.deepEqual({ ok: repriced.ok, changed: repriced.changedByWallet }, { ok: true, changed: true }, "a wallet may re-price within the ceiling");
  const more = tradeBytes({ owner, market: MARKET, kind: "buy", side: "yes", amountIn: 2_000_001n, minOutput: 3_000_000n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget: budgetFor(300_000) });
  assert.equal((await acceptSigned(ticket, sign(more), MARKET)).reason, "AMOUNT");
  const unsignedB64 = Buffer.from(unsigned).toString("base64");
  assert.equal((await acceptSigned(ticket, unsignedB64, MARKET)).reason, "SIGNATURE", "unsigned");
  const wrongKey = VersionedTransaction.deserialize(unsigned);
  wrongKey.signatures[0] = await signAsync(wrongKey.message.serialize(), Keypair.generate().secretKey.slice(0, 32));
  assert.equal((await acceptSigned(ticket, Buffer.from(wrongKey.serialize()).toString("base64"), MARKET)).reason, "SIGNATURE", "another key's signature");
  assert.equal((await acceptSigned(ticket, "AAAA", MARKET)).reason, "UNREADABLE");
});

/* ------------------------------------------------------------------ a record someone else squatted; the wallet's own guards */

test("a market someone else created at a record's address carries none of Ryntra's words", () => {
  const record = RYNTRA_MARKETS[0];
  const address = marketAddress(record.marketId);
  const ryntra = { ...MARKET, address, authority: STRANGER, name: record.question, endTs: endSeconds(record) };
  const squatted = { ...ryntra, authority: PERSON, name: "SOL above $70 — by a stranger" };
  const when = ryntra.endTs - 86_400;

  assert.equal(ryntraRecordOf(ryntra, STRANGER), record, "Ryntra's creator, the record's question and end");
  assert.equal(eventSummary(ryntra, when, STRANGER).title, record.question);
  assert.equal(eventOf(ryntra, when, STRANGER).markets[0].rules.primary, record.rule);

  assert.equal(ryntraRecordOf(squatted, STRANGER), null, "another creator at the record's address");
  assert.equal(eventSummary(squatted, when, STRANGER).title, squatted.name, "the chain's own question, not the record's");
  assert.equal(eventOf(squatted, when, STRANGER).markets[0].rules.primary, null);
  assert.equal(eventOf(squatted, when, STRANGER).description, null);

  assert.equal(ryntraRecordOf({ ...ryntra, name: "SOL above $1?" }, STRANGER), null, "Ryntra's wallet, another question");
  assert.equal(ryntraRecordOf({ ...ryntra, endTs: ryntra.endTs + 1 }, STRANGER), null, "Ryntra's wallet, another end");
  assert.equal(ryntraRecordOf(ryntra, null), null, "no creator named — no record");
});

/** Phantom's own assertion, as it signs: `AssertAccountInfoMulti` at log level 4 on one account. */
const lighthouseOn = (account, data = "0604030053969c00000000000403000001000000000000000000") =>
  new TransactionInstruction({ programId: new PublicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95"), keys: [{ pubkey: new PublicKey(account), isSigner: false, isWritable: false }], data: Buffer.from(data, "hex") });

/** What a wallet returns: the built message with its own instructions after the rest, recompiled and signed. */
function walletSigns(bytes, signer, add = []) {
  const message = TransactionMessage.decompile(VersionedTransaction.deserialize(bytes).message);
  message.instructions.push(...add);
  const tx = new VersionedTransaction(message.compileToV0Message());
  tx.sign([signer]);
  return tx;
}

test("a person's bytes with the wallet's own Lighthouse assertion are accepted; any other addition is not", async () => {
  const person = Keypair.generate();
  const owner = person.publicKey.toBase58();
  const unsigned = tradeBytes({ owner, market: MARKET, kind: "buy", side: "yes", amountIn: 2_000_000n, minOutput: 3_000_000n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget: budgetFor(300_000) });
  const ticket = { provider: "pm-amm", kind: "buy", side: "yes", market: OPEN_ADDRESS, owner, transaction: Buffer.from(unsigned).toString("base64"), amountIn: "2000000", leastOut: "3000000" };
  const b64 = (tx) => Buffer.from(tx.serialize()).toString("base64");

  const guarded = await acceptSigned(ticket, b64(walletSigns(unsigned, person, [lighthouseOn(owner)])), MARKET);
  assert.deepEqual({ ok: guarded.ok, changed: guarded.changedByWallet }, { ok: true, changed: true }, "Phantom's guard is the wallet's right");

  const memoryWrite = await acceptSigned(ticket, b64(walletSigns(unsigned, person, [lighthouseOn(owner, "0200000000")])), MARKET);
  assert.equal(memoryWrite.reason, "WALLET", "a Lighthouse instruction that is not a read-only assertion");

  const elsewhere = await acceptSigned(ticket, b64(walletSigns(unsigned, person, [lighthouseOn(STRANGER)])), MARKET);
  assert.equal(elsewhere.reason, "WALLET", "an assertion about an account the bytes never named");

  const drained = await acceptSigned(ticket, b64(walletSigns(unsigned, person, [lighthouseOn(owner), SystemProgram.transfer({ fromPubkey: person.publicKey, toPubkey: new PublicKey(STRANGER), lamports: 1 })])), MARKET);
  assert.equal(drained.ok, false, "a guard does not carry a transfer past the check");

  const notTheTicket = tradeBytes({ owner, market: MARKET, kind: "buy", side: "yes", amountIn: 5_000_000n, minOutput: 1n, exist: { collateral: true, yes: true, no: true }, blockhash: BLOCKHASH, budget: budgetFor(300_000) });
  const forged = { ...ticket, transaction: Buffer.from(notTheTicket).toString("base64") };
  assert.equal((await acceptSigned(forged, b64(walletSigns(notTheTicket, person)), MARKET)).reason, "AMOUNT", "bytes are checked against the ticket's figures even unchanged");
  assert.equal((await acceptSigned(ticket, b64(walletSigns(unsigned, person)), RESOLVED)).reason, "ACCOUNTS", "the market read is the ticket's market");
});

test("the creator's signed creation with Phantom's guard passes the same check the built bytes passed", () => {
  const creator = Keypair.generate();
  const record = RYNTRA_MARKETS[1];
  const intent = { kind: "create", creator: creator.publicKey.toBase58(), marketId: record.marketId, endTs: endSeconds(record), name: record.question, initialPriceBps: record.openingBps, liquidity: 25_000_000n, collateralMint: USDC_MINT, memo: ruleMemo(record) };
  const built = createBytes({ ...intent, blockhash: BLOCKHASH, budget: budgetFor(1_100_000) });
  assert.deepEqual(checkCreatorTransaction(built, intent), { ok: true });

  const signed = walletSigns(built, creator, [lighthouseOn(intent.creator)]);
  const raw = new VersionedTransaction(signed.message).serialize();
  assert.equal(checkCreatorTransaction(raw, intent).reason, "PROGRAM", "read raw, the guard is an unknown program");
  const core = walletCore(signed.message);
  assert.equal(core.ok, true);
  assert.equal(core.guarded, true);
  assert.deepEqual(checkCreatorTransaction(core.core, intent), { ok: true });

  const plain = walletCore(VersionedTransaction.deserialize(built).message);
  assert.deepEqual({ ok: plain.ok, guarded: plain.guarded }, { ok: true, guarded: false });

  const other = walletCore(walletSigns(built, creator, [lighthouseOn(intent.creator), createAtaIdempotentIx(intent.creator, ata(USDC_MINT, STRANGER), STRANGER, USDC_MINT)]).message);
  assert.ok(!other.ok || checkCreatorTransaction(other.core, intent).ok === false, "an added opening for a stranger is refused");

  const relay = readFileSync(new URL("./creator.server.ts", import.meta.url), "utf8");
  assert.match(relay, /const core = walletCore\(tx\.message\);[\s\S]*checkCreatorTransaction\(core\.core, intent\)/, "the relay checks the signed message with the wallet's guards set aside");
  assert.match(relay, /const raw = tx\.serialize\(\);/, "the relay sends exactly the transaction whose signature it verified");
});

test("the creator's half goes to Ryntra's fee wallet of today, never to the retired one", async () => {
  const { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } = await import("../../attribution/registry.ts");
  const { creatorAddress } = await import("./creator.server.ts");
  const { DEFAULT_PM_AMM_CREATOR, PM_AMM_CREATOR_ENV } = await import("./constants.ts");
  assert.equal(DEFAULT_PM_AMM_CREATOR, SOLANA_FEE_WALLET, "the default creator is the fee wallet the registry names");
  const before = process.env[PM_AMM_CREATOR_ENV];
  try {
    delete process.env[PM_AMM_CREATOR_ENV];
    assert.equal(creatorAddress(), SOLANA_FEE_WALLET);
    process.env[PM_AMM_CREATOR_ENV] = SOLANA_FEE_WALLET_2026_10;
    assert.equal(creatorAddress(), SOLANA_FEE_WALLET, "the retired wallet's key is lost");
    process.env[PM_AMM_CREATOR_ENV] = "not a key";
    assert.equal(creatorAddress(), SOLANA_FEE_WALLET);
    process.env[PM_AMM_CREATOR_ENV] = STRANGER;
    assert.equal(creatorAddress(), STRANGER, "a dedicated creator wallet, by its public address");
  } finally {
    if (before === undefined) delete process.env[PM_AMM_CREATOR_ENV];
    else process.env[PM_AMM_CREATOR_ENV] = before;
  }
});
