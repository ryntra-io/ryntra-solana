import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  MODE_KEY,
  OLD_KEYS,
  PRIVATE_ATTR,
  PRIVATE_BOOT_SCRIPT,
  PRIVATE_PATHS,
  carriedMode,
  modeIn,
  modeShown,
  privatePath,
  readMode,
  settle,
  startMode,
  turned,
  writeMode,
} from "./private-mode.ts";
import { PRIVATE_KIT, PRIVATE_KIT_STAND } from "./words.ts";

/* One switch «Private» for the whole terminal: one remembered mode;
   a screen without a private path stays open with one quiet mark. */

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** The browser's storage as a map, with what it was asked. */
function storage(seed = {}) {
  const kept = new Map(Object.entries(seed));
  const writes = [];
  return {
    kept,
    writes,
    getItem: (key) => (kept.has(key) ? kept.get(key) : null),
    setItem: (key, value) => {
      writes.push(["set", key, value]);
      kept.set(key, String(value));
    },
    removeItem: (key) => {
      writes.push(["remove", key]);
      kept.delete(key);
    },
  };
}

test("one mode, kept as its name; anything else is nothing kept, never an error", () => {
  assert.equal(readMode(writeMode("private")), "private");
  assert.equal(readMode(writeMode("open")), "open");
  for (const broken of [null, undefined, "", "Private", "anonymous", "{", '{"ever":true}', "1"]) assert.equal(readMode(broken), null, String(broken));
  assert.ok(MODE_KEY.startsWith("ryntra.") && MODE_KEY !== OLD_KEYS.screens, "a key of its own, not the old shape's");
  assert.equal(turned("open"), "private");
  assert.equal(turned("private"), "open");
});

test("a person who ever turned private on starts private; one who never did starts public", () => {
  assert.equal(carriedMode(null, null), "open", "nothing kept: public");
  assert.equal(carriedMode(JSON.stringify({ ever: true, by: {} }), null), "private");
  assert.equal(carriedMode(JSON.stringify({ ever: true, by: { swap: "open", send: "open" } }), null), "private", "ever on, though every screen was turned back");
  assert.equal(carriedMode(JSON.stringify({ ever: false, by: { invoices: "private" } }), null), "private", "a screen kept private");
  assert.equal(carriedMode(JSON.stringify({ ever: false, by: { swap: "open" } }), null), "open", "only public was ever chosen");
  assert.equal(carriedMode(null, "private"), "private", "«Invoices»' own choice before the shared memory");
  assert.equal(carriedMode(null, "open"), "open");
  for (const broken of ["{", "null", "[]", "42", '"private"', JSON.stringify({ ever: "yes", by: ["private"] })]) assert.equal(carriedMode(broken, null), "open", broken);
});

test("the one memory, once kept, rules over the old ones", () => {
  const old = JSON.stringify({ ever: true, by: {} });
  assert.equal(startMode("open", old, "private"), "open", "turned off after the move: stays off");
  assert.equal(startMode("private", null, null), "private");
  assert.equal(startMode(null, old, null), "private", "not kept yet: the old memory carries");
  assert.equal(startMode("garbage", null, null), "open");
});

test("the move happens once: the old memories become the one mode and are forgotten", () => {
  const store = storage({ [OLD_KEYS.screens]: JSON.stringify({ ever: true, by: { swap: "open" } }), [OLD_KEYS.invoices]: "open" });
  assert.equal(modeIn(store), "private", "read before the move: the same answer");
  assert.equal(store.writes.length, 0, "reading writes nothing");
  settle(store);
  assert.equal(store.getItem(MODE_KEY), "private");
  assert.equal(store.getItem(OLD_KEYS.screens), null);
  assert.equal(store.getItem(OLD_KEYS.invoices), null);
  assert.equal(modeIn(store), "private");
  const writes = store.writes.length;
  settle(store);
  assert.equal(store.writes.length, writes, "a second time changes nothing");

  const fresh = storage();
  settle(fresh);
  assert.equal(fresh.writes.length, 0, "nothing kept anywhere: nothing written");
  assert.equal(modeIn(fresh), "open");

  const moved = storage({ [MODE_KEY]: "open", [OLD_KEYS.screens]: JSON.stringify({ ever: true, by: {} }) });
  settle(moved);
  assert.equal(moved.getItem(MODE_KEY), "open", "the one memory already kept is never overwritten");
  assert.equal(moved.getItem(OLD_KEYS.screens), null, "the old one is only forgotten");
});

test("the root's mark is set before the first paint only for a kept «private», and never throws", () => {
  const run = (kept, throws = false) => {
    const attrs = new Map();
    const localStorage = {
      getItem: (key) => {
        if (throws) throw new Error("blocked");
        return kept[key] ?? null;
      },
    };
    const document = { documentElement: { setAttribute: (name, value) => attrs.set(name, value) } };
    new Function("localStorage", "document", PRIVATE_BOOT_SCRIPT)(localStorage, document);
    return attrs;
  };
  assert.ok(PRIVATE_BOOT_SCRIPT.startsWith("try{") && PRIVATE_BOOT_SCRIPT.includes(MODE_KEY));
  assert.equal(run({ [MODE_KEY]: "private" }).has(PRIVATE_ATTR), true);
  assert.equal(run({ [MODE_KEY]: "open" }).has(PRIVATE_ATTR), false);
  assert.equal(run({}).has(PRIVATE_ATTR), false);
  assert.equal(run({}, true).size, 0, "a blocked storage leaves the page public");
  // Before the one memory is kept, the old ones light the first paint exactly as `carriedMode` decides.
  const olds = [
    { [OLD_KEYS.screens]: JSON.stringify({ ever: true, by: {} }) },
    { [OLD_KEYS.screens]: JSON.stringify({ ever: true, by: { swap: "open" } }) },
    { [OLD_KEYS.screens]: JSON.stringify({ ever: false, by: { invoices: "private" } }) },
    { [OLD_KEYS.screens]: JSON.stringify({ ever: false, by: { swap: "open" } }) },
    { [OLD_KEYS.invoices]: "private" },
    { [OLD_KEYS.invoices]: "open" },
    { [OLD_KEYS.screens]: "{" },
  ];
  for (const kept of olds) {
    const carried = carriedMode(kept[OLD_KEYS.screens] ?? null, kept[OLD_KEYS.invoices] ?? null);
    assert.equal(run(kept).has(PRIVATE_ATTR), carried === "private", JSON.stringify(kept));
  }
  assert.equal(run({ [MODE_KEY]: "open", [OLD_KEYS.screens]: JSON.stringify({ ever: true, by: {} }) }).has(PRIVATE_ATTR), false, "the one memory rules");
});

test("the screens with a private path, and every other one public under the mode", () => {
  for (const path of ["/swap", "/portfolio", "/private/pay", "/private/claim", "/swap/x"]) assert.equal(privatePath(path), true, path);
  for (const path of ["/market", "/earn", "/agents", "/bots/dca", "/launch", "/bridge", "/money", "/rewards", "/swapper", "/", "", null, undefined])
    assert.equal(privatePath(path), false, String(path));
  assert.deepEqual([...PRIVATE_PATHS], ["/swap", "/portfolio", "/private"]);
  assert.equal(modeShown(false, "private", true), "hidden", "no private mode in the build: no switch");
  assert.equal(modeShown(true, "open", false), "open");
  assert.equal(modeShown(true, "private", true), "private");
  assert.equal(modeShown(true, "private", false), "open-here", "on, over a screen without a private path");
});

test("the one switch lives in the header; no screen keeps a switch or a memory of its own", () => {
  const toggle = read("./PrivacyToggle.tsx");
  assert.match(toggle, /export function privateModeOpen\(\): boolean \{\n  return privateNetwork\(\) !== null;/);
  assert.match(toggle, /return \[privateModeOpen\(\) \? mode : 'open', keep\] as const;/, "without the flag every screen is public");
  assert.match(toggle, /export function usePrivateMode\(\): readonly/, "one mode: no screen's name");
  assert.match(toggle, /role="switch" aria-checked=\{on\} className=\{p\.shield\}/, "its name is its visible word");
  assert.match(toggle, /<span role="status" className=\{told \? /, "a live region that stays mounted");
  assert.match(read("./PrivacyBand.tsx"), /if \(!privateModeOpen\(\)\) return null;/);

  const header = read("../shell/Header.tsx");
  assert.match(header, /<Events \/>\n      <HeaderPrivate \/>\n      <WalletButton \/>/, "top right, before the wallet");
  const live = read("../shell/PrivateMode.tsx");
  assert.match(live, /if \(shown === 'hidden' \|\| pathname\.startsWith\('\/private\/'\)\) return null;/, "only while private funds are open; none over the private pages behind links");
  assert.match(live, /privatePath\(pathname\) \|\| part/);
  const shell = read("../shell/TerminalShell.tsx");
  assert.match(shell, /privateModeOpen\(\) \? PRIVATE_BOOT_SCRIPT : ''/, "lit from the first paint, only where the build has the mode");
  assert.match(shell, /usePrivateRoot\(\);/);

  for (const screen of ["../swap/SwapScreen.tsx", "../swap/SwapTicket.tsx", "../stocks/private/PrivateStockBuy.tsx", "../stocks/private/PrivateIncome.tsx", "../money/MoneyScreen.tsx", "../money/private/Mode.tsx"]) {
    const code = read(screen);
    assert.doesNotMatch(code, /PrivacyToggle|ModeSwitch|usePrivateMode\(['"`A-Z]/, `${screen}: reads the one mode`);
  }
  assert.doesNotMatch(read("./Page.tsx"), /mode\?: ReactNode/, "a page's head has no mode of its own");
  // «Send» and «Receive» have a private path too.
  assert.match(read("../money/MoneyScreen.tsx"), /usePrivateHere\(mode\.shown && \(tab === 'invoices' \|\| tab === 'payouts' \|\| tab === 'send' \|\| tab === 'receive'\)\);/);
  assert.match(read("../stocks/private/PrivateStockBuy.tsx"), /usePrivateHere\(!shown\);/);
  assert.match(read("../stocks/private/PrivateIncome.tsx"), /usePrivateHere\(!shown\);/);
});

test("the accent is light and edges, never a banner; the words say «private», never «anonymous»", () => {
  const css = read("../shell/shell.module.css");
  assert.match(css, /:global\(html\[data-private\]\) \.app::before \{\n  opacity: 1;\n\}/);
  assert.match(css, /\.app::before \{[^}]*height: 2px;[^}]*pointer-events: none;/s, "a thin line of light that takes no tap");
  const kit = read("./private.module.css");
  assert.match(kit, /:global\(html\[data-private\]\) \.capsule\[data-live\]/, "the header's capsule is lit by the root's mark");
  assert.match(kit, /\.capsule \{[^}]*height: 44px;/s, "a finger's target");
  const phone = kit.slice(kit.indexOf("@media (max-width: 767px) {\n  .here,"));
  assert.match(phone, /^@media \(max-width: 767px\) \{\n  \.here,\n  \.capsuleRule,\n  \.capsuleInfo \{\n    display: none;/, "a phone's header: the shield alone");
  assert.match(phone, /\.hereBadge \{\n    position: absolute;/, "«Public here» rides on the shield, no width of its own");
  for (const dict of [PRIVATE_KIT, PRIVATE_KIT_STAND]) {
    for (const half of [dict.en, dict.uk]) {
      for (const said of Object.values(half).map((value) => (typeof value === "string" ? value : value(1)))) assert.doesNotMatch(said, /anonym|анонім|untrace|невідстеж|\bfirst\b|перш/i, said);
    }
  }
  // The «i» promises no more than the ring gives: money in and out is seen, so a balance nobody sent to
  // privately is counted by anyone — the line says so, and says «can't be counted» only once a private transfer came or went.
  assert.equal(PRIVATE_KIT.uk.hides, "У переказі сховано монету й суму. Вхід і вихід видно — баланс можна порахувати.");
  assert.equal(PRIVATE_KIT.en.hides, "A transfer hides its coin and amount. Money in and out is seen, so your balance can be counted.");
  assert.equal(PRIVATE_KIT.uk.hidesMore, "У переказі сховано монету й суму — із самого входу й виходу баланс уже не скласти. Їх видно.");
  assert.equal(PRIVATE_KIT.en.hidesMore, "A transfer hides its coin and amount — money in and out alone no longer adds up to your balance. Both are seen.");
  for (const half of [PRIVATE_KIT.en, PRIVATE_KIT.uk]) for (const line of [half.hides, half.hidesMore]) assert.doesNotMatch(line, /balance (is )?hidden|баланс сховано/i, line);
  const toggle = read("./PrivacyToggle.tsx");
  assert.match(toggle, /\(balance \?\? now\) === 'blurred' \? w\.hidesMore : w\.hides/, "the line follows the person's own state; the safe side is «counted»");
  assert.match(read("../../app/(terminal)/terminal/kit/private/page.tsx"), /if \(!kitOpen\(\) \|\| !privateNetwork\(\)\) notFound\(\);/, "the stand needs both switches");
});
