import { z } from "zod";

import { mandateFailure, mandateHeaders, openMandate, readMandateBody } from "@/lib/mandate/http.server";
import { flowDeps } from "@/lib/futures-agent/door.server";
import { reviewEnable } from "@/lib/futures-agent/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The futures agent on, from the person's own budget: `POST` her wallet, the market, the USDC she puts in (micro-dollars),
 * her leverage, stop and take (per cent of the price), the side (or the day's), the term in days, and her smart account
 * when she has one, and «Trade from the day's plan» when she turns it on before the first entry (kept with the agent,
 * off-chain: no byte she signs carries it). The answer: Phoenix's registration of the vault's trader account (when it is not there yet) and her
 * transactions, all for one wallet approval, sealed. Her numbers are hers — nothing of Ryntra's caps them. This route
 * never signs: it has no key.
 */

const Base58 = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const SafeInt = (min: number) => z.number().int().min(min).refine(Number.isSafeInteger, "must be a safe integer");
const TwapSchema = z
  .object({
    slices: SafeInt(2),
    intervalSeconds: SafeInt(60),
    priceLimitUsd: z.number().positive().nullable().optional(),
    slippageBps: z.number().int().min(1).max(9_900).optional(),
  })
  .strict();

const PlanSchema = z
  .object({
    on: z.boolean(),
    riskUsd: z.number().positive().nullable(),
    gapPercent: z.number().positive().lt(100),
  })
  .strict();

const BodySchema = z
  .object({
    owner: Base58,
    symbol: z.string().regex(/^[A-Za-z0-9]{1,20}$/),
    margin: z.string().regex(/^\d{1,20}$/),
    leverage: z.number().int().min(1).max(1000),
    stopPercent: z.number().positive().lt(100),
    takePercent: z.number().positive().lt(100).nullable(),
    side: z.enum(["long", "short", "auto"]),
    days: SafeInt(1).optional(),
    termSeconds: SafeInt(60).nullish(),
    twap: TwapSchema.nullish(),
    plan: PlanSchema.nullish(),
    smartAccount: Base58.nullish(),
  })
  .strict()
  .refine((value) => value.days !== undefined || (typeof value.termSeconds === "number" && value.termSeconds >= 60), {
    message: "Either days or termSeconds is required.",
  });

export async function POST(request: Request) {
  const gate = openMandate(request, "futures-review");
  if (gate instanceof Response) return gate;
  const body = await readMandateBody(request, BodySchema, gate.rate);
  if (body instanceof Response) return body;
  const twap = body.twap
    ? {
        slices: body.twap.slices,
        intervalSeconds: body.twap.intervalSeconds,
        priceLimitUsd: body.twap.priceLimitUsd ?? null,
        slippageBps: body.twap.slippageBps ?? 50,
      }
    : null;
  const review = await reviewEnable(
    {
      ...body,
      ...(body.days !== undefined ? { days: body.days } : {}),
      termSeconds: body.termSeconds ?? null,
      twap,
      plan: body.plan ?? null,
      smartAccount: body.smartAccount ?? null,
    },
    flowDeps(),
  );
  if (!review.ok) return mandateFailure(review.status, review.code, review.reason, gate.rate);
  return Response.json(review, { headers: mandateHeaders(gate.rate) });
}
