import { pariSendAnswer } from "@/lib/predictions/pm-amm/bet/routes.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** The wallet's signed pari transaction, held to its sealed ticket by the same byte check and its signature, and sent once. */
export function POST(request: Request) {
  return pariSendAnswer(request);
}
