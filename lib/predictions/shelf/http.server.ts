/**
 * The «Predictions» shelf's routes, their shared parts: one error shape `{ error: { code, reason } }`, the intent read
 * from a body, and the limiter that slows an abuser of the mainnet simulation. The limiter counts only the simulations
 * of new buys: a sell and a claim — a person's way out — are never held by it.
 */

import { FixedWindowLimiter, clientIp, privateNoStoreHeaders } from "../../http-control.ts";
import { PREDICTION_FAILURE_STATUS, type PredictionFailure } from "../failure.ts";
import type { ShelfIntent } from "./types.ts";

export function shelfError(f: PredictionFailure, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code: f.code, reason: f.message.slice(0, 120) } }, { status: PREDICTION_FAILURE_STATUS[f.code] ?? 500, headers: { ...privateNoStoreHeaders(), ...headers } });
}

export function shelfJson(value: unknown, headers: Record<string, string> = privateNoStoreHeaders()): Response {
  return Response.json(value, { headers });
}

/**
 * How many buys one address on the internet may have simulated in a minute. The form builds a ticket after each pause
 * in typing of 450 ms — at the very most 133 a minute — so a person typing an amount never reaches it; a script that
 * hammers the simulation does.
 */
export const BUY_SIMULATIONS_A_MINUTE = 180;

export type BuyLimiter = Readonly<{ consume(key: string): Readonly<{ allowed: boolean }> }>;

const buys: BuyLimiter = new FixedWindowLimiter({ limit: BUY_SIMULATIONS_A_MINUTE, windowMs: 60_000, maxKeys: 5_000 });

/**
 * Whether this step of a ticket may run now. Counted once for a ticket: only the step that simulates a new buy on
 * mainnet (`simulates`) is counted; the step that only names the call the person's browser makes is free, and sells
 * and claims always run.
 */
export function buyAllowed(request: Request, intent: ShelfIntent, simulates: boolean, limiter: BuyLimiter = buys): boolean {
  return intent.action !== "buy" || !simulates || limiter.consume(clientIp(request.headers)).allowed;
}

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ID = /^[A-Za-z0-9_:-]{1,90}$/;

/**
 * The intent a body carries, read strictly; null when any part is missing or malformed. A position is named by its
 * provider's own id — an account's address at one provider, a market and a side at another — so here it is only held
 * to an id's shape, and each provider reads its own.
 */
export function intentOf(value: unknown): ShelfIntent | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const action = v.action === "buy" || v.action === "sell" || v.action === "claim" ? v.action : null;
  const side = v.side === "yes" || v.side === "no" ? v.side : null;
  const slippage = typeof v.slippageBps === "number" && Number.isInteger(v.slippageBps) && v.slippageBps >= 0 && v.slippageBps <= 10_000 ? v.slippageBps : null;
  if (!action || !side || slippage === null) return null;
  if (typeof v.provider !== "string" || !ID.test(v.provider)) return null;
  if (typeof v.owner !== "string" || !ADDRESS.test(v.owner)) return null;
  if (typeof v.event !== "string" || !ID.test(v.event) || typeof v.market !== "string" || !ID.test(v.market)) return null;
  if (typeof v.amountRaw !== "string" || !/^\d{1,20}$/.test(v.amountRaw)) return null;
  const position = typeof v.position === "string" && ID.test(v.position) ? v.position : null;
  if (action !== "buy" && !position) return null;
  return { provider: v.provider, owner: v.owner, event: v.event, market: v.market, action, side, amountRaw: v.amountRaw, slippageBps: slippage, position };
}

/** A JSON body no larger than `limit` bytes, or null. */
export async function bodyOf(request: Request, limit = 64_000): Promise<unknown> {
  const text = await request.text().catch(() => "");
  if (!text || text.length > limit) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
