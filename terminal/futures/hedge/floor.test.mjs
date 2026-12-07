import assert from "node:assert/strict";
import test from "node:test";

import { estimateBuy, phiInverse, reservesAt } from "../../../lib/predictions/pm-amm/math.ts";
import { betGoes, FLOOR_LEAD_MS, FLOOR_ORDER, floorPick, floorQuote, floorTokens, rawUp, stakeForTokens } from "./floor.ts";
import { confirmWithFloor, placeBetAgain } from "./floor-flow.ts";
import { perpLeg, scenariosOf } from "./model.ts";
import { FLOOR, HEDGE } from "./words.ts";
import { floorOf, floorsKey, keepFloor, readFloors } from "../journal/notes.ts";

/* ------------------------------------------------------------------ the floor's market */

const row = (id, title, extra = {}) => ({
  provider: "pm-amm",
  label: "pm-AMM",
  summary: { id, title, subtitle: null, image: null, status: "open", venue: "pm-amm", venues: ["pm-amm"], volume: null, endDate: "2026-12-08T20:00:00Z", categories: [], marketCount: 1, aggKey: null, structureType: null, arbReturn: null, leading: [{ id: "y", label: "Yes", probability: 0.4, venueMarketId: `${id}-market` }], pool: { ryntra: true }, ...extra },
});
const NOW = Date.parse("2026-12-06T12:00:00Z");
const STRANGER = { pool: { ryntra: false } };

test("the floor: a pm-AMM line on the losing side, decided by the price at the end, ending past ten minutes", () => {
  const rows = [
    row("over", "SOL above $150 at 20:00 UTC on 8 Dec 2026?"),
    row("under", "SOL above $130 at 20:00 UTC on 8 Dec 2026?"),
    row("deeper", "SOL above $120 at 20:00 UTC on 8 Dec 2026?"),
    row("touch", "SOL below $135 by Friday"),
    { ...row("jup", "SOL above $131 at 20:00 UTC on 8 Dec 2026?"), provider: "jupiter" },
    row("soon", "SOL above $132 at 12:05 UTC on 6 Dec 2026?", { endDate: new Date(NOW + FLOOR_LEAD_MS - 1).toISOString() }),
    row("shut", "SOL above $133 at 20:00 UTC on 8 Dec 2026?", { status: "closed" }),
    row("btc", "BTC above $90000 at 20:00 UTC on 8 Dec 2026?"),
  ];
  const long = floorPick(rows, "SOL", "long", 140, NOW);
  // The nearest line under the mark; «above $130» pays its «No» on a fall past $130.
  assert.equal(long.event, "under");
  assert.equal(long.line, 130);
  assert.equal(long.side, "no");
  assert.equal(long.endMs, Date.parse("2026-12-08T20:00:00Z"));
  assert.equal(long.provider, "pm-amm");
  const short = floorPick(rows, "SOL", "short", 140, NOW);
  assert.equal(short.event, "over");
  assert.equal(short.side, "yes", "a short's floor wins on a rise past the line");
  assert.equal(floorPick(rows, "ETH", "long", 3_000, NOW), null);
  assert.equal(floorPick([rows[3], rows[4], rows[5], rows[6]], "SOL", "long", 140, NOW), null, "a touch, another venue, too near, closed — no floor");
  // The soonest end first.
  const sooner = floorPick([...rows, row("sooner", "SOL above $125 at 20:00 UTC on 7 Dec 2026?", { endDate: "2026-12-07T20:00:00Z" })], "SOL", "long", 140, NOW);
  assert.equal(sooner.event, "sooner");
});

test("the floor rests only on Ryntra's own markets: a stranger's look-alike is never taken, named or not", () => {
  const own = row("own", "SOL above $125 at 20:00 UTC on 8 Dec 2026?");
  const look = row("look", "SOL above $130 at 20:00 UTC on 7 Dec 2026?", { endDate: "2026-12-07T20:00:00Z", ...STRANGER });
  const none = row("none", "SOL above $131 at 20:00 UTC on 7 Dec 2026?", { endDate: "2026-12-07T20:00:00Z", pool: undefined });
  // A stranger's alone, or one without a pool's facts: no floor.
  assert.equal(floorPick([look], "SOL", "long", 140, NOW, null), null);
  assert.equal(floorPick([none], "SOL", "long", 140, NOW, null), null);
  // A stranger's and an own one: the own one, though the stranger's ends sooner and stands nearer.
  assert.equal(floorPick([look, own], "SOL", "long", 140, NOW, null).event, "own");
  // Named: a stranger's is not taken — the pick is as if nothing were named; an own one is taken.
  assert.equal(floorPick([look, own], "SOL", "long", 140, NOW, { market: "look-market" }).event, "own");
  assert.equal(floorPick([look], "SOL", "long", 140, NOW, { market: "look-market" }), null);
  const other = row("other", "SOL above $120 at 20:00 UTC on 8 Dec 2026?");
  assert.equal(floorPick([look, own, other], "SOL", "long", 140, NOW, { market: "other-market" }).event, "other");
  // A line said: the stranger's at that very line is passed over for the own one nearest it.
  assert.equal(floorPick([look, own, other], "SOL", "long", 140, NOW, { line: 130 }).event, "own");
});

/* ------------------------------------------------------------------ how much: §8.1 */

test("tokens = c × Q × |E − K|: a long from $140 to a $130 floor, a short mirrored, nothing past the entry", () => {
  // $1,400 at $140 is 10 SOL; ten dollars a SOL to the floor: 100 tokens of $1.
  assert.equal(floorTokens("long", 1_400, 140, 130), 100);
  assert.equal(floorTokens("long", 1_400, 140, 130, 0.5), 50, "c — the share of the gap the floor makes whole");
  assert.equal(floorTokens("short", 1_400, 140, 150), 100);
  assert.equal(floorTokens("long", 1_400, 140, 145), null, "a line over a long's entry is no floor");
  assert.equal(floorTokens("short", 1_400, 140, 135), null);
  for (const args of [[null, 140, 130], [1_400, null, 130], [0, 140, 130], [1_400, 140, 0]]) assert.equal(floorTokens("long", ...args), null);
  assert.equal(rawUp(100, 6), 100_000_000n);
  assert.equal(rawUp(1.0000001, 6), 1_000_001n, "rounded up: never a hair less than counted");
  assert.equal(rawUp(0, 6), 0n);
});

const poolAt = (yes, liquidity) => {
  const { x, y } = reservesAt(phiInverse(yes), liquidity);
  return { x, y, l: liquidity, yes };
};

test("the stake that buys the floor's tokens on the curve: the least that does, the 2% inside, a dry pool says so", () => {
  const pool = poolAt(0.2, 1_640_000_000);
  const tokens = 100_000_000n;
  const stake = stakeForTokens(pool, "no", tokens);
  assert.ok(stake > 0n);
  assert.ok(estimateBuy(pool, "no", stake).amountOut >= tokens);
  assert.ok(estimateBuy(pool, "no", stake - 1n).amountOut < tokens, "the least stake, to the raw unit");
  // «No» at 0.8: a hundred tokens cost a bit over $80 plus the 2% and the curve.
  assert.ok(stake > 80_000_000n && stake < 90_000_000n, String(stake));
  const quote = floorQuote(pool, "no", tokens, 6);
  assert.equal(quote.stake % 10_000n, 0n, "rounded up to the cent, as the bet's ticket holds it");
  assert.ok(quote.stake >= stake && quote.stake - stake < 10_000n);
  assert.ok(quote.wins >= tokens);
  assert.equal(quote.fee, (quote.stake * 200n) / 10_000n);
  assert.ok(quote.shift > 0 && quote.after > quote.before, "buying a side lifts its price");
  assert.ok(Math.abs(quote.shift - (quote.after / quote.before - 1)) < 1e-12);
  // A shallow pool still sells them — dearly: the shift says how far the stake moves the price; no ceiling of ours.
  const shallow = floorQuote(poolAt(0.5, 2_000_000), "yes", 100_000_000n, 6);
  assert.ok(shallow.after > 0.99 && shallow.shift > 0.9, String(shallow.shift));
  assert.equal(stakeForTokens(pool, "no", 0n), null);
});

test("the table: the perp alone beside the perp with its floor — past the floor the floor's tokens are paid", () => {
  const perp = perpLeg({ position: "long", sizeUsd: 1_400, entry: 140, stop: null, liquidation: 110, target: null, entryRate: 0.0005, exitRate: 0.0005, builderBps: 0, closeBps: 0 });
  const question = { asset: "SOL", kind: "above", threshold: { usd: 130 }, touch: false };
  const rows = scenariosOf(perp, { question, side: "no", mark: 140, stake: 85, wins: 100, approx: false });
  const at = (kind) => rows.find((one) => one.kind === kind);
  // At the entry the bet is lost: the floor costs its stake.
  assert.ok(Math.abs(at("entry").total - (at("entry").perp - 85)) < 1e-9);
  // Just past the floor the tokens pay: the perp's loss to $130 is made whole, less the stake and fees.
  const line = at("line");
  assert.equal(line.edge, "≤");
  assert.ok(Math.abs(line.bet - 15) < 1e-9);
  assert.ok(line.total > line.perp, "with the floor, past it, the result is better than the perp alone");
  // At the liquidation the bet still pays: the price at the end is under the floor.
  assert.ok(at("liquidation").bet > 0);
});

/* ------------------------------------------------------------------ the order, and every partial outcome */

const TICKET = { ok: true, ticket: { transaction: "BET-UNSIGNED", provider: "pm-amm", track: null, signableMs: 60_000 }, seal: "seal", at: 0 };

function script({ fresh = true, build = TICKET, perp = { landed: true, failed: false }, signs = true, send = { kind: "sent", signature: "BET-SIG" }, chain = "landed", alone = { ok: true, signed: "BET-ALONE" } } = {}) {
  const log = [];
  const deps = {
    build: async () => (log.push("build"), build),
    fresh: () => fresh,
    confirmPerp: async (cosign) => {
      log.push(`perp+${cosign.wire}`);
      if (signs) cosign.signed("BET-SIGNED");
      return perp;
    },
    send: async (ticket, signed) => (log.push(`send:${signed}`), send),
    follow: async (signature) => (log.push(`follow:${signature}`), { chain, fill: null }),
    signAlone: async (wire) => (log.push(`alone:${wire}`), alone),
  };
  return { deps, log };
}

test("one approval, the perp first: the bet goes only after the perp is on the chain", async () => {
  const { deps, log } = script();
  const end = await confirmWithFloor(deps, TICKET);
  assert.deepEqual(end, { stage: "done", signature: "BET-SIG" });
  assert.deepEqual(log, ["perp+BET-UNSIGNED", "send:BET-SIGNED", "follow:BET-SIG"]);
  assert.deepEqual(FLOOR_ORDER, ["perp", "bet"]);
});

test("a bet's ticket too old to sign is built again before the wallet is asked", async () => {
  const { deps, log } = script({ fresh: false });
  await confirmWithFloor(deps, TICKET);
  assert.equal(log[0], "build");
  assert.equal(log[1], "perp+BET-UNSIGNED");
});

test("the bet cannot be built: nothing goes, and no perp is sent as «with a floor»", async () => {
  const { deps, log } = script({ fresh: false, build: { ok: false, refusal: "refused" } });
  const end = await confirmWithFloor(deps, TICKET);
  assert.deepEqual(end, { stage: "unbuilt", reason: "refused" });
  assert.deepEqual(log, ["build"], "the perp's Review is never confirmed");
});

test("the wallet says no (Seeker's `session-closed` too): the perp never went, the bet is not sent — nothing was sent", async () => {
  const { deps, log } = script({ perp: null, signs: false });
  assert.deepEqual(await confirmWithFloor(deps, TICKET), { stage: "none" });
  assert.deepEqual(log, ["perp+BET-UNSIGNED"]);
});

test("the perp failed on the chain: its signed bet dies unsent", async () => {
  const { deps, log } = script({ perp: { landed: true, failed: true } });
  assert.deepEqual(await confirmWithFloor(deps, TICKET), { stage: "none" });
  assert.ok(!log.some((one) => one.startsWith("send")));
});

test("the perp on its way, the chain silent: the bet waits — never sent beside a perp that may not be", async () => {
  const { deps, log } = script({ perp: { landed: false, failed: false } });
  assert.deepEqual(await confirmWithFloor(deps, TICKET), { stage: "held" });
  assert.ok(!log.some((one) => one.startsWith("send")));
});

test("the perp went and the bet did not: one line, the perp left open, a way to place the bet again", async () => {
  const refused = script({ send: { kind: "refused", refusal: "aged", reason: null } });
  assert.deepEqual(await confirmWithFloor(refused.deps, TICKET), { stage: "betFailed", reason: "aged" });
  const failed = script({ chain: "failed" });
  assert.deepEqual(await confirmWithFloor(failed.deps, TICKET), { stage: "betFailed", reason: "failed" });
  const silent = script({ chain: "unknown" });
  assert.deepEqual(await confirmWithFloor(silent.deps, TICKET), { stage: "unclear", signature: "BET-SIG" });
  const lost = script({ send: { kind: "unclear", signature: null } });
  assert.deepEqual(await confirmWithFloor(lost.deps, TICKET), { stage: "unclear", signature: null });
  const unsigned = script({ signs: false });
  assert.deepEqual(await confirmWithFloor(unsigned.deps, TICKET), { stage: "betFailed", reason: "cancelled" });
  // Nothing in the flow closes the perp: the only calls are the perp's own, the bet's send and its follow.
  for (const run of [refused, failed, silent, lost, unsigned]) assert.ok(run.log.every((one) => /^(perp\+|send:|follow:)/.test(one)), run.log.join());
});

test("the bet placed again: a fresh ticket, the wallet's one window, sent once; a «no» sends nothing", async () => {
  const again = script();
  assert.deepEqual(await placeBetAgain(again.deps), { stage: "done", signature: "BET-SIG" });
  assert.deepEqual(again.log, ["build", "alone:BET-UNSIGNED", "send:BET-ALONE", "follow:BET-SIG"]);
  const no = script({ alone: { ok: false } });
  assert.deepEqual(await placeBetAgain(no.deps), { stage: "betFailed", reason: "cancelled" });
  assert.ok(!no.log.some((one) => one.startsWith("send")));
  const unbuilt = script({ build: { ok: false, refusal: "network" } });
  assert.deepEqual(await placeBetAgain(unbuilt.deps), { stage: "betFailed", reason: "network" });
});

test("what the perp's answer means for the bet", () => {
  assert.equal(betGoes(null), "none");
  assert.equal(betGoes({ landed: true, failed: true }), "none");
  assert.equal(betGoes({ landed: false, failed: false }), "hold");
  assert.equal(betGoes({ landed: true, failed: false }), "send");
});

/* ------------------------------------------------------------------ the journal and the words */

function memory() {
  const kept = new Map();
  return { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: (key) => kept.delete(key), kept };
}

test("the journal marks a trade «with a floor» by its market, side and moment, on this device only", () => {
  const storage = memory();
  const W = "So1aNaWa11etAddre55xxxxxxxxxxxxxxxxxxxxxxxx";
  const at = Date.parse("2026-12-06T12:00:30Z");
  const mark = { at, symbol: "sol", side: "long", line: 130, event: "DozPPyVJ9tsQhR5AfjDnuVtqfPGFsVifQfsNLpHhm3cw", market: "DozPPyVJ9tsQhR5AfjDnuVtqfPGFsVifQfsNLpHhm3cw" };
  keepFloor(storage, W, mark, at);
  keepFloor(storage, W, { ...mark, line: -1 }, at);
  assert.equal(readFloors(storage, W).length, 1, "a mark that does not read is never kept");
  assert.ok(storage.kept.has(floorsKey(W)));
  const trip = { symbol: "SOL", side: "long", openedAt: Date.parse("2026-12-06T12:00:00Z") };
  assert.equal(floorOf(trip, readFloors(storage, W)).line, 130);
  assert.equal(floorOf({ ...trip, side: "short" }, readFloors(storage, W)), null);
  assert.equal(floorOf({ ...trip, openedAt: at + 3_600_000 }, readFloors(storage, W)), null);
  assert.deepEqual(readFloors(null, W), []);
  storage.setItem(floorsKey(W), "{not json");
  assert.deepEqual(readFloors(storage, W), []);
});

test("the words: the two honest lines before the signature, no «insurance» or «protection» in either language", () => {
  for (const lang of ["en", "uk"]) {
    const w = FLOOR[lang];
    assert.ok(w.byEnd("16:00").includes("16:00"));
    assert.ok(w.shift("+3.2%").includes("+3.2%"));
    const all = JSON.stringify(Object.values(w).map((one) => (typeof one === "function" ? one("a", "b", "c", "d", "e") : one))) + JSON.stringify(Object.values(HEDGE[lang]).map((one) => (typeof one === "function" ? one("a", "b", "c", "d") : one)));
    assert.doesNotMatch(all, /insur|protect|страх|захист/i);
  }
  assert.equal(FLOOR.uk.byEnd("16:00"), "Платить за ціною о 16:00, а не за шляхом");
  assert.equal(FLOOR.uk.nothingSent, "Нічого не надіслано");
});
