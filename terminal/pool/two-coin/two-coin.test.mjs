/**
 * A position in any Meteora pool (DLMM or DAMM v2) put in with its own two coins, a pool without SOL included,
 * apart from the markup: the second amount on DAMM v2's curve, DLMM's place by the coins given, the wallet against both
 * coins and the SOL kept aside, the engine's request, the Review's figures, the refusals' words — and the words
 * themselves, a person's, in both languages. No network.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { EARN } from "../../earn/words.ts";
import { NO_TYPED, addBody, choiceOf, countedAlike, figuresOf, followOf, follows, placeOf, typedAfter } from "./model.ts";
import { noticeWord } from "./notice.ts";
import { TWO_COIN } from "./words.ts";

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL = "So11111111111111111111111111111111111111112";
const PERSON = "8dRtxg5xzetRyzYjyWPhcLMAVdyhbPpJo1u1J87Fh9XL";

/** JUP · USDC — no SOL on either side — at 0.5 USDC a JUP. */
const pool = (over = {}) => ({
  venue: "meteora-damm2",
  pool: "DAMMpoo1JUPusdc11111111111111111111111111111",
  x: { mint: JUP, symbol: "JUP", decimals: 6 },
  y: { mint: USDC, symbol: "USDC", decimals: 6 },
  price: 0.5,
  far: false,
  add: "on",
  stopped: false,
  ...over,
});
const dlmm = (over = {}) => pool({ venue: "meteora-dlmm", ...over });
const wallet = (over = {}) => ({
  owner: PERSON,
  complete: true,
  sol: { spendableRaw: "1000000000" },
  tokens: new Map([
    [JUP, { spendableRaw: "200000000" }],
    [USDC, { spendableRaw: "50000000" }],
  ]),
  ...over,
});

test("DAMM v2: the second amount follows the first at the pool's price — both go in at its proportion", () => {
  assert.equal(follows(pool()), true);
  assert.equal(follows(dlmm()), false);
  assert.equal(followOf(pool(), "x", "100"), "50");
  assert.equal(followOf(pool(), "y", "50"), "100");
  assert.equal(followOf(pool(), "x", "abc"), "");
  assert.equal(followOf(pool({ price: null }), "x", "100"), "", "no price, nothing to follow");
  assert.deepEqual(typedAfter(pool(), NO_TYPED, "x", "100"), { x: "100", y: "50", lead: "x" });
  assert.deepEqual(typedAfter(pool(), NO_TYPED, "y", "5"), { x: "10", y: "5", lead: "y" });
});

test("DLMM: each amount is the person's own; one coin alone waits on its side of the price", () => {
  assert.deepEqual(typedAfter(dlmm(), NO_TYPED, "x", "100"), { x: "100", y: "", lead: "x" });
  assert.deepEqual(typedAfter(dlmm(), { x: "100", y: "", lead: "x" }, "y", "3"), { x: "100", y: "3", lead: "y" });
  assert.equal(placeOf(1n, 1n), "around");
  assert.equal(placeOf(1n, 0n), "above", "X alone sells as the price rises");
  assert.equal(placeOf(0n, 1n), "below", "Y alone buys as the price falls");
});

test("the wallet against both coins, and SOL kept aside for the deposit and the network", () => {
  const ok = choiceOf(pool(), PERSON, { x: "100", y: "50", lead: "x" }, wallet(), "even", "balanced");
  assert.deepEqual([ok.x, ok.y, ok.problem], ["100000000", "50000000", null]);
  assert.match(ok.key, /^two-coin:8dRt.*:meteora-damm2:DAMM.*:curve:100000000:50000000$/);
  assert.equal(choiceOf(pool(), PERSON, { x: "300", y: "150", lead: "x" }, wallet(), "even", "balanced").problem, "x");
  assert.equal(choiceOf(pool(), PERSON, { x: "100", y: "60", lead: "y" }, wallet(), "even", "balanced").problem, "y");
  assert.equal(choiceOf(pool(), PERSON, { x: "100", y: "50", lead: "x" }, wallet({ sol: { spendableRaw: "1000" } }), "even", "balanced").problem, "sol");
  assert.equal(choiceOf(pool(), PERSON, { x: "1,2", y: "", lead: "x" }, wallet(), "even", "balanced").problem, "format");
  assert.equal(choiceOf(pool(), PERSON, { x: "100", y: "", lead: "x" }, wallet(), "even", "balanced").problem, "format", "the curve takes both coins");
  assert.equal(choiceOf(dlmm(), PERSON, { x: "100", y: "", lead: "x" }, wallet(), "even", "balanced").problem, null, "DLMM takes one coin alone");
  assert.equal(choiceOf(pool(), null, { x: "100", y: "50", lead: "x" }, wallet(), "even", "balanced").key, null, "no wallet, no Review");
  assert.equal(choiceOf(pool(), PERSON, { x: "100", y: "50", lead: "x" }, null, "even", "balanced").problem, null, "a wallet not read yet fits: the engine has the last word");
  /* SOL as a coin of the pool: what goes in counts beside what is kept aside. */
  const solPool = dlmm({ x: { mint: SOL, symbol: "SOL", decimals: 9 } });
  assert.equal(choiceOf(solPool, PERSON, { x: "0.99", y: "", lead: "x" }, wallet(), "even", "balanced").problem, "x");
});

test("the engine's add: DAMM v2's curve as it is; DLMM's range in the goal's shape, on its side of the price", () => {
  const damm = addBody(pool(), PERSON, choiceOf(pool(), PERSON, { x: "100", y: "50", lead: "x" }, wallet(), "even", "balanced"), "even", "balanced");
  assert.deepEqual(damm, { action: "add", venue: "meteora-damm2", request: { pool: pool().pool, owner: PERSON, amountX: "100000000", amountY: "50000000", slippageBps: 100 } });
  const above = addBody(dlmm(), PERSON, choiceOf(dlmm(), PERSON, { x: "100", y: "", lead: "x" }, wallet(), "near", "dense"), "near", "dense");
  assert.deepEqual(above.range, { place: "above", half: 5 });
  assert.equal(above.request.shape, "curve");
  assert.equal(above.request.amountY, "0");
  const around = addBody(dlmm(), PERSON, choiceOf(dlmm(), PERSON, { x: "1", y: "1", lead: "x" }, wallet(), "even", "calm"), "even", "calm");
  assert.deepEqual(around.range, { place: "around", half: 34 });
});

test("a Review as the form reads it: what goes in, the deposit that comes back, the space that does not, the network", () => {
  const review = {
    preview: {
      action: "add",
      deposit: { x: { units: "100000000" }, y: { units: "48000000" } },
      rent: [
        { direction: "pay", lamports: "57000000", refundable: true },
        { direction: "pay", lamports: "1000000", refundable: false },
      ],
      notices: ["partial_deposit"],
    },
    networkFeeLamports: "10000",
    transactions: [{}, {}],
  };
  assert.deepEqual(figuresOf(review, pool()), { goesIn: ["100 JUP", "48 USDC"], depositBack: 57_000_000n, kept: 1_000_000n, network: 10_000n, reserve: 58_010_000n, transactions: 2, partial: true });
});

test("the refusals in the form's words: the door's own, Earn's for the rest, «not sent» for anything unknown", () => {
  assert.deepEqual(noticeWord("PIER_CLOSED"), { book: "two", key: "closed" });
  assert.deepEqual(noticeWord("ACTIONS_CLOSED"), { book: "two", key: "closed" });
  assert.deepEqual(noticeWord("PIER_PRICE_STALE"), { book: "earn", key: "fPriceStale" });
  assert.deepEqual(noticeWord("COIN_UNREAD"), { book: "earn", key: "marketUnread" });
  assert.deepEqual(noticeWord("PIER_STOPPED"), { book: "earn", key: "fPaused" });
  assert.deepEqual(noticeWord("__proto__"), { book: "earn", key: "notSent" });
  for (const lang of ["en", "uk"]) for (const code of ["PIER_PRICE_STALE", "COIN_UNREAD", "WALLET_REFUSED", "SIMULATION_FAILED"]) assert.ok(EARN[lang][noticeWord(code).key], `${lang} ${code}`);
});

test("the words: both languages say the same keys, without tech, without «coming», without a promise of income", () => {
  const en = Object.keys(TWO_COIN.en).sort();
  assert.deepEqual(Object.keys(TWO_COIN.uk).sort(), en);
  for (const lang of ["en", "uk"]) {
    for (const [key, value] of Object.entries(TWO_COIN[lang])) {
      const text = typeof value === "function" ? value("JUP") : value;
      assert.doesNotMatch(text, /\b(API|DLMM|DAMM|pool_|mint|lamport|bps|engine|route)\b/i, `${lang}.${key}: no technical words`);
      assert.doesNotMatch(text, /coming|soon|скоро/i, `${lang}.${key}`);
      assert.doesNotMatch(text, /guarantee|x1000|гарант/i, `${lang}.${key}`);
    }
  }
});

test("the pool's page: no «Positions here — coming» left; any DLMM and DAMM v2 pool opens the form of two coins", () => {
  const words = readFileSync(new URL("../words.ts", import.meta.url), "utf8");
  assert.doesNotMatch(words, /Positions here — coming|Позиції тут — скоро|Positions here are coming/);
  const side = readFileSync(new URL("../PoolSide.tsx", import.meta.url), "utf8");
  assert.match(side, /pool\.venue === 'damm' \? \(/);
  assert.match(side, /<TwoCoinTicket place=\{\{ venue: 'dlmm', address: pool\.address, stepBps: pool\.stepBps \}\}/);
  const way = readFileSync(new URL("../position-way.ts", import.meta.url), "utf8");
  /* Every other DLMM and DAMM v2 pool — a pair without SOL included — ends on «open»: no pool of Meteora's is shown without a way in. */
  assert.match(way, /\(`\.\/two-coin\/`\)\.\n {2}return 'open';\n\}/);
});

test("the units: a Review that read a mint's decimals other than the pool's record is never drawn or signed — one line says so", () => {
  const review = (dx, dy) => ({ preview: { action: "add", deposit: { x: { units: "100000000", decimals: dx }, y: { units: "50000000", decimals: dy } }, rent: [], notices: [] } });
  assert.equal(countedAlike(review(6, 6), pool()), true);
  assert.equal(countedAlike(review(9, 6), pool()), false, "typed as 6 places, the chain says 9: a thousandfold off");
  assert.equal(countedAlike(review(6, 8), pool()), false);
  assert.deepEqual(noticeWord("COIN_UNITS"), { book: "two", key: "units" });
  for (const lang of ["en", "uk"]) assert.ok(TWO_COIN[lang].units, lang);
  const store = readFileSync(new URL("./store.ts", import.meta.url), "utf8");
  assert.match(store, /if \(read && !countedAlike\(answer\.value, read\)\) return set\(\{ phase: 'idle', reviewed: null, notice: \{ tone: 'error', code: 'COIN_UNITS' \} \}\);/);
});
