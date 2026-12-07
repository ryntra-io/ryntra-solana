import { pariJudgeAnswer } from "@/lib/predictions/pm-amm/bet/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether Ryntra's judge is set up now — `{ ryntra }` — so a new pari offers it only when an opening can take it. */
export function GET() {
  return pariJudgeAnswer();
}
