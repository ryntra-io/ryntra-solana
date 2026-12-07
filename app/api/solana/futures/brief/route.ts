import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { readCrossVenue } from "@/lib/futures-brief/cross-venue.server";
import { readFuturesBrief } from "@/lib/futures-brief/read.server";
import { readOrderStates } from "@/lib/phoenix/orders.server";

import { answer, failure } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/**
 * Above the longest a round can take (`ROUND_WORST_MS` in `read.server.ts`: 12 s in which reads may start and
 * Phoenix's 8 s deadline on the last of them — 20 s); the builder fee's read waits a second and a half at most, beside
 * it. Where the schedule keeps the deep reads warm a round is the markets' two reads and the store's — a second or two.
 */
export const maxDuration = 30;

/** The risk a plan is sized from and the size the book is walked for, dollars, when the ask names none. */
const DEFAULT_RISK_USD = 100;
const DEFAULT_SIZE_USD = 10_000;

/** A positive dollar amount from the query, the default when absent; null when it is not one. Ryntra sets no ceiling. */
function amount(value: string | null, fallback: number): number | null {
  if (value === null || value.trim() === "") return fallback;
  if (!/^\d+(\.\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** Ryntra's builder fee on Phoenix as the orders would carry it: 0 with no builder set, null when the chain was not read. */
async function builderBps(): Promise<number | null> {
  const states = await readOrderStates(null);
  return states.builder ? (states.builderBps ?? null) : 0;
}

/**
 * The futures brief: Phoenix's markets measured, up to five candidates with their reasons, risks and a draft plan
 * each, or a verdict — `STAND_ASIDE` when the market was read and nothing meets the rules, `NOT_ENOUGH_READ` when too
 * little was read to say. `?risk=` — dollars a plan loses at its stop at most; `?size=` — dollars the book is walked
 * for in each market's `depth`. Where the other venues answer, each market's funding stands against their median
 * (`fundingVsVenues`); where they do not, the brief is Phoenix alone. Every number carries its source and time. Public
 * and read only: nothing is signed, no money moves. The deep reads behind it — candles, books, funding — are kept warm
 * on a schedule and shared by every instance (`/api/cron/futures-brief`); an ask reads the markets and their stats,
 * shared by everyone for a minute. A brief of too little is never cached, and carries `retryAfterSeconds` and a
 * `Retry-After` header: the seconds until the warm reads are expected to be enough.
 */
export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", rate);
  const params = new URL(request.url).searchParams;
  const riskUsd = amount(params.get("risk"), DEFAULT_RISK_USD);
  const sizeUsd = amount(params.get("size"), DEFAULT_SIZE_USD);
  if (riskUsd === null || sizeUsd === null) return failure(400, "VALIDATION_ERROR", "risk and size are positive dollar amounts.", rate);
  const read = await readFuturesBrief({ riskUsd, sizeUsd, builderBps, crossVenue: readCrossVenue });
  const response = answer(read, rate, read.ok && !read.value.coverage.enough ? "private" : { ttl: 60, stale: 120 });
  if (read.ok && read.value.retryAfterSeconds !== null) response.headers.set("Retry-After", String(read.value.retryAfterSeconds));
  return response;
}
