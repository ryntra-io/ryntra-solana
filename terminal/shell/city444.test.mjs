import assert from "node:assert/strict";
import test from "node:test";

import { bookOf } from "../../city/lib/command/parse.ts";
import { takeHold, leaveHold, useHoldFill } from "../../city/lib/launch/hold-fill.ts";
import { fillOf, launchCommandOf } from "../launch/launch-view.ts";
import { poolForAsk } from "../earn/pool-ask.ts";
import { askLabel } from "./ask-label.ts";
import { EVERY_GATE, askHref, askRows, gatesFor } from "./ask-route.ts";
import { engineGates } from "./engine.ts";
import { PRO_PATH } from "./shelves.ts";

/* The agent's line — «launch me a token and hold my coins above ×N until <when>», «hold my KITE above ×2»,
   «put 1 SOL into SOL-USDC on DLMM Pro» — opens the screen that does it, filled, and never signs. */

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const KITE = "K1te111111111111111111111111111111111111111";
const tower = (id, symbol, mcap) => ({ id, symbol, name: symbol, icon: null, verified: true, mcap, liquidity: 1e6 });
const BOOK = bookOf([tower(JUP, "JUP", 9e8), tower(KITE, "KITE", 1e6)]);
const NONE = { subject: null };
const ALL = () => true;
const NOW = new Date(2026, 10, 27, 12);
const first = (text, gates = EVERY_GATE, on = ALL) => askRows(text, BOOK, NONE, on, gates)[0] ?? null;

test("the launch with its hold opens the Launch form; the row says the multiple and the lock taken", () => {
  const row = first("launch me a token Kite and hold my coins above 2x until summer");
  assert.equal(row.command.kind, "launch");
  assert.deepEqual(row.target, { shelf: "launch", mint: null });
  assert.equal(askLabel(row.command, "en", NOW), "Launch $KITE · hold above ×2 · 6 mo");
  const uk = first("запусти мені токен Kite і тримай мої монети вище ×2 до літа");
  assert.equal(askLabel(uk.command, "uk", NOW), "Запустити $KITE · тримати вище ×2 · 6 міс.");
  // «×3 for nine months» is said as what was taken: ×2, and the longer of the two locks it lies between.
  assert.equal(askLabel(first("launch Kite and hold my coins above 3x for 9 months").command, "en", NOW), "Launch $KITE · hold above ×2 · 12 mo");
});

test("a hold alone opens the coin's screen, where «Hold & believe» stands", () => {
  const row = first("hold my KITE above 2x for 6 months");
  assert.equal(row.command.kind, "hold");
  assert.deepEqual(row.target, { shelf: "market", mint: KITE });
  assert.equal(askHref(row.target, "live"), `/coin/${KITE}`);
  assert.equal(askLabel(row.command, "en", NOW), "Hold KITE above ×2 · 6 mo");
  assert.equal(askLabel(first("hold 1000 KITE above 2x for 6 months").command, "en", NOW), "Hold 1000 KITE above ×2 · 6 mo");
  assert.equal(askLabel(first("тримай половину моїх KITE вище ×2 пів року").command, "uk", NOW), "Тримати 50% KITE вище ×2 · 6 міс.");
  assert.equal(askLabel(first("тримай мої KITE вище ×1,25 пів року").command, "uk", NOW), "Тримати KITE вище ×1,25 · 6 міс.");
});

test("the gate stands with the Conviction screens: open with Launch; shut, the launch opens plain and a hold alone is no row", () => {
  assert.equal(engineGates().hold, engineGates().launch);
  const gates = gatesFor(ALL, { ...EVERY_GATE, hold: false });
  const launch = first("launch me a token Kite and hold my coins above 2x until summer", gates);
  assert.equal(launch.command.kind, "launch");
  assert.equal(launch.command.hold, undefined);
  assert.equal(askLabel(launch.command, "en", NOW), "Launch $KITE");
  assert.notEqual(first("hold my KITE above 2x for 6 months", gates)?.command.kind, "hold");
  // The gate needs the coin's screen and the Launch both on.
  assert.equal(gatesFor((id) => id !== "launch", EVERY_GATE).hold, false);
});

test("the pool sentence opens DLMM Pro's tab at its own address, or Earn for the pair's best pool", () => {
  const pro = first("put 1 SOL into SOL-USDC on DLMM Pro");
  assert.equal(pro.command.kind, "pool");
  assert.deepEqual(pro.target, { shelf: "earn", mint: null, path: PRO_PATH });
  assert.equal(askHref(pro.target, "live"), PRO_PATH);
  assert.equal(askLabel(pro.command, "en"), "Add 1 SOL to SOL-USDC · DLMM Pro");
  assert.equal(askLabel(first("поклади 0,5 SOL у пул Pro SOL-USDC").command, "uk"), "Покласти 0,5 SOL у SOL-USDC · DLMM Pro");
  const plain = first("add 1 SOL to the SOL-USDC pool");
  assert.deepEqual(plain.target, { shelf: "earn", mint: null });
  assert.equal(askLabel(plain.command, "en"), "Add 1 SOL to SOL-USDC");
  // Earn off: no row for it.
  assert.equal(askRows("put 1 SOL into SOL-USDC on DLMM Pro", BOOK, NONE, (id) => id !== "earn", EVERY_GATE).some((row) => row.command.kind === "pool"), false);
});

test("the pair's pool: DLMM Pro's deepest that takes the deposit; without «Pro» the classic one first", () => {
  const coins = (a, b) => [{ mint: a }, { mint: b }];
  const pools = [
    { kind: "pro", address: "pro-thin", coins: coins(SOL, USDC), depthUsd: 1_000, takes: true, held: false },
    { kind: "pro", address: "pro-deep", coins: coins(USDC, SOL), depthUsd: 900_000, takes: true, held: false },
    { kind: "pro", address: "pro-held", coins: coins(SOL, USDC), depthUsd: 9_000_000, takes: true, held: true },
    { kind: "pro", address: "pro-shut", coins: coins(SOL, USDC), depthUsd: 9_000_000, takes: false, held: false },
    { kind: "pool", address: "dlmm", coins: coins(SOL, USDC), depthUsd: 50_000, takes: true, held: false },
    { kind: "pool", address: "jup", coins: coins(JUP, SOL), depthUsd: 9e9, takes: true, held: false },
  ];
  const pair = [{ mint: SOL }, { mint: USDC }];
  assert.equal(poolForAsk(pools, pair, true)?.address, "pro-deep");
  assert.equal(poolForAsk(pools, pair, false)?.address, "dlmm");
  assert.equal(poolForAsk(pools.filter((p) => p.kind === "pro"), pair, false)?.address, "pro-deep", "no classic pool: the pair's DLMM Pro");
  assert.equal(poolForAsk(pools.filter((p) => p.kind === "pool"), pair, true), null, "Pro asked, none here: nothing opens a pool it did not ask for");
});

test("the Launch screen keeps the hold the line let through, and leaves it for the form's switch once", () => {
  const towers = [];
  const said = "launch Kite into a pool in 1 hour and hold my coins above 2x until June";
  const withHold = first(said).command;
  const shut = { kind: "launch", symbol: "KITE", name: "Kite" };
  // Read again for the pool's words: the hold stays only where the line let it through.
  assert.deepEqual(launchCommandOf(said, withHold, towers, true).hold, withHold.hold);
  assert.equal(launchCommandOf(said, shut, towers, true).hold, undefined);
  assert.equal(launchCommandOf(said, shut, towers, false).hold, undefined);
  assert.equal(launchCommandOf(said, shut, towers, false).name, "Kite");
  assert.deepEqual(fillOf({ symbol: "KITE", name: "Kite", hold: withHold.hold }, false, NOW).hold, withHold.hold);
  assert.equal(fillOf({ symbol: "KITE", name: "Kite" }, false, NOW).hold, null);

  leaveHold(null, withHold.hold, NOW);
  assert.equal(takeHold(KITE, NOW), null, "a coin's form takes nothing left for the launch");
  const fill = takeHold(null, NOW);
  assert.equal(fill.x, 2);
  assert.equal(fill.lockMonths, 6);
  assert.equal(fill.xSaid, 2);
  assert.ok(fill.monthsSaid > 6 && fill.monthsSaid < 6.3, String(fill.monthsSaid));
  assert.equal(takeHold(null, NOW), null, "once");
  assert.equal(useHoldFill.getState().fill, null);
  // A fill not taken in time is let go: no later form picks up an old sentence.
  leaveHold(null, withHold.hold, NOW);
  assert.equal(takeHold(null, new Date(NOW.getTime() + 3 * 60_000)), null);
  assert.equal(useHoldFill.getState().fill, null);
});
