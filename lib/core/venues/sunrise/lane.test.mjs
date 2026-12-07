// Run from repo root: node --test lib/core/venues/sunrise/lane.test.mjs
//
// The Sunrise lane held to `docs.sunrise.xyz` as read on 2026-12-01: the answers are the docs' own examples
// (`./fixtures/docs-2026-12-01.json`), the transactions are version-1 messages built here as Sunrise's are (the docs:
// «The quote's transaction is a Solana v1 transaction»). Nothing here reaches a network.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as ed25519Sign } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, appendTransactionMessageInstructions, address, getBase58Decoder } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";

import { SOLANA_FEE_WALLET, SOLANA_FEE_WALLET_2026_10 } from "../../../attribution/registry.ts";
import { createMemoryGuardStore } from "../../../guard/store.ts";
import { buildV1Wire, readV1, withV1Signature } from "../../../solana/v1-tx.ts";
import { FEE_POLICY_V2 } from "../../fee-policy.ts";
import { SunriseClient } from "./client.server.ts";
import { bestRoute, edgeBps } from "./compete.ts";
import { ATA_PROGRAM, COMPUTE_BUDGET_PROGRAM, SUNRISE_RENT_CEILING_LAMPORTS, SYSTEM_PROGRAM, TOKEN_PROGRAM, fillShortfallOf, quoteRefusal, sunriseBytesVerdict, sunriseEffectsVerdict } from "./gate.ts";
import { sunriseDividendGuard } from "./guards.ts";
import { SUNRISE_FEE_BPS, stockFactsOf, sunriseCandidate, sunriseExecute, sunriseLaneOf, sunriseOrder, sunriseStatus } from "./lane.server.ts";

const DOCS = JSON.parse(readFileSync(new URL("./fixtures/docs-2026-12-01.json", import.meta.url), "utf8"));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
/* Ryntra's fee wallet since 01.12 — the registry's own constant, never a copy of an address. */
const FEE_WALLET = SOLANA_FEE_WALLET;
const BLOCKHASH = "11111111111111111111111111111111";

function signer() {
  const pair = generateKeyPairSync("ed25519");
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  return { pubkey: getBase58Decoder().decode(new Uint8Array(spki.subarray(spki.length - 32))), privateKey: pair.privateKey };
}
const fresh = () => new PublicKey(signer().pubkey).toBase58();
const PERSON = signer();
const STOCK = fresh();
const ORDER_PROGRAM = fresh();
const ESCROW = fresh();
const PERSON_USDC = fresh();
const PERSON_STOCK = fresh();

/* ------------------------------------------------------------------ a stand for Sunrise's HTTP */

function sunriseStand(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname + new URL(url).search;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path, body, headers: init.headers });
    const answer = routes(path, body, calls.length);
    const headers = new Headers(answer.headers ?? {});
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers });
  };
  const client = new SunriseClient({ apiKey: "test-key", fetchImpl, sleep: async () => undefined });
  return { client, calls };
}
const ok = (data) => ({ body: { success: true, data, requestId: "r", timestamp: "2026-12-01T00:00:00.000Z" } });
const tokens = ok({ count: 1, tokens: [{ chain: "solana", address: STOCK, symbol: "ANT", name: "Anthropic", decimals: 6, platform: "backpack", assetClass: "equity", issuer: "backpack_securities", icon: null, tokenProgram: TOKEN_PROGRAM, stock: null }], pagination: { nextCursor: null } });

/* ------------------------------------------------------------------ the client, as the docs say it */

test("the client sends Bearer auth and the quote body the OpenAPI names, and drops toAddress only when Sunrise names it", async () => {
  const { client, calls } = sunriseStand((path, body, n) => {
    if (n === 1) return { status: 400, body: { ...DOCS.errorEnvelope.body, error: { ...DOCS.errorEnvelope.body.error, details: { fields: ["toAddress"] } } } };
    assert.equal(body.toAddress, undefined, "asked again without it");
    return DOCS.unavailableRoutes.body.success ? { body: DOCS.unavailableRoutes.body } : null;
  });
  const request = { ...DOCS.integratorFeeQuote.request, toToken: STOCK, fromAddress: PERSON.pubkey, toAddress: PERSON.pubkey, integratorFeeRecipientAddress: FEE_WALLET };
  const answer = await client.getQuotes(request);
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.data.unavailableRoutes.map((route) => route.code), ["no_quote", "pair_not_supported"]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].path, "/v1/quotes");
  assert.equal(calls[0].headers.Authorization, "Bearer test-key");
  assert.deepEqual(Object.keys(calls[0].body).sort(), ["fromAddress", "fromAmount", "fromToken", "integratorFeeBps", "integratorFeeRecipientAddress", "toAddress", "toToken"]);
});

test("the error envelope, a bare 401 and a 429 with Retry-After read as the docs print them", async () => {
  const { client } = sunriseStand((path) => {
    if (path.startsWith("/v1/tokens/")) return { status: 400, body: DOCS.errorEnvelope.body };
    if (path === "/v1/tokens?issuer=backpack_securities") return { status: 401, body: { success: false, error: { code: "unauthorized", message: DOCS.requestErrors.rows[0].message } } };
    return { status: 429, body: { success: false, error: { code: "rate_limited", message: DOCS.requestErrors.rows[2].message } }, headers: { "Retry-After": "60" } };
  });
  const bad = await client.getToken(STOCK);
  assert.deepEqual([bad.ok, bad.code, bad.requestId, bad.fields], [false, "invalid_request", DOCS.errorEnvelope.body.requestId, ["fromAmount"]]);
  const unauthorized = await client.listTokensPage({ issuer: "backpack_securities" });
  assert.deepEqual([unauthorized.status, unauthorized.code, unauthorized.requestId], [401, "unauthorized", null]);
  const limited = await client.listOrders(PERSON.pubkey);
  assert.deepEqual([limited.status, limited.code, limited.retryAfterSeconds], [429, "rate_limited", 60]);
});

test("rfq-fill execute: CONFIRMED is the order open, not filled — the same request goes again until done; 503 resends, 409 stops", async () => {
  const sequence = [
    { status: 503, body: { success: false, error: { code: "execute_status_unknown", message: DOCS.orderErrors.rows[1].message }, requestId: "x", timestamp: "t" } },
    ok({ status: "CONFIRMED", done: false, txHash: "sig", orders: [{ orderId: "p", type: "rfq", status: "OPEN", details: { openTxHash: "sig" } }] }),
    ok({ status: "CONFIRMED", done: true, txHash: "sig", orders: [{ orderId: "p", type: "rfq", status: "FILLED", details: { openTxHash: "sig", fillTxHash: "fill", deliveredAmountRaw: "66000000" } }] }),
  ];
  const { client, calls } = sunriseStand((path, body, n) => sequence[n - 1]);
  const request = { quoteId: "q", routeName: "rfq-fill", providerRequestId: "p", signedTransaction: "AAAA" };
  const done = await client.pollExecute(request, { maxAttempts: 5 });
  assert.equal(done.ok, true);
  assert.equal(done.data.done, true);
  assert.equal(calls.length, 3);
  for (const call of calls) assert.deepEqual(call.body, request, "the very same request every time");

  const { client: refused, calls: once } = sunriseStand(() => ({ status: 409, body: { success: false, error: { code: "quote_expired", message: DOCS.orderErrors.rows[0].message }, requestId: "x", timestamp: "t" } }));
  const expired = await refused.pollExecute(request, { maxAttempts: 5 });
  assert.deepEqual([expired.ok, expired.code, once.length], [false, "quote_expired", 1]);
});

/* ------------------------------------------------------------------ the branch's own pieces, held to the docs */

test("a dividend's amount is read from amountPerShare — the field the OpenAPI names", () => {
  const dividends = [{ exDividendDate: "2026-12-10", declarationDate: "2026-11-20", recordDate: "2026-12-10", paymentDate: "2026-12-20", amountPerShare: 0.25 }];
  const guard = sunriseDividendGuard(dividends, Date.parse("2026-12-08T14:00:00.000Z"));
  assert.equal(guard.kind, "upcoming");
  assert.equal(guard.amount, 0.25);
});

test("the stock's data on the coin's page, from the docs' HOOD answer", () => {
  const facts = stockFactsOf(DOCS.stockDataHood.stock);
  assert.deepEqual(facts, {
    ticker: "HOOD",
    exchange: "Nasdaq Stock Market",
    marketCapUsd: 85017223000,
    nextEarnings: null,
    lastEarnings: { reportDate: "2026-10-27", eps: 0.6, surprisePercent: 7.1429 },
    dividend: null,
  });
  const scheduled = stockFactsOf({ ...DOCS.stockDataHood.stock, earnings: [...DOCS.stockDataHood.stock.earnings, { fiscalPeriodEndDate: "2026-12-31", reportDate: "2027-02-10", reportSession: "post-market", eps: { reported: null, estimated: 0.7, surpriseAmount: null, surprisePercent: null } }] });
  assert.deepEqual(scheduled.nextEarnings, { reportDate: "2027-02-10", reportSession: "post-market" });
  assert.equal(stockFactsOf(null), null, "no linked stock, nothing drawn");
  assert.equal(stockFactsOf({ ticker: "X", currency: null, exchange: null }).marketCapUsd, null, "a key without stock data: only the ticker");
});

/* ------------------------------------------------------------------ competition */

test("Sunrise wins only by paying the person more per coin; a tie keeps the engine's route", () => {
  const engine = { venue: "engine", inRaw: "10000000", outRaw: "65000000" };
  const sunrise = { venue: "sunrise", inRaw: "9990000", outRaw: "66000000" };
  assert.equal(bestRoute(engine, sunrise).venue, "sunrise");
  assert.ok(edgeBps(sunrise, engine) > 150);
  assert.equal(bestRoute(engine, { ...sunrise, inRaw: "10000000", outRaw: "65000000" }).venue, "engine", "a tie keeps the engine");
  assert.equal(bestRoute(engine, { ...sunrise, outRaw: "0" }).venue, "engine", "a broken candidate takes no part");
  assert.equal(bestRoute(null, sunrise).venue, "sunrise");
});

/* ------------------------------------------------------------------ the gate: the quote, the bytes, the effects */

const ASK = (over = {}) => ({ person: PERSON.pubkey, inputMint: USDC, outputMint: STOCK, fromAmountRaw: "100000000", fee: { bps: 25, recipient: FEE_WALLET }, ...over });
const feeQuote = (over = {}) => ({ ...DOCS.integratorFeeQuote.quote, toToken: STOCK, integratorFee: { recipient: FEE_WALLET, bps: 25 }, ...over });

test("the quote is the one asked for: the route, the coins, no more than typed, the fee shown", () => {
  assert.equal(quoteRefusal(feeQuote(), ASK()), null);
  assert.equal(quoteRefusal(feeQuote({ fromAmount: "90000000" }), ASK()), null, "a buy rounds down");
  assert.equal(quoteRefusal(feeQuote({ fromAmount: "100000001" }), ASK()).code, "AMOUNT_OVER_ASK");
  assert.equal(quoteRefusal(feeQuote({ routeName: "jupiter" }), ASK()).code, "NOT_RFQ");
  assert.equal(quoteRefusal(feeQuote({ integratorFee: { recipient: FEE_WALLET, bps: 30 } }), ASK()).code, "FEE_MISMATCH");
  assert.equal(quoteRefusal(feeQuote({ integratorFee: { recipient: ESCROW, bps: 25 } }), ASK()).code, "FEE_MISMATCH");
  assert.equal(quoteRefusal(feeQuote({ toToken: ESCROW }), ASK()).code, "QUOTE_MISMATCH");
});

const LIMITS = { computeUnitLimit: 300_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024, priorityFeeLamports: 20_000n };
const u64 = (value) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), true);
  return out;
};
const transferChecked = (source, mint, destination, authority, amount) => ({
  programAddress: TOKEN_PROGRAM,
  accounts: [{ address: source, role: 1 }, { address: mint, role: 0 }, { address: destination, role: 1 }, { address: authority, role: 2 }],
  data: new Uint8Array([12, ...u64(amount), 6]),
});
const openOrder = () => ({ programAddress: ORDER_PROGRAM, accounts: [{ address: PERSON.pubkey, role: 3 }, { address: PERSON_USDC, role: 1 }, { address: ESCROW, role: 1 }], data: new Uint8Array([1, 2, 3]) });
const v1 = (instructions, limits = LIMITS, owner = PERSON.pubkey) => buildV1Wire({ owner, instructions, blockhash: BLOCKHASH, lastValidBlockHeight: 500_000_000, limits });
const goodWire = () => v1([transferChecked(PERSON_USDC, USDC, ESCROW, PERSON.pubkey, 100_000_000), openOrder()]);

test("the bytes: v1 only, the person pays and signs, no approval or hand-over of her accounts, priority under the ceiling", () => {
  const good = sunriseBytesVerdict(goodWire(), ASK());
  assert.equal(good.ok, true, good.reason);
  assert.deepEqual(good.foreignPrograms, [ORDER_PROGRAM]);
  assert.equal(good.networkFeeLamports, 5_000n + 20_000n);
  assert.equal(sunriseBytesVerdict(goodWire(), ASK({ pinnedPrograms: [ORDER_PROGRAM] })).ok, true, "a pinned program passes");
  assert.equal(sunriseBytesVerdict(goodWire(), ASK({ pinnedPrograms: [ESCROW] })).code, "PROGRAM_NOT_PINNED");

  const v0 = getBase64EncodedWireTransaction(
    compileTransaction(
      appendTransactionMessageInstructions(
        [openOrder()],
        setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 1n }, setTransactionMessageFeePayer(address(PERSON.pubkey), createTransactionMessage({ version: 0 }))),
      ),
    ),
  );
  assert.equal(sunriseBytesVerdict(v0, ASK()).code, "NOT_V1");
  assert.equal(sunriseBytesVerdict(v1([openOrder()], LIMITS, ESCROW), ASK()).code, "PAYER_NOT_PERSON");
  const approve = { programAddress: TOKEN_PROGRAM, accounts: [{ address: PERSON_USDC, role: 1 }, { address: ESCROW, role: 0 }, { address: PERSON.pubkey, role: 2 }], data: new Uint8Array([4, ...u64(1)]) };
  assert.equal(sunriseBytesVerdict(v1([approve, openOrder()]), ASK()).code, "TOKEN_CALL");
  const handOver = { programAddress: TOKEN_PROGRAM, accounts: [{ address: PERSON_USDC, role: 1 }, { address: PERSON.pubkey, role: 2 }], data: new Uint8Array([6, 2, 1, ...new PublicKey(ESCROW).toBytes()]) };
  assert.equal(sunriseBytesVerdict(v1([handOver]), ASK()).code, "TOKEN_CALL");
  assert.equal(sunriseBytesVerdict(v1([transferChecked(PERSON_STOCK, STOCK, ESCROW, PERSON.pubkey, 1)]), ASK()).code, "TOKEN_CALL", "a coin she does not pay with");
  const assign = { programAddress: SYSTEM_PROGRAM, accounts: [{ address: PERSON.pubkey, role: 3 }], data: new Uint8Array([1, 0, 0, 0, ...new PublicKey(ORDER_PROGRAM).toBytes()]) };
  assert.equal(sunriseBytesVerdict(v1([assign]), ASK()).code, "SYSTEM_CALL");
  const drain = { programAddress: SYSTEM_PROGRAM, accounts: [{ address: PERSON.pubkey, role: 3 }, { address: ESCROW, role: 1 }], data: new Uint8Array([2, 0, 0, 0, ...u64(SUNRISE_RENT_CEILING_LAMPORTS + 1n)]) };
  assert.equal(sunriseBytesVerdict(v1([drain]), ASK()).code, "SYSTEM_CALL");
  assert.equal(sunriseBytesVerdict(v1([openOrder()], { ...LIMITS, priorityFeeLamports: 400_000n }), ASK()).code, "PRIORITY_OVER_CEILING");
  assert.equal(sunriseBytesVerdict(undefined, ASK()).code, "NO_TRANSACTION");
  assert.equal(sunriseBytesVerdict("not base64!", ASK()).code, "UNREADABLE");
  void ATA_PROGRAM;
  void COMPUTE_BUDGET_PROGRAM;
});

/** A token account's bytes: mint, owner, amount and an optional delegate — the 165 bytes both token programs lay out. */
function tokenAccount(mint, owner, amount, delegate = null) {
  const data = new Uint8Array(165);
  data.set(new PublicKey(mint).toBytes(), 0);
  data.set(new PublicKey(owner).toBytes(), 32);
  data.set(u64(amount), 64);
  if (delegate) {
    data.set([1, 0, 0, 0], 72);
    data.set(new PublicKey(delegate).toBytes(), 76);
  }
  data[108] = 1;
  return { owner: TOKEN_PROGRAM, lamports: 2_039_280n, data };
}
const wallet = (lamports) => ({ owner: SYSTEM_PROGRAM, lamports: BigInt(lamports), data: new Uint8Array() });

test("the effects: no more of the input than quoted, no other coin out, no approval, no hand-over, the sell's output in full, SOL bounded", () => {
  const quote = { fromAmount: "100000000", toAmount: "412345678" };
  const base = (usdcAfter, stockAfter, lamportsAfter = 1_000_000_000 - 25_000, extra = []) => [
    { address: PERSON.pubkey, pre: wallet(1_000_000_000), post: wallet(lamportsAfter) },
    { address: PERSON_USDC, pre: tokenAccount(USDC, PERSON.pubkey, 150_000_000), post: usdcAfter },
    { address: PERSON_STOCK, pre: tokenAccount(STOCK, PERSON.pubkey, 0), post: stockAfter },
    ...extra,
  ];
  const fee = 25_000n;
  const buy = sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 0)), ASK(), quote, fee);
  assert.equal(buy.ok, true, buy.reason);
  assert.equal(buy.filledNow, false, "a buy is filled later");
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 49_999_999), tokenAccount(STOCK, PERSON.pubkey, 0)), ASK(), quote, fee).code, "INPUT_OVER_QUOTE");
  const otherCoin = fresh();
  const other = [{ address: fresh(), pre: tokenAccount(otherCoin, PERSON.pubkey, 5), post: tokenAccount(otherCoin, PERSON.pubkey, 4) }];
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 0), undefined, other), ASK(), quote, fee).code, "OTHER_COIN_OUT");
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000, ESCROW), tokenAccount(STOCK, PERSON.pubkey, 0)), ASK(), quote, fee).code, "APPROVAL");
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, ESCROW, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 0)), ASK(), quote, fee).code, "OWNER_CHANGED");
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 412_345_677)), ASK(), quote, fee).code, "OUTPUT_SHORT", "a fill in the same transaction is held to the quote");
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 412_345_678)), ASK(), quote, fee).ok, true);
  const tooMuchSol = 1_000_000_000 - Number(fee + SUNRISE_RENT_CEILING_LAMPORTS) - 1;
  assert.equal(sunriseEffectsVerdict(base(tokenAccount(USDC, PERSON.pubkey, 50_000_000), tokenAccount(STOCK, PERSON.pubkey, 0), tooMuchSol), ASK(), quote, fee).code, "SOL_OVER_CEILING");
});

test("a fill read back is held to the quote for the part that filled", () => {
  const quote = { fromAmount: "10000000", toAmount: "66000000" };
  assert.equal(fillShortfallOf(quote, { deliveredAmountRaw: "66000000" }), null);
  assert.equal(fillShortfallOf(quote, { deliveredAmountRaw: "33000000", returnedAmountRaw: "5000000" }), null, "half filled, half returned");
  assert.equal(fillShortfallOf(quote, { deliveredAmountRaw: "65000000" }), 1_000_000n);
  assert.equal(fillShortfallOf(quote, {}), null, "no amounts yet");
});

/* ------------------------------------------------------------------ the lane: when it takes part, and the way of one trade */

test("the lane is there only with a key; closed is the emergency switch; the fee is the engine's own rate to Ryntra's wallet", () => {
  assert.equal(sunriseLaneOf({}), null, "no key — not there, nothing on a screen");
  assert.equal(sunriseLaneOf({ SUNRISE_API_KEY: "k", RYNTRA_SUNRISE: "closed" }), null);
  const lane = sunriseLaneOf({ SUNRISE_API_KEY: "k" });
  assert.equal(lane.fee.bps, SUNRISE_FEE_BPS);
  assert.equal(SUNRISE_FEE_BPS, FEE_POLICY_V2.BACKPACK.bps, "a Backpack stock against USDC is the table's BACKPACK row");
  assert.equal(lane.fee.recipient, FEE_WALLET, "Ryntra's public fee wallet unless the environment names another");
  assert.equal(lane.fee.recipient, "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N", "the fee wallet since 01.12");
  assert.equal(sunriseLaneOf({ SUNRISE_API_KEY: "k", RYNTRA_SUNRISE_FEE_WALLET: ESCROW }).fee.recipient, ESCROW);
  // The October wallet is lost (no key): never a recipient, even where a deployment still names it.
  assert.equal(SOLANA_FEE_WALLET_2026_10, "5sWCoxARMPyGdqTu9ru6z69REZ1ZZLojcb1rfABDP2Ne");
  assert.equal(sunriseLaneOf({ SUNRISE_API_KEY: "k", RYNTRA_SUNRISE_FEE_WALLET: SOLANA_FEE_WALLET_2026_10 }).fee.recipient, FEE_WALLET);
  assert.equal(sunriseLaneOf({ SUNRISE_API_KEY: "k", RYNTRA_SUNRISE_FEE_WALLET: ` ${SOLANA_FEE_WALLET_2026_10} ` }).fee.recipient, FEE_WALLET);
  assert.deepEqual(sunriseLaneOf({ SUNRISE_API_KEY: "k", RYNTRA_SUNRISE_PROGRAMS: `${ORDER_PROGRAM}, nope` }).programs, [ORDER_PROGRAM]);
});

test("any refusal of Sunrise's — geo_blocked, 401, 429 — and any pair it does not trade quietly take the route out", async () => {
  const engine = { inRaw: "10000000", outRaw: "60000000" };
  const input = { inputMint: USDC, outputMint: STOCK, amountRaw: "10000000" };
  for (const refusal of [
    { status: 403, body: { success: false, error: { code: "geo_blocked", message: DOCS.requestErrors.rows[1].message }, requestId: "x", timestamp: "t" } },
    { status: 401, body: { success: false, error: { code: "unauthorized", message: "x" } } },
    { status: 429, body: { success: false, error: { code: "rate_limited", message: "x" } }, headers: { "Retry-After": "5" } },
  ]) {
    const { client } = sunriseStand((path) => (path.startsWith("/v1/tokens") ? tokens : refusal));
    assert.equal(await sunriseCandidate(input, engine, { client, env: {}, now: () => Date.now() + Math.random() * 1e9 }), null, refusal.body.error.code);
  }
  const { client, calls } = sunriseStand((path) => (path.startsWith("/v1/tokens") ? tokens : ok({ quotes: [], unavailableRoutes: [] })));
  assert.equal(await sunriseCandidate({ inputMint: USDC, outputMint: fresh(), amountRaw: "1" }, engine, { client, env: {}, now: () => 1e15 }), null);
  assert.equal(calls.filter((call) => call.path === "/v1/quotes").length, 0, "a coin Sunrise does not list is never asked");
});

test("a price that pays more wins; the market's closed answer is no price at all", async () => {
  const quote = { ...DOCS.rfqBuyReferencePrice.quote, quoteId: "q", fromToken: USDC, toToken: STOCK, integratorFee: { recipient: FEE_WALLET, bps: SUNRISE_FEE_BPS } };
  const { client } = sunriseStand((path) => (path.startsWith("/v1/tokens") ? tokens : ok({ quotes: [quote], unavailableRoutes: [] })));
  const won = await sunriseCandidate({ inputMint: USDC, outputMint: STOCK, amountRaw: "10000000" }, { inRaw: "10000000", outRaw: "65000000" }, { client, env: {}, now: () => 2e15 });
  assert.equal(won.wins, true);
  assert.equal(won.midPriceUsd, "150.025");
  const lost = await sunriseCandidate({ inputMint: USDC, outputMint: STOCK, amountRaw: "10000000" }, { inRaw: "10000000", outRaw: "67000000" }, { client, env: {}, now: () => 2e15 });
  assert.equal(lost.wins, false);
  const { client: closed } = sunriseStand((path) => (path.startsWith("/v1/tokens") ? tokens : ok({ quotes: [], unavailableRoutes: [{ routeName: "rfq-fill", code: "market_closed", message: "This market is closed right now. Try again when it opens." }] })));
  assert.equal(await sunriseCandidate({ inputMint: USDC, outputMint: STOCK, amountRaw: "10000000" }, null, { client: closed, env: {}, now: () => 3e15 }), null);
});

test("one trade: the gated order, the person's signature, the very bytes to Sunrise's execute — and nothing else relayed", async () => {
  const wire = goodWire();
  const quote = { quoteId: "b3c0f8e2-5d1a-4c7e-9f6b-2a8d4e1c7f90", routeName: "rfq-fill", providerRequestId: "prov-1", fromToken: USDC, toToken: STOCK, fromAmount: "100000000", toAmount: "412345678", integratorFee: { recipient: FEE_WALLET, bps: SUNRISE_FEE_BPS }, unsignedTransaction: wire, expiresAt: new Date(Date.now() + 10_000).toISOString(), estimatedDurationMs: 4000 };
  const executes = [];
  const { client } = sunriseStand((path, body) => {
    if (path.startsWith("/v1/tokens")) return tokens;
    if (path === "/v1/quotes") return ok({ quotes: [quote], unavailableRoutes: [] });
    executes.push(body);
    return ok({ status: "CONFIRMED", done: executes.length > 1, txHash: "sig", orders: [{ orderId: "prov-1", type: "rfq", status: executes.length > 1 ? "FILLED" : "OPEN", details: { openTxHash: "sig", ...(executes.length > 1 ? { fillTxHash: "f", deliveredAmountRaw: "412345678" } : {}) } }] });
  });
  const accounts = readV1(Buffer.from(wire, "base64")).accounts;
  const rpc = {
    accounts: async (addresses) => addresses.map((entry) => (entry === PERSON.pubkey ? { owner: SYSTEM_PROGRAM, lamports: 1e9, data: ["", "base64"] } : entry === PERSON_USDC ? { owner: TOKEN_PROGRAM, lamports: 2039280, data: [Buffer.from(tokenAccount(USDC, PERSON.pubkey, 150_000_000).data).toString("base64"), "base64"] } : null)),
    simulate: async (_wire, addresses) => ({ err: null, accounts: addresses.map((entry) => (entry === PERSON.pubkey ? { owner: SYSTEM_PROGRAM, lamports: 1e9 - 25_000, data: ["", "base64"] } : entry === PERSON_USDC ? { owner: TOKEN_PROGRAM, lamports: 2039280, data: [Buffer.from(tokenAccount(USDC, PERSON.pubkey, 50_000_000).data).toString("base64"), "base64"] } : null)) }),
  };
  assert.ok(accounts.includes(ORDER_PROGRAM));
  const store = createMemoryGuardStore();
  const deps = { client, rpc, store, env: {}, now: () => 4e15 };
  const order = await sunriseOrder({ inputMint: USDC, outputMint: STOCK, amountRaw: "100000000", person: PERSON.pubkey }, deps);
  assert.equal(order.ok, true, order.reason);
  assert.equal(order.transactionBase64, wire, "the person signs Sunrise's own bytes, unchanged");
  assert.equal(order.youGetRaw, "412345678");
  assert.equal(order.filledInTransaction, false);

  const bytes = Buffer.from(wire, "base64");
  const signature = Uint8Array.from(ed25519Sign(null, Buffer.from(readV1(bytes).messageBytes), PERSON.privateKey));
  const signed = Buffer.from(withV1Signature(bytes, PERSON.pubkey, signature)).toString("base64");

  assert.equal((await sunriseExecute({ key: order.key, signedBase64: wire }, deps)).code, "SUNRISE_SIGNED", "unsigned is not sent");
  const other = Buffer.from(withV1Signature(Buffer.from(v1([transferChecked(PERSON_USDC, USDC, ESCROW, PERSON.pubkey, 99_999_999), openOrder()]), "base64"), PERSON.pubkey, signature)).toString("base64");
  assert.equal((await sunriseExecute({ key: order.key, signedBase64: other }, deps)).code, "SUNRISE_SIGNED", "another message is not sent");
  assert.equal((await sunriseExecute({ key: "nope", signedBase64: signed }, deps)).code, "SUNRISE_UNKNOWN");
  assert.equal(executes.length, 0, "nothing reached Sunrise before the real one");

  const sent = await sunriseExecute({ key: order.key, signedBase64: signed }, deps);
  assert.equal(sent.ok, true, sent.reason);
  assert.deepEqual(executes[0], { quoteId: quote.quoteId, routeName: "rfq-fill", providerRequestId: "prov-1", signedTransaction: signed });
  const status = await sunriseStatus({ key: order.key }, deps);
  assert.equal(status.done, true);
  assert.equal(status.shortRaw, null);
  assert.deepEqual(executes.at(-1), executes[0], "the status sends the same request again");
});

test("410 execution_expired is never «nothing traded»: the order is read by its transaction — the person's signature", async () => {
  const wire = goodWire();
  const quote = { quoteId: "q-410", routeName: "rfq-fill", providerRequestId: "prov-410", fromToken: USDC, toToken: STOCK, fromAmount: "100000000", toAmount: "412345678", integratorFee: { recipient: FEE_WALLET, bps: SUNRISE_FEE_BPS }, unsignedTransaction: wire, expiresAt: new Date(Date.now() + 10_000).toISOString(), estimatedDurationMs: 4000 };
  let byTx = "missing";
  const { client, calls } = sunriseStand((path) => {
    if (path.startsWith("/v1/tokens")) return tokens;
    if (path === "/v1/quotes") return ok({ quotes: [quote], unavailableRoutes: [] });
    if (path === "/v1/execute") return { status: 410, body: { success: false, error: { code: "execution_expired", message: "Execution tracking has expired." }, requestId: "x", timestamp: "t" } };
    if (path.startsWith("/v1/orders/")) {
      if (byTx === "missing") return { status: 404, body: { success: false, error: { code: "not_found", message: "Not found." }, requestId: "x", timestamp: "t" } };
      return ok({ txHash: path.slice("/v1/orders/".length), orders: [{ orderId: "prov-410", type: "rfq", status: byTx, details: { openTxHash: "o", fillTxHash: "f", deliveredAmountRaw: "412345678" } }] });
    }
    throw new Error(`unexpected ${path}`);
  });
  const rpc = {
    accounts: async (addresses) => addresses.map((entry) => (entry === PERSON.pubkey ? { owner: SYSTEM_PROGRAM, lamports: 1e9, data: ["", "base64"] } : entry === PERSON_USDC ? { owner: TOKEN_PROGRAM, lamports: 2039280, data: [Buffer.from(tokenAccount(USDC, PERSON.pubkey, 150_000_000).data).toString("base64"), "base64"] } : null)),
    simulate: async (_wire, addresses) => ({ err: null, accounts: addresses.map((entry) => (entry === PERSON.pubkey ? { owner: SYSTEM_PROGRAM, lamports: 1e9 - 25_000, data: ["", "base64"] } : entry === PERSON_USDC ? { owner: TOKEN_PROGRAM, lamports: 2039280, data: [Buffer.from(tokenAccount(USDC, PERSON.pubkey, 50_000_000).data).toString("base64"), "base64"] } : null)) }),
  };
  const deps = { client, rpc, store: createMemoryGuardStore(), env: {}, now: () => 5e15 };
  const order = await sunriseOrder({ inputMint: USDC, outputMint: STOCK, amountRaw: "100000000", person: PERSON.pubkey }, deps);
  assert.equal(order.ok, true, order.reason);
  const bytes = Buffer.from(wire, "base64");
  const signature = Uint8Array.from(ed25519Sign(null, Buffer.from(readV1(bytes).messageBytes), PERSON.privateKey));
  const signed = Buffer.from(withV1Signature(bytes, PERSON.pubkey, signature)).toString("base64");
  const txHash = getBase58Decoder().decode(signature);

  const first = await sunriseExecute({ key: order.key, signedBase64: signed }, deps);
  assert.equal(first.ok, true, "not a refusal: the order may have traded");
  assert.equal(first.status, "UNKNOWN");
  assert.equal(first.done, false);
  assert.ok(calls.some((call) => call.path === `/v1/orders/${txHash}`), "read by the transaction's own hash");

  byTx = "FILLED";
  const read = await sunriseStatus({ key: order.key }, deps);
  assert.equal(read.ok, true);
  assert.equal(read.done, true);
  assert.equal(read.orders[0].status, "FILLED");
  assert.equal(read.txHash, txHash);
  assert.equal((await sunriseStatus({ key: order.key }, deps)).done, true, "kept in the book once done");
  assert.equal(calls.filter((call) => call.path === "/v1/execute").length, 2, "never more than the same request again");
});

test("the keeper's earnings hold: from Sunrise's next report date, only where the key gives the dates", async () => {
  const { sunriseEarningsHold } = await import("./lane.server.ts");
  const upcoming = { fiscalPeriodEndDate: "2026-12-31", reportDate: "2027-02-10", reportSession: "post-market", eps: { reported: null, estimated: 0.7, surpriseAmount: null, surprisePercent: null } };
  const stock = { ...DOCS.stockDataHood.stock, earnings: [...DOCS.stockDataHood.stock.earnings, upcoming] };
  const mint = fresh();
  const { client } = sunriseStand(() => ok({ token: { chain: "solana", address: mint, symbol: "HOODx", name: "HOOD", decimals: 6, platform: "backpack", assetClass: "equity", issuer: "backpack_securities", icon: null, tokenProgram: TOKEN_PROGRAM, stock } }));
  /* 10 Feb 2027, 16:30 ET (EST, UTC−5): inside the post-market window. */
  assert.equal(await sunriseEarningsHold(mint, Date.parse("2027-02-10T21:30:00Z"), { client, env: {} }), true);
  assert.equal(await sunriseEarningsHold(mint, Date.parse("2027-02-03T15:00:00Z"), { client, env: {}, now: () => 9e15 }), false, "a week before");
  assert.equal(await sunriseEarningsHold(fresh(), Date.now(), { env: {} }), null, "no key — not known");
});
