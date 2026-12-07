import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CallsScreen } from "@/terminal/predict/calls/CallsScreen";
import { isCallNumber } from "@/terminal/predict/calls/model";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

type Props = { params: Promise<{ n: string }> };

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/calls" });

/* One call by its number: `/predictions/calls/<n>` — the question, the agent's chance, the stakes and the one panel the
   page acts in, by where the call stands. Its preview is the call's own card (`opengraph-image.tsx` beside it). */
export default async function Page({ params }: Props) {
  if (!shelfOn("predict")) notFound();
  const { n } = await params;
  if (!isCallNumber(n)) notFound();
  return <CallsScreen key={n} n={Number(n)} />;
}
