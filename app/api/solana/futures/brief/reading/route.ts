import { consumeSolanaReadRequest } from "@/lib/agent-control/http";
import { readFuturesBrief } from "@/lib/futures-brief/read.server";
import { consumeReadingRequest, readingDue, readingFor } from "@/lib/futures-brief/reading.server";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { publicCacheHeaders, rateLimitHeaders } from "@/lib/http-control";

import { failure } from "../../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The round's reads (`../route.ts`) and one model call after them. */
export const maxDuration = 45;

const NO_STORE = { "Cache-Control": "private, no-store, max-age=0", "CDN-Cache-Control": "no-store", "Vercel-CDN-Cache-Control": "no-store" };

/**
 * The futures brief in words: a short paragraph per candidate and one line about the day, written by the assistant's
 * model over the round's own figures and checked before it is sent (`lib/futures-brief/reading.ts`). One reading a
 * language for everyone and free, kept in the shared store for ten minutes or until the candidates change, on a daily
 * count of its own (`reading.server.ts`): `?at=` names the round the asker holds (`computedAt`), `?lang=` the language.
 * An answer for another round, a brief that read too little or has no candidate, or none at all — the model off,
 * failed, refused or over its day — is `reading: null`: the screen's own sentences stand. Each caller has the reads'
 * shared window and the reading's own. Read only: nothing is signed, no money moves.
 */
export async function GET(request: Request) {
  const rate = consumeSolanaReadRequest(request.headers);
  if (!rate.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", rate);
  const own = consumeReadingRequest(request.headers);
  if (!own.allowed) return failure(429, "RATE_LIMITED", "Too many requests.", own);
  const params = new URL(request.url).searchParams;
  const at = Number(params.get("at"));
  const lang = params.get("lang");
  if (!Number.isFinite(at) || at <= 0 || (lang !== "en" && lang !== "uk")) return failure(400, "VALIDATION_ERROR", "at is a round's time and lang is en or uk.", rate);
  const read = await readFuturesBrief({ riskUsd: 100, sizeUsd: 10_000 });
  const brief = read.ok ? read.value : null;
  if (!brief || brief.computedAt !== at || !readingDue(brief)) {
    return Response.json({ computedAt: brief?.computedAt ?? null, reading: null }, { headers: { ...NO_STORE, ...rateLimitHeaders(rate) } });
  }
  const reading = await readingFor(brief, lang, { store: getGuardRuntime().store });
  /* A round's reading never changes: it is kept at the edge while the round can still be on a screen. */
  const headers = reading ? publicCacheHeaders(300, 600) : NO_STORE;
  return Response.json({ computedAt: brief.computedAt, reading }, { headers: { ...headers, ...rateLimitHeaders(rate) } });
}
