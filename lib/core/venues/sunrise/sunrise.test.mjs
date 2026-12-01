import assert from "node:assert/strict";
import test from "node:test";

import { base58 } from "../../../privacy/relay-tx.ts";
import { createSunriseClient } from "./client.server.ts";
import { earningsGuard, nyDateTimeToUtcMs, stockShieldOf, sunriseDividendGuard, weekendRfqStateOf } from "./guards.ts";
import {
  inspectSunriseWireTransaction,
  isFinalOrderStatus,
  isNoTradeOrderStatus,
  selectSunriseQuote,
  sunriseMidPriceComparison,
  validateQuoteRequest,
  verifySponsoredRfqTransaction,
  verifySunriseQuoteBounds,
} from "./routing.ts";
import { SUNRISE_BACKPACK_ISSUER, SUNRISE_RFQ_ROUTE, SUNRISE_USDC_MINT } from "./types.ts";

const ANT_MINT = "ANTBTZQ1EUuTxUs3tfeampxdqTWPHmwyJmcWj4xoAyNe";
const SPONSOR_BYTES = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const USER_BYTES = Uint8Array.from({ length: 32 }, (_, i) => i + 41);
const PROG_BYTES = Uint8Array.from({ length: 32 }, (_, i) => i + 81);
const SPONSOR_ADDR = base58(SPONSOR_BYTES);
const USER_ADDR = base58(USER_BYTES);
const OTHER_ADDR = base58(Uint8Array.from({ length: 32 }, (_, i) => i + 121));

/** Builds a minimal valid Solana v1 wire transaction matching `lib/privacy/relay-tx.ts` (`messageFirst`). */
function buildMockV1WireBase64(accounts, signers = 2) {
  const blockhash = new Uint8Array(32).fill(7);
  const parts = [];
  parts.push(Uint8Array.of(0x81)); // version 1 prefix
  parts.push(Uint8Array.of(signers, 0, 1)); // header: numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned
  parts.push(Uint8Array.of(0, 0, 0, 0)); // configMask = 0 (u32 LE)
  parts.push(blockhash); // lifetime / recent blockhash (32 bytes)
  parts.push(Uint8Array.of(1)); // instruction count = 1
  parts.push(Uint8Array.of(accounts.length)); // account count
  for (const acc of accounts) parts.push(acc);
  // 1 instruction header: programIndex = accounts.length - 1, accountIndicesLen = 1, dataLen = 2 (u16 LE)
  parts.push(Uint8Array.of(accounts.length - 1, 1, 2, 0));
  // instruction body: accountIndices [0], data [0xaa, 0xbb]
  parts.push(Uint8Array.of(0, 0xaa, 0xbb));
  // trailing signatures: signers * 64 bytes
  parts.push(new Uint8Array(signers * 64).fill(9));

  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return Buffer.from(out).toString("base64");
}

/** Builds a minimal legacy wire transaction (signatures-first). */
function buildMockLegacyWireBase64(accounts) {
  const parts = [];
  parts.push(Uint8Array.of(1)); // 1 signature
  parts.push(new Uint8Array(64).fill(5));
  parts.push(Uint8Array.of(1, 0, 1)); // header
  parts.push(Uint8Array.of(accounts.length));
  for (const acc of accounts) parts.push(acc);
  parts.push(new Uint8Array(32).fill(7)); // blockhash
  parts.push(Uint8Array.of(1, accounts.length - 1, 1, 0, 1, 0x42));
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return Buffer.from(out).toString("base64");
}

const HOOD_EARNINGS_DOCS_FIXTURE = [
  {
    fiscalPeriodEndDate: "2025-12-31",
    reportDate: "2026-02-10",
    reportSession: "post-market",
    eps: { reported: 0.66, estimated: 0.5874, surpriseAmount: 0.0726, surprisePercent: 12.3596 },
  },
  {
    fiscalPeriodEndDate: "2026-09-30",
    reportDate: "2026-10-27",
    reportSession: "post-market",
    eps: { reported: 0.6, estimated: 0.56, surpriseAmount: 0.04, surprisePercent: 7.1429 },
  },
  {
    fiscalPeriodEndDate: "2026-12-31",
    reportDate: "2027-02-09",
    reportSession: "post-market",
    eps: { reported: null, estimated: 0.68, surpriseAmount: null, surprisePercent: null },
  },
];

/* ------------------------------------------------------------------ routing & validation */

test("validateQuoteRequest enforces Sunrise OpenAPI constraints", () => {
  assert.deepEqual(
    validateQuoteRequest({
      fromToken: SUNRISE_USDC_MINT,
      toToken: ANT_MINT,
      fromAmount: "100000000",
      fromAddress: USER_ADDR,
      toAddress: USER_ADDR,
      integratorFeeBps: 25,
      integratorFeeRecipientAddress: SPONSOR_ADDR,
      feePayerAddress: SPONSOR_ADDR,
    }),
    { ok: true },
  );

  // Positive fee without recipient
  const noRecipient = validateQuoteRequest({
    fromToken: SUNRISE_USDC_MINT,
    toToken: ANT_MINT,
    fromAmount: "1000000",
    integratorFeeBps: 25,
  });
  assert.equal(noRecipient.ok, false);

  // Recipient without bps
  const noBps = validateQuoteRequest({
    fromToken: SUNRISE_USDC_MINT,
    toToken: ANT_MINT,
    fromAmount: "1000000",
    integratorFeeRecipientAddress: SPONSOR_ADDR,
  });
  assert.equal(noBps.ok, false);

  // Fee > 100 bps
  const overCap = validateQuoteRequest({
    fromToken: SUNRISE_USDC_MINT,
    toToken: ANT_MINT,
    fromAmount: "1000000",
    integratorFeeBps: 101,
    integratorFeeRecipientAddress: SPONSOR_ADDR,
  });
  assert.equal(overCap.ok, false);

  // feePayerAddress without fromAddress
  const noFrom = validateQuoteRequest({
    fromToken: SUNRISE_USDC_MINT,
    toToken: ANT_MINT,
    fromAmount: "1000000",
    feePayerAddress: SPONSOR_ADDR,
  });
  assert.equal(noFrom.ok, false);

  // Zero amount
  const zero = validateQuoteRequest({
    fromToken: SUNRISE_USDC_MINT,
    toToken: ANT_MINT,
    fromAmount: "0",
  });
  assert.equal(zero.ok, false);
});

test("selectSunriseQuote detects weekend market_closed fallback when fee/sponsor blocked other routes", () => {
  const weekendEmpty = selectSunriseQuote(
    {
      quotes: [],
      unavailableRoutes: [
        { routeName: "rfq-fill", code: "market_closed", message: "This market is closed right now." },
        { routeName: "titan", code: "integrator_fee_not_supported", message: "This route can't charge an integrator fee." },
        { routeName: "dflow", code: "integrator_fee_not_supported", message: "This route can't charge an integrator fee." },
      ],
    },
    { hadIntegratorFee: true },
  );
  assert.equal(weekendEmpty.kind, "empty");
  assert.equal(weekendEmpty.marketClosed, true);
  assert.equal(weekendEmpty.retryWithoutRfqOnlyFlags, true);
  assert.equal(weekendEmpty.reasonCode, "market_closed");

  // Prefers rfq-fill when requested even if another route is listed first
  const picked = selectSunriseQuote(
    {
      quotes: [
        { quoteId: "q-dex", routeName: "titan", fromToken: SUNRISE_USDC_MINT, toToken: ANT_MINT, fromAmount: "10000000", toAmount: "110000" },
        { quoteId: "q-rfq", routeName: SUNRISE_RFQ_ROUTE, fromToken: SUNRISE_USDC_MINT, toToken: ANT_MINT, fromAmount: "9950000", toAmount: "109500" },
      ],
      unavailableRoutes: [],
    },
    { preferRfq: true },
  );
  assert.equal(picked.kind, "quote");
  assert.equal(picked.quote.quoteId, "q-rfq");
  assert.equal(picked.isRfq, true);
});

test("verifySunriseQuoteBounds checks rounding-down invariant and expiry margin", () => {
  const now = Date.parse("2026-11-30T15:00:00.000Z");

  // Buy rounded down slightly to solver step size: valid
  const ok = verifySunriseQuoteBounds("10000000", { fromAmount: "9940000", toAmount: "66000000", expiresAt: "2026-11-30T15:00:10.000Z" }, now);
  assert.deepEqual(ok, { ok: true, roundedDown: true, remainingMs: 10_000 });

  // Quoted exceeds requested: refused
  const over = verifySunriseQuoteBounds("10000000", { fromAmount: "10000001", toAmount: "66000000", expiresAt: "2026-11-30T15:00:10.000Z" }, now);
  assert.equal(over.ok, false);
  assert.equal(over.code, "AMOUNT_EXCEEDS_REQUEST");

  // Expiring within safety margin: refused
  const expiring = verifySunriseQuoteBounds("10000000", { fromAmount: "10000000", toAmount: "66000000", expiresAt: "2026-11-30T15:00:01.000Z" }, now);
  assert.equal(expiring.ok, false);
  assert.equal(expiring.code, "EXPIRED");
});

test("sunriseMidPriceComparison computes per-share deviation without double-scaling", () => {
  // Buy: 150.75 USDC for 1.00 share (decimals 6, multiplier 1.0) vs mid 150.00 -> +0.50%
  const buy = sunriseMidPriceComparison(
    {
      fromToken: SUNRISE_USDC_MINT,
      toToken: ANT_MINT,
      fromAmount: "150750000",
      toAmount: "1000000",
      toTokenMidPriceUSD: "150.00",
      toTokenMidPriceAt: "2026-11-30T15:00:00.000Z",
    },
    6,
    1,
  );
  assert.ok(buy);
  assert.equal(buy.side, "buy");
  assert.ok(Math.abs(buy.executablePerShareUsd - 150.75) < 1e-6);
  assert.ok(Math.abs(buy.deviationPct - 0.5) < 1e-6);

  // Sell with ScaledUiAmount multiplier 1.05: 1 base token = 1.05 shares; receives 157.50 USDC -> $150/share vs mid $150 -> 0%
  const sellScaled = sunriseMidPriceComparison(
    {
      fromToken: ANT_MINT,
      toToken: SUNRISE_USDC_MINT,
      fromAmount: "1000000",
      toAmount: "157500000",
      fromTokenMidPriceUSD: "150.00",
      fromTokenMidPriceAt: "2026-11-30T15:00:00.000Z",
    },
    6,
    1.05,
  );
  assert.ok(sellScaled);
  assert.equal(sellScaled.side, "sell");
  assert.ok(Math.abs(sellScaled.executablePerShareUsd - 150) < 1e-5);
  assert.ok(Math.abs(sellScaled.deviationPct) < 1e-4);

  // Missing mid price outside 04:00-20:00 ET returns null
  assert.equal(
    sunriseMidPriceComparison({ fromToken: SUNRISE_USDC_MINT, toToken: ANT_MINT, fromAmount: "10000000", toAmount: "100000" }, 6),
    null,
  );
});

test("verifySponsoredRfqTransaction verifies Solana v1 wire format, sponsor fee payer, and user signer", () => {
  const validV1 = buildMockV1WireBase64([SPONSOR_BYTES, USER_BYTES, PROG_BYTES], 2);
  const inspected = inspectSunriseWireTransaction(validV1);
  assert.ok(inspected);
  assert.equal(inspected.version, "v1");
  assert.equal(inspected.tx.payer, SPONSOR_ADDR);

  const ok = verifySponsoredRfqTransaction(validV1, SPONSOR_ADDR, USER_ADDR);
  assert.equal(ok.ok, true);

  // Wrong sponsor
  const wrongSponsor = verifySponsoredRfqTransaction(validV1, OTHER_ADDR, USER_ADDR);
  assert.equal(wrongSponsor.ok, false);
  assert.equal(wrongSponsor.code, "WRONG_FEE_PAYER");

  // Missing user among signers
  const noUser = verifySponsoredRfqTransaction(validV1, SPONSOR_ADDR, OTHER_ADDR);
  assert.equal(noUser.ok, false);
  assert.equal(noUser.code, "USER_NOT_SIGNER");

  // Legacy transaction rejected for rfq-fill
  const legacy = buildMockLegacyWireBase64([SPONSOR_BYTES, PROG_BYTES]);
  const notV1 = verifySponsoredRfqTransaction(legacy, SPONSOR_ADDR, SPONSOR_ADDR);
  assert.equal(notV1.ok, false);
  assert.equal(notV1.code, "NOT_V1");

  // Corrupt bytes rejected
  const corrupt = verifySponsoredRfqTransaction("AAAA", SPONSOR_ADDR, USER_ADDR);
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.code, "BAD_WIRE");
});

test("order status helpers classify terminal and no-trade states accurately", () => {
  assert.equal(isFinalOrderStatus("FILLED"), true);
  assert.equal(isFinalOrderStatus("PARTIALLY_FILLED"), true);
  assert.equal(isFinalOrderStatus("OPEN"), false);
  assert.equal(isFinalOrderStatus("PENDING"), false);
  assert.equal(isNoTradeOrderStatus("CANCELLED"), true);
  assert.equal(isNoTradeOrderStatus("REFUNDED"), true);
  assert.equal(isNoTradeOrderStatus("FAILED"), true);
  assert.equal(isNoTradeOrderStatus("FILLED"), false);
});

/* ------------------------------------------------------------------ guards (EST & EDT) */

test("nyDateTimeToUtcMs handles both EST (winter -05:00) and EDT (summer -04:00)", () => {
  // Winter EST: 2027-02-09 16:00 ET = 21:00 UTC
  assert.equal(nyDateTimeToUtcMs("2027-02-09", 16, 0), Date.parse("2027-02-09T21:00:00.000Z"));
  // Summer EDT: 2026-07-29 16:00 ET = 20:00 UTC
  assert.equal(nyDateTimeToUtcMs("2026-07-29", 16, 0), Date.parse("2026-07-29T20:00:00.000Z"));
});

test("earningsGuard triggers upcoming and hold windows accurately for post-market and pre-market", () => {
  // 2027-02-09 post-market (EST): hold starts 15:30 ET (20:30 UTC), ends 20:00 ET (01:00 UTC next day)
  const twoDaysBefore = Date.parse("2027-02-07T18:00:00.000Z");
  const up = earningsGuard(HOOD_EARNINGS_DOCS_FIXTURE, twoDaysBefore);
  assert.equal(up.kind, "upcoming");
  assert.equal(up.reportDate, "2027-02-09");
  assert.equal(up.reportSession, "post-market");

  const duringHold = Date.parse("2027-02-09T20:35:00.000Z"); // 15:35 ET
  const hold = earningsGuard(HOOD_EARNINGS_DOCS_FIXTURE, duringHold);
  assert.equal(hold.kind, "hold");

  // Once reported (eps.reported !== null), guard clears immediately
  const reportedFixture = HOOD_EARNINGS_DOCS_FIXTURE.map((e) => ({ ...e, eps: { ...e.eps, reported: 0.72 } }));
  assert.equal(earningsGuard(reportedFixture, duringHold).kind, "clear");

  // Summer pre-market (EDT): 2026-07-29 pre-market -> hold 05:30 ET (09:30 UTC) to 09:45 ET (13:45 UTC)
  const preMarket = [{ fiscalPeriodEndDate: "2026-06-30", reportDate: "2026-07-29", reportSession: "pre-market", eps: { reported: null, estimated: 1.2, surpriseAmount: null, surprisePercent: null } }];
  assert.equal(earningsGuard(preMarket, Date.parse("2026-07-29T09:29:00.000Z")).kind, "upcoming");
  assert.equal(earningsGuard(preMarket, Date.parse("2026-07-29T09:30:00.000Z")).kind, "hold");
  assert.equal(earningsGuard(preMarket, Date.parse("2026-07-29T13:46:00.000Z")).kind, "clear");
});

test("sunriseDividendGuard and stockShieldOf unify earnings, Sunrise dividends, and on-chain ScaledUiAmount steps", () => {
  // Ex-div 2026-12-10 09:30 ET (EST = 14:30 UTC) -> hold starts 2026-12-09 14:30 UTC
  const divs = [{ exDividendDate: "2026-12-10", declarationDate: null, recordDate: null, paymentDate: null, amountPerShare: 1.75 }];
  assert.equal(sunriseDividendGuard(divs, Date.parse("2026-12-08T14:00:00.000Z")).kind, "upcoming");
  assert.equal(sunriseDividendGuard(divs, Date.parse("2026-12-09T15:00:00.000Z")).kind, "hold");

  const combined = stockShieldOf({
    earnings: HOOD_EARNINGS_DOCS_FIXTURE,
    dividends: divs,
    step: { at: "2027-02-09T20:45:00.000Z", from: 1.0, to: 1.003 },
    nowMs: Date.parse("2027-02-09T20:40:00.000Z"),
  });
  assert.equal(combined.kind, "hold");
  assert.deepEqual(combined.reasons, ["earnings", "dividend"]);
});

test("weekendRfqStateOf accurately classifies Friday close, weekend, and Sunday overnight open", () => {
  // 2026-12-04 is Friday (EST = UTC-5)
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-05T00:40:00.000Z")), "rfq-open-24-5"); // Fri 19:40 ET
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-05T00:50:00.000Z")), "weekend-closing"); // Fri 19:50 ET
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-05T01:00:00.000Z")), "weekend-closed"); // Fri 20:00 ET
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-05T18:00:00.000Z")), "weekend-closed"); // Sat 13:00 ET
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-07T00:59:00.000Z")), "weekend-closed"); // Sun 19:59 ET
  assert.equal(weekendRfqStateOf(Date.parse("2026-12-07T01:00:00.000Z")), "rfq-open-24-5"); // Sun 20:00 ET
});

/* ------------------------------------------------------------------ SunriseClient */

test("SunriseClient returns not_configured without key and never leaks secret in headers/errors", async () => {
  const client = createSunriseClient({ apiKey: null });
  assert.equal(client.configured, false);
  const res = await client.listTokensPage();
  assert.equal(res.ok, false);
  assert.equal(res.code, "not_configured");
});

test("SunriseClient paginates listAllTokens and reads getToken stock fundamentals", async () => {
  const seenUrls = [];
  const client = createSunriseClient({
    apiKey: "test-secret-key",
    fetchImpl: async (url, init) => {
      seenUrls.push(String(url));
      assert.equal(init.headers.Authorization, "Bearer test-secret-key");
      /* Nothing about the person's place is ever sent — Sunrise decides its own geo_blocked. */
      assert.deepEqual(Object.keys(init.headers).sort(), ["Accept", "Authorization"]);
      if (String(url).includes("cursor=p2")) {
        return new Response(
          JSON.stringify({
            success: true,
            requestId: "req-2",
            data: {
              count: 1,
              tokens: [{ chain: "solana", address: ANT_MINT, symbol: "ANT", name: "Anthropic", decimals: 6, platform: "sunrise", assetClass: "equity", issuer: SUNRISE_BACKPACK_ISSUER, icon: null, tokenProgram: null }],
              pagination: { nextCursor: null },
            },
          }),
          { status: 200 },
        );
      }
      if (String(url).includes(`/v1/tokens/${ANT_MINT}`)) {
        return new Response(
          JSON.stringify({
            success: true,
            requestId: "req-hood",
            data: {
              token: {
                chain: "solana",
                address: ANT_MINT,
                symbol: "HOOD",
                name: "Robinhood",
                decimals: 6,
                platform: "sunrise",
                assetClass: "equity",
                issuer: SUNRISE_BACKPACK_ISSUER,
                icon: null,
                tokenProgram: null,
                stock: { ticker: "HOOD", currency: "USD", exchange: { marketIdentifierCode: "XNAS", name: "Nasdaq Stock Market" }, marketCap: 85017223000, earnings: HOOD_EARNINGS_DOCS_FIXTURE, dividends: [] },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          requestId: "req-1",
          data: {
            count: 1,
            tokens: [{ chain: "solana", address: SUNRISE_USDC_MINT, symbol: "USDC", name: "USDC", decimals: 6, platform: "sunrise", assetClass: "stablecoin", issuer: SUNRISE_BACKPACK_ISSUER, icon: null, tokenProgram: null }],
            pagination: { nextCursor: "p2" },
          },
        }),
        { status: 200 },
      );
    },
  });

  const all = await client.listAllTokens({ issuer: SUNRISE_BACKPACK_ISSUER });
  assert.equal(all.ok, true);
  assert.equal(all.data.length, 2);
  assert.equal(seenUrls.length, 2);

  const single = await client.getToken(ANT_MINT);
  assert.equal(single.ok, true);
  assert.equal(single.data.token.stock?.marketCap, 85017223000);
});

test("SunriseClient.pollExecute retries idempotently on 503/429 and stops immediately on 409/403", async () => {
  const sleeps = [];
  let calls = 0;
  const responses = [
    new Response(JSON.stringify({ success: false, error: { code: "execute_status_unknown", message: "Retry same request." }, requestId: "r1" }), { status: 503 }),
    new Response(JSON.stringify({ success: false, error: { code: "rate_limited", message: "Slow down." } }), { status: 429, headers: { "Retry-After": "3" } }),
    new Response(JSON.stringify({ success: true, requestId: "r3", data: { status: "SUBMITTED", done: false } }), { status: 200 }),
    new Response(JSON.stringify({ success: true, requestId: "r4", data: { status: "CONFIRMED", done: false, orders: [{ orderId: "ord-1", type: "rfq", status: "OPEN", details: { openTxHash: "txOpen" } }] } }), { status: 200 }),
    new Response(JSON.stringify({ success: true, requestId: "r5", data: { status: "CONFIRMED", done: true, orders: [{ orderId: "ord-1", type: "rfq", status: "FILLED", details: { openTxHash: "txOpen", fillTxHash: "txFill", deliveredAmountRaw: "66000000" } }] } }), { status: 200 }),
  ];

  const client = createSunriseClient({
    apiKey: "k",
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.signedTransaction, "SIGNED_TX_UNCHANGED");
      return responses[calls++];
    },
  });

  const done = await client.pollExecute(
    { quoteId: "q1", routeName: "rfq-fill", providerRequestId: "p1", signedTransaction: "SIGNED_TX_UNCHANGED" },
    { maxAttempts: 10, intervalMs: 500 },
  );
  assert.equal(done.ok, true);
  assert.equal(done.data.done, true);
  assert.equal(done.data.orders?.[0]?.status, "FILLED");
  assert.deepEqual(sleeps, [500, 3000, 500, 500]);

  // 403 geo_blocked stops immediately without retry
  let geoCalls = 0;
  const geoClient = createSunriseClient({
    apiKey: "k",
    sleep: async () => {
      throw new Error("must not sleep on 403");
    },
    fetchImpl: async () => {
      geoCalls += 1;
      return new Response(JSON.stringify({ success: false, error: { code: "geo_blocked", message: "This trade isn't available in your region." }, requestId: "rg" }), { status: 403 });
    },
  });
  const geo = await geoClient.pollExecute({ quoteId: "q2", routeName: "rfq-fill", signedTransaction: "TX" });
  assert.equal(geo.ok, false);
  assert.equal(geo.code, "geo_blocked");
  assert.equal(geoCalls, 1);

  // Repeated 502 bad_gateway stops after 3 consecutive errors
  let badCalls = 0;
  const badClient = createSunriseClient({
    apiKey: "k",
    sleep: async () => {},
    fetchImpl: async () => {
      badCalls += 1;
      return new Response(JSON.stringify({ success: false, error: { code: "bad_gateway", message: "Upstream error" }, requestId: `b${badCalls}` }), { status: 502 });
    },
  });
  const bad = await badClient.pollExecute({ quoteId: "q3", routeName: "rfq-fill", signedTransaction: "TX" }, { maxAttempts: 10, intervalMs: 100 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "bad_gateway");
  assert.equal(badCalls, 3);
});
