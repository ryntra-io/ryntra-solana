/**
 * Pure ranking, deterministic templates, and terminal deep-link normalization for «Що змінилося» (What Changed)
 * and the personal Bell «Мої» inbox.
 *
 * Priority order:
 *  1. `own` (weight 300–450): urgent liquidation risk, missing stop on open perp, claimable/refundable pari, unread personal inbox notes
 *  2. `coins` (weight 200–299): held or saved coins moving > max(5%, 2x usual) or fresh tagged news
 *  3. `market` (weight 100–199): Phoenix brief candidates, active Call of the day, CoinGecko top movers / active Solana pools
 *
 * At most `CHANGED_MAX = 5` rows. Every number and terminal link is filled deterministically by code;
 * a model never writes figures or links.
 */

import type { OnchainPool } from "../../coingecko/movers.ts";
import type { InboxRecord } from "../../monitoring/store.ts";
import { lookalikeOf } from "../../world/text-safety/lookalike.ts";

export const CHANGED_MAX = 5;
export const DEFAULT_SINCE_MS = 24 * 3_600_000;

export type ChangedScope = "own" | "coins" | "market";
export type ChangedTone = "up" | "down" | "warn" | "neutral";

export type ChangedItem = Readonly<{
  id: string;
  scope: ChangedScope;
  kind:
    | "perp_liq"
    | "perp_no_stop"
    | "pari_action"
    | "inbox_note"
    | "coin_move"
    | "coin_news"
    | "perp_brief"
    | "market_mover"
    | "call_today"
    | "pari_closing";
  weight: number;
  title: string;
  detail: string;
  figure: string;
  tone: ChangedTone;
  href: string;
  at: string;
}>;

export type ChangedRow = Omit<ChangedItem, "weight">;

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Maps any personal inbox note href to a live terminal destination so neither «Що змінилося» nor Bell «Мої»
 * ever navigates into the closed legacy `/app/**` interface.
 */
export function terminalNoteHref(note: Pick<InboxRecord, "href" | "subject" | "triggerId">): string {
  const raw = typeof note.href === "string" ? note.href.trim() : "";
  if (raw.startsWith("/") && !raw.startsWith("//") && !/^\/app(?:[/?#]|$)/.test(raw)) {
    return raw;
  }
  const kind = note.subject?.kind;
  const id = note.subject?.id ?? "";
  if (kind === "assistant-task" || kind === "token-watch") {
    return "/agent?ai=watch";
  }
  if (kind === "assistant-brief") {
    return "/futures/today";
  }
  if (kind === "wallet-watch") {
    return BASE58_MINT.test(id) ? `/wallet/${encodeURIComponent(id)}` : "/watch";
  }
  if (kind === "launch-creator") {
    return "/launch?tab=mine";
  }
  if (kind === "limit-order") {
    return "/portfolio#positions";
  }
  if (kind === "autoinvest-rule" || kind === "autoinvest-budget") {
    return "/bots/recurring";
  }
  if (kind === "issuer-event" || kind === "position") {
    return BASE58_MINT.test(id) ? `/coin/${encodeURIComponent(id)}` : "/portfolio";
  }
  if (kind === "prediction-plan") {
    return "/predictions/mine";
  }
  return "/agent?ai=watch";
}

/**
 * Ranks candidate items by priority weight (own > coins > market), then recency, deduplicating by `id`
 * and returning at most `limit` rows (default 5).
 */
export function rankChangedItems(items: readonly ChangedItem[], limit = CHANGED_MAX): ChangedRow[] {
  const byId = new Map<string, ChangedItem>();
  for (const item of items) {
    const prev = byId.get(item.id);
    if (!prev || item.weight > prev.weight || (item.weight === prev.weight && item.at > prev.at)) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return b.at.localeCompare(a.at);
    })
    .slice(0, Math.max(1, limit))
    .map(({ weight: _weight, ...row }) => row);
}

/** Deterministic fallback headline over ranked items (never calls a model, zero invented figures). */
export function fallbackChangedHeadline(rows: readonly ChangedRow[], locale: "en" | "uk", hasWallet: boolean): string {
  if (rows.length === 0) {
    return locale === "uk"
      ? "Помітних зрушень за цей час не зафіксовано."
      : "No notable moves recorded since your last visit.";
  }
  const ownCount = rows.filter((r) => r.scope === "own").length;
  const coinCount = rows.filter((r) => r.scope === "coins").length;
  if (ownCount > 0) {
    return locale === "uk"
      ? `${ownCount} події по твоїх позиціях та сповіщеннях, решта — головне по ринку.`
      : `${ownCount} updates across your positions and alerts, plus key market moves.`;
  }
  if (coinCount > 0) {
    return locale === "uk"
      ? `Є помітні рухи в обраних монетах та оновлення по ринку.`
      : `Notable moves in your watched coins alongside today's market picture.`;
  }
  if (!hasWallet) {
    return locale === "uk"
      ? `Головні зрушення по перпах, монетах Solana та прогнозах.`
      : `Key updates across perps, Solana coins, and predictions.`;
  }
  return locale === "uk"
    ? `У твоїх позиціях спокійно; ось головне на ринку зараз.`
    : `Your positions are quiet; here is what moved on the market.`;
}

export function fmtCompactUsd(value: number | null, locale: "en" | "uk"): string {
  if (value === null || !Number.isFinite(value) || value < 0) return "—";
  const fmt = (n: number, suffix: string) => {
    const raw = n >= 100 ? n.toFixed(0) : n.toFixed(1);
    return `$${locale === "uk" ? raw.replace(".", ",") : raw}${suffix}`;
  };
  if (value >= 1e9) return fmt(value / 1e9, "B");
  if (value >= 1e6) return fmt(value / 1e6, "M");
  if (value >= 1e3) return fmt(value / 1e3, "K");
  const raw = value.toFixed(2);
  return `$${locale === "uk" ? raw.replace(".", ",") : raw}`;
}

export function fmtSignedPct(value: number | null, locale: "en" | "uk"): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value).toFixed(1);
  const numStr = locale === "uk" ? abs.replace(".", ",") : abs;
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${numStr}%`;
}

export function fmtShortAge(createdAtMs: number | null, nowMs: number, locale: "en" | "uk"): string {
  if (createdAtMs === null || !Number.isFinite(createdAtMs) || createdAtMs > nowMs) return "—";
  const mins = Math.max(1, Math.floor((nowMs - createdAtMs) / 60_000));
  if (mins < 60) return locale === "uk" ? `${mins} хв` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return locale === "uk" ? `${hrs} год` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  return locale === "uk" ? `${days} д` : `${days}d`;
}

/** At most this many CoinGecko pools stand in the «Coins» block; the first two of them are the strip's market movers. */
export const MOVER_POOLS_MAX = 6;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** The least a pool holds, in dollars, for Ryntra to light its coin up. */
export const MOVER_MIN_LIQUIDITY_USD = 5_000;

/** A pool's coin as the strip names it: the base side of the pool's name, else the mint's first letters. */
export function moverSymbol(pool: Pick<OnchainPool, "name" | "baseMint">): string {
  const raw = pool.name?.split("/")[0]?.trim() ?? "";
  return raw.length > 0 && raw.length <= 20 ? raw : (pool.baseMint?.slice(0, 6) ?? "POOL");
}

/**
 * The pools «What changed» and «Check the market» light up, in the order given: a real mint, one pool per coin, money
 * in the pool, and never a coin whose ticker passes for a known coin it is not («ՍЅᎠТ» of Armenian, Cyrillic and
 * Cherokee letters on another mint reads as USDT). Volume alone does not count: a pool holding $5.71 showed «$32.2M
 * volume» and «+1671561%» on ryntra.io — turnover a pool that small cannot carry. This is only what Ryntra itself puts
 * forward: the coin's page by its mint stays open.
 */

export function pickMoverPools(pools: readonly OnchainPool[], max = MOVER_POOLS_MAX): OnchainPool[] {
  const seen = new Set<string>();
  const picked: OnchainPool[] = [];
  for (const pool of pools) {
    const mint = pool.baseMint;
    if (typeof mint !== "string" || !MINT.test(mint)) continue;
    if (seen.has(mint)) continue;
    if (!((pool.liquidityUsd ?? 0) >= MOVER_MIN_LIQUIDITY_USD)) continue;
    if (lookalikeOf(moverSymbol(pool), mint) !== null) continue;
    seen.add(mint);
    picked.push(pool);
    if (picked.length >= max) break;
  }
  return picked;
}
