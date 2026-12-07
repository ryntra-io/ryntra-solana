/**
 * Server orchestration for Ryntra weekly leagues.
 *
 * - Reads live or closed weekly seasons with in-process deduplication and Guard store caching.
 * - Automatically finalizes the immediately preceding closed week after its 10-minute grace window
 *   under atomic CAS before scoring the new live week, advancing divisions idempotently (`divisionsApplied`).
 * - Never finalizes a season when upstream reads or fund balances are incomplete (`partial`).
 * - Enrolls proven wallets atomically (`joinLeague`) with an initial multi-subaccount collateral snapshot.
 * - Emergency switch `RYNTRA_LEAGUES=closed` pauses new joins while keeping reads available.
 */

import { getGuardRuntime } from "../guard/runtime.ts";
import { storeSurvivesColdStart, type GuardStore } from "../guard/store.ts";
import { readFuturesAccount } from "../phoenix/read.server.ts";
import { keep } from "../predictions/pm-amm/bet/chain.server.ts";
import { assembleLeagueBoard } from "./board.ts";
import { resolveDivisions } from "./divisions.ts";
import { readFundSummary, type FundConfig } from "./fund.server.ts";
import {
  LEAGUES_EPOCH_SEASON,
  LEAGUE_KINDS,
  type FundSummary,
  type LeagueBoardResponse,
  type LeagueKind,
  type LeagueMember,
  type LeagueScoreRow,
  type MyStanding,
  type SeasonWindow,
} from "./model.ts";
import { accountCollateralUsd, computeLeagueRows } from "./read.server.ts";
import { recentSeasons, seasonIdAt, seasonWindow, stepSeasonId, weekStartMs } from "./season.ts";
import {
  applySeasonDivision,
  enrollMember,
  invalidateLiveSeasonSnapshot,
  listMembers,
  markSeasonDivisionsApplied,
  readMember,
  readSeasonSnapshot,
  saveSeasonSnapshot,
  type EnrollOutcome,
  type SeasonSnapshot,
} from "./store.ts";

export const LEAGUES_ENV_FLAG = "RYNTRA_LEAGUES";

/** Live season recompute cadence in the shared store (3 minutes). */
export const LIVE_SNAPSHOT_TTL_MS = 3 * 60_000;
/** Grace window after Sunday 24:00 UTC before a closed season is finalized (10 minutes). */
export const FINALIZE_GRACE_MS = 10 * 60_000;
/** In-process deduplication window for concurrent public board reads (30 seconds). */
const PROCESS_CACHE_TTL_MS = 30_000;

type LoadedSeason = Readonly<{
  rows: readonly LeagueScoreRow[];
  frozenFund: FundSummary | null;
  frozenMaxWalletMicro: bigint | null | undefined;
}>;

const boardKeep = keep<LoadedSeason>(
  (val) => (val.rows.some((r) => r.partial) ? 0 : PROCESS_CACHE_TTL_MS),
  32,
);
/** Per-key bump counter to bypass stale in-process reads immediately after enrollment. */
const processCacheEpoch = new Map<string, number>();

export function bumpLeagueCache(league: LeagueKind, seasonId: string): void {
  const key = `${league}:${seasonId}`;
  processCacheEpoch.set(key, (processCacheEpoch.get(key) ?? 0) + 1);
}

export function leaguesClosed(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[LEAGUES_ENV_FLAG]?.trim().toLowerCase() === "closed";
}

function isSeasonInRange(season: SeasonWindow, nowMs: number): boolean {
  if (season.startMs > weekStartMs(nowMs)) return false;
  if (season.id < LEAGUES_EPOCH_SEASON) return false;
  return true;
}

function frozenCapFromSnapshot(snapshot: SeasonSnapshot): bigint | null | undefined {
  if (snapshot.maxWalletMicro === undefined) return undefined;
  if (snapshot.maxWalletMicro === null) return null;
  return BigInt(snapshot.maxWalletMicro);
}

export type LeagueServiceDeps = Readonly<{
  store: GuardStore;
  writesAllowed: boolean;
  env: Readonly<Record<string, string | undefined>>;
  now: () => number;
  readRows: (
    league: LeagueKind,
    members: readonly LeagueMember[],
    season: SeasonWindow,
    store: GuardStore | null,
    nowMs?: number,
  ) => Promise<readonly LeagueScoreRow[]>;
  readFund: (league: LeagueKind, env: Readonly<Record<string, string | undefined>>) => Promise<Readonly<{ fund: FundSummary; config: FundConfig }>>;
  readCollateralUsd: (wallet: string) => Promise<number | null>;
}>;

export function liveLeagueDeps(): LeagueServiceDeps {
  const guard = getGuardRuntime();
  return {
    store: guard.store,
    writesAllowed: guard.writes.allowed && storeSurvivesColdStart(guard.store),
    env: process.env,
    now: () => Date.now(),
    readRows: computeLeagueRows,
    readFund: (league, env) => readFundSummary(league, env),
    readCollateralUsd: async (wallet) => {
      const acc = await readFuturesAccount(wallet).catch(() => null);
      if (!acc || !acc.ok) return null;
      return accountCollateralUsd(acc.value);
    },
  };
}

/**
 * Apply promotion/relegation movements for one finalized season idempotently across every member.
 * Only marks `divisionsApplied = true` on the finalized snapshot once EVERY member CAS succeeds;
 * if interrupted mid-loop, a subsequent read resumes cleanly without double-advancing anyone.
 */
async function ensureDivisionsApplied(
  store: GuardStore,
  league: LeagueKind,
  snapshot: SeasonSnapshot,
  nowMs: number,
): Promise<void> {
  if (!snapshot.finalized || snapshot.divisionsApplied) return;
  const resolved = resolveDivisions(snapshot.rows);
  let allSucceeded = true;
  for (const divRes of resolved.values()) {
    for (const item of divRes.rows) {
      const ok = await applySeasonDivision(store, league, item.row.wallet, snapshot.seasonId, item.nextDivision, nowMs)
        .then(() => true)
        .catch(() => false);
      if (!ok) allSucceeded = false;
    }
  }
  if (allSucceeded) {
    await markSeasonDivisionsApplied(store, league, snapshot.seasonId).catch(() => undefined);
    const liveId = seasonIdAt(nowMs);
    bumpLeagueCache(league, liveId);
    /* Invalidate any pre-promotion live snapshot cached in the shared Guard store across instances. */
    await invalidateLiveSeasonSnapshot(store, league, liveId).catch(() => undefined);
  }
}

/**
 * Resolve scores for one `(league, season)` — reading immutable finalized snapshots
 * for closed weeks, or cached/live scores for the current week.
 *
 * When reading the live week after `season.startMs + FINALIZE_GRACE_MS`, automatically
 * finalizes the immediately preceding closed week first (and resumes any interrupted
 * division advancement) before listing members for the live week.
 */
async function loadSeasonData(
  league: LeagueKind,
  season: SeasonWindow,
  deps: LeagueServiceDeps,
  forceRefresh: boolean,
  allowAutoFinalizePrev = true,
): Promise<LoadedSeason> {
  const nowMs = deps.now();

  /* Auto-finalize last week on live-week reads once the 10-minute settlement grace window passes. */
  if (allowAutoFinalizePrev && deps.writesAllowed && season.status === "live" && nowMs >= season.startMs + FINALIZE_GRACE_MS) {
    const prevId = stepSeasonId(season.id, -1);
    if (prevId !== null && prevId >= LEAGUES_EPOCH_SEASON) {
      const prevCached = await readSeasonSnapshot(deps.store, league, prevId).catch(() => null);
      if (!prevCached?.finalized) {
        const prevSeason = seasonWindow(prevId, nowMs);
        if (prevSeason && prevSeason.status === "closed") {
          await loadSeasonData(league, prevSeason, deps, false, false).catch(() => undefined);
        }
      } else if (!prevCached.divisionsApplied && prevCached.rows.length > 0) {
        await ensureDivisionsApplied(deps.store, league, prevCached, nowMs).catch(() => undefined);
      }
    }
  }

  const cached = await readSeasonSnapshot(deps.store, league, season.id).catch(() => null);

  if (season.status === "closed" && cached?.finalized) {
    const prevClosedId = stepSeasonId(seasonIdAt(nowMs), -1);
    if (deps.writesAllowed && prevClosedId === season.id && !cached.divisionsApplied && cached.rows.length > 0) {
      await ensureDivisionsApplied(deps.store, league, cached, nowMs).catch(() => undefined);
    }
    return {
      rows: cached.rows,
      frozenFund: cached.fund ?? null,
      frozenMaxWalletMicro: frozenCapFromSnapshot(cached),
    };
  }

  if (season.status === "live" && !forceRefresh && cached && nowMs - cached.computedAt < LIVE_SNAPSHOT_TTL_MS) {
    return { rows: cached.rows, frozenFund: null, frozenMaxWalletMicro: undefined };
  }

  const members = await listMembers(deps.store, league).catch(() => [] as readonly LeagueMember[]);
  /* Only participants who joined before this season ended can appear in it. */
  const eligibleMembers = members.filter((m) => m.joinedAt < season.endMs);
  const rows = await deps.readRows(league, eligibleMembers, season, deps.store, nowMs);

  const hasPartialRows = rows.some((r) => r.partial);
  const prevClosedId = stepSeasonId(seasonIdAt(nowMs), -1);

  if (deps.writesAllowed) {
    const isPastGrace = season.status === "closed" && nowMs >= season.endMs + FINALIZE_GRACE_MS;
    let frozenFund: FundSummary | null = null;
    let frozenCapStr: string | null = null;
    let canFinalize = isPastGrace && !hasPartialRows && (prevClosedId === season.id || eligibleMembers.length === 0);

    if (canFinalize) {
      const closingFund = await deps.readFund(league, deps.env).catch(() => null);
      if (!closingFund || (closingFund.fund.configured && closingFund.fund.balanceMicro === null)) {
        /* Refuse to freeze payouts if configured fund balance failed to read from RPC. */
        canFinalize = false;
      } else {
        frozenFund = closingFund.fund;
        frozenCapStr = closingFund.config.maxWalletMicro !== null ? closingFund.config.maxWalletMicro.toString() : null;
      }
    }

    if (canFinalize) {
      /* Atomic CAS finalization: NEVER advance divisions unless the finalized snapshot persisted cleanly. */
      try {
        const result = await saveSeasonSnapshot(deps.store, {
          v: 1,
          league,
          seasonId: season.id,
          finalized: true,
          divisionsApplied: rows.length === 0,
          computedAt: nowMs,
          rows,
          ...(frozenFund ? { fund: frozenFund } : {}),
          maxWalletMicro: frozenCapStr,
        });
        /* Always use the winning finalized snapshot (ours or a concurrent instance's) so divisions & payouts match 100%. */
        const winner = result.snapshot;
        if (prevClosedId === season.id && winner.rows.length > 0 && !winner.divisionsApplied) {
          await ensureDivisionsApplied(deps.store, league, winner, nowMs);
        }
        return {
          rows: winner.rows,
          frozenFund: winner.fund ?? null,
          frozenMaxWalletMicro: frozenCapFromSnapshot(winner),
        };
      } catch {
        /* Snapshot persistence failed -> abort finalization cleanly without mutating divisions. */
        return { rows, frozenFund: null, frozenMaxWalletMicro: undefined };
      }
    }

    if (season.status === "live" && !hasPartialRows) {
      await saveSeasonSnapshot(deps.store, {
        v: 1,
        league,
        seasonId: season.id,
        finalized: false,
        computedAt: nowMs,
        rows,
      }).catch(() => undefined);
    }
  }

  return { rows, frozenFund: null, frozenMaxWalletMicro: undefined };
}

export type GetBoardParams = Readonly<{
  league: LeagueKind;
  seasonId?: string | null;
  wallet?: string | null;
  forceRefresh?: boolean;
}>;

export async function getLeagueBoard(params: GetBoardParams, given: Partial<LeagueServiceDeps> = {}): Promise<LeagueBoardResponse | null> {
  const deps = { ...liveLeagueDeps(), ...given };
  const nowMs = deps.now();
  const season = seasonWindow(params.seasonId, nowMs);
  /* Reject invalid, future, or pre-epoch season ids. */
  if (!season || !isSeasonInRange(season, nowMs)) return null;

  const availableSeasons = recentSeasons(nowMs, 6).filter((s) => s.id >= LEAGUES_EPOCH_SEASON);
  const rawKey = `${params.league}:${season.id}`;
  const epoch = processCacheEpoch.get(rawKey) ?? 0;
  const cacheKey = `${rawKey}:${epoch}`;
  const useProcessCache = !params.forceRefresh && Object.keys(given).length === 0;

  const [loaded, fundRead, viewerMember] = await Promise.all([
    useProcessCache
      ? boardKeep(cacheKey, () => loadSeasonData(params.league, season, deps, false), nowMs)
      : loadSeasonData(params.league, season, deps, params.forceRefresh === true),
    deps.readFund(params.league, deps.env),
    params.wallet ? readMember(deps.store, params.league, params.wallet).catch(() => null) : Promise.resolve(null),
  ]);

  /* For finalized closed seasons, use the frozen closing pool & wallet cap so UI and payout CLI match identically. */
  const effectiveFund = loaded.frozenFund ?? fundRead.fund;
  const effectiveMaxWalletMicro = loaded.frozenMaxWalletMicro !== undefined ? loaded.frozenMaxWalletMicro : fundRead.config.maxWalletMicro;

  return assembleLeagueBoard({
    league: params.league,
    season,
    availableSeasons,
    fund: effectiveFund,
    rows: loaded.rows,
    viewerWallet: params.wallet ?? null,
    viewerMember,
    maxWalletMicro: effectiveMaxWalletMicro,
    observedAt: nowMs,
  });
}

export type JoinLeagueResult =
  | Readonly<{ ok: true; outcome: EnrollOutcome; seasonId: string }>
  | Readonly<{ ok: false; code: "PAUSED" | "UNAVAILABLE"; reason: string }>;

export async function joinLeague(league: LeagueKind, wallet: string, given: Partial<LeagueServiceDeps> = {}): Promise<JoinLeagueResult> {
  const deps = { ...liveLeagueDeps(), ...given };
  if (leaguesClosed(deps.env)) {
    return { ok: false, code: "PAUSED", reason: "League enrollment is paused right now." };
  }
  if (!deps.writesAllowed) {
    return { ok: false, code: "UNAVAILABLE", reason: "Leagues need a durable store; this deployment cannot enroll right now." };
  }
  const nowMs = deps.now();
  const season = seasonWindow(null, nowMs)!;

  /* Fast idempotent check before making any Phoenix collateral RPC call. */
  const existing = await readMember(deps.store, league, wallet).catch(() => null);
  if (existing) {
    return { ok: true, outcome: { member: existing, alreadyJoined: true }, seasonId: season.id };
  }

  const joinCollateralUsd = league === "traders" ? await deps.readCollateralUsd(wallet).catch(() => null) : null;
  let outcome: EnrollOutcome;
  try {
    outcome = await enrollMember(deps.store, league, wallet, nowMs, joinCollateralUsd, season.id);
  } catch {
    return { ok: false, code: "UNAVAILABLE", reason: "Could not save league enrollment right now; try again shortly." };
  }
  /* Invalidate current live week's cached board under CAS so finalized snapshots are never touched. */
  if (!outcome.alreadyJoined) {
    bumpLeagueCache(league, season.id);
    await invalidateLiveSeasonSnapshot(deps.store, league, season.id).catch(() => undefined);
  }
  return { ok: true, outcome, seasonId: season.id };
}

export async function getMyLeaguesSummary(
  wallet: string,
  seasonId: string | null = null,
  given: Partial<LeagueServiceDeps> = {},
): Promise<Readonly<{ wallet: string; season: SeasonWindow; leagues: Readonly<Record<LeagueKind, MyStanding | null>> }> | null> {
  const nowMs = given.now ? given.now() : Date.now();
  const season = seasonWindow(seasonId, nowMs);
  if (!season || !isSeasonInRange(season, nowMs)) return null;

  /* Pass `given` (not merged `deps`) so production calls preserve in-process `boardKeep` coalescing. */
  const boards = await Promise.all(LEAGUE_KINDS.map((league) => getLeagueBoard({ league, seasonId: season.id, wallet }, given)));
  return {
    wallet,
    season,
    leagues: {
      traders: boards[0]?.me ?? null,
      predictors: boards[1]?.me ?? null,
      agents: boards[2]?.me ?? null,
    },
  };
}
