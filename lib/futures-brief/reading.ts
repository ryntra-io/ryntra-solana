/**
 * The brief in words: what a language model may say over the brief's numbers, and the check every answer passes before
 * a person reads it. The engine counts and picks; the model only puts the engine's own figures into a short paragraph
 * per candidate and one line about the day. It is shown only the figures that are the same for everyone in a round —
 * the reasons, the plan's prices and the day's counts, never a size or a sum that follows a person's own risk — so one
 * reading serves everyone who asks in that round and language.
 *
 * An answer is dropped whole for any of:
 * - a number that is not one of the figures it was given, written as that figure is written (`isGiven`): a price as it
 *   is; a share or a rate as a per cent with its sign «%»; a ratio with «×»; dollars short («$52.3K») or whole. A figure
 *   may be rounded to one decimal or more, to none only when its one-decimal form ends in «.0». A count is a count:
 *   it never stands for a price, and the windows («an hour», «24 hours») are words, not numbers anyone may reuse;
 * - digits glued to a size or a multiple («100M», «24 млн», «100x») that is not such a figure, or to any other letter;
 * - a size or a multiple said in words («doubled», «удвічі», «a million»), or a count in words that was not given;
 * - a trade said as an order, advice, a forecast or a promise, in English or Ukrainian (`reading-words.ts`);
 * - a link, or another name for the assistant.
 * Dropped, the screen's own sentences stand: nothing is missing.
 *
 * Pure: the call lives in `reading.server.ts`.
 */

import { ABOUT_READER, bannedIn, cardinalsIn, type WordRefusal } from "./reading-words.ts";
import type { Brief, Candidate, Figure } from "./types.ts";

export type ReadingLocale = "en" | "uk";

/** The longest paragraph a card shows, and the longest line about the day. */
export const WHY_LIMIT = 360;
export const DAY_LIMIT = 180;

/** One candidate as the model sees it: names, codes and the figures that are the same for every asker of the round. */
export type ReadingCandidate = Readonly<{
  symbol: string;
  assetClass: Candidate["assetClass"];
  side: Candidate["plan"]["side"];
  method: Candidate["plan"]["method"];
  /** Where the price stands against the entry zone: in it, past it the plan's way, or past it toward the stop. */
  priceVsZone: Candidate["plan"]["priceVsZone"]["where"];
  stopRule: Candidate["plan"]["stopRule"];
  targetRule: Candidate["plan"]["targetRule"];
  reasons: readonly Readonly<{ code: string; figures: Readonly<Record<string, number>> }>[];
  /** Prices of the plan and the reward over risk: none of them depends on the size. */
  plan: Readonly<Record<string, number>>;
}>;

export type ReadingAsk = Readonly<{
  locale: ReadingLocale;
  computedAt: number;
  day: Readonly<{ checked: number; withSignals: number; candidates: number }>;
  candidates: readonly ReadingCandidate[];
}>;

/** What the model returns: a paragraph per candidate by its symbol, and one line about the day. */
export type ReadingAnswer = Readonly<{ day: string; candidates: readonly Readonly<{ symbol: string; why: string }>[] }>;

/** What a person is shown: the sentences that passed, by symbol; absent — the screen's own sentences stand. */
export type Reading = Readonly<{ computedAt: number; locale: ReadingLocale; day: string | null; why: Readonly<Record<string, string>> }>;

const valueOf = (figure: Figure): number => figure.value;

/** The model's view of a brief: the same for every risk a person names in this round. */
export function readingAsk(brief: Pick<Brief, "computedAt" | "candidates" | "verdict" | "markets">, locale: ReadingLocale): ReadingAsk {
  const withSignals = brief.verdict?.withSignals ?? null;
  return {
    locale,
    computedAt: brief.computedAt,
    day: { checked: brief.verdict?.checked ?? brief.markets.length, withSignals: withSignals ?? brief.candidates.length, candidates: brief.candidates.length },
    candidates: brief.candidates.map((candidate) => {
      const plan = candidate.plan;
      return {
        symbol: candidate.symbol,
        assetClass: candidate.assetClass,
        side: plan.side,
        method: plan.method,
        priceVsZone: plan.priceVsZone.where,
        stopRule: plan.stopRule,
        targetRule: plan.targetRule,
        reasons: candidate.reasons.map((reason) => ({ code: reason.code, figures: Object.fromEntries(Object.entries(reason.figures).map(([key, figure]) => [key, valueOf(figure)])) })),
        plan: { price: plan.priceVsZone.price.value, entryLow: plan.entry.low, entryHigh: plan.entry.high, stop: plan.stop, target: plan.target, rewardRisk: plan.rewardRisk },
      };
    }),
  };
}

/** The candidates a reading is written for, whatever their figures: symbols and sides, in one order. */
export function candidatesKey(ask: Pick<ReadingAsk, "candidates">): string {
  return ask.candidates
    .map((candidate) => `${candidate.symbol}:${candidate.side}`)
    .sort()
    .join(",");
}

/* ------------------------------------------------------------------------------------------------- the figures */

/**
 * What a figure is, and so how a sentence may write it: a `price` as it is; a `count` as a whole number; a `ratio` with
 * a decimal or «×»; a `share` (a fraction) and a `percent` only as a per cent; `usd` short or in whole dollars.
 */
export type FigureKind = "price" | "count" | "ratio" | "share" | "percent" | "usd";

export type GivenFigure = Readonly<{ value: number; kind: FigureKind }>;

/** What each figure of a reason is. A figure not named here is given to the model as context and may not be written. */
export const REASON_FIGURE_KINDS: Readonly<Record<string, FigureKind>> = {
  move1h: "share",
  move24h: "share",
  openInterestChange: "share",
  volatilityDay: "share",
  z: "ratio",
  volumeRatio1h: "ratio",
  distanceAtr: "ratio",
  pastAtr: "ratio",
  volume1hUsd: "usd",
  volumeUsualHourUsd: "usd",
  level: "price",
  price: "price",
  touches: "count",
  fundingAnnualPercent: "percent",
  deviationPoints: "percent",
  venuesMedian: "percent",
};

const PLAN_FIGURE_KINDS: Readonly<Record<string, FigureKind>> = { price: "price", entryLow: "price", entryHigh: "price", stop: "price", target: "price", rewardRisk: "ratio" };

/** Every figure the ask holds, with what it is. */
export function givenFigures(ask: ReadingAsk): readonly GivenFigure[] {
  const out: GivenFigure[] = [];
  const add = (value: number, kind: FigureKind | undefined) => {
    if (kind && Number.isFinite(value)) out.push({ value: Math.abs(value), kind });
  };
  add(ask.day.checked, "count");
  add(ask.day.withSignals, "count");
  add(ask.day.candidates, "count");
  for (const candidate of ask.candidates) {
    for (const [key, value] of Object.entries(candidate.plan)) add(value, PLAN_FIGURE_KINDS[key]);
    for (const reason of candidate.reasons) for (const [key, value] of Object.entries(reason.figures)) add(value, REASON_FIGURE_KINDS[key]);
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- written numbers */

/**
 * A number as a text writes it: its value, its decimals, what stands glued to it — «%», a multiple («×», «x», «-fold»),
 * a size («K», «M», «B», «тис», «млн», «млрд» and their words), or `?` for any other letter or a broken number — whether
 * it is money («$»), and the words between the number before and this one.
 */
export type WrittenNumber = Readonly<{ value: number; places: number; unit: "" | "%" | "x" | "K" | "M" | "B" | "?"; money: boolean; lead: string }>;

const SPACE = "[\\s\\u00a0\\u202f]";
/** The windows the reasons are measured over: «1h», «24 hours», «24 години» are words of the sentence, not its numbers. */
const WINDOW = new RegExp(`(?<![\\p{L}\\p{N}.,$])(?:1|24)(?:${SPACE}|-)?(?:h|hr|hrs|hour|hours|год|годину|години|годин)(?![\\p{L}\\p{N}])\\.?`, "giu");
const UNITS: readonly Readonly<{ unit: WrittenNumber["unit"]; pattern: RegExp }>[] = [
  { unit: "%", pattern: new RegExp(`^${SPACE}?(?:%|(?:per${SPACE}?cent|percent)(?![\\p{L}])|відсотк)`, "iu") },
  { unit: "x", pattern: new RegExp(`^(?:${SPACE}?×|[xх](?![\\p{L}\\p{N}])|-?fold(?![\\p{L}]))`, "iu") },
  { unit: "K", pattern: new RegExp(`^${SPACE}?(?:k|тис\\.?|thousand|тисяч\\p{L}*)(?![\\p{L}\\p{N}])`, "iu") },
  { unit: "M", pattern: new RegExp(`^${SPACE}?(?:m|mm|mn|mln|млн\\.?|million|мільйон\\p{L}*)(?![\\p{L}\\p{N}])`, "iu") },
  { unit: "B", pattern: new RegExp(`^${SPACE}?(?:b|bn|bln|млрд\\.?|billion|мільярд\\p{L}*)(?![\\p{L}\\p{N}])`, "iu") },
  { unit: "?", pattern: new RegExp(`^(?:${SPACE}?(?:t|tn|трлн\\.?|trillion|трильйон\\p{L}*)(?![\\p{L}\\p{N}])|[\\p{L}_]|[.,]\\d)`, "iu") },
];
const MONEY_AFTER = new RegExp(`^${SPACE}?(?:\\$|usd|дол)`, "iu");
/** «у 3 рази», «by a factor of 3»: a multiple said around its number. */
const FACTOR_BEFORE = /factor of\s$/iu;
const TIMES_BEFORE = /(?:^|[^\p{L}])[ув]\s$/iu;
const TIMES_AFTER = new RegExp(`^${SPACE}?раз`, "iu");

/**
 * The numbers written in a text: «1,234.5» in English, «1 234,5» in Ukrainian. A symbol's own digits («1000BONK») and a
 * window («24 hours») are not numbers of the sentence.
 */
export function numbersIn(text: string, locale: ReadingLocale, symbols: readonly string[] = []): readonly WrittenNumber[] {
  let plain = text;
  for (const symbol of [...symbols].sort((a, b) => b.length - a.length)) if (symbol) plain = plain.split(symbol).join(" ");
  plain = plain.replace(WINDOW, " ");
  /* Digits grouped by a space (any width of it) are one number. */
  plain = plain.replace(new RegExp(`(\\d)${SPACE}(?=\\d{3}(?!\\d))`, "gu"), "$1");
  const found: WrittenNumber[] = [];
  const pattern = locale === "uk" ? /\d+(?:[.,]\d+)?/g : /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
  let last = 0;
  for (const match of plain.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const raw = locale === "uk" ? match[0].replace(",", ".") : match[0].replace(/,/g, "");
    const value = Number(raw);
    const dot = raw.indexOf(".");
    const before = plain.slice(Math.max(0, start - 12), start);
    const rest = plain.slice(end, end + 24);
    const lead = plain.slice(last, start);
    last = end;
    let unit: WrittenNumber["unit"] = UNITS.find((one) => one.pattern.test(rest))?.unit ?? "";
    const glued = before.slice(-1);
    /* A letter, a digit or a decimal mark glued in front makes it no number of ours — but for «x3», a multiple. */
    if (/[\p{L}\p{N}_.,]/u.test(glued)) unit = unit === "" && /[xх]/iu.test(glued) && !/[\p{L}\p{N}_]/u.test(before.slice(-2, -1)) ? "x" : "?";
    else if (unit === "" && (glued === "×" || FACTOR_BEFORE.test(before) || (TIMES_BEFORE.test(before) && TIMES_AFTER.test(rest)))) unit = "x";
    if (!Number.isFinite(value)) unit = "?";
    const money = /\$\s?$/u.test(before) || MONEY_AFTER.test(rest);
    found.push({ value: Number.isFinite(value) ? value : 0, places: dot < 0 ? 0 : raw.length - dot - 1, unit, money, lead });
  }
  return found;
}

const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** A figure written rounded: to one decimal or more, or to none when its one-decimal form ends in «.0». */
function rounded(figure: number, written: WrittenNumber): boolean {
  if (written.places === 0) {
    const one = Number(figure.toFixed(1));
    return same(one, Math.round(one)) && same(Math.round(one), written.value);
  }
  return same(Number(figure.toFixed(Math.min(8, written.places))), written.value);
}

const SIZE = { K: 1e3, M: 1e6, B: 1e9 } as const;

/** What figure a written number is — its kind — or null when it is none of the figures given. */
export function isGiven(written: WrittenNumber, figures: readonly GivenFigure[]): FigureKind | null {
  if (written.unit === "?") return null;
  /* Nought is said only where a count is nought. */
  if (written.value === 0) return written.unit === "" && !written.money && figures.some((figure) => figure.kind === "count" && figure.value === 0) ? "count" : null;
  for (const figure of figures) {
    const { value, kind } = figure;
    if (written.unit === "%") {
      if ((kind === "share" && rounded(value * 100, written)) || (kind === "percent" && rounded(value, written))) return kind;
    } else if (written.unit === "x") {
      if (kind === "ratio" && rounded(value, written)) return kind;
    } else if (written.unit === "K" || written.unit === "M" || written.unit === "B") {
      if (kind === "usd" && rounded(value / SIZE[written.unit], written)) return kind;
    } else if (kind === "price") {
      if (same(value, written.value)) return kind;
    } else if (kind === "usd") {
      if ((written.places === 0 && same(Math.round(value), written.value)) || (written.places === 2 && same(Number(value.toFixed(2)), written.value))) return kind;
    } else if (kind === "count") {
      if (!written.money && written.places === 0 && same(value, written.value)) return kind;
    } else if (kind === "ratio") {
      if (!written.money && written.places >= 1 && rounded(value, written)) return kind;
    }
  }
  return null;
}

/** Whether every number of a text is a figure given; «3.0 to 1» keeps its «1» after a ratio. */
function numbersGiven(written: readonly WrittenNumber[], figures: readonly GivenFigure[]): boolean {
  let before: FigureKind | null = null;
  for (const one of written) {
    const kind = isGiven(one, figures);
    const ratioTail = before === "ratio" && one.value === 1 && one.places === 0 && one.unit === "" && !one.money && /^\s?(?:to|до|:)\s?$/iu.test(one.lead);
    if (kind === null && !ratioTail) return false;
    before = kind;
  }
  return true;
}

const LINK = /(?:https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(?:com|io|xyz|co|net|org|app|gg|fun)\b)/i;
const PERSONA = /(?<![\p{L}\p{N}])(?:ryn|gpt|chatgpt|claude|openai|anthropic|as an ai)(?![\p{L}\p{N}])/iu;

export type ReadingRefusal = "empty" | "too_long" | "link" | "persona" | "about_reader" | WordRefusal;

export type KeepOptions = Readonly<{ limit: number; day?: boolean }>;

/** A text as it will be shown, or why it will not be. Only spaces are tidied: a text is kept as written or not at all. */
export function keepText(text: unknown, ask: ReadingAsk, limit: number | KeepOptions): Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; refusal: ReadingRefusal }> {
  const options: KeepOptions = typeof limit === "number" ? { limit } : limit;
  if (typeof text !== "string") return { ok: false, refusal: "empty" };
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || !/\p{L}/u.test(clean)) return { ok: false, refusal: "empty" };
  if (clean.length > options.limit) return { ok: false, refusal: "too_long" };
  if (LINK.test(clean)) return { ok: false, refusal: "link" };
  if (PERSONA.test(clean)) return { ok: false, refusal: "persona" };
  const symbols = ask.candidates.map((candidate) => candidate.symbol);
  /* The words are judged without the markets' names: a symbol is a name, whatever it spells. */
  let words = clean;
  for (const symbol of [...symbols].sort((a, b) => b.length - a.length)) if (symbol) words = words.split(symbol).join(" ");
  const banned = bannedIn(words);
  if (banned) return { ok: false, refusal: banned };
  if (options.day && ABOUT_READER.test(words)) return { ok: false, refusal: "about_reader" };
  const figures = givenFigures(ask);
  if (!cardinalsIn(words).every((count) => figures.some((figure) => figure.kind === "count" && figure.value === count))) return { ok: false, refusal: "figure_not_read" };
  if (!numbersGiven(numbersIn(clean, ask.locale, symbols), figures)) return { ok: false, refusal: "figure_not_read" };
  return { ok: true, text: clean };
}

/**
 * The answer as a person is shown it: each paragraph and the day's line checked on its own, kept or dropped; a paragraph
 * for a symbol the ask did not hold is dropped. The day's line speaks of the market only — never of the reader or a
 * list of theirs.
 */
export function keepReading(answer: unknown, ask: ReadingAsk): Reading {
  const record = (answer && typeof answer === "object" ? answer : {}) as { day?: unknown; candidates?: unknown };
  const day = keepText(record.day, ask, { limit: DAY_LIMIT, day: true });
  const why: Record<string, string> = {};
  const symbols = new Set(ask.candidates.map((candidate) => candidate.symbol));
  for (const item of Array.isArray(record.candidates) ? record.candidates : []) {
    const entry = (item && typeof item === "object" ? item : {}) as { symbol?: unknown; why?: unknown };
    if (typeof entry.symbol !== "string" || !symbols.has(entry.symbol) || entry.symbol in why) continue;
    const kept = keepText(entry.why, ask, WHY_LIMIT);
    if (kept.ok) why[entry.symbol] = kept.text;
  }
  return { computedAt: ask.computedAt, locale: ask.locale, day: day.ok ? day.text : null, why };
}

/** A reading's sentence for one candidate, only when it was written for this very plan's round and the symbol is in it. */
export function whyFor(reading: Reading | null, computedAt: number, locale: ReadingLocale, symbol: string): string | null {
  if (!reading || reading.computedAt !== computedAt || reading.locale !== locale) return null;
  return reading.why[symbol] ?? null;
}
