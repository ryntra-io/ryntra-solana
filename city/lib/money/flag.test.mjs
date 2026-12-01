import { test } from "node:test";
import assert from "node:assert/strict";

import { flowLive, isMoneyTab, MONEY_FLOWS, MONEY_OPEN, MONEY_PATHS, MONEY_TABS, moneyOpen, tabLive } from "./flag.ts";
import { closeMoney, openMoney, useMoney } from "./open.ts";

test("the money switch is open by default and closes only on an explicit emergency kill value", () => {
  for (const value of [undefined, "", "open", " open\n", "OPEN", "true", "1"]) assert.equal(moneyOpen(value), true, String(value));
  for (const value of ["closed", " closed\n", "CLOSED", "off", "false", "0"]) assert.equal(moneyOpen(value), false, String(value));
});

test("Send moves money and respects the rollback switch — to Solana and, through the bridge's engine, to another network; the other tabs never close", () => {
  assert.deepEqual([...MONEY_TABS], ["topup", "send", "paylink", "activity", "portfolio"]);
  assert.deepEqual([...MONEY_PATHS], ["send"]);
  assert.equal(isMoneyTab("bridge"), false, "the bridge is Send's way now, not a tab");
  for (const tab of MONEY_TABS) {
    assert.equal(tabLive(tab, true), true, tab);
    assert.equal(tabLive(tab, false), !MONEY_PATHS.has(tab), tab);
  }
});

test("a deployment without the rollback switch has Send and Bridge open by default", () => {
  assert.equal(process.env.NEXT_PUBLIC_RYNTRA_CITY_MONEY, undefined);
  assert.equal(MONEY_OPEN, true);
  assert.equal(tabLive("send"), true);
  assert.equal(flowLive("bridge"), true);
  assert.equal(tabLive("topup"), true);
  assert.equal(tabLive("portfolio"), true);
});

test("every path that moves money — Send, Bridge, a deposit from another network — opens by default and closes when the rollback switch is off", () => {
  assert.deepEqual([...MONEY_FLOWS], ["send", "bridge", "deposit"]);
  for (const flow of MONEY_FLOWS) {
    assert.equal(flowLive(flow), true, `${flow} is open by default`);
    assert.equal(flowLive(flow, false), false, flow);
    assert.equal(flowLive(flow, true), true, flow);
  }
  assert.equal(flowLive("withdraw", true), false, "a path that is not one of them never opens");
});

test("openMoney opens the window on the tab asked for, and only on a real tab", () => {
  useMoney.setState({ open: false, tab: "portfolio", busy: false });
  openMoney("send");
  assert.deepEqual([useMoney.getState().open, useMoney.getState().tab], [true, "send"]);
  openMoney("nowhere");
  assert.equal(useMoney.getState().tab, "send");
  openMoney();
  assert.equal(useMoney.getState().tab, "send");
  closeMoney();
  assert.equal(useMoney.getState().open, false);
  assert.equal(isMoneyTab("topup"), true);
  assert.equal(isMoneyTab("Top up"), false);
});

test("while money is mid-way the window neither closes nor leaves its tab", () => {
  useMoney.setState({ open: true, tab: "send", busy: true });
  closeMoney();
  openMoney("activity");
  useMoney.getState().setTab("portfolio");
  assert.deepEqual([useMoney.getState().open, useMoney.getState().tab], [true, "send"]);
  useMoney.getState().setBusy(false);
  closeMoney();
  assert.equal(useMoney.getState().open, false);
});
