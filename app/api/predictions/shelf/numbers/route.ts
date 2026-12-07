import { numbersAnswer } from "@/lib/predictions/shelf/action-routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The program's numbers on mainnet, read from its accounts: markets, what the vaults hold, what the pools are worth. */
export function GET() {
  return numbersAnswer();
}
