import { z } from "zod";

import { mandateFailure, mandateHeaders, openMandate, readMandateBody } from "@/lib/mandate/http.server";
import { flowDeps } from "@/lib/futures-agent/door.server";
import { reviewStop } from "@/lib/futures-agent/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Her stop of a futures agent: `POST` her wallet and the agent's policy; the answer is her one approval — as the vault,
 * the trader's delegate back to the vault, then with no position everything out of Phoenix and to her wallet and the
 * agent's policy removed, or with one standing its TP/SL lifted and the position closed — simulated on the chain as it
 * stands, sealed. Built whatever the switches and the agents' gate say: a stop is never held. Her wallet's signature is
 * the authority.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const BodySchema = z.object({ owner: Base58, policy: Base58 }).strict();

export async function POST(request: Request) {
  const gate = openMandate(request, "futures-stop");
  if (gate instanceof Response) return gate;
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  const review = await reviewStop(body, flowDeps());
  if (!review.ok) return mandateFailure(review.status, review.code, review.reason, gate.rate);
  return Response.json(review, { headers: mandateHeaders(gate.rate) });
}
