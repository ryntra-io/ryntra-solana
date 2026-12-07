/**
 * Weekly leagues for traders, predictors, and budget agents on Solana.
 *
 * Pure domain types, constants, and validation helpers. No network, no storage,
 * no wallet keys. Every rule constant lives here so the scoring engine,
 * payout allocator, API responses, and UI stay aligned.
 */

export const LEAGUE_KINDS = ["traders", "predictors", "agents"] as const;
export type LeagueKind = (typeof LEAGUE_KINDS)[number];

/** Divisions ordered from lowest entry tier to top tier. */
export const DIVISION_IDS = ["bronze", "silver", "gold", "master"] as const;
export type DivisionId = (typeof DIVISION_IDS)[number];

/** Divisions ordered from highest to lowest for ladder and table display. */
export const DIVISIONS_TOP_DOWN: readonly DivisionId[] = ["master", "gold", "silver", "bronze"];

export const ENTRY_DIVISION: DivisionId = "bronze";
export const TOP_DIVISION: DivisionId = "master";

/** Weekly pool weights by division (basis points, sum = 10 000). */
export const DIVISION_POOL_BPS: Readonly<Record<DivisionId, number>> = Object.freeze({
  master: 5_000,
  gold: 3_000,
  silver: 1_500,
  bronze: 500,
});

/** Equal default split of the weekly pool across the three leagues (sum = 10 000). */
export const LEAGUE_POOL_BPS: Readonly<Record<LeagueKind, number>> = Object.freeze({
  traders: 3_334,
  predictors: 3_333,
  agents: 3_333,
});

/** Scoring, qualification, and anti-gaming constants shared by engine and UI. */
export const LEAGUE_RULES = Object.freeze({
  /** Minimum drawdown denominator (2 %): avoids unbounded score on near-zero drawdown. */
  minDrawdownPct: 0.02,
  /** Discipline multiplier range for first-minute stop-loss adherence. */
  disciplineMin: 0.8,
  disciplineMax: 1.2,
  /** Traders and agents qualification thresholds per weekly season. */
  traderMinTrades: 3,
  traderMinDays: 3,
  agentMinTrades: 3,
  agentMinDays: 3,
  /** Predictors qualification threshold: resolved Ryntra-judged markets per week. */
  predictorMinMarkets: 5,
  /** Promotion / relegation band at season close (20 %). */
  promotionShare: 0.2,
  relegationShare: 0.2,
  /** Per-wallet payout cap inside one division's weekly pool (25 % = 2 500 bps). */
  maxWalletShareBps: 2_500,
  /** Fallback max leverage when Phoenix market metadata is unavailable for margin floor. */
  defaultMaxLeverage: 20,
  /** Minimum collateral/budget denominator in USD to prevent division-by-zero distortion. */
  minCapitalUsd: 1,
});

/** Earliest weekly season recognized by the leagues engine (UTC Monday). */
export const LEAGUES_EPOCH_SEASON = "2026-11-02";

/** Locale-independent ASCII comparator for deterministic sorting and digests. */
export function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type LeagueMovement = "up" | "stay" | "down";

export type LeagueRulesView = Readonly<{
  minDrawdownPct: number;
  disciplineMin: number;
  disciplineMax: number;
  minTrades: number;
  minDays: number;
  minMarkets: number;
  promotionShare: number;
  relegationShare: number;
  maxWalletShareBps: number;
}>;

export function rulesForLeague(league: LeagueKind): LeagueRulesView {
  return {
    minDrawdownPct: LEAGUE_RULES.minDrawdownPct,
    disciplineMin: LEAGUE_RULES.disciplineMin,
    disciplineMax: LEAGUE_RULES.disciplineMax,
    minTrades: league === "agents" ? LEAGUE_RULES.agentMinTrades : LEAGUE_RULES.traderMinTrades,
    minDays: league === "agents" ? LEAGUE_RULES.agentMinDays : LEAGUE_RULES.traderMinDays,
    minMarkets: LEAGUE_RULES.predictorMinMarkets,
    promotionShare: LEAGUE_RULES.promotionShare,
    relegationShare: LEAGUE_RULES.relegationShare,
    maxWalletShareBps: LEAGUE_RULES.maxWalletShareBps,
  };
}

export const SOLANA_WALLET_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isLeagueKind(value: unknown): value is LeagueKind {
  return typeof value === "string" && (LEAGUE_KINDS as readonly string[]).includes(value);
}

export function isDivisionId(value: unknown): value is DivisionId {
  return typeof value === "string" && (DIVISION_IDS as readonly string[]).includes(value);
}

export function isSolanaWallet(value: unknown): value is string {
  return typeof value === "string" && SOLANA_WALLET_RE.test(value);
}

export function divisionIndex(division: DivisionId): number {
  return DIVISION_IDS.indexOf(division);
}

export function divisionStep(division: DivisionId, delta: -1 | 0 | 1): DivisionId {
  const next = Math.max(0, Math.min(DIVISION_IDS.length - 1, divisionIndex(division) + delta));
  return DIVISION_IDS[next] ?? ENTRY_DIVISION;
}

export type LeagueMember = Readonly<{
  v: 1;
  /** Optimistic-concurrency revision for compare-and-set updates in the Guard store. */
  version: number;
  league: LeagueKind;
  wallet: string;
  /** Unix ms when the wallet signed to join this league. Trades before this never count. */
  joinedAt: number;
  /** Current division of the wallet (starts at bronze). */
  division: DivisionId;
  /** Observed Phoenix collateral USD at join time (fallback anti-withdrawal floor for traders). */
  joinCollateralUsd: number | null;
  /** Per-season starting Phoenix collateral USD anchors (`seasonId -> USD`), captured once per season. */
  seasonCollateral?: Readonly<Record<string, number>>;
  /** Last closed season whose promotion/relegation was applied to this member. */
  lastSeasonClosed: string | null;
  updatedAt: number;
}>;

export type SeasonStatus = "live" | "closed";

export type SeasonWindow = Readonly<{
  /** Canonical season identifier: UTC Monday date `YYYY-MM-DD`. */
  id: string;
  /** Inclusive UTC start timestamp (Monday 00:00:00.000 UTC), ms. */
  startMs: number;
  /** Exclusive UTC end timestamp (next Monday 00:00:00.000 UTC), ms. */
  endMs: number;
  /** ISO week number within the week-year (1–53). */
  weekNumber: number;
  status: SeasonStatus;
  remainingMs: number;
}>;

export type LeagueScoreRow = Readonly<{
  wallet: string;
  league: LeagueKind;
  division: DivisionId;
  joinedAt: number;
  qualified: boolean;
  /** Composite skill score; null when unqualified or no measurable capital/markets. */
  score: number;
  /** Net return on collateral/budget (fraction, e.g. 0.15 = +15 %); null for predictors. */
  returnPct: number | null;
  /** Peak-to-trough drawdown over collateral/budget (fraction, e.g. 0.04 = 4 %); null for predictors. */
  drawdownPct: number | null;
  /** Discipline multiplier in [0.8, 1.2]; null for predictors or unread order history. */
  disciplineMultiplier: number | null;
  /** Share of trades with stop placed within 1 minute [0, 1]; null when unknown or predictors. */
  stopShare: number | null;
  /** Closed qualifying trades (traders / agents). */
  tradesCount: number;
  /** Distinct UTC days with closed qualifying trades (traders / agents). */
  activeDays: number;
  /** Resolved Ryntra-judged markets participated in (predictors). */
  marketsCount: number;
  /** Correct calls among resolved markets (predictors). */
  hitsCount: number;
  /** Number of active budget agents counted (agents league). */
  agentsCount: number;
  /** Net realized USD (traders / futures agents) or null when denominated in SOL / predictors. */
  netUsd: number | null;
  /** True when underlying source data had partial funding or history coverage. */
  partial: boolean;
}>;

export type RankedLeagueEntry = LeagueScoreRow &
  Readonly<{
    rank: number;
    divisionRank: number;
    movement: LeagueMovement;
    /** Estimated or final weekly payout in raw micro-USDC (6 decimals) as decimal string. */
    payoutMicro: string;
    /** Formatted decimal USDC string (e.g. "12.50"). */
    payoutUsdc: string;
  }>;

export type DivisionSummary = Readonly<{
  id: DivisionId;
  poolBps: number;
  poolMicro: string;
  poolUsdc: string;
  participants: number;
  qualified: number;
  positiveQualified: number;
  promoteCount: number;
  relegateCount: number;
}>;

export type FundSummary = Readonly<{
  /** Public address of the fund wallet, or null if not configured. */
  wallet: string | null;
  /** Current on-chain USDC balance of the fund wallet in micro-USDC; null if unread or unconfigured. */
  balanceMicro: string | null;
  balanceUsdc: string | null;
  /** Weekly pool allocated across all 3 leagues (capped at actual fund balance), micro-USDC. */
  weeklyPoolMicro: string;
  weeklyPoolUsdc: string;
  /** Share of the weekly pool allocated to this league, micro-USDC. */
  leaguePoolMicro: string;
  leaguePoolUsdc: string;
  /** Configured weekly pool share of fund in bps, or fixed weekly cap in USDC. */
  poolBps: number;
  walletCapBps: number;
  configured: boolean;
}>;

export type MyStanding = Readonly<{
  wallet: string;
  joined: boolean;
  joinedAt: number | null;
  division: DivisionId;
  qualified: boolean;
  rank: number | null;
  divisionRank: number | null;
  movement: LeagueMovement | null;
  progress: Readonly<{
    primary: number;
    primaryRequired: number;
    secondary: number | null;
    secondaryRequired: number | null;
  }>;
  entry: RankedLeagueEntry | null;
}>;

export type LeagueBoardResponse = Readonly<{
  league: LeagueKind;
  season: SeasonWindow;
  availableSeasons: readonly SeasonWindow[];
  fund: FundSummary;
  divisions: readonly DivisionSummary[];
  entries: readonly RankedLeagueEntry[];
  totals: Readonly<{ participants: number; qualified: number }>;
  me: MyStanding | null;
  rules: LeagueRulesView;
  observedAt: number;
}>;
