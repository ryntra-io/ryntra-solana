// Run from repo root: node --test terminal/leagues/leagues.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { setLeaguesEnv, useLeaguesStore } from "./store.ts";
import {
  actionHrefFor,
  filterEntries,
  formatCountdown,
  formatMultiplier,
  formatPct,
  formatScore,
  formatSeasonSpan,
  formatUsdcFigure,
  parseBoardResponse,
  progressRatio,
  shortWallet,
  valueTone,
  walletHrefFor,
} from "./view.ts";
import { LEAGUES } from "./words.ts";

const W1 = "11111111111111111111111111111112";
const W2 = "22222222222222222222222222222223";

const SAMPLE_BOARD = {
  league: "traders",
  season: {
    id: "2026-11-30",
    startMs: Date.UTC(2026, 10, 30, 0, 0, 0),
    endMs: Date.UTC(2026, 11, 7, 0, 0, 0),
    weekNumber: 49,
    status: "live",
    remainingMs: 36 * 3_600_000,
  },
  availableSeasons: [],
  fund: {
    wallet: W2,
    balanceMicro: "5000000000",
    balanceUsdc: "5000.00",
    weeklyPoolMicro: "1000000000",
    weeklyPoolUsdc: "1000.00",
    leaguePoolMicro: "333400000",
    leaguePoolUsdc: "333.40",
    poolBps: 2000,
    walletCapBps: 2500,
    configured: true,
  },
  divisions: [
    { id: "master", poolBps: 5000, poolMicro: "166700000", poolUsdc: "166.70", participants: 1, qualified: 1, positiveQualified: 1, promoteCount: 0, relegateCount: 0 },
    { id: "gold", poolBps: 3000, poolMicro: "100020000", poolUsdc: "100.02", participants: 0, qualified: 0, positiveQualified: 0, promoteCount: 0, relegateCount: 0 },
    { id: "silver", poolBps: 1500, poolMicro: "50010000", poolUsdc: "50.01", participants: 0, qualified: 0, positiveQualified: 0, promoteCount: 0, relegateCount: 0 },
    { id: "bronze", poolBps: 500, poolMicro: "16670000", poolUsdc: "16.67", participants: 1, qualified: 0, positiveQualified: 0, promoteCount: 0, relegateCount: 0 },
  ],
  entries: [
    {
      wallet: W1,
      league: "traders",
      division: "master",
      joinedAt: Date.UTC(2026, 10, 30, 1, 0, 0),
      qualified: true,
      score: 8.45,
      returnPct: 0.169,
      drawdownPct: 0.02,
      disciplineMultiplier: 1.2,
      stopShare: 1,
      tradesCount: 6,
      activeDays: 4,
      marketsCount: 0,
      hitsCount: 0,
      agentsCount: 0,
      netUsd: 169,
      partial: false,
      rank: 1,
      divisionRank: 1,
      movement: "stay",
      payoutMicro: "41675000",
      payoutUsdc: "41.675",
    },
    {
      wallet: W2,
      league: "traders",
      division: "bronze",
      joinedAt: Date.UTC(2026, 10, 30, 2, 0, 0),
      qualified: false,
      score: -1.2,
      returnPct: -0.03,
      drawdownPct: 0.025,
      disciplineMultiplier: 0.8,
      stopShare: 0,
      tradesCount: 1,
      activeDays: 1,
      marketsCount: 0,
      hitsCount: 0,
      agentsCount: 0,
      netUsd: -30,
      partial: false,
      rank: 2,
      divisionRank: 1,
      movement: "stay",
      payoutMicro: "0",
      payoutUsdc: "0.00",
    },
  ],
  totals: { participants: 2, qualified: 1 },
  me: null,
  rules: {
    minDrawdownPct: 0.02,
    disciplineMin: 0.8,
    disciplineMax: 1.2,
    minTrades: 3,
    minDays: 3,
    minMarkets: 5,
    promotionShare: 0.2,
    relegationShare: 0.2,
    maxWalletShareBps: 2500,
  },
  observedAt: Date.UTC(2026, 11, 5, 12, 0, 0),
};

test("view formatting matches EN and UK conventions and routes cleanly", () => {
  assert.equal(shortWallet(W1), "111111…1112");
  assert.equal(formatScore(8.45, "en"), "+8.45");
  assert.equal(formatScore(8.45, "uk"), "+8,45");
  assert.equal(formatScore(-1.2, "en"), "−1.20");
  assert.equal(formatPct(0.145, "en"), "+14.5%");
  assert.equal(formatPct(0.145, "uk"), "+14,5%");
  assert.equal(formatMultiplier(1.2, "uk"), "1,20×");
  assert.equal(formatUsdcFigure("1234.50", "en"), "1 235");
  assert.equal(formatUsdcFigure("41.675", "uk"), "41,68");
  assert.equal(formatCountdown(26 * 3_600_000, "en"), "1d 2h");
  assert.equal(formatCountdown(26 * 3_600_000, "uk"), "1 д 2 г");
  assert.ok(formatSeasonSpan(SAMPLE_BOARD.season, "en").includes("–"));
  assert.equal(valueTone(1), "up");
  assert.equal(valueTone(-1), "down");
  assert.equal(valueTone(0), undefined);
  assert.equal(walletHrefFor("traders", W1), `/futures/journal?owner=${W1}`);
  assert.equal(walletHrefFor("predictors", W1), `/wallet/${W1}`);
  assert.equal(actionHrefFor("traders"), "/futures");
  assert.equal(actionHrefFor("predictors"), "/predictions");
  assert.equal(actionHrefFor("agents"), "/agent?ai=futures");
  assert.equal(progressRatio({ primary: 3, primaryRequired: 3, secondary: 1, secondaryRequired: 3 }), (1 + 1 / 3) / 2);
  assert.equal(filterEntries(SAMPLE_BOARD.entries, "master", "").length, 1);
  assert.equal(filterEntries(SAMPLE_BOARD.entries, "all", "222222").length, 1);
  assert.ok(parseBoardResponse(SAMPLE_BOARD));
  assert.equal(parseBoardResponse({}), null);
  assert.equal(LEAGUES.en.title, "Leagues");
  assert.equal(LEAGUES.uk.title, "Ліги");
});

test("leagues store reads public board and completes proof-gated join flow", async () => {
  let joinPosted = 0;
  setLeaguesEnv({
    fetch: async (url, init) => {
      if (url.startsWith("/api/leagues/join") && init?.method === "POST") {
        joinPosted += 1;
        return { ok: true, status: 201, json: async () => ({ ok: true, alreadyJoined: false }) };
      }
      return { ok: true, status: 200, json: async () => SAMPLE_BOARD };
    },
    prove: async () => ({ ok: true }),
  });

  await useLeaguesStore.getState().read({ league: "traders", seasonId: null, wallet: null, force: true });
  assert.equal(useLeaguesStore.getState().status, "ready");
  assert.equal(useLeaguesStore.getState().board?.entries.length, 2);

  const ok = await useLeaguesStore.getState().join({ wallet: "phantom", address: W1 }, "traders", null);
  assert.equal(ok, true);
  assert.equal(joinPosted, 1);
  assert.equal(useLeaguesStore.getState().joinStatus, "idle");

  /* Declined wallet signature surfaces clean declined error without calling POST. */
  setLeaguesEnv({
    prove: async () => ({ ok: false, state: "declined", message: "Cancelled" }),
  });
  const declined = await useLeaguesStore.getState().join({ wallet: "phantom", address: W1 }, "traders", null);
  assert.equal(declined, false);
  assert.equal(joinPosted, 1);
  assert.equal(useLeaguesStore.getState().joinError, "declined");
});
