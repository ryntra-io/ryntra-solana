/**
 * «Create a pool» apart from the markup: the wallet's coins, the two amounts against what it holds and the SOL
 * kept aside, the engine's request, the Review's figures, the pool a refusal names — and the words in both languages.
 * No network.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CREATE_RESERVE_LAMPORTS, FEE_CHOICES, WRAPPED_SOL, coinOf, createChoice, createFigures, existingPoolOf, isCreateReview, startPrice, walletCoins } from "./model.ts";
import { CREATE_POOL } from "./words.ts";

const MINE = "M1NEcoin1111111111111111111111111111111111";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const PERSON = "8dRtxg5xzetRyzYjyWPhcLMAVdyhbPpJo1u1J87Fh9XL";

const holdings = {
  owner: PERSON,
  complete: true,
  sol: { spendableRaw: "2000000000", decimals: 9 },
  tokens: new Map([
    [MINE, { spendableRaw: "5000000000000", decimals: 9 }],
    [USDC, { spendableRaw: "800000000", decimals: 6 }],
    ["Empty111111111111111111111111111111111111111", { spendableRaw: "0", decimals: 6 }],
  ]),
  names: new Map([[USDC, { symbol: "USDC", name: "USD Coin", verified: true, icon: null }]]),
};

test("the wallet's coins: SOL first, every coin it holds — a coin with no name by its address — none it holds none of", () => {
  const coins = walletCoins(holdings);
  assert.deepEqual(coins.map((coin) => coin.symbol), ["SOL", "USDC", "M1NE…"]);
  assert.equal(coins[0].mint, WRAPPED_SOL);
  assert.equal(coinOf(coins, MINE).decimals, 9);
  assert.equal(coinOf(coins, "Nope"), null);
  assert.deepEqual(walletCoins(null), []);
});

test("the request: two different coins the wallet holds, both amounts, a fee the program takes, SOL kept aside", () => {
  const coins = walletCoins(holdings);
  const [sol, usdc, mine] = coins;
  const ok = createChoice(PERSON, mine, usdc, { a: "1000", b: "500" }, 100, 2_000_000_000n);
  assert.equal(ok.problem, null);
  assert.deepEqual(ok.body, { action: "create", venue: "meteora-damm2", request: { owner: PERSON, mintA: MINE, amountA: "1000000000000", mintB: USDC, amountB: "500000000", feeBps: 100 } });
  assert.match(ok.key, /^create:8dRt.*:100$/);
  assert.equal(createChoice(PERSON, null, usdc, { a: "1", b: "1" }, 100, null).problem, "pick");
  assert.equal(createChoice(PERSON, usdc, usdc, { a: "1", b: "1" }, 100, null).problem, "same");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "1", b: "" }, 100, null).problem, "format", "a new pool takes both coins");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "", b: "" }, 100, null).problem, null, "an empty form says nothing yet");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "6000", b: "1" }, 100, null).problem, "a");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "1", b: "900" }, 100, null).problem, "b");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "1", b: "1" }, 0, null).problem, "fee");
  assert.equal(createChoice(PERSON, mine, usdc, { a: "1", b: "1" }, 100, CREATE_RESERVE_LAMPORTS - 1n).problem, "sol");
  assert.equal(createChoice(PERSON, sol, usdc, { a: "1.99", b: "1" }, 100, 2_000_000_000n).problem, "sol", "SOL put in counts beside SOL kept aside");
  assert.equal(createChoice(null, mine, usdc, { a: "1", b: "1" }, 100, null).key, null, "no wallet, no Review");
  for (const bps of FEE_CHOICES) assert.equal(createChoice(PERSON, mine, usdc, { a: "1", b: "1" }, bps, null).problem, null);
});

test("the start price the amounts make, and a Review as the form reads it", () => {
  const [, usdc, mine] = walletCoins(holdings);
  assert.equal(startPrice(mine, usdc, { a: "1000", b: "500" }), 0.5);
  assert.equal(startPrice(mine, usdc, { a: "0", b: "500" }), null);
  const review = {
    preview: { pool: "NewPoo1111111111111111111111111111111111111", price: "0.5", deposit: { x: { units: "999999999999" }, y: { units: "500000000" } }, rent: [{ direction: "pay", lamports: "9900000", refundable: true }, { direction: "pay", lamports: "12700000", refundable: false }] },
    networkFeeLamports: "5000",
  };
  assert.deepEqual(createFigures(review, mine, usdc), { goesIn: ["999.999999 M1NE…", "500 USDC"], depositBack: 9_900_000n, kept: 12_700_000n, network: 5_000n, reserve: 22_605_000n, price: "0.5", pool: review.preview.pool, coinFee: false, startGapPct: null });
  // Only an answer with the figures and the bytes is a Review: anything else is said as one that did not come.
  const whole = { ...review, transactions: [{ wireBase64: "AQ==", presigned: [] }] };
  assert.equal(isCreateReview(whole), true);
  assert.equal(isCreateReview(review), false);
  assert.equal(isCreateReview({ ...whole, preview: { ...review.preview, deposit: { x: {}, y: { units: "1" } } } }), false);
  assert.equal(isCreateReview({ ...whole, networkFeeLamports: undefined }), false);
  assert.equal(isCreateReview(null), false);
});

test("a pair that has its pool: the refusal names it, the form leads there", () => {
  const pool = "DAMMpoo1JUPusdc11111111111111111111111111111";
  assert.equal(existingPoolOf("POOL_EXISTS", pool), pool);
  assert.equal(existingPoolOf("POOL_EXISTS", "This pair has a pool."), null);
  assert.equal(existingPoolOf("UNAVAILABLE", pool), null);
});

test("the words: both languages say the same keys, without tech, without «coming», without a promise of income", () => {
  assert.deepEqual(Object.keys(CREATE_POOL.uk).sort(), Object.keys(CREATE_POOL.en).sort());
  for (const lang of ["en", "uk"]) {
    for (const [key, value] of Object.entries(CREATE_POOL[lang])) {
      const text = typeof value === "function" ? value("A", "1", "B") : value;
      assert.doesNotMatch(text, /\b(API|DLMM|DAMM|mint|lamport|bps|engine|route|program)\b/i, `${lang}.${key}`);
      assert.doesNotMatch(text, /coming|soon|скоро|guarantee|x1000|гарант/i, `${lang}.${key}`);
    }
  }
});

test("the way in: Earn's filters lead to /pool/new; the page passes a coin the wallet holds", () => {
  const chooser = readFileSync(new URL("../../earn/Chooser.tsx", import.meta.url), "utf8");
  assert.match(chooser, /<Link href="\/pool\/new" className=\{e\.chip\} data-earn="create-pool">/);
  const page = readFileSync(new URL("../../../app/(terminal)/pool/new/page.tsx", import.meta.url), "utf8");
  assert.match(page, /<CreatePoolScreen coin=\{coin\} \/>/);
});

test("before the signature: a coin that takes its own fee on every transfer is said, and a start price far from the market's is warned of — never refused", () => {
  const [, usdc, mine] = walletCoins(holdings);
  const review = (over = {}) => ({
    preview: { pool: "NewPoo1111111111111111111111111111111111111", price: "0.5", deposit: { x: { units: "1000000000000" }, y: { units: "500000000" } }, rent: [], notices: [], ...over.preview },
    networkFeeLamports: "5000",
    startGap: null,
    ...over.review,
  });
  assert.equal(createFigures(review({ preview: { notices: ["transfer_fee"] } }), mine, usdc).coinFee, true);
  assert.equal(createFigures(review(), mine, usdc).coinFee, false);
  assert.equal(createFigures(review({ review: { startGap: { pct: 12.5, far: true } } }), mine, usdc).startGapPct, 12.5);
  assert.equal(createFigures(review({ review: { startGap: { pct: -4, far: true } } }), mine, usdc).startGapPct, -4);
  assert.equal(createFigures(review({ review: { startGap: { pct: 0.4, far: false } } }), mine, usdc).startGapPct, null, "within 1 %: nothing to say");
  assert.equal(createFigures(review(), mine, usdc).startGapPct, null, "the market prices a coin not: nothing to set it against");
  assert.equal(CREATE_POOL.en.startFar("12.5", "above"), "The start price is 12.5% above the market’s");
  assert.equal(CREATE_POOL.uk.startFar("4", "below"), "Стартова ціна на 4% нижча за ринкову");
  for (const lang of ["en", "uk"]) for (const key of ["startFarWhy", "coinFee", "coinFeeWhy"]) assert.ok(CREATE_POOL[lang][key], `${lang}.${key}`);
  const screen = readFileSync(new URL("./CreatePoolScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /figures && figures\.startGapPct !== null \? \(\n\s+<OneLine tone="warn" label=\{t\.start\} line=\{t\.startFar\(/);
  assert.match(screen, /figures\?\.coinFee \? \(\n\s+<OneLine label=\{w\.coinFeeLabel\} line=\{t\.coinFee\}>/);
});
