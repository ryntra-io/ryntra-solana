/**
 * Pure validation gate for the one-sentence `watch_explain` context appended to a futures day-list alert.
 *
 * The deterministic engine decides whether a signal fired and writes the factual figure sentence.
 * The model may add at most one sentence of context — and any output that invents a number not present in the
 * engine's facts, advises buying/selling/closing, promises a price outcome, embeds a link, names another persona,
 * or repeats the engine's sentence is dropped cleanly so the factual engine sentence stands alone.
 */

import type { DayListSignal } from "./day-list-evaluate.ts";
import type { WatchLocale } from "./rules.ts";

export const DAY_EXPLAIN_LIMIT = 220;

export type DayExplainRefusal =
  | "empty"
  | "too_long"
  | "many_sentences"
  | "figure_not_read"
  | "advice"
  | "command"
  | "promise"
  | "link"
  | "persona"
  | "repeats";

export type DayExplainAsk = Readonly<{
  locale: WatchLocale;
  signal: DayListSignal;
  /** The engine's own factual sentence; the model must add context rather than repeat it. */
  said: string;
}>;

export type DayListExplainer = (ask: DayExplainAsk) => Promise<string | null>;

const NUMBER = /-?\d+(?:[.,]\d+)?/g;

const COMMAND =
  /(?:(?:^|[,;:—–]\s*)(?:buy|sell|exit|enter|hold|hedge|close|take|dump|add|trim|cut|open|купи|купіть|купуй|продай|продайте|продавай|тримай|заходь|виходь|фіксуй|докупи|закрий|зменш|відкрий)|(?:^|[,;:—–]\s*)(?:long|short)\s+(?:now|here|it|this|[A-Z]{2,10})|\b(?:time to|go|better)\s+(?:buy|sell|long|short|close|exit|enter|hedge)|пора\s+(?:купувати|купити|продавати|продати|закривати|виходити|заходити))(?![\p{L}\p{N}_])/iu;

const ADVICE =
  /(?:you (?:should|must|may want to|might want to|could)|it (?:is|'s) (?:worth|a good time|the moment)|(?:good|right|best) (?:time|moment|entry|exit)|consider (?:buying|selling|hedging|closing|exiting|opening)|take (?:some )?profits?|worth (?:buying|selling|a look|considering)|варто|слід\s+(?:купити|продати|тримати|закрити|відкрити)|раджу|рекомендую|краще\s+(?:купити|продати|вийти|зайти|закрити)|є\s+сенс\s+(?:купити|продати|закрити))/iu;

const PROMISE =
  /(?:will (?:bounce|break|rally|dump|drop|rise|fall|pump|liquidate|hit|reach|reverse)|is (?:certain|guaranteed|bound) to|guarantee|no doubt|surely|definitely|обов['’]язково\s+(?:відіб['’]ється|проб['’]є|зросте|впаде)|гарантован|напевно\s+(?:зросте|впаде)|безумовно|точно\s+(?:зросте|впаде|проб['’]є))/iu;

const LINK = /(?:https?:\/\/|www\.|\bt\.me\/|\b[a-z0-9-]{2,}\.(?:com|io|xyz|co|net|org|app|market|markets|fun|trade|gg|ai)\b)/i;

const PERSONA = /(?<![\p{L}\p{N}])(?:ryn|gpt|chatgpt|claude|assistant\s+name|ai\s+model)(?![\p{L}\p{N}])/iu;

const SENTENCE_END = /[.!?]\s+[\p{Lu}\p{N}]/u;

const normaliseNumber = (token: string): number | null => {
  const value = Number(token.replace(",", "."));
  return Number.isFinite(value) ? value : null;
};

/** Every numeric representation grounded in the signal's engine facts (raw, rounded, short-scale K/M, and absolute). */
export function allowedDayFigures(signal: DayListSignal): readonly number[] {
  const out = new Set<number>();
  const add = (value: number) => {
    if (!Number.isFinite(value)) return;
    out.add(value);
    out.add(Math.abs(value));
    out.add(Math.round(value));
    out.add(Math.round(Math.abs(value)));
    out.add(Number(value.toFixed(1)));
    out.add(Number(Math.abs(value).toFixed(1)));
    out.add(Number(value.toFixed(2)));
    out.add(Number(Math.abs(value).toFixed(2)));
    if (Math.abs(value) >= 1_000) {
      add(value / 1_000);
    }
    if (Math.abs(value) >= 1_000_000) {
      add(value / 1_000_000);
    }
  };
  for (const value of Object.values(signal.facts)) {
    if (typeof value === "number") add(value);
  }
  return [...out];
}

function figuresGrounded(text: string, figures: readonly number[]): boolean {
  for (const match of text.matchAll(NUMBER)) {
    const value = normaliseNumber(match[0]);
    if (value === null) continue;
    const ok = figures.some(
      (fig) =>
        fig === value ||
        (fig !== 0 && Math.abs(fig - value) / Math.abs(fig) <= 0.025) ||
        Math.abs(fig - value) <= 0.02,
    );
    if (!ok) return false;
  }
  return true;
}

function repeatsEngine(text: string, said: string): boolean {
  const words = (value: string) =>
    value
      .toLowerCase()
      .split(/[^\p{L}\p{N}$%]+/u)
      .filter((w) => w.length > 2);
  const mine = words(said);
  if (mine.length < 6) return false;
  const runs = new Set<string>();
  for (let i = 0; i + 5 <= mine.length; i += 1) runs.add(mine.slice(i, i + 5).join(" "));
  const theirs = words(text);
  for (let i = 0; i + 5 <= theirs.length; i += 1) {
    if (runs.has(theirs.slice(i, i + 5).join(" "))) return true;
  }
  return false;
}

export function keepDayListExplanation(
  sentence: string,
  ask: DayExplainAsk,
): Readonly<{ ok: true; text: string }> | Readonly<{ ok: false; refusal: DayExplainRefusal }> {
  const text = sentence.replace(/\s+/g, " ").trim();
  if (text.length === 0 || !/[\p{L}]/u.test(text)) return { ok: false, refusal: "empty" };
  if (text.length > DAY_EXPLAIN_LIMIT) return { ok: false, refusal: "too_long" };
  if (SENTENCE_END.test(text)) return { ok: false, refusal: "many_sentences" };
  if (LINK.test(text)) return { ok: false, refusal: "link" };
  if (PERSONA.test(text)) return { ok: false, refusal: "persona" };
  if (COMMAND.test(text)) return { ok: false, refusal: "command" };
  if (ADVICE.test(text)) return { ok: false, refusal: "advice" };
  if (PROMISE.test(text)) return { ok: false, refusal: "promise" };
  if (!figuresGrounded(text, allowedDayFigures(ask.signal))) return { ok: false, refusal: "figure_not_read" };
  if (repeatsEngine(text, ask.said)) return { ok: false, refusal: "repeats" };
  return { ok: true, text: /[.!?]$/.test(text) ? text : `${text}.` };
}
