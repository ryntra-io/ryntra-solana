// Run from repo root: node --test lib/solana/dflow.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";

import {
  DFLOW_ROUTER_PROGRAM,
  DFLOW_SPOT_BASE_URL,
  clampDFlowLastValidBlockHeight,
  dflowSpotModeInForce,
  fetchDFlowSpotOrder,
  fetchDFlowSpotQuote,
  resolveDFlowSpotEndpoint,
} from "./dflow.ts";
import { buildSwapQuoteReview } from "./swap-review.ts";
import { swapTradeTerms } from "./trade-risk.server.ts";
import { buildV1Wire } from "./v1-tx.ts";

const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const TAKER = "29d2S7vB453rNYFdR5Ycwt7y9haRT5fwVwL9zTmBhfV2";
const SECOND_SIGNER = "3JF3sEqM796hk5WFqA6EtmEwJQ9quALszsfJyvXNQKy3";
const FEE_OWNER = "5sWCoxARMPyGdqTu9ru6z69REZ1ZZLojcb1rfABDP2Ne";
const FEE_ATA = "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578";
const USDC_FEE_ATA = "GfZQv5L2fAmqNgMsUv97ecV3MUF8GYs7rE7K4ySJDhod";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const FEE = { bps: 10, side: "INPUT", mint: WSOL, owner: FEE_OWNER, account: FEE_ATA, decimals: 9, symbol: "SOL" };
const OUTPUT_FEE = { bps: 10, side: "OUTPUT", mint: USDC, owner: FEE_OWNER, account: USDC_FEE_ATA, decimals: 6, symbol: "USDC" };

function cuLimitIx(limit) {
  const data = new Uint8Array(5);
  data[0] = 2;
  new DataView(data.buffer).setUint32(1, limit, true);
  return { programAddress: address(COMPUTE_BUDGET), accounts: [], data };
}

function cuPriceIx(microLamports) {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, BigInt(microLamports), true);
  return { programAddress: address(COMPUTE_BUDGET), accounts: [], data };
}

function buildCompiledV0({
  feePayer = TAKER,
  cuLimit = 200_000,
  cuPrice = 50_000n,
  includeFeeAccount = FEE_ATA,
  extraSigner = null,
  legacy = false,
} = {}) {
  const swapAccounts = [
    { address: address(feePayer), role: AccountRole.WRITABLE_SIGNER },
    ...(includeFeeAccount ? [{ address: address(includeFeeAccount), role: AccountRole.WRITABLE }] : []),
    ...(extraSigner ? [{ address: address(extraSigner), role: AccountRole.WRITABLE_SIGNER }] : []),
  ];
  const instructions = [
    ...(cuLimit !== null ? [cuLimitIx(cuLimit)] : []),
    ...(cuPrice !== null ? [cuPriceIx(cuPrice)] : []),
    { programAddress: address(DFLOW_ROUTER_PROGRAM), accounts: swapAccounts, data: new Uint8Array([1, 2, 3]) },
  ];
  const msg = pipe(
    createTransactionMessage({ version: legacy ? "legacy" : 0 }),
    (m) => appendTransactionMessageInstructions(instructions, m),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 453864832n }, m),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

function makeEndpoint(key = "test-dflow-key") {
  const ep = resolveDFlowSpotEndpoint({ RYNTRA_DFLOW_API_KEY: key });
  assert.ok(ep, "endpoint resolves when API key is set");
  return ep;
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function validDFlowBody(overrides = {}) {
  return {
    inputMint: WSOL,
    outputMint: USDC,
    inAmount: "50000000",
    outAmount: "3543148",
    minOutAmount: "3525432",
    slippageBps: 50,
    priceImpactPct: "0.001",
    executionMode: "sync",
    platformFee: { amount: "50000", feeBps: 10, mode: "inputMint" },
    routePlan: [
      {
        venue: "Whirlpools",
        marketKey: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
        inputMint: WSOL,
        outputMint: USDC,
        inAmount: "50000000",
        outAmount: "3543148",
      },
    ],
    ...overrides,
  };
}

test("resolveDFlowSpotEndpoint respects API key and emergency kill switch", () => {
  assert.equal(resolveDFlowSpotEndpoint({}), null);
  assert.equal(resolveDFlowSpotEndpoint({ RYNTRA_DFLOW_API_KEY: "  " }), null);
  assert.equal(resolveDFlowSpotEndpoint({ RYNTRA_DFLOW_API_KEY: "k", RYNTRA_DFLOW_SPOT: "closed" }), null);
  assert.equal(resolveDFlowSpotEndpoint({ RYNTRA_DFLOW_API_KEY: "k", RYNTRA_DFLOW_SPOT: "off" }), null);
  assert.equal(dflowSpotModeInForce({}), "auto");
  assert.equal(dflowSpotModeInForce({ RYNTRA_DFLOW_SPOT: "auto" }), "auto");
  assert.equal(dflowSpotModeInForce({ RYNTRA_DFLOW_SPOT: "primary" }), "primary");
  assert.equal(dflowSpotModeInForce({ RYNTRA_DFLOW_SPOT: "closed" }), "closed");

  const ep = resolveDFlowSpotEndpoint({ RYNTRA_DFLOW_API_KEY: "secret-key" });
  assert.ok(ep);
  assert.equal(ep.baseUrl, DFLOW_SPOT_BASE_URL);
  assert.deepEqual(ep.authorizationHeaders(), { "x-api-key": "secret-key" });
  assert.equal(JSON.stringify(ep).includes("secret-key"), false, "key must stay inside closure");
});

test("fetchDFlowSpotQuote sends exact params (including allowAsyncExec=false), validates input/output/zero fees, and formats tiny priceImpactPct", async () => {
  let seenUrl = null;
  let seenHeaders = null;
  const res = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint("my-key"),
    {
      fetchImpl: async (input, init) => {
        seenUrl = new URL(String(input));
        seenHeaders = init?.headers;
        return jsonResponse(validDFlowBody({ priceImpactPct: 1e-7 }));
      },
      now: () => new Date("2026-11-30T18:00:00.000Z"),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(seenUrl.pathname, "/order");
  assert.equal(seenUrl.searchParams.get("userPublicKey"), null, "quote never sends userPublicKey");
  assert.equal(seenUrl.searchParams.get("allowAsyncExec"), "false");
  assert.equal(seenUrl.searchParams.get("platformFeeBps"), "10");
  assert.equal(seenUrl.searchParams.get("platformFeeMode"), "inputMint");
  assert.equal(seenUrl.searchParams.get("feeAccount"), FEE_ATA);
  assert.deepEqual(seenHeaders, { "x-api-key": "my-key" });
  assert.equal(res.quote.priceImpactPct, "0.0000001", "scientific notation normalized to plain decimal");

  const review = buildSwapQuoteReview(res.quote);
  assert.equal(review.quote.provider, "dflow");
  const terms = swapTradeTerms(res.quote, new Date("2026-11-30T18:00:05.000Z"));
  assert.equal(terms.venue.id, "dflow");
  assert.equal(terms.venue.label, "DFlow Spot");

  // Output-side fee
  const outRes = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: OUTPUT_FEE },
    makeEndpoint(),
    {
      fetchImpl: async () => jsonResponse(validDFlowBody({ platformFee: { amount: "3546", feeBps: 10, mode: "outputMint" } })),
    },
  );
  assert.equal(outRes.ok, true);
  assert.equal(outRes.quote.ryntraFee.basisPoints, 10);
  assert.equal(outRes.quote.ryntraFee.amountRaw, null);

  // Zero-fee stable-to-stable
  const zeroRes = await fetchDFlowSpotQuote(
    { inputMint: USDC, outputMint: USDT, amountRaw: "10000000", fee: null },
    makeEndpoint(),
    {
      fetchImpl: async () =>
        jsonResponse(
          validDFlowBody({
            inputMint: USDC,
            outputMint: USDT,
            inAmount: "10000000",
            outAmount: "10001000",
            minOutAmount: "9996000",
            platformFee: null,
            routePlan: [
              {
                venue: "Deriverse",
                marketKey: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
                inputMint: USDC,
                outputMint: USDT,
                inAmount: "10000000",
                outAmount: "10001000",
              },
            ],
          }),
        ),
    },
  );
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.quote.ryntraFee.basisPoints, 0);
});

test("fetchDFlowSpotQuote rejects off-by-1 input fee, zero output fee, invalid marketKey, zero output, and unrequested non-zero fee", async () => {
  const offByOne = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ platformFee: { amount: "50001", feeBps: 10, mode: "inputMint" } })) },
  );
  assert.equal(offByOne.ok, false);
  assert.equal(offByOne.code, "MALFORMED");

  const zeroOutFee = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: OUTPUT_FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ platformFee: { amount: "0", feeBps: 10, mode: "outputMint" } })) },
  );
  assert.equal(zeroOutFee.ok, false);
  assert.equal(zeroOutFee.code, "MALFORMED");

  const badMarketKey = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    {
      fetchImpl: async () =>
        jsonResponse(
          validDFlowBody({
            routePlan: [{ venue: "Test", marketKey: "too-short", inputMint: WSOL, outputMint: USDC, inAmount: "50000000", outAmount: "3543148" }],
          }),
        ),
    },
  );
  assert.equal(badMarketKey.ok, false);
  assert.equal(badMarketKey.code, "MALFORMED");

  const zeroOut = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ outAmount: "0", minOutAmount: "0" })) },
  );
  assert.equal(zeroOut.ok, false);
  assert.equal(zeroOut.code, "MALFORMED");

  const sneakZeroBpsAmount = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: null },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ platformFee: { amount: "500", feeBps: 0, mode: "inputMint" } })) },
  );
  assert.equal(sneakZeroBpsAmount.ok, false);
  assert.equal(sneakZeroBpsAmount.code, "MALFORMED");
});

test("fetchDFlowSpotOrder decodes wire v0 bytes and uses wire-proven ComputeBudget priority fee", async () => {
  const wire = buildCompiledV0({ cuLimit: 200_000, cuPrice: 75_000n, includeFeeAccount: FEE_ATA });
  // 200_000 * 75_000 / 1_000_000 = 15_000 lamports (even if JSON lied and said 10_000!)
  const res = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, slippageBps: 50, fee: FEE },
    makeEndpoint(),
    {
      fetchImpl: async () =>
        jsonResponse(
          validDFlowBody({
            transaction: wire,
            transactionVersion: "v0",
            lastValidBlockHeight: 453864832,
            prioritizationFeeLamports: 10_000,
          }),
        ),
    },
  );
  assert.equal(res.ok, true);
  assert.equal(res.order.priorityFeeLamports, "15000", "priorityFeeLamports comes from wire ComputeBudget, not JSON estimate");
  assert.equal(res.order.rentFeeLamports, "0");
  assert.equal(res.order.rentFeePayer, null);
});

test("fetchDFlowSpotOrder refuses wire priority spike > 300k, missing static feeAccount, multi-signer tx, legacy tx, and foreign feePayer", async () => {
  // Wire priority spike: 600_000 * 1_000_000 / 1_000_000 = 600_000 > 300_000 (even though JSON says 10_000!)
  const wireSpike = buildCompiledV0({ cuLimit: 600_000, cuPrice: 1_000_000n, includeFeeAccount: FEE_ATA });
  const r1 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireSpike, transactionVersion: "v0", lastValidBlockHeight: 100, prioritizationFeeLamports: 10_000 })) },
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.code, "MALFORMED");

  // feeAccount absent from staticAccounts (e.g. hidden in ALT)
  const wireNoFee = buildCompiledV0({ includeFeeAccount: null });
  const r2 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireNoFee, transactionVersion: "v0", lastValidBlockHeight: 100 })) },
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.code, "MALFORMED");

  // 2 signers
  const wireTwoSigners = buildCompiledV0({ extraSigner: SECOND_SIGNER, includeFeeAccount: FEE_ATA });
  const r3 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireTwoSigners, transactionVersion: "v0", lastValidBlockHeight: 100 })) },
  );
  assert.equal(r3.ok, false);
  assert.equal(r3.code, "MALFORMED");

  // Legacy wire message claiming v0 in JSON
  const wireLegacy = buildCompiledV0({ legacy: true, includeFeeAccount: FEE_ATA });
  const r4 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireLegacy, transactionVersion: "v0", lastValidBlockHeight: 100 })) },
  );
  assert.equal(r4.ok, false);
  assert.equal(r4.code, "MALFORMED");

  // Foreign feePayer
  const wireForeign = buildCompiledV0({ feePayer: SECOND_SIGNER, includeFeeAccount: FEE_ATA });
  const r5 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireForeign, transactionVersion: "v0", lastValidBlockHeight: 100 })) },
  );
  assert.equal(r5.ok, false);
  assert.equal(r5.code, "MALFORMED");
});

test("DFlow HTTP errors map cleanly and suppress body reflection on 401/403", async () => {
  const noRoute = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse({ msg: "Route not found", code: "route_not_found" }, 400) },
  );
  assert.equal(noRoute.ok, false);
  assert.equal(noRoute.code, "NO_ROUTE");

  const limited = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse({ msg: "Too many requests" }, 429, { "retry-after": "2" }) },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.code, "RATE_LIMITED");
  assert.equal(limited.retryWaitMs, 2000);

  const forbidden = await fetchDFlowSpotQuote(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse({ msg: "Invalid key SECRET_ECHO_TEST" }, 403) },
  );
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.code, "REFUSED");
  assert.equal(forbidden.reason.includes("SECRET_ECHO_TEST"), false, "403 must never echo upstream body");
});

function buildCompiledV1({
  feePayer = TAKER,
  includeFeeAccount = FEE_ATA,
  priorityFeeLamports = 12_000n,
  computeUnitLimit = 220_000,
  loadedAccountsDataSizeLimit = 4 * 1024 * 1024,
  extraProgram = null,
} = {}) {
  const instructions = [
    ...(extraProgram ? [{ programAddress: extraProgram, accounts: [], data: new Uint8Array([2, 160, 134, 1, 0]) }] : []),
    {
      programAddress: DFLOW_ROUTER_PROGRAM,
      accounts: [
        { address: feePayer, role: 3 },
        ...(includeFeeAccount ? [{ address: includeFeeAccount, role: 1 }] : []),
      ],
      data: new Uint8Array([1, 2, 3]),
    },
  ];
  return buildV1Wire({
    owner: feePayer,
    instructions,
    blockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: 453864832,
    limits: { computeUnitLimit, loadedAccountsDataSizeLimit, priorityFeeLamports },
  });
}

test("fetchDFlowSpotOrder supports Solana v1 when requested, refuses v1 for v0 callers, rejects v1 ComputeBudget/fee spike, and falls back v1->v0 on NO_ROUTE", async () => {
  const seen = [];
  const wireV1 = buildCompiledV1({ priorityFeeLamports: 18_500n });
  const okV1 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE, txFormat: "v1" },
    makeEndpoint(),
    {
      fetchImpl: async (u) => {
        seen.push(new URL(String(u)));
        return jsonResponse(validDFlowBody({ transaction: wireV1, transactionVersion: "v1", lastValidBlockHeight: 453864832 }));
      },
    },
  );
  assert.equal(okV1.ok, true, okV1.reason);
  assert.equal(seen[0].searchParams.get("transactionVersion"), "v1");
  assert.equal(okV1.order.priorityFeeLamports, "18500");

  // A v0 caller (e.g. Ledger) must refuse an unexpected v1 wire
  const refusedV1ForV0 = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireV1, transactionVersion: "v1", lastValidBlockHeight: 453864832 })) },
  );
  assert.equal(refusedV1ForV0.ok, false);
  assert.equal(refusedV1ForV0.code, "MALFORMED");

  // v1 priority fee spike > 300k refused
  const wireV1Spike = buildCompiledV1({ priorityFeeLamports: 500_000n });
  const spiked = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE, txFormat: "v1" },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireV1Spike, transactionVersion: "v1", lastValidBlockHeight: 453864832 })) },
  );
  assert.equal(spiked.ok, false);
  assert.equal(spiked.code, "MALFORMED");

  // v1 with ComputeBudget instruction refused
  const wireV1Cb = buildCompiledV1({ extraProgram: COMPUTE_BUDGET });
  const cbRefused = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE, txFormat: "v1" },
    makeEndpoint(),
    { fetchImpl: async () => jsonResponse(validDFlowBody({ transaction: wireV1Cb, transactionVersion: "v1", lastValidBlockHeight: 453864832 })) },
  );
  assert.equal(cbRefused.ok, false);
  assert.equal(cbRefused.code, "MALFORMED");

  // v1 NO_ROUTE falls back transparently to v0 on DFlow
  const fallbackUrls = [];
  const wireV0 = buildCompiledV0({ cuLimit: 200_000, cuPrice: 25_000n, includeFeeAccount: FEE_ATA });
  const fallback = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE, txFormat: "v1" },
    makeEndpoint(),
    {
      fetchImpl: async (u) => {
        const parsed = new URL(String(u));
        fallbackUrls.push(parsed.searchParams.get("transactionVersion"));
        if (parsed.searchParams.get("transactionVersion") === "v1") {
          return jsonResponse({ msg: "Route not found for v1", code: "route_not_found" }, 400);
        }
        return jsonResponse(validDFlowBody({ transaction: wireV0, transactionVersion: "v0", lastValidBlockHeight: 453864832 }));
      },
    },
  );
  assert.equal(fallback.ok, true);
  assert.deepEqual(fallbackUrls, ["v1", null]);
  assert.equal(fallback.order.priorityFeeLamports, "5000");
});

test("fetchDFlowSpotOrder clamps inflated lastValidBlockHeight to chainBlockHeight + 150 while keeping tighter heights", async () => {
  assert.equal(clampDFlowLastValidBlockHeight(400_000_500n, 400_000_000n), 400_000_150n);
  assert.equal(clampDFlowLastValidBlockHeight(400_000_120n, 400_000_000n), 400_000_120n);
  assert.equal(clampDFlowLastValidBlockHeight(400_000_500n, null), 400_000_500n);

  const wire = buildCompiledV0({ cuLimit: 200_000, cuPrice: 10_000n, includeFeeAccount: FEE_ATA });
  const inflated = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    {
      chainBlockHeight: 350_000_000n,
      fetchImpl: async () =>
        jsonResponse(
          validDFlowBody({
            transaction: wire,
            transactionVersion: "v0",
            lastValidBlockHeight: 372_000_000,
          }),
        ),
    },
  );
  assert.equal(inflated.ok, true);
  assert.equal(inflated.order.lastValidBlockHeight, "350000150");

  const tighter = await fetchDFlowSpotOrder(
    { inputMint: WSOL, outputMint: USDC, amountRaw: "50000000", taker: TAKER, fee: FEE },
    makeEndpoint(),
    {
      chainBlockHeight: 350_000_000n,
      fetchImpl: async () =>
        jsonResponse(
          validDFlowBody({
            transaction: wire,
            transactionVersion: "v0",
            lastValidBlockHeight: 350_000_110,
          }),
        ),
    },
  );
  assert.equal(tighter.ok, true);
  assert.equal(tighter.order.lastValidBlockHeight, "350000110");
});
