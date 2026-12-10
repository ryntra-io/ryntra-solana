import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { resolveInboxLink } from "../monitoring/inbox.ts";
import { deliverOutbox } from "../monitoring/deliver.ts";
import { listInbox, monitorNotes, outboxOf, preferencesOf } from "../monitoring/store.ts";
import { noteForChat } from "../monitoring/telegram-locale.ts";
import { futuresBriefPersonalLines, futuresCoinLinksOf } from "./brief/futures.ts";
import { lineSource } from "./brief/lines.ts";
import { briefTelegramDelivery } from "./brief/telegram.ts";
import { runBriefPass, sayPick } from "./brief/run.ts";
import { readBrief, writeSettings } from "./brief/store.ts";
import { createDayListExplainer } from "./day-list-explain.server.ts";
import {
  DAY_SIGNAL_COOLDOWN_MS,
  evaluateDayListSymbol,
  liquidationDistancePct,
} from "./watch/day-list-evaluate.ts";
import { keepDayListExplanation } from "./watch/day-list-explain.ts";
import { runDayListWatchPass } from "./watch/day-list-run.ts";
import { indexMarketsBySymbol, normalizeWatchSymbol, positionsFromTraderState } from "./watch/day-list-phoenix.ts";
import {
  emptySymbolState,
  isDayListFresh,
  normalizeDaySymbols,
  readDayListWatch,
  writeDayListWatch,
} from "./watch/day-list-store.ts";
import { dayListFuturesHref, dayListSignalWords, isDayListWatchNote, isUrgentDayListNote } from "./watch/day-list-words.ts";

const OWNER_A = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OWNER_B = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const ACCOUNT_A = "00000000-0000-4000-8000-000000000101";
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const DAY = "2026-12-04";

function fig(value, source = "phoenix.stats", at = NOW) {
  return { value, source, at };
}

function marketOf(symbol, overrides = {}) {
  return {
    symbol,
    name: symbol,
    assetClass: "crypto",
    session: { state: "ACTIVE", underlyingOpen: true, nextTransitionAt: null, nextEarningsAt: null },
    deep: true,
    price: fig(150),
    move5m: fig(0.004, "phoenix.candles.5m"),
    move1h: fig(0.012, "phoenix.candles.1h"),
    move24h: fig(0.045, "phoenix.stats"),
    volume24hUsd: fig(4_200_000, "phoenix.stats"),
    volume1hUsd: fig(120_000, "phoenix.candles.5m"),
    volumeUsualHourUsd: fig(100_000, "phoenix.candles.5m"),
    volumeRatio1h: fig(1.2, "phoenix.candles.5m"),
    volumeBaseline: "prior_24h",
    volatilityDay: fig(0.05, "phoenix.candles.5m"),
    atr1h: fig(2.0, "phoenix.candles.1h"),
    openInterestUsd: fig(8_000_000, "phoenix.markets"),
    openInterestChange: null,
    openInterestSpanMs: null,
    fundingAnnualPercent: fig(8.0, "phoenix.funding"),
    fundingNowAnnualPercent: fig(10.0, "phoenix.stats"),
    fundingVsVenues: null,
    depth: null,
    lastCandleAt: NOW - 60_000,
    levels: [],
    ...overrides,
  };
}

function levelAt(price, role = "support", touches = 3, tolerance = 0.5) {
  return {
    method: "swing_cluster",
    role,
    price: fig(price, "phoenix.candles.1h"),
    touches,
    tolerance,
    confirmedAt: NOW - 3_600_000,
    lastTouchAt: NOW - 1_800_000,
    rule: { timeframe: "1h", lookbackBars: 48, pivotBars: 3 },
    cancel: { close: role === "support" ? "below" : "above", price: role === "support" ? price - 2 : price + 2, timeframe: "1h" },
    validUntil: null,
  };
}

async function seedDayWatch(store, owner, symbols, opts = {}) {
  await writeDayListWatch(
    store,
    {
      schema: "ryntra.assistant.futures-day-list",
      version: 1,
      owner,
      day: opts.day ?? DAY,
      symbols,
      enabled: opts.enabled ?? true,
      channels: opts.channels ?? { telegram: true, push: true },
      locale: opts.locale ?? "uk",
      state: opts.state ?? Object.fromEntries(symbols.map((s) => [s, emptySymbolState()])),
      createdAt: new Date(NOW - 60_000).toISOString(),
      updatedAt: new Date(NOW - 60_000).toISOString(),
    },
    null,
  );
}

async function linkTelegram(store, accountId, telegramId) {
  await store.collection("notificationChannels").set(accountId, {
    schema: "ryntra.notification-channel",
    schemaVersion: "1.0.0",
    version: 0,
    accountId,
    telegramId,
    username: "trader_a",
    connectedAt: new Date(NOW).toISOString(),
  });
}

test("normalizeDaySymbols deduplicates, uppercases, caps at 3, and TTL expires old day lists", () => {
  assert.deepEqual(normalizeDaySymbols(["sol", "SOL", "jup", "eth", "btc", "bad symbol!"]), ["SOL", "JUP", "ETH"]);
  assert.equal(isDayListFresh({ day: DAY, updatedAt: new Date(NOW - 2 * 3_600_000).toISOString() }, NOW), true);
  assert.equal(isDayListFresh({ day: "2026-11-28", updatedAt: new Date(NOW - 72 * 3_600_000).toISOString() }, NOW), false);
});

test("evaluateDayListSymbol fires near_level, volume_spike, funding_flip, and near_liquidation with hysteresis", () => {
  /* 1. Near level + cooldown suppression */
  const solNear = marketOf("SOL", { price: fig(150.4), levels: [levelAt(150.0, "support", 4, 0.5)] });
  const r1 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: solNear, position: null, prevState: undefined, nowMs: NOW });
  assert.equal(r1.signals.length, 1);
  assert.equal(r1.signals[0].kind, "near_level");
  assert.equal(r1.signals[0].urgent, false);
  /* Next minute at same level: suppressed by cooldown */
  const r2 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: solNear, position: null, prevState: r1.nextState, nowMs: NOW + 60_000 });
  assert.equal(r2.signals.length, 0);

  /* 2. Volume spike ignores dust (<$50k) and fires at >=2x and >=$50k */
  const dust = marketOf("SOL", { volume1hUsd: fig(12_000), volumeUsualHourUsd: fig(3_000), volumeRatio1h: fig(4.0) });
  const rDust = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: dust, position: null, prevState: r2.nextState, nowMs: NOW + 120_000 });
  assert.equal(rDust.signals.length, 0);

  const realSpike = marketOf("SOL", { volume1hUsd: fig(280_000), volumeUsualHourUsd: fig(100_000), volumeRatio1h: fig(2.8) });
  const rSpike = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: realSpike, position: null, prevState: rDust.nextState, nowMs: NOW + 180_000 });
  assert.equal(rSpike.signals.length, 1);
  assert.equal(rSpike.signals[0].kind, "volume_spike");

  /* 3. Funding flip: initial sign (+10%) was recorded on r1 without firing; deadband (-0.4%) does not flip; -9% flips */
  const deadband = marketOf("SOL", { fundingNowAnnualPercent: fig(-0.4) });
  const rDead = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: deadband, position: null, prevState: rSpike.nextState, nowMs: NOW + 240_000 });
  assert.equal(rDead.signals.length, 0);

  const flipped = marketOf("SOL", { fundingNowAnnualPercent: fig(-9.2) });
  const rFlip = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: null, prevState: rDead.nextState, nowMs: NOW + 300_000 });
  assert.equal(rFlip.signals.length, 1);
  assert.equal(rFlip.signals[0].kind, "funding_flip");
  assert.equal(rFlip.signals[0].facts.previousDirection, "positive");
  assert.equal(rFlip.signals[0].facts.nextDirection, "negative");

  /* 4. Near liquidation: progressive tiers 10%, 5%, 2%, recovery hysteresis, and short side math */
  assert.ok(Math.abs(liquidationDistancePct({ symbol: "SOL", side: "short", markUsd: 100, liquidationUsd: 104 }) - 4) < 1e-6);

  /* Long jumping straight from safe to 4.2% away fires 5% tier once (urgent=true) without also firing 10% */
  const pos4 = { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 95.8 };
  const rLiq5 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: pos4, prevState: rFlip.nextState, nowMs: NOW + 360_000 });
  assert.equal(rLiq5.signals.length, 1);
  assert.equal(rLiq5.signals[0].kind, "near_liquidation");
  assert.equal(rLiq5.signals[0].facts.tierPct, 5);
  assert.equal(rLiq5.signals[0].urgent, true);

  /* Still at 4.1%: does not repeat 5% tier */
  const rLiqRepeat = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 95.9 }, prevState: rLiq5.nextState, nowMs: NOW + 420_000 });
  assert.equal(rLiqRepeat.signals.length, 0);

  /* Drops to 1.8%: crosses 2% tier and fires urgent=true */
  const rLiq2 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 98.2 }, prevState: rLiqRepeat.nextState, nowMs: NOW + 480_000 });
  assert.equal(rLiq2.signals.length, 1);
  assert.equal(rLiq2.signals[0].facts.tierPct, 2);
  assert.equal(rLiq2.signals[0].urgent, true);

  /* Recovers to 8% (> 5 + 2 margin): 5% and 2% tiers re-arm, 10% remains armed-fired until >12% */
  const rRec = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: { symbol: "SOL", side: "long", markUsd: 100, liquidationUsd: 92 }, prevState: rLiq2.nextState, nowMs: NOW + 540_000 });
  assert.equal(rRec.signals.length, 0);
  assert.deepEqual(rRec.nextState.liquidationTiersFired, [10]);

  /* Position closed: resets liquidation tiers cleanly */
  const rClosed = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: flipped, position: null, prevState: rRec.nextState, nowMs: NOW + DAY_SIGNAL_COOLDOWN_MS + 600_000 });
  assert.deepEqual(rClosed.nextState.liquidationTiersFired, []);
});

test("keepDayListExplanation keeps grounded 1-sentence context and rejects advice, commands, promises, links, and invented numbers", () => {
  const signal = {
    symbol: "SOL",
    kind: "volume_spike",
    identity: "day-list-watch:test:volume",
    urgent: false,
    observedAt: new Date(NOW).toISOString(),
    facts: { volumeRatio: 3.2, volume1hUsd: 320_000, usualHourUsd: 100_000 },
  };
  const said = dayListSignalWords(signal, "uk").reason;

  const ok = keepDayListExplanation("Такий сплеск у 3,2 раза означає підвищену активність учасників у поточній годині.", { locale: "uk", signal, said });
  assert.equal(ok.ok, true);

  assert.equal(keepDayListExplanation("Купи SOL зараз на цьому сплеску.", { locale: "uk", signal, said }).refusal, "command");
  assert.equal(keepDayListExplanation("You should consider buying now.", { locale: "en", signal, said }).refusal, "advice");
  assert.equal(keepDayListExplanation("SOL will rally strongly from here.", { locale: "en", signal, said }).refusal, "promise");
  assert.equal(keepDayListExplanation("Volume jumped for the 7th hour in a row.", { locale: "en", signal, said }).refusal, "figure_not_read");
  assert.equal(keepDayListExplanation("See details on https://example.com.", { locale: "en", signal, said }).refusal, "link");
  assert.equal(keepDayListExplanation("First sentence. Second sentence.", { locale: "en", signal, said }).refusal, "many_sentences");
});

test("runDayListWatchPass alerts ONLY on pinned day-list coins, shares watch_explain calls, routes Telegram button to /futures/<SYM>, and bypasses quiet hours only for urgent liquidation", async () => {
  const store = createMemoryGuardStore();
  /* OWNER_A watches SOL only (not BTC); OWNER_B watches SOL too to verify shared watch_explain caching. */
  await seedDayWatch(store, OWNER_A, ["SOL"], { locale: "uk" });
  await seedDayWatch(store, OWNER_B, ["SOL"], { locale: "uk" });
  await linkTelegram(store, ACCOUNT_A, 777001);

  /* Put OWNER_A in quiet hours 00:00-23:59 UTC so non-urgent alerts stay inbox-only while urgent liquidation still delivers. */
  await preferencesOf(store).compareAndSet(`solana:mainnet:${OWNER_A}`, null, {
    version: 1,
    owner: OWNER_A,
    inbox: true,
    telegram: true,
    push: false,
    quietHours: { start: "00:00", end: "23:59", timezone: "UTC" },
    updatedAt: new Date(NOW).toISOString(),
  });

  let modelCalls = 0;
  const fakeClient = {
    responses: {
      parse: async () => {
        modelCalls += 1;
        return {
          output_parsed: { sentence: "Підвищена активність у поточній годині зазвичай розширює внутрішньоденний діапазон." },
          usage: { input_tokens: 120, output_tokens: 30, total_tokens: 150 },
        };
      },
    },
  };
  const explainer = createDayListExplainer({
    store,
    env: { RYNTRA_AGENT_MODEL_ENABLED: "1", OPENAI_API_KEY: "test-key" },
    client: fakeClient,
    modelName: "gpt-6-luna",
    now: () => NOW,
  });

  const sentTg = [];
  const deliver = async (rows, atMs) => {
    const narrow = {
      ...store,
      collection: (name) => {
        const inner = store.collection(name);
        if (name !== "monitoringOutbox") return inner;
        return { ...inner, valuesWithPrefix: async (p) => (await inner.valuesWithPrefix(p)).filter((r) => rows.has(r.id)) };
      },
    };
    await deliverOutbox(narrow, atMs, {
      telegram: {
        accountByWallet: async (_chain, addr) => (addr === OWNER_A ? ACCOUNT_A : null),
        chatLocale: async () => "uk",
        send: async (chatId, text, keyboard) => {
          sentTg.push({ chatId, text, keyboard });
          return true;
        },
      },
    });
  };

  /* BTC has huge signals, SOL has volume spike + urgent 3.5% liquidation for OWNER_A only. */
  const markets = new Map([
    ["SOL", marketOf("SOL", { volume1hUsd: fig(350_000), volumeUsualHourUsd: fig(100_000), volumeRatio1h: fig(3.5) })],
    ["BTC", marketOf("BTC", { price: fig(90_000), levels: [levelAt(90_000, "resistance", 5, 50)], volume1hUsd: fig(9_000_000), volumeUsualHourUsd: fig(1_000_000), volumeRatio1h: fig(9.0) })],
  ]);

  const report = await runDayListWatchPass({
    store,
    clock: () => NOW,
    readMarkets: async () => markets,
    readPositions: async (owner) =>
      owner === OWNER_A
        ? new Map([["SOL", { symbol: "SOL", side: "long", markUsd: 150, liquidationUsd: 144.75 }]])
        : new Map(),
    explain: explainer,
    deliver,
  });

  assert.equal(report.watchers, 2);
  assert.equal(report.symbolsChecked, 2, "only pinned SOL checked, never off-list BTC");
  /* OWNER_A got volume_spike (quiet -> inbox only) + near_liquidation 5% (urgent -> Telegram sent); OWNER_B got volume_spike. */
  assert.equal(report.fired, 3);
  assert.equal(modelCalls, 2, "volume_spike explanation shared across OWNER_A & OWNER_B (1 call) + 1 call for liquidation");

  const inboxA = await listInbox(store, OWNER_A);
  assert.equal(inboxA.length, 2);
  assert.ok(inboxA.every((n) => n.context === "SOL" && n.href === dayListFuturesHref("SOL") && isDayListWatchNote(n)));
  assert.ok(!inboxA.some((n) => n.context === "BTC"), "off-list BTC never alerts");

  const liqNote = inboxA.find((n) => isUrgentDayListNote(n));
  assert.ok(liqNote);
  assert.equal(await resolveInboxLink(store, OWNER_A, liqNote.id), "/futures/SOL");

  /* Urgent liquidation bypassed quiet hours and sent Telegram with direct /futures/SOL button + watch_explain sentence. */
  assert.equal(sentTg.length, 1);
  assert.equal(sentTg[0].chatId, 777001);
  assert.match(sentTg[0].text, /До ліквідації SOL/);
  assert.match(sentTg[0].text, /Підвищена активність/);
  assert.equal(sentTg[0].keyboard[0][0].url, "https://ryntra.io/futures/SOL");
  assert.equal(sentTg[0].keyboard[0][0].text, "Відкрити SOL");

  /* State persisted cleanly in store. */
  const savedA = await readDayListWatch(store, OWNER_A);
  assert.deepEqual(savedA.state.SOL.liquidationTiersFired, [10, 5]);
});

test("scheduled brief integrates futures day-list & top candidates and sends Telegram buttons to /futures/today and each coin", async () => {
  const store = createMemoryGuardStore();
  const nineKyiv = Date.parse("2026-12-04T07:00:00.000Z"); // 09:00 Europe/Kyiv (UTC+2 in winter)
  await writeSettings(
    store,
    {
      schema: "ryntra.assistant.brief-settings",
      version: 1,
      owner: OWNER_A,
      enabled: true,
      time: "09:00",
      zone: "Europe/Kyiv",
      locale: "uk",
      createdAt: new Date(nineKyiv - 3_600_000).toISOString(),
      updatedAt: new Date(nineKyiv - 3_600_000).toISOString(),
    },
    null,
  );
  await seedDayWatch(store, OWNER_A, ["SOL", "JUP"], { day: DAY, locale: "uk" });
  await linkTelegram(store, ACCOUNT_A, 777002);

  const solM = marketOf("SOL", { price: fig(152.5, "phoenix.stats", nineKyiv), move24h: fig(0.062, "phoenix.stats", nineKyiv) });
  const jupM = marketOf("JUP", { price: fig(1.12, "phoenix.stats", nineKyiv), move24h: fig(-0.031, "phoenix.stats", nineKyiv) });
  const ethM = marketOf("ETH", { price: fig(3_420, "phoenix.stats", nineKyiv), move24h: fig(0.044, "phoenix.stats", nineKyiv) });

  const futuresSnapshot = {
    computedAt: nineKyiv,
    markets: [solM, jupM, ethM],
    candidates: [
      { symbol: "ETH", plan: { side: "long" } },
    ],
    verdict: { code: "CANDIDATES", checked: 3, withSignals: 1 },
    coverage: { total: 3, read: 3, share: 1, enough: true },
  };

  const readers = {
    spotMarket: async () => ({ ok: true, market: { price: 152.5, change24hPct: 6.2, verified: true }, observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    movers: async () => ({ ok: true, window: "h24", up: [], down: [], observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    news: async () => ({ ok: true, items: [], observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    watchlist: async () => [],
    holdings: async (owner) => ({ ok: true, owner, holdings: [], tokenRead: "COMPLETE", observedAt: new Date(nineKyiv).toISOString(), sourceHost: "rpc.test" }),
  };

  const run = await runBriefPass({
    store,
    readers,
    model: null,
    clock: () => nineKyiv,
    price: () => 0,
    readFutures: async () => futuresSnapshot,
  });
  assert.equal(run.delivered, 1);

  const delivery = await briefTelegramDelivery(store, OWNER_A, DAY, "uk");
  assert.equal(delivery.href, "/futures/today");
  assert.deepEqual(delivery.coinLinks, [
    { symbol: "SOL", href: "/futures/SOL" },
    { symbol: "JUP", href: "/futures/JUP" },
    { symbol: "ETH", href: "/futures/ETH" },
  ]);
  assert.match(delivery.text, /SOL \(список дня\)/);
  assert.match(delivery.text, /JUP \(список дня\)/);
  assert.match(delivery.text, /ETH \(лонг-ідея\)/);

  /* Deliver via real deliverOutbox: primary button opens /futures/today, row 2 opens each coin in terminal. */
  const sent = [];
  await deliverOutbox(store, nineKyiv + 1_000, {
    telegram: {
      accountByWallet: async () => ACCOUNT_A,
      chatLocale: async () => "uk",
      send: async (chatId, text, keyboard) => {
        sent.push({ chatId, text, keyboard });
        return true;
      },
    },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].keyboard[0][0].url, "https://ryntra.io/futures/today");
  assert.deepEqual(sent[0].keyboard[1], [
    { text: "SOL", url: "https://ryntra.io/futures/SOL" },
    { text: "JUP", url: "https://ryntra.io/futures/JUP" },
    { text: "ETH", url: "https://ryntra.io/futures/ETH" },
  ]);

  /* Inbox link for a futures-enriched brief also resolves directly to /futures/today. */
  const [briefNote] = await listInbox(store, OWNER_A);
  assert.equal(await resolveInboxLink(store, OWNER_A, briefNote.id), "/futures/today");
  assert.equal((await outboxOf(store).valuesWithPrefix("")).filter((r) => r.state === "sent").length, 1);
});

test("day-list TTL expires by calendar day even when hysteresis state updates updatedAt, and volume stays disarmed until < 1.5x", () => {
  const staleNow = Date.parse("2026-12-06T01:00:00.000Z"); // 49h past 2026-12-04T00:00Z
  assert.equal(isDayListFresh({ day: "2026-12-04" }, staleNow), false);
  assert.equal(isDayListFresh({ day: "2026-12-05" }, staleNow), true);
  assert.equal(isDayListFresh({ day: "2026-12-10" }, staleNow), false, "far-future dates rejected");

  /* Sustained >= 2x volume does NOT re-fire after 60m until ratio cools below 1.5x. */
  const hot = marketOf("SOL", { volumeRatio1h: fig(2.6), volume1hUsd: fig(420_000), volumeUsualHourUsd: fig(160_000) });
  const r1 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: hot, position: null, prevState: emptySymbolState(), nowMs: NOW });
  assert.equal(r1.signals.filter((s) => s.kind === "volume_spike").length, 1);
  assert.equal(r1.nextState.volumeArmed, false);

  const r2 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: hot, position: null, prevState: r1.nextState, nowMs: NOW + DAY_SIGNAL_COOLDOWN_MS + 60_000 });
  assert.equal(r2.signals.filter((s) => s.kind === "volume_spike").length, 0, "still disarmed when volume never cooled below 1.5x");

  const calm = marketOf("SOL", { volumeRatio1h: fig(1.2), volume1hUsd: fig(190_000) });
  const r3 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: calm, position: null, prevState: r2.nextState, nowMs: NOW + DAY_SIGNAL_COOLDOWN_MS + 120_000 });
  assert.equal(r3.nextState.volumeArmed, true);

  const r4 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "SOL", market: hot, position: null, prevState: r3.nextState, nowMs: NOW + DAY_SIGNAL_COOLDOWN_MS + 180_000 });
  assert.equal(r4.signals.filter((s) => s.kind === "volume_spike").length, 1, "fires again once volume re-armed and spiked");
});

test("near_liquidation explainer strips private prices before sending to model and shares safely across owners", async () => {
  const store = createMemoryGuardStore();
  const seenInputs = [];
  const fakeClient = {
    responses: {
      parse: async (req) => {
        seenInputs.push(JSON.parse(req.input));
        return {
          output_parsed: { sentence: "Inside the 5% liquidation band, a fast wick on a long can trigger forced closure." },
          usage: { input_tokens: 80, output_tokens: 18, total_tokens: 98 },
          model: "gpt-5.4-mini",
        };
      },
    },
  };
  const explainer = createDayListExplainer({
    store,
    env: { RYNTRA_AGENT_MODEL_ENABLED: "1", OPENAI_API_KEY: "test-key" },
    client: fakeClient,
    now: () => NOW,
  });
  const sigA = {
    symbol: "SOL",
    kind: "near_liquidation",
    identity: `day-list-watch:${OWNER_A}:${DAY}:SOL:near_liquidation:5:long:1`,
    urgent: true,
    observedAt: new Date(NOW).toISOString(),
    facts: { distancePct: 4.1, markUsd: 150, liquidationUsd: 143.85, tierPct: 5, side: "long" },
  };
  const sigB = {
    ...sigA,
    identity: `day-list-watch:${OWNER_B}:${DAY}:SOL:near_liquidation:5:long:1`,
    facts: { distancePct: 3.3, markUsd: 150, liquidationUsd: 145.05, tierPct: 5, side: "long" },
  };
  const a = await explainer({ locale: "en", signal: sigA, said: "Long position on SOL: mark $150.00, est. liquidation $143.85." });
  const b = await explainer({ locale: "en", signal: sigB, said: "Long position on SOL: mark $150.00, est. liquidation $145.05." });
  assert.ok(a && b && a === b);
  assert.equal(seenInputs.length, 1, "one shared model call across both owners");
  assert.deepEqual(seenInputs[0].facts, { tierPct: 5, side: "long" }, "no private liquidation price or distance sent to provider");
  assert.equal(seenInputs[0].already_said, "");
});

test("sayPick formats futures brief lines cleanly and Ukrainian touches pluralise naturally", () => {
  const solM = marketOf("SOL", { price: fig(152.5), move24h: fig(0.062) });
  const ethM = marketOf("ETH", { price: fig(3_420), move24h: fig(-0.025) });
  const lines = futuresBriefPersonalLines({
    futures: {
      computedAt: NOW,
      markets: [solM, ethM],
      candidates: [{ symbol: "ETH", plan: { side: "short" } }],
      verdict: { code: "CANDIDATES", checked: 2, withSignals: 1 },
      coverage: { total: 2, read: 2, share: 1, enough: true },
    },
    dayListSymbols: ["SOL"],
  });
  const enPick = sayPick({ ids: ["futures:day:SOL", "futures:candidate:ETH"], join: "while" }, lines, "en");
  const ukPick = sayPick({ ids: ["futures:day:SOL", "futures:candidate:ETH"], join: "while" }, lines, "uk");
  assert.equal(enPick, "Over the day: SOL rose 6.2 %, while ETH fell 2.5 %.");
  assert.equal(ukPick, "За добу: SOL зріс на 6,2 %, тоді як ETH знизився на 2,5 %.");

  const w5 = dayListSignalWords(
    { symbol: "SOL", kind: "near_level", identity: "id", urgent: false, observedAt: new Date(NOW).toISOString(), facts: { priceUsd: 140.4, levelUsd: 140, distancePct: 0.29, touches: 5, role: "support" } },
    "uk",
  );
  const w3 = dayListSignalWords(
    { symbol: "SOL", kind: "near_level", identity: "id", urgent: false, observedAt: new Date(NOW).toISOString(), facts: { priceUsd: 140.4, levelUsd: 140, distancePct: 0.29, touches: 3, role: "support" } },
    "uk",
  );
  assert.match(w5.reason, /5 дотиків/);
  assert.match(w3.reason, /3 дотики/);
});

test("runtime symbol indexing matches mixed-case Phoenix symbols (kBONK), near_level ignores live day_high/day_low, and role flips do not double-fire", () => {
  const bonk = marketOf("kBONK", {
    price: fig(0.0000235),
    atr1h: fig(0.000001),
    levels: [
      { ...levelAt(0.0000235, "resistance", 1, 0.0000005), method: "day_high" },
      { ...levelAt(0.0000235, "support", 1, 0.0000005), method: "day_low" },
    ],
  });
  const indexed = indexMarketsBySymbol([bonk]);
  assert.equal(normalizeWatchSymbol("kBONK"), "KBONK");
  assert.ok(indexed.get("KBONK"), "uppercase lookup finds mixed-case Phoenix symbol");

  /* Live intraday day_high/day_low must never spam near_level. */
  const rDay = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "KBONK", market: bonk, position: null, prevState: emptySymbolState(), nowMs: NOW });
  assert.equal(rDay.signals.length, 0);

  /* Two distinct sub-cent swing levels must NOT collide, and support <-> resistance flip on same level must NOT double-fire. */
  const bonkSwingSup = marketOf("kBONK", { price: fig(0.0000235), atr1h: fig(0.0000005), levels: [levelAt(0.00002345, "support", 3, 0.0000003)] });
  const r1 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "KBONK", market: bonkSwingSup, position: null, prevState: emptySymbolState(), nowMs: NOW });
  assert.equal(r1.signals.length, 1);
  const bonkSwingRes = marketOf("kBONK", { price: fig(0.0000234), atr1h: fig(0.0000005), levels: [levelAt(0.00002345, "resistance", 3, 0.0000003)] });
  const r2 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "KBONK", market: bonkSwingRes, position: null, prevState: r1.nextState, nowMs: NOW + 60_000 });
  assert.equal(r2.signals.length, 0, "role flip across same level suppressed by cooldown");
  const bonkOther = marketOf("kBONK", { price: fig(0.0000289), atr1h: fig(0.0000005), levels: [levelAt(0.0000289, "resistance", 3, 0.0000003)] });
  const r3 = evaluateDayListSymbol({ owner: OWNER_A, day: DAY, symbol: "KBONK", market: bonkOther, position: null, prevState: r2.nextState, nowMs: NOW + 120_000 });
  assert.equal(r3.signals.length, 1, "distinct sub-cent level fires independently");
});

test("transient position read failure preserves liquidation hysteresis; clean closure resets it", async () => {
  const store = createMemoryGuardStore();
  await seedDayWatch(store, OWNER_A, ["SOL"], {
    day: DAY,
    state: { SOL: { ...emptySymbolState(), liquidationTiersFired: [10, 5] } },
  });
  const solM = marketOf("SOL", { price: fig(100) });

  /* readPositions returns null (transient 429/network failure) -> tiers MUST be preserved! */
  await runDayListWatchPass({
    store,
    clock: () => NOW,
    readMarkets: async () => indexMarketsBySymbol([solM]),
    readPositions: async () => null,
  });
  const afterFail = await readDayListWatch(store, OWNER_A);
  assert.deepEqual(afterFail.state.SOL.liquidationTiersFired, [10, 5], "transient failure preserves fired tiers");

  /* readPositions returns empty Map (verified zero open positions) -> tiers reset cleanly! */
  await runDayListWatchPass({
    store,
    clock: () => NOW + 60_000,
    readMarkets: async () => indexMarketsBySymbol([solM]),
    readPositions: async () => new Map(),
  });
  const afterClose = await readDayListWatch(store, OWNER_A);
  assert.deepEqual(afterClose.state.SOL.liquidationTiersFired, [], "verified position closure resets tiers");
});

test("futures brief respects STAND_ASIDE vs NOT_ENOUGH_READ, avoids fabricated 0.0% moves, leaves non-futures subscribers untouched, and excludes day-list notes from monitorNotes", async () => {
  const solNoMove = marketOf("SOL", { price: fig(150), move24h: null });
  const notEnoughLines = futuresBriefPersonalLines({
    futures: {
      computedAt: NOW,
      markets: [solNoMove],
      candidates: [],
      verdict: { code: "NOT_ENOUGH_READ", checked: 1, withSignals: 0 },
      coverage: { total: 30, read: 4, share: 0.13, enough: false },
    },
    dayListSymbols: ["SOL"],
  });
  assert.equal(notEnoughLines.length, 1, "no false STAND_ASIDE on NOT_ENOUGH_READ");
  assert.match(notEnoughLines[0].en, /24h move unavailable/);
  assert.deepEqual(notEnoughLines[0].figures.moves, [], "no fabricated 0% move");

  const standLines = futuresBriefPersonalLines({
    futures: {
      computedAt: NOW,
      markets: [solNoMove],
      candidates: [],
      verdict: { code: "STAND_ASIDE", checked: 30, withSignals: 0 },
      coverage: { total: 30, read: 30, share: 1, enough: true },
    },
    dayListSymbols: [],
  });
  assert.equal(standLines.length, 1);
  assert.equal(standLines[0].id, "futures:stand");
  assert.equal(lineSource(standLines[0], "en"), "Phoenix", "lineSource prints Phoenix, not Monitoring");
  assert.equal(lineSource(standLines[0], "uk"), "Phoenix");
  assert.deepEqual(futuresCoinLinksOf(standLines), [], "STAND_ASIDE /futures/today is never parsed as a TODAY coin button");

  /* Impossible rollover calendar dates are rejected cleanly, and malformed trader state returns null (preserves hysteresis). */
  assert.equal(isDayListFresh({ day: "2026-02-31" }, Date.parse("2026-03-03T12:00:00.000Z")), false);
  assert.equal(positionsFromTraderState({ unexpected: true }, { params: [], spot: {}, markBySymbol: new Map() }), null);

  /* Legacy non-futures brief subscriber (no dayWatch record) stays untouched when readFutures is supplied. */
  const store = createMemoryGuardStore();
  const nineKyiv = Date.parse("2026-12-04T07:00:00.000Z");
  await writeSettings(
    store,
    {
      schema: "ryntra.assistant.brief-settings",
      version: 1,
      owner: OWNER_B,
      enabled: true,
      time: "09:00",
      zone: "Europe/Kyiv",
      locale: "en",
      createdAt: new Date(nineKyiv - 3_600_000).toISOString(),
      updatedAt: new Date(nineKyiv - 3_600_000).toISOString(),
    },
    null,
  );
  const readers = {
    spotMarket: async () => ({ ok: true, market: { price: 150, change24hPct: 1.0, verified: true }, observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    movers: async () => ({ ok: true, window: "h24", up: [], down: [], observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    news: async () => ({ ok: true, items: [], observedAt: new Date(nineKyiv).toISOString(), stale: false }),
    watchlist: async () => [],
    holdings: async (owner) => ({ ok: true, owner, holdings: [], tokenRead: "COMPLETE", observedAt: new Date(nineKyiv).toISOString(), sourceHost: "rpc.test" }),
  };
  await runBriefPass({
    store,
    readers,
    model: null,
    clock: () => nineKyiv,
    price: () => 0,
    readFutures: async () => ({
      computedAt: nineKyiv,
      markets: [marketOf("SOL")],
      candidates: [{ symbol: "SOL", plan: { side: "long" } }],
      verdict: { code: "CANDIDATES", checked: 1, withSignals: 1 },
      coverage: { total: 1, read: 1, share: 1, enough: true },
    }),
  });
  const legacyRecord = await readBrief(store, OWNER_B, DAY);
  assert.equal(legacyRecord.personalState, "unchanged", "legacy subscriber gets unchanged, no futures injection");
  assert.equal(legacyRecord.personal, null);
  assert.equal((await briefTelegramDelivery(store, OWNER_B, DAY, "en")).href, null, "legacy brief preserves default briefHref");

  /* Day-list inbox alerts must be excluded from monitorNotes() and translate Open/Відкрити CTA cleanly via noteForChat. */
  await seedDayWatch(store, OWNER_A, ["SOL"], { day: DAY, locale: "en" });
  const explainCalls = [];
  const near = marketOf("SOL", { price: fig(140.2), levels: [levelAt(140.0, "support", 4, 0.5)] });
  await runDayListWatchPass({
    store,
    clock: () => NOW,
    readMarkets: async () => indexMarketsBySymbol([near]),
    explain: async (ask) => {
      explainCalls.push(ask);
      return "Price is testing a four-touch support band.";
    },
  });
  const inbox = await listInbox(store, OWNER_A);
  assert.equal(inbox.length, 1);
  assert.equal(monitorNotes(inbox).length, 0, "day-list watch notes do not leak into monitorNotes()");
  const translated = noteForChat(inbox[0], "uk");
  assert.equal(translated.locale, "uk");
  assert.equal(translated.cta, "Відкрити SOL");
  assert.equal(explainCalls.length, 1);

  /* Idempotency check skips LLM when inbox note already exists (e.g. overlapping cron pass before CAS state saved). */
  await runDayListWatchPass({
    store,
    clock: () => NOW + 1_000,
    readMarkets: async () => indexMarketsBySymbol([near]),
    explain: async (ask) => {
      explainCalls.push(ask);
      return "Should not be called again.";
    },
  });
  assert.equal(explainCalls.length, 1, "existing inbox note skips duplicate LLM call");
});

test("the scheduled brief carries the day's plan for a candidate: entry zone, stop and target, each figure counted", () => {
  const eth = marketOf("ETH", { price: fig(3_420), move24h: fig(-0.025) });
  const plan = { side: "short", entry: { low: 3_410, high: 3_430, mid: 3_420 }, stop: 3_480, target: 3_300 };
  const [line] = futuresBriefPersonalLines({
    futures: { computedAt: NOW, markets: [eth], candidates: [{ symbol: "ETH", plan }], verdict: null, coverage: { total: 1, read: 1, share: 1, enough: true } },
    dayListSymbols: [],
  });
  assert.match(line.en, /plan: entry \$3,410\.00–\$3,430\.00, stop \$3,480\.00, target \$3,300\.00$/);
  assert.match(line.uk, /план: вхід .+, стоп .+, ціль .+$/);
  assert.deepEqual(line.figures.usd, [3_420, 3_410, 3_430, 3_480, 3_300]);
});
