import { z } from "zod";

import { readApiBody } from "@/lib/api/v1/http";
import { requireWalletProof } from "@/lib/api/v1/proof";
import { askCoach } from "@/lib/futures-journal/review.server";
import { QUESTION_MAX } from "@/lib/futures-journal/review-text";
import { FixedWindowLimiter, rateLimitHeaders } from "@/lib/http-control";

import { ACCEPT, LOCALE, MARKS, NO_STORE, OFFSET, limited, offeredPrice, refusal, reviewDepsFor } from "../review/shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A person asks a few questions in a row; a loop would ask hundreds. */
const limiter = new FixedWindowLimiter({ limit: 8, windowMs: 60_000, maxKeys: 5_000 });

const Body = z.object({ question: z.string().max(QUESTION_MAX * 2), offset: OFFSET, locale: LOCALE, acceptCredits: ACCEPT, marks: MARKS }).strict();

/**
 * `GET /api/solana/futures/coach` — what one answer costs here (null — none are offered). `POST { question, offset,
 * locale, acceptCredits, marks }` — one short answer for the proven wallet about its own trades of the last thirty days,
 * from its history read here on Phoenix and nothing else, at the price shown. A question the journal does not answer is
 * answered «not in the journal», free. The coach only reads: nothing here signs, sends, trades or reads a key.
 */
export async function GET() {
  return Response.json({ price: offeredPrice("question") }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const proof = await requireWalletProof(request, "mutation");
  if (!proof.ok) return proof.response;
  const rate = limiter.consume(`futures-coach:${proof.address}`);
  if (!rate.allowed) return limited(rateLimitHeaders(rate));
  const read = await readApiBody(request, Body, 131_072);
  if (!read.ok) return read.response;
  const deps = await reviewDepsFor(proof.address);
  const answer = await askCoach(deps, proof.address, { ...read.body, marks: read.body.marks ?? {} }).catch(() => null);
  if (answer === null) return refusal({ ok: false, code: "UNAVAILABLE", reason: "The coach could not answer now; nothing was charged." }, rateLimitHeaders(rate));
  if (!answer.ok) return refusal(answer, rateLimitHeaders(rate));
  return Response.json({ answer: answer.answer, empty: answer.empty, spent: answer.spent }, { headers: { ...NO_STORE, ...rateLimitHeaders(rate) } });
}
