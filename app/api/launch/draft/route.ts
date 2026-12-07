import { NextResponse } from "next/server";

import { guestKeyFor } from "@/lib/assistant/guest";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { clientIp, FixedWindowLimiter } from "@/lib/http-control";
import { DRAFT_IDEA_MAX, launchDraftOpen, type DraftLang } from "@/lib/launch/draft";
import { reserveLaunchDraftPaidSlot } from "@/lib/launch/draft-meter";
import { generateLaunchDraft } from "@/lib/launch/draft.server";
import { mutationOriginAllowed } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 1_024;

const burst = new FixedWindowLimiter({ limit: 4, windowMs: 60_000, maxKeys: 5_000 });

/**
 * `POST /api/launch/draft` — turns a one-sentence coin idea into a validated Launch draft
 * (`name`, `symbol`, `description`, and optional square `picture`). The user edits freely and signs once on `/launch`.
 * Protected by same-origin check, burst limiter, and durable daily meter; logs neither user text nor wallet.
 */
export async function POST(request: Request) {
  if (!mutationOriginAllowed(request.url, request.headers.get("origin"), request.headers.get("sec-fetch-site"))) {
    return NextResponse.json({ ok: false, code: "FORBIDDEN" }, { status: 403 });
  }
  if (!launchDraftOpen(process.env)) {
    return NextResponse.json({ ok: false, code: "CLOSED" }, { status: 503 });
  }

  const length = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, code: "TOO_LARGE" }, { status: 413 });
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return NextResponse.json({ ok: false, code: "BAD_REQUEST" }, { status: 400 });
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_BODY_BYTES) {
    return NextResponse.json({ ok: false, code: "TOO_LARGE" }, { status: 413 });
  }

  let body: { idea?: unknown; lang?: unknown; variant?: unknown };
  try {
    body = JSON.parse(rawText) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, code: "BAD_REQUEST" }, { status: 400 });
  }

  const idea = typeof body.idea === "string" ? body.idea.replace(/\s+/gu, " ").trim() : "";
  if (idea.length < 2 || idea.length > DRAFT_IDEA_MAX) {
    return NextResponse.json({ ok: false, code: "INVALID_IDEA" }, { status: 400 });
  }
  const lang: DraftLang = body.lang === "uk" ? "uk" : "en";
  const variant = typeof body.variant === "number" && Number.isInteger(body.variant) && body.variant >= 0 ? Math.min(body.variant, 10) : 0;

  const now = Date.now();
  const secret = process.env.BETA_TOKEN_SECRET?.trim();
  const caller = secret ? guestKeyFor(clientIp(request.headers), secret, now) : clientIp(request.headers);
  if (!burst.consume(caller).allowed) {
    return NextResponse.json({ ok: false, code: "RATE_LIMITED" }, { status: 429 });
  }

  // Fail closed for paid LLM & image generation when the durable daily meter is unavailable, errors out, or hits cap;
  // callers always receive the free deterministic template rather than unbounded model spend or HTTP 429.
  const guard = getGuardRuntime();
  const budget = await reserveLaunchDraftPaidSlot({
    writesAllowed: guard.writes.allowed,
    store: guard.store,
    caller,
    now,
  });

  const draft = await generateLaunchDraft(
    { idea, lang, variant, allowModel: budget.allowPaid, allowImage: budget.allowPaid },
    process.env,
  );
  if (!draft) {
    return NextResponse.json({ ok: false, code: "UNAVAILABLE" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, draft }, { headers: { "Cache-Control": "no-store" } });
}
