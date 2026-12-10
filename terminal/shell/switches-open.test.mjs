/**
 * Every switch a function cannot exist without reads «open, until `closed`». A missing variable
 * means open; only the emergency word shuts it. One test per file the registry row names.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { autopilotNetwork } from "../../city/lib/autopilot/flag.ts";
import { mandateNetwork, stopOnly } from "../../city/lib/bots/mandate.ts";
import { earnOpen } from "../../city/lib/earn/flag.ts";
import { spotOpen, tradeOpen } from "../../city/lib/trade/gates.ts";
import { driveOpen } from "../../lib/agent-drive/flag.ts";
import { botMoneyOn } from "../../lib/bots/money/gates.ts";
import { exitOpen } from "../../lib/portfolio/exit/service.ts";
import { stopsReady } from "../../lib/stops/ready.ts";
import { terminalMode, terminalOpen } from "./flag.ts";

const MISSING = [undefined, "", "  "];
const ROOT = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), "utf8");

test("terminal/shell/flag.ts: the terminal answers unless `closed`", () => {
  for (const value of MISSING) assert.equal(terminalOpen(terminalMode(value)), true, String(value));
  assert.equal(terminalMode(undefined), "open", "a missing variable is the people's build, never the stand");
  assert.equal(terminalOpen(terminalMode("closed")), false);
});

test("city/lib/earn/flag.ts: Earn is open unless `closed`", () => {
  for (const value of MISSING) assert.equal(earnOpen(value), true);
  assert.equal(earnOpen("closed"), false);
});

test("city/lib/bots/mandate.ts: the agent's budget is on mainnet, its own exit open, unless `closed`", () => {
  for (const value of MISSING) assert.equal(mandateNetwork(value), "mainnet");
  for (const value of MISSING) assert.equal(stopOnly(value), true);
  assert.equal(mandateNetwork("closed"), null);
  assert.equal(stopOnly("closed"), false);
  assert.equal(stopOnly("off"), false);
  for (const value of MISSING) assert.equal(autopilotNetwork(value), "mainnet", "the agent on its word rides on the same network");
  assert.equal(autopilotNetwork("closed"), null);
});

test("terminal/shell/engine.ts: the agent's line offers the autopilot and the agent's trades with no variable set", async () => {
  const saved = { ...process.env };
  for (const name of Object.keys(process.env)) if (name.startsWith("NEXT_PUBLIC_RYNTRA_")) delete process.env[name];
  try {
    const { engineGates } = await import(`./engine.ts?fresh=${Date.now()}`);
    const gates = engineGates();
    assert.equal(gates.trade, true);
    assert.equal(gates.spot, true);
    assert.equal(gates.earn, true);
    assert.equal(gates.agentTrade, true);
    assert.equal(gates.pilot, true);
  } finally {
    Object.assign(process.env, saved);
  }
});

test("lib/bots/money/gates.ts: a bot's money is open unless `off` or `closed`", () => {
  for (const value of MISSING) assert.equal(botMoneyOn("grid", { RYNTRA_BOTS_MONEY: value }), true);
  assert.equal(botMoneyOn("signals", {}), true);
  assert.equal(botMoneyOn("grid", { RYNTRA_BOTS_MONEY: "closed" }), false);
  assert.equal(botMoneyOn("grid", { RYNTRA_BOTS_GRID_MONEY: "off" }), false);
  assert.equal(botMoneyOn("signals", { RYNTRA_BOTS_GRID_MONEY: "off" }), true, "one bot's stop leaves the other");
});

test("lib/portfolio/exit/service.ts: «Exit everything» builds wherever the ticket key is, unless `closed`", () => {
  const key = { BETA_TOKEN_SECRET: "s".repeat(32) };
  for (const value of MISSING) assert.equal(exitOpen({ ...key, RYNTRA_PORTFOLIO_EXIT: value }), true);
  assert.equal(exitOpen({ ...key, RYNTRA_PORTFOLIO_EXIT: "closed" }), false);
});

test("city/lib/trade/gates.ts: trade, limits and the engine's stops are open unless `closed`", () => {
  for (const value of MISSING) {
    assert.equal(tradeOpen(value), true);
    assert.equal(spotOpen(value), true);
    assert.equal(stopsReady({ durable: true }, value, "production"), true);
  }
  assert.equal(spotOpen("closed"), false);
  assert.equal(stopsReady({ durable: false }, undefined, "production"), false, "production still wants the durable store");
});

test("lib/agent-drive/flag.ts: the agent's week and its notes are open unless `closed`", () => {
  for (const value of MISSING) assert.equal(driveOpen(value), true);
  assert.equal(driveOpen("closed"), false);
  assert.equal(driveOpen("off"), false);
});

test("the agent's own sale: the browser's switch and the server's read the same word the same way", async () => {
  const { agentExitOn } = await import("../../lib/mandate/exit.server.ts");
  for (const value of [...MISSING, "on", "open", "yes", "closed", " Closed ", "off"]) assert.equal(agentExitOn(value), stopOnly(value), String(value));
  assert.equal(agentExitOn(undefined), true, "unset: the budget the ticket shows with its sale is the one the server builds");
  assert.equal(agentExitOn("on"), true);
  assert.equal(agentExitOn("closed"), false, "the emergency stop closes both sides");
  assert.match(read("city/lib/bots/mandate.ts"), /export const MANDATE_EXIT = MANDATE_NET !== null && stopOnly\(process\.env\.NEXT_PUBLIC_RYNTRA_AGENT_EXIT\);/);
});

test("terminal/shell/engine.ts: the frame reads the stop-only rule from its own small module, not the budget's store", () => {
  const engine = read("terminal/shell/engine.ts");
  assert.doesNotMatch(engine, /bots\/mandate/);
  assert.match(engine, /import \{ stopOnly \} from '\.\.\/\.\.\/lib\/core\/stop-only\.ts';/);
  assert.doesNotMatch(read("lib/core/stop-only.ts"), /^import /m, "the rule imports nothing");
});
