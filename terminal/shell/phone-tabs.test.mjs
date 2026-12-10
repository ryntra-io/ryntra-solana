import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { MENU, SOL_MINT } from "./menu.ts";
import {
  DEFAULT_PHONE_TABS,
  PHONE_TAB_IDS,
  PHONE_TAB_MAX,
  PHONE_TABS_BOOT_SCRIPT,
  PHONE_TABS_COOKIE,
  PHONE_TABS_KEY,
  TRADE_IDS,
  agentInBar,
  parsePhoneTabs,
  phoneTabsCookie,
  phoneTabsText,
  tabHref,
  tabLit,
  tabsShown,
  toggledTabs,
  tradeAt,
  tradeHref,
} from "./phone-tabs.ts";
import { SHELVES, shelfHref } from "./shelves.ts";
import { PHONE_TAB_WORDS, SHELL } from "./words.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the default bar: Market · Trade · Agent · Earn · Portfolio — five, the Agent a tab like its neighbours", () => {
  assert.deepEqual(DEFAULT_PHONE_TABS, ["market", "trade", "agents", "earn", "portfolio"]);
  assert.equal(DEFAULT_PHONE_TABS.length, PHONE_TAB_MAX);
  assert.deepEqual(parsePhoneTabs(null), DEFAULT_PHONE_TABS, "nothing kept: the default");
  assert.deepEqual(parsePhoneTabs(""), DEFAULT_PHONE_TABS);
  assert.equal(agentInBar(DEFAULT_PHONE_TABS), true, "the agent in the bar: no button in the header");
});

test("the person's own five stand in the bar's own order, and read back as they were kept", () => {
  const own = ["portfolio", "futures", "market", "predict", "trade"];
  const kept = phoneTabsText(own);
  assert.equal(kept, "market.trade.futures.predict.portfolio", "the bar's order, dots apart");
  assert.deepEqual(parsePhoneTabs(kept), ["market", "trade", "futures", "predict", "portfolio"]);
  assert.match(phoneTabsCookie(own), new RegExp(`^${PHONE_TABS_COOKIE}=market\\.trade\\.futures\\.predict\\.portfolio; path=/; max-age=31536000; samesite=lax$`));
});

test("the Agent taken off the bar: the header keeps one button to the agent's screen", () => {
  const without = parsePhoneTabs("market.trade.futures.earn.portfolio");
  assert.equal(agentInBar(without), false);
  assert.equal(tabHref("agents", "live"), shelfHref("agents", "live"), "the button leads where the tab did");
  const header = read("./Header.tsx");
  assert.match(header, /!agentInBar\(tabsShown\(tabs, view\)\)/u, "only while the Agent is off the bar");
  assert.match(header, /data-terminal="agent-button"/u);
  const css = read("./shell.module.css");
  assert.match(css, /\.iconBtn\.agentBtn \{\n  display: none;/u, "a desk has its agent's line, never the button");
});

test("a spoiled value on the device or in the cookie is the default bar, never a broken one", () => {
  for (const bad of ["market.trade.agents.earn.portfolio.launch", "market.market.earn", "market.casino", "MARKET.trade", "market,trade", "market..trade", ".", "[\"market\"]", "x".repeat(300)]) {
    assert.deepEqual(parsePhoneTabs(bad), DEFAULT_PHONE_TABS, bad.slice(0, 40));
  }
  assert.deepEqual(parsePhoneTabs("earn"), ["earn"], "one tab is still a choice");
});

test("a sixth tab waits until one goes, and the last one never goes", () => {
  const five = [...DEFAULT_PHONE_TABS];
  assert.deepEqual(toggledTabs(five, "futures"), five, "five on: the sixth does not stand");
  const four = toggledTabs(five, "agents");
  assert.deepEqual(four, ["market", "trade", "earn", "portfolio"]);
  assert.deepEqual(toggledTabs(four, "futures"), ["market", "trade", "futures", "earn", "portfolio"], "in the bar's order");
  assert.deepEqual(toggledTabs(["earn"], "earn"), ["earn"]);
  const picker = read("./TabsPicker.tsx");
  assert.match(picker, /disabled=\{chosen \? on\.length <= 1 : full\}/u);
  assert.match(picker, /\{full \? \(\n\s*<p className=\{s\.pickerNote\} role="status">\n\s*\{w\.tabsFull\}/u, "one line says what to do — no error");
});

test("every tab of the list has its name in both languages, and the sheet's words stand", () => {
  for (const lang of ["en", "uk"]) {
    for (const id of PHONE_TAB_IDS) assert.equal(typeof PHONE_TAB_WORDS[lang][id], "string", `${lang}.${id}`);
    for (const key of ["tabsTitle", "tabsPick", "tabsFull", "trade"]) assert.equal(typeof SHELL[lang][key], "string", `${lang}.${key}`);
    assert.match(SHELL[lang].tabsCount("5"), /^5 /u);
  }
  assert.equal(SHELL.uk.tabsTitle, "Вкладки внизу");
  assert.equal(PHONE_TAB_WORDS.uk.agents, "Агент");
});

test("Trade's switch: Swap · Spot · Perps · Predictions · Stocks at their own addresses, as the menu leads to them", () => {
  assert.deepEqual(TRADE_IDS, ["swap", "spot", "futures", "predict", "stocks"]);
  const menu = Object.fromEntries(MENU.find((group) => group.id === "trade").items.map((item) => [item.id, item.href]));
  for (const id of TRADE_IDS) assert.equal(tradeHref(id), menu[id], id);
  assert.equal(tradeHref("spot"), `/coin/${SOL_MINT}`);
  assert.equal(tradeAt("/swap"), "swap");
  assert.equal(tradeAt("/bridge"), "swap", "the bridge is Swap's");
  assert.equal(tradeAt(`/coin/${SOL_MINT}`), "spot");
  assert.equal(tradeAt("/coin/abc?x=1"), "spot", "every coin's own screen is the Spot");
  assert.equal(tradeAt("/futures/SOL"), "futures");
  assert.equal(tradeAt("/predictions/123"), "predict");
  assert.equal(tradeAt("/stocks"), "stocks");
  assert.equal(tradeAt("/"), null);
  assert.equal(tradeAt("/earn"), null);
  assert.equal(tradeAt("/swapper"), null, "an address that only starts alike is not Swap's");
});

test("the Trade tab opens the screen chosen last, Swap until there is one", () => {
  assert.equal(tabHref("trade", "live"), "/swap");
  assert.equal(tabHref("trade", "live", "futures"), SHELVES.futures.path);
  assert.equal(tabHref("trade", "live", "predict"), "/predictions");
  const memory = read("./usePhoneTabs.tsx");
  assert.match(memory, /const trade = tradeAt\(pathname\);[\s\S]{0,120}window\.localStorage\.setItem\(TRADE_KEY, trade\)/u);
});

test("the tabs lead where the shelves always did: old addresses unchanged", () => {
  for (const id of ["market", "swap", "futures", "predict", "agents", "earn", "launch", "portfolio"]) assert.equal(tabHref(id, "live"), shelfHref(id, "live"), id);
  assert.equal(tabHref("market", "live"), "/");
  assert.equal(tabHref("bots", "live"), "/bots");
  assert.equal(tabHref("stocks", "live"), "/stocks");
  assert.equal(tabHref("trade", "preview"), "/terminal/kit/swap");
});

test("the lit tab: a Trade screen lights its own tab where the person put it, else Trade; a bot's page never lights the Agent", () => {
  const bar = [...DEFAULT_PHONE_TABS];
  assert.equal(tabLit("/", bar), "market");
  assert.equal(tabLit("/futures/SOL", bar), "trade");
  assert.equal(tabLit("/predictions", bar), "trade");
  assert.equal(tabLit("/bridge", bar), "trade");
  assert.equal(tabLit(`/coin/${SOL_MINT}`, bar), "trade", "a coin's screen is the Spot, in Trade");
  assert.equal(tabLit("/futures", ["market", "trade", "futures", "earn", "portfolio"]), "futures", "its own tab first");
  assert.equal(tabLit("/coin/x", ["market", "earn", "portfolio"]), "market", "without Trade, a coin's screen is the Market's");
  assert.equal(tabLit("/agent", bar), "agents");
  assert.equal(tabLit("/agent?ai=scout", bar), "agents");
  assert.equal(tabLit("/bots/grid", bar), null, "a bot is not the agent");
  assert.equal(tabLit("/bots/grid", ["market", "bots", "earn"]), "bots");
  assert.equal(tabLit("/pro", bar), "earn");
  assert.equal(tabLit("/money", bar), "portfolio");
  assert.equal(tabLit("/watch", bar), "portfolio", "a wallet's own pages stand in the Portfolio");
  assert.equal(tabLit("/launch", bar), null, "a tab the person left out lights nothing");
});

test("a tab stands only while its screen is on; the switch closed, no bar at all", () => {
  assert.deepEqual(tabsShown(DEFAULT_PHONE_TABS, "live", "closed"), []);
  assert.deepEqual(tabsShown(["market", "agents", "earn"], "preview", "closed"), ["market", "agents", "earn"], "the kit shows every tab");
  assert.deepEqual(tabsShown(DEFAULT_PHONE_TABS, "live", "stand"), DEFAULT_PHONE_TABS);
});

test("the bar is known from the first frame: the server reads the cookie, the boot script mirrors the device into it", () => {
  assert.match(read("./tabs.server.ts"), /parsePhoneTabs\(jar\.get\(PHONE_TABS_COOKIE\)\?\.value \?\? null\)/u);
  assert.match(read("../../app/(terminal)/layout.tsx"), /<TerminalShell initial=\{BUNDLED_CITY\} lang=\{lang\} tabs=\{tabs\} narrow=\{narrow\} boot=\{langBootScript\(lang\)\}>/u);
  assert.match(read("./TerminalShell.tsx"), /PHONE_TABS_BOOT_SCRIPT/u);
  assert.match(PHONE_TABS_BOOT_SCRIPT, new RegExp(`localStorage\\.getItem\\("${PHONE_TABS_KEY.replace(/\./g, "\\.")}"\\)`));
  assert.match(PHONE_TABS_BOOT_SCRIPT, /^try\{[\s\S]*\}catch\(e\)\{\}$/u, "never breaks the page");
  // The script's own check takes what the parser takes, and leaves the rest alone.
  const shape = /^[a-z]+(\.[a-z]+){0,4}$/;
  assert.ok(shape.test(phoneTabsText(DEFAULT_PHONE_TABS)));
  assert.ok(!shape.test("a.b.c.d.e.f"));
  assert.ok(!shape.test("market;path=/"));
  const memory = read("./usePhoneTabs.tsx");
  assert.match(memory, /const \[tabs, setState\] = useState<readonly PhoneTabId\[\]>\(initial\);/u, "the server's bar is the first paint");
});

test("the phone's bar: equal tabs, no raised square, the amber only on the lit one", () => {
  const bar = read("./PhoneBar.tsx");
  assert.doesNotMatch(bar, /gem|PHONE_CENTER/u);
  assert.match(bar, /aria-current=\{id === lit \? 'page' : undefined\}/u);
  const css = read("./shell.module.css");
  assert.doesNotMatch(css, /\.gem\b/u);
  assert.match(css, /\.tab\[aria-current='page'\] > svg \{\n  color: var\(--amber\);/u);
});
