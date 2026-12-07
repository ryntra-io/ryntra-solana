import { poolAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A market's pool from the chain, and — with `owner` — that wallet's LP position, tokens and what it can do there. */
export function GET(request: Request) {
  return poolAnswer(request);
}
