// Run from repo root: node --test terminal/stocks/shelf/market.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { EXCHANGE_TICKET } from "../../coin/words.ts";
import { marketAt, marketLine, turnText } from "./market.ts";
import { STOCKS_SHELF } from "./words.ts";

const at = (iso) => Date.parse(iso);

test("the shelf's quiet figure: the market open or closed now, and when it next turns, in the person's own time", () => {
  const wednesday = marketAt(at("2026-12-02T10:00:00-05:00"));
  assert.deepEqual([wednesday.open, new Date(wednesday.changesAt).toISOString()], [true, "2026-12-05T01:00:00.000Z"]);
  assert.equal(marketLine(STOCKS_SHELF.en, wednesday, "en", "America/New_York"), "Exchange price · until Fri 20:00");
  assert.equal(marketLine(STOCKS_SHELF.en, wednesday, "en", "Europe/Kyiv"), "Exchange price · until Sat 03:00");
  assert.match(marketLine(STOCKS_SHELF.uk, wednesday, "uk", "Europe/Kyiv"), /^Біржова ціна · до сб,? 03:00$/);
  const saturday = marketAt(at("2026-12-05T10:00:00-05:00"));
  assert.equal(marketLine(STOCKS_SHELF.en, saturday, "en", "America/New_York"), "Pools trade · exchange price from Sun 20:00");
  assert.match(marketLine(STOCKS_SHELF.uk, saturday, "uk", "Europe/Kyiv"), /^Торгують пули · біржова ціна з пн,? 03:00$/);
  /* A holiday: Thanksgiving's noon. */
  assert.equal(marketLine(STOCKS_SHELF.en, marketAt(at("2026-11-26T12:00:00-05:00")), "en", "America/New_York"), "Pools trade · exchange price from Thu 20:00");
  assert.equal(marketLine(STOCKS_SHELF.en, { open: true, changesAt: null }, "en"), "Exchange price");
  assert.equal(marketLine(STOCKS_SHELF.uk, { open: false, changesAt: null }, "uk"), "Торгують пули");
  assert.equal(turnText(at("2026-12-05T01:00:00Z"), "en", "UTC"), "Sat 01:00");
});

test("the figure stands in the shelf's bar as words alone: it is no control and stops nothing", () => {
  const screen = readFileSync(new URL("./StocksScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /<span className=\{v\.market\} data-stocks-market=\{market\.open \? 'open' : 'closed'\}>\s*\{marketLine\(w, market, lang\)\}\s*<\/span>/);
  /* Read from the browser's clock after the page stands: the server's first paint carries no hour of its own. */
  assert.match(screen, /useState<MarketFigure \| null>\(null\)/);
  assert.doesNotMatch(screen, /market\.open \? [^:]*disabled|disabled=\{!market/);
  for (const lang of ["en", "uk"]) {
    for (const key of ["marketOpen", "marketClosed", "aboutHours", "aboutTerms"]) assert.equal(typeof STOCKS_SHELF[lang][key], "string");
    for (const key of ["marketOpenUntil", "marketClosedUntil"]) assert.equal(typeof STOCKS_SHELF[lang][key]("x"), "string");
  }
});

test("outside the exchange price's hours the shelf says pools trade, and the partner's terms stand behind the «i» — never on the screen", () => {
  /* «Closed» is the exchange price's hours, not the shelf's: the line says pools trade then. */
  assert.match(STOCKS_SHELF.en.marketClosed, /^Pools trade$/);
  assert.match(STOCKS_SHELF.uk.marketClosed, /^Торгують пули$/);
  for (const lang of ["en", "uk"]) assert.doesNotMatch(`${STOCKS_SHELF[lang].marketClosed} ${STOCKS_SHELF[lang].marketClosedUntil("x")}`, /closed|закрит/i);
  assert.match(STOCKS_SHELF.en.aboutHours, /through pools/);
  assert.match(STOCKS_SHELF.uk.aboutHours, /через пули/);
  assert.match(STOCKS_SHELF.en.aboutTerms, /United States.*Pools serve everyone/);
  assert.match(STOCKS_SHELF.uk.aboutTerms, /США.*Пули — для всіх/);
  const screen = readFileSync(new URL("./StocksScreen.tsx", import.meta.url), "utf8");
  const info = screen.slice(screen.indexOf("<Info label={w.about}>"), screen.indexOf("</Info>"));
  assert.match(info, /\{w\.aboutHours\}/);
  assert.match(info, /\{w\.aboutTerms\}/);
  assert.equal(screen.match(/w\.aboutTerms/g)?.length, 1, "said once, behind the «i»");
});

test("the ticket says an order that fills later in one line before the wallet opens, and names no route for it", () => {
  const ticket = readFileSync(new URL("../../coin/Ticket.tsx", import.meta.url), "utf8");
  assert.match(ticket, /settlesLater\(exchange, exact\) \? \(\s*<p className=\{s\.note\} role="status" data-ticket="exchange-later">\s*\{xw\.later\}\s*<\/p>/);
  assert.match(ticket, /\[t\.route, candidate\.candidate\.venue === 'sunrise' \? xw\.route : xw\.price\]/);
  assert.match(ticket, /settlesLater\(candidate, exact\) \? xw\.fillsLater :/);
  assert.deepEqual(Object.keys(EXCHANGE_TICKET.en).sort(), Object.keys(EXCHANGE_TICKET.uk).sort());
  for (const lang of ["en", "uk"]) {
    for (const key of ["later", "fillsLater"]) {
      const text = EXCHANGE_TICKET[lang][key];
      assert.equal(typeof text, "string");
      assert.doesNotMatch(text, /DFlow|RFQ|escrow|async|market maker|маркет-мейкер/i, text);
    }
  }
  /* The three things a person must know of such an order, in both languages. */
  assert.match(EXCHANGE_TICKET.en.later, /later.*cancel.*comes back/i);
  assert.match(EXCHANGE_TICKET.uk.later, /згодом.*Скасувати.*повернеться/);
});
