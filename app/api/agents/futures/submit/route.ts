import { z } from "zod";

import { mandateFailure, mandateHeaders, openMandate, ownerProof, readMandateBody } from "@/lib/mandate/http.server";
import { flowDeps } from "@/lib/futures-agent/door.server";
import { submitEnable } from "@/lib/futures-agent/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Her signed approval of the futures agent, relayed: Phoenix's registration first (Phoenix co-signs and sends it), then
 * her transactions in order, each confirmed before the next — only the bytes the review sealed, signed by her. The agent
 * joins the book only from her proven wallet. This route never signs: it has no key.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(4_096);
const BodySchema = z.object({ owner: Base58, ticket: z.string().max(8_192), register: Base64.nullish(), signed: z.array(Base64).min(1).max(6) }).strict();

export async function POST(request: Request) {
  const gate = openMandate(request, "futures-submit");
  if (gate instanceof Response) return gate;
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  const refused = await ownerProof(request, body.owner, gate.rate);
  if (refused) return refused;
  const sent = await submitEnable({ ticket: body.ticket, register: body.register ?? undefined, signed: body.signed }, flowDeps());
  if (!sent.ok) return mandateFailure(sent.status, sent.code, sent.reason, gate.rate);
  if (sent.record.owner !== body.owner) return mandateFailure(403, "WALLET_MISMATCH", "Another wallet.", gate.rate);
  return Response.json({ signatures: sent.signatures, policy: sent.record.actions.length ? sent.record : null }, { headers: mandateHeaders(gate.rate) });
}
