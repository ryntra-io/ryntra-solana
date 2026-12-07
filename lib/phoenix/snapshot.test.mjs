import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parseExchangeSnapshot, repairExchangeSnapshot } from "./snapshot.ts";

/* Phoenix's own snapshot of 06.12.2026, cut to two markets (SOL, BTC) and every spot collateral. */
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/exchange-snapshot-2026-12-06.json", import.meta.url), "utf8"));
const copy = () => structuredClone(LIVE);
const indexOf = (snapshot, list, symbol) => snapshot[list].findIndex((entry) => entry.symbol === symbol);

test("Phoenix's snapshot as sent parses whole, with nothing set aside", () => {
  const { snapshot, drift } = parseExchangeSnapshot(copy());
  assert.deepEqual(drift, []);
  assert.deepEqual(snapshot.markets.map((market) => market.symbol), ["SOL", "BTC"]);
  assert.equal(snapshot.spotCollaterals.length, LIVE.spotCollaterals.length);
});

test("a spot collateral's broken oracle price is set aside; every market and address stays as Phoenix sent it", () => {
  const raw = copy();
  const at = indexOf(raw, "spotCollaterals", "JitoSOL");
  raw.spotCollaterals[at].spot.oraclePrice.ticks = null;
  const { snapshot, drift } = parseExchangeSnapshot(raw);
  assert.equal(drift.length, 1);
  assert.match(drift[0], /JitoSOL: oracle price set aside \(spot\.oraclePrice\.ticks=null\)/);
  assert.equal(snapshot.spotCollaterals.length, LIVE.spotCollaterals.length);
  assert.equal(snapshot.spotCollaterals[at].spot.oraclePrice, null);
  assert.deepEqual(snapshot.markets.map((market) => market.marketPubkey), LIVE.markets.map((market) => market.marketPubkey));
  assert.equal(snapshot.exchange.currentAuthorities.rootAuthority, LIVE.exchange.currentAuthorities.rootAuthority);
});

test("a number past the safe range in one market leaves that market out; the other market is untouched", () => {
  const raw = copy();
  const btc = indexOf(raw, "markets", "BTC");
  raw.markets[btc].openInterestCapBaseLots = 1.5e30;
  const { snapshot, drift } = parseExchangeSnapshot(raw);
  assert.deepEqual(snapshot.markets.map((market) => market.symbol), ["SOL"]);
  assert.equal(drift.length, 1);
  assert.match(drift[0], /^market BTC left out \(openInterestCapBaseLots=1\.5e\+30\)$/);
});

test("a broken spot collateral field other than its oracle leaves only that collateral out", () => {
  const raw = copy();
  const at = indexOf(raw, "spotCollaterals", "wETH");
  raw.spotCollaterals[at].spot.currGlobalBalance = "12.5";
  const { snapshot, drift } = parseExchangeSnapshot(raw);
  assert.equal(snapshot.spotCollaterals.length, LIVE.spotCollaterals.length - 1);
  assert.equal(snapshot.spotCollaterals.some((entry) => entry.symbol === "wETH"), false);
  assert.match(drift[0], /^collateral wETH left out \(spot\.currGlobalBalance="12\.5"\)$/);
});

test("an exchange-wide field is never guessed: the refusal names its path", () => {
  const raw = copy();
  raw.slot = null;
  assert.throws(() => parseExchangeSnapshot(raw), /Phoenix snapshot does not fit the SDK: slot/);
});

test("repairExchangeSnapshot refuses paths it does not own and keeps its input unchanged", () => {
  const raw = copy();
  assert.equal(repairExchangeSnapshot(raw, []), null);
  assert.equal(repairExchangeSnapshot(raw, [["exchange", "usdcMint"]]), null);
  assert.equal(repairExchangeSnapshot(raw, [["markets", 99, "tickSize"]]), null);
  assert.equal(repairExchangeSnapshot(null, [["markets", 0]]), null);
  const repaired = repairExchangeSnapshot(raw, [["markets", 0, "tickSize"], ["markets", 0, "makerFee"]]);
  assert.equal(repaired.value.markets.length, LIVE.markets.length - 1);
  assert.equal(repaired.drift.length, 1, "one entry is named once");
  assert.equal(raw.markets.length, LIVE.markets.length, "the input is not mutated");
});
