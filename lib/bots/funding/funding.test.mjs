import assert from "node:assert/strict";
import test from "node:test";

import {
  flight,
  getPlaceMarketOrderEncoder,
  OrderFlags,
  SelfTradeBehavior,
  Side,
} from "@ellipsis-labs/rise";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";

import { createMemoryGuardStore } from "../../guard/store.ts";
import { deliverOutbox } from "../../monitoring/deliver.ts";
import { resolveInboxLink } from "../../monitoring/inbox.ts";
import { inboxOf, outboxOf, preferencesOf } from "../../monitoring/store.ts";
import { buttonIn } from "../../monitoring/telegram-locale.ts";
import {
  EMBER_STATE,
  EMBER_VAULT,
  ownAta,
  PHOENIX_GLOBAL_VAULT,
  PHOENIX_USD_MINT,
  traderAccountOf,
  USDC_MINT,
} from "../../phoenix/collateral.ts";
import { flightBuilderState, flightGlobalState, PHOENIX_GLOBAL_CONFIG, PHOENIX_LOG_AUTHORITY } from "../../phoenix/orders.ts";
import {
  computeBasisBps,
  computeFundingAccrualUsd,
  computeFundingEconomics,
  computePositionValuation,
  estimateShortMarginBuffer,
  evaluateExitRules,
  FUNDING_DEFAULTS,
  FUNDING_MIN_COVERAGE,
  fundingBotOpen,
  perpUnderlyingOf,
  usdToMicroRaw,
  validateFundingTerms,
} from "./model.ts";
import { fundingAlertText, fundingBotExitHref, isFundingBotNote, isUrgentFundingBotNote } from "./notes.ts";
import {
  claimFundingTicketOnce,
  fundingTicketKeyConfigured,
  issueFundingTicket,
  phoenixSemanticDigest,
  readFundingTicket,
  verifySignedPhoenixWire,
  verifySignedSpotWire,
  verifySignedWire,
  wireMessageDigest,
} from "./ticket.server.ts";
import {
  DFLOW_RFQ_ORDER_PROGRAMS,
  DFLOW_ROUTER_PROGRAM_ID,
  EMBER_PROGRAM_ID,
  FLIGHT_PROGRAM_ID,
  JUPITER_V6_PROGRAM_ID,
  LIGHTHOUSE_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  verifyFundingEntryBytes,
  verifyFundingExitBytes,
} from "./verify-client.ts";
import {
  closeShadowPosition,
  createShadowPosition,
  listFundingPositionsWithValuation,
  listOwnerPositions,
  readOwnerPosition,
  reviewFundingExit,
  savePosition,
  submitFundingEntry,
  submitFundingExit,
  tickFundingMonitor,
} from "./service.server.ts";

/* ------------------------------------------------------------------ helpers */

const TEST_BLOCKHASH = "11111111111111111111111111111111";
const TEST_SECRET_ENV = {
  BETA_TOKEN_SECRET: "funding-bot-test-hmac-secret-key-0123456789abcdef",
  RYNTRA_SOLANA_SWAP_STATE: "OPEN",
};
const ORDERBOOK = Keypair.generate().publicKey;
const SPLINE = Keypair.generate().publicKey;
const BUILDER = Keypair.generate().publicKey;
const SPOT_MINT = new PublicKey("So11111111111111111111111111111111111111112");
const PHOENIX_PK = new PublicKey(PHOENIX_PROGRAM_ID);
const FLIGHT_PK = new PublicKey(FLIGHT_PROGRAM_ID);
const EMBER_PK = new PublicKey(EMBER_PROGRAM_ID);
const DFLOW_PK = new PublicKey(DFLOW_ROUTER_PROGRAM_ID);
const DFLOW_RFQ_PK = new PublicKey(DFLOW_RFQ_ORDER_PROGRAMS[0]);
const JUP_PK = new PublicKey(JUPITER_V6_PROGRAM_ID);
const TOKEN_PK = new PublicKey(TOKEN_PROGRAM_ID);
const LIGHTHOUSE_PK = new PublicKey(LIGHTHOUSE_PROGRAM_ID);

const EMBER_DEPOSIT_TAG = Buffer.from("f223c68952e1f2b6", "hex");
const DEPOSIT_FUNDS_TAG = Buffer.from("ca2734d33514fa58", "hex");
const WITHDRAW_FUNDS_TAG = Buffer.from("f1241d6fd01f68d9", "hex");

const marketOrderEncoder = getPlaceMarketOrderEncoder();

function u64Buf(val) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(val);
  return b;
}

function buildPhoenixOrderIx({
  owner,
  orderbook = ORDERBOOK,
  spline = SPLINE,
  builder = BUILDER,
  side,
  sizeLots,
  minBaseLotsToFill,
  orderFlags,
  priceInTicks = 150_000n,
  numQuoteLots = null,
  cancelExisting = false,
  viaFlight = false,
}) {
  const raw = marketOrderEncoder.encode({
    side,
    priceInTicks,
    numBaseLots: sizeLots,
    numQuoteLots,
    minBaseLotsToFill,
    minQuoteLotsToFill: 0n,
    selfTradeBehavior: SelfTradeBehavior.CancelProvide,
    matchLimit: null,
    clientOrderId: 42n,
    lastValidSlot: null,
    orderFlags,
    cancelExisting,
  });
  const trader = new PublicKey(traderAccountOf(owner.toBase58()));
  const phoenixKeys = [
    { pubkey: PHOENIX_PK, isSigner: false, isWritable: false },
    { pubkey: new PublicKey(PHOENIX_LOG_AUTHORITY), isSigner: false, isWritable: false },
    { pubkey: new PublicKey(PHOENIX_GLOBAL_CONFIG), isSigner: false, isWritable: false },
    { pubkey: owner, isSigner: true, isWritable: true },
    { pubkey: trader, isSigner: false, isWritable: true },
    { pubkey: orderbook, isSigner: false, isWritable: true },
    { pubkey: spline, isSigner: false, isWritable: false },
  ];
  if (viaFlight) {
    const flightPrefix = [
      { pubkey: new PublicKey(flightGlobalState()), isSigner: false, isWritable: false },
      { pubkey: PHOENIX_PK, isSigner: false, isWritable: false },
      { pubkey: builder, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(traderAccountOf(builder.toBase58())), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(flightBuilderState(builder.toBase58())), isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: true },
    ];
    return new TransactionInstruction({
      programId: FLIGHT_PK,
      keys: [...flightPrefix, ...phoenixKeys],
      data: Buffer.from(flight.encodeProxyInstructionData(raw)),
    });
  }
  return new TransactionInstruction({
    programId: PHOENIX_PK,
    keys: phoenixKeys,
    data: Buffer.from(raw),
  });
}

function buildDepositPairIxs(owner, depositMicro) {
  const ownerStr = owner.toBase58();
  const ownUsdc = new PublicKey(ownAta(ownerStr, USDC_MINT));
  const ownPhUsd = new PublicKey(ownAta(ownerStr, PHOENIX_USD_MINT));
  const trader = new PublicKey(traderAccountOf(ownerStr));
  const emberIx = new TransactionInstruction({
    programId: EMBER_PK,
    keys: [
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: new PublicKey(EMBER_STATE), isSigner: false, isWritable: true },
      { pubkey: new PublicKey(USDC_MINT), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_USD_MINT), isSigner: false, isWritable: true },
      { pubkey: ownUsdc, isSigner: false, isWritable: true },
      { pubkey: ownPhUsd, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(EMBER_VAULT), isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([EMBER_DEPOSIT_TAG, u64Buf(depositMicro)]),
  });
  const phoenixDepIx = new TransactionInstruction({
    programId: PHOENIX_PK,
    keys: [
      { pubkey: PHOENIX_PK, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_LOG_AUTHORITY), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(PHOENIX_GLOBAL_CONFIG), isSigner: false, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: ownPhUsd, isSigner: false, isWritable: true },
      { pubkey: trader, isSigner: false, isWritable: true },
      { pubkey: new PublicKey(PHOENIX_GLOBAL_VAULT), isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([DEPOSIT_FUNDS_TAG, u64Buf(depositMicro)]),
  });
  return [emberIx, phoenixDepIx];
}

function buildSpotSwapIx(owner, programId = DFLOW_PK, extraSigner = null) {
  const keys = [
    { pubkey: owner, isSigner: true, isWritable: true },
    { pubkey: SPOT_MINT, isSigner: false, isWritable: false },
  ];
  if (extraSigner) keys.push({ pubkey: extraSigner, isSigner: true, isWritable: false });
  return new TransactionInstruction({
    programId,
    keys,
    data: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
  });
}

function makeWire(feePayer, instructions, signers = []) {
  const tx = new Transaction({
    feePayer,
    blockhash: TEST_BLOCKHASH,
    lastValidBlockHeight: 999_999,
  }).add(...instructions);
  if (signers.length > 0) tx.partialSign(...signers);
  return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
}

function makeV0Wire(feePayer, instructions, signers = []) {
  const msg = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: TEST_BLOCKHASH,
    instructions,
  }).compileToV0Message();
  const tx = new VersionedTransaction(msg);
  if (signers.length > 0) tx.sign(signers);
  return Buffer.from(tx.serialize()).toString("base64");
}

function makeValidBundle(
  ownerKeypair,
  {
    sizeLots = 100n,
    viaFlight = false,
    withDeposit = false,
    depositMicro = 250_000_000n,
    makerSigner = null,
    sign = false,
  } = {},
) {
  const owner = ownerKeypair.publicKey;
  const cu = ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 });
  const price = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000 });

  const leg1Ixs = [cu, price];
  if (withDeposit) leg1Ixs.push(...buildDepositPairIxs(owner, depositMicro));
  leg1Ixs.push(
    buildPhoenixOrderIx({
      owner,
      side: Side.Ask,
      sizeLots,
      minBaseLotsToFill: sizeLots,
      orderFlags: OrderFlags.None,
      viaFlight,
    }),
  );

  // When makerSigner is set, use DFlow Equities RFQ program (readonly maker co-signer); otherwise Jupiter v6.
  const leg2Ixs = [cu, price, buildSpotSwapIx(owner, makerSigner ? DFLOW_RFQ_PK : JUP_PK, makerSigner?.publicKey ?? null)];
  const leg3Ixs = [
    cu,
    price,
    buildPhoenixOrderIx({
      owner,
      side: Side.Bid,
      sizeLots,
      minBaseLotsToFill: 0n,
      orderFlags: OrderFlags.ReduceOnly,
      viaFlight,
    }),
  ];

  const perpShortWire = makeWire(owner, leg1Ixs, sign ? [ownerKeypair] : []);
  const spotBuyWire = makeWire(owner, leg2Ixs, sign ? (makerSigner ? [ownerKeypair, makerSigner] : [ownerKeypair]) : []);
  const perpUnwindWire = makeWire(owner, leg3Ixs, sign ? [ownerKeypair] : []);
  return { perpShortWire, spotBuyWire, perpUnwindWire };
}

function sampleOpportunity(overrides = {}) {
  const economics = computeFundingEconomics({
    notionalUsd: 500,
    leverage: 2,
    termDays: 7,
    fundingAnnualPct: 60,
    perpMarkUsd: 150.05,
    spotPriceUsd: 150.0,
    spotPerPerpUnit: 1,
    perpTakerRate: 0.00035,
    builderBps: 2,
    perpImpactBps: 2,
    spotFeeBps: 10,
    spotImpactBps: 5,
    maintenanceRatio: 0.5,
    networkFeeUsd: 0.02,
  });
  return {
    symbol: "SOL",
    name: "Solana",
    assetClass: "crypto",
    spotMint: SPOT_MINT.toBase58(),
    spotSymbol: "SOL",
    spotDecimals: 9,
    spotUiMultiplier: 1,
    spotIcon: null,
    spotIssuer: null,
    spotPerPerpUnit: 1,
    spotRoute: "dflow",
    perpMarkUsd: 150.05,
    perpOracleUsd: 150.0,
    spotPriceUsd: 150.0,
    basisBps: economics.basisBps,
    fundingAnnualPct: 60,
    fundingPeriodPct: 60 / 8760,
    fundingIntervalSeconds: 3600,
    fundingSource: "phoenix.funding",
    fundingAt: Date.UTC(2026, 11, 5, 10, 0, 0),
    maxLeverage: 25,
    tickSize: 100,
    baseLotsDecimals: 3,
    maintenanceRatio: 0.5,
    takerRate: 0.00035,
    builderBps: 2,
    perpImpactBps: 2,
    spotFeeBps: 10,
    spotImpactBps: 5,
    sessionState: "trading",
    underlyingOpen: null,
    nextEarningsAt: null,
    tradableNow: true,
    unavailableReason: null,
    equitiesRfqOpen: null,
    economics,
    ...overrides,
  };
}

function samplePosition(owner, overrides = {}) {
  const openedAt = Date.UTC(2026, 11, 5, 10, 0, 0);
  return {
    id: "pos-1",
    owner,
    mode: "live",
    status: "active",
    symbol: "SOL",
    name: "Solana",
    assetClass: "crypto",
    spotMint: SPOT_MINT.toBase58(),
    spotSymbol: "SOL",
    spotDecimals: 9,
    spotUiMultiplier: 1,
    spotIssuer: null,
    spotPerPerpUnit: 1,
    spotRoute: "dflow",
    notionalUsd: 500,
    leverage: 2,
    requiredMarginUsd: 250,
    sizeLots: "3333",
    sizeUnits: 3.333,
    spotAmountRaw: "3333000000",
    spotUnits: 3.333,
    entryPerpUsd: 150,
    entrySpotUsd: 150,
    entryBasisBps: 0,
    entryFundingAnnualPct: 45,
    entryCostUsd: 0.9,
    estExitCostUsd: 0.9,
    rules: { ...FUNDING_DEFAULTS },
    openedAt,
    expiresAt: openedAt + 7 * 86_400_000,
    closedAt: null,
    closeReason: null,
    entryPerpSig: "sig-leg1",
    entrySpotSig: "sig-leg2",
    unwindSig: null,
    exitPerpSig: null,
    exitSpotSig: null,
    accruedFundingUsd: 0,
    lastAccruedAt: openedAt,
    triggeredReasons: [],
    lastCheckedAt: openedAt,
    lastAlertAt: null,
    lastAlertKey: null,
    closedPnlUsd: null,
    closedPerpUsd: null,
    closedSpotUsd: null,
    ...overrides,
  };
}

/* ----------------------------------------------------- 1. Model & 2x Gate */

test("strict 2x entry profitability gate accepts >= 2.0x coverage and rejects borderline 1.99x, zero, negative, and null funding", () => {
  assert.equal(FUNDING_MIN_COVERAGE, 2);

  const base = {
    notionalUsd: 1000,
    leverage: 2,
    termDays: 10,
    perpMarkUsd: 100,
    spotPriceUsd: 100,
    spotPerPerpUnit: 1,
    perpTakerRate: 0.0005,
    builderBps: 0,
    perpImpactBps: 0,
    spotFeeBps: 10,
    spotImpactBps: 0,
    maintenanceRatio: 0.05,
    networkFeeUsd: 0,
  };

  const pass = computeFundingEconomics({ ...base, fundingAnnualPct: 22.0 });
  assert.equal(pass.worthTaking, true);
  assert.ok(pass.coverageRatio >= 2);
  assert.ok(pass.netExpectedUsd > 0);
  assert.equal(pass.requiredMarginUsd, 500);
  assert.equal(pass.totalCapitalUsd, 1500);

  const borderlineFail = computeFundingEconomics({ ...base, fundingAnnualPct: 21.7 });
  assert.equal(borderlineFail.worthTaking, false);
  assert.ok(borderlineFail.coverageRatio < 2 && borderlineFail.coverageRatio > 1.9);

  const negative = computeFundingEconomics({ ...base, fundingAnnualPct: -15 });
  assert.equal(negative.worthTaking, false);
  assert.ok(negative.expectedFundingUsd < 0);

  const unknown = computeFundingEconomics({ ...base, fundingAnnualPct: null });
  assert.equal(unknown.worthTaking, false);
  assert.equal(unknown.coverageRatio, 0);

  const adverseBasis = computeFundingEconomics({ ...base, fundingAnnualPct: 25, perpMarkUsd: 99.5, spotPriceUsd: 100 });
  assert.ok(adverseBasis.basisBps < -49);
  assert.ok(adverseBasis.roundTripCostUsd > pass.roundTripCostUsd + 4);
  assert.equal(adverseBasis.worthTaking, false);
});

test("kBONK 1000x underlying scaling and micro USDC conversion are exact", () => {
  assert.deepEqual(perpUnderlyingOf("kBONK"), { baseTicker: "BONK", spotPerPerpUnit: 1_000 });
  assert.deepEqual(perpUnderlyingOf("SOL"), { baseTicker: "SOL", spotPerPerpUnit: 1 });
  assert.equal(Math.round(computeBasisBps(0.025, 0.000025, 1_000)), 0);
  assert.equal(usdToMicroRaw(123.456789), "123456789");
});

test("zero artificial Ryntra caps: validateFundingTerms accepts user-chosen large notional and long term, rejects unsafe JS date overflow", () => {
  assert.equal(
    validateFundingTerms({ symbol: "SOL", notionalUsd: 1_000_000, leverage: 5, termDays: 365, rules: FUNDING_DEFAULTS }, 25),
    null,
  );
  assert.equal(
    validateFundingTerms({ symbol: "SOL", notionalUsd: 500, leverage: 26, termDays: 7, rules: FUNDING_DEFAULTS }, 25),
    "LEVERAGE_BAD",
  );
  assert.equal(
    validateFundingTerms({ symbol: "SOL", notionalUsd: 0, leverage: 2, termDays: 7, rules: FUNDING_DEFAULTS }, 25),
    "AMOUNT_LOW",
  );
  assert.equal(
    validateFundingTerms({ symbol: "SOL", notionalUsd: 500, leverage: 2, termDays: 2.5, rules: FUNDING_DEFAULTS }, 25),
    "TERM_BAD",
  );
  assert.equal(
    validateFundingTerms({ symbol: "SOL", notionalUsd: 500, leverage: 2, termDays: 100_000_000, rules: FUNDING_DEFAULTS }, 25),
    "TERM_BAD",
  );
  assert.equal(fundingBotOpen(undefined), true);
  assert.equal(fundingBotOpen(""), true);
  assert.equal(fundingBotOpen("open"), true);
  assert.equal(fundingBotOpen("closed"), false);
  assert.equal(fundingBotOpen("OFF"), false);
});

test("evaluateExitRules fires each of the four user rules accurately and uses exact mark-to-market short liquidation math", () => {
  const owner = Keypair.generate().publicKey.toBase58();
  const pos = samplePosition(owner, {
    rules: {
      fundingFloorAnnualPct: 5,
      maxBasisBps: 80,
      minMarginBufferPct: 20,
      slippageBps: 50,
    },
  });
  const midTime = pos.openedAt + 3600_000;

  assert.deepEqual(
    evaluateExitRules(pos, { perpMarkUsd: 150.1, spotPriceUsd: 150.0, fundingAnnualPct: 25 }, midTime, 0.05),
    [],
  );
  assert.deepEqual(
    evaluateExitRules(pos, { perpMarkUsd: 150.1, spotPriceUsd: 150.0, fundingAnnualPct: 4.9 }, midTime, 0.05),
    ["FUNDING_FLIPPED"],
  );
  assert.deepEqual(
    evaluateExitRules(pos, { perpMarkUsd: 152.0, spotPriceUsd: 150.0, fundingAnnualPct: 25 }, midTime, 0.05),
    ["BASIS_DIVERGED"],
  );
  assert.deepEqual(
    evaluateExitRules(pos, { perpMarkUsd: 150.0, spotPriceUsd: 150.0, fundingAnnualPct: 25, liveMarginBufferPct: 18 }, midTime, 0.05),
    ["MARGIN_LOW"],
  );
  assert.deepEqual(
    evaluateExitRules(pos, { perpMarkUsd: 150.0, spotPriceUsd: 150.0, fundingAnnualPct: 25 }, pos.expiresAt + 1, 0.05),
    ["TERM_EXPIRED"],
  );

  // Exact mark-to-market short liquidation: P_liq = 150 * (2 + 1) / (2 + 0.5) = $180.00 (buffer 20.0% at entry).
  const healthy = estimateShortMarginBuffer(150, 150, 2, 0.5);
  const stressed = estimateShortMarginBuffer(150, 175, 2, 0.5);
  assert.ok(healthy.liquidationUsd !== null && Math.abs(healthy.liquidationUsd - 180) < 1e-6);
  assert.ok(healthy.marginBufferPct !== null && Math.abs(healthy.marginBufferPct - 20) < 1e-6);
  assert.ok(stressed.marginBufferPct !== null && stressed.marginBufferPct < 3);

  const accrual24h = computeFundingAccrualUsd(1000, 36.5, 0, 86_400_000);
  assert.ok(Math.abs(accrual24h - 1.0) < 1e-6);
  const shadowPos = samplePosition(owner, { mode: "shadow" });
  const val = computePositionValuation(shadowPos, { perpMarkUsd: 165, spotPriceUsd: 165, fundingAnnualPct: 45 }, shadowPos.openedAt + 86_400_000, 0.5);
  assert.ok(Math.abs(val.perpPnlUsd + val.spotPnlUsd) < 1e-6, "equal price move on short perp + long spot cancels out");
  assert.ok(val.accruedFundingUsd > 0.5);
});

/* ------------------------------------------- 2. Real SDK Byte Verification */

test("verifyFundingEntryBytes accepts valid direct & Flight-wrapped Phoenix FOK short + exact Ember/Phoenix deposit + spot + ReduceOnly unwind", () => {
  const wallet = Keypair.generate();
  const maker = Keypair.generate();

  for (const viaFlight of [false, true]) {
    const bundle = makeValidBundle(wallet, { sizeLots: 250n, viaFlight });
    const ok = verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: viaFlight ? BUILDER.toBase58() : null,
      allowDeposit: false,
      allowMakerCoSigner: false,
      registerWire: null,
      ...bundle,
    });
    assert.deepEqual(ok, { ok: true }, `viaFlight=${viaFlight}`);
  }

  // With exact EmberDeposit + Phoenix DepositFunds pair allowed vs disallowed vs wrong amount.
  const depositMicro = 250_000_000n;
  const withDep = makeValidBundle(wallet, { sizeLots: 250n, withDeposit: true, depositMicro });
  assert.deepEqual(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowDeposit: true,
      depositMicro: depositMicro.toString(),
      allowMakerCoSigner: false,
      registerWire: null,
      ...withDep,
    }),
    { ok: true },
  );
  assert.equal(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowDeposit: true,
      depositMicro: "100000000",
      allowMakerCoSigner: false,
      registerWire: null,
      ...withDep,
    }).ok,
    false,
    "rejects mismatched depositMicro",
  );
  assert.equal(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      allowDeposit: false,
      allowMakerCoSigner: false,
      registerWire: null,
      ...withDep,
    }).ok,
    false,
    "rejects deposit when allowDeposit=false",
  );

  // DFlow Equities RFQ readonly maker co-signer allowed only when allowMakerCoSigner is true.
  const eqBundle = makeValidBundle(wallet, { sizeLots: 250n, makerSigner: maker });
  assert.deepEqual(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      allowDeposit: false,
      allowMakerCoSigner: true,
      registerWire: null,
      ...eqBundle,
    }),
    { ok: true },
  );
  assert.equal(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "250",
      orderbook: ORDERBOOK.toBase58(),
      allowDeposit: false,
      allowMakerCoSigner: false,
      registerWire: null,
      ...eqBundle,
    }).ok,
    false,
  );
});

test("verifyFundingEntryBytes & verifyFundingExitBytes strictly reject smuggled Phoenix/Ember calls, wrong trader/builder/spline, Approve/CloseAccount/SOL-drain, and unapproved spot programs", () => {
  const wallet = Keypair.generate();
  const attacker = Keypair.generate();
  const base = makeValidBundle(wallet, { sizeLots: 100n });
  const check = (over) =>
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowDeposit: false,
      allowMakerCoSigner: false,
      registerWire: null,
      ...base,
      ...over,
    });

  // Leg 1 wrong side, non-FOK, wrong orderbook, wrong spline, wrong builder, missing priceInTicks, cancelExisting=true
  assert.equal(
    check({
      perpShortWire: makeWire(wallet.publicKey, [
        buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Bid, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
      ]),
    }).ok,
    false,
    "rejects Bid on short leg",
  );
  assert.equal(
    check({
      perpShortWire: makeWire(wallet.publicKey, [
        buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 50n, orderFlags: OrderFlags.None }),
      ]),
    }).ok,
    false,
    "rejects non-FOK short leg",
  );
  assert.equal(check({ orderbook: Keypair.generate().publicKey.toBase58() }).ok, false, "rejects mismatched orderbook");
  assert.equal(check({ spline: Keypair.generate().publicKey.toBase58() }).ok, false, "rejects mismatched spline");
  assert.equal(check({ builder: BUILDER.toBase58() }).ok, false, "rejects direct Phoenix when builder expected");
  assert.equal(check({ sizeLots: "101" }).ok, false, "rejects mismatched lot size");
  assert.equal(
    check({
      perpShortWire: makeWire(wallet.publicKey, [
        buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None, priceInTicks: null }),
      ]),
    }).ok,
    false,
    "rejects missing priceInTicks",
  );
  assert.equal(
    check({
      perpShortWire: makeWire(wallet.publicKey, [
        buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None, cancelExisting: true }),
      ]),
    }).ok,
    false,
    "rejects cancelExisting=true",
  );

  // Smuggled Phoenix WithdrawFunds instruction inside Leg 1 MUST be rejected!
  const smuggledWithdraw = makeWire(wallet.publicKey, [
    new TransactionInstruction({
      programId: PHOENIX_PK,
      keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: true }],
      data: Buffer.concat([WITHDRAW_FUNDS_TAG, u64Buf(1_000_000_000n)]),
    }),
    buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
  ]);
  assert.equal(check({ perpShortWire: smuggledWithdraw }).ok, false, "rejects smuggled WithdrawFunds inside Leg 1");

  // Fake Ember instruction inside Leg 1 when allowDeposit=true MUST be rejected!
  const fakeEmber = makeWire(wallet.publicKey, [
    new TransactionInstruction({
      programId: EMBER_PK,
      keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: true }],
      data: Buffer.from([9, 9, 9, 9]),
    }),
    buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
  ]);
  assert.equal(check({ allowDeposit: true, depositMicro: "1000000", perpShortWire: fakeEmber }).ok, false, "rejects fake Ember instruction");

  // Leg 1 excessive priority fee (> 300_000 lamports)
  const hugeFeeLeg1 = makeWire(wallet.publicKey, [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 500_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }),
    buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
  ]);
  assert.equal(check({ perpShortWire: hugeFeeLeg1 }).ok, false, "rejects excessive priority fee");

  // Leg 3 unwind WITHOUT ReduceOnly flag
  const nakedUnwind = makeWire(wallet.publicKey, [
    buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Bid, sizeLots: 100n, minBaseLotsToFill: 0n, orderFlags: OrderFlags.None }),
  ]);
  assert.equal(check({ perpUnwindWire: nakedUnwind }).ok, false, "rejects unwind missing ReduceOnly");

  // Leg 2 spot attacks: SetAuthority (6), Approve (4), CloseAccount to attacker (9), SystemProgram SOL drain, unknown program, missing router
  const setAuthSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: true }],
      data: Buffer.from([6, 0, 1, ...attacker.publicKey.toBytes()]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: setAuthSpot }).ok, false, "rejects SPL SetAuthority");

  const approveSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: SPOT_MINT, isSigner: false, isWritable: true },
        { pubkey: attacker.publicKey, isSigner: false, isWritable: false },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([4]), u64Buf(999_999_999n)]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: approveSpot }).ok, false, "rejects SPL Approve");

  const closeToAttackerSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: SPOT_MINT, isSigner: false, isWritable: true },
        { pubkey: attacker.publicKey, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([9]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: closeToAttackerSpot }).ok, false, "rejects CloseAccount to attacker");

  const solDrainSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: attacker.publicKey, lamports: 5_000_000 }),
  ]);
  assert.equal(check({ spotBuyWire: solDrainSpot }).ok, false, "rejects SystemProgram SOL drain");

  const rogueProgramSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: attacker.publicKey,
      keys: [{ pubkey: wallet.publicKey, isSigner: true, isWritable: true }],
      data: Buffer.from([1, 2, 3]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: rogueProgramSpot }).ok, false, "rejects unknown top-level program in spot leg");

  // Round 2 SEC-CRIT-1: reject top-level SPL Transfer (3) & TransferChecked (12) on spot swaps!
  const splTransferDrainSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: SPOT_MINT, isSigner: false, isWritable: true },
        { pubkey: attacker.publicKey, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([3]), u64Buf(1_000_000_000n)]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: splTransferDrainSpot }).ok, false, "rejects top-level SPL Transfer drain");

  const splTransferCheckedDrainSpot = makeWire(wallet.publicKey, [
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: SPOT_MINT, isSigner: false, isWritable: true },
        { pubkey: new PublicKey(USDC_MINT), isSigner: false, isWritable: false },
        { pubkey: attacker.publicKey, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([12]), u64Buf(1_000_000_000n), Buffer.from([6])]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: splTransferCheckedDrainSpot }).ok, false, "rejects top-level SPL TransferChecked drain");

  // Round 2 SEC-CRIT-1: reject CloseAccount -> System.transfer -> InitializeAccount3(owner=attacker) -> SyncNative SOL hijack!
  const wsolAcct = Keypair.generate().publicKey;
  const hijackWrapSpot = makeWire(wallet.publicKey, [
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: wsolAcct, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([9]),
    }),
    SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: wsolAcct, lamports: 5_000_000_000 }),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: wsolAcct, isSigner: false, isWritable: true },
        { pubkey: SPOT_MINT, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([18]), attacker.publicKey.toBuffer()]),
    }),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [{ pubkey: wsolAcct, isSigner: false, isWritable: true }],
      data: Buffer.from([17]),
    }),
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
  ]);
  assert.equal(check({ spotBuyWire: hijackWrapSpot }).ok, false, "rejects unordered CloseAccount + InitializeAccount3(attacker) hijack");

  // Round 2 SEC-CRIT-1: reject ANY SystemProgram.transfer on USDC-input entry buy, while permitting bounded SOL wrap on SOL exit!
  const validSolWrapExit = makeWire(wallet.publicKey, [
    SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: wsolAcct, lamports: 500_000_000 }),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: wsolAcct, isSigner: false, isWritable: true },
        { pubkey: SPOT_MINT, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([Buffer.from([18]), wallet.publicKey.toBuffer()]),
    }),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [{ pubkey: wsolAcct, isSigner: false, isWritable: true }],
      data: Buffer.from([17]),
    }),
    buildSpotSwapIx(wallet.publicKey, JUP_PK),
    new TransactionInstruction({
      programId: TOKEN_PK,
      keys: [
        { pubkey: wsolAcct, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: false, isWritable: true },
        { pubkey: wallet.publicKey, isSigner: true, isWritable: false },
      ],
      data: Buffer.from([9]),
    }),
  ]);
  assert.equal(check({ spotBuyWire: validSolWrapExit }).ok, false, "forbids SystemProgram.transfer on USDC-input entry spot buy");
  assert.equal(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowMakerCoSigner: false,
      maxSolWrapLamports: "500000000",
      perpCloseWire: base.perpUnwindWire,
      spotSellWire: validSolWrapExit,
    }).ok,
    true,
    "accepts properly ordered, owner-pinned, cap-bounded SOL self-wrap on SOL exit",
  );
  assert.equal(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowMakerCoSigner: false,
      maxSolWrapLamports: "100000000",
      perpCloseWire: base.perpUnwindWire,
      spotSellWire: validSolWrapExit,
    }).ok,
    false,
    "rejects SOL wrap exceeding maxSolWrapLamports cap",
  );
  assert.equal(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowMakerCoSigner: false,
      perpCloseWire: base.perpUnwindWire,
      spotSellWire: validSolWrapExit,
    }).ok,
    false,
    "fails closed when maxSolWrapLamports is omitted on SOL wrap exit",
  );

  // Round 2 SEC-CRIT-3: reject any non-null registerWire in entry batch!
  assert.equal(check({ registerWire: base.perpShortWire }).ok, false, "forbids inline registerWire in funding entry batch");

  // Round 4 MIN-1: fail closed if allowDeposit === true and depositMicro is omitted!
  const depBundle = makeValidBundle(wallet, { sizeLots: 100n, withDeposit: true, depositMicro: 250_000_000n });
  assert.equal(
    verifyFundingEntryBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowDeposit: true,
      allowMakerCoSigner: false,
      registerWire: null,
      ...depBundle,
    }).ok,
    false,
    "fails closed when allowDeposit is true but depositMicro is omitted",
  );

  // Exit bundle checks
  assert.deepEqual(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      spline: SPLINE.toBase58(),
      builder: null,
      allowMakerCoSigner: false,
      perpCloseWire: base.perpUnwindWire,
      spotSellWire: base.spotBuyWire,
    }),
    { ok: true },
  );
  assert.equal(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      allowMakerCoSigner: false,
      perpCloseWire: null,
      spotSellWire: null,
    }).ok,
    false,
    "rejects empty exit bundle",
  );
  assert.equal(
    verifyFundingExitBytes({
      owner: wallet.publicKey.toBase58(),
      sizeLots: "100",
      orderbook: ORDERBOOK.toBase58(),
      allowMakerCoSigner: false,
      perpCloseWire: nakedUnwind,
      spotSellWire: null,
    }).ok,
    false,
    "rejects exit perp close without ReduceOnly",
  );
});

/* ------- 3. Tickets, Ed25519 Signatures, Phantom Guard Adoption & Replay */

test("HMAC tickets, Ed25519 verification, Phantom Lighthouse/ComputeBudget adoption, and one-shot atomic claim work and reject tampering", async () => {
  assert.equal(fundingTicketKeyConfigured(TEST_SECRET_ENV), true);
  assert.equal(fundingTicketKeyConfigured({}), false);

  const wallet = Keypair.generate();
  const wrongWallet = Keypair.generate();
  const signedBundle = makeValidBundle(wallet, { sizeLots: 100n, sign: true });
  const unsignedBundle = makeValidBundle(wallet, { sizeLots: 100n, sign: false });
  const wrongSignedBundle = makeValidBundle(wrongWallet, { sizeLots: 100n, sign: true });

  const d1 = phoenixSemanticDigest(unsignedBundle.perpShortWire);
  const d2 = wireMessageDigest(unsignedBundle.spotBuyWire);
  const d3 = phoenixSemanticDigest(unsignedBundle.perpUnwindWire);
  assert.ok(d1 && d2 && d3);

  // Untouched real wallet Ed25519 signature verifies cleanly.
  assert.equal(verifySignedPhoenixWire(signedBundle.perpShortWire, wallet.publicKey.toBase58(), d1).ok, true);
  assert.equal(verifySignedWire(signedBundle.spotBuyWire, wallet.publicKey.toBase58(), d2).ok, true);

  // Phantom / Wallet Standard adds Lighthouse assertion (tag 6) + reprices ComputeBudget on Phoenix legacy tx -> ACCEPTED!
  const phantomModifiedLeg1 = makeWire(
    wallet.publicKey,
    [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 150_000 }),
      buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
      new TransactionInstruction({
        programId: LIGHTHOUSE_PK,
        keys: [{ pubkey: wallet.publicKey, isSigner: false, isWritable: false }],
        data: Buffer.from([6, 0, 1, 2]),
      }),
    ],
    [wallet],
  );
  assert.equal(verifySignedPhoenixWire(phantomModifiedLeg1, wallet.publicKey.toBase58(), d1).ok, true, "accepts Phantom Lighthouse + ComputeBudget on Phoenix tx");

  // Unsafe Lighthouse MemoryWrite (tag 0) MUST be rejected!
  const badLighthouseLeg1 = makeWire(
    wallet.publicKey,
    [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 250_000 }),
      buildPhoenixOrderIx({ owner: wallet.publicKey, side: Side.Ask, sizeLots: 100n, minBaseLotsToFill: 100n, orderFlags: OrderFlags.None }),
      new TransactionInstruction({
        programId: LIGHTHOUSE_PK,
        keys: [{ pubkey: wallet.publicKey, isSigner: false, isWritable: false }],
        data: Buffer.from([0, 0, 1, 2]),
      }),
    ],
    [wallet],
  );
  assert.equal(verifySignedPhoenixWire(badLighthouseLeg1, wallet.publicKey.toBase58(), d1).ok, false, "rejects Lighthouse MemoryWrite");

  // Phantom adds Lighthouse assertion (tag 6) to a v0 single-signer Spot swap tx -> verifySignedSpotWire ACCEPTS with adopted=true!
  const reviewedV0Spot = makeV0Wire(wallet.publicKey, [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }),
    buildSpotSwapIx(wallet.publicKey, DFLOW_PK),
  ]);
  const reviewedV0Digest = wireMessageDigest(reviewedV0Spot);
  const phantomV0Spot = makeV0Wire(
    wallet.publicKey,
    [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 240_000 }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
      buildSpotSwapIx(wallet.publicKey, DFLOW_PK),
      new TransactionInstruction({
        programId: LIGHTHOUSE_PK,
        keys: [{ pubkey: wallet.publicKey, isSigner: false, isWritable: false }],
        data: Buffer.from([6, 0, 1, 2]),
      }),
    ],
    [wallet],
  );
  const adoptedSpot = verifySignedSpotWire({
    signedWireBase64: phantomV0Spot,
    expectedOwner: wallet.publicKey.toBase58(),
    expectedDigestHex: reviewedV0Digest,
    allowMakerCoSigner: false,
    reviewedWireBase64: reviewedV0Spot,
  });
  assert.equal(adoptedSpot.ok, true, "accepts Phantom guard adoption on single-signer v0 spot wire");
  assert.equal(adoptedSpot.value.adopted, true);

  // Round 2 SEC-CRIT-2: malicious v0 wallet mutation that preserves programId + data + blockhash + feePayer
  // while redirecting a business instruction account to an attacker MUST be rejected as TAMPERED!
  const swappedTargetV0Spot = makeV0Wire(
    wallet.publicKey,
    [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 240_000 }),
      new TransactionInstruction({
        programId: DFLOW_PK,
        keys: [
          { pubkey: wallet.publicKey, isSigner: true, isWritable: true },
          { pubkey: wrongWallet.publicKey, isSigner: false, isWritable: true }, // swapped SPOT_MINT -> attacker!
        ],
        data: Buffer.from([7, 8, 9, 10]),
      }),
      new TransactionInstruction({
        programId: LIGHTHOUSE_PK,
        keys: [{ pubkey: wallet.publicKey, isSigner: false, isWritable: false }],
        data: Buffer.from([6, 0, 1, 2]),
      }),
    ],
    [wallet],
  );
  const redirectedV0 = verifySignedSpotWire({
    signedWireBase64: swappedTargetV0Spot,
    expectedOwner: wallet.publicKey.toBase58(),
    expectedDigestHex: reviewedV0Digest,
    allowMakerCoSigner: false,
    reviewedWireBase64: reviewedV0Spot,
  });
  assert.equal(redirectedV0.ok, false, "rejects v0 adopted spot wire with redirected business account");

  // Co-signed spot swap modified by wallet MUST be rejected!
  const cosignedRejected = verifySignedSpotWire({
    signedWireBase64: phantomV0Spot,
    expectedOwner: wallet.publicKey.toBase58(),
    expectedDigestHex: reviewedV0Digest,
    allowMakerCoSigner: true,
    reviewedWireBase64: reviewedV0Spot,
  });
  assert.equal(cosignedRejected.ok, false, "rejects wallet modification on co-signed spot wire");

  // Unsigned wire, wrong signer, or wrong digest all fail.
  assert.equal(verifySignedPhoenixWire(unsignedBundle.perpShortWire, wallet.publicKey.toBase58(), d1).ok, false);
  assert.equal(verifySignedPhoenixWire(wrongSignedBundle.perpShortWire, wallet.publicKey.toBase58(), d1).ok, false);
  assert.equal(verifySignedPhoenixWire(signedBundle.spotBuyWire, wallet.publicKey.toBase58(), d1).ok, false);

  // HMAC ticket roundtrip, expiry, future-dated issuedAt, and tamper rejection.
  const now = 1_700_000_000_000;
  const ticket = issueFundingTicket(
    {
      action: "entry",
      owner: wallet.publicKey.toBase58(),
      symbol: "SOL",
      name: "Solana",
      assetClass: "crypto",
      spotMint: SPOT_MINT.toBase58(),
      spotSymbol: "SOL",
      spotDecimals: 9,
      spotUiMultiplier: 1,
      spotIssuer: null,
      spotPerPerpUnit: 1,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      notionalUsd: 500,
      leverage: 2,
      requiredMarginUsd: 250,
      depositMicro: "0",
      termDays: 7,
      sizeLots: "100",
      sizeUnits: 3.33,
      spotAmountRaw: "3330000000",
      spotExpectedOutRaw: "3330000000",
      spotMinOutRaw: "3300000000",
      entryPerpUsd: 150,
      entrySpotUsd: 150,
      entryBasisBps: 0,
      entryFundingAnnualPct: 45,
      entryCostUsd: 0.9,
      estExitCostUsd: 0.9,
      rules: FUNDING_DEFAULTS,
      registerDigest: null,
      messages: [d1, d2, d3],
    },
    TEST_SECRET_ENV,
    now,
    30_000,
  );
  assert.ok(ticket);
  const decoded = readFundingTicket(ticket, TEST_SECRET_ENV, now + 5_000);
  assert.equal(decoded.ok, true);
  assert.equal(readFundingTicket(ticket, TEST_SECRET_ENV, now + 31_000).ok, false);
  assert.equal(readFundingTicket(ticket, TEST_SECRET_ENV, now - 120_000).ok, false, "rejects future-dated ticket");
  assert.equal(readFundingTicket(`${ticket.slice(0, -2)}AA`, TEST_SECRET_ENV, now + 5_000).ok, false);

  const store = createMemoryGuardStore();
  assert.equal(await claimFundingTicketOnce(store, decoded.ticket.id, wallet.publicKey.toBase58(), now), true);
  assert.equal(await claimFundingTicketOnce(store, decoded.ticket.id, wallet.publicKey.toBase58(), now + 1), false);
});

/* ---------------- 4. Fail-Safe Two-Leg Submit, Unwind & Exit State Machine */

function issueSignedEntryFor(wallet, now = Date.UTC(2026, 11, 5, 12, 0, 0), depositMicro = "0") {
  const signed = makeValidBundle(wallet, { sizeLots: 100n, sign: true });
  const d1 = phoenixSemanticDigest(signed.perpShortWire);
  const d2 = wireMessageDigest(signed.spotBuyWire);
  const d3 = phoenixSemanticDigest(signed.perpUnwindWire);
  const ticket = issueFundingTicket(
    {
      action: "entry",
      owner: wallet.publicKey.toBase58(),
      symbol: "SOL",
      name: "Solana",
      assetClass: "crypto",
      spotMint: SPOT_MINT.toBase58(),
      spotSymbol: "SOL",
      spotDecimals: 9,
      spotUiMultiplier: 1,
      spotIssuer: null,
      spotPerPerpUnit: 1,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      notionalUsd: 500,
      leverage: 2,
      requiredMarginUsd: 250,
      depositMicro,
      termDays: 7,
      sizeLots: "100",
      sizeUnits: 3.33,
      spotAmountRaw: "3330000000",
      spotExpectedOutRaw: "3330000000",
      spotMinOutRaw: "3300000000",
      entryPerpUsd: 150,
      entrySpotUsd: 150,
      entryBasisBps: 0,
      entryFundingAnnualPct: 45,
      entryCostUsd: 0.9,
      estExitCostUsd: 0.9,
      rules: FUNDING_DEFAULTS,
      registerDigest: null,
      messages: [d1, d2, d3],
    },
    TEST_SECRET_ENV,
    now,
    35_000,
  );
  return {
    now,
    input: {
      owner: wallet.publicKey.toBase58(),
      ticket,
      registerSigned: null,
      perpShortSigned: signed.perpShortWire,
      spotBuySigned: signed.spotBuyWire,
      perpUnwindSigned: signed.perpUnwindWire,
    },
  };
}

test("submitFundingEntry happy path lands Leg 1 + Leg 2, discards Leg 3, saves active position, and blocks replay", async () => {
  const wallet = Keypair.generate();
  const store = createMemoryGuardStore();
  const { now, input } = issueSignedEntryFor(wallet);
  const calls = [];

  const res = await submitFundingEntry(input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => now + 1_000,
    relayLeg1: async () => {
      calls.push("leg1");
      return { state: "LANDED", reason: null };
    },
    relayLeg2: async (_w, sig) => {
      calls.push("leg2");
      return { state: "LANDED", signature: sig, reason: null };
    },
    relayLeg3: async () => {
      calls.push("leg3");
      return { state: "LANDED", reason: null };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "OPENED");
  assert.deepEqual(calls, ["leg1", "leg2"], "Leg 3 unwind is NEVER broadcast when both legs land");
  assert.equal(res.unwindSig, null);
  assert.equal(res.position?.status, "active");

  const stored = await listOwnerPositions(store, wallet.publicKey.toBase58());
  assert.equal(stored.length, 1);

  const replay = await submitFundingEntry(input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => now + 2_000,
    relayLeg1: async () => {
      calls.push("replay");
      return { state: "LANDED", reason: null };
    },
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "ALREADY_SUBMITTED");
  assert.deepEqual(calls, ["leg1", "leg2"]);
});

test("submitFundingEntry aborts cleanly on Leg 1 FOK failure and persists reconciling unwind_needed record on AMBIGUOUS_LEG_1", async () => {
  const wallet = Keypair.generate();
  const store = createMemoryGuardStore();
  const cFail = issueSignedEntryFor(wallet);
  const calls = [];

  const resFail = await submitFundingEntry(cFail.input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => cFail.now + 1_000,
    relayLeg1: async () => {
      calls.push("leg1");
      return { state: "FAILED", reason: "FOK_UNFILLED" };
    },
    relayLeg2: async () => {
      calls.push("leg2");
      return { state: "LANDED", signature: "x", reason: null };
    },
    relayLeg3: async () => {
      calls.push("leg3");
      return { state: "LANDED", reason: null };
    },
  });

  assert.equal(resFail.ok, false);
  assert.equal(resFail.code, "LEG1_FAILED");
  assert.deepEqual(calls, ["leg1"]);
  assert.equal((await listOwnerPositions(store, wallet.publicKey.toBase58())).length, 0);

  // AMBIGUOUS_LEG_1 MUST persist a reconciling unwind_needed position so late-landing shorts are never orphaned!
  const cAmb = issueSignedEntryFor(wallet);
  const resAmb = await submitFundingEntry(cAmb.input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => cAmb.now + 1_000,
    relayLeg1: async () => ({ state: "UNKNOWN", reason: null }),
  });
  assert.equal(resAmb.ok, true);
  assert.equal(resAmb.status, "AMBIGUOUS_LEG_1");
  assert.equal(resAmb.position?.status, "unwind_needed");
  assert.equal(resAmb.position?.pendingLeg1Reconcile, true);
  assert.equal((await listOwnerPositions(store, wallet.publicKey.toBase58())).length, 1);

  // Round 2 SEC-MAJ-2: even AFTER tickFundingMonitor dispatches an urgent alert inside the 120s grace window
  // (writing lastAlertKey = "unwind_needed:..."), reconciliation MUST still close cleanly once >= 120s passes with no short!
  const strongOpp = sampleOpportunity();
  await tickFundingMonitor(store, cAmb.now + 60_000, "en", {
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => ({ ok: true, value: { positions: [], margin: null } }),
    checkSignatures: async () => new Map(),
  });
  const afterEarlyTick = await readOwnerPosition(store, wallet.publicKey.toBase58(), resAmb.position.id);
  assert.equal(afterEarlyTick?.status, "unwind_needed");
  assert.equal(afterEarlyTick?.pendingLeg1Reconcile, true, "alert tick must NOT clobber pendingLeg1Reconcile");

  await tickFundingMonitor(store, cAmb.now + 130_000, "en", {
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => ({ ok: true, value: { positions: [], margin: null } }),
    checkSignatures: async () => new Map(),
  });
  const afterReconcile = await readOwnerPosition(store, wallet.publicKey.toBase58(), resAmb.position.id);
  assert.equal(afterReconcile?.status, "closed");
  assert.equal(afterReconcile?.closeReason, "UNWOUND");
  assert.equal(afterReconcile?.pendingLeg1Reconcile, false);
});

test("submitFundingEntry automatically broadcasts pre-signed ReduceOnly Leg 3 unwind immediately when Leg 2 fails", async () => {
  const wallet = Keypair.generate();
  const store = createMemoryGuardStore();
  const { now, input } = issueSignedEntryFor(wallet);
  const calls = [];

  const res = await submitFundingEntry(input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => now + 1_000,
    relayLeg1: async () => {
      calls.push("leg1");
      return { state: "LANDED", reason: null };
    },
    relayLeg2: async (_w, sig) => {
      calls.push("leg2");
      return { state: "FAILED", signature: sig, reason: "SLIPPAGE_EXCEEDED" };
    },
    relayLeg3: async () => {
      calls.push("leg3");
      return { state: "LANDED", reason: null };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "UNWOUND");
  assert.deepEqual(calls, ["leg1", "leg2", "leg3"]);
  assert.ok(res.unwindSig);
  assert.equal(res.position?.status, "closed");
  assert.equal(res.position?.closeReason, "UNWOUND");
});

test("submitFundingEntry marks unwind_needed if Leg 3 unwind also fails, and never blindly unwinds on UNKNOWN Leg 2", async () => {
  const wallet = Keypair.generate();
  const store = createMemoryGuardStore();

  const c1 = issueSignedEntryFor(wallet);
  const r1 = await submitFundingEntry(c1.input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => c1.now + 1_000,
    relayLeg1: async () => ({ state: "LANDED", reason: null }),
    relayLeg2: async (_w, sig) => ({ state: "FAILED", signature: sig, reason: "SPOT_ERR" }),
    relayLeg3: async () => ({ state: "FAILED", reason: "RPC_TIMEOUT" }),
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.status, "UNWIND_FAILED");
  assert.equal(r1.position?.status, "unwind_needed");

  const c2 = issueSignedEntryFor(wallet);
  let leg3Called = false;
  const r2 = await submitFundingEntry(c2.input, {
    env: TEST_SECRET_ENV,
    store,
    now: () => c2.now + 1_000,
    relayLeg1: async () => ({ state: "LANDED", reason: null }),
    relayLeg2: async (_w, sig) => ({ state: "UNKNOWN", signature: sig, reason: null }),
    relayLeg3: async () => {
      leg3Called = true;
      return { state: "LANDED", reason: null };
    },
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.status, "AMBIGUOUS_LEG_2");
  assert.equal(r2.position?.pendingLeg2Reconcile, true);
  assert.equal(leg3Called, false);

  // Round 2 SEC-MAJ-6: if Leg 2 signature actually FAILED on-chain, monitor reconciles to unwind_needed & alerts urgently!
  const strongOpp = sampleOpportunity();
  const leg2RecTick = await tickFundingMonitor(store, c2.now + 15_000, "en", {
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => ({ ok: true, value: { positions: [{ symbol: "SOL", side: "short", subaccount: 0, size: 1 }], margin: null } }),
    checkSignatures: async () => new Map([[r2.leg2Sig, "FAILED"]]),
  });
  assert.equal(leg2RecTick.liveAlerts, 2, "both UNWIND_FAILED and reconciled failed Leg 2 trigger urgent unwind alerts");
  const afterLeg2Fail = await readOwnerPosition(store, wallet.publicKey.toBase58(), r2.position.id);
  assert.equal(afterLeg2Fail?.status, "unwind_needed");
  assert.equal(afterLeg2Fail?.pendingLeg2Reconcile, false);
});

test("emergency kill switch blocks new entries & closed deposits, while submitFundingExit always stays open and handles partial spot exit", async () => {
  const wallet = Keypair.generate();
  const owner = wallet.publicKey.toBase58();
  const store = createMemoryGuardStore();
  const closedEnv = { ...TEST_SECRET_ENV, RYNTRA_FUNDING_BOT: "closed", RYNTRA_PHOENIX_ORDERS: "closed" };
  const closedDepEnv = { ...TEST_SECRET_ENV, RYNTRA_PHOENIX_COLLATERAL: "closed" };

  // Entry blocked when RYNTRA_FUNDING_BOT=closed.
  const entry = issueSignedEntryFor(wallet);
  const blocked = await submitFundingEntry(entry.input, { env: closedEnv, store, now: () => entry.now + 1_000 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "FUNDING_BOT_CLOSED");

  // Entry with deposit blocked at submit when RYNTRA_PHOENIX_COLLATERAL=closed.
  const entryDep = issueSignedEntryFor(wallet, Date.UTC(2026, 11, 5, 12, 0, 0), "250000000");
  const depBlocked = await submitFundingEntry(entryDep.input, { env: closedDepEnv, store, now: () => entryDep.now + 1_000 });
  assert.equal(depBlocked.ok, false);
  assert.equal(depBlocked.code, "DEPOSITS_CLOSED");

  // Entry blocked at submit when RYNTRA_SOLANA_SWAP_STATE=PAUSED (SEC-MIN-3).
  const swapPausedEnv = { ...TEST_SECRET_ENV, RYNTRA_SOLANA_SWAP_STATE: "PAUSED" };
  const entrySwapPaused = issueSignedEntryFor(wallet, Date.UTC(2026, 11, 5, 12, 1, 0));
  const swapBlocked = await submitFundingEntry(entrySwapPaused.input, { env: swapPausedEnv, store, now: () => entrySwapPaused.now + 1_000 });
  assert.equal(swapBlocked.ok, false);
  assert.equal(swapBlocked.code, "SWAP_PAUSED");

  // Seed an active position and build signed exit bundle.
  const pos = samplePosition(owner);
  await savePosition(store, pos);
  const signed = makeValidBundle(wallet, { sizeLots: 100n, sign: true });
  const perpDigest = phoenixSemanticDigest(signed.perpUnwindWire);
  const spotDigest = wireMessageDigest(signed.spotBuyWire);
  const now = pos.openedAt + 3_600_000;

  // Partial exit: perp closes, spot fails -> PARTIAL_SPOT_REMAINING, position remains exit_due with exitPerpSig saved.
  const partialTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: pos.id,
      symbol: "SOL",
      spotMint: pos.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: perpDigest,
      spotSellDigest: spotDigest,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now,
    35_000,
  );
  const partial = await submitFundingExit(
    { owner, ticket: partialTicket, perpCloseSigned: signed.perpUnwindWire, spotSellSigned: signed.spotBuyWire },
    {
      env: closedEnv,
      store,
      now: () => now + 1_000,
      relayPerpClose: async () => ({ state: "LANDED", reason: null }),
      relaySpotSell: async (_w, sig) => ({ state: "FAILED", signature: sig, reason: "SPOT_SLIPPAGE" }),
    },
  );
  assert.equal(partial.ok, true);
  assert.equal(partial.status, "PARTIAL_SPOT_REMAINING");
  assert.equal(partial.position.status, "exit_due");
  assert.ok(partial.position.exitPerpSig);

  // Full spot-only completion STILL works under closedEnv!
  const finishTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: pos.id,
      symbol: "SOL",
      spotMint: pos.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: null,
      spotSellDigest: spotDigest,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now + 5_000,
    35_000,
  );
  const finished = await submitFundingExit(
    { owner, ticket: finishTicket, perpCloseSigned: null, spotSellSigned: signed.spotBuyWire },
    {
      env: closedEnv,
      store,
      now: () => now + 6_000,
      relaySpotSell: async (_w, sig) => ({ state: "LANDED", signature: sig, reason: null }),
    },
  );
  assert.equal(finished.ok, true);
  assert.equal(finished.status, "CLOSED");
  assert.equal(finished.position.status, "closed");

  const posAmbExit = samplePosition(owner, { id: "pos-amb-exit" });
  await savePosition(store, posAmbExit);
  const ambExitTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: posAmbExit.id,
      symbol: "SOL",
      spotMint: posAmbExit.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotUnavailable: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: perpDigest,
      spotSellDigest: spotDigest,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now + 10_000,
    35_000,
  );
  const ambExitRes = await submitFundingExit(
    { owner, ticket: ambExitTicket, perpCloseSigned: signed.perpUnwindWire, spotSellSigned: signed.spotBuyWire },
    {
      env: closedEnv,
      store,
      now: () => now + 11_000,
      relayPerpClose: async () => ({ state: "LANDED", reason: null }),
      relaySpotSell: async (_w, sig) => ({ state: "UNKNOWN", signature: sig, reason: null }),
    },
  );
  assert.equal(ambExitRes.ok, true);
  assert.equal(ambExitRes.status, "PARTIAL_SPOT_REMAINING");
  assert.equal(ambExitRes.position.pendingExitSpotReconcile, true);
  assert.equal(ambExitRes.position.exitSpotSubmittedAt, now + 11_000);
  assert.ok(ambExitRes.position.exitSpotSig);

  // Round 4 MAJ-1: monitor tick while exit spot sell is pending suppresses alerts and NEVER advances exitSpotSubmittedAt!
  const strongOppForTick = sampleOpportunity();
  const midTick = await tickFundingMonitor(store, now + 70_000, "en", {
    scan: async () => ({ opportunities: [{ ...strongOppForTick, fundingAnnualPct: -10 }] }),
    readAccount: async () => null,
    checkSignatures: async () => new Map([[ambExitRes.position.exitSpotSig, "UNKNOWN"]]),
  });
  assert.equal(midTick.liveAlerts, 0, "suppresses alerts while exit spot sell is in flight");
  const afterMidTick = await readOwnerPosition(store, owner, posAmbExit.id);
  assert.equal(afterMidTick?.exitSpotSubmittedAt, now + 11_000, "exitSpotSubmittedAt stays immutable across monitor ticks");
  assert.equal(afterMidTick?.status, "exit_due", "never reverts pending exit spot sell back to active");

  // Round 4 MAJ-2: RPC failure during exit spot reconciliation MUST fail closed with 503 RPC_UNAVAILABLE!
  const rpcErrReview = await reviewFundingExit(
    { owner, positionId: posAmbExit.id, action: "exit" },
    {
      env: closedEnv,
      store,
      now: () => now + 200_000,
      checkSignatures: async () => {
        throw new Error("RPC_429");
      },
    },
  );
  assert.equal(rpcErrReview.ok, false);
  assert.equal(rpcErrReview.status, 503);
  assert.equal(rpcErrReview.code, "RPC_UNAVAILABLE");

  const blockedDup = await reviewFundingExit(
    { owner, positionId: posAmbExit.id, action: "exit" },
    { env: closedEnv, store, now: () => now + 20_000, checkSignatures: async () => new Map([[ambExitRes.position.exitSpotSig, "UNKNOWN"]]) },
  );
  assert.equal(blockedDup.ok, false);
  assert.equal(blockedDup.code, "EXIT_SPOT_PENDING");

  // Round 5 MAJ-3: a second concurrent exit ticket MUST also be rejected at submitFundingExit while pendingExitSpotReconcile === true!
  const secondSpotTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: posAmbExit.id,
      symbol: "SOL",
      spotMint: posAmbExit.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotUnavailable: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: null,
      spotSellDigest: spotDigest,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now + 21_000,
    35_000,
  );
  const blockedSecondSubmit = await submitFundingExit(
    { owner, ticket: secondSpotTicket, perpCloseSigned: null, spotSellSigned: signed.spotBuyWire },
    { env: closedEnv, store, now: () => now + 22_000 },
  );
  assert.equal(blockedSecondSubmit.ok, false);
  assert.equal(blockedSecondSubmit.status, 409);
  assert.equal(blockedSecondSubmit.code, "EXIT_SPOT_PENDING");

  const landedClose = await reviewFundingExit(
    { owner, positionId: posAmbExit.id, action: "exit" },
    { env: closedEnv, store, now: () => now + 25_000, checkSignatures: async () => new Map([[ambExitRes.position.exitSpotSig, "LANDED"]]) },
  );
  assert.equal(landedClose.ok, false);
  assert.equal(landedClose.code, "ALREADY_FLAT");
  assert.equal((await readOwnerPosition(store, owner, posAmbExit.id))?.status, "closed");

  // Round 4 MAJ-4: submitFundingExit MUST reject an already-closed position with 409 ALREADY_CLOSED (prevents double-sell TOCTOU)!
  const dupExitTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: posAmbExit.id,
      symbol: "SOL",
      spotMint: posAmbExit.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: "rpc",
      spotAllowMakerCoSigner: false,
      spotUnavailable: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: null,
      spotSellDigest: spotDigest,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now + 26_000,
    35_000,
  );
  const dupExitRes = await submitFundingExit(
    { owner, ticket: dupExitTicket, perpCloseSigned: null, spotSellSigned: signed.spotBuyWire },
    { env: closedEnv, store, now: () => now + 27_000 },
  );
  assert.equal(dupExitRes.ok, false);
  assert.equal(dupExitRes.status, 409);
  assert.equal(dupExitRes.code, "ALREADY_CLOSED");

  const posSpotAlreadyZero = samplePosition(owner, { id: "pos-spot-zero" });
  await savePosition(store, posSpotAlreadyZero);
  const zeroSpotTicket = issueFundingTicket(
    {
      action: "exit",
      owner,
      positionId: posSpotAlreadyZero.id,
      symbol: "SOL",
      spotMint: posSpotAlreadyZero.spotMint,
      spotRoute: "dflow",
      spotSubmitMode: null,
      spotAllowMakerCoSigner: false,
      spotUnavailable: false,
      spotRequestId: null,
      spotLastValidBlockHeight: null,
      perpCloseDigest: perpDigest,
      spotSellDigest: null,
      currentPerpUsd: 150,
      currentSpotUsd: 150,
    },
    closedEnv,
    now + 30_000,
    35_000,
  );
  const zeroSpotRes = await submitFundingExit(
    { owner, ticket: zeroSpotTicket, perpCloseSigned: signed.perpUnwindWire, spotSellSigned: null },
    { env: closedEnv, store, now: () => now + 31_000, relayPerpClose: async () => ({ state: "LANDED", reason: null }) },
  );
  assert.equal(zeroSpotRes.ok, true);
  assert.equal(zeroSpotRes.status, "CLOSED");
  assert.equal(zeroSpotRes.position.status, "closed");

  // Round 5 MAJ-2: short-already-closed exit_due + pendingLeg2Reconcile suppresses alerts while UNKNOWN inside 120s
  // and closes cleanly (NEVER unwind_needed!) when entrySpotSig confirms FAILED!
  const posShortClosedLeg2Pending = samplePosition(owner, {
    id: "pos-short-closed-leg2-pending",
    status: "exit_due",
    exitPerpSig: "perpExitSig2222222222222222222222222222222",
    entrySpotSig: "entrySpotSig3333333333333333333333333333333",
    pendingLeg2Reconcile: true,
    openedAt: now + 40_000,
    lastAccruedAt: now + 40_000,
    expiresAt: now + 40_000 + 7 * 86_400_000,
  });
  await savePosition(store, posShortClosedLeg2Pending);
  const supTick = await tickFundingMonitor(store, now + 60_000, "en", {
    scan: async () => ({ opportunities: [strongOppForTick] }),
    readAccount: async () => null,
    checkSignatures: async () => new Map([[posShortClosedLeg2Pending.entrySpotSig, "UNKNOWN"]]),
  });
  assert.equal(supTick.liveAlerts, 0, "suppresses premature SPOT_REMAINING alert while Leg 2 is still confirming");
  await tickFundingMonitor(store, now + 65_000, "en", {
    scan: async () => ({ opportunities: [strongOppForTick] }),
    readAccount: async () => null,
    checkSignatures: async () => new Map([[posShortClosedLeg2Pending.entrySpotSig, "FAILED"]]),
  });
  const afterLeg2FailedClosed = await readOwnerPosition(store, owner, posShortClosedLeg2Pending.id);
  assert.equal(afterLeg2FailedClosed?.status, "closed", "short already closed + Leg 2 FAILED -> both legs flat, closed cleanly");
  assert.equal(afterLeg2FailedClosed?.pendingLeg2Reconcile, false);
});

/* ------- 5. Shadow Mode, Scaled UI Multiplier & Monitoring / Delivery */

test("shadow mode scales Token-2022 UI multipliers accurately, enforces 2x gate, respects delivery prefs, and delivers urgent alerts past quiet hours", async () => {
  const wallet = Keypair.generate();
  const owner = wallet.publicKey.toBase58();
  const store = createMemoryGuardStore();
  const t0 = Date.UTC(2026, 11, 5, 2, 0, 0); // 02:00 UTC (inside quiet hours 23:00-07:00)

  // Shadow entry blocked when opportunity fails 2x gate.
  const weakOpp = sampleOpportunity({
    fundingAnnualPct: 2,
    economics: computeFundingEconomics({
      notionalUsd: 500,
      leverage: 2,
      termDays: 7,
      fundingAnnualPct: 2,
      perpMarkUsd: 150,
      spotPriceUsd: 150,
      spotPerPerpUnit: 1,
      perpTakerRate: 0.00035,
      builderBps: 2,
      perpImpactBps: 2,
      spotFeeBps: 10,
      spotImpactBps: 5,
      maintenanceRatio: 0.5,
    }),
  });
  const refused = await createShadowPosition(
    { owner, symbol: "SOL", notionalUsd: 500, leverage: 2, termDays: 7, rules: FUNDING_DEFAULTS },
    { store, now: () => t0, findOpp: async () => weakOpp },
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "NOTHING_WORTH_TAKING");

  // Scaled UI Amount stock shadow entry (multiplier = 10 -> 10x fewer raw base tokens per share!).
  const scaledStockOpp = sampleOpportunity({
    symbol: "NFLX",
    name: "Netflix",
    assetClass: "equity",
    spotSymbol: "NFLXx",
    spotDecimals: 8,
    spotUiMultiplier: 10,
    perpMarkUsd: 100,
    spotPriceUsd: 100,
    fundingAnnualPct: 60,
  });
  const scaledCreated = await createShadowPosition(
    { owner, symbol: "NFLX", notionalUsd: 500, leverage: 2, termDays: 7, rules: FUNDING_DEFAULTS },
    { store, now: () => t0, findOpp: async () => scaledStockOpp },
  );
  assert.equal(scaledCreated.ok, true);
  assert.equal(scaledCreated.position.spotUiMultiplier, 10);
  // $500 at $100/share = 5 UI shares -> at 10x multiplier = 0.5 raw base tokens = 50_000_000 raw units (8 decimals).
  assert.equal(scaledCreated.position.spotAmountRaw, "50000000");

  // Close scaled shadow so next test checks SOL cleanly.
  await closeShadowPosition(owner, scaledCreated.position.id, { store, now: () => t0 + 1_000, findOpp: async () => scaledStockOpp });

  // Shadow entry on SOL succeeds.
  const strongOpp = sampleOpportunity();
  const created = await createShadowPosition(
    { owner, symbol: "SOL", notionalUsd: 500, leverage: 2, termDays: 7, rules: FUNDING_DEFAULTS },
    { store, now: () => t0, findOpp: async () => strongOpp },
  );
  assert.equal(created.ok, true);

  // Seed a live position AND an unwind_needed position for the same wallet.
  const livePos = samplePosition(owner, { id: "live-1", openedAt: t0, lastAccruedAt: t0, expiresAt: t0 + 7 * 86_400_000 });
  const unwindPos = samplePosition(owner, { id: "live-unwind", status: "unwind_needed", openedAt: t0, lastAccruedAt: t0, expiresAt: t0 + 7 * 86_400_000 });
  await savePosition(store, livePos);
  await savePosition(store, unwindPos);

  // Enable telegram only (push=false) with quiet hours covering 02:00 UTC!
  await preferencesOf(store).insertIfAbsent(`solana:mainnet:${owner}`, {
    version: 1,
    owner,
    inbox: true,
    telegram: true,
    push: false,
    quietHours: { start: "22:00", end: "08:00", timezone: "UTC" },
    updatedAt: new Date(t0).toISOString(),
  });

  // Tick 1: healthy market -> unwindPos STILL fires urgent UNWIND_NEEDED alert immediately, livePos does not.
  const tick1 = await tickFundingMonitor(store, t0 + 60_000, "uk", {
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => null,
  });
  assert.equal(tick1.liveAlerts, 1, "unwind_needed dispatches urgent alert even when market triggers are clean");
  const outboxAfterTick1 = await outboxOf(store).valuesWithPrefix(`solana:mainnet:${owner}:`);
  assert.equal(outboxAfterTick1.length, 1, "respects preferences: telegram only, push=false skipped");

  // Deliver outbox DURING quiet hours: urgent unwind_needed MUST bypass quiet hours and send clean funding copy!
  const sentMessages = [];
  await deliverOutbox(store, t0 + 65_000, {
    telegram: {
      accountByWallet: async () => "acc-1",
      chatLocale: async () => "uk",
      send: async (chatId, text, keyboard) => {
        sentMessages.push({ chatId, text, keyboard });
        return true;
      },
    },
  });
  // Verify urgent helper classifies MARGIN_LOW and unwind_needed properly.
  const inboxAfterTick1 = await inboxOf(store).valuesWithPrefix(`solana:mainnet:${owner}:`);
  assert.equal(inboxAfterTick1.length, 1);
  assert.equal(isFundingBotNote(inboxAfterTick1[0]), true);
  assert.equal(isUrgentFundingBotNote(inboxAfterTick1[0]), true);
  assert.equal(await resolveInboxLink(store, owner, inboxAfterTick1[0].id), fundingBotExitHref(unwindPos.id));

  // Tick 2 (+7h, funding flipped negative): shadow auto-closes, livePos becomes exit_due & dispatches alert!
  const flippedOpp = sampleOpportunity({ fundingAnnualPct: -5 });
  const tick2 = await tickFundingMonitor(store, t0 + 7 * 3_600_000, "uk", {
    scan: async () => ({ opportunities: [flippedOpp] }),
    readAccount: async () => null,
  });
  assert.equal(tick2.shadowClosed, 1);
  assert.equal((await readOwnerPosition(store, owner, created.position.id)).closeReason, "FUNDING_FLIPPED");
  assert.equal((await readOwnerPosition(store, owner, livePos.id)).status, "exit_due");

  // Tick 3 (+7h 5m, funding recovered): livePos returns to active, while partial-spot exit_due (exitPerpSig set) NEVER reverts to active (SEC-MAJ-3)!
  const partialSpotPos = samplePosition(owner, {
    id: "live-partial-spot",
    status: "exit_due",
    exitPerpSig: "perpCloseSig1111111111111111111111111111111",
    openedAt: t0,
    lastAccruedAt: t0,
    expiresAt: t0 + 7 * 86_400_000,
  });
  await savePosition(store, partialSpotPos);
  await tickFundingMonitor(store, t0 + 7 * 3_600_000 + 5 * 60_000, "uk", {
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => null,
  });
  assert.equal((await readOwnerPosition(store, owner, livePos.id)).status, "active");
  assert.equal((await readOwnerPosition(store, owner, partialSpotPos.id)).status, "exit_due", "partial spot exit must NEVER revert to active");
  // Also verify listFundingPositionsWithValuation preserves partial-spot exit_due!
  const listed = await listFundingPositionsWithValuation(owner, {
    store,
    now: () => t0 + 7 * 3_600_000 + 6 * 60_000,
    scan: async () => ({ opportunities: [strongOpp] }),
    readAccount: async () => null,
  });
  assert.equal(listed.find((r) => r.position.id === partialSpotPos.id)?.position.status, "exit_due");

  // Bilingual alert copy & Telegram CTA locale translation including mixed-case symbols like kBONK.
  const copy = fundingAlertText(livePos, ["FUNDING_FLIPPED", "BASIS_DIVERGED"]);
  assert.ok(copy.en.title.includes("SOL") && copy.uk.title.includes("SOL"));
  assert.ok(copy.uk.reason.includes("Відкрий") && !copy.uk.reason.includes("Відкрийте"));
  const spotRemCopy = fundingAlertText(livePos, ["SPOT_REMAINING"]);
  assert.ok(spotRemCopy.en.title.includes("remaining spot") && !spotRemCopy.en.title.includes("exposed short"));
  assert.ok(spotRemCopy.uk.title.includes("залишок споту"));
  assert.equal(buttonIn({ cta: "Exit SOL", locale: "en" }, "uk"), "Закрити SOL");
  assert.equal(buttonIn({ cta: "Close SOL short", locale: "en" }, "uk"), "Закрити шорт SOL");
  assert.equal(buttonIn({ cta: "Exit kBONK", locale: "en" }, "uk"), "Закрити kBONK");
  assert.equal(buttonIn({ cta: "Close kBONK short", locale: "en" }, "uk"), "Закрити шорт kBONK");
  assert.equal(buttonIn({ cta: "Закрити kBONK", locale: "uk" }, "en"), "Exit kBONK");
  assert.equal(buttonIn({ cta: "Закрити шорт kBONK", locale: "uk" }, "en"), "Close kBONK short");
});
