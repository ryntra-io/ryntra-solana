import { callsScoreAnswer } from "@/lib/predictions/calls/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The agent's score: hits, misses, voids, the Brier score and the fund's own figures. Reads only. */
export function GET() {
  return callsScoreAnswer();
}
