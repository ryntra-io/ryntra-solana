// Run from repo root: node --test terminal/stocks/orders/orders.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { OPEN_ORDERS_READ, openOrderLine, openOrdersOf, usdcText } from "./view.ts";
import { STOCK_ORDERS } from "./words.ts";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const STOCK = "AAPLEDt8RpzPgXyhvFzkMBofvFSQw9gpeMCoUdPdLnB8";
const SIGNATURE = "3yJ3vn1n6YxUSQpBHkbHV8XbYVvxvBhKHkS8sFwcGgG6ENcCM8dUNCrbAwuFJqmhkj6oyfuzBN9D5yXTvZ8QGdbX";
const order = (over = {}) => ({ key: "a".repeat(64), inputMint: USDC, outputMint: STOCK, ticker: "AAPL", paidRaw: "1000000000", getRaw: "2834218", stage: "placed", signature: SIGNATURE, at: 1, ...over });

test("a wallet's open orders are read from the lane's door as rows; anything that is not an order is left out", () => {
  assert.equal(OPEN_ORDERS_READ, "/api/stocks/equities");
  assert.deepEqual(openOrdersOf({ market: { open: true }, orders: [order()] }), [{ key: "a".repeat(64), stage: "placed", ticker: "AAPL", buy: true, paidUsdcRaw: "1000000000", signature: SIGNATURE }]);
  assert.deepEqual(openOrdersOf({ orders: [order({ stage: "filled" }), order({ key: "short" }), order({ signature: "x" }), order({ inputMint: "?" }), null, 7] }), []);
  assert.deepEqual(openOrdersOf({ market: { open: true } }), []);
  assert.deepEqual(openOrdersOf(null), []);
  /* Every order with her money in it is listed: none is cut off by a count. */
  const many = Array.from({ length: 12 }, (_, at) => order({ key: at.toString(16).padStart(64, "0") }));
  assert.equal(openOrdersOf({ orders: many }).length, 12);
  /* A sale on its way: the stock is what was put in, so no dollar figure is made up for it. */
  const sale = openOrdersOf({ orders: [order({ inputMint: STOCK, outputMint: USDC, paidRaw: "50000000", stage: "landing" })] })[0];
  assert.deepEqual([sale.buy, sale.paidUsdcRaw, sale.stage], [false, null, "landing"]);
  /* A ticker that is not one is not shown as one. */
  assert.equal(openOrdersOf({ orders: [order({ ticker: "<b>" })] })[0].ticker, null);
});

test("one line an order, in both languages: what it holds, for which stock, and that it fills or the money comes back", () => {
  const placed = openOrdersOf({ orders: [order()] })[0];
  assert.equal(openOrderLine(STOCK_ORDERS.en, placed, "en"), "1,000 USDC placed for AAPL. It fills, or your money comes back.");
  assert.equal(openOrderLine(STOCK_ORDERS.uk, placed, "uk").startsWith("1"), true);
  assert.match(openOrderLine(STOCK_ORDERS.uk, placed, "uk"), /USDC в ордері на AAPL\. Його виконають — або кошти повернуться\.$/);
  const landing = openOrdersOf({ orders: [order({ stage: "landing" })] })[0];
  assert.equal(openOrderLine(STOCK_ORDERS.en, landing, "en"), "AAPL order on its way");
  const nameless = openOrdersOf({ orders: [order({ ticker: null, inputMint: STOCK, outputMint: USDC })] })[0];
  assert.equal(openOrderLine(STOCK_ORDERS.en, nameless, "en"), "Stock order placed. It fills, or your money comes back.");
  assert.equal(usdcText("12500000", "en"), "12.5");
  assert.equal(usdcText("999999", "en"), "1");
  /* Both languages carry the same words. */
  assert.deepEqual(Object.keys(STOCK_ORDERS.en).sort(), Object.keys(STOCK_ORDERS.uk).sort());
});

test("the lines stand at the head of the Portfolio's history, and draw nothing while no order stands", () => {
  const screen = readFileSync(new URL("../../portfolio/PortfolioScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /<div ref=\{place\} id="history" className=\{a\.history\}>\s*\{\/\*[^]*?\*\/\}\s*<StockOpenOrders address=\{address\} \/>/);
  const part = readFileSync(new URL("./StockOpenOrders.tsx", import.meta.url), "utf8");
  assert.match(part, /if \(orders\.length === 0\) return null;/);
  /* No technical word reaches the screen: no route's name, no program, no key. */
  for (const text of Object.values(STOCK_ORDERS.en).concat(Object.values(STOCK_ORDERS.uk)).map((value) => (typeof value === "function" ? value("1", "AAPL") : value))) {
    assert.doesNotMatch(text, /DFlow|RFQ|escrow|async|sync|maker|API/i, text);
  }
});
