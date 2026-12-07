import { mineAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The markets a wallet created and the ones it provides liquidity to — public chain data, read for the address named. */
export function GET(request: Request) {
  return mineAnswer(request);
}
