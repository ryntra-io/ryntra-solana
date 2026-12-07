/**
 * The call's words by a model — the same provider and receipts the futures brief's reading uses
 * (`lib/futures-brief/reading.server.ts`). Without a model's key, with the model switched off, or with
 * `RYNTRA_FUTURES_READING=closed`, the template's words stand (`./words.ts`). Never throws: a call never waits for words.
 */

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { resolveAgentBudgetConfig, writeReceipt } from "../../agent/budget.ts";
import { parseCall, promptVersionOf, safetyIdentifier, type ResponsesParseClient } from "../../agent/model.ts";
import { providerClient } from "../../agent/providers.ts";
import { assistantProviderOf, modelFor, providerPrices, setProviderPrices } from "../../assistant/models.ts";
import { readingOpen } from "../../futures-brief/reading.server.ts";
import type { GuardStore } from "../../guard/store.ts";
import type { CallPlan } from "./engine.ts";
import { allowedNumbers, TITLE_LIMIT, WHY_LIMIT, wordsKeep, type CallWords } from "./words.ts";

const PAYER = "system_pari_calls";
const TIMEOUT_MS = 15_000;

const Line = z.object({ title: z.string(), why: z.string() }).strict();
export const CallWordsSchema = z.object({ en: Line, uk: Line }).strict();

const INSTRUCTIONS = [
  "You write, for Ryntra's trading terminal on Solana, the two lines of the agent's daily call: a yes-or-no question on a price at a minute, with the agent's chance.",
  "The engine already chose the asset, the threshold, the minute and the chance. You only word them.",
  `title: the question and the agent's chance, at most ${TITLE_LIMIT} characters. why: one sentence on what the figures show, at most ${WHY_LIMIT} characters.`,
  "Use only the numbers given, written as given; never another number. Never promise or advise: no profit, nothing easy or sure, no buy or sell. Write en in English and uk in Ukrainian (decimals with a comma).",
].join("\n");

export type WordsDeps = Readonly<{ store: GuardStore; env?: Readonly<Record<string, string | undefined>>; client?: ResponsesParseClient | null }>;

function clientOf(env: Readonly<Record<string, string | undefined>>): ResponsesParseClient | null {
  const provider = assistantProviderOf(env);
  if (provider !== "openai") {
    setProviderPrices(providerPrices(env));
    return providerClient(provider, env);
  }
  const apiKey = env.OPENAI_API_KEY?.trim();
  return apiKey ? (new OpenAI({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS }) as unknown as ResponsesParseClient) : null;
}

export async function callWords(plan: CallPlan, n: number, deps: WordsDeps): Promise<CallWords> {
  const env = deps.env ?? process.env;
  try {
    const client = deps.client === undefined ? (readingOpen(env) && resolveAgentBudgetConfig(env).modelEnabled ? clientOf(env) : null) : deps.client;
    if (!client) return wordsKeep(null, plan);
    const call = await parseCall(client, TIMEOUT_MS, {
      model: modelFor("futures_today", env).name,
      task: "futures_today",
      safetyKey: safetyIdentifier(PAYER),
      maxOutputTokens: 800,
      instructions: INSTRUCTIONS,
      input: JSON.stringify({
        asset: plan.rule.asset,
        kind: plan.rule.kind,
        threshold: plan.rule.threshold,
        minuteUtc: new Date(plan.rule.at * 1000).toISOString().slice(11, 16),
        chancePercent: Math.round(plan.chanceBps / 100),
        numbers: [...allowedNumbers(plan)],
      }),
      format: zodTextFormat(CallWordsSchema, "ryntra_pari_call_v1"),
    });
    await writeReceipt(deps.store, {
      owner: PAYER,
      sessionId: "pari:calls",
      turnId: `call:${n}`,
      model: call.model,
      promptVersion: promptVersionOf("futures_today"),
      task: "futures_today",
      tokens: call.usage,
      latencyMs: call.latencyMs,
      outcome: call.ok ? "ok" : call.outcome,
      at: new Date().toISOString(),
    }).catch(() => null);
    if (!call.ok) return wordsKeep(null, plan);
    const parsed = CallWordsSchema.safeParse(call.parsed);
    return wordsKeep(parsed.success ? parsed.data : null, plan);
  } catch {
    return wordsKeep(null, plan);
  }
}
