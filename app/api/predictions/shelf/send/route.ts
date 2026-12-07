import { sendAnswer } from "@/lib/predictions/shelf/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * The person's signed trade, sent once (`sendAnswer`): the bytes are held to the sealed ticket, then sent with
 * preflight and no retries. A node's refusal is said as one; an answer that never came back is the chain's to tell
 * (`/status`), and the shelf never sends the same ticket again.
 */
export function POST(request: Request) {
  return sendAnswer(request);
}
