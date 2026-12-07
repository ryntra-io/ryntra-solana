import { z } from "zod";

import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { rateLimitHeaders } from "@/lib/http-control";
import { rfqWindowAt } from "@/lib/core/venues/dflow-equities/hours";
import { equitiesCandidate, equitiesExecute, equitiesLaneOf, equitiesOpenOrders, equitiesOrder, equitiesStatus, equityProviderQuotes } from "@/lib/core/venues/dflow-equities/lane.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** An order is read, simulated and gated; a send waits for the market maker's answer a few seconds. */
export const maxDuration = 30;

/**
 * Tokenized stocks through DFlow's market makers — the door of `lib/core/venues/dflow-equities/lane.server.ts`, in the
 * shape the ticket's exchange lane already speaks (`city/lib/trade/sunrise.ts`).
 *
 * `GET` — whether the market makers' window is open now and when it next turns; with `?wallet=`, that wallet's orders
 * that are signed and not over (public data of a public address).
 *
 * `POST { action }`:
 * - `quote` — the market makers' price for the person's wallet against the engine's own quote the ticket holds
 *   (`engine`); `{ candidate: null }` whenever the lane takes no part, for whatever reason — the ticket then shows the
 *   engine's route as always;
 * - `order` — the person's order through the gate: the bytes her wallet signs, unchanged, what she pays and gets, and
 *   how it settles;
 * - `execute` — her signed bytes handed on, only for an order this door reviewed and only with her signature on it;
 * - `status` — where the order stands;
 * - `providers` — a ticker at every issuer DFlow lists for it, none preferred.
 *
 * Nobody is turned away by where a request comes from — the partner's terms live in Ryntra's Terms. No key in the
 * environment, or `RYNTRA_DFLOW_EQUITIES=closed`: a price and an order answer 404 — the route is simply not there —
 * while the status of an order already signed is still read from the chain. The read budget bounds prices and orders; a
 * send and its status are never held by it: a person's money already on its way is always read back.
 */

const ADDRESS = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const RAW = z.string().regex(/^[1-9]\d{0,38}$/);
const KEY = z.string().regex(/^[0-9a-f]{64}$/);
const Trade = { inputMint: ADDRESS, outputMint: ADDRESS, amountRaw: RAW };

const BodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("quote"), ...Trade, person: ADDRESS.nullable().default(null), engine: z.object({ inRaw: RAW, outRaw: RAW }).nullable().default(null) }).strict(),
  z.object({ action: z.literal("order"), ...Trade, person: ADDRESS }).strict(),
  z.object({ action: z.literal("execute"), key: KEY, signedBase64: z.string().min(4).max(8_192) }).strict(),
  z.object({ action: z.literal("status"), key: KEY }).strict(),
  z.object({ action: z.literal("providers"), ticker: z.string().regex(/^[A-Za-z0-9.\-]{1,16}$/), amountRaw: RAW, person: ADDRESS }).strict(),
]);

const NO_STORE = { "cache-control": "private, no-store" };
const failure = (status: number, code: string, message: string, headers: Record<string, string> = {}) => Response.json({ error: { code, message } }, { status, headers: { ...NO_STORE, ...headers } });

/** The codes that say «this order is not known here» — the ticket hands the same signed bytes in again, or lets go. */
const NOT_KNOWN = new Set(["EQUITIES_UNKNOWN"]);
/** The lane is not there for this request: the same quiet «not here» whatever the reason. */
const NOT_HERE = new Set(["EQUITIES_OFF", "EQUITIES_HOURS", "EQUITIES_PAIR", "EQUITIES_FEE_ACCOUNT"]);

export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  const limits = rateLimitHeaders(rate);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many reads from this address; wait a minute.", limits);
  const wallet = new URL(request.url).searchParams.get("wallet");
  const window = rfqWindowAt(Date.now());
  const market = { open: window.open, changesAt: window.changesAt === null ? null : new Date(window.changesAt).toISOString() };
  if (wallet === null) return Response.json({ market }, { headers: { ...limits, "cache-control": "public, max-age=60" } });
  if (!ADDRESS.safeParse(wallet).success) return failure(400, "VALIDATION_ERROR", "wallet must be a Solana address.", limits);
  const orders = await equitiesOpenOrders(wallet).catch(() => []);
  return Response.json({ market, orders }, { headers: { ...limits, ...NO_STORE } });
}

export async function POST(request: Request) {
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
    const answer = body.action === "execute" ? await equitiesExecute(body) : await equitiesStatus(body);
    if (!answer.ok) return failure(NOT_KNOWN.has(answer.code) ? 404 : 409, answer.code, answer.reason);
    return Response.json(answer, { status: answer.done ? 200 : 202, headers: NO_STORE });
  }

  /* A price and an order need the lane; an order already signed is read back whether the lane is there or not. */
  if (!equitiesLaneOf()) return failure(404, "NOT_FOUND", "Not here.");

  const rate = consumeSolanaReadRequest(request.headers);
  const limits = rateLimitHeaders(rate);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests from this address; wait a minute.", limits);
  if (body.action === "providers") {
    const quotes = await equityProviderQuotes(body).catch(() => []);
    return Response.json({ quotes }, { headers: { ...NO_STORE, ...limits } });
  }
  const trade = { inputMint: body.inputMint, outputMint: body.outputMint, amountRaw: body.amountRaw };
  if (body.action === "quote") {
    const candidate = await equitiesCandidate({ ...trade, person: body.person }, body.engine).catch(() => null);
    return Response.json({ candidate }, { headers: { ...NO_STORE, ...limits } });
  }
  const order = await equitiesOrder({ ...trade, person: body.person });
  if (!order.ok) {
    /* An order the gate did not pass is the pools' to serve, in silence for the person — and one line for the operator: the code alone. */
    if (!NOT_HERE.has(order.code) && order.code !== "EQUITIES_NO_QUOTE") console.warn(`stocks.equities order aside: ${order.code}`);
    return failure(NOT_HERE.has(order.code) ? 404 : 409, order.code, order.reason, limits);
  }
  return Response.json(order, { headers: { ...NO_STORE, ...limits } });
}
