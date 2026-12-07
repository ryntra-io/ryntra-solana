import { actionSendAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The wallet's signed action, sent once (`actionSendAnswer`): the bytes are held to the sealed ticket's terms and to
 * the wallet's signature over them, then sent with preflight and no retries. An answer that never came back is the
 * chain's to tell (`/status`); the same ticket is never sent again.
 */
export function POST(request: Request) {
  return actionSendAnswer(request);
}
