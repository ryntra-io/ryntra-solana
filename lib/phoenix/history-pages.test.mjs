// Run from repo root: node --test lib/phoenix/history-pages.test.mjs
//
// A wallet's history on Phoenix page by page: Phoenix answers each history newest first with `hasMore` and
// `nextCursor`, and the next older page is the same read with `cursor=`. Phoenix is answered here; nothing leaves.
import assert from "node:assert/strict";
import test from "node:test";

import { HISTORY_LIMIT, HISTORY_PAGE_MAX, historyLimitOf, historyNextOf, isHistoryCursor, tradesFrom } from "./history.ts";
import { readFuturesFundingHistory, readFuturesOrderHistory, readFuturesTrades } from "./read.server.ts";

/* A cursor as Phoenix wrote it live: base64 of «older,<ms>,<slot>,<index>,<event>». */
const CURSOR = "b2xkZXIsMTc5NjE0ODIyMzAwMCw0NzYyNTk2MjMsNzA2LDU=";

test("the next page's cursor: only when Phoenix says there is more, only a cursor it could have written", () => {
  assert.equal(historyNextOf({ data: [], hasMore: true, nextCursor: CURSOR }), CURSOR);
  assert.equal(historyNextOf({ data: [], hasMore: false, nextCursor: CURSOR }), null, "the oldest page");
  assert.equal(historyNextOf({ data: [], hasMore: true, nextCursor: "a b&c" }), null);
  assert.equal(historyNextOf({ data: [] }), null);
  assert.equal(historyNextOf(null), null);
  for (const good of [CURSOR, "MTc5NjE0ODAwMDAwMCwxNDk4LDQ3NjI1ODU5MA=="]) assert.equal(isHistoryCursor(good), true);
  for (const bad of ["", "x".repeat(257), "a/b?c", 1, null]) assert.equal(isHistoryCursor(bad), false);
});

test("a page's size: the table's page unless asked, never above Phoenix's thousand", () => {
  assert.equal(historyLimitOf(null), HISTORY_LIMIT);
  assert.equal(historyLimitOf("abc"), HISTORY_LIMIT);
  assert.equal(historyLimitOf("0"), HISTORY_LIMIT);
  assert.equal(historyLimitOf("200"), 200);
  assert.equal(historyLimitOf("5000"), HISTORY_PAGE_MAX);
  assert.equal(HISTORY_PAGE_MAX, 1000);
});

test("the three reads pass the cursor and the size on and answer with the next page's cursor; without them, as before", async (t) => {
  const asked = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = String(url).replace("https://perp-api.phoenix.trade", "");
    asked.push(path);
    if (path.startsWith("/v1/view/exchange/markets")) return Response.json([]);
    if (path.startsWith("/v1/markets/stats/latest")) return Response.json({ markets: [] });
    if (path.includes("/trades-history")) return Response.json({ data: [], hasMore: !path.includes("cursor="), nextCursor: CURSOR });
    if (path.includes("/order-history")) return Response.json({ data: [], hasMore: true, nextCursor: CURSOR });
    return Response.json({ events: [], hasMore: false, nextCursor: CURSOR });
  });
  const first = await readFuturesTrades("W", null, () => 1, { limit: 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.value.next, CURSOR);
  const older = await readFuturesTrades("W", null, () => 1, { limit: 1000, cursor: CURSOR });
  assert.equal(older.value.next, null, "the oldest page has no next");
  const orders = await readFuturesOrderHistory("W", "SOL", () => 1, { cursor: CURSOR });
  assert.equal(orders.value.next, CURSOR, "an empty page with more behind it still leads on");
  const funding = await readFuturesFundingHistory("W", null, () => 1);
  assert.equal(funding.value.next, null);
  const plain = await readFuturesTrades("W", null, () => 1);
  assert.equal(plain.ok, true);
  const history = asked.filter((path) => path.startsWith("/v1/trader/"));
  assert.deepEqual(history, [
    "/v1/trader/W/trades-history?pdaIndex=0&limit=1000",
    `/v1/trader/W/trades-history?pdaIndex=0&limit=1000&cursor=${encodeURIComponent(CURSOR)}`,
    `/v1/trader/W/order-history?traderPdaIndex=0&limit=${HISTORY_LIMIT}&marketSymbol=SOL&cursor=${encodeURIComponent(CURSOR)}`,
    `/v1/trader/W/funding-history?traderPdaIndex=0&limit=${HISTORY_LIMIT}`,
    `/v1/trader/W/trades-history?pdaIndex=0&limit=${HISTORY_LIMIT}`,
  ]);
});

test("a wallet Phoenix has never seen: 404 «User not found» on each history is an empty history, read well", async (t) => {
  /* As Phoenix answered live on 01.12.2026 for an address with no account, on all three reads. */
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "User not found" }, { status: 404 }));
  const trades = await readFuturesTrades("W", null, () => 7, { limit: 1000 });
  assert.deepEqual(trades, { ok: true, value: { wallet: "W", symbol: null, trades: [], realizedPnlUsd: null, feesUsd: null, observedAt: 7, next: null } });
  const orders = await readFuturesOrderHistory("W", null, () => 7, { limit: 1000 });
  assert.deepEqual(orders, { ok: true, value: { wallet: "W", symbol: null, orders: [], observedAt: 7, next: null } });
  const funding = await readFuturesFundingHistory("W", null, () => 7, { limit: 1000 });
  assert.deepEqual(funding, { ok: true, value: { wallet: "W", symbol: null, events: [], paidUsd: null, receivedUsd: null, observedAt: 7, next: null } });
});

test("a source that did not answer is still that: only «not found» reads as an empty history", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "down" }, { status: 503 }));
  assert.deepEqual(await readFuturesTrades("W", null, () => 7), { ok: false, code: "UPSTREAM", status: 503 });
  t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 429 }));
  assert.deepEqual(await readFuturesFundingHistory("W", null, () => 7), { ok: false, code: "RATE_LIMITED", status: 429 });
});

test("a fill keeps the position around it as Phoenix sends it — the asset's units — and the instruction that made it", () => {
  const [fill] = tradesFrom(
    { data: [{ marketSymbol: "SOL", subaccountIndex: 2, fillId: "f", timestamp: "2026-12-01T18:03:50Z", instructionType: "ExecuteStopLoss", baseLotsBefore: "98.18", baseLotsAfter: "98.16", baseLotsDelta: "-0.02", price: "73.1", fees: "0", realizedPnl: "-0.003757" }] },
    "W",
    null,
    0,
  ).trades;
  assert.deepEqual([fill.positionBefore, fill.positionAfter, fill.deltaUnits, fill.instruction, fill.subaccount], [98.18, 98.16, -0.02, "ExecuteStopLoss", 2]);
});
