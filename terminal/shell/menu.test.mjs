import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { LANGS } from "../../city/lib/i18n/langs.ts";
import { partOf, withPart } from "./address.ts";
import { botsWorking } from "./bots-count.ts";
import { terminalDestination } from "./home.ts";
import { BRIDGE_HREF, MARKET_ITEM, MENU, MENU_GROUP_IDS, SOL_MINT, isOuter, itemAt, itemHref, menuShown } from "./menu.ts";
import { FUTURES_OPEN } from "../futures/flag.ts";
import * as MENU_MODULE from "./menu.ts";
import { MENU_BOOT_SCRIPT, MENU_KEY, MENU_OPEN_ATTR, MENU_SHUT_ATTR, groupOpen, parseChoice, toggledChoice } from "./menu-fold.ts";
import { KIT_PATH, LEAGUES_PATH, ownAddresses, REWARDS_PATH, SHELVES, shelfAt } from "./shelves.ts";
import { PARTNERS_OFFER } from "../rewards/partners.ts";
import { BOTS } from "../bots/words.ts";
import { LAUNCH_SCREEN } from "../launch/words.ts";
import { MENU_WORDS } from "./words.ts";

/* The menu by groups, Futures and Predictions each on their own shelf only —
   no other site. */

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(join(REPO, path), "utf8");
const ids = (groups) => groups.map((group) => [group.id, group.items.map((item) => item.id)]);
const DOORS_OPEN = () => true;
const READY_SWAP = Object.fromEntries(Object.entries(SHELVES).map(([id, shelf]) => [id, { ...shelf, ready: id === "swap" || id === "market" }]));

test("the groups and their items", () => {
  assert.deepEqual(MENU_GROUP_IDS, ["trade", "launch", "bots", "agents", "earn", "portfolio", "money", "rewards"]);
  // A section's items are its tabs, by their names and in their order — the
  // Launch's «New» and the Bots' «All bots» came in with the tabs they name.
  assert.deepEqual(ids(MENU), [
    ["trade", ["swap", "spot", "stocks", "futures", "predict"]],
    ["launch", ["launchNew", "launchMine", "launchFresh"]],
    ["bots", ["allBots", "recurring", "grid", "ladder", "funding", "copy", "signals", "keeper", "autopilot"]],
    ["agents", ["aiTrader", "futuresAgent", "scout", "watch", "analyst", "ownAi"]],
    ["earn", ["pools", "dlmmPro", "staking", "lending", "earnMine"]],
    ["portfolio", ["overview", "positions", "history", "saved"]],
    ["money", ["send", "receive", "invoices", "payouts", "private", "contacts", "autopay"]],
    ["rewards", ["points", "leagues", "invite", "partners"]],
  ]);
  assert.equal(MARKET_ITEM.href, "/", "the Market is the home page, above the groups");
});

test("an item stands only once its screen is ready: today's menu, and no group without an item", () => {
  assert.deepEqual(ids(menuShown("live", DOORS_OPEN, "stand")), [
    ["trade", ["swap", "spot", "stocks", ...(SHELVES.futures.ready ? ["futures"] : []), ...(SHELVES.predict.ready ? ["predict"] : [])]],
    ["launch", ["launchNew", "launchMine", "launchFresh"]],
    // The pool keeper has its screen — its item stands, in its place between «Signals» and the autopilot.
    ["bots", ["allBots", "recurring", "grid", "ladder", "funding", "copy", "signals", "keeper", "autopilot"]],
    // The futures agent stands while the Futures shelf does (its emergency stop takes both away).
    // «Your own AI» opens the connector's page on the Agents shelf — the address any MCP client adds.
    ["agents", FUTURES_OPEN ? ["aiTrader", "futuresAgent", "scout", "watch", "analyst", "ownAi"] : ["aiTrader", "scout", "watch", "analyst", "ownAi"]],
    ["earn", ["pools", "dlmmPro", "staking", "lending", "earnMine"]],
    ["portfolio", ["overview", "positions", "history", "saved"]],
    // «Contacts» and «Autopay» stand by default; «Payouts» with the private balance's relay key.
    ["money", ["send", "receive", "invoices", "contacts", "autopay"]],
    // «For partners» stands where the terms are set and its door — the server's word that payouts run — is open.
    ["rewards", PARTNERS_OFFER !== null ? ["points", "leagues", "invite", "partners"] : ["points", "leagues", "invite"]],
  ]);
  const shown = new Set(menuShown("live", DOORS_OPEN, "stand").flatMap((group) => group.items.map((item) => item.id)));
  for (const id of ["payouts", "private", ...(SHELVES.predict.ready ? [] : ["predict"]), ...(PARTNERS_OFFER !== null ? [] : ["partners"])]) {
    assert.equal(shown.has(id), false, `${id} has no screen yet`);
  }
  assert.deepEqual(menuShown("live", DOORS_OPEN, "closed"), [], "with the switch closed nothing of the menu stands");
});

test("an engine door that is shut takes its item away, and an empty group with it", () => {
  const noSend = menuShown("live", (gate) => gate !== "send", "stand");
  assert.deepEqual(noSend.find((group) => group.id === "money")?.items.map((item) => item.id), ["receive", "invoices", "contacts", "autopay"]);
  // «For partners» waits for the server's word that payouts run here (`city/lib/partners/payouts.ts`): shut, no item.
  const counting = menuShown("live", (gate) => gate !== "partners", "stand");
  assert.deepEqual(counting.find((group) => group.id === "rewards")?.items.map((item) => item.id), ["points", "leagues", "invite"]);
  assert.match(read("terminal/shell/Rail.tsx"), /if \(gate === 'partners'\) return partnersOpen\(payoutsNow\(\)\);/);
  const noMoney = menuShown("live", () => false, "stand");
  assert.deepEqual(noMoney.find((group) => group.id === "money")?.items.map((item) => item.id), ["receive", "invoices", "contacts", "autopay"], "an address and a payment link move nothing: they stand without the money switch");
  assert.equal(MENU.some((group) => group.items.some((item) => item.id === "bridge")), false, "the bridge is the Swap's own tab: no item of its own");
  // The bots: each by its engine's door — the mandate's, the ladder's network, the money autopilot's switch,
  // the pool keeper's (open unless the deployment closes the care); the paper ones stand everywhere, so «Bots»
  // never goes empty.
  const bots = (door) => menuShown("live", door, "stand").find((group) => group.id === "bots")?.items.map((item) => item.id);
  assert.deepEqual(bots((gate) => gate !== "trader"), ["allBots", "grid", "ladder", "funding", "copy", "signals", "keeper", "autopilot"], "no mandate's engine here: no «Recurring buys»");
  assert.deepEqual(bots((gate) => gate !== "ladder"), ["allBots", "recurring", "grid", "funding", "copy", "signals", "keeper", "autopilot"], "no ladder's network here: no «Order ladder»");
  assert.deepEqual(bots((gate) => gate !== "funding"), ["allBots", "recurring", "grid", "ladder", "copy", "signals", "keeper", "autopilot"], "funding closed: no «Funding»");
  assert.deepEqual(bots((gate) => gate !== "pilot"), ["allBots", "recurring", "grid", "ladder", "funding", "copy", "signals", "keeper"], "the money autopilot only where its engine is open");
  assert.deepEqual(bots((gate) => gate !== "keeper"), ["allBots", "recurring", "grid", "ladder", "funding", "copy", "signals", "autopilot"], "the care closed on this deployment: no «Pool keeper»");
  assert.deepEqual(bots((gate) => gate === "keeper"), ["allBots", "grid", "copy", "signals", "keeper"], "the pool keeper waits for no other engine's door");
  assert.deepEqual(bots((gate) => gate === "funding"), ["allBots", "grid", "funding", "copy", "signals"], "the funding bot waits for no other bot's door");
  assert.deepEqual(bots(() => false), ["allBots", "grid", "copy", "signals"], "on paper everywhere; the catalogue always");
  const keeper = MENU.find((group) => group.id === "bots").items.find((item) => item.id === "keeper");
  assert.deepEqual([keeper.ready, keeper.shelf, keeper.href, keeper.gate], [true, "agents", "/bots/keeper", "keeper"]);
});

test("Futures are their own shelf's item and never another site's: drawn exactly while the shelf is on", () => {
  const trade = MENU.find((group) => group.id === "trade");
  const out = MENU.flatMap((group) => group.items.filter(isOuter));
  assert.deepEqual(out, [], "no item of the menu leads to another site");
  const futures = trade.items.find((item) => item.id === "futures");
  assert.deepEqual([isOuter(futures), futures.shelf, futures.href, futures.ready], [false, "futures", "/futures", true]);
  const shown = menuShown("live", DOORS_OPEN, "stand").flatMap((group) => group.items.map((item) => item.id));
  assert.equal(shown.includes("futures"), SHELVES.futures.ready, "the item stands exactly when its shelf does");
  /* An outside item is still drawn as one, should the menu ever carry one again. */
  const rail = read("terminal/shell/Rail.tsx");
  assert.match(rail, /href=\{item\.out\} target="_blank" rel="noopener noreferrer"/);
  const sheet = read("terminal/shell/SectionsSheet.tsx");
  assert.match(sheet, /href=\{item\.out\} target="_blank" rel="noopener noreferrer"/);
});

test("Predictions are their own shelf's item and never another site's: hidden until the shelf is built", () => {
  const predict = MENU.find((group) => group.id === "trade").items.find((item) => item.id === "predict");
  assert.deepEqual([isOuter(predict), predict.shelf, predict.href, predict.ready], [false, "predict", SHELVES.predict.path, SHELVES.predict.ready]);
  assert.equal(SHELVES.predict.path, "/predictions");
  assert.deepEqual(Object.keys(MENU_MODULE).filter((name) => /_(?:FUTURES|PREDICTIONS)$/.test(name)), [], "no link to another site's futures or predictions is left");
  for (const group of MENU) for (const item of group.items) if (isOuter(item)) assert.doesNotMatch(item.out, /predictions/, `${item.id} leads to no predictions elsewhere`);
  const shown = menuShown("live", DOORS_OPEN, "stand").flatMap((group) => group.items.map((item) => item.id));
  assert.equal(shown.includes("predict"), SHELVES.predict.ready, "the item stands exactly when its shelf does");
  // The kit's preview draws every ready item whatever its shelf: a built Predictions item comes back in its own place.
  const built = menuShown("preview", DOORS_OPEN, "stand", MENU.map((group) => ({ ...group, items: group.items.map((item) => (item.id === "predict" ? { ...item, ready: true } : item)) })));
  assert.deepEqual(built.find((group) => group.id === "trade").items.map((item) => item.id).slice(0, 5), ["swap", "spot", "stocks", "futures", "predict"], "turning it on brings the item back after Futures");
});

test("every item inside the terminal leads to a page that is", () => {
  for (const group of MENU) {
    for (const item of group.items) {
      if (isOuter(item) || !item.ready) continue;
      const path = item.href.split(/[?#]/)[0];
      const page = path === "/" ? "app/(terminal)/market/page.tsx" : path.startsWith("/coin/") ? "app/(terminal)/coin/[mint]/page.tsx" : `app/(terminal)${path}/page.tsx`;
      assert.ok(existsSync(join(REPO, page)), `${item.id}: ${page}`);
      // The bridge's page is the Swap shelf's where money moves between networks (the build's switch; open in the test).
      const shelves = { ...SHELVES, swap: { ...SHELVES.swap, also: ["/bridge"] } };
      assert.equal(shelfAt(path, shelves), item.shelf, `${item.id} stands in its shelf`);
      if (path === "/money") assert.ok(existsSync(join(REPO, "terminal/money/MoneyScreen.tsx")), "«Money» has its screen");
    }
  }
  const spot = MENU[0].items.find((item) => item.id === "spot");
  assert.equal(spot.href, `/coin/${SOL_MINT}`, "the Spot opens SOL's page");
});

test("the item a person is at: the closest address, a coin's page is the Spot, a tab without an item lights its screen", () => {
  const shown = menuShown("live", DOORS_OPEN, "stand");
  const at = (path, tail = "") => itemAt(path, tail, shown, true);
  assert.equal(at("/"), "market");
  assert.equal(at("/market"), "market");
  assert.equal(at("/", "?tab=saved"), "saved", "the Market's «Saved» is the Portfolio's item");
  assert.equal(at("/", "?tab=gainers"), "market");
  assert.equal(at(`/coin/${SOL_MINT}`), "spot");
  assert.equal(at("/coin/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"), "spot");
  assert.equal(at("/swap"), "swap");
  assert.equal(at("/stocks"), "stocks", "the Stocks shelf lights its own item");
  assert.equal(at("/bridge"), "swap", "the bridge is a tab of the Swap's form");
  assert.equal(at("/swap", "?tab=bridge"), "swap", "the old tab leads to the bridge's page itself");
  assert.equal(at("/swap", "?tab=limit"), "swap");
  assert.equal(at("/launch"), "launchNew");
  assert.equal(at("/launch", "?tab=mine"), "launchMine");
  assert.equal(at("/launch", "?tab=fresh"), "launchFresh", "the Launch's «New» lights its own item");
  assert.equal(at("/agent"), "analyst");
  assert.equal(at("/agent", "?ai=watch"), "watch");
  assert.equal(at("/agent", "#new"), "analyst");
  assert.equal(at("/bots"), "allBots", "the catalogue lights «All bots», not nothing");
  for (const bot of ["recurring", "grid", "ladder", "funding", "copy", "signals", "keeper", "autopilot"]) assert.equal(at(`/bots/${bot}`), bot, `the bot's own page lights its item`);
  assert.equal(at("/bots/nothing"), null, "an address that is no bot's lights nothing");
  assert.equal(at("/earn"), "pools");
  assert.equal(at("/earn", "?tab=staking"), "staking");
  assert.equal(at("/earn", "?tab=lending"), "lending");
  assert.equal(at("/earn", "?tab=mine"), "earnMine", "«My positions» lights its own item, never «Pools»");
  assert.equal(at("/pro"), "dlmmPro", "Meteora DLMM Pro's pools");
  assert.equal(at("/pool/JANXdizRntR7xoSbRDXEo2CCNDP9d5wzyCQCvv6Dxb6d"), "dlmmPro", "a pool whose kind is not read yet stays DLMM Pro's");
  const pool = (kind) => itemAt("/pool/5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6", "", shown, true, kind);
  assert.equal(pool("other"), "pools", "a DLMM or DAMM v2 pool lights «Pools», never DLMM Pro (QA 19.11, m16)");
  assert.equal(pool("pro"), "dlmmPro", "a DLMM Pro pool lights DLMM Pro");
  assert.equal(at("/portfolio"), "overview");
  assert.equal(at("/portfolio", "?owner=x"), "overview");
  assert.equal(at("/portfolio", "#history"), "history");
  assert.equal(at("/portfolio", "#positions"), "positions");
  assert.equal(at("/money"), "send", "«Money» opens on «Send»");
  assert.equal(at("/money", "?tab=receive"), "receive");
  assert.equal(at("/money", "?tab=invoices"), "invoices");
  assert.equal(at("/money", "?tab=contacts"), "contacts", "«Contacts» lights its own item, open by default");
  assert.equal(at("/money", "?tab=payouts"), "send", "a tab without an item lights the section's first");
  const payouts = MENU.map((group) => ({ ...group, items: group.items.map((item) => (item.id === "payouts" ? { ...item, ready: true } : item)) }));
  const withPayouts = menuShown("live", DOORS_OPEN, "stand", payouts);
  assert.equal(itemAt("/money", "?tab=payouts", withPayouts, true), "payouts", "«Payouts» lights its own item, never «Send»");
  const noSend = menuShown("live", (gate) => gate !== "send", "stand");
  assert.equal(itemAt("/money", "", noSend, true), "receive", "without «Send» the section opens on «Receive»");
  assert.equal(at(REWARDS_PATH), "points", "«Rewards» opens on its points");
  assert.equal(at(LEAGUES_PATH), "leagues", "«Leagues» lights its own item in «Rewards»");
  assert.equal(at(LEAGUES_PATH, "?league=predictors"), "leagues");
  assert.equal(at(REWARDS_PATH, "?tab=invite"), "invite");
  assert.equal(at(REWARDS_PATH, "?tab=partners"), PARTNERS_OFFER !== null ? "partners" : "points", "a tab without an item lights its screen");
  assert.equal(at("/watch"), "overview", "the wallets a person watches stand in the Portfolio");
  assert.equal(at("/wallet/9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"), "overview", "a wallet's own page too");
  assert.equal(at("/watcher"), null);
  assert.equal(at("/city"), null);
  assert.equal(at(`${KIT_PATH}/earn`), "pools", "the kit page lights its shelf's first item");
  assert.equal(at(KIT_PATH), null);
});

test("on the kit page every item leads to its shelf's preview", () => {
  for (const group of menuShown("preview", DOORS_OPEN, "stand")) {
    for (const item of group.items) {
      if (isOuter(item)) assert.equal(itemHref(item, "preview"), item.out);
      else assert.equal(itemHref(item, "preview"), `${KIT_PATH}/${item.shelf}`);
    }
  }
});

test("every group and item has its name in both languages", () => {
  const names = [...MENU_GROUP_IDS, "market", ...MENU.flatMap((group) => group.items.map((item) => item.id))];
  for (const lang of LANGS) for (const name of names) assert.ok(typeof MENU_WORDS[lang][name] === "string" && MENU_WORDS[lang][name].trim(), `${lang}: ${name}`);
  assert.deepEqual(MENU_GROUP_IDS.map((id) => MENU_WORDS.uk[id]), ["Торгівля", "Запуск", "Боти", "Агенти", "Заробіток", "Портфель", "Гроші", "Винагороди"]);
  // An item that names a screen's tab says the tab's own word.
  for (const lang of LANGS) {
    assert.deepEqual(
      [MENU_WORDS[lang].launchNew, MENU_WORDS[lang].launchMine, MENU_WORDS[lang].launchFresh],
      [LAUNCH_SCREEN[lang].newCoin, LAUNCH_SCREEN[lang].mine, LAUNCH_SCREEN[lang].freshTab],
      `${lang}: the Launch's items are its tabs`,
    );
    assert.equal(MENU_WORDS[lang].allBots, BOTS[lang].all, `${lang}: «All bots» is the Bots' first tab`);
  }
});

test("the groups stand folded but the one the person is in; their own choice is kept and set on the root before the first paint", () => {
  const none = { open: [], shut: [] };
  assert.equal(groupOpen("trade", true, none), true, "the group of the place a person is in stands open");
  assert.equal(groupOpen("earn", false, none), false, "every other group stands folded");
  assert.deepEqual(parseChoice(null), none);
  assert.deepEqual(parseChoice("not json"), none);
  assert.deepEqual(parseChoice('["trade"]'), none, "the old list of folded groups is not this choice");
  assert.deepEqual(parseChoice('{"open":["money","x","trade","trade"],"shut":["trade","earn"]}'), { open: ["trade", "money"], shut: ["earn"] }, "known ids, once, in the menu's order, never both ways");
  // A press turns a group the other way; only what differs from the default is kept, and no other group moves.
  const opened = toggledChoice(none, "earn", false);
  assert.deepEqual(opened, { open: ["earn"], shut: [] });
  const two = toggledChoice(opened, "bots", false);
  assert.deepEqual(two, { open: ["bots", "earn"], shut: [] }, "two groups open: the first stays open");
  assert.deepEqual(toggledChoice(two, "earn", false), { open: ["bots"], shut: [] });
  const shutHere = toggledChoice(none, "trade", true);
  assert.deepEqual(shutHere, { open: [], shut: ["trade"] });
  assert.equal(groupOpen("trade", true, shutHere), false, "the person folded the group they are in: it stays folded");
  assert.deepEqual(toggledChoice(shutHere, "trade", true), none);
  assert.match(MENU_BOOT_SCRIPT, /^try\{/);
  assert.ok(MENU_BOOT_SCRIPT.includes(MENU_KEY) && MENU_BOOT_SCRIPT.includes(MENU_OPEN_ATTR) && MENU_BOOT_SCRIPT.includes(MENU_SHUT_ATTR));
  // The script runs as written: a kept choice sets the attributes; a broken one leaves the root alone.
  const root = (kept) => {
    const attrs = {};
    const fn = new Function("localStorage", "document", MENU_BOOT_SCRIPT);
    fn({ getItem: () => kept }, { documentElement: { setAttribute: (k, v) => (attrs[k] = v) } });
    return attrs;
  };
  assert.deepEqual(root('{"open":["earn","trade"],"shut":["bots","trade"]}'), { [MENU_OPEN_ATTR]: "trade earn", [MENU_SHUT_ATTR]: "bots" });
  assert.deepEqual(root("]"), {});
  assert.deepEqual(root(null), {});
  // Folded by default on the open rail; open where the person is or where they opened it; folded where they folded it.
  const css = read("terminal/shell/shell.module.css");
  const RAIL = ":global(html:not([data-rail='folded']))";
  assert.ok(css.includes(`${RAIL} .items {\n    grid-template-rows: 0fr;`), "folded by default");
  assert.ok(css.includes(`${RAIL} .group[data-lit] > .items,`), "open where the person is");
  for (const id of MENU_GROUP_IDS) {
    assert.ok(css.includes(`:global(html:not([data-rail='folded'])[data-menu-open~='${id}']) .group[data-group='${id}'] > .items`), id);
    assert.ok(css.includes(`:global(html:not([data-rail='folded'])[data-menu-shut~='${id}']) .group[data-group='${id}'][data-lit] > .items`), id);
  }
  const shell = read("terminal/shell/TerminalShell.tsx");
  assert.match(shell, /RAIL_BOOT_SCRIPT \+ MENU_BOOT_SCRIPT/);
  // The rail hides to the side with the arrow at its edge, by the mark — not a row at its foot.
  const rail = read("terminal/shell/Rail.tsx");
  assert.ok(rail.indexOf('data-terminal="rail-fold"') < rail.indexOf('data-terminal="menu"'), "the arrow stands above the menu");
  assert.match(css, /\.railFold \{\s*position: absolute;\s*top: 31px;\s*right: -13px;/);
});

test("beside «Bots»: the traders, the autopilot and the pools kept that work now — from the engine's one answer", () => {
  const mandate = (status, pilot = false) => ({ status, pilot });
  assert.equal(botsWorking(null), 0);
  assert.equal(botsWorking({ read: false, mandates: [mandate("working")], pilot: null, cares: [] }), 0, "an answer not read counts nothing");
  assert.equal(
    botsWorking({
      read: true,
      mandates: [mandate("working"), mandate("paused"), mandate("working", true), mandate("stopped")],
      pilot: { status: "working", policy: "x" },
      cares: [{ key: "a", pool: "p", status: "working" }, { key: "b", pool: "q", status: "stopped" }],
    }),
    3,
  );
  const source = read("terminal/shell/bots-count.ts");
  assert.match(source, /useEffect\(\(\) => \{\n\s+if \(owner && MANDATE_NET\) void syncAgents\(owner\);\n\s+\}, \[owner\]\);/, "asked once a wallet, never once a render");
});

test("a shelf's other own addresses: the city's old redirect gives way to them too", () => {
  const shelvesWithBridge = { ...SHELVES, swap: { ...SHELVES.swap, also: ["/bridge"] } };
  const shelvesWithoutBridge = { ...SHELVES, swap: { ...SHELVES.swap, also: [] } };
  assert.equal(shelfAt("/bridge", shelvesWithBridge), "swap");
  assert.deepEqual(ownAddresses("swap", shelvesWithBridge), ["/swap", "/bridge"]);
  assert.equal(shelfAt("/bridge", shelvesWithoutBridge), null, "where money does not move between networks, the old /bridge leads where it did");
  assert.equal(BRIDGE_HREF, "/bridge", "«Bridge» keeps its address: the Swap screen on its «Bridge» tab");
  assert.equal(terminalDestination("/?open=money&tab=bridge", "open", READY_SWAP, true), "/bridge", "the city's old bridge addresses lead to the bridge's page");
  assert.equal(terminalDestination("/?open=money&tab=bridge", "open", READY_SWAP, false), "/swap", "…and to the Swap where the bridge is shut");
});

test("the address's parts: read and written back, the fragment kept", () => {
  assert.equal(partOf("?tab=mine#x", "tab"), "mine");
  assert.equal(partOf("#x", "tab"), null);
  assert.equal(partOf("", "act"), null);
  assert.equal(withPart("https://ryntra.io/earn?tab=pools#a", "tab", "staking"), "https://ryntra.io/earn?tab=staking#a");
  assert.equal(withPart("https://ryntra.io/earn?tab=pools", "tab", null), "https://ryntra.io/earn");
});

/* The city is hidden. No menu of the terminal — the rail, the header's menus, the
   phone's sheet — leads into it, and the frame's words have no «City». */
test("no way into the city stands in the terminal's frame", () => {
  const frame = readdirSync(join(REPO, "terminal/shell")).filter((file) => file.endsWith(".tsx"));
  assert.ok(frame.includes("Rail.tsx") && frame.includes("TopNav.tsx") && frame.includes("SectionsSheet.tsx"));
  for (const file of frame) {
    const source = read(join("terminal/shell", file));
    assert.doesNotMatch(source, /CITY_PATH|cityHome|['"`]\/city(?:[?'"`])|name="city"|\bw\.city\b/, `${file} leads into the city`);
  }
  const words = read("terminal/shell/words.ts");
  assert.doesNotMatch(words, /\bcity: '/, "the frame's words have no «City»");
});

test("the screens read their tab or panel from the address the menu leads to", () => {
  const earn = read("terminal/earn/EarnScreen.tsx");
  assert.match(earn, /useTabInAddress\(tab, setTab, EARN_TABS, 'pools'\)/);
  assert.match(earn, /const onPro = pathname === PRO_PATH;/, "DLMM Pro's tab is its own address, /pro");
  assert.match(read("terminal/launch/LaunchScreen.tsx"), /useTabInAddress\(tab, setTab, TABS, 'new'\)/);
  const portfolio = read("terminal/portfolio/PortfolioScreen.tsx");
  assert.match(portfolio, /useMoneyForward\(act, sends\)/, "the old «Send» and «Receive» panels lead on to «Money»");
  assert.match(read("terminal/money/MoneyScreen.tsx"), /useTabInAddress\(tab, setTab, tabs, first\)/);
  assert.match(portfolio, /id="history"/);
  assert.match(read("terminal/portfolio/Groups.tsx"), /id="positions"/);
});

test("desktop & tablet navigation mounts TopNav in Header with 2-column mega-panels and removes desktop Rail (decision 05.12)", () => {
  const header = read("terminal/shell/Header.tsx");
  const shell = read("terminal/shell/TerminalShell.tsx");
  const topNav = read("terminal/shell/TopNav.tsx");
  assert.match(header, /<TopNav \/>/, "TopNav mounted in Header");
  assert.doesNotMatch(shell, /<Rail\b/, "desktop Rail removed from TerminalShell");
  assert.match(topNav, /data-terminal="menu"/);
  assert.match(topNav, /href=\{item\.out\}\s+target="_blank"\s+rel="noopener noreferrer"/, "outside items keep target=_blank");
});
