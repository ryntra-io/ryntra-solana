import { answerAgents } from "@/lib/bots/agents-door.server";
import { flowDeps } from "@/lib/futures-agent/door.server";
import { agentsOf } from "@/lib/futures-agent/service.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * A wallet's futures agents, for its own screen: `POST {owner}` → each agent's market, her numbers, where it stands, the
 * position with its entry, mark, stop and take, her profit or loss, and what came home. Only the wallet's own (a proven
 * wallet, as every agents' read). Read only: nothing is built, signed or moved. No gate is asked: whatever the switches
 * say, her agents and their «Stop and all to wallet» stay on her screen.
 */
export async function POST(request: Request) {
  return answerAgents(request, (owner) => agentsOf(owner, flowDeps()));
}
