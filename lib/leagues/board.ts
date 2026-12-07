/**
 * Pure leaderboard assembly: combines scored participants, division rankings,
 * promotion/relegation movements, weekly pool splits, and personal standing
 * into one deterministic `LeagueBoardResponse`.
 */

import { compareOverallRows, resolveDivisions } from "./divisions.ts";
import {
  DIVISION_POOL_BPS,
  DIVISIONS_TOP_DOWN,
  ENTRY_DIVISION,
  LEAGUE_RULES,
  rulesForLeague,
  type DivisionId,
  type DivisionSummary,
  type FundSummary,
  type LeagueBoardResponse,
  type LeagueKind,
  type LeagueMember,
  type LeagueScoreRow,
  type MyStanding,
  type RankedLeagueEntry,
  type SeasonWindow,
} from "./model.ts";
import { distributeDivisionPool, formatMicroUsdc, splitLeaguePoolAcrossDivisions } from "./payouts.ts";

export type AssembleBoardInput = Readonly<{
  league: LeagueKind;
  season: SeasonWindow;
  availableSeasons: readonly SeasonWindow[];
  fund: FundSummary;
  rows: readonly LeagueScoreRow[];
  /** Optional wallet whose personal standing is highlighted. */
  viewerWallet?: string | null;
  /** Member record for `viewerWallet`, if joined. */
  viewerMember?: LeagueMember | null;
  /** Optional absolute cap per wallet in micro-USDC. */
  maxWalletMicro?: bigint | null;
  observedAt: number;
}>;

export function buildProgressFor(
  league: LeagueKind,
  entry: Pick<LeagueScoreRow, "tradesCount" | "activeDays" | "marketsCount"> | null,
): MyStanding["progress"] {
  if (league === "predictors") {
    return {
      primary: entry?.marketsCount ?? 0,
      primaryRequired: LEAGUE_RULES.predictorMinMarkets,
      secondary: null,
      secondaryRequired: null,
    };
  }
  const minTrades = league === "agents" ? LEAGUE_RULES.agentMinTrades : LEAGUE_RULES.traderMinTrades;
  const minDays = league === "agents" ? LEAGUE_RULES.agentMinDays : LEAGUE_RULES.traderMinDays;
  return {
    primary: entry?.tradesCount ?? 0,
    primaryRequired: minTrades,
    secondary: entry?.activeDays ?? 0,
    secondaryRequired: minDays,
  };
}

/** Assemble the full ranked board, division summaries, payouts, and viewer standing. */
export function assembleLeagueBoard(input: AssembleBoardInput): LeagueBoardResponse {
  const leaguePoolMicro = BigInt(input.fund.leaguePoolMicro);
  const divisionPools = splitLeaguePoolAcrossDivisions(leaguePoolMicro);
  const resolved = resolveDivisions(input.rows);

  const rankedByWallet = new Map<string, Omit<RankedLeagueEntry, "rank">>();
  const divisionSummaries: DivisionSummary[] = [];

  for (const divId of DIVISIONS_TOP_DOWN) {
    const res = resolved.get(divId)!;
    const poolMicro = divisionPools[divId];
    const dist = distributeDivisionPool(
      poolMicro,
      res.rows.map((item) => item.row),
      {
        maxWalletShareBps: input.fund.walletCapBps,
        maxWalletMicro: input.maxWalletMicro,
      },
    );

    let qualifiedCount = 0;
    let positiveQualifiedCount = 0;
    for (const item of res.rows) {
      if (item.row.qualified) {
        qualifiedCount += 1;
        if (item.row.score > 0) positiveQualifiedCount += 1;
      }
      const payoutMicro = dist.payoutsByWallet.get(item.row.wallet) ?? 0n;
      rankedByWallet.set(item.row.wallet, {
        ...item.row,
        divisionRank: item.divisionRank,
        movement: item.movement,
        payoutMicro: payoutMicro.toString(),
        payoutUsdc: formatMicroUsdc(payoutMicro),
      });
    }

    divisionSummaries.push({
      id: divId,
      poolBps: DIVISION_POOL_BPS[divId],
      poolMicro: poolMicro.toString(),
      poolUsdc: formatMicroUsdc(poolMicro),
      participants: res.rows.length,
      qualified: qualifiedCount,
      positiveQualified: positiveQualifiedCount,
      promoteCount: res.promoteCount,
      relegateCount: res.relegateCount,
    });
  }

  const ordered = [...input.rows].sort(compareOverallRows);
  const entries: RankedLeagueEntry[] = ordered.map((row, idx) => {
    const partial = rankedByWallet.get(row.wallet)!;
    return {
      ...partial,
      rank: idx + 1,
    };
  });

  const qualifiedTotal = entries.filter((e) => e.qualified).length;

  let me: MyStanding | null = null;
  if (input.viewerWallet) {
    const entry = entries.find((e) => e.wallet === input.viewerWallet) ?? null;
    const member = input.viewerMember ?? null;
    const joinedBeforeSeasonEnd = member !== null && member.joinedAt < input.season.endMs;
    const joined = entry !== null || joinedBeforeSeasonEnd;
    const division: DivisionId = entry?.division ?? (joinedBeforeSeasonEnd ? member.division : ENTRY_DIVISION);
    me = {
      wallet: input.viewerWallet,
      joined,
      joinedAt: entry?.joinedAt ?? (joinedBeforeSeasonEnd ? member.joinedAt : null),
      division,
      qualified: entry?.qualified ?? false,
      rank: entry?.rank ?? null,
      divisionRank: entry?.divisionRank ?? null,
      movement: entry?.movement ?? null,
      progress: buildProgressFor(input.league, entry),
      entry,
    };
  }

  return {
    league: input.league,
    season: input.season,
    availableSeasons: input.availableSeasons,
    fund: input.fund,
    divisions: divisionSummaries,
    entries,
    totals: {
      participants: entries.length,
      qualified: qualifiedTotal,
    },
    me,
    rules: rulesForLeague(input.league),
    observedAt: input.observedAt,
  };
}
