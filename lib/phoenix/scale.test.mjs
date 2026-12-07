// Run from repo root: node --test lib/phoenix/scale.test.mjs
//
// Scale (ladder) orders on Phoenix perpetuals: snapshot normalization, exact integer rung math, request parsing &
// planning, rate-limit lanes, multi-transaction packing with CU halving, cumulative margin checks, byte-for-byte
// verification, and sequential multi-tx relay.
import assert from "node:assert/strict";
import { createHash, createPrivateKey, sign as cryptoSign } from "node:crypto";
import test from "node:test";

import {
  buildHawkeyeViewFundingIx,
  buildHawkeyeViewLiquidationPriceIx,
  buildHawkeyeViewMarginForAssetIx,
  buildHawkeyeViewMarginIx,
  buildPlaceLimitOrderIxResolved,
  buildPlacePostOnlyOrderIxResolved,
  flight,
  HAWKEYE_PROGRAM_ADDRESS,
  OrderFlags,
  Side,
} from "@ellipsis-labs/rise";
import { Keypair, Transaction } from "@solana/web3.js";
import bs58 from "bs58";

import { buildV1Wire, readV1, viewOfWire, withV1Signature } from "../solana/v1-tx.ts";

import { PHOENIX_PROGRAM, traderAccountOf } from "./collateral.ts";
import { orderReviewLane, orderSubmitLane } from "./lanes.ts";
import { reviewOrder, submitOrder } from "./orders-actions.ts";
import {
  FLIGHT_PROGRAM,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_LOG_AUTHORITY,
  filledUnitsOf,
  issueOrderTicket,
  orderOutcomeOf,
  parseOrderRequest,
  planOrder,
  postOnlyPacket,
  stepData,
} from "./orders.ts";
import {
  allocateLots,
  MAX_SCALE_RUNGS,
  planScale,
  scalePriceTicks,
  scaleTotalLotsForNotional,
  scaleWeights,
  splitIntoChunks,
} from "./scale.ts";
import { scaleReviewWiresOk, verifyScaleWires } from "./scale-check.ts";
import { normalizeExchangeSnapshot } from "./snapshot.ts";

const OWNER = Keypair.fromSeed(new Uint8Array(32).fill(7));
const OWNER_ADDRESS = OWNER.publicKey.toBase58();
const BUILDER = Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey.toBase58();
const KEY = "a-test-key-that-is-long-enough";
const BLOCKHASH = "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi";
const TRADER = traderAccountOf(OWNER_ADDRESS);

const key = (seed) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();
const EXCHANGE = {
  phoenixProgramAddress: PHOENIX_PROGRAM,
  logAuthorityAddress: PHOENIX_LOG_AUTHORITY,
  globalConfigurationAddress: PHOENIX_GLOBAL_CONFIG,
  perpAssetMap: key(21),
  globalTraderIndex: ["HCrPXLByGqRh2szQi3gj7oRdRVBNi1gccAyn4CQCT3HK"],
  activeTraderBuffer: ["2U32rSzzrQS3eVmGHsnbw5kcqKF3wQXpHGd3hMq5YJok"],
};
const BOOK = key(31);
const SPLINE = key(32);
const UNITS = { tickSize: 100, baseLotsDecimals: 2 };
const MARKET = {
  symbol: "SOL",
  assetId: 0,
  units: UNITS,
  orderbook: BOOK,
  spline: SPLINE,
  takerRate: 0.00035,
  makerRate: 0.00005,
  markUsd: 150,
  indexUsd: 149.9,
  status: "active",
  isolatedOnly: false,
  fundingIntervalSeconds: 3600,
};
const DEPTH = {
  bids: [
    { price: 149.9, size: 10 },
    { price: 149.8, size: 20 },
  ],
  asks: [
    { price: 150.1, size: 10 },
    { price: 150.2, size: 20 },
  ],
};
const FACTS = { found: true, canAddRisk: true, canReduceRisk: true, position: null, orders: [], resting: [], conditionals: [] };
const OPEN_ENV = { RYNTRA_PHOENIX_ORDERS: "OPEN", BETA_TOKEN_SECRET: KEY };
const STOPPED_ENV = { RYNTRA_PHOENIX_ORDERS: "closed", BETA_TOKEN_SECRET: KEY };
const FLIGHT_ENV = { RYNTRA_PHOENIX_ORDERS: "OPEN", RYNTRA_PHOENIX_BUILDER: BUILDER, BETA_TOKEN_SECRET: KEY };
const READER = {
  epochInfo: async () => ({ blockHeight: 1_000, absoluteSlot: 2_000 }),
  performanceSamples: async () => [{ numSlots: 100, samplePeriodSecs: 40 }],
};

async function sdkBuild(owner, steps, builder = null) {
  const trader = traderAccountOf(owner);
  const out = [];
  for (const step of steps) {
    const resolved = { exchange: EXCHANGE, market: { marketAddress: BOOK, splineCollection: SPLINE }, trader: { authority: owner, traderAccount: trader } };
    let ix = step.ix === "postOnly" ? buildPlacePostOnlyOrderIxResolved({ ...resolved, orderPacket: step.packet }) : buildPlaceLimitOrderIxResolved({ ...resolved, orderPacket: step.packet });
    if (builder) {
      ix = await flight.buildProxyInstructionIx({ builderAuthority: builder, builderTraderAccount: traderAccountOf(builder), traderWallet: owner, innerInstruction: ix });
    }
    out.push(ix);
  }
  return out;
}

const magic = (label) => createHash("sha256").update(label).digest().subarray(0, 8);
const hawkeyeTag = (view) => createHash("sha256").update(`global:${view}`).digest().subarray(0, 8);
const RETURNS = {
  margin({ collateral, effective, free = 0n, riskTier = 0 }) {
    const b = Buffer.alloc(112);
    magic("return:phoenix_hawkeye_margin").copy(b, 0);
    b.writeUInt16LE(1, 8);
    b.writeUInt8(riskTier, 13);
    b.writeBigInt64LE(collateral, 16);
    b.writeBigInt64LE(effective, 24);
    b.writeBigInt64LE(free, 32);
    return b;
  },
  asset({ lots, value = 0n, entry = 0n }) {
    const b = Buffer.alloc(128);
    magic("return:phoenix_hawkeye_asset").copy(b, 0);
    b.writeUInt16LE(1, 12);
    b.writeBigInt64LE(lots, 24);
    b.writeBigUInt64LE(entry, 48);
    b.writeBigInt64LE(value, 56);
    return b;
  },
  liquidation({ status = 1, side = 1, ticks = 0n }) {
    const b = Buffer.alloc(56);
    magic("return:phoenix_hawkeye_liquidation_price").copy(b, 0);
    b.writeUInt16LE(1, 12);
    b.writeUInt8(status, 14);
    b.writeUInt8(side, 15);
    b.writeBigUInt64LE(ticks, 16);
    return b;
  },
  funding({ projected }) {
    const b = Buffer.alloc(48);
    magic("return:phoenix_hawkeye_funding").copy(b, 0);
    b.writeUInt16LE(1, 12);
    b.writeBigInt64LE(projected, 40);
    return b;
  },
};

const VIEWS = {
  margin: buildHawkeyeViewMarginIx({ ...EXCHANGE, traderAccount: TRADER }),
  asset: buildHawkeyeViewMarginForAssetIx({ ...EXCHANGE, traderAccount: TRADER, assetId: 0 }),
  liquidation: buildHawkeyeViewLiquidationPriceIx({ ...EXCHANGE, traderAccount: TRADER, assetId: 0 }),
  funding: buildHawkeyeViewFundingIx({ ...EXCHANGE, traderAccount: TRADER, assetId: 0 }),
};

const sentPhoenix = (wire) => viewOfWire(wire).instructions.some((ix) => ix.programId === PHOENIX_PROGRAM || ix.programId === FLIGHT_PROGRAM);
const viewOf = (wire) => {
  const instructions = viewOfWire(wire).instructions;
  const last = instructions[instructions.length - 1];
  if (last.programId !== HAWKEYE_PROGRAM_ADDRESS) return null;
  for (const view of ["view_margin_for_asset", "view_margin", "view_liquidation_price", "view_funding"]) {
    if (Buffer.from(last.data.subarray(0, 8)).equals(hawkeyeTag(view))) return view;
  }
  return "unknown";
};

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

function signWire(wireBase64, kp = OWNER) {
  const raw = Buffer.from(wireBase64, "base64");
  const view = viewOfWire(wireBase64);
  if (view.format === "v1") {
    const read = readV1(raw);
    const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(kp.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
    const sig = cryptoSign(null, read.messageBytes, priv);
    return Buffer.from(withV1Signature(raw, kp.publicKey.toBase58(), sig)).toString("base64");
  }
  const tx = Transaction.from(raw);
  tx.partialSign(kp);
  return tx.serialize().toString("base64");
}

function fakeChain({ maxIxPerTx = 99, failCombined = false, failSendAt = -1, failLandAt = -1 } = {}) {
  const calls = { sent: [], simulated: 0 };
  let sendCount = 0;
  const sigStates = new Map();
  const answer = (value) => ({ result: { value } });
  const connection = {
    async getLatestBlockhash() {
      return { blockhash: BLOCKHASH, lastValidBlockHeight: 1_150 };
    },
    async _rpcRequest(method, args) {
      assert.equal(method, "simulateTransaction");
      calls.simulated += 1;
      const wire = args[0];
      const view = viewOf(wire);
      const parsed = viewOfWire(wire);
      const phoenixCount = parsed.instructions.filter((ix) => ix.programId === PHOENIX_PROGRAM || ix.programId === FLIGHT_PROGRAM).length;
      if (!view) {
        if (failCombined && phoenixCount > maxIxPerTx) {
          return answer({
            err: { InstructionError: [0, { Custom: 0x5001 }] },
            logs: [`Program ${PHOENIX_PROGRAM} failed: custom program error: 0x5001`],
          });
        }
        if (phoenixCount > maxIxPerTx) {
          return answer({ err: { InstructionError: [0, "ComputationalBudgetExceeded"] }, logs: ["Program failed: exceeded CUs meter"] });
        }
        return answer({ err: null, unitsConsumed: phoenixCount * 45_000, loadedAccountsDataSize: 1_500_000 });
      }
      const after = sentPhoenix(wire);
      const bytes =
        view === "view_margin"
          ? RETURNS.margin({ collateral: 500_000_000n, effective: 500_000_000n, free: 400_000_000n })
          : view === "view_margin_for_asset"
            ? RETURNS.asset({ lots: after ? 50n : 0n, value: after ? 72_500_000n : 0n, entry: after ? 1_450_000n : 0n })
            : view === "view_liquidation_price"
              ? RETURNS.liquidation({ status: after ? 1 : 0, ticks: after ? 11_000n : 0n })
              : RETURNS.funding({ projected: 1_000_000n });
      return answer({ err: null, unitsConsumed: 50_000, returnData: { programId: HAWKEYE_PROGRAM_ADDRESS, data: [bytes.toString("base64"), "base64"] } });
    },
    async sendRawTransaction(bytes) {
      const idx = sendCount;
      sendCount += 1;
      if (idx === failSendAt) throw new Error("Transaction simulation failed: custom program error: 0x5001");
      const raw = Buffer.from(bytes);
      const sigBytes = raw[0] === 0x81 ? readV1(raw).signatures[0] : Transaction.from(raw).signatures[0].signature;
      const sig = bs58.encode(sigBytes);
      calls.sent.push(sig);
      sigStates.set(sig, idx === failLandAt ? { confirmationStatus: "confirmed", err: { InstructionError: [0, { Custom: 0x5001 }] } } : { confirmationStatus: "confirmed", err: null });
      return sig;
    },
    async getSignatureStatuses(signatures) {
      return { value: signatures.map((sig) => sigStates.get(sig) ?? { confirmationStatus: "confirmed", err: null }) };
    },
  };
  return { connection, calls };
}

function makeDeps(env, { trader = FACTS, market = MARKET, book = DEPTH, ...chainOpts } = {}) {
  const { connection, calls } = fakeChain(chainOpts);
  return {
    calls,
    deps: {
      env,
      connections: [connection],
      readMarket: async () => market,
      readTrader: async () => trader,
      readBook: async () => book,
      build: (owner, _symbol, steps, builder) => sdkBuild(owner, steps, builder),
      views: async () => VIEWS,
      builderBps: async () => 2,
      readFills: async () => [],
      chainReader: () => READER,
      now: () => 5_000,
      pollMs: 1,
    },
  };
}

/* ---------------------------------------------------------- snapshot fix */

test("normalizeExchangeSnapshot fills missing spot oracle fields while keeping existing data untouched", () => {
  const raw = {
    slot: 123,
    spotCollaterals: [
      { symbol: "USDC", spot: { oraclePrice: { price: "1", lastUpdateSlot: "100", staleThresholdSlots: "50" } } },
      { symbol: "hSOL", spot: { oraclePrice: { price: "145.2" } } },
      { symbol: "RAW", spot: {} },
    ],
  };
  const out = normalizeExchangeSnapshot(raw);
  assert.equal(out.spotCollaterals[0].spot.oraclePrice.lastUpdateSlot, "100");
  assert.equal(out.spotCollaterals[0].spot.oraclePrice.staleThresholdSlots, "50");
  assert.equal(out.spotCollaterals[1].spot.oraclePrice.lastUpdateSlot, "0");
  assert.equal(out.spotCollaterals[1].spot.oraclePrice.staleThresholdSlots, "0");
  assert.equal(out.spotCollaterals[1].spot.oraclePrice.price, "145.2");
  assert.deepEqual(out.spotCollaterals[2], { symbol: "RAW", spot: {} });
  assert.equal(normalizeExchangeSnapshot(null), null);
});

/* --------------------------------------------------------- pure math */

test("scaleWeights, scalePriceTicks, and allocateLots preserve exact integer invariants", () => {
  assert.deepEqual(scaleWeights(4, "flat"), [1n, 1n, 1n, 1n]);
  assert.deepEqual(scaleWeights(4, "ascending"), [3n, 5n, 7n, 9n]);
  assert.deepEqual(scaleWeights(4, "descending"), [9n, 7n, 5n, 3n]);
  assert.deepEqual(scaleWeights(1, "flat"), []);

  assert.deepEqual(scalePriceTicks(14_000n, 14_800n, 5), [14_000n, 14_200n, 14_400n, 14_600n, 14_800n]);
  assert.deepEqual(scalePriceTicks(14_800n, 14_000n, 5), [14_800n, 14_600n, 14_400n, 14_200n, 14_000n]);
  assert.equal(scalePriceTicks(14_000n, 14_002n, 5), null, "too narrow for 5 distinct ticks");
  assert.equal(scalePriceTicks(14_000n, 14_000n, 2), null, "equal endpoints rejected");

  for (const total of [7n, 13n, 100n, 999_999n, 10_000_003n]) {
    for (const shape of ["flat", "ascending", "descending"]) {
      for (const count of [2, 3, 5, 8, 17, 50]) {
        const w = scaleWeights(count, shape);
        const alloc = allocateLots(total, w);
        assert.equal(alloc.length, count);
        const sum = alloc.reduce((acc, x) => acc + x, 0n);
        assert.equal(sum, total, `sum invariant for total=${total}, shape=${shape}, count=${count}`);
      }
    }
  }
  const asc = allocateLots(100n, scaleWeights(5, "ascending"));
  assert.ok(asc[4] > asc[0], "ascending allocates more toward `to`");
  const desc = allocateLots(100n, scaleWeights(5, "descending"));
  assert.ok(desc[0] > desc[4], "descending allocates more toward `from`");
});

test("planScale validates every protocol rule and calculates exact ladder totals", () => {
  const ok = planScale({
    side: "long",
    tif: "post_only",
    shape: "ascending",
    fromTicks: 14_800n,
    toTicks: 14_000n,
    count: 5,
    totalLots: 100n,
    units: UNITS,
    markUsd: 150,
    book: DEPTH,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.rungs.length, 5);
  assert.equal(ok.totalLots, 100n);
  assert.equal(ok.rungs[0].priceUsd, 148);
  assert.equal(ok.rungs[4].priceUsd, 140);
  assert.ok(ok.rungs[4].sizeLots > ok.rungs[0].sizeLots, "more weight at deeper rung ($140)");
  assert.ok(ok.averageUsd < 144, "weighted average pulled below midpoint $144");

  assert.equal(planScale({ side: "long", tif: "gtc", shape: "flat", fromTicks: 14_500n, toTicks: 14_500n, count: 3, totalLots: 30n, units: UNITS, markUsd: 150 }).issue, "RANGE_EQUAL");
  assert.equal(planScale({ side: "long", tif: "gtc", shape: "flat", fromTicks: 14_500n, toTicks: 14_501n, count: 5, totalLots: 30n, units: UNITS, markUsd: 150 }).issue, "RANGE_TOO_NARROW");
  assert.equal(planScale({ side: "long", tif: "gtc", shape: "flat", fromTicks: 14_500n, toTicks: 14_000n, count: 5, totalLots: 3n, units: UNITS, markUsd: 150 }).issue, "SIZE_TOO_SMALL");

  const tiny = planScale({ side: "long", tif: "gtc", shape: "flat", fromTicks: 5_000n, toTicks: 4_000n, count: 5, totalLots: 5n, units: UNITS, markUsd: 50 });
  assert.equal(tiny.ok, false);
  assert.equal(tiny.issue, "RUNG_BELOW_MINIMUM");
  assert.ok(tiny.minTotalUsd >= 5);

  const far = planScale({ side: "long", tif: "gtc", shape: "flat", fromTicks: 14_900n, toTicks: 16_000n, count: 3, totalLots: 30n, units: UNITS, markUsd: 150 });
  assert.equal(far.issue, "LIMIT_FAR", "buy rung at $160 crosses mark $150 by >5%");

  const cross = planScale({ side: "long", tif: "post_only", shape: "flat", fromTicks: 14_900n, toTicks: 15_100n, count: 3, totalLots: 30n, units: UNITS, markUsd: 150, book: DEPTH });
  assert.equal(cross.issue, "POST_ONLY_CROSS", "buy rung at $151 crosses best ask $150.10");

  /* Reduce-only scale out of a Long sells above market. */
  const noPos = planScale({ side: "long", tif: "post_only", shape: "flat", reduceOnly: true, fromTicks: 15_200n, toTicks: 16_000n, count: 3, totalLots: 30n, units: UNITS, markUsd: 150, book: DEPTH, positionLots: 0n });
  assert.equal(noPos.issue, "NO_POSITION");
  const overPos = planScale({ side: "long", tif: "post_only", shape: "flat", reduceOnly: true, fromTicks: 15_200n, toTicks: 16_000n, count: 3, totalLots: 50n, units: UNITS, markUsd: 150, book: DEPTH, positionLots: 30n });
  assert.equal(overPos.issue, "OVER_POSITION");
  const scaleOut = planScale({ side: "long", tif: "post_only", shape: "flat", reduceOnly: true, fromTicks: 15_200n, toTicks: 16_000n, count: 3, totalLots: 30n, units: UNITS, markUsd: 150, book: DEPTH, positionLots: 30n });
  assert.equal(scaleOut.ok, true);

  const lotsFor500 = scaleTotalLotsForNotional(500_000_000n, 14_800n, 14_000n, 5, "ascending", UNITS);
  assert.ok(lotsFor500 !== null && lotsFor500 > 340n && lotsFor500 < 360n);
  assert.deepEqual(splitIntoChunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

/* ------------------------------------------------ parsing, plan & lanes */

test("parseOrderRequest and planOrder validate and encode scale ladders faithfully", () => {
  const req = parseOrderRequest({
    kind: "scale",
    owner: OWNER_ADDRESS,
    symbol: "SOL",
    side: "long",
    tif: "post_only",
    shape: "ascending",
    orders: [
      { size: "10", price: "14800" },
      { size: "20", price: "14400" },
      { size: "30", price: "14000" },
    ],
  });
  assert.ok(req && req.kind === "scale");
  assert.equal(req.orders.length, 3);

  /* Reject duplicate ticks, single rung, invalid shape, or deposit on reduceOnly. */
  assert.equal(parseOrderRequest({ kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", orders: [{ size: "10", price: "14800" }] }), null);
  assert.equal(parseOrderRequest({ kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", orders: [{ size: "10", price: "14800" }, { size: "10", price: "14800" }] }), null);
  assert.equal(parseOrderRequest({ kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", shape: "weird", orders: [{ size: "10", price: "14800" }, { size: "10", price: "14400" }] }), null);
  assert.equal(parseOrderRequest({ kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", reduceOnly: true, deposit: "5000000", orders: [{ size: "10", price: "15200" }, { size: "10", price: "15600" }] }), null);

  const plan = planOrder({ request: req, assetId: 0, worstTicks: null, position: null, order: null, conditionalAccount: true });
  assert.equal(plan.ok, true);
  assert.equal(plan.steps.length, 3);
  assert.equal(plan.sizeLots, 60n);
  assert.equal(plan.steps[0].ix, "postOnly");
  assert.equal(plan.steps[0].packet.side, Side.Bid);
  assert.equal(plan.steps[0].packet.orderFlags, OrderFlags.None);

  const reduceReq = parseOrderRequest({
    kind: "scale",
    owner: OWNER_ADDRESS,
    symbol: "SOL",
    side: "long",
    tif: "gtc",
    reduceOnly: true,
    orders: [
      { size: "10", price: "15200" },
      { size: "10", price: "15600" },
    ],
  });
  const reducePlan = planOrder({ request: reduceReq, assetId: 0, worstTicks: null, position: { lots: 25n, conditionalIndexes: [] }, order: null, conditionalAccount: true });
  assert.equal(reducePlan.ok, true);
  assert.equal(reducePlan.steps[0].packet.side, Side.Ask, "reducing a long places asks");
  assert.equal(reducePlan.steps[0].packet.orderFlags, OrderFlags.ReduceOnly);

  /* Rate-limit lanes: reduce-only scale is always an exit. */
  assert.equal(orderReviewLane({ kind: "scale", reduceOnly: true }, new Request("https://ryntra.io")), "exit");
  assert.equal(orderReviewLane({ kind: "scale", reduceOnly: false }, new Request("https://ryntra.io")), "action");
  const nowMs = Date.now();
  const exitTicket = issueOrderTicket({ owner: OWNER_ADDRESS, kind: "scale", reduceOnly: true, symbol: "SOL", notionalMicro: "10000000", messages: ["a".repeat(64)] }, OPEN_ENV, nowMs, 60_000);
  const openTicket = issueOrderTicket({ owner: OWNER_ADDRESS, kind: "scale", symbol: "SOL", notionalMicro: "10000000", messages: ["a".repeat(64)] }, OPEN_ENV, nowMs, 60_000);
  assert.equal(orderSubmitLane(() => OPEN_ENV)({ ticket: exitTicket }), "exit");
  assert.equal(orderSubmitLane(() => OPEN_ENV)({ ticket: openTicket }), "action");

  /* Outcome & filledUnitsOf for scale orders. */
  assert.equal(orderOutcomeOf({ state: "LANDED", kind: "scale", tif: "post_only", sizeUnits: 1, filledUnits: null }), "accepted");
  assert.equal(filledUnitsOf(null, "0", { units: 0.4, slot: 10 }, { kind: "scale", side: "long", sizeUnits: 1, reduceOnly: false }), 0.4);
  assert.equal(filledUnitsOf(null, "1", { units: 0.6, slot: 10 }, { kind: "scale", side: "long", sizeUnits: 1, reduceOnly: true }), 0.4);
});

/* ------------------------------------------- review & sequential relay */

function rungsOf(count, startTick = 14_900, step = -100, lots = "10") {
  return Array.from({ length: count }, (_, i) => ({ size: lots, price: String(startTick + i * step) }));
}

test("reviewOrder & submitOrder build, byte-verify, and relay a 5-rung v1 PostOnly scale ladder", async () => {
  const { deps, calls } = makeDeps(FLIGHT_ENV);
  const reviewed = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "post_only", shape: "flat", format: "v1", orders: rungsOf(5) },
    deps,
  );
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.value.kind, "scale");
  assert.equal(reviewed.value.tif, "post_only");
  assert.equal(reviewed.value.scale.count, 5);
  assert.equal(reviewed.value.transactions.length, 1);
  assert.equal(reviewed.value.transactions[0].rungs, 5);
  assert.equal(reviewed.value.fees.venueLiquidity, "maker");
  assert.equal(reviewed.value.fees.builderUsd, 0, "post-only pays zero builder fee");
  /* Browser-side wire verifier accepts genuine review and rejects tampered rungs, wrong payer, or tampered client context. */
  assert.deepEqual(scaleReviewWiresOk(reviewed.value, OWNER_ADDRESS), { ok: true });
  assert.deepEqual(
    scaleReviewWiresOk(reviewed.value, {
      owner: OWNER_ADDRESS,
      payer: OWNER_ADDRESS,
      side: "long",
      tif: "post_only",
      reduceOnly: false,
      depositMicro: 0n,
      orderbook: BOOK,
      spline: SPLINE,
      builder: BUILDER,
      rungs: reviewed.value.scale.rungs.map((r) => ({ priceTicks: r.priceTicks, sizeLots: r.sizeLots })),
    }),
    { ok: true },
  );
  assert.equal(scaleReviewWiresOk(reviewed.value, BUILDER).ok, false, "wrong payer rejected");
  assert.equal(
    scaleReviewWiresOk(reviewed.value, {
      owner: OWNER_ADDRESS,
      payer: OWNER_ADDRESS,
      side: "long",
      tif: "post_only",
      reduceOnly: false,
      depositMicro: 0n,
      orderbook: BUILDER, // spoofed orderbook mismatch
      spline: SPLINE,
      builder: BUILDER,
      rungs: reviewed.value.scale.rungs.map((r) => ({ priceTicks: r.priceTicks, sizeLots: r.sizeLots })),
    }).ok,
    false,
    "wrong market orderbook rejected before wallet opens",
  );
  assert.equal(
    scaleReviewWiresOk(reviewed.value, {
      owner: OWNER_ADDRESS,
      payer: OWNER_ADDRESS,
      side: "long",
      tif: "post_only",
      reduceOnly: false,
      depositMicro: 1_000_000n, // client requested deposit, wire has none
      orderbook: BOOK,
      spline: SPLINE,
      builder: BUILDER,
      rungs: reviewed.value.scale.rungs.map((r) => ({ priceTicks: r.priceTicks, sizeLots: r.sizeLots })),
    }).ok,
    false,
    "missing requested deposit rejected",
  );
  assert.equal(
    verifyScaleWires(
      reviewed.value.transactions.map((t) => t.wireBase64),
      {
        payer: OWNER_ADDRESS,
        side: "long",
        tif: "post_only",
        reduceOnly: false,
        hasDeposit: false,
        rungs: reviewed.value.scale.rungs.map((r, idx) => (idx === 0 ? { ...r, priceTicks: "99999" } : r)),
      },
    ).ok,
    false,
    "mismatched rung price rejected before wallet opens",
  );

  const signed = reviewed.value.transactions.map((t) => signWire(t.wireBase64));
  const relayed = await submitOrder({ ticket: reviewed.value.ticket, signed }, deps);
  assert.equal(relayed.ok, true);
  assert.equal(relayed.value.settled, true);
  assert.equal(relayed.value.results.length, 1);
  assert.equal(calls.sent.length, 1);
});

test("multi-tx legacy Flight scale ladder (14 rungs -> 8 + 6) packs, verifies every chunk, and relays sequentially", async () => {
  const { deps, calls } = makeDeps(FLIGHT_ENV);
  const reviewed = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "gtc", shape: "ascending", orders: rungsOf(14, 14_950, -50) },
    deps,
  );
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.value.transactions.length, 2, "14 legacy Flight rungs split into 2 transactions");
  assert.equal(reviewed.value.transactions[0].rungs + reviewed.value.transactions[1].rungs, 14);

  const signed = reviewed.value.transactions.map((t) => signWire(t.wireBase64));
  /* Tampering with the second transaction is refused before anything is sent. */
  const bad = await submitOrder({ ticket: reviewed.value.ticket, signed: [signed[0], signed[0]] }, deps);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "SIGNED_MISMATCH");
  assert.equal(calls.sent.length, 0);

  const relayed = await submitOrder({ ticket: reviewed.value.ticket, signed }, deps);
  assert.equal(relayed.ok, true);
  assert.equal(relayed.value.settled, true);
  assert.equal(relayed.value.results.length, 2);
  assert.equal(calls.sent.length, 2);
});

test("CU halving automatically splits chunks when RPC hits ComputationalBudgetExceeded, and cumulative margin check stops over-leveraged multi-tx ladders", async () => {
  const { deps: cuDeps } = makeDeps(OPEN_ENV, { maxIxPerTx: 4 });
  const split = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "gtc", shape: "flat", format: "v1", orders: rungsOf(10, 14_950, -50) },
    cuDeps,
  );
  assert.equal(split.ok, true);
  assert.ok(split.value.transactions.length >= 3, "halved chunks fit under 4 ix CU cap");
  assert.equal(split.value.transactions.reduce((acc, t) => acc + t.rungs, 0), 10);

  const { deps: marginDeps } = makeDeps(OPEN_ENV, { maxIxPerTx: 8, failCombined: true });
  const refused = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "gtc", shape: "flat", format: "v1", orders: rungsOf(12, 14_950, -50) },
    marginDeps,
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "MARGIN_SHORT", "cumulative simulation catches insufficient margin before signing");
});

test("reduce-only scale stands under emergency stop, and multi-tx relay halts remaining chunks on failure", async () => {
  const { deps } = makeDeps(STOPPED_ENV, { trader: { ...FACTS, position: { lots: 200n, conditionalIndexes: [] } } });
  const openBlocked = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "gtc", shape: "flat", orders: rungsOf(3) },
    deps,
  );
  assert.equal(openBlocked.ok, false);
  assert.equal(openBlocked.code, "ORDERS_CLOSED");

  const reduceOk = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "post_only", reduceOnly: true, shape: "flat", orders: rungsOf(3, 15_200, 100) },
    deps,
  );
  assert.equal(reduceOk.ok, true);
  assert.equal(reduceOk.value.reduceOnly, true);

  /* 3-chunk relay where chunk 2 fails on-chain -> chunk 3 is marked NOT_SENT and never broadcast. */
  const { deps: partialDeps, calls } = makeDeps(OPEN_ENV, { maxIxPerTx: 4, failLandAt: 1 });
  const three = await reviewOrder(
    { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "gtc", shape: "flat", format: "v1", orders: rungsOf(10, 14_950, -50) },
    partialDeps,
  );
  assert.equal(three.ok, true);
  assert.equal(three.value.transactions.length, 3);
  const signed = three.value.transactions.map((t) => signWire(t.wireBase64));
  const relayed = await submitOrder({ ticket: three.value.ticket, signed }, partialDeps);
  assert.equal(relayed.ok, true);
  assert.equal(relayed.value.settled, false);
  assert.deepEqual(
    relayed.value.results.map((r) => r.state),
    ["LANDED", "FAILED", "NOT_SENT"],
  );
  assert.equal(calls.sent.length, 2, "chunk 3 was never sent after chunk 2 failed");
});

test("browser wire verifier blocks malicious chunk-0 token/Phoenix drain, cancelExisting/slide tampering, and fee drain (C2)", () => {
  const validPacket = stepData({ ix: "postOnly", packet: postOnlyPacket(Side.Bid, 10n, 14_900n, false) });
  const validPacket2 = stepData({ ix: "postOnly", packet: postOnlyPacket(Side.Bid, 10n, 14_800n, false) });
  const makeOrderIx = (data) => ({
    programAddress: PHOENIX_PROGRAM,
    accounts: [
      { address: PHOENIX_PROGRAM, role: 0 },
      { address: PHOENIX_LOG_AUTHORITY, role: 0 },
      { address: PHOENIX_GLOBAL_CONFIG, role: 0 },
      { address: OWNER_ADDRESS, role: 3 },
      { address: traderAccountOf(OWNER_ADDRESS), role: 1 },
      { address: BOOK, role: 1 },
      { address: SPLINE, role: 0 },
    ],
    data,
  });
  const baseRungs = [
    { priceTicks: "14900", sizeLots: "10" },
    { priceTicks: "14800", sizeLots: "10" },
  ];
  const okWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [makeOrderIx(validPacket), makeOrderIx(validPacket2)],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 10_000n },
  });
  assert.deepEqual(
    verifyScaleWires([okWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 0n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }),
    { ok: true },
  );

  /* 1. Malicious TOKEN_PROGRAM transfer injected on chunk 0 even when depositMicro > 0n -> REJECTED. */
  const drainWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [
      { programAddress: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", accounts: [{ address: OWNER_ADDRESS, role: 3 }], data: Uint8Array.from([3, 1, 0, 0, 0, 0, 0, 0, 0]) },
      makeOrderIx(validPacket),
      makeOrderIx(validPacket2),
    ],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 10_000n },
  });
  assert.equal(
    verifyScaleWires([drainWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 1_000_000n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }).ok,
    false,
    "top-level TOKEN_PROGRAM instruction rejected even with deposit",
  );

  /* 2. Malicious non-DepositFunds Phoenix ix (WithdrawFunds tag) on chunk 0 -> REJECTED. */
  const withdrawTag = Uint8Array.from([0xf1, 0x24, 0x1d, 0x6f, 0xd0, 0x1f, 0x68, 0xd9, 1, 0, 0, 0, 0, 0, 0, 0]);
  const withdrawWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [makeOrderIx(withdrawTag), makeOrderIx(validPacket), makeOrderIx(validPacket2)],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 10_000n },
  });
  assert.equal(
    verifyScaleWires([withdrawWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 1_000_000n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }).ok,
    false,
    "WithdrawFunds disguised in chunk 0 rejected",
  );

  /* 3. Tampered cancelExisting=1 or slide=1 byte on PostOnly -> REJECTED. */
  const cancelExistingPacket = Uint8Array.from(validPacket);
  cancelExistingPacket[45] = 1;
  const cancelWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [makeOrderIx(cancelExistingPacket), makeOrderIx(validPacket2)],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 10_000n },
  });
  assert.equal(
    verifyScaleWires([cancelWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 0n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }).ok,
    false,
    "cancelExisting=true rejected",
  );

  const slidePacket = Uint8Array.from(validPacket);
  slidePacket[42] = 1;
  const slideWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [makeOrderIx(slidePacket), makeOrderIx(validPacket2)],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 10_000n },
  });
  assert.equal(
    verifyScaleWires([slideWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 0n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }).ok,
    false,
    "slide=true rejected",
  );

  /* 4. Excessive v1 priorityFeeLamports (> 5_000_000n) -> REJECTED. */
  const feeDrainWire = buildV1Wire({
    owner: OWNER_ADDRESS,
    instructions: [makeOrderIx(validPacket), makeOrderIx(validPacket2)],
    blockhash: BLOCKHASH,
    lastValidBlockHeight: 100,
    limits: { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 1_000_000, priorityFeeLamports: 50_000_000n },
  });
  assert.equal(
    verifyScaleWires([feeDrainWire], { owner: OWNER_ADDRESS, payer: OWNER_ADDRESS, side: "long", tif: "post_only", reduceOnly: false, depositMicro: 0n, orderbook: BOOK, spline: SPLINE, builder: null, rungs: baseRungs }).ok,
    false,
    "priority fee above cap rejected",
  );
});

test("scale helpers reject counts above MAX_SCALE_RUNGS and legacy blockhash refresh preserves simulated CU limits", async () => {
  /* ENG-MIN-3: huge user-typed rung count must return cleanly without hanging. */
  assert.deepEqual(scaleWeights(MAX_SCALE_RUNGS + 1, "flat"), []);
  assert.equal(scalePriceTicks(10_000n, 900_000n, 500_000), null);
  assert.equal(scaleTotalLotsForNotional(500_000_000n, 10_000n, 900_000n, 500_000, "flat", UNITS), null);

  /* ENG-MAJ-1: legacy multi-tx scale blockhash refresh must preserve simulated CU (not drop to 400_000). */
  const realNow = Date.now;
  let fakeClock = 1_700_000_000_000;
  let bhCalls = 0;
  const freshBh = bs58.encode(Buffer.alloc(32, 0x77));
  Date.now = () => fakeClock;
  try {
    const { deps } = makeDeps(FLIGHT_ENV);
    const conn = deps.connections[0];
    const origGetBh = conn.getLatestBlockhash.bind(conn);
    conn.getLatestBlockhash = async (...args) => {
      bhCalls += 1;
      if (bhCalls === 1) return origGetBh(...args);
      return { blockhash: freshBh, lastValidBlockHeight: 1_180 };
    };
    const origRpc = conn._rpcRequest.bind(conn);
    conn._rpcRequest = async (method, args) => {
      fakeClock += 3_000;
      const res = await origRpc(method, args);
      if (!res.result?.value?.returnData && res.result?.value?.err === null) {
        return { result: { value: { ...res.result.value, unitsConsumed: 750_000 } } };
      }
      return res;
    };
    const reviewed = await reviewOrder(
      { kind: "scale", owner: OWNER_ADDRESS, symbol: "SOL", side: "long", tif: "post_only", shape: "flat", format: "legacy", orders: rungsOf(12) },
      deps,
    );
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    assert.equal(bhCalls, 2, "triggered blockhash refresh after >5s packing");
    assert.equal(reviewed.value.transactions.length, 2);
    for (const txInfo of reviewed.value.transactions) {
      const tx = Transaction.from(Buffer.from(txInfo.wireBase64, "base64"));
      assert.equal(tx.recentBlockhash, freshBh, "rebuilt with refreshed blockhash");
      const cuIx = tx.instructions.find((ix) => ix.programId.toBase58() === "ComputeBudget111111111111111111111111111111" && ix.data[0] === 2);
      assert.ok(cuIx, "SetComputeUnitLimit present");
      const cuLimit = cuIx.data.readUInt32LE(1);
      assert.ok(cuLimit > 900_000, `expected simulated CU limit >900k preserved after blockhash refresh, got ${cuLimit}`);
    }
  } finally {
    Date.now = realNow;
  }
});
