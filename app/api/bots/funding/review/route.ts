import { z } from "zod";

import { consumeAgentControlRequest, readAgentControlJson } from "@/lib/agent-control/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { reviewFundingEntry, reviewFundingExit } from "@/lib/bots/funding/service.server";
import { privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);

const RulesSchema = z
  .object({
    fundingFloorAnnualPct: z.number().finite().min(-5_000).max(5_000),
    maxBasisBps: z.number().finite().positive().max(50_000),
    minMarginBufferPct: z.number().finite().positive().lt(100),
    slippageBps: z.number().int().min(1).max(9_900),
  })
  .strict();

const EntrySchema = z
  .object({
    action: z.literal("entry"),
    owner: Base58,
    symbol: z.string().regex(/^[A-Za-z0-9]{1,20}$/),
    notionalUsd: z.number().finite().min(1),
    leverage: z.number().finite().min(1).max(100),
    termDays: z.number().int().min(1),
    rules: RulesSchema,
  })
  .strict();

const ExitSchema = z
  .object({
    action: z.enum(["exit", "unwind"]),
    owner: Base58,
    positionId: z.string().min(4).max(80),
    slippageBps: z.number().int().min(1).max(9_900).optional(),
  })
  .strict();

const BodySchema = z.discriminatedUnion("action", [EntrySchema, ExitSchema]);

export async function POST(request: Request) {
  const json = await readAgentControlJson(request);
  if (!json.ok) {
    return Response.json({ ok: false, error: { code: json.code, message: "Invalid JSON body." } }, { status: json.status, headers: privateNoStoreHeaders() });
  }
  const parsed = BodySchema.safeParse(json.value);
  if (!parsed.success) {
    return Response.json({ ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid funding review request." } }, { status: 400, headers: privateNoStoreHeaders() });
  }

  /* Exits and unwinds are never rate-limited or blocked by entry throttles. */
  const isEntry = parsed.data.action === "entry";
  let headers: Record<string, string> = privateNoStoreHeaders();
  if (isEntry) {
    const rate = consumeAgentControlRequest(request.headers);
    headers = { ...headers, ...rateLimitHeaders(rate) };
    if (!rate.allowed) {
      return Response.json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429, headers });
    }
  }

  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  if (parsed.data.owner !== proof.address) {
    return Response.json({ ok: false, error: { code: "WALLET_MISMATCH", message: "Proven wallet does not match owner." } }, { status: 403, headers });
  }

  if (parsed.data.action === "entry") {
    const res = await reviewFundingEntry(parsed.data);
    if (!res.ok) {
      return Response.json(
        { ok: false, error: { code: res.code, message: res.reason, ...(res.economics ? { economics: res.economics } : {}) } },
        { status: res.status, headers },
      );
    }
    return Response.json(res, { headers });
  }

  const res = await reviewFundingExit(parsed.data);
  if (!res.ok) {
    return Response.json({ ok: false, error: { code: res.code, message: res.reason } }, { status: res.status, headers });
  }
  return Response.json(res, { headers });
}
