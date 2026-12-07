/**
 * The day's review and the coach on the server: the person's own trades read from Phoenix here — never taken from the
 * browser — counted by `review.ts`, put into words by a model, and paid for with the person's own credits.
 *
 * **The review.** An author writes three sentences from the figures counted (`reviewAsk`): what worked, what cost money,
 * one rule for tomorrow. The code checks every sentence (`keepSentence`: only the figures given, no command, advice,
 * forecast or promise); a critic — a second, cheaper call — reads the three against the same figures and flags any it
 * would not let a person read, and its silence on a sentence is a flag too. What worked and what cost money stand only
 * when both pass both; a rule that does not is the code's own wording of the same topic. The words are kept per wallet,
 * day, offset and language beside the figures they were written for (`figuresKey`): asked again for the same figures,
 * they are served free; the journal on screen that counts the day differently since shows them as no longer the day's.
 *
 * **The coach.** One short answer to a person's question about their own trades of the last thirty days, from those
 * trades counted (`coachAsk`) and nothing else: no tool of it writes, signs, sends, trades or reads a key. A question the
 * journal does not answer is answered «not in the journal», and its credits go back.
 *
 * **Credits.** The figures are free — the screen counts them itself. A model call is held at its price before it is
 * made (`reserveCall`): kept once words passed, given back when they did not (`forgive`) or the provider was never
 * reached (`refund`). No credits served here, no model switched on, or `RYNTRA_FUTURES_REVIEW=closed` — no words are
 * offered, and the figures stand alone.
 *
 * Server only. No key, no signature, no money moves here.
 */

import { randomBytes } from "node:crypto";

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { reserveCall, writeReceipt, type AgentBudgetConfig, type CreditsContext } from "../agent/budget.ts";
import { parseCall, promptVersionOf, safetyIdentifier, type ResponsesParseClient } from "../agent/model.ts";
import { providerClient } from "../agent/providers.ts";
import { priceOf } from "../assistant/credits/prices.ts";
import { assistantProviderOf, modelFor, providerPrices, setProviderPrices, type ModelTask } from "../assistant/models.ts";
import type { GuardStore } from "../guard/store.ts";
import { covers, EMPTY_HISTORY, JOURNAL_PAGES, readJournal, type JournalHistory, type PageRead } from "./read.ts";
import { dayReview, figuresKey, type DayReview, type ListMark, type Marks } from "./review.ts";
import { ANSWER_LIMIT, SENTENCE_LIMIT, coachAsk, keepAnswer, keepReview, keepSentence, questionOf, reviewAsk, type ReviewAsk, type ReviewLocale, type ReviewText } from "./review-text.ts";
import { tripsFrom, type Trips } from "./trips.ts";

const TIMEOUT_MS = 20_000;
const DAY_MS = 86_400_000;

/** The emergency stop: `closed` — no words are offered; the figures stand alone. Anything else — open. */
export const REVIEW_FLAG = "RYNTRA_FUTURES_REVIEW";
export const reviewOpen = (env: Readonly<Record<string, string | undefined>>): boolean => env[REVIEW_FLAG]?.trim().toLowerCase() !== "closed";

/** How far back a day may be reviewed, and how far back the coach reads. */
export const REVIEW_DAYS_BACK = 14;
export const COACH_DAYS = 30;
/** The pages read for one answer: the journal's own go, three times over. */
const GOES = 3;

/* ------------------------------------------------------------------------------------------------- the deps */

export type ReviewDeps = Readonly<{
  store: GuardStore;
  budget: AgentBudgetConfig;
  /** The person's credits; null — none are served here, so no words are offered. */
  credits: CreditsContext | null;
  /** The page read of the wallet's history: the server's own, straight to Phoenix; the tests give theirs. */
  read: PageRead;
  env?: Readonly<Record<string, string | undefined>>;
  /** The Responses client; the tests give their own and nothing leaves the machine. Undefined — the deployment's. */
  client?: ResponsesParseClient | null;
  /** False where the store takes no writes: the words are then not kept, and none are offered. */
  canWrite?: boolean;
  now?: () => number;
}>;

const nowOf = (deps: ReviewDeps): number => (deps.now ?? Date.now)();

function clientOf(env: Readonly<Record<string, string | undefined>>): ResponsesParseClient | null {
  const provider = assistantProviderOf(env);
  if (provider !== "openai") {
    setProviderPrices(providerPrices(env));
    return providerClient(provider, env);
  }
  const apiKey = env.OPENAI_API_KEY?.trim();
  return apiKey ? (new OpenAI({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS }) as unknown as ResponsesParseClient) : null;
}

/** The client words may be asked of: none where the stop is on, no model is on, no credits are served or no key. */
function modelOf(deps: ReviewDeps): ResponsesParseClient | null {
  const env = deps.env ?? process.env;
  if (!reviewOpen(env) || !deps.budget.modelEnabled || !deps.credits || deps.canWrite === false) return null;
  return deps.client === undefined ? clientOf(env) : deps.client;
}

/** What the review and an answer of the coach cost; null — none are offered here. */
export function reviewPrices(deps: ReviewDeps): Readonly<{ review: number; question: number }> | null {
  if (!modelOf(deps) || !deps.credits) return null;
  return { review: priceOf(deps.credits.config, "tokenReport"), question: priceOf(deps.credits.config, "question") };
}

/* ------------------------------------------------------------------------------------------------- the reads */

/** The wallet's history back to `since`: up to three goes of the journal's pages; null when Phoenix did not answer. */
export async function historySince(read: PageRead, since: number): Promise<JournalHistory | null> {
  let outcome = await readJournal(read, EMPTY_HISTORY, JOURNAL_PAGES, { until: since });
  for (let go = 1; ; go += 1) {
    if (!outcome.ok) return null;
    if (covers(outcome.history, since) || go >= GOES) return outcome.history;
    outcome = await readJournal(read, outcome.history, JOURNAL_PAGES, { until: since });
  }
}

export const tripsOfHistory = (history: JournalHistory): Trips =>
  tripsFrom(history.trades, history.funding, { orders: history.orders, from: history.ordersFrom, complete: history.cursors.orders === null }, history.fundingFrom);

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The moment a person's day starts, or null for a day that is no day. `offset` — minutes east of UTC. */
export function dayStart(day: string, offset: number): number | null {
  if (!DAY.test(day) || !Number.isInteger(offset) || Math.abs(offset) > 14 * 60) return null;
  const midnight = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day) return null;
  return midnight - offset * 60_000;
}

/** Whether a day may be reviewed now: begun already, and no older than `REVIEW_DAYS_BACK`. */
export function dayReviewable(day: string, offset: number, now: number): boolean {
  const start = dayStart(day, offset);
  return start !== null && start <= now && now - start <= (REVIEW_DAYS_BACK + 1) * DAY_MS;
}

/** Only marks of trades the server read, each one of the two kinds: anything else from the browser is dropped. */
export function cleanMarks(raw: unknown, ids: ReadonlySet<string>): Marks {
  const marks: Record<string, ListMark> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return marks;
  for (const [id, mark] of Object.entries(raw as Record<string, unknown>).slice(0, 2_000)) if (ids.has(id) && (mark === "list" || mark === "off")) marks[id] = mark;
  return marks;
}

/** The day's review counted from Phoenix here; null — the day closed no trade; "unavailable" — Phoenix did not answer. */
export async function reviewOnServer(read: PageRead, day: string, offset: number, rawMarks: unknown): Promise<DayReview | null | "unavailable"> {
  const start = dayStart(day, offset);
  if (start === null) return null;
  /* A day ago before its start: the trades that ran into it, and a loss just before its first entry. */
  const history = await historySince(read, start - DAY_MS);
  if (!history) return "unavailable";
  const trips = tripsOfHistory(history);
  const marks = cleanMarks(rawMarks, new Set(trips.closed.map((trip) => trip.id)));
  return dayReview({ trips: trips.closed, day, offset, orders: history.ordersFrom === null ? null : history.orders, marks });
}

/* ------------------------------------------------------------------------------------------------- the words */

const ReviewSchema = z.object({ worked: z.string(), cost: z.string(), rule: z.string() }).strict();
const VERDICTS = ["ok", "number", "meaning", "advice", "forecast", "tone"] as const;
const CriticSchema = z.object({ verdicts: z.array(z.object({ index: z.number().int(), verdict: z.enum(VERDICTS) }).strict()) }).strict();
const CoachSchema = z.object({ answer: z.string() }).strict();

const RULES = [
  "Rules, all of them enforced by code after you answer — a sentence that breaks any one of them is thrown away:",
  "1. Numbers only as they stand in the figures, written exactly as they are written there: a dollar figure with its two decimals, a share with its % sign, a result on risk with its one decimal and the words 'of the risk' ('ризику'), a count or minutes as a whole number. No other number: no date, no time of day, no approximation, no size or multiple in words ('doubled', 'half', 'twice').",
  "2. Never a command or advice: do not begin a sentence with a verb; no imperative, no 'should', 'need to', 'try', 'better', 'варто', 'треба', 'краще'.",
  "3. Present or past tense only. Never a forecast or a promise: no 'will', 'likely', 'буде', 'стане'; nothing about what a price does next or what anyone makes. Never 'win', 'winner', 'success', 'profitable', 'заробити' — say 'in profit', 'closed in plus' ('у плюсі').",
  "4. Calm, plain words: no blame, no praise, no hype, no exclamation mark, no emoji. No link, no venue's name, no name for yourself.",
  "5. The language asked for: en — English; uk — Ukrainian, with the figures exactly as given (a decimal comma).",
];

const AUTHOR = [
  "You write for Ryntra, a trading terminal on Solana, the review of one day of a person's own perpetual futures trades on Phoenix. Code has counted every figure already; you put them into words for the person.",
  "Write three sentences:",
  "- `worked`: what worked that day, from the figures (trades closed in plus, the largest plus, the trades from the list, a result on risk above zero).",
  "- `cost`: what cost money that day, from the figures (the largest minus, the fees, funding paid, entries without a stop in their first minute, re-entries right after a loss, trades off the list).",
  "- `rule`: one rule for tomorrow on the topic given (`ruleTopic`; its meaning is `ruleTopicMeaning`), as a short noun phrase that describes a practice — 'A stop on every entry within its first minute.', 'Стоп на кожен вхід у першу хвилину.' — never an order.",
  "If nothing worked or nothing cost money, say what the figures show plainly (a day closed in minus has no 'worked' to praise: name the trade in plus, or the fees kept small).",
  ...RULES,
  `6. Each sentence at most ${SENTENCE_LIMIT} characters. If one cannot be written within these rules, give an empty string for it.`,
].join("\n");

const CRITIC = [
  "You check, for Ryntra, three sentences another model wrote about one day of a person's own futures trades, against the figures code counted for that day. Nothing you write is shown to the person.",
  "Give one verdict for each sentence, by its index (0 — what worked, 1 — what cost money, 2 — the rule for tomorrow):",
  "- `number` — a number that is not in the figures, or a figure put to the wrong thing;",
  "- `meaning` — it says something the figures do not show (a cause, a feeling, a trade that is not there);",
  "- `advice` — a command, advice or a recommendation (a rule worded as a practice is not advice; an order is);",
  "- `forecast` — a forecast or a promise about prices or results;",
  "- `tone` — blame, praise, hype or drama;",
  "- `ok` — none of these.",
  "When in doubt, do not say `ok`.",
].join("\n");

const COACH = [
  "You are the coach inside a person's trade journal on Ryntra, a trading terminal on Solana. You answer one question about the person's own closed perpetual futures trades on Phoenix, only from the figures given: the person's journal for the period, counted by code. You read; you never act.",
  `Answer in at most two short sentences, at most ${ANSWER_LIMIT} characters, describing what the journal shows: 'Of your shorts, 4 closed in plus out of 12, −$84.20 in all.'`,
  "If the figures do not hold the answer, or the question is not about the person's own trades (a price, a market's future, what to trade, anything else), give an empty string.",
  ...RULES,
].join("\n");

type Reached = Readonly<{ reached: boolean }>;

async function receipt(deps: ReviewDeps, owner: string, turn: string, task: ModelTask, call: Readonly<{ model: string; usage: Parameters<typeof writeReceipt>[1]["tokens"]; latencyMs: number }>, outcome: Parameters<typeof writeReceipt>[1]["outcome"]): Promise<void> {
  const nowMs = nowOf(deps);
  await writeReceipt(deps.store, { owner, sessionId: "futures:journal", turnId: `${task}:${turn}:${nowMs}`, model: call.model, promptVersion: promptVersionOf(task), task, tokens: call.usage, latencyMs: Math.round(call.latencyMs), outcome, at: new Date(nowMs).toISOString() }).catch(() => null);
}

/** The author's three sentences, held to the code's checks: up to two calls, the second told what the first broke. */
async function author(deps: ReviewDeps, client: ResponsesParseClient, owner: string, ask: ReviewAsk): Promise<Readonly<{ text: Readonly<{ worked: string; cost: string; rule: string }> | null }> & Reached> {
  const env = deps.env ?? process.env;
  let reached = false;
  let broke: string[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const call = await parseCall(client, TIMEOUT_MS, {
      model: modelFor("brief", env).name,
      task: "brief",
      safetyKey: safetyIdentifier(owner),
      maxOutputTokens: 1_500,
      instructions: AUTHOR,
      input: JSON.stringify(broke.length ? { figures: ask.packet, refusedLastTime: broke } : { figures: ask.packet }),
      format: zodTextFormat(ReviewSchema, "ryntra_futures_day_review_v1"),
    });
    await receipt(deps, owner, ask.packet.day as string, "brief", call, call.ok ? "ok" : call.outcome);
    reached ||= call.ok || call.reached;
    if (!call.ok) {
      if (!call.reached) continue;
      return { text: null, reached };
    }
    const parsed = ReviewSchema.safeParse(call.parsed);
    if (!parsed.success) return { text: null, reached };
    const worked = keepSentence(parsed.data.worked, ask);
    const cost = keepSentence(parsed.data.cost, ask);
    if (worked.ok && cost.ok) return { text: parsed.data, reached };
    broke = [worked.ok ? null : `worked: ${worked.refusal}`, cost.ok ? null : `cost: ${cost.refusal}`].filter((one): one is string => one !== null);
  }
  return { text: null, reached };
}

/** The critic's flags on the three sentences; null when it did not answer — then no sentence stands unjudged. */
async function critic(deps: ReviewDeps, client: ResponsesParseClient, owner: string, ask: ReviewAsk, sentences: readonly string[]): Promise<Readonly<{ flagged: ReadonlySet<number> | null }> & Reached> {
  const env = deps.env ?? process.env;
  const call = await parseCall(client, TIMEOUT_MS, {
    model: modelFor("talk_check", env).name,
    task: "talk_check",
    safetyKey: safetyIdentifier(owner),
    maxOutputTokens: 600,
    instructions: CRITIC,
    input: JSON.stringify({ figures: ask.packet, sentences: sentences.map((text, index) => ({ index, text })) }),
    format: zodTextFormat(CriticSchema, "ryntra_futures_day_review_check_v1"),
  });
  await receipt(deps, owner, ask.packet.day as string, "talk_check", call, call.ok ? "ok" : call.outcome);
  if (!call.ok) return { flagged: null, reached: call.reached };
  const parsed = CriticSchema.safeParse(call.parsed);
  if (!parsed.success) return { flagged: null, reached: true };
  const flagged = new Set<number>();
  sentences.forEach((_, index) => {
    const said = parsed.data.verdicts.filter((one) => one.index === index);
    /* Silence on a sentence, or two verdicts that disagree, is a flag. */
    if (said.length === 0 || said.some((one) => one.verdict !== "ok")) flagged.add(index);
  });
  return { flagged, reached: true };
}

/** The three sentences for a day's figures, author and critic: null when they did not stand. */
export async function writeWords(deps: ReviewDeps, client: ResponsesParseClient, owner: string, review: DayReview, locale: ReviewLocale): Promise<Readonly<{ text: ReviewText | null }> & Reached> {
  const ask = reviewAsk(review, locale);
  const drafted = await author(deps, client, owner, ask);
  if (!drafted.text) return { text: null, reached: drafted.reached };
  const judged = await critic(deps, client, owner, ask, [drafted.text.worked, drafted.text.cost, drafted.text.rule]);
  if (!judged.flagged) return { text: null, reached: true };
  return { text: keepReview(drafted.text, ask, judged.flagged), reached: true };
}

/* ------------------------------------------------------------------------------------------------- the store */

export const REVIEWS_COLLECTION = "futuresReviews" as const;

export const reviewKey = (wallet: string, day: string, offset: number, locale: ReviewLocale): string => `review:${wallet}:${day}:${offset}:${locale}`;

export type StoredReview = Readonly<{ day: string; figures: string; locale: ReviewLocale; worked: string; cost: string; rule: string; ruleBy: "model" | "code"; at: number }>;
type ReviewRow = StoredReview & Readonly<{ version: number }>;

const isRow = (value: unknown): value is ReviewRow => {
  const row = value as Partial<ReviewRow> | null | undefined;
  return !!row && Number.isSafeInteger(row.version) && typeof row.figures === "string" && typeof row.worked === "string" && typeof row.cost === "string" && typeof row.rule === "string" && (row.locale === "en" || row.locale === "uk");
};

const publicOf = (row: ReviewRow): StoredReview => ({ day: row.day, figures: row.figures, locale: row.locale, worked: row.worked, cost: row.cost, rule: row.rule, ruleBy: row.ruleBy, at: row.at });

/** The words kept for a wallet's day: whatever figures they were written for — the screen compares. */
export async function storedReview(store: GuardStore, wallet: string, day: string, offset: number, locale: ReviewLocale): Promise<StoredReview | null> {
  const found: unknown = await store
    .versioned<ReviewRow>(REVIEWS_COLLECTION)
    .get(reviewKey(wallet, day, offset, locale))
    .catch(() => null);
  return isRow(found) ? publicOf(found) : null;
}

/* ------------------------------------------------------------------------------------------------- the answers */

export type Failure = Readonly<{ ok: false; code: "MODEL_OFF" | "DAY_REFUSED" | "NOTHING_TO_REVIEW" | "PHOENIX_UNAVAILABLE" | "NOT_WRITTEN" | "QUESTION_REFUSED" | "AGENT_BUSY" | "AGENT_BUDGET_EXHAUSTED" | "UNAVAILABLE"; reason: string; credits?: string }>;

export type WriteInput = Readonly<{ day: string; offset: number; locale: ReviewLocale; acceptCredits: number | null; marks: unknown }>;
export type WriteAnswer = Readonly<{ ok: true; review: StoredReview; spent: number }> | Failure;

/**
 * The words of a wallet's day: the kept ones when they were written for the same figures (free), else written now at
 * the price the person was shown. The figures are read from Phoenix here, never taken from the browser.
 */
export async function writeReview(deps: ReviewDeps, wallet: string, input: WriteInput): Promise<WriteAnswer> {
  const nowMs = nowOf(deps);
  const client = modelOf(deps);
  if (!client || !deps.credits) return { ok: false, code: "MODEL_OFF", reason: "Words are not offered on this deployment." };
  if (!dayReviewable(input.day, input.offset, nowMs)) return { ok: false, code: "DAY_REFUSED", reason: `Only a day of the last ${REVIEW_DAYS_BACK} is reviewed.` };
  const review = await reviewOnServer(deps.read, input.day, input.offset, input.marks);
  if (review === "unavailable") return { ok: false, code: "PHOENIX_UNAVAILABLE", reason: "Phoenix did not answer; nothing was charged." };
  if (!review) return { ok: false, code: "NOTHING_TO_REVIEW", reason: "The day closed no trade." };
  const figures = figuresKey(review);
  const rows = deps.store.versioned<ReviewRow>(REVIEWS_COLLECTION);
  const key = reviewKey(wallet, input.day, input.offset, input.locale);
  const found: unknown = await rows.get(key).catch(() => undefined);
  const held = isRow(found) ? found : null;
  if (held && held.figures === figures) return { ok: true, review: publicOf(held), spent: 0 };
  const reservation = await reserveCall(deps.store, wallet, deps.budget, nowMs, { context: deps.credits, action: "tokenReport", acceptCredits: input.acceptCredits, idem: `futures-review:${input.day}:${figures}:${randomBytes(6).toString("hex")}` });
  if (!reservation.ok) return { ok: false, code: reservation.code, reason: reservation.reason, ...(reservation.credits ? { credits: reservation.credits } : {}) };
  try {
    const words = await writeWords(deps, client, wallet, review, input.locale).catch(() => ({ text: null, reached: true }));
    if (!words.text) {
      if (words.reached) await reservation.forgive();
      else await reservation.refund();
      return { ok: false, code: "NOT_WRITTEN", reason: "No words passed the checks; nothing was charged." };
    }
    const row: ReviewRow = { version: held ? held.version + 1 : 0, day: input.day, figures, locale: input.locale, ...words.text, at: nowMs };
    const kept = await rows.compareAndSet(key, held ? held.version : null, row).catch(() => false);
    if (!kept) {
      await reservation.forgive();
      return { ok: false, code: "UNAVAILABLE", reason: "The words could not be kept; nothing was charged." };
    }
    await reservation.charge();
    return { ok: true, review: publicOf(row), spent: reservation.credits };
  } finally {
    await reservation.release();
  }
}

export type CoachInput = Readonly<{ question: unknown; offset: number; locale: ReviewLocale; acceptCredits: number | null; marks: unknown }>;
/** `answer` null — the journal does not hold it (nothing was charged); `empty` — the period has no closed trade. */
export type CoachAnswer = Readonly<{ ok: true; answer: string | null; empty: boolean; spent: number }> | Failure;

/** One answer of the coach to a question about the person's own trades of the last `COACH_DAYS` days. */
export async function askCoach(deps: ReviewDeps, wallet: string, input: CoachInput): Promise<CoachAnswer> {
  const nowMs = nowOf(deps);
  const client = modelOf(deps);
  if (!client || !deps.credits) return { ok: false, code: "MODEL_OFF", reason: "Answers are not offered on this deployment." };
  const question = questionOf(input.question);
  if (!question || !Number.isInteger(input.offset) || Math.abs(input.offset) > 14 * 60) return { ok: false, code: "QUESTION_REFUSED", reason: "A question in words is needed." };
  const since = nowMs - COACH_DAYS * DAY_MS;
  const history = await historySince(deps.read, since);
  if (!history) return { ok: false, code: "PHOENIX_UNAVAILABLE", reason: "Phoenix did not answer; nothing was charged." };
  const closed = tripsOfHistory(history).closed.filter((trip) => (trip.closedAt as number) >= since);
  if (!closed.length) return { ok: true, answer: null, empty: true, spent: 0 };
  const ask = coachAsk({ closed, days: COACH_DAYS, orders: history.ordersFrom === null ? null : history.orders, marks: cleanMarks(input.marks, new Set(closed.map((trip) => trip.id))), locale: input.locale, question, offsetMin: input.offset });
  const reservation = await reserveCall(deps.store, wallet, deps.budget, nowMs, { context: deps.credits, action: "question", acceptCredits: input.acceptCredits, idem: `futures-coach:${randomBytes(8).toString("hex")}` });
  if (!reservation.ok) return { ok: false, code: reservation.code, reason: reservation.reason, ...(reservation.credits ? { credits: reservation.credits } : {}) };
  try {
    const env = deps.env ?? process.env;
    const call = await parseCall(client, TIMEOUT_MS, {
      model: modelFor("answer", env).name,
      task: "answer",
      safetyKey: safetyIdentifier(wallet),
      maxOutputTokens: 800,
      instructions: COACH,
      input: JSON.stringify(ask.packet),
      format: zodTextFormat(CoachSchema, "ryntra_futures_coach_v1"),
    });
    await receipt(deps, wallet, "coach", "answer", call, call.ok ? "ok" : call.outcome);
    const answer = call.ok ? keepAnswer(call.parsed, ask) : null;
    if (!answer) {
      if (call.ok || call.reached) await reservation.forgive();
      else await reservation.refund();
      return { ok: true, answer: null, empty: false, spent: 0 };
    }
    await reservation.charge();
    return { ok: true, answer, empty: false, spent: reservation.credits };
  } finally {
    await reservation.release();
  }
}
