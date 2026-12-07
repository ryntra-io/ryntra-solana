import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { isAddress } from "@/terminal/predict/pari/model";
import { PariScreen } from "@/terminal/predict/pari/PariScreen";
import { terminalMetadata } from "@/terminal/shell/metadata.server";
import { shelfOn } from "@/terminal/shell/shelves";

type Props = { params: Promise<{ vault: string }> };

export const generateMetadata = (): Promise<Metadata> => terminalMetadata({ name: "Predictions", path: "/predictions/pari" });

/* A bet's own page: `/predictions/pari/<bet>` — the question, both sides of the bank and the one panel the
   page acts in, by where the bet stands. Its preview is the bet's own card (`opengraph-image.tsx` beside it). */
export default async function Page({ params }: Props) {
  if (!shelfOn("predict")) notFound();
  const { vault } = await params;
  if (!isAddress(vault)) notFound();
  return <PariScreen key={vault} vault={vault} />;
}
