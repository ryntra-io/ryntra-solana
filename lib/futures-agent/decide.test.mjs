// Run from repo root: node --test lib/futures-agent/decide.test.mjs
//
// The futures agent's judgement: open on her side (or the day's) with her stop and take on the position, put the legs
// back when they are gone, leave by itself when the price is past her stop, and at the end — her stop, the term, the
// position closed by a leg — close, bring every dollar home and hand the key back. And the trader account read from its
// own bytes: the account mainnet's simulation leaves after the enable and the agent's open (`fixtures/phoenix.json`).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { PublicKey } from "@solana/web3.js";

import { futuresAccountsOf } from "./accounts.ts";
import { traderNowOf } from "./chain.ts";
import { OPEN_ROOM_BPS, legsFrom, lotsFor, nextMove, pnlMicro, sideFor } from "./decide.ts";

const FIX = JSON.parse(readFileSync(new URL("./fixtures/phoenix.json", import.meta.url), "utf8"));
const units = FIX.market.units;
const NOW = 1_800_000_000n;
const terms = { human: new PublicKey(FIX.human), agent: new PublicKey(FIX.agent), symbol: "SOL", marginMicro: 50_000_000n, leverage: 3, stopPercent: 5, takePercent: 10, side: "auto", expiresAt: NOW + 86_400n };
const market = (over = {}) => ({ markUsd: 100, prevDayMarkUsd: 95, units, maxLeverage: 25, ...over });
const facts = (over = {}) => ({ nowSeconds: NOW, status: "working", opened: null, positionLots: 0n, entryUsd: null, conditionals: 0, freeMicro: 50_000_000n, vaultUsdcMicro: 0n, delegate: "agent", market: market(), ...over });
const opened = (side = "long", lots = 145n) => ({ side, lots, entryUsd: 100, stopUsd: side === "long" ? 95 : 105, takeUsd: side === "long" ? 110 : 90, at: 1 });

test("no position yet: it opens — the margin times her leverage, a little under for fees, with her stop and take at once", () => {
  const move = nextMove(terms, facts());
  assert.equal(move.kind, "open");
  assert.equal(move.side, "long", "the mark over yesterday's: the day's side is long");
  /* $50 × 3 less 3 % = $145.50 at $100 → 1.455 SOL → 145 lots (10^2). */
  assert.equal(move.lots, 145n);
  assert.equal(move.lots, lotsFor(50_000_000n, 3, 100, units));
  assert.equal(OPEN_ROOM_BPS, 300n);
  assert.equal(move.stopUsd, 95);
  assert.equal(move.takeUsd, 110.00000000000001);
  /* Ticks: dollars × 10^6 / (tickSize × 10^d) = 100 / (100 × 100) per micro → $95 = 9500 ticks. */
  assert.equal(move.stopTicks, 9500n);
  assert.equal(move.takeTicks, 11000n);
  assert.ok(move.worstTicks > 10000n, "a long's worst price is over the mark");
});

test("her side when she says one; the day's when she says none", () => {
  assert.equal(sideFor({ side: "short" }, { markUsd: 100, prevDayMarkUsd: 90 }), "short");
  assert.equal(sideFor({ side: "auto" }, { markUsd: 90, prevDayMarkUsd: 100 }), "short");
  assert.equal(sideFor({ side: "auto" }, { markUsd: 100, prevDayMarkUsd: null }), "long");
  const short = nextMove({ ...terms, side: "short" }, facts());
  assert.equal(short.side, "short");
  assert.equal(short.stopUsd, 105, "a short's stop is over the entry");
  assert.ok(short.takeUsd < 100);
  assert.ok(short.worstTicks < 10000n, "a short's worst price is under the mark");
  assert.deepEqual(legsFrom("long", 200, { stopPercent: 2.5, takePercent: null }), { stopUsd: 195, takeUsd: null });
});

test("the leverage is hers: 25× opens 25 times the margin, less the room", () => {
  const move = nextMove({ ...terms, leverage: 25 }, facts());
  assert.equal(move.lots, lotsFor(50_000_000n, 25, 100, units));
  assert.equal(move.lots, 1212n);
});

test("a margin too small for one lot is not traded — and not left behind: it goes home the way it came", () => {
  /* Regression: «done» here left her money in Phoenix with the book closed and no button on her card. */
  assert.deepEqual(nextMove(terms, facts({ freeMicro: 10_000n, market: market({ markUsd: 1000 }) })), { kind: "withdraw", freeMicro: 10_000n, homeMicro: 10_000n });
  assert.deepEqual(nextMove(terms, facts({ freeMicro: 10_000n, vaultUsdcMicro: 5n, market: market({ markUsd: 1000 }) })), { kind: "withdraw", freeMicro: 10_000n, homeMicro: 10_005n });
  assert.deepEqual(nextMove(terms, facts({ freeMicro: 0n, market: market({ markUsd: 1000 }) })), { kind: "handBack" }, "with nothing left, the key goes back to the vault");
});

test("a position with its legs: held; legs gone — put back from her entry", () => {
  assert.deepEqual(nextMove(terms, facts({ opened: opened(), positionLots: 145n, conditionals: 1, freeMicro: 0n })), { kind: "hold" });
  const protect = nextMove(terms, facts({ opened: opened(), positionLots: 145n, conditionals: 0, freeMicro: 0n }));
  assert.equal(protect.kind, "protect");
  assert.equal(protect.stopTicks, 9500n);
  assert.equal(protect.takeTicks, 11000n);
});

test("the price past her stop and the position still there: the agent closes it itself", () => {
  const move = nextMove(terms, facts({ opened: opened(), positionLots: 145n, conditionals: 1, freeMicro: 0n, market: market({ markUsd: 94.9 }) }));
  assert.equal(move.kind, "close");
  assert.equal(move.reason, "stop");
  assert.equal(move.lots, 145n);
  assert.ok(move.worstTicks < 9490n, "a long's close sells: its worst price under the mark");
  const short = nextMove(terms, facts({ opened: opened("short"), positionLots: -145n, conditionals: 1, freeMicro: 0n, market: market({ markUsd: 105.1 }) }));
  assert.equal(short.kind, "close");
  assert.equal(short.side, "short");
  assert.equal(nextMove(terms, facts({ opened: opened(), positionLots: 145n, conditionals: 1, freeMicro: 0n, market: market({ markUsd: 110.5 }) })).reason, "take");
});

test("the term over: close what stands, then home — withdraw, send, hand the key back, done", () => {
  const over = { nowSeconds: terms.expiresAt };
  const close = nextMove(terms, facts({ ...over, opened: opened(), positionLots: 145n, conditionals: 1, freeMicro: 0n }));
  assert.equal(close.kind, "close");
  assert.equal(close.reason, "term");
  assert.deepEqual(nextMove(terms, facts({ ...over, opened: opened(), positionLots: 0n, freeMicro: 48_000_000n, vaultUsdcMicro: 1_000n })), { kind: "withdraw", freeMicro: 48_000_000n, homeMicro: 48_001_000n });
  assert.deepEqual(nextMove(terms, facts({ ...over, opened: opened(), positionLots: 0n, freeMicro: 0n, vaultUsdcMicro: 2_000n })), { kind: "send", homeMicro: 2_000n });
  assert.deepEqual(nextMove(terms, facts({ ...over, opened: opened(), positionLots: 0n, freeMicro: 0n })), { kind: "handBack" });
  assert.deepEqual(nextMove(terms, facts({ ...over, opened: opened(), positionLots: 0n, freeMicro: 0n, delegate: "vault" })), { kind: "done", reason: "home" });
});

test("the position closed by its own stop or take on Phoenix: no new one — the money goes home", () => {
  assert.equal(nextMove(terms, facts({ opened: opened(), positionLots: 0n, freeMicro: 47_000_000n })).kind, "withdraw");
});

test("her stop: the key is the vault's again — a position still standing is hers to close; the money still comes home", () => {
  assert.deepEqual(nextMove(terms, facts({ status: "stopping", opened: opened(), positionLots: 145n, freeMicro: 0n, delegate: "vault" })), { kind: "wait", reason: "herClose" });
  assert.equal(nextMove(terms, facts({ status: "stopping", opened: opened(), positionLots: 0n, freeMicro: 49_000_000n, delegate: "vault" })).kind, "withdraw");
  assert.equal(nextMove(terms, facts({ status: "stopping", opened: opened(), positionLots: 145n, freeMicro: 0n, delegate: "agent" })).reason, "stopping", "the agent closes when it still holds the key");
  /* Stopped before it ever opened: straight home. */
  assert.equal(nextMove(terms, facts({ delegate: "vault" })).kind, "withdraw");
});

test("another delegate than ours or the vault: hers to run — the agent touches nothing; unread facts: it waits", () => {
  assert.deepEqual(nextMove(terms, facts({ delegate: "other" })), { kind: "wait", reason: "notOurs" });
  assert.deepEqual(nextMove(terms, facts({ positionLots: null })), { kind: "wait", reason: "unread" });
  assert.deepEqual(nextMove(terms, facts({ market: null })), { kind: "wait", reason: "unread" });
  assert.deepEqual(nextMove(terms, facts({ status: "done" })), { kind: "done", reason: "home" });
});

test("her profit or loss: what the account holds and the open position at the mark, against what she put in", () => {
  assert.equal(pnlMicro({ marginMicro: 50_000_000n, collateralMicro: 49_900_000n, positionLots: 145n, entryUsd: 100, markUsd: 102, units }), 49_900_000n + 2_900_000n - 50_000_000n);
  assert.equal(pnlMicro({ marginMicro: 50_000_000n, collateralMicro: 49_900_000n, positionLots: -145n, entryUsd: 100, markUsd: 102, units }), 49_900_000n - 2_900_000n - 50_000_000n);
  assert.equal(pnlMicro({ marginMicro: 50_000_000n, collateralMicro: null, positionLots: 0n, entryUsd: null, markUsd: null, units }), null);
});

test("the trader account mainnet's simulation leaves after her enable and the agent's open, read from its own bytes", () => {
  const accounts = futuresAccountsOf(new PublicKey(FIX.settings), new PublicKey(FIX.human), 1n, FIX.vaultIndex);
  const now = traderNowOf(Uint8Array.from(Buffer.from(FIX.traderAfterOpen, "base64")), accounts.vault.toBase58(), FIX.agent, FIX.market.assetId, units);
  assert.ok(now);
  assert.equal(now.delegate, "agent", "the agent's key trades it");
  assert.equal(now.swapLocked, true, "the swap lock stands");
  assert.equal(now.positionLots, BigInt(FIX.lots), "the long the agent opened");
  assert.ok(now.entryUsd > FIX.market.markUsd * 0.98 && now.entryUsd < FIX.market.markUsd * 1.02, `entry ${now.entryUsd} near the mark ${FIX.market.markUsd}`);
  assert.ok(now.conditionals >= 1, "its TP/SL stand on it");
  assert.equal(now.freeMicro, 0n, "nothing comes out while a position stands");
  assert.ok(now.collateralMicro > 49_000_000n && now.collateralMicro < 50_000_000n, "her $50 less the open's fees");
  assert.equal(traderNowOf(Uint8Array.from(Buffer.from(FIX.traderAfterOpen, "base64")), FIX.human, FIX.agent, 0, units), null, "another owner's bytes are not this vault's account");
  assert.equal(traderNowOf(new Uint8Array(10), accounts.vault.toBase58(), FIX.agent, 0, units), null);
});
