import { z } from "zod";

import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { sunriseCandidate, sunriseExecute, sunriseLaneOf, sunriseOrder, sunriseStatus, sunriseStockFacts } from "@/lib/core/venues/sunrise/lane.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** An order is read, simulated and gated; a send waits for Sunrise a few seconds before it answers. */
export const maxDuration = 30;

/**
 * Stocks at the exchange's price through Sunrise — the door of `lib/core/venues/sunrise/lane.server.ts`.
 *
 * `GET ?mint=` — a stock's company data for its coin page (market cap, the last and next report, the newest dividend),
 * where Sunrise's key gives it; `{ facts: null }` otherwise.
 *
 * `POST { action }`:
 * - `quote` — Sunrise's price against the engine's own quote the ticket already holds (`engine`); `{ candidate: null }`
 *   whenever Sunrise takes no part, for whatever reason — the ticket then shows the engine's route as always;
 * - `order` — the person's order through the gate: the bytes her wallet signs, unchanged, and what she pays and gets;
 * - `execute` — her signed bytes to Sunrise, only for an order this door reviewed and only with her signature on it;
 * - `status` — the same request again until Sunrise says the order is done.
 *
 * No key in the environment, or `RYNTRA_SUNRISE=closed`: every action answers 404 and the GET answers no facts — the
 * route is simply not there. The read budget bounds prices and orders; a send and its status are never held by it:
 * a person's money already on its way is always read back.
 */

const ADDRESS = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const RAW = z.string().regex(/^[1-9]\d{0,38}$/);
const Trade = { inputMint: ADDRESS, outputMint: ADDRESS, amountRaw: RAW };

const BodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("quote"), ...Trade, engine: z.object({ inRaw: RAW, outRaw: RAW }).nullable().default(null) }).strict(),
  z.object({ action: z.literal("order"), ...Trade, person: ADDRESS }).strict(),
  z.object({ action: z.literal("execute"), key: z.string().regex(/^[0-9a-f]{64}$/), signedBase64: z.string().min(4).max(8_192) }).strict(),
  z.object({ action: z.literal("status"), key: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
]);

const NO_STORE = { "cache-control": "private, no-store" };
const failure = (status: number, code: string, message: string, headers: Record<string, string> = {}) => Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...headers } });

export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  const limits = rateLimitHeaders(rate);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many reads from this address; wait a minute.", limits);
  const mint = new URL(request.url).searchParams.get("mint") ?? "";
  if (!ADDRESS.safeParse(mint).success) return failure(400, "VALIDATION_ERROR", "mint must be a Solana address.", limits);
  const facts = await sunriseStockFacts(mint).catch(() => null);
  return Response.json({ facts }, { headers: { ...limits, "cache-control": "public, max-age=300, stale-while-revalidate=900" } });
}

export async function POST(request: Request) {
  if (!sunriseLaneOf()) return failure(404, "NOT_FOUND", "Not here.");
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return failure(400, "VALIDATION_ERROR", "The body is not JSON.");
  }
  const parsed = BodySchema.safeParse(json);
  if (!parsed.success) return failure(400, "VALIDATION_ERROR", "The request did not match its schema.");
  const body = parsed.data;

  if (body.action === "execute" || body.action === "status") {
    const answer = body.action === "execute" ? await sunriseExecute(body) : await sunriseStatus(body);
    if (!answer.ok) return failure(answer.code === "SUNRISE_UNKNOWN" ? 404 : 409, answer.code, answer.reason);
    return Response.json(answer, { status: answer.done ? 200 : 202, headers: NO_STORE });
  }

  const rate = consumeSolanaReadRequest(request.headers);
  const limits = rateLimitHeaders(rate);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests from this address; wait a minute.", limits);
  const trade = { inputMint: body.inputMint, outputMint: body.outputMint, amountRaw: body.amountRaw };
  if (body.action === "quote") {
    const candidate = await sunriseCandidate(trade, body.engine).catch(() => null);
    return Response.json({ candidate }, { headers: { ...NO_STORE, ...limits } });
  }
  const order = await sunriseOrder({ ...trade, person: body.person });
  if (!order.ok) return failure(order.code === "SUNRISE_OFF" ? 404 : 409, order.code, order.reason, limits);
  return Response.json(order, { headers: { ...NO_STORE, ...limits } });
}
