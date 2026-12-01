// Run from repo root: node --test lib/core/solana-swap/fee-route-dflow.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { chooseExecutableOrder, chooseQuote } from "./fee-route.server.ts";

const TAKER = "Taker111111111111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const CONFIG = { jupiterReferralAccount: null, relayAppFeeRecipient: null, mayanReferrerSolana: null };
const FEE = { bps: 10, side: "INPUT", mint: WSOL, owner: "5sWCoxARMPyGdqTu9ru6z69REZ1ZZLojcb1rfABDP2Ne", account: "4kbERimV3PwxwiL72n1NBRpX5HG2Mwja1QNhb4yEp578", decimals: 9, symbol: "SOL" };
const ORDER_ARGS = { inputMint: WSOL, outputMint: USDC, amountRaw: "1000000000", taker: TAKER, endpoint: {}, handle: {}, config: CONFIG };
const QUOTE_ARGS = { inputMint: WSOL, outputMint: USDC, amountRaw: "1000000000", selection: { ok: true, access: "production" }, handle: {}, config: CONFIG };
const DFLOW_ENDPOINT = { ok: true, baseUrl: "https://quote-api.dflow.net", orderUrl: "https://quote-api.dflow.net/order", label: "DFlow test", authorizationHeaders: () => ({ "x-api-key": "test" }) };

const jupBuilt = (out, bps = 10) => ({
  ok: true,
  answer: {
    quote: {
      provider: "jupiter",
      router: "metis",
      path: "BUILD_SUBMIT",
      inputMint: WSOL,
      inAmountRaw: "1000000000",
      outAmountRaw: out,
      inUsdValue: null,
      ryntraFee: { mechanism: "JUPITER_PLATFORM_FEE", state: "QUOTED", basisPoints: bps },
    },
  },
});

const jupOrder = (out) => ({
  ok: true,
  order: {
    path: "ORDER_EXECUTE",
    provider: "jupiter",
    inputMint: WSOL,
    inAmountRaw: "1000000000",
    outAmountRaw: out,
    inUsdValue: "71.0",
    gasless: false,
    signatureFeePayer: TAKER,
    priorityFeePayer: TAKER,
    taker: TAKER,
    ryntraFee: { mechanism: "JUPITER_REFERRAL", state: "UNCONFIGURED", basisPoints: 0 },
  },
});

const dflowQuoteOk = (out, bps = 10) => ({
  ok: true,
  quote: {
    provider: "dflow",
    router: "dflow",
    path: "BUILD_SUBMIT",
    inputMint: WSOL,
    inAmountRaw: "1000000000",
    outAmountRaw: out,
    inUsdValue: null,
    ryntraFee: { mechanism: "JUPITER_PLATFORM_FEE", state: "QUOTED", basisPoints: bps },
  },
});

const dflowOrderOk = (out, bps = 10) => ({
  ok: true,
  order: {
    schema: "ryntra.solana.jupiter-executable-order",
    provider: "dflow",
    router: "dflow",
    path: "BUILD_SUBMIT",
    taker: TAKER,
    inputMint: WSOL,
    inAmountRaw: "1000000000",
    outAmountRaw: out,
    inUsdValue: null,
    ryntraFee: { mechanism: "JUPITER_PLATFORM_FEE", state: "QUOTED", basisPoints: bps },
  },
});

const fail = (code, extra = {}) => ({ ok: false, code, reason: code, errorCode: null, status: code === "RATE_LIMITED" ? 429 : 400, access: "production", router: null, ...extra });
const assembledOk = async (answer) => ({
  ok: true,
  order: { ...answer.quote, schema: "ryntra.solana.jupiter-executable-order", taker: TAKER, transactionBase64: "AAAA" },
});

function makeDeps({
  lanes = "build",
  dflow = DFLOW_ENDPOINT,
  dflowMode = "auto",
  jupiterLow = false,
  build = jupBuilt("100000000"),
  dflowQuote = dflowQuoteOk("101000000"),
  dflowOrder = dflowOrderOk("101000000"),
  order = fail("NO_ROUTE"),
  assemble = assembledOk,
  dollars = async () => "70.900000",
} = {}) {
  const calls = { build: 0, dflowQuote: 0, dflowOrder: 0, order: 0, assemble: 0 };
  return {
    calls,
    deps: {
      policy: "v2",
      lanes,
      dflow,
      dflowMode,
      jupiterLow: () => jupiterLow,
      flow: async () => "MAJOR",
      fee: async () => ({ ok: true, fee: FEE }),
      referral: async () => null,
      fetchBuild: async () => ((calls.build += 1), typeof build === "function" ? build(calls.build) : build),
      fetchDFlowQuote: async () => ((calls.dflowQuote += 1), dflowQuote),
      fetchDFlowOrder: async () => ((calls.dflowOrder += 1), dflowOrder),
      fetchOrder: async () => ((calls.order += 1), order),
      fetchQuote: async () => ((calls.order += 1), order),
      assemble: async (answer) => ((calls.assemble += 1), assemble(answer)),
      dollars,
    },
  };
}

test("auto mode races Jupiter /build and DFlow and picks the better net output", async () => {
  const dflowWinsQ = makeDeps({ build: jupBuilt("100000000"), dflowQuote: dflowQuoteOk("100500000") });
  const q1 = await chooseQuote(QUOTE_ARGS, dflowWinsQ.deps);
  assert.equal(q1.ok, true);
  assert.equal(q1.order.provider, "dflow");
  assert.equal(q1.order.inUsdValue, "70.900000");
  assert.deepEqual([dflowWinsQ.calls.build, dflowWinsQ.calls.dflowQuote], [1, 1]);

  const jupWinsQ = makeDeps({ build: jupBuilt("101000000"), dflowQuote: dflowQuoteOk("100500000") });
  const q2 = await chooseQuote(QUOTE_ARGS, jupWinsQ.deps);
  assert.equal(q2.ok, true);
  assert.equal(q2.order.provider, "jupiter");

  const dflowWinsO = makeDeps({ build: jupBuilt("100000000"), dflowOrder: dflowOrderOk("100500000") });
  const o1 = await chooseExecutableOrder(ORDER_ARGS, dflowWinsO.deps);
  assert.equal(o1.ok, true);
  assert.equal(o1.order.provider, "dflow");
  assert.equal(o1.order.inUsdValue, "70.900000");
  assert.equal(dflowWinsO.calls.assemble, 0);
});

test("auto mode answers instantly via DFlow on Jupiter 429, and never double-fires Jupiter when both fail with no retryWaitMs", async () => {
  const jup429DflowOk = makeDeps({ build: fail("RATE_LIMITED", { retryWaitMs: 50 }), dflowQuote: dflowQuoteOk("100200000") });
  const q1 = await chooseQuote(QUOTE_ARGS, jup429DflowOk.deps);
  assert.equal(q1.ok, true);
  assert.equal(q1.order.provider, "dflow");
  assert.equal(jup429DflowOk.calls.build, 1);

  // Both fail and Jupiter gave retryWaitMs: null -> must NOT fire a 2nd unpaused Jupiter request
  const bothFailNoWait = makeDeps({ build: fail("RATE_LIMITED", { retryWaitMs: null }), dflowQuote: fail("NO_ROUTE") });
  const q2 = await chooseQuote(QUOTE_ARGS, bothFailNoWait.deps);
  assert.equal(q2.ok, false);
  assert.equal(bothFailNoWait.calls.build, 1);

  // Both fail and Jupiter gave a short retryWaitMs: 1 -> sleeps once and fires exactly 1 retry (total 2 calls, never 3)
  const bothFailShortWait = makeDeps({
    build: (n) => (n === 1 ? fail("RATE_LIMITED", { retryWaitMs: 1 }) : fail("RATE_LIMITED", { retryWaitMs: 1 })),
    dflowQuote: fail("NO_ROUTE"),
  });
  const q3 = await chooseQuote(QUOTE_ARGS, bothFailShortWait.deps);
  assert.equal(q3.ok, false);
  assert.equal(bothFailShortWait.calls.build, 2);
});

test("lanes=both after Jupiter /build assembly failure compares DFlow against already-fetched signable /order", async () => {
  // Jupiter /build (102M) beats /order (101M) and DFlow (100M); assembly fails -> /order (101M) must beat DFlow (100M) net of fee!
  const orderBeatsDFlow = makeDeps({
    lanes: "both",
    build: jupBuilt("102000000", 10),
    dflowOrder: dflowOrderOk("100000000", 10),
    order: jupOrder("101000000"),
    assemble: async () => fail("BUILD_FAILED"),
  });
  const o1 = await chooseExecutableOrder(ORDER_ARGS, orderBeatsDFlow.deps);
  assert.equal(o1.ok, true);
  assert.equal(o1.lane, "ORDER");

  // Under build-only, assembly failure falls back directly to already-fetched DFlow
  const buildOnlyFallback = makeDeps({
    lanes: "build",
    build: jupBuilt("102000000", 10),
    dflowOrder: dflowOrderOk("100500000", 10),
    assemble: async () => fail("BUILD_FAILED"),
  });
  const o2 = await chooseExecutableOrder(ORDER_ARGS, buildOnlyFallback.deps);
  assert.equal(o2.ok, true);
  assert.equal(o2.order.provider, "dflow");
});

test("low Jupiter budget skips BOTH Jupiter /build and /order (even under lanes=both), and closed mode disables DFlow", async () => {
  const lowBoth = makeDeps({ lanes: "both", jupiterLow: true, dflowQuote: dflowQuoteOk("100100000"), order: jupOrder("105000000") });
  const q1 = await chooseQuote(QUOTE_ARGS, lowBoth.deps);
  assert.equal(q1.ok, true);
  assert.equal(q1.order.provider, "dflow");
  assert.deepEqual([lowBoth.calls.build, lowBoth.calls.order, lowBoth.calls.dflowQuote], [0, 0, 1]);

  const lowFallback = makeDeps({ jupiterLow: true, dflowQuote: fail("NO_ROUTE"), build: jupBuilt("100000000") });
  const q2 = await chooseQuote(QUOTE_ARGS, lowFallback.deps);
  assert.equal(q2.ok, true);
  assert.equal(q2.order.provider, "jupiter");
  assert.deepEqual([lowFallback.calls.dflowQuote, lowFallback.calls.build], [1, 1]);

  const closedMode = makeDeps({ dflowMode: "closed", build: jupBuilt("100000000") });
  const q3 = await chooseQuote(QUOTE_ARGS, closedMode.deps);
  assert.equal(q3.ok, true);
  assert.equal(q3.order.provider, "jupiter");
  assert.deepEqual([closedMode.calls.build, closedMode.calls.dflowQuote], [1, 0]);
});

test("primary mode asks DFlow first without burning Jupiter quota, and routes ORDER flows (AS_NOW/PRESTOCK/ONDO) through DFlow first with fallback to Jupiter /order", async () => {
  const primary = makeDeps({ dflowMode: "primary", dflowOrder: dflowOrderOk("100100000"), build: jupBuilt("105000000") });
  const o1 = await chooseExecutableOrder({ ...ORDER_ARGS, txFormat: "v1" }, primary.deps);
  assert.equal(o1.ok, true);
  assert.equal(o1.order.provider, "dflow");
  assert.deepEqual([primary.calls.dflowOrder, primary.calls.build, primary.calls.order], [1, 0, 0]);

  // AS_NOW / PRESTOCK / ONDO try DFlow first (100% Ryntra fee, 0% DFlow cut) and fall back to /order if DFlow has no route
  for (const orderFlow of ["AS_NOW", "PRESTOCK", "ONDO"]) {
    const viaDFlow = makeDeps({ dflowMode: "primary", dflowOrder: dflowOrderOk("99500000", 50), dflowQuote: dflowQuoteOk("99500000", 50) });
    viaDFlow.deps.flow = async () => orderFlow;
    const oHit = await chooseExecutableOrder({ ...ORDER_ARGS, txFormat: "v1" }, viaDFlow.deps);
    assert.equal(oHit.ok, true);
    assert.equal(oHit.order.provider, "dflow");
    assert.equal(oHit.lane, "BUILD");
    assert.equal(viaDFlow.calls.order, 0, `${orderFlow} should not pay Jupiter /order 20% cut when DFlow routes it`);

    const qHit = await chooseQuote(QUOTE_ARGS, viaDFlow.deps);
    assert.equal(qHit.ok, true);
    assert.equal(qHit.order.provider, "dflow");

    const viaFallback = makeDeps({ dflowMode: "primary", dflowOrder: fail("NO_ROUTE"), order: jupOrder("99000000") });
    viaFallback.deps.flow = async () => orderFlow;
    const oMiss = await chooseExecutableOrder(ORDER_ARGS, viaFallback.deps);
    assert.equal(oMiss.ok, true);
    assert.equal(oMiss.lane, "ORDER");
    assert.deepEqual([viaFallback.calls.dflowOrder, viaFallback.calls.order], [1, 1]);
  }
});

test("Jupiter /build v1 assembly failure falls back to v0 with maxBytes=1050, and bloated v0 wire (>1100B) re-asks with maxBytes=1050", async () => {
  const seenBuildReqs = [];
  const baseDeps = makeDeps({
    dflowMode: "primary",
    dflowOrder: fail("NO_ROUTE"),
    assemble: async (answer) => {
      if (answer.request?.txFormat === "v1") return fail("BUILD_FAILED");
      return {
        ok: true,
        order: { ...answer.quote, schema: "ryntra.solana.jupiter-executable-order", taker: TAKER, transactionBase64: Buffer.alloc(900).toString("base64") },
      };
    },
  });
  baseDeps.deps.fetchBuild = async (req) => {
    seenBuildReqs.push({ txFormat: req.txFormat, maxBytes: req.maxBytes });
    return { ok: true, answer: { request: req, quote: jupBuilt("100000000").answer.quote } };
  };
  const v1Fallback = await chooseExecutableOrder({ ...ORDER_ARGS, txFormat: "v1" }, baseDeps.deps);
  assert.equal(v1Fallback.ok, true);
  assert.deepEqual(seenBuildReqs, [
    { txFormat: "v1", maxBytes: undefined },
    { txFormat: "v0", maxBytes: 1050 },
  ]);

  const bloatReqs = [];
  const bloatDeps = makeDeps({
    dflow: null,
    assemble: async (answer) => ({
      ok: true,
      order: {
        ...answer.quote,
        schema: "ryntra.solana.jupiter-executable-order",
        taker: TAKER,
        transactionBase64: Buffer.alloc(answer.request?.maxBytes ? 950 : 1202).toString("base64"),
      },
    }),
  });
  bloatDeps.deps.fetchBuild = async (req) => {
    bloatReqs.push({ txFormat: req.txFormat, maxBytes: req.maxBytes });
    return { ok: true, answer: { request: req, quote: jupBuilt("100000000").answer.quote } };
  };
  const shrunk = await chooseExecutableOrder(ORDER_ARGS, bloatDeps.deps);
  assert.equal(shrunk.ok, true);
  assert.equal(Buffer.from(shrunk.order.transactionBase64, "base64").length, 950);
  assert.deepEqual(bloatReqs, [
    { txFormat: undefined, maxBytes: undefined },
    { txFormat: "v0", maxBytes: 1050 },
  ]);
});

test("audit regressions: auto mode races ONDO against Jupiter /order RFQ, and wallet-state simulation failure on v1 does not trigger redundant v0 rebuild", async () => {
  // In auto mode, ONDO races DFlow vs Jupiter /order and lets better net /order win
  const ondoAuto = makeDeps({
    dflowMode: "auto",
    dflowOrder: dflowOrderOk("95000000", 50),
    order: jupOrder("105000000"),
  });
  ondoAuto.deps.flow = async () => "ONDO";
  const res = await chooseExecutableOrder(ORDER_ARGS, ondoAuto.deps);
  assert.equal(res.ok, true);
  assert.equal(res.lane, "ORDER");
  assert.deepEqual([ondoAuto.calls.dflowOrder, ondoAuto.calls.order], [1, 1]);

  // Wallet-state simulation failure on v1 (InsufficientFunds) must NOT re-fetch /build as v0
  const simFailReqs = [];
  const simFailDeps = makeDeps({
    dflowMode: "primary",
    dflowOrder: fail("NO_ROUTE"),
    assemble: async () => fail("BUILD_FAILED", { reason: "The assembled swap does not simulate for this wallet: InsufficientFunds." }),
  });
  simFailDeps.deps.fetchBuild = async (req) => {
    simFailReqs.push({ txFormat: req.txFormat, maxBytes: req.maxBytes });
    return { ok: true, answer: { request: req, quote: jupBuilt("100000000").answer.quote } };
  };
  const simFail = await chooseExecutableOrder({ ...ORDER_ARGS, txFormat: "v1" }, simFailDeps.deps);
  assert.equal(simFail.ok, false);
  assert.deepEqual(simFailReqs, [{ txFormat: "v1", maxBytes: undefined }]);
});
