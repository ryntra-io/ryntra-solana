import { z } from "zod";

import { readApiBody } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { storedReview, writeReview } from "@/lib/futures-journal/review.server";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { FixedWindowLimiter, rateLimitHeaders } from "@/lib/http-control";

import { ACCEPT, LOCALE, MARKS, NO_STORE, OFFSET, limited, offeredPrice, refusal, reviewDepsFor } from "./shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A person reviews a day and maybe the one before it; a script would ask hundreds of times. */
const limiter = new FixedWindowLimiter({ limit: 6, windowMs: 60_000, maxKeys: 5_000 });

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const Body = z.object({ day: z.string().regex(DAY), offset: OFFSET, locale: LOCALE, acceptCredits: ACCEPT, marks: MARKS }).strict();

/**
 * `GET /api/solana/futures/review?day=YYYY-MM-DD&offset=<minutes east>&locale=en|uk` — the price of a day's words (and
 * of one question about the journal) and,
 * for the proven wallet, the words kept for that day with the figures they were written for: the screen counts the
 * figures itself and shows the words only while they are the day's. Anyone may read the price; only the wallet that
 * proved itself reads its own words. Nothing is charged.
 *
 * `POST` the same day — `{ day, offset, locale, acceptCredits, marks }` — writes them at the price shown, from the
 * wallet's history read here on Phoenix: the browser sends only which of its trades came from the list for the day.
 * Nothing here signs, sends or trades.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const day = params.get("day") ?? "";
  const offset = Number(params.get("offset") ?? "0");
  const locale = LOCALE.safeParse(params.get("locale") ?? "en");
  if (!DAY.test(day) || !OFFSET.safeParse(offset).success || !locale.success) {
    return Response.json({ error: { code: "VALIDATION_ERROR", message: "A day is YYYY-MM-DD, with its offset and language." } }, { status: 400, headers: NO_STORE });
  }
  const price = offeredPrice("tokenReport");
  const ask = offeredPrice("question");
  const proof = await requireWalletProof(request, "read");
  if (!proof.ok) return Response.json({ price, ask, wallet: null, review: null }, { headers: NO_STORE });
  const review = price === null ? null : await storedReview(getGuardRuntime().store, proof.address, day, offset, locale.data);
  return Response.json({ price, ask, wallet: proof.address, review }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const rate = limiter.consume(`futures-review:${proof.address}`);
  if (!rate.allowed) return limited(rateLimitHeaders(rate));
  const read = await readApiBody(request, Body, 131_072);
  if (!read.ok) return read.response;
  const deps = await reviewDepsFor(proof.address);
  const answer = await writeReview(deps, proof.address, { ...read.body, marks: read.body.marks ?? {} }).catch(() => null);
  if (answer === null) return refusal({ ok: false, code: "UNAVAILABLE", reason: "The review could not be written now; nothing was charged." }, rateLimitHeaders(rate));
  if (!answer.ok) return refusal(answer, rateLimitHeaders(rate));
  return Response.json({ review: answer.review, spent: answer.spent }, { headers: { ...NO_STORE, ...rateLimitHeaders(rate) } });
}
