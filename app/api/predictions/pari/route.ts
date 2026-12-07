import { pariListAnswer } from "@/lib/predictions/pm-amm/bet/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** A page of pari on pm-AMM — staked and running first — `{ pari, next }`; `?after=` the next page, `?wallet=` that wallet's stake and what it can do. Public chain data. */
export function GET(request: Request) {
  return pariListAnswer(request);
}
