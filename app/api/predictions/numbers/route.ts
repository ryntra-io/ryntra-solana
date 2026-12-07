import { ryntraNumbersAnswer } from "@/lib/predictions/numbers/read.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** pm-AMM through Ryntra, read from the chain alone: people, trades, volume and fees, for a week and for all time. */
export function GET() {
  return ryntraNumbersAnswer();
}
