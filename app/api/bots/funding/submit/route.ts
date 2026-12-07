import { z } from "zod";

import { consumeAgentControlRequest, readAgentControlJson } from "@/lib/agent-control/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { submitFundingEntry, submitFundingExit } from "@/lib/bots/funding/service.server";
import { privateNoStoreHeaders, rateLimitHeaders } from "@/lib/http-control";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const WireB64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(8_192);

const SubmitEntrySchema = z
  .object({
    action: z.literal("entry"),
    owner: Base58,
    ticket: z.string().min(20).max(16_384),
    registerSigned: WireB64.nullable().optional(),
    perpShortSigned: WireB64,
    spotBuySigned: WireB64,
    perpUnwindSigned: WireB64,
  })
  .strict();

const SubmitExitSchema = z
  .object({
    action: z.enum(["exit", "unwind"]),
    owner: Base58,
    ticket: z.string().min(20).max(16_384),
    perpCloseSigned: WireB64.nullable().optional(),
    spotSellSigned: WireB64.nullable().optional(),
  })
  .strict();

const BodySchema = z.discriminatedUnion("action", [SubmitEntrySchema, SubmitExitSchema]);

export async function POST(request: Request) {
  const json = await readAgentControlJson(request);
  if (!json.ok) {
    return Response.json({ ok: false, error: { code: json.code, message: "Invalid JSON body." } }, { status: json.status, headers: privateNoStoreHeaders() });
  }
  const parsed = BodySchema.safeParse(json.value);
  if (!parsed.success) {
    return Response.json({ ok: false, error: { code: "VALIDATION_ERROR", message: "Invalid funding submit payload." } }, { status: 400, headers: privateNoStoreHeaders() });
  }

  /* Exits and unwinds are never rate-limited. */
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
    const res = await submitFundingEntry({
      owner: parsed.data.owner,
      ticket: parsed.data.ticket,
      registerSigned: parsed.data.registerSigned ?? null,
      perpShortSigned: parsed.data.perpShortSigned,
      spotBuySigned: parsed.data.spotBuySigned,
      perpUnwindSigned: parsed.data.perpUnwindSigned,
    });
    if (!res.ok) {
      return Response.json({ ok: false, error: { code: res.code, message: res.reason } }, { status: res.status, headers });
    }
    return Response.json(res, { headers });
  }

  const res = await submitFundingExit({
    owner: parsed.data.owner,
    ticket: parsed.data.ticket,
    perpCloseSigned: parsed.data.perpCloseSigned ?? null,
    spotSellSigned: parsed.data.spotSellSigned ?? null,
  });
  if (!res.ok) {
    return Response.json({ ok: false, error: { code: res.code, message: res.reason } }, { status: res.status, headers });
  }
  return Response.json(res, { headers });
}
