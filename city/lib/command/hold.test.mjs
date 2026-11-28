import assert from "node:assert/strict";
import test from "node:test";

import { HOLD_MONTHS_DEFAULT, HOLD_X_DEFAULT, lockOf, monthsOf, nearestMonths, nearestX, readHold, termOf } from "./hold.ts";
import { bookOf, fit, keyOf, parse, SOL_COIN } from "./parse.ts";
import { DOORS, run } from "./run.ts";

/* «launch me a token and hold my coins above ×N until <when>» — the agent's sentence of the Conviction Pool. */

const KITE_MINT = "K1te111111111111111111111111111111111111111";
const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const tower = (id, symbol, mcap) => ({ id, symbol, name: symbol, icon: null, verified: true, mcap, liquidity: 1e6 });
const BOOK = bookOf([tower(JUP_MINT, "JUP", 1e9), tower(KITE_MINT, "KITE", 1e6)]);
const KITE = BOOK.coins.find((c) => c.mint === KITE_MINT);
const JUP = BOOK.coins.find((c) => c.mint === JUP_MINT);
const USDC = BOOK.coins.find((c) => c.mint === USDC_MINT);
const NONE = { subject: null };
const OPEN = { trade: true, spot: true, money: true, earn: true, launch: true, hold: true };
/** 27 November 2026, noon, in the speaker's own time. */
const NOW = new Date(2026, 10, 27, 12);

const read = (text, context = NONE) => parse(text, BOOK, context);

test("the four sentences of the task read into a launch with its hold, or a coin's hold", () => {
  const summer = { kind: "until", month: 5, day: 1, year: null };
  assert.deepEqual(read("launch me a token Kite and hold my coins above 2x until summer"), {
    kind: "launch",
    symbol: "KITE",
    name: "Kite",
    hold: { x: 2, xSaid: 2, term: summer },
  });
  assert.deepEqual(read("запусти мені токен Kite і тримай мої монети вище ×2 до літа"), {
    kind: "launch",
    symbol: "KITE",
    name: "Kite",
    hold: { x: 2, xSaid: 2, term: summer },
  });
  assert.deepEqual(read("hold my KITE above 2x for 6 months"), { kind: "hold", coin: KITE, ask: { x: 2, xSaid: 2, term: { kind: "months", months: 6 } }, amount: null, share: null });
  assert.deepEqual(read("тримай мої KITE вище ×1,25 пів року"), { kind: "hold", coin: KITE, ask: { x: 1.25, xSaid: 1.25, term: { kind: "months", months: 6 } }, amount: null, share: null });
  // «Until summer», said on 27.11.2026, is 1.06.2027 — about six months: the lock of six.
  assert.equal(lockOf(summer, NOW), 6);
});

test("the multiple is the nearest of ×1.25 · ×2 · ×5, by ratio; none said — the engine's default", () => {
  assert.deepEqual([1.1, 1.25, 1.5, 1.6, 2, 3, 3.2, 4, 5, 10, 100].map(nearestX), [1.25, 1.25, 1.25, 2, 2, 2, 5, 5, 5, 5, 5]);
  assert.equal(HOLD_X_DEFAULT, 1.25);
  for (const [text, x] of [
    ["hold my coins above x5 for a year", 5],
    ["hold my coins above 1.25x for 3 months", 1.25],
    ["тримай мої монети вище 2х до літа", 2],
    ["тримай мої монети вище ніж у 3 рази пів року", 2],
    ["keep my coins above double for 6 months", 2],
    ["hold my coins over 10x for a year", 5],
  ]) {
    assert.equal(readHold(text)?.ask.x, x, text);
  }
});

test("the term is the nearest lock of 3 · 6 · 12 months — a tie the longer; none said — six", () => {
  assert.deepEqual([0.5, 1, 4.4, 4.5, 5, 6, 9, 10, 24].map(nearestMonths), [3, 3, 3, 6, 6, 6, 12, 12, 12]);
  assert.equal(lockOf(null, NOW), HOLD_MONTHS_DEFAULT);
  const cases = [
    ["for 6 months", 6],
    ["for a year", 12],
    ["for 2 years", 12],
    ["for a quarter", 3],
    ["for 8 weeks", 3],
    ["на 3 місяці", 3],
    ["пів року", 6],
    ["рік", 12],
    ["протягом 12 місяців", 12],
    ["until June", 6],
    ["до червня", 6],
    ["до весни", 3],
    ["до осені", 12],
    ["until 01.03.2027", 3],
    ["до 2027-11-27", 12],
    ["до кінця року", 3],
    ["until the end of the year", 3],
    ["until summer 2028", 12],
    ["for 30 days", 3],
    ["на 200 днів", 6],
  ];
  for (const [text, months] of cases) {
    const term = termOf(text);
    assert.ok(term, text);
    assert.equal(lockOf(term, NOW), months, text);
  }
  // A moment passed is no term: the engine's default.
  assert.equal(monthsOf({ kind: "until", month: 0, day: 1, year: 2026 }, NOW), null);
  assert.equal(lockOf({ kind: "until", month: 0, day: 1, year: 2026 }, NOW), 6);
  // A month named without a year is the next one to come.
  assert.ok(monthsOf({ kind: "until", month: 10, day: 1, year: null }, NOW) > 11);
});

test("without «above» and a multiple, «hold» keeps its old meaning; a multiple of one or less is no ladder", () => {
  for (const text of ["hold my SOL", "тримай мої монети", "hold JUP for 6 months", "тримай їх 5 вище ціни", "hold my coins above 1x", "hold my coins above 0.5x"]) {
    assert.equal(readHold(text), null, text);
  }
  // Ukrainian words that end in a Cyrillic «х» are not a multiple.
  assert.equal(readHold("тримай їх вище цін 5 днів"), null);
  // A question is Ryntra's: «should I hold my coins above 2x?».
  assert.equal(read("should I hold my coins above 2x?").kind, "ask");
  assert.equal(read("hold my coins above 2x for 6 months?").kind, "ask");
});

test("the clause comes out of the launch, so the coin's name stays its own — with a pool and a ladder too", () => {
  // A term the reader does not count is still the clause's: never in the coin's name.
  assert.equal(read("launch Kite, hold my coins above 2x till next year").name, "Kite");
  // A term of another clause is not the hold's.
  assert.equal(readHold("hold my KITE above 2x, sell JUP by June").ask.term, null);
  // «amos» is no «a mos».
  assert.equal(termOf("amos"), null);
  assert.equal(readHold("launch Kite, hold my coins above 2x until June, with a ladder")?.rest.replace(/\s*,\s*/g, ","), "launch Kite,with a ladder");
  const pooled = parse("launch Kite into a pool in 1 hour and hold my coins above 2x until June", BOOK, { subject: null, pools: true });
  assert.equal(pooled.kind, "launch");
  assert.equal(pooled.name, "Kite");
  assert.equal(pooled.symbol, "KITE");
  assert.equal(pooled.pool, "launch Kite into a pool in 1 hour");
  assert.deepEqual(pooled.hold, { x: 2, xSaid: 2, term: { kind: "until", month: 5, day: 1, year: null } });
  assert.deepEqual(read("запусти токен Moon Cat $MOON і тримай мої монети вище ×5 рік"), {
    kind: "launch",
    symbol: "MOON",
    name: "Moon Cat",
    hold: { x: 5, xSaid: 5, term: { kind: "months", months: 12 } },
  });
});

test("a holder names how many: a count of the coin or a share — never the term's number", () => {
  assert.deepEqual([read("hold 1000 KITE above 2x for 6 months").amount, read("hold 1000 KITE above 2x for 6 months").share], ["1000", null]);
  assert.deepEqual([read("тримай половину моїх KITE вище ×2 пів року").amount, read("тримай половину моїх KITE вище ×2 пів року").share], [null, 50]);
  assert.deepEqual([read("hold all my KITE above 5x for a year").amount, read("hold all my KITE above 5x for a year").share], [null, 100]);
  assert.deepEqual([read("hold my KITE for 6 months above 2x").amount, read("hold my KITE for 6 months above 2x").share], [null, null]);
});

test("a hold alone names its coin, the coin on screen when it points at one, or goes to Ryntra", () => {
  assert.deepEqual(read("hold my coins above 2x for 6 months", { subject: JUP }), { kind: "hold", coin: JUP, ask: { x: 2, xSaid: 2, term: { kind: "months", months: 6 } }, amount: null, share: null });
  assert.equal(read("тримай їх вище ×2 пів року", { subject: KITE }).coin, KITE);
  // Without a coin on screen, «my coins» names none.
  assert.equal(read("hold my coins above 2x for 6 months").kind, "ask");
  // A ticker the city has no tower for is never replaced by the coin on screen.
  assert.equal(read("hold my ZZZQ above 2x", { subject: JUP }).kind, "ask");
  // SOL and USDC are not a launch's coins to ladder.
  assert.equal(read("hold my SOL above 2x for a year").kind, "ask");
  // A pasted address is that coin.
  const pasted = read(`hold ${"7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"} above 2x`);
  assert.equal(pasted.kind, "hold");
  assert.equal(pasted.coin.mint, "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU");
  // Another action beside the hold is not guessed: Ryntra.
  assert.equal(read("buy KITE for 1 SOL and hold my coins above 2x").kind, "ask");
  // A sentence that only shares the words is not a hold.
  for (const text of ["hold KITE, buy more JUP if over 2x", "keep an eye on KITE above 2x", "launch Kite and keep the price above 2x", "launch Kite and hold my JUP above 2x", "hold KITE and JUP above 2x"]) {
    assert.notEqual(read(text, { subject: KITE }).kind, "hold", text);
    assert.equal(read(text, { subject: KITE }).hold, undefined, text);
  }
  // The launch's own coin by its ticker, and a term inside the clause, are the hold's.
  assert.equal(read("launch Kite and hold my KITE above 2x").hold.x, 2);
  assert.deepEqual(read("hold my KITE for 6 months above 2x").ask.term, { kind: "months", months: 6 });
  // The guide answers how it works; the hold is not read out of a question.
  assert.notEqual(read("how do I hold my coins above 2x").kind, "hold");
});

test("where the Conviction screens are shut, the launch opens plain and a hold alone is not offered", () => {
  const launch = read("launch me a token Kite and hold my coins above 2x until summer");
  const { hold: _hold, ...plain } = launch;
  assert.deepEqual(fit(launch, { ...OPEN, hold: false }), plain);
  assert.deepEqual(fit(launch, OPEN), launch);
  assert.equal(fit(read("hold my KITE above 2x"), { ...OPEN, hold: false }), null);
  assert.deepEqual(fit(read("hold my KITE above 2x"), OPEN).coin, KITE);
  assert.equal(keyOf(read("hold my KITE above 2x")), `hold:${KITE_MINT}`);
});

test("the runner only opens and fills: the launch with its hold, the coin's «Hold & believe»", () => {
  const calls = [];
  const doors = Object.fromEntries(DOORS.map((name) => [name, (...args) => calls.push([name, ...args])]));
  run(read("launch me a token Kite and hold my coins above 2x until summer"), doors);
  run(read("hold my KITE above 2x for 6 months"), doors);
  assert.deepEqual(calls, [
    ["openLaunch", { symbol: "KITE", name: "Kite", hold: { x: 2, xSaid: 2, term: { kind: "until", month: 5, day: 1, year: null } } }],
    ["openHold", KITE, { x: 2, xSaid: 2, term: { kind: "months", months: 6 } }, { amount: null, share: null }],
  ]);
});

/* «Put 1 SOL into SOL-USDC on DLMM Pro» — the pair's pool, with the amount in SOL. */

test("a deposit into a pair's pool: DLMM Pro when said, else the pair's best — the amount in SOL", () => {
  const pair = [SOL_COIN, USDC];
  assert.deepEqual(read("put 1 SOL into SOL-USDC on DLMM Pro"), { kind: "pool", pair, amount: "1", pro: true });
  assert.deepEqual(read("add 1 SOL to the SOL-USDC pool"), { kind: "pool", pair, amount: "1", pro: false });
  assert.deepEqual(read("поклади 1 SOL у пул Pro SOL-USDC"), { kind: "pool", pair, amount: "1", pro: true });
  assert.deepEqual(read("поклади 0,5 SOL у пул про SOL-USDC"), { kind: "pool", pair, amount: "0.5", pro: true });
  assert.deepEqual(read("додай 2 SOL у пул SOL/USDC"), { kind: "pool", pair, amount: "2", pro: false });
  assert.deepEqual(read("deposit 1 sol into JUP-SOL on Meteora DLMM Pro"), { kind: "pool", pair: [JUP, SOL_COIN], amount: "1", pro: true });
  // Dollars, or another coin, are not what the tickets take: the amount is left for the person.
  assert.deepEqual(read("put $50 into SOL-USDC on DLMM Pro"), { kind: "pool", pair, amount: null, pro: true });
  assert.deepEqual(read("put 10 USDC into the SOL-USDC pool"), { kind: "pool", pair, amount: null, pro: false });
  assert.deepEqual(read("add to the SOL-USDC pool on DLMM Pro"), { kind: "pool", pair, amount: null, pro: true });
  // The other way for the money, a trade, or a list is not a deposit.
  for (const text of ["remove 1 SOL from SOL-USDC pool", "withdraw from the SOL-USDC pool", "swap 1 SOL to USDC in the SOL-USDC pool", "sell 1 SOL in the SOL-USDC pool", "buy 1 SOL in the SOL-USDC pool", "add JUP-SOL to my watchlist", "SOL-USDC pool on DLMM Pro", "виведи 1 SOL з пулу SOL-USDC"]) {
    assert.notEqual(read(text).kind, "pool", text);
  }
  // «про» is «about» in Ukrainian: only right after «пул» it is DLMM Pro.
  assert.equal(read("поклади 1 SOL у SOL-USDC пул").pro, false);
  // No pair, or a pair the city does not know both coins of: as before.
  assert.deepEqual(read("add 1 SOL to the pool"), { kind: "earn" });
  assert.equal(read("put 1 SOL into SOL-ZZZQ on DLMM Pro").kind, "ask");
  assert.equal(read("add funds").kind, "money");
  assert.deepEqual(fit(read("put 1 SOL into SOL-USDC on DLMM Pro"), { ...OPEN, earn: false }), null);
  const calls = [];
  run(read("put 1 SOL into SOL-USDC on DLMM Pro"), Object.fromEntries(DOORS.map((name) => [name, (...args) => calls.push([name, ...args])])));
  assert.deepEqual(calls, [["openPool", pair, "1", true]]);
});
