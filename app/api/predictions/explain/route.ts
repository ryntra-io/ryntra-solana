import { explainAnswer } from "@/lib/predictions/explain/route.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The futures brief's round behind it takes up to 20 s when nothing is warm. */
export const maxDuration = 30;

/** The coin's numbers a price market's explanation stands on: `?asset=SOL[&from=<ms>]`. */
export function GET(request: Request) {
  return explainAnswer(request);
}
