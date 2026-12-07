/**
 * Bilingual inbox/outbox note helper for funding bot exit rule triggers.
 */

import type { FundingExitTrigger, FundingPositionRecord } from "./model.ts";

export const FUNDING_BOT_TRIGGER_PREFIX = "funding-bot:" as const;

export function isFundingBotNote(note: Readonly<{ triggerId: string }>): boolean {
  return typeof note.triggerId === "string" && note.triggerId.startsWith(FUNDING_BOT_TRIGGER_PREFIX);
}

export function isUrgentFundingBotNote(note: Readonly<{ triggerId: string }>): boolean {
  if (!isFundingBotNote(note)) return false;
  return note.triggerId.includes("MARGIN_LOW") || note.triggerId.includes("unwind_needed");
}

export function fundingBotExitHref(positionId: string): string {
  return `/bots/funding?exit=${encodeURIComponent(positionId)}`;
}

export type FundingAlertReason = FundingExitTrigger | "UNWIND_NEEDED" | "SPOT_REMAINING";

function triggerLabel(trigger: FundingAlertReason, locale: "en" | "uk"): string {
  if (locale === "uk") {
    switch (trigger) {
      case "FUNDING_FLIPPED":
        return "фандинг перевернувся";
      case "BASIS_DIVERGED":
        return "базис розійшовся";
      case "MARGIN_LOW":
        return "запас маржі короткої ноги впав до межі";
      case "TERM_EXPIRED":
        return "сплив строк";
      case "UNWIND_NEEDED":
        return "коротка нога лишилася відкритою після невдачі споту";
      case "SPOT_REMAINING":
        return "шорт закрито, залишилося продати спотову ногу";
    }
  }
  switch (trigger) {
    case "FUNDING_FLIPPED":
      return "funding flipped";
    case "BASIS_DIVERGED":
      return "basis diverged";
    case "MARGIN_LOW":
      return "short margin buffer hit floor";
    case "TERM_EXPIRED":
      return "term expired";
    case "UNWIND_NEEDED":
      return "short leg remains open after spot leg failed";
    case "SPOT_REMAINING":
      return "short leg is closed; remaining spot leg still needs to be sold";
  }
}

export function fundingAlertText(
  position: Pick<FundingPositionRecord, "symbol" | "spotSymbol">,
  triggers: readonly FundingAlertReason[],
): Readonly<{
  en: Readonly<{ title: string; reason: string; cta: string }>;
  uk: Readonly<{ title: string; reason: string; cta: string }>;
}> {
  const enList = triggers.map((t) => triggerLabel(t, "en")).join(", ");
  const ukList = triggers.map((t) => triggerLabel(t, "uk")).join(", ");
  const isUnwind = triggers.includes("UNWIND_NEEDED");
  const isSpotRemaining = !isUnwind && triggers.includes("SPOT_REMAINING");
  return {
    en: {
      title: isUnwind
        ? `Funding ${position.symbol}: close exposed short`
        : isSpotRemaining
          ? `Funding ${position.symbol}: sell remaining spot`
          : `Funding ${position.symbol}: exit rule triggered`,
      reason: `${position.symbol} / ${position.spotSymbol} — ${enList}. Open Funding bot to close.`,
      cta: isUnwind ? `Close ${position.symbol} short` : `Exit ${position.symbol}`,
    },
    uk: {
      title: isUnwind
        ? `Фандинг ${position.symbol}: закрий відкритий шорт`
        : isSpotRemaining
          ? `Фандинг ${position.symbol}: продай залишок споту`
          : `Фандинг ${position.symbol}: спрацювало правило виходу`,
      reason: `${position.symbol} / ${position.spotSymbol} — ${ukList}. Відкрий бота «Фандинг», щоб закрити позицію.`,
      cta: isUnwind ? `Закрити шорт ${position.symbol}` : `Закрити ${position.symbol}`,
    },
  };
}
