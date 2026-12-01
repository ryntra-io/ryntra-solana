import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { deliverOutbox } from "../monitoring/deliver.ts";
import { listInbox } from "../monitoring/store.ts";
import { PILOT_BOOK } from "../pilot/book.server.ts";
import { COPY_BOUNDS, COPY_SHARES } from "../wallet-watch/copy-agent.ts";
import { copyMoneyKey, parseCopyRow } from "../wallet-watch/copy-money.ts";
import { COPY_STOP_BLIND_MS, COPY_STOP_TELL_AT, copyStopKey, newCopyStop, parseCopyStop, stopOrderKey } from "../wallet-watch/copy-stop.ts";
import { WALLET_WATCH_COLLECTION } from "../wallet-watch/store.ts";
import { copyDay, copyEvents } from "./bots/copy.ts";
import { BOT_MOVES, BOT_PATHS, BOT_TRIGGER, BOTS, BotEventSchema, botHref, botIdentity, botTopic, isBotNote } from "./bots/event.ts";
import { gridDay, gridEvents } from "./bots/grid.ts";
import { careEvents, keeperDay, proCareEvents, stockKeeperEvents } from "./bots/keeper.ts";
import { pilotEvents } from "./bots/pilot.ts";
import { BOT_CARE_BOOK, BOT_GRID_BOOK, botDayOf, botDayWorth, botEventsOf, botsUnread, NO_BOT_ROWS, readBotRows } from "./bots/rows.ts";
import { DRIVE_KINDS, DRIVE_TRIGGER, FRESH_MS } from "./events.ts";
import { botNote, botWords, driveKeyboard, driveKindOf, isDriveNote } from "./note.ts";
import { keepDriveSettings } from "./settings.ts";
import { tellBot } from "./tell.ts";
import { FRESH_MS as WATCH_FRESH_MS, runDrivePass } from "./watch.ts";
import { DRIVE_WORDS } from "./words.ts";

/* Her bots in the drive — the copy with money and its own stop, «Grid Auto», the keeper of a pool, the autopilot. */

const OWNER = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const ACCOUNT = "0b7c6f0e-3c1d-4e5a-9a5b-2f1e8d7c6b5a";
const COIN = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const COIN_B = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const SOL = "So11111111111111111111111111111111111111112";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const POLICY = "9XXWyBo6o6iEqY4R1uaf2MMKovJVCGBAXNxyTtTqv8V3";
const SALE_POLICY = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
const POOL = "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6";
const NFT = "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R";
const LEADER = "GThUX1Atko4tqhN2NaiTazWSeFWMuiUvfFnyJyUghFMJ";
const T0 = Date.UTC(2026, 10, 30, 12, 0);
const MIN = 60_000;
const H = 60 * MIN;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const sig = (n) => {
  let out = "";
  let left = n;
  do {
    out = B58[left % 58] + out;
    left = Math.floor(left / 58);
  } while (left > 0);
  return `5${"K".repeat(79)}${out.padStart(8, "1")}`;
};

const order = (side, at, n, patch = {}) => ({ key: `${sig(900 + n)}:${COIN}:${side}`, side, mint: COIN, at, leaderAt: Math.floor(at / 1000) - 5, dayN: 0, amountRaw: side === "buy" ? "100000000" : "5000000", status: "ok", signature: sig(n), receivedRaw: side === "buy" ? "5000000" : "120000000", reason: null, ...patch });
const copyRow = (patch = {}) => ({
  schema: "ryntra.wallet-watch.copy-money",
  version: 1,
  cluster: "mainnet",
  owner: OWNER,
  leader: LEADER,
  sharePct: COPY_SHARES[0],
  boundPct: COPY_BOUNDS[0],
  mandate: { settings: OWNER, vault: OWNER, policy: POLICY, policySeed: "1", budget: OWNER, budgetMint: SOL, salePolicies: [SALE_POLICY], perTrade: "100000000", perDay: "1000000000", expiresAt: "1900000000", coins: [{ mint: COIN, program: TOKEN, dailyMax: "1000000000" }] },
  status: "working",
  since: new Date(T0 - 24 * H).toISOString(),
  seen: [],
  orders: [],
  lastOrderAt: null,
  updatedAt: new Date(T0 - H).toISOString(),
  ...patch,
});
const stopOf = (patch = {}) => ({ ...newCopyStop({ cluster: "mainnet", owner: OWNER, policy: POLICY, stopBps: 2500, nowIso: new Date(T0 - 24 * H).toISOString() }), ...patch });

const gridRow = (patch = {}) => ({
  v: 1,
  key: `g:mainnet:${OWNER}:10`,
  grid: { cluster: "mainnet", owner: OWNER, pool: { address: POOL, mintX: COIN, mintY: SOL, programX: TOKEN, programY: TOKEN } },
  status: "working",
  events: [],
  createdAt: T0 - 48 * H,
  updatedAt: T0 - H,
  ...patch,
});
const careRow = (events = [], patch = {}) => ({ v: 1, key: `c:mainnet:${OWNER}:3`, care: { cluster: "mainnet", owner: OWNER, pool: { address: POOL } }, status: "working", events, ...patch });
const proRow = (events = [], patch = {}) => ({ v: 1, kind: "dlmm-pro", key: `p:mainnet:${OWNER}:${NFT}`, network: "mainnet", owner: OWNER, pool: POOL, nftMint: NFT, status: "working", events, ...patch });
const keeperRow = (events = [], patch = {}) => ({ v: 1, kind: "stock-keeper", key: `k:mainnet:${OWNER}:${NFT}`, network: "mainnet", owner: OWNER, pool: POOL, nftMint: NFT, status: "working", events, ...patch });
const pilotRow = (events = [], patch = {}) => ({ v: 1, cluster: "mainnet", owner: OWNER, status: "working", events, ...patch });

const whats = (events) => events.map((event) => `${event.bot}:${event.what}`);
const valid = (events) => events.every((event) => BotEventSchema.safeParse(event).success);

/* ------------------------------------------------------------------ the event */

test("a bot's move: its shape, the switch it is told under, the page it opens", () => {
  assert.equal(WATCH_FRESH_MS, FRESH_MS, "one freshness for the mandate's moves and the bots'");
  assert.deepEqual(BOTS, ["copy", "grid", "keeper", "pilot"]);
  for (const move of BOT_MOVES) {
    const [bot, what] = move.split(":");
    const event = { bot, what, owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0 };
    assert.ok(BotEventSchema.safeParse(event).success, move);
    assert.ok(DRIVE_KINDS.includes(botTopic(event)), `${move} is told under one of her four switches`);
  }
  /* A person who muted «Bought» hears no bot's buy; «Sold» — no sale, no stuck stop; «Stopped» — no end. */
  assert.equal(botTopic({ bot: "copy", what: "bought" }), "bought");
  for (const what of ["sold", "stop_sold", "stop_stuck", "stop_blind"]) assert.equal(botTopic({ bot: "copy", what }), "sold");
  assert.equal(botTopic({ bot: "grid", what: "filled" }), "sold");
  for (const [bot, what] of [["copy", "stopped"], ["grid", "stopped"], ["grid", "ended"]]) assert.equal(botTopic({ bot, what }), "stopped");
  assert.equal(botTopic({ bot: "keeper", what: "refused" }), "paused");
  assert.equal(botTopic({ bot: "pilot", what: "go" }), "paused");
  /* A move a bot does not tell, a stray field, a wallet that is not one: nothing is told. */
  const base = { bot: "copy", what: "bought", owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0 };
  assert.equal(BotEventSchema.safeParse({ ...base, bot: "grid" }).success, false, "a grid does not «buy»");
  assert.equal(BotEventSchema.safeParse({ ...base, bot: "pilot", what: "hold" }).success, false, "the autopilot's hold is its mandate's note");
  assert.equal(BotEventSchema.safeParse({ ...base, policy: POLICY }).success, false);
  assert.equal(BotEventSchema.safeParse({ ...base, owner: "nope" }).success, false);
  assert.equal(BotEventSchema.safeParse({ ...base, signature: "short" }).success, false);

  assert.equal(botHref({ bot: "copy" }), "/bots/copy");
  assert.equal(botHref({ bot: "grid" }), "/bots/grid");
  assert.equal(botHref({ bot: "pilot" }), "/bots/autopilot");
  assert.equal(botHref({ bot: "keeper", pool: POOL }), `/pool/${POOL}`);
  assert.equal(botHref({ bot: "keeper" }), "/earn");
  /* The pages are the terminal's own. */
  const shelves = readFileSync(new URL("../../terminal/shell/shelves.ts", import.meta.url), "utf8");
  assert.match(shelves, /POOL_PATH = '\/pool'/);
  assert.equal(BOT_PATHS.pool, "/pool");
  for (const page of ["copy", "grid", "autopilot"]) assert.ok(readFileSync(new URL(`../../app/(terminal)/bots/${page}/page.tsx`, import.meta.url), "utf8").length > 0, page);
});

test("the identity: a transaction once; a notice once by its mark; a bot's note is the drive's, with the link alone", () => {
  const base = { bot: "copy", cluster: "mainnet", ref: POLICY, what: "bought", at: T0 };
  assert.equal(botIdentity({ ...base, signature: sig(1) }), `agent-drive:bot:copy:mainnet:${sig(1)}`);
  assert.equal(botIdentity({ ...base, signature: sig(1), at: T0 + 5 }), botIdentity({ ...base, signature: sig(1) }), "the same transaction, whenever it is seen");
  assert.equal(botIdentity({ ...base, what: "stop_stuck", mark: COIN }), `agent-drive:bot:copy:mainnet:${POLICY}:stop_stuck:${COIN}`);
  assert.equal(botIdentity({ ...base, what: "stop_stuck", mark: COIN, at: T0 + 10 * MIN }), botIdentity({ ...base, what: "stop_stuck", mark: COIN }), "a notice once, whatever the try");
  assert.equal(botIdentity({ ...base, bot: "pilot", what: "go" }), `agent-drive:bot:pilot:mainnet:${POLICY}:go:${T0}`);
  assert.notEqual(botIdentity({ ...base, bot: "pilot", what: "go", at: T0 + 1 }), botIdentity({ ...base, bot: "pilot", what: "go" }));
  /* Never a mandate's identity: «agent-drive:bought:…» is the agent's own trade. */
  assert.ok(BOT_TRIGGER.startsWith(DRIVE_TRIGGER));
  const note = { triggerId: botIdentity({ ...base, signature: sig(1) }), href: "/bots/copy", locale: "en" };
  assert.ok(isDriveNote(note) && isBotNote(note));
  assert.equal(isBotNote({ triggerId: `agent-drive:bought:mainnet:${sig(1)}` }), false);
  assert.equal(driveKindOf(note), null, "no mandate's kind is read from a bot's identity");
  const link = { text: "Open my bot", url: "https://ryntra.io/bots/copy" };
  assert.deepEqual(driveKeyboard(note, link, "https://ryntra.io"), [[link]], "no «Pause buying» of a mandate under a bot's note");
});

/* ------------------------------------------------------------------ the copy with money */

test("the copy: a buy and a sale after the leader — each once, only while fresh; a miss or a failure is not told", () => {
  const row = copyRow({
    orders: [
      order("buy", T0 - 5 * MIN, 1),
      order("sell", T0 - 3 * MIN, 2),
      order("buy", T0 - FRESH_MS - MIN, 3),
      order("buy", T0 - 2 * MIN, 4, { status: "failed" }),
      order("buy", T0 - 2 * MIN, 5, { status: "missed", signature: null, missed: "late", amountRaw: "0" }),
      order("sell", T0 - MIN, 6, { status: "sent" }),
      order("buy", T0 + 5 * MIN, 7),
    ],
  });
  assert.ok(parseCopyRow(row), "the fixture is a copy's record");
  const events = copyEvents(row, null, T0);
  assert.deepEqual(whats(events), ["copy:bought", "copy:sold"]);
  assert.ok(valid(events));
  assert.deepEqual({ signature: events[0].signature, coin: events[0].coin, spentRaw: events[0].spentRaw, ref: events[0].ref, owner: events[0].owner }, { signature: sig(1), coin: { mint: COIN, symbol: null }, spentRaw: "100000000", ref: POLICY, owner: OWNER });
  assert.equal(events[1].gotRaw, "120000000");
  /* A minute later the same two, with the same identities: the engine's claim tells each once. */
  assert.deepEqual(copyEvents(row, null, T0 + MIN).map(botIdentity), events.map(botIdentity));
  /* Past the window they are history. */
  assert.deepEqual(copyEvents(row, null, T0 + FRESH_MS).filter((event) => event.at < T0), []);
  assert.deepEqual(copyDay(row, T0 - 24 * H, T0), { buys: 2, sells: 1 }, "the day counts what landed in it");
});

test("the copy's own stop: its sale is told once, with what the coins cost — from its record, or plainly when it was not read", () => {
  const stopSale = order("sell", T0 - 4 * MIN, 8, { key: stopOrderKey(COIN, T0 - 4 * MIN), leaderAt: 0, amountRaw: "5000000", receivedRaw: "70000000" });
  const row = copyRow({ orders: [stopSale] });
  assert.ok(parseCopyRow(row));
  const stop = stopOf({ out: [COIN], sold: [{ mint: COIN, at: stopSale.at, soldRaw: "5000000", gotRaw: "70000000", costRaw: "100000000", signature: sig(8) }] });
  assert.ok(parseCopyStop(stop), "the fixture is a stop's record");
  /* Folded into the stop's record: one note, with the cost. */
  const told = copyEvents(row, stop, T0);
  assert.deepEqual(whats(told), ["copy:stop_sold"]);
  assert.ok(valid(told));
  assert.deepEqual({ costRaw: told[0].costRaw, gotRaw: told[0].gotRaw, signature: told[0].signature }, { costRaw: "100000000", gotRaw: "70000000", signature: sig(8) });
  /* Landed, not folded yet: the next minute's to tell — never as the leader's sale. */
  assert.deepEqual(copyEvents(row, stopOf(), T0), []);
  /* The stop's record not read: said from the copy's row, the cost left out — and it is the same note (one identity). */
  const plain = copyEvents(row, undefined, T0);
  assert.deepEqual(whats(plain), ["copy:stop_sold"]);
  assert.equal(plain[0].costRaw, null);
  assert.equal(botIdentity(plain[0]), botIdentity(told[0]));
  /* An old sale of the stop is history. */
  assert.deepEqual(copyEvents(copyRow(), stopOf({ sold: [{ mint: COIN, at: T0 - FRESH_MS - MIN, soldRaw: "1", gotRaw: "1", costRaw: "2", signature: sig(9) }] }), T0), []);
});

test("the stop cannot sell: told once, when its tries in a row reach three", () => {
  const row = copyRow();
  const tries = (n, at) => stopOf({ tries: { [COIN]: { n, at } } });
  assert.equal(COPY_STOP_TELL_AT, 3);
  assert.deepEqual(copyEvents(row, tries(1, T0 - MIN), T0), []);
  assert.deepEqual(copyEvents(row, tries(2, T0 - MIN), T0), []);
  const third = copyEvents(row, tries(3, T0 - MIN), T0);
  assert.deepEqual(whats(third), ["copy:stop_stuck"]);
  assert.ok(valid(third));
  assert.deepEqual(third[0].coin, { mint: COIN, symbol: null });
  /* The fourth, the sixth, the tenth try: the same notice — its identity does not move with the tries. */
  for (const [n, at] of [[4, T0 + 9 * MIN], [6, T0 + 30 * MIN], [10, T0 + 5 * H]]) {
    const again = copyEvents(row, tries(n, at), at + MIN);
    assert.deepEqual(again.map(botIdentity), third.map(botIdentity), `try ${n}`);
  }
  /* Another coin is another notice; a copy that stopped has no stop at work. */
  assert.notEqual(botIdentity(copyEvents(row, stopOf({ tries: { [COIN_B]: { n: 3, at: T0 - MIN } } }), T0)[0]), botIdentity(third[0]));
  assert.deepEqual(copyEvents(copyRow({ status: "stopped", updatedAt: new Date(T0 - 5 * H).toISOString() }), tries(3, T0 - MIN), T0), []);
});

test("a coin's price unread: told once when the stretch reaches thirty minutes, not before and not for ever", () => {
  const row = copyRow();
  const since = T0 - COPY_STOP_BLIND_MS;
  const blind = stopOf({ blind: { [COIN]: since } });
  assert.deepEqual(copyEvents(row, blind, T0 - MIN), [], "twenty-nine minutes: not yet");
  const told = copyEvents(row, blind, T0);
  assert.deepEqual(whats(told), ["copy:stop_blind"]);
  assert.ok(valid(told));
  assert.equal(told[0].minutes, 30);
  /* While the stretch lasts, the same notice; long after, nothing — it was told when it was news. */
  assert.deepEqual(copyEvents(row, blind, T0 + 10 * MIN).map(botIdentity), told.map(botIdentity));
  assert.deepEqual(copyEvents(row, blind, T0 + FRESH_MS + MIN), []);
  /* The price read again and went unread again: a new stretch is its own notice. */
  const later = copyEvents(row, stopOf({ blind: { [COIN]: since + 2 * H } }), T0 + 2 * H);
  assert.notEqual(botIdentity(later[0]), botIdentity(told[0]));
});

test("the copy's end: told once", () => {
  const ended = copyRow({ status: "stopped", updatedAt: new Date(T0 - 2 * MIN).toISOString() });
  const told = copyEvents(ended, null, T0);
  assert.deepEqual(whats(told), ["copy:stopped"]);
  assert.ok(valid(told));
  /* The record rewritten later (the rest taken home) is the same end. */
  const rewritten = copyEvents(copyRow({ status: "stopped", updatedAt: new Date(T0 + 10 * MIN).toISOString() }), null, T0 + 11 * MIN);
  assert.equal(botIdentity(rewritten[0]), botIdentity(told[0]));
  assert.deepEqual(copyEvents(copyRow({ status: "stopped", updatedAt: new Date(T0 - 3 * H).toISOString() }), null, T0), [], "an old end is history");
  assert.deepEqual(copyEvents(copyRow(), null, T0), [], "a copy at work with nothing new says nothing");
});

/* ------------------------------------------------------------------ the grid */

test("the grid's stop under the band: told once — every order off, nothing sold — and never as a level that filled", () => {
  const at = T0 - 60_000;
  const row = gridRow({ events: [{ at, did: "cancelled", side: "ask", signature: null, why: null }, { at, did: "cancelled", side: "bid", signature: null, why: null }, { at, did: "halted", side: null, signature: null, why: "the price is under her stop" }] });
  const told = gridEvents(row, T0);
  assert.deepEqual(told.map((event) => event.what), ["halted"]);
  assert.equal(botTopic(told[0]), "stopped");
  assert.equal(botIdentity(told[0]), botIdentity({ ...told[0], at: at + 5 }), "once for the grid, whatever the minute it is read in");
  assert.deepEqual(gridEvents({ ...row, events: row.events.map((event) => ({ ...event, at: T0 - 2 * 3_600_000 })) }, T0), [], "an old one is history");
  for (const lang of ["en", "uk"]) {
    const note = botWords(told[0], lang);
    assert.ok(note.title && note.reason, lang);
  }
  assert.match(botWords(told[0], "en").reason, /nothing was sold/);
  assert.match(botWords(told[0], "uk").reason, /нічого не продано/);
});


test("the grid: a level filled — one note a round; placing and refusals are not told; its stop and its end once", () => {
  const at = T0 - 3 * MIN;
  const row = gridRow({
    events: [
      { at: T0 - 2 * H, did: "collected", side: null, signature: sig(20), why: null },
      { at, did: "landed", side: null, signature: null, why: null },
      { at, did: "collected", side: null, signature: sig(21), why: null },
      { at, did: "placed", side: "bid", signature: sig(22), why: null },
      { at, did: "landed", side: "ask", signature: sig(23), why: null },
      { at: T0 - MIN, did: "refused", side: "ask", signature: null, why: "the price moved" },
      { at: T0 - MIN, did: "unknown", side: null, signature: null, why: "rpc" },
    ],
  });
  const told = gridEvents(row, T0);
  assert.deepEqual(whats(told), ["grid:filled"], "two orders collected in one round are one note");
  assert.ok(valid(told));
  assert.deepEqual({ at: told[0].at, signature: told[0].signature, coin: told[0].coin, ref: told[0].ref }, { at, signature: sig(21), coin: { mint: COIN, symbol: null }, ref: row.key });
  assert.equal(gridDay(row, T0 - 24 * H, T0), 2, "the day counts both rounds");
  /* A collect seen landed, without its transaction: told by the grid and the round. */
  const flight = gridEvents(gridRow({ events: [{ at, did: "landed", side: null, signature: null, why: null }] }), T0);
  assert.equal(botIdentity(flight[0]), `agent-drive:bot:grid:mainnet:${row.key}:filled:${at}`);

  const stopped = gridEvents(gridRow({ status: "stopped", updatedAt: T0 - MIN }), T0);
  assert.deepEqual(whats(stopped), ["grid:stopped"]);
  assert.ok(valid(stopped));
  /* The rest taken home later rewrites the record: the same stop. A new grid on the same vault is another. */
  assert.equal(botIdentity(gridEvents(gridRow({ status: "stopped", updatedAt: T0 + 20 * MIN }), T0 + 21 * MIN)[0]), botIdentity(stopped[0]));
  assert.notEqual(botIdentity(gridEvents(gridRow({ status: "stopped", updatedAt: T0 - MIN, createdAt: T0 - H }), T0)[0]), botIdentity(stopped[0]));
  assert.deepEqual(whats(gridEvents(gridRow({ status: "expired", updatedAt: T0 - MIN }), T0)), ["grid:ended"]);
  for (const status of ["signing", "partial", "working", "stopping", "checking"]) assert.deepEqual(gridEvents(gridRow({ status, updatedAt: T0 - MIN }), T0), [], status);
  assert.deepEqual(gridEvents(gridRow({ status: "stopped", updatedAt: T0 - 2 * H }), T0), [], "an old stop is history");
});

/* ------------------------------------------------------------------ the keeper */

test("the keeper: the range moved, the money taken out — each once; a refusal only at the start of a run; fees wait for the day", () => {
  const care = careRow([
    { at: T0 - 20 * MIN, kind: "claim", valueInY: 0.01, signature: sig(30) },
    { at: T0 - 10 * MIN, kind: "rebalance", valueInY: 0, signature: sig(31) },
    { at: T0 - 5 * MIN, kind: "exit", valueInY: 0, signature: sig(32) },
  ]);
  const told = careEvents(care, T0);
  assert.deepEqual(whats(told), ["keeper:moved", "keeper:out"]);
  assert.ok(valid(told));
  assert.deepEqual({ why: told[0].why, pool: told[0].pool, signature: told[0].signature, ref: told[0].ref }, { why: "price", pool: POOL, signature: sig(31), ref: care.key });
  assert.equal(told[1].why, "stop");
  assert.deepEqual(keeperDay(care.events, T0 - 24 * H, T0), { moves: 1, outs: 1, fees: 1 });

  /* The stock pool's keeper: narrow for the open exchange, wide for the closed one, out of the way. */
  const stock = stockKeeperEvents(keeperRow([{ at: T0 - 9 * MIN, kind: "narrow", signature: sig(33) }, { at: T0 - 6 * MIN, kind: "wide", signature: sig(34) }, { at: T0 - 3 * MIN, kind: "pull", signature: sig(35) }, { at: T0 - MIN, kind: "claim", signature: sig(36) }]), T0);
  assert.deepEqual(stock.map((event) => `${event.what}:${event.why}`), ["moved:narrow", "moved:wide", "out:aside"]);
  assert.ok(valid(stock));
  assert.deepEqual(whats(proCareEvents(proRow([{ at: T0 - MIN, kind: "exit", valueInY: 1.2, signature: sig(37) }]), T0)), ["keeper:out"]);

  /* A run of refusals — the care comes back every few minutes — is one note; a move that went ends the run. */
  const run = careRow([
    { at: T0 - 28 * MIN, kind: "refused", valueInY: 0, signature: null },
    { at: T0 - 19 * MIN, kind: "refused", valueInY: 0, signature: null },
    { at: T0 - 10 * MIN, kind: "refused", valueInY: 0, signature: sig(38) },
  ]);
  const refused = careEvents(run, T0);
  assert.deepEqual(whats(refused), ["keeper:refused"]);
  assert.equal(refused[0].at, T0 - 28 * MIN);
  assert.ok(valid(refused));
  const two = careEvents(careRow([...run.events, { at: T0 - 5 * MIN, kind: "rebalance", valueInY: 0, signature: sig(39) }, { at: T0 - MIN, kind: "refused", valueInY: 0, signature: null }]), T0);
  assert.deepEqual(whats(two), ["keeper:refused", "keeper:moved", "keeper:refused"]);
  assert.equal(new Set(two.map(botIdentity)).size, 3);
  /* The run began before the window: its later refusals are not news. */
  assert.deepEqual(careEvents(careRow([{ at: T0 - 2 * H, kind: "refused", valueInY: 0, signature: null }, { at: T0 - MIN, kind: "refused", valueInY: 0, signature: null }]), T0), []);
});

/* ------------------------------------------------------------------ the autopilot */

test("the autopilot: only its pause lifted is told here — its hold and its end are its mandate's notes already", () => {
  const row = pilotRow([
    { at: T0 - 20 * MIN, what: "start" },
    { at: T0 - 15 * MIN, what: "hold", why: "market", fallBps: 900 },
    { at: T0 - 10 * MIN, what: "drift", parts: ["trade"] },
    { at: T0 - 5 * MIN, what: "go" },
    { at: T0 - MIN, what: "stopped" },
  ]);
  const told = pilotEvents(row, T0);
  assert.deepEqual(whats(told), ["pilot:go"]);
  assert.ok(valid(told));
  assert.deepEqual(pilotEvents(pilotRow([{ at: T0 - 2 * H, what: "go" }]), T0), []);
  /* The hold is the mandate's own pause, in the drive's words since before: no second note for one piece of news. */
  assert.equal(DRIVE_WORDS.en.pause_market, "SOL fell sharply");
  assert.match(readFileSync(new URL("../pilot/service.server.ts", import.meta.url), "utf8"), /hold: \(policy, why, now\) => setHold\(store, network, policy, why, now\)/);
});

/* ------------------------------------------------------------------ the words */

test("every move is said in English and in Ukrainian: short, plain, no promise, no coin of ours, no technical word", () => {
  const coin = { mint: COIN, symbol: "JUP" };
  const samples = {
    "copy:bought": { coin, spentRaw: "100000000", signature: sig(1) },
    "copy:sold": { coin, gotRaw: "120000000", signature: sig(2) },
    "copy:stop_sold": { coin, costRaw: "100000000", gotRaw: "70000000", signature: sig(3) },
    "copy:stop_stuck": { coin, mark: COIN },
    "copy:stop_blind": { coin, mark: `${COIN}:1`, minutes: 30 },
    "copy:stopped": { mark: "end" },
    "grid:filled": { coin, signature: sig(4) },
    "grid:stopped": { mark: "1" },
    "grid:ended": { mark: "1" },
    "grid:halted": { mark: "halted:1" },
    "keeper:moved": { why: "price", pool: POOL, signature: sig(5) },
    "keeper:out": { why: "stop", pool: POOL, signature: sig(6) },
    "keeper:refused": { pool: POOL },
    "pilot:go": {},
  };
  assert.deepEqual(Object.keys(samples).sort(), [...BOT_MOVES].sort(), "a sample for every move a bot tells");
  const lines = [];
  for (const [move, extra] of Object.entries(samples)) {
    const [bot, what] = move.split(":");
    const event = BotEventSchema.parse({ bot, what, owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0, ...extra });
    const en = botWords(event, "en");
    const uk = botWords(event, "uk");
    for (const [lang, said] of [["en", en], ["uk", uk]]) {
      assert.ok(said.title.length > 0 && said.title.length <= 60, `${move} ${lang} title: ${said.title}`);
      assert.ok(said.reason.length > 0 && said.reason.length <= 80, `${move} ${lang} line: ${said.reason}`);
      assert.doesNotMatch(`${said.title} ${said.reason}`, /undefined|null|NaN|\[object/u, move);
      lines.push(`${said.title} ${said.reason}`);
    }
    assert.notEqual(en.title, uk.title, move);
    assert.match(uk.title, /[А-Яа-яІіЇїЄєҐґ]/u, `${move}: Ukrainian in Ukrainian`);
    assert.doesNotMatch(en.title, /[А-Яа-яІіЇїЄєҐґ]/u, `${move}: English in English`);
  }
  const all = lines.join("\n");
  assert.doesNotMatch(all, /policy|mandate|DLMM|vault|signature|\bid\b|RPC|мандат|політик|підпис/iu, "no technical word");
  assert.doesNotMatch(all, /profit|guarantee|x1000|\bearn|прибут|гарант|заробі/iu, "no promise");
  assert.doesNotMatch(all, /\bRYN\b|\$RYN/u, "no coin of ours");

  /* The lines themselves, as she reads them. */
  const say = (move, extra, lang = "en") => botWords(BotEventSchema.parse({ bot: move.split(":")[0], what: move.split(":")[1], owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0, ...extra }), lang);
  assert.deepEqual(say("copy:bought", samples["copy:bought"]), { title: "Your copy bought JUP", reason: "Spent 0.1 SOL" });
  assert.deepEqual(say("copy:sold", samples["copy:sold"]), { title: "Your copy sold JUP", reason: "0.12 SOL came back · after the wallet you copy" });
  assert.deepEqual(say("copy:sold", { coin, gotRaw: null }), { title: "Your copy sold JUP", reason: "After the wallet you copy" });
  assert.deepEqual(say("copy:stop_sold", samples["copy:stop_sold"]), { title: "Your stop sold JUP", reason: "0.1 → 0.07 SOL · your copy does not buy it again" });
  assert.deepEqual(say("copy:stop_sold", { coin, costRaw: null, gotRaw: "70000000" }), { title: "Your stop sold JUP", reason: "Your copy does not buy it again" });
  assert.deepEqual(say("copy:stop_stuck", samples["copy:stop_stuck"]), { title: "Your stop cannot sell JUP", reason: "It keeps trying · take it home with Stop" });
  assert.deepEqual(say("copy:stop_blind", samples["copy:stop_blind"]), { title: "Your stop cannot see the price of JUP", reason: "30 minutes now · take the coin home with Stop" });
  assert.deepEqual(say("copy:stopped", samples["copy:stopped"]), { title: "Your copy stopped", reason: "It repeats no more trades" });
  assert.deepEqual(say("grid:filled", samples["grid:filled"]), { title: "Your grid filled a level", reason: "JUP · the grid works on" });
  assert.deepEqual(say("grid:filled", { coin: { mint: COIN, symbol: null } }), { title: "Your grid filled a level", reason: "JUPy… · the grid works on" });
  assert.deepEqual(say("grid:stopped", samples["grid:stopped"]), { title: "Your grid stopped", reason: "It places no new orders" });
  assert.deepEqual(say("grid:ended", samples["grid:ended"]), { title: "Your grid’s term is over", reason: "It places no new orders" });
  assert.deepEqual(say("keeper:moved", samples["keeper:moved"]), { title: "Your pool keeper moved your range", reason: "Back around the price" });
  assert.equal(say("keeper:moved", { why: "narrow" }).reason, "Narrower while the market is open");
  assert.equal(say("keeper:moved", { why: "wide" }).reason, "Wider while the market is closed");
  assert.deepEqual(say("keeper:out", samples["keeper:out"]), { title: "Your pool keeper took your money out of the pool", reason: "The price went under your stop" });
  assert.equal(say("keeper:out", { why: "aside" }).reason, "By your rule · out of the way for now");
  assert.deepEqual(say("keeper:refused", samples["keeper:refused"]), { title: "Your pool keeper could not make its move", reason: "It tries again" });
  assert.deepEqual(say("pilot:go", {}), { title: "Your autopilot is buying again", reason: "Its pause is over" });
  assert.deepEqual(say("copy:bought", samples["copy:bought"], "uk"), { title: "Твоя копія купила JUP", reason: "Витрачено 0,1 SOL" });
  assert.deepEqual(say("copy:stop_stuck", samples["copy:stop_stuck"], "uk"), { title: "Твій стоп не може продати JUP", reason: "Він пробує далі · забери її додому кнопкою «Стоп»" });
  assert.deepEqual(say("copy:stop_blind", samples["copy:stop_blind"], "uk"), { title: "Твій стоп не бачить ціни на JUP", reason: "Уже 30 хвилин · забери монету додому кнопкою «Стоп»" });
  assert.deepEqual(say("keeper:moved", samples["keeper:moved"], "uk"), { title: "Твій доглядач пулу пересунув діапазон", reason: "Знову довкола ціни" });

  const note = botNote(BotEventSchema.parse({ bot: "keeper", what: "moved", owner: OWNER, cluster: "mainnet", ref: "c:1", at: T0, why: "price", pool: POOL, signature: sig(5) }), "id", "uk", T0);
  assert.deepEqual({ href: note.href, cta: note.cta, title: note.title, en: note.text.en.title }, { href: `/pool/${POOL}`, cta: "Відкрити пул", title: "Твій доглядач пулу пересунув діапазон", en: "Your pool keeper moved your range" });
  assert.equal(botNote(BotEventSchema.parse({ bot: "copy", what: "stopped", owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0 }), "id2", "en", T0).cta, "Open my bot");
});

/* ------------------------------------------------------------------ the telling */

const telegramFake = () => {
  const sent = [];
  return {
    sent,
    telegram: {
      accountByWallet: async (_chain, address) => (address === OWNER ? ACCOUNT : null),
      chatLocale: async () => null,
      send: async (chatId, text, keyboard) => {
        sent.push({ chatId, text, keyboard });
        return { message_id: sent.length };
      },
      buttons: () => [[{ text: "not the drive's", url: "https://example.invalid" }]],
    },
  };
};

async function stand() {
  const store = createMemoryGuardStore();
  await store.collection("notificationChannels").set(ACCOUNT, { schema: "ryntra.notification-channel", schemaVersion: "1.0.0", version: 0, accountId: ACCOUNT, telegramId: 700000001, username: "owner", connectedAt: new Date(T0).toISOString() });
  return store;
}

test("telling a bot's move: once, under her switch, to Telegram with the link to the bot alone", async () => {
  const store = await stand();
  const { sent, telegram } = telegramFake();
  const event = { bot: "copy", what: "stop_stuck", owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0, mark: COIN, coin: { mint: COIN, symbol: "JUP" } };
  const deliver = (rows, atMs) => deliverOutbox(store, atMs, { telegram });
  const first = await tellBot(store, event, { clock: () => T0, deliver });
  assert.equal(first.told, true);
  assert.equal(first.rows.length, 2, "Telegram and the phone");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, "Ryntra\nYour stop cannot sell JUP\nIt keeps trying · take it home with Stop");
  assert.deepEqual(sent[0].keyboard, [[{ text: "Open my bot", url: "https://ryntra.io/bots/copy" }]]);
  /* The next minute, the next try: told before. */
  assert.deepEqual(await tellBot(store, { ...event, at: T0 + 10 * MIN }, { clock: () => T0 + 11 * MIN, deliver }), { told: false, why: "told-before", card: null });
  assert.equal(sent.length, 1);
  assert.equal((await listInbox(store, OWNER)).length, 1);
  /* Not a bot's move: nothing. */
  assert.deepEqual(await tellBot(store, { ...event, what: "exploded" }, { clock: () => T0 }), { told: false, why: "invalid", card: null });
  assert.deepEqual(await tellBot(store, { kind: "bought" }, { clock: () => T0 }), { told: false, why: "invalid", card: null });

  /* «Sold» off: her stop's troubles are kept quiet — and not claimed, so she hears them if she turns it back on in time. */
  const quiet = await stand();
  await keepDriveSettings(quiet, OWNER, { topics: { sold: false } }, T0);
  assert.deepEqual(await tellBot(quiet, event, { clock: () => T0 }), { told: false, why: "muted", card: null });
  assert.equal((await listInbox(quiet, OWNER)).length, 0);
  assert.equal((await tellBot(quiet, { bot: "copy", what: "bought", owner: OWNER, cluster: "mainnet", ref: POLICY, at: T0, signature: sig(1), coin: { mint: COIN, symbol: null }, spentRaw: "1000000" }, { clock: () => T0 })).told, true, "«Bought» is still on");
  await keepDriveSettings(quiet, OWNER, { topics: { sold: true } }, T0 + MIN);
  assert.equal((await tellBot(quiet, event, { clock: () => T0 + MIN })).told, true);
});

/* ------------------------------------------------------------------ the records and the pass */

async function withBots(store) {
  const watch = store.versioned(WALLET_WATCH_COLLECTION);
  const row = copyRow({ orders: [order("buy", T0 - 5 * MIN, 1), order("sell", T0 - 3 * MIN, 2)] });
  await watch.set(copyMoneyKey("mainnet", POLICY), row);
  await watch.set(copyStopKey("mainnet", POLICY), stopOf({ tries: { [COIN]: { n: 3, at: T0 - 2 * MIN } } }));
  await store.collection(BOT_GRID_BOOK).set(`g:mainnet:${OWNER}:10`, gridRow({ events: [{ at: T0 - 4 * MIN, did: "collected", side: null, signature: sig(21), why: null }] }));
  /* The grid's own bookkeeping beside its rows is never read as a grid. */
  await store.collection(BOT_GRID_BOOK).set(`t:g:mainnet:${OWNER}:10:1`, { at: T0 });
  const care = store.collection(BOT_CARE_BOOK);
  await care.set(`c:mainnet:${OWNER}:3`, careRow([{ at: T0 - 6 * MIN, kind: "rebalance", valueInY: 0, signature: sig(31) }]));
  await care.set(`p:mainnet:${OWNER}:${NFT}`, proRow([{ at: T0 - 7 * MIN, kind: "exit", valueInY: 1, signature: sig(37) }]));
  await care.set(`k:mainnet:${OWNER}:${NFT}`, keeperRow([{ at: T0 - 8 * MIN, kind: "narrow", signature: sig(33) }]));
  await care.set(`p:mainnet:cursor`, { at: T0 });
  await store.collection(PILOT_BOOK).set(`p:mainnet:${OWNER}`, pilotRow([{ at: T0 - 9 * MIN, what: "go" }]));
  /* Another network's bot is not this pass's. */
  await store.collection(PILOT_BOOK).set(`p:devnet:${OTHER}`, pilotRow([{ at: T0 - 9 * MIN, what: "go" }], { cluster: "devnet", owner: OTHER }));
}

const down = (store, name, what = "collection") => ({
  ...store,
  [what]: (asked) => (asked === name ? { ...store[what](asked), valuesWithPrefix: async () => Promise.reject(new Error("the store did not answer")) } : store[what](asked)),
});

test("the records: seven reads by prefix, each bot's own; the names are the engines' own", async () => {
  const store = await stand();
  await withBots(store);
  const rows = await readBotRows(store, "mainnet");
  assert.deepEqual({ copies: rows.copies.length, stops: rows.stops.size, grids: rows.grids.length, cares: rows.cares.length, pros: rows.pros.length, keepers: rows.keepers.length, pilots: rows.pilots.length }, { copies: 1, stops: 1, grids: 1, cares: 1, pros: 1, keepers: 1, pilots: 1 });
  assert.equal(botsUnread(rows), 0);
  assert.equal(botsUnread(NO_BOT_ROWS), 7);
  assert.deepEqual(whats(botEventsOf(rows, T0)).sort(), ["copy:bought", "copy:sold", "copy:stop_stuck", "grid:filled", "keeper:moved", "keeper:moved", "keeper:out", "pilot:go"]);
  assert.deepEqual(botEventsOf(NO_BOT_ROWS, T0), []);
  /* A record that is not its bot's tells nothing and stops nobody. */
  assert.deepEqual(whats(botEventsOf({ ...NO_BOT_ROWS, grids: [{ nonsense: true }, rows.grids[0]] }, T0)), ["grid:filled"]);

  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  assert.match(read("../grid-auto/service.server.ts"), new RegExp(`GRID_AUTO_BOOK = "${BOT_GRID_BOOK}"`));
  assert.match(read("../care/service.server.ts"), new RegExp(`CARE_BOOK = "${BOT_CARE_BOOK}"`));
  assert.match(read("../grid-auto/service.server.ts"), /valuesWithPrefix\(`g:\$\{gate\.network\}:`\)/);
  assert.match(read("../care/service.server.ts"), /`c:\$\{cluster\}:\$\{owner\}:\$\{vaultIndex\}`/);
  assert.match(read("../earn-pro/care.ts"), /`p:\$\{network\}:\$\{owner\}:\$\{nftMint\}`/);
  assert.match(read("../care/stock-keeper-book.ts"), /`k:\$\{network\}:\$\{owner\}:\$\{nftMint\}`/);
  assert.match(read("../pilot/book.server.ts"), /`p:\$\{cluster\}:\$\{owner\}`/);

  /* One bot's store down: its part is not read, the others are. */
  const noGrid = await readBotRows(down(store, BOT_GRID_BOOK), "mainnet");
  assert.equal(noGrid.grids, null);
  assert.equal(botsUnread(noGrid), 1);
  assert.equal(noGrid.copies.length, 1);
  const noWatch = await readBotRows(down(store, WALLET_WATCH_COLLECTION, "versioned"), "mainnet");
  assert.deepEqual([noWatch.copies, noWatch.stops], [null, null]);
  assert.equal(noWatch.grids.length, 1);
});

test("the pass: her bots' moves after the mandate's — each told once, in her words, with the coin named", async () => {
  const store = await stand();
  await withBots(store);
  const { sent, telegram } = telegramFake();
  const mandate = { v: 1, cluster: "mainnet", record: { owner: OWNER, settings: OWNER, vault: OWNER, policy: SALE_POLICY, budget: OWNER, perTrade: "500000000", perDay: "1000000000", expiresAt: "0" }, strategy: "steady", said: null, receiveMint: COIN_B, status: "working", trades: [{ at: T0 - MIN, status: "ok", signature: sig(50), spentRaw: "500000000", receivedRaw: "1000", reason: null }], createdAt: T0 - 24 * H, updatedAt: T0 - H };
  const asked = [];
  const deps = (clock, book = [mandate]) => ({
    store,
    cluster: "mainnet",
    clock: () => clock,
    book: async () => book,
    sales: async () => [],
    frozen: async () => new Set(),
    symbols: async (mints) => {
      asked.push(...mints);
      return { [COIN]: "JUP", [COIN_B]: "BONK" };
    },
    deliver: (rows, atMs) => deliverOutbox(store, atMs, { telegram }),
  });
  const pass = await runDrivePass(deps(T0));
  assert.deepEqual({ mandates: pass.mandates, bots: pass.bots, told: pass.told, failed: pass.failed }, { mandates: 1, bots: 8, told: 9, failed: 0 });
  assert.deepEqual([...new Set(asked)].sort(), [COIN, COIN_B].sort(), "the coins of the mandate and of the bots, named in one ask");
  const titles = sent.map((message) => message.text.split("\n")[1]);
  assert.equal(titles[0], "Your agent bought BONK", "the mandate's own note first");
  assert.deepEqual(titles.slice(1).sort(), [
    "Your autopilot is buying again",
    "Your copy bought JUP",
    "Your copy sold JUP",
    "Your grid filled a level",
    "Your pool keeper moved your range",
    "Your pool keeper moved your range",
    "Your pool keeper took your money out of the pool",
    "Your stop cannot sell JUP",
  ]);
  /* A mandate's note keeps its two buttons; a bot's has its link alone, to its own page. */
  assert.equal(sent[0].keyboard.length, 2);
  const stuck = sent.find((message) => message.text.includes("cannot sell"));
  assert.deepEqual(stuck.keyboard, [[{ text: "Open my bot", url: "https://ryntra.io/bots/copy" }]]);
  assert.deepEqual(sent.find((message) => message.text.includes("took your money out")).keyboard, [[{ text: "Open my pool", url: `https://ryntra.io/pool/${POOL}` }]]);
  assert.deepEqual(sent.find((message) => message.text.includes("grid filled")).keyboard, [[{ text: "Open my bot", url: "https://ryntra.io/bots/grid" }]]);
  assert.deepEqual(sent.find((message) => message.text.includes("autopilot")).keyboard, [[{ text: "Open my bot", url: "https://ryntra.io/bots/autopilot" }]]);

  /* The next minute: the same records, nothing told twice — never a message a minute. */
  const again = await runDrivePass(deps(T0 + MIN));
  assert.deepEqual({ bots: again.bots, told: again.told, quiet: again.quiet }, { bots: 8, told: 0, quiet: 0 });
  assert.equal(sent.length, 9);
  /* Past the window they are no longer looked at. */
  assert.equal((await runDrivePass(deps(T0 + FRESH_MS + MIN, []))).bots, 0);
});

test("the pass: one bot's store down stops neither the other bots nor the mandate's note", async () => {
  const mandate = { v: 1, cluster: "mainnet", record: { owner: OWNER, settings: OWNER, vault: OWNER, policy: SALE_POLICY, budget: OWNER, perTrade: "500000000", perDay: "1000000000", expiresAt: "0" }, strategy: "steady", said: null, receiveMint: COIN_B, status: "working", trades: [{ at: T0 - MIN, status: "ok", signature: sig(50), spentRaw: "500000000", receivedRaw: "1000", reason: null }], createdAt: T0 - 24 * H, updatedAt: T0 - H };
  const deps = (store, extra = {}) => ({ store, cluster: "mainnet", clock: () => T0, book: async () => [mandate], sales: async () => [], frozen: async () => new Set(), symbols: async () => ({}), ...extra });
  const titlesOf = async (store) => (await listInbox(store, OWNER)).map((note) => note.text.en.title).sort();

  /* The grid's book does not answer: everything but the grid is told, and the pass says one part failed. */
  const a = await stand();
  await withBots(a);
  const noGrid = await runDrivePass(deps(down(a, BOT_GRID_BOOK)));
  assert.deepEqual({ bots: noGrid.bots, told: noGrid.told, failed: noGrid.failed }, { bots: 7, told: 8, failed: 1 });
  assert.ok(!(await titlesOf(a)).includes("Your grid filled a level"));
  assert.ok((await titlesOf(a)).includes("Your agent bought coin DezX…"));
  /* The next minute it answers: the grid's fill is still news, and nothing else is told again. */
  const healed = await runDrivePass(deps(a));
  assert.deepEqual({ told: healed.told, failed: healed.failed }, { told: 1, failed: 0 });
  assert.ok((await titlesOf(a)).includes("Your grid filled a level"));

  /* The copies' book down: the copy and its stop are not read — two parts — and the rest goes. */
  const b = await stand();
  await withBots(b);
  const noCopy = await runDrivePass(deps(down(b, WALLET_WATCH_COLLECTION, "versioned")));
  assert.deepEqual({ bots: noCopy.bots, told: noCopy.told, failed: noCopy.failed }, { bots: 5, told: 6, failed: 2 });

  /* Only the stops' read down: the copy's trades are told, the stop's notice waits. */
  const c = await stand();
  await withBots(c);
  const rows = await readBotRows(c, "mainnet");
  const noStops = await runDrivePass(deps(c, { bots: async () => ({ ...rows, stops: null }) }));
  assert.deepEqual({ bots: noStops.bots, failed: noStops.failed }, { bots: 7, failed: 1 });
  assert.ok(!(await titlesOf(c)).some((title) => title.includes("cannot sell")));

  /* Every bot's read failing at once: the mandate's note still goes. */
  const d = await stand();
  await withBots(d);
  const none = await runDrivePass(deps(d, { bots: async () => Promise.reject(new Error("down")) }));
  assert.deepEqual({ bots: none.bots, told: none.told, failed: none.failed }, { bots: 0, told: 1, failed: 7 });
  const thrown = await runDrivePass(deps(await stand(), { bots: () => { throw new Error("down"); } }));
  assert.equal(thrown.told, 1);

  /* A pass out of its time reads no bot: their moves stay fresh for the next minute. */
  const e = await stand();
  await withBots(e);
  let tick = T0;
  const late = await runDrivePass({ ...deps(e), clock: () => (tick += 30_000), budgetMs: 10_000, bots: async () => assert.fail("not read out of time") });
  assert.equal(late.bots, 0);
});

/* ------------------------------------------------------------------ the day */

test("her bots' day: every copy, grid and keeper of hers summed — another wallet's never", async () => {
  const store = await stand();
  await withBots(store);
  await store.versioned(WALLET_WATCH_COLLECTION).set(copyMoneyKey("mainnet", SALE_POLICY), copyRow({ owner: OTHER, mandate: { ...copyRow().mandate, policy: SALE_POLICY }, orders: [order("buy", T0 - 5 * MIN, 60)] }));
  const rows = await readBotRows(store, "mainnet");
  const day = botDayOf(rows, OWNER, T0 - 24 * H, T0);
  assert.deepEqual(day, { copy: { buys: 1, sells: 1 }, grid: { levels: 1 }, keeper: { moves: 2, outs: 1, fees: 0 } });
  assert.ok(botDayWorth(day));
  assert.deepEqual(botDayOf(rows, OTHER, T0 - 24 * H, T0), { copy: { buys: 1, sells: 0 }, grid: null, keeper: null });
  /* Nothing in the span, or nothing read: no part, nothing to tell. */
  const idle = botDayOf(rows, OWNER, T0 - 72 * H, T0 - 48 * H);
  assert.deepEqual(idle, { copy: null, grid: null, keeper: null });
  assert.equal(botDayWorth(idle), false);
  assert.equal(botDayWorth(botDayOf(NO_BOT_ROWS, OWNER, T0 - 24 * H, T0)), false);
  assert.equal(botDayWorth(null), false);
});
