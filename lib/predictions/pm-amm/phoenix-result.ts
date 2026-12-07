/**
 * The result a Phoenix mark-price market proposes, read from Phoenix's one-minute bars — pure: the answer in, a
 * proposal or the reason there is none out. The reading is `rule-proposal.server.ts`.
 *
 * The rule (`phoenix-rule.ts`) takes the mark close of the bar that opens a minute before the moment. A result is
 * proposed only from exactly that bar, once it is final: the answer names the perpetual and the timeframe asked, holds
 * exactly one bar opening at that very minute, marked final, with a mark close that is a positive number. A price equal to the
 * threshold is «No» by the rule but is not proposed; a minute without its bar is not proposed either — the rule's
 * fallback to an earlier bar is for the creator to apply by hand. Every other case: no proposal, with its reason.
 */

import { PHOENIX_API_URL } from "../../phoenix/market-data.ts";
import type { PhoenixRuleTerms } from "./phoenix-rule.ts";
import { RESULT_SETTLE_SECONDS, type PythProposal } from "./pyth-result.ts";

/** How long after the moment a bar is read: time for the minute's bar to close everywhere (the same for both sources). */
export const PHOENIX_SETTLE_SECONDS = RESULT_SETTLE_SECONDS;

/**
 * Why there is no proposal. «missing» — Phoenix has no bar for that minute (the rule's fallback, by hand);
 * «unreadable» — the bar is there but its mark close does not read, or two bars claim that minute (check by hand).
 */
export type PhoenixNoProposal = "early" | "unanswered" | "timeout" | "missing" | "unreadable" | "equal";

export type PhoenixProposal = Readonly<{
  kind: "phoenix";
  symbol: string;
  atSeconds: number;
  threshold: number;
  /** The deciding bar's mark close, and the minute it opens at (seconds); null when no such bar was read. */
  price: number | null;
  barOpenSeconds: number | null;
  source: "Phoenix";
  side: "yes" | "no" | null;
  reason: PhoenixNoProposal | null;
}>;

/** A proposal from either source, as the pult and the batch check read it. */
export type RuleProposal = PythProposal | PhoenixProposal;

/** The one request for the deciding bar: `from` its opening, `to` (exclusive) the moment. */
export const phoenixBarUrl = (terms: Pick<PhoenixRuleTerms, "symbol" | "atSeconds">): string =>
  `${PHOENIX_API_URL}/v1/candles_v2/${terms.symbol}?timeframe=1m&from=${(terms.atSeconds - 60) * 1000}&to=${terms.atSeconds * 1000}&limit=2&includePartial=false`;

/** What the read of the bar gave: the body Phoenix answered, or why there is none. */
export type PhoenixBarRead = Readonly<{ ok: true; body: unknown }> | Readonly<{ ok: false; why: "unanswered" | "timeout" }>;

const positive = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** The proposal from what Phoenix answered for the rule's bar, at `nowSeconds`. */
export function proposePhoenix(terms: Pick<PhoenixRuleTerms, "symbol" | "atSeconds" | "threshold">, read: PhoenixBarRead | null, nowSeconds: number): PhoenixProposal {
  const base = { kind: "phoenix", symbol: terms.symbol, atSeconds: terms.atSeconds, threshold: terms.threshold, source: "Phoenix" } as const;
  const opens = terms.atSeconds - 60;
  const none = (reason: PhoenixNoProposal, price: number | null = null): PhoenixProposal => ({ ...base, price, barOpenSeconds: price === null ? null : opens, side: null, reason });
  if (nowSeconds < terms.atSeconds + PHOENIX_SETTLE_SECONDS || !read) return none("early");
  if (!read.ok) return none(read.why);
  const body = read.body as { symbol?: unknown; timeframe?: unknown; bars?: unknown } | null;
  if (!body || typeof body !== "object" || body.symbol !== terms.symbol || body.timeframe !== "1m" || !Array.isArray(body.bars)) return none("unanswered");
  const deciding = (body.bars as unknown[]).filter((b) => (b as { time?: unknown } | null)?.time === opens * 1000) as { isFinal?: unknown; markClose?: unknown }[];
  if (deciding.length === 0) return none("missing");
  if (deciding.length > 1) return none("unreadable");
  const bar = deciding[0]!;
  if (bar.isFinal !== true) return none("early");
  const price = positive(bar.markClose);
  if (price === null) return none("unreadable");
  if (price === terms.threshold) return none("equal", price);
  return { ...base, price, barOpenSeconds: opens, side: price > terms.threshold ? "yes" : "no", reason: null };
}
