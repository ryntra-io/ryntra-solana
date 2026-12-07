/**
 * A market's question read as a price question — «SOL above $75 at 16:00?», «SOL > 75.00 USD @ 08 Dec 16:00 UTC»,
 * «SOL +5% by Dec 4 16:00 UTC» — so the agent can set the price the market asks about beside the coin's own numbers.
 * Pure and forgiving: a question it cannot read whole is not a price question (null), and the agent then
 * says it has no numbers to set beside it — never a guess at a threshold.
 *
 * - `kind`: `above` / `below` — the price ends beyond the threshold; `reach` — the question names a price and a verb
 *   («hit», «reach»), and the side is the one the price is not on yet.
 * - `threshold`: a price in dollars, or a move from the price when the market opened (`move`, signed fraction).
 * - `touch`: «by», «before», «until», «до» — any moment before the end counts; otherwise the price at the end decides.
 *
 * The market's own rule — a Ryntra record, a bet's written rule, a creator's word — is what decides the result; this is
 * how the agent reads the question to explain it, and the screen says so behind its «i».
 */

export type PriceKind = "above" | "below" | "reach";

export type PriceQuestion = Readonly<{
  /** The coin by its ticker: `SOL`. */
  asset: string;
  kind: PriceKind;
  threshold: Readonly<{ usd: number }> | Readonly<{ move: number }>;
  touch: boolean;
}>;

/** Words a ticker never is: units, zones and the like that stand in capitals in a question. */
const NOT_TICKERS = new Set(["UTC", "USD", "USDC", "USDT", "GMT", "EST", "PST", "CET", "AM", "PM", "ET", "PT", "UK", "EN", "EU", "US", "ATH", "TVL", "ETF", "YES", "NO", "AI", "API", "UA"]);

/** A coin's common name in a question, by its ticker. */
const NAMES: Readonly<Record<string, string>> = { solana: "SOL", bitcoin: "BTC", ethereum: "ETH", ether: "ETH", jupiter: "JUP" };

const UP = /^(above|over|higher than|more than|greater than|exceeds?|beyond|вище|понад|більше|над)$/i;
const DOWN = /^(below|under|lower than|less than|beneath|нижче|менше|під)$/i;
const REACH = /^(reach(?:es)?|hits?|touch(?:es)?|сягне|досягне|торкнеться)$/i;

const VERBS = "above|over|higher than|more than|greater than|exceeds?|beyond|below|under|lower than|less than|beneath|reach(?:es)?|hits?|touch(?:es)?|вище|понад|більше|над|нижче|менше|під|сягне|досягне|торкнеться";

/** A number as a person writes it in a question: «75», «75.00», «1,250», «0.25», «100k». Null when it is not one. */
function amountOf(text: string, suffix: string | undefined): number | null {
  const plain = text.replace(/,(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(plain)) return null;
  const value = Number(plain) * (suffix && /^(k|тис)/i.test(suffix) ? 1_000 : suffix && /^m/i.test(suffix) ? 1_000_000 : 1);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** The ticker a word stands for, or null: `SOL`, `$SOL`, `Solana`. */
function tickerOf(word: string): string | null {
  const bare = word.replace(/^\$/, "");
  const named = NAMES[bare.toLowerCase()];
  if (named) return named;
  if (!/^[A-Z][A-Z0-9]{1,9}$/.test(bare) || NOT_TICKERS.has(bare)) return null;
  return bare;
}

const TOUCH = /(^|[\s,(])(by|before|until|till|anytime|any time|до|протягом)(?=[\s,)]|$)/i;

/** The question read as a price question, or null. */
export function priceQuestionOf(text: string | null | undefined): PriceQuestion | null {
  if (typeof text !== "string") return null;
  const question = text.replace(/\s+/g, " ").trim();
  if (!question || question.length > 300) return null;
  const touch = TOUCH.test(question);

  // A bet's own name: `SOL > 75.00 USD @ 08 Dec 16:00 UTC` — the minute decides.
  const vault = /^\$?([A-Z][A-Z0-9]{1,9}) ([<>]) (\d+(?:\.\d+)?) USD @ /.exec(question);
  if (vault) {
    const asset = tickerOf(vault[1]!);
    const usd = amountOf(vault[3]!, undefined);
    return asset && usd !== null ? { asset, kind: vault[2] === ">" ? "above" : "below", threshold: { usd }, touch: false } : null;
  }

  // A move from the opening: `SOL +5%`, `BTC −3.5 %`.
  const move = /(\$?[A-Za-z][A-Za-z0-9]{1,9})\s*([+\-−–])\s?(\d+(?:[.,]\d+)?)\s?%/.exec(question);
  if (move) {
    const asset = tickerOf(move[1]!);
    const size = amountOf(move[3]!, undefined);
    if (asset && size !== null && size < 100) {
      const signed = (move[2] === "+" ? 1 : -1) * (size / 100);
      return { asset, kind: signed > 0 ? "above" : "below", threshold: { move: signed }, touch };
    }
  }

  // A price with a verb: `SOL above $75`, `Will Bitcoin hit $100k`, `SOL вище $70`. The coin is the nearest one named
  // before the verb, within a few words.
  const priced = new RegExp(`(?:^|[\\s(,])(${VERBS})\\s*(?:of\\s+|за\\s+)?\\$?\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s?(k(?![a-z])|m(?![a-z])|тис)?`, "i").exec(question);
  if (!priced) return null;
  const near = question.slice(Math.max(0, priced.index - 40), priced.index + 1).split(/[^A-Za-z0-9$]+/).filter(Boolean).reverse();
  const asset = near.map(tickerOf).find((ticker): ticker is string => ticker !== null) ?? null;
  const verb = priced[1]!;
  const usd = amountOf(priced[2]!, priced[3]);
  if (!asset || usd === null) return null;
  const kind: PriceKind | null = UP.test(verb) ? "above" : DOWN.test(verb) ? "below" : REACH.test(verb) ? "reach" : null;
  if (!kind) return null;
  return { asset, kind, threshold: { usd }, touch: kind === "reach" ? true : touch };
}

/** The threshold in dollars: as written, or the opening price moved by the question's share; null without the opening. */
export function thresholdUsd(question: PriceQuestion, opening: number | null): number | null {
  if ("usd" in question.threshold) return question.threshold.usd;
  return opening !== null && opening > 0 ? opening * (1 + question.threshold.move) : null;
}
