import { answerCareDoor } from "@/lib/care/door.server";
import { gridAutoGate } from "@/lib/grid-auto/gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * «The grid by itself»: one door for the Grid screen. Every action is the proven wallet's own — `review`
 * builds the grid's transactions (or the rest of one that landed in part), `submit` relays the ones the wallet signed,
 * `stop` builds the revoke (`keep: true`) or everything back, `relay` sends that signed (or tells a stop cancelled),
 * `status` reads the wallet's grids. A change needs the wallet's own proof (`lib/care/door.server.ts`).
 *
 * The switch closed, no grid starts: `review` and `submit` answer 404. The way back stays open for grids already
 * there — `status`, `stop` and `relay` answer whatever the switch says.
 */
export async function POST(request: Request) {
  const open = gridAutoGate(process.env).open;
  const { gridAutoActions } = await import("@/lib/grid-auto/service.server");
  const actions = gridAutoActions();
  const closed = async () => ({ ok: false as const, code: "GRID_AUTO_CLOSED", reason: "Closed here." });
  return answerCareDoor(request, open ? actions : { ...actions, review: closed, submit: closed }, { closed: "GRID_AUTO_CLOSED" });
}
