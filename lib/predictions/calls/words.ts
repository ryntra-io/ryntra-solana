/**
 * The call's words, EN and UK: a title — the question with the agent's chance — and one line of why. The template
 * writes them from the call's own numbers; a model may write them instead (`./words.server.ts`), and `wordsKeep` keeps
 * a model's words only when every number in them is one of the call's own, no line is longer than its room, and no word
 * promises a profit. Without a model's key the template stands: a call never waits for words.
 */

import type { CallPlan } from "./engine.ts";

export type CallLocale = "en" | "uk";
export type CallLine = Readonly<{ title: string; why: string }>;
export type CallWords = Readonly<{ en: CallLine; uk: CallLine; by: "model" | "template" }>;

export const TITLE_LIMIT = 90;
export const WHY_LIMIT = 160;

const hhmm = (at: number) => new Date(at * 1000).toISOString().slice(11, 16);
const pct = (fraction: number, digits = 1) => (fraction * 100).toFixed(digits);
const comma = (text: string) => text.replace(".", ",");
export const usd = (price: number) => (price >= 1000 ? price.toFixed(0) : price >= 1 ? price.toFixed(2) : price.toPrecision(4));

/** The numbers a call's words may say, as each may be written (a point or a comma). */
export function allowedNumbers(plan: CallPlan): Set<string> {
  const { inputs, rule } = plan;
  const raw = [rule.threshold, String(Math.round(plan.chanceBps / 100)), hhmm(rule.at).slice(0, 2), hhmm(rule.at).slice(3), usd(inputs.price), pct(inputs.volatilityDay)];
  if (inputs.move24h !== null) raw.push(pct(Math.abs(inputs.move24h)));
  if (inputs.fundingAnnualPercent !== null) raw.push(Math.abs(inputs.fundingAnnualPercent).toFixed(1));
  const out = new Set<string>();
  for (const text of raw) {
    out.add(text);
    out.add(comma(text));
    out.add(text.replace(/\.0+$/, ""));
  }
  return out;
}

const PROMISE = /(guarantee|sure thing|no[- ]risk|easy money|\bx\d{2,}|to the moon|гарант|без ризику|легкі гроші)/i;

/** Why the words are not the call's own; null when they are. */
export function wordsProblem(line: CallLine, plan: CallPlan): string | null {
  if (!line.title.trim() || !line.why.trim()) return "empty";
  if (line.title.length > TITLE_LIMIT || line.why.length > WHY_LIMIT) return "too long";
  if (PROMISE.test(line.title) || PROMISE.test(line.why)) return "a promise";
  const allowed = allowedNumbers(plan);
  for (const number of `${line.title} ${line.why}`.match(/\d+(?:[.,]\d+)?/g) ?? []) if (!allowed.has(number)) return `the number ${number} is not the call's`;
  return null;
}

/** The template's words — the call's own numbers, nothing else. */
export function templateWords(plan: CallPlan): CallWords {
  const { rule, inputs } = plan;
  const chance = Math.round(plan.chanceBps / 100);
  const time = hhmm(rule.at);
  const above = rule.kind === "price_above";
  const vol = pct(inputs.volatilityDay);
  return {
    by: "template",
    en: {
      title: `${rule.asset} ${above ? "above" : "below"} $${rule.threshold} at ${time} UTC? Agent: ${chance}%`,
      why: `${rule.asset} is $${usd(inputs.price)} now; it swings about ${vol}% a day.`,
    },
    uk: {
      title: `${rule.asset} ${above ? "вище" : "нижче"} $${comma(rule.threshold)} о ${time} UTC? Агент: ${chance} %`,
      why: `${rule.asset} зараз $${comma(usd(inputs.price))}; за день ходить приблизно на ${comma(vol)} %.`,
    },
  };
}

/** A model's words where they pass, the template's otherwise — per language. */
export function wordsKeep(model: Readonly<{ en: CallLine; uk: CallLine }> | null, plan: CallPlan): CallWords {
  const template = templateWords(plan);
  if (!model) return template;
  const en = wordsProblem(model.en, plan) === null ? model.en : template.en;
  const uk = wordsProblem(model.uk, plan) === null ? model.uk : template.uk;
  return { en, uk, by: en === model.en || uk === model.uk ? "model" : "template" };
}
