import { answerPlanMode } from "@/lib/futures-agent/plan-door.server";
import { getGuardRuntime } from "@/lib/guard/runtime";
import { storeSurvivesColdStart } from "@/lib/guard/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 10;

/**
 * Her futures agent's «Trade from the day's plan» and its price check's gap: `POST {owner, policy, plan}` from her proven
 * wallet, for her own agent only. Nothing is built, signed or moved; her stop never passes through here.
 */
export async function POST(request: Request) {
  const guard = getGuardRuntime();
  if (!guard.writes.allowed || !storeSurvivesColdStart(guard.store)) return Response.json({ error: { code: "UNAVAILABLE", message: "Not built here." } }, { status: 503 });
  return answerPlanMode(request, { store: () => guard.store });
}
