import { z } from "zod";

import { consumeAgentControlRequest, readAgentControlJson } from "@/lib/agent-control/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { closeShadowPosition, createShadowPosition, listFundingPositionsWithValuation } from "@/lib/bots/funding/service.server";
import { privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);

const RulesSchema = z
  .object({
    fundingFloorAnnualPct: z.number().finite().min(-5_000).max(5_000),
    maxBasisBps: z.number().finite().positive().max(50_000),
    minMarginBufferPct: z.number().finite().positive().lt(100),
    slippageBps: z.number().int().min(1).max(9_900),
  })
  .strict();

const CreateShadowSchema = z
  .object({
    owner: Base58,
    symbol: z.string().regex(/^[A-Za-z0-9]{1,20}$/),
    notionalUsd: z.number().finite().min(1),
    leverage: z.number().finite().min(1).max(100),
    termDays: z.number().int().min(1),
    rules: RulesSchema,
  })
  .strict();

const CloseShadowSchema = z
  .object({
    owner: Base58,
    positionId: z.string().min(4).max(80),
  })
  .strict();

export async function GET(request: Request) {
  const rate = consumeAgentControlRequest(request.headers);
  const headers = { ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) };
  if (!rate.allowed) {
    return Response.json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429, headers });
  }
  const proof = await requireWalletProof(request, "read");
  if (!proof.ok) return proof.response;
  const positions = await listFundingPositionsWithValuation(proof.address);
  return Response.json({ ok: true, owner: proof.address, positions }, { headers });
}

export async function POST(request: Request) {
  const rate = consumeAgentControlRequest(request.headers);
  const headers = { ...privateNoStoreHeaders(), ...rateLimitHeaders(rate) };
  if (!rate.allowed) {
    return Response.json({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests." } }, { status: 429, headers });
  }
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const json = await readAgentControlJson(request);
  if (!json.ok) {
    return Response.json({ ok: false, error: { code: json.code, message: "Invalid JSON body." } }, { status: json.status, headers });
  }
  const parsed = CreateShadowSchema.safeParse(json.value);
  if (!parsed.success) {
    return Response.json({ ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid shadow position parameters." } }, { status: 400, headers });
  }
  if (parsed.data.owner !== proof.address) {
    return Response.json({ ok: false, error: { code: "WALLET_MISMATCH", message: "Proven wallet does not match owner." } }, { status: 403, headers });
  }

  const created = await createShadowPosition(parsed.data);
  if (!created.ok) {
    return Response.json(
      { ok: false, error: { code: created.code, message: created.reason, ...(created.economics ? { economics: created.economics } : {}) } },
      { status: created.status, headers },
    );
  }
  return Response.json(created, { status: 201, headers });
}

export async function DELETE(request: Request) {
  /* Closing a position is never rate-limited. */
  const headers = privateNoStoreHeaders();
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const json = await readAgentControlJson(request);
  if (!json.ok) {
    return Response.json({ ok: false, error: { code: json.code, message: "Invalid JSON body." } }, { status: json.status, headers });
  }
  const parsed = CloseShadowSchema.safeParse(json.value);
  if (!parsed.success) {
    return Response.json({ ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid close request." } }, { status: 400, headers });
  }
  if (parsed.data.owner !== proof.address) {
    return Response.json({ ok: false, error: { code: "WALLET_MISMATCH", message: "Proven wallet does not match owner." } }, { status: 403, headers });
  }
  const closed = await closeShadowPosition(parsed.data.owner, parsed.data.positionId);
  if (!closed.ok) {
    return Response.json({ ok: false, error: { code: closed.code, message: closed.reason } }, { status: closed.status, headers });
  }
  return Response.json(closed, { headers });
}
