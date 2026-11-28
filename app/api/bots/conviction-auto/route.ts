import { answerCareDoor } from "@/lib/care/door.server";
import { convictionAutoGate } from "@/lib/conviction-auto/gate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * «Your agent puts the ladder in»: one door for the Conviction Pool's ladder the agent puts in by itself. Every action
 * is the proven wallet's own — `review` builds the one approval (or the rest of one that landed in part), `submit`
 * relays the transactions the wallet signed, `stop` builds everything back, `relay` sends that signed (or tells a stop
 * cancelled), `status` reads the wallet's ladders. A change needs the wallet's own proof (`lib/care/door.server.ts`).
 *
 * The Conviction Pool's switch closed, no ladder starts: `review` and `submit` answer closed. The way back stays open —
 * `status`, `stop` and `relay` answer whatever the switch says.
 */
export async function POST(request: Request) {
  const open = convictionAutoGate(process.env).open;
  const { convictionAutoActions } = await import("@/lib/conviction-auto/service.server");
  const actions = convictionAutoActions();
  const closed = async () => ({ ok: false as const, code: "LADDER_CLOSED", reason: "Closed here." });
  return answerCareDoor(request, open ? actions : { ...actions, review: closed, submit: closed }, { closed: "LADDER_CLOSED" });
}
