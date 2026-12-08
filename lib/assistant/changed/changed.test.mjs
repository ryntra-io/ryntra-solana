// Run from repo root: node --test lib/assistant/changed/changed.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { bookOf } from "../../../city/lib/command/parse.ts";
import { createMemoryGuardStore } from "../../guard/store.ts";
import { connectTelegramChannel } from "../../account/notifications.ts";
import { deliverOutbox } from "../../monitoring/deliver.ts";
import { resolveInboxLink } from "../../monitoring/inbox.ts";
import { listInbox, monitorNotes, outboxOf, preferencesOf } from "../../monitoring/store.ts";
import { buttonIn } from "../../monitoring/telegram-locale.ts";
import { rowLabel } from "../../../terminal/shell/ask-label.ts";
import { askRows, EVERY_GATE } from "../../../terminal/shell/ask-route.ts";
import {
  CHANGED_MAX,
  fallbackChangedHeadline,
  fmtCompactUsd,
  fmtShortAge,
  fmtSignedPct,
  moverSymbol,
  pickMoverPools,
  rankChangedItems,
  terminalNoteHref,
} from "./collect.ts";
import { composeMarketHeadline, keepChangedHeadline } from "./headline.server.ts";
import { evaluateDozor, pariHasWinningPayout, parseRawAmount, significantCoinThresholdPct } from "../watch/dozor-evaluate.ts";
import { openPositionsWithStopsFromTraderState } from "../watch/dozor-phoenix.ts";
import { runDozorPass } from "../watch/dozor-run.ts";
import { defaultDozorConfig, readDozorRecord, upsertDozorConfig } from "../watch/dozor-store.ts";
import { isDozorNote, isUrgentDozorNote } from "../watch/dozor-words.ts";

const OWNER = "8C7iqJoTXohS3rVwFMzCCBQ2ZVUAEM63DsGZMH2PYwVr";
const OTHER = "9F3HpzqkCZrUfXvXDhT7wdejVLNMyXG6ohAsEnfdxohb";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const VAULT = "7v8k9mN2pQ4rS6tU8vW1xY3zA5bC7dE9fG2hJ4kL6mN8";
const T0 = Date.parse("2026-12-04T12:00:00.000Z");
const MIN = 60_000;
const ALL_SHELVES = () => true;

const BOOK = bookOf([
  { id: SOL_MINT, symbol: "SOL", name: "Solana", icon: null, verified: true, mcap: 8e10, liquidity: 5e8 },
  { id: JUP_MINT, symbol: "JUP", name: "Jupiter", icon: null, verified: true, mcap: 2e9, liquidity: 5e7 },
]);

/* ------------------------------------------------------------ What Changed ranking & links */

test("rankChangedItems prioritizes own > coins > market, deduplicates by id, and caps at 5 rows", () => {
  const mk = (id, scope, weight, at) => ({
    id,
    scope,
    kind: "market_mover",
    weight,
    title: id,
    detail: "d",
    figure: "+5%",
    tone: "up",
    href: "/",
    at,
  });
  const rows = rankChangedItems([
    mk("m1", "market", 160, "2026-12-04T11:00:00.000Z"),
    mk("m2", "market", 150, "2026-12-04T11:30:00.000Z"),
    mk("c1", "coins", 260, "2026-12-04T11:10:00.000Z"),
    mk("o1", "own", 450, "2026-12-04T10:00:00.000Z"),
    mk("o2", "own", 380, "2026-12-04T11:50:00.000Z"),
    mk("o1", "own", 420, "2026-12-04T11:55:00.000Z"),
    mk("c2", "coins", 240, "2026-12-04T11:40:00.000Z"),
    mk("m3", "market", 140, "2026-12-04T11:59:00.000Z"),
  ]);
  assert.equal(rows.length, CHANGED_MAX);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["o1", "o2", "c1", "c2", "m1"],
  );
  assert.match(fallbackChangedHeadline(rows, "uk", true), /по твоїх позиціях/);
  assert.match(fallbackChangedHeadline([], "en", false), /No notable moves/);
  assert.equal(fmtCompactUsd(1_250_000, "en"), "$1.3M");
  assert.equal(fmtSignedPct(-7.4, "uk"), "−7,4%");
  assert.equal(fmtShortAge(T0 - 90 * MIN, T0, "en"), "1h");
});

test("terminalNoteHref maps legacy /app/**, /app?*, and blocks protocol-relative //evil.com", () => {
  assert.equal(terminalNoteHref({ href: "/futures/SOL", triggerId: "dozor:liq:SOL" }), "/futures/SOL");
  assert.equal(terminalNoteHref({ href: "/predictions/pari/abc", triggerId: "dozor:pari:claim:abc" }), "/predictions/pari/abc");
  assert.equal(terminalNoteHref({ href: "/app/ryn?task=t_123", subject: { kind: "assistant-task", id: "t_123" }, triggerId: "x" }), "/agent?ai=watch");
  assert.equal(terminalNoteHref({ href: "/app/ryn?brief=2026-12-04", subject: { kind: "assistant-brief", id: "2026-12-04" }, triggerId: "x" }), "/futures/today");
  assert.equal(terminalNoteHref({ href: "/app/alerts", triggerId: "x" }), "/agent?ai=watch");
  assert.equal(terminalNoteHref({ href: "/app?tab=alerts", triggerId: "x" }), "/agent?ai=watch");
  assert.equal(terminalNoteHref({ href: "//evil.com/phish", triggerId: "x" }), "/agent?ai=watch");
  assert.equal(terminalNoteHref({ href: "/app/markets?tab=wallets", subject: { kind: "wallet-watch", id: OWNER }, triggerId: "x" }), `/wallet/${OWNER}`);
});

/* ------------------------------------------------------------ Hardened grounded headline gate */

test("keepChangedHeadline blocks sign inversion, unit smuggling, thousands-comma tricks, Unicode digits, advice stems, domains, and multi-sentence", () => {
  const rows = [
    { title: "Call #1 · SOL", detail: "Breakout · 24h vol $12.4M", figure: "Long · +6.5%" },
    { title: "JUP", detail: "Liq $2.1M · Vol $8.0M", figure: "+11.2%" },
  ];
  assert.equal(keepChangedHeadline("SOL-PERP moved +6.5% alongside JUP at +11.2% today.", rows).ok, true);
  assert.equal(keepChangedHeadline("Active day across Solana perps and pools.", rows).ok, true);

  /* Rejections */
  assert.equal(keepChangedHeadline("SOL-PERP moved -6.5% today.", rows).ok, false, "sign inversion rejected");
  assert.equal(keepChangedHeadline("SOL-PERP hit $12.4B volume today.", rows).ok, false, "unit magnitude smuggling rejected");
  assert.equal(keepChangedHeadline("SOL-PERP moved +24% today.", rows).ok, false, "24h -> +24% unit smuggling rejected");
  assert.equal(keepChangedHeadline("JUP surged $1,000 today.", rows).ok, false, "thousands comma 1,000 -> 1 rejected");
  assert.equal(keepChangedHeadline("SOL-PERP moved ＋９９％ today.", rows).ok, false, "Unicode fullwidth numerals rejected");
  assert.equal(keepChangedHeadline("Buying opportunity on SOL-PERP at +6.5%.", rows).ok, false, "inflected advice rejected");
  assert.equal(keepChangedHeadline("Раджу звернути увагу на SOL-PERP.", rows).ok, false, "uk advice stem rejected");
  assert.equal(keepChangedHeadline("SOL-PERP will surge soon.", rows).ok, false, "forecast verb rejected");
  assert.equal(keepChangedHeadline("Check evil.io for SOL-PERP.", rows).ok, false, "bare domain rejected");
  assert.equal(keepChangedHeadline("Check x.com for SOL-PERP.", rows).ok, false, "1-char bare domain rejected");
  assert.equal(keepChangedHeadline("Check scam.finance for SOL-PERP.", rows).ok, false, "unlisted TLD domain rejected");
  assert.equal(keepChangedHeadline("Ping @scambot for SOL-PERP.", rows).ok, false, "@handle rejected");
  assert.equal(keepChangedHeadline("SOL-PERP moved +6.5%. +11.2% on JUP.", rows).ok, false, "multi-sentence starting with sign rejected");
  assert.equal(keepChangedHeadline("SOL hit $999T today.", rows).ok, false, "unlisted suffix $999T rejected");
  assert.equal(keepChangedHeadline("SOL jumped 500bps today.", rows).ok, false, "unlisted suffix 500bps rejected");
  assert.equal(keepChangedHeadline("SOL rose 99pct today.", rows).ok, false, "unlisted suffix 99pct rejected");
  assert.equal(keepChangedHeadline("SOL rallied 500USD today.", rows).ok, false, "unlisted suffix 500USD rejected");
  assert.equal(keepChangedHeadline("SOL moved in 15min today.", rows).ok, false, "unlisted suffix 15min rejected");
});

test("composeMarketHeadline caches on one fixed key per locale for 60m and never leaks keys or burns budget on live figure ticks", async () => {
  const store = createMemoryGuardStore();
  let calls = 0;
  const fakeClient = {
    responses: {
      parse: async () => {
        calls += 1;
        return {
          output_parsed: { headline: "SOL-PERP moved +6.5% today." },
          usage: { input_tokens: 100, output_tokens: 20 },
        };
      },
    },
  };
  const env = { RYNTRA_AGENT_MODEL_ENABLED: "1", OPENAI_API_KEY: "sk-test-fake" };
  const rowA = [
    { id: "mkt:perp:SOL", scope: "market", kind: "perp_call", title: "SOL", detail: "Breakout", figure: "+6.5%", tone: "up", href: "/futures/SOL", at: new Date(T0).toISOString() },
  ];
  const rowB = [
    { id: "mkt:perp:SOL", scope: "market", kind: "perp_call", title: "SOL", detail: "Breakout", figure: "+7.1%", tone: "up", href: "/futures/SOL", at: new Date(T0 + 5 * MIN).toISOString() },
  ];

  const first = await composeMarketHeadline(rowA, "en", { store, env, client: fakeClient, now: () => T0 });
  assert.equal(first, "SOL-PERP moved +6.5% today.");
  assert.equal(calls, 1);

  /* Same digest within 60m -> cached hit, 0 extra calls. */
  const second = await composeMarketHeadline(rowA, "en", { store, env, client: fakeClient, now: () => T0 + 10 * MIN });
  assert.equal(second, "SOL-PERP moved +6.5% today.");
  assert.equal(calls, 1);

  /* Volatile live figure tick within 60m -> returns null for accurate deterministic fallback, 0 extra calls! */
  const changedWithinHour = await composeMarketHeadline(rowB, "en", { store, env, client: fakeClient, now: () => T0 + 20 * MIN });
  assert.equal(changedWithinHour, null);
  assert.equal(calls, 1);

  /* Only 1 fixed cache key stored in assistantNews for en (no unbounded key leak). */
  const keys = await store.collection("assistantNews").valuesWithPrefix("changed:headline:");
  assert.equal(keys.length, 1);
});

/* ------------------------------------------------------------ Dozor store, Phoenix fail-closed & evaluators */

test("Dozor config upserts via CAS, isolates wallets, and normalizes tiers and mints", async () => {
  const store = createMemoryGuardStore();
  const saved = await upsertDozorConfig(
    store,
    OWNER,
    {
      locale: "uk",
      perps: { liqTiersPct: [2, 10, 5, 5], noStopMinutes: 2 },
      coins: { watchedMints: [SOL_MINT, "bad-mint", SOL_MINT, JUP_MINT] },
    },
    T0,
  );
  assert.ok(saved);
  assert.deepEqual(saved.perps.liqTiersPct, [10, 5, 2]);
  assert.equal(saved.perps.noStopMinutes, 2);
  assert.deepEqual(saved.coins.watchedMints, [SOL_MINT, JUP_MINT]);
  assert.equal(await readDozorRecord(store, OTHER), null, "other wallet cannot see owner config");
});

test("openPositionsWithStopsFromTraderState fails closed (null) on malformed subaccounts so hysteresis is preserved", () => {
  const emptyCtx = { params: [], spot: new Map(), markBySymbol: new Map() };
  assert.equal(openPositionsWithStopsFromTraderState(null, emptyCtx), null);
  assert.equal(openPositionsWithStopsFromTraderState({ snapshot: { subaccounts: [{ bad: true }] } }, emptyCtx), null);
  assert.deepEqual(openPositionsWithStopsFromTraderState({ snapshot: { subaccounts: [] } }, emptyCtx)?.size, 0);
});

test("Dozor evaluator raises liquidation tiers with hysteresis, side-scoped IDs, open > 1m without stop, and funding sign flip", () => {
  const base = defaultDozorConfig(OWNER, "uk", new Date(T0).toISOString());
  const posNoStop = new Map([
    ["SOL", { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 92, hasStop: false }],
  ]);
  const marketsPos = new Map([
    ["SOL", { symbol: "SOL", fundingNowAnnualPercent: { value: 14, source: "phoenix.stats", at: T0 } }],
  ]);

  /* Minute 0: distance = 8% (<= 10% tier, non-urgent), noStop starts clock, funding baseline recorded (+1). */
  const r0 = evaluateDozor({ config: base, nowMs: T0, positions: posNoStop, marketsBySymbol: marketsPos, pariMine: null, coins: null });
  assert.equal(r0.events.length, 1);
  assert.match(r0.events[0].triggerId, /^dozor:liq:SOL:long:10:/);
  assert.equal(r0.events[0].urgent, false);
  assert.equal(r0.events[0].href, "/futures/SOL");
  assert.ok(r0.nextState.perps.SOL.firstNoStopAt);

  /* Minute 2: still no stop (>= 1m) + distance drops to 4% (<= 5% URGENT) + funding flips negative (-12%). */
  const posUrgent = new Map([
    ["SOL", { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 96, hasStop: false }],
  ]);
  const marketsNeg = new Map([
    ["SOL", { symbol: "SOL", fundingNowAnnualPercent: { value: -12, source: "phoenix.stats", at: T0 + 2 * MIN } }],
  ]);
  const r1 = evaluateDozor({
    config: { ...base, state: r0.nextState },
    nowMs: T0 + 2 * MIN,
    positions: posUrgent,
    marketsBySymbol: marketsNeg,
    pariMine: null,
    coins: null,
  });
  assert.ok(r1.events.some((e) => e.urgent && e.triggerId.startsWith("dozor:urgent:liq:SOL:long:5:")), "urgent 5% liq fired");
  assert.ok(r1.events.some((e) => e.triggerId.startsWith("dozor:nostop:SOL:long:")), "open > 1m without stop fired");
  assert.ok(r1.events.some((e) => e.triggerId.startsWith("dozor:funding:SOL:long:neg:")), "funding flip fired");

  /* Disabling noStopMinutes=0 clears firstNoStopAt cleanly. */
  const rDisabled = evaluateDozor({
    config: { ...base, perps: { ...base.perps, noStopMinutes: 0 }, state: r1.nextState },
    nowMs: T0 + 3 * MIN,
    positions: posNoStop,
    marketsBySymbol: marketsNeg,
    pariMine: null,
    coins: null,
  });
  assert.equal(rDisabled.nextState.perps.SOL.firstNoStopAt, null);
});

test("Dozor evaluator distinguishes winner claim vs loser resolved, guards malformed BigInt, and checks coin move + news", () => {
  const base = defaultDozorConfig(OWNER, "en", new Date(T0).toISOString());
  assert.equal(significantCoinThresholdPct(5, 2, 1.5), 5);
  assert.equal(significantCoinThresholdPct(5, 2, 4.0), 8);
  assert.equal(parseRawAmount("not-a-number"), null);

  /* Loser with payout="0" and can=["claim"] (rent close) must NOT be treated as winning payout! */
  const losingPari = {
    vault: VAULT,
    name: "SOL above $200 today",
    state: "settled",
    winning: "no",
    mine: { yes: "10000000", no: "0", payout: "0", can: ["claim"] },
  };
  assert.equal(pariHasWinningPayout(losingPari), false, "loser payout=0 is not claimable");

  const pariCollecting = [
    {
      vault: VAULT,
      name: "SOL above $200 today",
      state: "collecting",
      winning: null,
      mine: { yes: "10000000", no: "0", payout: null, can: [] },
    },
    {
      vault: "BadVaultMalformed11111111111111111111111111",
      name: "Malformed",
      state: "live",
      winning: null,
      mine: { yes: "abc", no: "0", payout: null, can: [] },
    },
  ];
  const s0 = evaluateDozor({ config: base, nowMs: T0, positions: null, marketsBySymbol: null, pariMine: pariCollecting, coins: null });
  assert.equal(s0.events.length, 0, "initial collecting state sets baseline and skips malformed BigInt");

  /* Loser resolves after baseline -> gets factual `resolved`, NOT false `claim`! */
  const sLose = evaluateDozor({
    config: { ...base, state: s0.nextState },
    nowMs: T0 + MIN,
    positions: null,
    marketsBySymbol: null,
    pariMine: [losingPari],
    coins: null,
  });
  assert.equal(sLose.events.length, 1);
  assert.equal(sLose.events[0].triggerId, `dozor:pari:resolved:${VAULT}`);

  /* Winner settles -> gets `claim`, plus coin move + news. */
  const pariWin = [{ ...pariCollecting[0], state: "settled", winning: "yes", mine: { yes: "10000000", no: "0", payout: "18000000", can: ["claim"] } }];
  const sWin = evaluateDozor({
    config: { ...base, state: s0.nextState },
    nowMs: T0 + 2 * MIN,
    positions: null,
    marketsBySymbol: null,
    pariMine: pariWin,
    coins: [
      {
        mint: JUP_MINT,
        symbol: "JUP",
        priceUsd: 1.25,
        change24hPct: 9.4,
        usualDailyPct: 3.0,
        latestNews: {
          id: "nw_0123456789abcdef01234567",
          story: "nw_0123456789abcdef01234567",
          title: "Jupiter announces protocol upgrade",
          source: "CoinDesk",
          feedId: "cd",
          url: "https://example.com/jup",
          publishedAt: new Date(T0 - 15 * MIN).toISOString(),
          topic: "product",
          also: 1,
        },
      },
    ],
  });
  assert.ok(sWin.events.some((e) => e.triggerId === `dozor:pari:claim:${VAULT}`), "winner gets claimable pari alert");
  assert.ok(sWin.events.some((e) => e.triggerId.startsWith(`dozor:coin:move:${JUP_MINT}:up:`)), "coin move > max(5%, 6%)");
  assert.ok(sWin.events.some((e) => e.triggerId === `dozor:coin:news:${JUP_MINT}:nw_0123456789abcdef01234567`), "tagged coin news");
});

/* ------------------------------------------------------------ Full Dozor pass & delivery */

test("runDozorPass batches coins once, isolates errors, delivers urgent liquidation through quiet hours, and localizes Telegram CTAs", async () => {
  const store = createMemoryGuardStore();
  await upsertDozorConfig(store, OWNER, { locale: "uk", coins: { watchedMints: [JUP_MINT] } }, T0);
  await upsertDozorConfig(store, OTHER, { locale: "en", coins: { watchedMints: [JUP_MINT] } }, T0);
  await preferencesOf(store).compareAndSet(`solana:mainnet:${OWNER}`, null, {
    version: 1,
    owner: OWNER,
    inbox: true,
    telegram: true,
    push: true,
    quietHours: { start: "00:00", end: "23:59", timezone: "UTC" },
    updatedAt: new Date(T0).toISOString(),
  });
  await connectTelegramChannel(store, {
    accountId: "11111111-1111-4111-8111-111111111111",
    telegramId: 424242,
    username: "owner",
    now: new Date(T0).toISOString(),
  });

  let coinBatchCalls = 0;
  const sentTg = [];
  const report = await runDozorPass({
    store,
    clock: () => T0,
    readMarkets: async () => new Map(),
    readPositions: async (owner) => {
      if (owner === OTHER) throw new Error("simulated per-wallet failure");
      return new Map([
        ["SOL", { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 96, hasStop: true }],
      ]);
    },
    readPariMine: async (owner) =>
      owner === OWNER
        ? [
            {
              vault: VAULT,
              name: "BTC above $100k",
              state: "settled",
              winning: "yes",
              mine: { yes: "5000000", no: "0", payout: "9000000", can: ["claim"] },
            },
          ]
        : [],
    readCoins: async (mints) => {
      coinBatchCalls += 1;
      assert.deepEqual(mints, [JUP_MINT], "unique watched mints batched once across all wallets");
      return new Map();
    },
    deliver: async (_rows, atMs) => {
      await deliverOutbox(store, atMs, {
        telegram: {
          accountByWallet: async (chain, addr) => (chain === "solana" && addr === OWNER ? "11111111-1111-4111-8111-111111111111" : null),
          send: async (chatId, text, keyboard) => {
            sentTg.push({ chatId, text, keyboard });
            return true;
          },
        },
      });
    },
  });

  assert.equal(coinBatchCalls, 1, "watched mints read ONCE for all watchers");
  assert.equal(report.watchers, 2);
  assert.equal(report.fired, 2, "both urgent liq and non-urgent pari claim written to OWNER inbox");
  assert.equal(report.quiet, 1, "non-urgent pari claim stayed inbox-only during quiet hours");
  assert.equal(report.delivered, 1, "urgent <= 5% liquidation bypassed quiet hours");

  const notes = await listInbox(store, OWNER);
  assert.equal(notes.length, 2);
  assert.equal(monitorNotes(notes).length, 0, "Dozor notes excluded from plan monitorNotes");
  assert.ok(notes.every(isDozorNote));
  assert.equal(notes.filter(isUrgentDozorNote).length, 1);

  const liqNote = notes.find(isUrgentDozorNote);
  assert.equal(await resolveInboxLink(store, OWNER, liqNote.id), "/futures/SOL");
  assert.equal(buttonIn({ cta: "Відкрити перп", locale: "uk" }, "en"), "Open perp");
  assert.equal(buttonIn({ cta: "Open pari", locale: "en" }, "uk"), "Відкрити парі");
  assert.equal(sentTg.length, 1, "urgent liquidation reached Telegram even during quiet hours");
  assert.match(sentTg[0].text, /SOL-PERP/);
  assert.equal(sentTg[0].keyboard[0][0].url, "https://ryntra.io/futures/SOL");

  const outboxRows = await outboxOf(store).valuesWithPrefix("");
  assert.deepEqual(outboxRows.map((r) => r.channel).sort(), ["push", "telegram"]);
});

/* ------------------------------------------------------------ Agent line deterministic routing */

test("agent line routes market check, what changed, and scheduled watch phrases cleanly without false positives", () => {
  const checkUk = askRows("перевір ринок", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(checkUk[0]?.intent?.kind, "marketCheck");
  assert.equal(checkUk[0]?.target.path, "/agent?ai=watch&tab=check");
  assert.match(rowLabel(checkUk[0], "uk"), /Перевірити ринок/);

  const checkEn = askRows("check market", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(checkEn[0]?.intent?.kind, "marketCheck");
  assert.equal(checkEn[0]?.target.path, "/agent?ai=watch&tab=check");

  const changedUk = askRows("що змінилося?", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(changedUk[0]?.intent?.kind, "whatChanged");
  assert.equal(changedUk[0]?.target.path, "/agent?ai=watch");

  const changedEn = askRows("what changed", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(changedEn[0]?.intent?.kind, "whatChanged");

  const watch5m = askRows("стеж за SOL кожні 5 хвилин", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(watch5m[0]?.intent?.kind, "watchTask");
  assert.equal(watch5m[0]?.intent?.every, "5m");
  assert.equal(watch5m[0]?.intent?.coin?.symbol, "SOL");
  assert.match(watch5m[0]?.target.path, /^\/agent\?ai=watch&every=5m&coin=SOL/);

  const brief9 = askRows("о дев'ятій дай огляд", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.equal(brief9[0]?.intent?.kind, "watchTask");
  assert.equal(brief9[0]?.intent?.every, "1d");
  assert.equal(brief9[0]?.intent?.time, "09:00");

  /* False positive guards (Minor 8) */
  const priceLevelPhrase = askRows("watch SOL at 15", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.notEqual(priceLevelPhrase[0]?.intent?.kind, "watchTask", "bare price 'at 15' must not be parsed as 15:00 daily task");

  const stopPhrase = askRows("stop monitor SOL every hour", BOOK, { subject: null }, ALL_SHELVES, EVERY_GATE);
  assert.notEqual(stopPhrase[0]?.intent?.kind, "watchTask", "stop phrase must never create a watch task");
});

/* ------------------------------------------------------------ Security & boundary invariants */

test("Dozor and What Changed modules never sign or execute trades, and watch directory stays free of LLM imports", () => {
  const files = [
    "./collect.ts",
    "./headline.server.ts",
    "./market-check.server.ts",
    "../watch/dozor-store.ts",
    "../watch/dozor-phoenix.ts",
    "../watch/dozor-words.ts",
    "../watch/dozor-evaluate.ts",
    "../watch/dozor-run.ts",
    "../watch/dozor-runtime.server.ts",
  ];
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(src, /signTransaction|sendTransaction|secretKey|\/api\/v1\/(spot|swap|send)\b/, rel);
  }
  for (const rel of [
    "../watch/dozor-store.ts",
    "../watch/dozor-phoenix.ts",
    "../watch/dozor-words.ts",
    "../watch/dozor-evaluate.ts",
    "../watch/dozor-run.ts",
    "../watch/dozor-runtime.server.ts",
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from ["']openai|agent\/model|agent\/providers/, `no LLM import in watch/: ${rel}`);
  }
});

test("«What changed» never lights up a coin whose ticker passes for a known coin on another mint; an honest coin and the real one stay", () => {
  const pool = (name, baseMint, over = {}) => ({
    address: `pool-${baseMint.slice(0, 8)}`,
    name,
    dex: "meteora",
    baseMint,
    quoteMint: "So11111111111111111111111111111111111111112",
    priceUsd: 1,
    fdvUsd: null,
    marketCapUsd: null,
    liquidityUsd: 882_000_000,
    volumeUsd: { m5: null, h1: null, h6: null, h24: 610_000_000 },
    changePercent: { m5: null, h1: null, h6: null, h24: 15.5 },
    buys24h: null,
    sells24h: null,
    traders24h: null,
    createdAt: null,
    ...over,
  });
  /* Seen on ryntra.io 07.12: «ՍЅᎠТ» — Armenian Ս, Cyrillic Ѕ, Cherokee Ꭰ, Cyrillic Т — reads as USDT and is not Tether. */
  const fakeUsdt = pool("ՍЅᎠТ / SOL", "8dusxw3ypZFFQ8Cv5eSY7QqrcyN3JtyEeeQKS5y3DzFv");
  /* The ticker exactly, on another mint. */
  const plainFake = pool("JUP / SOL", "8dusxw3ypZFFQ8Cv5eSY7QqrcyN3JtyEeeQKS5y3DzFw");
  const honest = pool("MOODENG / SOL", "ED5nyyWEzpPPiWimP8vYm7sD7TD3LAt3Q3gRTWHzPJBY");
  const realUsdt = pool("USDT / USDC", "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");
  const dead = pool("QUIET / SOL", "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", { liquidityUsd: 100, volumeUsd: { m5: null, h1: null, h6: null, h24: 100 } });
  /* Seen on ryntra.io 08.12: «Liq. $5.71 · Vol $32.2M · 15h · +1671561.1%» — turnover an empty pool cannot carry. */
  const emptyLoud = pool("LOUD / SOL", "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsV", {
    liquidityUsd: 5.71,
    volumeUsd: { m5: null, h1: null, h6: null, h24: 32_200_000 },
    changePercent: { m5: null, h1: null, h6: null, h24: 1_671_561.1 },
  });
  /* The same coin's other pool, with money in it, may stand. */
  const emptyLoudReal = pool("LOUD / USDC", emptyLoud.baseMint, { address: "pool-loud-usdc", liquidityUsd: 40_000 });

  assert.equal(moverSymbol(fakeUsdt), "ՍЅᎠТ");
  const picked = pickMoverPools([fakeUsdt, plainFake, honest, realUsdt, dead, emptyLoud, honest]);
  assert.deepEqual(
    picked.map((p) => p.baseMint),
    [honest.baseMint, realUsdt.baseMint],
    "the look-alike and the impersonation are left out; the honest coin and the real USDT stay, once each; a lifeless pool and an empty pool with loud volume stay out",
  );
  assert.deepEqual(
    pickMoverPools([emptyLoud, emptyLoudReal]).map((p) => p.address),
    ["pool-loud-usdc"],
    "an empty pool does not use up its coin's place: the coin's pool with money in it stands",
  );
  assert.equal(pickMoverPools(Array.from({ length: 9 }, (_, i) => pool(`COIN${i} / SOL`, `${"A".repeat(40)}${"BCDE"[i % 4]}${i + 1}`))).length, 6, "at most six pools");
});
