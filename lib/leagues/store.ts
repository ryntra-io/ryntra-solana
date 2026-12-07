/**
 * Durable persistence for weekly leagues inside the existing Guard store (`leagues` collection).
 *
 * No DDL or new database tables. Holds strictly public league state:
 * - `member:<league>:<wallet>` — enrollment timestamp (`joinedAt`), current division, per-season
 *   collateral anchors, optimistic CAS version (`version`);
 * - `season:<league>:<seasonId>` — versioned weekly scores, closing fund & cap snapshot (strictly
 *   write-once under CAS once finalized, with resumable `divisionsApplied` flag);
 * - `pari-commits:<vault>` — immutable decoded on-chain `bet_commit` records for complete launched vaults.
 */

import { withBoundedCasRetry, type GuardStore } from "../guard/store.ts";
import {
  ENTRY_DIVISION,
  compareAscii,
  isDivisionId,
  isLeagueKind,
  isSolanaWallet,
  type DivisionId,
  type FundSummary,
  type LeagueKind,
  type LeagueMember,
  type LeagueScoreRow,
} from "./model.ts";
import { parseSeasonId } from "./season.ts";

export const LEAGUES_COLLECTION = "leagues";

export const memberKey = (league: LeagueKind, wallet: string) => `member:${league}:${wallet}`;
export const memberPrefix = (league: LeagueKind) => `member:${league}:`;
export const seasonKey = (league: LeagueKind, seasonId: string) => `season:${league}:${seasonId}`;
export const pariCommitsKey = (vault: string) => `pari-commits:${vault}`;

const MAX_SEASON_COLLATERAL_ENTRIES = 12;

export type SeasonSnapshot = Readonly<{
  v: 1;
  /** Optimistic-concurrency revision for compare-and-set finalization in the Guard store. */
  version: number;
  league: LeagueKind;
  seasonId: string;
  finalized: boolean;
  /** True once every member's promotion/relegation from this finalized season has been applied. */
  divisionsApplied?: boolean;
  computedAt: number;
  rows: readonly LeagueScoreRow[];
  /** Closing weekly pool snapshot frozen when the season finalizes. */
  fund?: FundSummary;
  /** Optional absolute per-wallet USDC cap (micro-USDC string) frozen at finalization. */
  maxWalletMicro?: string | null;
}>;

export type VaultCommitEntry = Readonly<{
  wallet: string;
  side: "yes" | "no";
  amount: string;
  atSec: number;
}>;

export type VaultCommitsRecord = Readonly<{
  v: 1;
  vault: string;
  launched: boolean;
  /** True only when every confirmed signature of the vault was decoded without RPC error or truncation. */
  complete: boolean;
  readAt: number;
  commits: readonly VaultCommitEntry[];
}>;

/* ---------------------------------------------------------------- validators */

function parseSeasonCollateralMap(value: unknown): Readonly<Record<string, number>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (parseSeasonId(k) === null) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) continue;
    out[k] = v;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function parseFundSummary(value: unknown): FundSummary | undefined {
  if (!value || typeof value !== "object") return undefined;
  const r = value as Record<string, unknown>;
  if (typeof r.configured !== "boolean") return undefined;
  if (typeof r.weeklyPoolMicro !== "string" || typeof r.weeklyPoolUsdc !== "string") return undefined;
  if (typeof r.leaguePoolMicro !== "string" || typeof r.leaguePoolUsdc !== "string") return undefined;
  if (typeof r.poolBps !== "number" || typeof r.walletCapBps !== "number") return undefined;
  const wallet = r.wallet === null ? null : isSolanaWallet(r.wallet) ? r.wallet : null;
  const balanceMicro = typeof r.balanceMicro === "string" && /^\d+$/.test(r.balanceMicro) ? r.balanceMicro : null;
  const balanceUsdc = typeof r.balanceUsdc === "string" ? r.balanceUsdc : null;
  return {
    wallet,
    balanceMicro,
    balanceUsdc,
    weeklyPoolMicro: r.weeklyPoolMicro,
    weeklyPoolUsdc: r.weeklyPoolUsdc,
    leaguePoolMicro: r.leaguePoolMicro,
    leaguePoolUsdc: r.leaguePoolUsdc,
    poolBps: r.poolBps,
    walletCapBps: r.walletCapBps,
    configured: r.configured,
  };
}

export function parseMember(value: unknown): LeagueMember | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isLeagueKind(r.league) || !isSolanaWallet(r.wallet) || !isDivisionId(r.division)) return null;
  if (typeof r.joinedAt !== "number" || !Number.isFinite(r.joinedAt) || r.joinedAt <= 0) return null;
  if (typeof r.updatedAt !== "number" || !Number.isFinite(r.updatedAt) || r.updatedAt <= 0) return null;
  const version = typeof r.version === "number" && Number.isInteger(r.version) && r.version >= 1 ? r.version : 1;
  const joinCollateralUsd =
    r.joinCollateralUsd === null || r.joinCollateralUsd === undefined
      ? null
      : typeof r.joinCollateralUsd === "number" && Number.isFinite(r.joinCollateralUsd) && r.joinCollateralUsd >= 0
        ? r.joinCollateralUsd
        : null;
  const seasonCollateral = parseSeasonCollateralMap(r.seasonCollateral);
  const lastSeasonClosed =
    r.lastSeasonClosed === null || r.lastSeasonClosed === undefined
      ? null
      : typeof r.lastSeasonClosed === "string" && parseSeasonId(r.lastSeasonClosed) !== null
        ? r.lastSeasonClosed
        : null;
  return {
    v: 1,
    version,
    league: r.league,
    wallet: r.wallet,
    joinedAt: r.joinedAt,
    division: r.division,
    joinCollateralUsd,
    ...(seasonCollateral ? { seasonCollateral } : {}),
    lastSeasonClosed,
    updatedAt: r.updatedAt,
  };
}

function parseScoreRow(value: unknown): LeagueScoreRow | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (!isSolanaWallet(r.wallet) || !isLeagueKind(r.league) || !isDivisionId(r.division)) return null;
  if (typeof r.joinedAt !== "number" || typeof r.qualified !== "boolean" || typeof r.score !== "number" || !Number.isFinite(r.score)) return null;
  const optNum = (x: unknown) => (x === null || x === undefined ? null : typeof x === "number" && Number.isFinite(x) ? x : null);
  const int = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : 0);
  return {
    wallet: r.wallet,
    league: r.league,
    division: r.division,
    joinedAt: r.joinedAt,
    qualified: r.qualified,
    score: r.score,
    returnPct: optNum(r.returnPct),
    drawdownPct: optNum(r.drawdownPct),
    disciplineMultiplier: optNum(r.disciplineMultiplier),
    stopShare: optNum(r.stopShare),
    tradesCount: int(r.tradesCount),
    activeDays: int(r.activeDays),
    marketsCount: int(r.marketsCount),
    hitsCount: int(r.hitsCount),
    agentsCount: int(r.agentsCount),
    netUsd: optNum(r.netUsd),
    partial: r.partial === true,
  };
}

export function parseSeasonSnapshot(value: unknown): SeasonSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isLeagueKind(r.league) || typeof r.seasonId !== "string" || parseSeasonId(r.seasonId) === null) return null;
  if (typeof r.finalized !== "boolean" || typeof r.computedAt !== "number" || !Array.isArray(r.rows)) return null;
  const version = typeof r.version === "number" && Number.isInteger(r.version) && r.version >= 1 ? r.version : 1;
  const rows = r.rows.map(parseScoreRow).filter((row): row is LeagueScoreRow => row !== null);
  const fund = parseFundSummary(r.fund);
  const maxWalletMicro =
    r.maxWalletMicro === null
      ? null
      : typeof r.maxWalletMicro === "string" && /^\d{1,24}$/.test(r.maxWalletMicro)
        ? r.maxWalletMicro
        : undefined;
  return {
    v: 1,
    version,
    league: r.league,
    seasonId: r.seasonId,
    finalized: r.finalized,
    ...(typeof r.divisionsApplied === "boolean" ? { divisionsApplied: r.divisionsApplied } : {}),
    computedAt: r.computedAt,
    rows,
    ...(fund ? { fund } : {}),
    ...(maxWalletMicro !== undefined ? { maxWalletMicro } : {}),
  };
}

export function parseVaultCommits(value: unknown): VaultCommitsRecord | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (r.v !== 1 || !isSolanaWallet(r.vault) || typeof r.launched !== "boolean" || typeof r.readAt !== "number" || !Array.isArray(r.commits)) return null;
  const complete = typeof r.complete === "boolean" ? r.complete : true;
  const commits: VaultCommitEntry[] = [];
  for (const item of r.commits) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (!isSolanaWallet(c.wallet) || (c.side !== "yes" && c.side !== "no")) continue;
    if (typeof c.amount !== "string" || !/^\d{1,24}$/.test(c.amount) || typeof c.atSec !== "number" || !Number.isFinite(c.atSec)) continue;
    commits.push({ wallet: c.wallet, side: c.side, amount: c.amount, atSec: c.atSec });
  }
  return { v: 1, vault: r.vault, launched: r.launched, complete, readAt: r.readAt, commits };
}

/* ---------------------------------------------------------------- operations */

export async function readMember(store: GuardStore, league: LeagueKind, wallet: string): Promise<LeagueMember | null> {
  return parseMember(await store.collection<unknown>(LEAGUES_COLLECTION).get(memberKey(league, wallet)));
}

export async function listMembers(store: GuardStore, league: LeagueKind): Promise<readonly LeagueMember[]> {
  const rows = await store.collection<unknown>(LEAGUES_COLLECTION).valuesWithPrefix(memberPrefix(league));
  return rows
    .map(parseMember)
    .filter((m): m is LeagueMember => m !== null)
    .sort((a, b) => a.joinedAt - b.joinedAt || compareAscii(a.wallet, b.wallet));
}

export type EnrollOutcome = Readonly<{ member: LeagueMember; alreadyJoined: boolean }>;

/**
 * Enroll a wallet in one league atomically (`insertIfAbsent`).
 * Re-joining is idempotent and never resets `joinedAt` or `division`.
 */
export async function enrollMember(
  store: GuardStore,
  league: LeagueKind,
  wallet: string,
  nowMs: number,
  joinCollateralUsd: number | null = null,
  seasonId: string | null = null,
): Promise<EnrollOutcome> {
  const col = store.versioned<LeagueMember>(LEAGUES_COLLECTION);
  const key = memberKey(league, wallet);
  const safeColl = joinCollateralUsd !== null && Number.isFinite(joinCollateralUsd) && joinCollateralUsd >= 0 ? joinCollateralUsd : null;
  const fresh: LeagueMember = {
    v: 1,
    version: 1,
    league,
    wallet,
    joinedAt: nowMs,
    division: ENTRY_DIVISION,
    joinCollateralUsd: safeColl,
    ...(safeColl !== null && seasonId && parseSeasonId(seasonId) !== null ? { seasonCollateral: { [seasonId]: safeColl } } : {}),
    lastSeasonClosed: null,
    updatedAt: nowMs,
  };
  const inserted = await col.insertIfAbsent(key, fresh);
  if (inserted) return { member: fresh, alreadyJoined: false };
  const existing = parseMember(await col.get(key));
  return { member: existing ?? fresh, alreadyJoined: true };
}

/**
 * Advance a member's division after closing a season under compare-and-set;
 * idempotent per season id across concurrent instances.
 */
export async function applySeasonDivision(
  store: GuardStore,
  league: LeagueKind,
  wallet: string,
  seasonId: string,
  nextDivision: DivisionId,
  nowMs: number,
): Promise<LeagueMember | null> {
  const col = store.versioned<LeagueMember>(LEAGUES_COLLECTION);
  const key = memberKey(league, wallet);
  return withBoundedCasRetry(async () => {
    const existing = parseMember(await col.get(key));
    if (!existing) return null;
    if (existing.lastSeasonClosed !== null && existing.lastSeasonClosed >= seasonId) return existing;
    const updated: LeagueMember = {
      ...existing,
      version: existing.version + 1,
      division: nextDivision,
      lastSeasonClosed: seasonId,
      updatedAt: nowMs,
    };
    const won = await col.compareAndSet(key, existing.version, updated);
    return won ? updated : false;
  });
}

/**
 * Record a member's starting Phoenix collateral for one season (first observation wins) under CAS.
 * Keeps at most `MAX_SEASON_COLLATERAL_ENTRIES` most recent seasons.
 */
export async function recordSeasonCollateral(
  store: GuardStore,
  league: LeagueKind,
  wallet: string,
  seasonId: string,
  collateralUsd: number,
  nowMs: number,
): Promise<LeagueMember | null> {
  if (!Number.isFinite(collateralUsd) || collateralUsd < 0 || parseSeasonId(seasonId) === null) return null;
  const col = store.versioned<LeagueMember>(LEAGUES_COLLECTION);
  const key = memberKey(league, wallet);
  return withBoundedCasRetry(async () => {
    const existing = parseMember(await col.get(key));
    if (!existing) return null;
    if (existing.seasonCollateral && existing.seasonCollateral[seasonId] !== undefined) return existing;
    const merged: Record<string, number> = { ...(existing.seasonCollateral ?? {}), [seasonId]: collateralUsd };
    const keys = Object.keys(merged).sort(compareAscii);
    const trimmed: Record<string, number> = {};
    for (const k of keys.slice(-MAX_SEASON_COLLATERAL_ENTRIES)) trimmed[k] = merged[k]!;
    const updated: LeagueMember = {
      ...existing,
      version: existing.version + 1,
      seasonCollateral: trimmed,
      updatedAt: nowMs,
    };
    const won = await col.compareAndSet(key, existing.version, updated);
    return won ? updated : false;
  });
}

export async function readSeasonSnapshot(store: GuardStore, league: LeagueKind, seasonId: string): Promise<SeasonSnapshot | null> {
  return parseSeasonSnapshot(await store.collection<unknown>(LEAGUES_COLLECTION).get(seasonKey(league, seasonId)));
}

export type SaveSnapshotInput = Omit<SeasonSnapshot, "version">;
export type SaveSnapshotResult = Readonly<{ saved: boolean; snapshot: SeasonSnapshot }>;

/**
 * Atomically persist a season snapshot under optimistic CAS.
 * Once `finalized: true` is stored, NO live write, cache invalidation, or racing finalizer can
 * overwrite `rows`, `fund`, `maxWalletMicro`, or revert `finalized` back to `false`.
 */
export async function saveSeasonSnapshot(store: GuardStore, input: SaveSnapshotInput): Promise<SaveSnapshotResult> {
  const col = store.versioned<SeasonSnapshot>(LEAGUES_COLLECTION);
  const key = seasonKey(input.league, input.seasonId);
  return withBoundedCasRetry(async () => {
    const existing = parseSeasonSnapshot(await col.get(key));
    if (existing?.finalized) {
      return { saved: false, snapshot: existing };
    }
    const nextVersion = existing ? existing.version + 1 : 1;
    const expectedVersion = existing ? existing.version : null;
    const next: SeasonSnapshot = {
      ...input,
      version: nextVersion,
    };
    const won = await col.compareAndSet(key, expectedVersion, next);
    return won ? { saved: true, snapshot: next } : false;
  });
}

/**
 * Invalidate a live (non-finalized) season snapshot's `computedAt` timestamp under CAS.
 * Strictly a no-op if the season is missing or already finalized.
 */
export async function invalidateLiveSeasonSnapshot(store: GuardStore, league: LeagueKind, seasonId: string): Promise<void> {
  const col = store.versioned<SeasonSnapshot>(LEAGUES_COLLECTION);
  const key = seasonKey(league, seasonId);
  await withBoundedCasRetry(async () => {
    const existing = parseSeasonSnapshot(await col.get(key));
    if (!existing || existing.finalized) return true;
    const next: SeasonSnapshot = { ...existing, version: existing.version + 1, computedAt: 0 };
    const won = await col.compareAndSet(key, existing.version, next);
    return won ? true : false;
  });
}

/** Mark a finalized season's division promotions/relegations as completely applied under CAS. */
export async function markSeasonDivisionsApplied(store: GuardStore, league: LeagueKind, seasonId: string): Promise<void> {
  const col = store.versioned<SeasonSnapshot>(LEAGUES_COLLECTION);
  const key = seasonKey(league, seasonId);
  await withBoundedCasRetry(async () => {
    const existing = parseSeasonSnapshot(await col.get(key));
    if (!existing || !existing.finalized || existing.divisionsApplied) return true;
    const next: SeasonSnapshot = { ...existing, version: existing.version + 1, divisionsApplied: true };
    const won = await col.compareAndSet(key, existing.version, next);
    return won ? true : false;
  });
}

export async function readVaultCommits(store: GuardStore, vault: string): Promise<VaultCommitsRecord | null> {
  return parseVaultCommits(await store.collection<unknown>(LEAGUES_COLLECTION).get(pariCommitsKey(vault)));
}

export async function writeVaultCommits(store: GuardStore, record: VaultCommitsRecord): Promise<void> {
  /* Never cache an incomplete read as permanent launched state. */
  if (!record.complete) return;
  const col = store.collection<VaultCommitsRecord>(LEAGUES_COLLECTION);
  const key = pariCommitsKey(record.vault);
  if (record.launched) {
    const ok = await col.insertIfAbsent(key, record);
    if (!ok) {
      const prev = parseVaultCommits(await col.get(key));
      if (!prev || !prev.launched || !prev.complete) await col.set(key, record);
    }
    return;
  }
  await col.set(key, record);
}
