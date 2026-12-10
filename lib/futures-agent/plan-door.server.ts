/**
 * The door of «Trade from the day's plan» (`/api/agents/futures/plan`): her futures agent's plan mode and its price
 * check's gap, set by her proven wallet for her own agent only.
 *
 * `POST {owner, policy, plan: {on, riskUsd, gapPercent}}`. The proof is the one for a mutation (`requireWalletProof(…,
 * "mutation")`): the phone's bearer, or the browser's proof the wallet signed. A browser's request comes from this site.
 * The record is read and written for the proven address — never one a request names. Nothing is built, signed or moved:
 * the agent keeps the authority she signed when she started it, and these settings only say how it picks its entries
 * inside it. Her stop never passes through here.
 */

import { consumeAgentControlRequest, readAgentControlJson } from "../agent-control/http.ts";
import type { ProveRead } from "../bots/agents-door.server.ts";
import type { GuardStore } from "../guard/store.ts";
import { privateNoStoreHeaders, rateLimitHeaders, type RateLimitDecision } from "../http-control.ts";
import { mutationOriginAllowed } from "../security.ts";
import { planModeRefusal, type PlanMode } from "./plan-mode.ts";
import { readOne, saveRecord } from "./service.server.ts";

const Base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;

const proveFromSession: ProveRead = async (request) => (await import("../api/v1/proof.ts")).requireWalletProof(request, "mutation");

const headersOf = (rate: RateLimitDecision): Record<string, string> => ({ ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) });
const refuse = (status: number, code: string, message: string, rate: RateLimitDecision): Response => Response.json({ error: { code, message } }, { status, headers: headersOf(rate) });

/** The settings as asked: each field of its own type, or null. */
function planAsked(value: unknown): PlanMode | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.on !== "boolean" || typeof raw.gapPercent !== "number") return null;
  if (raw.riskUsd !== null && typeof raw.riskUsd !== "number") return null;
  return { on: raw.on, riskUsd: raw.riskUsd as number | null, gapPercent: raw.gapPercent };
}

export async function answerPlanMode(request: Request, deps: Readonly<{ store: () => GuardStore; prove?: ProveRead; now?: () => number }>): Promise<Response> {
  const rate = consumeAgentControlRequest(request.headers);
  if (!rate.allowed) return refuse(429, "RATE_LIMITED", "Too many requests.", rate);
  if (request.headers.get("authorization") === null && !mutationOriginAllowed(request.url, request.headers.get("origin"), request.headers.get("sec-fetch-site"))) {
    return refuse(403, "FORBIDDEN_ORIGIN", "Agent settings must be changed from this site.", rate);
  }
  const body = await readAgentControlJson(request);
  if (!body.ok) return refuse(body.status, body.code, "The request body was not accepted.", rate);
  const value = body.value && typeof body.value === "object" && !Array.isArray(body.value) ? (body.value as Record<string, unknown>) : {};
  const owner = typeof value.owner === "string" ? value.owner : "";
  const policy = typeof value.policy === "string" ? value.policy : "";
  if (!Base58.test(owner) || !Base58.test(policy)) return refuse(400, "VALIDATION_ERROR", "Not an address.", rate);
  const plan = planAsked(value.plan);
  if (!plan) return refuse(400, "VALIDATION_ERROR", "The settings were not understood.", rate);
  const refusal = planModeRefusal(plan);
  if (refusal) return refuse(422, "VALIDATION_ERROR", refusal, rate);
  const proof = await (deps.prove ?? proveFromSession)(request);
  if (!proof.ok) return refuse(proof.response.status || 401, "UNAUTHORIZED", "No proven wallet: sign in with the wallet first.", rate);
  if (proof.address !== owner) return refuse(403, "WALLET_MISMATCH", "The session's wallet is not this wallet.", rate);
  const store = deps.store();
  const record = await readOne(store, proof.address, policy).catch(() => null);
  if (!record) return refuse(404, "NOT_FOUND", "No such agent.", rate);
  if (record.status === "done") return refuse(409, "DONE", "This agent has finished.", rate);
  await saveRecord(store, { ...record, plan });
  return Response.json({ policy, plan }, { headers: headersOf(rate) });
}
