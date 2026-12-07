/**
 * One-sentence `watch_explain` model helper for futures day-list signals.
 *
 * Lives outside `lib/assistant/watch/` so the deterministic watch directory stays free of model/provider imports.
 * Uses the deployment's configured assistant provider (`openai` / `anthropic` / `openrouter`) and
 * `modelFor("watch_explain")`, initializes non-OpenAI provider pricing, accounts against `reserveScheduledCall`,
 * writes priced receipts, caches per distinct market signal within a pass, and validates every returned sentence
 * through `keepDayListExplanation`. For `near_liquidation`, private liquidation prices are stripped BEFORE prompt
 * construction and validation so zero private position data ever reaches a provider or another wallet's cache.
 */

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { reserveScheduledCall, resolveAgentBudgetConfig, writeReceipt } from "../agent/budget.ts";
import { parseCall, promptVersionOf, safetyIdentifier, type ResponsesParseClient } from "../agent/model.ts";
import { providerClient } from "../agent/providers.ts";
import type { GuardStore } from "../guard/store.ts";
import { assistantProviderOf, modelFor, PROVIDER_KEY_ENV, providerPrices, setProviderPrices } from "./models.ts";
import {
  DAY_EXPLAIN_LIMIT,
  keepDayListExplanation,
  type DayExplainAsk,
  type DayListExplainer,
} from "./watch/day-list-explain.ts";

const PAYER = "system_watch";
const TIMEOUT_MS = 10_000;

const ExplanationSchema = z.object({ sentence: z.string() }).strict();

const INSTRUCTIONS = [
  "You write one concise context sentence for Ryntra, a professional Solana perpetuals terminal.",
  "A deterministic engine has already detected a signal on a futures market from the user's day list and written a factual sentence stating the exact numbers. Your sentence is placed right beside it.",
  "Explain briefly what this change means mechanically (e.g. what a level test, volume surge, funding sign flip, or liquidation proximity implies structurally for market mechanics or risk), without steering the trader.",
  "Strict rules — breaking any rule drops the sentence:",
  "1. Use ONLY numbers explicitly present in `facts` (or no numbers at all). Never invent or estimate any new number.",
  "2. Never advise or command: no buy, sell, long, short, close, open, hold, hedge, cut, or 'worth considering'.",
  "3. Never predict or promise future price direction.",
  "4. Never repeat the `already_said` sentence verbatim.",
  "5. No links, no external venues, no persona name other than Ryntra.",
  `6. Exactly one sentence, <= ${DAY_EXPLAIN_LIMIT} characters, in the requested language (en or uk).`,
  "If you have nothing useful to add within all rules, return an empty string.",
].join("\n");

function resolveClient(env: Readonly<Record<string, string | undefined>>): Readonly<{ client: ResponsesParseClient; model: string }> | null {
  const provider = assistantProviderOf(env);
  setProviderPrices(providerPrices(env));
  const model = modelFor("watch_explain", env, provider).name;
  if (provider === "openai") {
    const apiKey = env[PROVIDER_KEY_ENV.openai]?.trim();
    if (!apiKey) return null;
    return { client: new OpenAI({ apiKey, maxRetries: 0, timeout: TIMEOUT_MS }) as unknown as ResponsesParseClient, model };
  }
  const client = providerClient(provider, env);
  return client ? { client, model } : null;
}

export type DayListExplainerDeps = Readonly<{
  store: GuardStore;
  env?: Readonly<Record<string, string | undefined>>;
  client?: ResponsesParseClient;
  modelName?: string;
  runId?: string;
  now?: () => number;
}>;

export function createDayListExplainer(deps: DayListExplainerDeps): DayListExplainer | null {
  const env = deps.env ?? process.env;
  const budget = resolveAgentBudgetConfig(env);
  if (!budget.modelEnabled) return null;
  const resolved = deps.client
    ? { client: deps.client, model: deps.modelName ?? modelFor("watch_explain", env).name }
    : resolveClient(env);
  if (!resolved) return null;

  const runId = deps.runId ?? `dlx_${Date.now().toString(16)}`;
  const clock = deps.now ?? Date.now;
  const cache = new Map<string, Promise<string | null>>();

  const explainOnce = async (ask: DayExplainAsk): Promise<string | null> => {
    const nowMs = clock();
    const reserved = await reserveScheduledCall(deps.store, budget, nowMs).catch(() => null);
    if (!reserved || !reserved.ok) return null;
    /* Never send a trader's private liquidation price or exact distance to an external model or shared cache. */
    const publicAsk: DayExplainAsk =
      ask.signal.kind === "near_liquidation"
        ? {
            locale: ask.locale,
            said: "",
            signal: {
              ...ask.signal,
              facts: {
                tierPct: ask.signal.facts.tierPct ?? null,
                side: ask.signal.facts.side ?? null,
              },
            },
          }
        : ask;
    const call = await parseCall(resolved.client, TIMEOUT_MS, {
      model: resolved.model,
      task: "watch_explain",
      safetyKey: safetyIdentifier(PAYER),
      maxOutputTokens: 320,
      instructions: INSTRUCTIONS,
      input: JSON.stringify({
        locale: publicAsk.locale,
        market: publicAsk.signal.symbol,
        signal_kind: publicAsk.signal.kind,
        facts: publicAsk.signal.facts,
        already_said: publicAsk.said.slice(0, 320),
      }),
      format: zodTextFormat(ExplanationSchema, "ryntra_day_watch_explain_v1"),
    });
    await writeReceipt(deps.store, {
      owner: PAYER,
      sessionId: "futures:day-watch",
      turnId: runId,
      model: call.model,
      promptVersion: promptVersionOf("watch_explain"),
      task: "watch_explain",
      tokens: call.usage,
      latencyMs: call.latencyMs,
      outcome: call.ok ? "ok" : call.outcome,
      at: new Date(nowMs).toISOString(),
    }).catch(() => null);
    if (!call.ok) {
      if (!call.reached) await reserved.refund().catch(() => undefined);
      return null;
    }
    const parsed = ExplanationSchema.safeParse(call.parsed);
    if (!parsed.success) return null;
    /* Validate against `publicAsk` so shared `near_liquidation` explanations can never echo private prices. */
    const checked = keepDayListExplanation(parsed.data.sentence, publicAsk);
    return checked.ok ? checked.text : null;
  };

  return (ask: DayExplainAsk): Promise<string | null> => {
    /* Share one model explanation across all wallets watching the same public market signal in this pass. */
    const cacheKey =
      ask.signal.kind === "near_liquidation"
        ? `${ask.locale}:liq:${ask.signal.symbol}:${String(ask.signal.facts.tierPct ?? "")}:${String(ask.signal.facts.side ?? "")}`
        : `${ask.locale}:${ask.signal.symbol}:${ask.signal.kind}:${JSON.stringify(ask.signal.facts)}`;
    const existing = cache.get(cacheKey);
    if (existing) return existing;
    const promise = explainOnce(ask);
    cache.set(cacheKey, promise);
    return promise;
  };
}
