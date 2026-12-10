// Run from repo root: node --test lib/futures-agent/twap.test.mjs
//
// Time-sliced entries (TWAP) inside the perpetuals agent: terms validation, backwards-compatible serialization,
// deterministic slicing with interval and price-limit gates, atomic TP/SL refresh on every slice, mid-TWAP stop-out
// returning remaining funds home without re-entering, confirmation-timeout reconciliation preventing double-fills,
// emergency-stop behavior, watchdog journal integration, and AgentCard projection.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

import { createMemoryGuardStore } from "../guard/store.ts";
import { agentJournal } from "../mandate/tick.server.ts";
import { readKnownAgentEvidence } from "../mandate/watchdog.server.ts";
import { stepData } from "../phoenix/orders.ts";
import { legacyView, readV1 } from "../solana/v1-tx.ts";
import { futuresAccountsOf } from "./accounts.ts";
import { futuresRefusal } from "./bounds.ts";
import { nextMove } from "./decide.ts";
import { newRecord, readRecord, recordKey, signaturesOf } from "./record.ts";
import { runOne } from "./run.server.ts";
import { cardOf } from "./service.server.ts";
import { termEndSeconds, termsFromJson, termsJson, termsRefusal, twapRefusal } from "./terms.ts";

/* CoinGecko's price, as the price check before an entry reads it: here the market's own mark, read now. */
const withReference = (deps) => ({
  reference: async () => {
    const live = deps.live ? await deps.live() : null;
    const markUsd = live?.market?.markUsd;
    return markUsd ? { priceUsd: markUsd, at: deps.now(), source: "coingecko.price" } : null;
  },
  ...deps,
});
const runChecked = (record, deps) => runOne(record, withReference(deps));

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const human = new PublicKey(FIX.human);
const NOW_MS = 1_800_000_000_000;
const NOW = BigInt(NOW_MS / 1000);
const ENV = { RYNTRA_AGENT_MANDATE: "mainnet" };

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const agentKey = new PublicKey(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
const key = { mode: "env", keyRef: null, sign: async (message) => new Uint8Array(sign(null, Buffer.from(message), privateKey)) };

const accounts = futuresAccountsOf(new PublicKey(FIX.settings), human, 1n, FIX.vaultIndex);
const FLIGHT = "F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W";
const MARKET = { ...FIX.market, prevDayMarkUsd: FIX.market.markUsd * 0.98, maxLeverage: 25, active: true };

const ix = (json) =>
  new TransactionInstruction({
    programId: new PublicKey(json.programId),
    keys: json.keys.map((entry) => ({ pubkey: new PublicKey(entry.pubkey === FIX.agent ? agentKey.toBase58() : entry.pubkey), isSigner: entry.isSigner, isWritable: entry.isWritable })),
    data: Buffer.from(json.data, "base64"),
  });

function phoenix(over = {}) {
  const like = { market: ix(FIX.open.instructions[0]), positionConditional: ix(FIX.open.instructions[1]), cancelConditional: ix(FIX.close.instructions[1]) };
  return {
    market: async () => MARKET,
    builder: () => FIX.builder,
    flightRoot: async () => FIX.flightRoot,
    buildRegister: async () => null,
    sendRegister: async () => ({ ok: false, status: 0 }),
    deposit: async () => [],
    createConditional: async () => null,
    withdraw: async () => FIX.withdraw.map(ix),
    steps: async ({ steps }) =>
      steps.map((step) => {
        const template = like[step.ix];
        const data = template.programId.toBase58() === FLIGHT ? Buffer.concat([template.data.subarray(0, 8), Buffer.from(stepData(step))]) : Buffer.from(stepData(step));
        return new TransactionInstruction({ programId: template.programId, keys: template.keys, data });
      }),
    ...over,
  };
}

function makeChain(over = {}) {
  const sent = [];
  return {
    sent,
    accounts: async () => [],
    blockhash: async () => ({ blockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi", lastValidBlockHeight: 1 }),
    seconds: async () => NOW,
    simulate: async () => ({ err: null, units: 300_000, loaded: 2_000_000, logs: [] }),
    send: async (bytes) => {
      sent.push(bytes);
      return getBase58Decoder().decode(readV1(bytes).signatures[0]);
    },
    confirm: async () => "landed",
    ...over,
  };
}

function makeTwapTerms(over = {}) {
  return {
    human,
    agent: agentKey,
    symbol: "SOL",
    marginMicro: 100_000_000n, // $100
    leverage: 4, // $400 notional (~$100 per slice across 4 slices)
    stopPercent: 5,
    takePercent: 15,
    side: "long",
    expiresAt: termEndSeconds(NOW, 3_600), // 1h
    twap: {
      slices: 4,
      intervalSeconds: 300, // 5m
      priceLimitUsd: MARKET.markUsd * 1.02,
      slippageBps: 75,
    },
    ...over,
  };
}

const traderNow = (over = {}) => ({
  delegate: "agent",
  swapLocked: true,
  collateralMicro: 100_000_000n,
  positionLots: 0n,
  entryUsd: null,
  conditionals: 0,
  conditionalIndexes: [],
  freeMicro: 100_000_000n,
  ...over,
});

const saved = async (store) => readRecord(await store.collection("agentMandates").get(recordKey("mainnet", human.toBase58(), accounts.policy.toBase58())));

test("TWAP terms validation and JSON round-trip stay strict and backwards-compatible", () => {
  const valid = makeTwapTerms();
  assert.equal(termsRefusal(valid, NOW, 25), null);
  const parsed = termsFromJson(termsJson(valid));
  assert.ok(parsed && parsed.twap);
  assert.deepEqual(parsed.twap, valid.twap);

  /* Legacy non-TWAP JSON still parses cleanly. */
  const legacy = { ...valid, twap: undefined };
  const legacyParsed = termsFromJson(termsJson(legacy));
  assert.ok(legacyParsed && legacyParsed.twap === undefined);

  assert.match(termsRefusal(makeTwapTerms({ twap: { slices: 1, intervalSeconds: 300, priceLimitUsd: null, slippageBps: 50 } }), NOW, 25), /2 slices/);
  assert.match(termsRefusal(makeTwapTerms({ twap: { slices: 4, intervalSeconds: 30, priceLimitUsd: null, slippageBps: 50 } }), NOW, 25), /1 minute/);
  assert.match(termsRefusal(makeTwapTerms({ marginMicro: 2_000_000n, leverage: 1, twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: null, slippageBps: 50 } }), NOW, 25), /one dollar/);
  assert.match(termsRefusal(makeTwapTerms({ expiresAt: NOW + 600n, twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: null, slippageBps: 50 } }), NOW, 25), /before the last slice/);
  assert.match(termsRefusal(makeTwapTerms({ twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: -5, slippageBps: 50 } }), NOW, 25), /positive/);
});

test("TWAP executes slice 1, respects interval and priceLimit, then executes slice 2 with atomic TP/SL refresh", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  let nowMs = NOW_MS;
  const journal = agentJournal(() => store, () => undefined);
  const initial = newRecord(agent, nowMs - 10_000);
  await store.collection("agentMandates").set(recordKey("mainnet", initial.owner, accounts.policy.toBase58()), initial);

  /* Pass 1: Slice 1 opens 1/4 of target notional. */
  const c1 = makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const line1 = await runChecked(initial, {
    env: ENV,
    now: () => nowMs,
    chain: c1,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: traderNow(), market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
  });
  assert.equal(line1.move, "open");
  assert.equal(line1.outcome, "sent");
  const after1 = await saved(store);
  assert.equal(after1.twap.doneSlices, 1);
  assert.equal(after1.twap.lastSliceAt, nowMs);
  assert.equal(after1.actions.at(-1).note, "1/4");
  const lotsAfter1 = BigInt(after1.opened.lots);
  assert.ok(lotsAfter1 > 0n);

  /* Pass 2: 2 minutes later (< 5m interval) -> holds cleanly without sending. */
  nowMs += 120_000;
  const c2 = makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const line2 = await runChecked(after1, {
    env: ENV,
    now: () => nowMs,
    chain: c2,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: lotsAfter1, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [2], freeMicro: 75_000_000n }),
      market: MARKET,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(line2.move, "hold");
  assert.equal(c2.sent.length, 0);

  /* Pass 3: 5 minutes after slice 1, but mark price above priceLimitUsd -> holds with note "priceLimit". */
  nowMs += 200_000;
  const highMarket = { ...MARKET, markUsd: terms.twap.priceLimitUsd * 1.03 };
  const line3 = await runChecked(await saved(store), {
    env: ENV,
    now: () => nowMs,
    chain: c2,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: lotsAfter1, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [2], freeMicro: 75_000_000n }),
      market: highMarket,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(line3.move, "hold");
  assert.equal(line3.note, "priceLimit");
  assert.equal((await saved(store)).note, "priceLimit");

  /* Pass 4: Price returns under limit -> executes Slice 2, cancelling old conditional [2] and placing refreshed TP/SL in 1 tx. */
  const c4 = makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const lowerMark = MARKET.markUsd * 0.99;
  const line4 = await runChecked(await saved(store), {
    env: ENV,
    now: () => nowMs,
    chain: c4,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: lotsAfter1, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [2], freeMicro: 75_000_000n }),
      market: { ...MARKET, markUsd: lowerMark },
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(line4.move, "slice");
  assert.equal(line4.outcome, "sent");
  assert.equal(c4.sent.length, 1);
  const parsed4 = readV1(c4.sent[0]).view;
  assert.equal(parsed4.instructions.length, 3, "market slice + cancel old conditional + fresh blended conditional");
  const after4 = await saved(store);
  assert.equal(after4.twap.doneSlices, 2);
  assert.equal(after4.actions.at(-1).kind, "slice");
  assert.equal(after4.actions.at(-1).note, "2/4");
  assert.ok(after4.opened.entryUsd < MARKET.markUsd && after4.opened.entryUsd > lowerMark, "blended entry sits between slice 1 and slice 2");

  /* Watchdog recognizes BOTH open and slice signatures from the journal and record. */
  const known = await readKnownAgentEvidence(store, "mainnet");
  const sigs = signaturesOf(after4);
  assert.equal(sigs.length, 2);
  for (const s of sigs) assert.ok(known.signatures.has(s), "watchdog knows slice signature");

  /* Emergency stop pauses slice 3, while missing TP/SL still protects! */
  nowMs += 310_000;
  const c5 = makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const paused = await runChecked(after4, {
    env: { ...ENV, RYNTRA_PHOENIX_ORDERS: "closed" },
    now: () => nowMs,
    chain: c5,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: BigInt(after4.opened.lots), entryUsd: after4.opened.entryUsd, conditionals: 1, conditionalIndexes: [3], freeMicro: 50_000_000n }),
      market: MARKET,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(paused.note, "paused");
  assert.equal(c5.sent.length, 0);

  const protect = await runChecked(await saved(store), {
    env: { ...ENV, RYNTRA_PHOENIX_ORDERS: "closed" },
    now: () => nowMs,
    chain: c5,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: BigInt(after4.opened.lots), entryUsd: after4.opened.entryUsd, conditionals: 0, conditionalIndexes: [], freeMicro: 50_000_000n }),
      market: MARKET,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(protect.move, "protect");
  assert.equal(protect.outcome, "sent");

  /* AgentCard exposes live TWAP schedule and progress. */
  const card = await cardOf(after4, {
    chain: { accounts: async () => [null, null] },
    phoenix: { market: async () => MARKET },
  });
  assert.ok(card && card.twap);
  assert.equal(card.twap.slices, 4);
  assert.equal(card.twap.doneSlices, 2);
  assert.equal(card.twap.intervalSeconds, 300);
  assert.equal(card.twap.pending, false);
  assert.equal(card.twap.nextSliceAt, after4.twap.lastSliceAt + 300_000);
});

test("TWAP: a slice with no CoinGecko price to check against still runs, and the schedule goes on", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  let nowMs = NOW_MS;
  const journal = agentJournal(() => store, () => undefined);
  const initial = newRecord(agent, nowMs - 10_000);
  await store.collection("agentMandates").set(recordKey("mainnet", initial.owner, accounts.policy.toBase58()), initial);
  const pass = (record, trader) =>
    runOne(record, {
      env: ENV,
      now: () => nowMs,
      chain: makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) }),
      phoenix: phoenix(),
      store,
      key,
      journal,
      reference: async () => null,
      live: async () => ({ trader, market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
    });
  const line1 = await pass(initial, traderNow());
  assert.equal(line1.move, "open");
  assert.equal(line1.outcome, "sent");
  const after1 = await saved(store);
  assert.equal(after1.twap.doneSlices, 1);
  assert.equal(after1.decisions.at(-1).code, "TOOK_UNCHECKED");
  /* The next slice, its interval past, CoinGecko still silent: it runs. */
  nowMs += 5 * 60_000 + 1_000;
  const lots1 = BigInt(after1.opened.lots);
  const line2 = await pass(after1, traderNow({ positionLots: lots1, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [2], freeMicro: 75_000_000n }));
  assert.equal(line2.move, "slice");
  assert.equal(line2.outcome, "sent");
  const secondSlice = await saved(store);
  assert.equal(secondSlice.twap.doneSlices, 2);
  assert.equal(secondSlice.decisions.at(-1).code, "TOOK_UNCHECKED");
});

test("mid-TWAP stop-out closes out and returns remaining USDC home without ever re-entering", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  const nowMs = NOW_MS + 600_000;
  const journal = agentJournal(() => store, () => undefined);
  const midRecord = {
    ...newRecord(agent, NOW_MS),
    opened: { side: "long", lots: "100", entryUsd: MARKET.markUsd, stopUsd: MARKET.markUsd * 0.95, takeUsd: MARKET.markUsd * 1.15, at: NOW_MS },
    twap: { side: "long", totalSlices: 4, doneSlices: 2, lastSliceAt: NOW_MS + 300_000, targetNotionalMicro: "388000000", pendingSignature: null },
  };
  await store.collection("agentMandates").set(recordKey("mainnet", midRecord.owner, accounts.policy.toBase58()), midRecord);

  const c = makeChain({ seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  /* Position was stopped out on Phoenix -> positionLots is now 0n while 80 USDC remains free. */
  const line = await runChecked(midRecord, {
    env: ENV,
    now: () => nowMs,
    chain: c,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: 0n, freeMicro: 30_000_000n, collateralMicro: 30_000_000n }),
      market: MARKET,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(line.move, "withdraw", "sends remaining funds home immediately instead of opening slice 3");
  assert.equal(line.outcome, "sent");
  const after = await saved(store);
  assert.equal(after.status, "returning");
  assert.equal(after.closed.reason, "leg");
});

test("unknown slice confirmation blocks duplicate slicing until chain confirms landed or failed", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  let nowMs = NOW_MS;
  const journal = agentJournal(() => store, () => undefined);
  const initial = newRecord(agent, nowMs - 10_000);
  await store.collection("agentMandates").set(recordKey("mainnet", initial.owner, accounts.policy.toBase58()), initial);

  /* Confirmation times out ("unknown") on slice 1. */
  const cUnknown = makeChain({ confirm: async () => "unknown", seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const line1 = await runChecked(initial, {
    env: ENV,
    now: () => nowMs,
    chain: cUnknown,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: traderNow(), market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
  });
  assert.equal(line1.move, "open");
  assert.equal(line1.outcome, "sent");
  const pendingRec = await saved(store);
  assert.equal(pendingRec.twap.doneSlices, 0, "doneSlices does not advance while confirmation is unknown");
  assert.ok(pendingRec.twap.pendingSignature, "pendingSignature recorded");

  /* Next pass while still unknown -> holds without sending a duplicate slice! */
  nowMs += 60_000;
  const cStill = makeChain({ confirm: async () => "unknown", seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const line2 = await runChecked(pendingRec, {
    env: ENV,
    now: () => nowMs,
    chain: cStill,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: traderNow(), market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
  });
  assert.equal(line2.move, "hold");
  assert.equal(line2.note, "pendingSlice");
  assert.equal(cStill.sent.length, 0, "never double-sends while previous slice is unconfirmed");

  /* Confirmation later reports landed -> reconciles doneSlices=1 and clears pendingSignature. */
  nowMs += 60_000;
  const cLanded = makeChain({ confirm: async () => "landed", seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const line3 = await runChecked(await saved(store), {
    env: ENV,
    now: () => nowMs,
    chain: cLanded,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: traderNow({ positionLots: 65n, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [1], freeMicro: 75_000_000n }), market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
  });
  assert.equal(line3.move, "hold", "interval just started from reconciled slice 1");
  const reconciled = await saved(store);
  assert.equal(reconciled.twap.doneSlices, 1);
  assert.equal(reconciled.twap.pendingSignature, null);
  assert.equal(reconciled.opened.lots, "65");
});

test("anti-overshoot holds when on-chain position already reached 98%+ of target notional", () => {
  const terms = makeTwapTerms({ marginMicro: 100_000_000n, leverage: 4 });
  const move = nextMove(terms, {
    nowSeconds: NOW + 600n,
    nowMs: NOW_MS + 600_000,
    status: "working",
    opened: { side: "long", lots: 385n, entryUsd: 100, stopUsd: 95, takeUsd: 115, at: NOW_MS },
    twap: { side: "long", totalSlices: 4, doneSlices: 3, lastSliceAt: NOW_MS, targetNotionalMicro: 388_000_000n, pendingSignature: null },
    positionLots: 385n, // 385 * 0.01 * $100 = $385 >= 98% of $388
    entryUsd: 100,
    conditionals: 1,
    freeMicro: 25_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "agent",
    market: { markUsd: 100, prevDayMarkUsd: 99, units: { tickSize: 100, baseLotsDecimals: 2 }, maxLeverage: 25 },
  });
  assert.deepEqual(move, { kind: "hold" });
});

test("TWAP slice 2..N runs when traderNowOf reports freeMicro = 0n and live collateralMicro holds margin (C1)", () => {
  const terms = makeTwapTerms({
    marginMicro: 100_000_000n,
    leverage: 4,
    twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: null, slippageBps: 75 },
  });
  /* Real traderNowOf() ALWAYS returns freeMicro: 0n while any position is open; collateralMicro holds total collateral. */
  const move = nextMove(terms, {
    nowSeconds: NOW + 600n,
    nowMs: NOW_MS + 600_000,
    status: "working",
    opened: { side: "long", lots: 97n, entryUsd: 100, stopUsd: 95, takeUsd: 115, at: NOW_MS },
    twap: { side: "long", totalSlices: 4, doneSlices: 1, lastSliceAt: NOW_MS, targetNotionalMicro: 388_000_000n, pendingSignature: null },
    positionLots: 97n,
    entryUsd: 100,
    conditionals: 1,
    freeMicro: 0n,
    collateralMicro: 100_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "agent",
    market: { markUsd: 100, prevDayMarkUsd: 99, units: { tickSize: 100, baseLotsDecimals: 2 }, maxLeverage: 25 },
  });
  assert.equal(move.kind, "slice", "slice 2 executes using live collateralMicro even when withdrawable freeMicro is 0n");
  assert.equal(move.sliceIndex, 2);
  assert.ok(move.lots >= 90n && move.lots <= 98n);
});

test("TWAP sub-cent precision, priceLimit worst-price clamp, OPEN_ROOM_BPS refusal, and delegate=vault wait (M4 + m1)", () => {
  /* Sub-cent BONK-style market ($0.00001234, baseLotsDecimals = -3). */
  const bonkUnits = { tickSize: 1, baseLotsDecimals: -3 };
  const terms = makeTwapTerms({
    symbol: "BONK",
    marginMicro: 100_000_000n,
    leverage: 2,
    twap: { slices: 4, intervalSeconds: 300, priceLimitUsd: 0.0000124, slippageBps: 500 },
  });
  const move = nextMove(terms, {
    nowSeconds: NOW + 60n,
    nowMs: NOW_MS + 60_000,
    status: "working",
    opened: null,
    twap: { side: "long", totalSlices: 4, doneSlices: 0, lastSliceAt: null, targetNotionalMicro: 194_000_000n, pendingSignature: null },
    positionLots: 0n,
    entryUsd: null,
    conditionals: 0,
    freeMicro: 100_000_000n,
    collateralMicro: 100_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "agent",
    market: { markUsd: 0.00001234, prevDayMarkUsd: 0.000012, units: bonkUnits, maxLeverage: 10 },
  });
  assert.equal(move.kind, "open");
  assert.ok(move.lots > 3_900n && move.lots < 4_000n, `expected ~3930 BONK lots (~$48.50), got ${move.lots}`);
  /* worstTicks must be clamped to priceLimitUsd ($0.0000124), NOT +500 bps above mark ($0.00001296)! */
  const worstUsd = (Number(move.worstTicks) * bonkUnits.tickSize) / 1e6 / 10 ** -bonkUnits.baseLotsDecimals;
  assert.ok(worstUsd <= 0.0000125, `worstUsd ${worstUsd} exceeded priceLimitUsd`);

  /* OPEN_ROOM_BPS check: $2 margin * 2x = $4 gross -> $3.88 net / 4 slices = $0.97 < $1 -> refused! */
  const tightRefusal = twapRefusal({ slices: 4, intervalSeconds: 60, priceLimitUsd: null, slippageBps: 50 }, 2_000_000n, 2, 3_600n);
  assert.ok(tightRefusal && /one dollar/i.test(tightRefusal));

  /* Delegate revoked back to vault while position open -> waits cleanly (herClose). */
  const waitMove = nextMove(terms, {
    nowSeconds: NOW + 600n,
    nowMs: NOW_MS + 600_000,
    status: "working",
    opened: { side: "long", lots: 3930n, entryUsd: 0.00001234, stopUsd: 0.0000117, takeUsd: 0.0000142, at: NOW_MS },
    twap: { side: "long", totalSlices: 4, doneSlices: 1, lastSliceAt: NOW_MS, targetNotionalMicro: 194_000_000n, pendingSignature: null },
    positionLots: 3930n,
    entryUsd: 0.00001234,
    conditionals: 1,
    freeMicro: 0n,
    collateralMicro: 100_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "vault",
    market: { markUsd: 0.00001234, prevDayMarkUsd: 0.000012, units: bonkUnits, maxLeverage: 10 },
  });
  assert.deepEqual(waitMove, { kind: "wait", reason: "herClose" });
});

test("TWAP persists pendingSignature before broadcast and never re-enters if landed slice 1 stopped out (C3)", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  let nowMs = NOW_MS;
  const journal = agentJournal(() => store, () => undefined);
  const initial = newRecord(agent, nowMs - 10_000);
  await store.collection("agentMandates").set(recordKey("mainnet", initial.owner, accounts.policy.toBase58()), initial);

  /* RPC send() throws timeout after broadcast -> pendingSignature MUST already be persisted via beforeSend! */
  const cThrow = makeChain({
    send: async () => {
      const mid = await saved(store);
      assert.ok(mid.twap.pendingSignature, "pendingSignature persisted BEFORE chain.send()");
      throw new Error("RPC send timeout");
    },
    seconds: async () => BigInt(Math.floor(nowMs / 1000)),
  });
  const line1 = await runChecked(initial, {
    env: ENV,
    now: () => nowMs,
    chain: cThrow,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: traderNow(), market: MARKET, vaultUsdcMicro: 0n, traderThere: true }),
  });
  assert.equal(line1.outcome, "failed");
  const afterTimeout = await saved(store);
  assert.ok(afterTimeout.twap.pendingSignature, "pendingSignature preserved after RPC send timeout");

  /* Next pass: single-shot status() confirms landed, yet positionLots is already 0n (stopped out!) -> returns funds, NEVER re-enters! */
  nowMs += 60_000;
  const cStopped = makeChain({
    status: async () => "landed",
    seconds: async () => BigInt(Math.floor(nowMs / 1000)),
  });
  const line2 = await runChecked(afterTimeout, {
    env: ENV,
    now: () => nowMs,
    chain: cStopped,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({
      trader: traderNow({ positionLots: 0n, freeMicro: 30_000_000n, collateralMicro: 30_000_000n }),
      market: MARKET,
      vaultUsdcMicro: 0n,
      traderThere: true,
    }),
  });
  assert.equal(line2.move, "withdraw", "landed-then-stopped slice transitions directly to returning without re-entering");
  const afterStop = await saved(store);
  assert.equal(afterStop.status, "returning");
  assert.equal(afterStop.closed.reason, "leg");
});

test("TWAP reconcilePendingSlice re-reads post-landing facts and never expires blindly while RPC is unread (R2 MAJ-2)", async () => {
  const terms = makeTwapTerms();
  const agent = { terms, ...accounts };
  const store = createMemoryGuardStore();
  let nowMs = NOW_MS;
  const journal = agentJournal(() => store, () => undefined);
  const initial = newRecord(agent, nowMs - 10_000);
  const pendingRec = {
    ...initial,
    twap: {
      ...initial.twap,
      pendingSignature: "5".repeat(88),
      pendingAt: nowMs - 30_000,
      pendingSliceIndex: 1,
    },
  };
  await store.collection("agentMandates").set(recordKey("mainnet", pendingRec.owner, accounts.policy.toBase58()), pendingRec);

  /* Race: first factsOf() returns stale 0n lots BEFORE chain.status() confirms "landed"; post-landing factsOf() sees 65n lots! */
  let liveReads = 0;
  const cRace = makeChain({
    status: async () => "landed",
    seconds: async () => BigInt(Math.floor(nowMs / 1000)),
  });
  const line = await runChecked(pendingRec, {
    env: ENV,
    now: () => nowMs,
    chain: cRace,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => {
      liveReads += 1;
      if (liveReads === 1) {
        return { trader: traderNow({ positionLots: 0n }), market: MARKET, vaultUsdcMicro: 0n, traderThere: true };
      }
      return {
        trader: traderNow({ positionLots: 65n, entryUsd: MARKET.markUsd, conditionals: 1, conditionalIndexes: [1], freeMicro: 0n, collateralMicro: 100_000_000n }),
        market: MARKET,
        vaultUsdcMicro: 0n,
        traderThere: true,
      };
    },
  });
  assert.equal(liveReads, 2, "re-read live facts AFTER chain.status confirmed landing");
  assert.equal(line.move, "hold", "healthy Slice 1 stays working, never falsely closed");
  const afterRace = await saved(store);
  assert.equal(afterRace.status, "working");
  assert.equal(afterRace.closed, null);
  assert.equal(afterRace.opened.lots, "65");
  assert.equal(afterRace.twap.doneSlices, 1);
  assert.equal(afterRace.twap.pendingSignature, null);

  /* Unread RPC past 180s expiry must NOT clear pendingSignature blindly! */
  const agedRec = {
    ...initial,
    twap: {
      ...initial.twap,
      pendingSignature: "6".repeat(88),
      pendingAt: nowMs - 300_000,
      pendingSliceIndex: 1,
    },
  };
  await store.collection("agentMandates").set(recordKey("mainnet", agedRec.owner, accounts.policy.toBase58()), agedRec);
  const cUnread = makeChain({ status: async () => "unknown", seconds: async () => BigInt(Math.floor(nowMs / 1000)) });
  const lineUnread = await runChecked(agedRec, {
    env: ENV,
    now: () => nowMs,
    chain: cUnread,
    phoenix: phoenix(),
    store,
    key,
    journal,
    live: async () => ({ trader: null, market: MARKET, vaultUsdcMicro: 0n, traderThere: null }),
  });
  assert.equal(lineUnread.move, "wait");
  const stillPending = await saved(store);
  assert.equal(stillPending.twap.pendingSignature, "6".repeat(88), "aged pendingSignature is kept while RPC trader state is unread");
});

test("TWAP worstTicks rounds inward within priceLimitUsd and bounds.ts rejects excessive legacy priority fees (R2 MIN-1 & MIN-2)", () => {
  /* Tick size = $0.10 (tickSize=1000, baseLotsDecimals=2 -> $0.001*100? Actually ticks * 1000 / 1e6 * 10^2 = ticks * 0.1). */
  const units = { tickSize: 1000, baseLotsDecimals: 2 };
  const longTerms = makeTwapTerms({
    marginMicro: 100_000_000n,
    leverage: 2,
    side: "long",
    twap: { slices: 2, intervalSeconds: 300, priceLimitUsd: 100.05, slippageBps: 500 },
  });
  const longMove = nextMove(longTerms, {
    nowSeconds: NOW + 60n,
    nowMs: NOW_MS + 60_000,
    status: "working",
    opened: null,
    twap: { side: "long", totalSlices: 2, doneSlices: 0, lastSliceAt: null, targetNotionalMicro: 194_000_000n, pendingSignature: null },
    positionLots: 0n,
    entryUsd: null,
    conditionals: 0,
    freeMicro: 100_000_000n,
    collateralMicro: 100_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "agent",
    market: { markUsd: 100, prevDayMarkUsd: 99, units, maxLeverage: 25 },
  });
  assert.equal(longMove.kind, "open");
  const longWorstUsd = (Number(longMove.worstTicks) * units.tickSize * 10 ** units.baseLotsDecimals) / 1e6;
  assert.ok(longWorstUsd <= 100.05, `long worstUsd ${longWorstUsd} must not exceed priceLimitUsd 100.05`);

  const shortTerms = makeTwapTerms({
    marginMicro: 100_000_000n,
    leverage: 2,
    side: "short",
    twap: { slices: 2, intervalSeconds: 300, priceLimitUsd: 99.95, slippageBps: 500 },
  });
  const shortMove = nextMove(shortTerms, {
    nowSeconds: NOW + 60n,
    nowMs: NOW_MS + 60_000,
    status: "working",
    opened: null,
    twap: { side: "short", totalSlices: 2, doneSlices: 0, lastSliceAt: null, targetNotionalMicro: 194_000_000n, pendingSignature: null },
    positionLots: 0n,
    entryUsd: null,
    conditionals: 0,
    freeMicro: 100_000_000n,
    collateralMicro: 100_000_000n,
    vaultUsdcMicro: 0n,
    delegate: "agent",
    market: { markUsd: 100, prevDayMarkUsd: 101, units, maxLeverage: 25 },
  });
  assert.equal(shortMove.kind, "open");
  const shortWorstUsd = (Number(shortMove.worstTicks) * units.tickSize * 10 ** units.baseLotsDecimals) / 1e6;
  assert.ok(shortWorstUsd >= 99.95, `short worstUsd ${shortWorstUsd} must not undercut priceLimitUsd 99.95`);

  /* Legacy ComputeBudget SetComputeUnitPrice exceeding AGENT_PRIORITY_FEE_CEILING_LAMPORTS is refused by futuresRefusal. */
  const agent = { terms: longTerms, ...accounts };
  const tx = new Transaction({ feePayer: agentKey, recentBlockhash: "GHtXQBsoZHVnNFa9YevAzFr17DJjgHXk3ycTKD5xD3Zi" }).add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 100_000_000 }),
  );
  const refusal = futuresRefusal(legacyView(tx), agent, { kind: "return", homeMicro: 10_000_000n, handBack: false });
  assert.ok(refusal && /priority fee/i.test(refusal), `expected priority fee refusal, got: ${refusal}`);
});
