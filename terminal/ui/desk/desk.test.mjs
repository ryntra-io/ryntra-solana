import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  CHART_MIN_H,
  CHART_MIN_W,
  DESK_EMPTY,
  DESK_FOLDED_COL,
  DESK_FOLDED_ROW,
  DESK_GUTTER,
  DESK_HANDLE,
  DESK_LIMITS,
  DESK_STEP,
  DESK_STEP_FAST,
  LEGACY_COIN_DESK_KEY,
  TRADING_FOLDABLE,
  deskAtPointer,
  deskBound,
  deskByKey,
  deskClamp,
  deskDefault,
  deskGrid,
  deskKey,
  deskMax,
  deskResetVar,
  deskVar,
  isDeskCustom,
  readDeskMemory,
} from "./rules.ts";
import {
  DESK_BOOT_SCRIPT,
  clearDeskStoreForTest,
  getDeskMemory,
  hydrateDesk,
  resetDesk,
  setDeskFolded,
  setDeskMeasure,
} from "./store.ts";
import { DESK_UI } from "./words.ts";
import { useDesk as useCoinDeskCompat } from "../../coin/desk-store.ts";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

/** Minimal in-memory DOM + localStorage harness for testing store persistence and boot script pre-paint behavior. */
function makeEnv(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const props = new Map();
  const localStorage = {
    get length() {
      return store.size;
    },
    key: (index) => [...store.keys()][index] ?? null,
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => void store.set(key, String(value)),
    removeItem: (key) => void store.delete(key),
  };
  const style = {
    setProperty: (name, value) => void props.set(name, String(value)),
    removeProperty: (name) => void props.delete(name),
    getPropertyValue: (name) => props.get(name) ?? "",
  };
  const document = { documentElement: { style } };
  const window = { localStorage };
  return { store, props, localStorage, document, window };
}

function withEnv(env, fn) {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevStorage = globalThis.localStorage;
  globalThis.window = env.window;
  globalThis.document = env.document;
  globalThis.localStorage = env.localStorage;
  clearDeskStoreForTest();
  try {
    return fn();
  } finally {
    clearDeskStoreForTest();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevStorage;
  }
}

test("per-screen keys, variable names, and screen-level bounds work cleanly", () => {
  assert.equal(deskKey("coin"), "ryntra.desk.coin.v1");
  assert.equal(deskKey("predict-market"), "ryntra.desk.predict-market.v1");
  assert.equal(deskKey("predict-call"), "ryntra.desk.predict-call.v1");
  assert.equal(deskVar("predict-market", "ticket"), "--desk-predict-market-ticket");
  assert.equal(deskVar("predict-market", "ticket", "fold"), "--desk-predict-market-ticket-fold");
  assert.equal(DESK_HANDLE, 4);

  assert.deepEqual(deskBound("ticket"), DESK_LIMITS.ticket);
  assert.deepEqual(deskBound("ticket", { ticket: { min: 300, max: 520 } }), { min: 300, max: 520 });
  assert.deepEqual(deskBound("ticket", { ticket: { min: -5, max: 50 } }), { min: DESK_LIMITS.ticket.min, max: DESK_LIMITS.ticket.max });
});

test("split desk rules respect custom defaults, 2-column gutter math, and screen limits", () => {
  const spec = { limits: { ticket: { min: 300, max: 560 } }, mainMinW: 420, gutter: 12, hasTape: false, defaultTicket: 380, defaultBottom: null };
  assert.equal(deskDefault("ticket", 1320, 900, spec), 380);
  assert.equal(deskMax("ticket", 1320, 0, 0, spec), 560);
  // Narrow 840 px container: leaves at least 420 px for main + 12 px gutter => 408 px max.
  assert.equal(deskMax("ticket", 840, 0, 0, spec), 840 - 420 - 12);
  assert.equal(deskClamp("ticket", 500, 840, 0, 0, spec), 408);
  assert.equal(deskClamp("ticket", 100, 1320, 0, 0, spec), 300);
  assert.equal(deskClamp("ticket", null, 1320, 0, 0, spec), 380);
  assert.equal(deskAtPointer("ticket", 900, 1320, 12), 414);
  const grid = deskGrid(DESK_EMPTY, 1320, 900, spec);
  assert.equal(grid.wide, false);
  assert.equal(grid.tape, 0);
  assert.equal(grid.ticket, 380);
});

test("keyboard resize moves by standard or fast step, respects axis, clamps to bounds, and handles Home/End", () => {
  assert.equal(deskByKey("ArrowLeft", 380, 300, 560), 380 + DESK_STEP);
  assert.equal(deskByKey("ArrowRight", 380, 300, 560), 380 - DESK_STEP);
  assert.equal(deskByKey("ArrowLeft", 380, 300, 560, true), 380 + DESK_STEP_FAST);
  assert.equal(deskByKey("ArrowRight", 310, 300, 560, true), 300);
  assert.equal(deskByKey("ArrowUp", 200, 132, 640), 200 + DESK_STEP);
  assert.equal(deskByKey("ArrowDown", 200, 132, 640), 200 - DESK_STEP);
  assert.equal(deskByKey("Home", 380, 300, 560), 300);
  assert.equal(deskByKey("End", 380, 300, 560), 560);
  assert.equal(deskByKey("Enter", 380, 300, 560), null);
  // Axis-scoped separators ignore orthogonal arrows so page scroll is never hijacked.
  assert.equal(deskByKey("ArrowUp", 380, 300, 560, false, "x"), null);
  assert.equal(deskByKey("ArrowDown", 380, 300, 560, false, "x"), null);
  assert.equal(deskByKey("ArrowLeft", 380, 300, 560, false, "x"), 380 + DESK_STEP);
  assert.equal(deskByKey("ArrowLeft", 200, 100, 720, false, "y"), null);
  assert.equal(deskByKey("ArrowRight", 200, 100, 720, false, "y"), null);
  assert.equal(deskByKey("ArrowUp", 200, 100, 720, false, "y"), 200 + DESK_STEP);
});

test("storage parsing rejects corrupt JSON, wrong types, out-of-range values, and non-foldable parts", () => {
  assert.deepEqual(readDeskMemory(null), DESK_EMPTY);
  assert.deepEqual(readDeskMemory("{broken"), DESK_EMPTY);
  assert.deepEqual(readDeskMemory("42"), DESK_EMPTY);
  assert.deepEqual(
    readDeskMemory(
      JSON.stringify({ tape: 290, ticket: 9999, bottom: Number.NaN, folded: { tape: "yes", ticket: true, bottom: 1 } }),
    ),
    { tape: 290, ticket: null, bottom: null, folded: { tape: false, ticket: true, bottom: false } },
  );
  // Screen-specific lower ticket bound (300 px) accepted when passed.
  assert.equal(readDeskMemory(JSON.stringify({ ticket: 305 }), { ticket: { min: 300, max: 560 } }).ticket, 305);
  assert.equal(readDeskMemory(JSON.stringify({ ticket: 305 })).ticket, null);
  // Trading desk refuses to fold its right ticket even if crafted in localStorage.
  const trading = readDeskMemory(JSON.stringify({ folded: { tape: true, ticket: true, bottom: true } }), undefined, TRADING_FOLDABLE);
  assert.deepEqual(trading.folded, { tape: true, ticket: false, bottom: true });
  const grid = deskGrid({ ...DESK_EMPTY, folded: { tape: false, ticket: true, bottom: false } }, 1440, 800, { foldable: TRADING_FOLDABLE });
  assert.ok(grid.ticket >= DESK_LIMITS.ticket.min, "non-foldable ticket never collapses to a narrow strip");
  // Narrow non-wide trading desk subtracts only 1 gutter when computing max ticket width.
  const narrowGrid = deskGrid({ ...DESK_EMPTY, ticket: 560 }, 800, 800);
  assert.equal(narrowGrid.wide, false);
  assert.equal(narrowGrid.ticket, 800 - CHART_MIN_W - DESK_GUTTER);
});

test("multi-screen store isolates per-screen keys, migrates legacy coin key, and resets cleanly", () => {
  const env = makeEnv({
    [LEGACY_COIN_DESK_KEY]: JSON.stringify({ tape: 288, ticket: 410, bottom: null, folded: { tape: false, ticket: false, bottom: true } }),
  });

  withEnv(env, () => {
    // Coin screen falls back once to legacy key; other screens stay independent at default.
    hydrateDesk("coin", { fallbackKey: LEGACY_COIN_DESK_KEY });
    hydrateDesk("predict-market", { limits: { ticket: { min: 300, max: 560 } } });
    hydrateDesk("predict-call", { limits: { ticket: { min: 300, max: 560 } } });

    assert.equal(getDeskMemory("coin").tape, 288);
    assert.equal(getDeskMemory("coin").folded.bottom, true);
    assert.deepEqual(getDeskMemory("predict-market"), DESK_EMPTY);
    assert.deepEqual(getDeskMemory("predict-call"), DESK_EMPTY);
    assert.equal(isDeskCustom(getDeskMemory("predict-market")), false);

    // Resizing predict-market does not affect predict-call or coin.
    setDeskMeasure("predict-market", "ticket", 460);
    setDeskFolded("predict-market", "bottom", true);
    assert.equal(getDeskMemory("predict-market").ticket, 460);
    assert.equal(getDeskMemory("predict-market").folded.bottom, true);
    assert.equal(isDeskCustom(getDeskMemory("predict-market")), true);
    assert.equal(getDeskMemory("predict-call").ticket, null);
    assert.equal(env.props.get("--desk-predict-market-ticket"), "460px");
    assert.equal(env.props.get("--desk-predict-market-bottom-fold"), `${DESK_FOLDED_ROW}px`);
    assert.equal(env.props.get("--desk-predict-market-bottom-auto"), "auto");
    assert.equal(env.props.get("--desk-predict-market-bottom-body"), "none");
    assert.equal(env.props.get(deskResetVar("predict-market")), "flex");
    assert.ok(env.store.has("ryntra.desk.predict-market.v1"));
    assert.equal(env.store.has("ryntra.desk.predict-call.v1"), false);

    // Trading desk blocks attempts to fold non-foldable ticket.
    hydrateDesk("futures", { foldable: TRADING_FOLDABLE });
    setDeskFolded("futures", "ticket", true);
    assert.equal(getDeskMemory("futures").folded.ticket, false);

    // Calling setDeskMeasure before explicit hydrateDesk preserves other saved fields (including split-desk bounds) instead of clobbering storage.
    env.store.set("ryntra.desk.pool.v1", JSON.stringify({ tape: 270, ticket: 305, bottom: 112, folded: { tape: false, ticket: false, bottom: true } }));
    setDeskMeasure("pool", "ticket", 430);
    assert.equal(getDeskMemory("pool").tape, 270);
    assert.equal(getDeskMemory("pool").ticket, 430);
    assert.equal(getDeskMemory("pool").bottom, 112);
    assert.equal(getDeskMemory("pool").folded.bottom, true);

    // Compat coin desk snapshot keeps referential identity across unchanged reads.
    const snapA = useCoinDeskCompat.getState();
    const snapB = useCoinDeskCompat.getState();
    assert.equal(snapA, snapB);

    // Reset layout restores default, deletes storage entry, and removes all root CSS custom properties.
    resetDesk("predict-market");
    assert.deepEqual(getDeskMemory("predict-market"), DESK_EMPTY);
    assert.equal(isDeskCustom(getDeskMemory("predict-market")), false);
    assert.equal(env.store.has("ryntra.desk.predict-market.v1"), false);
    assert.equal(env.props.has("--desk-predict-market-ticket"), false);
    assert.equal(env.props.has("--desk-predict-market-bottom-fold"), false);
    assert.equal(env.props.has("--desk-predict-market-bottom-auto"), false);
    assert.equal(env.props.has("--desk-predict-market-bottom-body"), false);
    assert.equal(env.props.has(deskResetVar("predict-market")), false);

    // Resetting coin also removes the legacy key so reload does not resurrect old sizes.
    resetDesk("coin");
    assert.equal(env.store.has(LEGACY_COIN_DESK_KEY), false);
    assert.equal(env.store.has("ryntra.desk.coin.v1"), false);
  });
});

test("DESK_BOOT_SCRIPT runs inside an IIFE with zero global leaks and applies validated CSS custom properties pre-paint", () => {
  assert.match(DESK_BOOT_SCRIPT, /^\(function\(\)\{[\s\S]*\}\)\(\);$/);
  const env = makeEnv({
    "ryntra.desk.predict-market.v1": JSON.stringify({ tape: null, ticket: 472, bottom: 260, folded: { tape: false, ticket: false, bottom: true } }),
    "ryntra.desk.predict-call.v1": JSON.stringify({ tape: null, ticket: 420, bottom: null, folded: { tape: false, ticket: true, bottom: false } }),
    "ryntra.desk.bad_key!.v1": JSON.stringify({ ticket: 400 }),
    "ryntra.desk.corrupt.v1": "{not json",
    "ryntra.desk.huge.v1": JSON.stringify({ ticket: 999999, bottom: -50 }),
    "ryntra.desk.futures.v1": JSON.stringify({ tape: null, ticket: null, bottom: null, folded: { tape: false, ticket: true, bottom: false } }),
    [LEGACY_COIN_DESK_KEY]: JSON.stringify({ tape: 310, ticket: 390, bottom: 240, folded: { tape: true, ticket: false, bottom: false } }),
  });

  withEnv(env, () => {
    const runBoot = new Function("document", "localStorage", DESK_BOOT_SCRIPT);
    runBoot(env.document, env.localStorage);

    assert.equal(env.props.get("--desk-predict-market-ticket"), "472px");
    assert.equal(env.props.get("--desk-predict-market-bottom"), "260px");
    assert.equal(env.props.get("--desk-predict-market-bottom-auto"), "auto");
    assert.equal(env.props.get("--desk-predict-market-bottom-body"), "none");
    assert.equal(env.props.get(deskResetVar("predict-market")), "flex");
    assert.equal(env.props.has("--desk-predict-market-ticket-fold"), false);

    assert.equal(env.props.get("--desk-predict-call-ticket"), "420px");
    assert.equal(env.props.get("--desk-predict-call-ticket-fold"), `${DESK_FOLDED_COL}px`);
    assert.equal(env.props.get("--desk-predict-call-ticket-body"), "none");
    assert.equal(env.props.get("--desk-predict-call-ticket-strip"), "flex");
    assert.equal(env.props.get("--desk-predict-call-ticket-handle"), "none");
    assert.equal(env.props.get(deskResetVar("predict-call")), "flex");

    // Legacy coin fallback applies when ryntra.desk.coin.v1 is absent.
    assert.equal(env.props.get("--desk-coin-tape"), "310px");
    assert.equal(env.props.get("--desk-coin-ticket"), "390px");
    assert.equal(env.props.get("--desk-coin-tape-fold"), `${DESK_FOLDED_COL}px`);
    assert.equal(env.props.get(deskResetVar("coin")), "flex");

    // Tampered trading-desk folded.ticket produces no fold or reset CSS custom property pre-paint.
    assert.equal(env.props.has("--desk-futures-ticket-fold"), false);
    assert.equal(env.props.has(deskResetVar("futures")), false);

    // Invalid screen IDs, corrupt JSON, and out-of-range sizes produce no CSS properties (including reset).
    assert.equal(env.props.has("--desk-bad_key!-ticket"), false);
    assert.equal(env.props.has("--desk-corrupt-ticket"), false);
    assert.equal(env.props.has("--desk-huge-ticket"), false);
    assert.equal(env.props.has("--desk-huge-bottom"), false);
    assert.equal(env.props.has(deskResetVar("huge")), false);
  });
});

test("desk kit enforces 4 px grab zone, mobile stacking without resize handles, reset wording, and no dockview in package.json", () => {
  const css = read("./desk.module.css");
  assert.match(css, /\.handle\[data-part='ticket'\] \{[\s\S]*?width: 4px;/);
  assert.match(css, /\.handle\[data-part='bottom'\] \{[\s\S]*?height: 4px;/);
  assert.match(css, /@media \(max-width: 1023px\) \{[\s\S]*?\.splitDesk \.handle,[\s\S]*?display: none;/);
  // SplitDesk bottom panel does not clip popovers (`<Info>`) from its header.
  const splitBottomRule = /\.splitBottom \{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.doesNotMatch(splitBottomRule, /overflow:\s*hidden/);
  assert.equal(DESK_UI.uk.reset, "Повернути стандарт");
  assert.equal(DESK_UI.en.reset, "Reset layout");
  assert.equal(DESK_UI.uk.panel, "Панель");
  assert.equal(DESK_UI.en.panel, "Panel");

  // Direct dockview dependencies removed from root package.json.
  const pkg = JSON.parse(read("../../../package.json"));
  assert.equal("dockview" in (pkg.dependencies ?? {}), false);
  assert.equal("dockview-core" in (pkg.dependencies ?? {}), false);
  assert.equal("dockview-react" in (pkg.dependencies ?? {}), false);

  // Boot script wired into TerminalShell once before first paint.
  const shell = read("../../shell/TerminalShell.tsx");
  assert.match(shell, /DESK_BOOT_SCRIPT/);

  // Trading desk constants remain consistent.
  assert.equal(CHART_MIN_W, 420);
  assert.equal(CHART_MIN_H, 300);
  assert.equal(DESK_GUTTER, 8);
});
