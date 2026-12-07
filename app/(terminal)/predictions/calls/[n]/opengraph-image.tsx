import { isCallNumber } from "@/terminal/predict/calls/model";
import { CALL_CARD } from "@/terminal/predict/calls/words";
import { callOpenGraph, readCallCard, readCallsScore } from "@/terminal/predict/calls/card.server";
import { SHARE_CARD_SIZE } from "@/terminal/share/cards";

/* A call's preview on X, Telegram and the rest: its own card (`terminal/predict/calls/card.server.tsx`) — where it
   stands, the question, the agent's chance and the bank as the calls' own reads give them now. */
export const runtime = "nodejs";
export const revalidate = 120;
export const alt = CALL_CARD.en.alt;
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

type Params = { n: string };

export default async function Image({ params }: { params: Promise<Params> | Params }) {
  const { n } = await params;
  if (!isCallNumber(n)) return callOpenGraph(null, null);
  const [call, score] = await Promise.all([readCallCard(n), readCallsScore()]);
  return callOpenGraph(call, score);
}
