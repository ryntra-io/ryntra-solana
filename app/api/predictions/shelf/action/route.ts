import { actionTicketAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * A ticket for what a wallet does on pm-AMM besides trading (`actionTicketAnswer`): a market created, its result
 * named, what a resolved market owes collected, liquidity added or withdrawn, residuals, a pair redeemed. The exact
 * unsigned bytes, checked and simulated on mainnet, with their seal. Nothing here signs or sends. A stop holds a new
 * market and added liquidity only; every way out is built whatever is stopped.
 */
export function POST(request: Request) {
  return actionTicketAnswer(request);
}
