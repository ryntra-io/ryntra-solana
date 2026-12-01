// Run from repo root: node --test terminal/stocks/sunrise/company.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { stockFactsOf } from "../../../lib/core/venues/sunrise/lane.server.ts";
import { capText, companyTiles, dayText } from "./view.ts";
import { STOCK_COMPANY } from "./words.ts";

const DOCS = JSON.parse(readFileSync(new URL("../../../lib/core/venues/sunrise/fixtures/docs-2026-12-01.json", import.meta.url), "utf8"));
const en = STOCK_COMPANY.en ?? STOCK_COMPANY;
const uk = STOCK_COMPANY.uk ?? STOCK_COMPANY;

test("the docs' HOOD answer draws a market cap and the last report, in English and Ukrainian", () => {
  const facts = stockFactsOf(DOCS.stockDataHood.stock);
  const english = companyTiles(facts, en, "en");
  assert.deepEqual(english.map((tile) => tile.key), ["cap", "lastReport"]);
  assert.equal(english[0].value, "$85.02B");
  assert.equal(english[0].note, "Nasdaq Stock Market");
  assert.equal(english[1].value, dayText("2026-10-27", "en"));
  assert.match(english[1].note, /^EPS 0\.60 · \+7\.1 % vs est\.$/);
  const ukrainian = companyTiles(facts, uk, "uk");
  assert.equal(ukrainian[0].value, "$85,02B");
  assert.match(ukrainian[1].note, /^EPS 0,60 · \+7,1 % до прогнозу$/);
});

test("nothing Sunrise did not give is drawn — no tile, never a zero", () => {
  assert.deepEqual(companyTiles(null, en, "en"), []);
  assert.deepEqual(companyTiles(stockFactsOf({ ticker: "ANT", currency: "USD", exchange: null }), en, "en"), [], "a key without stock data");
  const dividend = stockFactsOf({ ticker: "X", currency: "USD", exchange: null, dividends: [{ exDividendDate: "2026-12-10", declarationDate: null, recordDate: null, paymentDate: "2026-12-20", amountPerShare: 0.25 }] });
  const tiles = companyTiles(dividend, en, "en");
  assert.deepEqual(tiles.map((tile) => [tile.key, tile.value]), [["dividend", "$0.25"]]);
  assert.equal(tiles[0].note, `ex ${dayText("2026-12-10", "en")}`);
  assert.equal(capText(912_400_000, "en"), "$912.40M");
});

test("the words have the same keys in both languages and no machinery", () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(uk).sort());
  const text = JSON.stringify([en, uk]);
  for (const word of ["Sunrise", "API", "rfq", "coming", "скоро"]) assert.ok(!text.includes(word), word);
});
