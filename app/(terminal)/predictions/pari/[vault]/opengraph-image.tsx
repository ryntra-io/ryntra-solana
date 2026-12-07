import { isAddress } from "@/terminal/predict/pari/model";
import { PARI_CARD } from "@/terminal/predict/pari/words";
import { SHARE_CARD_SIZE } from "@/terminal/share/cards";
import { pariOpenGraph, readPariCard } from "@/terminal/share/pari.server";

/* A bet's preview on X, Telegram and the rest: its own card (`terminal/share/pari.server.tsx`) — where it stands, the
   question, both sides of the bank as the engine reads them now. */
export const runtime = "nodejs";
export const revalidate = 120;
export const alt = PARI_CARD.en.alt;
export const size = SHARE_CARD_SIZE;
export const contentType = "image/png";

type Params = { vault: string };

export default async function Image({ params }: { params: Promise<Params> | Params }) {
  const { vault } = await params;
  return pariOpenGraph(isAddress(vault) ? await readPariCard(vault) : null);
}
