import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { bookOf, parse } from "../../city/lib/command/parse.ts";
import { DOORS, run } from "../../city/lib/command/run.ts";
import { CITY_LAUNCH_SWITCH } from "../../city/lib/launch/gate.ts";
import { POOL_DEFAULT } from "../../city/lib/launch/pool.ts";
import { EVERY_GATE, askRows, gatesFor, targetOf } from "../shell/ask-route.ts";
import { engineGates } from "../shell/engine.ts";
import { SHELVES } from "../shell/shelves.ts";
import { crewOpen } from "../agents/read.ts";
import { launchDoors } from "./doors.ts";
import {
  LADDER,
  POOL_COST_ABOUT_LAMPORTS,
  POOL_SPLIT_BPS,
  ageOf,
  ageText,
  clockLeft,
  costOf,
  dayOf,
  fillOf,
  formatOf,
  freshLaunches,
  launchCommandOf,
  logoRows,
  lineShareBpsOf,
  measured,
  mineOf,
  freshMerge,
  freshOf,
  freshSkip,
  problemOf,
  pulseFresh,
  refusalOf,
  shareBpsOf,
  signaturesOf,
  sniperOf,
  solOf,
  showcase,
  showcased,
} from "./launch-view.ts";
import { logoOf } from "../market/depth-view.ts";
import { CREATOR_BET_HORIZONS, DEFAULT_CREATOR_HORIZON, DEFAULT_CREATOR_STAKE, collectSecondsFor, creatorBetBody, creatorBetLack, creatorBetOpen, deadlineAt } from "./creator-bet.ts";
import { stakeCoinOf } from "../predict/pari/model.ts";
import { rudeName } from "./rude.ts";
import { LAUNCH_SCREEN } from "./words.ts";

/* The Launch screen stands on the city's launch as it is: its presets, its two formats' own terms, its readers and its
   refusals. A sentence fills the form and never launches; the pool's way shows only where its door is open; every
   figure is the engine's. */

const w = LAUNCH_SCREEN.en;
const uk = LAUNCH_SCREEN.uk;

/** A preset as the engine serves it (`GET /api/v1/launch/presets`, mainnet, 16.11.2026). */
const PROTECTED = {
  id: "protected",
  sniperFee: { startBps: 5000, endBps: 100, seconds: 600 },
  graduationMarketCapUsd: 75000,
  pair: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", decimals: 6 },
  terms: {
    curveSplit: { creatorBps: 3200, ryntraBps: 4800, meteoraBps: 2000 },
    curveSplitThroughRyntra: { creatorBps: 3200, ryntraBps: 5200, meteoraBps: 1600 },
  },
};

/* ------------------------------------------------------------------ the two ways */

test("the pool's way is chosen only while its door is open; the curve is every deployment's", () => {
  assert.equal(formatOf(null, false), "curve");
  assert.equal(formatOf(null, true), "curve");
  assert.equal(formatOf(POOL_DEFAULT, false), "curve", "a choice left from before never opens a shut door");
  assert.equal(formatOf(POOL_DEFAULT, true), "pool");
});

test("the tiles say the format's own figures: the share, the signatures, the network's deposit", () => {
  assert.equal(signaturesOf("curve"), 1);
  assert.equal(signaturesOf("pool"), 3);
  assert.equal(shareBpsOf("curve", PROTECTED), 3200);
  assert.equal(shareBpsOf("curve", null), null, "no preset read — no figure");
  assert.equal(shareBpsOf("pool", PROTECTED), POOL_SPLIT_BPS.creator);
  assert.equal(POOL_SPLIT_BPS.creator + POOL_SPLIT_BPS.ryntra, 10_000);
  assert.equal(lineShareBpsOf(PROTECTED), 3200);
  // The curve's deposit is said only once Solana simulated it; a pool's is its step's own, or about it before.
  assert.equal(costOf("curve", null, null), null);
  assert.equal(costOf("curve", "21340000", "93868000"), "21340000");
  assert.equal(costOf("pool", "21340000", null), POOL_COST_ABOUT_LAMPORTS);
  assert.equal(costOf("pool", null, "93868000"), "93868000");
  assert.equal(costOf("pool", null, "not a number"), POOL_COST_ABOUT_LAMPORTS);
});

test("SOL is rounded up, never below what the network takes", () => {
  assert.equal(solOf("93868000"), 0.1);
  assert.equal(solOf("90000000"), 0.09);
  assert.equal(solOf("2130000"), 0.0022);
  assert.equal(solOf("0"), 0);
  assert.equal(solOf("x"), 0);
});

test("what the first buyers pay: the curve's falls with time, a pool's with the price", () => {
  assert.deepEqual(sniperOf("curve", PROTECTED), { startBps: 5000, endBps: 100, seconds: 600, multiple: null });
  const pool = sniperOf("pool", null);
  assert.equal(pool.seconds, null);
  assert.ok(pool.multiple > 1);
  assert.ok(pool.startBps > pool.endBps);
  assert.equal(sniperOf("curve", null), null);
});

test("the countdown is a clock, never negative; a day is today, tomorrow or later", () => {
  assert.equal(clockLeft(3 * 3600 + 51 * 60 + 20), "03:51:20");
  assert.equal(clockLeft(59), "00:00:59");
  assert.equal(clockLeft(-5), "00:00:00");
  assert.equal(clockLeft(30 * 3600), "30:00:00");
  const noon = Math.floor(new Date(2026, 10, 16, 12, 0, 0).getTime() / 1000);
  assert.equal(dayOf(noon + 3600, noon), "today");
  assert.equal(dayOf(noon + 20 * 3600, noon), "tomorrow");
  assert.equal(dayOf(noon + 3 * 86400, noon), "later");
});

test("the ladder is the format's own: a share of the supply between two multiples of the first price", () => {
  assert.ok(LADDER.shareBps > 0 && LADDER.shareBps < 10_000);
  assert.ok(LADDER.near > 1 && LADDER.far > LADDER.near);
});

/* ------------------------------------------------------------------ the form */

test("the first thing to fix, in the city's order: a bad name at once, an empty field after a press, then the picture", () => {
  const clean = { problems: {}, hits: [] };
  assert.equal(problemOf(w, clean, { has: true, bad: false }, false, null), null);
  assert.equal(problemOf(w, { problems: { name: "REQUIRED" }, hits: [] }, { has: false, bad: false }, false, null), null, "nothing said before the first press");
  assert.deepEqual(problemOf(w, { problems: { name: "REQUIRED" }, hits: [] }, { has: false, bad: false }, true, null), { field: "name", words: w.nameIt });
  assert.deepEqual(problemOf(w, { problems: { symbol: "SYMBOL_CHARS" }, hits: [] }, { has: true, bad: false }, false, null), { field: "symbol", words: w.tickerChars });
  assert.deepEqual(problemOf(w, { problems: { name: "BORROWED" }, hits: [{ field: "name", label: "Tesla" }] }, { has: true, bad: false }, false, null), { field: "name", words: w.readsAs("Tesla") });
  assert.deepEqual(problemOf(w, clean, { has: false, bad: false }, true, null), { field: "picture", words: w.pictureNeeded });
  assert.deepEqual(problemOf(w, clean, { has: false, bad: true }, false, null), { field: "picture", words: w.pictureKind });
  const refused = { field: "picture", words: "refused" };
  assert.equal(problemOf(w, clean, { has: true, bad: false }, false, refused), refused);
});

/* ------------------------------------------------------------------ the agent's sentence */

test("«launch me a token» opens the Launch shelf, and its doors only fill the form", () => {
  const book = bookOf([]);
  for (const said of ["запусти мені токен Kite $KITE", "launch $KITE", "Запусти мені токен"]) {
    const command = parse(said, book);
    assert.equal(command.kind, "launch", said);
    assert.deepEqual(targetOf(command), { shelf: "launch", mint: null });
    const knocked = [];
    const doors = launchDoors((draft) => knocked.push(draft));
    run(command, doors);
    assert.equal(knocked.length, 1, said);
  }
  const named = [];
  run(parse("запусти мені токен Kite $KITE", book), launchDoors((draft) => named.push(draft)));
  assert.deepEqual(named[0], { symbol: "KITE", name: "Kite" });
  // Every other sentence knocks on nothing here.
  const doors = launchDoors(() => assert.fail("a launch door for another sentence"));
  assert.deepEqual(Object.keys(doors).sort(), [...DOORS].sort());
  run(parse("buy SOL 50", bookOf([{ id: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", icon: null, verified: true, mcap: 1e9, liquidity: 1e6 }])), doors);
});

test("«… в пул о 20:00» is read for the pool only where its door is open: its name stays clean, its time goes to the form", () => {
  const said = "запусти мені токен Kite $KITE в пул о 20:00";
  const plain = parse(said, bookOf([]));
  assert.equal(plain.kind, "launch");
  // A coin's name is on chain for ever: with the door shut the launch goes on its curve, its name without the pool's words.
  const shut = launchCommandOf(said, plain, [], false);
  assert.equal(shut.kind, "launch");
  assert.equal(shut.name, "Kite");
  assert.equal(shut.symbol, "KITE");
  assert.equal(shut.pool, undefined);
  const simple = parse("запусти мені токен Kite $KITE", bookOf([]));
  assert.equal(launchCommandOf("запусти мені токен Kite $KITE", simple, [], true), simple, "no pool's words — the line's own reading");
  const pooled = launchCommandOf(said, plain, [], true);
  assert.equal(pooled.kind, "launch");
  assert.equal(pooled.symbol, "KITE");
  assert.equal(pooled.name, "Kite");
  assert.ok(pooled.pool);
  const at = new Date(2026, 10, 16, 12, 0, 0);
  const fill = fillOf({ symbol: pooled.symbol, name: pooled.name, pool: pooled.pool }, true, at);
  assert.equal(new Date(fill.pool.at * 1000).getHours(), 20);
  assert.equal(fillOf({ symbol: "KITE", name: "Kite", pool: pooled.pool }, false, at).pool, null, "the door shut — no pool choice");
  assert.equal(launchCommandOf("buy SOL", { kind: "ask", question: "buy SOL" }, [], true).kind, "ask");
});

test("the launch gate is the city's own switch, and the launcher's card follows it with the shelf", () => {
  assert.equal(SHELVES.launch.ready, true);
  assert.equal(SHELVES.launch.path, "/launch");
  assert.equal(engineGates().launch, CITY_LAUNCH_SWITCH);
  const on = () => true;
  assert.equal(gatesFor(on, { ...EVERY_GATE, launch: false }).launch, false);
  assert.equal(gatesFor(on, EVERY_GATE).launch, true);
  assert.equal(gatesFor((id) => id !== "launch", EVERY_GATE).launch, false, "the shelf off — no launch sentence");
  // «Launcher»: hired where the agent's launch switch and the launch gate are both open.
  assert.equal(crewOpen(gatesFor(on, EVERY_GATE), true).launcher, true);
  assert.equal(crewOpen(gatesFor(on, { ...EVERY_GATE, launch: false }), true).launcher, false);
  const rows = askRows("запусти мені токен", bookOf([]), { subject: null }, on, EVERY_GATE);
  assert.ok(rows.some((row) => row.target.shelf === "launch"));
  assert.ok(!askRows("запусти мені токен", bookOf([]), { subject: null }, (id) => id !== "launch", EVERY_GATE).some((row) => row.target.shelf === "launch"));
});

/* ------------------------------------------------------------------ a stopped launch */

test("a stopped launch is said in the terminal's words: no city, and the pool's «not enough SOL» tops up", () => {
  const closed = refusalOf(w, { code: "CITY_LAUNCH_CLOSED", stage: "before", message: "", token: null }, null, null);
  assert.equal(closed.what, w.closed);
  const low = refusalOf(w, { code: "LAUNCH_BALANCE_LOW", stage: "before", message: "", token: null }, null, null);
  assert.equal(low.kind, "lowSol");
  assert.equal(low.action, "topUp");
  assert.equal(low.what, w.lowSol);
  const unanswered = refusalOf(w, { code: "UNAVAILABLE", stage: "send", message: "", token: "x" }, null, null);
  assert.equal(unanswered.money, w.maybeLanded);
  const used = refusalOf(w, { code: "LAUNCH_BUILD_USED", stage: "send", message: "", token: "x" }, null, null);
  assert.equal(used.money, w.landing);
  const declined = refusalOf(w, { code: "WALLET_REFUSED", stage: "before", message: "User rejected the request.", token: null }, "Phantom", null);
  assert.equal(declined.kind, "declined");
  assert.equal(declined.action, "retry");
  const half = refusalOf(w, { code: "POOL_HALF_WAY", stage: "send", message: "", token: "mint" }, null, null);
  assert.equal(half.action, "retry");
  assert.equal(half.kind, "poolHalf");
  const halfLow = refusalOf(w, { code: "POOL_HALF_WAY", stage: "send", message: "LAUNCH_BALANCE_LOW: not enough SOL for the supply", token: "mint" }, null, null);
  assert.equal(halfLow.what, w.lowSol, "half-way for SOL says what it needs");
  assert.equal(halfLow.action, "retry", "and still continues, never mints again");
  for (const refusal of [closed, low, unanswered, used, declined, half, halfLow]) {
    assert.doesNotMatch(`${refusal.what} ${refusal.money}`, /\b(city|tower|docks)\b|міст|веж|док/i);
  }
});

/* ------------------------------------------------------------------ the lists */

const NOW = Date.parse("2026-11-16T12:00:00Z");
const launchTower = (id, minutesAgo, extra = {}) => ({
  id,
  symbol: id.toUpperCase(),
  name: id,
  icon: null,
  district: "docks",
  price: 0.00001,
  mcap: 14700,
  liquidity: 5000,
  holders: 60,
  change5m: 0,
  change1h: 0,
  change24h: 0,
  volume24h: 0,
  traders1h: 0,
  organic: 0,
  verified: false,
  launchedAt: new Date(NOW - minutesAgo * 60_000).toISOString(),
  ...extra,
});

test("«New on the market» is the market's own new launches, newest first; an unmeasured figure is never a zero", () => {
  const towers = [launchTower("old", 300), launchTower("nifty", 1), { ...launchTower("sol", 1), district: "core", verified: true }, launchTower("mana", 30, { unread: ["holders"] })];
  assert.deepEqual(freshLaunches(towers).map((t) => t.id), ["nifty", "mana", "old"]);
  assert.deepEqual(freshLaunches(towers, 2).map((t) => t.id), ["nifty", "mana"]);
  assert.equal(measured(towers[3], "holders"), null);
  assert.equal(measured(towers[1], "holders"), 60);
  assert.equal(measured({ ...towers[1], mcap: 0 }, "mcap"), null);
  assert.equal(ageText(w, ageOf(towers[1].launchedAt, NOW)), w.justNow);
  assert.equal(ageText(uk, ageOf(towers[3].launchedAt, NOW)), uk.minutesAgo(30));
  assert.equal(ageOf(null, NOW), null);
  assert.equal(ageOf(new Date(NOW - 5 * 3600_000).toISOString(), NOW).unit, "hour");
});

test("«My launches» are this wallet's coins: on the curve and in a pool, newest first, once each", () => {
  const me = "Crea7or1111111111111111111111111111111111111";
  const row = (token, creator, at, progress) => ({ token, creator, name: token, symbol: token, image: null, launchedAt: at, progress, hidden: undefined });
  const rows = [row("A", me, "2026-11-15T10:00:00Z", { bps: 4200, migrated: false }), row("B", "someone", "2026-11-16T10:00:00Z", null), row("C", me, "2026-11-16T09:00:00Z", { bps: 10000, migrated: true })];
  const pools = [{ mint: "P", pool: "pool", creator: me, name: "P", symbol: "P", metadataUri: "", pair: "SOL", opensAt: Math.floor(NOW / 1000) + 600, phase: "COUNTDOWN", createdAt: "2026-11-16T11:00:00Z" }];
  const mine = mineOf(rows, pools, me, NOW);
  assert.deepEqual(mine.map((coin) => coin.token), ["P", "C", "A"]);
  assert.equal(mine[0].kind, "pool");
  assert.equal(mine[0].phase, "COUNTDOWN");
  assert.equal(mine[1].migrated, true);
  assert.equal(mine[2].progressBps, 4200);
  assert.deepEqual(mineOf(rows, pools, null, NOW), [], "no wallet — no list");
});

/* ------------------------------------------------------------------ the launchpad */

test("the words about the coin: a long line at once, a link once its field was left or a press went past", () => {
  const long = { problems: { description: "TOO_LONG" }, hits: [] };
  assert.deepEqual(problemOf(w, long, { has: true, bad: false }, false, null), { field: "description", words: w.descriptionLong });
  const link = { problems: { x: "LINK" }, hits: [] };
  assert.equal(problemOf(w, link, { has: true, bad: false }, false, null), null, "not while it is being typed");
  assert.deepEqual(problemOf(w, link, { has: true, bad: false }, false, null, new Set(["x"])), { field: "x", words: w.linkX });
  assert.deepEqual(problemOf(w, { problems: { telegram: "LINK" }, hits: [] }, { has: true, bad: false }, true, null), { field: "telegram", words: w.linkTelegram });
  assert.deepEqual(problemOf(uk, { problems: { website: "LINK" }, hits: [] }, { has: true, bad: false }, true, null), { field: "website", words: uk.linkWebsite });
  // A name comes first: the line about the coin waits behind it.
  assert.equal(problemOf(w, { problems: { name: "OFFENSIVE", description: "TOO_LONG" }, hits: [] }, { has: true, bad: false }, false, null)?.field, "name");
});

test("a new coin's logo comes through the engine's icon proxy, never straight from its host", () => {
  const mint = "8pHNdENvWpZgjmofHo3SK1vCLUcSkZWu74h9XaYwpump";
  const icon = "https://static.datapi.jup.ag/token-icons/e5428d97.webp";
  assert.equal(logoOf({ id: mint, icon }), `/api/spot/icon?mint=${mint}&u=${encodeURIComponent(icon)}`);
  assert.equal(logoOf({ id: mint, icon: null }), null);
  assert.equal(logoOf({ id: mint, icon: "http://example.com/a.png" }), null, "https only");
  assert.equal(logoOf({ id: mint, icon: `https://example.com/${"a".repeat(600)}.png` }), null, "an address too long is no logo");
});

test("the showcase shows coins with a logo, a market cap and a decent name; crude, hateful, borrowed and risky ones are left out", () => {
  const coin = (symbol, name = symbol, icon = "https://x.io/a.png") => ({ symbol, name, icon, mcap: 2400 });
  assert.ok(showcased(coin("KITE", "Kite")));
  assert.ok(!showcased(coin("KITE", "Kite", null)), "no logo, not shown");
  assert.ok(!showcased({ ...coin("KITE", "Kite"), mcap: null }), "no market cap, not shown — never a dash");
  assert.ok(!showcased({ ...coin("KITE", "Kite"), kept: true }), "a creator who keeps minting or freezing, not shown");
  assert.ok(!showcased(coin("SOL", "Solana")), "a borrowed name, not shown");
  assert.ok(!showcased({ ...coin("KITE", "Kite"), holders: 3 }), "a coin three people hold is a test or spam");
  assert.ok(showcased({ ...coin("KITE", "Kite"), holders: 12 }));
  for (const junk of [coin("******", "6 STARS"), coin("TEST", "test"), coin("AWD", "awd awd"), coin("SPON", "Sponsored"), coin("X", "X")]) assert.ok(!showcased(junk), junk.name);
  for (const crude of ["COOM", "Freaky ah", "GoyTheftA", "Dih The Dog", "PAYPIG", "Findom", "Audashiddy", "Looksmax CATE", "FreakHouse", "Gooncoin", "Pedophile", "Orgasm", "Hentai", "Nipple", "CUMROCKET", "PEEPEE", "Pooping", "Shart", "Onlyfans", "DEEZ NUTS", "⚠ mayhem Bot trap ⚠", "VAGCITY", "VagcityCoin", "DIhcityCoin", "ROCKTARD", "Retardio", "\u202eRNZ", "\u202ekrowteNaroneZ", "Kite\u2067"]) assert.ok(rudeName(crude), crude);
  // A crude word with «city» glued on, as on the live feed of 19.11 (VAGCITY, DIhcityCoin); a coin's own «city» stays.
  for (const plain of ["DacityCoin", "Capacity", "Velocity", "Kite City", "Vague", "Savage", "Mustard", "Stardust", "Tardis"]) assert.ok(!rudeName(plain), plain);
  // Borrowed anywhere in the name, a market cap nobody paid, a ticker of figures: not shown beside a launch.
  for (const [symbol, name] of [["GTRUMP6", "GTATRUMP6"], ["GTAVI", "Official Grand Theft Auto VI"], ["GTA 6", "GTA VI"], ["GTA6", "Gay Theft Auto 6"], ["CLAUDEPAD", "Claude Pad"], ["MAGACITY", "MAGA CITY XLVII"], ["GFA", "Grand Faith Auto"], ["LEO500", "Leonida 500"], ["YOSHICOIN", "Yoshi Coin"], ["WKTT", "We Know The Truth"], ["34%", "Thirty four"], ["INTELAI", "Intel AI"], ["NVDAI", "Nvidia AI"]]) {
    assert.ok(!showcased(coin(symbol, name)), name);
  }
  assert.ok(!showcased({ ...coin("KITE", "Kite"), mcap: 500 }), "a coin nobody paid for");
  for (const plain of [coin("KITE", "Kite"), coin("MOTH", "Moth"), coin("SOWL", "Shadow Owl"), coin("MCH", "MoonChacha")]) assert.ok(showcased({ ...plain, holders: 12 }), plain.name);
  // One row per ticker, in the list's own order, at most as many as asked.
  const rows = [coin("DICE", "Dice"), coin("DICE", "Dice again"), coin("FART"), coin("KITE", "Kite"), coin("MOTH", "Moth")];
  assert.deepEqual(showcase(rows, (row) => row, 2).map((row) => row.name), ["Dice", "Kite"]);
  for (const crude of ["FART", "SHIT", "$FART", "ShitCoin", "fart_inu", "BabyFart", "F A R T", "s.h.i.t", "SH1T", "Mr Poo", "PORNHUB", "pussycat", "хуйня", "CYKA", "ASSHOLE", "ASSHOLES", "AssholeCoin"]) {
    assert.ok(rudeName(crude), crude);
    assert.ok(!showcased(coin(crude)), crude);
  }
  assert.ok(rudeName("KITE", "Fart Machine"), "the name is read with the ticker");
  // Ordinary words that hold a crude one stay.
  for (const plain of ["Class", "Assassin", "Grape", "Torpedo", "Basement", "Cucumber", "Scattered", "Push It", "Pepe", "Bonk", "Dickens Inu", "Thorny"]) {
    assert.ok(!rudeName(plain), plain);
  }
  // The market's own guard of hate words stands here too.
  assert.ok(rudeName("HITLER"));
});

/* The showcase read against the engine's recorded feeds — the Pulse of 17.11 (pump.fun and the launchpads) and
   Jupiter's lists of 17.11 — and the names of the live feed of 19.11 (EYES): what slipped through before stays out now. */
test("the showcase on the recorded feeds: no crude or hateful name, no company's share, wrapped or stable coin, no casino, nothing borrowed", () => {
  const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  const pulse = read("../market/fixtures/pulse-2026-11-17.json");
  const jupiter = read("../../lib/market-depth/fixtures/jupiter-2026-11-17.json");
  const recorded = [...["new", "soon", "dex"].flatMap((feed) => pulse[feed]), ...Object.values(jupiter).filter(Array.isArray).flat()];
  assert.ok(recorded.length > 150, "the recorded feeds are read");
  // Each coin as the showcase would see it with a logo, a market cap and holders: only its name decides.
  const shownNames = new Set(recorded.filter((c) => showcased({ symbol: c.symbol, name: c.name ?? c.symbol, icon: "https://x.io/a.png", mcap: 5_000, holders: 10 })).map((c) => c.name));
  const hidden = [
    // crude and hateful
    "Fartcoin", "Buttcoin", "Big Titty Coin", "Nigga Its Over", "Groyper",
    // a company's share on the chain, a coin of another chain wrapped
    "Apple xStock", "Meta xStock", "Broadcom xStock", "Circle xStock", "Nasdaq xStock", "SP500 xStock", "MicroStrategy xStock", "Strategy PP Variable xStock",
    "Kalshi PreStocks", "Polymarket PreStocks", "Neuralink PreStocks", "Anduril PreStocks", "Figure AI PreStocks", "Oura PreStocks", "PreStocks",
    "Snap - Backpack Securities", "Advanced Micro Devices - Backpack Securities", "Sandisk - Backpack Securities", "GoPro - Backpack Securities", "SK Hynix - Backpack Securities", "Take-Two Interactive Software - Backpack Securities",
    "SpaceX (Ondo Tokenized)", "Wrapped NEAR fungible token",
    // a stablecoin, a casino
    "ZelleUSD", "Jupiter USD", "Global Dollar", "1win Token",
    // borrowed: a game's people, a studio's hero, an assistant, a trader
    "Lucia's Feet", "Lucia Camino", "Manni L. Perez", "Carl Johnson", "Doctor Doom", "Grokia", "The Black Bull",
  ];
  const slipped = hidden.filter((name) => shownNames.has(name));
  assert.deepEqual(slipped, [], "left out of the showcase");
  for (const name of hidden) assert.ok(recorded.some((c) => c.name === name), `${name} is in the recorded feeds`);
  for (const name of ["New World Inu", "Sniffer", "Refugium", "supermassive black hole", "Claudia", "Cyber Security Inu", "Aura Farming Bird", "ni hao cat"]) assert.ok(shownNames.has(name), name);

  // The live feed of 19.11 (EYES): an assistant's look-alike is left out; the plain coins beside it stay.
  const coin = (symbol, name = symbol) => ({ symbol, name, icon: "https://x.io/a.png", mcap: 2400, holders: 12 });
  assert.ok(!showcased(coin("clawd")), "clawd");
  for (const [symbol, name] of [["AICoin", "AICoin"], ["GTL", "GTL"], ["2030Moon", "2030Moon"], ["Bruno", "Bruno"], ["BIRD", "Birdwatcher"]]) assert.ok(showcased(coin(symbol, name)), name);
  // A short brand counts only as a word of its own: «Gazelle», «Lucian», «Juniper» stay.
  for (const name of ["Gazelle", "Lucian", "Juniper Cat"]) assert.ok(showcased(coin("PLAIN", name)), name);
});

/* The showcase reads the Pulse's new
   coins beside the depth list — the same rules, the rights as Jupiter's audit states them. */
test("new coins from the Pulse: read defensively, the rights from the audit; a flagged coin, a stock look-alike, a Ryntra test are «out»", () => {
  const pulse = JSON.parse(readFileSync(new URL("../market/fixtures/pulse-2026-11-17.json", import.meta.url), "utf8"));
  const read = pulseFresh({ rows: pulse.new });
  assert.equal(read.length, pulse.new.length, "every recorded row is read");
  const first = read[0];
  assert.equal(first.id, pulse.new[0].mint);
  assert.equal(first.bornAt, pulse.new[0].firstPoolAt, "born when its first pool was");
  assert.equal(first.mcap, pulse.new[0].marketCapUsd);
  const row = (over) => ({ mint: "Mint1111", symbol: "KITE", name: "Kite", icon: "https://x.io/a.png", marketCapUsd: 4000, holders: 12, firstPoolAt: "2026-11-20T10:00:00Z", auditRead: true, notices: [], ...over });
  assert.deepEqual([pulseFresh({ rows: [row({})] })[0].mint, pulseFresh({ rows: [row({})] })[0].freeze], ["off", "off"], "the audit read, no right kept");
  assert.equal(pulseFresh({ rows: [row({ notices: ["MINT_AUTHORITY"] })] })[0].mint, "on");
  assert.equal(pulseFresh({ rows: [row({ auditRead: false })] })[0].mint, null, "an audit not read says nothing");
  // Read, and marked: such a coin is never shown, and still takes its older record off the screen.
  assert.equal(pulseFresh({ rows: [row({ notices: ["FLAGGED"] })] })[0].out, true, "a flagged coin");
  assert.equal(pulseFresh({ rows: [row({ passesFor: { ticker: "TSLAx" } })] })[0].out, true, "a coin passing for a stock");
  assert.equal(pulseFresh({ rows: [row({ ryntra: { technicalValidation: true } })] })[0].out, true, "Ryntra's own test launch");
  assert.equal(pulseFresh({ rows: [row({})] })[0].out, undefined, "a plain coin");
  assert.equal(pulseFresh({ rows: [row({ holders: 0, marketCapUsd: -1 })] })[0].holders, null, "an unmeasured figure is null, never zero");
  for (const body of [null, {}, { rows: "x" }, { rows: [null, 3, { symbol: "NO_MINT" }] }]) assert.deepEqual(pulseFresh(body), []);
  assert.deepEqual(freshOf({ coins: [{ id: "a", symbol: "A", mint: "on" }] }).map((c) => c.mint), ["on"]);
  // The depth list marks a stock, a private company's token and a stablecoin itself.
  const depth = freshOf({ coins: [{ id: "a", symbol: "A", stock: true }, { id: "b", symbol: "B", stable: true }, { id: "c", symbol: "C", kind: "preipo" }, { id: "d", symbol: "D", kind: "meme" }] });
  assert.deepEqual(depth.map((c) => c.out ?? false), [true, true, true, false]);
  // The screen reads both, and the Pulse's two feeds of new coins.
  const lists = readFileSync(new URL("./Lists.tsx", import.meta.url), "utf8");
  for (const url of ["/api/v1/market/depth?list=fresh", "/api/spot/pulse?feed=new", "/api/spot/pulse?feed=soon"]) assert.ok(lists.includes(url), url);
});

/* A row is drawn only once its logo was
   read, so no row is drawn and then let go — and the rows keep the age order the tab writes. */
test("new coins: a row stands only once its logo was read; newest first as they came; none let go after", () => {
  const coins = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  const ids = (rows) => rows.map((row) => row.id).join("");
  const seen = new Map([["a", true], ["b", false], ["c", true], ["d", true], ["e", true]]);
  assert.equal(ids(logoRows(coins, seen, new Set())), "acde", "a logo that did not come, or is not read yet, draws no row");
  assert.equal(ids(logoRows(coins, seen, new Set(), 3)), "acd", "at most `max`, the newest");
  assert.equal(ids(logoRows(coins, seen, new Set(["c"]))), "ade", "an image that failed on the row itself");
  assert.equal(ids(logoRows(coins, new Map(), new Set())), "");
  const lists = readFileSync(new URL("./Lists.tsx", import.meta.url), "utf8");
  assert.equal((lists.match(/logoRows\(coins \?\? \[\], seen, missed/g) ?? []).length, 2, "both lists of new coins read the logos first");
});

/* A coin's line gives way by its name, the count
   whole; a sample in a field never reads as a typed value; on a phone a coin launched on Ryntra is not listed twice. */
test("the look of the Launch screen's lists and fields after the review of 19.11", () => {
  const css = readFileSync(new URL("./launch.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? null;
  /* As many cards to a row as the screen holds. */
  assert.match(rule(".freshGrid") ?? "", /repeat\(auto-fill, minmax\(min\(100%, 420px\), 1fr\)\)/, "the cards fill the page's whole width");
  assert.ok(!/\.freshCard:last-child:nth-child\(odd\) \{[^}]*grid-column/.test(css), "no card runs across the row");
  assert.match(rule(".freshHeld") ?? "", /flex: none/, "the holders' count stands whole");
  assert.match(rule(".tickerRow[data-empty] .dollar") ?? "", /var\(--dim\)/, "an empty ticker's «$» is faint");
  assert.match(css, /\.linkText::placeholder \{[^}]*font-weight: 400/, "a sample is the face's regular weight");
  const form = readFileSync(new URL("./Form.tsx", import.meta.url), "utf8");
  assert.match(form, /className=\{l\.tickerRow\} data-empty=\{m\.draft\.symbol \? undefined : ''\}/);
  const screen = readFileSync(new URL("./LaunchScreen.tsx", import.meta.url), "utf8");
  assert.match(screen, /<RyntraLaunches m=\{m\} rows=\{ryntra\} \/>/, "one read of the launches on Ryntra for the list and what the new coins leave out");
  assert.match(screen, /freshSkip\(ryntra, desk \? null : ryntraShown\(ryntra\)\)/, "a phone leaves out the coins listed above");
  // The words behind «i» in plain words: no «deposit», no «supply» spelled as «пропозиція».
  for (const lang of ["en", "uk"]) {
    const all = Object.values(LAUNCH_SCREEN[lang]).map((v) => (typeof v === "function" ? v("1", "2", "3") : v)).join(" ");
    assert.ok(!/deposit|депозит|пропозиц/i.test(all), lang);
  }
});

/* The critic: a coin read again replaces its older record — or goes —, the newest win the cap and the ticker,
   and a launch Ryntra took down or launched as a test never stands among the new coins. */
test("new coins merged across reads: a coin read again stands with its new figures or goes; newest first; Ryntra's takedowns left out", () => {
  const coin = (id, over = {}) => ({ id, symbol: id.toUpperCase(), name: id.toUpperCase(), icon: "https://x.io/a.png", mcap: 8_000, holders: 20, bornAt: "2026-11-20T10:00:00Z", mint: "off", freeze: "off", ...over });
  const was = [coin("kite", { mcap: 8_000 }), coin("moth"), coin("owl")];
  const after = freshMerge(was, [coin("kite", { mcap: 400 }), coin("moth", { out: true }), coin("lark", { bornAt: "2026-11-20T11:00:00Z" })], 40);
  assert.deepEqual(after.map((c) => c.id), ["lark", "owl"], "kite dumped below $1K and moth flagged: both off the screen; owl, not read now, stays");
  assert.equal(freshMerge(was, [coin("kite", { mcap: 9_500 })], 40).find((c) => c.id === "kite").mcap, 9_500, "a coin read again shows its new figures");
  // The cap and one-per-ticker fall on the newest, whichever source said it first.
  const older = coin("dup", { bornAt: "2026-11-20T09:00:00Z", mcap: 2_000 });
  const newer = { ...coin("dup2", { bornAt: "2026-11-20T12:00:00Z" }), symbol: "DUP" };
  assert.deepEqual(freshMerge([], [older, newer], 40).map((c) => c.id), ["dup2"]);
  assert.deepEqual(freshMerge([], [coin("ant", { bornAt: "2026-11-20T01:00:00Z" }), coin("bee", { bornAt: "2026-11-20T03:00:00Z" }), coin("cat", { bornAt: "2026-11-20T02:00:00Z" })], 2).map((c) => c.id), ["bee", "cat"], "the two newest of three");

  const rows = [
    { token: "T1", symbol: "KITE", technicalValidation: false },
    { token: "T2", symbol: "GONE", technicalValidation: false, hidden: true },
    { token: "T3", symbol: "TEST", technicalValidation: true },
  ];
  // A coin any source marks `out` is out, though another source still lists it (the second critic).
  assert.deepEqual(freshMerge([coin("kite")], [coin("kite", { out: true }), coin("kite")], 40), [], "flagged on the Pulse, still in the depth list");
  // A figure not measured now keeps the one shown before: the row does not go and come back.
  assert.equal(freshMerge([coin("kite", { holders: 20 })], [coin("kite", { holders: null, mcap: 9_000 })], 40)[0]?.holders, 20);
  assert.equal(freshMerge([], [coin("kite", { holders: null }), coin("kite", { holders: 30 })], 40)[0]?.holders, 30, "two sources' figures together");

  assert.deepEqual([...freshSkip(rows, null)].sort(), ["T2", "T3"], "a desk leaves out only what Ryntra took down or tested");
  assert.deepEqual([...freshSkip(rows, [rows[0]])].sort(), ["$KITE", "T1", "T2", "T3"], "a phone also leaves out what it lists above, by address and ticker");
});

/* The critic probed the showcase with real names: no ticker glued to a name, the share and wrapped words only
   where they mark one, a dollar only at a ticker's end, a short brand also with a meme word glued on. */
test("the showcase reads the ticker and the name each on its own, and names a share, a wrapped coin and a stablecoin only as they are written", () => {
  const coin = (symbol, name) => ({ symbol, name, icon: "https://x.io/a.png", mcap: 5_000, holders: 10 });
  for (const [symbol, name] of [["CLAW", "Defender"], ["CLAWDIA", "Clawdia"], ["DOGCAT", "Claw Dog"], ["EGO", "Ego Problem"], ["MRV", "Marvelous"], ["GKC", "Grokking Cat"], ["GIFT", "Gift Wrapped"], ["SIX", "Six Stocks"], ["FOX", "Stocking"], ["BUSDRIVER", "Bus Driver"], ["GAZ", "Gazelle"], ["LUC", "Lucian"]]) {
    assert.ok(showcased(coin(symbol, name)), `${symbol} ${name}`);
  }
  // The second critic: a borrowed name glued to an ordinary word inside one word is still borrowed; a word that only
  // spans two is not; a stablecoin's ticker with a sign after «USD», a euro's, a coin bridged from another chain.
  for (const [symbol, name] of [["FROG", "Frog Tank"], ["BIGT", "Big Taco"], ["PIG", "Pig Tail"], ["PUMA", "Puma Gang"], ["USDUCK", "US Duck"], ["USDOGE", "US Doge"]]) {
    assert.ok(showcased(coin(symbol, name)), `${symbol} ${name}`);
  }
  for (const [symbol, name] of [["SUPERGROK", "Super Grok"], ["ELONGROK", "Elon Grok"], ["GROKCHAN", "Grok Chan"], ["BASEDCLAWD", "Based Clawd"], ["sUSDe", "Staked USDe"], ["syrupUSDC", "Syrup USDC"], ["EURC", "Euro Coin"], ["soETH", "Wrapped Ether (Sollet)"], ["SNDK", "SanDisk"], ["GPRO", "GoPro"], ["MSTR", "MicroStrategy"]]) {
    assert.ok(!showcased(coin(symbol, name)), `${symbol} ${name}`);
  }
  for (const [symbol, name] of [["APPL", "Apple Ondo"], ["JUPITERDOG", "Jupiter Dog"], ["ANSEMCAT", "ANSEMCAT"], ["ZELLEPAY", "ZELLEPAY"], ["clawd", "clawd"], ["GROKIA", "Grokia"], ["ZLUSD", "ZelleUSD"], ["USDG", "Global Dollar"], ["wNEAR", "Wrapped NEAR fungible token"], ["AAPLx", "Apple xStock"], ["KALSHI", "Kalshi PreStocks"], ["SNAP", "Snap - Backpack Securities"], ["SPCXon", "SpaceX (Ondo Tokenized)"], ["GTAPETRA", "PETRA"]]) {
    assert.ok(!showcased(coin(symbol, name)), `${symbol} ${name}`);
  }
});

/* EYES-2 (20.11, the second pass by eye): the screen draws no second agent line — the header's own line is on every
   screen (№21); on a phone the form's «i» is a sign in a square, not an empty 44 px cell (№22); a stock's long name
   never stands among the new coins (№23); under the form the coin as people will see it keeps a card's measure, the
   form's fields never scroll in a stretched card (the standard of the window); a new coin's count of
   holders stands whole beside a long name (№114). */
test("the Launch screen after the second pass by eye of 20.11", () => {
  const screen = readFileSync(new URL("./LaunchScreen.tsx", import.meta.url), "utf8");
  assert.ok(!/data-launch-say|beginSentence|SayRow/.test(screen), "no second agent line over the form");
  for (const lang of ["en", "uk"]) assert.ok(!Object.keys(LAUNCH_SCREEN[lang]).some((key) => key.startsWith("say")), lang);
  assert.match(screen, /const side = desk \? \(\s*<>\s*<Preview m=\{m\} \/>\s*\{fresh\}\s*<\/>/, "right column of the 2-column Studio: live coin preview at the top and fresh market coins beneath it");

  const css = readFileSync(new URL("./launch.module.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const block = (head) => {
    const at = css.indexOf(head);
    assert.ok(at >= 0, head);
    let depth = 0;
    for (let i = css.indexOf("{", at); i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) return css.slice(at, i + 1);
    }
    return "";
  };
  const rule = (scope, selector) => scope.match(new RegExp(`(?:^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
  assert.ok(!/\.coinFields \{[^}]*contain: size/.test(css), "the form's fields never scroll inside a stretched card");

  const phone = block("@media (max-width: 767px)");
  assert.match(rule(phone, ".coinPanel button[aria-expanded][aria-label]"), /width: 36px/, "the «i» drawn as the kit's on a phone");
  assert.match(rule(phone, ".coinPanel button[aria-expanded][aria-label] > svg"), /width: 18px/, "its sign larger");
  assert.match(rule(phone, ".coinPanel button[aria-expanded][aria-label]::after"), /inset: -4px/, "its place for a thumb 44 px");

  const coin = (symbol, name) => ({ symbol, name, icon: "https://x.io/a.png", mcap: 5_000, holders: 10 });
  assert.ok(!showcased(coin("TTWOx", "Take-Two Interactive Software - Backpack Securities")), "a stock is not a new coin");
  assert.match(rule(css, ".freshHeld"), /flex: none/, "the holders' count stands whole");
  assert.match(rule(css, ".freshName"), /text-overflow: ellipsis/, "the name gives way first");
});

/* ------------------------------------------------------------------ Early access and the team */

test("«Your people first» is a third way — chosen only while its door is open, never together with the pool", () => {
  const goal = { capUsd: 5_000 };
  assert.equal(formatOf(null, true, goal, true), "early");
  assert.equal(formatOf(null, true, goal, false), "curve", "a goal left from before never opens a shut door");
  assert.equal(formatOf(POOL_DEFAULT, true, null, true), "pool");
  assert.equal(formatOf(null, false, null, true), "curve");
  /* One approval for its three transactions; no split's figure and no curve's cost of its own. */
  assert.equal(signaturesOf("early"), 1);
  assert.equal(shareBpsOf("early", null), null);
  assert.equal(costOf("early", "5000", "7000"), null);
  assert.deepEqual(sniperOf("early", null), { startBps: 5_000, endBps: 100, seconds: 600, multiple: null });
});

test("the form's new steps are the city's own logic — the screen builds, counts and signs nothing of its own", () => {
  const model = readFileSync(new URL("./useLaunchModel.ts", import.meta.url), "utf8");
  const form = readFileSync(new URL("./Form.tsx", import.meta.url), "utf8");
  const team = readFileSync(new URL("./Team.tsx", import.meta.url), "utf8");
  const act = readFileSync(new URL("./Act.tsx", import.meta.url), "utf8");
  /* Early access: the city's door, its rules from the engine's bounds, its flow — the bytes read back before the wallet. */
  assert.match(model, /earlyDoorOpen\(network as Network \| null, earlyBounds, earlySwitch\)/);
  assert.match(model, /runEarlyAccess\(\{[^}]*rulesAt: \(now\) => earlyRules\(goal, bounds, now\)/);
  assert.match(form, /earlyRules\(m\.early, m\.earlyBounds, now\)/, "the times on the form are the rules the press would send");
  /* The team: the city's share door and rule; the split goes through the city's flow, which reads its bytes back. */
  assert.match(model, /shareOpen\(network as Network \| null, undefined, shareSwitch\)/);
  assert.match(model, /shareProblem\(team, connection\?\.address \?\? null\)/);
  assert.match(model, /runLaunch\(\{[^}]*\.\.\.\(others \? \{ others, shareSwitch \} : \{\}\)/);
  assert.match(model, /if \(!half && teamOn && teamProblem !== null\) return;/, "a team that does not hold never reaches the wallet");
  const mine = readFileSync(new URL("./EarlyMine.tsx", import.meta.url), "utf8");
  for (const [name, source] of [["Team.tsx", team], ["Form.tsx", form], ["Act.tsx", act], ["EarlyMine.tsx", mine]]) {
    assert.ok(!/signTransaction|sendTransaction|VersionedTransaction|fetch\(/.test(source), `${name}: nothing built, signed or sent on the screen`);
  }
  /* The link the creator hands their people is the city's own; it stands as text to copy by hand, and is found again under «My coins». */
  assert.ok(/earlyLink\(window\.location\.origin, mint\)/.test(mine));
  assert.ok(/readOnly value=\{link\}/.test(mine), "the link is on the screen itself, not only in the clipboard");
  assert.ok(/<EarlyLink m=\{m\} mint=\{opened\.mint\} primary \/>/.test(act));
  assert.ok(/launchEngine\(\)\.earlyMine/.test(mine), "the creator's early launches are the engine's own records");
  /* A sentence that names the pool takes the pool: an early goal chosen before gives way. */
  const screen = readFileSync(new URL("./LaunchScreen.tsx", import.meta.url), "utf8");
  assert.ok(/usePool\.getState\(\)\.setChoice\(fill\.pool\);\s+launch\.setEarly\(null\);/.test(screen));
});

test("the new words stand in both languages, without a promise and without a technical word", () => {
  const words = readFileSync(new URL("./words.ts", import.meta.url), "utf8");
  const added = words.split("// Early access and the team.")[1].split("  },")[0] + words.split("// Ранній доступ і команда.")[1].split("  },")[0];
  assert.doesNotMatch(added, /guarantee|risk-free|moon|100x|1000x|passive income|гарант|без ризику|!/i);
  assert.doesNotMatch(added, /\b(API|endpoint|engine|JSON|RPC|devnet|Alpha Vault|DAMM|bps)\b|двигун|ендпоінт/i);
});

/* ------------------------------------------------------------------ Creator graduation bet */

test("creator graduation bet builds graduated_by on Yes with Ryntra judge, no upper cap, and never touches lib/launch", () => {
  const OWNER = "5tiDSgjjgi5nWKmxRbE5Rej138KD6RpNPhf2MQmgUH9N";
  const MINT = "KiteMint11111111111111111111111111111111111";
  const now = 1_800_000_000;
  const usdc = stakeCoinOf("USDC", null);

  /* Availability gate: confirmed mainnet curve launch + Ryntra judge + Predictions shelf. */
  assert.equal(creatorBetOpen({ network: "solana:mainnet", state: "LAUNCHED" }, true, true), true);
  assert.equal(creatorBetOpen({ network: "solana:devnet", state: "LAUNCHED" }, true, true), false);
  assert.equal(creatorBetOpen({ network: "solana:mainnet", state: "PENDING" }, true, true), false);
  assert.equal(creatorBetOpen({ network: "solana:mainnet", state: "LAUNCHED" }, false, true), false);
  assert.equal(creatorBetOpen({ network: "solana:mainnet", state: "LAUNCHED" }, null, true), false);
  assert.equal(creatorBetOpen({ network: "solana:mainnet", state: "LAUNCHED" }, true, false), false);

  /* Every horizon produces a round UTC hour and valid collect/market spans. */
  for (const h of CREATOR_BET_HORIZONS) {
    const at = deadlineAt(now, h);
    const collect = collectSecondsFor(h);
    assert.equal(at % 3_600, 0);
    assert.ok(collect >= 60 && collect <= 7 * 86_400);
    assert.ok(at - 180 - (now + collect) >= 300 && at - 180 - (now + collect) <= 30 * 86_400);
  }

  /* Validation & no artificial stake ceiling. */
  assert.equal(creatorBetLack({ amount: DEFAULT_CREATOR_STAKE, coin: usdc, lang: "en" }), null);
  assert.equal(creatorBetLack({ amount: "1000000", coin: usdc, lang: "en" }), null, "no artificial cap");
  assert.equal(creatorBetLack({ amount: "0.5", coin: usdc, lang: "en" }), "minimum");
  assert.equal(creatorBetLack({ amount: "", coin: usdc, lang: "uk" }), "amount");
  assert.equal(creatorBetLack({ amount: "25,5", coin: usdc, lang: "uk" }), null);

  /* Request body: graduated_by, side=yes, resolver=null (Ryntra), launchBy=ryntra, optional launchTx hint. */
  const sig = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  const body = creatorBetBody({ owner: OWNER, symbol: "kite", mint: MINT, launchTx: sig, horizon: DEFAULT_CREATOR_HORIZON, amount: "25,5", coin: usdc, lang: "uk", now });
  assert.deepEqual(body, {
    kind: "open",
    owner: OWNER,
    template: { type: "graduated", asset: "KITE", mint: MINT, launchTx: sig, at: deadlineAt(now, DEFAULT_CREATOR_HORIZON) },
    side: "yes",
    amountRaw: "25500000",
    commitEnd: now + collectSecondsFor(DEFAULT_CREATOR_HORIZON),
    collateral: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    resolver: null,
    launchBy: "ryntra",
    allowlist: [],
  });
  const bodyNoSig = creatorBetBody({ owner: OWNER, symbol: "kite", mint: MINT, launchTx: "bad", horizon: DEFAULT_CREATOR_HORIZON, amount: "10", coin: usdc, lang: "en", now });
  assert.equal("launchTx" in bodyNoSig.template, false);
  assert.equal(creatorBetBody({ owner: OWNER, symbol: "bad!", mint: MINT, horizon: DEFAULT_CREATOR_HORIZON, amount: "10", coin: usdc, lang: "en", now }), null);

  /* Screen hygiene: CreatorBet delegates signing & sending to pari store; Act never builds/signs directly. */
  const creatorBetSrc = readFileSync(new URL("./CreatorBet.tsx", import.meta.url), "utf8");
  assert.ok(!/signTransaction|sendTransaction|VersionedTransaction|fetch\(/.test(creatorBetSrc));
  assert.ok(!/MAX_STAKE|maxStake|STAKE_CAP|ALLOWED_COINS/.test(creatorBetSrc));
  assert.match(readFileSync(new URL("./Act.tsx", import.meta.url), "utf8"), /<CreatorBet liftoff=\{liftoff\}/);
});
