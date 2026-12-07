/**
 * Live chain and Phoenix data readers for the three weekly leagues.
 *
 * Strictly read-only: never signs, never builds transactions, never moves money.
 * - Traders: Phoenix public fills, funding, orders, and multi-subaccount collateral (`lib/phoenix/**`, `lib/futures-journal/**`).
 * - Predictors: Official Ryntra-created public USDC pm-AMM BetVaults and decoded `bet_commit` history (`lib/predictions/pm-amm/bet/**`).
 * - Agents: Budgeted futures agents (`lib/futures-agent/**`) and spot mandates (`lib/mandate/**`).
 */

import { PublicKey, type Connection, type VersionedTransactionResponse } from "@solana/web3.js";

import type { GuardStore } from "../guard/store.ts";
import { serverPages } from "../futures-journal/card.server.ts";
import { covers } from "../futures-journal/read.ts";
import { historySince, tripsOfHistory } from "../futures-journal/review.server.ts";
import type { Trip } from "../futures-journal/trips.ts";
import { agentOf, clusterPrefix, readRecord, type FuturesRecord } from "../futures-agent/record.ts";
import { AGENT_BOOK, TRADES_KEPT, fundOf, knowsFund, type BookEntry } from "../mandate/book.server.ts";
import { closesPosition, exitFrom, type AgentSale } from "../mandate/exit.ts";
import type { FuturesAccount, FuturesPosition } from "../phoenix/market-data.ts";
import { readFuturesAccount, readFuturesMarkets } from "../phoenix/read.server.ts";
import { ownWallets } from "../predictions/numbers/read.server.ts";
import { fromBase58 } from "../predictions/pm-amm/base58.ts";
import { pmAmmConnection, readMarkets } from "../predictions/pm-amm/chain.server.ts";
import { PM_AMM_PROGRAM_ID, USDC_MINT } from "../predictions/pm-amm/constants.ts";
import { readBetCommit } from "../predictions/pm-amm/bet/ix.ts";
import { inTurn, liveReads, type PariReads } from "../predictions/pm-amm/bet/read.server.ts";
import { winningOf } from "../predictions/pm-amm/bet/state.ts";
import type { BetVaultState } from "../predictions/pm-amm/bet/vault.ts";
import { judgeOf } from "../predictions/pm-amm/bet/view.ts";
import { marketKeysHold } from "../predictions/pm-amm/market.ts";
import { isPriceRule } from "../predictions/rule/rule.ts";
import type { LeagueKind, LeagueMember, LeagueScoreRow, SeasonWindow } from "./model.ts";
import {
  scoreAgent,
  scorePredictor,
  scoreTrader,
  type AgentSample,
  type PredictorMarketSample,
  type SpotAgentTradeCycle,
} from "./scoring.ts";
import { DAY_MS, inSeasonSec, seasonIdAt, stepSeasonId } from "./season.ts";
import { readVaultCommits, recordSeasonCollateral, writeVaultCommits, type VaultCommitEntry } from "./store.ts";

const READ_CONCURRENCY = 4;
const VAULT_SIG_PAGES = 10;
const TX_BATCH_SIZE = 20;
const TX_BATCH_CONCURRENCY = 2;
const MAX_HOLD_LOOKBACK_MS = 14 * DAY_MS;
const LAMPORTS_PER_SOL = 1_000_000_000;
const RAW_UINT_RE = /^\d{1,24}$/;

/* ---------------------------------------------------------------- phoenix market meta & collateral */

type PhoenixMeta = Readonly<{
  leverage: Record<string, number>;
  markPrices: Record<string, number>;
  solUsd: number | null;
  ok: boolean;
}>;

async function phoenixMarketMeta(): Promise<PhoenixMeta> {
  const markets = await readFuturesMarkets().catch(() => null);
  const leverage: Record<string, number> = {};
  const markPrices: Record<string, number> = {};
  let solUsd: number | null = null;
  if (markets && markets.ok) {
    for (const m of markets.value.markets) {
      const key = m.symbol.toUpperCase();
      if (typeof m.maxLeverage === "number" && Number.isFinite(m.maxLeverage) && m.maxLeverage >= 1) {
        leverage[key] = m.maxLeverage;
      }
      if (typeof m.markPrice === "number" && Number.isFinite(m.markPrice) && m.markPrice > 0) {
        markPrices[key] = m.markPrice;
        if (key === "SOL") solUsd = m.markPrice;
      }
    }
    return { leverage, markPrices, solUsd, ok: true };
  }
  return { leverage, markPrices, solUsd, ok: false };
}

/**
 * Total Phoenix collateral/equity USD across main AND isolated subaccounts.
 * Prevents an isolated-subaccount trader with $0 in subaccount 0 from reading as 0 collateral.
 */
export function accountCollateralUsd(account: FuturesAccount): number | null {
  const direct =
    typeof account.collateralUsd === "number" && Number.isFinite(account.collateralUsd) && account.collateralUsd >= 0
      ? account.collateralUsd
      : null;

  let marginSum: number | null = null;
  const addMargin = (m: Readonly<{ collateralUsd?: number | null; portfolioUsd?: number | null }> | null | undefined) => {
    if (!m) return;
    const val = m.collateralUsd ?? m.portfolioUsd ?? null;
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) {
      marginSum = (marginSum ?? 0) + val;
    }
  };
  addMargin(account.margin);
  for (const sub of account.subaccountMargins ?? []) addMargin(sub);

  if (direct === null && marginSum === null) return null;
  return Math.max(direct ?? 0, marginSum ?? 0);
}

export type OpenLossRead = Readonly<{ lossUsd: number; incomplete: boolean }>;

/**
 * Sum magnitude (>= 0 USD) of negative unrealized PnL across open Phoenix positions.
 *
 * When evaluating a just-closed week for finalization (`filterBeforeEndMs !== null`), cross-references
 * reconstructed `openTrips` so positions opened BEFORE Sunday 24:00 UTC still penalize Sunday's close,
 * while brand-new Monday trades opened after `season.endMs` are excluded.
 * Sets `incomplete: true` if any included open position lacks size, entry price, or live mark price.
 */
export function openUnrealizedLossOf(
  positions: readonly FuturesPosition[],
  markPrices: Readonly<Record<string, number>>,
  openTrips: readonly Trip[] | null = null,
  filterBeforeEndMs: number | null = null,
): OpenLossRead {
  if (positions.length === 0) return { lossUsd: 0, incomplete: false };

  let openTripByKey: Map<string, Trip> | null = null;
  if (filterBeforeEndMs !== null) {
    if (openTrips === null) return { lossUsd: 0, incomplete: true };
    openTripByKey = new Map<string, Trip>();
    for (const trip of openTrips) {
      openTripByKey.set(`${trip.symbol.toUpperCase()}:${trip.subaccount}`, trip);
    }
  }

  let lossUsd = 0;
  let incomplete = false;
  for (const pos of positions) {
    if (filterBeforeEndMs !== null && openTripByKey !== null) {
      const match = openTripByKey.get(`${pos.symbol.toUpperCase()}:${pos.subaccount}`);
      /* If opened strictly at or after season close, it belongs to the next season, not this closed week. */
      if (match && match.openedAt >= filterBeforeEndMs) continue;
    }
    if (pos.size === null || pos.entryPrice === null || !Number.isFinite(pos.size) || pos.size <= 0 || !Number.isFinite(pos.entryPrice) || pos.entryPrice <= 0) {
      incomplete = true;
      continue;
    }
    const mark = markPrices[pos.symbol.toUpperCase()];
    if (typeof mark !== "number" || !Number.isFinite(mark) || mark <= 0) {
      incomplete = true;
      continue;
    }
    const pnl = pos.side === "long" ? (mark - pos.entryPrice) * pos.size : (pos.entryPrice - mark) * pos.size;
    if (pnl < 0) lossUsd += -pnl;
  }
  return { lossUsd, incomplete };
}

/** True for the current live week AND the immediately preceding closed week being finalized. */
function isLiveOrClosingSeason(season: SeasonWindow, nowMs: number): boolean {
  if (season.status === "live") return true;
  const prevId = stepSeasonId(seasonIdAt(nowMs), -1);
  return prevId !== null && prevId === season.id;
}

/** Sum realized PnL of trips closed strictly after a closed season ended (for closing-collateral backout). */
function postSeasonRealizedUsd(closedTrips: readonly Trip[], seasonEndMs: number): number {
  let sum = 0;
  for (const trip of closedTrips) {
    if (trip.closedAt !== null && trip.closedAt >= seasonEndMs && Number.isFinite(trip.netUsd)) {
      sum += trip.netUsd;
    }
  }
  return sum;
}

/**
 * Sum magnitude (>= 0 USD) of realized losses on positions opened inside the closed season
 * (after joining) that were dumped strictly after `season.endMs` (e.g. during the 10-minute
 * finalization grace window) so traders/agents cannot hide a loser past Sunday 24:00 UTC and
 * close it before Monday 00:10 UTC finalization.
 */
export function carriedOverClosedLossUsd(closedTrips: readonly Trip[], joinedAt: number, seasonEndMs: number): number {
  let loss = 0;
  for (const trip of closedTrips) {
    if (
      trip.openedAt >= joinedAt &&
      trip.openedAt < seasonEndMs &&
      trip.closedAt !== null &&
      trip.closedAt >= seasonEndMs &&
      Number.isFinite(trip.netUsd) &&
      trip.netUsd < 0
    ) {
      loss += -trip.netUsd;
    }
  }
  return loss;
}

/** Bounded history lookback: never earlier than 14 days before season start or 2 days before join. */
function boundedLookbackSince(joinedAt: number, season: SeasonWindow): number {
  const floor = season.startMs - MAX_HOLD_LOOKBACK_MS;
  return Math.max(floor, Math.min(season.startMs, joinedAt) - 2 * DAY_MS);
}

/* ---------------------------------------------------------------- traders */

export async function readTraderScores(
  members: readonly LeagueMember[],
  season: SeasonWindow,
  store: GuardStore | null = null,
  nowMs: number = Date.now(),
): Promise<readonly LeagueScoreRow[]> {
  if (members.length === 0) return [];
  const meta = await phoenixMarketMeta();
  const trackLiveAndClosing = isLiveOrClosingSeason(season, nowMs);

  return inTurn(members, READ_CONCURRENCY, async (member) => {
    const since = boundedLookbackSince(member.joinedAt, season);
    const [history, account] = await Promise.all([
      historySince(serverPages(member.wallet), since).catch(() => null),
      readFuturesAccount(member.wallet).catch(() => null),
    ]);

    const tripsResult = history ? tripsOfHistory(history) : null;
    const historyIncomplete = history === null || !covers(history, since) || (tripsResult !== null && tripsResult.cut > 0);
    const accountFailed = account === null || (!account.ok && account.code !== "NOT_FOUND");

    const rawCollateralUsd = account && account.ok ? accountCollateralUsd(account.value) : null;
    const closingCollateralUsd =
      trackLiveAndClosing && rawCollateralUsd !== null
        ? season.status === "closed" && tripsResult
          ? Math.max(0, rawCollateralUsd - postSeasonRealizedUsd(tripsResult.closed, season.endMs))
          : rawCollateralUsd
        : null;

    /* Per-season starting collateral anchor: avoids stale week-1 balances across later seasons. */
    const seasonAnchor = member.seasonCollateral?.[season.id] ?? member.joinCollateralUsd;
    if (
      season.status === "live" &&
      store &&
      member.seasonCollateral?.[season.id] === undefined &&
      rawCollateralUsd !== null
    ) {
      await recordSeasonCollateral(store, "traders", member.wallet, season.id, rawCollateralUsd, nowMs).catch(() => undefined);
    }

    const openPositions = account && account.ok ? account.value.positions : [];
    const openLossRead: OpenLossRead = trackLiveAndClosing
      ? openUnrealizedLossOf(
          openPositions,
          meta.markPrices,
          tripsResult ? tripsResult.open : null,
          season.status === "closed" ? season.endMs : null,
        )
      : { lossUsd: 0, incomplete: false };

    const graceClosedLoss =
      season.status === "closed" && trackLiveAndClosing && tripsResult
        ? carriedOverClosedLossUsd(tripsResult.closed, member.joinedAt, season.endMs)
        : 0;

    const metaIncomplete = !meta.ok && ((tripsResult?.closed.length ?? 0) > 0 || openPositions.length > 0);
    const partial = historyIncomplete || accountFailed || openLossRead.incomplete || metaIncomplete;
    const ordersFrom = history && history.cursors.orders !== null ? (history.ordersFrom ?? Number.POSITIVE_INFINITY) : null;

    return scoreTrader({
      wallet: member.wallet,
      division: member.division,
      joinedAt: member.joinedAt,
      season,
      closedTrips: tripsResult ? tripsResult.closed : [],
      orders: history ? history.orders : null,
      ordersFrom,
      joinCollateralUsd: seasonAnchor,
      currentCollateralUsd: closingCollateralUsd,
      maxLeverageBySymbol: meta.leverage,
      openUnrealizedLossUsd: openLossRead.lossUsd + graceClosedLoss,
      partial,
    });
  });
}

/* ---------------------------------------------------------------- predictors */

export type VaultCommitHistoryResult = Readonly<{
  commits: readonly VaultCommitEntry[];
  complete: boolean;
}>;

function extractCommitsFromTx(
  tx: VersionedTransactionResponse,
  vaultAddress: string,
  fallbackBlockTime: number | null,
  out: VaultCommitEntry[],
): void {
  if (tx.meta?.err) return;
  const blockTime = tx.blockTime ?? fallbackBlockTime ?? 0;
  const accountKeys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const keys: string[] = [];
  for (let i = 0; i < accountKeys.length; i += 1) keys.push(accountKeys.get(i)?.toBase58() ?? "");

  const pushIfCommit = (programIdIndex: number, accountKeyIndexes: readonly number[], data: Uint8Array | null) => {
    if (!data || keys[programIdIndex] !== PM_AMM_PROGRAM_ID) return;
    const decoded = readBetCommit(data);
    if (!decoded) return;
    const signer = keys[accountKeyIndexes[0] ?? -1];
    const targetVault = keys[accountKeyIndexes[1] ?? -1];
    if (!signer || targetVault !== vaultAddress) return;
    out.push({
      wallet: signer,
      side: decoded.side,
      amount: decoded.amount.toString(),
      atSec: blockTime,
    });
  };

  for (const ix of tx.transaction.message.compiledInstructions) {
    pushIfCommit(ix.programIdIndex, ix.accountKeyIndexes, ix.data);
  }

  /* Also inspect CPI inner instructions so smart-account wallets committing via CPI are counted. */
  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const inner of group.instructions) {
      const raw = typeof inner.data === "string" && inner.data.length > 0 ? fromBase58(inner.data) : null;
      pushIfCommit(inner.programIdIndex, inner.accounts, raw);
    }
  }
}

/**
 * Decode every `bet_commit` instruction sent to one BetVault from confirmed chain transactions.
 * Because `BetPosition` PDAs close on `claim_bet`, reading `bet_commit` history from the permanent
 * `BetVault` address guarantees claimed winners remain permanently verifiable on chain.
 *
 * Only persists to the immutable cache when every signature page and transaction batch succeeded cleanly.
 */
export async function readVaultCommitHistory(
  vault: BetVaultState,
  store: GuardStore | null,
  connection: Connection = pmAmmConnection(),
): Promise<VaultCommitHistoryResult> {
  if (store) {
    const cached = await readVaultCommits(store, vault.address).catch(() => null);
    if (cached && cached.launched && cached.complete) {
      return { commits: cached.commits, complete: true };
    }
  }

  const key = new PublicKey(vault.address);
  const signatures: { signature: string; blockTime: number | null }[] = [];
  let before: string | undefined;
  let truncated = false;
  for (let page = 0; page < VAULT_SIG_PAGES; page += 1) {
    const rows = await connection.getSignaturesForAddress(key, { limit: 1_000, before }, "confirmed");
    if (rows.length === 0) break;
    for (const row of rows) {
      if (!row.err) signatures.push({ signature: row.signature, blockTime: row.blockTime ?? null });
    }
    if (rows.length < 1_000) break;
    before = rows[rows.length - 1]!.signature;
    if (page === VAULT_SIG_PAGES - 1) truncated = true;
  }

  const batches: { signature: string; blockTime: number | null }[][] = [];
  for (let i = 0; i < signatures.length; i += TX_BATCH_SIZE) {
    batches.push(signatures.slice(i, i + TX_BATCH_SIZE));
  }

  const commits: VaultCommitEntry[] = [];
  let failedBatches = 0;

  await inTurn(batches, TX_BATCH_CONCURRENCY, async (batch) => {
    try {
      const txs = await connection.getTransactions(
        batch.map((b) => b.signature),
        { commitment: "confirmed", maxSupportedTransactionVersion: 0 },
      );
      if (!Array.isArray(txs) || txs.length !== batch.length) {
        failedBatches += 1;
        return;
      }
      for (let i = 0; i < txs.length; i += 1) {
        const tx = txs[i];
        if (!tx) {
          failedBatches += 1;
          continue;
        }
        extractCommitsFromTx(tx, vault.address, batch[i]!.blockTime, commits);
      }
    } catch {
      failedBatches += 1;
    }
  });

  commits.sort((a, b) => a.atSec - b.atSec);
  const complete = !truncated && failedBatches === 0;

  if (store && complete) {
    await writeVaultCommits(store, {
      v: 1,
      vault: vault.address,
      launched: vault.launched,
      complete: true,
      readAt: Date.now(),
      commits,
    }).catch(() => undefined);
  }

  return { commits, complete };
}

export async function readPredictorScores(
  members: readonly LeagueMember[],
  season: SeasonWindow,
  store: GuardStore | null,
  pariReads: PariReads = liveReads,
  connection: Connection = pmAmmConnection(),
): Promise<readonly LeagueScoreRow[]> {
  if (members.length === 0) return [];

  const judge = pariReads.judge();
  const officialWallets = ownWallets();
  /* Short-circuit cleanly when no Ryntra price judge or official market wallet is configured. */
  if (judge === null || officialWallets.size === 0) {
    return members.map((member) =>
      scorePredictor({
        wallet: member.wallet,
        division: member.division,
        joinedAt: member.joinedAt,
        season,
        markets: [],
      }),
    );
  }

  let upstreamPartial = false;

  const [vaults, markets] = await Promise.all([
    pariReads.vaults().catch(() => {
      upstreamPartial = true;
      return [] as readonly BetVaultState[];
    }),
    readMarkets(connection).catch(() => {
      upstreamPartial = true;
      return [];
    }),
  ]);
  const marketMap = new Map(markets.filter(marketKeysHold).map((m) => [m.address, m]));

  /* Strictly official Ryntra-created public USDC vaults resolved by Ryntra's price judge (blocks self-farmed vaults). */
  const candidates = vaults.filter((vault) => {
    if (!vault.launched || vault.voided) return false;
    if (!officialWallets.has(vault.authority)) return false;
    if (vault.collateralMint !== USDC_MINT || vault.allowlist.length > 0) return false;
    if (vault.yesTotal <= 0n || vault.noTotal <= 0n) return false;
    if (vault.resolver !== judge) return false;
    const market = vault.market ? (marketMap.get(vault.market) ?? null) : null;
    return winningOf(vault, market) !== null;
  });

  const qualifyingVaults: Readonly<{
    vault: BetVaultState;
    winning: "yes" | "no";
    decidedAtSec: number;
    commits: readonly VaultCommitEntry[];
  }>[] = [];

  await inTurn(candidates, READ_CONCURRENCY, async (vault) => {
    const origin = await pariReads.origin(vault).catch(() => {
      upstreamPartial = true;
      return null;
    });
    if (!origin) return;
    if (judgeOf(vault, judge, origin) !== "ryntra") return;
    if (!origin.rule || !isPriceRule(origin.rule)) return;
    const market = vault.market ? (marketMap.get(vault.market) ?? null) : null;
    const winning = winningOf(vault, market);
    if (winning === null) return;
    const decidedAtSec = origin.rule?.at ?? vault.marketEndTs;
    if (!inSeasonSec(decidedAtSec, season)) return;
    const history = await readVaultCommitHistory(vault, store, connection).catch(() => ({
      commits: [] as readonly VaultCommitEntry[],
      complete: false,
    }));
    if (!history.complete) {
      upstreamPartial = true;
      return;
    }
    qualifyingVaults.push({ vault, winning, decidedAtSec, commits: history.commits });
  });

  return members.map((member) => {
    if (officialWallets.has(member.wallet)) {
      return scorePredictor({
        wallet: member.wallet,
        division: member.division,
        joinedAt: member.joinedAt,
        season,
        markets: [],
        partial: upstreamPartial,
      });
    }

    /* Round UP join timestamp so any commit before or within the same second excludes this vault. */
    const joinedSec = Math.ceil(member.joinedAt / 1_000);
    const samples: PredictorMarketSample[] = [];

    for (const qv of qualifyingVaults) {
      let yesAmount = 0n;
      let noAmount = 0n;
      let earliestSec = Number.POSITIVE_INFINITY;
      let hasPreJoinCommit = false;

      for (const c of qv.commits) {
        if (c.wallet !== member.wallet) continue;
        if (c.atSec < joinedSec) {
          hasPreJoinCommit = true;
          continue;
        }
        const amt = BigInt(c.amount);
        if (c.side === "yes") yesAmount += amt;
        else noAmount += amt;
        if (c.atSec < earliestSec) earliestSec = c.atSec;
      }
      if (hasPreJoinCommit || (yesAmount === 0n && noAmount === 0n)) continue;
      samples.push({
        market: qv.vault.address,
        ryntraJudged: true,
        winning: qv.winning,
        voided: qv.vault.voided,
        decidedAtSec: qv.decidedAtSec,
        launchYesBps: qv.vault.priceBps,
        yesAmount,
        noAmount,
        committedAtSec: Number.isFinite(earliestSec) ? earliestSec : joinedSec,
        hasPreJoinCommit: false,
      });
    }

    return scorePredictor({
      wallet: member.wallet,
      division: member.division,
      joinedAt: member.joinedAt,
      season,
      markets: samples,
      partial: upstreamPartial,
    });
  });
}

/* ---------------------------------------------------------------- agents */

function isSpotBookEntry(value: unknown): value is BookEntry {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<BookEntry>;
  return (r.v === 1 || r.v === 2) && r.cluster === "mainnet" && !!r.record && typeof r.record.owner === "string" && Array.isArray(r.trades);
}

/**
 * Extract closed realized cycles from one spot mandate entry using exact `sale.gotRaw` and `sale.costRaw`.
 * Attributes each sale's `openedAt` to the first buy of THAT position cycle (after the prior full close),
 * avoiding mixed cost basis across multiple positions. Flags `partial: true` on any unsettled sale.
 */
export function spotCyclesFrom(
  entry: BookEntry,
  solUsd: number,
): Readonly<{ cycles: readonly SpotAgentTradeCycle[]; partial: boolean }> {
  const rawSales: readonly AgentSale[] = Array.isArray(entry.sales) ? entry.sales : [];
  /* Real unsettled sales are stored with `status: "failed", unsettled: true` — detect before filtering `status === "ok"`. */
  let partial = rawSales.some((s) => s.unsettled === true);
  const okAll = rawSales.filter((s) => s.status === "ok").sort((a, b) => a.at - b.at);
  if (okAll.length === 0) return { cycles: [], partial };

  const buys = entry.trades.filter((t) => t.status === "ok").sort((a, b) => a.at - b.at);
  const tradesTruncated = entry.trades.length >= TRADES_KEPT;
  const hasStopRule = exitFrom(entry.exit) !== null;
  const cycles: SpotAgentTradeCycle[] = [];

  let prevFullCloseAt = Number.NEGATIVE_INFINITY;

  for (const sale of okAll) {
    const isFullClose = closesPosition(sale.why) && sale.partial !== true;
    if (sale.unsettled === true || sale.gotRaw === null || !RAW_UINT_RE.test(sale.gotRaw) || !RAW_UINT_RE.test(sale.costRaw)) {
      partial = true;
      if (isFullClose) prevFullCloseAt = sale.at;
      continue;
    }

    const gotLamports = BigInt(sale.gotRaw);
    const costLamports = BigInt(sale.costRaw);
    if (costLamports <= 0n) {
      if (isFullClose) prevFullCloseAt = sale.at;
      continue;
    }

    /* Find the earliest buy belonging to THIS position cycle (strictly after previous full exit, <= sale.at). */
    const cycleBuy = buys.find((b) => b.at > prevFullCloseAt && b.at <= sale.at);
    if (!cycleBuy) {
      /* Buys truncated past TRADES_KEPT before this sale: cannot prove post-join entry honestly. */
      if (tradesTruncated) partial = true;
      if (isFullClose) prevFullCloseAt = sale.at;
      continue;
    }

    const netLamports = gotLamports - costLamports;
    const netUsd = (Number(netLamports) / LAMPORTS_PER_SOL) * solUsd;
    cycles.push({
      openedAt: cycleBuy.at,
      closedAt: sale.at,
      netUsd,
      hasStopRule,
    });

    if (isFullClose) prevFullCloseAt = sale.at;
  }

  return { cycles, partial };
}

/**
 * Attribute trips from a shared futures-agent vault to chronological records without double-counting.
 * Each trip is assigned to the newest record created on or before `trip.openedAt` (and before the next record).
 */
export function partitionVaultTripsByRecord(
  records: readonly Readonly<{ rec: FuturesRecord; budgetUsd: number }>[],
  closedTrips: readonly Trip[],
): ReadonlyMap<FuturesRecord, readonly Trip[]> {
  const ordered = [...records].sort((a, b) => a.rec.createdAt - b.rec.createdAt);
  const byRec = new Map<FuturesRecord, Trip[]>(ordered.map((r) => [r.rec, []]));
  const seen = new Set<string>();

  for (const trip of closedTrips) {
    if (seen.has(trip.id)) continue;
    let owner: FuturesRecord | null = null;
    for (let i = 0; i < ordered.length; i += 1) {
      const curr = ordered[i]!.rec;
      const next = ordered[i + 1]?.rec;
      if (trip.openedAt >= curr.createdAt && (!next || trip.openedAt < next.createdAt)) {
        owner = curr;
        break;
      }
    }
    if (owner) {
      seen.add(trip.id);
      byRec.get(owner)!.push(trip);
    }
  }
  return byRec;
}

export async function readAgentScores(
  members: readonly LeagueMember[],
  season: SeasonWindow,
  store: GuardStore | null,
  nowMs: number = Date.now(),
): Promise<readonly LeagueScoreRow[]> {
  if (members.length === 0) return [];
  if (!store) {
    return members.map((member) =>
      scoreAgent({
        wallet: member.wallet,
        division: member.division,
        joinedAt: member.joinedAt,
        season,
        agents: [],
        partial: true,
      }),
    );
  }

  let bookReadFailed = false;
  const trackLiveAndClosing = isLiveOrClosingSeason(season, nowMs);

  const [meta, futuresRows, spotRows] = await Promise.all([
    phoenixMarketMeta(),
    store
      .collection<unknown>(AGENT_BOOK)
      .valuesWithPrefix(clusterPrefix("mainnet"))
      .catch(() => {
        bookReadFailed = true;
        return [];
      }),
    store
      .collection<unknown>(AGENT_BOOK)
      .valuesWithPrefix("m:mainnet:")
      .catch(() => {
        bookReadFailed = true;
        return [];
      }),
  ]);

  const futuresByOwner = new Map<string, FuturesRecord[]>();
  for (const raw of futuresRows) {
    const rec = readRecord(raw);
    if (!rec) continue;
    const list = futuresByOwner.get(rec.owner) ?? [];
    list.push(rec);
    futuresByOwner.set(rec.owner, list);
  }

  const spotsByOwner = new Map<string, BookEntry[]>();
  for (const raw of spotRows) {
    if (!isSpotBookEntry(raw)) continue;
    const list = spotsByOwner.get(raw.record.owner) ?? [];
    list.push(raw);
    spotsByOwner.set(raw.record.owner, list);
  }

  return inTurn(members, READ_CONCURRENCY, async (member) => {
    const samples: AgentSample[] = [];
    const since = boundedLookbackSince(member.joinedAt, season);
    let memberPartial = bookReadFailed;

    /* Group futures agent records by vault address so reused vault slots are fetched once and never double-counted. */
    const myFutures = futuresByOwner.get(member.wallet) ?? [];
    const recordsByVault = new Map<string, { rec: FuturesRecord; budgetUsd: number }[]>();
    for (const rec of myFutures) {
      const agent = agentOf(rec);
      if (!agent) continue;
      const budgetUsd = Number(agent.terms.marginMicro) / 1_000_000;
      if (!(budgetUsd > 0)) continue;
      const vaultAddress = agent.vault.toBase58();
      const group = recordsByVault.get(vaultAddress) ?? [];
      group.push({ rec, budgetUsd });
      recordsByVault.set(vaultAddress, group);
    }

    for (const [vaultAddress, group] of recordsByVault.entries()) {
      const [history, account] = await Promise.all([
        historySince(serverPages(vaultAddress), since).catch(() => null),
        readFuturesAccount(vaultAddress).catch(() => null),
      ]);
      const tripsResult = history ? tripsOfHistory(history) : null;
      if (history === null || !covers(history, since) || (tripsResult !== null && tripsResult.cut > 0)) {
        memberPartial = true;
      }
      if (account === null || (!account.ok && account.code !== "NOT_FOUND")) {
        memberPartial = true;
      }

      const partitioned = partitionVaultTripsByRecord(group, tripsResult ? tripsResult.closed : []);
      const openPositions = account && account.ok ? account.value.positions : [];
      const rawVaultCollateral = account && account.ok ? accountCollateralUsd(account.value) : null;
      const vaultCollateralUsd =
        trackLiveAndClosing && rawVaultCollateral !== null
          ? season.status === "closed" && tripsResult
            ? Math.max(0, rawVaultCollateral - postSeasonRealizedUsd(tripsResult.closed, season.endMs))
            : rawVaultCollateral
          : null;

      const vaultOpenLossRead: OpenLossRead = trackLiveAndClosing
        ? openUnrealizedLossOf(
            openPositions,
            meta.markPrices,
            tripsResult ? tripsResult.open : null,
            season.status === "closed" ? season.endMs : null,
          )
        : { lossUsd: 0, incomplete: false };
      if (vaultOpenLossRead.incomplete || (!meta.ok && ((tripsResult?.closed.length ?? 0) > 0 || openPositions.length > 0))) {
        memberPartial = true;
      }

      const vaultGraceClosedLoss =
        season.status === "closed" && trackLiveAndClosing && tripsResult
          ? carriedOverClosedLossUsd(tripsResult.closed, member.joinedAt, season.endMs)
          : 0;

      const ordersFrom = history && history.cursors.orders !== null ? (history.ordersFrom ?? Number.POSITIVE_INFINITY) : null;

      /* Attach vault-level collateral & open/grace loss to every record in the group (scoreAgent deduplicates by vault address). */
      for (const { rec, budgetUsd } of group) {
        samples.push({
          kind: "futures",
          vault: vaultAddress,
          budgetUsd,
          closedTrips: partitioned.get(rec) ?? [],
          orders: history ? history.orders : null,
          ordersFrom,
          currentCollateralUsd: vaultCollateralUsd,
          openUnrealizedLossUsd: vaultOpenLossRead.lossUsd + vaultGraceClosedLoss,
        });
      }
    }

    const mySpots = spotsByOwner.get(member.wallet) ?? [];
    if (mySpots.length > 0) {
      if (meta.solUsd === null || !(meta.solUsd > 0)) {
        /* Mark partial if this wallet has spot sales we couldn't price in USD due to Phoenix outage. */
        if (mySpots.some((e) => Array.isArray(e.sales) && e.sales.length > 0)) memberPartial = true;
      } else {
        for (const entry of mySpots) {
          const fundLamports = knowsFund(entry) ? fundOf(entry) : BigInt(RAW_UINT_RE.test(entry.record.perDay) ? entry.record.perDay : "0");
          const budgetUsd = (Number(fundLamports) / LAMPORTS_PER_SOL) * meta.solUsd;
          if (!(budgetUsd > 0)) continue;
          const extracted = spotCyclesFrom(entry, meta.solUsd);
          if (extracted.partial) memberPartial = true;
          if (extracted.cycles.length === 0) continue;
          samples.push({
            kind: "spot",
            policy: entry.record.policy,
            budgetUsd,
            cycles: extracted.cycles,
          });
        }
      }
    }

    return scoreAgent({
      wallet: member.wallet,
      division: member.division,
      joinedAt: member.joinedAt,
      season,
      agents: samples,
      maxLeverageBySymbol: meta.leverage,
      partial: memberPartial,
    });
  });
}

/* ---------------------------------------------------------------- dispatch */

export async function computeLeagueRows(
  league: LeagueKind,
  members: readonly LeagueMember[],
  season: SeasonWindow,
  store: GuardStore | null,
  nowMs: number = Date.now(),
): Promise<readonly LeagueScoreRow[]> {
  if (league === "traders") return readTraderScores(members, season, store, nowMs);
  if (league === "predictors") return readPredictorScores(members, season, store);
  return readAgentScores(members, season, store, nowMs);
}
