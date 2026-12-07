// Run from repo root: node --test lib/solana/dflow-equities.test.mjs
//
// DFlow's equities HTTP, held to the answers its developer host gave on 2026-12-02
// (`lib/core/venues/dflow-equities/fixtures/dev-host-2026-12-02.json`) and to the errors its pages list. No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DFLOW_EQUITIES_SUBMIT_URL,
  DFLOW_SPOT_BASE_URL,
  dflowEquitiesOpen,
  fetchDFlowEquities,
  fetchDFlowEquityOrder,
  fetchDFlowOrderStatus,
  resolveDFlowEquitiesEndpoint,
  submitDFlowEquityTransaction,
} from "./dflow.ts";

const LIVE = JSON.parse(readFileSync(new URL("../core/venues/dflow-equities/fixtures/dev-host-2026-12-02.json", import.meta.url), "utf8"));
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const AAPL = "AAPLEDt8RpzPgXyhvFzkMBofvFSQw9gpeMCoUdPdLnB8";
const KEY = "test-key-never-real";
const ENDPOINT = resolveDFlowEquitiesEndpoint({ RYNTRA_DFLOW_API_KEY: KEY });
const SIGNATURE = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";

function stand(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: new URL(String(url)), init });
    const { status = 200, body, headers = {} } = typeof answer === "function" ? answer(new URL(String(url)), init) : answer;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
  };
  return { calls, fetchImpl };
}
const fee = { bps: 10, account: LIVE.feeAccount, mode: "outputMint" };
const sale = { inputMint: AAPL, outputMint: USDC, amountRaw: "50000000", taker: LIVE.person, fee };

test("the lane's switch: open unless said closed; no key, no endpoint; the key never leaves its closure", () => {
  assert.equal(dflowEquitiesOpen({}), true);
  assert.equal(dflowEquitiesOpen({ RYNTRA_DFLOW_EQUITIES: "open" }), true);
  for (const value of ["closed", "CLOSED", " off ", "0", "false"]) assert.equal(dflowEquitiesOpen({ RYNTRA_DFLOW_EQUITIES: value }), false, value);
  assert.equal(resolveDFlowEquitiesEndpoint({}), null);
  assert.equal(resolveDFlowEquitiesEndpoint({ RYNTRA_DFLOW_API_KEY: KEY, RYNTRA_DFLOW_EQUITIES: "closed" }), null);
  /* The spot lane's own switch does not close this lane, and this lane's does not close the spot lane. */
  assert.notEqual(resolveDFlowEquitiesEndpoint({ RYNTRA_DFLOW_API_KEY: KEY, RYNTRA_DFLOW_SPOT: "closed" }), null);
  assert.equal(ENDPOINT.baseUrl, DFLOW_SPOT_BASE_URL);
  assert.equal(ENDPOINT.submitUrl, DFLOW_EQUITIES_SUBMIT_URL);
  assert.equal(JSON.stringify(ENDPOINT).includes(KEY), false);
  assert.deepEqual(ENDPOINT.authorizationHeaders(), { "x-api-key": KEY });
});

test("the list of equities keeps every issuer's mint of a ticker", async () => {
  const { fetchImpl, calls } = stand({ body: LIVE.equities.sample });
  const read = await fetchDFlowEquities(ENDPOINT, { fetchImpl });
  assert.equal(read.ok, true);
  assert.equal(calls[0].url.href, `${DFLOW_SPOT_BASE_URL}/equities`);
  assert.equal(calls[0].init.headers["x-api-key"], KEY);
  const apple = read.equities.filter((equity) => equity.ticker === "AAPL");
  assert.deepEqual(apple.map((equity) => equity.provider).sort(), ["backpack", "xstocks"]);
  assert.equal(new Set(apple.map((equity) => equity.mint)).size, 2);
  /* The host listed 114 mints of 100 tickers from two issuers that day; fourteen tickers stood twice. */
  assert.deepEqual({ count: LIVE.equities.count, tickers: LIVE.equities.tickers, twice: LIVE.equities.tickersWithTwoIssuers, providers: LIVE.equities.providers }, { count: 114, tickers: 100, twice: 14, providers: { backpack: 93, xstocks: 21 } });
});

test("a key not enabled for equities, a full window and a list that does not read are each told apart", async () => {
  assert.equal((await fetchDFlowEquities(ENDPOINT, stand({ status: 404, body: { code: "not_found", msg: "x" } }))).code, "NOT_ENABLED");
  const limited = await fetchDFlowEquities(ENDPOINT, stand({ status: 429, body: {}, headers: { "retry-after": "2" } }));
  assert.deepEqual([limited.code, limited.retryAfterMs], ["RATE_LIMITED", 2000]);
  assert.equal((await fetchDFlowEquities(ENDPOINT, stand({ status: 503, body: { code: "not_ready", msg: "x" } }))).code, "UNREACHABLE");
  assert.equal((await fetchDFlowEquities(ENDPOINT, stand({ body: { equities: [] } }))).code, "MALFORMED");
  /* One row that does not read is left out; the rest of the list stands. */
  const good = { ticker: "AAPL", mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", provider: "xstocks" };
  const some = await fetchDFlowEquities(ENDPOINT, stand({ body: [{ ticker: "AAPL", mint: "not-a-mint", provider: "backpack" }, null, { ticker: 7 }, good] }));
  assert.deepEqual([some.ok, some.equities], [true, [good]]);
  assert.equal((await fetchDFlowEquities(ENDPOINT, { fetchImpl: async () => Promise.reject(new Error("down")) })).code, "UNREACHABLE");
});

test("an order asks for the market makers by name, a version-1 transaction and Ryntra's fee — and reads DFlow's fill as it came", async () => {
  const { fetchImpl, calls } = stand({ body: LIVE.syncSell.response });
  const read = await fetchDFlowEquityOrder(sale, ENDPOINT, { fetchImpl });
  assert.equal(read.ok, true);
  const asked = Object.fromEntries(calls[0].url.searchParams);
  assert.deepEqual(asked, { inputMint: AAPL, outputMint: USDC, amount: "50000000", enableRfq: "true", transactionVersion: "v1", userPublicKey: LIVE.person, platformFeeBps: "10", platformFeeMode: "outputMint", feeAccount: LIVE.feeAccount });
  assert.equal(calls[0].url.pathname, "/order");
  const order = read.order;
  assert.equal(order.kind, "rfq-sync");
  assert.equal(order.submitEndpointRequired, true);
  assert.equal(order.underlyingTicker, "AAPL");
  assert.deepEqual(order.platformFee, { bps: 10, mode: "outputMint", amountRaw: "17510237" });
  assert.equal(order.outAmountRaw, order.minOutRaw, "a market maker's price is firm: the least is the amount");
  assert.equal(order.inAmountScaledUi, "50.026597");
  assert.equal(order.transactionBase64, LIVE.syncSell.response.transaction);
  assert.equal(order.lastValidBlockHeight, "454384160");
});

test("an answer that is a route through pools is told apart from a market maker's — asked without a wallet DFlow gave only that", async () => {
  const pools = await fetchDFlowEquityOrder({ ...sale, amountRaw: "1000000" }, ENDPOINT, stand({ body: LIVE.pools.response }));
  assert.equal(pools.ok, true);
  assert.equal(pools.order.kind, "pools");
  assert.equal(pools.order.submitEndpointRequired, false);
  const walletFree = await fetchDFlowEquityOrder({ ...sale, taker: null }, ENDPOINT, stand({ body: LIVE.walletFreeQuote.response }));
  assert.equal(walletFree.ok, true);
  assert.equal(walletFree.order.kind, "pools");
  assert.equal(walletFree.order.transactionBase64, null);
});

test("an order that fills later is read as one: the developer host's own, with the coin it would give back", async () => {
  const answer = LIVE.partnerEscrowBuy.response;
  const read = await fetchDFlowEquityOrder({ inputMint: USDC, outputMint: AAPL, amountRaw: "1000000000", taker: LIVE.person, fee: null }, ENDPOINT, stand({ body: answer }));
  assert.equal(read.ok, true);
  assert.equal(read.order.kind, "rfq-async");
  assert.equal(read.order.revertMint, USDC);
  /* DFlow's page sends such an order through the app's own node; the host's answer named the submit endpoint — the answer is followed. */
  assert.equal(read.order.submitEndpointRequired, true);
  assert.equal(read.order.lastValidBlockHeight, null);
  assert.equal(read.order.outAmountScaledUi, answer.outAmountScaledUi);
});

test("an answer that is not what was asked is refused: other mints, more spent, another fee, bytes nobody asked for", async () => {
  const good = LIVE.syncSell.response;
  const code = async (body, request = sale) => (await fetchDFlowEquityOrder(request, ENDPOINT, stand({ body }))).code;
  assert.equal(await code({ ...good, outputMint: AAPL }), "MALFORMED");
  assert.equal(await code({ ...good, inAmount: "50000001" }), "MALFORMED");
  assert.equal(await code({ ...good, platformFee: { ...good.platformFee, feeBps: 50 } }), "MALFORMED");
  assert.equal(await code({ ...good, platformFee: { ...good.platformFee, mode: "inputMint" } }), "MALFORMED");
  assert.equal(await code({ ...good, platformFee: { ...good.platformFee, amount: "90000000" } }), "MALFORMED");
  assert.equal(await code({ ...good, platformFee: null }), "MALFORMED");
  assert.equal(await code({ ...good, minOutAmount: "99999999999999" }), "MALFORMED");
  assert.equal(await code({ ...good, transactionVersion: "v0" }), "MALFORMED");
  assert.equal(await code({ ...good, transaction: undefined }), "MALFORMED");
  assert.equal(await code(good, { ...sale, taker: null }), "MALFORMED");
  assert.equal(await code(good, { ...sale, fee: null }), "MALFORMED");
  assert.equal(await code({ ...good, executionMode: "later" }), "MALFORMED");
});

test("DFlow's refusals keep its own code: no route, an equity against an equity", async () => {
  const none = await fetchDFlowEquityOrder(sale, ENDPOINT, stand({ status: 400, body: LIVE.escrowOnlyRefused.response }));
  assert.deepEqual([none.ok, none.code, none.providerCode], [false, "NO_ROUTE", "route_not_found"]);
  const pair = await fetchDFlowEquityOrder(sale, ENDPOINT, stand({ status: 400, body: { code: "unsupported_equity_pair", msg: "x" } }));
  assert.deepEqual([pair.code, pair.providerCode], ["REFUSED", "unsupported_equity_pair"]);
  assert.equal((await fetchDFlowEquityOrder({ ...sale, amountRaw: "0" }, ENDPOINT, stand({ body: {} }))).code, "MALFORMED");
});

test("the submit endpoint: the signed bytes as they are, and each answer DFlow's pages list", async () => {
  const signed = LIVE.syncSell.response.transaction;
  const sent = stand({ body: { jsonrpc: "2.0", id: 1, result: SIGNATURE } });
  assert.deepEqual(await submitDFlowEquityTransaction(signed, ENDPOINT, sent), { ok: true, signature: SIGNATURE });
  assert.equal(sent.calls[0].url.href, DFLOW_EQUITIES_SUBMIT_URL);
  assert.equal(sent.calls[0].init.method, "POST");
  assert.equal(sent.calls[0].init.headers["x-api-key"], KEY);
  assert.deepEqual(JSON.parse(sent.calls[0].init.body), { jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [signed, { encoding: "base64" }] });

  const said = async (answer) => submitDFlowEquityTransaction(signed, ENDPOINT, stand(answer));
  const rpcError = (code, data, message = "Transaction rejected") => ({ body: { jsonrpc: "2.0", id: 1, error: { code, message, ...(data ? { data } : {}) } } });
  assert.deepEqual(await said(rpcError(-32002, { reason: "quote_expired" })), { ok: false, code: "REJECTED", reason: "quote_expired", retryAfterMs: null });
  assert.deepEqual(await said(rpcError(-32002, { reason: "declined" })), { ok: false, code: "REJECTED", reason: "declined", retryAfterMs: null });
  assert.equal((await said(rpcError(-32002, null, "Blockhash not found"))).reason, "blockhash_not_found");
  assert.equal((await said(rpcError(-32002, { reason: "<script>" }))).reason, "declined");
  assert.equal((await said(rpcError(-32003))).code, "INVALID");
  assert.equal((await said(rpcError(-32602))).code, "INVALID");
  assert.equal((await said(rpcError(-32000))).code, "UNKNOWN");
  assert.equal((await said({ status: 504, body: {} })).code, "UNKNOWN");
  assert.equal((await said({ status: 403, body: {} })).code, "NOT_ENABLED");
  assert.deepEqual(await said({ status: 429, body: {}, headers: { "retry-after": "3" } }), { ok: false, code: "BUSY", reason: null, retryAfterMs: 3000 });
  assert.equal((await said({ status: 503, body: {} })).code, "BUSY");
  assert.equal((await submitDFlowEquityTransaction(signed, ENDPOINT, { fetchImpl: async () => Promise.reject(new Error("down")) })).code, "UNKNOWN");
  /* Bytes that are not a transaction's base64 never leave. */
  const never = stand({ body: {} });
  assert.equal((await submitDFlowEquityTransaction("not base64!", ENDPOINT, never)).code, "INVALID");
  assert.equal(never.calls.length, 0);
});

test("an order's status: the host's own answer for a signature nobody sent, and a closed order with its fills and what came back", async () => {
  const none = stand({ body: LIVE.statusOfUnknownSignature.response });
  const expired = await fetchDFlowOrderStatus({ signature: SIGNATURE, lastValidBlockHeight: "454381805" }, ENDPOINT, none);
  assert.deepEqual(expired, { ok: true, status: { status: "expired", inAmountRaw: "0", outAmountRaw: "0", fills: [], reverts: [] } });
  assert.deepEqual(Object.fromEntries(none.calls[0].url.searchParams), { signature: SIGNATURE, lastValidBlockHeight: "454381805" });
  const noHeight = stand({ body: { status: "open", inAmount: "0", outAmount: "0" } });
  await fetchDFlowOrderStatus({ signature: SIGNATURE, lastValidBlockHeight: null }, ENDPOINT, noHeight);
  assert.deepEqual(Object.fromEntries(noHeight.calls[0].url.searchParams), { signature: SIGNATURE });

  const closed = await fetchDFlowOrderStatus(
    { signature: SIGNATURE, lastValidBlockHeight: null },
    ENDPOINT,
    stand({ body: { status: "closed", inAmount: "900000000", outAmount: "2550000", fills: [{ signature: SIGNATURE, inputMint: USDC, inAmount: "900000000", outputMint: AAPL, outAmount: "2550000" }], reverts: [{ signature: SIGNATURE, mint: USDC, amount: "100000000" }] } }),
  );
  assert.equal(closed.status.status, "closed");
  assert.deepEqual(closed.status.fills[0], { signature: SIGNATURE, inputMint: USDC, inAmountRaw: "900000000", outputMint: AAPL, outAmountRaw: "2550000" });
  assert.deepEqual(closed.status.reverts[0], { signature: SIGNATURE, mint: USDC, amountRaw: "100000000" });
  assert.equal((await fetchDFlowOrderStatus({ signature: SIGNATURE, lastValidBlockHeight: null }, ENDPOINT, stand({ status: 404, body: { code: "not_found", msg: "x" } }))).code, "NO_ROUTE");
  assert.equal((await fetchDFlowOrderStatus({ signature: SIGNATURE, lastValidBlockHeight: null }, ENDPOINT, stand({ body: { status: "vanished", inAmount: "0", outAmount: "0" } }))).code, "MALFORMED");
  assert.equal((await fetchDFlowOrderStatus({ signature: "short", lastValidBlockHeight: null }, ENDPOINT, stand({ body: {} }))).code, "MALFORMED");
});
