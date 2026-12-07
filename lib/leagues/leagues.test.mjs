// Run from repo root: node --test lib/leagues/leagues.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { createMemoryGuardStore } from "../guard/store.ts";
import { assembleLeagueBoard } from "./board.ts";
import { compareScoreRows, divisionBands, resolveDivisions } from "./divisions.ts";
import { buildFundSummary, readFundConfig } from "./fund.server.ts";
import { DIVISION_POOL_BPS, ENTRY_DIVISION, LEAGUE_POOL_BPS, LEAGUE_RULES, divisionStep } from "./model.ts";
import { distributeDivisionPool, formatMicroUsdc, parseUsdcToMicro, splitLeaguePoolAcrossDivisions, splitWeeklyPoolAcrossLeagues } from "./payouts.ts";
import { accountCollateralUsd, carriedOverClosedLossUsd, openUnrealizedLossOf, partitionVaultTripsByRecord, spotCyclesFrom } from "./read.server.ts";
import {
  compositeCapitalScore,
  disciplineMultiplierOf,
  leagueFirstMinuteStop,
  peakConcurrentExposure,
  predictionMarketScore,
  scoreAgent,
  scorePredictor,
  scoreTrader,
} from "./scoring.ts";
import { DAY_MS, WEEK_MS, isoWeekNumber, parseSeasonId, recentSeasons, seasonIdAt, seasonWindow, stepSeasonId, weekStartMs } from "./season.ts";
import { FINALIZE_GRACE_MS, getLeagueBoard, getMyLeaguesSummary, joinLeague } from "./service.server.ts";
import {
  applySeasonDivision,
  enrollMember,
  invalidateLiveSeasonSnapshot,
  listMembers,
  readMember,
  readSeasonSnapshot,
  readVaultCommits,
  saveSeasonSnapshot,
  writeVaultCommits,
} from "./store.ts";

const W1 = "11111111111111111111111111111112";
const W2 = "22222222222222222222222222222223";
const W3 = "33333333333333333333333333333334";
const W4 = "44444444444444444444444444444445";
const W5 = "55555555555555555555555555555556";
const W6 = "66666666666666666666666666666667";

/** Helper to construct a closed Phoenix Trip fixture. */
function makeTrip({
  id,
  symbol = "SOL",
  side = "long",
  openedAt,
  closedAt,
  entryNotionalUsd = 1_000,
  netUsd,
  stop = "set",
  fundingPartial = false,
}) {
  return {
    id,
    symbol,
    subaccount: 0,
    side,
    openedAt,
    closedAt,
    fills: [],
    peakUnits: 10,
    entryPriceUsd: entryNotionalUsd / 10,
    exitPriceUsd: (entryNotionalUsd + netUsd) / 10,
    entryNotionalUsd,
    grossUsd: netUsd + 1,
    feesUsd: 1,
    fundingUsd: 0,
    netUsd,
    returnPct: entryNotionalUsd > 0 ? (netUsd / entryNotionalUsd) * 100 : null,
    feesPartial: false,
    fundingPartial,
    liquidated: false,
    stop,
    stopPriceUsd: stop === "set" || stop === "fired" ? 95 : null,
  };
}

function makeStopOrder(symbol, placedAt, endedAt = null) {
  return {
    id: `${symbol}:${placedAt}`,
    symbol,
    status: "filled",
    side: "sell",
    priceUsd: 95,
    sizeUnits: 10,
    filledUnits: 10,
    leftUnits: 0,
    reduceOnly: true,
    stop: true,
    placedAt,
    endedAt,
  };
}

/* ---------------------------------------------------------------- seasons */

test("season windows run strictly Monday 00:00 UTC to next Monday 00:00 UTC", () => {
  /* 2026-12-05 is a Saturday; Monday of that week is 2026-11-30. */
  const sat = Date.UTC(2026, 11, 5, 14, 30, 0);
  const monStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  assert.equal(weekStartMs(sat), monStart);
  assert.equal(seasonIdAt(sat), "2026-11-30");
  assert.equal(parseSeasonId("2026-11-30"), monStart);
  /* Tuesday or Sunday is rejected as a season id. */
  assert.equal(parseSeasonId("2026-12-01"), null);
  assert.equal(parseSeasonId("2026-12-06"), null);
  assert.equal(parseSeasonId("not-a-date"), null);

  const live = seasonWindow("2026-11-30", sat);
  assert.ok(live);
  assert.equal(live.status, "live");
  assert.equal(live.startMs, monStart);
  assert.equal(live.endMs, monStart + WEEK_MS);
  assert.equal(live.remainingMs, monStart + WEEK_MS - sat);
  assert.equal(live.weekNumber, isoWeekNumber(monStart));

  const prev = stepSeasonId("2026-11-30", -1);
  assert.equal(prev, "2026-11-23");
  const closed = seasonWindow(prev, sat);
  assert.equal(closed?.status, "closed");
  assert.equal(closed?.remainingMs, 0);

  const list = recentSeasons(sat, 4);
  assert.equal(list.length, 5);
  assert.equal(list[0].id, "2026-11-30");
  assert.equal(list[4].id, "2026-11-02");
});

/* ---------------------------------------------------------------- trader scoring */

test("traders: volume and leverage give zero extra points; discipline and lower drawdown win", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const joinedAt = seasonStart;

  /* Trader A: $1 000 collateral, 1x notional ($1 000), +$100 net over 3 days, 100 % first-minute stops. */
  const tripsA = [
    makeTrip({ id: "a1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 100_000, entryNotionalUsd: 1_000, netUsd: 40, stop: "set" }),
    makeTrip({ id: "a2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 100_000, entryNotionalUsd: 1_000, netUsd: -20, stop: "fired" }),
    makeTrip({ id: "a3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 100_000, entryNotionalUsd: 1_000, netUsd: 80, stop: "set" }),
  ];
  const ordersA = [
    makeStopOrder("SOL", seasonStart + 15_000),
    makeStopOrder("SOL", seasonStart + DAY_MS + 20_000),
    makeStopOrder("SOL", seasonStart + 2 * DAY_MS + 10_000),
  ];

  /* Trader B: same $1 000 collateral, 10x leverage ($10 000 notional) on the EXACT SAME price moves (10x PnL & drawdown) and same stops. */
  const tripsB = tripsA.map((t) => ({
    ...t,
    id: `b-${t.id}`,
    entryNotionalUsd: t.entryNotionalUsd * 10,
    peakUnits: t.peakUnits * 10,
    netUsd: t.netUsd * 10,
  }));
  const ordersB = ordersA.map((o) => ({ ...o, sizeUnits: o.sizeUnits * 10 }));

  const scoreA = scoreTrader({
    wallet: W1,
    division: "bronze",
    joinedAt,
    season,
    closedTrips: tripsA,
    orders: ordersA,
    joinCollateralUsd: 1_000,
    currentCollateralUsd: 1_100,
  });
  const scoreB = scoreTrader({
    wallet: W2,
    division: "bronze",
    joinedAt,
    season,
    closedTrips: tripsB,
    orders: ordersB,
    joinCollateralUsd: 1_000,
    currentCollateralUsd: 2_000,
  });

  assert.equal(scoreA.qualified, true);
  assert.equal(scoreB.qualified, true);
  assert.equal(scoreA.score, scoreB.score, "10x leverage on the same price path yields the exact same score as 1x");
  assert.equal(scoreA.disciplineMultiplier, 1.2);
  assert.equal(scoreA.stopShare, 1);

  /* Zero-drawdown 20x leverage cannot multiply score over 1x either (drawdown floor scales with leverage). */
  const wins1x = [
    makeTrip({ id: "z1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 60_000, entryNotionalUsd: 1_000, netUsd: 40 }),
    makeTrip({ id: "z2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 60_000, entryNotionalUsd: 1_000, netUsd: 30 }),
    makeTrip({ id: "z3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 60_000, entryNotionalUsd: 1_000, netUsd: 30 }),
  ];
  const wins20x = wins1x.map((t) => ({ ...t, id: `20-${t.id}`, entryNotionalUsd: 20_000, peakUnits: 200, netUsd: t.netUsd * 20 }));
  const z1 = scoreTrader({ wallet: W1, division: "bronze", joinedAt, season, closedTrips: wins1x, orders: null, joinCollateralUsd: 1_000, currentCollateralUsd: 1_100 });
  const z20 = scoreTrader({ wallet: W2, division: "bronze", joinedAt, season, closedTrips: wins20x, orders: null, joinCollateralUsd: 1_000, currentCollateralUsd: 3_000 });
  assert.equal(z1.score, z20.score, "20x leverage at 0% drawdown gets zero extra points over 1x");

  /* Trader C: same PnL but zero stops placed (discipline = 0.8) scores strictly lower. */
  const tripsC = tripsA.map((t) => ({ ...t, id: `c-${t.id}`, stop: "none" }));
  const scoreC = scoreTrader({
    wallet: W3,
    division: "bronze",
    joinedAt,
    season,
    closedTrips: tripsC,
    orders: [],
    joinCollateralUsd: 1_000,
    currentCollateralUsd: 1_100,
  });
  assert.equal(scoreC.disciplineMultiplier, 0.8);
  assert.ok(scoreA.score > scoreC.score);
  assert.ok(Math.abs(scoreA.score / scoreC.score - 1.5) < 1e-3, "1.2 / 0.8 = 1.5x discipline ratio");
});

test("traders: late stop (>60s after entry) counts as missing first-minute stop", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const trips = [
    makeTrip({ id: "t1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 300_000, netUsd: 30, stop: "set" }),
    makeTrip({ id: "t2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 300_000, netUsd: 30, stop: "set" }),
    makeTrip({ id: "t3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 300_000, netUsd: 40, stop: "set" }),
  ];
  /* Stop placed 120 seconds after entry on all 3 trades, each ending when its trade closed. */
  const lateOrders = [
    makeStopOrder("SOL", seasonStart + 121_000, seasonStart + 300_000),
    makeStopOrder("SOL", seasonStart + DAY_MS + 120_000, seasonStart + DAY_MS + 300_000),
    makeStopOrder("SOL", seasonStart + 2 * DAY_MS + 120_000, seasonStart + 2 * DAY_MS + 300_000),
  ];
  const res = scoreTrader({
    wallet: W1,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    closedTrips: trips,
    orders: lateOrders,
    joinCollateralUsd: 1_000,
    currentCollateralUsd: 1_100,
  });
  assert.equal(res.stopShare, 0);
  assert.equal(res.disciplineMultiplier, 0.8);
});

test("traders: trades opened before joining are ignored; requires >=3 trades AND >=3 distinct UTC days", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const joinedAt = seasonStart + DAY_MS;

  const trips = [
    /* Opened before joining, closed after joining -> MUST be excluded (anti-cherry-picking). */
    makeTrip({ id: "pre", openedAt: seasonStart + 1_000, closedAt: joinedAt + 60_000, netUsd: 500 }),
    /* 3 trades after join, but all on the SAME UTC day -> unqualified (only 1 active day). */
    makeTrip({ id: "d1a", openedAt: joinedAt + 10_000, closedAt: joinedAt + 20_000, netUsd: 10 }),
    makeTrip({ id: "d1b", openedAt: joinedAt + 30_000, closedAt: joinedAt + 40_000, netUsd: 10 }),
    makeTrip({ id: "d1c", openedAt: joinedAt + 50_000, closedAt: joinedAt + 60_000, netUsd: 10 }),
  ];

  const res = scoreTrader({
    wallet: W1,
    division: "bronze",
    joinedAt,
    season,
    closedTrips: trips,
    orders: null,
    joinCollateralUsd: 1_000,
    currentCollateralUsd: 1_530,
  });
  assert.equal(res.tradesCount, 3, "pre-join trade is excluded");
  assert.equal(res.activeDays, 1);
  assert.equal(res.qualified, false);
  assert.equal(res.netUsd, 30);
});

test("traders: end-of-week withdrawal cannot inflate return-on-collateral", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const trips = [
    makeTrip({ id: "w1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 60_000, entryNotionalUsd: 20_000, netUsd: 50 }),
    makeTrip({ id: "w2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 60_000, entryNotionalUsd: 20_000, netUsd: 50 }),
    makeTrip({ id: "w3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 60_000, entryNotionalUsd: 20_000, netUsd: 50 }),
  ];
  /* Trader joined with $2 000 and withdrew to $1 before week close. */
  const withdrawn = scoreTrader({
    wallet: W1,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    closedTrips: trips,
    orders: null,
    joinCollateralUsd: 2_000,
    currentCollateralUsd: 1,
  });
  assert.ok(withdrawn.returnPct !== null && withdrawn.returnPct <= 0.1, `returnPct (${withdrawn.returnPct}) must stay anchored to join collateral`);
});

test("composite score is monotonic in discipline for both positive and negative R", () => {
  assert.ok(compositeCapitalScore(0.1, 0.05, 1.2) > compositeCapitalScore(0.1, 0.05, 0.8));
  assert.ok(compositeCapitalScore(-0.1, 0.05, 1.2) > compositeCapitalScore(-0.1, 0.05, 0.8));
  assert.equal(compositeCapitalScore(0, 0.05, 1.2), 0);
  assert.equal(disciplineMultiplierOf(null), 1);
  assert.equal(disciplineMultiplierOf(0), LEAGUE_RULES.disciplineMin);
  assert.equal(disciplineMultiplierOf(1), LEAGUE_RULES.disciplineMax);
});

/* ---------------------------------------------------------------- predictor scoring */

test("predictors: exact +(1-q) / -q math, zero EV against calibrated crowd, ignores bet size and non-Ryntra markets", () => {
  assert.ok(Math.abs(predictionMarketScore("yes", "yes", 2_000) - 0.8) < 1e-9);
  assert.ok(Math.abs(predictionMarketScore("yes", "no", 2_000) - -0.2) < 1e-9);
  assert.ok(Math.abs(predictionMarketScore("no", "no", 2_000) - 0.2) < 1e-9);
  assert.ok(Math.abs(predictionMarketScore("no", "yes", 2_000) - -0.8) < 1e-9);
  /* Zero expectation check: q*(1-q) + (1-q)*(-q) === 0 */
  const q = 0.37;
  const ev = q * predictionMarketScore("yes", "yes", 3_700) + (1 - q) * predictionMarketScore("yes", "no", 3_700);
  assert.ok(Math.abs(ev) < 1e-12);

  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const t0 = Math.floor(seasonStart / 1_000) + 100;

  const baseMarkets = [
    { market: "M1", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 1000, launchYesBps: 4_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 },
    { market: "M2", ryntraJudged: true, winning: "no", voided: false, decidedAtSec: t0 + 2000, launchYesBps: 7_000, yesAmount: 0n, noAmount: 1_000_000n, committedAtSec: t0 },
    { market: "M3", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 3000, launchYesBps: 5_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 },
    { market: "M4", ryntraJudged: true, winning: "no", voided: false, decidedAtSec: t0 + 4000, launchYesBps: 6_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 }, // miss: -0.6
    { market: "M5", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 5000, launchYesBps: 3_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 }, // hit: +0.7
    /* Should be IGNORED: self-judged custom event, voided vault, equal two-sided hedge, pre-join commit. */
    { market: "M_CUSTOM", ryntraJudged: false, winning: "yes", voided: false, decidedAtSec: t0 + 6000, launchYesBps: 1_000, yesAmount: 10_000_000n, noAmount: 0n, committedAtSec: t0 },
    { market: "M_VOID", ryntraJudged: true, winning: "yes", voided: true, decidedAtSec: t0 + 6000, launchYesBps: 1_000, yesAmount: 10_000_000n, noAmount: 0n, committedAtSec: t0 },
    { market: "M_HEDGE", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 6000, launchYesBps: 1_000, yesAmount: 5_000_000n, noAmount: 5_000_000n, committedAtSec: t0 },
    { market: "M_PRE", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 6000, launchYesBps: 1_000, yesAmount: 5_000_000n, noAmount: 0n, committedAtSec: t0 - 500 },
  ];

  const smallStake = scorePredictor({ wallet: W1, division: "bronze", joinedAt: seasonStart, season, markets: baseMarkets });
  const whaleStake = scorePredictor({
    wallet: W2,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    markets: baseMarkets.map((m) => ({ ...m, yesAmount: m.yesAmount * 10_000n, noAmount: m.noAmount * 10_000n })),
  });

  assert.equal(smallStake.qualified, true);
  assert.equal(smallStake.marketsCount, 5);
  assert.equal(smallStake.hitsCount, 4);
  /* +0.6 + 0.7 + 0.5 - 0.6 + 0.7 = +1.9 */
  assert.equal(smallStake.score, 1.9);
  assert.equal(whaleStake.score, smallStake.score, "stake size adds zero points");
});

/* ---------------------------------------------------------------- agent scoring */

test("agents: scores budget agents by return on signed budget, drawdown, and stop discipline", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const trips = [
    makeTrip({ id: "f1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 60_000, entryNotionalUsd: 500, netUsd: 25, stop: "set" }),
    makeTrip({ id: "f2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 60_000, entryNotionalUsd: 500, netUsd: -10, stop: "fired" }),
    makeTrip({ id: "f3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 60_000, entryNotionalUsd: 500, netUsd: 35, stop: "set" }),
  ];
  const orders = [
    { ...makeStopOrder("SOL", seasonStart + 5_000), priceUsd: 45 },
    { ...makeStopOrder("SOL", seasonStart + DAY_MS + 5_000), priceUsd: 45 },
    { ...makeStopOrder("SOL", seasonStart + 2 * DAY_MS + 5_000), priceUsd: 45 },
  ];

  const scored = scoreAgent({
    wallet: W1,
    division: "silver",
    joinedAt: seasonStart,
    season,
    agents: [{ kind: "futures", vault: W6, budgetUsd: 500, closedTrips: trips, orders }],
  });

  assert.equal(scored.qualified, true);
  assert.equal(scored.agentsCount, 1);
  assert.equal(scored.tradesCount, 3);
  assert.equal(scored.activeDays, 3);
  assert.equal(scored.netUsd, 50);
  /* 1x notional ($500 on $500 budget): R = 50 / 500 = 0.10; dd = 10 / 500 = 0.02; base = 5.0; disc = 1.2 -> 6.0 */
  assert.equal(scored.returnPct, 0.1);
  assert.equal(scored.drawdownPct, 0.02);
  assert.equal(scored.disciplineMultiplier, 1.2);
  assert.equal(scored.score, 6);
});

/* ---------------------------------------------------------------- divisions & payouts */

test("divisions: top 20 % promote, bottom 20 % relegate, unqualified upper-tier drops", () => {
  const mk = (wallet, division, score, qualified = true) => ({
    wallet,
    league: "traders",
    division,
    joinedAt: 1_000,
    qualified,
    score,
    returnPct: score * 0.02,
    drawdownPct: 0.02,
    disciplineMultiplier: 1,
    stopShare: 0.5,
    tradesCount: qualified ? 5 : 1,
    activeDays: qualified ? 3 : 1,
    marketsCount: 0,
    hitsCount: 0,
    agentsCount: 0,
    netUsd: score * 10,
    partial: false,
  });

  const rows = [
    mk(W1, "silver", 12),
    mk(W2, "silver", 8),
    mk(W3, "silver", 5),
    mk(W4, "silver", 2),
    mk(W5, "silver", -1),
    mk(W6, "silver", 0, false),
  ];

  const resolved = resolveDivisions(rows);
  const silver = resolved.get("silver");
  assert.ok(silver);
  assert.equal(silver.promoteCount, 1, "top 20% of 5 qualified = 1");
  assert.equal(silver.relegateCount, 1, "bottom 20% of 5 qualified = 1");
  assert.equal(silver.rows[0].movement, "up");
  assert.equal(silver.rows[0].nextDivision, "gold");
  assert.equal(silver.rows[1].movement, "stay");
  assert.equal(silver.rows[4].movement, "down");
  assert.equal(silver.rows[4].nextDivision, "bronze");
  assert.equal(silver.rows[5].movement, "down", "unqualified in silver drops to bronze");
  assert.equal(divisionStep("bronze", -1), "bronze");
  assert.equal(divisionStep("master", 1), "master");
  assert.ok(compareScoreRows(rows[0], rows[1]) < 0);
  assert.deepEqual(divisionBands("master", [rows[0], rows[1]]).promoteCount, 0);
});

test("payouts: exact integer micro-USDC conservation, 25 % wallet cap water-filling, empty upper divisions return to fund", () => {
  assert.equal(Object.values(DIVISION_POOL_BPS).reduce((a, b) => a + b, 0), 10_000);
  assert.equal(Object.values(LEAGUE_POOL_BPS).reduce((a, b) => a + b, 0), 10_000);
  assert.equal(parseUsdcToMicro("125.50"), 125_500_000n);
  assert.equal(formatMicroUsdc(125_500_000n), "125.50");

  const weekly = 1_000_000_000n; // $1,000
  const byLeague = splitWeeklyPoolAcrossLeagues(weekly);
  assert.equal(byLeague.traders + byLeague.predictors + byLeague.agents, weekly);

  const byDiv = splitLeaguePoolAcrossDivisions(byLeague.traders);
  assert.equal(byDiv.master + byDiv.gold + byDiv.silver + byDiv.bronze, byLeague.traders);
  assert.ok(byDiv.master > byDiv.gold && byDiv.gold > byDiv.silver && byDiv.silver > byDiv.bronze);

  /* 1 winner alone in a $100 division pool can claim at most 25 % ($25); $75 stays in fund. */
  const solo = distributeDivisionPool(100_000_000n, [{ wallet: W1, qualified: true, score: 50 }]);
  assert.equal(solo.payoutsByWallet.get(W1), 25_000_000n);
  assert.equal(solo.distributedMicro, 25_000_000n);
  assert.equal(solo.returnedToFundMicro, 75_000_000n);

  /* Water-filling with 5 winners where #1 has a huge score: #1 caps at $25, rest split remaining $75 proportionally. */
  const five = distributeDivisionPool(100_000_000n, [
    { wallet: W1, qualified: true, score: 100 },
    { wallet: W2, qualified: true, score: 20 },
    { wallet: W3, qualified: true, score: 15 },
    { wallet: W4, qualified: true, score: 10 },
    { wallet: W5, qualified: true, score: 5 },
  ]);
  assert.equal(five.payoutsByWallet.get(W1), 25_000_000n, "leader capped at 25%");
  assert.equal(five.payoutsByWallet.get(W2), 25_000_000n, "second also hits 25% cap after water-fill");
  for (const [, amt] of five.payoutsByWallet) {
    assert.ok(amt <= 25_000_000n, "no wallet exceeds 25% cap");
  }
  assert.ok(five.distributedMicro <= 100_000_000n);
  assert.equal(five.distributedMicro + five.returnedToFundMicro, 100_000_000n);
});

test("fund summary never promises more than the actual fund wallet balance", () => {
  const cfg = readFundConfig({
    RYNTRA_PARI_MARKETS: W1,
    RYNTRA_LEAGUES_WEEKLY_USDC: "500",
  });
  const capped = buildFundSummary("traders", cfg, 120_000_000n);
  assert.equal(capped.weeklyPoolMicro, "120000000", "capped to actual balance $120");
  const unconfigured = buildFundSummary("traders", readFundConfig({}), null);
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.weeklyPoolMicro, "0");
});

/* ---------------------------------------------------------------- store & service */

test("store & service: idempotent join, season finalization advances division once, rejects future seasons", async () => {
  const store = createMemoryGuardStore();
  const sat = Date.UTC(2026, 11, 5, 12, 0, 0);
  const mon = Date.UTC(2026, 10, 30, 0, 0, 0);
  const prevMon = mon - WEEK_MS;

  /* Enroll W1 in prev week. */
  const e1 = await enrollMember(store, "traders", W1, prevMon + 1_000, 1_000);
  assert.equal(e1.alreadyJoined, false);
  assert.equal(e1.member.division, ENTRY_DIVISION);

  /* Joining again does not reset joinedAt or division. */
  const e2 = await enrollMember(store, "traders", W1, sat, 50);
  assert.equal(e2.alreadyJoined, true);
  assert.equal(e2.member.joinedAt, prevMon + 1_000);
  assert.equal(e2.member.joinCollateralUsd, 1_000);
  assert.equal((await listMembers(store, "traders")).length, 1);

  /* Vault commits cache keeps complete launched commits immutable and refuses incomplete writes. */
  await writeVaultCommits(store, {
    v: 1,
    vault: W6,
    launched: true,
    complete: false,
    readAt: sat,
    commits: [],
  });
  assert.equal(await readVaultCommits(store, W6), null, "incomplete RPC read must never poison immutable cache");

  await writeVaultCommits(store, {
    v: 1,
    vault: W6,
    launched: true,
    complete: true,
    readAt: sat,
    commits: [{ wallet: W1, side: "yes", amount: "1000000", atSec: Math.floor(prevMon / 1000) + 10 }],
  });
  const commits = await readVaultCommits(store, W6);
  assert.equal(commits?.commits.length, 1);
  assert.equal(commits?.complete, true);

  /* Service: future season is rejected. */
  const futureBoard = await getLeagueBoard(
    { league: "traders", seasonId: stepSeasonId("2026-11-30", 1) },
    {
      store,
      writesAllowed: true,
      env: {},
      now: () => sat,
      readRows: async () => [],
      readFund: async (league) => ({ fund: buildFundSummary(league, readFundConfig({}), 0n), config: readFundConfig({}) }),
      readCollateralUsd: async () => null,
    },
  );
  assert.equal(futureBoard, null);

  /* Service: closing previous season promotes qualified positive W1 from bronze -> silver once. */
  const closedBoard = await getLeagueBoard(
    { league: "traders", seasonId: "2026-11-23", wallet: W1 },
    {
      store,
      writesAllowed: true,
      env: {},
      now: () => sat,
      readRows: async (_league, members) =>
        members.map((m) => ({
          wallet: m.wallet,
          league: "traders",
          division: m.division,
          joinedAt: m.joinedAt,
          qualified: true,
          score: 7.5,
          returnPct: 0.15,
          drawdownPct: 0.02,
          disciplineMultiplier: 1,
          stopShare: 0.5,
          tradesCount: 5,
          activeDays: 4,
          marketsCount: 0,
          hitsCount: 0,
          agentsCount: 0,
          netUsd: 150,
          partial: false,
        })),
      readFund: async (league) => ({
        fund: buildFundSummary(league, readFundConfig({ RYNTRA_PARI_MARKETS: W5 }), 3_000_000_000n),
        config: readFundConfig({ RYNTRA_PARI_MARKETS: W5 }),
      }),
      readCollateralUsd: async () => 1_000,
    },
  );
  assert.ok(closedBoard);
  assert.equal(closedBoard.entries[0].movement, "up");
  assert.equal(closedBoard.me?.joined, true);
  assert.equal(closedBoard.me?.rank, 1);

  const updated = await readMember(store, "traders", W1);
  assert.equal(updated?.division, "silver");
  assert.equal(updated?.lastSeasonClosed, "2026-11-23");

  /* Re-applying same season is a no-op (never double-promotes to gold). */
  const again = await applySeasonDivision(store, "traders", W1, "2026-11-23", "gold", sat + 1_000);
  assert.equal(again?.division, "silver");

  /* Join through service honors emergency pause switch. */
  const paused = await joinLeague("traders", W2, {
    store,
    writesAllowed: true,
    env: { RYNTRA_LEAGUES: "closed" },
    now: () => sat,
    readRows: async () => [],
    readFund: async (league) => ({ fund: buildFundSummary(league, readFundConfig({}), 0n), config: readFundConfig({}) }),
    readCollateralUsd: async () => null,
  });
  assert.equal(paused.ok, false);

  /* Board assembly sanity with viewer not joined. */
  const assembled = assembleLeagueBoard({
    league: "predictors",
    season: seasonWindow("2026-11-30", sat),
    availableSeasons: recentSeasons(sat, 2),
    fund: buildFundSummary("predictors", readFundConfig({}), null),
    rows: [],
    viewerWallet: W3,
    viewerMember: null,
    observedAt: sat,
  });
  assert.equal(assembled.me?.joined, false);
  assert.equal(assembled.me?.progress.primaryRequired, LEAGUE_RULES.predictorMinMarkets);
});

/* ---------------------------------------------------------------- adversarial audit regressions */

test("anti-gaming: blocks fake/cancelled/stale/wrong-side/dust stops, deposit-withdraw inflation, and open loss hiding", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const trip = makeTrip({ id: "s1", openedAt: seasonStart + 100_000, closedAt: seasonStart + 400_000, entryNotionalUsd: 1_000, netUsd: 50 });

  /* Place at t+5s, cancel at t+6s -> rejected. */
  assert.equal(
    leagueFirstMinuteStop(trip, [{ ...makeStopOrder("SOL", trip.openedAt + 5_000, trip.openedAt + 6_000), status: "cancelled" }]),
    "no",
  );
  /* Stale resting stop placed 1 hour before entry -> rejected. */
  assert.equal(leagueFirstMinuteStop(trip, [makeStopOrder("SOL", trip.openedAt - 3_600_000, null)]), "no");
  /* Wrong-side stop (price > entry for long) -> rejected. */
  assert.equal(leagueFirstMinuteStop(trip, [{ ...makeStopOrder("SOL", trip.openedAt + 10_000, trip.closedAt), priceUsd: 120 }]), "no");
  /* Tiny dust stop (< 50 % of peak units) -> rejected. */
  assert.equal(leagueFirstMinuteStop(trip, [{ ...makeStopOrder("SOL", trip.openedAt + 10_000, trip.closedAt), sizeUnits: 0.1 }]), "no");
  /* Real protective stop placed at t+15s and held until close -> accepted. */
  assert.equal(leagueFirstMinuteStop(trip, [makeStopOrder("SOL", trip.openedAt + 15_000, trip.closedAt)]), "yes");

  /* Deposit $10k after joining with $0, trade 1x, make +$500, withdraw to $0 -> cannot inflate over honest $10k trader. */
  const trips = [
    makeTrip({ id: "dw1", openedAt: seasonStart + 1_000, closedAt: seasonStart + 60_000, entryNotionalUsd: 10_000, netUsd: 200 }),
    makeTrip({ id: "dw2", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 60_000, entryNotionalUsd: 10_000, netUsd: 150 }),
    makeTrip({ id: "dw3", openedAt: seasonStart + 2 * DAY_MS, closedAt: seasonStart + 2 * DAY_MS + 60_000, entryNotionalUsd: 10_000, netUsd: 150 }),
  ];
  const honest = scoreTrader({ wallet: W1, division: "bronze", joinedAt: seasonStart, season, closedTrips: trips, orders: null, joinCollateralUsd: 10_000, currentCollateralUsd: 10_500 });
  const withdrawer = scoreTrader({ wallet: W2, division: "bronze", joinedAt: seasonStart, season, closedTrips: trips, orders: null, joinCollateralUsd: 0, currentCollateralUsd: 0 });
  assert.equal(withdrawer.score, honest.score, "deposit-then-withdraw cannot inflate score");

  /* Holding a -$400 open losing position penalizes score and increases drawdown. */
  const openLoss = openUnrealizedLossOf([{ symbol: "SOL", subaccount: 0, side: "long", size: 10, entryPrice: 140 }], { SOL: 100 });
  assert.equal(openLoss.lossUsd, 400);
  assert.equal(openLoss.incomplete, false);
  const hidingLoser = scoreTrader({
    wallet: W3,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    closedTrips: trips,
    orders: null,
    joinCollateralUsd: 10_000,
    currentCollateralUsd: 10_500,
    openUnrealizedLossUsd: openLoss.lossUsd,
  });
  assert.ok(hidingLoser.score < honest.score, "open underwater position must reduce score");

  /* Post-close retroactive stop spoofing & immediate-expiry stop -> rejected; truncated order history -> unknown. */
  const quickTrip = makeTrip({ id: "q1", openedAt: seasonStart + 100_000, closedAt: seasonStart + 105_000, entryNotionalUsd: 1_000, netUsd: 20 });
  assert.equal(
    leagueFirstMinuteStop(quickTrip, [{ ...makeStopOrder("SOL", quickTrip.closedAt + 5_000, quickTrip.closedAt + 6_000), status: "cancelled" }]),
    "no",
    "stop placed AFTER trip closed must be rejected",
  );
  assert.equal(
    leagueFirstMinuteStop(trip, [{ ...makeStopOrder("SOL", trip.openedAt + 5_000, trip.openedAt + 6_000), status: "expired" }]),
    "no",
    "immediately expired stop must be rejected",
  );
  assert.equal(
    leagueFirstMinuteStop(quickTrip, [], quickTrip.openedAt + 15_000),
    "unknown",
    "partial entry-window truncation returns neutral unknown",
  );

  /* Sweep-line peak concurrent exposure catches multi-market leverage splitting while sequential & zero-duration trades don't leak. */
  const concurrent = [
    makeTrip({ id: "c1", symbol: "SOL", openedAt: seasonStart + 1_000, closedAt: seasonStart + 100_000, entryNotionalUsd: 2_000, netUsd: 40 }),
    makeTrip({ id: "c2", symbol: "BTC", openedAt: seasonStart + 2_000, closedAt: seasonStart + 100_000, entryNotionalUsd: 2_000, netUsd: 40 }),
    makeTrip({ id: "c3", symbol: "ETH", openedAt: seasonStart + 3_000, closedAt: seasonStart + 100_000, entryNotionalUsd: 2_000, netUsd: 40 }),
  ];
  assert.equal(peakConcurrentExposure(concurrent).peakNotionalUsd, 6_000);
  const sequential = [
    makeTrip({ id: "q1", symbol: "SOL", openedAt: seasonStart + 1_000, closedAt: seasonStart + 50_000, entryNotionalUsd: 2_000, netUsd: 40 }),
    makeTrip({ id: "q2", symbol: "BTC", openedAt: seasonStart + 50_000, closedAt: seasonStart + 100_000, entryNotionalUsd: 2_000, netUsd: 40 }),
  ];
  assert.equal(peakConcurrentExposure(sequential).peakNotionalUsd, 2_000);
  const zeroDurPlusLater = [
    makeTrip({ id: "zd1", symbol: "SOL", openedAt: seasonStart + 1_000, closedAt: seasonStart + 1_000, entryNotionalUsd: 5_000, netUsd: 10 }),
    makeTrip({ id: "zd2", symbol: "BTC", openedAt: seasonStart + DAY_MS, closedAt: seasonStart + DAY_MS + 10_000, entryNotionalUsd: 1_000, netUsd: 10 }),
  ];
  assert.equal(peakConcurrentExposure(zeroDurPlusLater).peakNotionalUsd, 5_000, "zero-duration trip must not leak into later trades");

  /* Grace-window dump check: losing position opened before Sunday 24:00 and closed during [00:00, 00:10) UTC is caught! */
  const graceDump = carriedOverClosedLossUsd(
    [
      makeTrip({ id: "g1", openedAt: season.endMs - 60_000, closedAt: season.endMs + 120_000, entryNotionalUsd: 2_000, netUsd: -350 }),
      makeTrip({ id: "g2", openedAt: season.endMs + 10_000, closedAt: season.endMs + 120_000, entryNotionalUsd: 2_000, netUsd: -200 }),
    ],
    seasonStart,
    season.endMs,
  );
  assert.equal(graceDump, 350, "pre-close loser dumped during grace window is captured; post-close trade ignored");

  /* Closed-season open loss includes pre-close underwater trades, excludes Monday trades, and flags missing mark prices. */
  const closedLoss = openUnrealizedLossOf(
    [
      { symbol: "SOL", subaccount: 0, side: "long", size: 10, entryPrice: 140 },
      { symbol: "BTC", subaccount: 1, side: "long", size: 1, entryPrice: 90_000 },
    ],
    { SOL: 100, BTC: 80_000 },
    [
      makeTrip({ id: "open-pre", symbol: "SOL", openedAt: season.endMs - 60_000, closedAt: null, entryNotionalUsd: 1_400, netUsd: 0 }),
      { ...makeTrip({ id: "open-mon", symbol: "BTC", openedAt: season.endMs + 60_000, closedAt: null, entryNotionalUsd: 90_000, netUsd: 0 }), subaccount: 1 },
    ],
    season.endMs,
  );
  assert.equal(closedLoss.lossUsd, 400, "pre-close underwater position counted, Monday trade excluded");
  assert.equal(closedLoss.incomplete, false);

  const missingMark = openUnrealizedLossOf([{ symbol: "SOL", subaccount: 0, side: "long", size: 10, entryPrice: 140 }], {});
  assert.equal(missingMark.incomplete, true, "missing mark price flags incomplete");

  /* Multi-subaccount collateral sums isolated subaccounts instead of reading $0 from subaccount 0 alone. */
  const isoColl = accountCollateralUsd({
    wallet: W1,
    state: "active",
    collateralUsd: 2_500,
    collateralSol: 0,
    positions: [],
    orders: [],
    margin: { collateralUsd: 0, portfolioUsd: 0 },
    subaccountMargins: [{ collateralUsd: 3_000, portfolioUsd: 3_000 }],
    observedAt: seasonStart,
  });
  assert.equal(isoColl, 3_000);
});

test("anti-gaming: predictors exclude pre-join vault commits and same-second boundary; tie-breaker favors lower drawdown", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };
  const joinedAt = seasonStart + 10_500; // 10.5s -> ceil = +11s
  const t0 = Math.floor(seasonStart / 1_000);

  const scored = scorePredictor({
    wallet: W1,
    division: "bronze",
    joinedAt,
    season,
    markets: [
      /* Same-second before ms join -> rejected. */
      { market: "M_SAME_SEC", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 500, launchYesBps: 2_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 + 10 },
      /* Had pre-join commit on same vault -> entire vault rejected. */
      { market: "M_PRE_NET", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 500, launchYesBps: 2_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 + 20, hasPreJoinCommit: true },
      /* Legitimate post-join commit -> accepted. */
      { market: "M_OK", ryntraJudged: true, winning: "yes", voided: false, decidedAtSec: t0 + 500, launchYesBps: 2_000, yesAmount: 1_000_000n, noAmount: 0n, committedAtSec: t0 + 11 },
    ],
  });
  assert.equal(scored.marketsCount, 1);

  /* Tie-breaker: equal score -> lower drawdown wins even with fewer trades. */
  const lowDd = {
    wallet: W1, league: "traders", division: "gold", joinedAt: 1000, qualified: true, score: 5,
    returnPct: 0.1, drawdownPct: 0.02, disciplineMultiplier: 1, stopShare: 0.5, tradesCount: 3, activeDays: 3,
    marketsCount: 0, hitsCount: 0, agentsCount: 0, netUsd: 100, partial: false,
  };
  const highDdManyTrades = { ...lowDd, wallet: W2, drawdownPct: 0.08, tradesCount: 50 };
  assert.ok(compareScoreRows(lowDd, highDdManyTrades) < 0, "lower drawdown beats higher trade count on tie");
});

test("agents: spot cycles use exact gotRaw/costRaw and futures vault reuse never double-counts trips", () => {
  const seasonStart = Date.UTC(2026, 10, 30, 0, 0, 0);
  const season = { startMs: seasonStart, endMs: seasonStart + WEEK_MS };

  const spotEntry = {
    v: 2,
    cluster: "mainnet",
    record: { owner: W1, policy: W5, perDay: "1000000000" },
    fundRaw: "2000000000",
    exit: "exit:1500:20000:2000:-",
    trades: [
      { at: seasonStart - 10_000, status: "ok", spentRaw: "1000000000", receivedRaw: "100" },
      { at: seasonStart + DAY_MS, status: "ok", spentRaw: "1000000000", receivedRaw: "100" },
    ],
    sales: [
      { at: seasonStart - 5_000, why: "stop", status: "ok", signature: "s0", soldRaw: "100", gotRaw: "900000000", costRaw: "1000000000", reason: null },
      { at: seasonStart + DAY_MS + 60_000, why: "half", status: "ok", signature: "s1", soldRaw: "50", gotRaw: "750000000", costRaw: "500000000", reason: null },
      { at: seasonStart + DAY_MS + 120_000, why: "stop", status: "failed", signature: "s2", soldRaw: "50", gotRaw: null, costRaw: "500000000", unsettled: true, reason: null },
    ],
  };
  const extracted = spotCyclesFrom(spotEntry, 200);
  assert.equal(extracted.cycles.length, 2);
  /* Cycle 2 openedAt is the buy AFTER Cycle 1's full stop close, NOT the pre-season buy! */
  assert.equal(extracted.cycles[1].openedAt, seasonStart + DAY_MS);
  assert.equal(extracted.cycles[1].netUsd, 50); // +0.25 SOL * $200 = $50
  assert.equal(extracted.cycles[1].hasStopRule, true);

  /* Futures vault reuse: two sequential records on the same vault cannot double-count one trip. */
  const trip1 = makeTrip({ id: "shared-trip", openedAt: seasonStart + 5_000, closedAt: seasonStart + 60_000, entryNotionalUsd: 5_000, netUsd: 500 });
  const recA = { v: 1, cluster: "mainnet", owner: W1, settings: W2, vaultIndex: 60, policySeed: "1", terms: {}, status: "stopped", createdAt: seasonStart + 1_000, opened: null, closed: null, homeMicro: "0", actions: [], note: null };
  const recB = { ...recA, policySeed: "2", createdAt: seasonStart + DAY_MS };
  const part = partitionVaultTripsByRecord([{ rec: recA, budgetUsd: 1_000 }, { rec: recB, budgetUsd: 1 }], [trip1]);
  assert.equal(part.get(recA)?.length, 1);
  assert.equal(part.get(recB)?.length, 0);

  /* Even if duplicate trip ids are passed directly to scoreAgent, they are deduplicated.
     And vault-level open loss / collateral on a 0-closed-trip record still penalize score! */
  const deduped = scoreAgent({
    wallet: W1,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    agents: [
      { kind: "futures", vault: W6, budgetUsd: 1_000, closedTrips: [trip1], orders: null },
      { kind: "futures", vault: W6, budgetUsd: 1, closedTrips: [trip1], orders: null },
    ],
  });
  assert.equal(deduped.tradesCount, 1);
  assert.equal(deduped.netUsd, 500);

  const withZeroTripOpenLoss = scoreAgent({
    wallet: W1,
    division: "bronze",
    joinedAt: seasonStart,
    season,
    agents: [
      { kind: "futures", vault: W6, budgetUsd: 1_000, closedTrips: [trip1], orders: null },
      { kind: "futures", vault: W5, budgetUsd: 1_000, closedTrips: [], orders: null, openUnrealizedLossUsd: 300 },
    ],
  });
  assert.equal(withZeroTripOpenLoss.netUsd, 200, "open loss on a 0-closed-trip vault must not be dropped");
  assert.ok(withZeroTripOpenLoss.score < deduped.score);
  assert.equal(extracted.partial, true, "unsettled spot sale flags partial");
});

test("lifecycle: live-week read auto-finalizes previous week once, refuses partial finalization, and rejects future/pre-epoch seasons", async () => {
  const store = createMemoryGuardStore();
  const prevMon = Date.UTC(2026, 10, 23, 0, 0, 0);
  const currMon = Date.UTC(2026, 10, 30, 0, 0, 0);
  const afterGrace = currMon + FINALIZE_GRACE_MS + 1_000;

  await enrollMember(store, "traders", W1, prevMon + 1_000, 1_000, "2026-11-23");
  /* W2 joined ONLY in current week (2026-11-30) -> must NOT appear joined in 2026-11-23! */
  await enrollMember(store, "traders", W2, currMon + 1_000, 1_000, "2026-11-30");

  /* 1. Partial read refuses to finalize previous week. */
  const partialPrev = await getLeagueBoard(
    { league: "traders", seasonId: "2026-11-23", wallet: W2 },
    {
      store,
      writesAllowed: true,
      env: {},
      now: () => afterGrace,
      readRows: async (_l, members) =>
        members.map((m) => ({
          wallet: m.wallet, league: "traders", division: m.division, joinedAt: m.joinedAt,
          qualified: false, score: 0, returnPct: 0, drawdownPct: 0, disciplineMultiplier: 1, stopShare: null,
          tradesCount: 0, activeDays: 0, marketsCount: 0, hitsCount: 0, agentsCount: 0, netUsd: 0, partial: true,
        })),
      readFund: async (league) => ({ fund: buildFundSummary(league, readFundConfig({ RYNTRA_PARI_MARKETS: W5 }), 3_000_000_000n), config: readFundConfig({ RYNTRA_PARI_MARKETS: W5 }) }),
      readCollateralUsd: async () => 1_000,
    },
  );
  assert.equal(partialPrev?.me?.joined, false, "wallet that joined next week is NOT joined in closed past week");
  assert.equal(await readSeasonSnapshot(store, "traders", "2026-11-23"), null, "partial read must never finalize snapshot");

  /* 2. Reading CURRENT live week automatically finalizes previous week and promotes W1 before scoring live week! */
  const liveBoard = await getLeagueBoard(
    { league: "traders", seasonId: null, wallet: W1 },
    {
      store,
      writesAllowed: true,
      env: {},
      now: () => afterGrace,
      readRows: async (_l, members) =>
        members.map((m) => ({
          wallet: m.wallet, league: "traders", division: m.division, joinedAt: m.joinedAt,
          qualified: true, score: 8, returnPct: 0.16, drawdownPct: 0.02, disciplineMultiplier: 1, stopShare: 0.5,
          tradesCount: 4, activeDays: 3, marketsCount: 0, hitsCount: 0, agentsCount: 0, netUsd: 160, partial: false,
        })),
      readFund: async (league) => ({ fund: buildFundSummary(league, readFundConfig({ RYNTRA_PARI_MARKETS: W5 }), 3_000_000_000n), config: readFundConfig({ RYNTRA_PARI_MARKETS: W5 }) }),
      readCollateralUsd: async () => 1_000,
    },
  );
  assert.ok(liveBoard);
  const frozenPrev = await readSeasonSnapshot(store, "traders", "2026-11-23");
  assert.equal(frozenPrev?.finalized, true, "previous week auto-finalized on live-week read");
  assert.equal(frozenPrev?.divisionsApplied, true, "divisionsApplied marked after CAS advancement");
  assert.equal(frozenPrev?.fund?.weeklyPoolUsdc, "600.00", "closing fund persisted in finalized snapshot");
  assert.equal(liveBoard.me?.division, "silver", "W1 starts the new live week in promoted Silver division");

  /* CAS immutability: live invalidation or non-finalized write can NEVER revert a finalized snapshot. */
  await invalidateLiveSeasonSnapshot(store, "traders", "2026-11-23");
  const clobberAttempt = await saveSeasonSnapshot(store, {
    v: 1,
    league: "traders",
    seasonId: "2026-11-23",
    finalized: false,
    computedAt: afterGrace + 5_000,
    rows: [],
  });
  assert.equal(clobberAttempt.saved, false);
  assert.equal(clobberAttempt.snapshot.finalized, true);
  assert.equal((await readSeasonSnapshot(store, "traders", "2026-11-23"))?.rows.length, 1);

  /* 3. getMyLeaguesSummary rejects future & pre-epoch seasons. */
  assert.equal(await getMyLeaguesSummary(W1, "2099-01-05", { store, writesAllowed: false, env: {}, now: () => afterGrace }), null);
  assert.equal(await getMyLeaguesSummary(W1, "2024-01-01", { store, writesAllowed: false, env: {}, now: () => afterGrace }), null);
});
