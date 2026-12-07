import assert from "node:assert/strict";
import test from "node:test";

import { FLOOR_LEAD_MS, floorPick, onWantFloor, wantFloor } from "./floor.ts";
import { askSwitch, floorAsked, floorFromMarketFits, floorHref, floorOpen, floorSideOf, tapSwitch, withoutFloor } from "./floor-link.ts";

const MARKET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

const row = (id, title, extra = {}) => ({
  provider: "pm-amm",
  label: "pm-AMM",
  summary: { id, title, subtitle: null, image: null, status: "open", venue: "pm-amm", venues: ["pm-amm"], volume: null, endDate: "2026-12-08T20:00:00Z", categories: [], marketCount: 1, aggKey: null, structureType: null, arbReturn: null, leading: [{ id: "y", label: "Yes", probability: 0.4, venueMarketId: `${id}-market` }], pool: { ryntra: true }, ...extra },
});
const NOW = Date.parse("2026-12-06T12:00:00Z");

test("the address: there and back", () => {
  assert.equal(floorHref("sol", "long"), "/futures/SOL?side=long&floor=1");
  assert.equal(floorHref("SOL", "short", MARKET), `/futures/SOL?side=short&floor=${MARKET}`);
  assert.deepEqual(floorAsked("?side=long&floor=1"), { side: "long", market: null });
  assert.deepEqual(floorAsked(`side=short&floor=${MARKET}`), { side: "short", market: MARKET });
  for (const side of ["long", "short"]) {
    for (const market of [null, MARKET]) {
      const href = floorHref("JUP", side, market);
      assert.deepEqual(floorAsked(href.slice(href.indexOf("?"))), { side, market });
    }
  }
});

test("the address: a market that is no address is not named, never put in", () => {
  assert.equal(floorHref("SOL", "long", "not a market"), "/futures/SOL?side=long&floor=1");
  assert.equal(floorHref("SOL", "long", "0OIl".repeat(10)), "/futures/SOL?side=long&floor=1");
});

test("the address: foreign and broken parts ask nothing, or keep the ticket's side", () => {
  assert.equal(floorAsked(""), null);
  assert.equal(floorAsked("?side=long"), null);
  assert.equal(floorAsked("?side=long&floor="), null);
  assert.equal(floorAsked("?side=long&floor=0"), null);
  assert.equal(floorAsked("?side=long&floor=yes"), null);
  assert.equal(floorAsked("?floor=<script>"), null);
  assert.equal(floorAsked(`?floor=${MARKET}0OIl`), null);
  assert.deepEqual(floorAsked("?floor=1"), { side: null, market: null });
  assert.deepEqual(floorAsked("?side=sideways&floor=1"), { side: null, market: null });
  assert.deepEqual(floorAsked("?side=LONG&floor=1&lang=uk"), { side: "long", market: null });
});

test("the address: the floor's parts are taken out once read, the rest stays", () => {
  assert.equal(withoutFloor("https://ryntra.io/futures/SOL?side=long&floor=1"), "https://ryntra.io/futures/SOL");
  assert.equal(withoutFloor("https://ryntra.io/futures/SOL?lang=uk&side=short&floor=1#x"), "https://ryntra.io/futures/SOL?lang=uk#x");
  // No floor asked: the address stays as it was, its side too.
  assert.equal(withoutFloor("https://ryntra.io/futures/SOL?side=long"), "https://ryntra.io/futures/SOL?side=long");
});

test("a named floor stands first among Ryntra's own while it fits; one that no longer fits gives way to the rest", () => {
  const rows = [
    row("near", "SOL above $130 at 20:00 UTC on 8 Dec 2026?"),
    row("named", "SOL above $120 at 20:00 UTC on 8 Dec 2026?"),
    row("over", "SOL above $150 at 20:00 UTC on 8 Dec 2026?"),
    row("shut", "SOL above $125 at 20:00 UTC on 8 Dec 2026?", { status: "closed" }),
  ];
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, null)?.event, "near");
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { market: "named-market" })?.event, "named");
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { market: "named" })?.event, "named");
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { line: 120 })?.event, "named");
  // Closed, or on the side the position wins toward: as with no market named.
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { market: "shut-market" })?.event, "near");
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { market: "over-market" })?.event, "near");
  // The one an address named is the default, and is let go.
  wantFloor({ market: "named-market" });
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW)?.event, "named");
  wantFloor(null);
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW)?.event, "near");
});

test("a floor named while a ticket is open is heard, so the ticket counts its pick again", () => {
  const heard = [];
  const stop = onWantFloor((want) => heard.push(want));
  wantFloor({ line: 120 });
  wantFloor(null);
  stop();
  wantFloor({ line: 99 });
  wantFloor(null);
  assert.deepEqual(heard, [{ line: 120 }, null]);
});

test("a named market never outranks Ryntra's own: a stranger's is not taken at all", () => {
  const stranger = (id, title) => row(id, title, { pool: { ryntra: false } });
  const own = row("own", "SOL above $120 at 20:00 UTC on 9 Dec 2026?", { endDate: "2026-12-09T20:00:00Z" });
  const ownToo = row("ownToo", "SOL above $130 at 20:00 UTC on 8 Dec 2026?");
  const them = stranger("them", "SOL above $135 at 20:00 UTC on 7 Dec 2026?");
  const others = stranger("others", "SOL above $131 at 20:00 UTC on 7 Dec 2026?");
  // Named stranger beside an own one: the own one.
  assert.equal(floorPick([them, own], "SOL", "long", 140, NOW, { market: "them-market" })?.event, "own");
  // Named own beside another own: the named one, though the other ends sooner.
  assert.equal(floorPick([own, ownToo], "SOL", "long", 140, NOW, { market: "own-market" })?.event, "own");
  // Named stranger beside another stranger: neither — no floor.
  assert.equal(floorPick([them, others], "SOL", "long", 140, NOW, { market: "them-market" }), null);
});

test("a line said that no market stands at: the nearest line there is, never the default one", () => {
  const rows = [
    row("soonest", "SOL above $135 at 20:00 UTC on 7 Dec 2026?", { endDate: "2026-12-07T20:00:00Z" }),
    row("mid", "SOL above $120 at 20:00 UTC on 8 Dec 2026?"),
    row("deep", "SOL above $100 at 20:00 UTC on 8 Dec 2026?"),
  ];
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, null)?.event, "soonest", "nothing said: the soonest end");
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { line: 118 })?.line, 120);
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { line: 58 })?.line, 100);
  assert.equal(floorPick(rows, "SOL", "long", 140, NOW, { line: 134 })?.line, 135);
});

test("the switch: a request's floor goes with the next request without one; the person's own stays", () => {
  const off = { on: false, asked: null, byAsk: false };
  // A request turns it on; the next request without a floor turns it off.
  const said = askSwitch(off, "SOL");
  assert.deepEqual(said, { on: true, asked: { symbol: "SOL" }, byAsk: true });
  assert.deepEqual(askSwitch(said, null), { on: false, asked: null, byAsk: false });
  // Turned on by hand: a request without a floor leaves it on.
  const hand = tapSwitch(off, true);
  assert.equal(askSwitch(hand, null).on, true);
  // On by hand, then a request with a floor, then one without: still the person's, still on.
  assert.equal(askSwitch(askSwitch(hand, "SOL"), null).on, true);
  // A request turns it on, the person taps it off, a request without a floor: off, nothing turns on by surprise.
  const tappedOff = tapSwitch(said, false);
  assert.deepEqual(askSwitch(tappedOff, null), { on: false, asked: null, byAsk: false });
  // A request turns it on and the person taps it on again by hand: theirs from then on.
  assert.equal(askSwitch(tapSwitch(said, true), null).on, true);
});

test("«Perp with this floor» only where the ticket takes this very market: Ryntra's own, open, decided at the end", () => {
  const above = { asset: "SOL", kind: "above", threshold: { usd: 130 }, touch: false };
  const fits = (extra) => floorFromMarketFits({ provider: "pm-amm", ours: true, open: true, market: MARKET, question: above, ...extra });
  assert.equal(fits({}), true);
  assert.equal(fits({ question: { ...above, kind: "below" } }), true);
  assert.equal(fits({ ours: false }), false, "a stranger's market: the ticket would take another, so no promise");
  assert.equal(fits({ open: false }), false);
  assert.equal(fits({ provider: "jupiter" }), false);
  assert.equal(fits({ market: null }), false);
  assert.equal(fits({ question: null }), false);
  assert.equal(fits({ question: { ...above, touch: true } }), false);
  assert.equal(fits({ question: { ...above, threshold: { percent: 5 } } }), false);
});

test("whether a floor stands: an open market on the coin's losing side, ending past the lead", () => {
  const rows = [row("under", "SOL above $130 at 20:00 UTC on 8 Dec 2026?"), row("btc", "BTC above $90000 at 20:00 UTC on 8 Dec 2026?")];
  assert.equal(floorOpen(rows, "SOL", "long", 140, NOW), true);
  assert.equal(floorOpen(rows, "SOL", "short", 140, NOW), false);
  assert.equal(floorOpen(rows, "SOL", "long", null, NOW), true);
  assert.equal(floorOpen(rows, "JUP", "long", null, NOW), false);
  assert.equal(floorOpen([], "SOL", "long", 140, NOW), false);
  const soon = [row("soon", "SOL above $130 at 12:05 UTC on 6 Dec 2026?", { endDate: new Date(NOW + FLOOR_LEAD_MS - 1).toISOString() })];
  assert.equal(floorOpen(soon, "SOL", "long", null, NOW), false);
  assert.equal(floorOpen([row("touch", "SOL below $130 by Friday")], "SOL", "long", null, NOW), false);
  // A stranger's look-alike stands for no floor, with a mark or without.
  const look = [row("look", "SOL above $130 at 20:00 UTC on 8 Dec 2026?", { pool: { ryntra: false } })];
  assert.equal(floorOpen(look, "SOL", "long", null, NOW), false);
  assert.equal(floorOpen(look, "SOL", "long", 140, NOW), false);
});

test("the perp a market's line is a floor for", () => {
  assert.equal(floorSideOf(130, 140), "long");
  assert.equal(floorSideOf(150, 140), "short");
  assert.equal(floorSideOf(140, 140), null);
  assert.equal(floorSideOf(130, null), null);
  assert.equal(floorSideOf(0, 140), null);
});
