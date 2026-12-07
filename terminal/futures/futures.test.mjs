// Futures on Phoenix in the terminal: how its figures are written, which address names a market, and the cut by half.
// Run: node --test terminal/futures/futures.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { amountText, countdown, dollars, leverageText, lotPlaces, percentText, perpPrice, tickPlaces } from "./figures.ts";
import { futuresHref, marketLogo, symbolOf } from "./market.ts";
import { halfBody } from "./position.ts";
import { futuresMode } from "./flag.ts";

const plain = (text) => text.replace(/[  ]/g, " ");

test("a price is written at its market's tick: cents, a fifth decimal for FX, whole dollars for BTC, quarters", () => {
  assert.equal(tickPlaces(0.01), 2);
  assert.equal(tickPlaces(0.00001), 5);
  assert.equal(tickPlaces(1), 0);
  assert.equal(tickPlaces(0.25), 2);
  assert.equal(tickPlaces(0.0025), 4);
  assert.equal(tickPlaces(null), null);
  assert.equal(perpPrice(70.25, 0.25, "en"), "$70.25");
  assert.equal(perpPrice(59262, 1, "en"), "$59,262");
  assert.equal(perpPrice(1.30942, 0.00001, "en"), "$1.30942");
  assert.equal(perpPrice(null, 0.01, "en"), "—");
  // Without a tick: cents above a dollar, more below.
  assert.equal(perpPrice(70.5, null, "en"), "$70.50");
  assert.equal(perpPrice(0.0042, null, "en"), "$0.004200", "four figures of a coin worth less than a cent");
  // In Ukrainian the decimal mark is a comma.
  assert.match(plain(perpPrice(70.25, 0.01, "uk")), /^\$70,25$/);
});

test("dollars keep their sign: a debt never reads as money", () => {
  assert.equal(dollars(7.49, "en", true), "+$7.49");
  assert.equal(dollars(-2.1, "en", true), "−$2.10");
  assert.equal(dollars(-2.1, "en"), "−$2.10");
  assert.equal(dollars(0.001, "en"), "<$0.01");
  assert.equal(dollars(0, "en", true), "$0.00");
  assert.equal(dollars(null, "en"), "—");
});

test("sizes at the market's lot, per cents, leverage and the funding's clock", () => {
  assert.equal(lotPlaces(4), 4);
  assert.equal(lotPlaces(-2), 0, "a lot of a hundred coins has no decimals");
  assert.equal(lotPlaces(null), 4);
  assert.equal(amountText(0.00012, "en", 5), "0.00012");
  assert.equal(amountText(1200, "en", 0), "1,200");
  assert.equal(percentText(8.84, "en", 1, true), "+8.8%");
  assert.equal(percentText(-50, "en", 0), "−50%");
  assert.equal(leverageText(4.6, "en"), "4.6×");
  assert.equal(leverageText(25, "en"), "25×");
  assert.equal(countdown(1_000_000 + 125_000, 1_000_000, "en"), "2:05");
  assert.equal(countdown(1_000_000 + 3_725_000, 1_000_000, "en"), "1:02:05");
  assert.equal(countdown(1_000_000 - 5_000, 1_000_000, "en"), "0:00");
});

test("an address names a market by its symbol, or none — never a 500 for a broken escape", () => {
  assert.equal(symbolOf("sol"), "SOL");
  assert.equal(symbolOf("BTC"), "BTC");
  assert.equal(symbolOf("1MBONK"), "1MBONK");
  assert.equal(symbolOf("../x"), null);
  assert.equal(symbolOf("%E0%A4%A"), null);
  assert.equal(symbolOf(null), null);
  assert.equal(futuresHref("sol"), "/futures/SOL");
});

test("a logo only where the market's asset is that very coin of Solana; every other market shows its letter", () => {
  assert.equal(marketLogo("SOL"), "/api/icon/So11111111111111111111111111111111111111112");
  assert.match(marketLogo("JUP"), /^\/api\/spot\/icon\?mint=JUP/);
  assert.equal(marketLogo("BTC"), null);
  assert.equal(marketLogo("GBPUSD"), null);
});

test("the cut by half: half the lots, counted whole, rounded down; a reduce, never a close", () => {
  const owner = "4EeXQa4MKrBSwDj9pHEoZXjiiUaZmWzveGq5X9dUKPGW";
  // SOL: a lot is 0.001 SOL — 4 SOL is 4000 lots, half is 2000.
  assert.deepEqual(halfBody(owner, { baseLotsDecimals: 3 }, { symbol: "SOL", size: 4 }, false), { kind: "reduce", owner, symbol: "SOL", size: "2000", close: false, slippageBps: 50 });
  // A short's size is signed: the cut is of its magnitude.
  assert.equal(halfBody(owner, { baseLotsDecimals: 3 }, { symbol: "SOL", size: -4 }, false).size, "2000");
  // Two lots exactly — 0.0002 BTC is 2 lots even where floats read 1.999…
  assert.equal(halfBody(owner, { baseLotsDecimals: 4 }, { symbol: "BTC", size: 0.0002 }, false).size, "1");
  // A lot of a hundred coins (decimals below zero): 1,200 coins are 12 lots, half is 6.
  assert.equal(halfBody(owner, { baseLotsDecimals: -2 }, { symbol: "PUMP", size: 1200 }, false).size, "6");
  // One lot cannot be halved; no units, no size — no body.
  assert.equal(halfBody(owner, { baseLotsDecimals: 3 }, { symbol: "SOL", size: 0.001 }, false), null);
  assert.equal(halfBody(owner, { baseLotsDecimals: null }, { symbol: "SOL", size: 4 }, false), null);
  assert.equal(halfBody(owner, { baseLotsDecimals: 3 }, { symbol: "SOL", size: null }, false), null);
  assert.equal(halfBody(owner, { baseLotsDecimals: 3 }, { symbol: "SOL", size: 4 }, true).format, "v1");
});

test("the shelf's switch: open unless the emergency stop `closed`", () => {
  /* Open is the state: a missing variable is open; only the word `closed` stops the shelf. */
  for (const value of [undefined, null, "", "open", " open\n", "OPEN", "on", "stand", "true"]) assert.equal(futuresMode(value), "open", String(value));
  for (const value of ["closed", "CLOSED", " Closed\n"]) assert.equal(futuresMode(value), "closed", value);
});

test("the screen trades on the city Exchange's logic and leaves the engine as it is", () => {
  for (const file of ["FuturesTicket.tsx", "FuturesUnder.tsx", "useFutures.ts", "FuturesScreen.tsx"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from ['"]@\/app\/solana\/workspace|from ['"]@\/components\//, `${file}: nothing of the old interface`);
  }
  const money = readFileSync(new URL("./money.ts", import.meta.url), "utf8");
  assert.match(money, /openCollateral/, "the collateral's one door goes through the Exchange's store");
});

test("the ticket speaks the person's language: the safety stop by its own word, one tap's state as its switch, no lone «i»", async () => {
  const { FUT } = await import("./words.ts");
  for (const lang of ["en", "uk"]) {
    for (const [key, value] of Object.entries(FUT[lang])) {
      if (typeof value === "string") assert.doesNotMatch(value, /\bGuard\b/, `${lang}.${key}`);
    }
  }
  // The switch is off where one tap stands in another browser: the row says so, and «i» says where it is on.
  assert.equal(FUT.en.oneTapElsewhere, "Off here");
  assert.equal(FUT.uk.oneTapElsewhere, "Тут вимкнено");
  const ticket = readFileSync(new URL("./FuturesTicket.tsx", import.meta.url), "utf8");
  assert.match(ticket, /\{order \|\| sized \|\| figuresRead !== 'idle' \? \(\s*<ExplainButton label=\{fw\.breakdown\}/, "the breakdown's «i» stands beside figures only");
  assert.match(ticket, /status\.elsewhere && !status\.active \? `\$\{fw\.oneTapElsewhereInfo\} \$\{fw\.oneTapInfo\}` : fw\.oneTapInfo/);
});
