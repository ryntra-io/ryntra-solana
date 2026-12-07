import { ticketAnswer } from "@/lib/predictions/shelf/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * A ticket of the «Predictions» shelf: the exact unsigned bytes of one trade, checked and simulated on mainnet, with its
 * seal (`ticketAnswer`). Nothing here signs or sends. `RYNTRA_PREDICTIONS=closed` stops a new buy's ticket only: a sell
 * and a claim are built whatever is stopped, and markets and positions still read.
 */
export function POST(request: Request) {
  return ticketAnswer(request);
}
