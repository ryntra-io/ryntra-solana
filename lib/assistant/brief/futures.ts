/**
 * Pure bridge from the shared Phoenix futures brief (`lib/futures-brief/types.ts`) and a trader's day list
 * (`lib/assistant/watch/day-list-store.ts`) into `BriefLine` entries for the scheduled brief (`lib/assistant/brief/**`).
 *
 * Every figure comes directly from Phoenix's own `MarketMetrics`; every coin line carries `/futures/<SYMBOL>` so
 * Telegram buttons and inbox links open that exact market in the terminal.
 */

import type { Brief, Candidate, MarketMetrics } from "../../futures-brief/types.ts";
import { pctText } from "../../agent/provenance.ts";
import { usd } from "../watch/rules.ts";
import { dayListFuturesHref } from "../watch/day-list-words.ts";
import type { BriefLine } from "./lines.ts";

export type FuturesBriefSnapshot = Pick<Brief, "computedAt" | "markets" | "candidates" | "verdict" | "coverage">;

export const FUTURES_TODAY_HREF = "/futures/today";

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function fundingPart(market: MarketMetrics, locale: "en" | "uk"): string {
  const rate = market.fundingNowAnnualPercent ?? market.fundingAnnualPercent;
  if (!rate || !Number.isFinite(rate.value)) return "";
  const formatted = pctText(rate.value, locale, 1);
  return locale === "uk" ? `, фандинг ${formatted} річних` : `, funding ${formatted}/yr`;
}

/**
 * The plan of the day for a market, as the brief counted it: the entry zone, the stop and the target — the same numbers
 * «Today» and the agent trading from the plan stand on. Empty without a plan.
 */
function planPart(plan: Candidate["plan"] | null, locale: "en" | "uk"): string {
  if (!plan || !plan.entry || ![plan.entry.low, plan.entry.high, plan.stop, plan.target].every((value) => typeof value === "number" && Number.isFinite(value) && value > 0)) return "";
  const zone = plan.entry.low === plan.entry.high ? usd(plan.entry.low, locale) : `${usd(plan.entry.low, locale)}–${usd(plan.entry.high, locale)}`;
  return locale === "uk"
    ? `; план: вхід ${zone}, стоп ${usd(plan.stop, locale)}, ціль ${usd(plan.target, locale)}`
    : `; plan: entry ${zone}, stop ${usd(plan.stop, locale)}, target ${usd(plan.target, locale)}`;
}

function marketLine(symbol: string, market: MarketMetrics, tag: "day" | "candidate", side: Candidate["plan"]["side"] | null, plan: Candidate["plan"] | null = null): BriefLine | null {
  if (!market.price || !(market.price.value > 0)) return null;
  const price = market.price.value;
  const hasMove = market.move24h !== null && Number.isFinite(market.move24h.value);
  const movePct = hasMove ? round1(market.move24h!.value * 100) : null;
  const moveEn = movePct !== null ? `${pctText(movePct, "en", 1)} 24h` : "24h move unavailable";
  const moveUk = movePct !== null ? `${pctText(movePct, "uk", 1)} за 24 год` : "рух за 24 год недоступний";
  const prefixUk =
    tag === "day"
      ? `${symbol} (список дня): `
      : side === "short"
        ? `${symbol} (шорт-ідея): `
        : side === "long"
          ? `${symbol} (лонг-ідея): `
          : `${symbol}: `;
  const prefixEn =
    tag === "day"
      ? `${symbol} (day list): `
      : side === "short"
        ? `${symbol} (short idea): `
        : side === "long"
          ? `${symbol} (long idea): `
          : `${symbol}: `;
  const observedAt = new Date(market.price.at).toISOString();
  const fRate = market.fundingNowAnnualPercent?.value ?? market.fundingAnnualPercent?.value ?? null;
  const pctFigures: number[] = [];
  if (movePct !== null) pctFigures.push(movePct);
  if (fRate !== null && Number.isFinite(fRate)) pctFigures.push(round1(fRate));
  return {
    id: `futures:${tag}:${symbol}`,
    kind: "token",
    mark: "fact",
    en: `${prefixEn}${usd(price, "en")} (${moveEn}${fundingPart(market, "en")})${planPart(plan, "en")}`,
    uk: `${prefixUk}${usd(price, "uk")} (${moveUk}${fundingPart(market, "uk")})${planPart(plan, "uk")}`,
    source: "Phoenix",
    observedAt,
    href: dayListFuturesHref(symbol),
    figures: {
      pct: pctFigures,
      usd: [price, ...(planPart(plan, "en") ? [plan!.entry.low, plan!.entry.high, plan!.stop, plan!.target] : [])],
      moves: movePct !== null ? [{ symbol, pct: movePct }] : [],
    },
  };
}

/**
 * Builds up to 5 factual `BriefLine` entries for a scheduled brief:
 * - First, every coin on the trader's active day list (up to 3);
 * - Then, top Phoenix candidates of the day (up to 3 total) — or an honest "better not to trade today" line ONLY
 *   when Phoenix had sufficient coverage and the engine explicitly returned `STAND_ASIDE` (never on `NOT_ENOUGH_READ`).
 */
export function futuresBriefPersonalLines(args: Readonly<{
  futures: FuturesBriefSnapshot;
  dayListSymbols: readonly string[];
  maxLines?: number;
}>): BriefLine[] {
  const { futures, dayListSymbols } = args;
  const maxLines = args.maxLines ?? 5;
  const bySymbol = new Map<string, MarketMetrics>();
  for (const m of futures.markets) {
    bySymbol.set(m.symbol.trim().toUpperCase(), m);
  }
  const candSide = new Map<string, Candidate["plan"]["side"]>();
  const candPlan = new Map<string, Candidate["plan"]>();
  for (const c of futures.candidates) {
    candSide.set(c.symbol.trim().toUpperCase(), c.plan.side);
    candPlan.set(c.symbol.trim().toUpperCase(), c.plan);
  }

  const lines: BriefLine[] = [];
  const included = new Set<string>();

  for (const raw of dayListSymbols) {
    if (lines.length >= maxLines) break;
    const sym = raw.trim().toUpperCase();
    if (!sym || included.has(sym)) continue;
    const m = bySymbol.get(sym);
    if (!m) continue;
    const line = marketLine(sym, m, "day", candSide.get(sym) ?? null, candPlan.get(sym) ?? null);
    if (line) {
      lines.push(line);
      included.add(sym);
    }
  }

  let addedCandidates = 0;
  for (const candidate of futures.candidates) {
    if (lines.length >= maxLines || addedCandidates >= 3) break;
    const sym = candidate.symbol.trim().toUpperCase();
    if (included.has(sym)) continue;
    const m = bySymbol.get(sym);
    if (!m) continue;
    const line = marketLine(sym, m, "candidate", candidate.plan.side, candidate.plan);
    if (line) {
      lines.push(line);
      included.add(sym);
      addedCandidates += 1;
    }
  }

  if (
    futures.candidates.length === 0 &&
    futures.verdict?.code === "STAND_ASIDE" &&
    futures.coverage.enough &&
    futures.markets.length > 0 &&
    lines.length < maxLines
  ) {
    const count = futures.markets.length;
    lines.push({
      id: "futures:stand",
      kind: "plan",
      mark: "fact",
      en: `Phoenix futures: better not to trade today — 0 of ${count} markets met the plan rules`,
      uk: `Ф'ючерси Phoenix: сьогодні краще не торгувати — 0 із ${count} ринків дали план`,
      source: "Phoenix",
      observedAt: new Date(futures.computedAt).toISOString(),
      href: FUTURES_TODAY_HREF,
      figures: { pct: [], usd: [], moves: [] },
    });
  }

  return lines;
}

const RESERVED_FUTURES_SLUGS = new Set(["TODAY", "SCREENER", "JOURNAL"]);

/** Extracts up to 3 distinct terminal coin links (`/futures/<SYMBOL>`) from a brief's day-list/candidate coin lines. */
export function futuresCoinLinksOf(lines: readonly BriefLine[]): readonly Readonly<{ symbol: string; href: string }>[] {
  const seen = new Set<string>();
  const out: Array<Readonly<{ symbol: string; href: string }>> = [];
  for (const line of lines) {
    if (!line.id.startsWith("futures:day:") && !line.id.startsWith("futures:candidate:")) continue;
    if (!line.href || line.href === FUTURES_TODAY_HREF) continue;
    const match = /^\/futures\/([A-Za-z0-9]{1,20})$/.exec(line.href);
    if (!match) continue;
    const symbol = match[1]!.toUpperCase();
    if (RESERVED_FUTURES_SLUGS.has(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push({ symbol, href: `/futures/${symbol}` });
    if (out.length >= 3) break;
  }
  return out;
}

export function briefHasFuturesLines(lines: readonly BriefLine[]): boolean {
  return lines.some((line) => typeof line.href === "string" && line.href.startsWith("/futures/"));
}
