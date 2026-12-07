/**
 * Bilingual wording and note identity helpers for Dozor notifications.
 * Strictly factual — states observed numbers, states, and links to live terminal screens.
 * Never gives trading advice, commands, or price predictions.
 */

import { createHash } from "node:crypto";
import type { InboxRecord } from "../../monitoring/store.ts";

export const DOZOR_TRIGGER_PREFIX = "dozor:";
export const DOZOR_URGENT_PREFIX = "dozor:urgent:";

export function isDozorNote(row: Pick<InboxRecord, "triggerId">): boolean {
  return typeof row.triggerId === "string" && row.triggerId.startsWith(DOZOR_TRIGGER_PREFIX);
}

/** Urgent liquidation proximity alerts (<= 5%) bypass quiet hours. */
export function isUrgentDozorNote(row: Pick<InboxRecord, "triggerId">): boolean {
  return typeof row.triggerId === "string" && row.triggerId.startsWith(DOZOR_URGENT_PREFIX);
}

export function dozorInboxId(owner: string, triggerId: string): string {
  return `inb_${createHash("sha256").update(`dozor:${owner}:${triggerId}`).digest("hex").slice(0, 24)}`;
}

export function dozorMonitorId(owner: string, scope: string): string {
  return `mon_${createHash("sha256").update(`dozor-mon:${owner}:${scope}`).digest("hex").slice(0, 24)}`;
}

function fmtUsd(value: number, locale: "en" | "uk"): string {
  const digits = value >= 1000 ? 2 : value >= 1 ? 2 : value >= 0.01 ? 4 : 6;
  const raw = value.toFixed(digits);
  return `$${locale === "uk" ? raw.replace(".", ",") : raw}`;
}

function fmtPct(value: number, locale: "en" | "uk", signed = false): string {
  const abs = Math.abs(value).toFixed(1);
  const numStr = locale === "uk" ? abs.replace(".", ",") : abs;
  const sign = signed ? (value > 0 ? "+" : value < 0 ? "−" : "") : "";
  return `${sign}${numStr}%`;
}

export type DozorTextPair = Readonly<{
  en: Readonly<{ title: string; reason: string }>;
  uk: Readonly<{ title: string; reason: string }>;
}>;

export function dozorPerpLiqWords(input: Readonly<{
  symbol: string;
  side: "long" | "short";
  distancePct: number;
  markUsd: number;
  liquidationUsd: number;
  tierPct: number;
}>): DozorTextPair {
  const sideEn = input.side === "long" ? "long" : "short";
  const sideUk = input.side === "long" ? "лонг" : "шорт";
  return {
    en: {
      title: `${input.symbol}-PERP · ${fmtPct(input.distancePct, "en")} to liquidation`,
      reason: `Your ${sideEn} is within ${fmtPct(input.tierPct, "en")} of liquidation: mark ${fmtUsd(input.markUsd, "en")}, est. liquidation ${fmtUsd(input.liquidationUsd, "en")}.`,
    },
    uk: {
      title: `${input.symbol}-PERP · ${fmtPct(input.distancePct, "uk")} до ліквідації`,
      reason: `Твій ${sideUk} ближче за ${fmtPct(input.tierPct, "uk")} до ліквідації: ціна ${fmtUsd(input.markUsd, "uk")}, ліквідація ~${fmtUsd(input.liquidationUsd, "uk")}.`,
    },
  };
}

export function dozorPerpNoStopWords(input: Readonly<{
  symbol: string;
  side: "long" | "short";
  markUsd: number;
  minutesOpen: number;
}>): DozorTextPair {
  const sideEn = input.side === "long" ? "long" : "short";
  const sideUk = input.side === "long" ? "лонг" : "шорт";
  const mins = Math.max(1, Math.round(input.minutesOpen));
  return {
    en: {
      title: `${input.symbol}-PERP · open without stop-loss`,
      reason: `Your ${sideEn} has no stop order on Phoenix for ${mins} min (mark ${fmtUsd(input.markUsd, "en")}).`,
    },
    uk: {
      title: `${input.symbol}-PERP · позиція без стоп-лоса`,
      reason: `Твій ${sideUk} без стоп-ордера на Phoenix уже ${mins} хв (ціна ${fmtUsd(input.markUsd, "uk")}).`,
    },
  };
}

export function dozorPerpFundingWords(input: Readonly<{
  symbol: string;
  side: "long" | "short";
  annualPct: number;
}>): DozorTextPair {
  const sideEn = input.side === "long" ? "long" : "short";
  const sideUk = input.side === "long" ? "лонг" : "шорт";
  const signEn = input.annualPct > 0 ? "positive (longs pay shorts)" : "negative (shorts pay longs)";
  const signUk = input.annualPct > 0 ? "плюсовий (лонги платять шортам)" : "мінусовий (шорти платять лонгам)";
  const rateEn = `${input.annualPct > 0 ? "+" : "−"}${Math.abs(input.annualPct).toFixed(1)}%/yr`;
  const rateUk = `${input.annualPct > 0 ? "+" : "−"}${Math.abs(input.annualPct).toFixed(1).replace(".", ",")}%/рік`;
  return {
    en: {
      title: `${input.symbol}-PERP · funding flipped`,
      reason: `Funding on your ${sideEn} turned ${signEn}: ${rateEn}.`,
    },
    uk: {
      title: `${input.symbol}-PERP · фандінг змінив знак`,
      reason: `Фандінг на твоєму ${sideUk} став ${signUk}: ${rateUk}.`,
    },
  };
}

export function dozorPariWords(input: Readonly<{
  kind: "live" | "resolved" | "claimable" | "refund" | "voided";
  name: string;
  winning: "yes" | "no" | null;
}>): DozorTextPair {
  const label = input.name.slice(0, 90);
  if (input.kind === "live") {
    return {
      en: { title: `Pari live · ${label}`, reason: "Collection finished and the market is now trading." },
      uk: { title: `Парі почалось · ${label}`, reason: "Збір завершено, ринок уже торгується." },
    };
  }
  if (input.kind === "resolved") {
    const winEn = input.winning === "yes" ? "Yes" : input.winning === "no" ? "No" : "recorded";
    const winUk = input.winning === "yes" ? "Так" : input.winning === "no" ? "Ні" : "зафіксовано";
    return {
      en: { title: `Pari resolved · ${winEn}`, reason: `Outcome is set for «${label}».` },
      uk: { title: `Підсумок парі · ${winUk}`, reason: `Визначено результат для «${label}».` },
    };
  }
  if (input.kind === "claimable") {
    return {
      en: { title: `Claim ready · ${label}`, reason: "Your payout is ready to claim on the pari page." },
      uk: { title: `Можна забрати виплату · ${label}`, reason: "Виплата готова до отримання на сторінці парі." },
    };
  }
  if (input.kind === "refund") {
    return {
      en: { title: `Refund open · ${label}`, reason: "This pari did not launch; your stake can be returned 1:1." },
      uk: { title: `Повернення відкрито · ${label}`, reason: "Парі не запустилось; ставку можна повернути 1:1." },
    };
  }
  return {
    en: { title: `Pari voided · ${label}`, reason: "No result arrived in time; claim your stake share on the pari page." },
    uk: { title: `Парі скасовано · ${label}`, reason: "Результат не надійшов вчасно; частку ставки можна забрати на сторінці парі." },
  };
}

export function dozorCoinMoveWords(input: Readonly<{
  symbol: string;
  change24hPct: number;
  priceUsd: number;
  thresholdPct: number;
}>): DozorTextPair {
  const dirEn = input.change24hPct >= 0 ? "up" : "down";
  const dirUk = input.change24hPct >= 0 ? "зріс" : "впав";
  return {
    en: {
      title: `${input.symbol} · ${fmtPct(input.change24hPct, "en", true)} in 24h`,
      reason: `${input.symbol} moved ${dirEn} beyond your ${fmtPct(input.thresholdPct, "en")} watch threshold (now ${fmtUsd(input.priceUsd, "en")}).`,
    },
    uk: {
      title: `${input.symbol} · ${fmtPct(input.change24hPct, "uk", true)} за 24 год`,
      reason: `${input.symbol} ${dirUk} понад поріг нагляду ${fmtPct(input.thresholdPct, "uk")} (зараз ${fmtUsd(input.priceUsd, "uk")}).`,
    },
  };
}

export function dozorCoinNewsWords(input: Readonly<{
  symbol: string;
  headline: string;
  source: string;
}>): DozorTextPair {
  const short = input.headline.slice(0, 140);
  return {
    en: {
      title: `${input.symbol} · news (${input.source})`,
      reason: short,
    },
    uk: {
      title: `${input.symbol} · новина (${input.source})`,
      reason: short,
    },
  };
}

export function dozorCta(locale: "en" | "uk", kind: "perp" | "pari" | "coin"): string {
  if (kind === "perp") return locale === "uk" ? "Відкрити перп" : "Open perp";
  if (kind === "pari") return locale === "uk" ? "Відкрити парі" : "Open pari";
  return locale === "uk" ? "Відкрити монету" : "Open coin";
}
