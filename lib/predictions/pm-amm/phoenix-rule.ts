/**
 * The words of a rule the day's ladder resolves by: the mark price of a Phoenix perpetual at a moment — the close of
 * the mark price over the one-minute bar that ends at that moment — against a threshold. Phoenix's market data answers
 * without a key, so anyone can check a result after the fact with one public request (`phoenixSource`).
 *
 * ASCII only: the rule rides in the creation's memo. Pure.
 */

/**
 * The host the rule names, as words of template v2 — not the host the reader asks (`phoenixBarUrl`). The memo, and so
 * the market id and address, hash these words: never edit it; a new host is a new template version.
 */
const PHOENIX_RULE_SOURCE_HOST = "https://perp-api.phoenix.trade";

const two = (n: number) => String(n).padStart(2, "0");
const clock = (at: Date) => `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}:${two(at.getUTCSeconds())}`;
const day = (at: Date) => `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())}`;

/** Where a rule's price is read: the perpetual's one-minute bars. */
export const phoenixSource = (symbol: string): string => `Phoenix market data, ${PHOENIX_RULE_SOURCE_HOST}/v1/candles_v2/${symbol}?timeframe=1m`;

/**
 * The rule for `symbol` at `atSeconds` (a whole minute) against `threshold` as written («$96.00»). The deciding bar is
 * the one that opens a minute before the moment; a minute without a bar falls back to the latest earlier one — by the
 * rule's words, which the pult names by hand.
 */
export function phoenixRule(symbol: string, atSeconds: number, threshold: string): string {
  const at = new Date(atSeconds * 1000);
  const opens = new Date((atSeconds - 60) * 1000);
  return `Yes if the mark price of the Phoenix ${symbol} perpetual at ${day(at)} ${clock(at)} UTC (the mark close of its one-minute bar that opens at ${clock(opens)} UTC, or of the latest earlier bar if that minute has none) is above ${threshold}; otherwise No.`;
}

/** A rule of this template, read back: the perpetual, the moment, the threshold. */
export type PhoenixRuleTerms = Readonly<{ symbol: string; atSeconds: number; threshold: number; thresholdText: string }>;

const RULE = /^Yes if the mark price of the Phoenix ([A-Z0-9]{1,20}) perpetual at (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):00 UTC \(the mark close of its one-minute bar that opens at \d{2}:\d{2}:00 UTC, or of the latest earlier bar if that minute has none\) is above (\$[\d,]+(?:\.\d+)?); otherwise No\.$/;

/** The terms of a rule `phoenixRule` wrote — null for any other wording, or one that does not render back to itself. */
export function phoenixRuleOf(rule: string): PhoenixRuleTerms | null {
  const match = RULE.exec(rule);
  if (!match) return null;
  const [, symbol, y, mo, d, h, mi, thresholdText] = match;
  const atMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi));
  const threshold = Number(thresholdText!.slice(1).replace(/,/g, ""));
  if (!Number.isFinite(atMs) || !(threshold > 0) || !Number.isFinite(threshold)) return null;
  if (phoenixRule(symbol!, atMs / 1000, thresholdText!) !== rule) return null;
  return { symbol: symbol!, atSeconds: atMs / 1000, threshold, thresholdText: thresholdText! };
}
