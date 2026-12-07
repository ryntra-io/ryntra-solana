import { pariTicketAnswer } from "@/lib/predictions/pm-amm/bet/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * A pari's ticket: open, stake, launch, name the result, claim, refund, void. The exact unsigned bytes, checked and
 * simulated on mainnet, with their seal. Nothing here signs or sends. A stop holds a new pari and a stake only.
 */
export function POST(request: Request) {
  return pariTicketAnswer(request);
}
