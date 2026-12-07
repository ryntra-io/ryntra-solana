import { z } from "zod";

import { mandateFailure, mandateHeaders, openMandate, readMandateBody } from "@/lib/mandate/http.server";
import { flowDeps, homeNow } from "@/lib/futures-agent/door.server";
import { submitStop } from "@/lib/futures-agent/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Her signed stop, relayed — only the bytes the stop's review sealed, signed by her. Once it lands the agent brings the
 * money home at once through the return policy, the only thing its key can still do; the next minute's pass finishes
 * whatever is left.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const Base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(4_096);
const BodySchema = z.object({ owner: Base58, ticket: z.string().max(8_192), signed: z.array(Base64).min(1).max(3) }).strict();

export async function POST(request: Request) {
  const gate = openMandate(request, "futures-stop-submit");
  if (gate instanceof Response) return gate;
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  const sent = await submitStop(body, flowDeps());
  if (!sent.ok) return mandateFailure(sent.status, sent.code, sent.reason, gate.rate);
  await homeNow(sent.record);
  return Response.json({ signatures: sent.signatures }, { headers: mandateHeaders(gate.rate) });
}
