import { z } from "zod";

import { creditsContextForWallet } from "@/app/api/v1/agent/runtime";
import { resolveAgentBudgetConfig } from "@/lib/agent/budget";
import { creditsDeps } from "@/lib/assistant/credits/runtime.server";
import { priceOf } from "@/lib/assistant/credits/prices";
import type { CreditAction } from "@/lib/assistant/credits/prices";
import { serverPages } from "@/lib/futures-journal/card.server";
import { reviewOpen, type Failure, type ReviewDeps } from "@/lib/futures-journal/review.server";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { storeSurvivesColdStart } from "@/lib/guard/store";

/** What the journal's review and coach routes share: the deps for a proven wallet, the price shown, a refusal's answer. */

export const NO_STORE = { "cache-control": "private, no-store" } as const;
export const LOCALE = z.enum(["en", "uk"]);
export const OFFSET = z.number().int().min(-840).max(840);
export const ACCEPT = z.number().int().min(0).max(100_000).nullable();
/** Which trades came from the list for the day, by trade: the server keeps only marks of trades it read itself. */
export const MARKS = z.record(z.string().max(160), z.enum(["list", "off"])).optional();

const STATUS: Readonly<Record<Failure["code"], number>> = {
  MODEL_OFF: 503,
  DAY_REFUSED: 400,
  NOTHING_TO_REVIEW: 404,
  PHOENIX_UNAVAILABLE: 503,
  NOT_WRITTEN: 422,
  QUESTION_REFUSED: 400,
  AGENT_BUSY: 429,
  AGENT_BUDGET_EXHAUSTED: 402,
  UNAVAILABLE: 503,
};

export const refusal = (failure: Failure, headers: Record<string, string> = {}): Response =>
  Response.json({ error: { code: failure.code, message: failure.reason, ...(failure.credits ? { credits: failure.credits } : {}) } }, { status: STATUS[failure.code], headers: { ...NO_STORE, ...headers } });

export const limited = (headers: Record<string, string>): Response =>
  Response.json({ error: { code: "RATE_LIMITED", message: "Too many in a minute; try again shortly." } }, { status: 429, headers: { ...NO_STORE, ...headers } });

/** Where words may be kept and credits held: a store that takes writes and outlives a cold start. */
export function durable(): boolean {
  const guard = getGuardRuntime();
  return guard.writes.allowed && storeSurvivesColdStart(guard.store);
}

/** The deps for the proven wallet: its credits, the server's own read of its history, the deployment's model. */
export async function reviewDepsFor(owner: string): Promise<ReviewDeps> {
  const guard = getGuardRuntime();
  const credits = await creditsContextForWallet(owner, Date.now()).catch(() => null);
  return { store: guard.store, budget: resolveAgentBudgetConfig(process.env), credits, read: serverPages(owner), canWrite: durable() };
}

/** What an action's words cost here, for anyone looking: null — none are offered on this deployment. */
export function offeredPrice(action: CreditAction): number | null {
  const credits = creditsDeps(null);
  if (!credits || !reviewOpen(process.env) || !resolveAgentBudgetConfig(process.env).modelEnabled || !durable()) return null;
  return priceOf(credits.config, action);
}
