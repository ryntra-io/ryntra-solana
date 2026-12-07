/**
 * Shared 5-minute cached market snapshot for «Що змінилося» (market half) and «Перевірити ринок» (3 blocks),
 * plus on-demand personal enrichment for a proven wallet.
 *
 * Caching & abuse safety:
 * - Market half is read ONCE per 5 minutes and shared across all requests & users (promise-coalesced).
 * - Without a connected wallet, returns ONLY the public market half cleanly.
 * - With a proven wallet, merges personal items (open Phoenix perps risk/missing stop, pari actions,
 *   unread personal inbox notes, and saved/watched coin moves & tagged news) without caching private data globally.
 */

import { readMegafilter, readNewPools, readTrendingPools } from "../../coingecko/readers.server.ts";
import type { OnchainPool } from "../../coingecko/movers.ts";
import { readFuturesBrief } from "../../futures-brief/read.server.ts";
import type { GuardStore } from "../../guard/store.ts";
import { listInbox } from "../../monitoring/store.ts";
import { noteInLocale } from "../../monitoring/surface.ts";
import { CALLS_CLUSTER, readCalls } from "../../predictions/calls/record.server.ts";
import { callView } from "../../predictions/calls/view.ts";
import { pariList } from "../../predictions/pm-amm/bet/read.server.ts";
import { liquidationDistancePct } from "../watch/day-list-evaluate.ts";
import { readDozorCoinsBatch, readOwnerPerpsWithStops, readPhoenixMarginContext } from "../watch/dozor-runtime.server.ts";
import { readDozorRecord, normalizeWatchedMints } from "../watch/dozor-store.ts";
import { pariHasWinningPayout, parseRawAmount, significantCoinThresholdPct } from "../watch/dozor-evaluate.ts";
import {
  CHANGED_MAX,
  fallbackChangedHeadline,
  fmtCompactUsd,
  fmtShortAge,
  fmtSignedPct,
  rankChangedItems,
  terminalNoteHref,
  type ChangedItem,
  type ChangedRow,
  type ChangedTone,
} from "./collect.ts";
import { composeMarketHeadline } from "./headline.server.ts";

export const MARKET_CACHE_MS = 5 * 60_000;
export const MARKET_UNAVAILABLE_TTL_MS = 15_000;
export const MARKET_REFRESH_FLOOR_MS = 30_000;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PARI_CLOSING_HORIZON_SEC = 48 * 3600;

export type CheckBlockRow = Readonly<{
  id: string;
  name: string;
  keyFigure: string;
  secondaryFigure: string | null;
  why: string;
  tone: ChangedTone;
  href: string;
}>;

export type MarketCheckBlocks = Readonly<{
  perps: Readonly<{
    status: "candidates" | "stand_aside" | "unavailable";
    rows: readonly CheckBlockRow[];
  }>;
  coins: Readonly<{
    status: "ok" | "unavailable";
    coingeckoUsed: boolean;
    rows: readonly CheckBlockRow[];
  }>;
  predictions: Readonly<{
    status: "ok" | "unavailable";
    rows: readonly CheckBlockRow[];
  }>;
  computedAt: string;
}>;

type CachedMarket = Readonly<{
  atMs: number;
  allUnavailable: boolean;
  itemsByLocale: Readonly<{ en: readonly ChangedItem[]; uk: readonly ChangedItem[] }>;
  headlineByLocale: Readonly<{ en: string | null; uk: string | null }>;
  checkByLocale: Readonly<{ en: MarketCheckBlocks; uk: MarketCheckBlocks }>;
}>;

let marketCache: { atMs: number; ttlMs: number; promise: Promise<CachedMarket> } | null = null;

/** Test helper to clear the 5-minute shared market cache. */
export function resetChangedMarketCache(): void {
  marketCache = null;
}

function poolSymbol(pool: OnchainPool): string {
  const raw = pool.name?.split("/")[0]?.trim() ?? "";
  return raw.length > 0 && raw.length <= 20 ? raw : (pool.baseMint?.slice(0, 6) ?? "POOL");
}

function isValidSolanaMint(mint: string | null): mint is string {
  return typeof mint === "string" && BASE58.test(mint);
}

async function buildSharedMarket(store: GuardStore, nowMs: number): Promise<CachedMarket> {
  const nowIso = new Date(nowMs).toISOString();
  const nowSec = Math.floor(nowMs / 1000);

  const [briefRes, megafilterRes, trendingRes, newPoolsRes, callsRes, pariRes] = await Promise.all([
    readFuturesBrief({ sizeUsd: 10_000, riskUsd: 100 }).catch(() => null),
    readMegafilter({ sort: "h24_volume_usd_desc" }).catch(() => null),
    readTrendingPools().catch(() => null),
    readNewPools().catch(() => null),
    readCalls(store, CALLS_CLUSTER).catch(() => []),
    pariList(null).catch(() => null),
  ]);

  /* 1. Perps block (Phoenix brief candidates) */
  const perpsEn: CheckBlockRow[] = [];
  const perpsUk: CheckBlockRow[] = [];
  const itemsEn: ChangedItem[] = [];
  const itemsUk: ChangedItem[] = [];

  let perpsStatus: "candidates" | "stand_aside" | "unavailable" = "unavailable";
  if (briefRes?.ok) {
    const brief = briefRes.value;
    const marketBySym = new Map(brief.markets.map((m) => [m.symbol.trim().toUpperCase(), m]));
    if (brief.candidates.length > 0) {
      perpsStatus = "candidates";
      for (const [idx, cand] of brief.candidates.slice(0, 5).entries()) {
        const sym = cand.symbol.trim().toUpperCase();
        const metric = marketBySym.get(sym) ?? null;
        const href = `/futures/${encodeURIComponent(sym)}`;
        const dirEn = cand.plan.side === "long" ? "Long" : "Short";
        const dirUk = cand.plan.side === "long" ? "Лонг" : "Шорт";
        const movePct = metric?.move24h ? metric.move24h.value * 100 : null;
        const figEn = movePct !== null ? `${dirEn} · ${fmtSignedPct(movePct, "en")}` : `${dirEn} · R/R ${cand.plan.rewardRisk.toFixed(1)}`;
        const figUk = movePct !== null ? `${dirUk} · ${fmtSignedPct(movePct, "uk")}` : `${dirUk} · R/R ${cand.plan.rewardRisk.toFixed(1).replace(".", ",")}`;
        const volUsd = metric?.volume24hUsd?.value ?? null;
        const volEn = volUsd !== null ? `24h vol ${fmtCompactUsd(volUsd, "en")}` : null;
        const volUk = volUsd !== null ? `обсяг 24г ${fmtCompactUsd(volUsd, "uk")}` : null;
        const methodEn = cand.plan.method === "breakout" ? "Breakout" : cand.plan.method === "level_bounce" ? "Level test" : "Momentum";
        const methodUk = cand.plan.method === "breakout" ? "Пробій" : cand.plan.method === "level_bounce" ? "Тест рівня" : "Імпульс";
        const whyEn = volEn ? `${methodEn} · ${volEn}` : `${methodEn} on Phoenix`;
        const whyUk = volUk ? `${methodUk} · ${volUk}` : `${methodUk} на Phoenix`;
        const tone: ChangedTone = cand.plan.side === "long" ? "up" : "down";

        perpsEn.push({ id: `perp:${sym}`, name: `${sym}-PERP`, keyFigure: figEn, secondaryFigure: volEn, why: whyEn, tone, href });
        perpsUk.push({ id: `perp:${sym}`, name: `${sym}-PERP`, keyFigure: figUk, secondaryFigure: volUk, why: whyUk, tone, href });

        if (idx < 2) {
          itemsEn.push({
            id: `mkt:perp:${sym}`,
            scope: "market",
            kind: "perp_brief",
            weight: 185 - idx * 5,
            title: `${sym}-PERP`,
            detail: whyEn,
            figure: figEn,
            tone,
            href,
            at: nowIso,
          });
          itemsUk.push({
            id: `mkt:perp:${sym}`,
            scope: "market",
            kind: "perp_brief",
            weight: 185 - idx * 5,
            title: `${sym}-PERP`,
            detail: whyUk,
            figure: figUk,
            tone,
            href,
            at: nowIso,
          });
        }
      }
    } else {
      perpsStatus = "stand_aside";
    }
  }

  /* 2. Coins block (CoinGecko Solana active & fresh pools) */
  const rawPools: OnchainPool[] = [];
  const coingeckoUsed = Boolean(
    (megafilterRes?.ok && megafilterRes.value.length > 0) ||
      (trendingRes?.ok && trendingRes.value.length > 0) ||
      (newPoolsRes?.ok && newPoolsRes.value.length > 0),
  );
  if (megafilterRes?.ok) rawPools.push(...megafilterRes.value);
  if (trendingRes?.ok) rawPools.push(...trendingRes.value);
  if (newPoolsRes?.ok) rawPools.push(...newPoolsRes.value);

  const seenMints = new Set<string>();
  const pickedPools: OnchainPool[] = [];
  for (const pool of rawPools) {
    if (!isValidSolanaMint(pool.baseMint)) continue;
    if (seenMints.has(pool.baseMint)) continue;
    if ((pool.liquidityUsd ?? 0) < 5_000 && (pool.volumeUsd.h24 ?? 0) < 10_000) continue;
    seenMints.add(pool.baseMint);
    pickedPools.push(pool);
    if (pickedPools.length >= 6) break;
  }

  const coinsEn: CheckBlockRow[] = [];
  const coinsUk: CheckBlockRow[] = [];
  for (const [idx, pool] of pickedPools.entries()) {
    const sym = poolSymbol(pool);
    const mint = pool.baseMint!;
    const href = `/coin/${encodeURIComponent(mint)}`;
    const ch = pool.changePercent.h24;
    const tone: ChangedTone = ch === null ? "neutral" : ch > 0 ? "up" : ch < 0 ? "down" : "neutral";
    const keyEn = ch !== null ? fmtSignedPct(ch, "en") : fmtCompactUsd(pool.volumeUsd.h24, "en");
    const keyUk = ch !== null ? fmtSignedPct(ch, "uk") : fmtCompactUsd(pool.volumeUsd.h24, "uk");
    const liqEn = `Liq ${fmtCompactUsd(pool.liquidityUsd, "en")} · Vol ${fmtCompactUsd(pool.volumeUsd.h24, "en")}`;
    const liqUk = `Лікв. ${fmtCompactUsd(pool.liquidityUsd, "uk")} · Обсяг ${fmtCompactUsd(pool.volumeUsd.h24, "uk")}`;
    const ageEn = pool.createdAt ? `Age ${fmtShortAge(pool.createdAt, nowMs, "en")}` : null;
    const ageUk = pool.createdAt ? `Вік ${fmtShortAge(pool.createdAt, nowMs, "uk")}` : null;
    const whyEn = ageEn ? `${liqEn} · ${ageEn}` : liqEn;
    const whyUk = ageUk ? `${liqUk} · ${ageUk}` : liqUk;

    coinsEn.push({ id: `coin:${mint}`, name: sym, keyFigure: keyEn, secondaryFigure: ageEn, why: whyEn, tone, href });
    coinsUk.push({ id: `coin:${mint}`, name: sym, keyFigure: keyUk, secondaryFigure: ageUk, why: whyUk, tone, href });

    if (idx < 2) {
      itemsEn.push({
        id: `mkt:coin:${mint}`,
        scope: "market",
        kind: "market_mover",
        weight: 165 - idx * 5,
        title: sym,
        detail: whyEn,
        figure: keyEn,
        tone,
        href,
        at: nowIso,
      });
      itemsUk.push({
        id: `mkt:coin:${mint}`,
        scope: "market",
        kind: "market_mover",
        weight: 165 - idx * 5,
        title: sym,
        detail: whyUk,
        figure: keyUk,
        tone,
        href,
        at: nowIso,
      });
    }
  }

  /* 3. Predictions block (active Call of the day + pari markets closing soon) */
  const predsEn: CheckBlockRow[] = [];
  const predsUk: CheckBlockRow[] = [];

  const activeCall = callsRes.find((c) => !c.verdict || c.verdict.kind === "wait") ?? callsRes[0] ?? null;
  if (activeCall) {
    const view = callView(activeCall, null, nowSec);
    const chancePct = Math.round(view.chanceBps / 100);
    const href = `/predictions/calls/${view.n}`;
    const keyEn = `${chancePct}% Yes`;
    const keyUk = `${chancePct}% Так`;
    const whyEn = view.why.en || view.title.en;
    const whyUk = view.why.uk || view.title.uk;
    predsEn.push({ id: `call:${view.n}`, name: view.title.en, keyFigure: keyEn, secondaryFigure: `Call #${view.n}`, why: whyEn.slice(0, 120), tone: "neutral", href });
    predsUk.push({ id: `call:${view.n}`, name: view.title.uk, keyFigure: keyUk, secondaryFigure: `Виклик №${view.n}`, why: whyUk.slice(0, 120), tone: "neutral", href });

    itemsEn.push({
      id: `mkt:call:${view.n}`,
      scope: "market",
      kind: "call_today",
      weight: 175,
      title: `Call #${view.n} · ${view.asset}`,
      detail: view.title.en.slice(0, 90),
      figure: keyEn,
      tone: "neutral",
      href,
      at: nowIso,
    });
    itemsUk.push({
      id: `mkt:call:${view.n}`,
      scope: "market",
      kind: "call_today",
      weight: 175,
      title: `Виклик №${view.n} · ${view.asset}`,
      detail: view.title.uk.slice(0, 90),
      figure: keyUk,
      tone: "neutral",
      href,
      at: nowIso,
    });
  }

  if (pariRes?.ok) {
    const closing = pariRes.value.pari
      .filter((p) => (p.state === "collecting" || p.state === "live") && p.marketEnd > nowSec && p.marketEnd - nowSec <= PARI_CLOSING_HORIZON_SEC)
      .sort((a, b) => a.marketEnd - b.marketEnd)
      .slice(0, 4);

    for (const [idx, pari] of closing.entries()) {
      const href = `/predictions/pari/${encodeURIComponent(pari.vault)}`;
      const hrsLeft = Math.max(1, Math.round((pari.marketEnd - nowSec) / 3600));
      const oddsEn = pari.chanceBps !== null ? `${Math.round(pari.chanceBps / 100)}% Yes` : "Collecting";
      const oddsUk = pari.chanceBps !== null ? `${Math.round(pari.chanceBps / 100)}% Так` : "Збір ставок";
      const leftEn = `Closes in ${hrsLeft}h`;
      const leftUk = `Закриття за ${hrsLeft} год`;
      predsEn.push({ id: `pari:${pari.vault}`, name: pari.name, keyFigure: oddsEn, secondaryFigure: leftEn, why: leftEn, tone: "neutral", href });
      predsUk.push({ id: `pari:${pari.vault}`, name: pari.name, keyFigure: oddsUk, secondaryFigure: leftUk, why: leftUk, tone: "neutral", href });

      if (idx === 0) {
        itemsEn.push({
          id: `mkt:pari:${pari.vault}`,
          scope: "market",
          kind: "pari_closing",
          weight: 155,
          title: pari.name.slice(0, 64),
          detail: leftEn,
          figure: oddsEn,
          tone: "neutral",
          href,
          at: nowIso,
        });
        itemsUk.push({
          id: `mkt:pari:${pari.vault}`,
          scope: "market",
          kind: "pari_closing",
          weight: 155,
          title: pari.name.slice(0, 64),
          detail: leftUk,
          figure: oddsUk,
          tone: "neutral",
          href,
          at: nowIso,
        });
      }
    }
  }

  const rankedEn = rankChangedItems(itemsEn, CHANGED_MAX);
  const rankedUk = rankChangedItems(itemsUk, CHANGED_MAX);
  const [headlineEn, headlineUk] = await Promise.all([
    composeMarketHeadline(rankedEn, "en", { store }).catch(() => null),
    composeMarketHeadline(rankedUk, "uk", { store }).catch(() => null),
  ]);

  const allUnavailable = perpsStatus === "unavailable" && coinsEn.length === 0 && predsEn.length === 0;
  return {
    atMs: nowMs,
    allUnavailable,
    itemsByLocale: { en: itemsEn, uk: itemsUk },
    headlineByLocale: { en: headlineEn, uk: headlineUk },
    checkByLocale: {
      en: {
        perps: { status: perpsStatus, rows: perpsEn },
        coins: { status: coinsEn.length > 0 ? "ok" : "unavailable", coingeckoUsed, rows: coinsEn },
        predictions: { status: predsEn.length > 0 ? "ok" : "unavailable", rows: predsEn },
        computedAt: nowIso,
      },
      uk: {
        perps: { status: perpsStatus, rows: perpsUk },
        coins: { status: coinsUk.length > 0 ? "ok" : "unavailable", coingeckoUsed, rows: coinsUk },
        predictions: { status: predsUk.length > 0 ? "ok" : "unavailable", rows: predsUk },
        computedAt: nowIso,
      },
    },
  };
}

export async function getSharedChangedMarket(
  store: GuardStore,
  nowMs = Date.now(),
  refresh = false,
): Promise<CachedMarket> {
  if (marketCache) {
    const age = nowMs - marketCache.atMs;
    const effectiveTtl = refresh ? Math.min(marketCache.ttlMs, MARKET_REFRESH_FLOOR_MS) : marketCache.ttlMs;
    if (age < effectiveTtl) return marketCache.promise;
  }
  const promise = buildSharedMarket(store, nowMs);
  const entry = { atMs: nowMs, ttlMs: MARKET_CACHE_MS, promise };
  marketCache = entry;
  promise.then(
    (built) => {
      if (marketCache === entry && built.allUnavailable) {
        entry.ttlMs = MARKET_UNAVAILABLE_TTL_MS;
      }
    },
    () => {
      if (marketCache === entry) marketCache = null;
    },
  );
  return promise;
}

/** Personal items for a proven wallet (never cached globally). */
export async function collectPersonalChangedItems(
  store: GuardStore,
  owner: string,
  locale: "en" | "uk",
  sinceMs: number,
  savedMints: readonly string[],
  nowMs = Date.now(),
): Promise<readonly ChangedItem[]> {
  const nowIso = new Date(nowMs).toISOString();
  const [inbox, dozorRecord, pariMineRes, marginCtx] = await Promise.all([
    listInbox(store, owner).catch(() => []),
    readDozorRecord(store, owner).catch(() => null),
    pariList(owner, {}, null, true).catch(() => null),
    readPhoenixMarginContext().catch(() => null),
  ]);

  const items: ChangedItem[] = [];

  /* 1. Open Phoenix positions: urgent liquidation risk or missing stop-loss */
  if (marginCtx) {
    const positions = await readOwnerPerpsWithStops(owner, marginCtx).catch(() => null);
    if (positions) {
      for (const pos of positions.values()) {
        const href = `/futures/${encodeURIComponent(pos.symbol)}`;
        if (pos.liquidationUsd !== null) {
          const dist = liquidationDistancePct({
            symbol: pos.symbol,
            side: pos.side,
            markUsd: pos.markUsd,
            liquidationUsd: pos.liquidationUsd,
          });
          if (dist !== null && dist <= 10) {
            const pctStr = `${locale === "uk" ? dist.toFixed(1).replace(".", ",") : dist.toFixed(1)}%`;
            items.push({
              id: `own:liq:${pos.symbol}`,
              scope: "own",
              kind: "perp_liq",
              weight: dist <= 5 ? 450 : 410,
              title: `${pos.symbol}-PERP`,
              detail: locale === "uk" ? "Близько до ліквідації" : "Near liquidation",
              figure: pctStr,
              tone: "warn",
              href,
              at: nowIso,
            });
          }
        }
        if (!pos.hasStop) {
          items.push({
            id: `own:nostop:${pos.symbol}`,
            scope: "own",
            kind: "perp_no_stop",
            weight: 390,
            title: `${pos.symbol}-PERP`,
            detail: locale === "uk" ? "Відкрита позиція без стоп-лоса" : "Open position without stop-loss",
            figure: locale === "uk" ? "Без стопа" : "No stop",
            tone: "warn",
            href,
            at: nowIso,
          });
        }
      }
    }
  }

  /* 2. Actionable Pari / prediction bets (voided, winner claimable, or refundable — requires real stake) */
  if (pariMineRes?.ok) {
    for (const pari of pariMineRes.value.pari) {
      if (!pari.mine) continue;
      const yesAmt = parseRawAmount(pari.mine.yes) ?? 0n;
      const noAmt = parseRawAmount(pari.mine.no) ?? 0n;
      if (yesAmt === 0n && noAmt === 0n) continue;
      const isVoided = pari.state === "voided";
      const hasWinningClaim = pariHasWinningPayout(pari);
      const canRefund = pari.mine.can.includes("refund");
      if (!isVoided && !hasWinningClaim && !canRefund) continue;
      const href = `/predictions/pari/${encodeURIComponent(pari.vault)}`;
      const detail = isVoided
        ? locale === "uk" ? "Парі скасовано — частка доступна" : "Pari voided — stake share ready"
        : hasWinningClaim
          ? locale === "uk" ? "Можна забрати виплату" : "Payout ready to claim"
          : locale === "uk" ? "Можна повернути ставку 1:1" : "Stake refundable 1:1";
      const figure = isVoided
        ? locale === "uk" ? "Повернути" : "Refund"
        : hasWinningClaim
          ? locale === "uk" ? "Забрати" : "Claim"
          : locale === "uk" ? "Повернути" : "Refund";
      items.push({
        id: `own:pari:${pari.vault}`,
        scope: "own",
        kind: "pari_action",
        weight: 380,
        title: pari.name.slice(0, 64),
        detail,
        figure,
        tone: hasWinningClaim ? "up" : "neutral",
        href,
        at: nowIso,
      });
    }
  }

  /* 3. Unread personal inbox notes since `sinceMs` (orders, bots, alerts, tasks, Dozor) */
  const recentUnread = inbox
    .filter((note) => note.unread && Date.parse(note.createdAt) >= sinceMs)
    .slice(0, 4);
  for (const [idx, note] of recentUnread.entries()) {
    const localized = noteInLocale(note, locale);
    items.push({
      id: `own:inbox:${note.id}`,
      scope: "own",
      kind: "inbox_note",
      weight: 350 - idx * 5,
      title: localized.title.slice(0, 72),
      detail: localized.reason.slice(0, 110),
      figure: locale === "uk" ? "Нове" : "New",
      tone: "neutral",
      href: terminalNoteHref(note),
      at: note.createdAt,
    });
  }

  /* 4. Watched & saved coins: moves > max(5%, 2x usual) + fresh tagged news */
  const watchedMints = normalizeWatchedMints([
    ...(dozorRecord?.coins.watchedMints ?? []),
    ...savedMints,
  ]).slice(0, 20);
  if (watchedMints.length > 0) {
    const moveFloor = dozorRecord?.coins.movePct ?? 5;
    const usualMult = dozorRecord?.coins.usualMultiplier ?? 2;
    const coinMap = await readDozorCoinsBatch(store, watchedMints).catch(() => null);
    if (coinMap) {
      for (const coin of coinMap.values()) {
        const threshold = significantCoinThresholdPct(moveFloor, usualMult, coin.usualDailyPct);
        if (coin.change24hPct !== null && Number.isFinite(coin.change24hPct) && Math.abs(coin.change24hPct) >= threshold) {
          items.push({
            id: `coins:move:${coin.mint}`,
            scope: "coins",
            kind: "coin_move",
            weight: 260 + Math.min(30, Math.round(Math.abs(coin.change24hPct))),
            title: coin.symbol,
            detail: locale === "uk" ? `Рух понад поріг ${threshold}%` : `Moved past ${threshold}% threshold`,
            figure: fmtSignedPct(coin.change24hPct, locale),
            tone: coin.change24hPct >= 0 ? "up" : "down",
            href: `/coin/${encodeURIComponent(coin.mint)}`,
            at: nowIso,
          });
        }
        if (coin.latestNews && Date.parse(coin.latestNews.publishedAt) >= sinceMs) {
          items.push({
            id: `coins:news:${coin.mint}:${coin.latestNews.id}`,
            scope: "coins",
            kind: "coin_news",
            weight: 240,
            title: `${coin.symbol} · ${coin.latestNews.source}`,
            detail: coin.latestNews.title.slice(0, 100),
            figure: locale === "uk" ? "Новина" : "News",
            tone: "neutral",
            href: `/coin/${encodeURIComponent(coin.mint)}`,
            at: coin.latestNews.publishedAt,
          });
        }
      }
    }
  }

  return items;
}

export type ChangedApiPayload = Readonly<{
  owner: string | null;
  sinceMs: number;
  computedAt: string;
  headline: string;
  items: readonly ChangedRow[];
  check?: MarketCheckBlocks;
}>;

export async function readChangedResponse(input: Readonly<{
  store: GuardStore;
  owner: string | null;
  locale: "en" | "uk";
  sinceMs: number;
  includeCheck: boolean;
  savedMints: readonly string[];
  refresh?: boolean;
  nowMs?: number;
}>): Promise<ChangedApiPayload> {
  const nowMs = input.nowMs ?? Date.now();
  const [shared, personal] = await Promise.all([
    getSharedChangedMarket(input.store, nowMs, input.refresh === true),
    input.owner
      ? collectPersonalChangedItems(input.store, input.owner, input.locale, input.sinceMs, input.savedMints, nowMs)
      : Promise.resolve([] as readonly ChangedItem[]),
  ]);

  const combined = [...personal, ...shared.itemsByLocale[input.locale]];
  const items = rankChangedItems(combined, CHANGED_MAX);
  const hasPersonal = items.some((r) => r.scope === "own" || r.scope === "coins");
  const modelHeadline = !hasPersonal ? shared.headlineByLocale[input.locale] : null;
  const headline = modelHeadline ?? fallbackChangedHeadline(items, input.locale, Boolean(input.owner));

  return {
    owner: input.owner,
    sinceMs: input.sinceMs,
    computedAt: new Date(shared.atMs).toISOString(),
    headline,
    items,
    ...(input.includeCheck ? { check: shared.checkByLocale[input.locale] } : {}),
  };
}
