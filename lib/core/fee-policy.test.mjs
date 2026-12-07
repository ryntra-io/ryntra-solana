// Run from repo root: node --test lib/core/fee-policy.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import {
  FEE_FLOWS,
  FEE_POLICY_V2,
  FEE_RATES_BPS,
  JLP_MINT,
  JUPSOL_MINT,
  JUP_MINT,
  TRENDING_MIN_AGE_MS,
  USDC_MINT,
  USDT_MINT,
  WRAPPED_SOL_MINT,
  buildFeeSide,
  candidateValueRaw,
  classifyPair,
  classifySide,
  flowOfSides,
  inputSideFeeRaw,
  orderReferralBps,
  preferOrder,
  productOfFlow,
} from "./fee-policy.ts";
import { proveBuildFee, simulatedTransfersInto } from "../solana/build-fee-proof.ts";

const NOW = Date.parse("2026-10-05T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const AAPLX = "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp";
const JITOSOL = "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
const MSOL = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
const LST2 = "LsT2111111111111111111111111111111111111111";
const CBBTC = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
const ANT = "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const PRE = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw";
const NEW = "NewMeme1111111111111111111111111111111111111";
const facts = (mint, patch = {}) => ({ mint, verified: true, tags: ["verified"], firstPoolAt: new Date(NOW - 30 * DAY).toISOString(), ...patch });

test("the table: rates and lanes — Jupiter's own app's rates, pair for pair", () => {
  assert.deepEqual(FEE_RATES_BPS, { newToken: 50, standard: 10, solDollar: 2, lstDollar: 5, free: 0 });
  assert.deepEqual(
    Object.fromEntries(FEE_FLOWS.map((flow) => [flow, [FEE_POLICY_V2[flow].bps, FEE_POLICY_V2[flow].lane]])),
    {
      MEME: [50, "BUILD"],
      TRENDING: [10, "BUILD"],
      MAJOR: [10, "BUILD"],
      SOL_DOLLAR: [2, "BUILD"],
      LST_DOLLAR: [5, "BUILD"],
      PEGGED: [0, "BUILD"],
      STABLE: [0, "BUILD"],
      JUPITER: [0, "BUILD"],
      XSTOCK: [10, "BUILD"],
      BACKPACK: [10, "BUILD"],
      PRESTOCK: [10, "BUILD"],
      ONDO: [10, "ORDER"],
      AS_NOW: [10, "ORDER"],
    },
  );
  assert.equal(FEE_POLICY_V2.ONDO.orderMayWin, false, "Ondo trades on Jupiter by RFQ: /order and nothing else");
  assert.equal(TRENDING_MIN_AGE_MS, DAY, "a token is new for its first day, as Jupiter's own app counts it");
  /* Never more than Jupiter's own app: no rate above its highest row, and every stock at its everything-else row. */
  assert.ok(FEE_FLOWS.every((flow) => FEE_POLICY_V2[flow].bps <= 50));
  for (const flow of ["XSTOCK", "BACKPACK", "PRESTOCK", "ONDO"]) assert.equal(FEE_POLICY_V2[flow].bps, 10, flow);
});

test("a side's class: dollars, SOL, staked SOL and Jupiter's tokens by mint, stocks by the issuer's tag, tokens by age", () => {
  assert.equal(classifySide(USDC_MINT, null, NOW), "DOLLAR");
  assert.equal(classifySide(WRAPPED_SOL_MINT, null, NOW), "SOL");
  assert.equal(classifySide(JITOSOL, null, NOW), "LST", "JitoSOL is known by its mint, the catalogue unread");
  assert.equal(classifySide(LST2, facts(LST2, { tags: ["verified", "lst"] }), NOW), "LST", "another liquid-staked SOL by Jupiter's tag");
  assert.equal(classifySide(LST2, facts(LST2, { verified: false, tags: ["lst"], firstPoolAt: new Date(NOW - 2 * HOUR).toISOString() }), NOW), "MEME", "an unverified token's lst tag counts for nothing");
  assert.equal(classifySide(JUPSOL_MINT, null, NOW), "JUPSOL");
  assert.equal(classifySide(JUP_MINT, null, NOW), "JUPITER");
  assert.equal(classifySide(JLP_MINT, null, NOW), "JUPITER");
  assert.equal(classifySide(CBBTC, null, NOW), "MAJOR");
  assert.equal(classifySide(AAPLX, facts(AAPLX, { tags: ["verified", "xstocks", "stocks"] }), NOW), "XSTOCK");
  assert.equal(classifySide("SPYon1111111111111111111111111111111111111", facts("SPYon1111111111111111111111111111111111111", { tags: ["ondo", "stocks"] }), NOW), "ONDO");
  assert.equal(classifySide("Pre11111111111111111111111111111111111111111", facts("Pre11111111111111111111111111111111111111111", { tags: ["prestocks"] }), NOW), "PRESTOCK");
  assert.equal(classifySide("Bp111111111111111111111111111111111111111111", facts("Bp111111111111111111111111111111111111111111", { tags: ["backpack", "stocks"] }), NOW), "BACKPACK");
  assert.equal(classifySide("Rwa11111111111111111111111111111111111111111", facts("Rwa11111111111111111111111111111111111111111", { tags: ["rwa"] }), NOW), "OTHER_STOCK");
  assert.equal(classifySide(BONK, facts(BONK, { tags: ["verified", "meme"] }), NOW), "TRENDING", "older than a day");
  assert.equal(classifySide(NEW, facts(NEW, { firstPoolAt: new Date(NOW - 2 * HOUR).toISOString() }), NOW), "MEME", "younger than a day");
  assert.equal(classifySide(NEW, facts(NEW, { firstPoolAt: new Date(NOW - 25 * HOUR).toISOString() }), NOW), "TRENDING", "a day old: no longer new");
  assert.equal(classifySide(NEW, facts(NEW, { verified: false, tags: [] }), NOW), "TRENDING", "not verified but older than a day: the standard row, as Jupiter's own app charges it");
  assert.equal(classifySide(NEW, null, NOW), "UNREAD");
  assert.equal(classifySide(NEW, facts(NEW, { firstPoolAt: null }), NOW), "UNREAD", "a token of unknown age is not guessed");
  assert.equal(classifySide(NEW, facts("Other111111111111111111111111111111111111111"), NOW), "UNREAD", "facts of another mint are not this mint's");
});

test("a pair's flow: Jupiter's own rows — a new token first, then a stock, then pegged and dollar pairs, then the token", () => {
  assert.equal(flowOfSides("DOLLAR", "DOLLAR"), "STABLE");
  assert.equal(flowOfSides("SOL", "DOLLAR"), "SOL_DOLLAR");
  assert.equal(flowOfSides("DOLLAR", "SOL"), "SOL_DOLLAR");
  assert.equal(flowOfSides("LST", "DOLLAR"), "LST_DOLLAR");
  assert.equal(flowOfSides("DOLLAR", "LST"), "LST_DOLLAR");
  assert.equal(flowOfSides("JUPSOL", "DOLLAR"), "LST_DOLLAR", "JupSOL sold for a dollar is a staked SOL's");
  assert.equal(flowOfSides("LST", "LST"), "PEGGED");
  assert.equal(flowOfSides("SOL", "LST"), "PEGGED");
  assert.equal(flowOfSides("LST", "SOL"), "PEGGED");
  assert.equal(flowOfSides("JUPSOL", "SOL"), "PEGGED");
  assert.equal(flowOfSides("SOL", "JUPITER"), "JUPITER", "SOL into JUP or JLP");
  assert.equal(flowOfSides("DOLLAR", "JUPITER"), "JUPITER");
  assert.equal(flowOfSides("DOLLAR", "JUPSOL"), "JUPITER", "a dollar into JupSOL: Jupiter's own token bought");
  assert.equal(flowOfSides("JUPITER", "SOL"), "MAJOR", "JUP sold pays the everything-else row");
  assert.equal(flowOfSides("JUPITER", "DOLLAR"), "MAJOR");
  assert.equal(flowOfSides("LST", "JUPITER"), "MAJOR", "only SOL or a dollar buys Jupiter's tokens for nothing");
  assert.equal(flowOfSides("SOL", "MAJOR"), "MAJOR");
  assert.equal(flowOfSides("MAJOR", "DOLLAR"), "MAJOR");
  assert.equal(flowOfSides("SOL", "TRENDING"), "TRENDING");
  assert.equal(flowOfSides("TRENDING", "DOLLAR"), "TRENDING");
  assert.equal(flowOfSides("SOL", "MEME"), "MEME");
  assert.equal(flowOfSides("TRENDING", "MEME"), "MEME");
  assert.equal(flowOfSides("XSTOCK", "MEME"), "MEME", "a new token on either side is the highest row");
  assert.equal(flowOfSides("UNREAD", "MEME"), "MEME");
  assert.equal(flowOfSides("DOLLAR", "XSTOCK"), "XSTOCK");
  assert.equal(flowOfSides("XSTOCK", "SOL"), "XSTOCK");
  assert.equal(flowOfSides("DOLLAR", "BACKPACK"), "BACKPACK");
  assert.equal(flowOfSides("SOL", "PRESTOCK"), "PRESTOCK");
  assert.equal(flowOfSides("DOLLAR", "ONDO"), "ONDO");
  assert.equal(flowOfSides("BACKPACK", "BACKPACK"), "BACKPACK");
  assert.equal(flowOfSides("UNREAD", "DOLLAR"), "AS_NOW");
  assert.equal(flowOfSides("OTHER_STOCK", "DOLLAR"), "AS_NOW");
  assert.equal(flowOfSides("XSTOCK", "ONDO"), "AS_NOW", "two issuers' stocks against each other are not a flow of the table");
  assert.equal(flowOfSides("BACKPACK", "XSTOCK"), "AS_NOW");
  assert.equal(classifyPair({ inputMint: WRAPPED_SOL_MINT, outputMint: USDC_MINT, input: null, output: null, nowMs: NOW }), "SOL_DOLLAR");
  assert.equal(classifyPair({ inputMint: USDC_MINT, outputMint: USDT_MINT, input: null, output: null, nowMs: NOW }), "STABLE");
  assert.equal(classifyPair({ inputMint: WRAPPED_SOL_MINT, outputMint: JUP_MINT, input: null, output: null, nowMs: NOW }), "JUPITER");
  assert.equal(classifyPair({ inputMint: JITOSOL, outputMint: USDC_MINT, input: null, output: null, nowMs: NOW }), "LST_DOLLAR");
  assert.equal(productOfFlow("MEME"), "memes");
  assert.equal(productOfFlow("XSTOCK"), "stocks");
  assert.equal(productOfFlow("BACKPACK"), "stocks");
  assert.equal(productOfFlow("PRESTOCK"), "stocks");
  assert.equal(productOfFlow("MAJOR"), "swap");
  assert.equal(productOfFlow("SOL_DOLLAR"), "swap");
});

test("every pair measured on Jupiter's own /order quote 2026-12-01: Ryntra's rate is equal, never above it", () => {
  /* feeBps of a keyless /order quote (no taker), pair by pair. */
  const side = (mint, tags) => facts(mint, { tags });
  const measured = [
    [WRAPPED_SOL_MINT, USDC_MINT, null, null, 2],
    [USDC_MINT, WRAPPED_SOL_MINT, null, null, 2],
    [USDC_MINT, USDT_MINT, null, null, 0],
    [WRAPPED_SOL_MINT, JITOSOL, null, null, 0],
    [JITOSOL, WRAPPED_SOL_MINT, null, null, 0],
    [MSOL, USDC_MINT, null, null, 5],
    [USDC_MINT, MSOL, null, null, 5],
    [WRAPPED_SOL_MINT, JUP_MINT, null, null, 0],
    [JUP_MINT, WRAPPED_SOL_MINT, null, null, 10],
    [USDC_MINT, JLP_MINT, null, null, 0],
    [JLP_MINT, USDC_MINT, null, null, 10],
    [USDC_MINT, JUPSOL_MINT, null, null, 0],
    [JUPSOL_MINT, USDC_MINT, null, null, 5],
    [JUPSOL_MINT, MSOL, null, null, 0],
    [WRAPPED_SOL_MINT, BONK, null, side(BONK, ["verified", "meme"]), 10],
    [WRAPPED_SOL_MINT, CBBTC, null, null, 10],
    [USDC_MINT, AAPLX, null, side(AAPLX, ["verified", "xstocks"]), 10],
    [USDC_MINT, ANT, null, side(ANT, ["verified", "backpack"]), 10],
    [USDC_MINT, PRE, null, side(PRE, ["verified", "prestocks"]), 10],
  ];
  for (const [inputMint, outputMint, input, output, jupiterBps] of measured) {
    const flow = classifyPair({ inputMint, outputMint, input, output, nowMs: NOW });
    assert.equal(FEE_POLICY_V2[flow].bps, jupiterBps, `${inputMint.slice(0, 4)} → ${outputMint.slice(0, 4)}: ${flow}`);
  }
});

test("the fee side: the input when the fee wallet takes it, else the output, else none", () => {
  assert.deepEqual(buildFeeSide(WRAPPED_SOL_MINT, BONK), { side: "INPUT", mint: WRAPPED_SOL_MINT });
  assert.deepEqual(buildFeeSide(USDC_MINT, AAPLX), { side: "INPUT", mint: USDC_MINT });
  assert.deepEqual(buildFeeSide(BONK, USDT_MINT), { side: "OUTPUT", mint: USDT_MINT });
  assert.equal(buildFeeSide(BONK, AAPLX), null);
  assert.equal(inputSideFeeRaw("12345678", 25), "30864", "floor(amount × bps / 10 000) — measured by simulation");
  assert.equal(inputSideFeeRaw("123456789", 10), "123456");
});

test("an /order referral is the flow's rate where Jupiter allows it, none below its minimum", () => {
  assert.equal(orderReferralBps("MEME", 50), 50);
  assert.equal(orderReferralBps("ONDO", 50), null, "Ondo's rate is under Jupiter's referral minimum: no Ryntra fee on /order rather than more");
  assert.equal(orderReferralBps("AS_NOW", 50), null);
  assert.equal(orderReferralBps("MAJOR", 50), null);
  assert.equal(orderReferralBps("SOL_DOLLAR", 50), null);
  assert.equal(orderReferralBps("STABLE", 50), null);
});

test("/order wins only when its price, net of Jupiter's share, is better", () => {
  /* Same rate: /order must beat the router by more than Jupiter's fifth of the fee. 1 % of 1 000 000 ≈ 10 101; a fifth ≈ 2 020. */
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 100 }, { outputRaw: "1002000", feeBps: 100, referral: true }), false);
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 100 }, { outputRaw: "1002100", feeBps: 100, referral: true }), true);
  /* No referral on /order (a 10 bps major): it must pay the person more than Ryntra's whole fee. */
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 10 }, { outputRaw: "1000900", feeBps: 0, referral: false }), false);
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 10 }, { outputRaw: "1001100", feeBps: 0, referral: false }), true);
  /* Dollar to dollar: no fee either way, the better price wins; a tie stays on /build. */
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 0 }, { outputRaw: "1000000", feeBps: 0, referral: false }), false);
  assert.equal(preferOrder({ outputRaw: "1000000", feeBps: 0 }, { outputRaw: "1000001", feeBps: 0, referral: false }), true);
  assert.equal(candidateValueRaw("990000", 100, 100), 1_000_000n);
});

test("the fee proof: the simulated bytes pay exactly the reviewed fee into the reviewed account", () => {
  const FEE = "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578";
  const transfer = (destination, amount, programId = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") => ({ programId, parsed: { type: "transfer", info: { destination, amount, source: "S", authority: "A" } } });
  const inner = [{ index: 6, instructions: [transfer("Pool11111111111111111111111111111111111111111", "100000000"), transfer(FEE, "1000000")] }];
  assert.equal(simulatedTransfersInto(inner, FEE), 1_000_000n);
  assert.deepEqual(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: "1000000", innerInstructions: inner }), { ok: true, paidRaw: "1000000" });
  assert.equal(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: "999999", innerInstructions: inner }).code, "FEE_MISMATCH");
  assert.equal(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: null, innerInstructions: inner, bps: 100, takerOutputRaw: "99000000" }).ok, true, "on the output side, some fee within the rate");
  assert.equal(proveBuildFee({ staticAccounts: ["T"], feeAccount: FEE, expectedRaw: "1000000", innerInstructions: inner }).code, "FEE_ACCOUNT_NOT_STATIC");
  assert.equal(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: null, innerInstructions: [] }).code, "FEE_NOT_PAID");
  assert.equal(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: "1", innerInstructions: [] }).code, "FEE_NOT_PAID");
  /* 2 bps of a small input rounds to nothing: the Review states zero and the swap goes with no fee rather than fail. */
  assert.equal(inputSideFeeRaw("4999", 2), "0");
  assert.deepEqual(proveBuildFee({ staticAccounts: ["T", FEE], feeAccount: FEE, expectedRaw: "0", innerInstructions: [] }), { ok: true, paidRaw: "0" });
  const checked = [{ index: 2, instructions: [{ programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", parsed: { type: "transferChecked", info: { destination: FEE, tokenAmount: { amount: "25" } } } }] }];
  assert.equal(simulatedTransfersInto(checked, FEE), 25n);
  assert.equal(simulatedTransfersInto([{ instructions: [transfer(FEE, "5", "Fake111111111111111111111111111111111111111")] }], FEE), 0n, "only a token program moves tokens");
});

test("an output-side fee is held to the flow's rate of the route's output, and an unmeasured output refuses", () => {
  const FEE = "GfZQv5L2fAmqNgMsUv97ecV3MUF8GYs7rE7K4ySJDhod";
  const inner = (amount) => [{ index: 3, instructions: [{ programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", parsed: { type: "transfer", info: { destination: FEE, amount } } }] }];
  const prove = (amount, bps, received) => proveBuildFee({ staticAccounts: [FEE], feeAccount: FEE, expectedRaw: null, innerInstructions: inner(amount), bps, takerOutputRaw: received });
  /* Measured on mainnet: 10 bps of JUP → USDC paid 3 312 with 3 309 971 to the person. */
  assert.equal(prove("3312", 10, "3309971").ok, true);
  assert.equal(prove("8440", 10, "3304843").code, "FEE_ABOVE_RATE", "2.5× the rate is refused before the wallet");
  assert.equal(prove("3312", 10, null).code, "FEE_UNMEASURED");
  assert.equal(prove("3312", 0, "3309971").code, "FEE_UNMEASURED");
});
