import { callsListAnswer } from "@/lib/predictions/calls/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The agent's calls, the newest first: the question, the chance, the pari, the outcome. Reads only. */
export function GET() {
  return callsListAnswer();
}
