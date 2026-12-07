import { CALL_CARD } from "@/terminal/predict/calls/words";
import { callOpenGraph, readCallsScore, readTodayCard } from "@/terminal/predict/calls/card.server";
import { SHARE_CARD_SIZE } from "@/terminal/share/cards";

/* The preview of `/predictions/calls`: today's call as its own card; on the day without one, the section's card. */
export const runtime = "nodejs";
export const revalidate = 120;
export const alt = CALL_CARD.en.alt;
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

export default async function Image() {
  const [call, score] = await Promise.all([readTodayCard(), readCallsScore()]);
  return callOpenGraph(call, score);
}
