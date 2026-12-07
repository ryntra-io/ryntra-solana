/**
 * The day's review in words, and the coach's answers — what a model is shown and what it may say.
 *
 * The model is shown only figures counted by code (`review.ts`), each already written as the screen writes it; it writes
 * three sentences — what worked, what cost money, one rule for tomorrow — or, for the coach, one short answer to the
 * person's own question about their trades. Before anybody reads them, every sentence is held to the figures it was
 * given: a number that is not one of them, a command, advice, a forecast or a promise, a link, a name for itself — and
 * the sentence is not shown. A rule that does not pass is replaced by the code's own wording of the same rule
 * (`review-words.ts`); the other two have no stand-in.
 *
 * The coach reads the journal only: its packet is the person's own trades, counted; it has no tool that writes, signs,
 * sends or trades, and no key.
 *
 * Pure.
 */

import { bannedIn, cardinalsIn, type WordRefusal } from "../futures-brief/reading-words.ts";
import { isGiven, numbersIn, type FigureKind, type GivenFigure } from "../futures-brief/reading.ts";
import { FIRST_MINUTE_MS, RIGHT_AFTER_MS, afterLosses, groupOf, listGroups, rightAfterLoss, firstMinuteStop, type DayReview, type Group, type Marks } from "./review.ts";
import { RULE_WORDS, type RuleTopic } from "./review-words.ts";
import type { FuturesOrderRecord } from "../phoenix/history.ts";
import type { Trip } from "./trips.ts";

export type ReviewLocale = "en" | "uk";

/** The longest a review's sentence may be; the coach's answer. */
export const SENTENCE_LIMIT = 220;
export const ANSWER_LIMIT = 360;
/** The longest question the coach takes. */
export const QUESTION_MAX = 240;

/* ------------------------------------------------------------------------------------------ figures as written */

const NBSP = " ";

/** Dollars as the screen writes them: «$1,234.50» — «$1 234,50» in Ukrainian; `sign` — «+» or «−» before. */
export function usdWritten(value: number, locale: ReviewLocale, sign = false): string {
  /* Rounded the way the check rounds it (`toFixed(2)`), so a figure as written is always a figure given. */
  const [whole, cents] = Math.abs(value).toFixed(2).split(".");
  const text = `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, locale === "uk" ? NBSP : ",")}${locale === "uk" ? "," : "."}${cents}`;
  if (Number(`${whole}.${cents}`) === 0) return text;
  return sign ? `${value > 0 ? "+" : "−"}${text}` : value < 0 ? `−${text}` : text;
}

/** A share 0–1 as a per cent with one decimal, «.0» dropped: «58.3%», «75%». */
export function shareWritten(share: number, locale: ReviewLocale): string {
  const text = (share * 100).toFixed(1).replace(/\.0$/, "");
  return `${locale === "uk" ? text.replace(".", ",") : text}%`;
}

/** A result on risk to the hundredth, as the screen shows it, with its sign: «+0.62», «−1.25», «+0.05». */
export function rWritten(value: number, locale: ReviewLocale): string {
  const shown = Math.round(value * 100) / 100;
  const text = Math.abs(shown).toFixed(2);
  return `${shown > 0 ? "+" : shown < 0 ? "−" : ""}${locale === "uk" ? text.replace(".", ",") : text}`;
}

/** A count as a whole number. */
const countWritten = (value: number): string => String(Math.round(value));

/** The figures a text may state: each as it is given, and its size without the sign (a written number carries none). */
class Given {
  readonly figures: GivenFigure[] = [];
  add(value: number | null | undefined, kind: FigureKind): void {
    if (value === null || value === undefined || !Number.isFinite(value)) return;
    this.figures.push({ value, kind });
    if (value < 0) this.figures.push({ value: -value, kind });
  }
}

/* -------------------------------------------------------------------------------------------- the review's ask */

export type ReviewAsk = Readonly<{
  locale: ReviewLocale;
  /** What the model is shown: the figures, written. */
  packet: Readonly<Record<string, unknown>>;
  given: readonly GivenFigure[];
  /** The markets named: a symbol's own digits are not a number of the sentence. */
  symbols: readonly string[];
  topic: RuleTopic;
}>;

const minutesOf = (ms: number): number => Math.max(1, Math.round(ms / 60_000));

/**
 * The rule for tomorrow, picked by code from what cost money: an entry without a stop first, then a re-entry right
 * after a loss, then the trades off the list when they lost, then fees that took more than the trades made; else the
 * size counted from the risk.
 */
export function ruleTopicOf(review: DayReview): RuleTopic {
  if (review.noStop.length > 0) return "stop_first_minute";
  if (review.rightAfter.length > 0) return "pause_after_loss";
  if (review.off && review.off.netUsd < 0 && (!review.list || review.list.netUsd >= review.off.netUsd)) return "list_only";
  if (review.trades >= 3 && review.feesUsd > 0 && review.feesUsd > Math.abs(review.grossUsd)) return "fewer_fees";
  return "size_from_risk";
}

const groupWritten = (group: Group | null, locale: ReviewLocale, given: Given) => {
  if (!group) return null;
  given.add(group.trades, "count");
  given.add(group.wins, "count");
  given.add(group.netUsd, "usd");
  return { trades: countWritten(group.trades), inProfit: countWritten(group.wins), result: usdWritten(group.netUsd, locale, true) };
};

/** The ask for a day's review: its figures as the screen writes them, and the rule's topic. */
export function reviewAsk(review: DayReview, locale: ReviewLocale): ReviewAsk {
  const given = new Given();
  const symbols = new Set<string>();
  given.add(review.trades, "count");
  given.add(review.wins, "count");
  given.add(review.losses, "count");
  given.add(review.winRate, "share");
  given.add(review.netUsd, "usd");
  given.add(review.feesUsd, "usd");
  given.add(review.fundingUsd, "usd");
  given.add(review.avgR, "ratio");
  given.add(review.rTrades, "count");
  const held = review.avgHeldMs === null ? null : minutesOf(review.avgHeldMs);
  given.add(held, "count");
  const trip = (one: DayReview["best"]) => {
    if (!one) return null;
    symbols.add(one.symbol.toUpperCase());
    given.add(one.netUsd, "usd");
    return { market: one.symbol.toUpperCase(), side: one.side, result: usdWritten(one.netUsd, locale, true) };
  };
  const lines = (list: DayReview["noStop"]) => {
    if (!list.length) return null;
    const net = list.reduce((sum, one) => sum + one.netUsd, 0);
    given.add(list.length, "count");
    given.add(net, "usd");
    for (const one of list) symbols.add(one.symbol.toUpperCase());
    return { count: countWritten(list.length), result: usdWritten(net, locale, true), markets: [...new Set(list.map((one) => one.symbol.toUpperCase()))] };
  };
  const topic = ruleTopicOf(review);
  const pause = Math.round(RIGHT_AFTER_MS / 60_000);
  given.add(pause, "count");
  given.add(Math.round(FIRST_MINUTE_MS / 60_000), "count");
  const packet = {
    locale,
    day: review.day,
    trades: countWritten(review.trades),
    inProfit: countWritten(review.wins),
    atLoss: countWritten(review.losses),
    shareInProfit: review.winRate === null ? null : shareWritten(review.winRate, locale),
    result: usdWritten(review.netUsd, locale, true),
    fees: usdWritten(review.feesUsd, locale),
    funding: review.fundingUsd === 0 ? null : { amount: usdWritten(Math.abs(review.fundingUsd), locale), way: review.fundingUsd > 0 ? "received" : "paid" },
    resultOnRisk: review.avgR === null ? null : { average: rWritten(review.avgR, locale), trades: countWritten(review.rTrades) },
    averageMinutesInTrade: held === null ? null : countWritten(held),
    largestPlus: trip(review.best),
    largestMinus: trip(review.worst),
    entriesWithoutStopInFirstMinute: lines(review.noStop),
    reEntriesRightAfterLoss: lines(review.rightAfter),
    fromTheListForTheDay: groupWritten(review.list, locale, given),
    offTheListForTheDay: groupWritten(review.off, locale, given),
    ruleTopic: topic,
    ruleTopicMeaning: RULE_WORDS.meaning[topic],
    pauseMinutes: countWritten(pause),
    resultNotFinal: review.partial,
  };
  return { locale, packet, given: given.figures, symbols: [...symbols], topic };
}

/* ------------------------------------------------------------------------------------------------- the checks */

const LINK = /(?:https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(?:com|io|xyz|co|net|org|app|gg|fun)\b)/i;
const PERSONA = /(?<![\p{L}\p{N}])(?:ryn|gpt|chatgpt|claude|openai|anthropic|as an ai)(?![\p{L}\p{N}])/iu;

export type SentenceRefusal = "empty" | "too_long" | "link" | "persona" | WordRefusal;

/** Whether every number of a text is a figure given; «3.0 to 1» keeps its «1» after a ratio. */
function numbersGiven(text: string, ask: Pick<ReviewAsk, "locale" | "given" | "symbols">): boolean {
  let before: FigureKind | null = null;
  for (const one of numbersIn(text, ask.locale, ask.symbols)) {
    const kind = isGiven(one, ask.given);
    const ratioTail = before === "ratio" && one.value === 1 && one.places === 0 && one.unit === "" && !one.money && /^\s?(?:to|до|:)\s?$/iu.test(one.lead);
    if (kind === null && !ratioTail) return false;
    before = kind;
  }
  return true;
}

/** A sentence as it will be shown, or why it will not be. Only spaces are tidied: kept as written or not at all. */
export function keepSentence(text: unknown, ask: Pick<ReviewAsk, "locale" | "given" | "symbols">, limit: number = SENTENCE_LIMIT): Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; refusal: SentenceRefusal }> {
  if (typeof text !== "string") return { ok: false, refusal: "empty" };
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || !/\p{L}/u.test(clean)) return { ok: false, refusal: "empty" };
  if (clean.length > limit) return { ok: false, refusal: "too_long" };
  if (LINK.test(clean)) return { ok: false, refusal: "link" };
  if (PERSONA.test(clean)) return { ok: false, refusal: "persona" };
  // A market's name is a name, never a word of the sentence («WIN», «PUMP»): it reads as «the market», so what stands
  // around it is still read the way it stands — «plus: SOL long» stays a figure, «SOL: keep it» stays a command.
  let words = clean;
  for (const symbol of [...ask.symbols].sort((a, b) => b.length - a.length)) {
    if (symbol) words = words.replace(new RegExp(String.raw`(?<![\p{L}\p{N}_])${symbol.replace(/[^A-Za-z0-9]/g, "")}(?![\p{L}\p{N}_])`, "gu"), "the market");
  }
  const banned = bannedIn(words);
  if (banned) return { ok: false, refusal: banned };
  if (!cardinalsIn(words).every((count) => ask.given.some((figure) => figure.kind === "count" && figure.value === count))) return { ok: false, refusal: "figure_not_read" };
  if (!numbersGiven(clean, ask)) return { ok: false, refusal: "figure_not_read" };
  return { ok: true, text: clean };
}

export type ReviewText = Readonly<{ worked: string; cost: string; rule: string; ruleBy: "model" | "code" }>;

/**
 * The three sentences as a person reads them, or null: what worked and what cost money must both pass; a rule that
 * does not is the code's own wording of the same topic. `flagged` — the indexes (0 worked, 1 cost, 2 rule) the critic
 * refused.
 */
export function keepReview(answer: unknown, ask: ReviewAsk, flagged: ReadonlySet<number> = new Set()): ReviewText | null {
  const record = (answer && typeof answer === "object" ? answer : {}) as { worked?: unknown; cost?: unknown; rule?: unknown };
  const worked = keepSentence(record.worked, ask);
  const cost = keepSentence(record.cost, ask);
  if (!worked.ok || !cost.ok || flagged.has(0) || flagged.has(1)) return null;
  const rule = keepSentence(record.rule, ask);
  if (rule.ok && !flagged.has(2)) return { worked: worked.text, cost: cost.text, rule: rule.text, ruleBy: "model" };
  return { worked: worked.text, cost: cost.text, rule: ruleWords(ask.topic, ask.locale), ruleBy: "code" };
}

/** The code's own wording of a rule's topic. */
export function ruleWords(topic: RuleTopic, locale: ReviewLocale): string {
  return RULE_WORDS[locale][topic](Math.round(RIGHT_AFTER_MS / 60_000));
}

/* ------------------------------------------------------------------------------------------------- the coach */

export type CoachAsk = Readonly<{ locale: ReviewLocale; packet: Readonly<Record<string, unknown>>; given: readonly GivenFigure[]; symbols: readonly string[] }>;

export type CoachInput = Readonly<{
  /** The closed trades of the period read. */
  closed: readonly Trip[];
  /** The days the period spans. */
  days: number;
  orders: readonly FuturesOrderRecord[] | null;
  marks?: Marks;
  locale: ReviewLocale;
  question: string;
  /** The person's offset from UTC, minutes east, for the weekdays. */
  offsetMin: number;
}>;

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

/** The question as the coach takes it: one line, at most `QUESTION_MAX` characters; null when it holds no word. */
export function questionOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/\s+/g, " ").trim().slice(0, QUESTION_MAX);
  return /\p{L}/u.test(clean) ? clean : null;
}

/** The coach's packet: the person's own trades of the period, counted — and nothing else. */
export function coachAsk(input: CoachInput): CoachAsk {
  const { closed, locale } = input;
  const given = new Given();
  const symbols = new Set<string>();
  const group = (trips: readonly Trip[]) => {
    const one = groupOf(trips);
    if (!one) return null;
    given.add(one.trades, "count");
    given.add(one.wins, "count");
    given.add(one.netUsd, "usd");
    if (one.trades) given.add(one.wins / one.trades, "share");
    return { trades: countWritten(one.trades), inProfit: countWritten(one.wins), shareInProfit: shareWritten(one.wins / one.trades, locale), result: usdWritten(one.netUsd, locale, true) };
  };
  const by = (keyOf: (trip: Trip) => string) => {
    const groups = new Map<string, Trip[]>();
    for (const trip of closed) groups.set(keyOf(trip), [...(groups.get(keyOf(trip)) ?? []), trip]);
    return groups;
  };
  const markets = [...by((trip) => trip.symbol.toUpperCase()).entries()]
    .map(([market, trips]) => ({ market, trips, net: trips.reduce((sum, trip) => sum + trip.netUsd, 0) }))
    .sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
    .slice(0, 8)
    .map(({ market, trips }) => {
      symbols.add(market);
      return { market, ...group(trips) };
    });
  const fees = closed.reduce((sum, trip) => sum + trip.feesUsd, 0);
  const funding = closed.reduce((sum, trip) => sum + trip.fundingUsd, 0);
  given.add(fees, "usd");
  given.add(funding, "usd");
  given.add(input.days, "count");
  const stops = { yes: [] as Trip[], no: [] as Trip[], unknown: [] as Trip[] };
  for (const trip of closed) stops[firstMinuteStop(trip, input.orders)].push(trip);
  const after = rightAfterLoss(closed);
  const weekdays = by((trip) => WEEKDAYS[(new Date(trip.openedAt + input.offsetMin * 60_000).getUTCDay() + 6) % 7]);
  const two = afterLosses(closed, 2);
  given.add(two.count, "count");
  given.add(two.lost, "count");
  const lists = listGroups(closed, input.marks ?? {});
  const held = closed.length ? minutesOf(closed.reduce((sum, trip) => sum + ((trip.closedAt as number) - trip.openedAt), 0) / closed.length) : null;
  given.add(held, "count");
  const packet = {
    locale,
    question: input.question,
    periodDays: countWritten(input.days),
    all: group(closed),
    fees: usdWritten(fees, locale),
    funding: funding === 0 ? null : { amount: usdWritten(Math.abs(funding), locale), way: funding > 0 ? "received" : "paid" },
    averageMinutesInTrade: held === null ? null : countWritten(held),
    byMarket: markets,
    bySide: { long: group(closed.filter((trip) => trip.side === "long")), short: group(closed.filter((trip) => trip.side === "short")) },
    byStop: { stopInFirstMinute: group(stops.yes), noStopInFirstMinute: group(stops.no), notKnown: group(stops.unknown) },
    reEntriesRightAfterLoss: group(closed.filter((trip) => after.has(trip.id))),
    afterTwoLossesInARow: two.count ? { entriesWithinAnHour: countWritten(two.count), closedAtLoss: countWritten(two.lost) } : null,
    byWeekdayOpened: WEEKDAYS.filter((day) => weekdays.has(day)).map((day) => ({ weekday: day, ...group(weekdays.get(day) ?? []) })),
    fromTheListForTheDay: lists.list ? group(closed.filter((trip) => input.marks?.[trip.id] === "list")) : null,
    offTheListForTheDay: lists.off ? group(closed.filter((trip) => input.marks?.[trip.id] === "off")) : null,
  };
  return { locale, packet, given: given.figures, symbols: [...symbols] };
}

/** The coach's answer as a person reads it, or null: one check, the same as a review's sentence. */
export function keepAnswer(answer: unknown, ask: CoachAsk): string | null {
  const record = (answer && typeof answer === "object" ? answer : {}) as { answer?: unknown };
  const kept = keepSentence(record.answer, ask, ANSWER_LIMIT);
  return kept.ok ? kept.text : null;
}
