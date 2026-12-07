/**
 * The brief in words on the server: a model call shared by everyone, free to them and paid by the deployment. The model
 * is the assistant's everyday one, from whichever provider the deployment names (`lib/assistant/models.ts`); it is
 * given only the round's figures that are the same for every asker (`readingAsk`), and what it writes passes
 * `keepReading` before anybody reads it.
 *
 * **One reading a language, kept in the store every instance shares.** The Guard store's `futuresReadings` holds one
 * row a language (`reading:<en|uk>`, replaced in place — the collection never grows). A row names the window it was
 * written in — ten minutes of the clock (`READING_WINDOW_MS`) — and the candidates it was written for, their symbols
 * and sides (`candidatesKey`). A new reading is written only when the window has passed or the candidates changed; until
 * then every asker on every instance is served the row. The row is claimed by one compare-and-set before the model is
 * asked, so instances that meet at the same moment make one call, not one each; a call that failed is not tried again
 * in its window. What a row holds is checked again against the round a person holds (`keepReading`): a paragraph whose
 * numbers are no longer that round's is not shown, and the screen's own sentence stands for it.
 *
 * **Its own ceiling.** A call is counted on the reading's own day (`calls:day`, `READING_DAY_CEILING`) and never on the
 * assistant's ceilings: no caller of this public read can spend what the assistant answers people with. Two languages
 * by 144 windows are 288 calls a day when the candidates hold still; 400 leaves room for a day on which they change,
 * and at 2,000 output tokens a call is a small, bounded cost.
 *
 * No model is asked when the brief read too little (`NOT_ENOUGH_READ`) or has no candidate: there is nothing to say.
 * It runs only where the deployment switched the assistant's model on (`RYNTRA_AGENT_MODEL_ENABLED=1` beside the
 * provider's key) and leaves a priced receipt. `RYNTRA_FUTURES_READING=closed` is its emergency stop. Off, late,
 * failed, refused, over its ceiling or the store silent — the screen's own sentences stand, and nothing a person
 * needs is missing.
 *
 * Server only. No key, no signature, no money moves here.
 */

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { resolveAgentBudgetConfig, writeReceipt } from "../agent/budget.ts";
import { parseCall, promptVersionOf, safetyIdentifier, type ResponsesParseClient } from "../agent/model.ts";
import { providerClient } from "../agent/providers.ts";
import { assistantProviderOf, modelFor, providerPrices, setProviderPrices } from "../assistant/models.ts";
import { withBoundedCasRetry, type GuardStore, type GuardVersionedCollection } from "../guard/store.ts";
import { FixedWindowLimiter, clientIp, type RateLimitDecision } from "../http-control.ts";
import { DAY_LIMIT, WHY_LIMIT, candidatesKey, keepReading, readingAsk, type Reading, type ReadingAsk, type ReadingLocale } from "./reading.ts";
import type { Brief } from "./types.ts";

/** The deployment pays for the shared reading; no wallet and no guest is charged for it. */
const PAYER = "system_futures_reading";
const TIMEOUT_MS = 15_000;

/** The emergency stop: `closed` — no model is asked, the screen's own sentences stand. Anything else — open. */
export const READING_FLAG = "RYNTRA_FUTURES_READING";

export const readingOpen = (env: Readonly<Record<string, string | undefined>>): boolean => env[READING_FLAG]?.trim().toLowerCase() !== "closed";

export const ReadingSchema = z
  .object({
    day: z.string(),
    candidates: z.array(z.object({ symbol: z.string(), why: z.string() }).strict()),
  })
  .strict();

/*
 * The instruction is the static prefix — the same bytes for every round — so the provider's cache serves it. It says
 * what the words are for and, at greater length, what they must not be: an answer that breaks any rule is thrown away.
 */
const INSTRUCTIONS = [
  "You write for Ryntra, a trading terminal on Solana, the words of a morning market brief for people who are learning to trade perpetual futures on Phoenix.",
  "A deterministic engine has already read every market, picked the candidates, and drafted a plan for each: a side, an entry zone, a stop where the idea is wrong, and a target. You explain; you do not decide.",
  "For each candidate write `why`: two short sentences in plain words — what the data shows (from its reasons) and what idea the plan follows (from its method, its side and where the price stands against the zone). Then write `day`: one sentence about the market as a whole from the counts — never about the reader, a list of theirs, or what to do.",
  "Rules, all of them enforced after you answer — an answer that breaks any one of them is thrown away:",
  "1. Use only the numbers given to you, each written as what it is: a price exactly as given; a move or a rate as a per cent with one or two decimals and the sign % (a fraction 0.0231 is 2.31%); a ratio with one decimal and × (2.4×); dollars short with one decimal ($52.3K); a count as a whole number. Never state any other number — not a count, a date, an approximation, a rounded price, a size or a multiple in words ('doubled', 'twice', 'a million'). The windows may be named in words: 'an hour', '24 hours'.",
  "2. Never give a command or advice: no buy, sell, enter, exit, hold, wait or hurry — not in the imperative, not as a suggestion, not as 'a good time' or 'worth'. Describe the plan as the plan: 'the plan waits at…', 'the idea is wrong below…'.",
  "3. Present tense only. Never predict or promise: no 'will', 'likely', 'expected', 'could rise', no chance or probability, not what the price is going to do, not what anyone makes. A level is where the price turned before, not where it turns next.",
  "4. No links, no other venues' names, no name for yourself other than Ryntra.",
  `5. Each \`why\` at most ${WHY_LIMIT} characters; \`day\` at most ${DAY_LIMIT}. Write in the language asked for: en — English, uk — Ukrainian (decimals with a comma).`,
  "6. One entry in `candidates` per symbol given, with the symbol exactly as given. If you cannot write a paragraph that obeys all of this, give an empty string for it.",
].join("\n");

export type ReadingDeps = Readonly<{
  store: GuardStore;
  env?: Readonly<Record<string, string | undefined>>;
  /** The Responses client; the tests give their own and nothing leaves the machine. */
  client?: ResponsesParseClient;
  now?: () => number;
}>;

/** The client of the deployment's provider, or null without its key. */
function clientOf(env: Readonly<Record<string, string | undefined>>): ResponsesParseClient | null {
  const provider = assistantProviderOf(env);
  if (provider !== "openai") {
    setProviderPrices(providerPrices(env));
    return providerClient(provider, env);
  }
  const apiKey = env.OPENAI_API_KEY?.trim();
  return apiKey ? (new OpenAI({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS }) as unknown as ResponsesParseClient) : null;
}

/** The client a reading may be asked of: none where the stop is on, no model is switched on, or its key is absent. */
function modelOf(deps: ReadingDeps): ResponsesParseClient | null {
  const env = deps.env ?? process.env;
  if (!readingOpen(env) || !resolveAgentBudgetConfig(env).modelEnabled) return null;
  return deps.client ?? clientOf(env);
}

/**
 * One call for one ask; null when no model may be asked or it gave nothing that passed. Never throws. It counts on no
 * ceiling by itself: `readingFor` counts the call on the reading's own day before it is made.
 */
export async function writeReading(ask: ReadingAsk, deps: ReadingDeps): Promise<Reading | null> {
  const env = deps.env ?? process.env;
  if (ask.candidates.length === 0) return null;
  const client = modelOf(deps);
  if (!client) return null;
  const nowMs = (deps.now ?? Date.now)();
  const call = await parseCall(client, TIMEOUT_MS, {
    model: modelFor("futures_today", env).name,
    task: "futures_today",
    safetyKey: safetyIdentifier(PAYER),
    /* Reasoning is billed inside the output: room for it and for five short paragraphs. */
    maxOutputTokens: 2_000,
    instructions: INSTRUCTIONS,
    input: JSON.stringify(ask),
    format: zodTextFormat(ReadingSchema, "ryntra_futures_reading_v1"),
  });
  await writeReceipt(deps.store, {
    owner: PAYER,
    sessionId: "futures:reading",
    turnId: `${ask.computedAt}:${ask.locale}`,
    model: call.model,
    promptVersion: promptVersionOf("futures_today"),
    task: "futures_today",
    tokens: call.usage,
    latencyMs: call.latencyMs,
    outcome: call.ok ? "ok" : call.outcome,
    at: new Date(nowMs).toISOString(),
  }).catch(() => null);
  if (!call.ok) return null;
  const parsed = ReadingSchema.safeParse(call.parsed);
  return parsed.success ? keepReading(parsed.data, ask) : null;
}

/* ------------------------------------------------------------------------------------------- the shared store */

export const READINGS_COLLECTION = "futuresReadings" as const;

/** A reading stands for this long on the clock; a new one is written sooner only when the candidates change. */
export const READING_WINDOW_MS = 10 * 60_000;

/** The most model calls the reading makes in a UTC day, on its own count. */
export const READING_DAY_CEILING = 400;

export const readingKey = (locale: ReadingLocale): string => `reading:${locale}`;
export const READING_CALLS_KEY = "calls:day";

/** The window a moment falls in. */
export const readingWindowOf = (now: number): number => Math.floor(now / READING_WINDOW_MS);

/**
 * A language's row: the window and the candidates it was written for and, once the model answered, what passed the
 * check. `written` false — an instance has claimed the window and is asking, or its call gave nothing.
 */
type ReadingRow = Readonly<{ version: number; window: number; candidates: string; written: boolean; day: string | null; why: Readonly<Record<string, string>> }>;

type CallsRow = Readonly<{ version: number; day: string; used: number }>;

const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

/** Counts one call on the reading's own day; false at the ceiling. */
async function takeCall(rows: GuardVersionedCollection<CallsRow>, now: number): Promise<boolean> {
  const day = utcDay(now);
  return withBoundedCasRetry<"taken" | "spent">(async () => {
    const held = await rows.get(READING_CALLS_KEY);
    const used = held && held.day === day && Number.isSafeInteger(held.used) && held.used > 0 ? held.used : 0;
    if (used >= READING_DAY_CEILING) return "spent";
    const next: CallsRow = { version: held ? held.version + 1 : 0, day, used: used + 1 };
    return (await rows.compareAndSet(READING_CALLS_KEY, held ? held.version : null, next)) ? "taken" : false;
  }).then((outcome) => outcome === "taken");
}

/** How many calls the reading has made today, for the tests and a status line. */
export async function readingCallsToday(store: GuardStore, now: number = Date.now()): Promise<number> {
  const held = await store.versioned<CallsRow>(READINGS_COLLECTION).get(READING_CALLS_KEY);
  return held && held.day === utcDay(now) ? held.used : 0;
}

/** A row's sentences as a person holding `ask`'s round may read them: checked again against that round's figures. */
function served(row: ReadingRow, ask: ReadingAsk): Reading | null {
  if (!row.written) return null;
  const reading = keepReading({ day: row.day ?? "", candidates: Object.entries(row.why).map(([symbol, why]) => ({ symbol, why })) }, ask);
  return reading.day === null && Object.keys(reading.why).length === 0 ? null : reading;
}

const isRow = (value: unknown): value is ReadingRow => {
  const row = value as Partial<ReadingRow> | null | undefined;
  return !!row && Number.isSafeInteger(row.version) && Number.isSafeInteger(row.window) && typeof row.candidates === "string" && typeof row.written === "boolean" && !!row.why && typeof row.why === "object";
};

/** The calls under way in this process, by language, window and candidates: askers of the same moment share one. */
const pending = new Map<string, Promise<Reading | null>>();

type ReadingBrief = Pick<Brief, "computedAt" | "candidates" | "verdict" | "markets" | "coverage">;

/** Whether a brief has anything a reading could say: it was read enough and holds a candidate. */
export const readingDue = (brief: Pick<Brief, "candidates" | "verdict" | "coverage">): boolean => brief.coverage.enough && brief.verdict?.code !== "NOT_ENOUGH_READ" && brief.candidates.length > 0;

async function readOrWrite(ask: ReadingAsk, deps: ReadingDeps): Promise<Reading | null> {
  const now = (deps.now ?? Date.now)();
  const window = readingWindowOf(now);
  const candidates = candidatesKey(ask);
  const rows = deps.store.versioned<ReadingRow>(READINGS_COLLECTION);
  const key = readingKey(ask.locale);
  const found: unknown = await rows.get(key);
  const held = isRow(found) ? found : null;
  /* A row that cannot be read is left as it is: no call is made over it. */
  if (found !== undefined && !held) return null;
  if (held && held.window === window && held.candidates === candidates) return served(held, ask);
  if (!modelOf(deps)) return null;
  /* The window is claimed before the model is asked: of the instances that meet here, one asks. */
  const claim: ReadingRow = { version: held ? held.version + 1 : 0, window, candidates, written: false, day: null, why: {} };
  if (!(await rows.compareAndSet(key, held ? held.version : null, claim))) return null;
  if (!(await takeCall(deps.store.versioned<CallsRow>(READINGS_COLLECTION), now))) return null;
  const reading = await writeReading(ask, deps);
  if (!reading) return null;
  await rows.compareAndSet(key, claim.version, { ...claim, version: claim.version + 1, written: true, day: reading.day, why: reading.why }).catch(() => false);
  return reading;
}

/**
 * The reading of a brief in a language: the row the store holds for this window and these candidates, checked against
 * the brief's own round; else one model call, shared by every asker of the moment and kept for the rest. Null — the
 * screen's own sentences stand. Never throws: a store that fails or does not answer is a reading that is not there.
 */
export function readingFor(brief: ReadingBrief, locale: ReadingLocale, deps: ReadingDeps): Promise<Reading | null> {
  if (!readingDue(brief)) return Promise.resolve(null);
  const ask = readingAsk(brief, locale);
  const key = `${locale}:${readingWindowOf((deps.now ?? Date.now)())}:${candidatesKey(ask)}:${ask.computedAt}`;
  const known = pending.get(key);
  if (known) return known;
  const work = readOrWrite(ask, deps)
    .catch(() => null)
    .finally(() => pending.delete(key));
  pending.set(key, work);
  return work;
}

/** For the tests: forget the calls under way. */
export function resetReadings(): void {
  pending.clear();
}

/* ------------------------------------------------------------------------------------------- one caller's share */

/**
 * The reading's own window for one address, beside the reads' shared one: the screen asks once for a brief and a
 * language, so a dozen a minute is more than a person pressing «Analyse» and less than a loop.
 */
const READING_LIMITER = new FixedWindowLimiter({ limit: 12, windowMs: 60_000, maxKeys: 5_000 });

export function consumeReadingRequest(headers: Headers): RateLimitDecision {
  return READING_LIMITER.consume(`futures-reading:${clientIp(headers)}`);
}
