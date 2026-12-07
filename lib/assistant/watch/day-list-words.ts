/**
 * Bilingual deterministic copy and note helpers for futures day-list alerts.
 * Factual numbers only — never gives buy/sell advice or promises outcomes.
 * Every alert links directly to `/futures/<SYMBOL>` in the terminal.
 */

import { createHash } from "node:crypto";

import type { InboxRecord } from "../../monitoring/store.ts";
import type { DayListSignal } from "./day-list-evaluate.ts";
import { usd, usdShort, type WatchLocale } from "./rules.ts";

export const DAY_LIST_TRIGGER = "day-list-watch:" as const;

export function isDayListWatchNote(note: Readonly<{ triggerId: string }>): boolean {
  return typeof note.triggerId === "string" && note.triggerId.startsWith(DAY_LIST_TRIGGER);
}

/** Urgent liquidation alerts (<= 5% to liquidation) bypass quiet hours. */
export function isUrgentDayListNote(note: Readonly<{ triggerId: string }>): boolean {
  if (!isDayListWatchNote(note)) return false;
  return /:near_liquidation:(?:2|5):/.test(note.triggerId);
}

export function dayListFuturesHref(symbol: string): string {
  return `/futures/${encodeURIComponent(symbol.trim().toUpperCase())}`;
}

export function dayListCta(symbol: string, locale: WatchLocale): string {
  const sym = symbol.trim().toUpperCase();
  return locale === "uk" ? `Відкрити ${sym}` : `Open ${sym}`;
}

function fmtPct(value: number, locale: WatchLocale, signed = false): string {
  const sign = signed ? (value > 0 ? "+" : value < 0 ? "−" : "") : "";
  const body = Math.abs(value).toLocaleString(locale === "uk" ? "uk-UA" : "en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2,
  });
  return locale === "uk" ? `${sign}${body} %` : `${sign}${body}%`;
}

function fmtRatio(value: number, locale: WatchLocale): string {
  return `×${value.toLocaleString(locale === "uk" ? "uk-UA" : "en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}

function ukTouches(count: number): string {
  const n = Math.abs(Math.trunc(count));
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${n} дотиків`;
  if (mod10 === 1) return `${n} дотик`;
  if (mod10 >= 2 && mod10 <= 4) return `${n} дотики`;
  return `${n} дотиків`;
}

export function dayListSignalWords(signal: DayListSignal, locale: WatchLocale): Readonly<{ title: string; reason: string }> {
  const uk = locale === "uk";
  const sym = signal.symbol;
  const f = signal.facts;

  switch (signal.kind) {
    case "near_level": {
      const priceUsd = Number(f.priceUsd ?? 0);
      const levelUsd = Number(f.levelUsd ?? 0);
      const dist = Number(f.distancePct ?? 0);
      const touches = Number(f.touches ?? 0);
      const role = f.role === "support" ? (uk ? "підтримки" : "support") : uk ? "опору" : "resistance";
      const touchesText =
        touches >= 2
          ? uk
            ? ` · ${ukTouches(touches)}`
            : ` · ${touches} touches`
          : "";
      return uk
        ? {
            title: `${sym} біля рівня ${usd(levelUsd, locale)}`,
            reason: `Ціна ${usd(priceUsd, locale)} підійшла до рівня ${role} ${usd(levelUsd, locale)} (${fmtPct(dist, locale)})${touchesText}.`,
          }
        : {
            title: `${sym} near ${usd(levelUsd, locale)} level`,
            reason: `Price ${usd(priceUsd, locale)} approached ${role} at ${usd(levelUsd, locale)} (${fmtPct(dist, locale)} away)${touchesText}.`,
          };
    }
    case "volume_spike": {
      const ratio = Number(f.volumeRatio ?? 0);
      const vol = Number(f.volume1hUsd ?? 0);
      const usual = typeof f.usualHourUsd === "number" && f.usualHourUsd > 0 ? f.usualHourUsd : null;
      const usualText = usual
        ? uk
          ? ` проти звичних ${usdShort(usual, locale)}`
          : ` vs usual ${usdShort(usual, locale)}`
        : "";
      return uk
        ? {
            title: `${sym} · сплеск обсягу ${fmtRatio(ratio, locale)}`,
            reason: `За останню годину пройшло ${usdShort(vol, locale)} — ${fmtRatio(ratio, locale)} від звичної години${usualText}.`,
          }
        : {
            title: `${sym} · volume spike ${fmtRatio(ratio, locale)}`,
            reason: `Last closed hour traded ${usdShort(vol, locale)} — ${fmtRatio(ratio, locale)} its usual hour${usualText}.`,
          };
    }
    case "funding_flip": {
      const rate = Number(f.fundingAnnualPct ?? 0);
      const nowPositive = f.nextDirection === "positive" || Number(f.nextSign ?? 0) > 0 || (f.nextDirection === undefined && f.nextSign === undefined && rate > 0);
      const whoPays = nowPositive
        ? uk
          ? "лонги платять шортам"
          : "longs now pay shorts"
        : uk
          ? "шорти платять лонгам"
          : "shorts now pay longs";
      return uk
        ? {
            title: `${sym} · фандинг змінив знак`,
            reason: `Ставка фандингу перейшла на ${fmtPct(rate, locale, true)} річних (${whoPays}).`,
          }
        : {
            title: `${sym} · funding flipped sign`,
            reason: `Annualised funding flipped to ${fmtPct(rate, locale, true)} (${whoPays}).`,
          };
    }
    case "near_liquidation": {
      const dist = Number(f.distancePct ?? 0);
      const mark = Number(f.markUsd ?? 0);
      const liq = Number(f.liquidationUsd ?? 0);
      const side = f.side === "short" ? (uk ? "шорт" : "short") : uk ? "лонг" : "long";
      return uk
        ? {
            title: `До ліквідації ${sym} ${fmtPct(dist, locale)}`,
            reason: `Позиція ${side} на ${sym}: марк ${usd(mark, locale)}, орієнтовна ліквідація ${usd(liq, locale)} (відстань ${fmtPct(dist, locale)}).`,
          }
        : {
            title: `${sym} ${fmtPct(dist, locale)} from liquidation`,
            reason: `${side.charAt(0).toUpperCase()}${side.slice(1)} position on ${sym}: mark ${usd(mark, locale)}, est. liquidation ${usd(liq, locale)} (${fmtPct(dist, locale)} away).`,
          };
    }
  }
}

function hash24(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 24);
}

/** Deterministic inbox note ID for a day-list watch signal (used for idempotency checks before LLM calls). */
export function dayListInboxId(identity: string): string {
  return `inb_${hash24(identity)}`;
}

/** Builds a bilingual InboxRecord for a day-list signal, appending an optional validated `watch_explain` sentence. */
export function buildDayListInboxNote(args: Readonly<{
  owner: string;
  signal: DayListSignal;
  locale: WatchLocale;
  nowMs: number;
  explanation?: Readonly<{ en: string | null; uk: string | null }>;
}>): InboxRecord {
  const { owner, signal, locale, nowMs, explanation } = args;
  const baseEn = dayListSignalWords(signal, "en");
  const baseUk = dayListSignalWords(signal, "uk");
  const en = {
    title: baseEn.title,
    reason: explanation?.en ? `${baseEn.reason} ${explanation.en}` : baseEn.reason,
  };
  const uk = {
    title: baseUk.title,
    reason: explanation?.uk ? `${baseUk.reason} ${explanation.uk}` : baseUk.reason,
  };
  const own = locale === "uk" ? uk : en;
  const id = dayListInboxId(signal.identity);
  return {
    id,
    owner,
    monitorId: `mon_${hash24(`${DAY_LIST_TRIGGER}${owner}`)}`,
    triggerId: signal.identity,
    title: own.title,
    reason: own.reason,
    context: signal.symbol,
    href: dayListFuturesHref(signal.symbol),
    cta: dayListCta(signal.symbol, locale),
    paper: false,
    unread: true,
    createdAt: new Date(nowMs).toISOString(),
    locale,
    text: { en, uk },
  };
}
