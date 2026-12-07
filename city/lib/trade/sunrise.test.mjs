// Run from repo root: node --test city/lib/trade/sunrise.test.mjs
//
// A stock at the exchange's price from the card, through Sunrise's door, beside the swap engine. The door is a
// stand answering from a script (its shapes are `lib/core/venues/sunrise/lane.server.ts`'s); the transactions are real
// version-1 messages, signed with a key made here. Nothing reaches a network or a real wallet.
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign as ed25519Sign } from "node:crypto";
import test from "node:test";

import { getBase58Decoder } from "@solana/kit";

import { buildV1Wire, readV1, withV1Signature } from "../../../lib/solana/v1-tx.ts";
import { createEngine } from "./engine.ts";
import { choiceOf, exchangeFor, exchangeRoute, setTradeEnv, useTrade } from "./store.ts";
import {
  candidateOf,
  confirmSunrise,
  createSunriseDoor,
  exchangePair,
  followSunrise,
  parseSunriseRecord,
  prepareSunrise,
  signedCheck,
  standOf,
  sunriseDeadline,
  sunriseNoWorse,
  SUNRISE_FOLLOW_EVERY_MS,
} from "./sunrise.ts";
import { USDC } from "./tiles.ts";
import { TAKER_PRIVATE_KEY_PKCS8 } from "../../../app/api/solana/swap/golden/fixtures.mjs";
import { memoryAttempts, QUOTE, T0, TAKER, testClock } from "./test-fixtures.mjs";

const SOL = "So11111111111111111111111111111111111111112";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const BLOCKHASH = "11111111111111111111111111111111";
const LIMITS = { computeUnitLimit: 200_000, loadedAccountsDataSizeLimit: 262_144, priorityFeeLamports: 20_000n };
const KEY = "a".repeat(64);

function keypair() {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  return { address: getBase58Decoder().decode(new Uint8Array(spki.subarray(spki.length - 32))), privateKey: pair.privateKey };
}
const PERSON = { address: TAKER, privateKey: createPrivateKey({ key: Buffer.from(TAKER_PRIVATE_KEY_PKCS8, "base64"), format: "der", type: "pkcs8" }) };
const STRANGER = keypair();
const STOCK = keypair().address;
const ORDER_PROGRAM = keypair().address;
const ESCROW = keypair().address;

/** A version-1 transaction as Sunrise's `rfq-fill` sends one: paid and signed by the person, `extra` its order's data. */
const wireFor = (owner = PERSON.address, extra = 1) =>
  buildV1Wire({ owner, instructions: [{ programAddress: ORDER_PROGRAM, accounts: [{ address: owner, role: 3 }, { address: ESCROW, role: 1 }], data: new Uint8Array([extra, 2, 3]) }], blockhash: BLOCKHASH, lastValidBlockHeight: 500_000_000, limits: LIMITS });

/** The wallet's answer: the same bytes with `who`'s signature over their message. */
function signedBy(wire, who = PERSON) {
  const bytes = Buffer.from(wire, "base64");
  const signature = Uint8Array.from(ed25519Sign(null, Buffer.from(readV1(bytes).messageBytes), who.privateKey));
  return Buffer.from(withV1Signature(bytes, PERSON.address, signature)).toString("base64");
}

const WIRE = wireFor();
const CANDIDATE = { candidate: { venue: "sunrise", inRaw: "25000000", outRaw: "166000" }, wins: true, edgeBps: 42, feeBps: 50, midPriceUsd: "150.025", midPriceAt: "2026-12-01T15:00:00.000Z", expiresAt: null, estimatedDurationMs: 4_000 };
const orderBody = (now, changes = {}) => ({ ok: true, key: KEY, transactionBase64: WIRE, youPayRaw: "25000000", youGetRaw: "166000", feeBps: 50, expiresAt: new Date(now + 10_000).toISOString(), estimatedDurationMs: 4_000, filledInTransaction: false, programs: [ORDER_PROGRAM], ...changes });
const sent = (status, done, orders = [], txHash = "OpenTx111") => ({ ok: true, key: KEY, status, done, txHash, orders, shortRaw: null });
const order = (status, details = {}) => ({ orderId: "o1", type: "rfq", status, details: { openTxHash: "OpenTx111", ...details } });
const failure = (status, code) => ({ status, body: { error: { code, message: code } } });

/** A door answering from a script, by action: each answer `{ status, body }` or "network". Every request is recorded. */
function standDoor(script) {
  const calls = [];
  const queues = Object.fromEntries(Object.entries(script).map(([action, answers]) => [action, [...answers]]));
  const fetchStub = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, ...body });
    const queue = queues[body.action] ?? [];
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    if (!answer) throw new Error(`Nothing scripted for ${body.action}.`);
    if (answer === "network") throw new TypeError("fetch failed");
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => structuredClone(answer.body) };
  };
  return { door: createSunriseDoor(fetchStub, { timers: { set: () => 0, clear: () => {} } }), calls, actions: (action) => calls.filter((call) => call.action === action) };
}

function memoryRecords() {
  let current = null;
  const log = [];
  return { log, get current() { return current; }, store: { read: () => current, write: (record) => { current = record; log.push("WRITE"); }, clear: () => { current = null; log.push("CLEAR"); } } };
}

function flowScene(script, { sign } = {}) {
  const stand = standDoor(script);
  const clock = testClock(T0 + 1_000);
  const records = memoryRecords();
  const phases = [];
  const shown = [];
  const deps = {
    door: stand.door,
    sign: sign ?? (async (wire) => (shown.push(wire), { ok: true, signedWireBase64: signedBy(wire) })),
    records: records.store,
    now: clock.now,
    sleep: clock.sleep,
    onPhase: (phase) => phases.push(phase),
  };
  return { ...stand, clock, records, phases, shown, deps };
}

const INTENT = { side: "buy", inputMint: USDC.mint, outputMint: STOCK, amountRaw: "25000000", taker: PERSON.address };

/* ------------------------------------------------------------------ the rules, pure */

test("the door is asked only for USDC against a coin that can be a stock, either way", () => {
  assert.equal(exchangePair(USDC.mint, STOCK), true);
  assert.equal(exchangePair(STOCK, USDC.mint), true);
  for (const [a, b] of [[SOL, STOCK], [USDC.mint, SOL], [USDT, USDC.mint], [USDC.mint, USDC.mint], [STOCK, ESCROW]]) assert.equal(exchangePair(a, b), false, `${a} → ${b}`);
});

test("a candidate is trusted only as two whole amounts and a fee in bounds", () => {
  assert.deepEqual(candidateOf(CANDIDATE), CANDIDATE);
  assert.equal(candidateOf(null), null);
  assert.equal(candidateOf({ ...CANDIDATE, candidate: { ...CANDIDATE.candidate, outRaw: "0" } }), null);
  assert.equal(candidateOf({ ...CANDIDATE, candidate: { ...CANDIDATE.candidate, inRaw: "1.5" } }), null);
  assert.equal(candidateOf({ ...CANDIDATE, feeBps: 101 }), null);
  assert.equal(candidateOf({ ...CANDIDATE, wins: "yes" }), null);
});

test("the route is Sunrise only for the same choice, when it wins, was not set aside, and the wallet signs v1", () => {
  const ask = { key: "buy:a>b:1", candidate: CANDIDATE, asking: false, at: 1, aside: false };
  assert.equal(exchangeRoute(ask, "buy:a>b:1", true), CANDIDATE);
  assert.equal(exchangeRoute(ask, "buy:a>b:1", null), CANDIDATE, "no wallet yet: the price alone is shown");
  assert.equal(exchangeRoute(ask, "buy:a>b:1", false), null, "a wallet that cannot sign v1 trades on the engine");
  assert.equal(exchangeRoute(ask, "buy:a>b:2", true), null, "another amount");
  assert.equal(exchangeRoute({ ...ask, aside: true }, "buy:a>b:1", true), null);
  assert.equal(exchangeRoute({ ...ask, candidate: { ...CANDIDATE, wins: false } }, "buy:a>b:1", true), null, "the engine pays more or the same");
});

test("fresh bytes go to the wallet in the same press only when no worse: no more paid, no lower price, no higher fee", () => {
  const shown = orderBody(T0);
  assert.equal(sunriseNoWorse(shown, shown), true);
  assert.equal(sunriseNoWorse(shown, orderBody(T0, { youGetRaw: "166001" })), true);
  assert.equal(sunriseNoWorse(shown, orderBody(T0, { youGetRaw: "165999" })), false);
  assert.equal(sunriseNoWorse(shown, orderBody(T0, { youPayRaw: "25000001", youGetRaw: "166100" })), false, "never more paid");
  assert.equal(sunriseNoWorse(shown, orderBody(T0, { youPayRaw: "24990000", youGetRaw: "165934" })), true, "a buy rounded down at the same price");
  assert.equal(sunriseNoWorse(shown, orderBody(T0, { feeBps: 60 })), false);
});

test("the quote's time is read from Sunrise's own expiry, or its ten seconds when this clock is far from Sunrise's", () => {
  const at = T0;
  assert.equal(sunriseDeadline({ expiresAt: new Date(at + 9_000).toISOString() }, at), at + 9_000);
  assert.equal(sunriseDeadline({ expiresAt: new Date(at - 5_000).toISOString() }, at), at + 10_000);
  assert.equal(sunriseDeadline({ expiresAt: new Date(at + 3_600_000).toISOString() }, at), at + 10_000);
  assert.equal(sunriseDeadline({ expiresAt: null }, at), at + 10_000);
});

test("the wallet's answer: the very same message and only the person's valid signature added", async () => {
  const good = await signedCheck(WIRE, signedBy(WIRE), PERSON.address);
  assert.equal(good.ok, true);
  assert.equal(good.signature.length > 80, true);
  assert.equal((await signedCheck(WIRE, WIRE, PERSON.address)).code, "SIGNATURE_MISSING", "unsigned is not signed");
  assert.equal((await signedCheck(WIRE, signedBy(wireFor(PERSON.address, 9)), PERSON.address)).code, "WALLET_CHANGED", "another message");
  assert.equal((await signedCheck(WIRE, signedBy(WIRE, STRANGER), PERSON.address)).code, "SIGNATURE_INVALID", "a signature that is not hers");
  assert.equal((await signedCheck(WIRE, "not base64", PERSON.address)).code, "SIGNED_UNREADABLE");
  assert.equal((await signedCheck(WIRE, signedBy(WIRE), STRANGER.address)).code, "WALLET_CHANGED", "she is no signer of it");
});

test("where an order stands: landing, open, filled, partly filled, and not filled — the money back", () => {
  const trade = { signature: "Sig111", inputMint: USDC.mint, outputMint: STOCK, youPayRaw: "25000000", youGetRaw: "166000" };
  assert.deepEqual(standOf(sent("SUBMITTED", false), trade), { kind: "landing" });
  assert.deepEqual(standOf(sent("CONFIRMED", false, [order("OPEN")]), trade), { kind: "open" });
  const filled = standOf(sent("CONFIRMED", true, [order("FILLED", { fillTxHash: "FillTx", deliveredAmountRaw: "166200" })]), trade);
  assert.deepEqual(filled, { kind: "filled", fill: { link: "FillTx", inputMint: USDC.mint, outputMint: STOCK, inputRaw: "25000000", outputRaw: "166200", returnedRaw: null, partial: false } });
  const partial = standOf(sent("CONFIRMED", true, [order("PARTIALLY_FILLED", { fillTxHash: "FillTx", deliveredAmountRaw: "83000", returnedAmountRaw: "12500000" })]), trade);
  assert.deepEqual(partial.fill, { link: "FillTx", inputMint: USDC.mint, outputMint: STOCK, inputRaw: "12500000", outputRaw: "83000", returnedRaw: "12500000", partial: true });
  for (const [status, details, link] of [["CANCELLED", { cancelTxHash: "CancelTx" }, "CancelTx"], ["REFUNDED", { refundTxHash: "RefundTx" }, "RefundTx"], ["FAILED", {}, "OpenTx111"]]) {
    const back = standOf(sent("CONFIRMED", true, [order(status, details)]), trade);
    assert.equal(back.kind, "returned", status);
    assert.deepEqual([back.fill.link, back.fill.returnedRaw, back.fill.outputRaw], [link, "25000000", null], status);
  }
  const sale = standOf(sent("CONFIRMED", true, [], "SaleTx"), { ...trade, inputMint: STOCK, outputMint: USDC.mint });
  assert.equal(sale.kind, "filled", "a sale done as its order opened");
  assert.equal(sale.fill.link, "SaleTx");
});

test("the record of a sent order reads back only whole", () => {
  const record = { schema: "ryntra.sunrise.order", v: 1, key: KEY, taker: TAKER, signature: "Sig", signedBase64: WIRE, inputMint: USDC.mint, outputMint: STOCK, youPayRaw: "1", youGetRaw: "2", estimatedDurationMs: null, at: 1 };
  assert.deepEqual(parseSunriseRecord(JSON.stringify(record)), record);
  assert.equal(parseSunriseRecord(JSON.stringify({ ...record, key: "nope" })), null);
  assert.equal(parseSunriseRecord("{"), null);
  assert.equal(parseSunriseRecord(null), null);
});

/* ------------------------------------------------------------------ the flow over the door */

test("a buy end to end: order, the wallet signs the exact bytes, execute once, then the same status until filled", async () => {
  const now = T0 + 1_000;
  const scene = flowScene({
    order: [{ status: 200, body: orderBody(now) }],
    execute: [{ status: 202, body: sent("SUBMITTED", false) }],
    status: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }, { status: 200, body: sent("CONFIRMED", true, [order("FILLED", { fillTxHash: "FillTx", deliveredAmountRaw: "166000" })]) }],
  });
  const prepared = await prepareSunrise(INTENT, scene.deps);
  assert.equal(prepared.kind, "ready");
  assert.deepEqual(scene.actions("order")[0], { url: "/api/stocks/sunrise", action: "order", inputMint: USDC.mint, outputMint: STOCK, amountRaw: "25000000", person: PERSON.address });
  const outcome = await confirmSunrise({ intent: INTENT, order: prepared.order, receivedAt: prepared.receivedAt }, scene.deps);
  assert.equal(outcome.kind, "filled");
  assert.equal(outcome.fill.outputRaw, "166000");
  assert.deepEqual(scene.shown, [WIRE], "the wallet saw Sunrise's bytes, unchanged, once");
  assert.equal(scene.actions("execute").length, 1, "sent once");
  assert.equal(scene.actions("execute")[0].signedBase64, signedBy(WIRE));
  assert.equal(scene.actions("status").length, 2);
  assert.deepEqual(scene.phases, ["preparing", "wallet", "sending", "open"]);
  assert.deepEqual(scene.records.log, ["WRITE", "CLEAR"], "written before the send, let go at the end");
});

test("old bytes at the press are built fresh: no worse — the wallet at once; worse — the new figures, nothing signed", async () => {
  const now = T0 + 1_000;
  const shown = orderBody(now - 8_000, { expiresAt: new Date(now + 2_000).toISOString() });
  const same = flowScene({ order: [{ status: 200, body: orderBody(now) }], execute: [{ status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "166000" })]) }] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: shown, receivedAt: now - 8_000 }, same.deps)).kind, "filled");
  assert.equal(same.actions("order").length, 1);

  const worse = flowScene({ order: [{ status: 200, body: orderBody(now, { youGetRaw: "160000" }) }] });
  const outcome = await confirmSunrise({ intent: INTENT, order: shown, receivedAt: now - 8_000 }, worse.deps);
  assert.equal(outcome.kind, "review");
  assert.equal(outcome.order.youGetRaw, "160000");
  assert.equal(worse.shown.length, 0, "no wallet opened");
  assert.equal(worse.actions("execute").length, 0);
});

test("a wallet that changed the bytes, or signed with another key, is refused and nothing is sent", async () => {
  const now = T0 + 1_000;
  for (const sign of [async () => ({ ok: true, signedWireBase64: signedBy(wireFor(PERSON.address, 7)) }), async (wire) => ({ ok: true, signedWireBase64: signedBy(wire, STRANGER) })]) {
    const scene = flowScene({ execute: [{ status: 200, body: sent("CONFIRMED", true) }] }, { sign });
    const outcome = await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, scene.deps);
    assert.equal(outcome.kind, "refused");
    assert.equal(scene.actions("execute").length, 0);
    assert.equal(scene.records.current, null);
  }
});

test("the wallet says no: nothing sent; a wallet that cannot sign v1 lets the engine take the trade", async () => {
  const now = T0 + 1_000;
  const no = flowScene({}, { sign: async () => ({ ok: false, reason: "User rejected the request." }) });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, no.deps)).kind, "cancelled");
  const ledger = flowScene({}, { sign: async () => ({ ok: false, reason: "Ledger: transaction version not supported" }) });
  assert.deepEqual(await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, ledger.deps), { kind: "aside", code: "WALLET_NO_V1" });
  assert.equal(no.actions("execute").length + ledger.actions("execute").length, 0);
});

test("no answer to the send: the same signed bytes again — never a new quote, never a second signature", async () => {
  const now = T0 + 1_000;
  const scene = flowScene({
    order: [{ status: 200, body: orderBody(now) }],
    execute: ["network", { status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }],
    status: [failure(404, "SUNRISE_UNKNOWN"), { status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "166000" })]) }],
  });
  const outcome = await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, scene.deps);
  assert.equal(outcome.kind, "filled");
  assert.equal(scene.shown.length, 1, "signed once");
  assert.equal(scene.actions("order").length, 0, "no new quote");
  const executes = scene.actions("execute");
  assert.equal(executes.length, 2);
  assert.equal(executes[1].signedBase64, executes[0].signedBase64, "the very same bytes");
});

test("a 5xx from the door is read again; Sunrise's refusal of the order says nothing traded; a landed failure says the fee", async () => {
  const now = T0 + 1_000;
  const busy = flowScene({ execute: [failure(503, "HTTP_503")], status: [failure(502, "HTTP_502"), { status: 200, body: sent("CONFIRMED", true, [order("CANCELLED", { cancelTxHash: "CancelTx" })]) }] });
  const back = await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, busy.deps);
  assert.equal(back.kind, "returned");
  assert.equal(back.fill.returnedRaw, "25000000");
  assert.equal(busy.actions("execute").length, 1);

  const expired = flowScene({ execute: [failure(409, "SUNRISE_QUOTE_EXPIRED")] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, expired.deps)).kind, "nothing");
  assert.equal(expired.records.current, null);

  const landed = flowScene({ execute: [failure(409, "SUNRISE_TRANSACTION_FAILED")] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, landed.deps)).kind, "failed");

  const rate = flowScene({ execute: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }], status: [failure(409, "SUNRISE_RATE_LIMITED"), { status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "1" })]) }] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, rate.deps)).kind, "filled", "a limit on asking is no news of the order");
});

test("«nothing traded» only on Sunrise's own word: an expired execute, a 409 after it took the order, or a door gone after the bytes may have left keep the order — never a second one invited", async () => {
  const now = T0 + 1_000;
  const filled = { status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "166000" })]) };

  // 410 execution_expired says Sunrise stopped tracking, not that nothing traded («check the transaction before another trade»).
  const expired = flowScene({ execute: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }], status: [failure(409, "SUNRISE_EXECUTION_EXPIRED"), filled] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, expired.deps)).kind, "filled");

  // A 409 after Sunrise said it took the order is no news of the order.
  const late409 = flowScene({ execute: [{ status: 202, body: sent("SUBMITTED", false) }], status: [failure(409, "SUNRISE_QUOTE_EXPIRED"), filled] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, late409.deps)).kind, "filled");

  // The send had no clear answer (the bytes may be at Sunrise), then the door is gone: not known — the record stays.
  const gone = flowScene({ execute: [failure(503, "HTTP_503")], status: [failure(404, "NOT_FOUND")] });
  const outcome = await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, gone.deps);
  assert.equal(outcome.kind, "unknown");
  assert.notEqual(gone.records.current, null, "kept: the next press reads it again, never sends anew");
  assert.equal(gone.actions("execute").length, 1);

  // Read back after a reload: a door that is gone says nothing of an order whose bytes may have left.
  const reload = flowScene({ status: [failure(404, "NOT_FOUND")] });
  reload.records.store.write({ schema: "ryntra.sunrise.order", v: 1, key: KEY, taker: PERSON.address, signature: "Sig", signedBase64: signedBy(WIRE), inputMint: USDC.mint, outputMint: STOCK, youPayRaw: "25000000", youGetRaw: "166000", estimatedDurationMs: 4_000, at: now });
  assert.equal((await followSunrise(reload.records.current, reload.deps)).kind, "unknown");
  assert.notEqual(reload.records.current, null);

  // Refused before the bytes ever reached Sunrise (the door never received them): nothing traded, as before.
  const never = flowScene({ execute: [failure(403, "SUNRISE_GEO_BLOCKED")] });
  assert.equal((await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, never.deps)).kind, "nothing");
  assert.equal(never.records.current, null);
});

test("an order still open when the card stops following is kept and said open — the next press reads it again", async () => {
  const now = T0 + 1_000;
  const scene = flowScene({ execute: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }], status: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }] });
  const outcome = await confirmSunrise({ intent: INTENT, order: orderBody(now), receivedAt: now }, scene.deps);
  assert.equal(outcome.kind, "unknown");
  assert.equal(outcome.open, true);
  assert.notEqual(scene.records.current, null, "kept for the next press");
  assert.ok(scene.actions("status").length >= 60_000 / SUNRISE_FOLLOW_EVERY_MS - 1);

  scene.deps.door = standDoor({ status: [{ status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "166000" })]) }] }).door;
  const again = await followSunrise(scene.records.current, scene.deps);
  assert.equal(again.kind, "filled");
  assert.equal(scene.records.current, null);
});

test("a refusal of the door's order steps aside quietly; bytes that are not the person's are never shown to a wallet", async () => {
  const now = T0 + 1_000;
  assert.deepEqual(await prepareSunrise(INTENT, flowScene({ order: [failure(409, "SUNRISE_GEO_BLOCKED")] }).deps), { kind: "aside", code: "SUNRISE_GEO_BLOCKED" });
  assert.equal((await prepareSunrise(INTENT, flowScene({ order: [{ status: 200, body: orderBody(now, { transactionBase64: wireFor(STRANGER.address) }) }] }).deps)).kind, "aside");
  assert.equal((await prepareSunrise(INTENT, flowScene({ order: [{ status: 200, body: orderBody(now, { youPayRaw: "25000001" }) }] }).deps)).kind, "aside", "never more than typed");
});

/* ------------------------------------------------------------------ the card */

const STOCK_TOWER = { id: STOCK, symbol: "ANT", name: "Anthropic", icon: null };
const PHANTOM = { wallet: "Phantom", address: PERSON.address };
const HOLDINGS = { owner: PERSON.address, sol: { spendableRaw: "2410000000", decimals: 9 }, tokens: new Map([[USDC.mint, { spendableRaw: "100000000", decimals: 6 }]]), complete: true };

const flush = async () => {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** The card on the stock, paid in USDC, over a scripted engine and a scripted door. */
function cardScene({ door = {}, engine = {}, connection = PHANTOM, signsV1 = true } = {}) {
  const engineCalls = [];
  const quote = structuredClone(QUOTE);
  quote.order.inputMint = USDC.mint;
  quote.order.outputMint = STOCK;
  quote.order.inAmountRaw = "25000000";
  quote.order.outAmountRaw = "165000";
  quote.decimals = { ...quote.decimals, [USDC.mint]: 6, [STOCK]: 6 };
  const engineAnswers = { quote: [{ status: 200, body: quote }], order: [{ status: 409, body: { error: { code: "NOT_SCRIPTED", message: "x" } } }], ...engine };
  const engineStub = async (url, init) => {
    const route = url.split("/").at(-1);
    engineCalls.push({ route, body: JSON.parse(init.body) });
    const queue = engineAnswers[route] ?? [];
    const answer = queue.length > 1 ? queue.shift() : queue[0];
    return { ok: answer.status < 300, status: answer.status, json: async () => structuredClone(answer.body) };
  };
  const stand = standDoor({ quote: [{ status: 200, body: { candidate: CANDIDATE } }], order: [{ status: 200, body: orderBody(T0 + 1_000) }], ...door });
  const clock = testClock(T0 + 1_000);
  const records = memoryRecords();
  const shown = [];
  const reads = [];
  setTradeEnv({
    engine: createEngine(engineStub, { wait: async () => {}, timers: { set: () => 0, clear: () => {} } }),
    attempts: memoryAttempts().store,
    now: clock.now,
    sleep: clock.sleep,
    sign: async (_connection, wire) => (shown.push(wire), { ok: true, signedWireBase64: signedBy(wire) }),
    wallet: () => ({ connection, holdings: connection ? HOLDINGS : null }),
    refreshHoldings: (delays) => reads.push(delays ?? []),
    card: async () => ({ ok: false, code: "UNAVAILABLE" }),
    prove: async () => ({ ok: true }),
    door: stand.door,
    sunriseRecords: records.store,
    signsV1: () => signsV1,
  });
  useTrade.setState({ open: false, tower: null, phase: "idle", pay: "USDC", other: null, typed: "", review: null, sunrise: null, sunriseOrder: null, done: null, failed: null, returned: null, unknown: null });
  return { ...stand, engineCalls, engineRoutes: (route) => engineCalls.filter((call) => call.route === route), clock, records, shown, reads };
}

async function openOnStock(scene, typed = "25") {
  useTrade.getState().openFor(STOCK_TOWER, "buy", { view: "spot", exchange: true });
  useTrade.getState().setTyped(typed);
  await flush();
  return scene;
}

test("the card: after the engine's price, the door weighs Sunrise against it with the engine's own amounts", async () => {
  const scene = await openOnStock(cardScene());
  const state = useTrade.getState();
  const key = choiceOf(state.tower, state.side, HOLDINGS, { pay: state.pay, typed: state.typed }).key;
  assert.equal(state.quote.status, "ready");
  assert.deepEqual(scene.actions("quote").at(-1), { url: "/api/stocks/sunrise", action: "quote", inputMint: USDC.mint, outputMint: STOCK, amountRaw: "25000000", engine: { inRaw: "25000000", outRaw: "165000" } });
  assert.equal(state.sunrise.key, key);
  assert.equal(exchangeFor(state, key), state.sunrise.candidate, "the route is Sunrise");
});

test("the card builds Sunrise's order by itself, and the press signs it, sends it once and follows it to the fill", async () => {
  const scene = await openOnStock(
    cardScene({
      door: {
        execute: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }],
        status: [{ status: 200, body: sent("CONFIRMED", true, [order("FILLED", { fillTxHash: "FillTx", deliveredAmountRaw: "166000" })]) }],
      },
    }),
  );
  await useTrade.getState().prepare(true);
  let state = useTrade.getState();
  assert.equal(state.sunriseOrder?.order.key, KEY);
  assert.equal(state.review, null);
  assert.equal(scene.engineRoutes("order").length, 0, "the engine built nothing");
  await useTrade.getState().press();
  state = useTrade.getState();
  assert.equal(state.phase, "done");
  assert.equal(state.done.trade.signature, "FillTx");
  assert.equal(state.done.trade.outputRaw, "166000");
  assert.equal(state.done.back ?? null, null);
  assert.deepEqual(scene.shown, [WIRE]);
  assert.equal(scene.actions("execute").length, 1);
  assert.equal(scene.records.current, null);
  assert.deepEqual(scene.reads.at(-1), [1_500, 7_000], "the balances are read again");
});

test("the card: a partial fill says what came back; an order not filled says nothing traded and the money is back", async () => {
  const partial = await openOnStock(cardScene({ door: { execute: [{ status: 200, body: sent("CONFIRMED", true, [order("PARTIALLY_FILLED", { fillTxHash: "FillTx", deliveredAmountRaw: "83000", returnedAmountRaw: "12500000" })]) }] } }));
  await useTrade.getState().prepare(true);
  await useTrade.getState().press();
  assert.deepEqual(useTrade.getState().done.back, { mint: USDC.mint, raw: "12500000" });
  assert.ok(partial.shown.length === 1);

  await openOnStock(cardScene({ door: { execute: [{ status: 200, body: sent("CONFIRMED", true, [order("CANCELLED", { cancelTxHash: "CancelTx" })]) }] } }));
  useTrade.getState().again();
  await flush();
  await useTrade.getState().prepare(true);
  await useTrade.getState().press();
  const state = useTrade.getState();
  assert.equal(state.phase, "failed");
  assert.equal(state.failed, "CancelTx");
  assert.deepEqual(state.returned, { mint: USDC.mint, raw: "25000000" });
});

test("the card trades on the engine where Sunrise does not pay more, where the wallet cannot sign v1, or where its order is refused", async () => {
  const loses = await openOnStock(cardScene({ door: { quote: [{ status: 200, body: { candidate: { ...CANDIDATE, wins: false } } }] } }));
  await useTrade.getState().prepare(true);
  assert.equal(loses.actions("order").length, 0);
  assert.equal(loses.engineRoutes("order").length, 1);

  const noV1 = await openOnStock(cardScene({ signsV1: false }));
  await useTrade.getState().prepare(true);
  assert.equal(noV1.actions("order").length, 0);
  assert.equal(noV1.engineRoutes("order").length, 1);

  const refused = await openOnStock(cardScene({ door: { order: [failure(409, "SUNRISE_NO_QUOTE")] } }));
  await useTrade.getState().prepare(true);
  assert.equal(refused.actions("order").length, 1);
  assert.equal(refused.engineRoutes("order").length, 1, "the engine's order in its place, at once");
  assert.equal(useTrade.getState().sunrise.aside, true);
  assert.equal(useTrade.getState().notice, null, "said nowhere");
});

test("the card asks no door on other faces (the city's card, the swap), nor for pairs that are not USDC against a coin", async () => {
  const scene = cardScene();
  useTrade.getState().openFor(STOCK_TOWER, "buy", { view: "spot" });
  useTrade.getState().setTyped("25");
  await flush();
  assert.equal(scene.actions("quote").length, 0, "the city's card");
  useTrade.getState().close();
  useTrade.setState({ pay: "SOL" });
  useTrade.getState().openFor(STOCK_TOWER, "buy", { view: "spot", exchange: true });
  useTrade.getState().setTyped("0.5");
  await flush();
  assert.equal(scene.actions("quote").length, 0, "paid in SOL");
});

test("a door that is not there is left alone: no price, no word, the engine's route as always", async () => {
  const scene = await openOnStock(cardScene({ door: { quote: [failure(404, "NOT_FOUND")] } }));
  const state = useTrade.getState();
  assert.equal(state.sunrise.candidate, null);
  assert.equal(state.quote.status, "ready");
  await useTrade.getState().prepare(true);
  assert.equal(scene.engineRoutes("order").length, 1);
  // The same tab, another amount: the door is not asked again for a while.
  const asked = scene.actions("quote").length;
  useTrade.getState().setTyped("30");
  await flush();
  assert.equal(scene.actions("quote").length, asked);
});

test("no price for one amount quiets the lane for that trade only, for a minute — another amount is asked at once", async () => {
  const scene = await openOnStock(cardScene({ door: { quote: [{ status: 200, body: { candidate: null } }] } }));
  const asked = () => scene.actions("quote").map((call) => `${call.inputMint === USDC.mint ? "buy" : "sell"}:${call.amountRaw}`);
  assert.deepEqual(asked(), ["buy:25000000"]);
  useTrade.getState().setTyped("30");
  await flush();
  assert.deepEqual(asked(), ["buy:25000000", "buy:30000000"], "another amount: asked at once");
  useTrade.getState().setTyped("25");
  await flush();
  assert.deepEqual(asked(), ["buy:25000000", "buy:30000000"], "the same amount within the minute: not asked again");
  scene.clock.advance(61_000);
  useTrade.getState().setTyped("26");
  await flush();
  useTrade.getState().setTyped("25");
  await flush();
  assert.equal(asked().filter((entry) => entry === "buy:25000000").length, 2, "a minute on: the same amount is asked again");
});

test("an order left open is read back on the card by its key — the door's status, never a new send", async () => {
  const scene = await openOnStock(cardScene({ door: { execute: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }], status: [{ status: 202, body: sent("CONFIRMED", false, [order("OPEN")]) }] } }));
  await useTrade.getState().prepare(true);
  await useTrade.getState().press();
  let state = useTrade.getState();
  assert.equal(state.phase, "unknown");
  assert.notEqual(scene.records.current, null);
  setTradeEnv({ door: standDoor({ status: [{ status: 200, body: sent("CONFIRMED", true, [order("FILLED", { deliveredAmountRaw: "166000" })]) }] }).door });
  await useTrade.getState().press();
  await flush();
  state = useTrade.getState();
  assert.equal(state.phase, "done");
  assert.equal(scene.shown.length, 1, "signed once in all");
  assert.equal(scene.records.current, null);
});
