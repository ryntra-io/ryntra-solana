// Run from repo root: node --test lib/futures-journal/card.test.mjs
//
// The «share» card of a perpetual's trade on Phoenix: the trade is found by its closing fill in the wallet's own fills,
// measured again here, and drawn on the same card a swap makes — its side, its own entry and exit, its result after fees
// and funding. Phoenix is answered here; nothing leaves.
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { cardAlt, cardFace, cardLine, cardOpenPath } from "../growth/card-face.ts";
import { madePerpCard, makePerpCard } from "../growth/card-store.ts";
import { tradesFrom } from "../phoenix/history.ts";
import { PERP_KEY, perpMomentOf } from "./card.server.ts";

const ME = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const MARKET = "71Si24E4uc3oCaPbPZTozC1ptSNNqygjjebxSmErSsC2";

const fills = tradesFrom(
  {
    data: [
      { marketSymbol: "SOL", subaccountIndex: 0, fillId: "close-1", signature: "S2", timestamp: "2026-11-30T12:00:00Z", instructionType: "PlaceMarketOrder", baseLotsBefore: "-10", baseLotsAfter: "0", baseLotsDelta: "10", price: "90", realizedPnl: "100", fees: "0.5" },
      { marketSymbol: "SOL", subaccountIndex: 0, fillId: "open-1", signature: "S1", timestamp: "2026-11-29T12:00:00Z", instructionType: "PlaceMarketOrder", baseLotsBefore: "0", baseLotsAfter: "-10", baseLotsDelta: "-10", price: "100", realizedPnl: "0", fees: "0.5" },
    ],
  },
  ME,
  null,
  0,
).trades;

const pages = async (kind) => (kind === "trades" ? { ok: true, rows: fills, next: null } : kind === "funding" ? { ok: true, rows: [{ at: Date.parse("2026-11-30T00:00:00Z"), symbol: "SOL", amountUsd: -2, ratePercent: 0.01, positionUnits: -10, side: "Short" }], next: null } : { ok: true, rows: [], next: null });

test("the card's trade is the wallet's own: found by its closing fill, measured after fees and funding", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([{ symbol: "SOL", marketPubkey: MARKET, metadata: { name: "Solana" } }]));
  assert.equal(PERP_KEY.test("PERP:close-1"), true);
  assert.equal(PERP_KEY.test("SELL:close-1"), false);
  const found = await perpMomentOf(ME, "PERP:close-1", pages);
  assert.equal(found.ok, true);
  const moment = found.moment;
  assert.deepEqual([moment.side, moment.symbol, moment.market, moment.name], ["short", "SOL", MARKET, "Solana"]);
  assert.equal(moment.entryNotionalUsd, 1000);
  assert.equal(moment.netUsd, 97, "100 − two fees of 0.5 − 2 of funding");
  assert.deepEqual([moment.entryPrice, moment.exitPrice, moment.enteredUnits], [100, 90, 10]);
  assert.deepEqual(await perpMomentOf(ME, "PERP:open-1", pages), { ok: false, code: "NOT_FOUND" }, "an opening fill names no closed trade");
  assert.deepEqual(await perpMomentOf(ME, "PERP:close-1", async () => ({ ok: false, limited: false })), { ok: false, code: "UNAVAILABLE" });

  const store = createMemoryGuardStore();
  const now = "2026-12-01T10:00:00.000Z";
  assert.equal(await madePerpCard(store, { wallet: ME, key: "PERP:close-1", locale: "en", amounts: false }), null, "no card yet: the trade is measured");
  const made = await makePerpCard(store, { wallet: ME, locale: "en", amounts: false, now }, moment);
  assert.equal(made.state, "MADE");
  /* A card made before is found by the request alone — before a page of the wallet's history is read. */
  assert.equal((await madePerpCard(store, { wallet: ME, key: "PERP:close-1", locale: "en", amounts: false }))?.id, made.card.id);
  assert.equal(await madePerpCard(store, { wallet: ME, key: "PERP:close-1", locale: "uk", amounts: false }), null, "another language is another card");
  const card = made.card;
  assert.equal(card.trade.resultBps, 970);
  assert.deepEqual(card.perp, { venue: "phoenix", symbol: "SOL", side: "short", entryPrice: 100, exitPrice: 90 });
  assert.equal(card.token.symbol, "SOL-PERP");
  assert.equal((await makePerpCard(store, { wallet: ME, locale: "en", amounts: false, now }, moment)).state, "EXISTING", "sharing twice never makes two");

  const face = cardFace(card, "https://ryntra.io", null);
  assert.equal(face.kindLabel, "Short closed");
  assert.equal(face.headline, "+9.7%");
  assert.deepEqual([face.ladder.entry, face.ladder.exit], ["$100.00", "$90.00"], "a short's own prices, not what it came to");
  assert.equal(face.seal, "On Phoenix · from the trade's fills");
  assert.equal(cardLine(card), "SOL-PERP short on Phoenix: +9.7% in 1 day");
  assert.match(cardAlt(card, "uk"), /шорт SOL-PERP закрито на Phoenix/);
  assert.equal(cardOpenPath(card), "/futures/SOL");
});

test("a trade whose funding is not read back to its open gets no card: its result is not final", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json([{ symbol: "SOL", marketPubkey: MARKET, metadata: { name: "Solana" } }]));
  /* The funding answers one page newer than the trade and says there is more — and then never gets further. */
  const behind = async (kind) => (kind === "trades" ? { ok: true, rows: fills, next: null } : kind === "funding" ? { ok: true, rows: [{ at: Date.parse("2026-11-30T18:00:00Z"), symbol: "SOL", amountUsd: -2, ratePercent: 0.01, positionUnits: -10, side: "Short" }], next: "b2xkZXI=" } : { ok: true, rows: [], next: null });
  assert.deepEqual(await perpMomentOf(ME, "PERP:close-1", behind), { ok: false, code: "UNAVAILABLE" });
});
