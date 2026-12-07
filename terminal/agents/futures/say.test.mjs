// Run from repo root: node --test terminal/agents/futures/say.test.mjs
//
// The futures agent said to the agent's line: a verb that hands the trading over and a perpetual's mark open the
// agent's budget ticket with the numbers said; a perpetual with a side and no such verb stays the Futures ticket's, and
// the spot agent's sentence stays the spot agent's.
import assert from "node:assert/strict";
import test from "node:test";

import { bookOf } from "../../../city/lib/command/parse.ts";
import { perpAgentLabel, rowLabel } from "../../shell/ask-label.ts";
import { EVERY_GATE, askHref, askRows } from "../../shell/ask-route.ts";
import { futuresAgentHref, readFuturesAgent } from "./say.ts";

const BOOK = bookOf([]);
const NONE = { subject: null };
const ALL = () => true;
const ONLY = (...ids) => (id) => ids.includes(id);

test("«торгуй SOL-PERP на 50 USDC з плечем 3»: the market, her dollars, her leverage — the side the agent's own", () => {
  assert.deepEqual(readFuturesAgent("торгуй SOL-PERP на 50 USDC з плечем 3"), { symbol: "SOL", usd: "50", leverage: 3, stopPercent: null, takePercent: null, side: "auto", days: null });
  assert.deepEqual(readFuturesAgent("торгуй SOL-PERP на 50 USDC з плечем 3, стоп −5 %"), { symbol: "SOL", usd: "50", leverage: 3, stopPercent: 5, takePercent: null, side: "auto", days: null });
});

test("both languages, her side, her stop and take, her term", () => {
  assert.deepEqual(readFuturesAgent("trade SOL perp with 100 at 5x for a week"), { symbol: "SOL", usd: "100", leverage: 5, stopPercent: null, takePercent: null, side: "auto", days: 7 });
  assert.deepEqual(readFuturesAgent("trade ETH futures $20 3x stop 4% tp 10%"), { symbol: "ETH", usd: "20", leverage: 3, stopPercent: 4, takePercent: 10, side: "auto", days: null });
  assert.deepEqual(readFuturesAgent("веди лонг BTC на 200 з плечем 2 на 3 дні"), { symbol: "BTC", usd: "200", leverage: 2, stopPercent: null, takePercent: null, side: "long", days: 3 });
  assert.equal(readFuturesAgent("агенте, торгуй шорт сол на 40 х2").side, "short");
  assert.equal(readFuturesAgent("торгуй ф'ючерси SOL на 30 на місяць").days, 30);
});

test("no verb for the agent, no perpetual's mark, or a question: not this job", () => {
  assert.equal(readFuturesAgent("лонг SOL 5x на 50"), null, "a trade she signs herself — the Futures ticket's");
  assert.equal(readFuturesAgent("торгуй на 1 SOL на день"), null, "the spot agent's");
  assert.equal(readFuturesAgent("trade SOL perp?"), null);
  assert.equal(readFuturesAgent(""), null);
});

test("the line's row opens the agent's budget ticket on the Agents shelf, first and alone, with the sentence it reads", () => {
  const said = "торгуй SOL-PERP на 50 USDC з плечем 3";
  const rows = askRows(said, BOOK, NONE, ALL, EVERY_GATE);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target.shelf, "agents");
  assert.equal(rows[0].target.path, futuresAgentHref(said));
  assert.equal(askHref(rows[0].target, "live"), `/agent?ai=futures&said=${encodeURIComponent(said)}`);
  assert.equal(rowLabel(rows[0], "en"), "Agent trades SOL-PERP · $50 · ×3");
  assert.equal(rowLabel(rows[0], "uk"), "Агент торгує SOL-PERP · $50 · ×3");
  assert.equal(perpAgentLabel(readFuturesAgent("trade SOL perp with 12.5 at 2x stop 3.5% tp 8%"), "uk"), "Агент торгує SOL-PERP · $12,5 · ×2 · SL −3,5% · TP +8%");
});

test("the Futures shelf keeps its own sentence; with the Agents shelf off, the agent's sentence is not offered", () => {
  const perp = askRows("лонг SOL 5x на 50", BOOK, NONE, ALL, EVERY_GATE);
  assert.equal(perp[0].target.shelf, "futures");
  assert.ok(perp[0].perp);
  const off = askRows("торгуй SOL-PERP на 50 USDC з плечем 3", BOOK, NONE, ONLY("futures", "market"), EVERY_GATE);
  assert.ok(off.every((row) => !row.perpAgent));
});

test("TWAP sentences in Ukrainian and English route to the futures agent before the plain Futures ticket", () => {
  const uk = readFuturesAgent("лонг SOL частинами на 100 з плечем 3 за годину крок 5 хв");
  assert.ok(uk && uk.twap);
  assert.equal(uk.symbol, "SOL");
  assert.equal(uk.side, "long");
  assert.equal(uk.usd, "100");
  assert.equal(uk.leverage, 3);
  assert.equal(uk.termSeconds, 3_600);
  assert.equal(uk.twap.intervalSeconds, 300);
  assert.equal(uk.twap.slices, 12);

  const en = readFuturesAgent("twap short BTC 200 at 5x 8 slices every 15m limit 95000");
  assert.ok(en && en.twap);
  assert.equal(en.symbol, "BTC");
  assert.equal(en.side, "short");
  assert.equal(en.usd, "200");
  assert.equal(en.leverage, 5);
  assert.equal(en.twap.slices, 8);
  assert.equal(en.twap.intervalSeconds, 900);
  assert.equal(en.twap.priceLimitUsd, "95000");

  const rows = askRows("лонг SOL частинами на 100 з плечем 3 за годину крок 5 хв", BOOK, NONE, ALL, EVERY_GATE);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target.shelf, "agents");
  assert.ok(rows[0].perpAgent?.twap);

  /* Regression tests: no hallucinated USD from word-form leverage/stop; any Phoenix market accepted; day-based slice inference. */
  const noAmount = readFuturesAgent("twap шорт BTC з плечем 5 стоп 4 відсотки 8 частин");
  assert.ok(noAmount && noAmount.twap);
  assert.equal(noAmount.symbol, "BTC");
  assert.equal(noAmount.leverage, 5);
  assert.equal(noAmount.stopPercent, 4);
  assert.equal(noAmount.usd, null, "must not hallucinate USD from leverage/stop words");

  const longTail = readFuturesAgent("twap long FARTCOIN 200 8 slices every 15m");
  assert.ok(longTail && longTail.twap);
  assert.equal(longTail.symbol, "FARTCOIN");
  assert.equal(longTail.usd, "200");
  assert.equal(longTail.twap.slices, 8);

  const overDay = readFuturesAgent("twap long SOL $100 over 1 day every 1h");
  assert.ok(overDay && overDay.twap);
  assert.equal(overDay.days, 1);
  assert.equal(overDay.twap.slices, 24);

  const repeatedMark = readFuturesAgent("twap slices long SOL 100");
  assert.ok(repeatedMark && repeatedMark.twap);
  assert.equal(repeatedMark.symbol, "SOL");
  assert.equal(repeatedMark.usd, "100");

  /* Round 2 regressions: signed bare stop without % never hallucinates USD; localized labels in UK & EN. */
  const negStop = readFuturesAgent("twap long SOL 3x stop -5");
  assert.ok(negStop && negStop.twap);
  assert.equal(negStop.usd, null, "negative stop without % must not become USD amount");
  assert.equal(perpAgentLabel(uk, "uk"), "Агент торгує SOL-PERP · Частинами 12 част. 5 хв · $100 · ×3");
  assert.equal(perpAgentLabel(en, "en"), "Agent trades BTC-PERP · TWAP 8 slices 15m · $200 · ×5");
});
