// Run from repo root: node --test lib/liquidity/studio/two-coin.test.mjs
//
// Any pool of DLMM and DAMM v2 takes an add of its own two coins: the pool's read for the form, and DAMM v2's
// price check against the market's (the DLMM doors' verdicts, on a curve).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { DAMM_POOL_UNREAD, DAMM_STEP_BPS, dammChainFirst, dammChainHold, dammFirstDeposit, dammHold, marketPriceOf } = await import("./damm-first.ts");
const { dammFirstDepositHold } = await import("./damm-first.server.ts");
const { kindOfVenue, twoCoinPoolOf, unitsAgree, venueOfKind } = await import("./two-coin.ts");

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

/** A DAMM v2 record of JUP · USDC: JUP at $0.50 on the market, the pool's own price `price` USDC per JUP. */
const record = (over = {}) => ({
  kind: "damm-v2",
  address: "DAMMpoo1JUPusdc11111111111111111111111111111",
  name: "JUP-USDC",
  x: { mint: JUP, symbol: "JUP", name: "Jupiter", decimals: 6, verified: true, priceUsd: 0.5 },
  y: { mint: USDC, symbol: "USDC", name: "USD Coin", decimals: 6, verified: true, priceUsd: 1 },
  price: 0.5,
  tvlUsd: 250_000,
  volume24hUsd: null,
  fees24hUsd: null,
  baseFeePct: 0.25,
  dynamicFeePct: null,
  maxFeePct: null,
  protocolSharePct: 20,
  binStepBps: null,
  range: null,
  compounding: false,
  ...over,
});

test("DAMM v2: the market's price of the pair is each coin's dollars, Y per one X", () => {
  assert.equal(marketPriceOf(record()), 0.5);
  assert.equal(marketPriceOf(record({ y: { ...record().y, priceUsd: null } })), null);
  assert.equal(DAMM_STEP_BPS, 1, "a curve has no steps: the 1 % floor alone bounds the gap");
});

test("DAMM v2: within 1 % — open; beyond it with liquidity — warn; beyond it empty — held, never a deposit at an old price", () => {
  assert.equal(dammFirstDeposit(record({ price: 0.504 })).verdict, "open", "0.8 % is the market's");
  assert.equal(dammHold(dammFirstDeposit(record({ price: 0.504 }))), null);
  const warn = dammFirstDeposit(record({ price: 0.55 }));
  assert.equal(warn.verdict, "warn", "10 % off, the pool holds liquidity: the add stands, said before the signature");
  assert.equal(dammHold(warn), null);
  const held = dammFirstDeposit(record({ price: 0.55, tvlUsd: 0 }));
  assert.equal(held.verdict, "held");
  assert.equal(dammHold(held).code, "PIER_PRICE_STALE");
  assert.match(dammHold(held).message, /10\.00 % above the market's/);
  assert.equal(dammHold(dammFirstDeposit(record({ price: 0.45, tvlUsd: 0 }))).code, "PIER_PRICE_STALE");
});

test("DAMM v2: an empty pool with no market's price is held — unread or unpriced; with liquidity it stands", () => {
  const none = { ...record().x, priceUsd: null };
  assert.equal(dammHold(dammFirstDeposit(record({ tvlUsd: 0, x: none, y: { ...record().y, priceUsd: null } }))).code, "PIER_MARKET_UNREAD");
  assert.equal(dammHold(dammFirstDeposit(record({ tvlUsd: 0, x: none }))).code, "PIER_MARKET_UNPRICED");
  assert.equal(dammHold(dammFirstDeposit(record({ x: none }))), null, "a pool that holds liquidity stands without the market");
  assert.equal(dammHold(dammFirstDeposit(record({ tvlUsd: null, x: none }))), null, "a pool whose liquidity is not stated is not called empty");
});

test("any pool reads for the form: both coins with their decimals, the pool's price, the Harbor's word", () => {
  const read = twoCoinPoolOf(record(), { add: true, stopped: false });
  assert.deepEqual(read, {
    venue: "meteora-damm2",
    pool: record().address,
    x: { mint: JUP, symbol: "JUP", decimals: 6 },
    y: { mint: USDC, symbol: "USDC", decimals: 6 },
    price: 0.5,
    far: false,
    add: "on",
    stopped: false,
  });
  assert.equal(twoCoinPoolOf(record({ price: 0.55 }), { add: true, stopped: false }).far, true, "far from the market: one line before the signature");
  assert.equal(twoCoinPoolOf({ ...record(), kind: "dlmm", price: 0.55 }, { add: true, stopped: false }).far, false, "DLMM's own door reads the bins");
  assert.equal(twoCoinPoolOf({ ...record(), kind: "dlmm" }, { add: true, stopped: false }).venue, "meteora-dlmm");
  assert.equal(twoCoinPoolOf(record(), { add: false, stopped: true }).add, "off");
  assert.equal(twoCoinPoolOf(record({ x: { ...record().x, symbol: "" } }), { add: true, stopped: false }).x.symbol, "JUPy…");
  assert.equal(twoCoinPoolOf(record({ price: null }), { add: true, stopped: false }).price, null);
  assert.equal(twoCoinPoolOf(null, { add: true, stopped: false }), null);
  assert.equal(twoCoinPoolOf(record({ y: { ...record().y, decimals: null } }), { add: true, stopped: false }), null, "units not stated: nothing can be counted");
  assert.equal(twoCoinPoolOf(record({ y: record().x }), { add: true, stopped: false }), null, "one coin twice is no pair");
});

test("a venue as the terminal and the engine spell it", () => {
  assert.equal(kindOfVenue("dlmm"), "dlmm");
  assert.equal(kindOfVenue("meteora-dlmm"), "dlmm");
  assert.equal(kindOfVenue("damm"), "damm-v2");
  assert.equal(kindOfVenue("damm-v2"), "damm-v2");
  assert.equal(kindOfVenue(" Meteora-DAMM2 "), "damm-v2");
  assert.equal(kindOfVenue("pro"), null);
  assert.equal(kindOfVenue(null), null);
  assert.equal(venueOfKind("damm-v2"), "meteora-damm2");
  assert.equal(venueOfKind("dlmm"), "meteora-dlmm");
});

test("the door: DAMM v2 adds through the same Harbor door — its price against the market's, its coins by their mints", () => {
  const route = readFileSync(new URL("../../../app/api/city/earn/piers/review/route.ts", import.meta.url), "utf8");
  assert.match(route, /readPoolRecord\(damm \? 'damm-v2' : 'dlmm'/);
  assert.match(route, /const stale = damm \? dammFirstDepositHold\(input\.request\.pool, \{ x: BigInt\(input\.request\.amountX\), y: BigInt\(input\.request\.amountY\) \}\)/, "DAMM v2's price check reads the pool on the chain, with the deposit it would take");
  assert.doesNotMatch(route, /dammFirstDeposit\(record/, "never the indexed record before a signature");
  assert.match(route, /if \(!unitsAgree\(mints\.units, preview\)\) return liquidityFailure\(409, 'COIN_UNITS'/);
  assert.match(route, /mintsCoinHold\(\[record\.pool!\.x\.mint, record\.pool!\.y\.mint\]\)/);
  const zap = readFileSync(new URL("../../../app/api/city/earn/piers/zap/route.ts", import.meta.url), "utf8");
  assert.match(zap, /if \(!pool \|\| !isSolPair\(pool\.x\.mint, pool\.y\.mint\)\) return liquidityFailure\(403, 'PIER_PAIR'/, "a Zap is paid in SOL: it keeps SOL on a side");
});

/* 100 JUP and 50 USDC go in; JUP at $0.50 on the market. */
const DEPOSIT = { x: 100_000_000n, y: 50_000_000n };
const MARKET = { xUsd: 0.5, yUsd: 1 };
const DEEP = 10n ** 12n;

test("DAMM v2 on the chain: the pool's own price and reserves against the market's — dust far from the market is held as an empty pool", () => {
  assert.equal(dammChainFirst({ price: 0.502, reserveX: DEEP, reserveY: DEEP }, MARKET, DEPOSIT).verdict, "open");
  const deep = dammChainFirst({ price: 0.55, reserveX: DEEP, reserveY: DEEP }, MARKET, DEPOSIT);
  assert.deepEqual([deep.verdict, deep.thin], ["warn", false], "10 % off with real liquidity: the add stands, said before the signature");
  assert.equal(dammChainHold(deep), null);
  const dust = dammChainFirst({ price: 0.55, reserveX: 1_000n, reserveY: 500n }, MARKET, DEPOSIT);
  assert.deepEqual([dust.verdict, dust.empty, dust.thin], ["held", false, true], "a pool not empty but holding less than the deposit: the deposit would set its price");
  assert.equal(dammChainHold(dust).code, "PIER_PRICE_STALE");
  assert.match(dammChainHold(dust).message, /10\.00 % above the market's and the pool holds less than this deposit/);
  assert.match(dammChainHold(dammChainFirst({ price: 0.45, reserveX: 0n, reserveY: 0n }, MARKET, DEPOSIT)).message, /10\.00 % below the market's and the pool holds nothing/);
  assert.equal(dammChainFirst({ price: 0.55, reserveX: 200_000_000n, reserveY: 10n }, MARKET, DEPOSIT).verdict, "warn", "more of one coin than the deposit brings: not dust");
  assert.equal(dammChainHold(dammChainFirst({ price: 0.5, reserveX: 1n, reserveY: 1n }, { xUsd: null, yUsd: null }, DEPOSIT)).code, "PIER_MARKET_UNREAD");
  assert.equal(dammChainHold(dammChainFirst({ price: 0.5, reserveX: 1n, reserveY: 1n }, { xUsd: null, yUsd: 1 }, DEPOSIT)).code, "PIER_MARKET_UNPRICED");
  assert.equal(dammChainHold(dammChainFirst({ price: 0.5, reserveX: DEEP, reserveY: DEEP }, { xUsd: null, yUsd: null }, DEPOSIT)), null, "real liquidity stands without the market");
});

test("DAMM v2 on the chain: a pool the chain did not show — or showed with no price — is not verified, and held", () => {
  assert.equal(dammChainFirst(null, MARKET, DEPOSIT), null);
  assert.deepEqual(dammChainHold(null), DAMM_POOL_UNREAD);
  assert.equal(DAMM_POOL_UNREAD.code, "PIER_MARKET_UNREAD");
  assert.deepEqual(dammChainHold(dammChainFirst({ price: 0, reserveX: DEEP, reserveY: DEEP }, MARKET, DEPOSIT)), DAMM_POOL_UNREAD);
  assert.deepEqual(dammChainHold(dammChainFirst({ price: Number.NaN, reserveX: DEEP, reserveY: DEEP }, MARKET, DEPOSIT)), DAMM_POOL_UNREAD);
});

test("the DAMM v2 door reads the pool and the market right before the Review; nothing read in time is held", async () => {
  const read = (pool) => async () => ({ x: JUP, y: USDC, pool });
  const market = async () => ({ [JUP]: 0.5, [USDC]: 1 });
  assert.equal((await dammFirstDepositHold("P", DEPOSIT, { read: read({ price: 0.55, reserveX: 1_000n, reserveY: 500n }), market })).code, "PIER_PRICE_STALE");
  assert.equal(await dammFirstDepositHold("P", DEPOSIT, { read: read({ price: 0.55, reserveX: DEEP, reserveY: DEEP }), market }), null);
  assert.equal(await dammFirstDepositHold("P", DEPOSIT, { read: read({ price: 0.501, reserveX: 1n, reserveY: 1n }), market }), null, "dust at the market's price: open");
  assert.deepEqual(await dammFirstDepositHold("P", DEPOSIT, { read: async () => null, market }), DAMM_POOL_UNREAD);
  assert.deepEqual(await dammFirstDepositHold("P", DEPOSIT, { read: async () => { throw new Error("rpc"); }, market }), DAMM_POOL_UNREAD);
  assert.deepEqual(await dammFirstDepositHold("P", DEPOSIT, { read: () => new Promise(() => {}), market, ms: 20 }), DAMM_POOL_UNREAD, "past its deadline: try again");
  assert.equal((await dammFirstDepositHold("P", DEPOSIT, { read: read({ price: 0.5, reserveX: 1n, reserveY: 1n }), market: async () => { throw new Error("down"); } })).code, "PIER_MARKET_UNREAD");
  let asked = null;
  await dammFirstDepositHold("P", DEPOSIT, { read: read({ price: 0.5, reserveX: DEEP, reserveY: DEEP }), market: async (mints) => { asked = mints; return {}; } });
  assert.deepEqual(asked, [JUP, USDC], "the pool's own two mints, as the chain names them");
});

test("the units: what the form counted with the record's decimals must be what the Review read from each mint", () => {
  const add = (dx, dy) => ({ action: "add", deposit: { x: { units: "1", asset: JUP, decimals: dx }, y: { units: "1", asset: USDC, decimals: dy } } });
  const stated = { x: { decimals: 6 }, y: { decimals: 6 } };
  assert.equal(unitsAgree(stated, add(6, 6)), true);
  assert.equal(unitsAgree(stated, add(9, 6)), false, "the record says 6, the mint 9: every amount a thousandfold off");
  assert.equal(unitsAgree(stated, add(6, 8)), false);
  assert.equal(unitsAgree({ x: { decimals: null }, y: { decimals: null } }, add(9, 6)), true, "a record that states none counted nothing in them");
  assert.equal(unitsAgree(stated, { action: "remove" }), false);
  assert.equal(unitsAgree(stated, null), false);
  assert.equal(unitsAgree(stated, { action: "add", deposit: { x: { units: "1" }, y: { units: "1" } } }), false, "a Review that names no decimals does not agree");
});
